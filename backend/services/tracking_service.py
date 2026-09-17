import logging
from abc import ABC, abstractmethod
from typing import Tuple, Optional
import cv2
import numpy as np

logger = logging.getLogger("tracking_service")

class BaseTracker(ABC):
    @abstractmethod
    def track(
        self,
        prev_frame: np.ndarray,
        curr_frame: np.ndarray,
        prev_mask: np.ndarray
    ) -> np.ndarray:
        """
        Propagates mask from previous frame to current frame.
        Returns uint8 binary mask of the current frame.
        """
        pass

class StaticTracker(BaseTracker):
    """
    Optimized for fixed overlays.
    Reuses geometric mask, but tests ±3-5px micro-alignment to compensate for
    compression movement, subtle frame jitter, or small camera vibrations.
    """
    def __init__(self, search_window_px: int = 4):
        self.search_window = search_window_px

    def track(
        self,
        prev_frame: np.ndarray,
        curr_frame: np.ndarray,
        prev_mask: np.ndarray
    ) -> np.ndarray:
        h, w = prev_frame.shape[:2]
        pts = cv2.findNonZero(prev_mask)
        if pts is None:
            return prev_mask.copy()

        x, y, bw, bh = cv2.boundingRect(pts)

        # Context ROI around the mask
        pad = self.search_window * 2
        rx = max(0, x - pad)
        ry = max(0, y - pad)
        rw = min(w - rx, bw + pad * 2)
        rh = min(h - ry, bh + pad * 2)

        prev_roi = cv2.cvtColor(prev_frame[ry:ry + rh, rx:rx + rw], cv2.COLOR_BGR2GRAY)
        curr_roi = cv2.cvtColor(curr_frame[ry:ry + rh, rx:rx + rw], cv2.COLOR_BGR2GRAY)

        if prev_roi.shape != curr_roi.shape or prev_roi.size == 0:
            return prev_mask.copy()

        # Phase correlation for subpixel translation
        try:
            (dx, dy), response = cv2.phaseCorrelate(
                prev_roi.astype(np.float32),
                curr_roi.astype(np.float32)
            )

            # If displacement is small and confident, shift mask slightly
            if response > 0.3 and (abs(dx) <= self.search_window and abs(dy) <= self.search_window):
                M = np.float32([[1, 0, dx], [0, 1, dy]])
                shifted_mask = cv2.warpAffine(prev_mask, M, (w, h), flags=cv2.INTER_NEAREST)
                return shifted_mask
        except Exception as e:
            logger.debug(f"Static micro-alignment fallback: {e}")

        return prev_mask.copy()

class OpticalFlowTracker(BaseTracker):
    """
    Tracks moving mask using dense Farneback optical flow.
    """
    def __init__(self):
        self.prev_gray: Optional[np.ndarray] = None

    def track(
        self,
        prev_frame: np.ndarray,
        curr_frame: np.ndarray,
        prev_mask: np.ndarray
    ) -> np.ndarray:
        h, w = curr_frame.shape[:2]
        prev_gray = cv2.cvtColor(prev_frame, cv2.COLOR_BGR2GRAY)
        curr_gray = cv2.cvtColor(curr_frame, cv2.COLOR_BGR2GRAY)

        # Compute dense optical flow
        flow = cv2.calcOpticalFlowFarneback(
            prev_gray, curr_gray, None,
            pyr_scale=0.5, levels=3, winsize=15,
            iterations=3, poly_n=5, poly_sigma=1.2, flags=0
        )

        # Warp mask using optical flow vectors
        map_x = np.tile(np.arange(w, dtype=np.float32), (h, 1)) - flow[:, :, 0]
        map_y = np.tile(np.arange(h, dtype=np.float32).reshape(-1, 1), (1, w)) - flow[:, :, 1]

        warped_mask = cv2.remap(
            prev_mask, map_x, map_y,
            interpolation=cv2.INTER_NEAREST,
            borderMode=cv2.BORDER_CONSTANT, borderValue=0
        )

        # Clean up noise
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        cleaned = cv2.morphologyEx(warped_mask, cv2.MORPH_CLOSE, kernel)
        return cleaned

class TrackingService:
    @staticmethod
    def get_tracker(object_type: str) -> BaseTracker:
        if object_type.upper() == "MOVING":
            return OpticalFlowTracker()
        return StaticTracker()

