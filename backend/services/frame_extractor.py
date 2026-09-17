import logging
import os
import subprocess
from pathlib import Path
from typing import Optional, List, Tuple
import cv2
import numpy as np

from backend.config import FFMPEG_PATH
from backend.models.job_models import VideoMetadata

logger = logging.getLogger("frame_extractor")

class FrameExtractor:
    @staticmethod
    def extract_single_frame(
        video_path: Path,
        timestamp_sec: Optional[float] = None,
        frame_idx: Optional[int] = None,
        fps: float = 30.0
    ) -> np.ndarray:
        """
        Extracts a single frame from video at the requested timestamp or frame index.
        Returns BGR numpy image array.
        """
        if timestamp_sec is None and frame_idx is not None:
            timestamp_sec = frame_idx / fps

        if timestamp_sec is None:
            timestamp_sec = 0.0

        # Use OpenCV VideoCapture with fallback to FFmpeg for fast seeking
        cap = cv2.VideoCapture(str(video_path))
        if not cap.isOpened():
            raise RuntimeError(f"Could not open video file: {video_path}")

        try:
            if frame_idx is not None:
                cap.set(cv2.CAP_PROP_POS_FRAMES, frame_idx)
            else:
                cap.set(cv2.CAP_PROP_POS_MSEC, timestamp_sec * 1000.0)

            ret, frame = cap.read()
            if ret and frame is not None:
                return frame
        finally:
            cap.release()

        # Fallback: FFmpeg pipe
        cmd = [
            FFMPEG_PATH,
            "-ss", str(max(0.0, timestamp_sec)),
            "-i", str(video_path),
            "-vframes", "1",
            "-f", "image2pipe",
            "-vcodec", "png",
            "-"
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if res.returncode != 0 or not res.stdout:
            raise RuntimeError(f"FFmpeg single frame extraction failed: {res.stderr.decode('utf-8', errors='ignore')}")

        img_array = np.frombuffer(res.stdout, dtype=np.uint8)
        frame = cv2.imdecode(img_array, cv2.IMREAD_COLOR)
        if frame is None:
            raise RuntimeError(f"Failed to decode frame from FFmpeg output at {timestamp_sec}s")
        return frame

    @staticmethod
    def extract_all_frames(
        video_path: Path,
        output_dir: Path,
        start_frame: int = 0,
        end_frame: Optional[int] = None,
        fps: Optional[float] = None,
    ) -> List[Path]:
        """
        Extracts frame sequence losslessly as PNGs into output_dir.
        Returns sorted list of extracted frame paths.
        """
        output_dir.mkdir(parents=True, exist_ok=True)
        frame_pattern = output_dir / "frame_%06d.png"

        cmd = [FFMPEG_PATH, "-y", "-i", str(video_path)]

        # If sub-range requested
        if start_frame > 0 or end_frame is not None:
            if fps and fps > 0:
                ss = start_frame / fps
                cmd = [FFMPEG_PATH, "-y", "-ss", str(ss), "-i", str(video_path)]
                if end_frame is not None:
                    duration = (end_frame - start_frame + 1) / fps
                    cmd.extend(["-t", str(duration)])

        cmd.extend([
            "-start_number", str(start_frame),
            "-vsync", "0",
            str(frame_pattern)
        ])

        logger.info(f"Extracting frames: {' '.join(cmd)}")
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if res.returncode != 0:
            logger.warning(f"FFmpeg frame extraction warning/error: {res.stderr}")

        # Gather extracted frames
        frame_paths = sorted(output_dir.glob("frame_*.png"))
        return frame_paths

