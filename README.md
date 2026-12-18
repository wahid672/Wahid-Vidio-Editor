# Wahid Studio — Video Editor

Editor video berbasis web (*Non-Linear Editor*) dengan backend **Python (FastAPI + FFmpeg)** dan antarmuka responsif untuk **Desktop** maupun **HP/Tablet**. Seluruh media, thumbnail, cache preview, dan hasil export disimpan terisolasi per folder proyek di server sehingga browser tetap ringan dan proyek dapat dilanjutkan kapan saja.

---

## Fitur Utama

### 1. Timeline & Pemotongan Video
- **Trim & Split**: Potong awal/akhir klip melalui handle di timeline atau input detik di Inspector, serta potong tepat di posisi playhead (**Potong** / tombol `S`).
- **Urutan & Reorder**: Geser urutan klip pada Track Video Utama (`V1`), Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), dan hapus klip (`Delete`).
- **Gestur Sentuh & Zoom**: Mendukung **cubit 2 jari (*pinch-to-zoom*)** pada layar sentuh HP/Tablet, `Ctrl + Scroll` / trackpad pinch di Desktop, serta slider zoom untuk memperlebar atau menciutkan tampilan klip.

### 2. Overlay & Drag-and-Drop
- **Multi-Tipe Overlay (`OV`)**: Mendukung **Overlay Video (Picture-in-Picture)**, **Overlay Gambar (`PNG`/`JPG`/`WebP`)**, dan **Overlay Teks** (ukuran font, warna teks, warna & opasitas latar belakang).
- **Drag & Drop Fleksibel**:
  - Seret media utuh langsung dari **Media Library** ke Track `V1`, `OV`, atau `A1`.
  - Seret klip utuh maupun klip hasil potongan dari Track `V1` ke Track `OV` (serta sebaliknya dari `OV` video ke `V1`).
- **Atur Posisi Interaktif**: Geser posisi `X/Y` overlay langsung di atas layar preview, atur skala, opasitas, waktu mulai, dan durasi.

### 3. Audio, Volume 0%–200%, & Grafik Waveform
- **Grafik Gelombang Audio (*Waveform*)**: Setiap klip video (`V1`), overlay video (`OV`), dan track audio (`A1`) menampilkan grafik gelombang audio yang otomatis berubah tinggi/rendahnya secara real-time saat volume, *mute*, atau *fade* diubah.
- **Kontrol Volume Lanjutan**: Pengaturan volume **0% – 200%** (amplifikasi real-time di preview via Web Audio `GainNode` dan limiter halus `alimiter` saat export), tombol **Mute**, serta **Fade In / Fade Out**.
- **Track Musik Latar (`A1`)**: Tambah lagu/BGM terpisah dengan kontrol trim, posisi waktu, volume, dan fade independen.

### 4. Efek Transisi
- Klik tombol transisi (`+` / `⇄`) di antara dua klip `V1` untuk memilih efek (*Crossfade*, *Fade Hitam*, *Geser Kiri/Kanan*, *Wipe Kiri/Kanan*, *Circle Zoom*) dan mengatur durasi transisi (`0.2s`–`2.0s`).

### 5. Render In-Frame (Anti-Lag Merah → Hijau)
- Susunan timeline atau overlay yang baru diedit ditandai indikator **Merah** pada klip dan bar status.
- Klik **Render In-Frame** untuk merender cache preview cepat (`preview_cache.mp4`); indikator berubah **Hijau** dan preview diputar dalam satu aliran ringan tanpa lag.

### 6. Manajemen Proyek & Penyimpanan Per Folder
- Setiap proyek memiliki folder sendiri di `workspace_data/projects/<project_id>/` (`project.json`, `media_index.json`, `uploads/`, `thumbs/`, `exports/`).
- Tombol **Proyek** untuk membuat **Proyek Baru**, menyimpan ke server, membuka ulang proyek tersimpan, atau menghapus proyek.
- Upload multiple file sekaligus dengan progress bar real-time (`XMLHttpRequest`).

### 7. Export MP4 & WAV
- **Export Video (`MP4`)**: Pilihan rasio aspek (`16:9` Landscape, `9:16` Portrait, `1:1` Square), resolusi (`1080p`, `720p`, `480p`), FPS (`24`, `30`, `60`), kualitas, dan mode bingkai (*Utuh*, *Blur Background*, *Penuh/Crop*).
- **Export Audio (`WAV`)**: Ekspor audio saja dalam format `pcm_s16le` 44.1 kHz stereo tanpa kompresi (mendukung timeline video+audio maupun timeline audio-only).

### 8. Launcher Windows & Pop-up Kontrol
- Dilengkapi [Wahid_Video_Editor.bat](Wahid_Video_Editor.bat) dan pop-up GUI ([launcher.py](launcher.py)) dengan tombol **Buka Aplikasi**, alamat akses **Desktop** & **HP / LAN** (beserta tombol **Salin**), serta tombol **Shutdown Aplikasi**.

---

## Cara Install & Menjalankan

### Opsi 1: Otomatis via `.bat` (Windows — Direkomendasikan)

1. Unduh atau clone repositori ini:
   ```bash
   git clone https://github.com/wahid672/Wahid-Vidio-Editor.git
   cd Wahid-Vidio-Editor
   ```
2. Klik dua kali (**double-click**) file **`Wahid_Video_Editor.bat`**.
   - Jika Python, library Python (`requirements.txt`), atau FFmpeg/FFprobe **belum terpasang**, script `.bat` akan menginstallnya secara otomatis (membutuhkan koneksi internet pada kali pertama).
   - Jika semua **sudah terpasang**, aplikasi langsung berjalan tanpa jendela terminal hitam dan menampilkan pop-up kontrol.
3. Pada pop-up kontrol, klik **Buka Aplikasi** untuk membuka editor di browser.
4. Untuk membuka dari **HP**, pastikan HP dan PC berada di jaringan Wi-Fi/LAN yang sama, lalu salin alamat **HP / LAN** (`http://<IP-LAN>:8000`) ke browser HP.
5. Setelah selesai, klik **Shutdown Aplikasi** pada pop-up.

### Opsi 2: Otomatis via `.sh` (Linux)

1. Clone repositori dan beri izin eksekusi:
   ```bash
   git clone https://github.com/wahid672/Wahid-Vidio-Editor.git
   cd Wahid-Vidio-Editor
   chmod +x Wahid_Video_Editor.sh
   ```
2. Jalankan launcher:
   ```bash
   ./Wahid_Video_Editor.sh
   ```
   - Jika Python, `.venv`, dependensi (`requirements.txt`), atau FFmpeg belum terpasang, script otomatis menginstall paket sistem (`apt` / `dnf` / `yum` / `pacman` / `zypper`) dan menyiapkan `.venv`.
   - Pada Linux Desktop (X11/Wayland + `tkinter`), pop-up kontrol GUI (`launcher.py`) akan terbuka.
   - Pada server Linux headless / SSH (atau dengan flag `--cli`: `./Wahid_Video_Editor.sh --cli`), server langsung berjalan di terminal pada port `8000`.

### Opsi 3: Docker & Docker Compose (GHCR)

Cocok untuk menjalankan aplikasi secara terisolasi di server maupun desktop tanpa menginstall Python atau FFmpeg di host:

1. **Menggunakan Docker Compose (build lokal atau pull dari GHCR)**:
   ```bash
   git clone https://github.com/wahid672/Wahid-Vidio-Editor.git
   cd Wahid-Vidio-Editor
   docker compose up -d
   ```
   - Atau pull image siap pakai dari GitHub Container Registry:
     ```bash
     docker compose pull && docker compose up -d
     ```
2. **Atau langsung `docker run` dari GHCR**:
   ```bash
   docker run -d \
     --name wahid-video-editor \
     -p 8000:8000 \
     -v "$(pwd)/workspace_data:/app/workspace_data" \
     --restart unless-stopped \
     ghcr.io/wahid672/wahid-vidio-editor:latest
   ```
3. Buka di browser: `http://127.0.0.1:8000` (atau `http://<IP-Server>:8000` dari HP/perangkat lain). Semua proyek, upload, dan hasil export tersimpan persisten di folder `./workspace_data`.

> Setiap push ke branch `main` atau tag `v*.*.*` otomatis membangun image multi-arsitektur (`linux/amd64`, `linux/arm64`) ke `ghcr.io/wahid672/wahid-vidio-editor` melalui [.github/workflows/docker-publish.yml](.github/workflows/docker-publish.yml).

### Opsi 4: Manual via Terminal (Windows / Linux / macOS)

1. Pastikan sudah terpasang:
   - **Python 3.12+** (beserta `pip` dan `tkinter` jika menjalankan `launcher.py`)
   - **FFmpeg** dan **FFprobe** yang terdaftar di `PATH` sistem
2. Clone repositori dan masuk ke folder proyek:
   ```bash
   git clone https://github.com/wahid672/Wahid-Vidio-Editor.git
   cd Wahid-Vidio-Editor
   ```
3. Install dependensi Python:
   ```bash
   pip install -r requirements.txt
   ```
4. Jalankan aplikasi:
   - Dengan pop-up kontrol (Desktop GUI):
     ```bash
     python launcher.py
     ```
   - Atau langsung melalui terminal:
     ```bash
     python main.py
     ```
5. Buka di browser:
   - Desktop: `http://127.0.0.1:8000`
   - HP / Tablet (Wi-Fi sama): `http://<IP-LAN>:8000` (ditampilkan di terminal / pop-up)

---

## Struktur Proyek

```text
Wahid-Vidio-Editor/
├── Wahid_Video_Editor.bat   # Launcher Windows (auto-install jika belum ada & fast-launch)
├── Wahid_Video_Editor.sh    # Launcher Linux (auto-install + .venv + GUI/CLI fallback)
├── Dockerfile               # Container image berbasis python:3.12-slim + FFmpeg
├── docker-compose.yml       # Konfigurasi Docker Compose dengan volume workspace_data
├── .github/workflows/
│   └── docker-publish.yml   # CI/CD build & push multi-arch ke GHCR
├── launcher.py              # Pop-up kontrol GUI (Buka Aplikasi, salin URL LAN, Shutdown)
├── main.py                  # Server FastAPI + Uvicorn & endpoint REST API
├── requirements.txt         # Dependensi Python
├── backend/
│   ├── models.py            # Skema data Pydantic (Project, Clip, Overlay, Export)
│   ├── media.py             # Manajemen folder proyek, upload, ffprobe, thumbnail, waveform
│   └── exporter.py          # Pipeline FFmpeg (MP4, WAV, Render In-Frame, teks overlay)
└── static/
    ├── index.html           # Antarmuka web NLE responsif (Desktop & Mobile)
    ├── css/styles.css       # Tema gelap studio & layout adaptif
    └── js/
        ├── state.js         # State proyek, Undo/Redo, hash Render In-Frame
        ├── preview.js       # Preview canvas, transisi, Web Audio GainNode (0–200%)
        ├── timeline.js      # Timeline multi-track, waveform, drag & drop, pinch-to-zoom
        └── app.js           # Upload progress XHR, Inspector, Kelola Proyek, Export modal
```
