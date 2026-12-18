from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


class MediaItem(BaseModel):
    id: str
    filename: str
    media_type: Literal["video", "image", "audio"]
    url: str
    thumb_url: Optional[str] = None
    duration: float = 0.0
    width: int = 0
    height: int = 0
    fps: float = 30.0
    has_audio: bool = False
    size_bytes: int = 0
    peaks: list[float] = Field(default_factory=list)


class TransitionSpec(BaseModel):
    type: Literal[
        "none",
        "fade",
        "fadeblack",
        "slideleft",
        "slideright",
        "wipeleft",
        "wiperight",
        "circleopen",
    ] = "none"
    duration: float = Field(default=0.6, ge=0.1, le=3.0)


class VideoClip(BaseModel):
    id: str
    media_id: str
    trim_start: float = Field(default=0.0, ge=0.0)
    trim_end: float = Field(gt=0.0)
    volume: float = Field(default=1.0, ge=0.0, le=2.0)
    muted: bool = False
    fade_in: float = Field(default=0.0, ge=0.0, le=10.0)
    fade_out: float = Field(default=0.0, ge=0.0, le=10.0)
    transition_out: TransitionSpec = Field(default_factory=TransitionSpec)


class OverlayItem(BaseModel):
    id: str
    kind: Literal["image", "video", "text"]
    media_id: Optional[str] = None
    start: float = Field(default=0.0, ge=0.0)
    duration: float = Field(default=3.0, gt=0.05)
    trim_start: float = Field(default=0.0, ge=0.0)
    x: float = Field(default=0.5, ge=0.0, le=1.0)
    y: float = Field(default=0.5, ge=0.0, le=1.0)
    scale: float = Field(default=0.35, ge=0.05, le=1.5)
    opacity: float = Field(default=1.0, ge=0.0, le=1.0)
    volume: float = Field(default=1.0, ge=0.0, le=2.0)
    muted: bool = True
    text: str = ""
    font_size: int = Field(default=44, ge=12, le=180)
    text_color: str = "#ffffff"
    bg_color: str = "#000000"
    bg_opacity: float = Field(default=0.55, ge=0.0, le=1.0)


class AudioClip(BaseModel):
    id: str
    media_id: str
    start: float = Field(default=0.0, ge=0.0)
    trim_start: float = Field(default=0.0, ge=0.0)
    trim_end: float = Field(gt=0.0)
    volume: float = Field(default=0.5, ge=0.0, le=2.0)
    muted: bool = False
    fade_in: float = Field(default=0.5, ge=0.0, le=10.0)
    fade_out: float = Field(default=0.5, ge=0.0, le=10.0)


class ExportSettings(BaseModel):
    output_format: Literal["mp4", "wav"] = "mp4"
    aspect_ratio: Literal["16:9", "9:16", "1:1"] = "16:9"
    resolution: Literal["1080p", "720p", "480p"] = "720p"
    fps: Literal[24, 30, 60] = 30
    quality: Literal["high", "medium", "fast"] = "medium"
    fit_mode: Literal["contain", "cover", "blur"] = "contain"


class ExportRequest(BaseModel):
    project_name: str = "Proyek_Video"
    video_clips: list[VideoClip] = Field(default_factory=list)
    overlays: list[OverlayItem] = Field(default_factory=list)
    audio_clips: list[AudioClip] = Field(default_factory=list)
    export_settings: ExportSettings = Field(default_factory=ExportSettings)


class ExportJobStatus(BaseModel):
    job_id: str
    project_id: Optional[str] = None
    status: Literal["queued", "running", "done", "error", "cancelled"]
    progress: float = 0.0
    message: str = ""
    download_url: Optional[str] = None
    output_filename: Optional[str] = None
    duration: float = 0.0


class ProjectData(BaseModel):
    id: str
    project_name: str = "Proyek_Video"
    aspect_ratio: Literal["16:9", "9:16", "1:1"] = "16:9"
    video_clips: list[VideoClip] = Field(default_factory=list)
    overlays: list[OverlayItem] = Field(default_factory=list)
    audio_clips: list[AudioClip] = Field(default_factory=list)
    preview_hash: Optional[str] = None
    created_at: str
    updated_at: str


class ProjectCreateRequest(BaseModel):
    project_name: str = "Proyek Baru"
    aspect_ratio: Literal["16:9", "9:16", "1:1"] = "16:9"


class ProjectSaveRequest(BaseModel):
    project_name: str = "Proyek_Video"
    aspect_ratio: Literal["16:9", "9:16", "1:1"] = "16:9"
    video_clips: list[VideoClip] = Field(default_factory=list)
    overlays: list[OverlayItem] = Field(default_factory=list)
    audio_clips: list[AudioClip] = Field(default_factory=list)
    preview_hash: Optional[str] = None


class PreviewRenderRequest(BaseModel):
    project_name: str = "Proyek_Video"
    aspect_ratio: Literal["16:9", "9:16", "1:1"] = "16:9"
    video_clips: list[VideoClip]
    overlays: list[OverlayItem] = Field(default_factory=list)
    audio_clips: list[AudioClip] = Field(default_factory=list)
    preview_hash: str = ""


class ProjectSummary(BaseModel):
    id: str
    project_name: str
    aspect_ratio: str
    clip_count: int = 0
    overlay_count: int = 0
    media_count: int = 0
    created_at: str
    updated_at: str


class ProjectFullResponse(BaseModel):
    project: ProjectData
    media: list[MediaItem] = Field(default_factory=list)
    preview_url: Optional[str] = None
