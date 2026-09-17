"""
Test suite for Conditional Audio Export Policy and HDR Safety Safeguards.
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
    MaskGeometry,
    ProcessingSettings,
    RectSelection,
)
from backend.services.audio_policy import AudioExportPolicy
from backend.services.hdr_guard import HDRGuard
from backend.services.job_manager import JobManager
from backend.services.quality_presets import QualityPresetEngine
from backend.services.video_service import VideoService


# ==============================================================================
# 1. AUDIO POLICY UNIT TESTS
# ==============================================================================

def test_audio_policy_aac_mp4_direct_copy():
    """AAC in MP4 container must resolve to direct stream copy."""
    policy = AudioExportPolicy.resolve_audio_export_policy(
        input_audio_codec="aac",
        output_container="mp4",
        channels=2,
        sample_rate=48000,
    )
    assert policy.mode == "COPIED"
    assert policy.preserves_original_audio is True
    assert policy.target_codec == "aac"
    assert policy.source_codec == "aac"
    assert "Direct stream copy" in policy.reason
    assert policy.ffmpeg_args == ["-c:a", "copy"]


def test_audio_policy_mp3_ac3_alac_copy():
    """MP3, AC3, ALAC in MP4 should resolve to stream copy."""
    for codec in ["mp3", "ac3", "alac"]:
        policy = AudioExportPolicy.resolve_audio_export_policy(
            input_audio_codec=codec,
            output_container="mp4",
            channels=2,
            sample_rate=44100,
        )
        assert policy.mode == "COPIED", f"Expected COPIED for {codec}"
        assert policy.preserves_original_audio is True
        assert policy.ffmpeg_args == ["-c:a", "copy"]


def test_audio_policy_opus_transcode():
    """Opus in MP4 container must transcode to high-quality AAC for compatibility."""
    policy = AudioExportPolicy.resolve_audio_export_policy(
        input_audio_codec="opus",
        output_container="mp4",
        channels=2,
        sample_rate=48000,
    )
    assert policy.mode == "TRANSCODED"
    assert policy.preserves_original_audio is False
    assert policy.target_codec == "aac"
    assert policy.source_codec == "opus"
    assert policy.target_bitrate == "192k"
    assert "transcoding to" in policy.reason
    assert "-c:a" in policy.ffmpeg_args
    assert "aac" in policy.ffmpeg_args


def test_audio_policy_vorbis_flac_pcm_transcode():
    """Vorbis, FLAC, PCM audio streams must transcode to AAC in MP4."""
    for codec in ["vorbis", "flac", "pcm_s16le", "pcm_s24le", "wav"]:
        policy = AudioExportPolicy.resolve_audio_export_policy(
            input_audio_codec=codec,
            output_container="mp4",
            channels=2,
            sample_rate=48000,
        )
        assert policy.mode == "TRANSCODED", f"Expected TRANSCODED for {codec}"
        assert policy.target_codec == "aac"


def test_audio_policy_surround_sound_bitrate():
    """5.1 or 7.1 surround tracks should scale bitrate to 384k or 448k."""
    policy_6ch = AudioExportPolicy.resolve_audio_export_policy(
        input_audio_codec="opus",
        output_container="mp4",
        channels=6,
        sample_rate=48000,
    )
    assert policy_6ch.mode == "TRANSCODED"
    assert policy_6ch.target_bitrate == "384k"

    policy_8ch = AudioExportPolicy.resolve_audio_export_policy(
        input_audio_codec="opus",
        output_container="mp4",
        channels=8,
        sample_rate=48000,
    )
    assert policy_8ch.mode == "TRANSCODED"
    assert policy_8ch.target_bitrate == "448k"


def test_audio_policy_no_audio():
    """Empty or None audio codec should resolve to NO_AUDIO."""
    policy = AudioExportPolicy.resolve_audio_export_policy(
        input_audio_codec=None,
        output_container="mp4",
    )
    assert policy.mode == "NO_AUDIO"
    assert policy.target_codec is None
    assert policy.ffmpeg_args == []


# ==============================================================================
# 2. HDR GUARD DETECTION UNIT TESTS
# ==============================================================================

def test_hdr_guard_sdr_safe():
    """Standard 8-bit BT.709 SDR stream must be classified as SDR_SAFE."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt709",
        color_transfer="bt709",
        matrix_coefficients="bt709",
        bit_depth=8,
        pixel_format="yuv420p",
    )
    assert status.classification == "SDR_SAFE"
    assert status.is_hdr is False
    assert status.safe_for_current_pipeline is True


def test_hdr_guard_pq_hdr10():
    """SMPTE 2084 (PQ) 10-bit stream must be classified as HDR_UNSUPPORTED."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le",
    )
    assert status.classification == "HDR_UNSUPPORTED"
    assert status.is_hdr is True
    assert status.safe_for_current_pipeline is False
    assert status.hdr_type == "PQ"
    assert "8-bit" in status.warning_message


def test_hdr_guard_hlg():
    """ARIB STD-B67 (HLG) stream must be classified as HDR_UNSUPPORTED."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt2020",
        color_transfer="arib-std-b67",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        pixel_format="yuv420p10le",
    )
    assert status.classification == "HDR_UNSUPPORTED"
    assert status.is_hdr is True
    assert status.safe_for_current_pipeline is False
    assert status.hdr_type == "HLG"


def test_hdr_guard_dolby_vision():
    """Dolby Vision streams must be classified as HDR_UNSUPPORTED."""
    status = HDRGuard.detect_hdr(
        color_primaries="bt2020",
        color_transfer="smpte2084",
        bit_depth=10,
        pixel_format="yuv420p10le",
        side_data_list=[{"side_data_type": "DOVI configuration record"}],
    )
    assert status.classification == "HDR_UNSUPPORTED"
    assert status.is_hdr is True
    assert status.safe_for_current_pipeline is False
    assert status.hdr_type == "Dolby Vision"


def test_hdr_guard_uncertain_10bit_metadata():
    """10-bit stream with unspecified transfer curve must be flagged as non-safe."""
    status = HDRGuard.detect_hdr(
        color_primaries="",
        color_transfer="",
        matrix_coefficients="",
        bit_depth=10,
        pixel_format="yuv420p10le",
    )
    assert status.safe_for_current_pipeline is False
    assert status.is_hdr is True


# ==============================================================================
# 3. QUALITY PRESET HDR SDR TAGGING SAFETY
# ==============================================================================

def test_quality_preset_hdr_sdr_tagging():
    """Processing an HDR source through the 8-bit pipeline must emit standard BT.709 tags."""
    hdr_color = ColorMetadata(
        color_space="bt2020nc",
        color_primaries="bt2020",
        color_transfer="smpte2084",
        matrix_coefficients="bt2020nc",
        bit_depth=10,
        hdr_format="HDR10",
    )
    args, codec = QualityPresetEngine.get_encoder_args(
        codec_choice="h264",
        preset_choice="high",
        width=1920,
        height=1080,
        fps=30.0,
        color_metadata=hdr_color,
    )
    cmd_str = " ".join(args)
    # Must NOT tag smpte2084 or bt2020 on 8-bit SDR clipped output
    assert "smpte2084" not in cmd_str
    assert "bt2020" not in cmd_str
    # Must explicitly emit BT.709 color tags
    assert "-color_primaries bt709" in cmd_str
    assert "-color_trc bt709" in cmd_str
    assert "-colorspace bt709" in cmd_str


# ==============================================================================
# 4. END-TO-END SYNTHETIC MEDIA TESTS (AAC vs OPUS vs HDR)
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
def synthetic_opus_video(tmp_path_factory):
    """Creates a synthetic video with Opus audio in MKV."""
    d = tmp_path_factory.mktemp("audio_opus_test")
    p = d / "synth_opus.mkv"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "libopus", "-b:a", "96k",
        str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


@pytest.fixture(scope="module")
def synthetic_noaudio_video(tmp_path_factory):
    """Creates a synthetic video with no audio."""
    d = tmp_path_factory.mktemp("noaudio_test")
    p = d / "synth_noaudio.mp4"
    cmd = [
        FFMPEG_PATH, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-an",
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
        "-color_primaries", "bt2020",
        "-color_trc", "smpte2084",
        "-colorspace", "bt2020nc",
        "-an",
        str(p)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return p


def test_end_to_end_aac_audio_direct_copy(synthetic_aac_video):
    """Verify end-to-end job on AAC video preserves audio via direct copy and reports COPIED."""
    async def _run():
        meta = VideoService.probe_video(synthetic_aac_video, "aac_test")
        assert meta.audio_policy is not None
        assert meta.audio_policy.action == "COPIED"

        mgr = JobManager()
        settings = ProcessingSettings(
            quality_mode="FAST",
            object_type="STATIC",
            ai_provider="reverse_alpha",
            is_gemini_watermark=True,
            export_resolution="original",
            export_codec="h264",
            preserve_audio=True,
        )
        mask = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=40, height=40))

        manifest = mgr.start_job(meta, mask, settings)
        
        # Wait for completion
        for _ in range(60):
            await asyncio.sleep(0.1)
            job = mgr.get_job(manifest.job_id)
            if job and job.status in ["completed", "failed"]:
                break

        job = mgr.get_job(manifest.job_id)
        assert job is not None
        assert job.status == "completed"
        assert job.audio_status is not None
        assert job.audio_status.action == "COPIED"
        assert job.audio_status.lossless_copy is True
        assert Path(job.output_path).exists()

    asyncio.run(_run())


def test_end_to_end_opus_audio_transcode(synthetic_opus_video):
    """Verify end-to-end job on Opus video transcodes to AAC and reports TRANSCODED."""
    async def _run():
        meta = VideoService.probe_video(synthetic_opus_video, "opus_test")
        assert meta.audio_policy is not None
        assert meta.audio_policy.action == "TRANSCODED"

        mgr = JobManager()
        settings = ProcessingSettings(
            quality_mode="FAST",
            object_type="STATIC",
            ai_provider="reverse_alpha",
            is_gemini_watermark=True,
            export_resolution="original",
            export_codec="h264",
            preserve_audio=True,
        )
        mask = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=40, height=40))

        manifest = mgr.start_job(meta, mask, settings)
        
        for _ in range(60):
            await asyncio.sleep(0.1)
            job = mgr.get_job(manifest.job_id)
            if job and job.status in ["completed", "failed"]:
                break

        job = mgr.get_job(manifest.job_id)
        assert job is not None
        assert job.status == "completed"
        assert job.audio_status is not None
        assert job.audio_status.action == "TRANSCODED"
        assert job.audio_status.output_codec == "aac"
        assert Path(job.output_path).exists()

    asyncio.run(_run())


def test_end_to_end_noaudio_reporting(synthetic_noaudio_video):
    """Verify job on video without audio reports NO_AUDIO."""
    async def _run():
        meta = VideoService.probe_video(synthetic_noaudio_video, "noaudio_test")
        assert meta.audio_policy is not None
        assert meta.audio_policy.action == "NO_AUDIO"

        mgr = JobManager()
        settings = ProcessingSettings(
            quality_mode="FAST",
            object_type="STATIC",
            ai_provider="reverse_alpha",
            is_gemini_watermark=True,
            export_resolution="original",
            export_codec="h264",
            preserve_audio=True,
        )
        mask = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=40, height=40))

        manifest = mgr.start_job(meta, mask, settings)
        
        for _ in range(60):
            await asyncio.sleep(0.1)
            job = mgr.get_job(manifest.job_id)
            if job and job.status in ["completed", "failed"]:
                break

        job = mgr.get_job(manifest.job_id)
        assert job is not None
        assert job.status == "completed"
        assert job.audio_status is not None
        assert job.audio_status.action == "NO_AUDIO"

    asyncio.run(_run())


def test_hdr_unacknowledged_rejection(synthetic_hdr10_video):
    """JobManager.start_job must raise ValueError if HDR video is submitted without acknowledgement."""
    meta = VideoService.probe_video(synthetic_hdr10_video, "hdr_test1")
    assert meta.hdr_status is not None
    assert meta.hdr_status.is_hdr is True
    assert meta.hdr_status.safe_for_current_pipeline is False

    mgr = JobManager()
    settings = ProcessingSettings(
        quality_mode="FAST",
        object_type="STATIC",
        ai_provider="reverse_alpha",
        is_gemini_watermark=True,
        export_resolution="original",
        export_codec="h264",
        allow_hdr_sdr_processing=False,  # Unacknowledged
    )
    mask = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=40, height=40))

    with pytest.raises(ValueError) as excinfo:
        mgr.start_job(meta, mask, settings)
    assert "HDR" in str(excinfo.value) and "8-bit SDR" in str(excinfo.value)


def test_hdr_acknowledged_processing(synthetic_hdr10_video):
    """JobManager.start_job succeeds on HDR video when allow_hdr_sdr_processing=True."""
    async def _run():
        meta = VideoService.probe_video(synthetic_hdr10_video, "hdr_test2")

        mgr = JobManager()
        settings = ProcessingSettings(
            quality_mode="FAST",
            object_type="STATIC",
            ai_provider="reverse_alpha",
            is_gemini_watermark=True,
            export_resolution="original",
            export_codec="h264",
            allow_hdr_sdr_processing=True,  # Explicitly acknowledged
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
        assert job.hdr_status is not None
        assert job.hdr_status.is_hdr is True

    asyncio.run(_run())

