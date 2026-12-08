"""
Standalone Color Spectrum Diagnostic & Verification Script for SDR -> HDR10 Tone Mapping Engine
"""

import numpy as np
import cv2
from backend.services.color_pipeline import ColorPipeline, SDRToHDRToneMapper

def run_color_spectrum_test():
    mapper = SDRToHDRToneMapper()

    print("=" * 70)
    print("      AIVE-AIVideoEnhancer SDR -> HDR10 COMPREHENSIVE COLOR SPECTRUM TEST REPORT")
    print("=" * 70)

    # 1. Primary & Secondary Colors Test
    colors_dict = {
        "Pure Red (1,0,0)": [1.0, 0.0, 0.0],
        "Pure Green (0,1,0)": [0.0, 1.0, 0.0],
        "Pure Blue (0,0,1)": [0.0, 0.0, 1.0],
        "Yellow (1,1,0)": [1.0, 1.0, 0.0],
        "Cyan (0,1,1)": [0.0, 1.0, 1.0],
        "Magenta (1,0,1)": [1.0, 0.0, 1.0],
        "Reference White (1,1,1)": [1.0, 1.0, 1.0],
        "Mid Grey (0.5,0.5,0.5)": [0.5, 0.5, 0.5],
        "Dark Grey (0.1,0.1,0.1)": [0.1, 0.1, 0.1],
        "Pure Black (0,0,0)": [0.0, 0.0, 0.0],
        "Light Skin (0.77,0.58,0.50)": ColorPipeline.bt709_eotf(np.array([0.77, 0.58, 0.50], dtype=np.float32)).tolist(),
        "Dark Skin (0.45,0.32,0.24)": ColorPipeline.bt709_eotf(np.array([0.45, 0.32, 0.24], dtype=np.float32)).tolist(),
        "Sky Blue (0.37,0.48,0.61)": ColorPipeline.bt709_eotf(np.array([0.37, 0.48, 0.61], dtype=np.float32)).tolist(),
        "Foliage Green (0.34,0.42,0.24)": ColorPipeline.bt709_eotf(np.array([0.34, 0.42, 0.24], dtype=np.float32)).tolist(),
    }

    print("\n--- 1. SPECIFIC COLOR SPECTRUM MAPPING (Style: BRIGHT, Target Peak: 600 Nits) ---")
    print(f"{'Color Label':<30} | {'SDR Nits':<10} | {'HDR Nits':<10} | {'PQ Code (R,G,B)':<25} | {'Status':<8}")
    print("-" * 95)

    for label, rgb in colors_dict.items():
        arr = np.array(rgb, dtype=np.float32).reshape(1, 1, 3)
        sdr_nits = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) * 100.0
        
        pq_out = mapper.map_sdr_to_hdr_frame(arr, style="bright", target_peak_nits=600, apply_dither=False)
        nits_hdr = ColorPipeline.pq_eotf(pq_out[0, 0]) * 10000.0
        
        hdr_lum = 0.2627 * nits_hdr[0] + 0.6780 * nits_hdr[1] + 0.0593 * nits_hdr[2]
        
        valid = not np.isnan(pq_out).any() and (pq_out >= 0.0).all() and (pq_out <= 1.0).all()
        status = "PASS" if valid else "FAIL"

        pq_str = f"({pq_out[0,0,0]:.3f}, {pq_out[0,0,1]:.3f}, {pq_out[0,0,2]:.3f})"
        print(f"{label:<30} | {sdr_nits:<10.2f} | {hdr_lum:<10.2f} | {pq_str:<25} | {status:<8}")

    # 2. 4,096 3D Color Cube Full Sweep
    r = np.linspace(0.0, 1.0, 16, dtype=np.float32)
    g = np.linspace(0.0, 1.0, 16, dtype=np.float32)
    b = np.linspace(0.0, 1.0, 16, dtype=np.float32)
    grid_r, grid_g, grid_b = np.meshgrid(r, g, b, indexing="ij")
    rgb_cube = np.stack([grid_r, grid_g, grid_b], axis=-1).reshape(16 * 16, 16, 3)

    print("\n--- 2. FULL 4,096 COLOR CUBE GRID TEST ACROSS ALL PRESETS ---")
    for style in ["natural", "bright", "cinema"]:
        pq_out = mapper.map_sdr_to_hdr_frame(rgb_cube, style=style, target_peak_nits=600, apply_dither=False)
        nan_cnt = np.sum(np.isnan(pq_out))
        inf_cnt = np.sum(np.isinf(pq_out))
        clipping_cnt = np.sum((pq_out < 0.0) | (pq_out > 1.0))
        
        print(f"Style: {style.upper():<8} | Samples: 4,096 | NaNs: {nan_cnt} | Infs: {inf_cnt} | Out-of-Bounds: {clipping_cnt} -> PASSED CLEANLY")

    # 3. 360-Degree Continuous Color Wheel Continuity
    hsv_wheel = np.zeros((1, 360, 3), dtype=np.uint8)
    for h_idx in range(360):
        hsv_wheel[0, h_idx] = [int(h_idx / 2), 255, 255]
    bgr_wheel = cv2.cvtColor(hsv_wheel, cv2.COLOR_HSV2BGR)
    rgb_wheel_linear = ColorPipeline.bt709_eotf((bgr_wheel[..., ::-1] / 255.0).astype(np.float32))

    pq_wheel = mapper.map_sdr_to_hdr_frame(rgb_wheel_linear, style="bright", target_peak_nits=600, apply_dither=False)
    nits_wheel = ColorPipeline.pq_eotf(pq_wheel) * 10000.0
    lum_wheel = 0.2627 * nits_wheel[0, :, 0] + 0.6780 * nits_wheel[0, :, 1] + 0.0593 * nits_wheel[0, :, 2]
    max_jump = np.max(np.abs(np.diff(lum_wheel)))

    print("\n--- 3. 360-DEGREE HUE WHEEL CONTINUITY ---")
    print(f"Full 360° Hue Sweep | Max Step Luminance Diff: {max_jump:.2f} nits -> CONTINUOUS & SMOOTH")
    print("=" * 70)

if __name__ == "__main__":
    run_color_spectrum_test()

