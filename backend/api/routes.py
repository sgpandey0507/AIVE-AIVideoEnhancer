import io
import os
import uuid
from pathlib import Path
from typing import Optional, Dict
import cv2
import numpy as np
from fastapi import APIRouter, File, UploadFile, HTTPException, Form, Query, BackgroundTasks
from fastapi.responses import Response, FileResponse, JSONResponse

from backend.config import TEMP_DIR, OUTPUT_DIR, HAS_VIDEOTOOLBOX, DEFAULT_VIDEO_CODEC, FFMPEG_PATH, APP_NAME, APP_VERSION, ENGINE_MODE
from backend.models.job_models import (
    VideoMetadata, MaskGeometry, ProcessingSettings, JobManifest,
    EstimationResponse, PreviewRequest, StartJobRequest,
    GeminiDetectRequest, GeminiDetectResponse, GeminiPreviewFrameRequest,
    SingleFrameInpaintRequest
)
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from backend.services.video_service import VideoService
from backend.services.frame_extractor import FrameExtractor
from backend.services.mask_service import MaskService
from backend.services.template_detector import TemplateDetector
from backend.services.inpainting_service import InpaintingPipeline
from backend.services.job_manager import job_manager
from backend.services.export_service import ExportService

router = APIRouter(prefix="/api")

# Video metadata cache
video_metadata_cache: Dict[str, VideoMetadata] = {}
template_cache: Dict[str, np.ndarray] = {}

UPLOAD_DIR = TEMP_DIR / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
TEMPLATE_DIR = TEMP_DIR / "templates"
TEMPLATE_DIR.mkdir(parents=True, exist_ok=True)

from backend.services.ffmpeg_capabilities import FFmpegCapabilities
from backend.services.video_enhancement_policy import video_enhancement_policy

@router.get("/system/info")
async def get_system_info():
    caps = FFmpegCapabilities.get_capability_report()
    return {
        "app_name": APP_NAME,
        "app_version": APP_VERSION,
        "engine_mode": ENGINE_MODE,
        "ffmpeg_path": FFMPEG_PATH,
        "has_videotoolbox": HAS_VIDEOTOOLBOX,
        "default_codec": DEFAULT_VIDEO_CODEC,
        "is_local_only": True,
        "platform": "macOS",
        "capabilities": caps,
    }

@router.get("/system/capabilities")
async def get_system_capabilities():
    return FFmpegCapabilities.get_capability_report()

@router.post("/video/{video_id}/enhancement_plan")
async def resolve_video_enhancement_plan(video_id: str, settings: ProcessingSettings):
    metadata = await get_video_metadata(video_id)
    qa = metadata.quality_analysis
    if qa is None:
        from backend.services.video_quality_analyzer import video_quality_analyzer
        qa = video_quality_analyzer.analyze_video(
            video_path=Path(metadata.file_path),
            width=metadata.width,
            height=metadata.height,
            fps=metadata.fps,
            total_frames=metadata.total_frames,
            bitrate=metadata.size_bytes * 8 // max(1, int(metadata.duration)) if metadata.duration else None,
            codec_name=metadata.codec,
            sample_count=12
        )
        metadata.quality_analysis = qa

    plan = video_enhancement_policy.resolve_enhancement_plan(
        analysis=qa,
        settings=settings,
        media_analysis=metadata.media_analysis,
        source_width=metadata.width,
        source_height=metadata.height,
        source_fps=metadata.fps,
        audio_status=metadata.audio_policy
    )
    metadata.enhancement_plan = plan
    return {
        "quality_analysis": qa,
        "enhancement_plan": plan
    }


@router.post("/video/upload", response_model=VideoMetadata)
async def upload_video(file: UploadFile = File(...), background_tasks: BackgroundTasks = None):
    ext = Path(file.filename or "video.mp4").suffix.lower()
    if ext not in [".mp4", ".mov", ".webm", ".mkv", ".avi"]:
        ext = ".mp4"

    video_id = f"vid_{uuid.uuid4().hex[:10]}"
    target_path = UPLOAD_DIR / f"{video_id}{ext}"

    with open(target_path, "wb") as f:
        while chunk := await file.read(1024 * 1024):
            f.write(chunk)

    try:
        # Fast non-blocking probe (<50ms)
        metadata = VideoService.probe_video(target_path, video_id, run_quality_analysis=False)
        metadata.filename = file.filename or target_path.name
        video_metadata_cache[video_id] = metadata

        def _bg_qa():
            try:
                from backend.services.video_quality_analyzer import video_quality_analyzer
                from backend.services.video_enhancement_policy import video_enhancement_policy
                from backend.models.job_models import ProcessingSettings
                qa = video_quality_analyzer.analyze_video(
                    video_path=target_path,
                    width=metadata.width,
                    height=metadata.height,
                    fps=metadata.fps,
                    total_frames=metadata.total_frames,
                    bitrate=metadata.size_bytes * 8 // max(1, int(metadata.duration)) if metadata.duration else None,
                    codec_name=metadata.codec,
                    sample_count=8
                )
                metadata.quality_analysis = qa
                if metadata.media_analysis:
                    metadata.media_analysis.quality_analysis = qa
                plan = video_enhancement_policy.resolve_enhancement_plan(
                    analysis=qa,
                    settings=ProcessingSettings(),
                    media_analysis=metadata.media_analysis,
                    source_width=metadata.width,
                    source_height=metadata.height,
                    source_fps=metadata.fps,
                    audio_status=metadata.audio_policy
                )
                metadata.enhancement_plan = plan
                if metadata.media_analysis:
                    metadata.media_analysis.enhancement_plan = plan
            except Exception as ex:
                pass

        if background_tasks:
            background_tasks.add_task(_bg_qa)

        return metadata
    except Exception as e:
        if target_path.exists():
            target_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Failed to process video: {str(e)}")

@router.get("/video/{video_id}/metadata", response_model=VideoMetadata)
async def get_video_metadata(video_id: str):
    if video_id in video_metadata_cache:
        return video_metadata_cache[video_id]

    # Try searching upload directory
    matches = list(UPLOAD_DIR.glob(f"{video_id}.*"))
    if not matches:
        raise HTTPException(status_code=404, detail="Video not found")

    metadata = VideoService.probe_video(matches[0], video_id)
    video_metadata_cache[video_id] = metadata
    return metadata

@router.get("/video/{video_id}/stream")
async def stream_video(video_id: str):
    metadata = await get_video_metadata(video_id)
    p = Path(metadata.file_path)
    if not p.exists():
        raise HTTPException(status_code=404, detail="Video file not found")
    ext = p.suffix.lower()
    media_type = "video/mp4" if ext == ".mp4" else "video/quicktime" if ext == ".mov" else "video/webm"
    return FileResponse(p, media_type=media_type)

@router.get("/video/{video_id}/frame/{frame_idx}")
async def get_video_frame(
    video_id: str,
    frame_idx: int,
    timestamp: Optional[float] = Query(None)
):
    metadata = await get_video_metadata(video_id)
    frame = FrameExtractor.extract_single_frame(
        video_path=Path(metadata.file_path),
        timestamp_sec=timestamp,
        frame_idx=frame_idx,
        fps=metadata.fps
    )

    success, buffer = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    if not success:
        raise HTTPException(status_code=500, detail="Frame encoding error")

    return Response(content=buffer.tobytes(), media_type="image/jpeg")

@router.post("/template/upload")
async def upload_template(file: UploadFile = File(...)):
    template_id = f"tmpl_{uuid.uuid4().hex[:8]}"
    target_path = TEMPLATE_DIR / f"{template_id}.png"

    contents = await file.read()
    with open(target_path, "wb") as f:
        f.write(contents)

    img_array = np.frombuffer(contents, dtype=np.uint8)
    template_img = cv2.imdecode(img_array, cv2.IMREAD_UNCHANGED)
    if template_img is None:
        raise HTTPException(status_code=400, detail="Invalid image file for template.")

    template_cache[template_id] = template_img
    h, w = template_img.shape[:2]
    has_alpha = len(template_img.shape) == 3 and template_img.shape[2] == 4

    return {
        "template_id": template_id,
        "width": w,
        "height": h,
        "has_alpha": has_alpha,
    }

@router.post("/template/match")
async def match_template(
    video_id: str = Form(...),
    frame_idx: int = Form(0),
    template_id: str = Form(...)
):
    metadata = await get_video_metadata(video_id)
    if template_id not in template_cache:
        tmpl_path = TEMPLATE_DIR / f"{template_id}.png"
        if not tmpl_path.exists():
            raise HTTPException(status_code=404, detail="Template not found")
        template_cache[template_id] = cv2.imread(str(tmpl_path), cv2.IMREAD_UNCHANGED)

    template_img = template_cache[template_id]
    frame = FrameExtractor.extract_single_frame(
        video_path=Path(metadata.file_path),
        frame_idx=frame_idx,
        fps=metadata.fps
    )

    detector = TemplateDetector(template_img)
    result = detector.match(frame)
    if not result:
        return {"matched": False, "message": "No match found with sufficient confidence."}

    return {"matched": True, "result": result.to_dict()}

@router.post("/mask/preview")
async def preview_mask(
    video_id: str,
    frame_idx: int,
    geometry: MaskGeometry
):
    metadata = await get_video_metadata(video_id)
    frame = FrameExtractor.extract_single_frame(
        video_path=Path(metadata.file_path),
        frame_idx=frame_idx,
        fps=metadata.fps
    )

    h, w = frame.shape[:2]
    mask = MaskService.create_mask_from_geometry(geometry, (h, w), frame)

    # Create translucent red overlay on original frame
    overlay = frame.copy()
    overlay[mask > 0] = [30, 40, 230]  # Vibrant Red/Crimson in BGR
    blended = cv2.addWeighted(overlay, 0.6, frame, 0.4, 0)

    # Draw contour outline for precision
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(blended, contours, -1, (0, 255, 255), 2)  # Yellow border

    success, buffer = cv2.imencode(".jpg", blended, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
    if not success:
        raise HTTPException(status_code=500, detail="Mask preview rendering failed")

    return Response(content=buffer.tobytes(), media_type="image/jpeg")

@router.post("/job/estimate", response_model=EstimationResponse)
async def estimate_job(
    video_id: str,
    geometry: MaskGeometry,
    settings: ProcessingSettings
):
    metadata = await get_video_metadata(video_id)
    return job_manager.estimate_job(metadata, geometry, settings)

@router.post("/job/preview")
async def generate_preview(request: PreviewRequest):
    metadata = await get_video_metadata(request.video_id)
    template_img = None
    if request.mask_geometry.template_id and request.mask_geometry.template_id in template_cache:
        template_img = template_cache[request.mask_geometry.template_id]

    preview_url = await job_manager.generate_preview(request, metadata, template_img)
    return {"preview_url": preview_url}

@router.get("/job/preview_file/{filename}")
async def get_preview_file(filename: str):
    file_path = OUTPUT_DIR / filename
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Preview file not found")
    return FileResponse(file_path, media_type="video/mp4")

@router.post("/job/start", response_model=JobManifest)
async def start_job(request: StartJobRequest):
    from backend.services.hdr_guard import HDRGuard, ERROR_CODE_HDR_BLOCKED
    metadata = await get_video_metadata(request.video_id)

    # HDR Hard Block: true HDR sources (PQ/HLG/Dolby Vision/HDR_UNCERTAIN) are
    # unconditionally blocked. There is no acknowledgement bypass.
    # SDR_HIGH_BIT_DEPTH (10-bit BT.709) is allowed with a warning.
    if metadata.hdr_status and HDRGuard.is_hard_blocked(metadata.hdr_status):
        raise HTTPException(
            status_code=422,
            detail=HDRGuard.build_block_error(metadata.hdr_status)
        )

    template_img = None
    if request.mask_geometry.template_id and request.mask_geometry.template_id in template_cache:
        template_img = template_cache[request.mask_geometry.template_id]

    try:
        manifest = job_manager.start_job(metadata, request.mask_geometry, request.settings, template_img)
    except ValueError as e:
        raise HTTPException(
            status_code=422,
            detail={"code": ERROR_CODE_HDR_BLOCKED, "message": str(e)}
        )
    return manifest

@router.get("/job/status/{job_id}", response_model=JobManifest)
async def get_job_status(job_id: str):
    manifest = job_manager.load_manifest(job_id)
    if not manifest:
        raise HTTPException(status_code=404, detail="Job not found")
    return manifest

@router.post("/job/{job_id}/pause")
async def pause_job(job_id: str):
    success = job_manager.pause_job(job_id)
    return {"success": success}

@router.post("/job/{job_id}/resume")
async def resume_job(job_id: str):
    success = job_manager.resume_job(job_id)
    return {"success": success}

@router.post("/job/{job_id}/cancel")
async def cancel_job(job_id: str):
    success = job_manager.cancel_job(job_id)
    return {"success": success}

@router.get("/job/{job_id}/download")
async def download_job_output(job_id: str):
    manifest = job_manager.load_manifest(job_id)
    if not manifest or not manifest.output_path:
        raise HTTPException(status_code=404, detail="Export not ready or job not found")

    p = Path(manifest.output_path)
    if not p.exists():
        raise HTTPException(status_code=404, detail="Output file missing on disk")

    orig_name = None
    if getattr(manifest, "original_filename", None):
        orig_name = manifest.original_filename
    elif manifest.video_id in video_metadata_cache:
        orig_name = video_metadata_cache[manifest.video_id].filename
    else:
        matches = list(UPLOAD_DIR.glob(f"{manifest.video_id}.*"))
        if matches:
            orig_name = matches[0].name

    if orig_name:
        orig_stem = Path(orig_name).stem
        if orig_stem.startswith("aive_"):
            clean_stem = orig_stem
        else:
            clean_stem = f"aive_{orig_stem}"
    else:
        clean_stem = "aive_video"

    ext = p.suffix or ".mp4"
    download_filename = f"{clean_stem}{ext}"

    return FileResponse(
        p,
        media_type="video/mp4",
        filename=download_filename
    )

@router.post("/gemini/auto-detect", response_model=GeminiDetectResponse)
async def auto_detect_gemini_watermark(request: GeminiDetectRequest):
    metadata = await get_video_metadata(request.video_id)
    frame = FrameExtractor.extract_single_frame(
        video_path=Path(metadata.file_path),
        frame_idx=request.frame_idx,
        fps=metadata.fps
    )
    # Check current frame first
    result = reverse_alpha_remover.detect_watermark(frame)
    if not result:
        # Multi-frame sample sweep across video
        sample_indices = [0, 5, 15, 30, metadata.total_frames // 2, max(0, metadata.total_frames - 10)]
        for s_idx in sample_indices:
            if s_idx == request.frame_idx or s_idx >= metadata.total_frames:
                continue
            sf = FrameExtractor.extract_single_frame(
                video_path=Path(metadata.file_path),
                frame_idx=s_idx,
                fps=metadata.fps
            )
            result = reverse_alpha_remover.detect_watermark(sf)
            if result:
                break

    if not result:
        return GeminiDetectResponse(
            detected=False,
            message="No Gemini watermark detected with high confidence in ROI."
        )
    return GeminiDetectResponse(
        detected=True,
        x=result["x"],
        y=result["y"],
        width=result["width"],
        height=result["height"],
        confidence=result["confidence"],
        alpha_gain=result.get("alpha_gain", 1.0),
        profile=result.get("profile", "auto"),
        margin_right=result.get("margin_right"),
        margin_bottom=result.get("margin_bottom"),
        message="Gemini watermark detected successfully via Reverse Alpha analysis."
    )

@router.post("/gemini/preview-frame")
async def preview_gemini_frame(request: GeminiPreviewFrameRequest):
    metadata = await get_video_metadata(request.video_id)
    frame = FrameExtractor.extract_single_frame(
        video_path=Path(metadata.file_path),
        frame_idx=request.frame_idx,
        fps=metadata.fps
    )

    pos = None
    if request.x is not None and request.y is not None and request.width and request.height:
        pos = {
            "x": request.x,
            "y": request.y,
            "width": request.width,
            "height": request.height,
            "alpha_gain": request.alpha_gain,
            "profile": getattr(request, "profile", "auto") or "auto"
        }

    cleaned, _ = reverse_alpha_remover.remove_watermark_from_frame(
        frame=frame,
        position=pos,
        alpha_gain=request.alpha_gain
    )

    success, buffer = cv2.imencode(".jpg", cleaned, [int(cv2.IMWRITE_JPEG_QUALITY), 95])
    if not success:
        raise HTTPException(status_code=500, detail="Frame encoding failed")

    return Response(content=buffer.tobytes(), media_type="image/jpeg")

@router.post("/inpaint/preview-frame")
async def preview_custom_inpaint_frame(request: SingleFrameInpaintRequest):
    metadata = await get_video_metadata(request.video_id)
    curr_frame = FrameExtractor.extract_single_frame(
        video_path=Path(metadata.file_path),
        frame_idx=request.frame_idx,
        fps=metadata.fps
    )
    h, w = curr_frame.shape[:2]

    # Sample candidate neighbor frames for temporal background recovery
    neighbor_frames = {}
    neighbor_masks = {}
    if request.frame_idx > 3:
        f0 = FrameExtractor.extract_single_frame(
            video_path=Path(metadata.file_path),
            frame_idx=0,
            fps=metadata.fps
        )
        neighbor_frames[-request.frame_idx] = f0
        neighbor_masks[-request.frame_idx] = np.zeros((h, w), dtype=np.uint8)

    mask = np.zeros((h, w), dtype=np.uint8)
    x = max(0, min(w - 1, request.x))
    y = max(0, min(h - 1, request.y))
    bw = max(1, min(w - x, request.width))
    bh = max(1, min(h - y, request.height))
    mask[y:y+bh, x:x+bw] = 255

    if request.dilation_px > 0:
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (request.dilation_px * 2 + 1, request.dilation_px * 2 + 1))
        mask = cv2.dilate(mask, kernel)

    settings = ProcessingSettings(quality_mode="BALANCED", ai_provider="local_classical", temporal_recovery_window=50)
    pipeline = InpaintingPipeline(settings)

    cleaned, _ = await pipeline.process_frame(
        frame_idx=request.frame_idx,
        curr_frame=curr_frame,
        curr_mask=mask,
        prev_result_frame=None,
        neighbor_frames=neighbor_frames,
        neighbor_masks=neighbor_masks,
        is_scene_cut=False
    )

    success, buffer = cv2.imencode(".jpg", cleaned, [int(cv2.IMWRITE_JPEG_QUALITY), 95])
    if not success:
        raise HTTPException(status_code=500, detail="Frame encoding failed")

    return Response(content=buffer.tobytes(), media_type="image/jpeg")



