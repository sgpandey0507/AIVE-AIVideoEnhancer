import logging
from typing import Optional, Tuple, List, Dict
import cv2
import numpy as np

logger = logging.getLogger("template_detector")

class TemplateMatchResult:
    def __init__(self, confidence: float, x: int, y: int, width: int, height: int, scale: float = 1.0):
        self.confidence = confidence
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.scale = scale

    def to_dict(self) -> Dict:
        return {
            "confidence": round(float(self.confidence), 4),
            "x": int(self.x),
            "y": int(self.y),
            "width": int(self.width),
            "height": int(self.height),
            "scale": round(float(self.scale), 3),
        }

class TemplateDetector:
    def __init__(self, template_img: np.ndarray):
        """
        Initializes detector with template image (BGR or BGRA).
        """
        self.has_alpha = False
        self.alpha_mask = None

        if len(template_img.shape) == 3 and template_img.shape[2] == 4:
            self.bgr_template = template_img[:, :, :3]
            alpha = template_img[:, :, 3]
            self.alpha_mask = np.where(alpha > 10, 255, 0).astype(np.uint8)
            self.has_alpha = True
        else:
            self.bgr_template = template_img

        self.gray_template = cv2.cvtColor(self.bgr_template, cv2.COLOR_BGR2GRAY)
        self.orig_h, self.orig_w = self.bgr_template.shape[:2]
        self.last_pos: Optional[Tuple[float, float, float, float]] = None

    def match(
        self,
        frame: np.ndarray,
        scales: List[float] = [0.8, 0.9, 1.0, 1.1, 1.2],
        search_roi: Optional[Tuple[int, int, int, int]] = None
    ) -> Optional[TemplateMatchResult]:
        """
        Performs multi-scale template matching across the frame or ROI.
        """
        frame_h, frame_w = frame.shape[:2]
        gray_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

        # Apply search ROI if specified
        roi_x, roi_y = 0, 0
        if search_roi is not None:
            rx, ry, rw, rh = search_roi
            rx = max(0, min(frame_w - 1, rx))
            ry = max(0, min(frame_h - 1, ry))
            rw = max(1, min(frame_w - rx, rw))
            rh = max(1, min(frame_h - ry, rh))
            gray_frame = gray_frame[ry:ry + rh, rx:rx + rw]
            roi_x, roi_y = rx, ry

        best_val = -1.0
        best_loc = (0, 0)
        best_scale = 1.0
        best_w, best_h = self.orig_w, self.orig_h

        for scale in scales:
            sw = int(self.orig_w * scale)
            sh = int(self.orig_h * scale)

            if sw > gray_frame.shape[1] or sh > gray_frame.shape[0] or sw < 10 or sh < 10:
                continue

            resized_templ = cv2.resize(self.gray_template, (sw, sh), interpolation=cv2.INTER_AREA)
            templ_std = np.std(resized_templ)
            use_sqdiff = (self.has_alpha and self.alpha_mask is not None and not np.all(self.alpha_mask == 255)) or (templ_std < 1.0)

            if use_sqdiff:
                if self.has_alpha and self.alpha_mask is not None:
                    resized_mask = cv2.resize(self.alpha_mask, (sw, sh), interpolation=cv2.INTER_NEAREST)
                    res = cv2.matchTemplate(gray_frame, resized_templ, cv2.TM_SQDIFF_NORMED, mask=resized_mask)
                else:
                    res = cv2.matchTemplate(gray_frame, resized_templ, cv2.TM_SQDIFF_NORMED)
                min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(res)
                score = 1.0 - min_val  # Convert normalized SQDIFF (0=perfect) to score (1=perfect)
                loc = min_loc
            else:
                res = cv2.matchTemplate(gray_frame, resized_templ, cv2.TM_CCOEFF_NORMED)
                min_val, max_val, min_loc, max_loc = cv2.minMaxLoc(res)
                score = max_val
                loc = max_loc

            if score > best_val:
                best_val = score
                best_loc = loc
                best_scale = scale
                best_w = sw
                best_h = sh

        if best_val < 0.35:
            return None

        # Absolute coordinates
        final_x = roi_x + best_loc[0]
        final_y = roi_y + best_loc[1]

        # Temporal smoothing
        if self.last_pos is not None:
            lx, ly, lw, lh = self.last_pos
            smooth_alpha = 0.75  # 75% new, 25% previous
            final_x = int(smooth_alpha * final_x + (1 - smooth_alpha) * lx)
            final_y = int(smooth_alpha * final_y + (1 - smooth_alpha) * ly)
            best_w = int(smooth_alpha * best_w + (1 - smooth_alpha) * lw)
            best_h = int(smooth_alpha * best_h + (1 - smooth_alpha) * lh)

        self.last_pos = (final_x, final_y, best_w, best_h)

        return TemplateMatchResult(
            confidence=best_val,
            x=final_x,
            y=final_y,
            width=best_w,
            height=best_h,
            scale=best_scale
        )
