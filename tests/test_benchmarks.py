import pytest
import numpy as np
import cv2
from pathlib import Path

from backend.config import TEMP_DIR
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from backend.services.video_resolution_policy import VideoResolutionPolicy
from backend.services.quality_presets import QualityPresetEngine
from backend.services.video_service import VideoService
from backend.models.job_models import ColorMetadata, VideoMetadata, MaskGeometry, RectSelection, ProcessingSettings
from backend.services.job_manager import job_manager

def calculate_psnr(img1: np.ndarray, img2: np.ndarray) -> float:
    mse = np.mean((img1.astype(np.float64) - img2.astype(np.float64)) ** 2)
    if mse == 0:
        return 100.0
    return 20.0 * np.log10(255.0 / np.sqrt(mse))

def calculate_ssim(img1: np.ndarray, img2: np.ndarray) -> float:
    """Calculates Mean Structural Similarity Index (SSIM)."""
    C1 = (0.01 * 255) ** 2
    C2 = (0.03 * 255) ** 2

    img1 = img1.astype(np.float64)
    img2 = img2.astype(np.float64)
    kernel = cv2.getGaussianKernel(11, 1.5)
    window = np.outer(kernel, kernel.transpose())

    mu1 = cv2.filter2D(img1, -1, window)[5:-5, 5:-5]
    mu2 = cv2.filter2D(img2, -1, window)[5:-5, 5:-5]

    mu1_sq = mu1 ** 2
    mu2_sq = mu2 ** 2
    mu1_mu2 = mu1 * mu2

    sigma1_sq = cv2.filter2D(img1 ** 2, -1, window)[5:-5, 5:-5] - mu1_sq
    sigma2_sq = cv2.filter2D(img2 ** 2, -1, window)[5:-5, 5:-5] - mu2_sq
    sigma12 = cv2.filter2D(img1 * img2, -1, window)[5:-5, 5:-5] - mu1_mu2

    ssim_map = ((2 * mu1_mu2 + C1) * (2 * sigma12 + C2)) / ((mu1_sq + mu2_sq + C1) * (sigma1_sq + sigma2_sq + C2))
    return float(np.mean(ssim_map))

def test_objective_reverse_alpha_psnr_and_ssim():
    """Tests that Reverse Alpha restoration achieves >45dB PSNR and >0.98 SSIM on synthetic ground truth."""
    h, w = 96, 96
    np.random.seed(1234)
    ground_truth = np.random.randint(50, 200, (h, w, 3), dtype=np.uint8)

    alpha_map = reverse_alpha_remover.get_alpha_map(96)
    watermarked = np.clip(
        ground_truth.astype(np.float32) * (1.0 - alpha_map[:, :, None]) + 255.0 * alpha_map[:, :, None],
        0, 255
    ).astype(np.uint8)

    restored = reverse_alpha_remover.apply_reverse_alpha(watermarked, alpha_map, alpha_gain=1.0, apply_polish=False)

    psnr = calculate_psnr(ground_truth, restored)
    ssim = calculate_ssim(ground_truth, restored)

    assert psnr > 45.0, f"PSNR should be >45dB for mathematical reverse alpha, got {psnr:.2f}dB"
    assert ssim > 0.98, f"SSIM should be >0.98, got {ssim:.4f}"

def test_resolution_policy_even_dimensions_and_aspect_ratios():
    """Verifies that all target dimension calculations strictly enforce even dimensions (mod 2 == 0)."""
    test_cases = [
        (1920, 1080, "720p", (1280, 720)),
        (1920, 1080, "4k", (3840, 2160)),
        (720, 1280, "1080p", (1080, 1920)),      # 9:16 portrait
        (720, 1280, "4k", (2160, 3840)),        # 9:16 portrait 4k
        (1081, 721, "1080p", (1618, 1080)),     # Odd input dimensions
        (1920, 1080, "1.5x", (2880, 1620)),
        (1280, 720, "2x", (2560, 1440)),
        (1000, 1000, "1080p", (1080, 1080)),    # 1:1 square
    ]

    for sw, sh, preset, expected in test_cases:
        tw, th = VideoResolutionPolicy.calculate_target_dimensions(sw, sh, preset)
        assert tw % 2 == 0, f"Width {tw} must be even"
        assert th % 2 == 0, f"Height {th} must be even"
        if expected:
            assert (tw, th) == expected, f"Expected {expected}, got ({tw}, {th}) for {sw}x{sh} {preset}"

def test_scaler_filter_chain_builder():
    """Tests FFmpeg video filter chain generation."""
    vf = VideoResolutionPolicy.build_video_filter_chain(
        source_width=1280,
        source_height=720,
        target_width=1920,
        target_height=1080,
        scaler="lanczos",
        sharpen=True,
        sharpen_strength=0.30
    )
    assert "scale=1920:1080" in vf
    assert "lanczos" in vf
    assert "unsharp=lx=3:ly=3:la=0.30" in vf

    # No scale needed when source equals target and no sharpen
    vf_none = VideoResolutionPolicy.build_video_filter_chain(1920, 1080, 1920, 1080, "lanczos", False)
    assert vf_none is None

def test_quality_presets_and_color_tag_retention():
    """Tests QualityPresetEngine args and color metadata flags."""
    color = ColorMetadata(
        color_space="bt709",
        color_primaries="bt709",
        color_transfer="bt709",
        matrix_coefficients="bt709",
        color_range="tv",
        bit_depth=8
    )

    args, codec = QualityPresetEngine.get_encoder_args(
        codec_choice="h264",
        preset_choice="high",
        width=1920,
        height=1080,
        fps=30.0,
        color_metadata=color
    )
    assert "-c:v" in args
    assert "-color_primaries" in args
    assert "bt709" in args
    assert "-color_range" in args
    assert "tv" in args

@pytest.mark.anyio
async def test_end_to_end_upscale_and_watermark_removal_pipeline():
    """Tests full end-to-end streaming removal + 1080p upscale with audio copy."""
    test_video = Path("sample/sample_video.mp4")
    if not test_video.exists():
        pytest.skip("sample_video.mp4 not found")

    meta = VideoService.probe_video(test_video, "bench_e2e_vid")
    geom = MaskGeometry(
        type="rect",
        rect=RectSelection(x=meta.width - 60, y=meta.height - 40, width=50, height=30)
    )
    settings = ProcessingSettings(
        ai_provider="reverse_alpha",
        is_gemini_watermark=True,
        export_resolution="1080p",
        export_scaler="lanczos",
        export_sharpen=True,
        start_frame=0,
        end_frame=15
    )

    manifest = job_manager.start_job(meta, geom, settings)
    task = job_manager.active_tasks.get(manifest.job_id)
    if task:
        await task

    m = job_manager.load_manifest(manifest.job_id)
    assert m is not None
    assert m.status == "completed"
    assert m.output_path is not None

    out_p = Path(m.output_path)
    assert out_p.exists()
    assert out_p.stat().st_size > 1000

    out_meta = VideoService.probe_video(out_p, "bench_out_check")
    assert out_meta.width == 1920
    assert out_meta.height == 1080
    assert len(out_meta.audio_streams) >= 1
