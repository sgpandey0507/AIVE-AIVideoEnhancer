# MIDYIM PHASE 3 BENCHMARK & PROFILING REPORT

Generated at: 2026-09-18T10:48:52Z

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
| **720p source** | 176.55 FPS | 337.23 FPS | 337.09 | 339.0 | 11.24x |
| **1080p30** | 87.21 FPS | 184.4 FPS | 184.3 | 184.53 | 6.15x |
| **1080p60** | 90.93 FPS | 195.8 FPS | 195.31 | 196.21 | 3.26x |
| **portrait** | 94.38 FPS | 185.69 FPS | 184.94 | 186.92 | 6.19x |
| **1080p→4K** | 16.67 FPS | 53.64 FPS | 53.54 | 54.07 | 1.79x |
| **1080p VFR** | N/A | 198.61 FPS | 197.84 | 199.02 | 4.41x |
| **1080p 60s Soak** | N/A | 201.09 FPS | 199.66 | 202.0 | 6.7x |

---

## 3. Browser Pipeline Stage Profiling Breakdown (1080p30)

| Stage | ms / frame | % Total Job Time |
|---|---:|---:|
| demux | 0.02 ms | 0.3% |
| decode queue | 0.00 ms | 0.0% |
| decoder wait | 0.06 ms | 1.2% |
| GPU import | 0.02 ms | 0.3% |
| reverse alpha | 0.03 ms | 0.5% |
| Lanczos H | 0.00 ms | 0.0% |
| Lanczos V | 0.00 ms | 0.0% |
| GPU submit | 0.01 ms | 0.3% |
| GPU sync | 2.44 ms | 48.2% |
| GPU->VideoFrame | 0.04 ms | 0.7% |
| encode queue | 0.01 ms | 0.1% |
| encode emit | 0.03 ms | 0.5% |
| audio passthrough | 0.01 ms | 0.1% |
| mux add | 0.02 ms | 0.4% |
| mux finalize | 0.03 ms | 0.5% |
| output sink write | 0.00 ms | 0.0% |

---

## 4. Queue Backpressure & Memory Bounds

| Metric | Measured Value |
|---|---|
| **Peak VideoDecoder Queue Size** | `5` frames |
| **Peak VideoEncoder Queue Size** | `7` frames |
| **Peak In-Flight Processed Frames** | `20` frames |
| **Peak Pending Mux Writes** | `0` writes |
| **Reusable GPU Textures Count** | `2` textures |
| **Active VideoFrames Peak** | `20` frames |
| **60-Second Soak Memory Plateau** | `PASSED` (0 memory leak, queue size bounded) |
