"""
MIDYIM GEMINI WATERMARK REMOVER - Test Suite for Audio Policy Split & Hardened HDR Safety
"""

import asyncio
import os
import subprocess
from pathlib import Path
import pytest

from backend.config import FFMPEG_PATH
from backend.models.job_models import (
    AudioExecutionStatus,
    ColorMetadata,
    HDRStatusInfo,
    MaskGeometry,
    ProcessingSettings,
    RectSelection,
    VideoMetadata,
)
from backend.services.audio_policy import AudioExportPolicy
from backend.services.color_pipeline import ColorPipeline, HDRClassification
from backend.services.hdr_guard import HDRGuard
from backend.services.job_manager import JobManager
from backend.services.quality_presets import QualityPresetEngine
from backend.services.video_service import VideoService


@pytest.fixture(autouse=True)
def enable_native_hdr_flag():
    """Temporarily enables feature flag for native HDR policy testing."""
    import backend.services.color_pipeline as cp
    original = cp.NATIVE_HDR_PIPELINE_ENABLED
    cp.NATIVE_HDR_PIPELINE_ENABLED = True
    yield
    cp.NATIVE_HDR_PIPELINE_ENABLED = original


# ==============================================================================
# 1. AUDIO POLICY SPLIT TESTS (Container Capability vs Playback Policy)
# ==============================================================================

def test_audio_aac_mp4_max_compatibility():
    """AAC + MP4 + Maximum Compatibility -> Direct Stream Copy."""
    res = AudioExportPolicy.resolve_detailed(
        input_audio_codec="aac",
        output_container="mp4",
        playback_target="maximum_compatibility",
    )
    assert res.container_copy_supported is True
    assert res.playback_copy_recommended is True
    assert res.action == "COPIED"
    assert res.output_codec == "aac"
    assert res.ffmpeg_args == ["-c:a", "copy"]


def test_audio_ac3_mp4_max_compatibility():
    """AC3 + MP4 + Maximum Compatibility -> Transcode to AAC (broad compatibility)."""
    res = AudioExportPolicy.resolve_detailed(
        input_audio_codec="ac3",
        output_container="mp4",
        playback_target="maximum_compatibility",
    )
    assert res.container_copy_supported is True
    assert res.playback_copy_recommended is False
    assert res.action == "TRANSCODED"
    assert res.output_codec == "aac"
    assert "AAC preferred for maximum compatibility" in res.reason


def test_audio_ac3_modern_tv():
    """AC3 + MP4 + Modern 4K TV -> Direct Stream Copy (Dolby passthrough)."""
    res = AudioExportPolicy.resolve_detailed(
        input_audio_codec="ac3",
        output_container="mp4",
        playback_target="modern_4k_tv",
    )
    assert res.container_copy_supported is True
    assert res.playback_copy_recommended is True
    assert res.action == "COPIED"
    assert res.output_codec == "ac3"
    assert res.ffmpeg_args == ["-c:a", "copy"]


def test_audio_opus_mp4():
    """Opus + MP4 -> Appropriate fallback (transcode to AAC)."""
    res = AudioExportPolicy.resolve_detailed(
        input_audio_codec="opus",
        output_container="mp4",
        playback_target="maximum_compatibility",
    )
    assert res.container_copy_supported is False
    assert res.playback_copy_recommended is False
    assert res.action == "TRANSCODED"
    assert res.output_codec == "aac"


def test_audio_no_audio():
    """No audio -> NO_AUDIO."""
    res = AudioExportPolicy.resolve_detailed(
        input_audio_codec=None,
        output_container="mp4",
    )
    assert res.action == "NO_AUDIO"
    assert res.output_codec is None
    assert res.ffmpeg_args == []


# ==============================================================================
# 2. HARDENED HDR SAFETY TESTS
# ==============================================================================

def test_hdr_pq_native_supported():
    """HDR PQ (SMPTE ST 2084) is classified as HDR10_PQ and supported via native HDR pipeline."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le",
    )
    assert status.classification == HDRClassification.HDR10_PQ
    assert status.is_hdr is True
    assert status.safe_for_current_pipeline is True
    assert status.hdr_type == "PQ"
    assert HDRGuard.is_hard_blocked(status) is False


def test_hdr_hlg_native_supported():
    """HDR HLG (ARIB STD-B67) is classified as HDR_HLG and supported via native HDR pipeline."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt2020",
        color_transfer="arib-std-b67",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le",
    )
    assert status.classification == HDRClassification.HDR_HLG
    assert status.is_hdr is True
    assert status.safe_for_current_pipeline is True
    assert status.hdr_type == "HLG"
    assert HDRGuard.is_hard_blocked(status) is False


def test_dolby_vision_blocked():
    """Dolby Vision streams are classified as DOLBY_VISION_UNSUPPORTED and hard-blocked."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        bit_depth=10,
        pixel_format="yuv420p10le",
        side_data_list=[{"side_data_type": "DOVI configuration record"}],
    )
    assert status.classification == HDRClassification.DOLBY_VISION_UNSUPPORTED
    assert status.is_hdr is True
    assert status.safe_for_current_pipeline is False
    assert status.hdr_type == "Dolby Vision"
    assert HDRGuard.is_hard_blocked(status) is True


def test_sdr_10bit_bt709_classified_separately():
    """10-bit BT.709 SDR must be classified as SDR_HIGH_BIT_DEPTH and allowed with warning."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt709",
        color_transfer="bt709",
        matrix_coefficients="bt709",
        bit_depth=10,
        pixel_format="yuv420p10le",
    )
    assert status.classification == HDRClassification.SDR_HIGH_BIT_DEPTH
    assert status.is_hdr is False
    assert status.safe_for_current_pipeline is True
    assert HDRGuard.is_hard_blocked(status) is False
    assert status.warning_message is not None
    assert "16-bit precision" in status.warning_message or "10-bit SDR" in status.warning_message


def test_sdr_8bit_normal_processing():
    """Standard 8-bit BT.709 SDR must be classified as SDR_8BIT and allowed."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt709",
        color_transfer="bt709",
        matrix_coefficients="bt709",
        bit_depth=8,
        pixel_format="yuv420p",
    )
    assert status.classification == HDRClassification.SDR_8BIT
    assert status.is_hdr is False
    assert status.safe_for_current_pipeline is True
    assert HDRGuard.is_hard_blocked(status) is False
    assert status.warning_message is None


def test_future_color_pipeline_placeholder():
    """ColorPipeline placeholder methods raise NotImplementedError."""
    with pytest.raises(NotImplementedError) as exc1:
        ColorPipeline.convert_hdr_to_sdr("in.mp4", "out.mp4", "HDR_PQ")
    assert "NOT implemented" in str(exc1.value) or "not implemented" in str(exc1.value).lower()

    with pytest.raises(NotImplementedError) as exc2:
        ColorPipeline.process_hdr_native("in.mp4", "out.mp4", "HDR_PQ")
    assert "NOT implemented" in str(exc2.value) or "not implemented" in str(exc2.value).lower()


# ==============================================================================
# 3. END-TO-END SYNTHETIC MEDIA TESTS
# ==============================================================================

@pytest.fixture(scope="module")
def synthetic_aac_video(tmp_path_factory):
    """Creates a synthetic video with AAC audio."""
    d = tmp_path_factory.mktemp("audio_test")
    p = d / "synth_aac.mp4"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=1000:duration=1:sample_rate=48000",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


@pytest.fixture(scope="module")
def synthetic_hdr10_video(tmp_path_factory):
    """Creates a synthetic HDR10 (PQ/BT.2020 10-bit) video."""
    d = tmp_path_factory.mktemp("hdr_test")
    p = d / "synth_hdr10.mp4"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p10le",
        "-bsf:v", "h264_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9",
        "-an",
        str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


def test_dovi_unconditional_hard_block():
    """JobManager.start_job MUST raise ValueError for Dolby Vision video unconditionally."""
    meta = VideoMetadata(
        video_id="dovi_test",
        filename="dovi.mp4",
        file_path="/tmp/dovi.mp4",
        width=1920,
        height=1080,
        fps=24.0,
        duration=1.0,
        total_frames=24,
        codec="h264",
        hdr_status=HDRStatusInfo(
            is_hdr=True,
            classification=HDRClassification.DOLBY_VISION_UNSUPPORTED,
            hdr_type="Dolby Vision",
            bit_depth=10,
            safe_for_current_pipeline=False,
            warning_message="Dolby Vision HDR detected. Dynamic metadata cannot be preserved.",
        )
    )

    mgr = JobManager()
    settings = ProcessingSettings(
        quality_mode="FAST",
        object_type="STATIC",
        ai_provider="reverse_alpha",
        is_gemini_watermark=True,
    )
    mask = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=40, height=40))

    with pytest.raises(ValueError) as excinfo:
        mgr.start_job(meta, mask, settings)
    assert "HDR_PROCESSING_UNSUPPORTED" in str(excinfo.value)
