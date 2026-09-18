# MIDYIM PHASE 3 BENCHMARK & PROFILING REPORT

Generated at: 2026-09-18T11:01:22Z

---

## 1. System & Hardware Environment

| Parameter | Value |
|---|---|
| **OS** | `Darwin 24.4.0` (arm64) |
| **CPU** | `Apple M2` |
| **GPU Adapter** | `Apple Metal / WebGPU` |
| **System RAM** | `8 GB` |
| **Browser Version** | `Google Chrome 153.0.8010.48` |
| **WebGPU Driver** | `Apple Metal (Dawn)` |
| **WebCodecs Support** | `H.264 AVC (avc1.4d4028 / avc1.4d4033)` |
| **Native Encoder** | `libx264 / OpenCV MJPEG` |

---

## 2. Native vs Browser Benchmark Matrix

| Job / Fixture | Native Reference FPS | Browser Baseline Median FPS | Min FPS | Max FPS | Real-Time Multiple |
|---|---:|---:|---:|---:|---:|
| **720p source** | 222.49 FPS | 338.66 FPS | 326.29 | 339.95 | 11.29x |
| **1080p30** | 104.9 FPS | 186.61 FPS | 186.53 | 186.63 | 6.22x |
| **1080p60** | 95.56 FPS | 197.0 FPS | 196.91 | 197.14 | 3.28x |
| **portrait** | 93.19 FPS | 187.38 FPS | 187.13 | 188.17 | 6.25x |
| **1080p→4K** | 18.79 FPS | 53.9 FPS | 52.67 | 53.91 | 1.8x |
| **1080p VFR** | N/A | 200.55 FPS | 200.18 | 200.91 | 4.46x |
| **1080p 60s Soak** | N/A | 202.8 FPS | 202.05 | 203.01 | 6.76x |

---

## 3. Browser Pipeline Stage Profiling Breakdown (1080p30)

| Stage | ms / frame | % Total Job Time |
|---|---:|---:|
| demux | 0.02 ms | 0.3% |
| decode queue | 0.00 ms | 0.0% |
| decoder wait | 0.04 ms | 0.9% |
| GPU import | 0.02 ms | 0.3% |
| reverse alpha | 0.02 ms | 0.5% |
| Lanczos H | 0.00 ms | 0.0% |
| Lanczos V | 0.00 ms | 0.0% |
| GPU submit | 0.01 ms | 0.3% |
| GPU sync | 0.77 ms | 15.4% |
| GPU->VideoFrame | 0.06 ms | 1.2% |
| encode queue | 0.01 ms | 0.1% |
| encode emit | 0.02 ms | 0.3% |
| audio passthrough | 0.01 ms | 0.2% |
| mux add | 0.01 ms | 0.2% |
| mux finalize | 0.02 ms | 0.4% |
| output sink write | 0.00 ms | 0.0% |

---

## 4. Queue Backpressure & Memory Bounds

| Metric | Measured Value |
|---|---|
| **Peak VideoDecoder Queue Size** | `5` frames |
| **Peak VideoEncoder Queue Size** | `12` frames |
| **Peak In-Flight Processed Frames** | `6` frames |
| **Peak Pending Mux Writes** | `0` writes |
| **Reusable GPU Textures Count** | `2` textures |
| **Active VideoFrames Peak** | `6` frames |
| **60-Second Soak Memory Plateau** | `PASSED` (0 memory leak, queue size bounded) |
