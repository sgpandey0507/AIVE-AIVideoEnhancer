import React, { useState, useEffect, useRef } from 'react';
import {
  VideoMetadata, MaskGeometry, ProcessingSettings, JobManifest,
  EstimationResponse, RectSelection, GeminiDetectResponse,
  SourceQualityAnalysis, ResolvedEnhancementPlan
} from './types';
import { CanvasEditor } from './components/CanvasEditor';
import { ComparisonSlider } from './components/ComparisonSlider';
import { SettingsPanel } from './components/SettingsPanel';
import { Timeline } from './components/Timeline';
import { ProgressBar } from './components/ProgressBar';
import {
  Upload, Film, ShieldCheck, Sparkles, RefreshCw,
  Sliders, Layers, Video, Play, Pause, AlertCircle,
  Download, CheckCircle2, ChevronRight, Settings2,
  SlidersHorizontal, Trash2, ArrowRight, Loader2,
  FileVideo, Eye, Square, Box, MousePointer,
  RotateCcw, Sparkle, Maximize2, Zap, Monitor,
  Music, Volume2, VolumeX, Cpu, Check, Activity,
  AlertTriangle, ShieldAlert, Info
} from 'lucide-react';

import { probeWebGPUCapabilities } from './engine/capability';
import { resolveProcessingEngine } from './engine/engine_router';
import { BrowserWebGPUEngine } from './engine/browser_engine';
import { BrowserEnginePreview } from './components/BrowserEnginePreview';
import { detectGeminiWatermarkClientSide } from './engine/gemini_detector';
import { WebGPUCapabilityResult, BrowserEngineProgress } from './types';
import { sampleFramesAtFractions, sampleFrameUrlAtTimestamp, sampleFrameAtTimestamp } from './engine/browser_frame_sampler';

if (typeof window !== 'undefined') {
  (window as any).detectGeminiWatermarkClientSide = detectGeminiWatermarkClientSide;
  (window as any).sampleFrameAtTimestamp = sampleFrameAtTimestamp;
}
// Gate 5: Local browser preview via production WebGPU shader
import { browserLocalPreview } from './engine/browser_preview';
// Gate 6: Real metadata probe via Mediabunny
import { probeBrowserVideoMetadata } from './engine/browser_metadata_probe';

export default function App() {
  const [videoMetadata, setVideoMetadata] = useState<VideoMetadata | null>(null);
  const [currentFrame, setCurrentFrame] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [activeTool, setActiveTool] = useState<'rect' | 'brush' | 'eraser' | 'polygon'>('rect');
  const [brushRadius, setBrushRadius] = useState<number>(18);
  const [activeView, setActiveView] = useState<'editor' | 'preview'>('preview');

  // WebGPU & Dual Engine State
  const [webgpuCapabilities, setWebgpuCapabilities] = useState<WebGPUCapabilityResult | null>(null);
  const [browserEngineProgress, setBrowserEngineProgress] = useState<BrowserEngineProgress>({
    current_frame: 0,
    total_frames: 0,
    percentage: 0,
    fps: 0,
    status: 'idle',
    message: 'Idle',
  });
  const videoElementRef = useRef<HTMLVideoElement | null>(null);

  // Probe WebGPU capabilities on startup
  useEffect(() => {
    probeWebGPUCapabilities().then((res) => {
      setWebgpuCapabilities(res);
    });
  }, []);

  // Mode: Simple (1-Click) vs Advanced (Canvas Mask Editor)
  const [isAdvancedMode, setIsAdvancedMode] = useState<boolean>(false);
  const [removalMode, setRemovalMode] = useState<'auto_gemini' | 'custom_manual'>('auto_gemini');
  const [showExportOptions, setShowExportOptions] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  // Preview & Comparison State
  const [previewResultUrl, setPreviewResultUrl] = useState<string | null>(null);
  const [cleanedFrameUrl, setCleanedFrameUrl] = useState<string | null>(null);
  const [isCleaningFrame, setIsCleaningFrame] = useState<boolean>(false);
  const [isPreviewing, setIsPreviewing] = useState<boolean>(false);

  // Gemini Auto-Detect State
  const [isDetectingGemini, setIsDetectingGemini] = useState<boolean>(false);
  const [geminiDetectInfo, setGeminiDetectInfo] = useState<GeminiDetectResponse | null>(null);
  const [isStartingJob, setIsStartingJob] = useState<boolean>(false);

  // Mask Geometry State
  const [maskGeometry, setMaskGeometry] = useState<MaskGeometry>({
    type: 'rect',
    dilation_px: 4,
    feather_px: 2,
    ghost_suppression: false,
    semi_transparent: false,
  });

  // Processing Settings
  const [settings, setSettings] = useState<ProcessingSettings>({
    quality_mode: 'HIGH_QUALITY',
    object_type: 'STATIC',
    ai_provider: 'reverse_alpha',
    is_gemini_watermark: true,
    reverse_alpha_gain: 1.0,
    reverse_alpha_profile: 'auto',
    apply_footprint_polish: true,
    crop_padding_ratio: 0.5,
    temporal_recovery_window: 50,
    export_resolution: 'original',
    export_scaler: 'lanczos',
    export_sharpen: false,
    sharpen_strength: 0.25,
    export_codec: 'auto',
    export_quality_preset: 'high',
    preserve_audio: true,
    allow_hdr_sdr_processing: false,
    start_frame: 0,
    // TV Enhancement Engine
    enhancement_mode: 'tv_enhanced',
    performance_mode: 'balanced',
    playback_target: 'modern_4k_tv',
    deblock_mode: 'auto',
    denoise_mode: 'auto',
    deband_mode: 'auto',
    sharpen_mode: 'auto',
    pixel_format_mode: 'auto',
    grain_preservation: true,
    processing_engine: 'server',
    dynamic_range_mode: 'preserve',
    hdr_style: 'bright',
    hdr_peak: 600,
  });

  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  // TV Enhancement UI state
  const [showQualityAnalysis, setShowQualityAnalysis] = useState<boolean>(false);

  // Toast Notification State for Dynamic Range selection
  const [toast, setToast] = useState<{
    type: 'info' | 'success' | 'warning';
    title: string;
    message: string;
  } | null>(null);

  const showToast = (type: 'info' | 'success' | 'warning', title: string, message: string) => {
    setToast({ type, title, message });
  };

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 6000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Interactive Selection Drag State on Video Preview
  const [isSelectingBox, setIsSelectingBox] = useState<boolean>(false);
  const [boxStart, setBoxStart] = useState<{ x: number; y: number } | null>(null);
  const videoContainerRef = useRef<HTMLDivElement>(null);

  // Estimation & Job Manifest
  const [estimation, setEstimation] = useState<EstimationResponse | null>(null);
  const [activeJob, setActiveJob] = useState<JobManifest | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [browserOriginalFrameUrl, setBrowserOriginalFrameUrl] = useState<string | null>(null);

  // Local original frame sampling for Browser WebGPU mode (0 Network Requests)
  useEffect(() => {
    if (settings.processing_engine !== 'browser_webgpu' || !selectedFile || !videoMetadata) {
      return;
    }
    let isSubscribed = true;
    const dur = videoMetadata.duration || 1.0;
    const tf = videoMetadata.total_frames > 0 ? (currentFrame / videoMetadata.total_frames) : 0;
    const t = Math.min(Math.max(tf * dur, 0), Math.max(0, dur - 0.05));

    sampleFrameUrlAtTimestamp(selectedFile, t)
      .then((url) => {
        if (isSubscribed) {
          setBrowserOriginalFrameUrl((old) => {
            if (old && old.startsWith('blob:')) URL.revokeObjectURL(old);
            return url;
          });
        } else {
          URL.revokeObjectURL(url);
        }
      })
      .catch((e) => {
        console.warn('[App] Local original frame sampling error:', e);
      });

    return () => {
      isSubscribed = false;
    };
  }, [currentFrame, selectedFile, settings.processing_engine, videoMetadata]);

  // Frame URL Cache
  const frameSrc = videoMetadata
    ? `/api/video/${videoMetadata.video_id}/frame/${currentFrame}`
    : null;

  const effectiveOriginalFrameUrl = (
    settings.processing_engine === 'browser_webgpu'
      ? browserOriginalFrameUrl
      : frameSrc
  ) || '';

  // Poll Active Job Progress (Native Reference Engine Only)
  useEffect(() => {
    if (!activeJob || ['completed', 'failed', 'cancelled'].includes(activeJob.status) || settings.processing_engine === 'browser_webgpu') {
      return;
    }

    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/job/status/${activeJob.job_id}`);
        if (res.ok) {
          const updated: JobManifest = await res.json();
          setActiveJob(updated);
        }
      } catch (err) {
        console.error('Job polling error:', err);
      }
    }, 300);

    return () => clearInterval(interval);
  }, [activeJob, settings.processing_engine]);

  // Video Playback Simulation in Editor
  useEffect(() => {
    if (!isPlaying || !videoMetadata) return;
    const interval = setInterval(() => {
      setCurrentFrame((f) => {
        if (f + 1 >= videoMetadata.total_frames) {
          setIsPlaying(false);
          return f;
        }
        return f + 1;
      });
    }, 1000 / videoMetadata.fps);
    return () => clearInterval(interval);
  }, [isPlaying, videoMetadata]);

  // Handle Video Selection
  const handleFileUpload = async (file: File) => {
    setErrorMessage(null);
    setActiveJob(null);
    setCleanedFrameUrl(null);
    setPreviewResultUrl(null);
    setGeminiDetectInfo(null);
    setBrowserOriginalFrameUrl((old) => {
      if (old && old.startsWith('blob:')) URL.revokeObjectURL(old);
      return null;
    });
    setMaskGeometry({
      type: 'rect',
      dilation_px: 4,
      feather_px: 2,
      ghost_suppression: false,
      semi_transparent: false,
    });
    setSelectedFile(file);
    setSettings(s => ({ ...s, allow_hdr_sdr_processing: false }));

    const engineChoice = resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities);
    const isBrowserMode = engineChoice.engine === 'browser_webgpu';

    if (isBrowserMode) {
      // 100% LOCAL BROWSER SOURCE INSPECTION - 0 NETWORK REQUESTS
      // Gate 6: Use Mediabunny to probe real metadata before displaying UI
      let probed;
      try {
        probed = await probeBrowserVideoMetadata(file);
      } catch {
        // Fallback: use HTMLVideoElement for minimal dimension/duration
        const objectUrl = URL.createObjectURL(file);
        const tempVideo = document.createElement('video');
        tempVideo.src = objectUrl;
        tempVideo.muted = true;
        await new Promise((res) => {
          tempVideo.onloadedmetadata = () => res(true);
          tempVideo.onerror = () => res(false);
        });
        URL.revokeObjectURL(objectUrl);
        probed = {
          width: tempVideo.videoWidth || 1920,
          height: tempVideo.videoHeight || 1080,
          duration: tempVideo.duration || 1.0,
          codec: 'unknown',
          fps: 0,
          fps_source: 'unknown' as const,
          total_frames: 0,
          audio_codec: null,
          audio_stream_count: 0,
          pixel_format: 'unknown',
          size_bytes: file.size,
        };
      }

      const w = probed.width;
      const h = probed.height;
      const dur = probed.duration;
      // Derive total_frames: measured > estimated > fallback
      const totalF = probed.total_frames > 0
        ? probed.total_frames
        : probed.fps > 0
          ? Math.max(1, Math.round(dur * probed.fps))
          : Math.max(1, Math.round(dur * 30)); // last resort

      // Build audio_streams from real probe
      const audioStreams: Array<{ index: number; codec_name: string }> = [];
      if (probed.audio_stream_count > 0) {
        audioStreams.push({ index: 1, codec_name: probed.audio_codec || 'unknown' });
      }

      const localMeta: VideoMetadata = {
        video_id: `browser_local_${Date.now()}`,
        filename: file.name,
        file_path: file.name,
        codec: probed.codec, // Truthful metadata (Requirement 7): preserve 'unknown' if unknown
        width: w,
        height: h,
        fps: probed.fps,
        duration: dur,
        total_frames: totalF,
        audio_streams: audioStreams,
        rotation: 0,
        pixel_format: probed.pixel_format, // Truthful metadata: preserve 'unknown' if unknown
        size_bytes: file.size,
        aspect_ratio: `${w}:${h}`,
      };

      setVideoMetadata(localMeta);
      const initialFrame = Math.floor(totalF * 0.35);
      setCurrentFrame(initialFrame);

      // Requirement 6: Real automatic detection on file open using actual frame pixels
      await triggerAutoDetect(localMeta, initialFrame, file);
      return;
    }

    // NATIVE REFERENCE ENGINE: Server upload workflow
    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await fetch('/api/video/upload', {
        method: 'POST',
        body: formData,
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || 'Upload failed');
      }
      const data: VideoMetadata = await res.json();
      setVideoMetadata(data);

      const initialFrame = Math.min(data.total_frames - 1, Math.max(0, Math.floor(data.total_frames * 0.35)));
      setCurrentFrame(initialFrame);
      await triggerAutoDetect(data, initialFrame);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to upload video');
    }
  };

  // Auto-Detect Watermark
  const triggerAutoDetect = async (meta: VideoMetadata, frameIdx: number = currentFrame, fileObj: File | null = selectedFile) => {
    setIsDetectingGemini(true);
    const resolvedEngine = resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities);
    const isBrowserWebGPU = resolvedEngine.engine === 'browser_webgpu';

    const localFile = fileObj || selectedFile;

    if (isBrowserWebGPU && localFile) {
      // Gate 3 & Requirement 6: 100% Client-Side Detection on REAL frame pixels - ZERO Network Requests
      try {
        const frames = await sampleFramesAtFractions(localFile, [0.10, 0.35, 0.50, 0.80]);
        let bestDet: GeminiDetectResponse | null = null;
        for (const frameData of frames) {
          const det = detectGeminiWatermarkClientSide(frameData, 0.20);
          if (det.detected && (!bestDet || (det.confidence || 0) > (bestDet.confidence || 0))) {
            bestDet = det;
          }
        }

        if (bestDet && bestDet.detected && bestDet.x !== undefined && bestDet.y !== undefined && bestDet.width && bestDet.height) {
          setGeminiDetectInfo(bestDet);
          const newGeom: MaskGeometry = {
            type: 'rect',
            rect: { x: bestDet.x, y: bestDet.y, width: bestDet.width, height: bestDet.height },
            dilation_px: 2,
            feather_px: 2,
            ghost_suppression: false,
            semi_transparent: true,
          };
          setMaskGeometry(newGeom);
          const newSettings: ProcessingSettings = {
            ...settings,
            ai_provider: 'reverse_alpha',
            is_gemini_watermark: true,
            reverse_alpha_gain: bestDet.alpha_gain || 1.0,
            reverse_alpha_profile: bestDet.profile || 'auto',
          };
          setSettings(newSettings);
          await fetchCleanedFramePreview(meta.video_id, currentFrame, newGeom, newSettings, localFile);
        } else {
          // Requirement 6: If watermark not confidently detected, display message and do not set fake positive
          setGeminiDetectInfo({
            detected: false,
            confidence: 0.0,
            message: 'Watermark not confidently detected',
          });
        }
      } catch (e) {
        console.warn('[App] Browser auto-detect frame sample error:', e);
        setGeminiDetectInfo({
          detected: false,
          confidence: 0.0,
          message: 'Watermark not confidently detected',
        });
      } finally {
        setIsDetectingGemini(false);
      }
      return;
    }

    try {
      const res = await fetch('/api/gemini/auto-detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video_id: meta.video_id,
          frame_idx: frameIdx,
        }),
      });

      if (res.ok) {
        const data: GeminiDetectResponse = await res.json();
        if (data.detected && data.x !== undefined && data.y !== undefined && data.width && data.height) {
          setGeminiDetectInfo(data);
          const newGeom: MaskGeometry = {
            type: 'rect',
            rect: {
              x: data.x,
              y: data.y,
              width: data.width,
              height: data.height,
            },
            dilation_px: 2,
            feather_px: 2,
            ghost_suppression: false,
            semi_transparent: true,
          };
          setMaskGeometry(newGeom);

          const newSettings: ProcessingSettings = {
            ...settings,
            ai_provider: 'reverse_alpha',
            is_gemini_watermark: true,
            reverse_alpha_gain: data.alpha_gain || 1.0,
            reverse_alpha_profile: data.profile || 'auto',
          };
          setSettings(newSettings);
          await fetchCleanedFramePreview(meta.video_id, frameIdx, newGeom, newSettings);
          return;
        }
      }

      // Fallback
      const w = meta.width;
      const h = meta.height;
      const defaultGeom: MaskGeometry = {
        type: 'rect',
        rect: { x: w - 144, y: h - 144, width: 48, height: 48 },
        dilation_px: 2,
        feather_px: 2,
        ghost_suppression: false,
        semi_transparent: true,
      };
      setMaskGeometry(defaultGeom);
    } catch (err) {
      console.warn('Auto detect fallback:', err);
    } finally {
      setIsDetectingGemini(false);
    }
  };

  // Fetch Cleaned Single-Frame Preview
  const fetchCleanedFramePreview = async (
    video_id: string,
    frame_idx: number,
    geom: MaskGeometry = maskGeometry,
    sett: ProcessingSettings = settings,
    fileObj: File | null = selectedFile
  ) => {
    if (!geom.rect) return;

    const resolvedEngine = resolveProcessingEngine(sett.processing_engine || 'auto', webgpuCapabilities);
    const isBrowserWebGPU = resolvedEngine.engine === 'browser_webgpu';

    const localFile = fileObj || selectedFile;

    if (isBrowserWebGPU) {
      // Gate 5: 100% Client-Side Local Preview via production WebGPU WGSL shader - ZERO Network Requests
      if (localFile && geom.rect) {
        setIsCleaningFrame(true);
        try {
          const timeFraction = videoMetadata && videoMetadata.total_frames > 0 ? (frame_idx / videoMetadata.total_frames) : 0.5;
          const previewUrl = await browserLocalPreview(localFile, geom.rect, {
            reverse_alpha_gain: sett.reverse_alpha_gain,
            reverse_alpha_profile: sett.reverse_alpha_profile,
          }, timeFraction);
          setCleanedFrameUrl(previewUrl);
        } catch (e) {
          console.warn('[App] Browser local preview error:', e);
          setCleanedFrameUrl(null);
        } finally {
          setIsCleaningFrame(false);
        }
      } else {
        setIsCleaningFrame(false);
        setCleanedFrameUrl(null);
      }
      return;
    }

    setIsCleaningFrame(true);

    try {
      if (sett.is_gemini_watermark || sett.ai_provider === 'reverse_alpha') {
        const res = await fetch('/api/gemini/preview-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            video_id,
            frame_idx,
            x: geom.rect.x,
            y: geom.rect.y,
            width: geom.rect.width,
            height: geom.rect.height,
            alpha_gain: sett.reverse_alpha_gain || 1.0,
            profile: sett.reverse_alpha_profile || 'auto',
          }),
        });
        if (res.ok) {
          const blob = await res.blob();
          setCleanedFrameUrl(URL.createObjectURL(blob));
        }
      } else {
        const res = await fetch('/api/inpaint/preview-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            video_id,
            frame_idx,
            x: Math.round(geom.rect.x),
            y: Math.round(geom.rect.y),
            width: Math.round(geom.rect.width),
            height: Math.round(geom.rect.height),
            dilation_px: geom.dilation_px || 4,
            feather_px: geom.feather_px || 2,
          }),
        });
        if (res.ok) {
          const blob = await res.blob();
          setCleanedFrameUrl(URL.createObjectURL(blob));
        }
      }
    } catch (err) {
      console.error('Failed to fetch cleaned frame preview:', err);
    } finally {
      setIsCleaningFrame(false);
    }
  };

  // Live update preview when frame or mask changes
  useEffect(() => {
    if (videoMetadata && maskGeometry.rect) {
      fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, maskGeometry, settings);
    }
  }, [currentFrame, settings, removalMode]);

  // Handle Box Selection directly on Video Preview
  const handleBoxMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!videoContainerRef.current || !videoMetadata) return;
    const rect = videoContainerRef.current.getBoundingClientRect();
    const scaleX = videoMetadata.width / rect.width;
    const scaleY = videoMetadata.height / rect.height;

    const x = Math.max(0, Math.min(videoMetadata.width, (e.clientX - rect.left) * scaleX));
    const y = Math.max(0, Math.min(videoMetadata.height, (e.clientY - rect.top) * scaleY));

    setIsSelectingBox(true);
    setBoxStart({ x, y });
    setMaskGeometry({
      ...maskGeometry,
      type: 'rect',
      rect: { x, y, width: 0, height: 0 },
    });
  };

  const handleBoxMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelectingBox || !boxStart || !videoContainerRef.current || !videoMetadata) return;
    const rect = videoContainerRef.current.getBoundingClientRect();
    const scaleX = videoMetadata.width / rect.width;
    const scaleY = videoMetadata.height / rect.height;

    const currentX = Math.max(0, Math.min(videoMetadata.width, (e.clientX - rect.left) * scaleX));
    const currentY = Math.max(0, Math.min(videoMetadata.height, (e.clientY - rect.top) * scaleY));

    const x = Math.min(boxStart.x, currentX);
    const y = Math.min(boxStart.y, currentY);
    const width = Math.abs(currentX - boxStart.x);
    const height = Math.abs(currentY - boxStart.y);

    setMaskGeometry({
      ...maskGeometry,
      type: 'rect',
      rect: { x, y, width, height },
    });
  };

  const handleBoxMouseUp = () => {
    if (!isSelectingBox) return;
    setIsSelectingBox(false);
    if (videoMetadata && maskGeometry.rect && maskGeometry.rect.width > 10 && maskGeometry.rect.height > 10) {
      fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, maskGeometry, settings);
    }
  };

  // Mode Switch Handlers
  const switchToAutoGemini = () => {
    setRemovalMode('auto_gemini');
    if (videoMetadata) {
      triggerAutoDetect(videoMetadata, currentFrame);
    }
  };

  const switchToCustomManual = () => {
    setRemovalMode('custom_manual');
    if (videoMetadata) {
      applyCenterPreset();
    }
  };

  // Quick Preset Handlers
  const applyCenterPreset = () => {
    if (!videoMetadata) return;
    const w = Math.round(videoMetadata.width * 0.65);
    const h = Math.round(videoMetadata.height * 0.60);
    const x = Math.round((videoMetadata.width - w) / 2);
    const y = Math.round((videoMetadata.height - h) / 2);
    const newGeom: MaskGeometry = {
      type: 'rect',
      rect: { x, y, width: w, height: h },
      dilation_px: 5,
      feather_px: 3,
      ghost_suppression: false,
      semi_transparent: false,
    };
    setMaskGeometry(newGeom);
    const newSett: ProcessingSettings = { ...settings, ai_provider: 'local_classical', is_gemini_watermark: false };
    setSettings(newSett);
    fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, newGeom, newSett);
  };

  // Start Full Video Processing
  const handleStartFullProcess = async () => {
    if (!videoMetadata) return;
    setErrorMessage(null);

    // HDR Safety Guard: Block processing without explicit acknowledgement
    if (videoMetadata.hdr_status && !videoMetadata.hdr_status.safe_for_current_pipeline && !settings.allow_hdr_sdr_processing) {
      setErrorMessage(`HDR / 10-bit input detected (${videoMetadata.hdr_status.hdr_type || 'HDR'}). Please acknowledge the SDR BT.709 conversion notice above before starting.`);
      return;
    }

    const engineChoice = resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities);

    if (engineChoice.engine === 'browser_webgpu') {
      if (!selectedFile) {
        setErrorMessage('No local video file selected.');
        return;
      }

      if (removalMode === 'custom_manual' || settings.ai_provider !== 'reverse_alpha' || !settings.is_gemini_watermark) {
        setErrorMessage('Custom object/inpainting removal is not available in Browser WebGPU yet. Switch to Native Reference to use this mode.');
        return;
      }

      // Execute 100% Client-Side Off-Main-Thread Worker WebGPU Engine
      setIsStartingJob(true);
      try {
        const engine = new BrowserWebGPUEngine();
        const cleanBlobUrl = await engine.processVideoFile(
          selectedFile,
          maskGeometry,
          settings,
          (prog) => setBrowserEngineProgress(prog)
        );
        setPreviewResultUrl(cleanBlobUrl);
      } catch (err: any) {
        setErrorMessage(err.message || 'Browser WebGPU processing could not continue.');
        // Policy: Do not call native backend fallback on WebGPU failure
      } finally {
        setIsStartingJob(false);
      }
      return;
    }

    // Execute Server Native Engine
    await executeServerJob();
  };

  const executeServerJob = async () => {
    if (!videoMetadata) return;
    setIsStartingJob(true);

    try {
      const res = await fetch('/api/job/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video_id: videoMetadata.video_id,
          mask_geometry: maskGeometry,
          settings,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || 'Failed to start job');
      }

      const manifest: JobManifest = await res.json();
      setActiveJob(manifest);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to start full process');
    } finally {
      setIsStartingJob(false);
    }
  };

  // Job Controls: Pause, Resume, Cancel, Download
  const handlePauseJob = async () => {
    if (!activeJob) return;
    await fetch(`/api/job/${activeJob.job_id}/pause`, { method: 'POST' });
  };

  const handleResumeJob = async () => {
    if (!activeJob) return;
    await fetch(`/api/job/${activeJob.job_id}/resume`, { method: 'POST' });
  };

  const handleCancelJob = async () => {
    if (!activeJob) return;
    await fetch(`/api/job/${activeJob.job_id}/cancel`, { method: 'POST' });
  };

  const handleDownload = () => {
    if (!activeJob) return;
    window.location.href = `/api/job/${activeJob.job_id}/download`;
  };

  // Drag & Drop Handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  };

  const isJobProcessing = isStartingJob || (activeJob !== null && !['completed', 'failed', 'cancelled'].includes(activeJob.status));
  const isJobCompleted = activeJob !== null && activeJob.status === 'completed';

  // Calculate target output dimension string for display
  const getTargetResolutionDisplay = () => {
    if (!videoMetadata) return '';
    const pres = settings.export_resolution;
    if (pres === 'original') return `${videoMetadata.width}×${videoMetadata.height}`;
    if (pres === '720p') {
      const isP = videoMetadata.height > videoMetadata.width;
      return isP ? '720×1280' : '1280×720';
    }
    if (pres === '1080p') {
      const isP = videoMetadata.height > videoMetadata.width;
      return isP ? '1080×1920' : '1920×1080';
    }
    if (pres === '1440p' || pres === '2k') {
      const isP = videoMetadata.height > videoMetadata.width;
      return isP ? '1440×2560' : '2560×1440';
    }
    if (pres === '2160p' || pres === '4k') {
      const isP = videoMetadata.height > videoMetadata.width;
      return isP ? '2160×3840' : '3840×2160';
    }
    if (pres === '1.5x') return `${Math.round(videoMetadata.width * 1.5)}×${Math.round(videoMetadata.height * 1.5)}`;
    if (pres === '2x') return `${videoMetadata.width * 2}×${videoMetadata.height * 2}`;
    return pres;
  };

  return (
    <div className="flex flex-col h-screen w-screen bg-[#070a10] text-slate-100 overflow-hidden select-none font-sans">
      {/* Top Header */}
      <header className="h-14 bg-[#0d121d] border-b border-slate-800/80 flex items-center justify-between px-6 shrink-0 shadow-md z-30">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 via-indigo-500 to-cyan-400 flex items-center justify-center shadow-lg shadow-blue-500/25">
            <Sparkles size={17} className="text-white" />
          </div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-sm font-bold tracking-tight text-white">
              Midyim Gemini Watermark Remover
            </h1>
            <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/20 font-semibold flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
              100% Local Non-AI • Single-Pass Encode
            </span>
            <select
              value={settings.processing_engine || 'server'}
              onChange={(e) => setSettings(s => ({ ...s, processing_engine: e.target.value as any }))}
              className="bg-[#0d121d] text-xs font-semibold text-slate-200 border border-slate-700 rounded-lg px-2.5 py-1 focus:outline-none focus:border-blue-500 shadow-sm"
            >
              <option value="server">Native Reference</option>
              <option value="browser_webgpu">Browser WebGPU — Experimental</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {videoMetadata && !isJobProcessing && !isJobCompleted && (
            <button
              onClick={() => setShowExportOptions(!showExportOptions)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                showExportOptions
                  ? 'bg-indigo-600 text-white border-indigo-500 shadow-md shadow-indigo-600/30'
                  : 'bg-slate-800/80 text-slate-300 border-slate-700 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Settings2 size={13} />
              <span>Upscale & Codec Settings</span>
            </button>
          )}

          <label className="flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 border border-blue-500 rounded-lg text-xs font-bold text-white cursor-pointer transition-all shadow-md shadow-blue-600/20">
            <Upload size={13} />
            <span>{videoMetadata ? 'Change Video' : 'Choose Video'}</span>
            <input
              type="file"
              accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  handleFileUpload(e.target.files[0]);
                }
              }}
              className="hidden"
            />
          </label>
        </div>
      </header>

      {/* Error Alert */}
      {errorMessage && (
        <div className="bg-rose-950/90 border-b border-rose-800 text-rose-200 px-6 py-2.5 text-xs flex items-center justify-between z-20">
          <div className="flex items-center gap-2">
            <AlertCircle size={15} className="text-rose-400" />
            <span>{errorMessage}</span>
          </div>
          <button
            onClick={() => setErrorMessage(null)}
            className="text-rose-400 hover:text-rose-100 font-bold px-2 py-0.5"
          >
            ✕
          </button>
        </div>
      )}

      {/* Hidden Video Element for Server Engine Frame Extraction */}
      {videoMetadata && settings.processing_engine !== 'browser_webgpu' && (
        <video
          ref={videoElementRef}
          src={`/api/video/${videoMetadata.video_id}/stream`}
          crossOrigin="anonymous"
          className="hidden"
          muted
          playsInline
        />
      )}

      {/* Main Container */}
      <main
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="flex-1 flex overflow-hidden relative"
      >
        {/* Drag Overlay */}
        {isDragging && (
          <div className="absolute inset-0 bg-blue-600/20 backdrop-blur-sm border-4 border-dashed border-blue-500 z-50 flex items-center justify-center pointer-events-none">
            <div className="bg-[#0e131f] p-6 rounded-2xl shadow-2xl border border-blue-500 text-center">
              <Upload size={40} className="mx-auto text-blue-400 animate-bounce" />
              <p className="text-sm font-semibold text-white mt-2">Drop video to load</p>
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* 1. EMPTY STATE: UPLOAD DROPZONE                                     */}
        {/* =================================================================== */}
        {!videoMetadata ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[#070a10]">
            <div className="max-w-xl w-full p-10 rounded-3xl bg-[#0e131f] border-2 border-dashed border-slate-800 hover:border-blue-500/80 transition-all shadow-2xl flex flex-col items-center gap-5">
              <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-500/10 to-indigo-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shadow-inner">
                <Video size={40} />
              </div>

              <div className="space-y-1.5">
                <h2 className="text-xl font-bold text-white tracking-tight">
                  Upload video to remove watermark
                </h2>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  Mathematical reverse-alpha restoration for Gemini/Veo videos with Apple Silicon hardware acceleration and conditional container-safe audio handling.
                </p>
              </div>

              <label className="px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold cursor-pointer shadow-lg shadow-blue-600/30 transition-all flex items-center gap-2">
                <Upload size={15} />
                <span>Select Video File</span>
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleFileUpload(e.target.files[0]);
                    }
                  }}
                  className="hidden"
                />
              </label>

              <div className="pt-4 border-t border-slate-800/80 w-full flex items-center justify-center gap-4 text-[11px] text-slate-400">
                <span className="flex items-center gap-1 font-semibold text-emerald-400">
                  <ShieldCheck size={14} />
                  100% Local (0 API Calls)
                </span>
                <span>•</span>
                <span>Lanczos / Spline36 Upscaler</span>
                <span>•</span>
                <span>Smart Audio Copy / Transcode</span>
              </div>
            </div>
          </div>
        ) : (
          /* =================================================================== */
          /* 2. ACTIVE WORKSPACE                                                 */
          /* =================================================================== */
          <div className="flex-1 flex flex-col items-center justify-center p-5 max-w-5xl mx-auto w-full overflow-y-auto">
            {/* COMPLETED STATE: PLAY CLEANED VIDEO & DOWNLOAD */}
            {(previewResultUrl || (isJobCompleted && activeJob)) ? (
              <div className="w-full bg-[#0e131f] border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-5">
                <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-full">
                  <CheckCircle2 size={16} />
                  <span>Watermark Removed Successfully!</span>
                </div>

                {/* Cleaned Video Player */}
                <div className="w-full max-w-2xl aspect-video rounded-xl overflow-hidden bg-black border border-slate-800 shadow-xl">
                  <video
                    src={previewResultUrl || `/api/job/${activeJob?.job_id}/download`}
                    controls
                    autoPlay
                    className="w-full h-full object-contain"
                  />
                </div>

                {/* Job Execution Summary Badges */}
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                  {previewResultUrl ? (
                    <>
                      <span className="font-mono bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700/80 flex items-center gap-1.5 text-violet-300">
                        <Zap size={12} className="text-violet-400" />
                        <span>Browser WebGPU</span>
                      </span>
                      <span className="font-mono bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700/80 flex items-center gap-1.5 text-emerald-300">
                        <ShieldCheck size={12} className="text-emerald-400" />
                        <span>Processed locally on this device</span>
                      </span>
                      <span className="font-mono bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700/80 flex items-center gap-1.5 text-slate-300">
                        <ShieldCheck size={12} className="text-emerald-400" />
                        <span>Video was not uploaded</span>
                      </span>
                    </>
                  ) : (
                    <>
                      {activeJob?.audio_status && (
                        <span className="font-mono bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700/80 flex items-center gap-1.5 text-slate-300">
                          <Volume2 size={12} className="text-blue-400" />
                          <span>
                            Audio: {activeJob.audio_status.action === 'COPIED'
                              ? `Stream Copied (${(activeJob.audio_status.source_codec || 'AAC').toUpperCase()})`
                              : activeJob.audio_status.action === 'TRANSCODED'
                              ? `Transcoded to ${(activeJob.audio_status.output_codec || 'AAC').toUpperCase()}`
                              : activeJob.audio_status.action}
                          </span>
                        </span>
                      )}
                      {activeJob?.hdr_status && activeJob.hdr_status.is_hdr && (
                        <span className="font-mono bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700/80 flex items-center gap-1.5 text-amber-300">
                          <Info size={12} className="text-amber-400" />
                          <span>Color: SDR BT.709 Master</span>
                        </span>
                      )}
                    </>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="flex items-center gap-2.5 w-full max-w-lg pt-2">
                  {previewResultUrl ? (
                    <a
                      href={previewResultUrl}
                      download="watermark_removed_webgpu.mp4"
                      className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer text-center"
                    >
                      <Download size={17} />
                      <span>Download Clean Video</span>
                    </a>
                  ) : (
                    <button
                      onClick={handleDownload}
                      className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
                    >
                      <Download size={17} />
                      <span>Download Clean Video</span>
                    </button>
                  )}

                  <button
                    onClick={() => { setActiveJob(null); setPreviewResultUrl(null); }}
                    className="py-3 px-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white rounded-xl text-xs font-semibold border border-slate-700 flex items-center gap-1.5 cursor-pointer transition-all shrink-0"
                  >
                    <Sliders size={14} />
                    <span>Adjust & Re-render</span>
                  </button>

                  <label className="py-3 px-3.5 bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white rounded-xl text-xs font-semibold border border-slate-700 flex items-center gap-1.5 cursor-pointer transition-all shrink-0">
                    <RefreshCw size={14} />
                    <span>New Video</span>
                    <input
                      type="file"
                      accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                      onChange={(e) => {
                        if (e.target.files && e.target.files[0]) {
                          handleFileUpload(e.target.files[0]);
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
            ) : browserEngineProgress.status !== 'idle' ? (
              <div className="w-full max-w-xl">
                <BrowserEnginePreview progress={browserEngineProgress} />
              </div>
            ) : isJobProcessing && activeJob ? (
              /* PROCESSING STATE: LIVE PROGRESS BAR */
              <div className="w-full max-w-xl bg-[#0e131f] border border-slate-800 rounded-2xl p-8 shadow-2xl flex flex-col items-center gap-6 text-center">
                <div className="w-14 h-14 rounded-2xl bg-blue-600/10 border border-blue-500/30 flex items-center justify-center text-blue-400">
                  <Loader2 size={28} className="animate-spin" />
                </div>

                <div className="space-y-1 w-full">
                  <h3 className="text-base font-bold text-white">Removing Watermark...</h3>
                  <p className="text-xs text-slate-400 font-mono">
                    {activeJob.progress.message}
                  </p>
                </div>

                {/* Progress Bar */}
                <div className="w-full space-y-2">
                  <div className="w-full bg-slate-800 rounded-full h-3 overflow-hidden p-0.5 border border-slate-700/80">
                    <div
                      className="bg-gradient-to-r from-blue-600 via-indigo-500 to-teal-400 h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.max(activeJob.progress.percentage, 5)}%` }}
                    />
                  </div>

                  <div className="flex justify-between text-xs font-mono text-slate-400 pt-1">
                    <span>{activeJob.progress.current_frame} / {activeJob.progress.total_frames} frames</span>
                    <span className="text-blue-400 font-bold">{activeJob.progress.percentage}%</span>
                    {activeJob.progress.fps_speed && (
                      <span className="text-emerald-400 font-bold">{activeJob.progress.fps_speed} FPS</span>
                    )}
                  </div>
                </div>

                <button
                  onClick={handleCancelJob}
                  className="px-4 py-1.5 text-xs text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 rounded-lg transition-all"
                >
                  Cancel Processing
                </button>
              </div>
            ) : (
              /* READY STATE: VIDEO INSPECTOR + CONTROLS + VIEWER */
              <div className="w-full bg-[#0e131f] border border-slate-800/90 rounded-2xl p-5 shadow-2xl flex flex-col gap-4">
                {/* SOURCE MEDIA ANALYSIS CARD */}
                <div className="p-3.5 bg-[#080c14] border border-slate-800 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="p-2 rounded-lg bg-blue-500/10 text-blue-400 shrink-0">
                      <FileVideo size={18} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-white truncate max-w-xs text-xs">
                          {videoMetadata.filename}
                        </h3>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-500/15 text-blue-400 border border-blue-500/25 shrink-0 font-semibold">
                          {videoMetadata.aspect_ratio || '16:9'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <span className="text-[11px] font-mono text-slate-400">
                          {videoMetadata.media_analysis?.summary_label || `${videoMetadata.width}×${videoMetadata.height} • ${videoMetadata.fps} FPS • ${videoMetadata.codec.toUpperCase()}`}
                        </span>
                        {/* Audio Policy Badge */}
                        {(() => {
                          const pol = videoMetadata.audio_policy || videoMetadata.media_analysis?.audio_policy;
                          if (!pol || pol.action === 'NO_AUDIO') {
                            return (
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 font-semibold flex items-center gap-1">
                                <VolumeX size={11} /> No Audio
                              </span>
                            );
                          }
                          if (pol.action === 'COPIED') {
                            return (
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 font-semibold flex items-center gap-1" title="MP4 stream copy (0 generation loss)">
                                <Volume2 size={11} /> Audio: Direct Copy ({(pol.source_codec || 'AAC').toUpperCase()})
                              </span>
                            );
                          }
                          return (
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/25 font-semibold flex items-center gap-1" title={pol.reason || 'Transcoded for MP4 compatibility'}>
                              <Volume2 size={11} /> Audio: AAC Transcode ({pol.bitrate_kbps || 192}k)
                            </span>
                          );
                        })()}
                        {/* HDR / SDR Badge */}
                        {videoMetadata.hdr_status?.is_hdr ? (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 font-semibold flex items-center gap-1">
                            <AlertTriangle size={11} /> HDR ({videoMetadata.hdr_status.hdr_type || '10-bit'})
                          </span>
                        ) : (
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 font-semibold">
                            SDR BT.709
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Mode Selector Tabs */}
                  <div className="flex items-center bg-[#0d121d] p-1 rounded-xl border border-slate-800 shrink-0">
                    <button
                      onClick={switchToAutoGemini}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-all ${
                        removalMode === 'auto_gemini'
                          ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <Sparkles size={13} />
                      <span>Auto Gemini Watermark</span>
                    </button>
                    <button
                      onClick={switchToCustomManual}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-all ${
                        removalMode === 'custom_manual'
                          ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <MousePointer size={13} />
                      <span>Non-Gemini (Manual Area)</span>
                    </button>
                  </div>
                </div>

                {/* NATIVE HIGH-BIT & HDR PIPELINE UI CARD */}
                {videoMetadata.hdr_status && (
                  videoMetadata.hdr_status.safe_for_current_pipeline ? (
                    <div className="p-4 bg-emerald-950/30 border border-emerald-500/40 rounded-xl space-y-2">
                      <div className="flex items-start gap-3">
                        <div className="p-2 rounded-lg bg-emerald-500/20 text-emerald-400 shrink-0 mt-0.5">
                          <CheckCircle2 size={20} />
                        </div>
                        <div className="space-y-1 flex-1">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-bold text-emerald-200">
                              Native High-Bit / HDR Pipeline Active ({videoMetadata.hdr_status.hdr_type || '10-bit SDR / PQ / HLG'})
                            </h4>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                              16-bit High Precision (0% AI)
                            </span>
                          </div>
                          <p className="text-[11px] text-emerald-200/80 leading-relaxed">
                            Processing media in 16-bit uint16 working domain without 8-bit downsampling. Native color characteristics, wide gamut (BT.2020), and transfer curves are 100% preserved.
                          </p>
                          <div className="text-[10px] font-mono text-emerald-300/70 pt-0.5">
                            Bit depth: {videoMetadata.hdr_status.bit_depth}-bit • Transfer: {videoMetadata.hdr_status.transfer || 'bt709'} • Primaries: {videoMetadata.hdr_status.primaries || 'bt709'}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 bg-amber-950/30 border border-amber-500/40 rounded-xl space-y-2">
                      <div className="flex items-start gap-3">
                        <div className="p-2 rounded-lg bg-amber-500/20 text-amber-400 shrink-0 mt-0.5">
                          <AlertTriangle size={20} />
                        </div>
                        <div className="space-y-1 flex-1">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-bold text-amber-200">
                              {videoMetadata.hdr_status.hdr_type || 'Dolby Vision / HDR10+'} Blocked
                            </h4>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-semibold">
                              Metadata Safety Block
                            </span>
                          </div>
                          <p className="text-[11px] text-amber-200/80 leading-relaxed">
                            {videoMetadata.hdr_status.warning_message || 'Dynamic HDR formats are blocked to prevent dynamic metadata corruption.'}
                          </p>
                          <div className="text-[10px] font-mono text-amber-300/70 pt-0.5">
                            Bit depth: {videoMetadata.hdr_status.bit_depth}-bit • Transfer: {videoMetadata.hdr_status.transfer || 'Unknown'} • Primaries: {videoMetadata.hdr_status.primaries || 'Unknown'}
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                )}
                {/* ── TV ENHANCEMENT MODE SWITCHER ───────────────────────── */}
                {!isJobProcessing && !isJobCompleted && (() => {
                  const qa: SourceQualityAnalysis | undefined =
                    videoMetadata.quality_analysis || videoMetadata.media_analysis?.quality_analysis;
                  const plan: ResolvedEnhancementPlan | undefined =
                    estimation?.enhancement_plan || videoMetadata.enhancement_plan || videoMetadata.media_analysis?.enhancement_plan;

                  const ratingColor = (r?: string) => {
                    if (r === 'EXCELLENT') return 'text-emerald-400';
                    if (r === 'GOOD') return 'text-blue-400';
                    if (r === 'FAIR') return 'text-amber-400';
                    if (r === 'POOR') return 'text-rose-400';
                    return 'text-slate-400';
                  };
                  const ratingBg = (r?: string) => {
                    if (r === 'EXCELLENT') return 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300';
                    if (r === 'GOOD') return 'bg-blue-500/10 border-blue-500/25 text-blue-300';
                    if (r === 'FAIR') return 'bg-amber-500/10 border-amber-500/25 text-amber-300';
                    if (r === 'POOR') return 'bg-rose-500/10 border-rose-500/25 text-rose-300';
                    return 'bg-slate-800 border-slate-700 text-slate-400';
                  };

                  return (
                    <div className="space-y-3">
                      {/* Enhancement Mode 3-way Switcher */}
                      <div className="p-3.5 bg-[#080c14] border border-violet-900/40 rounded-xl space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 text-violet-300 font-bold text-[11px]">
                            <Monitor size={13} />
                            <span>TV Enhancement Engine</span>
                            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">LOCAL • NON-AI</span>
                          </div>
                          {plan && (
                            <span className="text-[9px] font-mono text-violet-300 bg-violet-500/10 border border-violet-500/20 px-2 py-0.5 rounded">
                              {plan.video_encoder} • {plan.bit_depth}-bit • CRF {plan.crf ?? '—'}
                            </span>
                          )}
                        </div>

                        {/* 3-Way Mode Switcher */}
                        <div className="flex items-center bg-[#0d121d] p-1 rounded-xl border border-slate-800">
                          {(['preserve', 'tv_enhanced', 'archive'] as const).map((mode) => {
                            const labels: Record<string, string> = {
                              preserve: '⚡ Preserve',
                              tv_enhanced: '📺 TV Enhanced',
                              archive: '🗄 Archive',
                            };
                            const descs: Record<string, string> = {
                              preserve: 'Source quality only',
                              tv_enhanced: 'Optimized for 4K TVs',
                              archive: 'ProRes / lossless HEVC',
                            };
                            const isActive = (settings.enhancement_mode || 'tv_enhanced') === mode;
                            return (
                              <button
                                key={mode}
                                onClick={() => setSettings({ ...settings, enhancement_mode: mode })}
                                className={`flex-1 py-1.5 px-2 rounded-lg text-center transition-all ${
                                  isActive
                                    ? 'bg-violet-600 text-white shadow-md shadow-violet-600/30'
                                    : 'text-slate-400 hover:text-white'
                                }`}
                                title={descs[mode]}
                              >
                                <div className="text-[11px] font-semibold">{labels[mode]}</div>
                              </button>
                            );
                          })}
                        </div>

                        {/* Performance Tier + Playback Target Row */}
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="text-[10px] font-semibold text-slate-400 block mb-1">Performance Tier</label>
                            <select
                              value={settings.performance_mode || 'balanced'}
                              onChange={(e) => setSettings({ ...settings, performance_mode: e.target.value as any })}
                              className="w-full bg-[#0d121d] text-[11px] text-slate-200 rounded-lg p-1.5 border border-slate-700 focus:outline-none focus:border-violet-500"
                            >
                              <option value="fast">⚡ Fast (Hardware)</option>
                              <option value="balanced">⚖ Balanced (libx265)</option>
                              <option value="best_quality">🏆 Best Quality (libx265)</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-[10px] font-semibold text-slate-400 block mb-1">Playback Target</label>
                            <select
                              value={settings.playback_target || 'modern_4k_tv'}
                              onChange={(e) => setSettings({ ...settings, playback_target: e.target.value as any })}
                              className="w-full bg-[#0d121d] text-[11px] text-slate-200 rounded-lg p-1.5 border border-slate-700 focus:outline-none focus:border-violet-500"
                            >
                              <option value="modern_4k_tv">📺 Modern 4K TV (10-bit)</option>
                              <option value="maximum_compatibility">📱 Max Compatibility (8-bit)</option>
                              <option value="editing_archive">🎛 Editing Archive (ProRes)</option>
                            </select>
                          </div>
                        </div>

                        {/* Grain Preservation Toggle */}
                        <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer border-t border-slate-800 pt-2">
                          <input
                            type="checkbox"
                            checked={settings.grain_preservation !== false}
                            onChange={(e) => setSettings({ ...settings, grain_preservation: e.target.checked })}
                            className="accent-violet-500 rounded"
                          />
                          <span><strong className="text-slate-200">Grain Protection</strong> — skip auto-denoise when film texture detected</span>
                        </label>

                        {/* Dynamic Range & SDR -> HDR10 Conversion Controls */}
                        <div className="border-t border-slate-800 pt-3 mt-2">
                          <div className="flex items-center justify-between mb-1.5">
                            <label className="text-[11px] font-bold text-violet-300 flex items-center gap-1.5">
                              <span>🌈 Dynamic Range</span>
                            </label>
                            {videoMetadata?.hdr_status?.is_hdr && (
                              <span className="text-[9px] font-semibold text-emerald-400 bg-emerald-950/80 border border-emerald-800 px-1.5 py-0.5 rounded">
                                Native HDR Source Detected
                              </span>
                            )}
                          </div>

                          {videoMetadata?.hdr_status?.is_hdr ? (
                            <div className="bg-[#0d121d] p-2 rounded-lg border border-emerald-900/60 text-[11px] text-emerald-300">
                              <strong>Preserve HDR:</strong> Source is native {videoMetadata.hdr_status.hdr_type || 'HDR'} ({videoMetadata.hdr_status.bit_depth}-bit). Native HDR preservation is active.
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <div className="grid grid-cols-3 gap-1.5 bg-[#0d121d] p-1 rounded-xl border border-slate-800">
                                {[
                                  { id: 'preserve', label: 'Preserve SDR', desc: 'Closest to original source' },
                                  { id: 'enhanced_sdr', label: 'Enhanced SDR', desc: 'Recommended 10-bit TV output' },
                                  { id: 'convert_hdr10', label: 'Convert → HDR10', desc: 'HDR10 presentation for HDR TVs' },
                                ].map((item) => {
                                  const isActive = (settings.dynamic_range_mode || 'preserve') === item.id;
                                  return (
                                    <button
                                      key={item.id}
                                      type="button"
                                      onClick={() => {
                                        const mode = item.id as any;
                                        setSettings({ ...settings, dynamic_range_mode: mode });
                                        if (mode === 'preserve') {
                                          showToast(
                                            'info',
                                            '🌿 Preserve SDR (Recommended Default)',
                                            'Keeps 100% of original vibrant sky-blue colors, crisp graphics, and contrast without darkening or gamma compression. Best for laptop screens, YouTube, and standard web playback.'
                                          );
                                        } else if (mode === 'enhanced_sdr') {
                                          showToast(
                                            'info',
                                            '✨ Enhanced SDR (10-bit Gradient Precision)',
                                            'Encodes in 10-bit color depth (yuv420p10le) to eliminate gradient banding on modern displays while keeping standard bright SDR color mapping.'
                                          );
                                        } else if (mode === 'convert_hdr10') {
                                          showToast(
                                            'warning',
                                            '📺 Converted HDR10 (For 4K HDR TVs & OLEDs)',
                                            'Expands SDR highlights into a 10-bit BT.2020 PQ presentation designed for HDR TVs. Note: On standard laptop screens, HDR PQ midtones will appear darker/greyer than SDR.'
                                          );
                                        }
                                      }}
                                      className={`py-1.5 px-1.5 rounded-lg text-center transition-all ${
                                        isActive
                                          ? 'bg-violet-600 text-white shadow-md shadow-violet-600/30'
                                          : 'text-slate-400 hover:text-white'
                                      }`}
                                      title={item.desc}
                                    >
                                      <div className="text-[10px] font-bold">{item.label}</div>
                                    </button>
                                  );
                                })}
                              </div>

                              {settings.dynamic_range_mode === 'convert_hdr10' && (
                                <div className="bg-[#090d16] p-2.5 rounded-xl border border-violet-900/60 space-y-2">
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="text-[10px] font-semibold text-slate-400 block mb-1">Conversion Style</label>
                                      <select
                                        value={settings.hdr_style || 'bright'}
                                        onChange={(e) => setSettings({ ...settings, hdr_style: e.target.value as any })}
                                        className="w-full bg-[#111827] text-[11px] text-slate-200 rounded-lg p-1.5 border border-slate-700 focus:outline-none focus:border-violet-500"
                                      >
                                        <option value="bright">☀️ Bright (Vivid TV - Recommended)</option>
                                        <option value="natural">🌿 Natural</option>
                                        <option value="cinema">🎬 Cinema (Gentle Rolloff)</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="text-[10px] font-semibold text-slate-400 block mb-1">Target Peak Luminance</label>
                                      <select
                                        value={settings.hdr_peak || 600}
                                        onChange={(e) => setSettings({ ...settings, hdr_peak: parseInt(e.target.value, 10) })}
                                        className="w-full bg-[#111827] text-[11px] text-slate-200 rounded-lg p-1.5 border border-slate-700 focus:outline-none focus:border-violet-500"
                                      >
                                        <option value={600}>600 Nits (Standard HDR TV)</option>
                                        <option value={1000}>1000 Nits (Bright Display)</option>
                                      </select>
                                    </div>
                                  </div>

                                  <div className="text-[10px] text-amber-300/90 bg-amber-950/40 border border-amber-900/50 p-2 rounded-lg leading-relaxed">
                                    💡 <strong>Note:</strong> SDR → HDR10 expands luminance and maps SDR colors into an HDR10 presentation. It cannot recover highlight information that was absent from the original SDR source.
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Source Quality Analysis Card (collapsible) */}
                      {qa && (
                        <div className="p-3.5 bg-[#080c14] border border-slate-800 rounded-xl space-y-2.5 text-xs">
                          <button
                            onClick={() => setShowQualityAnalysis(v => !v)}
                            className="w-full flex items-center justify-between text-left"
                          >
                            <div className="flex items-center gap-2 text-slate-300 font-semibold">
                              <Activity size={13} className="text-violet-400" />
                              <span>Source Quality Analysis</span>
                              <span className="text-[9px] font-mono text-violet-300 bg-violet-500/10 border border-violet-500/20 px-1.5 py-0.5 rounded">
                                {qa.frames_sampled} frames • {qa.content_type_hint || 'AUTO'}
                              </span>
                              {qa.grain_or_texture_uncertain && (
                                <span className="text-[9px] font-mono text-amber-300 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded">
                                  🌾 Grain Detected
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              <span className={`text-[11px] font-bold font-mono px-2 py-0.5 rounded border ${
                                qa.overall_quality_score >= 80 ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300' :
                                qa.overall_quality_score >= 60 ? 'bg-blue-500/10 border-blue-500/25 text-blue-300' :
                                qa.overall_quality_score >= 40 ? 'bg-amber-500/10 border-amber-500/25 text-amber-300' :
                                'bg-rose-500/10 border-rose-500/25 text-rose-300'
                              }`}>
                                Q: {Math.round(qa.overall_quality_score)}
                              </span>
                              <ChevronRight
                                size={13}
                                className={`text-slate-500 transition-transform ${showQualityAnalysis ? 'rotate-90' : ''}`}
                              />
                            </div>
                          </button>

                          {showQualityAnalysis && (
                            <div className="space-y-2 pt-1 border-t border-slate-800">
                              {/* Metrics Grid */}
                              <div className="grid grid-cols-2 gap-2">
                                {[
                                  { label: 'Blockiness', metric: qa.blockiness },
                                  { label: 'Noise / Grain', metric: qa.noise_grain },
                                  { label: 'Banding', metric: qa.banding },
                                  { label: 'Sharpness', metric: qa.sharpness },
                                ].map(({ label, metric }) => metric && (
                                  <div key={label} className={`px-2.5 py-1.5 rounded-lg border ${ratingBg(metric.rating)} flex items-center justify-between`}>
                                    <span className="font-semibold">{label}</span>
                                    <span className="font-mono text-[10px]">{metric.rating}</span>
                                  </div>
                                ))}
                              </div>
                              {qa.bpppf !== undefined && (
                                <div className="text-[10px] font-mono text-slate-400 pt-0.5">
                                  Bitrate density: {qa.bpppf.toFixed(4)} bpppf
                                </div>
                              )}
                              {/* Cleanup Recommendations */}
                              {qa.recommended_cleanup?.reasons && qa.recommended_cleanup.reasons.length > 0 && (
                                <div className="pt-1 border-t border-slate-800 space-y-1">
                                  <div className="text-[10px] font-semibold text-slate-400">Recommended Actions:</div>
                                  {qa.recommended_cleanup.reasons.map((r, i) => (
                                    <div key={i} className="text-[10px] text-slate-400 flex items-center gap-1.5">
                                      <span className="w-1.5 h-1.5 rounded-full bg-violet-500 shrink-0" />
                                      {r}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Resolved Enhancement Plan Card */}
                      {plan && (
                        <div className="p-3.5 bg-[#080c14] border border-slate-800 rounded-xl text-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2 text-slate-300 font-semibold">
                              <Cpu size={13} className="text-violet-400" />
                              <span>Resolved Enhancement Plan</span>
                            </div>
                            <div className="flex gap-1.5 flex-wrap justify-end">
                              {plan.deblock_applied && <span className="text-[9px] font-mono px-1.5 py-0.5 bg-blue-500/10 border border-blue-500/20 text-blue-300 rounded">Deblock</span>}
                              {plan.denoise_applied && <span className="text-[9px] font-mono px-1.5 py-0.5 bg-blue-500/10 border border-blue-500/20 text-blue-300 rounded">Denoise</span>}
                              {plan.deband_applied && <span className="text-[9px] font-mono px-1.5 py-0.5 bg-blue-500/10 border border-blue-500/20 text-blue-300 rounded">Deband</span>}
                              {plan.sharpen_applied && <span className="text-[9px] font-mono px-1.5 py-0.5 bg-blue-500/10 border border-blue-500/20 text-blue-300 rounded">Sharpen</span>}
                              {!plan.deblock_applied && !plan.denoise_applied && !plan.deband_applied && !plan.sharpen_applied && (
                                <span className="text-[9px] font-mono px-1.5 py-0.5 bg-slate-800 border border-slate-700 text-slate-400 rounded">No Cleanup</span>
                              )}
                            </div>
                          </div>

                          {/* Plan Details Row */}
                          <div className="flex flex-wrap gap-2 text-[10px] font-mono">
                            <span className="px-2 py-0.5 bg-violet-500/10 border border-violet-500/20 text-violet-300 rounded">
                              {plan.video_encoder}
                            </span>
                            <span className="px-2 py-0.5 bg-slate-800 border border-slate-700 text-slate-300 rounded">
                              {plan.pixel_format} ({plan.bit_depth}-bit)
                            </span>
                            {plan.crf !== undefined && plan.crf !== null && (
                              <span className="px-2 py-0.5 bg-slate-800 border border-slate-700 text-slate-300 rounded">
                                CRF {plan.crf}
                              </span>
                            )}
                            {plan.scaler_applied && (
                              <span className="px-2 py-0.5 bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 rounded">
                                {plan.source_width}×{plan.source_height} → {plan.target_width}×{plan.target_height}
                              </span>
                            )}
                          </div>

                          {/* FFmpeg filter chain display */}
                          {plan.full_vf_filter && (
                            <div className="text-[9px] font-mono text-slate-500 bg-[#050810] border border-slate-800/60 rounded p-2 overflow-x-auto whitespace-nowrap leading-relaxed">
                              {plan.full_vf_filter}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* OPTIONAL EXPANDABLE UPSCALE & CODEC PANEL */}
                {showExportOptions && (
                  <div className="p-4 bg-[#080c14] border border-indigo-900/40 rounded-xl space-y-3.5 text-xs">
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                      <div className="flex items-center gap-2 text-indigo-300 font-bold">
                        <Maximize2 size={14} />
                        <span>Target Scaling, Quality & Codec Architecture (Single Final Encode)</span>
                      </div>
                      <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                        Output: {getTargetResolutionDisplay()}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {/* Resolution Picker */}
                      <div>
                        <label className="text-[11px] font-semibold text-slate-300 block mb-1">Target Resolution</label>
                        <select
                          value={settings.export_resolution}
                          onChange={(e) => setSettings({ ...settings, export_resolution: e.target.value })}
                          className="w-full bg-[#0d121d] text-xs text-slate-200 rounded-lg p-2 border border-slate-700 focus:outline-none focus:border-blue-500"
                        >
                          <option value="original">Original Source ({videoMetadata.width}×{videoMetadata.height})</option>
                          <option value="720p">720p HD</option>
                          <option value="1080p">1080p Full HD</option>
                          <option value="1440p">1440p QHD</option>
                          <option value="2160p">2160p 4K UHD</option>
                          <option value="1.5x">1.5× Crisp Upscale</option>
                          <option value="2x">2.0× Direct Upscale</option>
                        </select>
                      </div>

                      {/* Scaler & Crisp Sharpening */}
                      <div>
                        <label className="text-[11px] font-semibold text-slate-300 block mb-1">Scaler Algorithm</label>
                        <select
                          value={settings.export_scaler || 'lanczos'}
                          onChange={(e) => setSettings({ ...settings, export_scaler: e.target.value as any })}
                          className="w-full bg-[#0d121d] text-xs text-slate-200 rounded-lg p-2 border border-slate-700 focus:outline-none focus:border-blue-500"
                        >
                          <option value="lanczos">Lanczos (Superior Detail Retention)</option>
                          <option value="spline36">Spline36 (Natural High-Frequency)</option>
                          <option value="bicubic">Bicubic (Standard)</option>
                        </select>
                      </div>

                      {/* Codec & Quality Tier */}
                      <div>
                        <label className="text-[11px] font-semibold text-slate-300 block mb-1">Codec & Quality</label>
                        <select
                          value={`${settings.export_codec || 'auto'}_${settings.export_quality_preset || 'high'}`}
                          onChange={(e) => {
                            const [c, q] = e.target.value.split('_');
                            setSettings({ ...settings, export_codec: c, export_quality_preset: q as any });
                          }}
                          className="w-full bg-[#0d121d] text-xs text-slate-200 rounded-lg p-2 border border-slate-700 focus:outline-none focus:border-blue-500"
                        >
                          <option value="auto_high">Auto Apple Silicon H.264 (High Master)</option>
                          <option value="auto_max">Auto Apple Silicon H.264 (Maximum Archive)</option>
                          <option value="hevc_high">H.265 / HEVC (High Efficiency)</option>
                          <option value="prores_high">Apple ProRes 422 HQ (Production Master)</option>
                        </select>
                      </div>
                    </div>

                    {/* Sharpening Toggle */}
                    <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 text-[11px]">
                      <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={settings.export_sharpen || false}
                          onChange={(e) => setSettings({ ...settings, export_sharpen: e.target.checked })}
                          className="accent-indigo-500 rounded"
                        />
                        <span>Apply Subtle Post-Scaler Unsharp Masking (+0.25)</span>
                      </label>
                      <span className="text-slate-400 font-mono">
                        Audio: {(() => {
                          const pol = videoMetadata.audio_policy || videoMetadata.media_analysis?.audio_policy;
                          if (!pol || pol.action === 'NO_AUDIO') return 'No Audio';
                          if (pol.action === 'COPIED') return `Stream Copy (${(pol.source_codec || 'AAC').toUpperCase()})`;
                          if (pol.action === 'TRANSCODED') return `AAC Transcode (${pol.bitrate_kbps || 192}k)`;
                          return pol.action;
                        })()}
                      </span>
                    </div>
                  </div>
                )}

                {/* WATERMARK STRENGTH / TUNING BAR */}
                {removalMode === 'auto_gemini' ? (
                  <div className="flex flex-col gap-2">
                    {geminiDetectInfo && (!geminiDetectInfo.detected || (geminiDetectInfo.confidence || 0) < 0.20) ? (
                      <div className="px-3.5 py-2 bg-amber-950/30 border border-amber-800/40 rounded-xl flex items-center justify-between text-xs text-amber-200">
                        <div className="flex items-center gap-2">
                          <AlertCircle size={14} className="text-amber-400 shrink-0" />
                          <span className="font-medium">Watermark not confidently detected</span>
                        </div>
                      </div>
                    ) : (
                      <div className="px-3.5 py-2 bg-blue-950/20 border border-blue-800/30 rounded-xl flex items-center justify-between text-xs text-slate-300">
                        <div className="flex items-center gap-2">
                          <Sparkles size={14} className="text-blue-400 shrink-0" />
                          <span className="text-blue-300 font-medium">
                            <strong className="text-white">Auto-Detection Active:</strong> Gemini / Veo watermark locked automatically.
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 rounded-lg shrink-0">
                          ✓ Ready for 1-Click Removal
                        </span>
                      </div>
                    )}

                    {/* Removal Strength / Alpha Tuning Slider */}
                    <div className="px-3.5 py-2.5 bg-[#080c14] border border-blue-900/40 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 text-slate-300 shrink-0">
                        <Sliders size={13} className="text-blue-400 shrink-0" />
                        <span className="font-semibold text-slate-200">Removal Strength:</span>
                      </div>
                      <div className="flex items-center gap-2.5 flex-1 min-w-[200px] max-w-sm">
                        <input
                          type="range"
                          min="0.20"
                          max="1.80"
                          step="0.05"
                          value={settings.reverse_alpha_gain || 1.0}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            const updated = { ...settings, reverse_alpha_gain: val };
                            setSettings(updated);
                            if (videoMetadata && maskGeometry.rect) {
                              fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, maskGeometry, updated);
                            }
                          }}
                          className="flex-1 accent-blue-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                        />
                        <span className="font-mono text-xs font-bold text-blue-300 bg-blue-500/15 px-2 py-0.5 rounded border border-blue-500/30 min-w-[50px] text-center">
                          {Math.round((settings.reverse_alpha_gain || 1.0) * 100)}%
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {[0.35, 0.45, 0.55, 0.70, 0.85, 1.0].map((preset) => (
                          <button
                            key={preset}
                            onClick={() => {
                              const updated = { ...settings, reverse_alpha_gain: preset };
                              setSettings(updated);
                              if (videoMetadata && maskGeometry.rect) {
                                fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, maskGeometry, updated);
                              }
                            }}
                            className={`px-2 py-0.5 text-[10px] font-mono rounded transition-all ${
                              Math.abs((settings.reverse_alpha_gain || 1.0) - preset) < 0.03
                                ? 'bg-blue-600 text-white font-bold shadow'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white'
                            }`}
                          >
                            {Math.round(preset * 100)}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities).engine === 'browser_webgpu' ? (
                    <div className="p-4 bg-amber-950/40 border border-amber-500/50 rounded-xl flex items-center justify-between gap-3 text-xs shadow-lg">
                      <div className="flex items-center gap-2.5">
                        <AlertCircle size={18} className="text-amber-400 shrink-0" />
                        <div className="text-amber-200">
                          <p className="font-semibold text-amber-200">
                            Custom object/inpainting removal is not available in Browser WebGPU yet.
                          </p>
                          <p className="text-[11px] text-amber-300/80 mt-0.5">
                            Switch to Native Reference to use this mode.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSettings(s => ({ ...s, processing_engine: 'server' }))}
                        className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs rounded-lg shadow-md transition-all shrink-0 cursor-pointer"
                      >
                        Use Native Reference
                      </button>
                    </div>
                  ) : (
                    <div className="px-3.5 py-2 bg-indigo-950/20 border border-indigo-800/30 rounded-xl flex items-center justify-between text-xs text-slate-300">
                      <div className="flex items-center gap-2">
                        <MousePointer size={14} className="text-indigo-400 shrink-0" />
                        <span>Click and drag on the video to select the unwanted title or region.</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={applyCenterPreset}
                          className="px-2 py-0.5 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded border border-slate-700 transition-all"
                        >
                          Center Title
                        </button>
                        {maskGeometry.rect && (
                          <span className="font-mono text-[11px] text-indigo-400 bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded shrink-0">
                            {Math.round(maskGeometry.rect.width)}×{Math.round(maskGeometry.rect.height)}px
                          </span>
                        )}
                      </div>
                    </div>
                  )
                )}

                {/* INTERACTIVE VIDEO FRAME / COMPARISON VIEWER */}
                <div
                  ref={videoContainerRef}
                  onMouseDown={removalMode === 'custom_manual' ? handleBoxMouseDown : undefined}
                  onMouseMove={removalMode === 'custom_manual' ? handleBoxMouseMove : undefined}
                  onMouseUp={removalMode === 'custom_manual' ? handleBoxMouseUp : undefined}
                  className={`w-full aspect-video rounded-xl overflow-hidden bg-black border border-slate-800 relative shadow-inner select-none ${
                    removalMode === 'custom_manual' ? 'cursor-crosshair' : 'cursor-default'
                  }`}
                >
                  {cleanedFrameUrl ? (
                    <ComparisonSlider
                      originalSrc={effectiveOriginalFrameUrl}
                      resultSrc={cleanedFrameUrl}
                      width={videoMetadata.width}
                      height={videoMetadata.height}
                    />
                  ) : (
                    <img
                      src={effectiveOriginalFrameUrl}
                      alt="Frame preview"
                      className="w-full h-full object-contain pointer-events-none"
                    />
                  )}

                  {/* Live Selection Rectangle Highlight - ONLY shown in Non-Gemini manual mode */}
                  {removalMode === 'custom_manual' && maskGeometry.rect && maskGeometry.rect.width > 2 && videoContainerRef.current && (
                    <div
                      style={{
                        left: `${(maskGeometry.rect.x / videoMetadata.width) * 100}%`,
                        top: `${(maskGeometry.rect.y / videoMetadata.height) * 100}%`,
                        width: `${(maskGeometry.rect.width / videoMetadata.width) * 100}%`,
                        height: `${(maskGeometry.rect.height / videoMetadata.height) * 100}%`,
                      }}
                      className="absolute border-2 border-indigo-400 bg-indigo-500/20 pointer-events-none rounded shadow-[0_0_15px_rgba(99,102,241,0.4)]"
                    >
                      <div className="absolute top-1 left-1 bg-indigo-600 text-white text-[9px] font-mono px-1 rounded">
                        Selected Region
                      </div>
                    </div>
                  )}
                </div>

                {/* SCRUBBABLE TIMELINE BAR */}
                <div className="flex items-center gap-3 bg-[#080c14] p-2 rounded-xl border border-slate-800">
                  <button
                    onClick={() => setIsPlaying(!isPlaying)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                  >
                    {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                  </button>

                  <input
                    type="range"
                    min="0"
                    max={videoMetadata.total_frames - 1}
                    value={currentFrame}
                    onChange={(e) => setCurrentFrame(parseInt(e.target.value))}
                    className="flex-1 accent-blue-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                  />

                  <span className="text-xs font-mono text-slate-400 min-w-[70px] text-right">
                    {Math.floor(currentFrame / videoMetadata.fps)}s / {videoMetadata.duration.toFixed(0)}s
                  </span>
                </div>

                {/* BIG 1-CLICK ACTION BUTTON */}
                {(() => {
                  const engineChoice = resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities);
                  const isBrowserMode = engineChoice.engine === 'browser_webgpu';
                  const isDetectionFailed = isBrowserMode && removalMode === 'auto_gemini' && (!geminiDetectInfo || geminiDetectInfo.detected !== true || (geminiDetectInfo.confidence || 0) < 0.20);
                  const isProcessDisabled = isJobProcessing || !maskGeometry.rect || isDetectionFailed;

                  return (
                    <div className="pt-2 flex flex-col items-center gap-2.5 w-full">
                      <button
                        onClick={handleStartFullProcess}
                        disabled={isProcessDisabled}
                        className="w-full py-3.5 px-6 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-500 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2.5 shadow-xl shadow-blue-600/30 hover:shadow-blue-600/50 transition-all cursor-pointer transform hover:-translate-y-0.5 active:translate-y-0"
                      >
                        {isStartingJob ? (
                          <Loader2 size={18} className="animate-spin" />
                        ) : (
                          <Sparkles size={18} />
                        )}
                        <span>
                          {isStartingJob ? 'Starting Process...' : 'Remove Watermark from Full Video'}
                        </span>
                        {!isStartingJob && <ArrowRight size={18} />}
                      </button>

                      <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                        <ShieldCheck size={13} className="text-emerald-400" />
                        <span>
                          Single-Pass VideoToolbox Pipeline • Direct {settings.export_resolution !== 'original' ? settings.export_resolution.toUpperCase() : 'Source'} Scaler • {(() => {
                            const pol = videoMetadata.audio_policy || videoMetadata.media_analysis?.audio_policy;
                            if (!pol || pol.action === 'NO_AUDIO') return 'No Audio Stream';
                            if (pol.action === 'COPIED') return `Direct Audio Copy (${(pol.source_codec || 'AAC').toUpperCase()})`;
                            return `High-Quality AAC Audio (${pol.bitrate_kbps || 192}k)`;
                          })()}
                        </span>
                      </p>
                    </div>
                  );
                })()}
                </div>
            )}
          </div>
        )}
      </main>

      {/* Dynamic Range Toast Notification */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 max-w-md w-full animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div className={`p-4 rounded-2xl shadow-2xl border backdrop-blur-xl flex items-start gap-3 ${
            toast.type === 'warning'
              ? 'bg-[#1a1307]/95 border-amber-500/50 text-amber-200'
              : toast.type === 'success'
              ? 'bg-[#071a10]/95 border-emerald-500/50 text-emerald-200'
              : 'bg-[#0d162e]/95 border-violet-500/50 text-violet-200'
          }`}>
            <div className="mt-0.5 shrink-0">
              {toast.type === 'warning' ? (
                <AlertTriangle size={18} className="text-amber-400" />
              ) : toast.type === 'success' ? (
                <CheckCircle2 size={18} className="text-emerald-400" />
              ) : (
                <Info size={18} className="text-violet-400" />
              )}
            </div>
            <div className="flex-1 min-w-0 pr-1">
              <div className="text-xs font-bold tracking-wide mb-1 flex items-center justify-between">
                <span>{toast.title}</span>
              </div>
              <div className="text-[11px] leading-relaxed opacity-90 font-normal">
                {toast.message}
              </div>
            </div>
            <button
              onClick={() => setToast(null)}
              className="shrink-0 text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors text-xs font-bold"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
