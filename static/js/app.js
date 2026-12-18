import { PreviewEngine } from "./preview.js";
import { TRANSITION_OPTIONS, formatTime, store } from "./state.js";
import { TimelineUI } from "./timeline.js";

const $ = (id) => document.getElementById(id);

let activeFilter = "all";
let currentExportJobId = null;
let exportPollTimer = null;
let saveDebounceTimer = null;
let isPreviewRendering = false;
let previewPollTimer = null;

function toast(msg, type = "info") {
  const box = $("toastContainer");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function setMobileTab(tab) {
  document.body.classList.remove(
    "mobile-tab-timeline",
    "mobile-tab-media",
    "mobile-tab-inspector"
  );
  document.body.classList.add(`mobile-tab-${tab}`);
  document.querySelectorAll(".mobile-nav-btn[data-mob-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mobTab === tab);
  });
}

const preview = new PreviewEngine(
  $("previewCanvas"),
  $("previewStageWrap"),
  $("previewStage"),
  $("previewOverlayGuide"),
  $("previewEmptyState")
);

const timeline = new TimelineUI(
  {
    scrollEl: $("timelineScroll"),
    canvasEl: $("timelineCanvas"),
    rulerEl: $("timeRuler"),
    renderBarEl: $("renderStatusBar"),
    trackV1: $("trackV1"),
    trackOV1: $("trackOV1"),
    trackA1: $("trackA1"),
    playheadEl: $("playhead"),
    zoomSliderEl: $("zoomSlider"),
  },
  preview,
  () => {
    if (window.innerWidth < 1024) {
      setMobileTab("inspector");
    }
  },
  toast
);

function updateTimecode() {
  const total = store.getTotalDuration();
  $("timecodeDisplay").textContent = `${formatTime(store.playhead)} / ${formatTime(total)}`;
}

function updateTransportButtons() {
  $("iconPlay").classList.toggle("hidden", preview.isPlaying);
  $("iconPause").classList.toggle("hidden", !preview.isPlaying);
  $("btnUndo").disabled = !store.canUndo();
  $("btnRedo").disabled = !store.canRedo();
  updateRenderButtonUI();
}

function updateRenderButtonUI(progressPct = null) {
  const btn = $("btnRenderPreview");
  const dot = $("renderBtnDot");
  const lbl = $("renderBtnLabel");
  if (!btn || !dot || !lbl) return;

  btn.classList.remove("is-dirty", "is-ready", "is-rendering");
  dot.classList.remove("dirty", "ready", "rendering", "empty");

  if (isPreviewRendering) {
    btn.classList.add("is-rendering");
    dot.classList.add("rendering");
    lbl.textContent =
      progressPct !== null ? `Render ${Math.round(progressPct)}%` : "Merender...";
    return;
  }

  if (!store.videoClips.length) {
    dot.classList.add("empty");
    lbl.textContent = "Render In-Frame";
    return;
  }

  if (store.isPreviewRendered()) {
    btn.classList.add("is-ready");
    dot.classList.add("ready");
    lbl.textContent = "Rendered (Hijau)";
  } else {
    btn.classList.add("is-dirty");
    dot.classList.add("dirty");
    lbl.textContent = "Render In-Frame";
  }
}

function syncAspectStageClass() {
  const stage = $("previewStage");
  stage.classList.remove("ratio-16-9", "ratio-9-16", "ratio-1-1");
  const cls =
    store.aspectRatio === "9:16"
      ? "ratio-9-16"
      : store.aspectRatio === "1:1"
      ? "ratio-1-1"
      : "ratio-16-9";
  stage.classList.add(cls);
  $("aspectRatioSelect").value = store.aspectRatio;
  $("projectNameInput").value = store.projectName;
  preview.fitStage();
}

preview.onPlayheadTick = () => {
  timeline.updatePlayheadPosition();
  updateTimecode();
};

timeline.onScrub = () => {
  updateTimecode();
};
timeline.onScrubEnd = () => {
  updateTransportButtons();
};

preview.onOverlayMoved = (ov) => {
  const xInput = document.querySelector("[data-insp-ov-x]");
  const yInput = document.querySelector("[data-insp-ov-y]");
  if (xInput) xInput.value = Math.round(ov.x * 100);
  if (yInput) yInput.value = Math.round(ov.y * 100);
  const xVal = document.querySelector("[data-insp-ov-x-val]");
  const yVal = document.querySelector("[data-insp-ov-y-val]");
  if (xVal) xVal.textContent = `${Math.round(ov.x * 100)}%`;
  if (yVal) yVal.textContent = `${Math.round(ov.y * 100)}%`;
};

function renderMediaList() {
  const container = $("mediaList");
  const items = Object.values(store.media).filter(
    (m) => activeFilter === "all" || m.media_type === activeFilter
  );

  if (!items.length) {
    container.innerHTML =
      '<div class="empty-hint">Belum ada media pada kategori ini. Upload video, gambar, atau audio.</div>';
    return;
  }

  container.innerHTML = "";
  const frag = document.createDocumentFragment();

  for (const m of items) {
    const card = document.createElement("div");
    card.className = "media-card";
    card.draggable = true;
    card.title = "Seret ke Timeline atau Overlay";
    card.addEventListener("dragstart", (ev) => {
      ev.dataTransfer.effectAllowed = "copy";
      ev.dataTransfer.setData(
        "application/x-wahid-media",
        JSON.stringify({ mediaId: m.id, mediaType: m.media_type })
      );
    });

    const thumb = document.createElement("div");
    thumb.className = "media-thumb";
    if (m.thumb_url) {
      const img = document.createElement("img");
      img.src = m.thumb_url;
      img.alt = m.filename;
      thumb.appendChild(img);
    } else {
      thumb.textContent = m.media_type === "audio" ? "AUDIO" : m.media_type.toUpperCase();
    }

    const meta = document.createElement("div");
    meta.className = "media-meta";
    const nameEl = document.createElement("div");
    nameEl.className = "media-name";
    nameEl.title = m.filename;
    nameEl.textContent = m.filename;

    const subEl = document.createElement("div");
    subEl.className = "media-sub";
    const resStr = m.width ? `${m.width}×${m.height} • ` : "";
    subEl.textContent = `${resStr}${m.duration.toFixed(1)}s`;
    meta.append(nameEl, subEl);

    const actions = document.createElement("div");
    actions.className = "media-card-actions";

    if (m.media_type === "video") {
      const btnAddV1 = document.createElement("button");
      btnAddV1.className = "mini-btn primary";
      btnAddV1.textContent = "+ Timeline";
      btnAddV1.onclick = () => {
        store.addVideoClip(m.id);
        if (window.innerWidth < 1024) setMobileTab("timeline");
        toast("Video ditambahkan ke Timeline");
      };

      const btnAddOv = document.createElement("button");
      btnAddOv.className = "mini-btn accent-cyan";
      btnAddOv.textContent = "+ Overlay";
      btnAddOv.onclick = () => {
        store.addOverlayFromMedia(m.id);
        if (window.innerWidth < 1024) setMobileTab("timeline");
        toast("Video ditambahkan sebagai Overlay");
      };
      actions.append(btnAddV1, btnAddOv);
    } else if (m.media_type === "image") {
      const btnAddOv = document.createElement("button");
      btnAddOv.className = "mini-btn accent-cyan";
      btnAddOv.textContent = "+ Overlay";
      btnAddOv.onclick = () => {
        store.addOverlayFromMedia(m.id);
        if (window.innerWidth < 1024) setMobileTab("timeline");
        toast("Gambar ditambahkan ke Overlay");
      };
      actions.append(btnAddOv);
    } else if (m.media_type === "audio") {
      const btnAddAud = document.createElement("button");
      btnAddAud.className = "mini-btn primary";
      btnAddAud.textContent = "+ Track Audio";
      btnAddAud.onclick = () => {
        store.addAudioClip(m.id);
        if (window.innerWidth < 1024) setMobileTab("timeline");
        toast("Audio ditambahkan ke Track A1");
      };
      actions.append(btnAddAud);
    }

    const btnDel = document.createElement("button");
    btnDel.className = "mini-btn danger";
    btnDel.textContent = "Hapus";
    btnDel.onclick = async () => {
      if (!store.projectId) return;
      try {
        const res = await fetch(`/api/projects/${store.projectId}/media/${m.id}`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error("Gagal menghapus media");
        delete store.media[m.id];
        store.pruneMissingMedia();
        store.notify("media");
        toast("Media dihapus dari folder proyek");
      } catch (err) {
        toast(err.message, "error");
      }
    };
    actions.append(btnDel);

    card.append(thumb, meta, actions);
    frag.appendChild(card);
  }

  container.appendChild(frag);
}

function renderInspector() {
  const body = $("inspectorBody");
  const titleEl = $("inspectorTitle");
  const sel = store.selected;

  if (!sel) {
    titleEl.textContent = "Inspector";
    body.innerHTML =
      '<div class="empty-hint">Pilih klip video, overlay, transisi, atau audio di timeline untuk mengatur properti.</div>';
    return;
  }

  if (sel.kind === "v1") {
    const clip = store.videoClips.find((c) => c.id === sel.id);
    if (!clip) {
      store.selected = null;
      return renderInspector();
    }
    const media = store.media[clip.media_id];
    const maxDur = media ? media.duration : 60;
    titleEl.textContent = "Klip Video (V1)";

    body.innerHTML = `
      <div class="insp-group">
        <div class="insp-group-title">Pemotongan (Trim)</div>
        <div class="field-row">
          <label class="field">
            <span>Mulai (detik)</span>
            <input id="inspTrimStart" type="number" step="0.1" min="0" max="${(clip.trim_end - 0.1).toFixed(2)}" value="${clip.trim_start.toFixed(2)}" />
          </label>
          <label class="field">
            <span>Akhir (detik)</span>
            <input id="inspTrimEnd" type="number" step="0.1" min="${(clip.trim_start + 0.1).toFixed(2)}" max="${maxDur.toFixed(2)}" value="${clip.trim_end.toFixed(2)}" />
          </label>
        </div>
        <div class="field-head"><span>Durasi klip</span><span class="field-val">${(clip.trim_end - clip.trim_start).toFixed(2)} dtk</span></div>
      </div>

      <div class="insp-group">
        <div class="insp-group-title">Volume & Audio</div>
        <label class="field">
          <div class="field-head"><span>Volume</span><span id="inspVolVal" class="field-val">${Math.round(clip.volume * 100)}%</span></div>
          <input id="inspVol" type="range" min="0" max="200" value="${Math.round(clip.volume * 100)}" />
        </label>
        <label class="field" style="flex-direction:row;align-items:center;gap:8px;">
          <input id="inspMute" type="checkbox" ${clip.muted ? "checked" : ""} />
          <span>Bisukan Audio Klip (Mute)</span>
        </label>
        <div class="field-row">
          <label class="field">
            <div class="field-head"><span>Fade In</span><span id="inspFiVal" class="field-val">${clip.fade_in.toFixed(1)}s</span></div>
            <input id="inspFi" type="range" min="0" max="5" step="0.1" value="${clip.fade_in}" />
          </label>
          <label class="field">
            <div class="field-head"><span>Fade Out</span><span id="inspFoVal" class="field-val">${clip.fade_out.toFixed(1)}s</span></div>
            <input id="inspFo" type="range" min="0" max="5" step="0.1" value="${clip.fade_out}" />
          </label>
        </div>
      </div>

      <div class="insp-group">
        <div class="insp-group-title">Urutan & Aksi</div>
        <div class="insp-actions-row">
          <button id="inspMoveLeft" class="mini-btn">← Geser Kiri</button>
          <button id="inspMoveRight" class="mini-btn">Geser Kanan →</button>
          <button id="inspSplitBtn" class="mini-btn primary">Potong di Playhead</button>
          <button id="inspToOverlayBtn" class="mini-btn accent-cyan">Jadikan Overlay</button>
          <button id="inspDeleteBtn" class="mini-btn danger">Hapus Klip</button>
        </div>
      </div>
    `;

    $("inspTrimStart").onchange = (e) => {
      store.pushHistory();
      const val = Math.max(0, Math.min(clip.trim_end - 0.1, parseFloat(e.target.value) || 0));
      clip.trim_start = Number(val.toFixed(2));
      store.notify("clips");
    };
    $("inspTrimEnd").onchange = (e) => {
      store.pushHistory();
      const val = Math.min(maxDur, Math.max(clip.trim_start + 0.1, parseFloat(e.target.value) || maxDur));
      clip.trim_end = Number(val.toFixed(2));
      store.notify("clips");
    };
    $("inspVol").oninput = (e) => {
      clip.volume = Number(e.target.value) / 100;
      $("inspVolVal").textContent = `${e.target.value}%`;
      timeline.redrawClipWaveform("v1", clip.id);
      preview.render();
    };
    $("inspVol").onchange = () => store.notify("clips");
    $("inspMute").onchange = (e) => {
      store.pushHistory();
      clip.muted = e.target.checked;
      store.notify("clips");
    };
    $("inspFi").oninput = (e) => {
      clip.fade_in = parseFloat(e.target.value);
      $("inspFiVal").textContent = `${clip.fade_in.toFixed(1)}s`;
      timeline.redrawClipWaveform("v1", clip.id);
    };
    $("inspFi").onchange = () => store.notify("clips");
    $("inspFo").oninput = (e) => {
      clip.fade_out = parseFloat(e.target.value);
      $("inspFoVal").textContent = `${clip.fade_out.toFixed(1)}s`;
      timeline.redrawClipWaveform("v1", clip.id);
    };
    $("inspFo").onchange = () => store.notify("clips");
    $("inspMoveLeft").onclick = () => store.moveVideoClip(clip.id, -1);
    $("inspMoveRight").onclick = () => store.moveVideoClip(clip.id, 1);
    $("inspSplitBtn").onclick = () => {
      if (!store.splitAtPlayhead()) {
        toast("Posisikan playhead di tengah klip untuk memotong.", "error");
      }
    };
    $("inspToOverlayBtn").onclick = () => {
      store.moveVideoClipToOverlay(clip.id);
      toast("Klip dipindahkan ke Overlay", "success");
    };
    $("inspDeleteBtn").onclick = () => store.deleteSelected();
    return;
  }

  if (sel.kind === "ov") {
    const ov = store.overlays.find((o) => o.id === sel.id);
    if (!ov) {
      store.selected = null;
      return renderInspector();
    }
    titleEl.textContent = ov.kind === "text" ? "Overlay Teks" : `Overlay ${ov.kind === "video" ? "Video" : "Gambar"}`;

    const textSection =
      ov.kind === "text"
        ? `
      <div class="insp-group">
        <div class="insp-group-title">Konten Teks</div>
        <label class="field">
          <span>Teks</span>
          <textarea id="inspOvText" rows="2">${ov.text || ""}</textarea>
        </label>
        <label class="field">
          <div class="field-head"><span>Ukuran Font</span><span id="inspFontVal" class="field-val">${ov.font_size}px</span></div>
          <input id="inspFontSize" type="range" min="16" max="140" value="${ov.font_size}" />
        </label>
        <div class="field-row">
          <label class="field">
            <span>Warna Teks</span>
            <input id="inspTextColor" type="color" value="${ov.text_color}" />
          </label>
          <label class="field">
            <span>Warna Latar</span>
            <input id="inspBgColor" type="color" value="${ov.bg_color}" />
          </label>
        </div>
        <label class="field">
          <div class="field-head"><span>Opasitas Latar</span><span id="inspBgOpVal" class="field-val">${Math.round(ov.bg_opacity * 100)}%</span></div>
          <input id="inspBgOp" type="range" min="0" max="100" value="${Math.round(ov.bg_opacity * 100)}" />
        </label>
      </div>`
        : `
      <div class="insp-group">
        <div class="insp-group-title">Ukuran & Media</div>
        <label class="field">
          <div class="field-head"><span>Skala (Lebar)</span><span id="inspOvScaleVal" class="field-val">${Math.round(ov.scale * 100)}%</span></div>
          <input id="inspOvScale" type="range" min="10" max="120" value="${Math.round(ov.scale * 100)}" />
        </label>
        ${
          ov.kind === "video"
            ? `
          <label class="field">
            <div class="field-head"><span>Volume Overlay</span><span id="inspOvVolVal" class="field-val">${Math.round(ov.volume * 100)}%</span></div>
            <input id="inspOvVol" type="range" min="0" max="200" value="${Math.round(ov.volume * 100)}" />
          </label>
          <label class="field" style="flex-direction:row;align-items:center;gap:8px;">
            <input id="inspOvMute" type="checkbox" ${ov.muted ? "checked" : ""} />
            <span>Bisukan Video Overlay</span>
          </label>`
            : ""
        }
      </div>`;

    body.innerHTML = `
      <div class="insp-group">
        <div class="insp-group-title">Waktu Tampil</div>
        <div class="field-row">
          <label class="field">
            <span>Mulai (dtk)</span>
            <input id="inspOvStart" type="number" step="0.1" min="0" value="${ov.start.toFixed(2)}" />
          </label>
          <label class="field">
            <span>Durasi (dtk)</span>
            <input id="inspOvDur" type="number" step="0.1" min="0.2" value="${ov.duration.toFixed(2)}" />
          </label>
        </div>
      </div>

      ${textSection}

      <div class="insp-group">
        <div class="insp-group-title">Posisi & Transparansi (Geser di Preview)</div>
        <div class="field-row">
          <label class="field">
            <div class="field-head"><span>Posisi X</span><span data-insp-ov-x-val class="field-val">${Math.round(ov.x * 100)}%</span></div>
            <input data-insp-ov-x id="inspOvX" type="range" min="5" max="95" value="${Math.round(ov.x * 100)}" />
          </label>
          <label class="field">
            <div class="field-head"><span>Posisi Y</span><span data-insp-ov-y-val class="field-val">${Math.round(ov.y * 100)}%</span></div>
            <input data-insp-ov-y id="inspOvY" type="range" min="5" max="95" value="${Math.round(ov.y * 100)}" />
          </label>
        </div>
        <label class="field">
          <div class="field-head"><span>Opasitas Overlay</span><span id="inspOvOpVal" class="field-val">${Math.round(ov.opacity * 100)}%</span></div>
          <input id="inspOvOp" type="range" min="5" max="100" value="${Math.round(ov.opacity * 100)}" />
        </label>
      </div>

      <div class="insp-actions-row">
        ${ov.kind === "video" ? '<button id="inspOvToV1" class="mini-btn primary">Pindah ke Video Utama</button>' : ""}
        <button id="inspOvDel" class="mini-btn danger">Hapus Overlay</button>
      </div>
    `;

    $("inspOvStart").onchange = (e) => {
      store.pushHistory();
      ov.start = Number(Math.max(0, parseFloat(e.target.value) || 0).toFixed(2));
      store.notify("overlays");
    };
    $("inspOvDur").onchange = (e) => {
      store.pushHistory();
      ov.duration = Number(Math.max(0.2, parseFloat(e.target.value) || 1).toFixed(2));
      store.notify("overlays");
    };
    $("inspOvX").oninput = (e) => {
      ov.x = Number(e.target.value) / 100;
      document.querySelector("[data-insp-ov-x-val]").textContent = `${e.target.value}%`;
      preview.render();
    };
    $("inspOvX").onchange = () => store.notify("overlays");
    $("inspOvY").oninput = (e) => {
      ov.y = Number(e.target.value) / 100;
      document.querySelector("[data-insp-ov-y-val]").textContent = `${e.target.value}%`;
      preview.render();
    };
    $("inspOvY").onchange = () => store.notify("overlays");
    $("inspOvOp").oninput = (e) => {
      ov.opacity = Number(e.target.value) / 100;
      $("inspOvOpVal").textContent = `${e.target.value}%`;
      preview.render();
    };
    $("inspOvOp").onchange = () => store.notify("overlays");

    if (ov.kind === "text") {
      $("inspOvText").oninput = (e) => {
        ov.text = e.target.value;
        preview.render();
      };
      $("inspOvText").onchange = () => store.notify("overlays");
      $("inspFontSize").oninput = (e) => {
        ov.font_size = parseInt(e.target.value, 10);
        $("inspFontVal").textContent = `${ov.font_size}px`;
        preview.render();
      };
      $("inspFontSize").onchange = () => store.notify("overlays");
      $("inspTextColor").oninput = (e) => {
        ov.text_color = e.target.value;
        preview.render();
      };
      $("inspTextColor").onchange = () => store.notify("overlays");
      $("inspBgColor").oninput = (e) => {
        ov.bg_color = e.target.value;
        preview.render();
      };
      $("inspBgColor").onchange = () => store.notify("overlays");
      $("inspBgOp").oninput = (e) => {
        ov.bg_opacity = Number(e.target.value) / 100;
        $("inspBgOpVal").textContent = `${e.target.value}%`;
        preview.render();
      };
      $("inspBgOp").onchange = () => store.notify("overlays");
    } else {
      $("inspOvScale").oninput = (e) => {
        ov.scale = Number(e.target.value) / 100;
        $("inspOvScaleVal").textContent = `${e.target.value}%`;
        preview.render();
      };
      $("inspOvScale").onchange = () => store.notify("overlays");
      if (ov.kind === "video") {
        $("inspOvVol").oninput = (e) => {
          ov.volume = Number(e.target.value) / 100;
          $("inspOvVolVal").textContent = `${e.target.value}%`;
          timeline.redrawClipWaveform("ov", ov.id);
          preview.render();
        };
        $("inspOvVol").onchange = () => store.notify("overlays");
        $("inspOvMute").onchange = (e) => {
          store.pushHistory();
          ov.muted = e.target.checked;
          store.notify("overlays");
        };
      }
    }

    if ($("inspOvToV1")) {
      $("inspOvToV1").onclick = () => {
        store.moveOverlayToVideoClip(ov.id);
        toast("Overlay dipindahkan ke Video Utama", "success");
      };
    }
    $("inspOvDel").onclick = () => store.deleteSelected();
    return;
  }

  if (sel.kind === "trans") {
    const clip = store.videoClips.find((c) => c.id === sel.id);
    if (!clip) {
      store.selected = null;
      return renderInspector();
    }
    titleEl.textContent = "Efek Transisi";
    const curType = clip.transition_out?.type || "none";
    const curDur = clip.transition_out?.duration || 0.6;

    const chipsHtml = TRANSITION_OPTIONS.map(
      (opt) =>
        `<button class="choice-chip${curType === opt.id ? " active" : ""}" data-trans-type="${opt.id}">${opt.label}</button>`
    ).join("");

    body.innerHTML = `
      <div class="insp-group">
        <div class="insp-group-title">Pilih Efek Transisi</div>
        <div class="chip-grid">${chipsHtml}</div>
      </div>
      <div class="insp-group">
        <div class="insp-group-title">Durasi Transisi</div>
        <label class="field">
          <div class="field-head"><span>Durasi</span><span id="inspTransDurVal" class="field-val">${curDur.toFixed(1)}s</span></div>
          <input id="inspTransDur" type="range" min="0.2" max="2.0" step="0.1" value="${curDur}" />
        </label>
      </div>
    `;

    body.querySelectorAll("[data-trans-type]").forEach((btn) => {
      btn.onclick = () => {
        store.pushHistory();
        clip.transition_out = {
          type: btn.dataset.transType,
          duration: clip.transition_out?.duration || 0.6,
        };
        store.notify("clips");
      };
    });

    $("inspTransDur").oninput = (e) => {
      const val = parseFloat(e.target.value);
      $("inspTransDurVal").textContent = `${val.toFixed(1)}s`;
      clip.transition_out = {
        type: clip.transition_out?.type || "fade",
        duration: val,
      };
    };
    $("inspTransDur").onchange = () => store.notify("clips");
    return;
  }

  if (sel.kind === "a1") {
    const aclip = store.audioClips.find((a) => a.id === sel.id);
    if (!aclip) {
      store.selected = null;
      return renderInspector();
    }
    const media = store.media[aclip.media_id];
    const maxDur = media ? media.duration : 120;
    titleEl.textContent = "Audio / Musik (A1)";

    body.innerHTML = `
      <div class="insp-group">
        <div class="insp-group-title">Posisi & Pemotongan</div>
        <label class="field">
          <span>Mulai di Timeline (dtk)</span>
          <input id="inspAudStart" type="number" step="0.1" min="0" value="${aclip.start.toFixed(2)}" />
        </label>
        <div class="field-row">
          <label class="field">
            <span>Trim Awal</span>
            <input id="inspAudTrimS" type="number" step="0.1" min="0" max="${(aclip.trim_end - 0.2).toFixed(2)}" value="${aclip.trim_start.toFixed(2)}" />
          </label>
          <label class="field">
            <span>Trim Akhir</span>
            <input id="inspAudTrimE" type="number" step="0.1" min="${(aclip.trim_start + 0.2).toFixed(2)}" max="${maxDur.toFixed(2)}" value="${aclip.trim_end.toFixed(2)}" />
          </label>
        </div>
      </div>

      <div class="insp-group">
        <div class="insp-group-title">Volume & Fade</div>
        <label class="field">
          <div class="field-head"><span>Volume BGM</span><span id="inspAudVolVal" class="field-val">${Math.round(aclip.volume * 100)}%</span></div>
          <input id="inspAudVol" type="range" min="0" max="200" value="${Math.round(aclip.volume * 100)}" />
        </label>
        <label class="field" style="flex-direction:row;align-items:center;gap:8px;">
          <input id="inspAudMute" type="checkbox" ${aclip.muted ? "checked" : ""} />
          <span>Bisukan Audio (Mute)</span>
        </label>
        <div class="field-row">
          <label class="field">
            <div class="field-head"><span>Fade In</span><span id="inspAudFiVal" class="field-val">${aclip.fade_in.toFixed(1)}s</span></div>
            <input id="inspAudFi" type="range" min="0" max="5" step="0.1" value="${aclip.fade_in}" />
          </label>
          <label class="field">
            <div class="field-head"><span>Fade Out</span><span id="inspAudFoVal" class="field-val">${aclip.fade_out.toFixed(1)}s</span></div>
            <input id="inspAudFo" type="range" min="0" max="5" step="0.1" value="${aclip.fade_out}" />
          </label>
        </div>
      </div>

      <div class="insp-actions-row">
        <button id="inspAudDel" class="mini-btn danger">Hapus Audio</button>
      </div>
    `;

    $("inspAudStart").onchange = (e) => {
      store.pushHistory();
      aclip.start = Number(Math.max(0, parseFloat(e.target.value) || 0).toFixed(2));
      store.notify("audio");
    };
    $("inspAudTrimS").onchange = (e) => {
      store.pushHistory();
      aclip.trim_start = Number(
        Math.max(0, Math.min(aclip.trim_end - 0.2, parseFloat(e.target.value) || 0)).toFixed(2)
      );
      store.notify("audio");
    };
    $("inspAudTrimE").onchange = (e) => {
      store.pushHistory();
      aclip.trim_end = Number(
        Math.min(maxDur, Math.max(aclip.trim_start + 0.2, parseFloat(e.target.value) || maxDur)).toFixed(2)
      );
      store.notify("audio");
    };
    $("inspAudVol").oninput = (e) => {
      aclip.volume = Number(e.target.value) / 100;
      $("inspAudVolVal").textContent = `${e.target.value}%`;
      timeline.redrawClipWaveform("a1", aclip.id);
      preview.render();
    };
    $("inspAudVol").onchange = () => store.notify("audio");
    $("inspAudMute").onchange = (e) => {
      store.pushHistory();
      aclip.muted = e.target.checked;
      store.notify("audio");
    };
    $("inspAudFi").oninput = (e) => {
      aclip.fade_in = parseFloat(e.target.value);
      $("inspAudFiVal").textContent = `${aclip.fade_in.toFixed(1)}s`;
      timeline.redrawClipWaveform("a1", aclip.id);
    };
    $("inspAudFi").onchange = () => store.notify("audio");
    $("inspAudFo").oninput = (e) => {
      aclip.fade_out = parseFloat(e.target.value);
      $("inspAudFoVal").textContent = `${aclip.fade_out.toFixed(1)}s`;
      timeline.redrawClipWaveform("a1", aclip.id);
    };
    $("inspAudFo").onchange = () => store.notify("audio");
    $("inspAudDel").onclick = () => store.deleteSelected();
  }
}

function setSaveStatus(text, isSaving = false) {
  const badge = $("saveBadge");
  if (!badge) return;
  badge.textContent = text;
  badge.style.opacity = isSaving ? "0.7" : "1";
}

async function saveProjectNow(silent = true) {
  if (!store.projectId) return;
  setSaveStatus("Menyimpan...", true);
  try {
    const res = await fetch(`/api/projects/${store.projectId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(store.buildSavePayload()),
    });
    if (!res.ok) throw new Error("Gagal menyimpan proyek");
    setSaveStatus("Tersimpan");
    if (!silent) toast("Proyek disimpan ke server", "success");
  } catch (err) {
    setSaveStatus("Gagal simpan");
    if (!silent) toast(err.message, "error");
  }
}

function scheduleProjectSave() {
  if (!store.projectId) return;
  setSaveStatus("Menyimpan...", true);
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    saveProjectNow(true);
  }, 450);
}

function fullRefresh(reason) {
  if (
    reason === "history" ||
    reason === "clear" ||
    reason === "init" ||
    reason === "project-load"
  ) {
    syncAspectStageClass();
  }
  preview.preloadTimelineMedia();
  renderMediaList();
  timeline.render();
  renderInspector();
  updateTimecode();
  updateTransportButtons();
  preview.render();

  if (
    reason !== "init" &&
    reason !== "project-load" &&
    reason !== "playhead" &&
    reason !== "selection"
  ) {
    scheduleProjectSave();
  }
}

store.subscribe(fullRefresh);

// Upload Handling with real-time XHR progress
function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function updateUploadUI(visible, label = "", pct = 0, sub = "") {
  const box = $("uploadProgressBox");
  const banner = $("globalUploadBanner");
  if (!visible) {
    box.classList.add("hidden");
    banner.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");
  banner.classList.remove("hidden");

  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  $("uploadProgressLabel").textContent = label;
  $("uploadProgressPct").textContent = `${clamped}%`;
  $("uploadProgressFill").style.width = `${clamped}%`;
  $("uploadProgressSub").textContent = sub;

  $("globalUploadLabel").textContent = label;
  $("globalUploadPct").textContent = `${clamped}%`;
  $("globalUploadFill").style.width = `${clamped}%`;
}

function uploadSingleWithProgress(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);

    xhr.upload.addEventListener("progress", (ev) => {
      if (ev.lengthComputable) {
        onProgress(ev.loaded, ev.total);
      }
    });

    xhr.addEventListener("load", () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        reject(new Error(data.detail || `Upload gagal (HTTP ${xhr.status})`));
      }
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Koneksi terputus saat mengunggah file."));
    });

    const fd = new FormData();
    fd.append("file", file);
    xhr.send(fd);
  });
}

async function uploadFiles(files) {
  const list = Array.from(files || []);
  if (!list.length || !store.projectId) return;

  const totalBytes = list.reduce((acc, f) => acc + Math.max(1, f.size || 1), 0);
  let completedBytes = 0;
  let uploadedCount = 0;

  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const fileSize = Math.max(1, file.size || 1);
    const label = `Upload ${i + 1}/${list.length}: ${file.name}`;
    updateUploadUI(
      true,
      label,
      (completedBytes / totalBytes) * 100,
      `0.0 MB / ${formatMB(fileSize)}`
    );

    try {
      const data = await uploadSingleWithProgress(
        `/api/projects/${store.projectId}/media/upload`,
        file,
        (loaded, total) => {
          const overallPct = ((completedBytes + (loaded / total) * fileSize) / totalBytes) * 100;
          const subText =
            loaded >= total
              ? "Memproses metadata & thumbnail di server..."
              : `${formatMB(loaded)} / ${formatMB(total)}`;
          updateUploadUI(true, label, overallPct, subText);
        }
      );
      store.media[data.id] = data;
      uploadedCount += 1;
      renderMediaList();
    } catch (err) {
      toast(`${file.name}: ${err.message}`, "error");
    }
    completedBytes += fileSize;
  }

  if (uploadedCount > 0) {
    updateUploadUI(
      true,
      `Selesai (${uploadedCount}/${list.length} media)`,
      100,
      "Semua file siap digunakan"
    );
    toast(`${uploadedCount} media tersimpan di folder proyek`, "success");
    store.notify("media");
    setTimeout(() => updateUploadUI(false), 1400);
  } else {
    updateUploadUI(false);
  }
}

$("mediaFileInput").addEventListener("change", (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  uploadFiles(files);
});

const dropZone = $("mediaDropZone");
dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("dragover");
});
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");
  const files = Array.from(e.dataTransfer.files || []);
  uploadFiles(files);
});

document.querySelectorAll(".filter-chip").forEach((btn) => {
  btn.onclick = () => {
    activeFilter = btn.dataset.filter;
    document.querySelectorAll(".filter-chip").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderMediaList();
  };
});

// Top Bar & Transport Events
$("projectNameInput").addEventListener("change", (e) => {
  store.projectName = e.target.value.trim() || "Proyek_Video";
  store.notify("meta");
});

$("aspectRatioSelect").addEventListener("change", (e) => {
  store.pushHistory();
  store.aspectRatio = e.target.value;
  syncAspectStageClass();
  store.notify("meta");
});

$("btnUndo").onclick = () => store.undo();
$("btnRedo").onclick = () => store.redo();
$("btnClearProject").onclick = () => {
  if (confirm("Kosongkan semua klip dari timeline?")) {
    preview.pause();
    store.clearTimeline();
  }
};

$("btnPlayPause").onclick = () => {
  preview.togglePlay();
  updateTransportButtons();
};
$("btnSkipStart").onclick = () => {
  preview.pause();
  store.playhead = 0;
  timeline.updatePlayheadPosition();
  updateTimecode();
  updateTransportButtons();
  preview.render();
};
$("btnSkipEnd").onclick = () => {
  preview.pause();
  store.playhead = store.getTotalDuration();
  timeline.updatePlayheadPosition();
  updateTimecode();
  updateTransportButtons();
  preview.render();
};
$("btnMasterMute").onclick = () => {
  store.masterMuted = !store.masterMuted;
  $("btnMasterMute").style.opacity = store.masterMuted ? "0.45" : "1";
  preview.render();
};

// Timeline Toolbar
$("btnSplitClip").onclick = () => {
  if (!store.splitAtPlayhead()) {
    toast("Posisikan playhead di dalam klip untuk memotong.", "error");
  } else {
    toast("Klip dipotong di playhead", "success");
  }
};

$("btnAddTextOverlay").onclick = () => {
  store.addTextOverlay("Teks Baru");
  if (window.innerWidth < 1024) setMobileTab("inspector");
  toast("Overlay teks ditambahkan");
};

$("btnDeleteSelected").onclick = () => {
  if (!store.deleteSelected()) {
    toast("Pilih item di timeline terlebih dahulu.", "error");
  }
};

$("btnRenderPreview").onclick = async () => {
  if (isPreviewRendering) return;
  if (!store.videoClips.length) {
    toast("Tambahkan minimal 1 klip video ke timeline untuk render preview.", "error");
    return;
  }
  if (store.isPreviewRendered()) {
    toast("Timeline sudah ter-render (hijau) dan siap diputar lancar!", "success");
    return;
  }

  preview.pause();
  isPreviewRendering = true;
  updateRenderButtonUI(0);
  const targetHash = store.computeTimelineHash();

  try {
    const res = await fetch(`/api/projects/${store.projectId}/render-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_name: store.projectName || "Proyek_Video",
        aspect_ratio: store.aspectRatio || "16:9",
        video_clips: store.videoClips,
        overlays: store.overlays,
        audio_clips: store.audioClips,
        preview_hash: targetHash,
      }),
    });
    const job = await res.json();
    if (!res.ok) throw new Error(job.detail || "Gagal memulai Render In-Frame");

    if (previewPollTimer) clearInterval(previewPollTimer);
    previewPollTimer = setInterval(async () => {
      try {
        const sres = await fetch(`/api/export/${job.job_id}`);
        const st = await sres.json();
        updateRenderButtonUI(st.progress);

        if (st.status === "done") {
          clearInterval(previewPollTimer);
          isPreviewRendering = false;
          if (store.computeTimelineHash() === targetHash) {
            store.renderedHash = targetHash;
            store.renderedPreviewUrl = st.download_url;
            await saveProjectNow(true);
            toast("Render In-Frame selesai (Hijau)! Playback kini halus tanpa lag.", "success");
          } else {
            toast("Timeline diubah saat render, silakan render ulang.", "info");
          }
          fullRefresh("render-preview");
        } else if (st.status === "error" || st.status === "cancelled") {
          clearInterval(previewPollTimer);
          isPreviewRendering = false;
          updateRenderButtonUI();
          if (st.status === "error") toast(st.message, "error");
        }
      } catch {
        // retry next tick
      }
    }, 300);
  } catch (err) {
    isPreviewRendering = false;
    updateRenderButtonUI();
    toast(err.message, "error");
  }
};

$("zoomSlider").oninput = (e) => {
  store.zoom = Number(e.target.value);
  timeline.render();
};
$("btnZoomIn").onclick = () => {
  store.zoom = Math.min(220, store.zoom + 15);
  $("zoomSlider").value = store.zoom;
  timeline.render();
};
$("btnZoomOut").onclick = () => {
  store.zoom = Math.max(15, store.zoom - 15);
  $("zoomSlider").value = store.zoom;
  timeline.render();
};

// Mobile Navigation
document.querySelectorAll(".mobile-nav-btn[data-mob-tab]").forEach((btn) => {
  btn.onclick = () => setMobileTab(btn.dataset.mobTab);
});
$("btnCloseMobileDrawer").onclick = () => setMobileTab("timeline");
$("btnMobQuickText").onclick = () => {
  store.addTextOverlay("Teks Baru");
  setMobileTab("inspector");
};

// Export Modal
function syncExportFormatUI() {
  const fmt = $("expFormat").value;
  const isWav = fmt === "wav";
  $("expVideoOptionsGrid").classList.toggle("is-disabled", isWav);
  $("btnStartExport").textContent = isWav ? "Mulai Render WAV" : "Mulai Render MP4";
}

$("expFormat").addEventListener("change", syncExportFormatUI);

function resetExportModalUI() {
  $("exportProgressBox").classList.add("hidden");
  $("exportDownloadBox").classList.add("hidden");
  $("btnCancelRender").classList.add("hidden");
  $("btnStartExport").classList.remove("hidden");
  $("btnStartExport").disabled = false;
  $("exportProgressFill").style.width = "0%";
  $("exportProgressPct").textContent = "0%";
  $("exportProgressMsg").textContent = "Menyiapkan...";
  syncExportFormatUI();
}

$("btnOpenExport").onclick = () => {
  if (!store.videoClips.length && !store.audioClips.length) {
    toast("Tambahkan minimal 1 klip video atau audio ke timeline sebelum export.", "error");
    return;
  }
  if (!store.videoClips.length && store.audioClips.length) {
    $("expFormat").value = "wav";
  }
  preview.pause();
  updateTransportButtons();
  resetExportModalUI();
  $("exportModal").classList.remove("hidden");
};

$("btnCloseExportModal").onclick = () => {
  if (exportPollTimer) clearInterval(exportPollTimer);
  $("exportModal").classList.add("hidden");
};

$("btnStartExport").onclick = async () => {
  const fmt = $("expFormat").value;
  if (fmt === "mp4" && !store.videoClips.length) {
    toast("Tambahkan minimal 1 klip video untuk export MP4, atau pilih format WAV.", "error");
    return;
  }
  const settings = {
    output_format: fmt,
    aspect_ratio: store.aspectRatio,
    resolution: $("expResolution").value,
    fps: parseInt($("expFps").value, 10),
    quality: $("expQuality").value,
    fit_mode: $("expFitMode").value,
  };

  const payload = store.buildExportPayload(settings);
  $("exportProgressBox").classList.remove("hidden");
  $("exportDownloadBox").classList.add("hidden");
  $("btnStartExport").disabled = true;
  $("btnCancelRender").classList.remove("hidden");

  try {
    const res = await fetch(`/api/projects/${store.projectId}/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const job = await res.json();
    if (!res.ok) throw new Error(job.detail || "Gagal memulai export");
    currentExportJobId = job.job_id;
    pollExportJob(job.job_id, fmt);
  } catch (err) {
    toast(err.message, "error");
    resetExportModalUI();
  }
};

$("btnCancelRender").onclick = async () => {
  if (!currentExportJobId) return;
  await fetch(`/api/export/${currentExportJobId}/cancel`, { method: "POST" });
  if (exportPollTimer) clearInterval(exportPollTimer);
  toast("Render dibatalkan");
  resetExportModalUI();
};

function pollExportJob(jobId, fmt = "mp4") {
  if (exportPollTimer) clearInterval(exportPollTimer);
  exportPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/export/${jobId}`);
      const job = await res.json();
      $("exportProgressFill").style.width = `${job.progress}%`;
      $("exportProgressPct").textContent = `${Math.round(job.progress)}%`;
      $("exportProgressMsg").textContent = job.message;

      if (job.status === "done") {
        clearInterval(exportPollTimer);
        $("btnCancelRender").classList.add("hidden");
        $("btnStartExport").classList.remove("hidden");
        $("btnStartExport").disabled = false;
        $("exportDownloadLink").href = job.download_url;
        $("exportDownloadLink").download =
          job.output_filename || (fmt === "wav" ? "export.wav" : "export.mp4");
        $("exportDownloadLink").textContent =
          fmt === "wav" ? "Download Audio WAV" : "Download Video MP4";
        $("exportDownloadBox").classList.remove("hidden");
        toast(fmt === "wav" ? "Audio WAV selesai dirender!" : "Video selesai dirender!", "success");
      } else if (job.status === "error" || job.status === "cancelled") {
        clearInterval(exportPollTimer);
        $("btnCancelRender").classList.add("hidden");
        $("btnStartExport").classList.remove("hidden");
        $("btnStartExport").disabled = false;
        if (job.status === "error") toast(job.message, "error");
      }
    } catch {
      // retry next tick
    }
  }, 450);
}

// Projects Manager Modal
async function refreshProjectsList() {
  const listEl = $("projectsList");
  listEl.innerHTML = '<div class="empty-hint">Memuat daftar proyek...</div>';
  try {
    const res = await fetch("/api/projects");
    const projects = await res.json();
    if (!projects.length) {
      listEl.innerHTML = '<div class="empty-hint">Belum ada proyek tersimpan.</div>';
      return;
    }
    listEl.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const p of projects) {
      const row = document.createElement("div");
      const isActive = p.id === store.projectId;
      row.className = `project-row${isActive ? " active" : ""}`;

      const info = document.createElement("div");
      info.className = "project-row-info";
      const nameEl = document.createElement("div");
      nameEl.className = "project-row-name";
      nameEl.textContent = p.project_name;
      const metaEl = document.createElement("div");
      metaEl.className = "project-row-meta";
      const dtStr = new Date(p.updated_at).toLocaleString("id-ID", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      metaEl.textContent = `${p.aspect_ratio} • ${p.clip_count} klip • ${p.media_count} media • ${dtStr}`;
      info.append(nameEl, metaEl);

      const actions = document.createElement("div");
      actions.className = "project-row-actions";

      if (isActive) {
        const badge = document.createElement("span");
        badge.className = "save-badge";
        badge.textContent = "Aktif";
        actions.appendChild(badge);
      } else {
        const openBtn = document.createElement("button");
        openBtn.className = "mini-btn primary";
        openBtn.textContent = "Buka";
        openBtn.onclick = () => switchProject(p.id);
        actions.appendChild(openBtn);

        const delBtn = document.createElement("button");
        delBtn.className = "mini-btn danger";
        delBtn.textContent = "Hapus";
        delBtn.onclick = async () => {
          if (!confirm(`Hapus proyek "${p.project_name}" beserta seluruh file media di foldernya?`)) {
            return;
          }
          const dres = await fetch(`/api/projects/${p.id}`, { method: "DELETE" });
          if (dres.ok) {
            toast("Proyek dihapus");
            refreshProjectsList();
          }
        };
        actions.appendChild(delBtn);
      }

      row.append(info, actions);
      frag.appendChild(row);
    }
    listEl.appendChild(frag);
  } catch {
    listEl.innerHTML = '<div class="empty-hint">Gagal memuat daftar proyek.</div>';
  }
}

async function switchProject(projectId) {
  preview.pause();
  await saveProjectNow(true);
  try {
    const res = await fetch(`/api/projects/${projectId}`);
    if (!res.ok) throw new Error("Proyek tidak ditemukan");
    const payload = await res.json();
    store.loadFromServerPayload(payload);
    $("projectsModal").classList.add("hidden");
    toast(`Membuka proyek: ${payload.project.project_name}`, "success");
  } catch (err) {
    toast(err.message, "error");
  }
}

$("btnOpenProjects").onclick = async () => {
  await saveProjectNow(true);
  $("projectsModal").classList.remove("hidden");
  refreshProjectsList();
};

$("btnCloseProjectsModal").onclick = () => {
  $("projectsModal").classList.add("hidden");
};

$("btnSaveProjectNow").onclick = async () => {
  await saveProjectNow(false);
  refreshProjectsList();
};

$("btnCreateNewProject").onclick = async () => {
  const name = $("newProjectNameInput").value.trim() || "Proyek Baru";
  const ratio = $("newProjectRatioSelect").value || "16:9";
  preview.pause();
  await saveProjectNow(true);
  try {
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_name: name, aspect_ratio: ratio }),
    });
    if (!res.ok) throw new Error("Gagal membuat proyek baru");
    const payload = await res.json();
    store.loadFromServerPayload(payload);
    $("projectsModal").classList.add("hidden");
    toast(`Proyek baru "${payload.project.project_name}" dibuat`, "success");
  } catch (err) {
    toast(err.message, "error");
  }
};

// Keyboard Shortcuts
window.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.code === "Space") {
    e.preventDefault();
    preview.togglePlay();
    updateTransportButtons();
  } else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    store.splitAtPlayhead();
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    store.deleteSelected();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) store.redo();
    else store.undo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    store.redo();
  }
});

// Initialize App
async function init() {
  const savedId = store.getSavedActiveProjectId();
  let payload = null;
  if (savedId) {
    try {
      const res = await fetch(`/api/projects/${savedId}`);
      if (res.ok) payload = await res.json();
    } catch {
      payload = null;
    }
  }
  if (!payload) {
    try {
      const res = await fetch("/api/projects/default");
      if (res.ok) payload = await res.json();
    } catch {
      toast("Gagal terhubung ke server proyek.", "error");
      return;
    }
  }
  if (payload) {
    store.loadFromServerPayload(payload);
  }
}

init();
