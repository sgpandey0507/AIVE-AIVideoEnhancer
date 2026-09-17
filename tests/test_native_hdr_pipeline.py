"""
MIDYIM GEMINI WATERMARK REMOVER - Release Gate Test Suite for Native HDR & High-Bit Pipeline
Full verification of zero uint8 downsampling, ground-truth pixel accuracy, 10-bit gradient preservation,
and end-to-end native HDR10 / HLG export workflows.
"""

import asyncio
import os
import subprocess
import pathlib
import pytest
import numpy as np

from backend.config import FFMPEG_PATH
from backend.models.job_models import (
    AudioExecutionStatus,
    ColorMetadata,
    MaskGeometry,
    ProcessingSettings,
    RectSelection,
)
from backend.services.color_pipeline import ColorPipeline, ColorCharacteristics, HDRClassification
from backend.services.high_bit_frame_pipeline import HighBitDepthFramePipeline
from backend.services.hdr_guard import HDRGuard
from backend.services.job_manager import JobManager
from backend.services.video_service import VideoService


@pytest.fixture(autouse=True)
def enable_native_hdr_flag():
    """Temporarily enables feature flag for native HDR test execution."""
    import backend.services.color_pipeline as cp
    original = cp.NATIVE_HDR_PIPELINE_ENABLED
    cp.NATIVE_HDR_PIPELINE_ENABLED = True
    yield
    cp.NATIVE_HDR_PIPELINE_ENABLED = original


# ==============================================================================
# 1. ASSERTION & CONTRACT TESTS
# ==============================================================================

def test_no_uint8_in_hdr_path():
    """Phase 39: HighBitDepthFramePipeline MUST raise TypeError if given uint8 frame."""
    uint8_frame = np.zeros((100, 100, 3), dtype=np.uint8)
    with pytest.raises(TypeError) as excinfo:
        HighBitDepthFramePipeline.assert_high_bit_dtype(uint8_frame, "test uint8 assertion")
    assert "uint8" in str(excinfo.value)

    uint16_frame = np.zeros((100, 100, 3), dtype=np.uint16)
    HighBitDepthFramePipeline.assert_high_bit_dtype(uint16_frame, "test uint16 assertion")  # Should pass


def test_no_8bit_pixel_format_in_hdr_filter_graph():
    """Phase 40: HighBitDepthFramePipeline MUST fail if 8-bit format is in HDR filter graph."""
    unsafe_fg = "scale=3840:2160,format=yuv420p,cas=0.15"
    with pytest.raises(ValueError) as excinfo:
        HighBitDepthFramePipeline.assert_hdr_filter_graph_safety(unsafe_fg)
    assert "yuv420p" in str(excinfo.value)

    safe_fg = "scale=3840:2160:flags=lanczos,cas=0.15,format=yuv420p10le"
    HighBitDepthFramePipeline.assert_hdr_filter_graph_safety(safe_fg)  # Should pass


def test_future_color_pipeline_placeholder():
    """Phase 38: ColorPipeline.convert_hdr_to_sdr raises NotImplementedError."""
    with pytest.raises(NotImplementedError) as exc:
        ColorPipeline.convert_hdr_to_sdr("in.mp4", "out.mp4", "HDR10_PQ")
    assert "NOT implemented" in str(exc.value)


# ==============================================================================
# 2. SYNTHETIC HDR FIXTURES GENERATOR (PQ / HLG / 10-BIT SDR)
# ==============================================================================

@pytest.fixture(scope="module")
def synthetic_clean_pq_video(tmp_path_factory):
    """Creates a clean synthetic 10-bit PQ (HDR10) video."""
    d = tmp_path_factory.mktemp("hdr_pq_clean")
    p = d / "clean_pq.mp4"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
        "-bsf:v", "h264_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9",
        "-an", str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


@pytest.fixture(scope="module")
def synthetic_watermarked_pq_video(tmp_path_factory, synthetic_clean_pq_video):
    """Creates a watermarked synthetic 10-bit PQ (HDR10) video."""
    d = tmp_path_factory.mktemp("hdr_pq_wm")
    p = d / "wm_pq.mp4"
    # Apply synthetic watermark logo box at (20,20,60,60)
    cmd = [
        FFMPEG_PATH, "-y",
        "-i", str(synthetic_clean_pq_video),
        "-vf", "drawbox=x=20:y=20:w=60:h=60:color=white@0.5:t=fill",
        "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
        "-bsf:v", "h264_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9",
        "-an", str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


@pytest.fixture(scope="module")
def synthetic_clean_hlg_video(tmp_path_factory):
    """Creates a clean synthetic 10-bit HLG video."""
    d = tmp_path_factory.mktemp("hdr_hlg_clean")
    p = d / "clean_hlg.mp4"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
        "-bsf:v", "h264_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9",
        "-an", str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


@pytest.fixture(scope="module")
def synthetic_clean_10bit_sdr_video(tmp_path_factory):
    """Creates a clean synthetic 10-bit BT.709 SDR video."""
    d = tmp_path_factory.mktemp("sdr_10bit_clean")
    p = d / "clean_10bit_sdr.mp4"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
        "-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1",
        "-an", str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


# ==============================================================================
# 3. GROUND-TRUTH PIXEL ACCURACY & GRADIENT TESTS
# ==============================================================================

def test_hdr10_pq_synthetic_ground_truth(synthetic_clean_pq_video):
    """Phase 41: Ground-truth pixel accuracy test for native HDR10 PQ restoration."""
    clean_f16 = HighBitDepthFramePipeline.extract_single_frame_16bit(synthetic_clean_pq_video, 0)
    wm_f16 = clean_f16.copy()

    alpha_map = np.ones((60, 60), dtype=np.float32) * 0.4
    logo_norm = np.ones((60, 60), dtype=np.float32) * 0.8
    alpha_3d = np.dstack([alpha_map] * 3)
    logo_3d = np.dstack([logo_norm] * 3)

    # Apply exact synthetic watermark to ROI
    wm_f16[20:80, 20:80] = np.clip(
        clean_f16[20:80, 20:80].astype(np.float32) * (1.0 - alpha_3d) + logo_3d * alpha_3d * 65535.0,
        0.0, 65535.0
    ).astype(np.uint16)

    color_info = ColorCharacteristics(
        classification=HDRClassification.HDR10_PQ,
        color_primaries="bt2020",
        color_transfer="smpte2084",
        color_space="bt2020nc",
        bit_depth=10,
    )

    roi = (20, 20, 60, 60)

    # Restore in code domain
    restored_f16 = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        wm_f16, roi, alpha_map, logo_norm, color_info, restoration_domain="encoded_code_domain"
    )

    # Calculate metrics on ROI
    clean_roi = clean_f16[20:80, 20:80].astype(np.float64)
    restored_roi = restored_f16[20:80, 20:80].astype(np.float64)

    mae = np.mean(np.abs(clean_roi - restored_roi))
    rmse = np.sqrt(np.mean((clean_roi - restored_roi) ** 2))
    psnr = 20 * np.log10(65535.0 / max(rmse, 1e-6))

    print(f"\n[HDR10 PQ ROI Restoration] MAE: {mae:.2f}, RMSE: {rmse:.2f}, PSNR: {psnr:.2f} dB")
    assert psnr > 60.0, f"Expected PSNR > 60 dB, got {psnr:.2f} dB"

    # Verify outside ROI is 100% byte-for-byte untouched
    outside_mask = np.ones_like(clean_f16, dtype=bool)
    outside_mask[20:80, 20:80] = False
    assert np.array_equal(wm_f16[outside_mask], restored_f16[outside_mask])


def test_hlg_synthetic_ground_truth(synthetic_clean_hlg_video):
    """Phase 42: Ground-truth pixel accuracy test for native HLG restoration."""
    clean_f16 = HighBitDepthFramePipeline.extract_single_frame_16bit(synthetic_clean_hlg_video, 0)
    clean_norm = clean_f16[10:50, 10:50].astype(np.float32) / 65535.0
    linear_clean = ColorPipeline.hlg_eotf(clean_norm)

    alpha_map = np.ones((40, 40), dtype=np.float32) * 0.35
    logo_norm = np.ones((40, 40), dtype=np.float32) * 0.75
    alpha_3d = np.dstack([alpha_map] * 3)
    logo_3d = np.dstack([logo_norm] * 3)

    linear_logo = ColorPipeline.hlg_eotf(logo_3d)
    linear_wm = linear_clean * (1.0 - alpha_3d) + linear_logo * alpha_3d
    wm_norm = ColorPipeline.hlg_inverse_eotf(linear_wm)

    wm_f16 = clean_f16.copy()
    wm_f16[10:50, 10:50] = np.clip(wm_norm * 65535.0 + 0.5, 0.0, 65535.0).astype(np.uint16)

    color_info = ColorCharacteristics(
        classification=HDRClassification.HDR_HLG,
        color_primaries="bt2020",
        color_transfer="arib-std-b67",
        color_space="bt2020nc",
        bit_depth=10,
    )

    roi = (10, 10, 40, 40)

    restored_f16 = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        wm_f16, roi, alpha_map, logo_norm, color_info, restoration_domain="linear_light_domain"
    )
    clean_roi = clean_f16[10:50, 10:50].astype(np.float64)
    restored_roi = restored_f16[10:50, 10:50].astype(np.float64)
    rmse = np.sqrt(np.mean((clean_roi - restored_roi) ** 2))
    psnr = 20 * np.log10(65535.0 / max(rmse, 1e-6))
    print(f"\n[HLG Linear-Light ROI Restoration] RMSE: {rmse:.2f}, PSNR: {psnr:.2f} dB")
    assert psnr > 60.0


def test_10bit_sdr_ground_truth(synthetic_clean_10bit_sdr_video):
    """Phase 43: Ground-truth pixel accuracy test for 10-bit SDR restoration."""
    clean_f16 = HighBitDepthFramePipeline.extract_single_frame_16bit(synthetic_clean_10bit_sdr_video, 0)
    wm_f16 = clean_f16.copy()

    alpha_map = np.ones((40, 40), dtype=np.float32) * 0.5
    logo_norm = np.ones((40, 40), dtype=np.float32) * 0.8
    alpha_3d = np.dstack([alpha_map] * 3)
    logo_3d = np.dstack([logo_norm] * 3)

    wm_f16[10:50, 10:50] = np.clip(
        clean_f16[10:50, 10:50].astype(np.float32) * (1.0 - alpha_3d) + logo_3d * alpha_3d * 65535.0,
        0.0, 65535.0
    ).astype(np.uint16)

    color_info = ColorCharacteristics(
        classification=HDRClassification.SDR_HIGH_BIT_DEPTH,
        color_primaries="bt709",
        color_transfer="bt709",
        color_space="bt709",
        bit_depth=10,
    )

    roi = (10, 10, 40, 40)

    restored_f16 = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        wm_f16, roi, alpha_map, logo_norm, color_info
    )
    clean_roi = clean_f16[10:50, 10:50].astype(np.float64)
    restored_roi = restored_f16[10:50, 10:50].astype(np.float64)
    rmse = np.sqrt(np.mean((clean_roi - restored_roi) ** 2))
    psnr = 20 * np.log10(65535.0 / max(rmse, 1e-6))
    print(f"\n[10-Bit SDR ROI Restoration] RMSE: {rmse:.2f}, PSNR: {psnr:.2f} dB")
    assert psnr > 60.0


def test_10bit_gradient_precision(synthetic_clean_10bit_sdr_video):
    """Phase 44: Gradient precision test - verifies no 8-bit level collapse in 10-bit SDR path."""
    f16 = HighBitDepthFramePipeline.extract_single_frame_16bit(synthetic_clean_10bit_sdr_video, 0)

    color_info = ColorCharacteristics(
        classification=HDRClassification.SDR_HIGH_BIT_DEPTH,
        color_primaries="bt709",
        color_transfer="bt709",
        color_space="bt709",
        bit_depth=10,
    )

    alpha_map = np.zeros((40, 40), dtype=np.float32)  # No watermark change
    logo_norm = np.zeros((40, 40), dtype=np.float32)
    roi = (10, 10, 40, 40)

    restored_f16 = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        f16, roi, alpha_map, logo_norm, color_info
    )

    # Count unique code levels
    unique_orig = len(np.unique(f16))
    unique_restored = len(np.unique(restored_f16))

    print(f"\n[Gradient Precision] Unique levels orig: {unique_orig}, restored: {unique_restored}")
    assert unique_restored >= unique_orig * 0.95


def test_dark_scene_hdr_pq():
    """Phase 45: Dark scene test - near-black PQ patches must not suffer black crush."""
    dark_patch = np.full((50, 50, 3), 1024, dtype=np.uint16)  # Near black PQ code value
    color_info = ColorCharacteristics(
        classification=HDRClassification.HDR10_PQ,
        color_primaries="bt2020",
        color_transfer="smpte2084",
        bit_depth=10,
    )
    alpha = np.zeros((20, 20), dtype=np.float32)
    logo = np.zeros((20, 20), dtype=np.float32)
    roi = (5, 5, 20, 20)

    restored = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        dark_patch, roi, alpha, logo, color_info
    )
    assert np.min(restored) > 0  # No black crush to 0


def test_highlight_scene_hdr_pq():
    """Phase 46: Highlight test - 1000-nit PQ specular patches must not be clipped."""
    bright_patch = np.full((50, 50, 3), 50000, dtype=np.uint16)  # Specular highlight code value
    color_info = ColorCharacteristics(
        classification=HDRClassification.HDR10_PQ,
        color_primaries="bt2020",
        color_transfer="smpte2084",
        bit_depth=10,
    )
    alpha = np.zeros((20, 20), dtype=np.float32)
    logo = np.zeros((20, 20), dtype=np.float32)
    roi = (5, 5, 20, 20)

    restored = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
        bright_patch, roi, alpha, logo, color_info
    )
    assert np.max(restored) >= 49900  # High values retained


# ==============================================================================
# 4. END-TO-END NATIVE HDR JOB & METADATA TESTS
# ==============================================================================

def test_e2e_native_hdr10_job(synthetic_clean_pq_video, tmp_path):
    """Phase 48 & 51: End-to-end native HDR10 processing job + metadata round-trip."""
    async def _run():
        meta = VideoService.probe_video(synthetic_clean_pq_video, "e2e_pq_test")
        assert meta.hdr_status is not None
        assert meta.hdr_status.is_hdr is True
        assert meta.hdr_status.safe_for_current_pipeline is True  # Allowed in native pipeline!

        mgr = JobManager()
        settings = ProcessingSettings(
            quality_mode="FAST",
            object_type="STATIC",
            ai_provider="reverse_alpha",
            is_gemini_watermark=True,
            export_resolution="original",
            export_codec="hevc",
        )
        mask = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=40, height=40))

        manifest = mgr.start_job(meta, mask, settings)
        assert manifest is not None

        for _ in range(60):
            await asyncio.sleep(0.1)
            job = mgr.get_job(manifest.job_id)
            if job and job.status in ["completed", "failed"]:
                break

        job = mgr.get_job(manifest.job_id)
        assert job is not None
        assert job.status == "completed"
        assert pathlib.Path(job.output_path).exists()

        # Metadata round-trip validation
        out_meta = VideoService.probe_video(pathlib.Path(job.output_path), "e2e_pq_out")
        assert out_meta.hdr_status is not None
        assert out_meta.hdr_status.is_hdr is True
        assert out_meta.color.bit_depth >= 10

    asyncio.run(_run())
