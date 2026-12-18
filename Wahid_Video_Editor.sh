#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

VENV_DIR="$APP_DIR/.venv"
CLI_MODE=0
if [[ "${1:-}" == "--cli" ]]; then
  CLI_MODE=1
fi

has_gui_display() {
  [[ -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" ]]
}

check_ffmpeg() {
  command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1
}

find_python() {
  if [[ -x "$VENV_DIR/bin/python" ]]; then
    echo "$VENV_DIR/bin/python"
    return 0
  fi
  if command -v python3 >/dev/null 2>&1; then
    command -v python3
    return 0
  fi
  if command -v python >/dev/null 2>&1; then
    command -v python
    return 0
  fi
  return 1
}

check_python_deps() {
  local py="$1"
  "$py" -c "import fastapi, uvicorn, multipart, pydantic, PIL" >/dev/null 2>&1
}

check_tkinter() {
  local py="$1"
  "$py" -c "import tkinter" >/dev/null 2>&1
}

install_system_packages() {
  echo "[Setup] Menginstall paket sistem (Python3, venv, pip, tkinter, FFmpeg)..."
  local sudo_cmd=""
  if [[ $EUID -ne 0 ]] && command -v sudo >/dev/null 2>&1; then
    sudo_cmd="sudo"
  fi

  if command -v apt-get >/dev/null 2>&1; then
    $sudo_cmd apt-get update
    $sudo_cmd apt-get install -y python3 python3-venv python3-pip python3-tk ffmpeg
  elif command -v dnf >/dev/null 2>&1; then
    $sudo_cmd dnf install -y python3 python3-pip python3-tkinter ffmpeg
  elif command -v yum >/dev/null 2>&1; then
    $sudo_cmd yum install -y python3 python3-pip python3-tkinter ffmpeg
  elif command -v pacman >/dev/null 2>&1; then
    $sudo_cmd pacman -Sy --noconfirm python python-pip tk ffmpeg
  elif command -v zypper >/dev/null 2>&1; then
    $sudo_cmd zypper install -y python3 python3-pip python3-tk ffmpeg
  else
    echo "[GAGAL] Package manager tidak dikenali. Silakan install Python 3, pip, venv, dan FFmpeg secara manual."
    exit 1
  fi
}

# Fast-path check
PY_BIN=""
if PY_BIN="$(find_python)"; then
  if check_python_deps "$PY_BIN" && check_ffmpeg; then
    if [[ $CLI_MODE -eq 0 ]] && has_gui_display && check_tkinter "$PY_BIN"; then
      nohup "$PY_BIN" "$APP_DIR/launcher.py" >/dev/null 2>&1 &
      exit 0
    else
      exec "$PY_BIN" "$APP_DIR/main.py"
    fi
  fi
fi

echo "============================================================"
echo "  Wahid Studio Video Editor - Setup Otomatis (Linux)"
echo "  Menyiapkan dependensi yang belum terpasang..."
echo "============================================================"

if ! command -v python3 >/dev/null 2>&1 || ! check_ffmpeg; then
  install_system_packages
fi

if ! check_ffmpeg; then
  echo "[GAGAL] FFmpeg / FFprobe masih belum ditemukan setelah instalasi."
  exit 1
fi

if [[ ! -x "$VENV_DIR/bin/python" ]]; then
  echo "[Setup] Membuat virtual environment di .venv..."
  if ! python3 -m venv "$VENV_DIR" 2>/dev/null; then
    install_system_packages
    python3 -m venv "$VENV_DIR"
  fi
fi

PY_BIN="$VENV_DIR/bin/python"
if ! check_python_deps "$PY_BIN"; then
  echo "[Setup] Menginstall dependensi Python dari requirements.txt..."
  "$PY_BIN" -m pip install --upgrade pip >/dev/null 2>&1 || true
  "$PY_BIN" -m pip install -r "$APP_DIR/requirements.txt"
fi

echo "[OK] Semua dependensi siap! Menjalankan Wahid Studio Video Editor..."
if [[ $CLI_MODE -eq 0 ]] && has_gui_display && check_tkinter "$PY_BIN"; then
  nohup "$PY_BIN" "$APP_DIR/launcher.py" >/dev/null 2>&1 &
else
  exec "$PY_BIN" "$APP_DIR/main.py"
fi
