import asyncio
import logging
import os
from pathlib import Path
from typing import Dict, List, Optional, Callable, Tuple
import cv2
import numpy as np

from backend.models.job_models import ProcessingSettings, JobManifest, MaskGeometry
from backend.services.mask_service import MaskService
from backend.services.scene_detector import SceneDetector
from backend.services.temporal_service import TemporalRecoveryService
from backend.services.gemini_provider import GeminiProvider
from backend.services.local_provider import LocalInpaintProvider
from backend.services.reverse_alpha_remover import reverse_alpha_remover

logger = logging.getLogger("inpainting_service")

class InpaintingPipeline:
    def __init__(self, settings: ProcessingSettings):
        self.settings = settings
        self.gemini_provider = GeminiProvider() if settings.ai_provider == "gemini" else None
        self.local_provider = LocalInpaintProvider(method="telea")

    async def process_frame(
        self,
        frame_idx: int,
        curr_frame: np.ndarray,
        curr_mask: np.ndarray,
        prev_result_frame: Optional[np.ndarray],
        neighbor_frames: Dict[int, np.ndarray],
        neighbor_masks: Dict[int, np.ndarray],
        is_scene_cut: bool = False
    ) -> Tuple[np.ndarray, str]:
        """
        Executes the prioritized reconstruction pipeline for a single frame:
        1. Neighbor-frame recovery (±1, ±2, ±5, ±10, ±20)
        2. Optical flow warp from previous reconstructed frame
        3. Classical inpaint (if simple or FAST mode)
        4. AI reconstruction (Gemini crop-based)
        5. Strict original frame non-mask compositing
        6. Temporal anti-flicker stabilization

        Returns: (reconstructed_frame, method_used)
        """
        h, w = curr_frame.shape[:2]
        if not np.any(curr_mask):
            return curr_frame.copy(), "no_mask"

        # Special Fast-Path: Reverse Alpha Blending for Gemini Watermarks
        if self.settings.is_gemini_watermark or self.settings.ai_provider == "reverse_alpha":
            # Extract bounding box from current mask
            crop_box = MaskService.get_mask_bounding_box(curr_mask, padding_ratio=0.0, min_padding_px=0)
            x, y, bw, bh = crop_box
            pos = {
                "x": x,
                "y": y,
                "width": bw,
                "height": bh,
                "alpha_gain": self.settings.reverse_alpha_gain
            }
            cleaned_frame, _ = reverse_alpha_remover.remove_watermark_from_frame(
                frame=curr_frame,
                position=pos,
                alpha_gain=self.settings.reverse_alpha_gain
            )
            # Optional subtle temporal stabilization
            if not is_scene_cut and prev_result_frame is not None and self.settings.quality_mode == "HIGH_QUALITY":
                cleaned_frame = TemporalRecoveryService.temporal_stabilize_frame(
                    cleaned_frame,
                    prev_result_frame,
                    curr_mask,
                    blend_factor=0.05
                )
            return cleaned_frame, "reverse_alpha"

        # Calculate bounding box with contextual padding
        crop_box = MaskService.get_mask_bounding_box(
            curr_mask,
            padding_ratio=self.settings.crop_padding_ratio,
            min_padding_px=20
        )
        x, y, bw, bh = crop_box

        working_frame = curr_frame.copy()
        working_mask = curr_mask.copy()
        method_used = "classical"

        # 1. Neighbor-Frame Recovery (if not a scene cut and window > 0)
        if not is_scene_cut and self.settings.temporal_recovery_window > 0 and len(neighbor_frames) > 0:
            working_frame, working_mask, recovered_px = TemporalRecoveryService.recover_background_from_neighbors(
                working_frame,
                working_mask,
                neighbor_frames,
                neighbor_masks,
                crop_box,
                consistency_threshold=28.0
            )
            if not np.any(working_mask):
                method_used = "temporal_neighbor"

        # 2. Optical Flow Warp from previous reconstructed frame (N-1)
        if np.any(working_mask) and not is_scene_cut and prev_result_frame is not None:
            working_frame, working_mask, warped_px = TemporalRecoveryService.warp_previous_reconstruction(
                prev_result_frame,
                working_frame,
                working_mask,
                crop_box
            )
            if not np.any(working_mask):
                method_used = "temporal_warp"

        # 3. If hole remains, resolve via Classical or AI
        if np.any(working_mask):
            crop_f = working_frame[y:y + bh, x:x + bw]
            crop_m = working_mask[y:y + bh, x:x + bw]

            # Check if region is small or FAST mode is active
            remaining_hole_area = np.count_nonzero(crop_m)
            use_classical = (
                self.settings.quality_mode == "FAST"
                or self.settings.ai_provider == "local_classical"
                or remaining_hole_area < 250
                or self.gemini_provider is None
            )

            if use_classical:
                reconstructed_crop = self.local_provider.inpaint(crop_f, crop_m)
                method_used = "classical"
            else:
                try:
                    reconstructed_crop = await self.gemini_provider.inpaint_crop_async(crop_f, crop_m)
                    method_used = "gemini_ai"
                except Exception as e:
                    logger.warning(f"AI inpainting failed for frame {frame_idx}: {e}. Falling back to classical.")
                    reconstructed_crop = self.local_provider.inpaint(crop_f, crop_m)
                    method_used = "classical_fallback"

            # 4. Strict Original Frame Compositing
            # CRITICAL RULE: Non-masked pixels MUST come from untouched original frame
            feather_px = 3 if self.settings.quality_mode == "HIGH_QUALITY" else 2
            alpha_crop = MaskService.apply_feathering(crop_m, feather_px)[:, :, None]
            original_crop = curr_frame[y:y + bh, x:x + bw]

            final_crop = (
                reconstructed_crop.astype(np.float32) * alpha_crop +
                original_crop.astype(np.float32) * (1.0 - alpha_crop)
            ).astype(np.uint8)

            working_frame[y:y + bh, x:x + bw] = final_crop

        # 5. Temporal anti-flicker stabilization
        if not is_scene_cut and prev_result_frame is not None:
            blend = 0.12 if self.settings.quality_mode == "HIGH_QUALITY" else 0.08
            working_frame = TemporalRecoveryService.temporal_stabilize_frame(
                working_frame,
                prev_result_frame,
                curr_mask,
                blend_factor=blend
            )

        return working_frame, method_used

