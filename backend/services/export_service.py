import logging
import subprocess
from pathlib import Path
from typing import Optional

from backend.config import FFMPEG_PATH, HAS_VIDEOTOOLBOX
from backend.models.job_models import VideoMetadata

logger = logging.getLogger("export_service")

class ExportService:
    @staticmethod
    def export_video(
        frames_dir: Path,
        original_video_path: Path,
        output_path: Path,
        metadata: VideoMetadata,
        resolution: str = "original",
        codec: Optional[str] = None,
        start_frame: int = 0,
        frame_pattern: str = "frame_%06d.png"
    ) -> Path:
        """
        Reassembles processed frames into MP4 with original audio remuxed.
        """
        output_path.parent.mkdir(parents=True, exist_ok=True)
        input_pattern = str(frames_dir / frame_pattern)

        # Determine target resolution filter
        scale_filter = []
        if resolution == "1080p":
            scale_filter = ["-vf", "scale=-2:1080"]
        elif resolution == "720p":
            scale_filter = ["-vf", "scale=-2:720"]

        # Determine encoder
        if codec is None:
            codec = "h264_videotoolbox" if HAS_VIDEOTOOLBOX else "libx264"

        # Check if original video has audio streams
        has_audio = len(metadata.audio_streams) > 0

        # Build FFmpeg command
        cmd = [
            FFMPEG_PATH, "-y",
            "-framerate", str(metadata.fps),
            "-start_number", str(start_frame),
            "-i", input_pattern,
        ]

        if has_audio:
            # Add original video as audio input
            if start_frame > 0:
                ss = start_frame / metadata.fps
                cmd.extend(["-ss", str(ss), "-i", str(original_video_path)])
            else:
                cmd.extend(["-i", str(original_video_path)])

        # Video encoding settings
        if codec == "h264_videotoolbox":
            cmd.extend([
                "-c:v", "h264_videotoolbox",
                "-b:v", "12M",
                "-pix_fmt", "yuv420p",
            ])
        else:
            cmd.extend([
                "-c:v", "libx264",
                "-crf", "18",
                "-preset", "medium",
                "-pix_fmt", "yuv420p",
            ])

        if scale_filter:
            cmd.extend(scale_filter)

        if has_audio:
            # Map video from input 0 and audio from input 1
            cmd.extend([
                "-map", "0:v:0",
                "-map", "1:a:0?",
                "-c:a", "copy",
                "-shortest"
            ])
        else:
            cmd.extend([
                "-map", "0:v:0"
            ])

        cmd.append(str(output_path))

        logger.info(f"Reassembling video: {' '.join(cmd)}")
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        if res.returncode != 0:
            logger.warning(f"Primary export with audio copy failed: {res.stderr}. Retrying with AAC audio re-encode...")
            # Fallback if audio copy failed (e.g. incompatible stream or container mismatch)
            if has_audio:
                fallback_cmd = [
                    FFMPEG_PATH, "-y",
                    "-framerate", str(metadata.fps),
                    "-start_number", str(start_frame),
                    "-i", input_pattern,
                    "-i", str(original_video_path),
                    "-c:v", "libx264",
                    "-crf", "18",
                    "-pix_fmt", "yuv420p",
                    "-map", "0:v:0",
                    "-map", "1:a:0?",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-shortest",
                    str(output_path)
                ]
                res2 = subprocess.run(fallback_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                if res2.returncode != 0:
                    raise RuntimeError(f"Export reassembly failed: {res2.stderr}")
            else:
                raise RuntimeError(f"Export reassembly failed: {res.stderr}")

        if not output_path.exists() or output_path.stat().st_size == 0:
            raise RuntimeError("Export failed: Output file not created or empty")

        return output_path

