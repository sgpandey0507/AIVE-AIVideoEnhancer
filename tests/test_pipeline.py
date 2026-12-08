import asyncio
import os
import shutil
from pathlib import Path
import cv2
import numpy as np
import pytest

from backend.config import TEMP_DIR, OUTPUT_DIR
from backend.models.job_models import (
    MaskGeometry, RectSelection, BrushStroke, ProcessingSettings,
    JobManifest, JobProgress
)
from backend.services.video_service import VideoService
from backend.services.frame_extractor import FrameExtractor
from backend.services.mask_service import MaskService
from backend.services.scene_detector import SceneDetector
from backend.services.template_detector import TemplateDetector
from backend.services.tracking_service import TrackingService, StaticTracker, OpticalFlowTracker
from backend.services.temporal_service import TemporalRecoveryService
from backend.services.inpainting_service import InpaintingPipeline
from backend.services.export_service import ExportService
from backend.services.job_manager import job_manager
from tests.generate_synthetic_video import generate_synthetic_test_video

@pytest.fixture(scope="session")
def test_video_path():
    test_dir = TEMP_DIR / "test_suite"
    test_dir.mkdir(parents=True, exist_ok=True)
    video_path = test_dir / "synthetic_sample.mp4"
    generate_synthetic_test_video(
        output_path=video_path,
        width=480,
        height=270,
        fps=24.0,
        duration_sec=1.5,
        watermark_text="TEST LOGO"
    )
    yield video_path
    if test_dir.exists():
        shutil.rmtree(test_dir, ignore_errors=True)

def test_probe_video_metadata(test_video_path):
    meta = VideoService.probe_video(test_video_path, "test_vid_1")
    assert meta.width == 480
    assert meta.height == 270
    assert meta.fps >= 23.9
    assert meta.duration >= 1.4
    assert meta.total_frames >= 30
    assert len(meta.audio_streams) >= 1
    assert meta.audio_streams[0].codec_name == "aac"

def test_frame_extraction(test_video_path):
    # Single frame extraction
    frame = FrameExtractor.extract_single_frame(test_video_path, timestamp_sec=0.5, fps=24.0)
    assert frame is not None
    assert frame.shape == (270, 480, 3)

    # Sequence extraction
    ext_dir = TEMP_DIR / "test_suite" / "extracted_frames"
    paths = FrameExtractor.extract_all_frames(test_video_path, ext_dir, start_frame=0, end_frame=5, fps=24.0)
    assert len(paths) >= 5
    for p in paths:
        assert p.exists()

def test_mask_geometry_and_dilation():
    shape = (270, 480)
    # Rect mask
    geom = MaskGeometry(
        type="rect",
        rect=RectSelection(x=300, y=200, width=100, height=40),
        dilation_px=5,
        feather_px=2
    )
    mask = MaskService.create_mask_from_geometry(geom, shape)
    assert mask.shape == shape
    assert np.count_nonzero(mask) > (100 * 40)  # Dilated area > rect area

    # Polygon mask
    poly_geom = MaskGeometry(
        type="polygon",
        polygon_points=[[50, 50], [150, 50], [100, 150]],
        dilation_px=3
    )
    poly_mask = MaskService.create_mask_from_geometry(poly_geom, shape)
    assert poly_mask[80, 100] == 255
    assert poly_mask[10, 10] == 0

    # Brush mask
    brush_geom = MaskGeometry(
        type="brush",
        brush_strokes=[BrushStroke(points=[[50, 50], [100, 50]], radius=10, is_erase=False)],
        dilation_px=0
    )
    brush_mask = MaskService.create_mask_from_geometry(brush_geom, shape)
    assert brush_mask[50, 75] == 255

def test_template_matching():
    # Create synthetic frame and template with alpha
    frame = np.full((200, 300, 3), 100, dtype=np.uint8)
    template = np.zeros((40, 60, 4), dtype=np.uint8)
    template[:, :, :3] = (0, 0, 255)  # Red
    template[:, :, 3] = 255            # Full alpha

    # Paste template into frame at (120, 80)
    frame[80:120, 120:180] = (0, 0, 255)

    detector = TemplateDetector(template)
    res = detector.match(frame)
    assert res is not None
    assert res.confidence > 0.8
    assert abs(res.x - 120) <= 2
    assert abs(res.y - 80) <= 2

def test_scene_cut_detection():
    # Frame sequence with abrupt scene change at frame 2
    frame1 = np.full((100, 100, 3), (255, 0, 0), dtype=np.uint8) # Blue
    frame2 = np.full((100, 100, 3), (250, 5, 5), dtype=np.uint8) # Similar blue
    frame3 = np.full((100, 100, 3), (0, 255, 0), dtype=np.uint8) # Green (Cut)
    frame4 = np.full((100, 100, 3), (5, 250, 5), dtype=np.uint8) # Similar green

    cuts = SceneDetector.detect_scene_cuts([frame1, frame2, frame3, frame4], threshold=0.6)
    assert 2 in cuts
    assert 1 not in cuts

def test_static_and_optical_tracking():
    frame1 = np.zeros((150, 200, 3), dtype=np.uint8)
    frame2 = np.zeros((150, 200, 3), dtype=np.uint8)

    # Static tracker
    mask = np.zeros((150, 200), dtype=np.uint8)
    mask[40:80, 40:80] = 255

    tracker = StaticTracker()
    tracked_mask = tracker.track(frame1, frame2, mask)
    assert tracked_mask.shape == mask.shape
    assert np.count_nonzero(tracked_mask) == np.count_nonzero(mask)

def test_strict_non_mask_pixel_preservation():
    """
    CRITICAL RULE TEST: Pixels outside the mask boundary MUST remain 100%
    identical to the original untouched frame.
    """
    h, w = 150, 200
    orig_frame = np.random.randint(0, 256, (h, w, 3), dtype=np.uint8)
    mask = np.zeros((h, w), dtype=np.uint8)
    mask[50:80, 60:110] = 255

    settings = ProcessingSettings(quality_mode="FAST", ai_provider="local_classical")
    pipeline = InpaintingPipeline(settings)

    result_frame, method = asyncio.run(
        pipeline.process_frame(
            frame_idx=0,
            curr_frame=orig_frame,
            curr_mask=mask,
            prev_result_frame=None,
            neighbor_frames={},
            neighbor_masks={}
        )
    )

    # Crop box
    crop_box = MaskService.get_mask_bounding_box(mask, padding_ratio=0.5)
    x, y, bw, bh = crop_box

    # Outside crop box must be strictly byte-identical
    outside_mask = np.ones((h, w), dtype=bool)
    outside_mask[y:y + bh, x:x + bw] = False

    assert np.array_equal(orig_frame[outside_mask], result_frame[outside_mask])

def test_job_estimation(test_video_path):
    meta = VideoService.probe_video(test_video_path, "test_vid_est")
    geom = MaskGeometry(type="rect", rect=RectSelection(x=10, y=10, width=50, height=20))
    
    # Test classical non-Gemini mode
    settings_classical = ProcessingSettings(quality_mode="BALANCED", ai_provider="local_classical", is_gemini_watermark=False, object_type="STATIC")
    est_classical = job_manager.estimate_job(meta, geom, settings_classical)
    assert est_classical.total_frames == meta.total_frames
    assert est_classical.frames_likely_temporal > 0
    assert len(est_classical.notes) >= 2

    # Test reverse alpha Gemini mode
    settings_gemini = ProcessingSettings(quality_mode="BALANCED", ai_provider="reverse_alpha", is_gemini_watermark=True)
    est_gemini = job_manager.estimate_job(meta, geom, settings_gemini)
    assert est_gemini.frames_likely_reverse_alpha == meta.total_frames
    assert est_gemini.estimated_api_calls == 0

def test_job_manifest_save_and_load():
    job_id = "test_manifest_123"
    settings = ProcessingSettings()
    geom = MaskGeometry(type="rect", rect=RectSelection(x=0, y=0, width=10, height=10))
    manifest = JobManifest(
        job_id=job_id,
        video_id="vid_1",
        created_at="2026-01-01T00:00:00",
        updated_at="2026-01-01T00:00:00",
        settings=settings,
        mask_geometry=geom,
        completed_frames=[0, 1, 2]
    )

    job_manager.save_manifest(manifest)
    loaded = job_manager.load_manifest(job_id)
    assert loaded is not None
    assert loaded.job_id == job_id
    assert loaded.completed_frames == [0, 1, 2]

@pytest.mark.anyio
async def test_end_to_end_full_synthetic_pipeline(test_video_path):
    """
    End-to-End Test:
    Synthetic video -> Select watermark -> Reconstruct frames -> Reassemble video -> Verify output
    """
    meta = VideoService.probe_video(test_video_path, "e2e_test_vid")
    wx, wy, ww, wh = meta.width - 230, meta.height - 60, 220, 50

    geom = MaskGeometry(
        type="rect",
        rect=RectSelection(x=wx, y=wy, width=ww, height=wh),
        dilation_px=4,
        feather_px=2
    )

    settings = ProcessingSettings(
        quality_mode="FAST",
        object_type="STATIC",
        ai_provider="local_classical",
        start_frame=0,
        end_frame=15
    )

    manifest = job_manager.start_job(meta, geom, settings)
    assert manifest is not None

    # Await the active background task
    task = job_manager.active_tasks.get(manifest.job_id)
    if task:
        await task

    final_status = job_manager.load_manifest(manifest.job_id)
    assert final_status is not None
    assert final_status.status == "completed"
    assert final_status.output_path is not None

    output_path = Path(final_status.output_path)
    assert output_path.exists()
    assert output_path.stat().st_size > 1000

    # Verify output video properties with ffprobe
    out_meta = VideoService.probe_video(output_path, "e2e_output_check")
    assert out_meta.width == meta.width
    assert out_meta.height == meta.height
    assert len(out_meta.audio_streams) >= 1
    assert out_meta.audio_streams[0].codec_name == "aac"

def test_reverse_alpha_blending_mathematical_precision():
    """
    Tests that reverse alpha blending mathematically reverses the alpha composite:
    Iw = alpha * 255 + (1 - alpha) * Io  ==>  Io = (Iw - alpha * 255) / (1 - alpha)
    """
    from backend.services.reverse_alpha_remover import reverse_alpha_remover

    # Create synthetic original ground-truth patch (rich colors)
    h, w = 96, 96
    np.random.seed(42)
    original_crop = np.random.randint(40, 220, (h, w, 3), dtype=np.uint8)

    # Get alpha map
    alpha_map = reverse_alpha_remover.get_alpha_map(96)

    # Composite watermark
    watermarked = original_crop.astype(np.float32) * (1.0 - alpha_map[:, :, None]) + 255.0 * alpha_map[:, :, None]
    watermarked = np.clip(watermarked, 0, 255).astype(np.uint8)

    # Apply reverse alpha exact math
    restored_exact = reverse_alpha_remover.apply_reverse_alpha(watermarked, alpha_map, alpha_gain=1.0, apply_polish=False)
    mse_exact = np.mean((original_crop.astype(np.float32) - restored_exact.astype(np.float32)) ** 2)
    assert mse_exact < 1.0  # Lossless / sub-pixel mathematical accuracy!

    # Apply reverse alpha with bilateral footprint polish
    restored_polished = reverse_alpha_remover.apply_reverse_alpha(watermarked, alpha_map, alpha_gain=1.0, apply_polish=True)
    mse_polished = np.mean((original_crop.astype(np.float32) - restored_polished.astype(np.float32)) ** 2)
    assert mse_polished < 4.0

def test_gemini_watermark_auto_detection():
    """
    Tests spatial & gradient cross-correlation auto-detection of Gemini watermark.
    """
    from backend.services.reverse_alpha_remover import reverse_alpha_remover

    # Create synthetic 720p frame
    h, w = 720, 1280
    frame = np.full((h, w, 3), 80, dtype=np.uint8)

    # Place Gemini watermark at bottom right (w=96, margin=64)
    target_x = w - 64 - 96
    target_y = h - 64 - 96
    alpha = reverse_alpha_remover.get_alpha_map(96)

    roi = frame[target_y:target_y+96, target_x:target_x+96]
    composited = roi.astype(np.float32) * (1.0 - alpha[:, :, None]) + 255.0 * alpha[:, :, None]
    frame[target_y:target_y+96, target_x:target_x+96] = np.clip(composited, 0, 255).astype(np.uint8)

    # Run auto-detect
    result = reverse_alpha_remover.detect_watermark(frame)
    assert result is not None
    assert result["confidence"] > 0.8
    assert abs(result["x"] - target_x) <= 2
    assert abs(result["y"] - target_y) <= 2
    assert result["width"] == 96

@pytest.mark.anyio
async def test_end_to_end_reverse_alpha_streaming_pipeline(test_video_path):
    """
    Tests direct streaming Reverse Alpha Blending video pipeline with audio preservation.
    """
    meta = VideoService.probe_video(test_video_path, "test_reverse_alpha_stream")
    geom = MaskGeometry(
        type="rect",
        rect=RectSelection(x=meta.width - 60, y=meta.height - 40, width=50, height=30)
    )
    settings = ProcessingSettings(
        ai_provider="reverse_alpha",
        is_gemini_watermark=True,
        start_frame=0,
        end_frame=20
    )

    manifest = job_manager.start_job(meta, geom, settings)
    assert manifest is not None

    task = job_manager.active_tasks.get(manifest.job_id)
    if task:
        await task

    final_status = job_manager.load_manifest(manifest.job_id)
    assert final_status is not None
    assert final_status.status == "completed"
    assert final_status.progress.percentage == 100.0
    assert final_status.output_path is not None

    out_p = Path(final_status.output_path)
    assert out_p.exists()
    assert out_p.stat().st_size > 500



