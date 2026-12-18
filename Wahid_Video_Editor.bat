@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "APP_DIR=%~dp0"
if exist "%APP_DIR%tools\ffmpeg\bin" set "PATH=%APP_DIR%tools\ffmpeg\bin;%PATH%"
if exist "%LocalAppData%\Microsoft\WinGet\Links" set "PATH=%LocalAppData%\Microsoft\WinGet\Links;%PATH%"

set "PY_CMD="
set "PYW_CMD="

call :find_python
if defined PY_CMD (
    call :check_deps
    if !DEPS_OK! EQU 1 (
        call :check_ffmpeg
        if !FFMPEG_OK! EQU 1 goto :launch
    )
)

echo ============================================================
echo   Wahid Studio Video Editor - Setup Otomatis
echo   Menyiapkan komponen yang belum terpasang...
echo ============================================================
echo.

if not defined PY_CMD (
    echo [1/3] Python belum ditemukan. Mengunduh dan memasang Python...
    call :install_python
    call :refresh_path
    call :find_python
    if not defined PY_CMD (
        echo.
        echo [GAGAL] Python gagal dipasang otomatis.
        echo Silakan install Python 3.12+ dari https://www.python.org/downloads/
        echo Pastikan mencentang "Add python.exe to PATH".
        pause
        exit /b 1
    )
    echo [OK] Python terpasang: !PY_CMD!
) else (
    echo [1/3] Python sudah tersedia: !PY_CMD!
)

echo.
echo [2/3] Memeriksa library Python...
call :check_deps
if !DEPS_OK! EQU 0 (
    echo Menginstall dependensi dari requirements.txt...
    "%PY_CMD%" -m pip install --upgrade pip >nul 2>nul
    "%PY_CMD%" -m pip install -r "%APP_DIR%requirements.txt"
    if errorlevel 1 (
        echo.
        echo [GAGAL] Gagal menginstall library Python. Periksa koneksi internet Anda.
        pause
        exit /b 1
    )
    call :check_deps
    if !DEPS_OK! EQU 0 (
        echo [GAGAL] Library Python belum lengkap setelah instalasi.
        pause
        exit /b 1
    )
)
echo [OK] Semua library Python siap.

echo.
echo [3/3] Memeriksa FFmpeg dan FFprobe...
call :check_ffmpeg
if !FFMPEG_OK! EQU 0 (
    echo FFmpeg belum ditemukan. Menginstall FFmpeg otomatis...
    call :install_ffmpeg
    call :refresh_path
    call :check_ffmpeg
    if !FFMPEG_OK! EQU 0 (
        echo.
        echo [GAGAL] FFmpeg gagal dipasang otomatis. Periksa koneksi internet Anda.
        pause
        exit /b 1
    )
)
echo [OK] FFmpeg dan FFprobe siap.
echo.
echo Setup selesai! Membuka Wahid Studio Video Editor...

:launch
if not defined PYW_CMD (
    for %%I in ("%PY_CMD%") do (
        if exist "%%~dpIpythonw.exe" set "PYW_CMD=%%~dpIpythonw.exe"
    )
)
if defined PYW_CMD (
    start "" "%PYW_CMD%" "%APP_DIR%launcher.py"
) else (
    start "" "%PY_CMD%" "%APP_DIR%launcher.py"
)
exit /b 0

:: ---------------- Helper Subroutines ----------------

:find_python
set "PY_CMD="
set "PYW_CMD="
for /f "delims=" %%P in ('where python 2^>nul') do (
    if not defined PY_CMD (
        echo "%%P" | findstr /i "WindowsApps" >nul
        if errorlevel 1 set "PY_CMD=%%P"
    )
)
if not defined PY_CMD (
    for %%D in (
        "%LocalAppData%\Python\bin\python.exe"
        "%LocalAppData%\Programs\Python\Python314\python.exe"
        "%LocalAppData%\Programs\Python\Python313\python.exe"
        "%LocalAppData%\Programs\Python\Python312\python.exe"
        "%LocalAppData%\Programs\Python\Python311\python.exe"
        "%ProgramFiles%\Python314\python.exe"
        "%ProgramFiles%\Python313\python.exe"
        "%ProgramFiles%\Python312\python.exe"
    ) do (
        if not defined PY_CMD if exist %%~D set "PY_CMD=%%~D"
    )
)
if defined PY_CMD (
    for %%I in ("%PY_CMD%") do (
        if exist "%%~dpIpythonw.exe" set "PYW_CMD=%%~dpIpythonw.exe"
    )
    if not defined PYW_CMD (
        for /f "delims=" %%W in ('where pythonw 2^>nul') do (
            if not defined PYW_CMD set "PYW_CMD=%%W"
        )
    )
)
exit /b 0

:check_deps
set "DEPS_OK=0"
if not defined PY_CMD exit /b 0
"%PY_CMD%" -c "import fastapi, uvicorn, multipart, pydantic, PIL, tkinter" >nul 2>nul
if not errorlevel 1 set "DEPS_OK=1"
exit /b 0

:check_ffmpeg
set "FFMPEG_OK=0"
where ffmpeg >nul 2>nul
if errorlevel 1 (
    call :scan_winget_ffmpeg
    where ffmpeg >nul 2>nul
    if errorlevel 1 exit /b 0
)
where ffprobe >nul 2>nul
if errorlevel 1 exit /b 0
set "FFMPEG_OK=1"
exit /b 0

:scan_winget_ffmpeg
for /d %%D in ("%LocalAppData%\Microsoft\WinGet\Packages\Gyan.FFmpeg*") do (
    for /d %%B in ("%%D\ffmpeg*") do (
        if exist "%%B\bin\ffmpeg.exe" set "PATH=%%B\bin;%PATH%"
    )
)
exit /b 0

:refresh_path
for /f "delims=" %%A in ('powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')" 2^>nul') do (
    if not "%%A"=="" set "PATH=%%A;%APP_DIR%tools\ffmpeg\bin;%LocalAppData%\Microsoft\WinGet\Links;%PATH%"
)
exit /b 0

:install_python
where winget >nul 2>nul
if not errorlevel 1 (
    winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
    if not errorlevel 1 exit /b 0
    winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements
    if not errorlevel 1 exit /b 0
)
echo Mengunduh installer Python resmi (python-3.12.8-amd64.exe)...
set "PY_INST=%TEMP%\wahid_py_installer.exe"
powershell -NoProfile -Command "Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe' -OutFile '%PY_INST%'"
if exist "%PY_INST%" (
    "%PY_INST%" /quiet InstallAllUsers=0 PrependPath=1 Include_test=0 Include_tcltk=1
    del /f /q "%PY_INST%" >nul 2>nul
)
exit /b 0

:install_ffmpeg
where winget >nul 2>nul
if not errorlevel 1 (
    winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
    call :scan_winget_ffmpeg
    where ffmpeg >nul 2>nul
    if not errorlevel 1 exit /b 0
)
echo Mengunduh FFmpeg portable ke folder tools\ffmpeg...
if not exist "%APP_DIR%tools" mkdir "%APP_DIR%tools"
set "FF_ZIP=%TEMP%\wahid_ffmpeg.zip"
set "FF_TMP=%TEMP%\wahid_ffmpeg_extract"
powershell -NoProfile -Command "Invoke-WebRequest -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile '%FF_ZIP%'; if (Test-Path '%FF_TMP%') { Remove-Item '%FF_TMP%' -Recurse -Force }; Expand-Archive -Path '%FF_ZIP%' -DestinationPath '%FF_TMP%' -Force; $sub = Get-ChildItem '%FF_TMP%' -Directory | Select-Object -First 1; if (Test-Path '%APP_DIR%tools\ffmpeg') { Remove-Item '%APP_DIR%tools\ffmpeg' -Recurse -Force }; Move-Item $sub.FullName '%APP_DIR%tools\ffmpeg'; Remove-Item '%FF_ZIP%','%FF_TMP%' -Force -Recurse"
if exist "%APP_DIR%tools\ffmpeg\bin" set "PATH=%APP_DIR%tools\ffmpeg\bin;%PATH%"
exit /b 0
