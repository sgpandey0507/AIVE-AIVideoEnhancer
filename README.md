# Midyim Gemini Watermark Remover

A high-performance, production-quality local web application built for macOS that removes visual overlays, Gemini watermarks, logos, subtitles, or unwanted objects from user-owned videos.

Features frame-accurate tracking, multi-frame neighbor background recovery, temporal optical-flow stabilization, and crop-based AI reconstruction via Google Gemini (with offline local fallback).

---

## Key Features

1. **Local-First & Privacy Preserving**:
   - Ingestion, frame extraction, tracking, neighbor background recovery, temporal stabilization, and video reassembly occur 100% locally on your machine.
   - When Gemini AI mode is enabled, **only tight bounding crops (+padding)** around the masked region are sent to Google Gemini.
   - Pixels outside the mask boundary are **guaranteed to remain untouched from the original footage**.
   - A toggleable **Offline Local Only** mode ensures zero network calls.

2. **Interactive Visual Mask Editor**:
   - **Rectangle Tool**: Click and drag to create precise bounding boxes.
   - **Brush Tool**: Freehand painting with adjustable brush diameter ($3\text{px}\text{–}60\text{px}$).
   - **Eraser Tool**: Freehand mask carving to fine-tune boundaries.
   - **Polygon Tool**: Click multi-point vertices for arbitrary shapes.
   - **Reference Template Mode**: Upload unwanted overlay PNGs (with alpha transparency) for automated multi-scale detection.
   - **Canvas Zoom & Pan**: Fluid zoom ($20\%\text{–}500\%$) and middle-click/space-drag panning.

3. **Advanced Mask Refinement & Ghost Suppression**:
   - **Resolution-Adaptive Dilation**: Automatically scales dilation ($3\text{–}20\text{px}$) based on video resolution to eliminate edge halos.
   - **Gaussian Edge Feathering**: Smooth multi-level alpha blending with original footage.
   - **Ghost Suppression**: Gradient analysis for semi-transparent watermarks and drop-shadows.

4. **Multi-Strategy Temporal Reconstruction Engine**:
   - **Priority 1: Multi-Frame Neighbor Background Recovery**: Searches candidate frames at offsets $\pm 1, \pm 2, \pm 5, \pm 10, \pm 20$ using optical flow to recover clean, unoccluded background footage revealed by camera motion.
   - **Priority 2: Optical Flow Warping**: Warps previous high-confidence reconstruction ($N-1$) to current frame ($N$).
   - **Priority 3: Classical Inpainting**: Fast OpenCV Navier-Stokes/Telea inpainting for uniform or small regions.
   - **Priority 4: Generative Crop AI**: Google Gemini (`gemini-3.1-flash-image`) for complex scene textures.
   - **Temporal Anti-Flicker Pass**: Multi-frame smoothing across sequentially reconstructed crops.

5. **Apple Silicon Hardware Acceleration & Audio Preservation**:
   - Video re-encoding leverages `h264_videotoolbox` hardware encoding on Apple Silicon Macs, falling back to `libx264`.
   - Audio tracks are remuxed losslessly (`-c:a copy` or high-bitrate AAC fallback), preserving exact synchronization, FPS, and timestamps.

6. **Fast 2–5s Preview & Resumable Processing**:
   - Generate interactive 2–5s preview clips around any scrubbed timestamp.
   - Split slider and side-by-side before/after comparison modes.
   - Job manifest caching (`job.json`) with Pause, Resume, and Cancel support.

---

## Architecture Overview

```
                                  +-----------------------+
                                  |  Web UI (React+Vite)  |
                                  | http://localhost:8765 |
                                  +-----------+-----------+
                                              | REST / SSE
                                              v
                              +-------------------------------+
                              |    FastAPI Backend Server     |
                              +---------------+---------------+
                                              |
               +------------------------------+------------------------------+
               |                              |                              |
               v                              v                              v
      +------------------+          +-------------------+          +--------------------+
      |  Video Ingestion |          |  Mask & Tracking  |          |    Frame Pipeline  |
      |   (FFprobe/FFmpeg)          |  - Rect / Brush   |          |  - Scene Detection |
      |  - Metadata      |          |  - Polygon        |          |  - Dilation/Feather|
      |  - Lossless Extr.|          |  - Template Match |          |  - Semi-Trans Mat. |
      |  - Audio Extract |          |  - Static / Flow  |          |  - Alpha Estimation|
      +------------------+          +-------------------+          +--------------------+
                                              |
                                              v
                        +-------------------------------------------+
                        |      Temporal Reconstruction Engine       |
                        |  Priority 1: Multi-frame Neighbor Recovery|
                        |              (±1, ±2, ±5, ±10, ±20)       |
                        |  Priority 2: Optical Flow Warping (N-1)   |
                        |  Priority 3: Classical Inpaint (Telea/NS) |
                        |  Priority 4: Generative Crop AI (Gemini)  |
                        +---------------------+---------------------+
                                              |
                                              v
                        +-------------------------------------------+
                        |      Post-Processing & Video Reassembly   |
                        |  - Strict Non-Mask Pixel Passthrough      |
                        |  - Temporal Smoothing / Anti-Flicker Pass |
                        |  - Poisson / Seamless Edge Blending       |
                        |  - FFmpeg Reassembly & Audio Remux        |
                        +---------------------+---------------------+
                                              |
                                              v
                                       [ final.mp4 ]
```

---

## Prerequisites

- macOS (Apple Silicon M1/M2/M3/M4 or Intel)
- Python 3.11+
- Homebrew & FFmpeg:
  ```bash
  brew install ffmpeg
  ```
- Node.js 18+ and npm (for building the React frontend)

---

## Quick Start

### 1. Launch with One-Click Script

Simply run:
```bash
./start.sh
```
This script will:
1. Verify FFmpeg installation and Apple Silicon VideoToolbox support.
2. Initialize and activate the Python virtual environment (`./venv`).
3. Install backend dependencies from `requirements.txt`.
4. Build the Vite frontend application.
5. Start the FastAPI server on `http://localhost:8765` and automatically open your default browser.

---

### 2. Manual Setup

```bash
# 1. Create and activate Python virtual environment
python3 -m venv venv
source venv/bin/activate

# 2. Install backend dependencies
pip install -r requirements.txt

# 3. Configure .env
cp .env.example .env
# Edit .env and insert your GEMINI_API_KEY

# 4. Build Frontend
cd frontend
npm install
npm run build
cd ..

# 5. Start Backend Server
export PYTHONPATH=.
python3 -m uvicorn backend.main:app --host 0.0.0.0 --port 8765 --reload
```

Then open [http://localhost:8765](http://localhost:8765) in your web browser.

---

## Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `GEMINI_API_KEY` | `""` | Google Gemini API key for generative crop reconstruction |
| `AI_PROVIDER` | `gemini` | Reconstruction engine: `gemini` or `local_classical` |
| `MAX_PARALLEL_AI_REQUESTS` | `2` | Maximum concurrent asynchronous API requests |
| `GEMINI_MODEL` | `gemini-3.1-flash-image` | Gemini image generation / inpainting model |
| `PORT` | `8765` | Server port |
| `HOST` | `0.0.0.0` | Server bind host |
| `TEMP_DIR` | `./temp` | Directory for temporary frame extraction and job manifests |
| `OUTPUT_DIR` | `./output` | Directory for exported videos and previews |

---

## Quality Presets

- **⚡ Fast**: Prioritizes multi-frame neighbor background recovery and classical Navier-Stokes inpainting. Near real-time execution with minimal external API calls.
- **⚖ Balanced**: Full temporal optical flow propagation combined with Gemini crop reconstruction for unresolved complex scene regions.
- **★ High Quality**: Maximum temporal search window ($\pm 20$ frames), expanded context padding ($75\%\text{–}100\%$), and dual-pass temporal anti-flicker smoothing.

---

## Automated Tests

Run the full automated test suite:
```bash
export PYTHONPATH=.
./venv/bin/pytest tests/ -v
```

The test suite programmatically creates a synthetic test video (with moving patterns, overlay text, and a synthesized 440Hz audio tone) and verifies:
- Metadata extraction via `ffprobe`
- Lossless frame extraction and orientation
- Mask generation, dilation, and feathering
- Alpha-aware template matching and temporal smoothing
- Scene cut detection
- Static mask micro-alignment
- Strict byte-identical preservation of non-mask pixels
- Multi-frame neighbor background recovery
- Video reassembly with VideoToolbox/libx264 and lossless audio preservation
- Resumable job manifest caching (`job.json`)

---

## Known Limitations & Best Practices

1. **Extreme Subject Occlusions**: If an unwanted object covers a face or body moving violently in 3D perspective across all neighbor frames, the AI inpainting model reconstructs realistic texture, but fine high-frequency facial micro-details may vary subtly between long scene cuts.
2. **Rapid Light Flashes**: Drastic strobe lighting changes across scene cuts will trigger scene-cut detection and reset temporal warping to avoid ghosting.
3. **API Rate Limits**: The built-in rate limiter queues AI requests with exponential backoff. For long videos ($>10\text{ minutes}$), we recommend using **Balanced** or **Fast** presets to maximize real neighbor-frame recovery.

