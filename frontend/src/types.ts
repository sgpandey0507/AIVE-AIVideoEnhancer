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
  ai_provider: 'gemini' | 'reverse_alpha' | 'local_classical' | 'local_model';
  is_gemini_watermark?: boolean;
  reverse_alpha_gain?: number;
  reverse_alpha_profile?: string;
  crop_padding_ratio: number;
  temporal_recovery_window: number;
  max_parallel_ai_requests: number;
  export_resolution: 'original' | '1080p' | '720p';
  export_codec?: string;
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


