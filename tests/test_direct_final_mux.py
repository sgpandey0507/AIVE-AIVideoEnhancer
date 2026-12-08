"""
Release-gate tests for the AIVE Direct Final Mux Pipeline.

These tests exercise the streaming reverse-alpha path that sends processed raw
video to FFmpeg while sourcing audio/metadata directly from the original input.
"""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from backend.config import FFMPEG_PATH, FFPROBE_PATH
from backend.models.job_models import AudioStreamInfo, MaskGeometry, ProcessingSettings
from backend.services.direct_final_mux import DirectFinalMux
from backend.services.job_manager import JobManager
from backend.services.quality_presets import check_encoder_available
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from backend.services.video_service import VideoService


def _run_ffmpeg(args):
    cmd = [FFMPEG_PATH, "-hide_banner", "-loglevel", "error", "-y", *args]
    return subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def _probe(path: Path) -> dict:
    res = subprocess.run(
        [
            FFPROBE_PATH,
            "-v", "error",
            "-show_streams",
            "-show_format",
            "-of", "json",
            str(path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    return json.loads(res.stdout)


def _stream(path: Path, kind: str = "video", index: int = 0) -> dict:
    streams = [s for s in _probe(path).get("streams", []) if s.get("codec_type") == kind]
    return streams[index]


def _packet_start(path: Path, selector: str) -> float:
    res = subprocess.run(
        [
            FFPROBE_PATH,
            "-v", "error",
            "-select_streams", selector,
            "-show_entries", "packet=pts_time,dts_time",
            "-of", "json",
            str(path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    packets = json.loads(res.stdout).get("packets", [])
    for packet in packets:
        value = packet.get("pts_time") or packet.get("dts_time")
        if value is not None:
            return float(value)
    raise AssertionError(f"No packet timestamp found for {selector} in {path}")


def _audio_packet_hashes(path: Path, audio_index: int = 0) -> list[str]:
    """
    Return SHA-256 hashes of encoded audio packet payloads.

    Container remuxing can change AAC extradata / ADTS framing without
    re-encoding. Packet data hashes prove the elementary AAC payload itself
    was stream-copied. The final packet may be duration-trimmed by the output
    time bound, so callers compare the copied prefix.
    """
    res = subprocess.run(
        [
            FFPROBE_PATH,
            "-v", "error",
            "-select_streams", f"a:{audio_index}",
            "-show_packets",
            "-show_data_hash", "sha256",
            "-of", "json",
            str(path),
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    packets = json.loads(res.stdout).get("packets", [])
    return [p["data_hash"] for p in packets if p.get("data_hash")]


def _assert_faststart(path: Path) -> None:
    data = path.read_bytes()
    moov = data.find(b"moov")
    mdat = data.find(b"mdat")
    assert moov >= 0 and mdat >= 0, "Expected QuickTime/ISO BMFF moov and mdat atoms"
    assert moov < mdat, "Expected +faststart to place moov before mdat"


def _assert_macos_avfoundation_playable(path: Path) -> None:
    """On macOS, require Apple's media framework (used by QuickTime) to accept the file."""
    if sys.platform != "darwin":
        return

    swift = shutil.which("swift")
    assert swift, "Swift toolchain is required for the macOS AVFoundation release gate"

    script = r"""
import AVFoundation
import Foundation

guard let path = ProcessInfo.processInfo.environment["AIVE_MEDIA_PATH"] else {
    fatalError("AIVE_MEDIA_PATH missing")
}
let asset = AVURLAsset(url: URL(fileURLWithPath: path))
if !asset.isPlayable {
    fatalError("AVFoundation reports asset is not playable")
}
if asset.tracks(withMediaType: .video).isEmpty {
    fatalError("AVFoundation found no playable video track")
}
"""

    env = os.environ.copy()
    env["AIVE_MEDIA_PATH"] = str(path.resolve())
    result = subprocess.run(
        [swift, "-e", script],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert result.returncode == 0, (
        f"AVFoundation/QuickTime compatibility check failed for {path.name}: "
        f"{result.stderr}"
    )


async def _run_job(source: Path, settings: ProcessingSettings, *, rect=None):
    mgr = JobManager()
    meta = VideoService.probe_video(source, f"mux_{source.stem}")
    geometry = MaskGeometry(
        type="rect",
        rect=rect or {"x": max(0, meta.width - 70), "y": max(0, meta.height - 70), "width": 48, "height": 48},
    )
    manifest = mgr.start_job(meta, geometry, settings)
    task = mgr.active_tasks.get(manifest.job_id)
    assert task is not None
    await asyncio.wait_for(task, timeout=45)
    return mgr, meta, mgr.load_manifest(manifest.job_id)


def _basic_settings(codec: str = "h264", **overrides) -> ProcessingSettings:
    values = dict(
        quality_mode="FAST",
        ai_provider="reverse_alpha",
        is_gemini_watermark=True,
        enhancement_mode="preserve",
        pixel_format_mode="8bit",
        export_resolution="original",
        export_codec=codec,
        export_quality_preset="high",
        playback_target="maximum_compatibility",
        preserve_audio=True,
    )
    values.update(overrides)
    return ProcessingSettings(**values)


def test_direct_mux_plan_maps_all_audio_metadata_and_duration():
    streams = [
        AudioStreamInfo(index=1, codec_name="aac", channels=2, sample_rate=48000),
        AudioStreamInfo(index=2, codec_name="opus", channels=2, sample_rate=48000),
    ]
    plan = DirectFinalMux.build_output_plan(
        audio_streams=streams,
        output_container="mp4",
        playback_target="maximum_compatibility",
        preserve_audio=True,
        output_duration_sec=1.25,
        map_chapters=True,
    )
    args = plan.ffmpeg_args

    assert ["-map", "0:v:0"] == args[0:2]
    assert "-map_metadata" in args and "1" in args
    assert "-map_chapters" in args
    assert "1:a?" in args
    assert "-c:a:0" in args and args[args.index("-c:a:0") + 1] == "copy"
    assert "-c:a:1" in args and args[args.index("-c:a:1") + 1] == "aac"
    assert "-shortest" not in args
    assert "-t" in args
    assert "+faststart" in args
    assert plan.audio_status.action == "TRANSCODED"
    assert plan.audio_actions == ["COPIED", "TRANSCODED"]


def test_direct_mux_output_container_policy():
    assert DirectFinalMux.output_extension_for_encoder("libx264") == ".mp4"
    assert DirectFinalMux.output_extension_for_encoder("libx265") == ".mp4"
    assert DirectFinalMux.output_extension_for_encoder("hevc_videotoolbox") == ".mp4"
    assert DirectFinalMux.output_extension_for_encoder("prores_ks") == ".mov"


@pytest.mark.anyio
async def test_multi_audio_aac_copy_opus_transcode_metadata_and_no_temp_remux(tmp_path):
    if not check_encoder_available("libopus"):
        pytest.skip("FFmpeg libopus encoder unavailable")

    source = tmp_path / "mixed_audio.mkv"
    _run_ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=duration=1.2:size=320x180:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=600:duration=1.2:sample_rate=48000",
        "-f", "lavfi", "-i", "sine=frequency=900:duration=1.2:sample_rate=48000",
        "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a:0", "aac", "-b:a:0", "96k",
        "-c:a:1", "libopus", "-b:a:1", "96k",
        "-metadata", "title=DirectMuxFixture",
        "-metadata:s:a:0", "language=eng",
        "-metadata:s:a:1", "language=hin",
        str(source),
    ])

    source_aac_hashes = _audio_packet_hashes(source, 0)
    mgr, _, manifest = await _run_job(source, _basic_settings("h264"))

    assert manifest is not None
    assert manifest.status == "completed", manifest.error
    assert manifest.audio_status is not None
    assert manifest.audio_status.action == "TRANSCODED"

    output = Path(manifest.output_path)
    assert output.suffix == ".mp4"
    assert output.exists()
    assert not (mgr.get_job_dir(manifest.job_id) / "temp_clean_video.mp4").exists()

    probe = _probe(output)
    audio = [s for s in probe["streams"] if s.get("codec_type") == "audio"]
    assert len(audio) == 2
    assert [s["codec_name"] for s in audio] == ["aac", "aac"]

    # First AAC track was copied, not encoded again. MP4 muxing may trim one
    # priming/tail packet at the duration boundary, but every retained encoded
    # packet must be byte-identical to the source AAC payload.
    output_aac_hashes = _audio_packet_hashes(output, 0)
    assert output_aac_hashes
    assert len(output_aac_hashes) >= len(source_aac_hashes) - 2
    assert output_aac_hashes == source_aac_hashes[:len(output_aac_hashes)]

    assert probe["format"].get("tags", {}).get("title") == "DirectMuxFixture"
    assert _stream(output, "video")["codec_tag_string"] == "avc1"
    _assert_faststart(output)


@pytest.mark.anyio
async def test_no_audio_direct_mux_and_metadata_preservation(tmp_path):
    source = tmp_path / "no_audio.mp4"
    _run_ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=duration=0.8:size=320x180:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-metadata", "title=NoAudioFixture",
        "-an",
        str(source),
    ])

    _, _, manifest = await _run_job(source, _basic_settings("h264"))
    assert manifest.status == "completed", manifest.error
    assert manifest.audio_status is not None
    assert manifest.audio_status.action == "NO_AUDIO"

    output = Path(manifest.output_path)
    probe = _probe(output)
    assert not [s for s in probe["streams"] if s.get("codec_type") == "audio"]
    assert probe["format"].get("tags", {}).get("title") == "NoAudioFixture"
    _assert_faststart(output)


@pytest.mark.anyio
async def test_true_vfr_nonzero_timestamps_remain_av_aligned(tmp_path):
    source = tmp_path / "vfr_offset.mp4"
    # First half is 30 fps, second half is 15 fps. output_ts_offset makes
    # source packet timestamps non-zero without changing A/V relative sync.
    _run_ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=duration=1.5:size=320x180:rate=30",
        "-f", "lavfi", "-i", "sine=frequency=700:duration=2:sample_rate=48000",
        "-filter_complex",
        "[0:v]setpts='if(lt(N,15),N/(30*TB),(N-7.5)/(15*TB))'[v]",
        "-map", "[v]", "-map", "1:a:0",
        "-fps_mode", "vfr",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k",
        "-shortest",
        "-output_ts_offset", "0.5",
        "-metadata", "title=VfrOffsetFixture",
        str(source),
    ])

    meta = VideoService.probe_video(source, "vfr_offset_src")
    assert meta.media_analysis is not None
    assert meta.media_analysis.video_stream is not None
    assert meta.media_analysis.video_stream.is_vfr is True

    in_v0 = _packet_start(source, "v:0")
    in_a0 = _packet_start(source, "a:0")
    assert in_v0 > 0.4
    assert in_a0 > 0.4
    assert abs(in_v0 - in_a0) < 0.05

    _, _, manifest = await _run_job(source, _basic_settings("h264"))
    assert manifest.status == "completed", manifest.error

    output = Path(manifest.output_path)
    out_v0 = _packet_start(output, "v:0")
    out_a0 = _packet_start(output, "a:0")

    # The processed raw-video pipeline intentionally normalizes VFR to a CFR
    # delivery timeline, but the audio remains aligned with that new origin.
    assert out_v0 >= -0.001
    assert out_a0 >= -0.001
    assert abs(out_v0 - out_a0) < 0.12
    assert _probe(output)["format"].get("tags", {}).get("title") == "VfrOffsetFixture"


@pytest.mark.anyio
@pytest.mark.parametrize(
    "codec,required_encoder,expected_codec,expected_tag,expected_suffix,playback_target",
    [
        ("h264", "libx264", "h264", "avc1", ".mp4", "maximum_compatibility"),
        ("hevc", "libx265", "hevc", "hvc1", ".mp4", "modern_4k_tv"),
        ("prores", "prores_ks", "prores", None, ".mov", "editing_archive"),
    ],
)
async def test_quicktime_codec_container_compatibility(
    tmp_path,
    codec,
    required_encoder,
    expected_codec,
    expected_tag,
    expected_suffix,
    playback_target,
):
    if not check_encoder_available(required_encoder):
        pytest.skip(f"{required_encoder} unavailable")

    source = tmp_path / f"codec_{codec}_src.mp4"
    _run_ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=duration=0.6:size=256x144:rate=24",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-an",
        str(source),
    ])

    settings = _basic_settings(codec, playback_target=playback_target)
    _, _, manifest = await _run_job(source, settings)
    assert manifest.status == "completed", manifest.error

    output = Path(manifest.output_path)
    assert output.suffix == expected_suffix
    video = _stream(output, "video")
    assert video["codec_name"] == expected_codec

    if expected_tag is not None:
        assert video.get("codec_tag_string") == expected_tag
    else:
        assert video.get("codec_tag_string") in {"apch", "apcn", "apcs", "apco", "ap4h", "ap4x"}

    _assert_faststart(output)
    _assert_macos_avfoundation_playable(output)


@pytest.mark.anyio
async def test_hdr10_high_bit_pipeline_direct_muxes_audio_and_hvc1(tmp_path):
    if not check_encoder_available("libx265"):
        pytest.skip("libx265 unavailable")

    source = tmp_path / "hdr10_src.mp4"
    _run_ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=duration=0.5:size=192x108:rate=24",
        "-f", "lavfi", "-i", "sine=frequency=500:duration=0.5:sample_rate=48000",
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "libx265",
        "-pix_fmt", "yuv420p10le",
        "-x265-params", "hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
        "-color_primaries", "bt2020",
        "-color_trc", "smpte2084",
        "-colorspace", "bt2020nc",
        "-c:a", "aac", "-b:a", "96k",
        str(source),
    ])

    source_probe = _probe(source)
    source_video = [s for s in source_probe["streams"] if s.get("codec_type") == "video"][0]
    assert source_video.get("color_transfer") == "smpte2084"
    assert source_video.get("color_primaries") == "bt2020"
    assert source_video.get("color_space") == "bt2020nc"

    settings = _basic_settings(
        "hevc",
        pixel_format_mode="10bit_sdr",
        playback_target="modern_4k_tv",
        dynamic_range_mode="preserve",
    )
    mgr, _, manifest = await _run_job(
        source,
        settings,
        rect={"x": 120, "y": 45, "width": 48, "height": 48},
    )
    assert manifest.status == "completed", manifest.error
    output = Path(manifest.output_path)
    assert not (mgr.get_job_dir(manifest.job_id) / "temp_clean_video.mp4").exists()

    probe = _probe(output)
    video = [s for s in probe["streams"] if s.get("codec_type") == "video"][0]
    audio = [s for s in probe["streams"] if s.get("codec_type") == "audio"]
    assert video["codec_name"] == "hevc"
    assert video.get("codec_tag_string") == "hvc1"
    assert "10" in video.get("pix_fmt", "")
    assert video.get("color_transfer") == "smpte2084"
    assert audio and audio[0]["codec_name"] == "aac"


@pytest.mark.anyio
async def test_direct_mux_cancellation_removes_partial_output(tmp_path, monkeypatch):
    source = tmp_path / "cancel_src.mp4"
    _run_ffmpeg([
        "-f", "lavfi", "-i", "testsrc2=duration=4:size=640x360:rate=30",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-an",
        str(source),
    ])

    original = reverse_alpha_remover.remove_watermark_from_frame

    def slow_remove(*args, **kwargs):
        time.sleep(0.02)
        return original(*args, **kwargs)

    monkeypatch.setattr(reverse_alpha_remover, "remove_watermark_from_frame", slow_remove)

    mgr = JobManager()
    meta = VideoService.probe_video(source, "cancel_src")
    geometry = MaskGeometry(
        type="rect",
        rect={"x": 560, "y": 280, "width": 48, "height": 48},
    )
    manifest = mgr.start_job(meta, geometry, _basic_settings("h264"))
    task = mgr.active_tasks[manifest.job_id]

    await asyncio.sleep(0.12)
    assert mgr.cancel_job(manifest.job_id) is True
    await asyncio.wait_for(task, timeout=15)

    final = mgr.load_manifest(manifest.job_id)
    assert final is not None
    assert final.status == "cancelled"
    assert final.output_path is None
    assert not (mgr.get_job_dir(manifest.job_id) / "temp_clean_video.mp4").exists()
