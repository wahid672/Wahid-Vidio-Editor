const ACTIVE_PROJECT_KEY = "wahid_active_project_id_v1";

export const TRANSITION_OPTIONS = [
  { id: "none", label: "Tanpa Transisi" },
  { id: "fade", label: "Crossfade" },
  { id: "fadeblack", label: "Fade Hitam" },
  { id: "slideleft", label: "Geser Kiri" },
  { id: "slideright", label: "Geser Kanan" },
  { id: "wipeleft", label: "Wipe Kiri" },
  { id: "wiperight", label: "Wipe Kanan" },
  { id: "circleopen", label: "Circle Zoom" },
];

export function uid(prefix = "id") {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export function formatTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
}

class EditorStore {
  constructor() {
    this.projectId = null;
    this.media = {};
    this.projectName = "Proyek_Video";
    this.aspectRatio = "16:9";
    this.videoClips = [];
    this.overlays = [];
    this.audioClips = [];
    this.renderedHash = null;
    this.renderedPreviewUrl = null;
    this.playhead = 0;
    this.zoom = 48;
    this.selected = null; // { kind: 'v1' | 'ov' | 'a1' | 'trans', id }
    this.masterMuted = false;

    this._undoStack = [];
    this._redoStack = [];
    this._listeners = new Set();
  }

  computeTimelineHash() {
    const raw = JSON.stringify({
      aspectRatio: this.aspectRatio,
      videoClips: this.videoClips,
      overlays: this.overlays,
      audioClips: this.audioClips,
    });
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  isPreviewRendered() {
    return Boolean(
      this.videoClips.length > 0 &&
        this.renderedPreviewUrl &&
        this.renderedHash &&
        this.renderedHash === this.computeTimelineHash()
    );
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  notify(reason = "update") {
    for (const fn of this._listeners) {
      fn(reason);
    }
  }

  _snapshot() {
    return JSON.stringify({
      projectName: this.projectName,
      aspectRatio: this.aspectRatio,
      videoClips: this.videoClips,
      overlays: this.overlays,
      audioClips: this.audioClips,
    });
  }

  pushHistory() {
    this._undoStack.push(this._snapshot());
    if (this._undoStack.length > 40) {
      this._undoStack.shift();
    }
    this._redoStack = [];
  }

  canUndo() {
    return this._undoStack.length > 0;
  }

  canRedo() {
    return this._redoStack.length > 0;
  }

  undo() {
    if (!this.canUndo()) return false;
    this._redoStack.push(this._snapshot());
    const prev = JSON.parse(this._undoStack.pop());
    this._applySnapshot(prev);
    this.notify("history");
    return true;
  }

  redo() {
    if (!this.canRedo()) return false;
    this._undoStack.push(this._snapshot());
    const next = JSON.parse(this._redoStack.pop());
    this._applySnapshot(next);
    this.notify("history");
    return true;
  }

  _applySnapshot(snap) {
    this.projectName = snap.projectName || "Proyek_Video";
    this.aspectRatio = snap.aspectRatio || "16:9";
    this.videoClips = snap.videoClips || [];
    this.overlays = snap.overlays || [];
    this.audioClips = snap.audioClips || [];
    this.clampPlayhead();
    if (this.selected && !this._selectionExists(this.selected)) {
      this.selected = null;
    }
  }

  _selectionExists(sel) {
    if (!sel) return false;
    if (sel.kind === "v1" || sel.kind === "trans") {
      return this.videoClips.some((c) => c.id === sel.id);
    }
    if (sel.kind === "ov") {
      return this.overlays.some((o) => o.id === sel.id);
    }
    if (sel.kind === "a1") {
      return this.audioClips.some((a) => a.id === sel.id);
    }
    return false;
  }

  getSavedActiveProjectId() {
    try {
      localStorage.removeItem("wahid_video_editor_project_v1");
      return localStorage.getItem(ACTIVE_PROJECT_KEY);
    } catch {
      return null;
    }
  }

  setSavedActiveProjectId(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_PROJECT_KEY, id);
    } catch {
      // ignore
    }
  }

  loadFromServerPayload(payload) {
    const proj = payload.project;
    this.projectId = proj.id;
    this.projectName = proj.project_name || "Proyek_Video";
    this.aspectRatio = proj.aspect_ratio || "16:9";
    this.videoClips = proj.video_clips || [];
    this.overlays = proj.overlays || [];
    this.audioClips = proj.audio_clips || [];
    this.renderedHash = proj.preview_hash || null;
    this.renderedPreviewUrl = payload.preview_url || null;

    this.media = {};
    for (const m of payload.media || []) {
      this.media[m.id] = m;
    }
    this.pruneMissingMedia();
    this.playhead = 0;
    this.selected = null;
    this._undoStack = [];
    this._redoStack = [];
    this.setSavedActiveProjectId(proj.id);
    this.notify("project-load");
  }

  buildSavePayload() {
    return {
      project_name: this.projectName || "Proyek_Video",
      aspect_ratio: this.aspectRatio || "16:9",
      video_clips: this.videoClips,
      overlays: this.overlays,
      audio_clips: this.audioClips,
      preview_hash: this.renderedHash,
    };
  }

  pruneMissingMedia() {
    const validIds = new Set(Object.keys(this.media));
    this.videoClips = this.videoClips.filter((c) => validIds.has(c.media_id));
    this.overlays = this.overlays.filter(
      (o) => o.kind === "text" || validIds.has(o.media_id)
    );
    this.audioClips = this.audioClips.filter((a) => validIds.has(a.media_id));
    this.clampPlayhead();
  }

  computeTimelineSegments() {
    const segs = [];
    let cursor = 0;
    for (let i = 0; i < this.videoClips.length; i++) {
      const clip = this.videoClips[i];
      const dur = Math.max(0.1, clip.trim_end - clip.trim_start);
      const start = cursor;
      const end = start + dur;

      let transDur = 0;
      const trans = clip.transition_out || { type: "none", duration: 0.6 };
      if (i < this.videoClips.length - 1 && trans.type && trans.type !== "none") {
        const nextClip = this.videoClips[i + 1];
        const nextDur = Math.max(0.1, nextClip.trim_end - nextClip.trim_start);
        transDur = Math.min(trans.duration || 0.6, dur * 0.45, nextDur * 0.45);
        if (transDur < 0.08) transDur = 0;
      }

      segs.push({
        clip,
        index: i,
        start,
        end,
        duration: dur,
        transType: transDur > 0 ? trans.type : "none",
        transDur,
      });

      cursor = end - transDur;
    }
    const totalDuration = segs.length > 0 ? segs[segs.length - 1].end : 0;
    return { segments: segs, totalDuration };
  }

  getTotalDuration() {
    const { totalDuration } = this.computeTimelineSegments();
    let maxOv = 0;
    for (const ov of this.overlays) {
      maxOv = Math.max(maxOv, ov.start + ov.duration);
    }
    return totalDuration > 0 ? totalDuration : maxOv;
  }

  clampPlayhead() {
    const total = this.getTotalDuration();
    this.playhead = Math.max(0, Math.min(this.playhead, total));
  }

  addVideoClip(mediaId) {
    const m = this.media[mediaId];
    if (!m || m.media_type !== "video") return null;
    this.pushHistory();
    const clip = {
      id: uid("v"),
      media_id: mediaId,
      trim_start: 0,
      trim_end: Math.max(0.2, m.duration),
      volume: 1.0,
      muted: false,
      fade_in: 0,
      fade_out: 0,
      transition_out: { type: "none", duration: 0.6 },
    };
    this.videoClips.push(clip);
    this.selected = { kind: "v1", id: clip.id };
    this.notify("clips");
    return clip;
  }

  addOverlayFromMedia(mediaId, atTime = null) {
    const m = this.media[mediaId];
    if (!m || (m.media_type !== "image" && m.media_type !== "video")) return null;
    this.pushHistory();
    const total = this.getTotalDuration();
    const start =
      atTime !== null
        ? Math.max(0, atTime)
        : Math.min(this.playhead, Math.max(0, total - 0.5));
    const defaultDur = m.media_type === "video" ? Math.min(5, m.duration) : 3.5;
    const ov = {
      id: uid("ov"),
      kind: m.media_type,
      media_id: mediaId,
      start: Number(start.toFixed(2)),
      duration: Number(Math.max(0.5, defaultDur).toFixed(2)),
      trim_start: 0,
      x: 0.5,
      y: 0.5,
      scale: 0.35,
      opacity: 1.0,
      volume: 1.0,
      muted: true,
      text: "",
      font_size: 44,
      text_color: "#ffffff",
      bg_color: "#000000",
      bg_opacity: 0.55,
    };
    this.overlays.push(ov);
    this.selected = { kind: "ov", id: ov.id };
    this.notify("overlays");
    return ov;
  }

  addTextOverlay(text = "Judul Video") {
    this.pushHistory();
    const total = this.getTotalDuration();
    const start = total > 0 ? Math.min(this.playhead, Math.max(0, total - 0.5)) : 0;
    const ov = {
      id: uid("ov"),
      kind: "text",
      media_id: null,
      start: Number(start.toFixed(2)),
      duration: 3.5,
      trim_start: 0,
      x: 0.5,
      y: 0.82,
      scale: 0.4,
      opacity: 1.0,
      volume: 1.0,
      muted: true,
      text,
      font_size: 46,
      text_color: "#ffffff",
      bg_color: "#000000",
      bg_opacity: 0.6,
    };
    this.overlays.push(ov);
    this.selected = { kind: "ov", id: ov.id };
    this.notify("overlays");
    return ov;
  }

  addAudioClip(mediaId, atTime = 0) {
    const m = this.media[mediaId];
    if (!m || m.media_type !== "audio") return null;
    this.pushHistory();
    const total = this.getTotalDuration();
    const clip = {
      id: uid("aud"),
      media_id: mediaId,
      start: Number(Math.max(0, atTime).toFixed(2)),
      trim_start: 0,
      trim_end: total > 0 ? Math.min(m.duration, total) : m.duration,
      volume: 0.45,
      muted: false,
      fade_in: 0.5,
      fade_out: 0.8,
    };
    this.audioClips.push(clip);
    this.selected = { kind: "a1", id: clip.id };
    this.notify("audio");
    return clip;
  }

  moveVideoClipToOverlay(clipId, startSec = null) {
    const idx = this.videoClips.findIndex((c) => c.id === clipId);
    if (idx === -1) return null;
    const { segments } = this.computeTimelineSegments();
    const seg = segments.find((s) => s.clip.id === clipId);
    const clip = this.videoClips[idx];
    const dur = Math.max(0.2, clip.trim_end - clip.trim_start);
    const targetStart =
      startSec !== null ? Math.max(0, startSec) : seg ? seg.start : 0;

    this.pushHistory();
    this.videoClips.splice(idx, 1);

    const ov = {
      id: uid("ov"),
      kind: "video",
      media_id: clip.media_id,
      start: Number(targetStart.toFixed(2)),
      duration: Number(dur.toFixed(2)),
      trim_start: Number(clip.trim_start.toFixed(2)),
      x: 0.5,
      y: 0.5,
      scale: 0.4,
      opacity: 1.0,
      volume: clip.volume,
      muted: clip.muted,
      text: "",
      font_size: 44,
      text_color: "#ffffff",
      bg_color: "#000000",
      bg_opacity: 0.55,
    };
    this.overlays.push(ov);
    this.selected = { kind: "ov", id: ov.id };
    this.clampPlayhead();
    this.notify("overlays");
    return ov;
  }

  moveOverlayToVideoClip(ovId) {
    const idx = this.overlays.findIndex((o) => o.id === ovId);
    if (idx === -1) return null;
    const ov = this.overlays[idx];
    if (ov.kind !== "video" || !ov.media_id) return null;
    const m = this.media[ov.media_id];
    const maxDur = m ? m.duration : ov.trim_start + ov.duration;
    const tStart = Math.max(0, Math.min(ov.trim_start || 0, maxDur - 0.1));
    const tEnd = Math.min(maxDur, tStart + Math.max(0.2, ov.duration));

    this.pushHistory();
    this.overlays.splice(idx, 1);
    const clip = {
      id: uid("v"),
      media_id: ov.media_id,
      trim_start: Number(tStart.toFixed(2)),
      trim_end: Number(tEnd.toFixed(2)),
      volume: ov.volume ?? 1.0,
      muted: Boolean(ov.muted),
      fade_in: 0,
      fade_out: 0,
      transition_out: { type: "none", duration: 0.6 },
    };
    this.videoClips.push(clip);
    this.selected = { kind: "v1", id: clip.id };
    this.notify("clips");
    return clip;
  }

  reorderVideoClipToIndex(clipId, targetIdx) {
    const idx = this.videoClips.findIndex((c) => c.id === clipId);
    if (idx === -1) return false;
    const clamped = Math.max(0, Math.min(this.videoClips.length - 1, targetIdx));
    if (idx === clamped) return false;
    this.pushHistory();
    const [item] = this.videoClips.splice(idx, 1);
    this.videoClips.splice(clamped, 0, item);
    this.notify("clips");
    return true;
  }

  splitAtPlayhead() {
    const { segments } = this.computeTimelineSegments();
    const t = this.playhead;

    // Prefer splitting selected V1 clip if playhead inside it, else whichever V1 clip contains t
    let targetSeg = null;
    if (this.selected?.kind === "v1") {
      targetSeg = segments.find(
        (s) => s.clip.id === this.selected.id && t > s.start + 0.15 && t < s.end - 0.15
      );
    }
    if (!targetSeg) {
      targetSeg = segments.find((s) => t > s.start + 0.15 && t < s.end - 0.15);
    }

    if (targetSeg) {
      this.pushHistory();
      const orig = targetSeg.clip;
      const splitOffset = t - targetSeg.start;
      const splitPoint = Number((orig.trim_start + splitOffset).toFixed(3));

      const rightClip = {
        ...JSON.parse(JSON.stringify(orig)),
        id: uid("v"),
        trim_start: splitPoint,
        fade_in: 0,
      };
      orig.trim_end = splitPoint;
      orig.fade_out = 0;
      orig.transition_out = { type: "none", duration: 0.6 };

      this.videoClips.splice(targetSeg.index + 1, 0, rightClip);
      this.selected = { kind: "v1", id: rightClip.id };
      this.notify("clips");
      return true;
    }

    // Also allow splitting selected overlay at playhead
    if (this.selected?.kind === "ov") {
      const ov = this.overlays.find((o) => o.id === this.selected.id);
      if (ov && t > ov.start + 0.15 && t < ov.start + ov.duration - 0.15) {
        this.pushHistory();
        const leftDur = Number((t - ov.start).toFixed(3));
        const rightDur = Number((ov.duration - leftDur).toFixed(3));
        const rightOv = {
          ...JSON.parse(JSON.stringify(ov)),
          id: uid("ov"),
          start: Number(t.toFixed(3)),
          duration: rightDur,
          trim_start: ov.kind === "video" ? Number((ov.trim_start + leftDur).toFixed(3)) : 0,
        };
        ov.duration = leftDur;
        this.overlays.push(rightOv);
        this.selected = { kind: "ov", id: rightOv.id };
        this.notify("overlays");
        return true;
      }
    }

    return false;
  }

  deleteSelected() {
    if (!this.selected) return false;
    const { kind, id } = this.selected;
    if (kind === "v1") {
      const idx = this.videoClips.findIndex((c) => c.id === id);
      if (idx === -1) return false;
      this.pushHistory();
      this.videoClips.splice(idx, 1);
      this.selected = null;
      this.clampPlayhead();
      this.notify("clips");
      return true;
    }
    if (kind === "ov") {
      const idx = this.overlays.findIndex((o) => o.id === id);
      if (idx === -1) return false;
      this.pushHistory();
      this.overlays.splice(idx, 1);
      this.selected = null;
      this.notify("overlays");
      return true;
    }
    if (kind === "a1") {
      const idx = this.audioClips.findIndex((a) => a.id === id);
      if (idx === -1) return false;
      this.pushHistory();
      this.audioClips.splice(idx, 1);
      this.selected = null;
      this.notify("audio");
      return true;
    }
    if (kind === "trans") {
      const clip = this.videoClips.find((c) => c.id === id);
      if (!clip) return false;
      this.pushHistory();
      clip.transition_out = { type: "none", duration: 0.6 };
      this.notify("clips");
      return true;
    }
    return false;
  }

  moveVideoClip(clipId, delta) {
    const idx = this.videoClips.findIndex((c) => c.id === clipId);
    const target = idx + delta;
    if (idx === -1 || target < 0 || target >= this.videoClips.length) return false;
    this.pushHistory();
    const [item] = this.videoClips.splice(idx, 1);
    this.videoClips.splice(target, 0, item);
    this.notify("clips");
    return true;
  }

  clearTimeline() {
    this.pushHistory();
    this.videoClips = [];
    this.overlays = [];
    this.audioClips = [];
    this.selected = null;
    this.playhead = 0;
    this.notify("clear");
  }

  buildExportPayload(exportSettings) {
    return {
      project_name: this.projectName || "Proyek_Video",
      video_clips: this.videoClips,
      overlays: this.overlays,
      audio_clips: this.audioClips,
      export_settings: exportSettings,
    };
  }
}

export const store = new EditorStore();
