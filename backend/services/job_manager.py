import asyncio
import json
import logging
import time
import uuid
import shutil
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Dict, Optional, List
import cv2
import numpy as np

from backend.config import TEMP_DIR, OUTPUT_DIR, HAS_VIDEOTOOLBOX, FFMPEG_PATH
from backend.models.job_models import (
    JobManifest, JobProgress, ProcessingSettings, MaskGeometry,
    VideoMetadata, EstimationResponse, PreviewRequest,
    AudioExecutionStatus, HDRStatusInfo
)
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from backend.services.video_service import VideoService
from backend.services.video_resolution_policy import VideoResolutionPolicy
from backend.services.quality_presets import QualityPresetEngine
from backend.services.audio_policy import AudioExportPolicy
from backend.services.direct_mux import DirectFinalMux
from backend.services.hdr_guard import HDRGuard
from backend.services.frame_extractor import FrameExtractor
from backend.services.mask_service import MaskService
from backend.services.scene_detector import SceneDetector
from backend.services.tracking_service import TrackingService
from backend.services.template_detector import TemplateDetector
from backend.services.inpainting_service import InpaintingPipeline
from backend.services.export_service import ExportService
from backend.services.temporal_service import TemporalRecoveryService

logger = logging.getLogger("job_manager")

class JobManager:
    def __init__(self):
        self.jobs: Dict[str, JobManifest] = {}
        self.active_tasks: Dict[str, asyncio.Task] = {}
        self.cancel_events: Dict[str, asyncio.Event] = {}
        self.pause_events: Dict[str, asyncio.Event] = {}

    def get_job_dir(self, job_id: str) -> Path:
        p = TEMP_DIR / "jobs" / job_id
        p.mkdir(parents=True, exist_ok=True)
        return p

    def get_manifest_path(self, job_id: str) -> Path:
        return self.get_job_dir(job_id) / "job.json"

    def save_manifest(self, manifest: JobManifest):
        self.jobs[manifest.job_id] = manifest
        manifest.updated_at = datetime.now().isoformat()
        path = self.get_manifest_path(manifest.job_id)
        with open(path, "w") as f:
            f.write(manifest.model_dump_json(indent=2))

    def load_manifest(self, job_id: str) -> Optional[JobManifest]:
        if job_id in self.jobs:
            return self.jobs[job_id]
        path = self.get_manifest_path(job_id)
        if path.exists():
            try:
                with open(path, "r") as f:
                    data = json.load(f)
                    manifest = JobManifest(**data)
                    self.jobs[job_id] = manifest
                    return manifest
            except Exception as e:
                logger.error(f"Failed to load manifest for {job_id}: {e}")
        return None

    def get_job(self, job_id: str) -> Optional[JobManifest]:
        return self.load_manifest(job_id)

    def get_manifest(self, job_id: str) -> Optional[JobManifest]:
        return self.load_manifest(job_id)

    def estimate_job(
        self,
        metadata: VideoMetadata,
        geometry: MaskGeometry,
        settings: ProcessingSettings
    ) -> EstimationResponse:
        total_frames = metadata.total_frames
        if settings.end_frame is not None and settings.end_frame > settings.start_frame:
            total_frames = settings.end_frame - settings.start_frame + 1

        if total_frames <= 0:
            total_frames = int(max(1, round(metadata.duration * metadata.fps)))

        # Resolve Audio & HDR Status
        first_audio = metadata.audio_streams[0] if metadata.audio_streams else None
        audio_pol = AudioExportPolicy.resolve_audio_export_policy(
            input_audio_codec=first_audio.codec_name if first_audio else None,
            output_container="mp4",
            channels=first_audio.channels if (first_audio and first_audio.channels) else 2,
            sample_rate=first_audio.sample_rate if (first_audio and first_audio.sample_rate) else 48000,
            playback_target=settings.playback_target,
        )
        audio_status = AudioExecutionStatus(
            action=audio_pol.mode,
            source_codec=audio_pol.source_codec,
            output_codec=audio_pol.target_codec,
            lossless_copy=audio_pol.preserves_original_audio,
            reason=audio_pol.reason
        )
        hdr_info = metadata.hdr_status or (
            HDRGuard.detect_hdr(
                color_primaries=metadata.color.color_primaries if metadata.color else None,
                color_transfer=metadata.color.color_transfer if metadata.color else None,
                matrix_coefficients=metadata.color.matrix_coefficients if metadata.color else None,
                bit_depth=metadata.color.bit_depth if metadata.color else 8,
                pixel_format=metadata.pixel_format
            ) if metadata.color else None
        )

        # Source Quality Analysis & Enhancement Plan
        qa = metadata.quality_analysis
        if qa is None:
            try:
                from backend.services.video_quality_analyzer import video_quality_analyzer
                qa = video_quality_analyzer.analyze_video(
                    video_path=Path(metadata.file_path),
                    width=metadata.width,
                    height=metadata.height,
                    fps=metadata.fps,
                    total_frames=metadata.total_frames,
                    bitrate=metadata.size_bytes * 8 // max(1, int(metadata.duration)) if metadata.duration else None,
                    codec_name=metadata.codec,
                    sample_count=8
                )
            except Exception as e:
                logger.warning(f"Could not perform quality analysis during estimate: {e}")
                qa = None

        from backend.services.video_enhancement_policy import video_enhancement_policy
        enhancement_plan = None
        if qa is not None:
            enhancement_plan = video_enhancement_policy.resolve_enhancement_plan(
                analysis=qa,
                settings=settings,
                media_analysis=metadata.media_analysis,
                source_width=metadata.width,
                source_height=metadata.height,
                source_fps=metadata.fps,
                audio_status=audio_status
            )

        # Estimation heuristics based on object type & quality
        if settings.is_gemini_watermark or settings.ai_provider == "reverse_alpha":
            frames_reverse_alpha = total_frames
            frames_temporal = 0
            frames_ai = 0
            frames_classical = 0
            estimated_api_calls = 0
            est_sec = max(0.5, round(total_frames / 80.0, 1))
            est_mb = (metadata.width * metadata.height * 3 * 2 * total_frames) / (1024 * 1024 * 10)
            est_mb = max(20.0, round(est_mb, 1))
            notes = [
                "Gemini Reverse Alpha mode active: mathematical inverse alpha blending.",
                f"Processing all {total_frames} frames losslessly at ~80-120 FPS locally (0 API calls, 0 hallucinations)."
            ]
            if enhancement_plan:
                notes.append(f"TV Enhancement Engine: Mode '{enhancement_plan.enhancement_mode.upper()}' | Target '{enhancement_plan.playback_target}' | Encoder '{enhancement_plan.video_encoder}' ({enhancement_plan.pixel_format}).")
            if audio_pol.mode == "COPIED":
                notes.append(f"Audio: Original {audio_pol.source_codec.upper()} will be stream-copied directly without re-encoding.")
            elif audio_pol.mode == "TRANSCODED":
                notes.append(f"Audio: Transcoding {audio_pol.source_codec.upper()} -> AAC {audio_pol.target_bitrate} for MP4 container compliance.")
            if hdr_info and not hdr_info.safe_for_current_pipeline:
                notes.append(
                    f"HDR BLOCKED: {hdr_info.hdr_type or hdr_info.classification} source detected. "
                    "Native HDR processing is not supported. This job will be rejected at start."
                )

            return EstimationResponse(
                total_frames=total_frames,
                frames_likely_ai=0,
                frames_likely_temporal=0,
                frames_likely_classical=0,
                frames_likely_reverse_alpha=frames_reverse_alpha,
                estimated_api_calls=0,
                estimated_disk_mb=est_mb,
                estimated_duration_sec=est_sec,
                audio_policy=audio_status,
                hdr_status=hdr_info,
                quality_analysis=qa,
                enhancement_plan=enhancement_plan,
                notes=notes,
            )


        if settings.object_type == "STATIC":
            temporal_ratio = 0.85 if settings.quality_mode != "FAST" else 0.40
            ai_ratio = 0.10 if settings.ai_provider == "gemini" else 0.0
            classical_ratio = 1.0 - (temporal_ratio + ai_ratio)
        else:
            temporal_ratio = 0.65 if settings.quality_mode != "FAST" else 0.30
            ai_ratio = 0.25 if settings.ai_provider == "gemini" else 0.0
            classical_ratio = 1.0 - (temporal_ratio + ai_ratio)

        if settings.ai_provider != "gemini" or settings.quality_mode == "FAST":
            ai_ratio = 0.0
            classical_ratio = 1.0 - temporal_ratio

        frames_temporal = int(round(total_frames * temporal_ratio))
        frames_ai = int(round(total_frames * ai_ratio))
        frames_classical = max(0, total_frames - frames_temporal - frames_ai)

        # Estimated API calls
        estimated_api_calls = 0

        # Estimated disk space: input frames + output frames (~1MB/frame at 1080p PNG)
        est_mb = (metadata.width * metadata.height * 3 * 2 * total_frames) / (1024 * 1024 * 10)
        est_mb = max(20.0, round(est_mb, 1))

        # Speed estimate: ~10 fps for temporal/classical
        est_sec = (frames_temporal + frames_classical) / 12.0
        est_sec = max(2.0, round(est_sec, 1))

        notes = [
            f"Using {settings.object_type} tracking mode with {settings.quality_mode} quality.",
            f"Neighbor-frame background recovery will attempt to resolve ~{frames_temporal} frames.",
            "Local-only processing: 0 external API calls will be made."
        ]
        if audio_pol.mode == "COPIED":
            notes.append(f"Audio: Original {audio_pol.source_codec.upper()} will be stream-copied directly without re-encoding.")
        elif audio_pol.mode == "TRANSCODED":
            notes.append(f"Audio: Transcoding {audio_pol.source_codec.upper()} -> AAC {audio_pol.target_bitrate} for MP4 container compliance.")
        if hdr_info and not hdr_info.safe_for_current_pipeline:
            notes.append(
                f"HDR BLOCKED: {hdr_info.hdr_type or hdr_info.classification} source detected. "
                "Native HDR processing is not supported. This job will be rejected at start."
            )

        return EstimationResponse(
            total_frames=total_frames,
            frames_likely_ai=frames_ai,
            frames_likely_temporal=frames_temporal,
            frames_likely_classical=frames_classical,
            frames_likely_reverse_alpha=0,
            estimated_api_calls=estimated_api_calls,
            estimated_disk_mb=est_mb,
            estimated_duration_sec=est_sec,
            audio_policy=audio_status,
            hdr_status=hdr_info,
            notes=notes,
        )

    async def generate_preview(
        self,
        request: PreviewRequest,
        video_metadata: VideoMetadata,
        template_img: Optional[np.ndarray] = None
    ) -> str:
        """
        Generates a 2-5 second preview clip around the requested timestamp.
        """
        job_id = f"preview_{uuid.uuid4().hex[:8]}"
        job_dir = self.get_job_dir(job_id)
        input_frames_dir = job_dir / "input_frames"
        output_frames_dir = job_dir / "output_frames"
        output_frames_dir.mkdir(parents=True, exist_ok=True)

        fps = video_metadata.fps
        start_frame = max(0, int(round(request.timestamp_sec * fps)))
        preview_frames_count = int(round(request.duration_sec * fps))
        end_frame = min(video_metadata.total_frames - 1, start_frame + preview_frames_count)

        # Extract sub-range frames
        frame_paths = FrameExtractor.extract_all_frames(
            video_path=Path(video_metadata.file_path),
            output_dir=input_frames_dir,
            start_frame=start_frame,
            end_frame=end_frame,
            fps=fps
        )

        if not frame_paths:
            raise RuntimeError("Failed to extract preview frames.")

        # Load frames in memory
        frames = [cv2.imread(str(fp)) for fp in frame_paths]
        h, w = frames[0].shape[:2]

        # Initial mask
        initial_mask = MaskService.create_mask_from_geometry(
            request.mask_geometry,
            (h, w),
            reference_frame=frames[0]
        )

        # Detect scene cuts
        scene_cuts = SceneDetector.detect_scene_cuts(frames)

        # Track masks
        tracker = TrackingService.get_tracker(request.settings.object_type)
        masks = []
        curr_m = initial_mask.copy()
        for idx in range(len(frames)):
            if idx == 0:
                masks.append(curr_m.copy())
            else:
                if idx in scene_cuts:
                    curr_m = initial_mask.copy()
                else:
                    curr_m = tracker.track(frames[idx - 1], frames[idx], curr_m)
                masks.append(curr_m.copy())

        # Inpainting Pipeline
        pipeline = InpaintingPipeline(request.settings)
        prev_res = None

        for idx, (f, m) in enumerate(zip(frames, masks)):
            # Gather neighbor frames
            neigh_f = {}
            neigh_m = {}
            for off in [1, -1, 2, -2, 5, -5]:
                n_idx = idx + off
                if 0 <= n_idx < len(frames):
                    neigh_f[off] = frames[n_idx]
                    neigh_m[off] = masks[n_idx]

            is_cut = idx in scene_cuts
            res_frame, _ = await pipeline.process_frame(
                frame_idx=start_frame + idx,
                curr_frame=f,
                curr_mask=m,
                prev_result_frame=prev_res,
                neighbor_frames=neigh_f,
                neighbor_masks=neigh_m,
                is_scene_cut=is_cut
            )
            prev_res = res_frame
            out_fp = output_frames_dir / f"frame_{start_frame + idx:06d}.png"
            cv2.imwrite(str(out_fp), res_frame)

        # Export preview video
        preview_output = OUTPUT_DIR / f"{job_id}.mp4"
        from backend.services.video_enhancement_policy import video_enhancement_policy
        qa = video_metadata.quality_analysis
        if qa is None:
            try:
                from backend.services.video_quality_analyzer import video_quality_analyzer
                qa = video_quality_analyzer.analyze_video(
                    video_path=Path(video_metadata.file_path),
                    width=video_metadata.width,
                    height=video_metadata.height,
                    fps=video_metadata.fps,
                    total_frames=video_metadata.total_frames,
                    bitrate=video_metadata.size_bytes * 8 // max(1, int(video_metadata.duration)) if video_metadata.duration else None,
                    codec_name=video_metadata.codec,
                    sample_count=8
                )
            except Exception as e:
                logger.warning(f"Could not analyze video for preview: {e}")
                qa = None

        preview_plan = None
        if qa is not None:
            preview_plan = video_enhancement_policy.resolve_enhancement_plan(
                analysis=qa,
                settings=request.settings,
                media_analysis=video_metadata.media_analysis,
                source_width=video_metadata.width,
                source_height=video_metadata.height,
                source_fps=video_metadata.fps,
                audio_status=video_metadata.audio_policy
            )

        ExportService.export_video(
            frames_dir=output_frames_dir,
            original_video_path=Path(video_metadata.file_path),
            output_path=preview_output,
            metadata=video_metadata,
            resolution=request.settings.export_resolution,
            start_frame=start_frame,
            enhancement_plan=preview_plan,
            settings=request.settings
        )

        return f"/api/job/preview_file/{job_id}.mp4"

    def start_job(
        self,
        video_metadata: VideoMetadata,
        geometry: MaskGeometry,
        settings: ProcessingSettings,
        template_img: Optional[np.ndarray] = None
    ) -> JobManifest:
        # 1. HDR Safety Hard Block
        # True HDR (PQ/HLG/Dolby Vision/HDR_UNCERTAIN) is unconditionally blocked.
        # SDR_HIGH_BIT_DEPTH (10-bit BT.709) is allowed — safe_for_current_pipeline=True.
        # There is NO acknowledgement bypass for true HDR sources.
        hdr_info = video_metadata.hdr_status or (
            HDRGuard.detect_hdr(
                color_primaries=video_metadata.color.color_primaries if video_metadata.color else None,
                color_transfer=video_metadata.color.color_transfer if video_metadata.color else None,
                matrix_coefficients=video_metadata.color.matrix_coefficients if video_metadata.color else None,
                bit_depth=video_metadata.color.bit_depth if video_metadata.color else 8,
                pixel_format=video_metadata.pixel_format
            ) if video_metadata.color else None
        )

        if hdr_info and HDRGuard.is_hard_blocked(hdr_info):
            raise ValueError(
                f"HDR_PROCESSING_UNSUPPORTED: {hdr_info.hdr_type or hdr_info.classification} "
                f"({hdr_info.bit_depth}-bit) source detected. "
                "The current watermark-restoration engine operates internally in 8-bit BGR "
                "and cannot perform PQ/HLG decoding, BT.2020 gamut conversion, or HDR tone mapping. "
                "This source cannot be processed. "
                "Native HDR support is planned for a future color-managed pipeline."
            )

        # 2. Resolve Audio Execution Policy
        first_audio = video_metadata.audio_streams[0] if video_metadata.audio_streams else None
        audio_pol = AudioExportPolicy.resolve_audio_export_policy(
            input_audio_codec=first_audio.codec_name if first_audio else None,
            output_container="mp4",
            channels=first_audio.channels if (first_audio and first_audio.channels) else 2,
            sample_rate=first_audio.sample_rate if (first_audio and first_audio.sample_rate) else 48000,
            playback_target=settings.playback_target,
        )
        audio_status = AudioExecutionStatus(
            action=audio_pol.mode,
            source_codec=audio_pol.source_codec,
            output_codec=audio_pol.target_codec,
            lossless_copy=audio_pol.preserves_original_audio,
            reason=audio_pol.reason
        )

        # 3. Resolve Source Quality Analysis & Enhancement Plan
        qa = video_metadata.quality_analysis
        if qa is None:
            try:
                from backend.services.video_quality_analyzer import video_quality_analyzer
                qa = video_quality_analyzer.analyze_video(
                    video_path=Path(video_metadata.file_path),
                    width=video_metadata.width,
                    height=video_metadata.height,
                    fps=video_metadata.fps,
                    total_frames=video_metadata.total_frames,
                    bitrate=video_metadata.size_bytes * 8 // max(1, int(video_metadata.duration)) if video_metadata.duration else None,
                    codec_name=video_metadata.codec,
                    sample_count=12
                )
            except Exception as e:
                logger.warning(f"Could not perform quality analysis in start_job: {e}")
                qa = None

        from backend.services.video_enhancement_policy import video_enhancement_policy
        enhancement_plan = None
        if qa is not None:
            enhancement_plan = video_enhancement_policy.resolve_enhancement_plan(
                analysis=qa,
                settings=settings,
                media_analysis=video_metadata.media_analysis,
                source_width=video_metadata.width,
                source_height=video_metadata.height,
                source_fps=video_metadata.fps,
                audio_status=audio_status
            )

        job_id = f"job_{uuid.uuid4().hex[:10]}"
        now = datetime.now().isoformat()

        manifest = JobManifest(
            job_id=job_id,
            video_id=video_metadata.video_id,
            created_at=now,
            updated_at=now,
            status="pending",
            settings=settings,
            mask_geometry=geometry,
            audio_status=audio_status,
            hdr_status=hdr_info,
            quality_analysis=qa,
            enhancement_plan=enhancement_plan,
            progress=JobProgress(
                stage="pending",
                total_frames=video_metadata.total_frames,
                message="Job queued"
            )
        )

        self.save_manifest(manifest)
        self.cancel_events[job_id] = asyncio.Event()
        self.pause_events[job_id] = asyncio.Event()
        self.pause_events[job_id].set()  # Not paused initially

        task = asyncio.create_task(
            self._run_job_async(job_id, video_metadata, geometry, settings, template_img)
        )
        self.active_tasks[job_id] = task
        return manifest

    async def _run_reverse_alpha_stream_job(
        self,
        job_id: str,
        video_metadata: VideoMetadata,
        geometry: MaskGeometry,
        settings: ProcessingSettings
    ):
        """
        Reverse-alpha streaming path with a single final FFmpeg mux.

        Processed frames are piped into FFmpeg as input #0 while the original
        media is opened as input #1 for audio, global metadata, and chapters.
        There is no encoded temporary video and no second remux process.
        """
        manifest = self.load_manifest(job_id)
        if not manifest:
            return

        start_time = time.time()
        input_path = Path(video_metadata.file_path)
        safe_stem = "".join(
            c for c in Path(video_metadata.filename).stem
            if c.isalnum() or c in (" ", "_", "-")
        ).strip() or "video"

        try:
            manifest.status = "inpainting"
            manifest.progress.stage = "inpainting"
            manifest.progress.message = "Removing watermark with Reverse Alpha Blending..."
            self.save_manifest(manifest)

            # Inspect color characteristics and high-bit path
            from backend.services.color_pipeline import ColorPipeline
            from backend.services.high_bit_frame_pipeline import HighBitDepthFramePipeline

            src_color = video_metadata.color
            color_info = ColorPipeline.classify_source(
                color_primaries=src_color.color_primaries if src_color else None,
                color_transfer=src_color.color_transfer if src_color else None,
                matrix_coefficients=src_color.matrix_coefficients if src_color else None,
                bit_depth=src_color.bit_depth if src_color else 8,
                pixel_format=video_metadata.pixel_format,
            )

            # Route High-Bit Depth or SDR->HDR10 conversion through HighBitDepthFramePipeline.
            # That pipeline now performs its own direct final mux in the same encoder process.
            is_convert_hdr10 = (settings.dynamic_range_mode == "convert_hdr10")
            if is_convert_hdr10 or ColorPipeline.is_high_bit_path(color_info.classification):
                logger.info(
                    "Routing job %s through HighBitDepthFramePipeline "
                    "(classification=%s, dynamic_range_mode=%s)",
                    job_id,
                    color_info.classification,
                    settings.dynamic_range_mode,
                )
                w, h = video_metadata.width, video_metadata.height
                fps = video_metadata.fps or 30.0

                plan = manifest.enhancement_plan
                if plan is None:
                    from backend.services.video_enhancement_policy import video_enhancement_policy
                    qa = manifest.quality_analysis or video_metadata.quality_analysis
                    if qa is not None:
                        plan = video_enhancement_policy.resolve_enhancement_plan(
                            analysis=qa,
                            settings=settings,
                            media_analysis=video_metadata.media_analysis,
                            source_width=w,
                            source_height=h,
                            source_fps=fps,
                            audio_status=manifest.audio_status,
                        )
                        manifest.enhancement_plan = plan

                if geometry.rect:
                    mask_roi = (
                        int(geometry.rect.x),
                        int(geometry.rect.y),
                        int(geometry.rect.width),
                        int(geometry.rect.height),
                    )
                else:
                    mask_roi = (0, 0, 100, 100)

                prof = settings.reverse_alpha_profile or "auto"
                alpha_map = reverse_alpha_remover.get_alpha_map(
                    mask_roi[2], mask_roi[3], profile=prof
                )
                logo_template = np.ones(
                    (mask_roi[3], mask_roi[2]), dtype=np.float32
                )

                encoder = (
                    plan.video_encoder
                    if plan
                    else ("hevc_videotoolbox" if is_convert_hdr10 else "libx265")
                )
                pix_fmt = plan.pixel_format if plan else "yuv420p10le"
                target_res = (
                    (plan.target_width, plan.target_height) if plan else (w, h)
                )
                vf_chain = plan.full_vf_filter if plan else None

                output_ext = DirectFinalMux.output_extension_for_encoder(encoder)
                final_output = OUTPUT_DIR / (
                    f"clean_{safe_stem}_{job_id[:8]}{output_ext}"
                )
                output_container = DirectFinalMux.output_container_for_path(final_output)
                full_duration = (
                    video_metadata.total_frames / fps
                    if video_metadata.total_frames > 0 and fps > 0
                    else video_metadata.duration
                )
                mux_plan = DirectFinalMux.build_output_plan(
                    audio_streams=video_metadata.audio_streams,
                    output_container=output_container,
                    playback_target=settings.playback_target,
                    preserve_audio=settings.preserve_audio,
                    source_input_index=1,
                    output_duration_sec=full_duration,
                    map_chapters=True,
                )
                manifest.audio_status = mux_plan.audio_status
                self.save_manifest(manifest)

                def _prog(curr, tot):
                    elapsed = time.time() - start_time
                    pct = round(min(99.0, (curr / max(1, tot)) * 100.0), 1)
                    fps_speed = curr / elapsed if elapsed > 0 else 1.0
                    eta = (tot - curr) / fps_speed if fps_speed > 0 else 0.0

                    manifest.progress.current_frame = curr
                    manifest.progress.total_frames = tot
                    manifest.progress.percentage = pct
                    manifest.progress.elapsed_sec = round(elapsed, 1)
                    manifest.progress.eta_sec = round(eta, 1)
                    manifest.progress.fps_speed = round(fps_speed, 1)
                    manifest.progress.frames_reverse_alpha = curr
                    manifest.progress.message = (
                        f"Removing watermark ({color_info.classification}): "
                        f"{curr}/{tot} frames ({int(fps_speed)} FPS)"
                    )
                    self.save_manifest(manifest)

                preset_val = (
                    plan.encoder_preset
                    if plan
                    else ("fast" if target_res[0] >= 2560 else "medium")
                )
                crf_val = plan.crf if plan else 18

                try:
                    await asyncio.to_thread(
                        HighBitDepthFramePipeline.process_high_bit_video_stream,
                        input_path=input_path,
                        output_path=final_output,
                        mask_roi=mask_roi,
                        alpha_map=alpha_map,
                        logo_template=logo_template,
                        color_info=color_info,
                        video_encoder=encoder,
                        pixel_format=pix_fmt,
                        target_resolution=target_res,
                        filter_chain_str=vf_chain,
                        alpha_gain=settings.reverse_alpha_gain or 1.0,
                        encoder_preset=preset_val,
                        crf=crf_val,
                        dynamic_range_mode=settings.dynamic_range_mode,
                        hdr_style=settings.hdr_style,
                        hdr_peak=settings.hdr_peak,
                        progress_callback=_prog,
                        cancel_event=self.cancel_events.get(job_id),
                        audio_streams=video_metadata.audio_streams,
                        preserve_audio=settings.preserve_audio,
                        playback_target=settings.playback_target,
                        source_start_seconds=0.0,
                        output_duration_sec=full_duration,
                        map_chapters=True,
                    )
                except RuntimeError as exc:
                    if self.cancel_events[job_id].is_set() and "cancel" in str(exc).lower():
                        final_output.unlink(missing_ok=True)
                        manifest.status = "cancelled"
                        manifest.progress.stage = "cancelled"
                        manifest.progress.message = "Job cancelled."
                        self.save_manifest(manifest)
                        return
                    raise

                ExportService.validate_export_output(final_output, video_metadata)

                manifest.status = "completed"
                manifest.progress.stage = "completed"
                manifest.progress.percentage = 100
                manifest.progress.message = (
                    f"Watermark removed cleanly ({color_info.classification} 16-bit pipeline)!"
                )
                manifest.output_path = str(final_output)
                self.save_manifest(manifest)
                return

            cap = cv2.VideoCapture(str(input_path))
            if not cap.isOpened():
                raise RuntimeError("Failed to open video stream.")

            w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or video_metadata.width
            h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or video_metadata.height
            fps = float(cap.get(cv2.CAP_PROP_FPS)) or video_metadata.fps or 30.0
            total_video_frames = (
                int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
                or video_metadata.total_frames
            )

            start_f = settings.start_frame
            end_f = (
                settings.end_frame
                if settings.end_frame is not None
                else (total_video_frames - 1)
            )
            target_frames = max(1, end_f - start_f + 1)
            manifest.progress.total_frames = target_frames

            # TV Enhancement Engine: Resolve Enhancement Plan & Filter Pipeline
            plan = manifest.enhancement_plan
            if plan is None:
                from backend.services.video_enhancement_policy import video_enhancement_policy
                qa = manifest.quality_analysis or video_metadata.quality_analysis
                if qa is None:
                    try:
                        from backend.services.video_quality_analyzer import video_quality_analyzer
                        qa = video_quality_analyzer.analyze_video(
                            video_path=input_path,
                            width=w,
                            height=h,
                            fps=fps,
                            total_frames=total_video_frames,
                            bitrate=(
                                video_metadata.size_bytes * 8
                                // max(1, int(video_metadata.duration))
                                if video_metadata.duration else None
                            ),
                            codec_name=video_metadata.codec,
                            sample_count=12,
                        )
                    except Exception as exc:
                        logger.warning(
                            "Could not analyze video in stream job: %s", exc
                        )
                        qa = None

                if qa is not None:
                    plan = video_enhancement_policy.resolve_enhancement_plan(
                        analysis=qa,
                        settings=settings,
                        media_analysis=video_metadata.media_analysis,
                        source_width=w,
                        source_height=h,
                        source_fps=fps,
                        audio_status=manifest.audio_status,
                    )
                    manifest.enhancement_plan = plan
                    manifest.quality_analysis = qa

            if plan:
                target_w = plan.target_width
                target_h = plan.target_height
                vf_chain = plan.full_vf_filter
                encoder_args, resolved_codec = QualityPresetEngine.get_encoder_args(
                    enhancement_plan=plan,
                    width=target_w,
                    height=target_h,
                    fps=fps,
                )
            else:
                target_w, target_h = VideoResolutionPolicy.calculate_target_dimensions(
                    w,
                    h,
                    target_preset=settings.export_resolution,
                    custom_width=settings.export_width,
                    custom_height=settings.export_height,
                )

                vf_chain = VideoResolutionPolicy.build_video_filter_chain(
                    w,
                    h,
                    target_width=target_w,
                    target_height=target_h,
                    scaler=settings.export_scaler or "lanczos",
                    sharpen=settings.export_sharpen,
                    sharpen_strength=settings.sharpen_strength or 0.25,
                )

                encoder_args, resolved_codec = QualityPresetEngine.get_encoder_args(
                    codec_choice=settings.export_codec or "auto",
                    preset_choice=settings.export_quality_preset or "high",
                    width=target_w,
                    height=target_h,
                    fps=fps,
                    crf_override=settings.export_crf,
                    color_metadata=video_metadata.color,
                )

            # Determine watermark position
            pos = None
            if geometry.rect:
                pos = {
                    "x": int(geometry.rect.x),
                    "y": int(geometry.rect.y),
                    "width": int(geometry.rect.width),
                    "height": int(geometry.rect.height),
                    "alpha_gain": settings.reverse_alpha_gain,
                    "profile": (
                        getattr(settings, "reverse_alpha_profile", "auto")
                        or "auto"
                    ),
                }

            # Direct final mux: raw processed video is input #0 and original
            # source media is input #1 for audio + metadata. No temp video.
            output_ext = DirectFinalMux.output_extension_for_encoder(resolved_codec)
            final_output = OUTPUT_DIR / (
                f"clean_{safe_stem}_{job_id[:8]}{output_ext}"
            )
            output_container = DirectFinalMux.output_container_for_path(final_output)
            start_seconds = (start_f / fps) if start_f > 0 and fps > 0 else 0.0
            output_duration = target_frames / fps if fps > 0 else None
            full_range = (
                start_f == 0
                and (settings.end_frame is None or end_f >= total_video_frames - 1)
            )
            mux_plan = DirectFinalMux.build_output_plan(
                audio_streams=video_metadata.audio_streams,
                output_container=output_container,
                playback_target=settings.playback_target,
                preserve_audio=settings.preserve_audio,
                source_input_index=1,
                output_duration_sec=output_duration,
                map_chapters=full_range,
            )
            manifest.audio_status = mux_plan.audio_status
            self.save_manifest(manifest)

            ffmpeg_cmd = [
                FFMPEG_PATH,
                "-y",
                "-f", "rawvideo",
                "-vcodec", "rawvideo",
                "-s", f"{w}x{h}",
                "-pix_fmt", "bgr24",
                "-r", str(fps),
                "-i", "pipe:0",
            ]
            ffmpeg_cmd.extend(
                DirectFinalMux.build_source_input_args(
                    input_path, start_seconds=start_seconds
                )
            )
            if vf_chain:
                ffmpeg_cmd.extend(["-vf", vf_chain])

            ffmpeg_cmd.extend(encoder_args)
            ffmpeg_cmd.extend(mux_plan.ffmpeg_args)
            ffmpeg_cmd.append(str(final_output))

            logger.info(
                "Streaming reverse alpha directly into final mux: %s",
                " ".join(ffmpeg_cmd),
            )

            import tempfile

            frame_idx = 0
            processed_count = 0
            prev_gray_small = None
            prev_cleaned_roi = None
            cancelled = False

            with tempfile.TemporaryFile() as ffmpeg_err:
                proc = subprocess.Popen(
                    ffmpeg_cmd,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=ffmpeg_err,
                )

                try:
                    while cap.isOpened():
                        ret, frame = cap.read()
                        if not ret or frame is None:
                            break

                        if frame_idx < start_f:
                            frame_idx += 1
                            continue
                        if frame_idx > end_f:
                            break

                        await self.pause_events[job_id].wait()
                        if self.cancel_events[job_id].is_set():
                            cancelled = True
                            proc.kill()
                            break

                        gray_small = cv2.resize(
                            cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY),
                            (64, 36),
                        )
                        is_cut = False
                        if prev_gray_small is not None:
                            diff = np.mean(
                                np.abs(
                                    gray_small.astype(np.float32)
                                    - prev_gray_small.astype(np.float32)
                                )
                            )
                            if diff > 35.0:
                                is_cut = True
                                prev_cleaned_roi = None
                        prev_gray_small = gray_small

                        cleaned, pos = reverse_alpha_remover.remove_watermark_from_frame(
                            frame=frame,
                            position=pos,
                            alpha_gain=settings.reverse_alpha_gain,
                        )

                        if not is_cut and prev_cleaned_roi is not None and pos:
                            rx, ry = pos["x"], pos["y"]
                            rw, rh = pos["width"], pos["height"]
                            if (
                                rx + rw <= w
                                and ry + rh <= h
                                and prev_cleaned_roi.shape == (rh, rw, 3)
                            ):
                                smoothed_roi = cv2.addWeighted(
                                    cleaned[ry:ry+rh, rx:rx+rw],
                                    0.95,
                                    prev_cleaned_roi,
                                    0.05,
                                    0,
                                )
                                cleaned[ry:ry+rh, rx:rx+rw] = smoothed_roi

                        if pos:
                            rx, ry = pos["x"], pos["y"]
                            rw, rh = pos["width"], pos["height"]
                            if rx + rw <= w and ry + rh <= h:
                                prev_cleaned_roi = cleaned[
                                    ry:ry+rh, rx:rx+rw
                                ].copy()

                        if proc.stdin is None:
                            raise RuntimeError("FFmpeg direct mux stdin is unavailable.")
                        proc.stdin.write(cleaned.tobytes())

                        processed_count += 1
                        frame_idx += 1
                        manifest.completed_frames.append(frame_idx)
                        manifest.progress.frames_reverse_alpha += 1

                        if (
                            processed_count % 4 == 0
                            or processed_count == target_frames
                        ):
                            elapsed = time.time() - start_time
                            pct = min(
                                99.0,
                                (processed_count / target_frames) * 100.0,
                            )
                            fps_speed = (
                                processed_count / elapsed
                                if elapsed > 0 else 1.0
                            )
                            eta = (
                                (target_frames - processed_count) / fps_speed
                                if fps_speed > 0 else 0.0
                            )

                            manifest.progress.current_frame = processed_count
                            manifest.progress.percentage = round(pct, 1)
                            manifest.progress.elapsed_sec = round(elapsed, 1)
                            manifest.progress.eta_sec = round(eta, 1)
                            manifest.progress.fps_speed = round(fps_speed, 1)
                            manifest.progress.message = (
                                f"Removing watermark: {processed_count}/"
                                f"{target_frames} frames ({int(fps_speed)} FPS)"
                            )
                            self.save_manifest(manifest)
                            await asyncio.sleep(0)

                finally:
                    cap.release()
                    if proc.stdin:
                        try:
                            proc.stdin.close()
                        except (BrokenPipeError, OSError):
                            pass
                    proc.wait()

                if cancelled:
                    final_output.unlink(missing_ok=True)
                    manifest.status = "cancelled"
                    manifest.progress.stage = "cancelled"
                    manifest.progress.message = "Job cancelled."
                    self.save_manifest(manifest)
                    return

                if proc.returncode != 0:
                    ffmpeg_err.seek(0)
                    err = ffmpeg_err.read().decode(errors="ignore")
                    final_output.unlink(missing_ok=True)
                    raise RuntimeError(
                        f"FFmpeg direct final mux failed "
                        f"(code {proc.returncode}): {err}"
                    )

            if not final_output.exists() or final_output.stat().st_size < 100:
                raise RuntimeError(
                    "Direct final mux failed: output file was not created."
                )

            ExportService.validate_export_output(final_output, video_metadata)

            manifest.status = "completed"
            manifest.progress.stage = "completed"
            manifest.progress.percentage = 100.0
            manifest.progress.message = "Watermark removed successfully!"
            manifest.output_path = str(final_output)
            self.save_manifest(manifest)

        except Exception as e:
            logger.exception(f"Streaming job {job_id} failed: {e}")
            manifest.status = "failed"
            manifest.progress.stage = "failed"
            manifest.progress.message = f"Error: {str(e)}"
            manifest.error = str(e)
            self.save_manifest(manifest)

    async def _run_job_async(
        self,
        job_id: str,
        video_metadata: VideoMetadata,
        geometry: MaskGeometry,
        settings: ProcessingSettings,
        template_img: Optional[np.ndarray] = None
    ):
        # Fast streaming path for Reverse Alpha Blending
        if settings.is_gemini_watermark or settings.ai_provider == "reverse_alpha":
            return await self._run_reverse_alpha_stream_job(job_id, video_metadata, geometry, settings)

        manifest = self.load_manifest(job_id)
        if not manifest:
            return

        job_dir = self.get_job_dir(job_id)
        input_frames_dir = job_dir / "input_frames"
        output_frames_dir = job_dir / "output_frames"
        output_frames_dir.mkdir(parents=True, exist_ok=True)

        start_time = time.time()

        try:
            # Stage 1: Extraction
            manifest.status = "extracting"
            manifest.progress.stage = "extracting"
            manifest.progress.message = "Extracting video frames..."
            self.save_manifest(manifest)

            start_f = settings.start_frame
            end_f = settings.end_frame if settings.end_frame is not None else (video_metadata.total_frames - 1)
            total_target_frames = end_f - start_f + 1
            manifest.progress.total_frames = total_target_frames

            frame_paths = await asyncio.to_thread(
                FrameExtractor.extract_all_frames,
                video_path=Path(video_metadata.file_path),
                output_dir=input_frames_dir,
                start_frame=start_f,
                end_frame=end_f,
                fps=video_metadata.fps
            )

            if not frame_paths:
                raise RuntimeError("No frames extracted.")

            # Stage 2: Scene Detection
            manifest.status = "analyzing"
            manifest.progress.stage = "analyzing"
            manifest.progress.message = "Detecting scene cuts..."
            self.save_manifest(manifest)

            # Sample frames for scene cuts
            sample_frames = [cv2.imread(str(fp)) for fp in frame_paths]
            scene_cuts = SceneDetector.detect_scene_cuts(sample_frames)

            # Stage 3: Mask Generation & Tracking
            manifest.status = "tracking"
            manifest.progress.stage = "tracking"
            manifest.progress.message = "Generating masks and tracking overlay..."
            self.save_manifest(manifest)

            h, w = sample_frames[0].shape[:2]
            initial_mask = MaskService.create_mask_from_geometry(geometry, (h, w), sample_frames[0])

            tracker = TrackingService.get_tracker(settings.object_type)
            masks = []
            curr_m = initial_mask.copy()

            for idx in range(len(sample_frames)):
                if idx == 0:
                    masks.append(curr_m.copy())
                else:
                    if idx in scene_cuts:
                        curr_m = initial_mask.copy()
                    else:
                        curr_m = tracker.track(sample_frames[idx - 1], sample_frames[idx], curr_m)
                    masks.append(curr_m.copy())

            # Stage 4: Inpainting & Reconstruction
            manifest.status = "inpainting"
            manifest.progress.stage = "inpainting"
            manifest.progress.message = "Reconstructing frames..."
            self.save_manifest(manifest)

            pipeline = InpaintingPipeline(settings)
            prev_result = None

            completed_set = set(manifest.completed_frames)

            for idx, (fp, m) in enumerate(zip(frame_paths, masks)):
                frame_num = start_f + idx

                # Check pause event
                await self.pause_events[job_id].wait()

                # Check cancellation
                if self.cancel_events[job_id].is_set():
                    manifest.status = "cancelled"
                    manifest.progress.stage = "cancelled"
                    manifest.progress.message = "Job cancelled by user."
                    self.save_manifest(manifest)
                    return

                # Check frame cache
                out_fp = output_frames_dir / f"frame_{frame_num:06d}.png"
                if frame_num in completed_set and out_fp.exists():
                    prev_result = cv2.imread(str(out_fp))
                    continue

                curr_f = sample_frames[idx]

                # Neighbor frames for background recovery
                neigh_f = {}
                neigh_m = {}
                for off in [1, -1, 2, -2, 5, -5, 10, -10, 20, -20]:
                    n_idx = idx + off
                    if 0 <= n_idx < len(sample_frames):
                        neigh_f[off] = sample_frames[n_idx]
                        neigh_m[off] = masks[n_idx]

                is_cut = idx in scene_cuts
                res_f, method = await pipeline.process_frame(
                    frame_idx=frame_num,
                    curr_frame=curr_f,
                    curr_mask=m,
                    prev_result_frame=prev_result,
                    neighbor_frames=neigh_f,
                    neighbor_masks=neigh_m,
                    is_scene_cut=is_cut
                )

                cv2.imwrite(str(out_fp), res_f)
                prev_result = res_f

                # Track statistics
                if method.startswith("reverse_alpha"):
                    manifest.progress.frames_reverse_alpha += 1
                elif method.startswith("temporal"):
                    manifest.progress.frames_temporal_recovered += 1
                elif method.startswith("gemini"):
                    manifest.progress.frames_ai_reconstructed += 1
                elif method.startswith("classical"):
                    manifest.progress.frames_classical_inpainted += 1

                manifest.completed_frames.append(frame_num)
                completed_set.add(frame_num)

                # Progress metrics
                elapsed = time.time() - start_time
                done_count = len(manifest.completed_frames)
                pct = min(99.0, (done_count / total_target_frames) * 100.0)
                fps_speed = done_count / elapsed if elapsed > 0 else 1.0
                eta = (total_target_frames - done_count) / fps_speed if fps_speed > 0 else 0.0

                manifest.progress.current_frame = done_count
                manifest.progress.percentage = round(pct, 1)
                manifest.progress.elapsed_sec = round(elapsed, 1)
                manifest.progress.eta_sec = round(eta, 1)
                manifest.progress.fps_speed = round(fps_speed, 2)
                manifest.progress.message = f"Processing frame {done_count}/{total_target_frames} ({method})"

                if idx % 5 == 0 or idx == total_target_frames - 1:
                    self.save_manifest(manifest)

            # Stage 5: Encoding & Audio Remux
            manifest.status = "encoding"
            manifest.progress.stage = "encoding"
            manifest.progress.message = "Encoding final video and preserving audio..."
            self.save_manifest(manifest)

            safe_stem = "".join(c for c in Path(video_metadata.filename).stem if c.isalnum() or c in (' ', '_', '-')).strip() or "video"
            final_output = OUTPUT_DIR / f"clean_{safe_stem}_{job_id[:8]}.mp4"
            ExportService.export_video(
                frames_dir=output_frames_dir,
                original_video_path=Path(video_metadata.file_path),
                output_path=final_output,
                metadata=video_metadata,
                resolution=settings.export_resolution,
                scaler=settings.export_scaler or "lanczos",
                sharpen=settings.export_sharpen,
                sharpen_strength=settings.sharpen_strength or 0.25,
                codec=settings.export_codec,
                quality_preset=settings.export_quality_preset or "high",
                crf=settings.export_crf,
                start_frame=start_f,
                enhancement_plan=manifest.enhancement_plan,
                settings=settings
            )


            manifest.status = "completed"
            manifest.progress.stage = "completed"
            manifest.progress.percentage = 100.0
            manifest.progress.message = "Processing complete!"
            manifest.output_path = str(final_output)
            self.save_manifest(manifest)

        except Exception as e:
            logger.exception(f"Job {job_id} failed: {e}")
            manifest.status = "failed"
            manifest.progress.stage = "failed"
            manifest.progress.message = f"Error: {str(e)}"
            manifest.error = str(e)
            self.save_manifest(manifest)

    def pause_job(self, job_id: str) -> bool:
        if job_id in self.pause_events:
            self.pause_events[job_id].clear()
            manifest = self.load_manifest(job_id)
            if manifest:
                manifest.status = "paused"
                manifest.progress.stage = "paused"
                manifest.progress.message = "Job paused."
                self.save_manifest(manifest)
            return True
        return False

    def resume_job(self, job_id: str) -> bool:
        if job_id in self.pause_events:
            self.pause_events[job_id].set()
            manifest = self.load_manifest(job_id)
            if manifest:
                manifest.status = "inpainting"
                manifest.progress.stage = "inpainting"
                manifest.progress.message = "Resuming reconstruction..."
                self.save_manifest(manifest)
            return True
        return False

    def cancel_job(self, job_id: str) -> bool:
        if job_id in self.cancel_events:
            self.cancel_events[job_id].set()
            if job_id in self.pause_events:
                self.pause_events[job_id].set()  # Unpause so it can exit
            return True
        return False

job_manager = JobManager()

