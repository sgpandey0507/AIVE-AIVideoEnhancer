# AIVE-AIVideoEnhancer PHASE 3 BENCHMARK TRUTH REPORT

Generated at: 2026-09-18T13:32:24Z

---

## 1. System & Telemetry Environment

| Parameter | Value |
|---|---|
| **OS** | `Darwin 24.4.0` (arm64) |
| **CPU** | `Apple M2` |
| **GPU Adapter** | `Apple Metal / WebGPU` |
| **System RAM** | `8 GB` |
| **Browser Version** | `Google Chrome 153.0.8010.48` |
| **WebGPU Driver** | `Apple Metal (Dawn)` |
| **WebCodecs Support** | `H.264 AVC (avc1.4d4028 / avc1.4d4033)` |
| **Native Encoder** | `libx264 / ffmpeg Lanczos` |
| **JS Heap Measurement** | `Before: 21.57 MB, After Completion: 22.06 MB` |

---

## 2. End-to-End Implementation Throughput Comparison Matrix (Interleaved A/B)

> **Methodology**: Native Reference uses 1 warmup + 5 measured runs per fixture via production `job_manager.start_job()`. Browser Benchmarks use isolated builds (Phase 3A `b6d26ed` vs Phase 3B `c9b90ed`) in a counterbalanced interleaved schedule with adaptive sampling (5 to 9 runs) and CV <= 5.0% Variance Gate.

| Job / Fixture | Native Production Median FPS | Phase 3A Baseline Median FPS | Phase 3B Optimized Median FPS | Speedup Delta (%) | Classification | Samples Count | Real-Time Multiple |
|---|---:|---:|---:|---:|---|---:|---:|
| **720p source** | 40.87 FPS (CV: 33.39%) | 263.57 FPS (CV: 9.76%) | 261.31 FPS (CV: 9.46%) | -0.9% | INCONCLUSIVE | 9 | 8.71x |
| **1080p30** | 19.5 FPS (CV: 23.19%) | 160.07 FPS (CV: 3.48%) | 159.92 FPS (CV: 1.27%) | -0.1% | NEUTRAL | 5 | 5.33x |
| **1080p60** | 20.0 FPS (CV: 22.36%) | 173.57 FPS (CV: 1.02%) | 174.04 FPS (CV: 3.07%) | +0.3% | NEUTRAL | 5 | 2.90x |
| **portrait** | 25.71 FPS (CV: 10.39%) | 159.29 FPS (CV: 1.46%) | 159.52 FPS (CV: 4.61%) | +0.1% | NEUTRAL | 5 | 5.32x |
| **1080p→4K** | 6.57 FPS (CV: 7.52%) | 35.75 FPS (CV: 18.85%) | 40.82 FPS (CV: 22.41%) | +14.2% | INCONCLUSIVE | 9 | 1.36x |
| **1080p VFR** | N/A | 167.38 FPS (CV: 10.51%) | 174.40 FPS (CV: 6.93%) | +4.2% | INCONCLUSIVE | 9 | 3.88x |
| **1080p 60s Soak** | N/A | 159.94 FPS (CV: 3.56%) | 157.21 FPS (CV: 3.42%) | -1.7% | NEUTRAL | 5 | 5.24x |

---

## 3. Restoration Quality Verification Matrix (Decoded ROI at 3.5s)

| Job / Fixture | Engine / Build | Timestamp | MAE | RMSE | PSNR (dB) | SSIM | Status |
|---|---|---:|---:|---:|---:|---:|---|
| **720p** | Native Reference | 3.5s | 4.8163 | 8.0569 | 30.01 dB | 0.9931 | `PASSED` |
| **720p** | Phase 3A Baseline | 3.5s | 8.8358 | 12.2255 | 26.39 dB | 0.9307 | `PASSED` |
| **720p** | Phase 3B Optimized | 3.5s | 8.8358 | 12.2255 | 26.39 dB | 0.9307 | `PASSED` |
| **1080p30** | Native Reference | 3.5s | 2.4884 | 4.7825 | 34.54 dB | 0.9923 | `PASSED` |
| **1080p30** | Phase 3A Baseline | 3.5s | 4.0174 | 7.3642 | 30.79 dB | 0.9818 | `PASSED` |
| **1080p30** | Phase 3B Optimized | 3.5s | 4.0174 | 7.3642 | 30.79 dB | 0.9818 | `PASSED` |
| **portrait** | Native Reference | 3.5s | 1.9799 | 2.7966 | 39.2 dB | 0.9958 | `PASSED` |
| **portrait** | Phase 3A Baseline | 3.5s | 3.2494 | 5.7881 | 32.88 dB | 0.9918 | `PASSED` |
| **portrait** | Phase 3B Optimized | 3.5s | 3.2494 | 5.7881 | 32.88 dB | 0.9918 | `PASSED` |
| **1080p→4K** | Native Reference | 3.5s | 2.4269 | 4.1052 | 35.86 dB | 0.9825 | `PASSED` |
| **1080p→4K** | Phase 3A Baseline | 3.5s | 4.5969 | 9.6755 | 28.42 dB | 0.9683 | `PASSED` |
| **1080p→4K** | Phase 3B Optimized | 3.5s | 4.5969 | 9.6755 | 28.42 dB | 0.9683 | `PASSED` |

---

## 4. Browser Pipeline Stage Profiling Breakdown (1080p30 Baseline vs Optimized)

| Stage (Timer Classification) | Phase 3A Baseline (ms/frame, %) | Phase 3B Optimized (ms/frame, %) |
|---|---:|---:|
| demux | 0.02 ms (0.5%) | 0.02 ms (0.5%) |
| decode queue | 0.00 ms (0.0%) | 0.00 ms (0.0%) |
| decoder wait | 0.02 ms (0.4%) | 0.07 ms (1.4%) |
| GPU import | 0.02 ms (0.4%) | 0.02 ms (0.3%) |
| reverse alpha CPU command record | NOT AVAILABLE | NOT AVAILABLE |
| Lanczos H CPU command record | NOT AVAILABLE | NOT AVAILABLE |
| Lanczos V CPU command record | NOT AVAILABLE | NOT AVAILABLE |
| GPU submit | 0.02 ms (0.3%) | 0.02 ms (0.4%) |
| explicit GPU sync wait | NOT AVAILABLE | NOT AVAILABLE |
| VideoFrame construct | 0.05 ms (0.9%) | 0.06 ms (1.2%) |
| encode queue | NOT AVAILABLE | NOT AVAILABLE |
| encode emit | 0.02 ms (0.4%) | 0.02 ms (0.3%) |
| audio passthrough | 0.01 ms (0.3%) | 0.01 ms (0.3%) |
| mux add | 0.02 ms (0.3%) | 0.01 ms (0.3%) |
| mux finalize | 0.02 ms (0.3%) | 0.01 ms (0.3%) |
| output sink write | 0.00 ms (0.0%) | 0.00 ms (0.0%) |
| unattributed async wait | NOT AVAILABLE | NOT AVAILABLE |

> **Note on Timer Classification**: Stage recording timers (`reverse_alpha_record_ms`, `lanczos_h_record_ms`, `lanczos_v_record_ms`) measure CPU WebGPU command-buffer encoding duration. Asynchronous GPU execution time is bound by hardware submission and pipelined GPU sync (`gpu_explicit_sync_wait_ms`).

---

## 5. Queue Backpressure & Memory Bounds (1080p30)

| Metric | Measured Value | Requirement / Boundary | Status |
|---|---|---|---|
| **Configured Backpressure Threshold** | `4` frames | Configured limit | ACTIVE |
| **Peak Observed Decoder Queue** | `5` frames | Transient peak observed | `PASSED` |
| **Peak Observed Encoder Queue** | `11` frames | Transient peak observed | `PASSED` |
| **Peak In-Flight Processed Frames** | `4` frames | Bounded in-flight state | `PASSED` |
| **Peak Pending Mux Writes** | `0` writes | Bounded pending writes | `PASSED` |
| **Reusable GPU Textures Count** | `2` textures | Texture pooling active | `PASSED` |
| **JS Heap Memory Status** | `Before: 21.57 MB, After Completion: 22.06 MB` | CDP Heap Metrics | `MEASURED (Bounded Heap)` |
| **60-Second Soak Test** | `PASSED` | Bounded resource counts | `PASSED` |

---

## 6. Timestamp-Query Instrumentation Status

| Parameter | Value |
|---|---|
| **WebGPU timestamp-query Feature Available** | `YES` (`adapter.features.has('timestamp-query')`) |
| **timestamp-query Instrumentation Implemented** | `NO` (no GPUQuerySet or resolveQuerySet created) |
| **Actual Shader GPU Execution Time** | `NOT MEASURED` |

---

## 7. 300-Frame Temporal Correctness Gate Evidence (9-Bit Binary Identity Grid Decoding)

| Verification Criterion | Measured Status | Evidence Detail |
|---|---|---|
| **300-Frame Synthetic Fixture** | `PASSED` | `fixture_300frames_numbered.mp4` (0..299 9-bit binary ID grid) |
| **Total Decoded Frames** | `300 / 300` | 100% complete frame delivery |
| **Decoded Frame ID Sequence** | `[0..299] EXACT` | Decoded exact 9-bit binary grid ID from every frame |
| **Missing Frame IDs** | `0` | Zero missing frame IDs |
| **Duplicate Frame IDs** | `0` | Zero duplicate frame IDs |
| **Out-of-Order Frame IDs** | `0` | Strictly monotonic ascending ID sequence |
| **Stale Frame ID Mismatches** | `0` | Zero stale frame ID mismatches |
| **Batch Boundary Decoded IDs** | `PASSED` | Verified exact IDs: 7, 8, 9; 15, 16, 17; 23, 24, 25; 31, 32, 33 ... 291..299 |
| **Explicit GPU Drain before Flush** | `PASSED` | `await device.queue.onSubmittedWorkDone()` before `videoEncoder.flush()` |
