from __future__ import annotations

import argparse
import os
import socket
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent


def _ensure_local_ffmpeg_in_path() -> None:
    local_app = Path(os.environ.get("LOCALAPPDATA", ""))
    extra_dirs = [
        BASE_DIR / "tools" / "ffmpeg" / "bin",
        local_app / "Microsoft" / "WinGet" / "Links",
    ]
    winget_pkgs = local_app / "Microsoft" / "WinGet" / "Packages"
    if winget_pkgs.exists():
        for pkg in winget_pkgs.glob("Gyan.FFmpeg*"):
            for bin_dir in pkg.glob("ffmpeg*/bin"):
                extra_dirs.append(bin_dir)

    cur_path = os.environ.get("PATH", "")
    parts = [p for p in cur_path.split(os.pathsep) if p]
    for d in extra_dirs:
        if d.exists() and str(d) not in parts:
            parts.insert(0, str(d))
    os.environ["PATH"] = os.pathsep.join(parts)


_ensure_local_ffmpeg_in_path()

import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.exporter import ExportManager
from backend.media import PROJECTS_DIR, ProjectRepository, ensure_dirs
from backend.models import (
    ExportJobStatus,
    ExportRequest,
    MediaItem,
    PreviewRenderRequest,
    ProjectCreateRequest,
    ProjectData,
    ProjectFullResponse,
    ProjectSaveRequest,
    ProjectSummary,
)

STATIC_DIR = BASE_DIR / "static"

ensure_dirs()
project_repo = ProjectRepository()
export_manager = ExportManager()

app = FastAPI(title="Wahid Studio Video Editor", version="1.1.0")

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/projects_files", StaticFiles(directory=str(PROJECTS_DIR)), name="projects_files")


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health() -> dict:
    return {"status": "ok"}


@app.get("/api/projects", response_model=list[ProjectSummary])
async def list_projects() -> list[ProjectSummary]:
    return project_repo.list_projects()


@app.get("/api/projects/default", response_model=ProjectFullResponse)
async def get_default_project() -> ProjectFullResponse:
    return project_repo.get_or_create_default()


@app.post("/api/projects", response_model=ProjectFullResponse)
async def create_project(req: ProjectCreateRequest) -> ProjectFullResponse:
    return project_repo.create_project(req.project_name, req.aspect_ratio)


@app.get("/api/projects/{project_id}", response_model=ProjectFullResponse)
async def get_project(project_id: str) -> ProjectFullResponse:
    proj = project_repo.get_project(project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    return proj


@app.put("/api/projects/{project_id}", response_model=ProjectData)
async def save_project(project_id: str, req: ProjectSaveRequest) -> ProjectData:
    saved = project_repo.save_project(project_id, req)
    if not saved:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    return saved


@app.delete("/api/projects/{project_id}")
async def delete_project(project_id: str) -> dict:
    if not project_repo.delete_project(project_id):
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    return {"deleted": True, "id": project_id}


@app.post("/api/projects/{project_id}/media/upload", response_model=MediaItem)
async def upload_project_media(project_id: str, file: UploadFile = File(...)) -> MediaItem:
    store = project_repo.get_media_store(project_id)
    if not store:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    if not file.filename:
        raise HTTPException(status_code=400, detail="Nama file tidak valid.")
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="File kosong.")
    try:
        return store.register_upload(file.filename, raw, file.content_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gagal memproses media: {exc}") from exc


@app.delete("/api/projects/{project_id}/media/{media_id}")
async def delete_project_media(project_id: str, media_id: str) -> dict:
    store = project_repo.get_media_store(project_id)
    if not store:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    if not store.delete_item(media_id):
        raise HTTPException(status_code=404, detail="Media tidak ditemukan.")
    return {"deleted": True, "id": media_id}


@app.post("/api/projects/{project_id}/export", response_model=ExportJobStatus)
async def start_project_export(project_id: str, req: ExportRequest) -> ExportJobStatus:
    store = project_repo.get_media_store(project_id)
    if not store:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    try:
        return export_manager.start_export(project_id, store, req)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gagal memulai export: {exc}") from exc


@app.post("/api/projects/{project_id}/render-preview", response_model=ExportJobStatus)
async def start_preview_render(project_id: str, req: PreviewRenderRequest) -> ExportJobStatus:
    store = project_repo.get_media_store(project_id)
    if not store:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    try:
        return export_manager.start_preview_render(project_id, store, req)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gagal render preview: {exc}") from exc


@app.get("/api/export/{job_id}", response_model=ExportJobStatus)
async def get_export_status(job_id: str) -> ExportJobStatus:
    status = export_manager.get_status(job_id)
    if not status:
        raise HTTPException(status_code=404, detail="Job export tidak ditemukan.")
    return status


@app.post("/api/export/{job_id}/cancel")
async def cancel_export(job_id: str) -> dict:
    ok = export_manager.cancel_job(job_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Job tidak aktif atau tidak ditemukan.")
    return {"cancelled": True}


@app.get("/api/projects/{project_id}/exports/{filename}")
async def download_project_export(project_id: str, filename: str) -> FileResponse:
    store = project_repo.get_media_store(project_id)
    if not store:
        raise HTTPException(status_code=404, detail="Proyek tidak ditemukan.")
    safe_name = Path(filename).name
    target = store.export_dir / safe_name
    if not target.exists():
        raise HTTPException(status_code=404, detail="File hasil export tidak ditemukan.")
    mime = "audio/wav" if safe_name.lower().endswith(".wav") else "video/mp4"
    return FileResponse(
        path=target,
        media_type=mime,
        filename=safe_name,
    )


def _get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Wahid Studio Video Editor Server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    lan_ip = _get_lan_ip()
    print("=" * 60)
    print("  Wahid Studio Video Editor berjalan!")
    print(f"  Desktop : http://127.0.0.1:{args.port}")
    print(f"  HP / LAN: http://{lan_ip}:{args.port}")
    print("=" * 60)
    uvicorn.run(app, host=args.host, port=args.port)
