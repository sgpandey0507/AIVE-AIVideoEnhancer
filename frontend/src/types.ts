export interface ColorMetadata {
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  matrix_coefficients?: string;
  color_range?: string;
  bit_depth: number;
  chroma_subsampling: string;
  hdr_format: string;
}

export interface HDRStatusInfo {
  is_hdr: boolean;
  classification:
    | 'SDR_8BIT'
    | 'SDR_HIGH_BIT_DEPTH'
    | 'HDR10_PQ'
    | 'HDR_HLG'
    | 'DOLBY_VISION_UNSUPPORTED'
    | 'HDR10_PLUS_UNSUPPORTED'
    | 'HDR_UNCERTAIN'
    | 'SDR_SAFE'
    | 'HDR_UNSUPPORTED'
    | 'HDR_METADATA_UNCERTAIN'
    | string;
  hdr_type?: string;
  bit_depth: number;
  primaries?: string;
  transfer?: string;
  matrix?: string;
  safe_for_current_pipeline: boolean;
  warning_message?: string;
}

export interface AudioExecutionStatus {
  action: 'COPIED' | 'TRANSCODED' | 'NO_AUDIO' | 'UNSUPPORTED' | string;
  source_codec?: string;
  output_codec?: string;
  lossless_copy: boolean;
  reason?: string;
  bitrate_kbps?: number;
}

export interface VideoStreamDetailedInfo {
  index: number;
  codec_name: string;
  codec_long_name?: string;
  profile?: string;
  level?: number;
  width: number;
  height: number;
  display_aspect_ratio?: string;
  sample_aspect_ratio?: string;
  fps: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  is_vfr: boolean;
  bit_rate?: number;
  total_frames: number;
  color: ColorMetadata;
  hdr_status?: HDRStatusInfo;
}

export interface AudioStreamDetailedInfo {
  index: number;
  codec_name: string;
  codec_long_name?: string;
  channels?: number;
  channel_layout?: string;
  sample_rate?: number;
  bit_rate?: number;
  duration?: number;
  export_action?: 'COPIED' | 'TRANSCODED' | string;
  export_compatibility?: string;
}

// ─────────────────────────────────────────────────────────────────
// TV Enhancement Engine Types
// ─────────────────────────────────────────────────────────────────

export interface QualityMetricItem {
  score: number;
  rating: 'EXCELLENT' | 'GOOD' | 'FAIR' | 'POOR';
  details?: string;
}

export interface RecommendedCleanupPlan {
  deblock_enabled: boolean;
  deblock_strength: number;
  denoise_enabled: boolean;
  denoise_strength: number;
  deband_enabled: boolean;
  deband_strength: number;
  sharpen_enabled: boolean;
  sharpen_strength: number;
  reasons: string[];
}

export interface SourceQualityAnalysis {
  analyzed_at: string;
  frames_sampled: number;
  blockiness?: QualityMetricItem;
  noise_grain?: QualityMetricItem;
  grain_or_texture_uncertain: boolean;
  banding?: QualityMetricItem;
  sharpness?: QualityMetricItem;
  motion_magnitude?: QualityMetricItem;
  texture_entropy?: QualityMetricItem;
  bitrate_adequacy?: QualityMetricItem;
  bpppf?: number;
  content_type_hint?: string;
  overall_quality_score: number;
  recommended_cleanup?: RecommendedCleanupPlan;
}

export interface ResolvedEnhancementPlan {
  enhancement_mode: string;
  performance_mode: string;
  playback_target: string;
  mode?: string;             // Legacy alias for compatibility
  performance?: string;      // Legacy alias for compatibility
  source_width?: number;
  source_height?: number;
  target_width: number;
  target_height: number;
  scaler_applied: boolean;
  scaler_filter?: string;
  deblock_applied: boolean;
  deblock_strength?: number;
  deblock_filter?: string;
  denoise_applied: boolean;
  denoise_strength?: number;
  denoise_filter?: string;
  deband_applied: boolean;
  deband_strength?: number;
  deband_filter?: string;
  sharpen_applied: boolean;
  sharpen_strength?: number;
  sharpen_filter?: string;
  pixel_format: string;
  bit_depth: number;
  video_encoder: string;
  encoder_preset?: string;
  crf?: number;
  bitrate_target?: string;
  video_bitrate?: string;   // Legacy alias for compatibility
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_range?: string;
  audio_action?: string;
  audio_codec?: string;
  full_vf_filter?: string;
  reasons: string[];
}

// ─────────────────────────────────────────────────────────────────

export interface MediaAnalysis {
  format_name: string;
  format_long_name?: string;
  file_size_bytes: number;
  duration_sec: number;
  bit_rate?: number;
  video_stream?: VideoStreamDetailedInfo;
  audio_streams: AudioStreamDetailedInfo[];
  aspect_ratio_category: string;
  summary_label: string;
  hdr_status?: HDRStatusInfo;
  audio_policy?: AudioExecutionStatus;
  quality_analysis?: SourceQualityAnalysis;
  enhancement_plan?: ResolvedEnhancementPlan;
}

export interface AudioStreamInfo {
  index: number;
  codec_name: string;
  channels?: number;
  sample_rate?: number;
  bit_rate?: number;
}

export interface VideoMetadata {
  video_id: string;
  filename: string;
  file_path: string;
  codec: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  total_frames: number;
  is_vfr?: boolean;
  min_fps?: number;
  max_fps?: number;
  audio_streams: AudioStreamInfo[];
  rotation: number;
  pixel_format: string;
  size_bytes: number;
  aspect_ratio?: string;
  color?: ColorMetadata;
  hdr_status?: HDRStatusInfo;
  audio_policy?: AudioExecutionStatus;
  media_analysis?: MediaAnalysis;
  quality_analysis?: SourceQualityAnalysis;
  enhancement_plan?: ResolvedEnhancementPlan;
  browser_hdr_status?: BrowserHDRPipelineStatus;
}

export interface RectSelection {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrushStroke {
  points: [number, number][];
  radius: number;
  is_erase: boolean;
}

export interface MaskGeometry {
  type: 'rect' | 'brush' | 'polygon' | 'template';
  rect?: RectSelection;
  brush_strokes?: BrushStroke[];
  polygon_points?: [number, number][];
  template_id?: string;
  dilation_px: number;
  feather_px: number;
  ghost_suppression: boolean;
  semi_transparent: boolean;
  custom_mask_data_url?: string;
}

export type ProcessingEngine = 'auto' | 'browser_webgpu' | 'server';

export interface WebGPUCapabilityResult {
  has_webgpu: boolean;
  has_webcodecs_decoder: boolean;
  has_webcodecs_encoder: boolean;
  supported_encoders: string[];
  has_webcodecs_audio_decoder?: boolean;
  has_webcodecs_audio_encoder?: boolean;
  supported_audio_encoders?: string[];
  /** Release-1 product policy: Google Chrome only. */
  release1_chrome_supported?: boolean;
  browser_family?: string;
  browser_name?: string;
  has_cross_origin_isolation?: boolean;
  has_h264_encoder?: boolean;
  recommended_engine: ProcessingEngine;
  device_name?: string;
  vendor_name?: string;
  reason?: string;
}

export interface BrowserEngineProgress {
  current_frame: number;
  total_frames: number;
  percentage: number;
  fps: number;
  status: 'idle' | 'initializing' | 'processing' | 'encoding' | 'completed' | 'failed' | 'fallback_server';
  message: string;
  blob_url?: string;
  error_message?: string;
}


export interface BrowserHDRPipelineStatus {
  source_is_hdr: boolean;
  source_bit_depth: number;
  source_transfer?: string;
  source_primaries?: string;
  source_matrix?: string;
  source_full_range?: boolean | null;
  decoder_codec?: string;
  decoded_frame_format?: string | null;
  raw_high_bit_planes_accessible: boolean;
  rgba16float_webgpu: boolean;
  hevc_main10_encoder: boolean;
  /** Native WebCodecs P10 decode + Main10 encode round-trip. */
  preserve_supported: boolean;
  /** Bundled local FFmpeg.wasm/x265 can supply the missing Main10 codec boundary. */
  wasm_main10_fallback_available?: boolean;
  /** True when either the native WebCodecs or local WASM route can preserve high bit depth. */
  browser_preserve_supported?: boolean;
  preservation_route?: 'webcodecs-main10' | 'wasm-main10' | 'native-required';
  browser_color_managed_preview: boolean;
  status: 'sdr' | 'hdr10_pq' | 'hlg' | 'high_bit_sdr' | 'unsupported_hdr' | 'unknown';
  reasons: string[];
}

export interface BrowserEnhancementConfig {
  enabled: boolean;
  deblock_strength: number;
  denoise_strength: number;
  deband_strength: number;
  sharpen_strength: number;
  grain_protection: boolean;
}

export interface ProcessingSettings {
  processing_engine?: ProcessingEngine;
  quality_mode: 'FAST' | 'BALANCED' | 'HIGH_QUALITY';
  object_type: 'STATIC' | 'MOVING' | 'SEMI_TRANSPARENT';
  ai_provider: 'reverse_alpha' | 'local_classical';
  is_gemini_watermark?: boolean;
  reverse_alpha_gain?: number;
  reverse_alpha_profile?: string;
  apply_footprint_polish?: boolean;
  crop_padding_ratio: number;
  temporal_recovery_window: number;
  export_resolution: string;
  export_container?: 'mp4' | 'mov';
  export_width?: number;
  export_height?: number;
  export_scaler?: 'lanczos' | 'spline36' | 'bicubic' | 'bilinear';
  export_sharpen?: boolean;
  sharpen_strength?: number;
  export_codec?: string;
  export_quality_preset?: 'standard' | 'high' | 'max' | 'near_lossless';
  export_crf?: number;
  preserve_audio?: boolean;
  allow_hdr_sdr_processing?: boolean;
  start_frame: number;
  end_frame?: number;
  // TV Enhancement Engine
  enhancement_mode?: 'preserve' | 'tv_enhanced' | 'archive';
  performance_mode?: 'fast' | 'balanced' | 'best_quality';
  playback_target?: 'modern_4k_tv' | 'maximum_compatibility' | 'editing_archive';
  deblock_mode?: 'auto' | 'off' | 'light' | 'medium' | 'strong';
  denoise_mode?: 'auto' | 'off' | 'light' | 'medium' | 'strong';
  deband_mode?: 'auto' | 'off' | 'light' | 'medium' | 'strong';
  sharpen_mode?: 'auto' | 'off' | 'light' | 'medium' | 'strong';
  pixel_format_mode?: 'auto' | '8bit' | '10bit_sdr';
  grain_preservation?: boolean;
  dynamic_range_mode?: 'preserve' | 'enhanced_sdr' | 'convert_hdr10';
  hdr_style?: 'natural' | 'bright' | 'cinema';
  hdr_peak?: number;
  lut_preset?: string;
  // Browser-only resolved enhancement parameters. Native ignores this field.
  browser_enhancement?: BrowserEnhancementConfig;
  browser_hdr_status?: BrowserHDRPipelineStatus;
}

export interface JobProgress {
  stage: string;
  current_frame: number;
  total_frames: number;
  percentage: number;
  elapsed_sec: number;
  eta_sec?: number;
  fps_speed?: number;
  message: string;
  frames_temporal_recovered: number;
  frames_ai_reconstructed: number;
  frames_classical_inpainted: number;
  frames_reverse_alpha?: number;
  engine_used?: string;
}

export interface JobManifest {
  job_id: string;
  video_id: string;
  created_at: string;
  updated_at: string;
  status: 'pending' | 'extracting' | 'analyzing' | 'tracking' | 'inpainting' | 'encoding' | 'completed' | 'failed' | 'paused' | 'cancelled';
  settings: ProcessingSettings;
  mask_geometry: MaskGeometry;
  completed_frames: number[];
  failed_frames: number[];
  output_path?: string;
  preview_path?: string;
  engine_used?: string;
  audio_status?: AudioExecutionStatus;
  hdr_status?: HDRStatusInfo;
  quality_analysis?: SourceQualityAnalysis;
  enhancement_plan?: ResolvedEnhancementPlan;
  error?: string;
  progress: JobProgress;
}

export interface EstimationResponse {
  total_frames: number;
  frames_likely_ai: number;
  frames_likely_temporal: number;
  frames_likely_classical: number;
  frames_likely_reverse_alpha?: number;
  estimated_api_calls: number;
  estimated_disk_mb: number;
  estimated_duration_sec: number;
  audio_policy?: AudioExecutionStatus;
  hdr_status?: HDRStatusInfo;
  quality_analysis?: SourceQualityAnalysis;
  enhancement_plan?: ResolvedEnhancementPlan;
  notes: string[];
}

export interface GeminiDetectResponse {
  detected: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  confidence?: number;
  alpha_gain?: number;
  profile?: string;
  margin_right?: number;
  margin_bottom?: number;
  message?: string;
}

export interface BatchQueueItem {
  id: string;
  file: File;
  name: string;
  size: number;
  status: 'pending' | 'inspecting' | 'ready' | 'processing' | 'completed' | 'error' | 'cancelled' | 'failed';
  metadata: VideoMetadata | null;
  maskGeometry: MaskGeometry;
  settings: ProcessingSettings;
  progress: {
    percentage: number;
    fps: number;
    current_frame: number;
    total_frames: number;
    message: string;
    status?: string;
  };
  resultUrl: string | null;
  errorMessage: string | null;
  geminiDetectInfo: GeminiDetectResponse | null;
  cleanedFrameUrl: string | null;
  thumbnailUrl: string | null;
  activeJob?: JobManifest | null;
  manifest?: JobManifest | null;
}

