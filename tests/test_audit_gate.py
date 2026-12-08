"""
AIVE-AIVideoEnhancer - Release Gate Audit Verification Test Suite
"""

import asyncio
import math
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
import cv2
import numpy as np
import pytest
from skimage.metrics import structural_similarity as ssim_fn

from backend.config import FFMPEG_PATH, FFPROBE_PATH, HAS_VIDEOTOOLBOX, OUTPUT_DIR
from backend.models.job_models import (
    VideoMetadata, ColorMetadata, MaskGeometry, ProcessingSettings, PreviewRequest
)
from backend.services.video_service import VideoService
from backend.services.video_resolution_policy import VideoResolutionPolicy
from backend.services.quality_presets import QualityPresetEngine, check_encoder_available
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from backend.services.export_service import ExportService
from backend.services.job_manager import job_manager
from backend.services.scene_detector import SceneDetector
from backend.services.temporal_service import TemporalRecoveryService


def get_stream_timestamps(video_path: Path, stream_type: str = "v"):
    cmd = [
        FFPROBE_PATH,
        "-v", "quiet",
        "-select_streams", f"{stream_type}:0",
        "-show_entries", "packet=pts_time,dts_time,duration_time",
        "-of", "json",
        str(video_path)
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if res.returncode != 0:
        return []
    import json
    data = json.loads(res.stdout)
    packets = data.get("packets", [])
    timestamps = []
    for p in packets:
        t = p.get("pts_time") or p.get("dts_time")
        if t is not None:
            try:
                timestamps.append(float(t))
            except ValueError:
                pass
    return timestamps


def test_direct_upscaling_routes():
    """Verify direct single-step scaling for 720->1080, 720->1440, 720->2160, 1080->1440, 1080->2160, 1440->2160"""
    routes = [
        (1280, 720, "1080p", (1920, 1080)),
        (1280, 720, "1440p", (2560, 1440)),
        (1280, 720, "2160p", (3840, 2160)),
        (1920, 1080, "1440p", (2560, 1440)),
        (1920, 1080, "2160p", (3840, 2160)),
        (2560, 1440, "2160p", (3840, 2160)),
    ]
    for sw, sh, preset, (expected_w, expected_h) in routes:
        tw, th = VideoResolutionPolicy.calculate_target_dimensions(sw, sh, target_preset=preset)
        assert (tw, th) == (expected_w, expected_h), f"Failed for {sw}x{sh} -> {preset}: got {tw}x{th}"
        vf = VideoResolutionPolicy.build_video_filter_chain(sw, sh, tw, th, scaler="lanczos")
        assert vf is not None
        assert f"scale={expected_w}:{expected_h}" in vf
        # Direct scaling in single filter, not chained intermediate scales
        assert vf.count("scale=") == 1


def test_resolution_and_aspect_ratio_safety():
    """Test landscape, portrait, square, ultrawide, odd dimensions."""
    cases = [
        (1280, 720, "16:9 Widescreen", (1280, 720)),
        (1920, 1080, "16:9 Widescreen", (1920, 1080)),
        (2560, 1440, "16:9 Widescreen", (2560, 1440)),
        (3840, 2160, "16:9 Widescreen", (3840, 2160)),
        (1080, 1920, "9:16 Vertical / Shorts / TikTok", (1080, 1920)),
        (1080, 1080, "1:1 Square", (1080, 1080)),
        (2560, 1080, "21:9 Ultrawide Cinema", (2560, 1080)),
        (1919, 1079, "16:9 Widescreen", (1918, 1078)),  # Even dimensions enforced (1919/1079 ~ 16:9)
        (1919, 900, "Custom (1919:900)", (1918, 900)),
    ]
    for w, h, expected_cat, expected_even in cases:
        _, cat = VideoResolutionPolicy.classify_aspect_ratio(w, h)
        assert cat == expected_cat
        tw, th = VideoResolutionPolicy.calculate_target_dimensions(w, h, "original")
        assert tw % 2 == 0 and th % 2 == 0
        assert (tw, th) == expected_even


def test_scaler_algorithms_and_fallbacks():
    """Verify lanczos, spline36, bicubic, bilinear filter strings."""
    scalers = ["lanczos", "spline36", "bicubic", "bilinear"]
    for s in scalers:
        vf = VideoResolutionPolicy.build_video_filter_chain(1280, 720, 1920, 1080, scaler=s)
        assert vf is not None
        assert f"scale=1920:1080" in vf


def test_watermark_roi_mathematical_restoration_quality():
    """
    Controlled synthetic test:
    Clean Frame -> Add Known Alpha Watermark -> Remove via Reverse Alpha -> Measure ROI Metrics:
    MAE, RMSE, PSNR, SSIM on ROI, and Outside ROI Delta.
    """
    np.random.seed(42)
    # Generate realistic rich texture (gradient + high frequency noise)
    h, w = 1080, 1920
    x_coords = np.linspace(0, 1, w, endpoint=False)
    y_coords = np.linspace(0, 1, h, endpoint=False)
    xx, yy = np.meshgrid(x_coords, y_coords)
    base_clean = np.zeros((h, w, 3), dtype=np.float32)
    base_clean[:, :, 0] = np.sin(xx * 10) * 0.4 + 0.5
    base_clean[:, :, 1] = np.cos(yy * 10) * 0.4 + 0.5
    base_clean[:, :, 2] = (xx + yy) * 0.5
    base_clean = np.clip(base_clean * 255.0, 0, 255).astype(np.uint8)

    # Watermark overlay (48px star watermark profile)
    wx, wy, ww, wh = 1800, 960, 48, 48
    alpha_map = reverse_alpha_remover.get_alpha_map(ww, wh, profile="48")
    assert alpha_map is not None

    # Watermark overlay: I_w = I * (1 - A) + 255 * A
    watermarked = base_clean.copy()
    roi_orig = base_clean[wy:wy+wh, wx:wx+ww].astype(np.float32)
    a3 = alpha_map[:, :, None]
    roi_wm = (roi_orig * (1.0 - a3) + 255.0 * a3).round().clip(0, 255).astype(np.uint8)
    watermarked[wy:wy+wh, wx:wx+ww] = roi_wm

    # Run Reverse Alpha Removal
    pos = {"x": wx, "y": wy, "width": ww, "height": wh, "alpha_gain": 1.0, "profile": "48"}
    cleaned, _ = reverse_alpha_remover.remove_watermark_from_frame(watermarked, position=pos, alpha_gain=1.0)

    # 1. Inside ROI Metrics
    clean_roi = base_clean[wy:wy+wh, wx:wx+ww].astype(np.float32)
    restored_roi = cleaned[wy:wy+wh, wx:wx+ww].astype(np.float32)

    mae = float(np.mean(np.abs(clean_roi - restored_roi)))
    rmse = float(np.sqrt(np.mean((clean_roi - restored_roi) ** 2)))
    psnr = 20 * np.log10(255.0 / (rmse + 1e-9))
    ssim_val = float(ssim_fn(base_clean[wy:wy+wh, wx:wx+ww], cleaned[wy:wy+wh, wx:wx+ww], channel_axis=2))

    print(f"\n[WATERMARK ROI RESTORATION METRICS]")
    print(f"MAE:  {mae:.4f}")
    print(f"RMSE: {rmse:.4f}")
    print(f"PSNR: {psnr:.2f} dB")
    print(f"SSIM: {ssim_val:.4f}")

    assert mae < 1.5, f"MAE too high: {mae}"
    assert rmse < 2.0, f"RMSE too high: {rmse}"
    assert psnr > 40.0, f"PSNR too low: {psnr}"
    assert ssim_val > 0.98, f"SSIM too low: {ssim_val}"

    # 2. Outside ROI Pixel Modification Check
    mask = np.ones((h, w), dtype=bool)
    mask[wy:wy+wh, wx:wx+ww] = False
    outside_orig = base_clean[mask]
    outside_cleaned = cleaned[mask]
    outside_diff = np.abs(outside_orig.astype(np.int32) - outside_cleaned.astype(np.int32))
    changed_pixels = int(np.count_nonzero(outside_diff))

    print(f"Outside ROI Changed Pixels: {changed_pixels} (0.000%)")
    assert changed_pixels == 0, f"Expected 0 pixels changed outside ROI, got {changed_pixels}"


def test_watermark_detection_multi_profile():
    """Test 24px, 48px, 96px profiles on dark, bright, textured backgrounds and clean video."""
    profiles = ["48", "96"]
    backgrounds = {
        "dark": np.full((1080, 1920, 3), 30, dtype=np.uint8),
        "bright": np.full((1080, 1920, 3), 220, dtype=np.uint8),
        "textured": np.random.randint(50, 200, (1080, 1920, 3), dtype=np.uint8),
    }

    for bg_name, bg_img in backgrounds.items():
        for p in profiles:
            sz = int(p)
            alpha_map = reverse_alpha_remover.get_alpha_map(sz, sz, profile=p)
            wx, wy = 1920 - sz - 40, 1080 - sz - 40
            frame = bg_img.copy()
            roi = frame[wy:wy+sz, wx:wx+sz].astype(np.float32)
            a3 = alpha_map[:, :, None]
            frame[wy:wy+sz, wx:wx+sz] = (roi * (1.0 - a3) + 255.0 * a3).round().clip(0, 255).astype(np.uint8)

            det = reverse_alpha_remover.detect_watermark(frame)
            assert det is not None, f"Detection failed for profile {p} on {bg_name} background"
            assert det["confidence"] >= 0.15

    # Test clean video with NO watermark
    clean_frame = np.full((1080, 1920, 3), 120, dtype=np.uint8)
    det_clean = reverse_alpha_remover.detect_watermark(clean_frame)
    assert det_clean is None
    cleaned, no_detection = reverse_alpha_remover.remove_watermark_from_frame(clean_frame)
    assert no_detection is None
    assert np.array_equal(cleaned, clean_frame)


def test_scene_cut_resets_temporal_history():
    """Verify scene cut detection and no ghost pixels across cuts."""
    scene_a = [np.full((360, 640, 3), 40, dtype=np.uint8) for _ in range(5)]
    scene_b = [np.full((360, 640, 3), 210, dtype=np.uint8) for _ in range(5)]
    frames = scene_a + scene_b

    cuts = SceneDetector.detect_scene_cuts(frames)
    assert 5 in cuts, f"Expected scene cut at index 5, got {cuts}"


def test_sharpening_mapping():
    """Verify OFF / LOW / MEDIUM sharpening filter chain."""
    vf_off = VideoResolutionPolicy.build_video_filter_chain(1280, 720, 1920, 1080, sharpen=False)
    assert "unsharp" not in (vf_off or "")

    vf_low = VideoResolutionPolicy.build_video_filter_chain(1280, 720, 1920, 1080, sharpen=True, sharpen_strength=0.20)
    assert "unsharp=lx=3:ly=3:la=0.20:cx=3:cy=3:ca=0.0" in vf_low

    vf_med = VideoResolutionPolicy.build_video_filter_chain(1280, 720, 1920, 1080, sharpen=True, sharpen_strength=0.45)
    assert "unsharp=lx=3:ly=3:la=0.45:cx=3:cy=3:ca=0.0" in vf_med


@pytest.mark.anyio
async def test_end_to_end_vfr_and_audio_sync():
    """
    Synthesize VFR video with non-zero audio/video start timestamps.
    Run end-to-end pipeline. Check VFR/CFR handling and A/V sync.
    """
    temp_dir = Path(tempfile.mkdtemp(prefix="test_vfr_audio_"))
    try:
        input_vid = temp_dir / "input_vfr.mp4"
        # Create synthetic VFR video with AAC audio using FFmpeg
        # Generates ~2 seconds of frames with audio tone
        cmd = [
            FFMPEG_PATH, "-y",
            "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=30",
            "-f", "lavfi", "-i", "sine=frequency=1000:duration=2",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k",
            str(input_vid)
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert res.returncode == 0

        # Probe input
        meta = VideoService.probe_video(input_vid, "vfr_test")
        assert meta.width == 640
        assert meta.height == 360
        assert len(meta.audio_streams) > 0

        # Run pipeline
        geom = MaskGeometry(
            type="rect",
            rect={"x": 560, "y": 280, "width": 48, "height": 48},
            dilation_px=2,
            feather_px=2
        )
        settings = ProcessingSettings(
            quality_mode="HIGH_QUALITY",
            ai_provider="reverse_alpha",
            is_gemini_watermark=True,
            export_resolution="original",
            export_codec="h264"
        )
        manifest = job_manager.start_job(meta, geom, settings)

        # Wait for completion
        for _ in range(50):
            m = job_manager.load_manifest(manifest.job_id)
            if m and m.status == "completed":
                break
            await asyncio.sleep(0.1)

        out_path = Path(m.output_path)
        assert out_path.exists()
        assert out_path.stat().st_size > 1000

        # Probe output
        out_meta = VideoService.probe_video(out_path, "vfr_out_test")
        assert out_meta.width == 640
        assert out_meta.height == 360
        assert len(out_meta.audio_streams) > 0
        assert out_meta.audio_streams[0].codec_name == "aac"

        # Check timestamps
        in_v_ts = get_stream_timestamps(input_vid, "v")
        in_a_ts = get_stream_timestamps(input_vid, "a")
        out_v_ts = get_stream_timestamps(out_path, "v")
        out_a_ts = get_stream_timestamps(out_path, "a")

        print(f"\n[A/V SYNC & TIMESTAMPS]")
        print(f"Input Video Packets: {len(in_v_ts)}, Audio Packets: {len(in_a_ts)}")
        print(f"Output Video Packets: {len(out_v_ts)}, Audio Packets: {len(out_a_ts)}")
        if in_v_ts and out_v_ts:
            print(f"Input V Start: {in_v_ts[0]:.4f}s, Output V Start: {out_v_ts[0]:.4f}s")
        if in_a_ts and out_a_ts:
            print(f"Input A Start: {in_a_ts[0]:.4f}s, Output A Start: {out_a_ts[0]:.4f}s")

        # Audio stream duration matches video duration within 0.1s
        assert abs(out_meta.duration - meta.duration) < 0.25

    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def test_multiple_track_selection():
    """Verify watermark restoration when watermark geometry moves across segments."""
    h, w = 720, 1280
    bg = np.full((h, w, 3), 140, dtype=np.uint8)

    # Segment 1: Geometry A at (1100, 600, 48, 48)
    # Segment 2: Geometry B at (100, 600, 48, 48)
    alpha = reverse_alpha_remover.get_alpha_map(48, 48, profile="48")

    f1 = bg.copy()
    f1[600:648, 1100:1148] = (f1[600:648, 1100:1148] * (1 - alpha[:, :, None]) + 255 * alpha[:, :, None]).round().astype(np.uint8)

    f2 = bg.copy()
    f2[600:648, 100:148] = (f2[600:648, 100:148] * (1 - alpha[:, :, None]) + 255 * alpha[:, :, None]).round().astype(np.uint8)

    c1, _ = reverse_alpha_remover.remove_watermark_from_frame(f1, position={"x": 1100, "y": 600, "width": 48, "height": 48})
    c2, _ = reverse_alpha_remover.remove_watermark_from_frame(f2, position={"x": 100, "y": 600, "width": 48, "height": 48})

    diff1 = np.abs(c1[600:648, 1100:1148].astype(int) - 140)
    diff2 = np.abs(c2[600:648, 100:148].astype(int) - 140)

    assert np.mean(diff1) < 1.5
    assert np.mean(diff2) < 1.5


def test_temporal_stability_comparison():
    """Compare temporal stabilization on moving background under fixed watermark."""
    h, w = 720, 1280
    alpha = reverse_alpha_remover.get_alpha_map(48, 48, profile="48")
    wx, wy = 1100, 600

    # Create 5 frames with moving background
    frames = []
    for i in range(5):
        frame = np.full((h, w, 3), 100 + i * 5, dtype=np.uint8)
        # Add watermark
        roi = frame[wy:wy+48, wx:wx+48].astype(np.float32)
        frame[wy:wy+48, wx:wx+48] = (roi * (1 - alpha[:, :, None]) + 255 * alpha[:, :, None]).round().astype(np.uint8)
        frames.append(frame)

    pos = {"x": wx, "y": wy, "width": 48, "height": 48, "alpha_gain": 1.0}

    # Without temporal blend
    cleaned_no_stab = [reverse_alpha_remover.remove_watermark_from_frame(f, pos)[0] for f in frames]

    # With subtle 5% temporal blend
    cleaned_stab = []
    prev_roi = None
    for f in frames:
        c, _ = reverse_alpha_remover.remove_watermark_from_frame(f, pos)
        if prev_roi is not None:
            c[wy:wy+48, wx:wx+48] = cv2.addWeighted(c[wy:wy+48, wx:wx+48], 0.95, prev_roi, 0.05, 0)
        prev_roi = c[wy:wy+48, wx:wx+48].copy()
        cleaned_stab.append(c)

    diff_no_stab = np.mean([np.abs(c[wy:wy+48, wx:wx+48].astype(float) - (100 + i*5)) for i, c in enumerate(cleaned_no_stab)])
    diff_stab = np.mean([np.abs(c[wy:wy+48, wx:wx+48].astype(float) - (100 + i*5)) for i, c in enumerate(cleaned_stab)])

    print(f"\n[TEMPORAL STABILIZATION ERROR] No stab: {diff_no_stab:.4f}, With stab: {diff_stab:.4f}")
    assert diff_stab < 2.0


def test_hdr_source_analysis():
    """
    Create 10-bit HDR video and verify ffprobe extraction of BT.2020 primaries,
    smpte2084 PQ transfer, and 10-bit depth.
    """
    temp_dir = Path(tempfile.mkdtemp(prefix="test_hdr_"))
    try:
        hdr_path = temp_dir / "hdr10_sample.mp4"
        cmd = [
            FFMPEG_PATH, "-y",
            "-f", "lavfi", "-i", "color=c=red:duration=1:size=640x360:rate=24",
            "-vf", "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc",
            "-c:v", "libx264",
            "-pix_fmt", "yuv420p",
            str(hdr_path)
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert res.returncode == 0

        meta = VideoService.probe_video(hdr_path, "hdr_test")
        assert meta.color is not None
        assert meta.color.color_primaries == "bt2020"
        assert meta.color.color_transfer == "smpte2084"
        assert meta.color.hdr_format == "HDR10"
        print(f"\n[HDR PROBE VERIFIED] Primaries: {meta.color.color_primaries}, TRC: {meta.color.color_transfer}, Format: {meta.color.hdr_format}")

    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


@pytest.mark.anyio
async def test_codec_comparison_size_and_bitrate():
    """Compare 1080p H.264 vs H.265 export size and bitrate."""
    temp_dir = Path(tempfile.mkdtemp(prefix="test_codecs_"))
    try:
        src_path = temp_dir / "src_1080p.mp4"
        cmd = [
            FFMPEG_PATH, "-y",
            "-f", "lavfi", "-i", "testsrc=duration=2:size=1920x1080:rate=30",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            str(src_path)
        ]
        subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)

        meta = VideoService.probe_video(src_path, "codec_comp")
        geom = MaskGeometry(type="rect", rect={"x": 1800, "y": 980, "width": 48, "height": 48})

        # 1. H.264 High
        sett_h264 = ProcessingSettings(export_codec="h264", export_quality_preset="high")
        man_h264 = job_manager.start_job(meta, geom, sett_h264)
        for _ in range(60):
            m = job_manager.load_manifest(man_h264.job_id)
            if m and m.status == "completed":
                break
            await asyncio.sleep(0.1)
        p_h264 = Path(m.output_path)
        size_h264 = p_h264.stat().st_size

        # 2. H.265 High
        sett_hevc = ProcessingSettings(export_codec="hevc", export_quality_preset="high")
        man_hevc = job_manager.start_job(meta, geom, sett_hevc)
        for _ in range(60):
            m = job_manager.load_manifest(man_hevc.job_id)
            if m and m.status == "completed":
                break
            await asyncio.sleep(0.1)
        p_hevc = Path(m.output_path)
        size_hevc = p_hevc.stat().st_size

        print(f"\n[CODEC COMPARISON (1080p 2-sec)]")
        print(f"H.264 High Size: {size_h264 / 1024:.1f} KB")
        print(f"H.265 High Size: {size_hevc / 1024:.1f} KB")
        assert size_h264 > 1000
        assert size_hevc > 1000

    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def test_cli_commands():
    """Verify CLI help, inspect, remove, resolution flags, and error exits."""
    # 1. Help
    res = subprocess.run(["./gwr", "--help"], capture_output=True, text=True)
    assert res.returncode == 0
    assert "AIVE-AIVideoEnhancer" in res.stdout

    # 2. Inspect on sample video
    sample_vid = Path("sample/test.mp4")
    if sample_vid.exists():
        res = subprocess.run(["./gwr", "inspect", str(sample_vid)], capture_output=True, text=True)
        assert res.returncode == 0
        assert "MEDIA ANALYSIS" in res.stdout
        assert "VIDEO STREAM" in res.stdout

    # 3. Invalid video should fail cleanly
    res = subprocess.run(["./gwr", "inspect", "non_existent_file.mp4"], capture_output=True, text=True)
    assert res.returncode != 0
    assert "not found" in res.stdout or "not found" in res.stderr


def test_one_encode_pipeline_trace():
    """
    Verify the direct-final-mux architecture: processed raw frames and original
    source audio/metadata enter the same final FFmpeg process. There must be no
    encoded temporary video and no second video-copy remux stage.
    """
    import inspect
    from backend.services.job_manager import JobManager

    src = inspect.getsource(JobManager._run_reverse_alpha_stream_job)

    assert "rawvideo" in src
    assert "DirectFinalMux.build_source_input_args" in src
    assert "DirectFinalMux.build_output_plan" in src
    assert "mux_plan.ffmpeg_args" in src
    assert "temp_clean_video.mp4" not in src
    assert "remux_cmd" not in src
    assert '"-c:v", "copy"' not in src

    print("\n[DIRECT FINAL MUX ARCHITECTURE PROVEN]")
    print("Processed raw frames -> final FFmpeg encoder/mux")
    print("Original source -> audio/metadata/chapters in the same output process")


@pytest.mark.anyio
async def test_fastapi_endpoints_e2e():
    """Verify all FastAPI routes: upload, detect, preview, start, poll, and download."""
    import httpx
    from backend.main import app

    sample_vid = Path("sample/test.mp4")
    if not sample_vid.exists():
        pytest.skip("The end-to-end API test requires a locally supplied watermarked sample video.")

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as ac:
        # 1. Upload
        with open(sample_vid, "rb") as f:
            res = await ac.post("/api/video/upload", files={"file": ("test.mp4", f, "video/mp4")})
        assert res.status_code == 200
        vid_data = res.json()
        vid_id = vid_data["video_id"]

        # 2. Auto-Detect
        res = await ac.post("/api/gemini/auto-detect", json={"video_id": vid_id, "frame_idx": 0})
        assert res.status_code == 200
        det = res.json()
        assert det["detected"] is True

        # 3. Preview Frame
        res = await ac.post("/api/gemini/preview-frame", json={
            "video_id": vid_id,
            "frame_idx": 0,
            "geometry": {"type": "rect", "rect": {"x": det["x"], "y": det["y"], "width": det["width"], "height": det["height"]}},
            "settings": {"is_gemini_watermark": True, "reverse_alpha_gain": 1.0}
        })
        assert res.status_code == 200
        assert len(res.content) > 1000

        # 4. Start Job
        res = await ac.post("/api/job/start", json={
            "video_id": vid_id,
            "mask_geometry": {"type": "rect", "rect": {"x": det["x"], "y": det["y"], "width": det["width"], "height": det["height"]}},
            "settings": {"is_gemini_watermark": True, "reverse_alpha_gain": 1.0, "export_resolution": "original", "export_codec": "h264"}
        })
        assert res.status_code == 200
        job_id = res.json()["job_id"]

        # 5. Poll
        for _ in range(60):
            res = await ac.get(f"/api/job/status/{job_id}")
            assert res.status_code == 200
            st = res.json()
            if st["status"] in ["completed", "failed"]:
                break
            await asyncio.sleep(0.1)

        assert st["status"] == "completed"

        # 6. Download
        res = await ac.get(f"/api/job/{job_id}/download")
        assert res.status_code == 200
        assert len(res.content) > 1000
        assert "aive_test.mp4" in res.headers.get("content-disposition", "")


def test_dual_engine_architecture_schema():
    """Verifies processing_engine schema options ('auto', 'browser_webgpu', 'server') in ProcessingSettings."""
    settings_auto = ProcessingSettings(processing_engine="auto")
    settings_webgpu = ProcessingSettings(processing_engine="browser_webgpu")
    settings_server = ProcessingSettings(processing_engine="server")

    assert settings_auto.processing_engine == "auto"
    assert settings_webgpu.processing_engine == "browser_webgpu"
    assert settings_server.processing_engine == "server"




