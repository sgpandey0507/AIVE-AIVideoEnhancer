import json
import logging
import math
import os
import shutil
import subprocess
from pathlib import Path
from typing import Dict, Any, Optional, List, Tuple

from backend.config import FFPROBE_PATH, TEMP_DIR
from backend.models.job_models import (
    VideoMetadata, AudioStreamInfo, ColorMetadata,
    VideoStreamDetailedInfo, AudioStreamDetailedInfo, MediaAnalysis,
    HDRStatusInfo, AudioExecutionStatus
)
from backend.services.hdr_guard import HDRGuard
from backend.services.audio_policy import AudioExportPolicy

logger = logging.getLogger("video_service")

class VideoService:
    @staticmethod
    def _parse_aspect_ratio(w: int, h: int, dar_str: Optional[str] = None) -> Tuple[str, str]:
        """
        Returns (display_aspect_ratio_str, aspect_ratio_category)
        Categories: 16:9, 9:16, 1:1, 4:3, 21:9, Custom
        """
        if w <= 0 or h <= 0:
            return ("16:9", "16:9")

        ratio = w / float(h)

        if abs(ratio - (16.0 / 9.0)) < 0.05:
            return ("16:9", "16:9")
        elif abs(ratio - (9.0 / 16.0)) < 0.05:
            return ("9:16", "9:16")
        elif abs(ratio - 1.0) < 0.05:
            return ("1:1", "1:1")
        elif abs(ratio - (4.0 / 3.0)) < 0.05:
            return ("4:3", "4:3")
        elif abs(ratio - (3.0 / 4.0)) < 0.05:
            return ("3:4", "3:4")
        elif abs(ratio - (21.0 / 9.0)) < 0.10 or abs(ratio - 2.39) < 0.10 or abs(ratio - 2.35) < 0.10:
            return ("21:9", "21:9")
        else:
            # Simplify GCD
            gcd_val = math.gcd(w, h)
            simplified = f"{w // gcd_val}:{h // gcd_val}" if gcd_val > 1 else f"{w}:{h}"
            return (simplified, "Custom")

    @staticmethod
    def _parse_fps(fps_str: Optional[str]) -> float:
        if not fps_str:
            return 30.0
        try:
            if "/" in fps_str:
                num, den = fps_str.split("/")
                return float(num) / float(den) if float(den) != 0 else 30.0
            return float(fps_str)
        except Exception:
            return 30.0

    @staticmethod
    def probe_video(file_path: Path, video_id: str, run_quality_analysis: bool = False) -> VideoMetadata:
        """Analyzes video file using ffprobe and extracts comprehensive media and color metadata."""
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

        video_stream_raw = None
        audio_streams_raw = []

        for s in streams:
            codec_type = s.get("codec_type")
            if codec_type == "video" and video_stream_raw is None:
                video_stream_raw = s
            elif codec_type == "audio":
                audio_streams_raw.append(s)

        if not video_stream_raw:
            raise ValueError(f"No video stream found in file: {file_path}")

        # Dimensions
        width = int(video_stream_raw.get("width", 0))
        height = int(video_stream_raw.get("height", 0))

        # FPS & VFR Detection
        r_fps_str = video_stream_raw.get("r_frame_rate", "30/1")
        avg_fps_str = video_stream_raw.get("avg_frame_rate", "30/1")
        r_fps = VideoService._parse_fps(r_fps_str)
        avg_fps = VideoService._parse_fps(avg_fps_str)
        fps = avg_fps if avg_fps > 0 else (r_fps if r_fps > 0 else 30.0)
        is_vfr = abs(r_fps - avg_fps) > 0.05 and avg_fps > 0 and r_fps > 0

        # Duration & Total Frames
        duration_val = video_stream_raw.get("duration") or format_info.get("duration")
        duration = float(duration_val) if duration_val else 0.0

        nb_frames = video_stream_raw.get("nb_frames")
        if nb_frames and str(nb_frames).isdigit() and int(nb_frames) > 0:
            total_frames = int(nb_frames)
        elif duration > 0:
            total_frames = int(round(duration * fps))
        else:
            total_frames = 0

        # Rotation
        rotation = 0
        tags = video_stream_raw.get("tags", {})
        if "rotate" in tags:
            try:
                rotation = int(tags["rotate"])
            except ValueError:
                rotation = 0
        for side_data in video_stream_raw.get("side_data_list", []):
            if "rotation" in side_data:
                try:
                    rotation = int(side_data["rotation"])
                except ValueError:
                    pass

        # Pixel format and bit depth
        pixel_format = video_stream_raw.get("pix_fmt", "yuv420p")
        bit_depth = 8
        if "10" in pixel_format or "p10" in pixel_format:
            bit_depth = 10
        elif "12" in pixel_format or "p12" in pixel_format:
            bit_depth = 12
        elif video_stream_raw.get("bits_per_raw_sample"):
            try:
                bit_depth = int(video_stream_raw["bits_per_raw_sample"])
            except ValueError:
                bit_depth = 8

        # Color characteristics
        color_space = video_stream_raw.get("color_space") or "bt709"
        color_primaries = video_stream_raw.get("color_primaries") or "bt709"
        color_transfer = video_stream_raw.get("color_transfer") or video_stream_raw.get("color_trc") or "bt709"
        matrix_coefficients = video_stream_raw.get("matrix_coefficients") or "bt709"
        color_range = video_stream_raw.get("color_range") or "tv"

        # HDR Detection & Safety Classification
        hdr_status = HDRGuard.detect_hdr(
            color_primaries=color_primaries,
            color_transfer=color_transfer,
            matrix_coefficients=matrix_coefficients,
            bit_depth=bit_depth,
            pixel_format=pixel_format,
            side_data_list=video_stream_raw.get("side_data_list", [])
        )
        if hdr_status.hdr_type in ["PQ", "HDR10"]:
            hdr_format = "HDR10"
        elif hdr_status.hdr_type:
            hdr_format = hdr_status.hdr_type
        elif hdr_status.is_hdr:
            hdr_format = "HDR"
        else:
            hdr_format = "SDR"

        color_meta = ColorMetadata(
            color_space=color_space,
            color_primaries=color_primaries,
            color_transfer=color_transfer,
            matrix_coefficients=matrix_coefficients,
            color_range="pc" if color_range in ["pc", "full", "jpeg"] else "tv",
            bit_depth=hdr_status.bit_depth,
            chroma_subsampling=pixel_format,
            hdr_format=hdr_format
        )

        dar_str, aspect_category = VideoService._parse_aspect_ratio(width, height, video_stream_raw.get("display_aspect_ratio"))

        # Detailed Video Stream Info
        v_detailed = VideoStreamDetailedInfo(
            index=int(video_stream_raw.get("index", 0)),
            codec_name=video_stream_raw.get("codec_name", "h264"),
            codec_long_name=video_stream_raw.get("codec_long_name"),
            profile=video_stream_raw.get("profile"),
            level=int(video_stream_raw["level"]) if "level" in video_stream_raw and str(video_stream_raw["level"]).isdigit() else None,
            width=width,
            height=height,
            display_aspect_ratio=dar_str,
            sample_aspect_ratio=video_stream_raw.get("sample_aspect_ratio", "1:1"),
            fps=round(fps, 3),
            r_frame_rate=r_fps_str,
            avg_frame_rate=avg_fps_str,
            is_vfr=is_vfr,
            bit_rate=int(video_stream_raw["bit_rate"]) if "bit_rate" in video_stream_raw and str(video_stream_raw["bit_rate"]).isdigit() else None,
            total_frames=total_frames,
            color=color_meta,
            hdr_status=hdr_status,
        )

        # Detailed Audio Streams Info & Resolution of Export Compatibility
        audio_streams_detailed = []
        audio_streams_legacy = []

        primary_audio_policy = None

        for a_raw in audio_streams_raw:
            a_idx = int(a_raw.get("index", 1))
            a_codec = a_raw.get("codec_name", "aac")
            a_channels = int(a_raw.get("channels", 2)) if a_raw.get("channels") else 2
            a_layout = a_raw.get("channel_layout", "stereo")
            a_sr = int(a_raw.get("sample_rate", 48000)) if a_raw.get("sample_rate") else 48000
            a_br = int(a_raw.get("bit_rate", 0)) if a_raw.get("bit_rate") and str(a_raw["bit_rate"]).isdigit() else None
            a_dur = float(a_raw.get("duration", duration)) if a_raw.get("duration") else duration

            policy = AudioExportPolicy.resolve_audio_export_policy(
                input_audio_codec=a_codec,
                output_container="mp4",
                channels=a_channels,
                sample_rate=a_sr
            )
            if primary_audio_policy is None:
                primary_audio_policy = AudioExecutionStatus(
                    action=policy.mode,
                    source_codec=policy.source_codec,
                    output_codec=policy.target_codec,
                    lossless_copy=policy.preserves_original_audio,
                    reason=policy.reason,
                    bitrate_kbps=int(policy.target_bitrate.replace("k", "")) if policy.target_bitrate else None
                )

            audio_streams_detailed.append(
                AudioStreamDetailedInfo(
                    index=a_idx,
                    codec_name=a_codec,
                    codec_long_name=a_raw.get("codec_long_name"),
                    channels=a_channels,
                    channel_layout=a_layout,
                    sample_rate=a_sr,
                    bit_rate=a_br,
                    duration=a_dur,
                    export_action=policy.mode,
                    export_compatibility=policy.reason
                )
            )
            audio_streams_legacy.append(
                AudioStreamInfo(
                    index=a_idx,
                    codec_name=a_codec,
                    channels=a_channels,
                    sample_rate=a_sr,
                    bit_rate=a_br
                )
            )

        if primary_audio_policy is None:
            primary_audio_policy = AudioExecutionStatus(
                action="NO_AUDIO",
                source_codec=None,
                output_codec=None,
                lossless_copy=False,
                reason="No audio stream detected in source container."
            )

        # File size
        size_bytes = int(format_info.get("size", file_path.stat().st_size))

        # Media summary label
        audio_summary = f"{audio_streams_detailed[0].codec_name.upper()} ({primary_audio_policy.action})" if audio_streams_detailed else "No Audio"
        rate_mode = "VFR" if is_vfr else "CFR"
        summary_label = f"{width}×{height} ({aspect_category}) • {fps:.2f} FPS {rate_mode} • {v_detailed.codec_name.upper()} • {hdr_format} ({hdr_status.bit_depth}-bit) • {audio_summary}"

        # Deterministic Source Quality Analysis
        quality_analysis = None
        enhancement_plan = None
        try:
            from backend.services.video_enhancement_policy import video_enhancement_policy
            from backend.models.job_models import ProcessingSettings
            default_settings = ProcessingSettings()

            if run_quality_analysis:
                from backend.services.video_quality_analyzer import video_quality_analyzer
                bitrate_for_analysis = int(format_info.get("bit_rate", 0)) if format_info.get("bit_rate") else (size_bytes * 8 // max(1, int(duration)) if duration > 0 else None)
                quality_analysis = video_quality_analyzer.analyze_video(
                    video_path=file_path,
                    width=width,
                    height=height,
                    fps=fps,
                    total_frames=total_frames,
                    bitrate=bitrate_for_analysis,
                    codec_name=v_detailed.codec_name,
                    sample_count=8
                )

            enhancement_plan = video_enhancement_policy.resolve_enhancement_plan(
                analysis=quality_analysis,
                settings=default_settings,
                source_width=width,
                source_height=height,
                source_fps=fps,
                audio_status=primary_audio_policy
            )
        except Exception as e:
            logger.warning(f"Could not perform quality analysis or plan resolution during probe: {e}")

        media_analysis = MediaAnalysis(
            format_name=format_info.get("format_name", "mp4"),
            format_long_name=format_info.get("format_long_name"),
            file_size_bytes=size_bytes,
            duration_sec=round(duration, 3),
            bit_rate=int(format_info.get("bit_rate", 0)) if format_info.get("bit_rate") else None,
            video_stream=v_detailed,
            audio_streams=audio_streams_detailed,
            aspect_ratio_category=aspect_category,
            summary_label=summary_label,
            hdr_status=hdr_status,
            audio_policy=primary_audio_policy,
            quality_analysis=quality_analysis,
            enhancement_plan=enhancement_plan
        )

        return VideoMetadata(
            video_id=video_id,
            filename=file_path.name,
            file_path=str(file_path),
            codec=v_detailed.codec_name,
            width=width,
            height=height,
            fps=fps,
            duration=duration,
            total_frames=total_frames,
            audio_streams=audio_streams_legacy,
            rotation=rotation,
            pixel_format=pixel_format,
            size_bytes=size_bytes,
            aspect_ratio=aspect_category,
            color=color_meta,
            hdr_status=hdr_status,
            audio_policy=primary_audio_policy,
            media_analysis=media_analysis,
            quality_analysis=quality_analysis,
            enhancement_plan=enhancement_plan
        )


    @staticmethod
    def check_disk_space(required_mb: float, target_dir: Path = TEMP_DIR) -> bool:
        """Verifies if sufficient disk space is available."""
        total, used, free = shutil.disk_usage(target_dir)
        free_mb = free / (1024 * 1024)
        return free_mb >= required_mb
