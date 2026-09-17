import json
import logging
import math
import os
import shutil
import subprocess
from pathlib import Path
from typing import Dict, Any, Optional

from backend.config import FFPROBE_PATH, TEMP_DIR
from backend.models.job_models import VideoMetadata, AudioStreamInfo

logger = logging.getLogger("video_service")

class VideoService:
    @staticmethod
    def probe_video(file_path: Path, video_id: str) -> VideoMetadata:
        """Analyzes video file using ffprobe and extracts comprehensive metadata."""
        if not file_path.exists():
            raise FileNotFoundError(f"Video file not found: {file_path}")

        cmd = [
            FFPROBE_PATH,
            "-v", "quiet",
            "-print_format", "json",
            "-show_format",
            "-show_streams",
            str(file_path),
        ]

        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"ffprobe failed: {res.stderr}")

        data = json.loads(res.stdout)
        streams = data.get("streams", [])
        format_info = data.get("format", {})

        video_stream = None
        audio_streams = []

        for s in streams:
            codec_type = s.get("codec_type")
            if codec_type == "video" and video_stream is None:
                video_stream = s
            elif codec_type == "audio":
                audio_streams.append(
                    AudioStreamInfo(
                        index=s.get("index", 0),
                        codec_name=s.get("codec_name", "unknown"),
                        channels=s.get("channels"),
                        sample_rate=int(s.get("sample_rate", 0)) if s.get("sample_rate") else None,
                        bit_rate=int(s.get("bit_rate", 0)) if s.get("bit_rate") else None,
                    )
                )

        if not video_stream:
            raise ValueError(f"No video stream found in file: {file_path}")

        # Parse FPS
        fps_str = video_stream.get("r_frame_rate", "30/1")
        if "/" in fps_str:
            num, den = fps_str.split("/")
            fps = float(num) / float(den) if float(den) != 0 else 30.0
        else:
            fps = float(fps_str) if fps_str else 30.0

        if fps <= 0 or math.isnan(fps):
            fps = 30.0

        # Parse Dimensions
        width = int(video_stream.get("width", 0))
        height = int(video_stream.get("height", 0))

        # Parse Duration
        duration_val = video_stream.get("duration") or format_info.get("duration")
        duration = float(duration_val) if duration_val else 0.0

        # Parse Total Frames
        nb_frames = video_stream.get("nb_frames")
        if nb_frames and nb_frames.isdigit() and int(nb_frames) > 0:
            total_frames = int(nb_frames)
        elif duration > 0:
            total_frames = int(round(duration * fps))
        else:
            total_frames = 0

        # Parse Rotation
        rotation = 0
        tags = video_stream.get("tags", {})
        if "rotate" in tags:
            try:
                rotation = int(tags["rotate"])
            except ValueError:
                rotation = 0
        for side_data in video_stream.get("side_data_list", []):
            if "rotation" in side_data:
                try:
                    rotation = int(side_data["rotation"])
                except ValueError:
                    pass

        # Parse Pixel Format & Codec
        pixel_format = video_stream.get("pix_fmt", "yuv420p")
        codec = video_stream.get("codec_name", "unknown")
        size_bytes = int(format_info.get("size", file_path.stat().st_size))

        return VideoMetadata(
            video_id=video_id,
            filename=file_path.name,
            file_path=str(file_path),
            codec=codec,
            width=width,
            height=height,
            fps=round(fps, 3),
            duration=round(duration, 3),
            total_frames=total_frames,
            audio_streams=audio_streams,
            rotation=rotation,
            pixel_format=pixel_format,
            size_bytes=size_bytes,
        )

    @staticmethod
    def check_disk_space(required_mb: float, target_dir: Path = TEMP_DIR) -> bool:
        """Verifies if sufficient disk space is available."""
        total, used, free = shutil.disk_usage(target_dir)
        free_mb = free / (1024 * 1024)
        return free_mb >= required_mb

