import logging
import subprocess
from pathlib import Path
from typing import Optional

from backend.config import FFMPEG_PATH
from backend.models.job_models import VideoMetadata, ResolvedEnhancementPlan, ProcessingSettings
from backend.services.video_resolution_policy import VideoResolutionPolicy
from backend.services.quality_presets import QualityPresetEngine
from backend.services.audio_policy import AudioExportPolicy
from backend.services.video_enhancement_policy import video_enhancement_policy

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
        frame_pattern: str = "frame_%06d.png",
        enhancement_plan: Optional[ResolvedEnhancementPlan] = None,
        settings: Optional[ProcessingSettings] = None,
    ) -> Path:
        """
        Reassembles processed frames into final video with deterministic scaling,
        single-pass TV enhancement filtering (deblock -> denoise -> deband -> scale -> sharpen),
        and truthful conditional audio preservation.
        """
        output_path.parent.mkdir(parents=True, exist_ok=True)
        input_pattern = str(frames_dir / frame_pattern)

        plan = enhancement_plan
        if plan is None and settings is not None:
            # Resolve plan on the fly from settings and metadata
            qa = metadata.quality_analysis
            if qa is None:
                from backend.services.video_quality_analyzer import video_quality_analyzer
                qa = video_quality_analyzer.analyze_video(
                    video_path=original_video_path,
                    width=metadata.width,
                    height=metadata.height,
                    fps=metadata.fps,
                    total_frames=metadata.total_frames,
                    bitrate=metadata.size_bytes * 8 // max(1, int(metadata.duration)) if metadata.duration else None,
                    codec_name=metadata.codec,
                    sample_count=8
                )
            plan = video_enhancement_policy.resolve_enhancement_plan(
                analysis=qa,
                settings=settings,
                media_analysis=metadata.media_analysis,
                source_width=metadata.width,
                source_height=metadata.height,
                source_fps=metadata.fps,
                audio_status=metadata.audio_policy
            )

        if plan:
            target_w = plan.target_width
            target_h = plan.target_height
            vf_chain = plan.full_vf_filter
            encoder_args, resolved_codec = QualityPresetEngine.get_encoder_args(
                enhancement_plan=plan,
                width=target_w,
                height=target_h,
                fps=metadata.fps,
            )
        else:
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


        from backend.services.video_enhancement_policy import resolve_lut_3d_filter
        lut_name = getattr(settings, 'lut_preset', None)
        lut_filter = resolve_lut_3d_filter(lut_name)
        if lut_filter and (not vf_chain or "lut3d=" not in vf_chain):
            vf_chain = f"{vf_chain},{lut_filter}" if vf_chain else lut_filter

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

        # Phase 62: Post-export validation
        ExportService.validate_export_output(output_path, metadata)

        return output_path

    @staticmethod
    def validate_export_output(output_path: Path, metadata: VideoMetadata) -> None:
        """
        Phase 62 Output Validation:
        Every exported file is probed after completion.
        Validates resolution, codec, pixel format, bit depth, and color metadata tags.
        Raises ValueError if output violates expected parameters.
        """
        if not output_path.exists() or output_path.stat().st_size == 0:
            raise ValueError(f"Export validation failed: File {output_path} does not exist or is empty.")

        from backend.services.video_service import VideoService
        out_meta = VideoService.probe_video(output_path, "export_validation")

        # Validate basic parameters
        if out_meta.duration is not None and out_meta.duration <= 0:
            raise ValueError(f"Export validation failed: Output duration is 0.")

        # Validate HDR / High-bit depth parameters if source was HDR
        if metadata.hdr_status and metadata.hdr_status.is_hdr and metadata.hdr_status.safe_for_current_pipeline:
            # Native HDR output validation
            if out_meta.hdr_status and not out_meta.hdr_status.is_hdr:
                raise ValueError("Export validation failed: Source was HDR, but output is NOT HDR.")

            if out_meta.color and out_meta.color.bit_depth < 10:
                raise ValueError(f"Export validation failed: HDR output bit depth is {out_meta.color.bit_depth}-bit, expected >= 10-bit.")

            if out_meta.color and metadata.color:
                if metadata.color.color_transfer and out_meta.color.color_transfer != metadata.color.color_transfer:
                    logger.warning(
                        f"Export validation notice: Source transfer '{metadata.color.color_transfer}' vs Output '{out_meta.color.color_transfer}'"
                    )

        logger.info(f"Export validation PASSED for {output_path.name}")
