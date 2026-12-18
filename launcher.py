from __future__ import annotations

import os
import socket
import sys
import threading
import time
import tkinter as tk
import urllib.request
import webbrowser
from pathlib import Path
from tkinter import messagebox

BASE_DIR = Path(__file__).resolve().parent
os.chdir(BASE_DIR)
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

LOG_DIR = BASE_DIR / "workspace_data"
LOG_DIR.mkdir(parents=True, exist_ok=True)
LOG_FILE = LOG_DIR / "server.log"

# pythonw.exe sets sys.stdout / sys.stderr to None; redirect so uvicorn never fails on isatty()
if sys.stdout is None:
    sys.stdout = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
if sys.stderr is None:
    sys.stderr = open(LOG_FILE, "a", encoding="utf-8", buffering=1)

import uvicorn  # noqa: E402
from main import _get_lan_ip, app  # noqa: E402


def _find_available_port(preferred: int = 8000) -> int:
    for port in range(preferred, preferred + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("0.0.0.0", port))
                return port
            except OSError:
                continue
    return preferred


class EditorControllerApp:
    def __init__(self) -> None:
        self.port = _find_available_port(8000)
        self.lan_ip = _get_lan_ip()
        self.desktop_url = f"http://127.0.0.1:{self.port}"
        self.lan_url = f"http://{self.lan_ip}:{self.port}"
        self._shutting_down = False
        self._server: uvicorn.Server | None = None
        self._server_thread: threading.Thread | None = None

        self.root = tk.Tk()
        self.root.title("Wahid Studio — Kontrol Server")
        self.root.configure(bg="#141821")
        self.root.resizable(False, False)

        win_w, win_h = 390, 235
        scr_w = self.root.winfo_screenwidth()
        scr_h = self.root.winfo_screenheight()
        pos_x = max(0, (scr_w - win_w) // 2)
        pos_y = max(0, (scr_h - win_h) // 2)
        self.root.geometry(f"{win_w}x{win_h}+{pos_x}+{pos_y}")
        self.root.protocol("WM_DELETE_WINDOW", self.shutdown)

        self._build_ui()
        self._start_server()
        self.root.after(200, self._poll_server_ready)

    def _build_ui(self) -> None:
        pad = tk.Frame(self.root, bg="#141821", padx=18, pady=16)
        pad.pack(fill=tk.BOTH, expand=True)

        header = tk.Frame(pad, bg="#141821")
        header.pack(fill=tk.X)

        tk.Label(
            header,
            text="Wahid Studio — Video Editor",
            bg="#141821",
            fg="#eef2ff",
            font=("Segoe UI", 12, "bold"),
        ).pack(side=tk.LEFT)

        self.status_lbl = tk.Label(
            header,
            text="● Memulai...",
            bg="#141821",
            fg="#f59e0b",
            font=("Segoe UI", 10, "bold"),
        )
        self.status_lbl.pack(side=tk.RIGHT)

        info_box = tk.Frame(
            pad,
            bg="#1a1f2b",
            highlightbackground="#2a3245",
            highlightthickness=1,
            padx=12,
            pady=10,
        )
        info_box.pack(fill=tk.X, pady=(14, 14))

        row1 = tk.Frame(info_box, bg="#1a1f2b")
        row1.pack(fill=tk.X, pady=(0, 6))
        tk.Label(
            row1, text="Desktop:", bg="#1a1f2b", fg="#93a0b8", font=("Segoe UI", 10), width=9, anchor="w"
        ).pack(side=tk.LEFT)
        tk.Label(
            row1, text=self.desktop_url, bg="#1a1f2b", fg="#22d3ee", font=("Consolas", 10, "bold")
        ).pack(side=tk.LEFT)

        row2 = tk.Frame(info_box, bg="#1a1f2b")
        row2.pack(fill=tk.X)
        tk.Label(
            row2, text="HP / LAN:", bg="#1a1f2b", fg="#93a0b8", font=("Segoe UI", 10), width=9, anchor="w"
        ).pack(side=tk.LEFT)
        tk.Label(
            row2, text=self.lan_url, bg="#1a1f2b", fg="#a7f3d0", font=("Consolas", 10, "bold")
        ).pack(side=tk.LEFT)

        self.copy_btn = tk.Button(
            row2,
            text="Salin",
            command=self.copy_lan_url,
            bg="#222838",
            fg="#eef2ff",
            activebackground="#2f374d",
            activeforeground="#ffffff",
            relief=tk.FLAT,
            font=("Segoe UI", 9),
            padx=8,
            pady=2,
            cursor="hand2",
        )
        self.copy_btn.pack(side=tk.RIGHT)

        btn_row = tk.Frame(pad, bg="#141821")
        btn_row.pack(fill=tk.X, pady=(4, 0))

        self.open_btn = tk.Button(
            btn_row,
            text="Buka Aplikasi",
            command=self.open_app,
            bg="#6366f1",
            fg="#ffffff",
            activebackground="#7c7fff",
            activeforeground="#ffffff",
            relief=tk.FLAT,
            font=("Segoe UI", 10, "bold"),
            padx=14,
            pady=8,
            cursor="hand2",
            state=tk.DISABLED,
        )
        self.open_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 6))

        self.stop_btn = tk.Button(
            btn_row,
            text="Shutdown Aplikasi",
            command=self.shutdown,
            bg="#ef4444",
            fg="#ffffff",
            activebackground="#dc2626",
            activeforeground="#ffffff",
            relief=tk.FLAT,
            font=("Segoe UI", 10, "bold"),
            padx=14,
            pady=8,
            cursor="hand2",
        )
        self.stop_btn.pack(side=tk.RIGHT, fill=tk.X, expand=True, padx=(6, 0))

        tk.Label(
            pad,
            text="Biarkan jendela ini terbuka selama mengedit video.",
            bg="#141821",
            fg="#93a0b8",
            font=("Segoe UI", 9),
        ).pack(pady=(12, 0))

    def _start_server(self) -> None:
        try:
            config = uvicorn.Config(
                app,
                host="0.0.0.0",
                port=self.port,
                log_level="warning",
                use_colors=False,
            )
            self._server = uvicorn.Server(config)
            self._server_thread = threading.Thread(target=self._server.run, daemon=True)
            self._server_thread.start()
        except Exception as exc:
            messagebox.showerror("Gagal Memulai Server", str(exc))
            self.root.destroy()

    def _poll_server_ready(self) -> None:
        if self._shutting_down:
            return
        try:
            with urllib.request.urlopen(f"{self.desktop_url}/api/health", timeout=0.6) as resp:
                if resp.status == 200:
                    self.status_lbl.config(text="● Server Aktif", fg="#10b981")
                    self.open_btn.config(state=tk.NORMAL)
                    return
        except Exception:
            pass
        if self._server_thread and not self._server_thread.is_alive():
            self.status_lbl.config(text="● Server Error", fg="#ef4444")
            messagebox.showerror(
                "Server Berhenti",
                f"Server gagal berjalan. Cek log di:\n{LOG_FILE}",
            )
            return
        self.root.after(250, self._poll_server_ready)

    def copy_lan_url(self) -> None:
        self.root.clipboard_clear()
        self.root.clipboard_append(self.lan_url)
        self.copy_btn.config(text="Tersalin!")
        self.root.after(1500, lambda: self.copy_btn.config(text="Salin"))

    def open_app(self) -> None:
        webbrowser.open(self.desktop_url)

    def shutdown(self) -> None:
        if self._shutting_down:
            return
        self._shutting_down = True
        self.status_lbl.config(text="● Mematikan...", fg="#ef4444")
        self.open_btn.config(state=tk.DISABLED)
        self.stop_btn.config(state=tk.DISABLED)
        self.root.update_idletasks()

        if self._server:
            self._server.should_exit = True
        if self._server_thread and self._server_thread.is_alive():
            self._server_thread.join(timeout=3.0)

        try:
            self.root.destroy()
        except Exception:
            pass
        os._exit(0)

    def run(self) -> None:
        self.root.mainloop()


if __name__ == "__main__":
    EditorControllerApp().run()
