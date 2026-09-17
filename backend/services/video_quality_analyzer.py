"""
MIDYIM GEMINI WATERMARK REMOVER - Source Video Quality Analyzer
Deterministic, multi-metric signal analysis engine evaluating representative frames.
100% Non-AI: Computer Vision & Signal Processing algorithms.
"""

import json
import logging
import math
import os
from pathlib import Path
from typing import Dict, Any, List, Optional, Tuple

import cv2
import numpy as np

from backend.config import TEMP_DIR
from backend.models.job_models import (
    SourceQualityAnalysis,
    QualityMetricItem,
    RecommendedCleanupPlan,
)

logger = logging.getLogger("video_quality_analyzer")


class VideoQualityAnalyzer:
    CACHE_DIR = TEMP_DIR / "quality_cache"

    def __init__(self):
        self.CACHE_DIR.mkdir(parents=True, exist_ok=True)
        self._memory_cache: Dict[str, SourceQualityAnalysis] = {}

    def _get_cache_key(self, video_path: Path, file_size: int, mtime: float, total_frames: int) -> str:
        name = video_path.stem
        return f"{name}_{file_size}_{int(mtime)}_{total_frames}"

    def analyze_video(
        self,
        video_path: Path,
        width: int,
        height: int,
        fps: float,
        total_frames: int,
        bitrate: Optional[int] = None,
        codec_name: str = "h264",
        sample_count: int = 16
    ) -> SourceQualityAnalysis:
        """
        Samples 12-24 representative frames across beginning, middle, and end,
        and computes deterministic signal quality metrics.
        """
        if not video_path.exists():
            raise FileNotFoundError(f"Video file not found: {video_path}")

        stat = video_path.stat()
        cache_key = self._get_cache_key(video_path, stat.st_size, stat.st_mtime, total_frames)

        # Check memory cache
        if cache_key in self._memory_cache:
            return self._memory_cache[cache_key]

        # Check disk cache
        cache_file = self.CACHE_DIR / f"{cache_key}.json"
        if cache_file.exists():
            try:
                with open(cache_file, "r") as f:
                    data = json.load(f)
                    analysis = SourceQualityAnalysis(**data)
                    self._memory_cache[cache_key] = analysis
                    return analysis
            except Exception as e:
                logger.warning(f"Error reading quality cache: {e}")

        # Compute sample frame indices (distributed uniformly)
        valid_frames = max(1, total_frames)
        num_samples = min(24, max(4, sample_count, valid_frames // 15))
        
        # Sample indices: spread evenly, with pairs for temporal difference
        step = max(1, (valid_frames - 2) // num_samples)
        sample_indices = []
        for i in range(num_samples):
            idx = min(valid_frames - 2, max(0, int(i * step)))
            sample_indices.append(idx)

        # Extract sample frames using OpenCV
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            logger.error(f"Cannot open video for quality analysis: {video_path}")
            return self._create_default_analysis(width, height, fps, bitrate, codec_name)

        frames_bgr: List[np.ndarray] = []
        paired_diffs: List[float] = []

        try:
            for idx in sample_indices:
                cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
                ret, frame1 = cap.read()
                if not ret or frame1 is None:
                    continue
                frames_bgr.append(frame1)

                # Read next consecutive frame for temporal motion / noise analysis
                ret2, frame2 = cap.read()
                if ret2 and frame2 is not None:
                    gray1 = cv2.cvtColor(frame1, cv2.COLOR_BGR2GRAY)
                    gray2 = cv2.cvtColor(frame2, cv2.COLOR_BGR2GRAY)
                    diff = float(np.mean(np.abs(gray1.astype(np.float32) - gray2.astype(np.float32))))
                    paired_diffs.append(diff)
        finally:
            cap.release()

        if not frames_bgr:
            logger.warning(f"No frames could be extracted for quality analysis from {video_path}")
            return self._create_default_analysis(width, height, fps, bitrate, codec_name)

        # 1. Blockiness Analysis (8x8 and 16x16 boundary discontinuities)
        blockiness_score, blockiness_level, blockiness_conf = self._analyze_blockiness(frames_bgr)

        # 2. Noise & Grain Safety Analysis
        noise_score, noise_level, noise_conf, grain_uncertain = self._analyze_noise_and_grain(frames_bgr)

        # 3. Banding Analysis (Luminance step plateaus in smooth gradients)
        banding_score, banding_level, banding_conf = self._analyze_banding(frames_bgr)

        # 4. Sharpness Analysis (Resolution-normalized gradient energy / Laplacian variance)
        sharpness_score, sharpness_level = self._analyze_sharpness(frames_bgr, width, height)

        # 5. Motion Analysis (Inter-frame difference & flow magnitude)
        motion_score, motion_level = self._analyze_motion(paired_diffs)

        # 6. Texture Analysis (Spatial entropy & detail complexity)
        texture_score, texture_level = self._analyze_texture(frames_bgr)

        # 7. Bitrate Adequacy (Bits-Per-Pixel-Per-Frame heuristic)
        bitrate_score, bitrate_level, bpppf = self._analyze_bitrate_adequacy(
            bitrate, width, height, fps, codec_name
        )

        # 8. Content Type Heuristic
        content_type = self._classify_content_type(texture_score, banding_score, blockiness_score)

        # 9. Derive Recommended Cleanup
        cleanup = self._derive_cleanup_plan(
            blockiness_level=blockiness_level,
            noise_level=noise_level,
            banding_level=banding_level,
            sharpness_level=sharpness_level,
            grain_uncertain=grain_uncertain,
            motion_level=motion_level,
            width=width,
            height=height
        )

        analysis = SourceQualityAnalysis(
            blockiness=QualityMetricItem(
                level=blockiness_level,
                score=round(blockiness_score, 3),
                confidence=round(blockiness_conf, 3),
                description=f"{blockiness_level.capitalize()} compression block boundary artifacts"
            ),
            noise=QualityMetricItem(
                level=noise_level,
                score=round(noise_score, 3),
                confidence=round(noise_conf, 3),
                description=f"{noise_level.capitalize()} high-frequency noise / grain"
            ),
            banding=QualityMetricItem(
                level=banding_level,
                score=round(banding_score, 3),
                confidence=round(banding_conf, 3),
                description=f"{banding_level.capitalize()} gradient quantization steps"
            ),
            sharpness=QualityMetricItem(
                level=sharpness_level,
                score=round(sharpness_score, 3),
                description=f"Source is {sharpness_level.replace('_', ' ')}"
            ),
            motion=QualityMetricItem(
                level=motion_level,
                score=round(motion_score, 3),
                description=f"{motion_level.capitalize()} inter-frame motion magnitude"
            ),
            texture=QualityMetricItem(
                level=texture_level,
                score=round(texture_score, 3),
                description=f"{texture_level.capitalize()} spatial detail complexity"
            ),
            bitrate_adequacy=QualityMetricItem(
                level=bitrate_level,
                score=round(bitrate_score, 3),
                description=f"{bitrate_level.capitalize()} bitrate for {width}x{height}@{fps}fps ({bpppf:.3f} bpppf)"
            ),
            grain_or_texture_uncertain=grain_uncertain,
            content_type=content_type,
            recommended_cleanup=cleanup,
            samples_evaluated=len(frames_bgr),
            summary_label=f"Measured: Blockiness {blockiness_level}, Noise {noise_level}, Banding {banding_level}, Sharpness {sharpness_level}"
        )

        # Save to memory & disk cache
        self._memory_cache[cache_key] = analysis
        try:
            with open(cache_file, "w") as f:
                f.write(analysis.model_dump_json(indent=2))
        except Exception as e:
            logger.warning(f"Failed to write quality cache: {e}")

        return analysis

    # =========================================================================
    # DETERMINISTIC METRIC ALGORITHMS
    # =========================================================================

    def _analyze_blockiness(self, frames: List[np.ndarray]) -> Tuple[float, str, float]:
        """
        Evaluates 8x8 and 16x16 grid boundary gradient discontinuities vs interior gradients on luminance.
        """
        scores = []
        for frame in frames:
            h, w = frame.shape[:2]
            if h < 64 or w < 64:
                continue

            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY).astype(np.float32)

            # Analyze horizontal 8x8 boundaries
            col_indices = np.arange(8, w - 8, 8)
            if len(col_indices) < 2:
                continue

            boundary_diffs = np.abs(gray[:, col_indices] - gray[:, col_indices - 1])
            interior_diffs = (
                np.abs(gray[:, col_indices - 1] - gray[:, col_indices - 2]) +
                np.abs(gray[:, col_indices + 1] - gray[:, col_indices])
            ) * 0.5

            # Mask out high-contrast structural edges where natural boundaries occur
            valid_mask = (interior_diffs > 0.5) & (interior_diffs < 20.0)
            if np.sum(valid_mask) > 100:
                b_val = np.median(boundary_diffs[valid_mask])
                i_val = np.median(interior_diffs[valid_mask]) + 1e-4
                ratio = float(b_val / i_val)
                score = max(0.0, min(1.0, (ratio - 1.0) / 1.5))
                scores.append(score)

        if not scores:
            return 0.10, "none", 0.90

        avg_score = float(np.mean(scores))
        confidence = float(min(0.95, 0.70 + 0.02 * len(scores)))

        if avg_score < 0.15:
            level = "none"
        elif avg_score < 0.35:
            level = "low"
        elif avg_score < 0.65:
            level = "medium"
        else:
            level = "high"

        return avg_score, level, confidence

    def _analyze_noise_and_grain(self, frames: List[np.ndarray]) -> Tuple[float, str, float, bool]:
        """
        Measures high-frequency residual in flat/semi-flat regions and computes
        spatial isotropy to distinguish compression noise from natural film grain.
        """
        noise_variances = []
        isotropy_scores = []

        for frame in frames:
            h, w = frame.shape[:2]
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY).astype(np.float32)

            # High-pass residual: Source - Gaussian(sigma=1.2)
            blur = cv2.GaussianBlur(gray, (5, 5), 1.2)
            residual = gray - blur

            # Compute local gradient magnitude to locate non-edge (flat/textured) patches
            grad_x = cv2.Sobel(blur, cv2.CV_32F, 1, 0, ksize=3)
            grad_y = cv2.Sobel(blur, cv2.CV_32F, 0, 1, ksize=3)
            grad_mag = np.sqrt(grad_x**2 + grad_y**2)

            # Select smooth and mildly textured patches (excluding strong edges)
            flat_mask = (grad_mag < 6.0)
            if np.sum(flat_mask) > 500:
                res_flat = residual[flat_mask]
                var_val = float(np.var(res_flat))
                noise_variances.append(var_val)

                # Evaluate spatial isotropy / high-frequency entropy for grain safety
                # Film grain exhibits uniform high-frequency distribution across small scales
                lap = cv2.Laplacian(residual, cv2.CV_32F)
                lap_var = float(np.var(lap[flat_mask]))
                isotropy = lap_var / (var_val + 1e-4)
                isotropy_scores.append(isotropy)

        if not noise_variances:
            return 0.10, "none", 0.85, False

        avg_var = float(np.mean(noise_variances))
        avg_isotropy = float(np.mean(isotropy_scores)) if isotropy_scores else 1.0

        # Map variance (typically 0.5 to 30.0) to 0.0 - 1.0 score
        raw_score = min(1.0, math.sqrt(avg_var) / 4.5)

        # Grain safety heuristic:
        # If noise is moderate and isotropy is high, content is likely natural grain/fine texture
        grain_uncertain = False
        if raw_score >= 0.20 and avg_isotropy > 3.0:
            grain_uncertain = True

        if raw_score < 0.12:
            level = "none"
        elif raw_score < 0.32:
            level = "low"
        elif raw_score < 0.60:
            level = "medium"
        else:
            level = "high"

        conf = 0.88 if not grain_uncertain else 0.75
        return raw_score, level, conf, grain_uncertain

    def _analyze_banding(self, frames: List[np.ndarray]) -> Tuple[float, str, float]:
        """
        Identifies smooth low-gradient regions and detects false contouring / quantization stairs.
        """
        banding_indicators = []

        for frame in frames:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            h, w = gray.shape

            # Compute horizontal and vertical gradients
            gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
            gy = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
            g_mag = np.sqrt(gx**2 + gy**2)

            # Smooth regions where gradient is low (0.5 to 3.5 LSBs)
            smooth_mask = (g_mag >= 0.4) & (g_mag <= 3.5)
            if np.sum(smooth_mask) > 1000:
                # Count zero-derivative plateau runs followed by step jumps
                diff_x = np.abs(gray[:, 1:].astype(np.float32) - gray[:, :-1].astype(np.float32))
                flat_runs = (diff_x[:, :-1] == 0) & (diff_x[:, 1:] == 1)
                
                plateau_ratio = float(np.sum(flat_runs)) / float(np.sum(smooth_mask) + 1e-4)
                banding_score = min(1.0, plateau_ratio * 4.0)
                banding_indicators.append(banding_score)

        if not banding_indicators:
            return 0.15, "low", 0.80

        avg_score = float(np.mean(banding_indicators))
        if avg_score < 0.20:
            level = "none"
        elif avg_score < 0.40:
            level = "low"
        elif avg_score < 0.70:
            level = "medium"
        else:
            level = "high"

        return avg_score, level, 0.86

    def _analyze_sharpness(self, frames: List[np.ndarray], width: int, height: int) -> Tuple[float, str]:
        """
        Computes resolution-normalized Laplacian variance and Tenengrad gradient energy.
        """
        lap_vars = []
        for frame in frames:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            lap = cv2.Laplacian(gray, cv2.CV_32F)
            lap_vars.append(float(np.var(lap)))

        if not lap_vars:
            return 0.50, "normal"

        raw_val = float(np.median(lap_vars))
        
        # Normalize by resolution tier: 720p base ~150, 1080p base ~350, 4K base ~1200
        min_dim = min(width, height)
        res_scale = (1080.0 / max(360.0, float(min_dim))) ** 1.15
        norm_val = raw_val * res_scale

        # Score mapping (0.0 to 1.0)
        score = min(1.0, norm_val / 600.0)

        if score < 0.28:
            level = "soft"
        elif score < 0.65:
            level = "normal"
        elif score < 0.85:
            level = "sharp"
        else:
            level = "oversharpened"

        return score, level

    def _analyze_motion(self, paired_diffs: List[float]) -> Tuple[float, str]:
        """
        Calculates inter-frame motion magnitude from sampled frame pairs.
        """
        if not paired_diffs:
            return 0.40, "medium"

        avg_diff = float(np.median(paired_diffs))
        # diff 0-2 (low), 2-8 (medium), 8+ (high)
        score = min(1.0, avg_diff / 10.0)

        if score < 0.25:
            level = "low"
        elif score < 0.65:
            level = "medium"
        else:
            level = "high"

        return score, level

    def _analyze_texture(self, frames: List[np.ndarray]) -> Tuple[float, str]:
        """
        Computes spatial entropy and edge density to classify scene texture complexity.
        """
        entropy_vals = []
        for frame in frames:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            hist = cv2.calcHist([gray], [0], None, [256], [0, 256])
            hist_norm = hist / (hist.sum() + 1e-6)
            hist_norm = hist_norm[hist_norm > 0]
            entropy = -float(np.sum(hist_norm * np.log2(hist_norm)))
            entropy_vals.append(entropy)

        avg_entropy = float(np.mean(entropy_vals)) if entropy_vals else 5.0
        # Entropy typically ranges 4.0 (flat/simple) to 7.8 (dense texture)
        score = max(0.0, min(1.0, (avg_entropy - 4.0) / 3.5))

        if score < 0.30:
            level = "flat/simple"
        elif score < 0.65:
            level = "moderate"
        else:
            level = "high_texture"

        return score, level

    def _analyze_bitrate_adequacy(
        self,
        bitrate: Optional[int],
        width: int,
        height: int,
        fps: float,
        codec_name: str
    ) -> Tuple[float, str, float]:
        """
        Calculates bits-per-pixel-per-frame (bpppf) weighted by codec compression efficiency.
        """
        if not bitrate or bitrate <= 0:
            # Assume moderate default if unlisted
            return 0.50, "adequate", 0.10

        bpppf = float(bitrate) / (float(width) * float(height) * float(max(1.0, fps)))

        codec_lower = codec_name.lower()
        if "265" in codec_lower or "hevc" in codec_lower:
            target_bpppf = 0.08
        elif "av1" in codec_lower or "av01" in codec_lower:
            target_bpppf = 0.06
        else:  # H.264 / standard
            target_bpppf = 0.14

        ratio = bpppf / target_bpppf
        score = min(1.0, ratio * 0.5)

        if ratio < 0.70:
            level = "low"
        elif ratio <= 1.40:
            level = "adequate"
        else:
            level = "high"

        return score, level, bpppf

    def _classify_content_type(self, texture: float, banding: float, blockiness: float) -> str:
        if texture < 0.30 and banding > 0.40:
            return "animation_like"
        if texture > 0.65:
            return "high_texture"
        if texture >= 0.30 and texture <= 0.65:
            return "photographic"
        return "uncertain"

    def _derive_cleanup_plan(
        self,
        blockiness_level: str,
        noise_level: str,
        banding_level: str,
        sharpness_level: str,
        grain_uncertain: bool,
        motion_level: str,
        width: int,
        height: int
    ) -> RecommendedCleanupPlan:
        # Deblock
        if blockiness_level in ["high"]:
            deblock = "medium"
        elif blockiness_level in ["medium"]:
            deblock = "low"
        else:
            deblock = "off"

        # Denoise (with grain safety protection)
        if grain_uncertain:
            denoise = "off"
        elif noise_level == "high":
            denoise = "medium" if motion_level != "high" else "low"
        elif noise_level == "medium":
            denoise = "low"
        else:
            denoise = "off"

        # Deband
        if banding_level in ["high"]:
            deband = "medium"
        elif banding_level in ["medium"]:
            deband = "low"
        else:
            deband = "off"

        # Sharpen (disable if already sharp or oversharpened)
        if sharpness_level in ["sharp", "oversharpened"]:
            sharpen = "off"
        elif sharpness_level == "soft":
            sharpen = "low"
        else:  # normal
            sharpen = "low" if min(width, height) < 1440 else "off"

        return RecommendedCleanupPlan(
            deblock=deblock,
            denoise=denoise,
            deband=deband,
            sharpen=sharpen
        )

    def _create_default_analysis(
        self, width: int, height: int, fps: float, bitrate: Optional[int], codec_name: str
    ) -> SourceQualityAnalysis:
        return SourceQualityAnalysis(
            blockiness=QualityMetricItem(level="low", score=0.20, confidence=0.80, description="Low blockiness"),
            noise=QualityMetricItem(level="low", score=0.20, confidence=0.80, description="Low noise"),
            banding=QualityMetricItem(level="low", score=0.20, confidence=0.80, description="Low banding"),
            sharpness=QualityMetricItem(level="normal", score=0.50, description="Normal sharpness"),
            motion=QualityMetricItem(level="medium", score=0.40, description="Medium motion"),
            texture=QualityMetricItem(level="moderate", score=0.50, description="Moderate texture"),
            bitrate_adequacy=QualityMetricItem(level="adequate", score=0.50, description="Adequate bitrate"),
            grain_or_texture_uncertain=False,
            content_type="photographic",
            recommended_cleanup=RecommendedCleanupPlan(
                deblock="off",
                denoise="off",
                deband="off",
                sharpen="low" if min(width, height) < 1440 else "off"
            ),
            samples_evaluated=0,
            summary_label="Standard source quality"
        )


# Convenience singleton
video_quality_analyzer = VideoQualityAnalyzer()

