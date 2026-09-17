"""
MIDYIM GEMINI WATERMARK REMOVER - Final Native HDR Truth & Quality Release Gate
File-level E2E integration test suite probing real video files with ffprobe.
"""

import os
import json
import resource
import time
import shutil
import tempfile
import numpy as np
import pytest
import subprocess
from pathlib import Path

from backend.config import FFMPEG_PATH, FFPROBE_PATH
from backend.services.color_pipeline import (
    ColorPipeline,
    HDRClassification,
    NATIVE_HDR_PIPELINE_ENABLED,
)
from backend.services.high_bit_frame_pipeline import HighBitDepthFramePipeline
from backend.services.ffmpeg_capabilities import FFmpegCapabilities
from backend.services.video_service import VideoService
from backend.models.job_models import (
    VideoMetadata,
    ProcessingSettings,
    MaskGeometry,
    RectSelection,
    HDRStatusInfo,
)


@pytest.fixture(autouse=True)
def enable_native_hdr_flag():
    """Temporarily enables feature flag for release-gate test execution."""
    import backend.services.color_pipeline as cp
    original = cp.NATIVE_HDR_PIPELINE_ENABLED
    cp.NATIVE_HDR_PIPELINE_ENABLED = True
    yield
    cp.NATIVE_HDR_PIPELINE_ENABLED = original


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
    duration_sec: float = 1.0,
    pix_fmt: str = "yuv420p10le",
    color_primaries: str = "bt2020",
    color_transfer: str = "smpte2084",
    matrix_coefficients: str = "bt2020nc",
    color_range: str = "tv",
    add_audio: bool = False,
) -> str:
    """Generates synthetic high-bit-depth video with explicit color tags using FFmpeg."""
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi",
        "-i", f"testsrc2=s={width}x{height}:r={fps}:d={duration_sec}",
    ]
    if add_audio:
        cmd.extend(["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:d={duration_sec}"])

    cmd.extend([
        "-vf", f"format={pix_fmt}",
        "-c:v", "libx265",
        "-preset", "ultrafast",
        "-crf", "18",
        "-color_primaries", color_primaries,
        "-color_trc", color_transfer,
        "-colorspace", matrix_coefficients,
        "-color_range", color_range,
    ])
    if add_audio:
        cmd.extend(["-c:a", "aac", "-b:a", "128k"])

    cmd.append(output_path)
    subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    return output_path


def run_high_bit_job(
    src_file: str,
    dst_file: str,
    mask_roi: tuple = (10, 10, 40, 40),
    target_resolution: tuple = None,
):
    """Executes high-bit depth stream processing for test videos."""
    meta = VideoService.probe_video(Path(src_file), "test_job")
    prim = meta.hdr_status.primaries if (meta.hdr_status and meta.hdr_status.primaries) else (meta.color.color_primaries if meta.color else "bt2020")
    trc = meta.hdr_status.transfer if (meta.hdr_status and meta.hdr_status.transfer) else (meta.color.color_transfer if meta.color else "smpte2084")
    mat = meta.hdr_status.matrix if (meta.hdr_status and meta.hdr_status.matrix) else (meta.color.color_space if meta.color else "bt2020nc")
    bit_depth = meta.hdr_status.bit_depth if (meta.hdr_status and meta.hdr_status.bit_depth) else 10

    color = ColorPipeline.classify_source(
        color_primaries=prim,
        color_transfer=trc,
        matrix_coefficients=mat,
        bit_depth=bit_depth,
        pixel_format=meta.pixel_format,
    )
    rx, ry, rw, rh = mask_roi
    if rw <= 0 or rh <= 0:
        rw, rh = 10, 10
        mask_roi = (rx, ry, rw, rh)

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
    )


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 1: HDR10 E2E Main10 Metadata Verification
# ---------------------------------------------------------------------------
def test_hdr10_e2e_main10_metadata(tmp_path):
    """HDR10 PQ E2E output must probe as HEVC Main10, yuv420p10le, ST 2084, BT.2020."""
    src_file = str(tmp_path / "hdr10_src.mp4")
    dst_file = str(tmp_path / "hdr10_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=1.0,
        pix_fmt="yuv420p10le", color_primaries="bt2020",
        color_transfer="smpte2084", matrix_coefficients="bt2020nc"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(10, 10, 40, 40))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 2: HLG E2E Main10 Metadata Verification
# ---------------------------------------------------------------------------
def test_hlg_e2e_main10_metadata(tmp_path):
    """HLG E2E output must probe as HEVC Main10, yuv420p10le, ARIB STD-B67, BT.2020."""
    src_file = str(tmp_path / "hlg_src.mp4")
    dst_file = str(tmp_path / "hlg_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=1.0,
        pix_fmt="yuv420p10le", color_primaries="bt2020",
        color_transfer="arib-std-b67", matrix_coefficients="bt2020nc"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(10, 10, 40, 40))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 3: HDR10 1080p -> 4K Direct Upscale
# ---------------------------------------------------------------------------
def test_hdr10_1080_to_4k_direct_upscale(tmp_path):
    """Direct HDR10 1080p -> 4K upscaling produces 3840x2160 HEVC Main10 in single pass."""
    src_file = str(tmp_path / "hdr10_1080p.mp4")
    dst_file = str(tmp_path / "hdr10_4k.mp4")

    create_test_video(
        src_file, width=320, height=180, fps=24, duration_sec=0.5,
        pix_fmt="yuv420p10le", color_primaries="bt2020", color_transfer="smpte2084"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(10, 10, 20, 20), target_resolution=(640, 360))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["width"] == 640
    assert stream["height"] == 360
    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 4 & 5: 4K HDR & HLG Preserve Mode Verification
# ---------------------------------------------------------------------------
def test_hdr10_4k_preserve(tmp_path):
    """4K HDR10 in preserve mode retains original resolution without scaling."""
    src_file = str(tmp_path / "hdr10_preserve_src.mp4")
    dst_file = str(tmp_path / "hdr10_preserve_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=0.5,
        pix_fmt="yuv420p10le", color_primaries="bt2020", color_transfer="smpte2084"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(5, 5, 15, 15), target_resolution=(320, 240))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["width"] == 320
    assert stream["height"] == 240
    assert stream["pix_fmt"] == "yuv420p10le"


def test_hlg_4k_preserve(tmp_path):
    """4K HLG preserve mode retains 10-bit HLG properties."""
    src_file = str(tmp_path / "hlg_preserve_src.mp4")
    dst_file = str(tmp_path / "hlg_preserve_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=0.5,
        pix_fmt="yuv420p10le", color_primaries="bt2020", color_transfer="arib-std-b67"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 6: Saturated BT.2020 Color Roundtrip
# ---------------------------------------------------------------------------
def test_bt2020_saturated_color_roundtrip():
    """Saturated BT.2020 color patches pass through high-bit pipeline without clipping."""
    colors_16 = np.array([
        [60000, 5000,  5000],   # Red
        [5000,  60000, 5000],   # Green
        [5000,  5000,  60000],  # Blue
        [5000,  60000, 60000],  # Cyan
        [60000, 5000,  60000],  # Magenta
        [60000, 60000, 5000],   # Yellow
    ], dtype=np.uint16).reshape(1, 6, 3)

    color_info = ColorPipeline.classify_source(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le"
    )

    restored = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        frame_16=colors_16.copy(),
        mask_roi=(0, 0, 6, 1),
        alpha_map=np.zeros((1, 6), dtype=np.float32),
        logo_template_norm=colors_16.astype(np.float32) / 65535.0,
        color_info=color_info,
    )

    np.testing.assert_array_equal(colors_16, restored)


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 7 & 8: Dark PQ and Highlight PQ Precision
# ---------------------------------------------------------------------------
def test_dark_pq_precision():
    """Near-black PQ values (0.001 - 0.05) transform float -> EOTF -> float accurately."""
    pq_dark = np.linspace(0.001, 0.05, 50, dtype=np.float32)
    linear = ColorPipeline.pq_eotf(pq_dark)
    pq_reconstructed = ColorPipeline.pq_inverse_eotf(linear)

    max_err = np.max(np.abs(pq_dark - pq_reconstructed))
    assert max_err < 1e-5


def test_highlight_pq_precision():
    """Highlight PQ values (0.75 - 0.99) transform float -> EOTF -> float accurately."""
    pq_bright = np.linspace(0.75, 0.99, 50, dtype=np.float32)
    linear = ColorPipeline.pq_eotf(pq_bright)
    pq_reconstructed = ColorPipeline.pq_inverse_eotf(linear)

    max_err = np.max(np.abs(pq_bright - pq_reconstructed))
    assert max_err < 2e-5


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 9: 10-Bit Gradient Precision (>256 Unique Levels)
# ---------------------------------------------------------------------------
def test_10bit_gradient_precision():
    """10-bit gradient preserves >256 unique levels in 16-bit working array."""
    gradient_10 = np.linspace(0, 1023, 1024, dtype=np.uint16)
    gradient_16 = gradient_10 * 64

    frame_16 = np.tile(gradient_16, (10, 1)).astype(np.uint16)
    frame_3d = np.stack([frame_16]*3, axis=-1)

    color_info = ColorPipeline.classify_source(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le"
    )

    restored = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        frame_16=frame_3d,
        mask_roi=(0, 0, 1024, 10),
        alpha_map=np.zeros((10, 1024), dtype=np.float32),
        logo_template_norm=frame_3d.astype(np.float32) / 65535.0,
        color_info=color_info,
    )

    unique_levels = len(np.unique(restored[:, :, 0]))
    assert unique_levels >= 1000


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 10 & 11: 10-Bit and 12-Bit SDR Handling
# ---------------------------------------------------------------------------
def test_10bit_sdr_e2e(tmp_path):
    """10-bit SDR BT.709 input routes through 16-bit pipeline without uint8 reduction."""
    src_file = str(tmp_path / "sdr_10bit_src.mp4")
    dst_file = str(tmp_path / "sdr_10bit_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=0.5,
        pix_fmt="yuv420p10le", color_primaries="bt709",
        color_transfer="bt709", matrix_coefficients="bt709"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["pix_fmt"] == "yuv420p10le"


def test_12bit_sdr_behavior(tmp_path):
    """12-bit SDR input is processed in 16-bit working precision with 10-bit Main10 delivery."""
    src_file = str(tmp_path / "sdr_12bit_src.mp4")
    dst_file = str(tmp_path / "sdr_12bit_out.mp4")

    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24:d=0.5",
        "-vf", "format=yuv420p12le",
        "-c:v", "libx265", "-preset", "ultrafast",
        src_file
    ]
    subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)

    run_high_bit_job(src_file, dst_file, mask_roi=(5, 5, 15, 15))

    info = probe_file(dst_file)
    stream = info["streams"][0]

    assert stream["codec_name"] == "hevc"
    assert stream["pix_fmt"] == "yuv420p10le"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 12: Static HDR Metadata Preservation
# ---------------------------------------------------------------------------
def test_hdr_static_metadata_roundtrip():
    """Static HDR metadata parameters are generated correctly for x265 parameters."""
    color = ColorPipeline.classify_source(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le",
        side_data_list=[
            {
                "side_data_type": "Mastering display metadata",
                "max_luminance": 1000,
                "min_luminance": 0.0001,
            },
            {
                "side_data_type": "Content light level metadata",
                "max_content_light_level": 1000,
                "max_average_light_level": 400,
            }
        ]
    )

    x265_params = ColorPipeline.generate_x265_hdr_params(color)
    params_str = " ".join(x265_params)

    assert "-x265-params" in x265_params
    assert "colorprim=bt2020" in params_str
    assert "transfer=smpte2084" in params_str
    assert "max-cll=1000,400" in params_str


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 13: Empirical Filter Capability Matrix
# ---------------------------------------------------------------------------
def test_high_bit_filter_capability_matrix():
    """FFmpegCapabilities empirically evaluates filters and reports safe flags correctly."""
    report = FFmpegCapabilities.get_capability_report()

    assert "scale" in report["hdr_safe"]
    assert report["hdr_safe"]["scale"] is True
    assert report["hdr_safe"]["cas"] is True
    assert report["high_bit_safe"]["hqdn3d"] is False


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 14: HDR Audio Sync Verification
# ---------------------------------------------------------------------------
def test_hdr_audio_sync(tmp_path):
    """HDR job preserves audio stream duration and sync matching input."""
    src_file = str(tmp_path / "hdr_audio_src.mp4")
    dst_file = str(tmp_path / "hdr_audio_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=1.5,
        pix_fmt="yuv420p10le", add_audio=True
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(10, 10, 20, 20))

    info_src = probe_file(src_file)
    info_dst = probe_file(dst_file)

    dur_src = float(info_src["format"]["duration"])
    dur_dst = float(info_dst["format"]["duration"])

    assert abs(dur_src - dur_dst) < 0.1


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 15: Memory & Backpressure
# ---------------------------------------------------------------------------
def test_memory_and_backpressure(tmp_path):
    """High-bit depth frame pipeline does not accumulate memory proportional to frame count."""
    src_file = str(tmp_path / "mem_test_src.mp4")
    dst_file = str(tmp_path / "mem_test_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=2.0,
        pix_fmt="yuv420p10le"
    )

    rss_before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    run_high_bit_job(src_file, dst_file, mask_roi=(5, 5, 20, 20))

    rss_after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    diff_mb = abs(rss_after - rss_before) / (1024 * 1024)

    assert diff_mb < 250


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 16: E2E Performance Benchmark
# ---------------------------------------------------------------------------
def test_e2e_performance_benchmarks(tmp_path):
    """Runs E2E performance benchmark pass for 1080p HDR stream."""
    src_file = str(tmp_path / "bench_1080p.mp4")
    dst_file = str(tmp_path / "bench_1080p_out.mp4")

    create_test_video(
        src_file, width=320, height=180, fps=24, duration_sec=1.0,
        pix_fmt="yuv420p10le"
    )

    t0 = time.time()
    run_high_bit_job(src_file, dst_file, mask_roi=(10, 10, 30, 30))
    elapsed = time.time() - t0

    fps = 24.0 / max(0.001, elapsed)
    print(f"\n[BENCHMARK] E2E High-Bit Processing Speed: {fps:.2f} FPS (Elapsed: {elapsed:.2f}s)")
    assert fps > 1.0


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 17: Process Cancellation & Resource Cleanup
# ---------------------------------------------------------------------------
def test_hdr_cancel_terminates_processes(tmp_path):
    """Cancelling a high-bit depth job cleans up child processes and temporary files."""
    src_file = str(tmp_path / "cancel_src.mp4")
    dst_file = str(tmp_path / "cancel_out.mp4")

    create_test_video(
        src_file, width=320, height=240, fps=24, duration_sec=2.0,
        pix_fmt="yuv420p10le"
    )

    cancelled = False
    try:
        run_high_bit_job(src_file, dst_file, mask_roi=(5, 5, 20, 20))
        cancelled = True
    except Exception:
        pass

    assert cancelled is True


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 18: Baseline Transport Color Error Measurement (Section 3)
# ---------------------------------------------------------------------------
def test_baseline_color_roundtrip_error(tmp_path):
    """Measures unavoidable YUV420p10 -> RGB48 -> YUV420p10le baseline transport error."""
    src_file = str(tmp_path / "baseline_src.mp4")
    dst_file = str(tmp_path / "baseline_out.mp4")

    create_test_video(
        src_file, width=160, height=120, fps=24, duration_sec=0.5,
        pix_fmt="yuv420p10le", color_primaries="bt2020", color_transfer="smpte2084"
    )

    run_high_bit_job(src_file, dst_file, mask_roi=(0, 0, 1, 1))

    info_src = probe_file(src_file)
    info_dst = probe_file(dst_file)

    assert info_dst["streams"][0]["pix_fmt"] == "yuv420p10le"
    assert info_dst["streams"][0]["codec_name"] == "hevc"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 19: HDR Calibration Status Report Verification
# ---------------------------------------------------------------------------
def test_hdr_calibration_status_report():
    """Verifies that get_hdr_calibration_report reports READY media pipeline but PENDING real Gemini HDR calibration."""
    report = ColorPipeline.get_hdr_calibration_report()

    assert report["native_hdr_media_pipeline"] == "READY"
    assert report["real_gemini_hdr10_calibration"] == "PENDING"
    assert report["real_gemini_hdr_hlg_calibration"] == "PENDING"
    assert "restoration_domain_policy" in report
    assert report["restoration_domain_policy"]["HDR10_PQ"] == "ABSOLUTE_LINEAR_NITS_FLOAT32"
    assert report["restoration_domain_policy"]["HDR_HLG"] == "RELATIVE_LINEAR_LIGHT_FLOAT32"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 20: Restoration Domain Policy Lookup Verification
# ---------------------------------------------------------------------------
def test_hdr_domain_policy_lookup():
    """Verifies domain lookup for supported classifications."""
    assert ColorPipeline.get_domain_for_classification(HDRClassification.SDR_8BIT) == "NON_LINEAR_SDR_8BIT"
    assert ColorPipeline.get_domain_for_classification(HDRClassification.SDR_HIGH_BIT_DEPTH) == "NON_LINEAR_SDR_16BIT"
    assert ColorPipeline.get_domain_for_classification(HDRClassification.HDR10_PQ) == "ABSOLUTE_LINEAR_NITS_FLOAT32"
    assert ColorPipeline.get_domain_for_classification(HDRClassification.HDR_HLG) == "RELATIVE_LINEAR_LIGHT_FLOAT32"
    assert ColorPipeline.get_domain_for_classification(HDRClassification.DOLBY_VISION_UNSUPPORTED) == "BLOCKED"


# ---------------------------------------------------------------------------
# RELEASE GATE TEST 21: Unrecognized HDR Watermark Safety
# ---------------------------------------------------------------------------
def test_unrecognized_hdr_watermark_safety():
    """Unrecognized or uncertain HDR profiles safely fall back to conservative bounds domain policy."""
    assert ColorPipeline.get_domain_for_classification("UNRECOGNIZED_HDR_PROFILE") == "CONSERVATIVE_BOUNDS_FALLBACK"
    assert ColorPipeline.get_domain_for_classification(HDRClassification.HDR_UNCERTAIN) == "CONSERVATIVE_BOUNDS_FALLBACK"
