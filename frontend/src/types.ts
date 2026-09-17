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
  classification: 'SDR_SAFE' | 'HDR_UNSUPPORTED' | 'HDR_METADATA_UNCERTAIN';
  hdr_type?: string; // 'PQ' | 'HLG' | 'Dolby Vision' | 'UNKNOWN_HDR'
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
  audio_streams: AudioStreamInfo[];
  rotation: number;
  pixel_format: string;
  size_bytes: number;
  aspect_ratio?: string;
  color?: ColorMetadata;
  hdr_status?: HDRStatusInfo;
  audio_policy?: AudioExecutionStatus;
  media_analysis?: MediaAnalysis;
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

export interface ProcessingSettings {
  quality_mode: 'FAST' | 'BALANCED' | 'HIGH_QUALITY';
  object_type: 'STATIC' | 'MOVING' | 'SEMI_TRANSPARENT';
  ai_provider: 'reverse_alpha' | 'local_classical';
  is_gemini_watermark?: boolean;
  reverse_alpha_gain?: number;
  reverse_alpha_profile?: string;
  apply_footprint_polish?: boolean;
  crop_padding_ratio: number;
  temporal_recovery_window: number;
  export_resolution: string; // 'original' | '720p' | '1080p' | '1440p' | '4k' | '8k' | '1.5x' | '2x'
  export_width?: number;
  export_height?: number;
  export_scaler?: 'lanczos' | 'spline36' | 'bicubic' | 'bilinear';
  export_sharpen?: boolean;
  sharpen_strength?: number;
  export_codec?: string; // 'auto' | 'h264' | 'hevc' | 'prores'
  export_quality_preset?: 'standard' | 'high' | 'max' | 'near_lossless';
  export_crf?: number;
  preserve_audio?: boolean;
  allow_hdr_sdr_processing?: boolean;
  start_frame: number;
  end_frame?: number;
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
  audio_status?: AudioExecutionStatus;
  hdr_status?: HDRStatusInfo;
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
