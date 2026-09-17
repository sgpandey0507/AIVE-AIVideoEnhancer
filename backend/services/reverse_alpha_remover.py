import math
import logging
from pathlib import Path
from typing import Optional, Dict, Tuple, List, Any
import cv2
import numpy as np

logger = logging.getLogger("reverse_alpha_remover")

# Standard Gemini Watermark size catalog (by resolution category)
OFFICIAL_GEMINI_CONFIGS = [
    # (min_dim, max_dim, logo_size, margin_r, margin_b)
    (0, 700, 48, 32, 32),
    (700, 1400, 48, 32, 32),
    (700, 1400, 96, 64, 64),
    (1400, 2600, 96, 64, 64),
    (1400, 3000, 96, 192, 192),
    (2600, 8000, 96, 64, 64),
]

ALPHA_NOISE_FLOOR = 3.0 / 255.0  # 0.0117
ALPHA_THRESHOLD = 0.002
MAX_ALPHA = 0.99
LOGO_VALUE = 255.0

class ReverseAlphaRemover:
    _instance = None
    _base_alpha_map = None

    def __init__(self):
        self._load_alpha_template()

    def _load_alpha_template(self):
        """Loads or constructs the normalized 4-pointed Gemini star alpha template."""
        asset_path = Path(__file__).parent.parent / "assets" / "gemini_star_alpha_96.npy"
        if asset_path.exists():
            try:
                self._base_alpha_map = np.load(str(asset_path))
                logger.info("Loaded base Gemini alpha template from assets.")
                return
            except Exception as e:
                logger.warning(f"Failed to load .npy asset: {e}")

        # Fallback: construct standard mathematical Gemini 4-pointed star alpha map (96x96)
        size = 96
        center = (size - 1) / 2.0
        r = center * 0.95
        grid_y, grid_x = np.ogrid[:size, :size]
        dx = np.abs(grid_x - center) / r
        dy = np.abs(grid_y - center) / r

        # Astroid / 4-pointed diamond curve equation: (x/a)^0.6 + (y/b)^0.6 <= 1
        dist = np.power(dx, 0.6) + np.power(dy, 0.6)
        raw_mask = np.clip(1.0 - (dist - 0.7) / 0.35, 0.0, 1.0)
        # Smooth Gaussian falloff on edges
        raw_mask = cv2.GaussianBlur(raw_mask.astype(np.float32), (5, 5), 0)
        # Peak opacity ~0.65
        self._base_alpha_map = raw_mask * 0.65

    def get_alpha_map(self, size: int) -> np.ndarray:
        """Returns the scaled alpha map for the requested size."""
        if self._base_alpha_map is None:
            self._load_alpha_template()
        if self._base_alpha_map.shape[0] == size and self._base_alpha_map.shape[1] == size:
            return self._base_alpha_map.copy()
        return cv2.resize(self._base_alpha_map, (size, size), interpolation=cv2.INTER_LANCZOS4)

    def detect_watermark(
        self,
        image: np.ndarray,
        search_roi_size: int = 350
    ) -> Optional[Dict[str, Any]]:
        """
        Auto-detects the exact position, size, and alpha gain of Gemini watermark
        in the bottom-right corner using spatial cross-correlation and gradient matching.
        """
        h, w = image.shape[:2]
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0

        # Focus search on bottom-right corner region
        roi_w = min(w, search_roi_size)
        roi_h = min(h, search_roi_size)
        roi_x = w - roi_w
        roi_y = h - roi_h

        roi_gray = gray[roi_y:h, roi_x:w]

        # Compute Sobel gradient magnitude of ROI
        grad_x = cv2.Sobel(roi_gray, cv2.CV_32F, 1, 0, ksize=3)
        grad_y = cv2.Sobel(roi_gray, cv2.CV_32F, 0, 1, ksize=3)
        roi_grad = cv2.magnitude(grad_x, grad_y)

        best_score = -1.0
        best_candidate = None

        candidate_sizes = [36, 44, 48, 56, 72, 96, 120, 144, 160]

        for size in candidate_sizes:
            if size > roi_w or size > roi_h:
                continue

            alpha_templ = self.get_alpha_map(size)
            # Sobel gradient of template
            t_gx = cv2.Sobel(alpha_templ, cv2.CV_32F, 1, 0, ksize=3)
            t_gy = cv2.Sobel(alpha_templ, cv2.CV_32F, 0, 1, ksize=3)
            t_grad = cv2.magnitude(t_gx, t_gy)

            # Match on luminance
            res_gray = cv2.matchTemplate(roi_gray, alpha_templ, cv2.TM_CCOEFF_NORMED)
            # Match on gradient
            res_grad = cv2.matchTemplate(roi_grad, t_grad, cv2.TM_CCOEFF_NORMED)

            # Combined score map
            combined = res_gray * 0.45 + res_grad * 0.55
            min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(combined)

            if max_val > best_score:
                best_score = max_val
                # Absolute coordinates in full image
                ax = roi_x + max_loc[0]
                ay = roi_y + max_loc[1]
                best_candidate = {
                    "x": int(ax),
                    "y": int(ay),
                    "width": int(size),
                    "height": int(size),
                    "confidence": round(float(max_val), 4),
                    "margin_right": int(w - ax - size),
                    "margin_bottom": int(h - ay - size),
                    "alpha_gain": 1.0
                }

        # Subpixel / fine-tune alpha gain search
        if best_candidate and best_candidate["confidence"] > 0.30:
            best_gain = self._optimize_alpha_gain(
                image,
                best_candidate["x"],
                best_candidate["y"],
                best_candidate["width"]
            )
            best_candidate["alpha_gain"] = best_gain
            return best_candidate

        return None

    def _optimize_alpha_gain(self, image: np.ndarray, x: int, y: int, size: int) -> float:
        """Finds optimal alpha gain that minimizes edge step artifacts."""
        h, w = image.shape[:2]
        if x + size > w or y + size > h or x < 0 or y < 0:
            return 1.0

        crop = image[y:y+size, x:x+size]
        alpha = self.get_alpha_map(size)

        best_gain = 1.0
        min_residual = float("inf")

        for gain in [0.65, 0.8, 0.9, 1.0, 1.1, 1.2, 1.35]:
            reconstructed = self.apply_reverse_alpha(crop, alpha, alpha_gain=gain)
            # Compute total gradient magnitude in restored center
            gray_res = cv2.cvtColor(reconstructed, cv2.COLOR_BGR2GRAY)
            gx = cv2.Sobel(gray_res, cv2.CV_32F, 1, 0, ksize=3)
            gy = cv2.Sobel(gray_res, cv2.CV_32F, 0, 1, ksize=3)
            grad_mag = np.mean(cv2.magnitude(gx, gy))

            if grad_mag < min_residual:
                min_residual = grad_mag
                best_gain = gain

        return round(float(best_gain), 2)

    def apply_reverse_alpha(
        self,
        crop: np.ndarray,
        alpha_map: np.ndarray,
        alpha_gain: float = 1.0,
        logo_value: float = LOGO_VALUE
    ) -> np.ndarray:
        """
        Exact Reverse Alpha Blending mathematical formula:
        original = (watermarked - alpha * logo_value) / (1 - alpha)
        """
        if alpha_map.shape[:2] != crop.shape[:2]:
            alpha_map = cv2.resize(alpha_map, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_LANCZOS4)

        # Scale alpha with gain
        effective_alpha = np.clip(alpha_map * alpha_gain, 0.0, MAX_ALPHA)

        # Remove noise floor
        effective_alpha = np.where(effective_alpha < ALPHA_NOISE_FLOOR, 0.0, effective_alpha)

        result = crop.astype(np.float32).copy()
        denom = 1.0 - effective_alpha
        denom = np.where(denom < 0.01, 0.01, denom)

        # Vectorized formula across all 3 color channels
        for c in range(3):
            val = (crop[:, :, c].astype(np.float32) - effective_alpha * logo_value) / denom
            result[:, :, c] = np.where(effective_alpha > ALPHA_THRESHOLD, np.clip(val, 0, 255), crop[:, :, c])

        return result.astype(np.uint8)

    def remove_watermark_from_frame(
        self,
        frame: np.ndarray,
        position: Optional[Dict[str, Any]] = None,
        alpha_gain: float = 1.0
    ) -> Tuple[np.ndarray, Dict[str, Any]]:
        """
        Detects and removes Gemini watermark from a single frame using Reverse Alpha Blending.
        Returns: (cleaned_frame, detection_info)
        """
        h, w = frame.shape[:2]

        if position is None:
            detection = self.detect_watermark(frame)
            if not detection or detection["confidence"] < 0.28:
                # Fallback to standard bottom-right corner config
                size = 96 if (w > 1200 and h > 800) else 48
                margin = 64 if size == 96 else 32
                position = {
                    "x": max(0, w - margin - size),
                    "y": max(0, h - margin - size),
                    "width": size,
                    "height": size,
                    "confidence": 0.5,
                    "alpha_gain": 1.0
                }
            else:
                position = detection

        x = position["x"]
        y = position["y"]
        sw = position["width"]
        sh = position["height"]
        gain = position.get("alpha_gain", alpha_gain)

        # Ensure inside bounds
        x = max(0, min(w - 1, x))
        y = max(0, min(h - 1, y))
        sw = max(1, min(w - x, sw))
        sh = max(1, min(h - y, sh))

        alpha_map = self.get_alpha_map(max(sw, sh))
        if alpha_map.shape[0] != sh or alpha_map.shape[1] != sw:
            alpha_map = cv2.resize(alpha_map, (sw, sh), interpolation=cv2.INTER_LANCZOS4)

        crop = frame[y:y+sh, x:x+sw]
        restored_crop = self.apply_reverse_alpha(crop, alpha_map, alpha_gain=gain)

        # Edge feathering to eliminate drop-shadow / boundary seam
        edge_mask = (alpha_map > ALPHA_THRESHOLD).astype(np.float32)
        edge_mask = cv2.GaussianBlur(edge_mask, (5, 5), 0)[:, :, None]

        blended_crop = (
            restored_crop.astype(np.float32) * edge_mask +
            crop.astype(np.float32) * (1.0 - edge_mask)
        ).astype(np.uint8)

        output_frame = frame.copy()
        output_frame[y:y+sh, x:x+sw] = blended_crop

        return output_frame, position

reverse_alpha_remover = ReverseAlphaRemover()

