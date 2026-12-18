import { formatTime, store } from "./state.js";

export class TimelineUI {
  constructor(els, preview, onOpenInspectorMobile, onToast = null) {
    this.scrollEl = els.scrollEl;
    this.canvasEl = els.canvasEl;
    this.rulerEl = els.rulerEl;
    this.renderBarEl = els.renderBarEl;
    this.trackV1 = els.trackV1;
    this.trackOV1 = els.trackOV1;
    this.trackA1 = els.trackA1;
    this.playheadEl = els.playheadEl;
    this.zoomSliderEl = els.zoomSliderEl;
    this.preview = preview;
    this.onOpenInspectorMobile = onOpenInspectorMobile;
    this.onToast = onToast;

    this._drag = null;
    this._pinch = null;
    this._ghostEl = null;
    this._setupScrub();
    this._setupGlobalPointer();
    this._setupPinchZoom();
    this._setupMediaDropTargets();
  }

  _pxPerSec() {
    return store.zoom;
  }

  _totalRenderSeconds() {
    return Math.max(15, store.getTotalDuration() + 6);
  }

  updatePlayheadPosition() {
    this.playheadEl.style.left = `${store.playhead * this._pxPerSec()}px`;
  }

  render() {
    const pps = this._pxPerSec();
    const totalSecs = this._totalRenderSeconds();
    const widthPx = Math.max(this.scrollEl.clientWidth || 600, totalSecs * pps);
    this.canvasEl.style.width = `${widthPx}px`;

    this._renderRuler(totalSecs, pps);
    this._renderStatusBar(pps);
    this._renderV1(pps);
    this._renderOV1(pps);
    this._renderA1(pps);
    this.updatePlayheadPosition();
  }

  _renderStatusBar(pps) {
    if (!this.renderBarEl) return;
    this.renderBarEl.innerHTML = "";
    const totalDur = store.getTotalDuration();
    if (totalDur <= 0 || !store.videoClips.length) return;
    const fill = document.createElement("div");
    const isGreen = store.isPreviewRendered();
    fill.className = `render-status-bar-fill ${isGreen ? "ready" : "dirty"}`;
    fill.style.width = `${Math.max(24, totalDur * pps)}px`;
    this.renderBarEl.appendChild(fill);
  }

  _renderRuler(totalSecs, pps) {
    this.rulerEl.innerHTML = "";
    const step = pps >= 75 ? 1 : pps >= 36 ? 2 : 5;
    const frag = document.createDocumentFragment();
    for (let s = 0; s <= totalSecs; s += step) {
      const tick = document.createElement("div");
      const isMajor = s % (step * 2) === 0 || step === 1;
      tick.className = `ruler-tick${isMajor ? " major" : ""}`;
      tick.style.left = `${s * pps}px`;
      if (isMajor) {
        tick.textContent = formatTime(s).replace(".0", "");
      }
      frag.appendChild(tick);
    }
    this.rulerEl.appendChild(frag);
  }

  _renderV1(pps) {
    this.trackV1.innerHTML = "";
    const { segments } = store.computeTimelineSegments();
    const frag = document.createDocumentFragment();

    const renderCls = store.isPreviewRendered() ? " is-rendered" : " needs-render";

    segments.forEach((seg, idx) => {
      const clip = seg.clip;
      const media = store.media[clip.media_id];
      const el = document.createElement("div");
      const isSel = store.selected?.kind === "v1" && store.selected.id === clip.id;
      const widthPx = Math.max(24, seg.duration * pps);
      el.className = `tl-clip${renderCls}${isSel ? " selected" : ""}`;
      el.dataset.clipKey = `v1_${clip.id}`;
      el.style.left = `${seg.start * pps}px`;
      el.style.width = `${widthPx}px`;

      const wave = document.createElement("canvas");
      wave.className = "clip-waveform";
      wave.dataset.waveKey = `v1_${clip.id}`;
      this._drawClipWaveform(
        wave,
        widthPx,
        media,
        clip.trim_start,
        clip.trim_end,
        clip.volume,
        clip.muted,
        clip.fade_in,
        clip.fade_out,
        "rgba(165, 180, 252, 0.65)"
      );

      const title = document.createElement("span");
      title.className = "tl-clip-title";
      title.textContent = media ? media.filename : "Video";

      const badge = document.createElement("span");
      badge.className = "tl-clip-badge";
      badge.textContent = clip.muted
        ? "Mute"
        : `${Math.round(clip.volume * 100)}% • ${seg.duration.toFixed(1)}s`;

      const leftH = document.createElement("div");
      leftH.className = "clip-handle left";
      const rightH = document.createElement("div");
      rightH.className = "clip-handle right";

      el.append(wave, leftH, title, badge, rightH);

      el.addEventListener("pointerdown", (ev) => {
        if (this._pinch) return;
        ev.stopPropagation();
        if (ev.target === leftH || ev.target === rightH) {
          this._startV1Trim(ev, clip, ev.target === leftH ? "left" : "right");
          return;
        }
        this._startV1Drag(ev, seg, media ? media.filename : "Video");
      });

      frag.appendChild(el);

      if (idx < segments.length - 1) {
        const nextSeg = segments[idx + 1];
        const midX = ((nextSeg.start + seg.end) / 2) * pps;
        const tBtn = document.createElement("button");
        const hasTrans = clip.transition_out?.type && clip.transition_out.type !== "none";
        const isTransSel = store.selected?.kind === "trans" && store.selected.id === clip.id;
        tBtn.className = `trans-node${hasTrans ? " has-trans" : ""}${isTransSel ? " selected" : ""}`;
        tBtn.style.left = `${midX}px`;
        tBtn.title = "Atur Transisi Antar Klip";
        tBtn.textContent = hasTrans ? "⇄" : "+";
        tBtn.addEventListener("pointerdown", (ev) => {
          ev.stopPropagation();
          store.selected = { kind: "trans", id: clip.id };
          store.notify("selection");
          if (this.onOpenInspectorMobile) {
            this.onOpenInspectorMobile();
          }
        });
        frag.appendChild(tBtn);
      }
    });

    this.trackV1.appendChild(frag);
  }

  _renderOV1(pps) {
    this.trackOV1.innerHTML = "";
    const frag = document.createDocumentFragment();

    const renderCls = store.videoClips.length
      ? store.isPreviewRendered()
        ? " is-rendered"
        : " needs-render"
      : "";

    for (const ov of store.overlays) {
      const media = ov.media_id ? store.media[ov.media_id] : null;
      const el = document.createElement("div");
      const isSel = store.selected?.kind === "ov" && store.selected.id === ov.id;
      const widthPx = Math.max(24, ov.duration * pps);
      el.className = `tl-clip ov${renderCls}${isSel ? " selected" : ""}`;
      el.dataset.clipKey = `ov_${ov.id}`;
      el.style.left = `${ov.start * pps}px`;
      el.style.width = `${widthPx}px`;

      const wave = document.createElement("canvas");
      wave.className = "clip-waveform";
      wave.dataset.waveKey = `ov_${ov.id}`;
      if (ov.kind === "video" && media) {
        const tStart = ov.trim_start || 0;
        const tEnd = Math.min(media.duration || tStart + ov.duration, tStart + ov.duration);
        this._drawClipWaveform(
          wave,
          widthPx,
          media,
          tStart,
          tEnd,
          ov.volume,
          ov.muted,
          0,
          0,
          "rgba(103, 232, 249, 0.65)"
        );
      }

      const title = document.createElement("span");
      title.className = "tl-clip-title";
      title.textContent =
        ov.kind === "text" ? `T: ${ov.text || "Teks"}` : media ? media.filename : "Overlay";

      const badge = document.createElement("span");
      badge.className = "tl-clip-badge";
      badge.textContent =
        ov.kind === "video"
          ? ov.muted
            ? `Mute • ${ov.duration.toFixed(1)}s`
            : `${Math.round((ov.volume ?? 1) * 100)}% • ${ov.duration.toFixed(1)}s`
          : `${ov.duration.toFixed(1)}s`;

      const leftH = document.createElement("div");
      leftH.className = "clip-handle left";
      const rightH = document.createElement("div");
      rightH.className = "clip-handle right";

      el.append(wave, leftH, title, badge, rightH);

      el.addEventListener("pointerdown", (ev) => {
        if (this._pinch) return;
        ev.stopPropagation();
        store.selected = { kind: "ov", id: ov.id };
        store.notify("selection");
        const mode = ev.target === leftH ? "left" : ev.target === rightH ? "right" : "move";
        this._startOverlayDrag(ev, ov, mode);
      });

      frag.appendChild(el);
    }

    this.trackOV1.appendChild(frag);
  }

  _renderA1(pps) {
    this.trackA1.innerHTML = "";
    const frag = document.createDocumentFragment();

    const renderCls = store.videoClips.length
      ? store.isPreviewRendered()
        ? " is-rendered"
        : " needs-render"
      : "";

    for (const aclip of store.audioClips) {
      const media = store.media[aclip.media_id];
      const dur = Math.max(0.2, aclip.trim_end - aclip.trim_start);
      const el = document.createElement("div");
      const isSel = store.selected?.kind === "a1" && store.selected.id === aclip.id;
      const widthPx = Math.max(24, dur * pps);
      el.className = `tl-clip aud${renderCls}${isSel ? " selected" : ""}`;
      el.dataset.clipKey = `a1_${aclip.id}`;
      el.style.left = `${aclip.start * pps}px`;
      el.style.width = `${widthPx}px`;

      const wave = document.createElement("canvas");
      wave.className = "clip-waveform";
      wave.dataset.waveKey = `a1_${aclip.id}`;
      this._drawClipWaveform(
        wave,
        widthPx,
        media,
        aclip.trim_start,
        aclip.trim_end,
        aclip.volume,
        aclip.muted,
        aclip.fade_in,
        aclip.fade_out,
        "rgba(110, 231, 183, 0.72)"
      );

      const title = document.createElement("span");
      title.className = "tl-clip-title";
      title.textContent = media ? media.filename : "Audio";

      const badge = document.createElement("span");
      badge.className = "tl-clip-badge";
      badge.textContent = aclip.muted
        ? "Mute"
        : `${Math.round(aclip.volume * 100)}% • ${dur.toFixed(1)}s`;

      const leftH = document.createElement("div");
      leftH.className = "clip-handle left";
      const rightH = document.createElement("div");
      rightH.className = "clip-handle right";

      el.append(wave, leftH, title, badge, rightH);

      el.addEventListener("pointerdown", (ev) => {
        if (this._pinch) return;
        ev.stopPropagation();
        store.selected = { kind: "a1", id: aclip.id };
        store.notify("selection");
        const mode = ev.target === leftH ? "left" : ev.target === rightH ? "right" : "move";
        this._startAudioDrag(ev, aclip, mode);
      });

      frag.appendChild(el);
    }

    this.trackA1.appendChild(frag);
  }

  _drawClipWaveform(
    canvas,
    widthPx,
    media,
    trimStart,
    trimEnd,
    volume,
    muted,
    fadeIn,
    fadeOut,
    baseColor
  ) {
    const cw = Math.max(20, Math.round(widthPx));
    const ch = 40;
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, cw, ch);

    if (!media || !media.peaks || !media.peaks.length || !media.duration) return;

    const peaks = media.peaks;
    const totalDur = Math.max(0.1, media.duration);
    const clipDur = Math.max(0.1, trimEnd - trimStart);
    const vol = muted ? 0 : Math.max(0, Number(volume ?? 1));

    const step = 3;
    const barW = 2;
    const bars = Math.max(4, Math.floor((cw - 4) / step));

    for (let i = 0; i < bars; i++) {
      const frac = i / Math.max(1, bars - 1);
      const tLocal = frac * clipDur;
      const tSrc = Math.min(totalDur, Math.max(0, trimStart + tLocal));
      const pIdx = Math.min(
        peaks.length - 1,
        Math.max(0, Math.floor((tSrc / totalDur) * (peaks.length - 1)))
      );
      const rawPeak = peaks[pIdx] || 0;

      let env = vol;
      if (env > 0) {
        if (fadeIn > 0.02 && tLocal < fadeIn) {
          env *= Math.max(0, tLocal / fadeIn);
        }
        if (fadeOut > 0.02 && tLocal > clipDur - fadeOut) {
          env *= Math.max(0, (clipDur - tLocal) / fadeOut);
        }
      }

      const shaped = rawPeak > 0.002 ? Math.pow(rawPeak, 0.55) : 0;
      const scaled = shaped * env;
      const barH =
        env <= 0.001
          ? 1
          : Math.max(2, Math.min(ch - 2, scaled * (ch * 0.54)));

      ctx.fillStyle = rawPeak * env > 1.0 ? "rgba(251, 191, 36, 0.9)" : baseColor;
      ctx.fillRect(2 + i * step, ch - barH, barW, barH);
    }
  }

  redrawClipWaveform(kind, id) {
    const key = `${kind}_${id}`;
    const canvas = this.canvasEl.querySelector(`canvas[data-wave-key="${key}"]`);
    const clipEl = this.canvasEl.querySelector(`.tl-clip[data-clip-key="${key}"]`);
    if (!canvas || !clipEl) return;
    const badge = clipEl.querySelector(".tl-clip-badge");
    const widthPx = clipEl.getBoundingClientRect().width || parseFloat(clipEl.style.width) || 60;

    if (kind === "v1") {
      const clip = store.videoClips.find((c) => c.id === id);
      if (!clip) return;
      const dur = Math.max(0.1, clip.trim_end - clip.trim_start);
      this._drawClipWaveform(
        canvas,
        widthPx,
        store.media[clip.media_id],
        clip.trim_start,
        clip.trim_end,
        clip.volume,
        clip.muted,
        clip.fade_in,
        clip.fade_out,
        "rgba(165, 180, 252, 0.65)"
      );
      if (badge) {
        badge.textContent = clip.muted
          ? "Mute"
          : `${Math.round(clip.volume * 100)}% • ${dur.toFixed(1)}s`;
      }
    } else if (kind === "ov") {
      const ov = store.overlays.find((o) => o.id === id);
      if (!ov || ov.kind !== "video") return;
      const m = store.media[ov.media_id];
      const tStart = ov.trim_start || 0;
      const tEnd = Math.min(m?.duration || tStart + ov.duration, tStart + ov.duration);
      this._drawClipWaveform(
        canvas,
        widthPx,
        m,
        tStart,
        tEnd,
        ov.volume,
        ov.muted,
        0,
        0,
        "rgba(103, 232, 249, 0.65)"
      );
      if (badge) {
        badge.textContent = ov.muted
          ? `Mute • ${ov.duration.toFixed(1)}s`
          : `${Math.round((ov.volume ?? 1) * 100)}% • ${ov.duration.toFixed(1)}s`;
      }
    } else if (kind === "a1") {
      const aclip = store.audioClips.find((a) => a.id === id);
      if (!aclip) return;
      const dur = Math.max(0.2, aclip.trim_end - aclip.trim_start);
      this._drawClipWaveform(
        canvas,
        widthPx,
        store.media[aclip.media_id],
        aclip.trim_start,
        aclip.trim_end,
        aclip.volume,
        aclip.muted,
        aclip.fade_in,
        aclip.fade_out,
        "rgba(110, 231, 183, 0.72)"
      );
      if (badge) {
        badge.textContent = aclip.muted
          ? "Mute"
          : `${Math.round(aclip.volume * 100)}% • ${dur.toFixed(1)}s`;
      }
    }
  }

  _clientXToTime(clientX, clampToTotal = true) {
    const rect = this.canvasEl.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left);
    const t = x / this._pxPerSec();
    if (!clampToTotal) return Math.max(0, t);
    const total = store.getTotalDuration();
    return Math.max(0, Math.min(total, t));
  }

  _isOverTrack(trackEl, clientY, pad = 6) {
    const r = trackEl.getBoundingClientRect();
    return clientY >= r.top - pad && clientY <= r.bottom + pad;
  }

  _clearDropHighlights() {
    this.trackV1.classList.remove("drop-target-active");
    this.trackOV1.classList.remove("drop-target-active");
    this.trackA1.classList.remove("drop-target-active");
  }

  _showGhost(text, clientX, clientY) {
    if (!this._ghostEl) {
      this._ghostEl = document.createElement("div");
      this._ghostEl.className = "drag-ghost";
      document.body.appendChild(this._ghostEl);
    }
    this._ghostEl.textContent = text;
    this._ghostEl.style.left = `${clientX + 12}px`;
    this._ghostEl.style.top = `${clientY - 18}px`;
  }

  _removeGhost() {
    if (this._ghostEl) {
      this._ghostEl.remove();
      this._ghostEl = null;
    }
  }

  _setupMediaDropTargets() {
    const bindTrack = (trackEl, allowedTypes, onDropMedia) => {
      trackEl.addEventListener("dragover", (ev) => {
        if (!ev.dataTransfer?.types.includes("application/x-wahid-media")) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
        trackEl.classList.add("drop-target-active");
      });
      trackEl.addEventListener("dragleave", () => {
        trackEl.classList.remove("drop-target-active");
      });
      trackEl.addEventListener("drop", (ev) => {
        trackEl.classList.remove("drop-target-active");
        const raw = ev.dataTransfer?.getData("application/x-wahid-media");
        if (!raw) return;
        ev.preventDefault();
        try {
          const { mediaId, mediaType } = JSON.parse(raw);
          if (!allowedTypes.includes(mediaType)) {
            if (this.onToast) {
              this.onToast(`Format ${mediaType} tidak bisa ditaruh di track ini.`, "error");
            }
            return;
          }
          const dropTime = this._clientXToTime(ev.clientX, false);
          onDropMedia(mediaId, dropTime);
        } catch {
          // ignore malformed drop
        }
      });
    };

    bindTrack(this.trackOV1, ["video", "image"], (mediaId, dropTime) => {
      store.addOverlayFromMedia(mediaId, dropTime);
      if (this.onToast) this.onToast("Media ditambahkan ke Overlay", "success");
    });

    bindTrack(this.trackV1, ["video"], (mediaId) => {
      store.addVideoClip(mediaId);
      if (this.onToast) this.onToast("Video ditambahkan ke Timeline V1", "success");
    });

    bindTrack(this.trackA1, ["audio"], (mediaId, dropTime) => {
      store.addAudioClip(mediaId, dropTime);
      if (this.onToast) this.onToast("Audio ditambahkan ke Track A1", "success");
    });
  }

  _setupScrub() {
    const startScrub = (ev) => {
      if (this._pinch) return;
      const wasPlaying = this.preview.isPlaying;
      if (wasPlaying) {
        this.preview.pause();
      }
      this._drag = { type: "scrub", wasPlaying };
      store.playhead = this._clientXToTime(ev.clientX);
      this.updatePlayheadPosition();
      this.preview.render();
      if (this.onScrub) this.onScrub(store.playhead);
    };

    this.rulerEl.addEventListener("pointerdown", startScrub);
    const handle = this.playheadEl.querySelector(".playhead-handle");
    if (handle) {
      handle.addEventListener("pointerdown", (ev) => {
        ev.stopPropagation();
        startScrub(ev);
      });
    }
  }

  _applyZoomAround(newZoom, viewportX) {
    const clamped = Math.max(15, Math.min(220, Math.round(newZoom)));
    const oldZoom = store.zoom;
    if (clamped === oldZoom) return;

    const anchorTime = (this.scrollEl.scrollLeft + viewportX) / oldZoom;
    store.zoom = clamped;
    if (this.zoomSliderEl) {
      this.zoomSliderEl.value = String(Math.min(220, Math.max(15, clamped)));
    }
    this.render();
    this.scrollEl.scrollLeft = Math.max(0, anchorTime * clamped - viewportX);
  }

  _setupPinchZoom() {
    const dist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    this.scrollEl.addEventListener(
      "touchstart",
      (ev) => {
        if (ev.touches.length === 2) {
          ev.preventDefault();
          this._drag = null;
          this._removeGhost();
          this._clearDropHighlights();
          const rect = this.scrollEl.getBoundingClientRect();
          const midX = (ev.touches[0].clientX + ev.touches[1].clientX) / 2 - rect.left;
          this._pinch = {
            startDist: Math.max(10, dist(ev.touches[0], ev.touches[1])),
            startZoom: store.zoom,
            midX,
          };
        }
      },
      { passive: false }
    );

    this.scrollEl.addEventListener(
      "touchmove",
      (ev) => {
        if (ev.touches.length === 2 && this._pinch) {
          ev.preventDefault();
          const curDist = dist(ev.touches[0], ev.touches[1]);
          const scale = curDist / this._pinch.startDist;
          const rect = this.scrollEl.getBoundingClientRect();
          const midX = (ev.touches[0].clientX + ev.touches[1].clientX) / 2 - rect.left;
          this._applyZoomAround(this._pinch.startZoom * scale, midX);
        }
      },
      { passive: false }
    );

    const endPinch = (ev) => {
      if (!ev.touches || ev.touches.length < 2) {
        this._pinch = null;
      }
    };
    this.scrollEl.addEventListener("touchend", endPinch);
    this.scrollEl.addEventListener("touchcancel", endPinch);

    // Trackpad pinch / Ctrl+Wheel zoom on desktop
    this.scrollEl.addEventListener(
      "wheel",
      (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        const rect = this.scrollEl.getBoundingClientRect();
        const vx = ev.clientX - rect.left;
        const factor = ev.deltaY < 0 ? 1.12 : 0.89;
        this._applyZoomAround(store.zoom * factor, vx);
      },
      { passive: false }
    );
  }

  _startV1Drag(ev, seg, label) {
    const pointerOffsetSec = Math.max(0, this._clientXToTime(ev.clientX, false) - seg.start);
    this._drag = {
      type: "v1-drag",
      clip: seg.clip,
      origIndex: seg.index,
      label,
      startX: ev.clientX,
      startY: ev.clientY,
      pointerOffsetSec,
      started: false,
    };
  }

  _startV1Trim(ev, clip, side) {
    const media = store.media[clip.media_id];
    if (!media) return;
    store.pushHistory();
    store.selected = { kind: "v1", id: clip.id };
    this._drag = {
      type: "v1-trim",
      clip,
      side,
      startX: ev.clientX,
      origStart: clip.trim_start,
      origEnd: clip.trim_end,
      maxDur: media.duration,
    };
  }

  _startOverlayDrag(ev, ov, mode) {
    store.pushHistory();
    const media = ov.media_id ? store.media[ov.media_id] : null;
    this._drag = {
      type: "ov-drag",
      ov,
      mode,
      startX: ev.clientX,
      startY: ev.clientY,
      origStart: ov.start,
      origDur: ov.duration,
      origTrimStart: ov.trim_start,
      maxVideoDur: ov.kind === "video" && media ? media.duration : 600,
    };
  }

  _startAudioDrag(ev, aclip, mode) {
    const media = store.media[aclip.media_id];
    if (!media) return;
    store.pushHistory();
    this._drag = {
      type: "a1-drag",
      aclip,
      mode,
      startX: ev.clientX,
      origStart: aclip.start,
      origTrimStart: aclip.trim_start,
      origTrimEnd: aclip.trim_end,
      maxDur: media.duration,
    };
  }

  _setupGlobalPointer() {
    window.addEventListener("pointermove", (ev) => {
      if (!this._drag || this._pinch) return;
      const d = this._drag;
      const dt = (ev.clientX - d.startX) / this._pxPerSec();

      if (d.type === "scrub") {
        store.playhead = this._clientXToTime(ev.clientX);
        this.updatePlayheadPosition();
        this.preview.render();
        if (this.onScrub) this.onScrub(store.playhead);
      } else if (d.type === "v1-drag") {
        const distMoved = Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY);
        if (!d.started && distMoved > 6) {
          d.started = true;
        }
        if (!d.started) return;

        this._clearDropHighlights();
        const overOV1 = this._isOverTrack(this.trackOV1, ev.clientY);
        const overV1 = !overOV1 && this._isOverTrack(this.trackV1, ev.clientY);

        if (overOV1) {
          this.trackOV1.classList.add("drop-target-active");
          const dropT = Math.max(0, this._clientXToTime(ev.clientX, false) - d.pointerOffsetSec);
          this._showGhost(`Lepas ke Overlay @ ${dropT.toFixed(1)}s`, ev.clientX, ev.clientY);
        } else if (overV1) {
          this.trackV1.classList.add("drop-target-active");
          this._showGhost(`Pindah posisi: ${d.label}`, ev.clientX, ev.clientY);
        } else {
          this._showGhost(`Seret ke Track Overlay (OV): ${d.label}`, ev.clientX, ev.clientY);
        }
      } else if (d.type === "v1-trim") {
        if (d.side === "left") {
          const nextStart = Math.max(0, Math.min(d.origEnd - 0.2, d.origStart + dt));
          d.clip.trim_start = Number(nextStart.toFixed(2));
        } else {
          const nextEnd = Math.min(d.maxDur, Math.max(d.origStart + 0.2, d.origEnd + dt));
          d.clip.trim_end = Number(nextEnd.toFixed(2));
        }
        this.render();
        this.preview.render();
      } else if (d.type === "ov-drag") {
        if (d.mode === "move") {
          this._clearDropHighlights();
          if (d.ov.kind === "video" && this._isOverTrack(this.trackV1, ev.clientY)) {
            this.trackV1.classList.add("drop-target-active");
            this._showGhost("Lepas ke Video Utama (V1)", ev.clientX, ev.clientY);
          } else {
            this._removeGhost();
            d.ov.start = Number(Math.max(0, d.origStart + dt).toFixed(2));
            this.render();
            this.preview.render();
          }
        } else if (d.mode === "right") {
          const maxPossible =
            d.ov.kind === "video" ? d.maxVideoDur - d.ov.trim_start : 600;
          d.ov.duration = Number(
            Math.max(0.3, Math.min(maxPossible, d.origDur + dt)).toFixed(2)
          );
          this.render();
          this.preview.render();
        } else if (d.mode === "left") {
          const clampedDt = Math.min(d.origDur - 0.3, Math.max(-d.origStart, dt));
          d.ov.start = Number((d.origStart + clampedDt).toFixed(2));
          d.ov.duration = Number((d.origDur - clampedDt).toFixed(2));
          this.render();
          this.preview.render();
        }
      } else if (d.type === "a1-drag") {
        if (d.mode === "move") {
          d.aclip.start = Number(Math.max(0, d.origStart + dt).toFixed(2));
        } else if (d.mode === "right") {
          d.aclip.trim_end = Number(
            Math.min(d.maxDur, Math.max(d.origTrimStart + 0.3, d.origTrimEnd + dt)).toFixed(2)
          );
        } else if (d.mode === "left") {
          const nextTrimStart = Math.max(
            0,
            Math.min(d.origTrimEnd - 0.3, d.origTrimStart + dt)
          );
          const diff = nextTrimStart - d.origTrimStart;
          d.aclip.trim_start = Number(nextTrimStart.toFixed(2));
          d.aclip.start = Number(Math.max(0, d.origStart + diff).toFixed(2));
        }
        this.render();
      }
    });

    const endDrag = (ev) => {
      if (!this._drag) return;
      const d = this._drag;
      this._drag = null;
      this._removeGhost();
      this._clearDropHighlights();

      if (d.type === "scrub") {
        if (d.wasPlaying) {
          this.preview.play();
          if (this.onScrubEnd) this.onScrubEnd();
        }
        return;
      }

      if (d.type === "v1-drag") {
        if (!d.started) {
          store.selected = { kind: "v1", id: d.clip.id };
          store.notify("selection");
          return;
        }
        if (ev && this._isOverTrack(this.trackOV1, ev.clientY)) {
          const dropT = Math.max(0, this._clientXToTime(ev.clientX, false) - d.pointerOffsetSec);
          store.moveVideoClipToOverlay(d.clip.id, dropT);
          if (this.onToast) this.onToast("Klip dipindahkan ke Overlay", "success");
          return;
        }
        if (ev && this._isOverTrack(this.trackV1, ev.clientY)) {
          const dropT = this._clientXToTime(ev.clientX, false);
          const { segments } = store.computeTimelineSegments();
          let targetIdx = segments.length - 1;
          for (let i = 0; i < segments.length; i++) {
            const mid = (segments[i].start + segments[i].end) / 2;
            if (dropT < mid) {
              targetIdx = i;
              break;
            }
          }
          if (!store.reorderVideoClipToIndex(d.clip.id, targetIdx)) {
            store.selected = { kind: "v1", id: d.clip.id };
            store.notify("selection");
          }
          return;
        }
        return;
      }

      if (d.type === "ov-drag" && d.mode === "move" && d.ov.kind === "video") {
        if (ev && this._isOverTrack(this.trackV1, ev.clientY)) {
          store.moveOverlayToVideoClip(d.ov.id);
          if (this.onToast) this.onToast("Overlay dipindahkan ke Video Utama (V1)", "success");
          return;
        }
      }

      store.clampPlayhead();
      store.notify("timeline-edit");
    };
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
  }
}
