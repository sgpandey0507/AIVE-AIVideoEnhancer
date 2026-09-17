import logging
import subprocess
from pathlib import Path
from typing import Optional

from backend.config import FFMPEG_PATH
from backend.models.job_models import VideoMetadata
from backend.services.video_resolution_policy import VideoResolutionPolicy
from backend.services.quality_presets import QualityPresetEngine
from backend.services.audio_policy import AudioExportPolicy

logger = logging.getLogger("export_service")

class ExportService:
    @staticmethod
    def export_video(
        frames_dir: Path,
        original_video_path: Path,
        output_path: Path,
        metadata: VideoMetadata,
        resolution: str = "original",
        scaler: str = "lanczos",
        sharpen: bool = False,
        sharpen_strength: float = 0.25,
        codec: Optional[str] = None,
        quality_preset: str = "high",
        crf: Optional[int] = None,
        start_frame: int = 0,
        frame_pattern: str = "frame_%06d.png"
    ) -> Path:
        """
        Reassembles processed frames into final video with deterministic scaling,
        quality preset encoding, and lossless audio preservation.
        """
        output_path.parent.mkdir(parents=True, exist_ok=True)
        input_pattern = str(frames_dir / frame_pattern)

        # Calculate target dimensions
        target_w, target_h = VideoResolutionPolicy.calculate_target_dimensions(
            metadata.width, metadata.height, resolution
        )

        # Build in-flight video filter chain
        vf_chain = VideoResolutionPolicy.build_video_filter_chain(
            metadata.width, metadata.height, target_w, target_h, scaler, sharpen, sharpen_strength
        )

        # Build encoder arguments
        encoder_args, resolved_codec = QualityPresetEngine.get_encoder_args(
            codec_choice=codec or "auto",
            preset_choice=quality_preset or "high",
            width=target_w,
            height=target_h,
            fps=metadata.fps,
            crf_override=crf,
            color_metadata=metadata.color
        )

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
            if start_frame > 0:
                ss = start_frame / metadata.fps
                cmd.extend(["-ss", str(ss), "-i", str(original_video_path)])
            else:
                cmd.extend(["-i", str(original_video_path)])

        if vf_chain:
            cmd.extend(["-vf", vf_chain])

        cmd.extend(encoder_args)

        if has_audio:
            first_audio = metadata.audio_streams[0] if metadata.audio_streams else None
            policy = AudioExportPolicy.resolve_audio_export_policy(
                input_audio_codec=first_audio.codec_name if first_audio else None,
                output_container=output_path.suffix.lstrip(".") or "mp4",
                channels=first_audio.channels if (first_audio and first_audio.channels) else 2,
                sample_rate=first_audio.sample_rate if (first_audio and first_audio.sample_rate) else 48000
            )
            cmd.extend([
                "-map", "0:v:0",
                "-map", "1:a:0?",
            ])
            cmd.extend(policy.ffmpeg_args)
            cmd.extend([
                "-avoid_negative_ts", "make_zero",
                "-shortest"
            ])
        else:
            cmd.extend([
                "-map", "0:v:0"
            ])

        cmd.append(str(output_path))

        logger.info(f"Exporting video: {' '.join(cmd)}")
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        if res.returncode != 0:
            logger.warning(f"Primary export failed: {res.stderr}. Retrying with AAC fallback...")
            if has_audio:
                fallback_cmd = [
                    FFMPEG_PATH, "-y",
                    "-framerate", str(metadata.fps),
                    "-start_number", str(start_frame),
                    "-i", input_pattern,
                    "-i", str(original_video_path),
                ]
                if vf_chain:
                    fallback_cmd.extend(["-vf", vf_chain])
                fallback_cmd.extend(encoder_args)
                fallback_cmd.extend([
                    "-map", "0:v:0",
                    "-map", "1:a:0?",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-avoid_negative_ts", "make_zero",
                    "-shortest",
                    str(output_path)
                ])
                res2 = subprocess.run(fallback_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                if res2.returncode != 0:
                    raise RuntimeError(f"Export reassembly failed: {res2.stderr}")
            else:
                raise RuntimeError(f"Export reassembly failed: {res.stderr}")

        if not output_path.exists() or output_path.stat().st_size == 0:
            raise RuntimeError("Export failed: Output file not created or empty")

        return output_path
