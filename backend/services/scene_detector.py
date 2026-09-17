import logging
from typing import List, Set
import cv2
import numpy as np

logger = logging.getLogger("scene_detector")

class SceneDetector:
    @staticmethod
    def detect_scene_cuts(
        frames: List[np.ndarray],
        threshold: float = 0.55
    ) -> Set[int]:
        """
        Detects abrupt scene cuts across a sequence of frames.
        Returns a set of frame indices corresponding to the start of new scenes.
        """
        scene_cuts = set()
        if len(frames) < 2:
            return scene_cuts

        prev_hist = None

        for idx, frame in enumerate(frames):
            # Convert to HSV and downscale for speed
            small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
            hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
            # Compute 2D Hue-Saturation histogram
            hist = cv2.calcHist([hsv], [0, 1], None, [16, 16], [0, 180, 0, 256])
            cv2.normalize(hist, hist, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)

            if prev_hist is not None:
                # Compare histograms using correlation (1.0 = identical, < 0.5 = big difference)
                correlation = cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CORREL)
                if correlation < threshold:
                    logger.info(f"Scene cut detected at frame {idx} (correlation: {correlation:.3f})")
                    scene_cuts.add(idx)

            prev_hist = hist

        return scene_cuts

    @staticmethod
    def is_scene_cut(frame_a: np.ndarray, frame_b: np.ndarray, threshold: float = 0.55) -> bool:
        """Checks if there is a scene cut between two adjacent frames."""
        small_a = cv2.resize(frame_a, (160, 90), interpolation=cv2.INTER_AREA)
        small_b = cv2.resize(frame_b, (160, 90), interpolation=cv2.INTER_AREA)

        hsv_a = cv2.cvtColor(small_a, cv2.COLOR_BGR2HSV)
        hsv_b = cv2.cvtColor(small_b, cv2.COLOR_BGR2HSV)

        hist_a = cv2.calcHist([hsv_a], [0, 1], None, [16, 16], [0, 180, 0, 256])
        hist_b = cv2.calcHist([hsv_b], [0, 1], None, [16, 16], [0, 180, 0, 256])
        cv2.normalize(hist_a, hist_a, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)
        cv2.normalize(hist_b, hist_b, alpha=0, beta=1, norm_type=cv2.NORM_MINMAX)

        correlation = cv2.compareHist(hist_a, hist_b, cv2.HISTCMP_CORREL)
        return correlation < threshold

