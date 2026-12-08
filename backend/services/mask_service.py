import base64
import io
import math
from typing import Tuple, Optional, List
import cv2
import numpy as np
from PIL import Image

from backend.models.job_models import MaskGeometry, RectSelection, BrushStroke

class MaskService:
    @staticmethod
    def create_mask_from_geometry(
        geometry: MaskGeometry,
        frame_shape: Tuple[int, int],  # (height, width)
        reference_frame: Optional[np.ndarray] = None
    ) -> np.ndarray:
        """
        Creates a uint8 binary mask (0 = background, 255 = inpaint region)
        from MaskGeometry, applying dilation, feathering, and semi-transparent ghost suppression.
        """
        h, w = frame_shape[:2]
        mask = np.zeros((h, w), dtype=np.uint8)

        # 1. Custom base64 raster mask from Canvas if provided
        if geometry.custom_mask_data_url:
            try:
                header, encoded = geometry.custom_mask_data_url.split(",", 1)
                data = base64.b64decode(encoded)
                pil_img = Image.open(io.BytesIO(data)).convert("L")
                pil_img = pil_img.resize((w, h), Image.Resampling.NEAREST)
                raw_mask = np.array(pil_img, dtype=np.uint8)
                mask = np.where(raw_mask > 20, 255, 0).astype(np.uint8)
            except Exception as e:
                # fallback to parametric geometric primitives
                pass

        # 2. Rect selection
        if geometry.rect is not None:
            r = geometry.rect
            rx = int(max(0, min(w - 1, r.x)))
            ry = int(max(0, min(h - 1, r.y)))
            rw = int(max(1, min(w - rx, r.width)))
            rh = int(max(1, min(h - ry, r.height)))
            cv2.rectangle(mask, (rx, ry), (rx + rw, ry + rh), 255, -1)

        # 3. Polygon selection
        if geometry.polygon_points and len(geometry.polygon_points) >= 3:
            pts = np.array(geometry.polygon_points, dtype=np.int32)
            pts[:, 0] = np.clip(pts[:, 0], 0, w - 1)
            pts[:, 1] = np.clip(pts[:, 1], 0, h - 1)
            cv2.fillPoly(mask, [pts], 255)

        # 4. Brush strokes
        if geometry.brush_strokes:
            for stroke in geometry.brush_strokes:
                color = 0 if stroke.is_erase else 255
                radius = int(max(1, stroke.radius))
                points = stroke.points
                if not points:
                    continue
                if len(points) == 1:
                    cv2.circle(mask, (int(points[0][0]), int(points[0][1])), radius, color, -1)
                else:
                    for i in range(len(points) - 1):
                        p1 = (int(points[i][0]), int(points[i][1]))
                        p2 = (int(points[i + 1][0]), int(points[i + 1][1]))
                        cv2.line(mask, p1, p2, color, thickness=radius * 2)
                        cv2.circle(mask, p2, radius, color, -1)

        # 5. Semi-transparent overlay ghost suppression & edge detection
        if (geometry.semi_transparent or geometry.ghost_suppression) and reference_frame is not None:
            mask = MaskService.suppress_ghosting(reference_frame, mask)

        # 6. Adaptive Dilation
        diag = math.sqrt(w * w + h * h)
        scale_factor = diag / 1400.0  # Normalized to ~1080p
        effective_dilation = int(round(geometry.dilation_px * scale_factor))
        effective_dilation = max(2, effective_dilation)

        if effective_dilation > 0:
            kernel = cv2.getStructuringElement(
                cv2.MORPH_ELLIPSE,
                (effective_dilation * 2 + 1, effective_dilation * 2 + 1)
            )
            mask = cv2.dilate(mask, kernel, iterations=1)

        return mask

    @staticmethod
    def suppress_ghosting(image: np.ndarray, initial_mask: np.ndarray) -> np.ndarray:
        """
        Expands the mask boundary to capture semi-transparent drop-shadows,
        watermark halos, and gradient transitions around the mask.
        """
        h, w = initial_mask.shape
        if not np.any(initial_mask):
            return initial_mask

        # Compute gradient magnitude of the original frame
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if len(image.shape) == 3 else image
        grad_x = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        grad_y = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        grad_mag = cv2.magnitude(grad_x, grad_y)
        grad_mag = cv2.normalize(grad_mag, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)

        # Outer ring boundary around initial mask
        outer_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
        dilated = cv2.dilate(initial_mask, outer_kernel)
        border_region = cv2.subtract(dilated, initial_mask)

        # High gradient areas within border region (e.g. edge artifacts / halos)
        halo_edges = cv2.bitwise_and(grad_mag, grad_mag, mask=border_region)
        _, ghost_mask = cv2.threshold(halo_edges, 35, 255, cv2.THRESH_BINARY)

        # Merge ghost pixels with initial mask
        combined = cv2.bitwise_or(initial_mask, ghost_mask)
        # Close small gaps
        close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        refined_mask = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, close_kernel)
        return refined_mask

    @staticmethod
    def apply_feathering(mask: np.ndarray, feather_px: int) -> np.ndarray:
        """
        Applies smooth Gaussian blur to edges of binary mask,
        returning float32 alpha mask [0.0, 1.0].
        """
        if feather_px <= 0:
            return (mask > 0).astype(np.float32)

        ksize = feather_px * 2 + 1
        blurred = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (ksize, ksize), 0)
        return np.clip(blurred, 0.0, 1.0)

    @staticmethod
    def get_mask_bounding_box(
        mask: np.ndarray,
        padding_ratio: float = 0.5,
        min_padding_px: int = 20
    ) -> Tuple[int, int, int, int]:
        """
        Computes bounding box (x, y, w, h) around mask with contextual padding.
        """
        h, w = mask.shape[:2]
        pts = cv2.findNonZero(mask)
        if pts is None:
            return (0, 0, w, h)

        x, y, bw, bh = cv2.boundingRect(pts)
        pad_x = max(min_padding_px, int(bw * padding_ratio))
        pad_y = max(min_padding_px, int(bh * padding_ratio))

        x1 = max(0, x - pad_x)
        y1 = max(0, y - pad_y)
        x2 = min(w, x + bw + pad_x)
        y2 = min(h, y + bh + pad_y)

        return (x1, y1, x2 - x1, y2 - y1)

