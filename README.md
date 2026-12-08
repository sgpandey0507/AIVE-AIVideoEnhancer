# AIVE-AIVideoEnhancer

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

**AIVE-AIVideoEnhancer** is a local-first video restoration and enhancement application for watermark cleanup, quality enhancement, and deterministic video scaling. It combines local video processing with optional account features.

---

## Key Highlights

- **Local-first processing**:
  - The native engine uses FFmpeg on the configured backend host. The Browser WebGPU engine performs frame processing in a supported browser.
  - The web UI uploads the source video to its configured backend for metadata and previews. When run locally, that backend is on your computer; when hosted remotely, the host receives the upload.
  - Watermark cleanup uses reverse-alpha reconstruction or classical inpainting. Local ONNX denoising may also be used; processing does not require a Gemini API key.
  - Account features are deployment-dependent. Real Google sign-in requires internet access and OAuth client configuration. The repository also contains demo sign-in paths; these are not production authentication.
- **Single-Pass Deterministic Pipeline**:
  - Processing is performed in **ONE single final encode**:
    `Decode -> Reverse-Alpha Restore -> Direct Scaler (Lanczos/Spline36/Bicubic) -> Optional Sharpen -> Single Final Encode + Direct Final Mux`.
  - Processed video is encoded directly into the final container while original audio, metadata, and chapters are sourced from the input in the same FFmpeg output process; no encoded temporary video or second remux pass.
  - Zero multi-generation lossy re-encoding artifacts.
- **Advanced Media & Color Analysis**:
  - Deep FFprobe inspection: Container format, bitrate, CFR vs VFR detection, bit depth (8/10/12-bit), color primaries (`bt709`, `bt2020`, `smpte170m`), transfer characteristics (`bt709`, `smpte2084`/PQ, `arib-std-b67`/HLG), matrix coefficients, color range (`tv`/limited vs `pc`/full), and HDR/SDR classification.
- **Conditional Container-Safe Audio Policy**:
  - Direct stream pass-through (`-c:a copy`) for native MP4-compatible audio codecs (AAC, MP3, AC3, ALAC) with sample-accurate timestamp alignment (`-avoid_negative_ts make_zero`).
  - High-bitrate deterministic transcode (`-c:a aac -b:a 192k/384k`) for non-MP4 formats (Opus, Vorbis, FLAC, PCM) to prevent silent or corrupt playback across QuickTime and web browsers.
  - Transparent reporting: Every job reports `COPIED`, `TRANSCODED`, or `NO_AUDIO`.
- **High-Bit Depth & Native HDR Preservation Pipeline**:
  - Native 10-bit HDR10/PQ and HLG stream preservation with float32/uint16 high-precision processing.
  - Full metadata passthrough and preservation for HDR color transfer functions, primaries, and matrix coefficients.
  - Deep HDR analysis detects unsupported dynamic metadata formats (Dolby Vision, HDR10+) and blocks processing to prevent dynamic metadata loss.
- **Deterministic SDR → HDR10 Conversion Engine (Optional)**:
  - High-precision local mathematical inverse tone mapping ($100\text{ nits SDR} \rightarrow 600\text{--}1000\text{ nits HDR10}$ presentation) powered by smooth luminance-driven tone mapping.
  - Smooth luminance weighting protects diffuse white levels while gracefully expanding specular highlights.
  - Generates HEVC Main10 `yuv420p10le` streams with compliant SMPTE ST 2084 (PQ), BT.2020 primaries/matrix, and static mastering display metadata (`master-display`, `max-cll`).
  - Preset styles: **Bright** (~250 nits, default), **Natural** (~180 nits diffuse white), and **Cinema** (~140 nits). Default target peak luminance is **600 nits**.
  - Explicitly labeled **"Converted HDR10"** / **"SDR → HDR10 Presentation"** (local, single-pass encode).
- **Aspect-Ratio-Preserving Resolution Policy**:
  - Enforces strictly **even pixel dimensions** ($W \pmod 2 = 0, H \pmod 2 = 0$) across widescreen (16:9), vertical/portrait (9:16), square (1:1), ultrawide (21:9), and custom formats.
  - Built-in resolution targets (720p HD, 1080p Full HD, 1440p QHD, 2160p 4K UHD, 1.5×, 2.0×) powered by high-precision Lanczos / Spline36 resampling.
- **Calibrated Multi-Codec Quality Presets**:
  - Hardware encoding: Apple Silicon `h264_videotoolbox`, `hevc_videotoolbox`, and Apple ProRes (`prores_ks`).
  - Calibrated CRF quality tiers (Standard, High, Maximum, Near-Lossless) with clean BT.709 SDR color tagging.
- **Dual Interface**:
  - Web GUI with Before/After Split Comparison Slider, Audio Compatibility Badges, and HDR Guard on `http://127.0.0.1:8765`.
  - Unified CLI (`./gwr`) with `inspect`, `remove`, and `benchmark` commands.

---

## Quick Start

### macOS

Install Python 3, Node.js/npm, and FFmpeg (for example, `brew install ffmpeg`). From the repository root, run:

```bash
HOST=127.0.0.1 ./start.command
```

The launcher creates the Python environment and builds the frontend when needed. It listens only on this computer with the command above. To intentionally expose the server to other devices, set `HOST=0.0.0.0` instead and use an appropriately secured network.

### Windows (PowerShell)

Install Python 3, Node.js/npm, and FFmpeg, and ensure FFmpeg is on `PATH`. Then run:

```powershell
py -3 -m venv venv
.\venv\Scripts\python.exe -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
.\venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8765
```

Open **`http://127.0.0.1:8765`** in your browser. The included `start.command` launcher is for macOS; on Windows, the commands above start the backend directly.

### Configuration and network behavior

- Current video-processing code does not call a Gemini API. The Gemini/API settings previously shown in `.env.example` were unused and have been removed.
- For real Google sign-in, configure `GOOGLE_CLIENT_ID` in the root `.env` and `VITE_GOOGLE_CLIENT_ID` in `frontend/.env`. Signing in loads Google Identity Services and contacts Google. The localhost setup can process without a real Google account; hosted deployments may apply account gates.
- Demo sign-in paths and database-backed quota/subscription endpoints are included for development; they are not production authentication or payment processing.
- The default UI upload flow sends the video to the configured backend. With the local setup above, the backend is on your computer. If you deploy the backend remotely, source videos are sent to that host.
- `HOST=127.0.0.1` keeps the server local. Set `HOST=0.0.0.0` only when remote/LAN access is intended.

### Command Line Interface

The examples below use the macOS/Linux `./gwr` wrapper. On Windows, replace `./gwr` with `.\venv\Scripts\python.exe -m backend.cli`.
No sample videos are bundled; replace `input.mp4` with a video you have permission to process.

#### Deep Media & Color Inspection:
```bash
./gwr inspect input.mp4
```

#### Watermark Removal & Direct Lanczos Upscale:
```bash
./gwr remove input.mp4 -o output/clean_1080p.mp4 --resolution 1080p --scaler lanczos --sharpen
```

#### Processing HDR/10-bit Input (with explicit SDR acknowledgement):
```bash
./gwr remove hdr_input.mp4 -o output/clean_sdr.mp4 --allow-hdr-sdr-processing
```

#### Run Objective Quality & Performance Benchmark:
```bash
./gwr benchmark input.mp4
```

---

## CLI Options Reference (`./gwr remove`)

| Option | Values / Description | Default |
|---|---|---|
| `-o, --output` | Destination file path | `<input>_clean.mp4` |
| `--gain` | Reverse Alpha gain multiplier (`0.20` to `1.80`) | Auto-calibrated |
| `--profile` | Watermark template profile (`auto`, `96`, `48`, `36`, `veo_text`) | `auto` |
| `--resolution` | Output target (`original`, `720p`, `1080p`, `1440p`, `4k`, `1.5x`, `2x`) | `original` |
| `--scaler` | Scaler algorithm (`lanczos`, `spline36`, `bicubic`, `bilinear`) | `lanczos` |
| `--sharpen` | Enable subtle post-scaler unsharp mask | Off |
| `--sharpen-strength` | Unsharp strength parameter (`0.10` to `0.80`) | `0.25` |
| `--codec` | Video encoder (`auto`, `h264`, `hevc`, `prores`) | `auto` |
| `--preset` | Quality tier (`standard`, `high`, `max`, `near_lossless`) | `high` |
| `--allow-hdr-sdr-processing` | Legacy flag: Acknowledge processing HDR source as SDR | Off |
| `--dynamic-range` | Dynamic Range mode (`preserve`, `enhanced_sdr`, `hdr10`) | `preserve` |
| `--hdr-style` | Preset style for HDR10 conversion (`natural`, `bright`, `cinema`) | `bright` |
| `--hdr-peak` | Peak mastering luminance in nits (`600`, `1000`) | `600` |
| `--no-polish` | Disable bilateral footprint polish filter | Active |

---

## Technical Architecture

```mermaid
flowchart TD
    A["Source Video File"] --> B["Advanced Media & Color Analysis\n(FFprobe: Codecs, Bit Depth, HDR/Color, Audio Layout)"]
    B --> C{"HDR / 10-bit Detected?"}
    C -- "Yes & Unacknowledged" --> D["Block / Prompt User Acknowledgment"]
    C -- "SDR or Acknowledged" --> E["Video Decoder Stream (8-bit BGR)"]
    
    B --> F{"Audio Codec MP4-Safe?\n(AAC/MP3/AC3 vs Opus/Vorbis/PCM)"}
    F -- "Compatible" --> G["Stream Pass-Through (-c:a copy)"]
    F -- "Incompatible" --> H["Deterministic AAC Transcode\n(192k / 384k)"]
    
    E --> I["Scene Cut Detector & Motion Gate"]
    I --> J["Reverse-Alpha Blending Engine\n(Edge Gradient Minimizer & Bilateral Footprint Polish)"]
    J --> K["Temporal Stabilization (Scene-Cut Reset)"]
    
    K --> L{"Target Resolution = Source?"}
    L -- "Yes" --> N["Optional Subtle Sharpening"]
    L -- "No (Upscale/Downscale)" --> M["Direct High-Precision Scaler\n(Lanczos / Spline36 / Bicubic)"]
    M --> N
    
    N --> O["Single Final Hardware/Software Encoder\n(H.264 / HEVC / ProRes with Standard BT.709 SDR Tagging)"]
    G --> P["Final Clean Video Container (MP4)"]
    H --> P
    O --> P
```

---

## Test Suite

Run the full automated test and benchmark suite:
```bash
# macOS/Linux
./venv/bin/python -m pytest tests/ -v

# Windows PowerShell
.\venv\Scripts\python.exe -m pytest tests\ -v
```

### Verified Test Matrix:
- `test_objective_reverse_alpha_psnr_and_ssim` (>45 dB PSNR / >0.98 SSIM ground truth restoration)
- `test_resolution_policy_even_dimensions_and_aspect_ratios` (Even dimension enforcement)
- `test_scaler_filter_chain_builder` (Lanczos, Spline36, Bicubic, Unsharp)
- `test_quality_presets_and_color_tag_retention` (VideoToolbox, HEVC, ProRes, BT.709 SDR safety tags)
- `test_end_to_end_upscale_and_watermark_removal_pipeline` (Single pass 360p -> 1080p + Audio Copy)
- `test_strict_non_mask_pixel_preservation` (Byte-for-byte non-ROI preservation)
- `test_gemini_watermark_auto_detection` (Spatial & gradient correlation matching)
- `test_audio_hdr_policy` (Conditional audio copy/transcode & HDR safety guard verification)

---

## License & Intended Use
**AIVE-AIVideoEnhancer** is licensed under the Apache License 2.0. See [LICENSE](LICENSE).

This project is intended exclusively for media that the user owns or is authorized to modify.

The bundled FDnCNN ONNX models have separate MIT licensing; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The provenance and redistribution terms for the watermark profile/template assets in `backend/assets` have not yet been independently established.
