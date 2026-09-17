from typing import Optional, List, Dict, Any
from pydantic import BaseModel, Field

class AudioStreamInfo(BaseModel):
    index: int
    codec_name: str
    channels: Optional[int] = None
    sample_rate: Optional[int] = None
    bit_rate: Optional[int] = None

class VideoMetadata(BaseModel):
    video_id: str
    filename: str
    file_path: str
    codec: str
    width: int
    height: int
    fps: float
    duration: float
    total_frames: int
    audio_streams: List[AudioStreamInfo] = []
    rotation: int = 0
    pixel_format: str = "yuv420p"
    size_bytes: int = 0

class RectSelection(BaseModel):
    x: float
    y: float
    width: float
    height: float

class BrushStroke(BaseModel):
    points: List[List[float]]  # [[x1, y1], [x2, y2], ...]
    radius: float = 15.0
    is_erase: bool = False

class MaskGeometry(BaseModel):
    type: str = "rect"  # 'rect', 'brush', 'polygon', 'template'
    rect: Optional[RectSelection] = None
    brush_strokes: Optional[List[BrushStroke]] = None
    polygon_points: Optional[List[List[float]]] = None
    template_id: Optional[str] = None
    dilation_px: int = 6
    feather_px: int = 2
    ghost_suppression: bool = False
    semi_transparent: bool = False
    custom_mask_data_url: Optional[str] = None  # Direct raster mask upload from canvas

class ProcessingSettings(BaseModel):
    quality_mode: str = "BALANCED"  # FAST, BALANCED, HIGH_QUALITY
    object_type: str = "STATIC"      # STATIC, MOVING, SEMI_TRANSPARENT
    ai_provider: str = "gemini"      # gemini, reverse_alpha, local_classical, local_model
    is_gemini_watermark: bool = False
    reverse_alpha_gain: float = 1.0
    reverse_alpha_profile: Optional[str] = "auto"
    crop_padding_ratio: float = 0.5  # 0.25 to 1.0
    temporal_recovery_window: int = 20  # search window frames
    max_parallel_ai_requests: int = 2
    export_resolution: str = "original"  # original, 1080p, 720p
    export_codec: Optional[str] = None
    start_frame: int = 0
    end_frame: Optional[int] = None

class JobProgress(BaseModel):
    stage: str = "pending"  # pending, analyzing, extracting, tracking, recovering, inpainting, stabilizing, encoding, completed, failed, paused, cancelled
    current_frame: int = 0
    total_frames: int = 0
    percentage: float = 0.0
    elapsed_sec: float = 0.0
    eta_sec: Optional[float] = None
    fps_speed: Optional[float] = None
    message: str = "Initializing"
    frames_temporal_recovered: int = 0
    frames_ai_reconstructed: int = 0
    frames_classical_inpainted: int = 0
    frames_reverse_alpha: int = 0

class JobManifest(BaseModel):
    job_id: str
    video_id: str
    created_at: str
    updated_at: str
    status: str = "pending"
    settings: ProcessingSettings
    mask_geometry: MaskGeometry
    completed_frames: List[int] = []
    failed_frames: List[int] = []
    output_path: Optional[str] = None
    preview_path: Optional[str] = None
    error: Optional[str] = None
    progress: JobProgress = Field(default_factory=JobProgress)

class EstimationResponse(BaseModel):
    total_frames: int
    frames_likely_ai: int
    frames_likely_temporal: int
    frames_likely_classical: int
    frames_likely_reverse_alpha: int = 0
    estimated_api_calls: int
    estimated_disk_mb: float
    estimated_duration_sec: float
    notes: List[str]

class PreviewRequest(BaseModel):
    video_id: str
    timestamp_sec: float
    duration_sec: float = 3.0
    mask_geometry: MaskGeometry
    settings: ProcessingSettings

class StartJobRequest(BaseModel):
    video_id: str
    mask_geometry: MaskGeometry
    settings: ProcessingSettings

class GeminiDetectRequest(BaseModel):
    video_id: str
    frame_idx: int = 0

class GeminiDetectResponse(BaseModel):
    detected: bool
    x: Optional[int] = None
    y: Optional[int] = None
    width: Optional[int] = None
    height: Optional[int] = None
    confidence: Optional[float] = None
    alpha_gain: Optional[float] = 1.0
    profile: Optional[str] = "auto"
    margin_right: Optional[int] = None
    margin_bottom: Optional[int] = None
    message: Optional[str] = None

class GeminiPreviewFrameRequest(BaseModel):
    video_id: str
    frame_idx: int = 0
    x: Optional[int] = None
    y: Optional[int] = None
    width: Optional[int] = None
    height: Optional[int] = None
    alpha_gain: float = 1.0
    profile: Optional[str] = "auto"

class SingleFrameInpaintRequest(BaseModel):
    video_id: str
    frame_idx: int = 0
    x: int
    y: int
    width: int
    height: int
    dilation_px: int = 4
    feather_px: int = 2



