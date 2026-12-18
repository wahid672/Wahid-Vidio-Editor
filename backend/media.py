from __future__ import annotations

from array import array
import json
import mimetypes
import os
import re
import shutil
import subprocess
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Optional

from PIL import Image

from .models import (
    MediaItem,
    ProjectData,
    ProjectFullResponse,
    ProjectSaveRequest,
    ProjectSummary,
)

BASE_DATA_DIR = Path(
    os.environ.get("WAHID_DATA_DIR")
    or (Path(__file__).resolve().parent.parent / "workspace_data")
)
PROJECTS_DIR = BASE_DATA_DIR / "projects"
TEMP_DIR = BASE_DATA_DIR / "temp"
SUBPROCESS_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _atomic_write_text(path: Path, text: str) -> None:
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(text, encoding="utf-8")
    os.replace(tmp_path, path)

VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
AUDIO_EXTS = {".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"}


def ensure_dirs() -> None:
    for folder in (BASE_DATA_DIR, PROJECTS_DIR, TEMP_DIR):
        folder.mkdir(parents=True, exist_ok=True)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _valid_project_id(project_id: str) -> bool:
    return bool(re.fullmatch(r"[a-zA-Z0-9_-]{3,48}", project_id or ""))


def detect_media_type(filename: str, content_type: Optional[str] = None) -> Optional[str]:
    ext = Path(filename).suffix.lower()
    if ext in VIDEO_EXTS:
        return "video"
    if ext in IMAGE_EXTS:
        return "image"
    if ext in AUDIO_EXTS:
        return "audio"
    if content_type:
        if content_type.startswith("video/"):
            return "video"
        if content_type.startswith("image/"):
            return "image"
        if content_type.startswith("audio/"):
            return "audio"
    guessed, _ = mimetypes.guess_type(filename)
    if guessed:
        prefix = guessed.split("/", 1)[0]
        if prefix in ("video", "image", "audio"):
            return prefix
    return None


def _parse_fps(rate_str: str) -> float:
    if not rate_str or rate_str == "0/0":
        return 30.0
    if "/" in rate_str:
        num, den = rate_str.split("/", 1)
        try:
            d = float(den)
            return round(float(num) / d, 3) if d > 0 else 30.0
        except ValueError:
            return 30.0
    try:
        return round(float(rate_str), 3)
    except ValueError:
        return 30.0


def probe_media(file_path: Path, media_type: str) -> dict:
    cmd = [
        "ffprobe",
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(file_path),
    ]
    res = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
    if res.returncode != 0:
        raise RuntimeError(f"ffprobe gagal membaca file: {res.stderr.strip()}")

    data = json.loads(res.stdout or "{}")
    streams = data.get("streams", [])
    fmt = data.get("format", {})

    duration = 0.0
    try:
        duration = float(fmt.get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0

    width = 0
    height = 0
    fps = 30.0
    has_audio = False

    for stream in streams:
        codec_type = stream.get("codec_type")
        if codec_type == "video" and width == 0:
            width = int(stream.get("width") or 0)
            height = int(stream.get("height") or 0)
            fps = _parse_fps(stream.get("avg_frame_rate") or stream.get("r_frame_rate") or "30/1")
            if duration <= 0.0:
                try:
                    duration = float(stream.get("duration") or 0.0)
                except (TypeError, ValueError):
                    pass
        elif codec_type == "audio":
            has_audio = True
            if duration <= 0.0:
                try:
                    duration = float(stream.get("duration") or 0.0)
                except (TypeError, ValueError):
                    pass

    if media_type == "image":
        if width == 0 or height == 0:
            with Image.open(file_path) as img:
                width, height = img.size
        duration = 5.0

    return {
        "duration": round(max(duration, 0.1 if media_type != "image" else 5.0), 3),
        "width": width,
        "height": height,
        "fps": fps if fps > 0 else 30.0,
        "has_audio": has_audio,
    }


def generate_thumbnail(
    file_path: Path, thumb_dir: Path, project_id: str, media_id: str, media_type: str, duration: float
) -> Optional[str]:
    thumb_path = thumb_dir / f"{media_id}.jpg"
    if media_type == "audio":
        return None
    if media_type == "image":
        try:
            with Image.open(file_path) as img:
                rgb = img.convert("RGB")
                rgb.thumbnail((320, 320))
                rgb.save(thumb_path, format="JPEG", quality=82)
            return f"/projects_files/{project_id}/thumbs/{media_id}.jpg"
        except Exception:
            return None

    seek_sec = min(1.0, max(0.0, duration * 0.25))
    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{seek_sec:.3f}",
        "-i",
        str(file_path),
        "-vframes",
        "1",
        "-vf",
        "scale=320:-2",
        "-q:v",
        "4",
        str(thumb_path),
    ]
    res = subprocess.run(
        cmd,
        capture_output=True,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
    if res.returncode == 0 and thumb_path.exists():
        return f"/projects_files/{project_id}/thumbs/{media_id}.jpg"
    return None


def extract_waveform_peaks(file_path: Path, duration: float, has_audio: bool) -> list[float]:
    """Extract normalized mono amplitude peaks (0..1) via FFmpeg without video decode."""
    if not has_audio:
        return []
    cmd = [
        "ffmpeg",
        "-y",
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(file_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "1000",
        "-f",
        "s16le",
        "pipe:1",
    ]
    res = subprocess.run(
        cmd,
        capture_output=True,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
    if res.returncode != 0 or not res.stdout:
        return []

    raw_len = len(res.stdout) - (len(res.stdout) % 2)
    if raw_len < 2:
        return []
    samples = array("h")
    samples.frombytes(res.stdout[:raw_len])
    total = len(samples)
    if total == 0:
        return []

    num_bins = max(60, min(420, int(round(max(1.0, duration) * 8))))
    step = total / num_bins
    peaks: list[float] = []
    for i in range(num_bins):
        s_idx = int(i * step)
        e_idx = max(s_idx + 1, min(total, int((i + 1) * step)))
        chunk = samples[s_idx:e_idx]
        peak = max((abs(v) for v in chunk), default=0) / 32768.0
        peaks.append(round(min(1.0, peak), 3))
    return peaks


class MediaStore:
    """Manages media uploads, thumbnails, and exports inside a single project directory."""

    def __init__(self, project_id: str, project_dir: Path) -> None:
        self.project_id = project_id
        self.project_dir = project_dir
        self.upload_dir = project_dir / "uploads"
        self.thumb_dir = project_dir / "thumbs"
        self.export_dir = project_dir / "exports"
        self.preview_file = project_dir / "preview_cache.mp4"
        self.index_file = project_dir / "media_index.json"
        for d in (self.project_dir, self.upload_dir, self.thumb_dir, self.export_dir):
            d.mkdir(parents=True, exist_ok=True)
        self._items: Dict[str, MediaItem] = {}
        self._lock = threading.Lock()
        self._load_index()

    def _load_index(self) -> None:
        changed = False
        if self.index_file.exists():
            try:
                raw = json.loads(self.index_file.read_text(encoding="utf-8"))
                for item_dict in raw:
                    item = MediaItem(**item_dict)
                    fpath = self.get_file_path(item.id, item.filename)
                    if fpath.exists():
                        if item.has_audio and not item.peaks:
                            item.peaks = extract_waveform_peaks(fpath, item.duration, True)
                            changed = True
                        self._items[item.id] = item
            except Exception:
                self._items = {}
        if changed:
            self._save_index()
        self._recover_orphan_uploads()

    def _recover_orphan_uploads(self) -> None:
        """Recover any media files in uploads/ that are missing from media_index.json."""
        if not self.upload_dir.exists():
            return
        known_paths = {
            self.get_file_path(item.id, item.filename).resolve()
            for item in self._items.values()
        }
        changed = False
        for fpath in sorted(self.upload_dir.iterdir()):
            if not fpath.is_file() or fpath.resolve() in known_paths:
                continue
            media_type = detect_media_type(fpath.name)
            if not media_type:
                continue
            media_id = (
                fpath.stem
                if re.fullmatch(r"[a-zA-Z0-9_-]{3,48}", fpath.stem)
                else uuid.uuid4().hex[:12]
            )
            if media_id in self._items:
                media_id = uuid.uuid4().hex[:12]
            try:
                info = probe_media(fpath, media_type)
            except Exception:
                continue
            thumb_url = generate_thumbnail(
                fpath, self.thumb_dir, self.project_id, media_id, media_type, info["duration"]
            )
            peaks = extract_waveform_peaks(fpath, info["duration"], info["has_audio"])
            self._items[media_id] = MediaItem(
                id=media_id,
                filename=fpath.name,
                media_type=media_type,
                url=f"/projects_files/{self.project_id}/uploads/{fpath.name}",
                thumb_url=thumb_url,
                duration=info["duration"],
                width=info["width"],
                height=info["height"],
                fps=info["fps"],
                has_audio=info["has_audio"],
                size_bytes=fpath.stat().st_size,
                peaks=peaks,
            )
            changed = True
        if changed:
            self._save_index()

    def _save_index(self) -> None:
        payload = [item.model_dump() for item in self._items.values()]
        _atomic_write_text(self.index_file, json.dumps(payload, indent=2))

    def get_file_path(self, media_id: str, filename: str) -> Path:
        ext = Path(filename).suffix.lower()
        return self.upload_dir / f"{media_id}{ext}"

    def list_items(self) -> list[MediaItem]:
        with self._lock:
            return list(self._items.values())

    def get_item(self, media_id: str) -> Optional[MediaItem]:
        with self._lock:
            return self._items.get(media_id)

    def resolve_path(self, media_id: str) -> Optional[Path]:
        item = self.get_item(media_id)
        if not item:
            return None
        path = self.get_file_path(item.id, item.filename)
        return path if path.exists() else None

    def register_upload(
        self, filename: str, raw_bytes: bytes, content_type: Optional[str] = None
    ) -> MediaItem:
        media_type = detect_media_type(filename, content_type)
        if not media_type:
            raise ValueError(f"Format file '{filename}' tidak didukung.")

        media_id = uuid.uuid4().hex[:12]
        safe_name = Path(filename).name
        dest_path = self.get_file_path(media_id, safe_name)
        dest_path.write_bytes(raw_bytes)

        try:
            info = probe_media(dest_path, media_type)
        except Exception:
            dest_path.unlink(missing_ok=True)
            raise

        thumb_url = generate_thumbnail(
            dest_path, self.thumb_dir, self.project_id, media_id, media_type, info["duration"]
        )
        peaks = extract_waveform_peaks(dest_path, info["duration"], info["has_audio"])
        item = MediaItem(
            id=media_id,
            filename=safe_name,
            media_type=media_type,
            url=f"/projects_files/{self.project_id}/uploads/{dest_path.name}",
            thumb_url=thumb_url,
            duration=info["duration"],
            width=info["width"],
            height=info["height"],
            fps=info["fps"],
            has_audio=info["has_audio"],
            size_bytes=len(raw_bytes),
            peaks=peaks,
        )
        with self._lock:
            self._items[media_id] = item
            self._save_index()
        return item

    def delete_item(self, media_id: str) -> bool:
        with self._lock:
            item = self._items.pop(media_id, None)
            if not item:
                return False
            for path in (
                self.get_file_path(item.id, item.filename),
                self.thumb_dir / f"{media_id}.jpg",
            ):
                try:
                    path.unlink(missing_ok=True)
                except PermissionError:
                    pass
            self._save_index()
            return True


class ProjectRepository:
    """Manages project folders under workspace_data/projects/."""

    def __init__(self) -> None:
        ensure_dirs()
        self._stores: Dict[str, MediaStore] = {}
        self._lock = threading.Lock()

    def _project_dir(self, project_id: str) -> Path:
        if not _valid_project_id(project_id):
            raise ValueError("ID proyek tidak valid.")
        return PROJECTS_DIR / project_id

    def _project_file(self, project_id: str) -> Path:
        return self._project_dir(project_id) / "project.json"

    def get_media_store(self, project_id: str) -> Optional[MediaStore]:
        if not _valid_project_id(project_id):
            return None
        p_file = self._project_file(project_id)
        if not p_file.exists():
            return None
        with self._lock:
            store = self._stores.get(project_id)
            if not store:
                store = MediaStore(project_id, self._project_dir(project_id))
                self._stores[project_id] = store
            return store

    def create_project(
        self, project_name: str = "Proyek Baru", aspect_ratio: str = "16:9"
    ) -> ProjectFullResponse:
        project_id = f"proj_{uuid.uuid4().hex[:10]}"
        now = _now_iso()
        proj = ProjectData(
            id=project_id,
            project_name=(project_name or "Proyek Baru").strip() or "Proyek Baru",
            aspect_ratio=aspect_ratio if aspect_ratio in ("16:9", "9:16", "1:1") else "16:9",
            created_at=now,
            updated_at=now,
        )
        p_dir = self._project_dir(project_id)
        p_dir.mkdir(parents=True, exist_ok=True)
        _atomic_write_text(self._project_file(project_id), proj.model_dump_json(indent=2))
        store = MediaStore(project_id, p_dir)
        with self._lock:
            self._stores[project_id] = store
        return ProjectFullResponse(project=proj, media=[])

    def list_projects(self) -> list[ProjectSummary]:
        ensure_dirs()
        summaries: list[ProjectSummary] = []
        for entry in PROJECTS_DIR.iterdir():
            if not entry.is_dir() or not _valid_project_id(entry.name):
                continue
            p_file = entry / "project.json"
            if not p_file.exists():
                uploads_dir = entry / "uploads"
                if uploads_dir.exists() and any(uploads_dir.iterdir()):
                    now = _now_iso()
                    recovered = ProjectData(
                        id=entry.name,
                        project_name=f"Proyek_Pulihan_{entry.name[-4:]}",
                        aspect_ratio="16:9",
                        created_at=now,
                        updated_at=now,
                    )
                    _atomic_write_text(p_file, recovered.model_dump_json(indent=2))
                else:
                    continue
            try:
                proj = ProjectData.model_validate_json(p_file.read_text(encoding="utf-8"))
                store = self.get_media_store(proj.id)
                media_cnt = len(store.list_items()) if store else 0
                summaries.append(
                    ProjectSummary(
                        id=proj.id,
                        project_name=proj.project_name,
                        aspect_ratio=proj.aspect_ratio,
                        clip_count=len(proj.video_clips),
                        overlay_count=len(proj.overlays),
                        media_count=media_cnt,
                        created_at=proj.created_at,
                        updated_at=proj.updated_at,
                    )
                )
            except Exception:
                continue
        summaries.sort(key=lambda s: s.updated_at, reverse=True)
        return summaries

    def get_project(self, project_id: str) -> Optional[ProjectFullResponse]:
        if not _valid_project_id(project_id):
            return None
        p_file = self._project_file(project_id)
        if not p_file.exists():
            return None
        proj = ProjectData.model_validate_json(p_file.read_text(encoding="utf-8"))
        store = self.get_media_store(project_id)
        media = store.list_items() if store else []
        preview_url = None
        if store and store.preview_file.exists() and proj.preview_hash:
            ts = int(store.preview_file.stat().st_mtime)
            preview_url = f"/projects_files/{project_id}/preview_cache.mp4?v={ts}"
        return ProjectFullResponse(project=proj, media=media, preview_url=preview_url)

    def get_or_create_default(self) -> ProjectFullResponse:
        existing = self.list_projects()
        if existing:
            loaded = self.get_project(existing[0].id)
            if loaded:
                return loaded
        return self.create_project("Proyek_Video", "16:9")

    def save_project(self, project_id: str, req: ProjectSaveRequest) -> Optional[ProjectData]:
        if not _valid_project_id(project_id):
            return None
        p_file = self._project_file(project_id)
        if not p_file.exists():
            return None
        existing = ProjectData.model_validate_json(p_file.read_text(encoding="utf-8"))
        updated = ProjectData(
            id=project_id,
            project_name=(req.project_name or existing.project_name).strip() or "Proyek_Video",
            aspect_ratio=req.aspect_ratio,
            video_clips=req.video_clips,
            overlays=req.overlays,
            audio_clips=req.audio_clips,
            preview_hash=req.preview_hash if req.preview_hash is not None else existing.preview_hash,
            created_at=existing.created_at,
            updated_at=_now_iso(),
        )
        _atomic_write_text(p_file, updated.model_dump_json(indent=2))
        return updated

    def delete_project(self, project_id: str) -> bool:
        if not _valid_project_id(project_id):
            return False
        p_dir = self._project_dir(project_id)
        if not p_dir.exists():
            return False
        with self._lock:
            self._stores.pop(project_id, None)
        shutil.rmtree(p_dir, ignore_errors=True)
        return True
