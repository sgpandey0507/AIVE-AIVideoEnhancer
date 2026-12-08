from typing import Optional, List, Dict, Any
from pydantic import BaseModel, Field

class ColorMetadata(BaseModel):
    color_space: Optional[str] = "bt709"
    color_primaries: Optional[str] = "bt709"
    color_transfer: Optional[str] = "bt709"
    matrix_coefficients: Optional[str] = "bt709"
    color_range: Optional[str] = "tv"  # 'tv' (limited 16-235) or 'pc' (full 0-255)
    bit_depth: int = 8
    chroma_subsampling: str = "yuv420p"
    hdr_format: str = "SDR"  # 'SDR', 'HDR10', 'HLG', 'Dolby Vision'

class HDRStatusInfo(BaseModel):
    is_hdr: bool = False
    # Classification values (canonical set):
    #   SDR_8BIT            — standard 8-bit BT.709, fully safe
    #   SDR_HIGH_BIT_DEPTH  — 10/12-bit BT.709 SDR, precision warning, processing allowed
    #   HDR_PQ              — SMPTE ST 2084 (HDR10), BLOCKED
    #   HDR_HLG             — ARIB STD-B67, BLOCKED
    #   DOLBY_VISION        — Dolby Vision, BLOCKED
    #   HDR_UNCERTAIN       — ambiguous high-bit-depth HDR, BLOCKED
    # Legacy aliases: SDR_SAFE, HDR_UNSUPPORTED, HDR_METADATA_UNCERTAIN
    classification: str = "SDR_8BIT"
    hdr_type: Optional[str] = None  # "PQ", "HLG", "Dolby Vision", "UNKNOWN_HDR", None
    bit_depth: int = 8
    primaries: Optional[str] = None
    transfer: Optional[str] = None
    matrix: Optional[str] = None
    safe_for_current_pipeline: bool = True
    warning_message: Optional[str] = None

class AudioExecutionStatus(BaseModel):
    """Summarised audio result reported in job manifests / API. UI values: COPIED | TRANSCODED | NO_AUDIO | UNSUPPORTED"""
    action: str = "none"  # "COPIED", "TRANSCODED", "NO_AUDIO", "UNSUPPORTED"
    source_codec: Optional[str] = None
    output_codec: Optional[str] = None
    lossless_copy: bool = False
    reason: Optional[str] = None
    bitrate_kbps: Optional[int] = None

class AudioDetailedExecutionStatus(BaseModel):
    """
    Full two-layer audio policy decision (container compatibility + playback preference).
    Returned by AudioExportPolicy.resolve_detailed() for transparent reporting.
    """
    source_codec: Optional[str] = None
    container: str = "mp4"
    container_copy_supported: bool = False
    playback_target: str = "maximum_compatibility"
    playback_copy_recommended: bool = False
    action: str = "TRANSCODED"   # "COPIED" | "TRANSCODED" | "NO_AUDIO"
    output_codec: Optional[str] = None
    output_bitrate: Optional[str] = None
    reason: str = ""
    ffmpeg_args: List[str] = Field(default_factory=list)

class HDRConversionMetadata(BaseModel):
    conversion_style: str = "natural"       # natural, bright, cinema
    target_peak_nits: int = 600             # 600, 1000
    sdr_reference_white_nits: float = 100.0
    output_mastering_peak: int = 1000
    estimated_max_cll: Optional[int] = None
    estimated_max_fall: Optional[int] = None
    generated_metadata: bool = True
    engine_version: str = "sdr-hdr-v1"

class VideoStreamDetailedInfo(BaseModel):
    index: int = 0
    codec_name: str = "h264"
    codec_long_name: Optional[str] = None
    profile: Optional[str] = "High"
    level: Optional[int] = None
    width: int = 1920
    height: int = 1080
    display_aspect_ratio: Optional[str] = "16:9"
    sample_aspect_ratio: Optional[str] = "1:1"
    fps: float = 30.0
    r_frame_rate: Optional[str] = "30/1"
    avg_frame_rate: Optional[str] = "30/1"
    is_vfr: bool = False
    bit_rate: Optional[int] = None
    total_frames: int = 0
    color: ColorMetadata = Field(default_factory=ColorMetadata)
    hdr_status: Optional[HDRStatusInfo] = None

class AudioStreamDetailedInfo(BaseModel):
    index: int = 1
    codec_name: str = "aac"
    codec_long_name: Optional[str] = None
    channels: Optional[int] = 2
    channel_layout: Optional[str] = "stereo"
    sample_rate: Optional[int] = 48000
    bit_rate: Optional[int] = None
    duration: Optional[float] = None
    export_action: Optional[str] = None  # "COPIED", "TRANSCODED"
    export_compatibility: Optional[str] = None

class QualityMetricItem(BaseModel):
    score: float = 0.0  # Normalized 0.0 - 1.0 or natural metric value
    rating: str = "GOOD"  # EXCELLENT, GOOD, FAIR, POOR, CRITICAL
    details: Optional[str] = None
    uncertain: bool = False

class RecommendedCleanupPlan(BaseModel):
    deblock_enabled: bool = False
    deblock_strength: float = 0.0  # 0.0 - 1.0
    denoise_enabled: bool = False
    denoise_strength: float = 0.0  # 0.0 - 1.0
    deband_enabled: bool = False
    deband_strength: float = 0.0  # 0.0 - 1.0
    sharpen_enabled: bool = False
    sharpen_strength: float = 0.0  # 0.0 - 1.0
    recommended_scaler: str = "lanczos"
    reasons: List[str] = []

class SourceQualityAnalysis(BaseModel):
    analyzed_at: Optional[str] = None
    frames_sampled: int = 0
    blockiness: QualityMetricItem = Field(default_factory=QualityMetricItem)
    noise_grain: QualityMetricItem = Field(default_factory=QualityMetricItem)
    grain_or_texture_uncertain: bool = False
    banding: QualityMetricItem = Field(default_factory=QualityMetricItem)
    sharpness: QualityMetricItem = Field(default_factory=QualityMetricItem)
    motion_magnitude: QualityMetricItem = Field(default_factory=QualityMetricItem)
    texture_entropy: QualityMetricItem = Field(default_factory=QualityMetricItem)
    bitrate_adequacy: QualityMetricItem = Field(default_factory=QualityMetricItem)
    bpppf: float = 0.0  # bits per pixel per frame
    content_type_hint: str = "NATURAL_ACTION"  # NATURAL_STATIC, NATURAL_ACTION, CGI_CLEAN, SCREEN_RECORDING, DARK_BANDED, HIGH_GRAIN
    overall_quality_score: float = 80.0  # 0 - 100
    recommended_cleanup: RecommendedCleanupPlan = Field(default_factory=RecommendedCleanupPlan)
    summary: str = ""

class ResolvedEnhancementPlan(BaseModel):
    enhancement_mode: str = "tv_enhanced"  # preserve, tv_enhanced, archive
    performance_mode: str = "balanced"     # fast, balanced, best_quality
    playback_target: str = "modern_4k_tv"  # modern_4k_tv, maximum_compatibility, editing_archive
    
    # Deblocking
    deblock_applied: bool = False
    deblock_strength: float = 0.0
    deblock_filter: Optional[str] = None
    
    # Denoising
    denoise_applied: bool = False
    denoise_strength: float = 0.0
    denoise_filter: Optional[str] = None
    
    # Debanding
    deband_applied: bool = False
    deband_strength: float = 0.0
    deband_filter: Optional[str] = None
    
    # Scaling
    scaler_applied: bool = False
    target_width: int = 1920
    target_height: int = 1080
    scaler_filter: Optional[str] = None
    
    # Sharpening
    sharpen_applied: bool = False
    sharpen_strength: float = 0.0
    sharpen_filter: Optional[str] = None
    
    # Color & Bit Depth
    pixel_format: str = "yuv420p10le"
    bit_depth: int = 10
    color_space: str = "bt709"
    color_primaries: str = "bt709"
    color_transfer: str = "bt709"
    color_range: str = "tv"
    
    # Encoder & Audio
    video_encoder: str = "libx265"
    encoder_preset: str = "medium"
    crf: Optional[int] = 18
    bitrate_target: Optional[str] = None
    audio_action: str = "COPIED"
    audio_codec: Optional[str] = None
    
    # Full Combined Single-Pass FFmpeg Filter Graph
    full_vf_filter: Optional[str] = None
    reasons: List[str] = []

class MediaAnalysis(BaseModel):
    format_name: str = "mov,mp4,m4a,3gp,3g2,mj2"
    format_long_name: Optional[str] = "QuickTime / MOV"
    file_size_bytes: int = 0
    duration_sec: float = 0.0
    bit_rate: Optional[int] = None
    video_stream: Optional[VideoStreamDetailedInfo] = None
    audio_streams: List[AudioStreamDetailedInfo] = []
    aspect_ratio_category: str = "16:9"  # '16:9', '9:16', '1:1', '4:3', '21:9', 'Custom'
    summary_label: str = ""
    hdr_status: Optional[HDRStatusInfo] = None
    audio_policy: Optional[AudioExecutionStatus] = None
    quality_analysis: Optional[SourceQualityAnalysis] = None
    enhancement_plan: Optional[ResolvedEnhancementPlan] = None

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
    aspect_ratio: Optional[str] = "16:9"
    color: Optional[ColorMetadata] = None
    hdr_status: Optional[HDRStatusInfo] = None
    audio_policy: Optional[AudioExecutionStatus] = None
    media_analysis: Optional[MediaAnalysis] = None
    quality_analysis: Optional[SourceQualityAnalysis] = None
    enhancement_plan: Optional[ResolvedEnhancementPlan] = None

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
    ai_provider: str = "reverse_alpha"  # reverse_alpha, local_classical
    is_gemini_watermark: bool = True
    reverse_alpha_gain: float = 1.0
    reverse_alpha_profile: Optional[str] = "auto"
    apply_footprint_polish: bool = True
    crop_padding_ratio: float = 0.5  # 0.25 to 1.0
    temporal_recovery_window: int = 20  # search window frames
    
    # TV Enhancement Engine Settings
    enhancement_mode: str = "tv_enhanced"  # preserve, tv_enhanced, archive
    performance_mode: str = "balanced"     # fast, balanced, best_quality
    playback_target: str = "modern_4k_tv"  # modern_4k_tv, maximum_compatibility, editing_archive
    deblock_mode: str = "auto"             # auto, off, light, medium, strong
    denoise_mode: str = "auto"             # auto, off, light, medium, strong
    deband_mode: str = "auto"              # auto, off, light, medium, strong
    sharpen_mode: str = "auto"             # auto, off, light, medium, strong
    pixel_format_mode: str = "auto"        # auto, 10bit_sdr, 8bit
    grain_preservation: bool = True
    
    export_resolution: str = "original"  # original, 720p, 1080p, 1440p, 2160p, 4k, 8k, custom
    export_width: Optional[int] = None
    export_height: Optional[int] = None
    export_scaler: str = "lanczos"  # lanczos, spline36, bicubic, bilinear
    export_sharpen: bool = False
    sharpen_strength: float = 0.25
    export_codec: Optional[str] = None  # h264, hevc, prores, auto
    export_quality_preset: str = "high"  # standard, high, max, near_lossless
    export_crf: Optional[int] = None
    preserve_audio: bool = True
    allow_hdr_sdr_processing: bool = False
    
    # Processing Engine Selection (Dual Engine Architecture)
    processing_engine: str = "auto"       # auto, browser_webgpu, server

    # Dynamic Range & SDR -> HDR10 Conversion Options
    dynamic_range_mode: str = "preserve"  # preserve, enhanced_sdr, convert_hdr10
    hdr_style: str = "bright"             # bright, natural, cinema
    hdr_peak: int = 600                   # 600, 1000
    lut_preset: Optional[str] = "none"
    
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
    engine_used: Optional[str] = None  # server, browser_webgpu

class JobManifest(BaseModel):
    job_id: str
    video_id: str
    original_filename: Optional[str] = None
    created_at: str
    updated_at: str
    status: str = "pending"
    settings: ProcessingSettings
    mask_geometry: MaskGeometry
    completed_frames: List[int] = []
    failed_frames: List[int] = []
    output_path: Optional[str] = None
    preview_path: Optional[str] = None
    audio_status: Optional[AudioExecutionStatus] = None
    engine_used: Optional[str] = None  # server, browser_webgpu
    hdr_status: Optional[HDRStatusInfo] = None
    quality_analysis: Optional[SourceQualityAnalysis] = None
    enhancement_plan: Optional[ResolvedEnhancementPlan] = None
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
    audio_policy: Optional[AudioExecutionStatus] = None
    hdr_status: Optional[HDRStatusInfo] = None
    quality_analysis: Optional[SourceQualityAnalysis] = None
    enhancement_plan: Optional[ResolvedEnhancementPlan] = None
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



