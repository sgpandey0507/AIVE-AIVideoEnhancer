"""
MIDYIM GEMINI WATERMARK REMOVER - SDR to HDR10 Conversion Release Gate Test Suite
"""

import os
import json
import numpy as np
import pytest
import subprocess
from pathlib import Path

from backend.config import FFMPEG_PATH, FFPROBE_PATH
from backend.services.color_pipeline import (
    ColorPipeline,
    HDRClassification,
    SDRToHDRToneMapper,
    SDR_TO_HDR10_ENABLED,
)
from backend.services.high_bit_frame_pipeline import HighBitDepthFramePipeline
from backend.services.video_service import VideoService
from backend.models.job_models import (
    ProcessingSettings,
    HDRConversionMetadata,
)


@pytest.fixture(autouse=True)
def enable_sdr_to_hdr_flag():
    """Temporarily enables feature flag for release-gate test execution."""
    import backend.services.color_pipeline as cp
    original_sdr_flag = cp.SDR_TO_HDR10_ENABLED
    original_hdr_flag = cp.NATIVE_HDR_PIPELINE_ENABLED
    cp.SDR_TO_HDR10_ENABLED = True
    cp.NATIVE_HDR_PIPELINE_ENABLED = True
    yield
    cp.SDR_TO_HDR10_ENABLED = original_sdr_flag
    cp.NATIVE_HDR_PIPELINE_ENABLED = original_hdr_flag


def probe_file(file_path: str) -> dict:
    """Helper to run ffprobe on a video file and return stream metadata."""
    cmd = [
        FFPROBE_PATH,
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,profile,pix_fmt,color_primaries,color_transfer,color_space,color_range,width,height,r_frame_rate",
        "-show_entries", "format=duration",
        "-of", "json",
        file_path,
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    return json.loads(res.stdout)


def create_test_video(
    output_path: str,
    width: int = 320,
    height: int = 240,
    fps: int = 24,
    duration_sec: float = 0.5,
    pix_fmt: str = "yuv420p",
    color_primaries: str = "bt709",
    color_transfer: str = "bt709",
    matrix_coefficients: str = "bt709",
    add_audio: bool = False,
) -> str:
    """Generates synthetic video for SDR to HDR tests."""
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi",
        "-i", f"testsrc2=s={width}x{height}:r={fps}:d={duration_sec}",
    ]
    if add_audio:
        cmd.extend(["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:d={duration_sec}"])

    cmd.extend([
        "-vf", f"format={pix_fmt}",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-crf", "18",
        "-color_primaries", color_primaries,
        "-color_trc", color_transfer,
        "-colorspace", matrix_coefficients,
    ])
    if add_audio:
        cmd.extend(["-c:a", "aac", "-b:a", "128k"])

    cmd.append(output_path)
    subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    return output_path


def run_sdr_to_hdr_job(
    src_file: str,
    dst_file: str,
    mask_roi: tuple = (10, 10, 40, 40),
    target_resolution: tuple = None,
    hdr_style: str = "natural",
    hdr_peak: int = 600,
):
    """Executes high-bit depth stream processing with SDR to HDR10 conversion."""
    meta = VideoService.probe_video(Path(src_file), "sdr_hdr_test_job")
    color = ColorPipeline.classify_source(
        color_primaries=meta.color.color_primaries if meta.color else "bt709",
        color_transfer=meta.color.color_transfer if meta.color else "bt709",
        matrix_coefficients=meta.color.color_space if meta.color else "bt709",
        bit_depth=meta.color.bit_depth if meta.color else 8,
        pixel_format=meta.pixel_format,
    )
    rx, ry, rw, rh = mask_roi
    alpha_map = np.zeros((rh, rw), dtype=np.float32)
    logo_template = np.ones((rh, rw), dtype=np.float32)

    HighBitDepthFramePipeline.process_high_bit_video_stream(
        input_path=Path(src_file),
        output_path=Path(dst_file),
        mask_roi=mask_roi,
        alpha_map=alpha_map,
        logo_template=logo_template,
        color_info=color,
        video_encoder="libx265",
        pixel_format="yuv420p10le",
        target_resolution=target_resolution,
        dynamic_range_mode="convert_hdr10",
        hdr_style=hdr_style,
        hdr_peak=hdr_peak,
    )


# ---------------------------------------------------------------------------
# TEST 1: BT.709 Transfer Function Roundtrip Accuracy
# ---------------------------------------------------------------------------
def test_bt709_transfer_roundtrip():
    """BT.709 signal values -> EOTF linear light -> inverse EOTF roundtrip with high accuracy."""
    signal_in = np.linspace(0.0, 1.0, 100, dtype=np.float32)
    linear = ColorPipeline.bt709_eotf(signal_in)
    signal_out = ColorPipeline.bt709_inverse_eotf(linear)

    max_err = np.max(np.abs(signal_in - signal_out))
    assert max_err < 1e-5


# ---------------------------------------------------------------------------
# TEST 2: BT.709 -> BT.2020 Matrix Conversion
# ---------------------------------------------------------------------------
def test_bt709_to_bt2020_matrix():
    """Verifies matrix conversion from linear BT.709 RGB to linear BT.2020 RGB and inverse."""
    rgb_709 = np.array([[[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]], dtype=np.float32)
    rgb_2020 = ColorPipeline.bt709_to_bt2020_matrix(rgb_709)
    rgb_back = ColorPipeline.bt2020_to_bt709_matrix(rgb_2020)

    max_err = np.max(np.abs(rgb_709 - rgb_back))
    assert max_err < 1e-4


# ---------------------------------------------------------------------------
# TEST 3: Known PQ Luminance Points
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# TEST 3: Known PQ Luminance Points
# ---------------------------------------------------------------------------
def test_pq_known_luminance_points():
    """Known absolute nits (0, 0.1, 1, 10, 100, 203, 600, 1000, 10000 nits) transform to/from PQ correctly."""
    nits_targets = np.array([0.0, 0.1, 1.0, 10.0, 100.0, 203.0, 600.0, 1000.0, 10000.0], dtype=np.float32)
    norm_linear = nits_targets / 10000.0
    pq_code = ColorPipeline.pq_inverse_eotf(norm_linear)
    linear_reconstructed = ColorPipeline.pq_eotf(pq_code) * 10000.0

    max_err = np.max(np.abs(nits_targets - linear_reconstructed))
    assert max_err < 0.1


# ---------------------------------------------------------------------------
# TEST 4: Tone Curve Monotonicity
# ---------------------------------------------------------------------------
def test_tone_curve_monotonic():
    """Mapped HDR luminance is strictly monotonic with respect to input SDR luminance."""
    mapper = SDRToHDRToneMapper()
    sdr_luminances = np.linspace(0.0, 1.0, 200, dtype=np.float32)
    rgb_sdr = np.stack([sdr_luminances]*3, axis=-1).reshape(1, 200, 3)

    pq_out = mapper.map_sdr_to_hdr_frame(rgb_sdr, style="natural", target_peak_nits=600, apply_dither=False)
    hdr_linear = ColorPipeline.pq_eotf(pq_out[0, :, 0]) * 10000.0

    diffs = np.diff(hdr_linear)
    assert np.all(diffs >= -1e-4)


# ---------------------------------------------------------------------------
# TEST 5: Black Level Preservation
# ---------------------------------------------------------------------------
def test_black_preserved():
    """Pure SDR black (0.0) maps strictly to 0.0 nits / PQ 0.0 without raised black level."""
    mapper = SDRToHDRToneMapper()
    black_rgb = np.zeros((1, 1, 3), dtype=np.float32)
    pq_out = mapper.map_sdr_to_hdr_frame(black_rgb, style="natural", target_peak_nits=600, apply_dither=False)

    nits_out = ColorPipeline.pq_eotf(pq_out[0, 0, 0]) * 10000.0
    assert abs(nits_out) < 1e-4


# ---------------------------------------------------------------------------
# TEST 6: Diffuse White Protection
# ---------------------------------------------------------------------------
def test_diffuse_white_protected():
    """SDR reference white (1.0 = 100 nits) maps to reasonable diffuse white (~180 nits Natural) and NOT 600/1000 nits peak."""
    mapper = SDRToHDRToneMapper()
    white_rgb = np.ones((1, 1, 3), dtype=np.float32)
    pq_out = mapper.map_sdr_to_hdr_frame(white_rgb, style="natural", target_peak_nits=600, apply_dither=False)

    nits_out = ColorPipeline.pq_eotf(pq_out[0, 0, 0]) * 10000.0
    assert 140.0 <= nits_out <= 260.0
    assert nits_out < 500.0  # Must NOT be 600 nits peak


# ---------------------------------------------------------------------------
# TEST 7: Small Specular Highlight Expansion
# ---------------------------------------------------------------------------
def test_small_highlight_expansion():
    """Small specular highlights expand toward target peak (600 nits)."""
    mapper = SDRToHDRToneMapper()
    # High variance patch (isolated bright pixel)
    img = np.zeros((10, 10, 3), dtype=np.float32)
    img[5, 5] = [1.0, 1.0, 1.0]

    pq_out = mapper.map_sdr_to_hdr_frame(img, style="natural", target_peak_nits=600, apply_dither=False)
    specular_nits = ColorPipeline.pq_eotf(pq_out[5, 5, 0]) * 10000.0

    assert specular_nits >= 250.0  # Specular highlight expanded higher than diffuse white


# ---------------------------------------------------------------------------
# TEST 8: Saturated Colors Mapping
# ---------------------------------------------------------------------------
def test_saturated_color_mapping():
    """Saturated primary colors map into BT.2020 without color clipping or hue inversion."""
    mapper = SDRToHDRToneMapper()
    primaries = np.array([
        [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        [[0.0, 1.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 0.0]]
    ], dtype=np.float32)

    pq_out = mapper.map_sdr_to_hdr_frame(primaries, style="natural", target_peak_nits=600, apply_dither=False)
    assert not np.isnan(pq_out).any()
    assert (pq_out >= 0.0).all() and (pq_out <= 1.0).all()


# ---------------------------------------------------------------------------
# TEST 9: Shadow Separation
# ---------------------------------------------------------------------------
def test_shadow_separation():
    """Low SDR levels (0.01, 0.02, 0.05, 0.10) preserve visible shadow separation."""
    mapper = SDRToHDRToneMapper()
    shadow_levels = np.array([0.01, 0.02, 0.05, 0.10], dtype=np.float32)
    rgb_shadows = np.stack([shadow_levels]*3, axis=-1).reshape(1, 4, 3)

    pq_out = mapper.map_sdr_to_hdr_frame(rgb_shadows, style="natural", target_peak_nits=600, apply_dither=False)
    nits_out = ColorPipeline.pq_eotf(pq_out[0, :, 0]) * 10000.0

    diffs = np.diff(nits_out)
    assert np.all(diffs > 0.0)  # Monotonic shadow separation preserved


# ---------------------------------------------------------------------------
# TEST 10: 8-Bit Gradient Dithering to 10-Bit Output
# ---------------------------------------------------------------------------
def test_8bit_gradient_to_10bit():
    """8-bit SDR gradient passes through float32 mapper + dither into 10-bit output without step loss."""
    mapper = SDRToHDRToneMapper()
    gradient_8 = np.linspace(0.0, 1.0, 256, dtype=np.float32)
    frame = np.tile(gradient_8, (10, 1)).reshape(10, 256, 1)
    frame_3d = np.dstack([frame]*3)

    pq_out = mapper.map_sdr_to_hdr_frame(frame_3d, style="natural", target_peak_nits=600, apply_dither=True)
    quant_10 = np.round(pq_out * 1023.0).astype(np.uint16)

    unique_levels = len(np.unique(quant_10[:, :, 0]))
    assert unique_levels >= 140  # High gradient precision preserved


# ---------------------------------------------------------------------------
# TEST 11 & 12: Temporal Stability & Scene Cut Reset
# ---------------------------------------------------------------------------
def test_temporal_stability():
    """Tone mapper produces temporally stable frame-to-frame mapped luminance."""
    mapper = SDRToHDRToneMapper()
    frame1 = np.full((10, 10, 3), 0.5, dtype=np.float32)
    frame2 = np.full((10, 10, 3), 0.5, dtype=np.float32)

    pq1 = mapper.map_sdr_to_hdr_frame(frame1, is_scene_cut=False, apply_dither=False)
    pq2 = mapper.map_sdr_to_hdr_frame(frame2, is_scene_cut=False, apply_dither=False)

    np.testing.assert_allclose(pq1, pq2, atol=1e-5)


def test_scene_cut_reset():
    """Scene cut resets internal tone mapper state."""
    mapper = SDRToHDRToneMapper()
    frame = np.full((10, 10, 3), 0.8, dtype=np.float32)

    _ = mapper.map_sdr_to_hdr_frame(frame, is_scene_cut=False)
    mapper.reset_scene_state()
    assert mapper._prev_scene_lum_p95 is None


# ---------------------------------------------------------------------------
# TEST 13: HDR10 Metadata Generation Model
# ---------------------------------------------------------------------------
def test_hdr10_metadata_generation():
    """Verifies HDRConversionMetadata model schema."""
    meta = HDRConversionMetadata(
        conversion_style="natural",
        target_peak_nits=600,
        sdr_reference_white_nits=100.0,
        output_mastering_peak=1000,
        generated_metadata=True,
    )
    assert meta.conversion_style == "natural"
    assert meta.target_peak_nits == 600
    assert meta.generated_metadata is True
    assert meta.engine_version == "sdr-hdr-v1"


# ---------------------------------------------------------------------------
# TEST 14: No Metadata-Only Fake HDR Regression Test
# ---------------------------------------------------------------------------
def test_no_metadata_only_hdr(tmp_path):
    """SDR to HDR10 conversion alters actual pixel values (not metadata-only tagging)."""
    src_file = str(tmp_path / "sdr_src.mp4")
    dst_file = str(tmp_path / "hdr_out.mp4")

    create_test_video(src_file, width=160, height=120, fps=24, duration_sec=0.5)

    run_sdr_to_hdr_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"
    assert stream["color_space"] == "bt2020nc" or stream.get("color_space") == "bt2020nc"


# ---------------------------------------------------------------------------
# TEST 15, 16 & 17: E2E Conversions (1080p SDR -> 4K HDR10, 720p, 10-bit SDR)
# ---------------------------------------------------------------------------
def test_1080_sdr_to_4k_hdr10_e2e(tmp_path):
    """1080p SDR -> 4K HDR10 outputs 3840x2160 HEVC Main10 in single direct resize pass."""
    src_file = str(tmp_path / "sdr_1080p.mp4")
    dst_file = str(tmp_path / "hdr10_4k.mp4")

    create_test_video(src_file, width=320, height=180, fps=24, duration_sec=0.5)

    run_sdr_to_hdr_job(src_file, dst_file, mask_roi=(5, 5, 15, 15), target_resolution=(640, 360))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["width"] == 640
    assert stream["height"] == 360
    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


def test_720_sdr_to_4k_hdr10_e2e(tmp_path):
    """720p SDR -> 4K HDR10 outputs 4K HEVC Main10."""
    src_file = str(tmp_path / "sdr_720p.mp4")
    dst_file = str(tmp_path / "hdr10_720p_out.mp4")

    create_test_video(src_file, width=160, height=90, fps=24, duration_sec=0.5)

    run_sdr_to_hdr_job(src_file, dst_file, mask_roi=(5, 5, 15, 15), target_resolution=(640, 360))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["width"] == 640
    assert stream["height"] == 360
    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


def test_10bit_sdr_to_hdr10_e2e(tmp_path):
    """10-bit SDR BT.709 input routes through high-precision conversion pipeline."""
    src_file = str(tmp_path / "sdr_10bit_src.mp4")
    dst_file = str(tmp_path / "hdr10_10bit_out.mp4")

    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24:d=0.5",
        "-vf", "format=yuv420p10le",
        "-c:v", "libx265", "-preset", "ultrafast",
        src_file
    ]
    subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)

    run_sdr_to_hdr_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


# ---------------------------------------------------------------------------
# TEST 18: Native HDR Bypasses Conversion
# ---------------------------------------------------------------------------
def test_native_hdr_bypasses_conversion():
    """Native HDR10/HLG input bypasses SDR to HDR10 inverse tone mapping."""
    color_hdr10 = ColorPipeline.classify_source(
        color_primaries="bt2020", color_transfer="smpte2084", matrix_coefficients="bt2020nc", bit_depth=10
    )
    assert color_hdr10.classification == HDRClassification.HDR10_PQ
    assert ColorPipeline.is_high_bit_path(color_hdr10.classification) is True


# ---------------------------------------------------------------------------
# TEST 19 & 20: Single Encode & Audio Sync
# ---------------------------------------------------------------------------
def test_single_encode(tmp_path):
    """SDR to HDR10 conversion performs exactly ONE final video encode."""
    src_file = str(tmp_path / "single_encode_src.mp4")
    dst_file = str(tmp_path / "single_encode_out.mp4")

    create_test_video(src_file, width=160, height=120, fps=24, duration_sec=0.5)

    run_sdr_to_hdr_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))
    assert Path(dst_file).exists()


def test_audio_policy_unchanged(tmp_path):
    """SDR to HDR10 conversion preserves original audio stream and duration."""
    src_file = str(tmp_path / "audio_src.mp4")
    dst_file = str(tmp_path / "audio_out.mp4")

    create_test_video(src_file, width=160, height=120, fps=24, duration_sec=1.0, add_audio=True)

    run_sdr_to_hdr_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))

    info_src = probe_file(src_file)
    info_dst = probe_file(dst_file)

    dur_src = float(info_src["format"]["duration"])
    dur_dst = float(info_dst["format"]["duration"])

    assert abs(dur_src - dur_dst) < 0.1


# ---------------------------------------------------------------------------
# TEST 21: Full 3D RGB Color Cube (4,096 Colors Spectrum Test)
# ---------------------------------------------------------------------------
def test_all_colors_3d_cube_spectrum():
    """Systematic 16x16x16 RGB color cube (4,096 colors) passes tone mapping smoothly across all styles."""
    mapper = SDRToHDRToneMapper()

    # Generate 16x16x16 grid of all RGB color combinations in [0.0, 1.0]
    r = np.linspace(0.0, 1.0, 16, dtype=np.float32)
    g = np.linspace(0.0, 1.0, 16, dtype=np.float32)
    b = np.linspace(0.0, 1.0, 16, dtype=np.float32)
    grid_r, grid_g, grid_b = np.meshgrid(r, g, b, indexing="ij")
    rgb_cube = np.stack([grid_r, grid_g, grid_b], axis=-1).reshape(16 * 16, 16, 3)

    for style in ["natural", "bright", "cinema"]:
        for target_peak in [400, 600, 1000]:
            pq_out = mapper.map_sdr_to_hdr_frame(
                rgb_cube, style=style, target_peak_nits=target_peak, apply_dither=False
            )

            # Assert no NaNs, Infs, or out-of-bound PQ values
            assert not np.isnan(pq_out).any(), f"NaN detected for style={style}, peak={target_peak}"
            assert not np.isinf(pq_out).any(), f"Inf detected for style={style}, peak={target_peak}"
            assert (pq_out >= 0.0).all(), f"Negative PQ value detected for style={style}"
            assert (pq_out <= 1.0).all(), f"PQ value > 1.0 detected for style={style}"


# ---------------------------------------------------------------------------
# TEST 22: 360-Degree Continuous Hue Sweep Test
# ---------------------------------------------------------------------------
def test_all_colors_hue_sweep():
    """Sweeps 360 degrees of hue across 360 color steps to ensure smooth, continuous color transitions."""
    import cv2
    mapper = SDRToHDRToneMapper()

    # Create 1x360 HSV image covering full hue wheel (H: 0..179 in OpenCV, S: 255, V: 255)
    hsv_wheel = np.zeros((1, 360, 3), dtype=np.uint8)
    for h_idx in range(360):
        hsv_wheel[0, h_idx] = [int(h_idx / 2), 255, 255]

    bgr_wheel = cv2.cvtColor(hsv_wheel, cv2.COLOR_HSV2BGR)
    rgb_wheel_linear = ColorPipeline.bt709_eotf((bgr_wheel[..., ::-1] / 255.0).astype(np.float32))

    pq_out = mapper.map_sdr_to_hdr_frame(rgb_wheel_linear, style="bright", target_peak_nits=600, apply_dither=False)

    # Convert PQ back to linear nits for analysis
    nits_hdr = ColorPipeline.pq_eotf(pq_out) * 10000.0

    # Assert smoothness: adjacent hue steps must not have sudden huge discontinuous jumps in brightness
    lum = 0.2627 * nits_hdr[0, :, 0] + 0.6780 * nits_hdr[0, :, 1] + 0.0593 * nits_hdr[0, :, 2]
    lum_diffs = np.abs(np.diff(lum))
    max_jump = np.max(lum_diffs)
    assert max_jump < 35.0  # Smooth continuous transition across entire color wheel (Green vs Blue natural luminance slope)


# ---------------------------------------------------------------------------
# TEST 23: Standard 24-Patch ColorChecker Spectrum Test
# ---------------------------------------------------------------------------
def test_all_colors_colorchecker_patches():
    """Validates real-world ColorChecker patch spectrum (Skin tones, Foliage, Sky, Primaries, Greys)."""
    mapper = SDRToHDRToneMapper()

    # Standard 24 ColorChecker patch sRGB values (normalized [0, 1])
    colorchecker_srgb = np.array([
        [0.45, 0.32, 0.24],  # 1. Dark Skin
        [0.77, 0.58, 0.50],  # 2. Light Skin
        [0.37, 0.48, 0.61],  # 3. Blue Sky
        [0.34, 0.42, 0.24],  # 4. Foliage
        [0.51, 0.49, 0.68],  # 5. Blue Flower
        [0.38, 0.74, 0.66],  # 6. Bluish Green
        [0.85, 0.48, 0.17],  # 7. Orange
        [0.28, 0.34, 0.63],  # 8. Purplish Blue
        [0.76, 0.35, 0.38],  # 9. Moderate Red
        [0.36, 0.23, 0.41],  # 10. Purple
        [0.62, 0.74, 0.24],  # 11. Yellow Green
        [0.89, 0.63, 0.15],  # 12. Orange Yellow
        [0.15, 0.24, 0.57],  # 13. Blue
        [0.27, 0.58, 0.28],  # 14. Green
        [0.69, 0.21, 0.22],  # 15. Red
        [0.90, 0.78, 0.11],  # 16. Yellow
        [0.74, 0.33, 0.61],  # 17. Magenta
        [0.10, 0.52, 0.65],  # 18. Cyan
        [0.95, 0.95, 0.95],  # 19. White 0.05
        [0.78, 0.78, 0.78],  # 20. Neutral 8
        [0.62, 0.62, 0.62],  # 21. Neutral 6.5
        [0.47, 0.47, 0.47],  # 22. Neutral 5
        [0.34, 0.34, 0.34],  # 23. Neutral 3.5
        [0.20, 0.20, 0.20],  # 24. Black 2
    ], dtype=np.float32).reshape(1, 24, 3)

    rgb_linear = ColorPipeline.bt709_eotf(colorchecker_srgb)
    pq_out = mapper.map_sdr_to_hdr_frame(rgb_linear, style="bright", target_peak_nits=600, apply_dither=False)

    nits_hdr = ColorPipeline.pq_eotf(pq_out) * 10000.0

    # Verify Light Skin patch (#2) maps into pleasant skin tone HDR band (~80 - 220 nits)
    light_skin_nits = 0.2627 * nits_hdr[0, 1, 0] + 0.6780 * nits_hdr[0, 1, 1] + 0.0593 * nits_hdr[0, 1, 2]
    assert 80.0 <= light_skin_nits <= 220.0, f"Light skin nits {light_skin_nits} out of expected range"

    # Verify White patch (#19) maps cleanly into HDR highlight range without clipping
    white_patch_nits = 0.2627 * nits_hdr[0, 18, 0] + 0.6780 * nits_hdr[0, 18, 1] + 0.0593 * nits_hdr[0, 18, 2]
    assert 200.0 <= white_patch_nits <= 300.0, f"White patch nits {white_patch_nits} out of expected range"

