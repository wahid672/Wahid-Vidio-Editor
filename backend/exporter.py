from __future__ import annotations

import os
import re
import subprocess
import threading
import uuid
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

from .media import SUBPROCESS_FLAGS, TEMP_DIR, MediaStore
from .models import (
    ExportJobStatus,
    ExportRequest,
    ExportSettings,
    OverlayItem,
    PreviewRenderRequest,
)

RESOLUTION_MAP: Dict[Tuple[str, str], Tuple[int, int]] = {
    ("16:9", "1080p"): (1920, 1080),
    ("16:9", "720p"): (1280, 720),
    ("16:9", "480p"): (854, 480),
    ("9:16", "1080p"): (1080, 1920),
    ("9:16", "720p"): (720, 1280),
    ("9:16", "480p"): (480, 854),
    ("1:1", "1080p"): (1080, 1080),
    ("1:1", "720p"): (720, 720),
    ("1:1", "480p"): (480, 480),
}

QUALITY_PRESETS = {
    "high": ("medium", "18"),
    "medium": ("fast", "22"),
    "fast": ("veryfast", "27"),
}


def _hex_to_rgb(hex_color: str, fallback: Tuple[int, int, int] = (255, 255, 255)) -> Tuple[int, int, int]:
    cleaned = (hex_color or "").strip().lstrip("#")
    if len(cleaned) == 3:
        cleaned = "".join(c * 2 for c in cleaned)
    if len(cleaned) != 6:
        return fallback
    try:
        return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))
    except ValueError:
        return fallback


def _load_font(px_size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/calibrib.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    ]
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, px_size)
            except Exception:
                continue
    return ImageFont.load_default()


def render_text_overlay_png(overlay: OverlayItem, canvas_w: int, canvas_h: int, out_path: Path) -> Path:
    """Render a text overlay into a transparent PNG matching preview styling."""
    text = overlay.text.strip() or "Teks"
    px_size = max(14, int(round(overlay.font_size * (canvas_h / 720.0))))
    font = _load_font(px_size)

    dummy = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    draw = ImageDraw.Draw(dummy)
    pad_x = max(12, int(round(px_size * 0.55)))
    pad_y = max(8, int(round(px_size * 0.32)))

    bbox = draw.multiline_textbbox((0, 0), text, font=font, spacing=int(px_size * 0.2), align="center")
    text_w = max(1, bbox[2] - bbox[0])
    text_h = max(1, bbox[3] - bbox[1])

    img_w = min(canvas_w, text_w + pad_x * 2 + 8)
    img_h = min(canvas_h, text_h + pad_y * 2 + 8)
    img_w = img_w if img_w % 2 == 0 else img_w + 1
    img_h = img_h if img_h % 2 == 0 else img_h + 1

    img = Image.new("RGBA", (img_w, img_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    bg_alpha = int(round(max(0.0, min(1.0, overlay.bg_opacity)) * 255 * overlay.opacity))
    if bg_alpha > 0:
        bg_rgb = _hex_to_rgb(overlay.bg_color, (0, 0, 0))
        radius = max(6, int(round(px_size * 0.28)))
        d.rounded_rectangle(
            [2, 2, img_w - 3, img_h - 3],
            radius=radius,
            fill=(bg_rgb[0], bg_rgb[1], bg_rgb[2], bg_alpha),
        )

    txt_rgb = _hex_to_rgb(overlay.text_color, (255, 255, 255))
    txt_alpha = int(round(max(0.0, min(1.0, overlay.opacity)) * 255))
    tx = (img_w - text_w) // 2 - bbox[0]
    ty = (img_h - text_h) // 2 - bbox[1]

    if bg_alpha < 40:
        d.multiline_text(
            (tx + 2, ty + 2),
            text,
            font=font,
            fill=(0, 0, 0, int(txt_alpha * 0.75)),
            spacing=int(px_size * 0.2),
            align="center",
        )
    d.multiline_text(
        (tx, ty),
        text,
        font=font,
        fill=(txt_rgb[0], txt_rgb[1], txt_rgb[2], txt_alpha),
        spacing=int(px_size * 0.2),
        align="center",
    )

    img.save(out_path, format="PNG")
    return out_path


def _sanitize_filename(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\-]+", "_", (name or "Proyek_Video").strip())
    return cleaned.strip("_") or "Proyek_Video"


class ExportManager:
    def __init__(self) -> None:
        self._jobs: Dict[str, ExportJobStatus] = {}
        self._procs: Dict[str, subprocess.Popen] = {}
        self._cancelled: set[str] = set()
        self._lock = threading.Lock()

    def get_status(self, job_id: str) -> Optional[ExportJobStatus]:
        with self._lock:
            job = self._jobs.get(job_id)
            return job.model_copy() if job else None

    def cancel_job(self, job_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job.status in ("done", "error", "cancelled"):
                return False
            self._cancelled.add(job_id)
            proc = self._procs.get(job_id)
            if proc and proc.poll() is None:
                proc.terminate()
            job.status = "cancelled"
            job.message = "Render dibatalkan oleh pengguna."
            return True

    def start_export(
        self, project_id: str, media_store: MediaStore, req: ExportRequest
    ) -> ExportJobStatus:
        is_wav = req.export_settings.output_format == "wav"
        if not is_wav and not req.video_clips:
            raise ValueError("Minimal 1 klip video diperlukan di timeline untuk export MP4.")
        if is_wav and not req.video_clips and not req.audio_clips:
            raise ValueError("Minimal 1 klip video atau audio diperlukan untuk export WAV.")

        job_id = uuid.uuid4().hex[:10]
        safe_base = _sanitize_filename(req.project_name)
        ext = "wav" if is_wav else "mp4"
        out_name = f"{safe_base}_{job_id}.{ext}"
        status = ExportJobStatus(
            job_id=job_id,
            project_id=project_id,
            status="queued",
            progress=0.0,
            message=f"Menyiapkan pipeline FFmpeg ({ext.upper()})...",
            output_filename=out_name,
        )
        with self._lock:
            self._jobs[job_id] = status

        thread = threading.Thread(
            target=self._run_export,
            args=(job_id, project_id, media_store, req, out_name),
            daemon=True,
        )
        thread.start()
        return status.model_copy()

    def start_preview_render(
        self, project_id: str, media_store: MediaStore, req: PreviewRenderRequest
    ) -> ExportJobStatus:
        if not req.video_clips:
            raise ValueError("Minimal 1 klip video diperlukan untuk render preview.")

        job_id = uuid.uuid4().hex[:10]
        status = ExportJobStatus(
            job_id=job_id,
            project_id=project_id,
            status="queued",
            progress=0.0,
            message="Menyiapkan Render In-Frame...",
            output_filename="preview_cache.mp4",
        )
        with self._lock:
            self._jobs[job_id] = status

        export_req = ExportRequest(
            project_name=req.project_name,
            video_clips=req.video_clips,
            overlays=req.overlays,
            audio_clips=req.audio_clips,
            export_settings=ExportSettings(
                aspect_ratio=req.aspect_ratio,
                resolution="480p",
                fps=30,
                quality="fast",
                fit_mode="contain",
            ),
        )
        thread = threading.Thread(
            target=self._run_export,
            args=(job_id, project_id, media_store, export_req, "preview_cache.mp4", True),
            daemon=True,
        )
        thread.start()
        return status.model_copy()

    def _update_job(self, job_id: str, **kwargs) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            for key, val in kwargs.items():
                setattr(job, key, val)

    def _build_ffmpeg_command(
        self,
        job_id: str,
        media_store: MediaStore,
        req: ExportRequest,
        out_path: Path,
        temp_files: List[Path],
        preview_mode: bool = False,
    ) -> Tuple[List[str], float]:
        settings = req.export_settings
        if settings.output_format == "wav":
            return self._build_wav_command(media_store, req, out_path)

        W, H = RESOLUTION_MAP[(settings.aspect_ratio, settings.resolution)]
        fps = settings.fps
        if preview_mode:
            preset, crf = ("ultrafast", "24")
        else:
            preset, crf = QUALITY_PRESETS[settings.quality]

        cmd: List[str] = ["ffmpeg", "-y", "-nostdin"]
        filter_parts: List[str] = []
        input_idx = 0

        # 1. Main Video Track (V1)
        clip_durs: List[float] = []
        v_labels: List[str] = []
        a_labels: List[str] = []

        for idx, clip in enumerate(req.video_clips):
            media = media_store.get_item(clip.media_id)
            media_path = media_store.resolve_path(clip.media_id)
            if not media or not media_path:
                raise ValueError(f"Media '{clip.media_id}' tidak ditemukan.")

            max_dur = max(0.2, media.duration)
            t_start = max(0.0, min(clip.trim_start, max_dur - 0.1))
            t_end = max(t_start + 0.1, min(clip.trim_end, max_dur))
            dur = round(t_end - t_start, 4)
            clip_durs.append(dur)

            cmd.extend(["-ss", f"{t_start:.4f}", "-t", f"{dur:.4f}", "-i", str(media_path)])
            cur_in = input_idx
            input_idx += 1

            # Video scaling / fit mode
            if settings.fit_mode == "cover":
                fit_chain = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
            elif settings.fit_mode == "blur":
                fit_chain = (
                    f"split=2[bg_s{idx}][fg_s{idx}];"
                    f"[bg_s{idx}]scale={W}:{H}:force_original_aspect_ratio=increase,"
                    f"crop={W}:{H},boxblur=20:5[bg_b{idx}];"
                    f"[fg_s{idx}]scale={W}:{H}:force_original_aspect_ratio=decrease[fg_b{idx}];"
                    f"[bg_b{idx}][fg_b{idx}]overlay=(W-w)/2:(H-h)/2"
                )
            else:
                fit_chain = (
                    f"scale={W}:{H}:force_original_aspect_ratio=decrease,"
                    f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:black"
                )

            v_lbl = f"v{idx}"
            if settings.fit_mode == "blur":
                filter_parts.append(
                    f"[{cur_in}:v]{fit_chain},setsar=1,fps={fps},"
                    f"trim=duration={dur:.4f},setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[{v_lbl}]"
                )
            else:
                filter_parts.append(
                    f"[{cur_in}:v]{fit_chain},setsar=1,fps={fps},"
                    f"trim=duration={dur:.4f},setpts=PTS-STARTPTS,format=yuv420p,settb=AVTB[{v_lbl}]"
                )
            v_labels.append(v_lbl)

            # Audio chain
            a_lbl = f"a{idx}"
            if media.has_audio:
                vol = 0.0 if clip.muted else clip.volume
                a_steps = [
                    f"asetpts=PTS-STARTPTS",
                    f"atrim=duration={dur:.4f}",
                    f"asetpts=PTS-STARTPTS",
                    f"aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo",
                    f"volume={vol:.3f}",
                ]
                if not clip.muted and vol > 0:
                    fi = min(clip.fade_in, dur * 0.45)
                    fo = min(clip.fade_out, dur * 0.45)
                    if fi >= 0.05:
                        a_steps.append(f"afade=t=in:st=0:d={fi:.4f}")
                    if fo >= 0.05:
                        a_steps.append(f"afade=t=out:st={max(0.0, dur - fo):.4f}:d={fo:.4f}")
                filter_parts.append(f"[{cur_in}:a]{','.join(a_steps)}[{a_lbl}]")
            else:
                filter_parts.append(f"anullsrc=r=44100:cl=stereo:d={dur:.4f}[{a_lbl}]")
            a_labels.append(a_lbl)

        # 2. Chain Transitions / Concats across V1 clips
        cur_v = v_labels[0]
        cur_a = a_labels[0]
        cum_dur = clip_durs[0]

        for i in range(1, len(req.video_clips)):
            prev_clip = req.video_clips[i - 1]
            trans = prev_clip.transition_out
            td = trans.duration if trans.type != "none" else 0.0
            td = min(td, clip_durs[i - 1] * 0.45, clip_durs[i] * 0.45, max(0.0, cum_dur - 0.05))
            next_v = f"vx{i}"
            next_a = f"ax{i}"

            if td >= 0.08:
                offset = max(0.05, cum_dur - td)
                filter_parts.append(
                    f"[{cur_v}][{v_labels[i]}]xfade=transition={trans.type}:duration={td:.4f}:offset={offset:.4f}[{next_v}]"
                )
                filter_parts.append(
                    f"[{cur_a}][{a_labels[i]}]acrossfade=d={td:.4f}:c1=tri:c2=tri[{next_a}]"
                )
                cum_dur = cum_dur + clip_durs[i] - td
            else:
                filter_parts.append(
                    f"[{cur_v}][{cur_a}][{v_labels[i]}][{a_labels[i]}]concat=n=2:v=1:a=1[{next_v}][{next_a}]"
                )
                cum_dur = cum_dur + clip_durs[i]

            cur_v = next_v
            cur_a = next_a

        total_dur = max(0.1, round(cum_dur, 4))

        # 3. Overlays (image, video, text)
        extra_audio_labels: List[str] = []

        for ov_idx, ov in enumerate(req.overlays):
            if ov.start >= total_dur - 0.02:
                continue
            ov_start = max(0.0, ov.start)
            ov_end = min(total_dur, ov_start + ov.duration)
            ov_dur = round(ov_end - ov_start, 4)
            if ov_dur <= 0.03:
                continue

            if ov.kind == "text":
                png_path = TEMP_DIR / f"txt_{job_id}_{ov_idx}.png"
                render_text_overlay_png(ov, W, H, png_path)
                temp_files.append(png_path)
                cmd.extend(["-loop", "1", "-t", f"{ov_dur:.4f}", "-i", str(png_path)])
                ov_in = input_idx
                input_idx += 1

                ov_v = f"ov_v{ov_idx}"
                filter_parts.append(
                    f"[{ov_in}:v]format=rgba,fps={fps},setpts=PTS-STARTPTS+{ov_start:.4f}/TB[{ov_v}]"
                )
                next_main_v = f"v_after_ov{ov_idx}"
                filter_parts.append(
                    f"[{cur_v}][{ov_v}]overlay="
                    f"x=({ov.x:.4f}*W)-(w/2):y=({ov.y:.4f}*H)-(h/2):"
                    f"enable='between(t,{ov_start:.4f},{ov_end:.4f})':eof_action=pass[{next_main_v}]"
                )
                cur_v = next_main_v
                continue

            if not ov.media_id:
                continue
            ov_media = media_store.get_item(ov.media_id)
            ov_path = media_store.resolve_path(ov.media_id)
            if not ov_media or not ov_path:
                continue

            ov_w = max(16, (int(round(W * ov.scale)) // 2) * 2)

            if ov.kind == "image":
                cmd.extend(["-loop", "1", "-t", f"{ov_dur:.4f}", "-i", str(ov_path)])
                ov_in = input_idx
                input_idx += 1
                ov_steps = [
                    f"scale={ov_w}:-2",
                    "format=rgba",
                    f"fps={fps}",
                ]
                if ov.opacity < 0.99:
                    ov_steps.append(f"colorchannelmixer=aa={max(0.0, ov.opacity):.3f}")
                ov_steps.append(f"setpts=PTS-STARTPTS+{ov_start:.4f}/TB")

                ov_v = f"ov_v{ov_idx}"
                filter_parts.append(f"[{ov_in}:v]{','.join(ov_steps)}[{ov_v}]")
                next_main_v = f"v_after_ov{ov_idx}"
                filter_parts.append(
                    f"[{cur_v}][{ov_v}]overlay="
                    f"x=({ov.x:.4f}*W)-(w/2):y=({ov.y:.4f}*H)-(h/2):"
                    f"enable='between(t,{ov_start:.4f},{ov_end:.4f})':eof_action=pass[{next_main_v}]"
                )
                cur_v = next_main_v

            elif ov.kind == "video":
                max_ov_src = max(0.1, ov_media.duration)
                t_st = max(0.0, min(ov.trim_start, max_ov_src - 0.1))
                play_dur = min(ov_dur, max_ov_src - t_st)
                if play_dur <= 0.05:
                    continue
                actual_end = min(total_dur, ov_start + play_dur)

                cmd.extend(["-ss", f"{t_st:.4f}", "-t", f"{play_dur:.4f}", "-i", str(ov_path)])
                ov_in = input_idx
                input_idx += 1

                ov_steps = [
                    f"scale={ov_w}:-2",
                    "format=rgba",
                    f"fps={fps}",
                    f"trim=duration={play_dur:.4f}",
                ]
                if ov.opacity < 0.99:
                    ov_steps.append(f"colorchannelmixer=aa={max(0.0, ov.opacity):.3f}")
                ov_steps.append(f"setpts=PTS-STARTPTS+{ov_start:.4f}/TB")

                ov_v = f"ov_v{ov_idx}"
                filter_parts.append(f"[{ov_in}:v]{','.join(ov_steps)}[{ov_v}]")
                next_main_v = f"v_after_ov{ov_idx}"
                filter_parts.append(
                    f"[{cur_v}][{ov_v}]overlay="
                    f"x=({ov.x:.4f}*W)-(w/2):y=({ov.y:.4f}*H)-(h/2):"
                    f"enable='between(t,{ov_start:.4f},{actual_end:.4f})':eof_action=pass[{next_main_v}]"
                )
                cur_v = next_main_v

                if ov_media.has_audio and not ov.muted and ov.volume > 0:
                    delay_ms = int(round(ov_start * 1000))
                    ov_a = f"ov_a{ov_idx}"
                    filter_parts.append(
                        f"[{ov_in}:a]asetpts=PTS-STARTPTS,atrim=duration={play_dur:.4f},"
                        f"aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,"
                        f"volume={ov.volume:.3f},adelay={delay_ms}|{delay_ms}[{ov_a}]"
                    )
                    extra_audio_labels.append(ov_a)

        # 4. Separate Audio / BGM Track (A1)
        for a_idx, aclip in enumerate(req.audio_clips):
            if aclip.muted or aclip.volume <= 0 or aclip.start >= total_dur - 0.02:
                continue
            a_media = media_store.get_item(aclip.media_id)
            a_path = media_store.resolve_path(aclip.media_id)
            if not a_media or not a_path or not a_media.has_audio:
                continue

            max_a = max(0.2, a_media.duration)
            a_st = max(0.0, min(aclip.trim_start, max_a - 0.1))
            a_en = max(a_st + 0.1, min(aclip.trim_end, max_a))
            avail_timeline = max(0.05, total_dur - aclip.start)
            a_dur = round(min(a_en - a_st, avail_timeline), 4)
            if a_dur <= 0.05:
                continue

            cmd.extend(["-ss", f"{a_st:.4f}", "-t", f"{a_dur:.4f}", "-i", str(a_path)])
            bgm_in = input_idx
            input_idx += 1

            delay_ms = int(round(aclip.start * 1000))
            bgm_steps = [
                "asetpts=PTS-STARTPTS",
                f"atrim=duration={a_dur:.4f}",
                "asetpts=PTS-STARTPTS",
                "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo",
                f"volume={aclip.volume:.3f}",
            ]
            fi = min(aclip.fade_in, a_dur * 0.45)
            fo = min(aclip.fade_out, a_dur * 0.45)
            if fi >= 0.05:
                bgm_steps.append(f"afade=t=in:st=0:d={fi:.4f}")
            if fo >= 0.05:
                bgm_steps.append(f"afade=t=out:st={max(0.0, a_dur - fo):.4f}:d={fo:.4f}")
            if delay_ms > 0:
                bgm_steps.append(f"adelay={delay_ms}|{delay_ms}")

            bgm_lbl = f"bgm_{a_idx}"
            filter_parts.append(f"[{bgm_in}:a]{','.join(bgm_steps)}[{bgm_lbl}]")
            extra_audio_labels.append(bgm_lbl)

        # 5. Final Audio Mix + soft limiter when boosted above 100%
        final_a = cur_a
        if extra_audio_labels:
            all_a = "".join(f"[{lbl}]" for lbl in [cur_a, *extra_audio_labels])
            count_a = 1 + len(extra_audio_labels)
            filter_parts.append(
                f"{all_a}amix=inputs={count_a}:duration=first:dropout_transition=0:normalize=0[a_mixed]"
            )
            final_a = "a_mixed"

        has_boost = (
            any((not c.muted and c.volume > 1.01) for c in req.video_clips)
            or any((o.kind == "video" and not o.muted and o.volume > 1.01) for o in req.overlays)
            or any((not a.muted and a.volume > 1.01) for a in req.audio_clips)
        )
        if has_boost:
            filter_parts.append(
                f"[{final_a}]alimiter=limit=0.98:attack=5:release=50:level=disabled[a_final]"
            )
            final_a = "a_final"

        # Ensure final video is yuv420p for universal mobile/desktop playback
        filter_parts.append(f"[{cur_v}]format=yuv420p[v_final]")

        extra_v_flags = ["-g", "10", "-bf", "0"] if preview_mode else []
        filter_script = ";".join(filter_parts)
        cmd.extend(
            [
                "-filter_complex",
                filter_script,
                "-map",
                "[v_final]",
                "-map",
                f"[{final_a}]",
                "-c:v",
                "libx264",
                "-preset",
                preset,
                "-crf",
                crf,
                *extra_v_flags,
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                "-progress",
                "pipe:1",
                "-nostats",
                str(out_path),
            ]
        )
        return cmd, total_dur

    def _build_wav_command(
        self, media_store: MediaStore, req: ExportRequest, out_path: Path
    ) -> Tuple[List[str], float]:
        cmd: List[str] = ["ffmpeg", "-y", "-nostdin"]
        filter_parts: List[str] = []
        input_idx = 0

        clip_durs: List[float] = []
        a_labels: List[str] = []

        for idx, clip in enumerate(req.video_clips):
            media = media_store.get_item(clip.media_id)
            media_path = media_store.resolve_path(clip.media_id)
            if not media or not media_path:
                raise ValueError(f"Media '{clip.media_id}' tidak ditemukan.")

            max_dur = max(0.2, media.duration)
            t_start = max(0.0, min(clip.trim_start, max_dur - 0.1))
            t_end = max(t_start + 0.1, min(clip.trim_end, max_dur))
            dur = round(t_end - t_start, 4)
            clip_durs.append(dur)

            a_lbl = f"va{idx}"
            if media.has_audio:
                cmd.extend(["-vn", "-ss", f"{t_start:.4f}", "-t", f"{dur:.4f}", "-i", str(media_path)])
                cur_in = input_idx
                input_idx += 1
                vol = 0.0 if clip.muted else clip.volume
                a_steps = [
                    "asetpts=PTS-STARTPTS",
                    f"atrim=duration={dur:.4f}",
                    "asetpts=PTS-STARTPTS",
                    "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo",
                    f"volume={vol:.3f}",
                ]
                if not clip.muted and vol > 0:
                    fi = min(clip.fade_in, dur * 0.45)
                    fo = min(clip.fade_out, dur * 0.45)
                    if fi >= 0.05:
                        a_steps.append(f"afade=t=in:st=0:d={fi:.4f}")
                    if fo >= 0.05:
                        a_steps.append(f"afade=t=out:st={max(0.0, dur - fo):.4f}:d={fo:.4f}")
                filter_parts.append(f"[{cur_in}:a]{','.join(a_steps)}[{a_lbl}]")
            else:
                filter_parts.append(f"anullsrc=r=44100:cl=stereo:d={dur:.4f}[{a_lbl}]")
            a_labels.append(a_lbl)

        if a_labels:
            cur_a = a_labels[0]
            cum_dur = clip_durs[0]
            for i in range(1, len(req.video_clips)):
                prev_clip = req.video_clips[i - 1]
                trans = prev_clip.transition_out
                td = trans.duration if trans.type != "none" else 0.0
                td = min(td, clip_durs[i - 1] * 0.45, clip_durs[i] * 0.45, max(0.0, cum_dur - 0.05))
                next_a = f"ax{i}"
                if td >= 0.08:
                    filter_parts.append(
                        f"[{cur_a}][{a_labels[i]}]acrossfade=d={td:.4f}:c1=tri:c2=tri[{next_a}]"
                    )
                    cum_dur = cum_dur + clip_durs[i] - td
                else:
                    filter_parts.append(
                        f"[{cur_a}][{a_labels[i]}]concat=n=2:v=0:a=1[{next_a}]"
                    )
                    cum_dur = cum_dur + clip_durs[i]
                cur_a = next_a
            total_dur = max(0.1, round(cum_dur, 4))
        else:
            # Audio-only timeline without V1 video clips
            max_a_end = 0.0
            for aclip in req.audio_clips:
                dur = max(0.1, aclip.trim_end - aclip.trim_start)
                max_a_end = max(max_a_end, aclip.start + dur)
            total_dur = max(0.5, round(max_a_end, 4))
            cur_a = "a_base_null"
            filter_parts.append(f"anullsrc=r=44100:cl=stereo:d={total_dur:.4f}[{cur_a}]")

        extra_audio_labels: List[str] = []

        # Video overlay audio
        for ov_idx, ov in enumerate(req.overlays):
            if ov.kind != "video" or not ov.media_id or ov.muted or ov.volume <= 0:
                continue
            if ov.start >= total_dur - 0.02:
                continue
            ov_media = media_store.get_item(ov.media_id)
            ov_path = media_store.resolve_path(ov.media_id)
            if not ov_media or not ov_path or not ov_media.has_audio:
                continue
            max_ov_src = max(0.1, ov_media.duration)
            t_st = max(0.0, min(ov.trim_start, max_ov_src - 0.1))
            ov_end = min(total_dur, ov.start + ov.duration)
            play_dur = round(min(ov_end - ov.start, max_ov_src - t_st), 4)
            if play_dur <= 0.05:
                continue
            cmd.extend(["-vn", "-ss", f"{t_st:.4f}", "-t", f"{play_dur:.4f}", "-i", str(ov_path)])
            ov_in = input_idx
            input_idx += 1
            delay_ms = int(round(max(0.0, ov.start) * 1000))
            ov_a = f"ov_a{ov_idx}"
            filter_parts.append(
                f"[{ov_in}:a]asetpts=PTS-STARTPTS,atrim=duration={play_dur:.4f},"
                f"aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,"
                f"volume={ov.volume:.3f},adelay={delay_ms}|{delay_ms}[{ov_a}]"
            )
            extra_audio_labels.append(ov_a)

        # BGM / Audio Track clips
        for a_idx, aclip in enumerate(req.audio_clips):
            if aclip.muted or aclip.volume <= 0 or aclip.start >= total_dur - 0.02:
                continue
            a_media = media_store.get_item(aclip.media_id)
            a_path = media_store.resolve_path(aclip.media_id)
            if not a_media or not a_path or not a_media.has_audio:
                continue
            max_a = max(0.2, a_media.duration)
            a_st = max(0.0, min(aclip.trim_start, max_a - 0.1))
            a_en = max(a_st + 0.1, min(aclip.trim_end, max_a))
            avail_timeline = max(0.05, total_dur - aclip.start)
            a_dur = round(min(a_en - a_st, avail_timeline), 4)
            if a_dur <= 0.05:
                continue

            cmd.extend(["-vn", "-ss", f"{a_st:.4f}", "-t", f"{a_dur:.4f}", "-i", str(a_path)])
            bgm_in = input_idx
            input_idx += 1

            delay_ms = int(round(aclip.start * 1000))
            bgm_steps = [
                "asetpts=PTS-STARTPTS",
                f"atrim=duration={a_dur:.4f}",
                "asetpts=PTS-STARTPTS",
                "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo",
                f"volume={aclip.volume:.3f}",
            ]
            fi = min(aclip.fade_in, a_dur * 0.45)
            fo = min(aclip.fade_out, a_dur * 0.45)
            if fi >= 0.05:
                bgm_steps.append(f"afade=t=in:st=0:d={fi:.4f}")
            if fo >= 0.05:
                bgm_steps.append(f"afade=t=out:st={max(0.0, a_dur - fo):.4f}:d={fo:.4f}")
            if delay_ms > 0:
                bgm_steps.append(f"adelay={delay_ms}|{delay_ms}")

            bgm_lbl = f"bgm_{a_idx}"
            filter_parts.append(f"[{bgm_in}:a]{','.join(bgm_steps)}[{bgm_lbl}]")
            extra_audio_labels.append(bgm_lbl)

        final_a = cur_a
        if extra_audio_labels:
            all_a = "".join(f"[{lbl}]" for lbl in [cur_a, *extra_audio_labels])
            count_a = 1 + len(extra_audio_labels)
            filter_parts.append(
                f"{all_a}amix=inputs={count_a}:duration=first:dropout_transition=0:normalize=0[a_mixed]"
            )
            final_a = "a_mixed"

        has_boost = (
            any((not c.muted and c.volume > 1.01) for c in req.video_clips)
            or any((o.kind == "video" and not o.muted and o.volume > 1.01) for o in req.overlays)
            or any((not a.muted and a.volume > 1.01) for a in req.audio_clips)
        )
        if has_boost:
            filter_parts.append(
                f"[{final_a}]alimiter=limit=0.98:attack=5:release=50:level=disabled[a_final]"
            )
            final_a = "a_final"

        filter_script = ";".join(filter_parts)
        cmd.extend(
            [
                "-filter_complex",
                filter_script,
                "-map",
                f"[{final_a}]",
                "-vn",
                "-c:a",
                "pcm_s16le",
                "-ar",
                "44100",
                "-ac",
                "2",
                "-progress",
                "pipe:1",
                "-nostats",
                str(out_path),
            ]
        )
        return cmd, total_dur

    def _run_export(
        self,
        job_id: str,
        project_id: str,
        media_store: MediaStore,
        req: ExportRequest,
        out_name: str,
        preview_mode: bool = False,
    ) -> None:
        if preview_mode:
            out_path = media_store.project_dir / f"preview_tmp_{job_id}.mp4"
        else:
            out_path = media_store.export_dir / out_name
        is_wav = req.export_settings.output_format == "wav"
        temp_files: List[Path] = []
        try:
            cmd, total_dur = self._build_ffmpeg_command(
                job_id, media_store, req, out_path, temp_files, preview_mode=preview_mode
            )
            self._update_job(
                job_id,
                status="running",
                progress=1.0,
                duration=total_dur,
                message=(
                    "Merender In-Frame..."
                    if preview_mode
                    else ("Mengekspor audio WAV..." if is_wav else "Merender video dengan FFmpeg...")
                ),
            )

            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=SUBPROCESS_FLAGS,
            )
            with self._lock:
                self._procs[job_id] = proc

            stderr_lines: List[str] = []

            def _drain_stderr() -> None:
                if not proc.stderr:
                    return
                for err_line in proc.stderr:
                    stderr_lines.append(err_line.rstrip())
                    if len(stderr_lines) > 40:
                        stderr_lines.pop(0)

            stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
            stderr_thread.start()

            if proc.stdout:
                for line in proc.stdout:
                    if job_id in self._cancelled:
                        break
                    line = line.strip()
                    if line.startswith("out_time_us="):
                        try:
                            us = int(line.split("=", 1)[1])
                            pct = min(99.0, max(1.0, (us / 1_000_000.0 / total_dur) * 100.0))
                            self._update_job(
                                job_id,
                                progress=round(pct, 1),
                                message=f"Merender video... {pct:.0f}%",
                            )
                        except ValueError:
                            pass
                    elif line == "progress=end":
                        self._update_job(
                            job_id,
                            progress=99.5,
                            message="Menyelesaikan file WAV..." if is_wav else "Menyelesaikan file MP4...",
                        )

            stderr_thread.join(timeout=2.0)
            ret = proc.wait()

            if job_id in self._cancelled:
                out_path.unlink(missing_ok=True)
                return

            if ret != 0 or not out_path.exists():
                tail = "\n".join(stderr_lines[-8:])
                self._update_job(
                    job_id,
                    status="error",
                    message=f"Render gagal (kode {ret}): {tail}",
                )
                return

            if preview_mode:
                os.replace(out_path, media_store.preview_file)
                self._update_job(
                    job_id,
                    status="done",
                    progress=100.0,
                    message="Render In-Frame selesai! Playback siap lancar.",
                    download_url=f"/projects_files/{project_id}/preview_cache.mp4?v={job_id}",
                )
            else:
                self._update_job(
                    job_id,
                    status="done",
                    progress=100.0,
                    message=(
                        "Export selesai! Audio WAV siap diunduh."
                        if is_wav
                        else "Export selesai! Video siap diunduh."
                    ),
                    download_url=f"/api/projects/{project_id}/exports/{out_name}",
                )
        except Exception as exc:
            self._update_job(job_id, status="error", message=f"Error: {exc}")
        finally:
            with self._lock:
                self._procs.pop(job_id, None)
            for tf in temp_files:
                tf.unlink(missing_ok=True)
