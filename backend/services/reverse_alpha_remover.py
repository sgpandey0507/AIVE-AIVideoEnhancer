import math
import logging
from pathlib import Path
from typing import Optional, Dict, Tuple, List, Any
import cv2
import numpy as np

logger = logging.getLogger("reverse_alpha_remover")

ALPHA_NOISE_FLOOR = 3.0 / 255.0  # 0.0117
ALPHA_THRESHOLD = 0.002
MAX_ALPHA = 0.99
LOGO_VALUE = 255.0

class ReverseAlphaRemover:
    _instance = None

    def __init__(self):
        self._templates: Dict[str, np.ndarray] = {}
        self._load_all_templates()

    def _load_all_templates(self):
        """Loads all base alpha templates (48, 96, 96-v2, 36, Veo text) from assets."""
        assets_dir = Path(__file__).parent.parent / "assets"

        template_files = {
            "48": "bg_48.npy",
            "96": "bg_96.npy",
            "96-20260520": "bg_96_20260520.npy",
            "36": "bg_36.npy",
            "veo_text_23x10": "veo_text_23x10.npy",
            "veo_text_68x30": "veo_text_68x30.npy",
            "veo_text_99x43": "veo_text_99x43.npy",
        }

        for key, fname in template_files.items():
            fpath = assets_dir / fname
            if fpath.exists():
                try:
                    arr = np.load(str(fpath)).astype(np.float32)
                    self._templates[key] = arr
                except Exception as e:
                    logger.warning(f"Failed to load {fname}: {e}")

        # Fallback for 96 if missing
        if "96" not in self._templates and "96-20260520" not in self._templates:
            size = 96
            center = (size - 1) / 2.0
            r = center * 0.95
            grid_y, grid_x = np.ogrid[:size, :size]
            dx = np.abs(grid_x - center) / r
            dy = np.abs(grid_y - center) / r
            dist = np.power(dx, 0.6) + np.power(dy, 0.6)
            raw_mask = np.clip(1.0 - (dist - 0.7) / 0.35, 0.0, 1.0)
            raw_mask = cv2.GaussianBlur(raw_mask.astype(np.float32), (5, 5), 0)
            self._templates["96"] = raw_mask * 0.51

    def get_alpha_map(self, width: int, height: Optional[int] = None, profile: str = "auto") -> np.ndarray:
        """Returns the scaled alpha map for the requested size and profile."""
        if height is None:
            height = width

        if not self._templates:
            self._load_all_templates()

        if profile in self._templates:
            base = self._templates[profile]
        elif profile == "veo_text" or "veo_text" in profile:
            base = self._templates.get(profile, self._templates.get("veo_text_23x10"))
        elif width <= 36:
            base = self._templates.get("36", self._templates.get("48", self._templates.get("96")))
        elif width <= 56:
            base = self._templates.get("48", self._templates.get("96"))
        else:
            base = self._templates.get("96-20260520", self._templates.get("96"))

        if base is None:
            # Synthetic fallback
            base = np.ones((height, width), dtype=np.float32) * 0.5

        if base.shape[0] == height and base.shape[1] == width:
            return base.copy()

        return cv2.resize(base, (width, height), interpolation=cv2.INTER_AREA)

    def resolve_video_candidates(self, width: int, height: int) -> List[Dict[str, Any]]:
        """
        Projects reference Gemini / Veo video watermark candidate positions and sizes
        for the given video resolution using the GargantuaX catalog.
        """
        cands = []
        scale = min(width / 1920.0, height / 1080.0)

        # Standard 16:9 1080p reference
        ref_candidates = [
            {'id': 'veo-1080p-standard', 'size': int(round(72 * scale)), 'mr': int(round(108 * scale)), 'mb': int(round(108 * scale)), 'profile': '96-20260520'},
            {'id': 'veo-1080p-inset', 'size': int(round(72 * scale)), 'mr': int(round(144 * scale)), 'mb': int(round(144 * scale)), 'profile': '96-20260520'}
        ]

        if width == 1280 and height == 720:
            cands.extend([
                {'id': 'veo-720p-3-inset', 'size': 48, 'mr': 96, 'mb': 96, 'profile': '48'},
                {'id': 'veo-720p-1-standard', 'size': 48, 'mr': 72, 'mb': 72, 'profile': '48'},
                {'id': 'veo-720p-2-compact', 'size': 44, 'mr': 29, 'mb': 40, 'profile': '48'},
            ])
        elif width == 720 and height == 1280:
            cands.extend([
                {'id': 'veo-720x1280-portrait-relocated-48', 'size': 48, 'mr': 96, 'mb': 96, 'profile': '48'},
                {'id': 'veo-720x1280-portrait-48', 'size': 48, 'mr': 72, 'mb': 72, 'profile': '48'},
                {'id': 'veo-720x1280-animated-compact-24', 'size': 24, 'mr': 48, 'mb': 48, 'profile': '36'},
                {'id': 'veo-720x1280-vertical-inset', 'size': 35, 'mr': 102, 'mb': 96, 'profile': '36'},
                {'id': 'veo-720x1280-compact-44', 'size': 44, 'mr': 29, 'mb': 40, 'profile': '48'},
            ])
        elif width == 1080 and height == 1920:
            cands.extend([
                {'id': 'veo-1080x1920-portrait-72', 'size': 72, 'mr': 108, 'mb': 108, 'profile': '96-20260520'},
                {'id': 'veo-1080x1920-portrait-relocated-72', 'size': 72, 'mr': 144, 'mb': 144, 'profile': '96-20260520'},
            ])
        else:
            cands.extend(ref_candidates)

        # Also add Veo text candidates
        cands.extend([
            {'id': 'veo-text-23x10', 'width': 23, 'height': 10, 'mr': 15, 'mb': 16, 'profile': 'veo_text_23x10', 'type': 'veo_text'},
            {'id': 'veo-text-68x30', 'width': 68, 'height': 30, 'mr': 44, 'mb': 48, 'profile': 'veo_text_68x30', 'type': 'veo_text'},
            {'id': 'veo-text-99x43', 'width': 99, 'height': 43, 'mr': 64, 'mb': 68, 'profile': 'veo_text_99x43', 'type': 'veo_text'},
        ])

        # Fill absolute pixel coordinates
        for c in cands:
            w = c.get('width', c.get('size', 48))
            h = c.get('height', c.get('size', 48))
            c['x'] = max(0, width - c['mr'] - w)
            c['y'] = max(0, height - c['mb'] - h)
            c['width'] = w
            c['height'] = h

        return cands

    def detect_watermark(
        self,
        image: np.ndarray,
        min_confidence: float = 0.22
    ) -> Optional[Dict[str, Any]]:
        """
        Auto-detects Gemini star or Veo watermark by scanning catalog geometry candidates
        and running high-speed normalized cross correlation (NCC).
        """
        h, w = image.shape[:2]
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0

        candidates = self.resolve_video_candidates(w, h)
        best_cand = None
        best_score = -1.0

        for c in candidates:
            cx, cy, cw, ch = c['x'], c['y'], c['width'], c['height']
            if cx + cw > w or cy + ch > h:
                continue

            crop = gray[cy:cy+ch, cx:cx+cw]
            alpha_templ = self.get_alpha_map(cw, ch, profile=c['profile'])

            # Active pixels in alpha template
            active_mask = alpha_templ > 0.02
            if np.sum(active_mask) < 4:
                continue

            c_vals = crop[active_mask]
            a_vals = alpha_templ[active_mask]

            c_dev = c_vals - np.mean(c_vals)
            a_dev = a_vals - np.mean(a_vals)
            num = np.sum(c_dev * a_dev)
            denom = np.sqrt(np.sum(c_dev**2) * np.sum(a_dev**2)) + 1e-7
            ncc = float(num / denom)

            if ncc > best_score:
                best_score = ncc
                best_cand = {
                    "x": int(cx),
                    "y": int(cy),
                    "width": int(cw),
                    "height": int(ch),
                    "candidate_id": c['id'],
                    "profile": c['profile'],
                    "confidence": round(ncc, 4),
                    "margin_right": int(w - cx - cw),
                    "margin_bottom": int(h - cy - ch),
                    "alpha_gain": 1.0
                }

        # Also evaluate freeform ROI spatial & gradient scan in bottom-right corner to find global best match

        # Fallback 2: Freeform ROI spatial & gradient scan in bottom-right corner
        roi_sz = min(w, h, 380)
        roi_x, roi_y = w - roi_sz, h - roi_sz
        roi_gray = gray[roi_y:h, roi_x:w]

        grad_x = cv2.Sobel(roi_gray, cv2.CV_32F, 1, 0, ksize=3)
        grad_y = cv2.Sobel(roi_gray, cv2.CV_32F, 0, 1, ksize=3)
        roi_grad = cv2.magnitude(grad_x, grad_y)

        for size in [36, 44, 48, 72, 96, 128]:
            if size > roi_sz - 10:
                continue
            templ = self.get_alpha_map(size, size, "auto")
            t_gx = cv2.Sobel(templ, cv2.CV_32F, 1, 0, ksize=3)
            t_gy = cv2.Sobel(templ, cv2.CV_32F, 0, 1, ksize=3)
            t_grad = cv2.magnitude(t_gx, t_gy)

            res_gray = cv2.matchTemplate(roi_gray, templ, cv2.TM_CCOEFF_NORMED)
            res_grad = cv2.matchTemplate(roi_grad, t_grad, cv2.TM_CCOEFF_NORMED)
            combined = np.maximum(res_gray, res_gray * 0.45 + res_grad * 0.55)
            _, max_val, _, max_loc = cv2.minMaxLoc(combined)

            if max_val > best_score:
                best_score = float(max_val)
                ax = roi_x + max_loc[0]
                ay = roi_y + max_loc[1]
                best_cand = {
                    "x": int(ax),
                    "y": int(ay),
                    "width": int(size),
                    "height": int(size),
                    "candidate_id": f"freeform-{size}",
                    "profile": "auto",
                    "confidence": round(float(max_val), 4),
                    "margin_right": int(w - ax - size),
                    "margin_bottom": int(h - ay - size),
                    "alpha_gain": 1.0
                }

        if best_cand and best_cand["confidence"] >= min_confidence:
            best_cand["alpha_gain"] = self._optimize_alpha_gain(
                image,
                best_cand["x"],
                best_cand["y"],
                best_cand["width"],
                best_cand["height"],
                best_cand["profile"]
            )
            return best_cand

        return None

    def _optimize_alpha_gain(
        self,
        image: np.ndarray,
        x: int,
        y: int,
        width: int,
        height: int,
        profile: str
    ) -> float:
        """Finds optimal alpha gain that minimizes edge residual artifacts."""
        h, w = image.shape[:2]
        if x + width > w or y + height > h or x < 0 or y < 0:
            return 1.0

        crop = image[y:y+height, x:x+width]
        alpha = self.get_alpha_map(width, height, profile)

        best_gain = 1.0
        min_residual = float("inf")

        for gain in [0.65, 0.8, 0.9, 1.0, 1.1, 1.2, 1.35]:
            reconstructed = self.apply_reverse_alpha(crop, alpha, alpha_gain=gain)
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
        Exact Reverse Alpha Blending mathematical formula from GargantuaX:
        signalAlpha = max(0, |alpha| - ALPHA_NOISE_FLOOR) * alpha_gain
        if signalAlpha >= ALPHA_THRESHOLD:
            original = (watermarked - alpha * logo_value) / (1 - alpha)
        """
        if alpha_map.shape[:2] != crop.shape[:2]:
            alpha_map = cv2.resize(alpha_map, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_AREA)

        alpha_mag = np.abs(alpha_map)
        signal_alpha = np.maximum(0.0, alpha_mag - ALPHA_NOISE_FLOOR) * alpha_gain
        effective_alpha = np.minimum(alpha_mag * alpha_gain, MAX_ALPHA)

        denom = 1.0 - effective_alpha
        denom = np.maximum(denom, 0.01)

        result = crop.astype(np.float32).copy()
        mask = signal_alpha >= ALPHA_THRESHOLD

        for c in range(3):
            val = (crop[:, :, c].astype(np.float32) - effective_alpha * logo_value) / denom
            result[:, :, c] = np.where(mask, np.clip(np.round(val), 0, 255), crop[:, :, c])

        return result.astype(np.uint8)

    def remove_watermark_from_frame(
        self,
        frame: np.ndarray,
        position: Optional[Dict[str, Any]] = None,
        alpha_gain: float = 1.0
    ) -> Tuple[np.ndarray, Dict[str, Any]]:
        """
        Detects and removes Gemini / Veo watermark from a single frame using Reverse Alpha Blending.
        Returns: (cleaned_frame, detection_info)
        """
        h, w = frame.shape[:2]

        if position is None:
            detection = self.detect_watermark(frame)
            if not detection or detection["confidence"] < 0.22:
                # Default to bottom-right 720p/1080p catalog candidate
                scale = min(w / 1920.0, h / 1080.0)
                sz = int(round(72 * scale)) if (w > 1200 or h > 1200) else 48
                mg = int(round(96 * scale)) if sz >= 48 else 32
                position = {
                    "x": max(0, w - mg - sz),
                    "y": max(0, h - mg - sz),
                    "width": sz,
                    "height": sz,
                    "profile": "auto",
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
        profile = position.get("profile", "auto")

        # Boundary checks
        x = max(0, min(w - 1, x))
        y = max(0, min(h - 1, y))
        sw = max(1, min(w - x, sw))
        sh = max(1, min(h - y, sh))

        alpha_map = self.get_alpha_map(sw, sh, profile=profile)
        crop = frame[y:y+sh, x:x+sw]
        restored_crop = self.apply_reverse_alpha(crop, alpha_map, alpha_gain=gain)

        output_frame = frame.copy()
        output_frame[y:y+sh, x:x+sw] = restored_crop

        return output_frame, position

reverse_alpha_remover = ReverseAlphaRemover()
