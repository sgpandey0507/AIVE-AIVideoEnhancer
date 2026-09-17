import logging
from typing import Dict, List, Optional, Tuple
import cv2
import numpy as np

logger = logging.getLogger("temporal_service")

class TemporalRecoveryService:
    @staticmethod
    def recover_background_from_neighbors(
        curr_frame: np.ndarray,
        curr_mask: np.ndarray,
        neighbor_frames: Dict[int, np.ndarray],  # offset -> frame array
        neighbor_masks: Dict[int, np.ndarray],   # offset -> mask array
        crop_box: Tuple[int, int, int, int],     # (x, y, w, h)
        consistency_threshold: float = 25.0
    ) -> Tuple[np.ndarray, np.ndarray, int]:
        """
        Attempts to recover clean background pixels inside curr_mask by warping
        unoccluded pixels from candidate neighbor frames (±1, ±2, ±5, ±10, ±20).

        Returns:
            (reconstructed_frame, remaining_unfilled_mask, recovered_pixel_count)
        """
        x, y, bw, bh = crop_box
        h, w = curr_frame.shape[:2]

        # Crop current frame and mask
        curr_crop = curr_frame[y:y + bh, x:x + bw].copy()
        mask_crop = curr_mask[y:y + bh, x:x + bw].copy()

        if not np.any(mask_crop):
            return curr_frame, curr_mask, 0

        curr_gray = cv2.cvtColor(curr_crop, cv2.COLOR_BGR2GRAY)
        unfilled_mask = mask_crop.copy()
        output_crop = curr_crop.copy()

        # Prioritize closer offsets first: 1, -1, 2, -2, 5, -5, 10, -10, 20, -20
        candidate_offsets = sorted(
            neighbor_frames.keys(),
            key=lambda off: (abs(off), off > 0)
        )

        total_recovered = 0

        for offset in candidate_offsets:
            if not np.any(unfilled_mask):
                break

            neigh_frame = neighbor_frames.get(offset)
            neigh_mask = neighbor_masks.get(offset)

            if neigh_frame is None or neigh_mask is None:
                continue

            neigh_crop = neigh_frame[y:y + bh, x:x + bw]
            neigh_mask_crop = neigh_mask[y:y + bh, x:x + bw]

            if neigh_crop.shape != curr_crop.shape:
                continue

            neigh_gray = cv2.cvtColor(neigh_crop, cv2.COLOR_BGR2GRAY)

            # Compute optical flow from current frame to neighbor frame
            flow = cv2.calcOpticalFlowFarneback(
                curr_gray, neigh_gray, None,
                pyr_scale=0.5, levels=3, winsize=13,
                iterations=3, poly_n=5, poly_sigma=1.1, flags=0
            )

            # Map coordinates to warp neighbor pixels back to current
            map_x = np.tile(np.arange(bw, dtype=np.float32), (bh, 1)) + flow[:, :, 0]
            map_y = np.tile(np.arange(bh, dtype=np.float32).reshape(-1, 1), (1, bw)) + flow[:, :, 1]

            warped_neigh_crop = cv2.remap(
                neigh_crop, map_x, map_y,
                interpolation=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_REFLECT
            )

            warped_neigh_mask = cv2.remap(
                neigh_mask_crop, map_x, map_y,
                interpolation=cv2.INTER_NEAREST,
                borderMode=cv2.BORDER_CONSTANT, borderValue=255
            )

            # Candidate clean pixels are where neighbor was NOT masked
            clean_in_neigh = (warped_neigh_mask == 0) & (unfilled_mask > 0)

            if not np.any(clean_in_neigh):
                continue

            # Photometric validation: check error in non-masked border region around the hole
            border_mask = cv2.dilate(mask_crop, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
            border_mask = cv2.subtract(border_mask, mask_crop)

            if np.any(border_mask):
                diff = np.abs(curr_crop.astype(np.float32) - warped_neigh_crop.astype(np.float32))
                border_diff = diff[border_mask > 0]
                mean_border_error = np.mean(border_diff)
                if mean_border_error > consistency_threshold:
                    # Optical flow alignment was poor or lighting changed drastically
                    continue

            # Fill valid clean pixels
            output_crop[clean_in_neigh] = warped_neigh_crop[clean_in_neigh]
            unfilled_mask[clean_in_neigh] = 0
            total_recovered += int(np.count_nonzero(clean_in_neigh))

        # Composite back into full frame
        result_frame = curr_frame.copy()
        result_frame[y:y + bh, x:x + bw] = output_crop

        result_mask = curr_mask.copy()
        result_mask[y:y + bh, x:x + bw] = unfilled_mask

        return result_frame, result_mask, total_recovered

    @staticmethod
    def warp_previous_reconstruction(
        prev_result_frame: np.ndarray,
        curr_frame: np.ndarray,
        curr_mask: np.ndarray,
        crop_box: Tuple[int, int, int, int]
    ) -> Tuple[np.ndarray, np.ndarray, int]:
        """
        Warps reconstructed pixels from previous frame (N-1) to current frame (N)
        using optical flow.
        """
        x, y, bw, bh = crop_box
        prev_crop = prev_result_frame[y:y + bh, x:x + bw]
        curr_crop = curr_frame[y:y + bh, x:x + bw].copy()
        mask_crop = curr_mask[y:y + bh, x:x + bw].copy()

        if not np.any(mask_crop):
            return curr_frame, curr_mask, 0

        prev_gray = cv2.cvtColor(prev_crop, cv2.COLOR_BGR2GRAY)
        curr_gray = cv2.cvtColor(curr_crop, cv2.COLOR_BGR2GRAY)

        flow = cv2.calcOpticalFlowFarneback(
            curr_gray, prev_gray, None,
            pyr_scale=0.5, levels=3, winsize=13,
            iterations=3, poly_n=5, poly_sigma=1.1, flags=0
        )

        map_x = np.tile(np.arange(bw, dtype=np.float32), (bh, 1)) + flow[:, :, 0]
        map_y = np.tile(np.arange(bh, dtype=np.float32).reshape(-1, 1), (1, bw)) + flow[:, :, 1]

        warped_prev = cv2.remap(
            prev_crop, map_x, map_y,
            interpolation=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_REFLECT
        )

        # Check border consistency
        border_mask = cv2.dilate(mask_crop, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
        border_mask = cv2.subtract(border_mask, mask_crop)

        if np.any(border_mask):
            diff = np.abs(curr_crop.astype(np.float32) - warped_prev.astype(np.float32))
            mean_error = np.mean(diff[border_mask > 0])
            if mean_error > 28.0:
                # Scene or motion diverged too much
                return curr_frame, curr_mask, 0

        fill_region = mask_crop > 0
        curr_crop[fill_region] = warped_prev[fill_region]
        mask_crop[fill_region] = 0
        recovered_count = int(np.count_nonzero(fill_region))

        result_frame = curr_frame.copy()
        result_frame[y:y + bh, x:x + bw] = curr_crop

        result_mask = curr_mask.copy()
        result_mask[y:y + bh, x:x + bw] = mask_crop

        return result_frame, result_mask, recovered_count

    @staticmethod
    def temporal_stabilize_frame(
        curr_frame: np.ndarray,
        prev_frame: Optional[np.ndarray],
        mask: np.ndarray,
        blend_factor: float = 0.15
    ) -> np.ndarray:
        """
        Subtle temporal anti-flicker blending strictly inside the mask region.
        """
        if prev_frame is None or not np.any(mask):
            return curr_frame

        feathered_mask = (cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (5, 5), 0) * blend_factor)[:, :, None]
        stabilized = curr_frame.astype(np.float32) * (1.0 - feathered_mask) + prev_frame.astype(np.float32) * feathered_mask
        return np.clip(stabilized, 0, 255).astype(np.uint8)

