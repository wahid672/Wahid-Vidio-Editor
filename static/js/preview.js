import { store } from "./state.js";

const PREVIEW_DIMS = {
  "16:9": { w: 960, h: 540 },
  "9:16": { w: 540, h: 960 },
  "1:1": { w: 640, h: 640 },
};

export class PreviewEngine {
  constructor(canvas, stageWrap, stageEl, guideEl, emptyEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.stageWrap = stageWrap;
    this.stageEl = stageEl;
    this.guideEl = guideEl;
    this.emptyEl = emptyEl;

    this.isPlaying = false;
    this._rafId = null;
    this._lastTs = 0;

    this._videoPool = new Map(); // key -> HTMLVideoElement
    this._imagePool = new Map(); // mediaId -> HTMLImageElement
    this._audioPool = new Map(); // key -> HTMLAudioElement
    this._audioCtx = null;
    this._gainNodes = new WeakMap();

    this._lastFrameCanvas = document.createElement("canvas");
    this._lastFrameCtx = this._lastFrameCanvas.getContext("2d");
    this._hasLastFrame = false;
    this._ovFrameCache = new Map(); // ov.id -> HTMLCanvasElement
    this._renderedVideoEl = null;

    this._dragOvId = null;
    this._dragOffset = { x: 0, y: 0 };

    this._setupResize();
    this._setupOverlayDrag();
  }

  _setupResize() {
    const ro = new ResizeObserver(() => this.fitStage());
    ro.observe(this.stageWrap);
    window.addEventListener("resize", () => this.fitStage());
  }

  fitStage() {
    const dims = PREVIEW_DIMS[store.aspectRatio] || PREVIEW_DIMS["16:9"];
    if (this.canvas.width !== dims.w || this.canvas.height !== dims.h) {
      this.canvas.width = dims.w;
      this.canvas.height = dims.h;
      this._lastFrameCanvas.width = dims.w;
      this._lastFrameCanvas.height = dims.h;
      this._hasLastFrame = false;
    }

    const wrapRect = this.stageWrap.getBoundingClientRect();
    const availW = Math.max(120, wrapRect.width - 16);
    const availH = Math.max(120, wrapRect.height - 16);
    const targetRatio = dims.w / dims.h;
    const availRatio = availW / availH;

    let stageW, stageH;
    if (availRatio > targetRatio) {
      stageH = availH;
      stageW = stageH * targetRatio;
    } else {
      stageW = availW;
      stageH = stageW / targetRatio;
    }
    this.stageEl.style.width = `${Math.floor(stageW)}px`;
    this.stageEl.style.height = `${Math.floor(stageH)}px`;
    this.render();
  }

  _getVideoEl(key, url, initialTime = 0) {
    let el = this._videoPool.get(key);
    if (!el || el.dataset.src !== url) {
      el = document.createElement("video");
      el.src = url;
      el.dataset.src = url;
      el.preload = "auto";
      el.playsInline = true;
      el._pendingSeek = initialTime;

      const onReady = () => {
        if (el._pendingSeek != null && el.readyState >= 1) {
          const target = Math.max(0, el._pendingSeek);
          el._pendingSeek = null;
          if (Math.abs(el.currentTime - target) > 0.04) {
            try {
              el.currentTime = target;
            } catch {
              // ignore
            }
          }
        }
        this.render();
      };

      el.addEventListener("loadedmetadata", onReady);
      el.addEventListener("loadeddata", () => this.render());
      el.addEventListener("canplay", () => this.render());
      el.addEventListener("seeked", () => this.render());
      this._videoPool.set(key, el);
    }
    return el;
  }

  preloadTimelineMedia() {
    const validVideoKeys = new Set();
    for (const clip of store.videoClips) {
      const m = store.media[clip.media_id];
      if (!m) continue;
      const key = `v1_${clip.id}`;
      validVideoKeys.add(key);
      this._getVideoEl(key, m.url, clip.trim_start);
    }
    for (const ov of store.overlays) {
      if (ov.kind !== "video" || !ov.media_id) continue;
      const m = store.media[ov.media_id];
      if (!m) continue;
      const key = `ov_${ov.id}`;
      validVideoKeys.add(key);
      this._getVideoEl(key, m.url, ov.trim_start);
    }
    for (const [key, el] of this._videoPool.entries()) {
      if (key === "__rendered_preview__") continue;
      if (!validVideoKeys.has(key)) {
        el.pause();
        el.removeAttribute("src");
        this._videoPool.delete(key);
      }
    }

    const validAudioKeys = new Set();
    for (const aclip of store.audioClips) {
      const m = store.media[aclip.media_id];
      if (!m) continue;
      const key = `a1_${aclip.id}`;
      validAudioKeys.add(key);
      this._getAudioEl(key, m.url, aclip.trim_start);
    }
    for (const [key, el] of this._audioPool.entries()) {
      if (!validAudioKeys.has(key)) {
        el.pause();
        el.removeAttribute("src");
        this._audioPool.delete(key);
      }
    }
  }

  _getImageEl(mediaId, url) {
    let el = this._imagePool.get(mediaId);
    if (!el || el.dataset.src !== url) {
      el = new Image();
      el.src = url;
      el.dataset.src = url;
      el.onload = () => this.render();
      this._imagePool.set(mediaId, el);
    }
    return el;
  }

  _getAudioEl(key, url, initialTime = 0) {
    let el = this._audioPool.get(key);
    if (!el || el.dataset.src !== url) {
      el = document.createElement("audio");
      el.src = url;
      el.dataset.src = url;
      el.preload = "auto";
      el._pendingSeek = initialTime;
      el.addEventListener("loadedmetadata", () => {
        if (el._pendingSeek != null && el.readyState >= 1) {
          const t = Math.max(0, el._pendingSeek);
          el._pendingSeek = null;
          try {
            el.currentTime = t;
          } catch {
            // ignore
          }
        }
      });
      this._audioPool.set(key, el);
    }
    return el;
  }

  _ensureGainNode(el) {
    if (this._gainNodes.has(el)) {
      return this._gainNodes.get(el);
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this._audioCtx) {
      this._audioCtx = new AudioCtx();
    }
    try {
      const src = this._audioCtx.createMediaElementSource(el);
      const gainNode = this._audioCtx.createGain();
      src.connect(gainNode);
      gainNode.connect(this._audioCtx.destination);
      this._gainNodes.set(el, gainNode);
      return gainNode;
    } catch {
      return null;
    }
  }

  _computeGain(vol, muted, fadeIn, fadeOut, localT, dur) {
    if (store.masterMuted || muted || vol <= 0) return 0;
    let factor = 1.0;
    if (fadeIn > 0.02 && localT < fadeIn) {
      factor = Math.min(factor, Math.max(0, localT / fadeIn));
    }
    if (fadeOut > 0.02 && localT > dur - fadeOut) {
      factor = Math.min(factor, Math.max(0, (dur - localT) / fadeOut));
    }
    return Math.max(0, Math.min(2, vol * factor));
  }

  _syncMediaEl(el, targetTime, shouldPlay, gain) {
    const gainNode = this._ensureGainNode(el);
    if (gainNode) {
      el.muted = false;
      el.volume = 1.0;
      const targetGain = gain <= 0.001 ? 0 : gain;
      if (this._audioCtx && this._audioCtx.state === "running") {
        gainNode.gain.setTargetAtTime(targetGain, this._audioCtx.currentTime, 0.015);
      } else {
        gainNode.gain.value = targetGain;
      }
    } else {
      el.muted = gain <= 0.001;
      el.volume = Math.max(0, Math.min(1, gain));
    }

    if (shouldPlay && this._audioCtx && this._audioCtx.state === "suspended") {
      this._audioCtx.resume().catch(() => {});
    }

    if (el.readyState === 0) {
      el._pendingSeek = targetTime;
    } else if (!el.seeking) {
      const drift = el.currentTime - targetTime;
      const absDrift = Math.abs(drift);
      if (!shouldPlay) {
        if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
        if (absDrift > 0.04) {
          try {
            el.currentTime = Math.max(0, targetTime);
          } catch {
            // Ignore seek before ready
          }
        }
      } else {
        const sincePlayMs = performance.now() - (el._lastPlayAttempt || 0);
        // Avoid aborting startup decode right after play(); only hard-seek on large drift
        const hardThreshold = sincePlayMs < 700 ? 1.1 : 0.75;
        if (absDrift > hardThreshold) {
          try {
            el.currentTime = Math.max(0, targetTime);
            el.playbackRate = 1.0;
          } catch {
            // Ignore seek before ready
          }
        } else if (absDrift > 0.14) {
          // Smoothly catch up or slow down without triggering a decoder seek
          el.playbackRate = drift < 0 ? 1.15 : 0.88;
        } else if (el.playbackRate !== 1.0) {
          el.playbackRate = 1.0;
        }
      }
    }

    if (shouldPlay && el.paused) {
      el._lastPlayAttempt = performance.now();
      el.play().catch(() => {});
    } else if (!shouldPlay && !el.paused) {
      el.pause();
      if (el.playbackRate !== 1.0) el.playbackRate = 1.0;
    }
  }

  _drawContain(source, alpha = 1, offsetX = 0, offsetY = 0) {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    if (!sw || !sh) return false;

    const scale = Math.min(cw / sw, ch / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = (cw - dw) / 2 + offsetX;
    const dy = (ch - dh) / 2 + offsetY;

    this.ctx.save();
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(source, dx, dy, dw, dh);
    this.ctx.restore();
    return true;
  }

  _drawTransition(prevEl, nextEl, transType, progress) {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const p = Math.max(0, Math.min(1, progress));

    if (transType === "fade") {
      this._drawContain(prevEl, 1 - p);
      this._drawContain(nextEl, p);
    } else if (transType === "fadeblack") {
      if (p < 0.5) {
        this._drawContain(prevEl, 1 - p * 2);
      } else {
        this._drawContain(nextEl, (p - 0.5) * 2);
      }
    } else if (transType === "slideleft") {
      this._drawContain(prevEl, 1, -cw * p, 0);
      this._drawContain(nextEl, 1, cw * (1 - p), 0);
    } else if (transType === "slideright") {
      this._drawContain(prevEl, 1, cw * p, 0);
      this._drawContain(nextEl, 1, -cw * (1 - p), 0);
    } else if (transType === "wipeleft") {
      this._drawContain(prevEl, 1);
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.rect(cw * (1 - p), 0, cw * p, ch);
      this.ctx.clip();
      this._drawContain(nextEl, 1);
      this.ctx.restore();
    } else if (transType === "wiperight") {
      this._drawContain(prevEl, 1);
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.rect(0, 0, cw * p, ch);
      this.ctx.clip();
      this._drawContain(nextEl, 1);
      this.ctx.restore();
    } else if (transType === "circleopen") {
      this._drawContain(prevEl, 1);
      this.ctx.save();
      this.ctx.beginPath();
      const maxR = Math.hypot(cw / 2, ch / 2);
      this.ctx.arc(cw / 2, ch / 2, maxR * p, 0, Math.PI * 2);
      this.ctx.clip();
      this._drawContain(nextEl, 1);
      this.ctx.restore();
    } else {
      this._drawContain(nextEl, 1);
    }
  }

  _measureAndDrawTextOverlay(ov, isSelected) {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const ctx = this.ctx;
    const text = (ov.text || "Teks").trim() || "Teks";
    const pxSize = Math.max(12, Math.round(ov.font_size * (ch / 720)));
    ctx.save();
    ctx.font = `700 ${pxSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const lines = text.split("\n");
    const lineHeight = pxSize * 1.22;
    let maxW = 0;
    for (const line of lines) {
      maxW = Math.max(maxW, ctx.measureText(line).width);
    }

    const padX = Math.max(10, Math.round(pxSize * 0.55));
    const padY = Math.max(6, Math.round(pxSize * 0.32));
    const boxW = maxW + padX * 2;
    const boxH = lines.length * lineHeight + padY * 2;
    const cx = ov.x * cw;
    const cy = ov.y * ch;

    ctx.globalAlpha = ov.opacity;
    if (ov.bg_opacity > 0.01) {
      ctx.fillStyle = ov.bg_color || "#000000";
      ctx.globalAlpha = ov.opacity * ov.bg_opacity;
      const r = Math.max(6, Math.round(pxSize * 0.26));
      ctx.beginPath();
      ctx.roundRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH, r);
      ctx.fill();
    }

    ctx.globalAlpha = ov.opacity;
    ctx.fillStyle = ov.text_color || "#ffffff";
    if (ov.bg_opacity < 0.2) {
      ctx.shadowColor = "rgba(0,0,0,0.8)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 2;
    }

    const startY = cy - ((lines.length - 1) * lineHeight) / 2;
    lines.forEach((line, i) => {
      ctx.fillText(line, cx, startY + i * lineHeight);
    });

    if (isSelected) {
      ctx.shadowColor = "transparent";
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(cx - boxW / 2 - 4, cy - boxH / 2 - 4, boxW + 8, boxH + 8);
    }
    ctx.restore();
    return { x: cx - boxW / 2, y: cy - boxH / 2, w: boxW, h: boxH };
  }

  _drawMediaOverlay(ov, t, isSelected) {
    const media = store.media[ov.media_id];
    if (!media) return null;
    const cw = this.canvas.width;
    let source = null;

    if (ov.kind === "image") {
      source = this._getImageEl(media.id, media.url);
      if (!source.complete || !source.naturalWidth) return null;
    } else if (ov.kind === "video") {
      const rawLocalT = ov.trim_start + (t - ov.start);
      const maxMediaT = Math.max(0, (media.duration || 600) - 0.04);
      const localT = Math.min(maxMediaT, Math.max(0, rawLocalT));
      source = this._getVideoEl(`ov_${ov.id}`, media.url, localT);
      const gain = this._computeGain(ov.volume, ov.muted, 0, 0, t - ov.start, ov.duration);
      this._syncMediaEl(source, localT, this.isPlaying, gain);
      if (source.readyState < 2 || source.seeking) {
        const cached = this._ovFrameCache.get(ov.id);
        if (cached && cached.width > 0) {
          source = cached;
        } else if (source.readyState < 2) {
          return null;
        }
      } else {
        let c = this._ovFrameCache.get(ov.id);
        if (!c) {
          c = document.createElement("canvas");
          this._ovFrameCache.set(ov.id, c);
        }
        if (source.videoWidth && source.videoHeight) {
          if (c.width !== source.videoWidth || c.height !== source.videoHeight) {
            c.width = source.videoWidth;
            c.height = source.videoHeight;
          }
          c.getContext("2d").drawImage(source, 0, 0);
        }
      }
    }

    const sw = source.videoWidth || source.naturalWidth;
    const sh = source.videoHeight || source.naturalHeight;
    if (!sw || !sh) return null;

    const dw = cw * ov.scale;
    const dh = dw * (sh / sw);
    const dx = ov.x * cw - dw / 2;
    const dy = ov.y * this.canvas.height - dh / 2;

    this.ctx.save();
    this.ctx.globalAlpha = ov.opacity;
    this.ctx.drawImage(source, dx, dy, dw, dh);
    if (isSelected) {
      this.ctx.globalAlpha = 1;
      this.ctx.strokeStyle = "#22d3ee";
      this.ctx.lineWidth = 2;
      this.ctx.setLineDash([6, 4]);
      this.ctx.strokeRect(dx - 2, dy - 2, dw + 4, dh + 4);
    }
    this.ctx.restore();
    return { x: dx, y: dy, w: dw, h: dh };
  }

  _findActiveSegments(segments, t) {
    if (!segments.length) return [];

    // Check explicit transition overlap windows first
    for (let i = 0; i < segments.length - 1; i++) {
      const prev = segments[i];
      const next = segments[i + 1];
      if (prev.transDur > 0 && t >= next.start && t < prev.end) {
        return [prev, next];
      }
    }

    // Single active segment
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      if (t >= seg.start && (isLast ? t <= seg.end + 0.001 : t < seg.end)) {
        return [seg];
      }
    }
    return [];
  }

  render() {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const t = store.playhead;
    const { segments } = store.computeTimelineSegments();

    const hasContent = segments.length > 0 || store.overlays.length > 0;
    this.emptyEl.classList.toggle("hidden", hasContent);

    if (!segments.length) {
      this.ctx.fillStyle = "#000";
      this.ctx.fillRect(0, 0, cw, ch);
      this._hasLastFrame = false;
    }

    if (store.isPreviewRendered()) {
      // Single-stream pre-rendered In-Frame playback (zero multi-video decode lag)
      const rel = this._getVideoEl("__rendered_preview__", store.renderedPreviewUrl, t);
      this._renderedVideoEl = rel;
      for (const [key, el] of this._videoPool.entries()) {
        if (key !== "__rendered_preview__" && !el.paused) el.pause();
      }
      for (const el of this._audioPool.values()) {
        if (!el.paused) el.pause();
      }
      const gain = store.masterMuted ? 0 : 1;
      this._syncMediaEl(rel, t, this.isPlaying, gain);
      if (rel.readyState >= 2 && !rel.seeking) {
        this.ctx.fillStyle = "#000";
        this.ctx.fillRect(0, 0, cw, ch);
        if (this._drawContain(rel, 1)) {
          this._lastFrameCtx.clearRect(0, 0, cw, ch);
          this._lastFrameCtx.drawImage(this.canvas, 0, 0);
          this._hasLastFrame = true;
        }
      } else if (this._hasLastFrame) {
        this.ctx.drawImage(this._lastFrameCanvas, 0, 0);
      }
      // Compute overlay hitboxes cleanly so dragging an overlay on screen still works
      this._overlayBoxes = [];
      for (const ov of store.overlays) {
        if (t < ov.start || t > ov.start + ov.duration) continue;
        const boxW = ov.kind === "text" ? cw * 0.36 : cw * ov.scale;
        const boxH = ov.kind === "text" ? ch * 0.14 : boxW * 0.65;
        this._overlayBoxes.push({
          ov,
          box: { x: ov.x * cw - boxW / 2, y: ov.y * ch - boxH / 2, w: boxW, h: boxH },
        });
      }
      return;
    }
    if (this._renderedVideoEl && !this._renderedVideoEl.paused) {
      this._renderedVideoEl.pause();
    }

    const activeVideoKeys = new Set();
    const activeSegs = this._findActiveSegments(segments, t);
    let drewBaseFrame = false;

    if (activeSegs.length === 2) {
      const [prevSeg, nextSeg] = activeSegs;
      const mPrev = store.media[prevSeg.clip.media_id];
      const mNext = store.media[nextSeg.clip.media_id];
      if (mPrev && mNext) {
        const tPrev = prevSeg.clip.trim_start + (t - prevSeg.start);
        const tNext = nextSeg.clip.trim_start + (t - nextSeg.start);
        const elPrev = this._getVideoEl(`v1_${prevSeg.clip.id}`, mPrev.url, tPrev);
        const elNext = this._getVideoEl(`v1_${nextSeg.clip.id}`, mNext.url, tNext);
        activeVideoKeys.add(`v1_${prevSeg.clip.id}`);
        activeVideoKeys.add(`v1_${nextSeg.clip.id}`);

        const transDur = Math.max(0.05, prevSeg.end - nextSeg.start);
        const progress = (t - nextSeg.start) / transDur;

        const gPrev =
          this._computeGain(
            prevSeg.clip.volume,
            prevSeg.clip.muted,
            prevSeg.clip.fade_in,
            prevSeg.clip.fade_out,
            t - prevSeg.start,
            prevSeg.duration
          ) *
          (1 - progress);
        const gNext =
          this._computeGain(
            nextSeg.clip.volume,
            nextSeg.clip.muted,
            nextSeg.clip.fade_in,
            nextSeg.clip.fade_out,
            t - nextSeg.start,
            nextSeg.duration
          ) * progress;

        this._syncMediaEl(elPrev, tPrev, this.isPlaying, gPrev);
        this._syncMediaEl(elNext, tNext, this.isPlaying, gNext);

        if (elPrev.readyState >= 2 && elNext.readyState >= 2) {
          this.ctx.fillStyle = "#000";
          this.ctx.fillRect(0, 0, cw, ch);
          this._drawTransition(elPrev, elNext, prevSeg.transType, progress);
          drewBaseFrame = true;
        } else if (elPrev.readyState >= 2 && !elPrev.seeking) {
          this.ctx.fillStyle = "#000";
          this.ctx.fillRect(0, 0, cw, ch);
          drewBaseFrame = this._drawContain(elPrev, 1);
        }
      }
    } else if (activeSegs.length === 1) {
      const seg = activeSegs[0];
      const m = store.media[seg.clip.media_id];
      if (m) {
        const targetT = seg.clip.trim_start + (t - seg.start);
        const el = this._getVideoEl(`v1_${seg.clip.id}`, m.url, targetT);
        activeVideoKeys.add(`v1_${seg.clip.id}`);
        const gain = this._computeGain(
          seg.clip.volume,
          seg.clip.muted,
          seg.clip.fade_in,
          seg.clip.fade_out,
          t - seg.start,
          seg.duration
        );
        this._syncMediaEl(el, targetT, this.isPlaying, gain);
        if (el.readyState >= 2 && !el.seeking) {
          this.ctx.fillStyle = "#000";
          this.ctx.fillRect(0, 0, cw, ch);
          drewBaseFrame = this._drawContain(el, 1);
        }
      }
    } else if (segments.length > 0) {
      this.ctx.fillStyle = "#000";
      this.ctx.fillRect(0, 0, cw, ch);
    }

    if (drewBaseFrame) {
      this._lastFrameCtx.clearRect(0, 0, cw, ch);
      this._lastFrameCtx.drawImage(this.canvas, 0, 0);
      this._hasLastFrame = true;
    } else if (activeSegs.length > 0) {
      this.ctx.fillStyle = "#000";
      this.ctx.fillRect(0, 0, cw, ch);
      if (this._hasLastFrame) {
        this.ctx.drawImage(this._lastFrameCanvas, 0, 0);
      }
    }

    // Active Overlays
    this._overlayBoxes = [];
    for (const ov of store.overlays) {
      if (t < ov.start || t > ov.start + ov.duration) continue;
      if (ov.kind === "video") {
        activeVideoKeys.add(`ov_${ov.id}`);
      }
      const isSelected = store.selected?.kind === "ov" && store.selected.id === ov.id;
      const box =
        ov.kind === "text"
          ? this._measureAndDrawTextOverlay(ov, isSelected)
          : this._drawMediaOverlay(ov, t, isSelected);
      if (box) {
        this._overlayBoxes.push({ ov, box });
      }
    }

    // Pause inactive videos and pre-park upcoming V1 & OV1 video clips at their trim_start
    for (const seg of segments) {
      const key = `v1_${seg.clip.id}`;
      if (activeVideoKeys.has(key)) continue;
      const el = this._videoPool.get(key);
      if (!el) continue;
      if (!el.paused) el.pause();
      if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - seg.clip.trim_start) > 0.2) {
        try {
          el.currentTime = seg.clip.trim_start;
        } catch {
          // ignore
        }
      }
    }
    for (const ov of store.overlays) {
      if (ov.kind !== "video") continue;
      const key = `ov_${ov.id}`;
      if (activeVideoKeys.has(key)) continue;
      this._ovFrameCache.delete(ov.id);
      const el = this._videoPool.get(key);
      if (!el) continue;
      if (!el.paused) el.pause();
      const parkT = Math.max(0, ov.trim_start || 0);
      if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - parkT) > 0.2) {
        try {
          el.currentTime = parkT;
        } catch {
          // ignore
        }
      }
    }
    for (const [key, el] of this._videoPool.entries()) {
      if (!activeVideoKeys.has(key) && !el.paused) {
        el.pause();
      }
    }

    // Sync Audio / BGM Clips
    const activeAudioKeys = new Set();
    for (const aclip of store.audioClips) {
      const dur = Math.max(0.1, aclip.trim_end - aclip.trim_start);
      if (t < aclip.start || t > aclip.start + dur) continue;
      const m = store.media[aclip.media_id];
      if (!m) continue;
      const key = `a1_${aclip.id}`;
      activeAudioKeys.add(key);
      const localT = t - aclip.start;
      const el = this._getAudioEl(key, m.url, aclip.trim_start + localT);
      const gain = this._computeGain(
        aclip.volume,
        aclip.muted,
        aclip.fade_in,
        aclip.fade_out,
        localT,
        dur
      );
      this._syncMediaEl(el, aclip.trim_start + localT, this.isPlaying, gain);
    }

    for (const [key, el] of this._audioPool.entries()) {
      if (!activeAudioKeys.has(key) && !el.paused) {
        el.pause();
      }
    }
  }

  play() {
    const total = store.getTotalDuration();
    if (total <= 0) return;
    if (this._audioCtx && this._audioCtx.state === "suspended") {
      this._audioCtx.resume().catch(() => {});
    }
    if (store.playhead >= total - 0.05) {
      store.playhead = 0;
    }
    this.isPlaying = true;
    this._lastTs = performance.now();
    this._tick();
  }

  pause() {
    this.isPlaying = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this.render();
  }

  togglePlay() {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
    return this.isPlaying;
  }

  _tick = (now = performance.now()) => {
    if (!this.isPlaying) return;
    const dt = Math.min(0.1, (now - this._lastTs) / 1000);
    this._lastTs = now;

    const total = store.getTotalDuration();
    store.playhead += dt;
    if (store.playhead >= total) {
      store.playhead = total;
      this.pause();
      store.notify("playhead");
      return;
    }

    this.render();
    if (this.onPlayheadTick) {
      this.onPlayheadTick(store.playhead, total);
    }
    this._rafId = requestAnimationFrame(this._tick);
  };

  _setupOverlayDrag() {
    const toCanvasCoords = (ev) => {
      const rect = this.guideEl.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * this.canvas.width;
      const y = ((ev.clientY - rect.top) / rect.height) * this.canvas.height;
      return { x, y };
    };

    this.guideEl.addEventListener("pointerdown", (ev) => {
      const { x, y } = toCanvasCoords(ev);
      const boxes = this._overlayBoxes || [];
      for (let i = boxes.length - 1; i >= 0; i--) {
        const { ov, box } = boxes[i];
        if (x >= box.x - 10 && x <= box.x + box.w + 10 && y >= box.y - 10 && y <= box.y + box.h + 10) {
          this._dragOvId = ov.id;
          this._dragOffset = {
            x: ov.x - x / this.canvas.width,
            y: ov.y - y / this.canvas.height,
          };
          store.pushHistory();
          store.selected = { kind: "ov", id: ov.id };
          store.notify("selection");
          this.guideEl.setPointerCapture(ev.pointerId);
          return;
        }
      }
    });

    this.guideEl.addEventListener("pointermove", (ev) => {
      if (!this._dragOvId) return;
      const ov = store.overlays.find((o) => o.id === this._dragOvId);
      if (!ov) return;
      const { x, y } = toCanvasCoords(ev);
      ov.x = Number(Math.max(0.05, Math.min(0.95, x / this.canvas.width + this._dragOffset.x)).toFixed(3));
      ov.y = Number(Math.max(0.05, Math.min(0.95, y / this.canvas.height + this._dragOffset.y)).toFixed(3));
      this.render();
      if (this.onOverlayMoved) this.onOverlayMoved(ov);
    });

    const endDrag = () => {
      if (this._dragOvId) {
        this._dragOvId = null;
        store.notify("overlays");
      }
    };
    this.guideEl.addEventListener("pointerup", endDrag);
    this.guideEl.addEventListener("pointercancel", endDrag);
  }
}
