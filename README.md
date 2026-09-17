# Midyim Gemini Watermark Remover

A premier, **100% LOCAL, NON-AI** video watermark-restoration, quality enhancement, and deterministic video-scaling application built for macOS (Apple Silicon accelerated).

---

## Key Highlights & Inviolable Principles

- **100% Offline / Local / Non-AI**:
  - Requires **NO API keys**, **NO cloud accounts**, **NO internet connection**, **NO tokens**, and **NO credits**.
  - 0% AI hallucination: Mathematical inverse alpha blending and optical-flow background reconstruction.
- **Single-Pass Deterministic Pipeline**:
  - Processing is performed in **ONE single final encode**:
    `Decode -> Reverse-Alpha Restore -> Direct Scaler (Lanczos/Spline36/Bicubic) -> Optional Sharpen -> Single Final Encode -> Lossless Audio Remux`.
  - Zero multi-generation lossy re-encoding artifacts.
- **Advanced Media & Color Analysis**:
  - Deep FFprobe inspection: Container format, bitrate, CFR vs VFR detection, bit depth (8/10/12-bit), color primaries (`bt709`, `bt2020`, `smpte170m`), transfer characteristics (`bt709`, `smpte2084`/PQ, `arib-std-b67`/HLG), matrix coefficients, color range (`tv`/limited vs `pc`/full), and HDR/SDR classification.
- **Aspect-Ratio-Preserving Resolution Policy**:
  - Enforces strictly **even pixel dimensions** ($W \pmod 2 = 0, H \pmod 2 = 0$) across widescreen (16:9), vertical/portrait (9:16), square (1:1), ultrawide (21:9), and custom formats.
  - Built-in resolution targets (720p HD, 1080p Full HD, 1440p QHD, 2160p 4K UHD, 1.5×, 2.0×) powered by high-precision Lanczos / Spline36 resampling.
- **Calibrated Multi-Codec Quality Presets**:
  - Hardware encoding: Apple Silicon `h264_videotoolbox`, `hevc_videotoolbox`, and Apple ProRes (`prores_ks`).
  - Calibrated CRF quality tiers (Standard, High, Maximum, Near-Lossless) with full source color tag retention.
- **Lossless Audio Preservation**:
  - Exact direct audio pass-through (`-c:a copy`) with timestamp alignment (`-avoid_negative_ts make_zero`), ensuring sample-accurate sync.
- **Dual Interface**:
  - Modern Web GUI with Before/After Split Comparison Slider on `http://127.0.0.1:8765`.
  - Unified CLI (`./gwr`) with `inspect`, `remove`, and `benchmark` commands.

---

## Quick Start

### 1. Web UI Application
```bash
./start.sh
```
Open **`http://127.0.0.1:8765`** in your browser.

### 2. Command Line Interface (`./gwr`)

#### Deep Media & Color Inspection:
```bash
./gwr inspect sample/sample_video.mp4
```

#### Watermark Removal & Direct Lanczos Upscale:
```bash
./gwr remove sample/sample_video.mp4 -o output/clean_1080p.mp4 --resolution 1080p --scaler lanczos --sharpen
```

#### Run Objective Quality & Performance Benchmark:
```bash
./gwr benchmark sample/sample_video.mp4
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
| `--no-polish` | Disable bilateral footprint polish filter | Active |

---

## Technical Architecture

```mermaid
flowchart TD
    A["Source Video File"] --> B["Advanced Media & Color Analysis (FFprobe)"]
    B --> C["Audio Stream Extract / Buffer"]
    B --> D["Video Decoder Stream"]
    
    D --> E["Scene Cut Detector & Motion Gate"]
    E --> F["Reverse-Alpha Blending Engine\n(Edge Gradient Minimizer & Bilateral Footprint Polish)"]
    F --> G["Temporal Stabilization (Scene-Cut Reset)"]
    
    G --> H{"Target Resolution = Source?"}
    H -- "Yes" --> J["Optional Subtle Sharpening"]
    H -- "No (Upscale/Downscale)" --> I["Direct High-Precision Scaler\n(Lanczos / Spline36 / Bicubic)"]
    I --> J
    
    J --> K["Single Final Hardware/Software Encoder\n(H.264 / HEVC / ProRes with Color Metadata Retention)"]
    C --> L["Lossless Audio Remux (-c:a copy)"]
    K --> M["Final Lossless Clean Video Container"]
    L --> M
```

---

## Test Suite

Run the full automated test and benchmark suite:
```bash
./venv/bin/pytest tests/ -v
```

### Verified Test Matrix:
- `test_objective_reverse_alpha_psnr_and_ssim` (>45 dB PSNR / >0.98 SSIM ground truth restoration)
- `test_resolution_policy_even_dimensions_and_aspect_ratios` (Even dimension enforcement)
- `test_scaler_filter_chain_builder` (Lanczos, Spline36, Bicubic, Unsharp)
- `test_quality_presets_and_color_tag_retention` (VideoToolbox, HEVC, ProRes, BT.709 tags)
- `test_end_to_end_upscale_and_watermark_removal_pipeline` (Single pass 360p -> 1080p + Audio Copy)
- `test_strict_non_mask_pixel_preservation` (Byte-for-byte non-ROI preservation)
- `test_gemini_watermark_auto_detection` (Spatial & gradient correlation matching)

---

## License & Intended Use
This project is intended exclusively for media that the user owns or is authorized to modify.
