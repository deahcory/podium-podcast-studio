# Podium Podcast Studio

An offline desktop application built with **Electron**, **TypeScript**, bundled **FFmpeg / FFprobe**, and **Local Whisper (`whisper.cpp`)** that takes a raw recorded podcast episode and produces a fully spec-compliant, publish-ready CBR MP3 plus companion Podcasting 2.0 chapters, transcripts, and show notes.

---

## Core Features

- **Vertical Playback Timeline**:
  - Pinned **Intro** (first) and **Outro** (last) segments remembered across sessions.
  - Drag-and-drop or browse for **Content** and **Sponsor Ad** segments (`MP3`, `WAV`, `M4A/AAC`, `FLAC`, `OGG Vorbis`, `Opus`).
  - Automatic `ffprobe` + loudness pre-check on import with inline warnings for silent (`<= -70 LUFS`), clipped (`0 dBTP`), or unreadable files.
  - Per-segment audio preview (`▶ Play` / `⏸ Pause`) directly on the timeline.
- **Non-Destructive Content Splitter (Midroll Ad Insertion)**:
  - Click **`✂ Split`** on any Content segment to scrub or type an exact `MM:SS` timestamp, audition 3 seconds before the cut (`▶ Preview around split`), and split the recording into `Part 1`, `Part 2`, etc. (`atrim` + `asetpts=PTS-STARTPTS`) with optional immediate midroll Ad insertion—without modifying source files.
- **Chapter Markers (ID3v2.3 + Podcasting 2.0 JSON)**:
  - Click **`⚡ Auto-From Timeline`** to generate chapter markers from your segment boundaries (accounting for 30 ms crossfades), or drop custom chapters with the interactive slider.
  - Embeds standard ID3v2.3 `CHAP` / `CTOC` frames directly into the MP3 and exports a companion `<episode>.chapters.json` file (Podcasting 2.0 JSON Chapters v1.2.0).
- **Configurable Silence Trimming**:
  - Optional dead-air remover (`silenceremove`) applied only to Content segments (preserving exact musical timing in Intros, Ads, and Outros) with configurable threshold (`-55 dB` to `-30 dB`), minimum pause trigger (`0.75 s`), and retained natural breathing room (`0.25 s`).
- **Two-Pass `-16 LUFS` Loudness Mastering**:
  - Assembles all segments to `44.1 kHz` (`assembled.wav`) with `30 ms` triangular `acrossfade` joins (falling back to plain `concat` if a stinger is shorter than `60 ms`).
  - Runs two-pass EBU R128 `loudnorm` (`I=-16:TP=-1.0:LRA=11`) to produce `mastered.wav`, with a 4× oversampled (`192 kHz`) true-peak limiter safety pass if MP3 psychoacoustic reconstruction exceeds `-0.9 dBTP`.
- **CBR MP3 Encoding & ID3v2.3 Tagging**:
  - **Mono Speech**: `1 ch`, `44,100 Hz`, `96 kbps` default (`96` / `112` / `128 kbps` CBR, `-write_xing 0`).
  - **Stereo / Music**: `2 ch`, `44,100 Hz`, `160 kbps` default (`128` / `160` / `192 kbps` CBR, `-write_xing 0`).
  - Embeds `Title`, `Artist`, `Album Artist`, `Album`, `Genre`, `Track`, `Year/Date`, and `JPG`/`PNG` front cover art (`APIC`).
- **Offline Local Whisper Transcripts & Show Notes Draft**:
  - Runs bundled offline `whisper.cpp` (`ggml-tiny.en.bin`) on `mastered.wav` to generate `<episode>.srt`, `<episode>.vtt`, and a structured Markdown Show Notes draft (`<episode>.shownotes.md`) with chapter timestamps, summary, and timestamped transcript.

---

## Installers & Pre-Built Packages (`release/`)

Pre-built offline installers for Windows, macOS, and Linux are located in the `release/` directory:

| Platform | Artifact | Description |
| :--- | :--- | :--- |
| **Windows (Installer)** | `release/Podium Podcast Studio-Setup-1.0.0-x64.exe` | Full NSIS Setup wizard with customizable install directory, Desktop & Start Menu shortcuts, and uninstaller. |
| **Windows (Portable)** | `release/Podium Podcast Studio-Portable-1.0.0-x64.exe` | Standalone zero-install executable. |
| **macOS** | `release/Podium Podcast Studio-1.0.0-mac-x64.zip`<br>`release/Install-Podium-Podcast-Studio-1.0.0-mac.command` | macOS `.app` bundle archive with bundled macOS `ffmpeg`/`ffprobe` and Whisper model. Run `Install-Podium-Podcast-Studio-1.0.0-mac.command` to install to `/Applications/Podium Podcast Studio.app`, clear Gatekeeper quarantine (`xattr -cr`), and launch. |
| **Linux** | `release/Podium Podcast Studio-1.0.0-linux-x64.tar.gz`<br>`release/Podium-Podcast-Studio-1.0.0-linux-x64-install.sh` | Linux x64 bundle with bundled Linux `ffmpeg`/`ffprobe` and Whisper model. Run `./Podium-Podcast-Studio-1.0.0-linux-x64-install.sh` to install to `~/.local/opt/podium-podcast-studio` and register the desktop launcher. |

---

## Development & Building from Source

### 1. Run Locally in Development

```powershell
# Typecheck and compile TypeScript to dist/
npm run typecheck
npm run build

# Launch the Electron desktop app
npm start
```

### 2. Run Automated Verification Suites

```powershell
# Verify all engine modules (probe, split content, silence trim, loudnorm, chapters, encode, verify, Whisper)
node scratch/verify_engine_modules.js

# Verify cross-platform installer artifacts and packaged resource resolution
node scratch/test_installer_packaging.js
```

### 3. Build Desktop Installers

```powershell
# Stage icons and cross-platform FFmpeg/FFprobe binaries (win32, darwin, linux)
npm run prepare:binaries

# Build platform-specific or all installers into release/
npm run dist:win
npm run dist:mac
npm run dist:linux
npm run dist:all
```

For native CI builds across Windows (`.exe`), macOS (`.dmg` + `.zip`), and Linux (`.AppImage` + `.deb` + `.tar.gz`), see `.github/workflows/release-installers.yml`.

---

## Architecture & Module Boundaries

All audio processing and speech-to-text transcription run off the UI thread via child subprocesses (`shell: false` argument arrays) using the bundled binaries in `bin/<platform>/` (or `process.resourcesPath/bin/<platform>/` when packaged).

| Module | File | Responsibility |
| :--- | :--- | :--- |
| `subprocess` | `src/engine/subprocess.ts` | Resolves bundled `ffmpeg`, `ffprobe`, `whisper-cli`, and `ggml-tiny.en.bin` across unpackaged dev and packaged Electron `extraResources`; spawns processes safely with `AbortSignal` cancellation and real-time progress parsing. |
| `probe` | `src/engine/probe.ts` | Wraps `ffprobe` and `loudnorm` pass-1 pre-check; validates audio streams, sample rate, channels, duration, silence (`<= -70 LUFS`), hot peaks (`0 dBTP`), and cover art images (`mjpeg` / `png`). |
| `timeline` | `src/engine/timeline.ts` | Enforces pinned `Intro` (first) and `Outro` (last), `1..N` `Content` parts (supporting non-destructive `trimStart`/`trimEnd` splits), and `0..N` `Ad` segments; computes effective duration with crossfades and estimates MP3 file size. |
| `assemble` | `src/engine/assemble.ts` | Programmatically builds the `filter_complex` graph (`atrim` for split content parts, `silenceremove` for dead-air trimming, `aresample=44100`, `aformat=sample_fmts=fltp:channel_layouts=mono\|stereo`, `30 ms` triangular `acrossfade` with plain `concat` fallback for segments `< 60 ms`) and renders `assembled.wav`. |
| `loudnorm` | `src/engine/loudnorm.ts` | Executes two-pass EBU R128 normalization (`I=-16:TP=-1.0:LRA=11`) from `assembled.wav` to `mastered.wav` (`linear=true`, with automatic fallback to `linear=false` if linear gain would exceed the `-1.0 dBTP` ceiling). |
| `chapters` | `src/engine/chapters.ts` | Normalizes chapter markers, auto-generates timeline chapters, formats `FFMETADATA1` chapter blocks for ID3v2.3 embedding, and writes Podcasting 2.0 `<episode>.chapters.json`. |
| `encode` | `src/engine/encode.ts` | Encodes `mastered.wav` using `libmp3lame` CBR (`-write_xing 0`) and embeds ID3v2.3 metadata, front cover art, and `CHAP`/`CTOC` chapter frames. |
| `verify` | `src/engine/verify.ts` | Re-probes the finished MP3 container, verifies ID3v2.3 tags, chapter count (`-show_chapters`), and attached cover art stream, and re-runs a `loudnorm` pass to confirm `-16.0 LUFS (±0.5 LU)` and `<= -1.0 dBTP (0.1 dB tolerance)`. |
| `transcribe` | `src/engine/transcribe.ts` | Runs local offline `whisper-cli` on a `16 kHz` mono downmix of `mastered.wav` to produce `.srt`, `.vtt`, and a Markdown `.shownotes.md` draft. |
| `pipeline` | `src/engine/pipeline.ts` | Orchestrates `assemble → loudnorm → encode → verify → transcribe` with clean file boundaries (`assembled.wav`, `mastered.wav`) and automatic temp directory cleanup on success. |
| `config` | `src/engine/config.ts` | Persists user settings (Intro, Outro, default Ad folder, Cover Art, Show Name, Output folder, Encoding profile, Silence Trim, and Whisper preferences) in Electron `userData`. |
