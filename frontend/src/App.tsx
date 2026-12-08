import React, { useState, useEffect, useRef } from 'react';
import {
  VideoMetadata, MaskGeometry, ProcessingSettings, JobManifest,
  EstimationResponse, RectSelection, GeminiDetectResponse,
  SourceQualityAnalysis, ResolvedEnhancementPlan, ProcessingEngine
} from './types';
import { CanvasEditor } from './components/CanvasEditor';
import { ComparisonSlider } from './components/ComparisonSlider';
import { SettingsPanel } from './components/SettingsPanel';
import { Timeline } from './components/Timeline';
import { ProgressBar } from './components/ProgressBar';
import {
  Upload, Film, ShieldCheck, Sparkles, RefreshCw,
  Sliders, Layers, Video, Play, Pause, AlertCircle,
  Download, CheckCircle2, ChevronRight, ChevronLeft, Settings2,
  SlidersHorizontal, Trash2, ArrowRight, Loader2,
  FileVideo, Eye, Square, Box, MousePointer,
  RotateCcw, Sparkle, Maximize2, Zap, Monitor,
  Music, Volume2, VolumeX, Cpu, Check, Activity,
  AlertTriangle, ShieldAlert, Info, Copy, ExternalLink, X,
  User, LogIn, LogOut, Plus, Scissors, Command
} from 'lucide-react';

import { probeWebGPUCapabilities } from './engine/capability';
import { resolveProcessingEngine } from './engine/engine_router';
import { BrowserWebGPUEngine } from './engine/browser_engine';
import { BrowserEnginePreview } from './components/BrowserEnginePreview';
import { ThemeControl } from './components/ThemeControl';
import { useTheme } from './hooks/useTheme';
import { AdSlot } from './components/AdSlot';
import { AuthModal } from './components/AuthModal';
import { PricingModal } from './components/PricingModal';
import { AboutModal } from './components/AboutModal';
import { PrivacyModal } from './components/PrivacyModal';
import { TermsModal } from './components/TermsModal';
import { ContactModal } from './components/ContactModal';
import { UserProfileModal } from './components/UserProfileModal';
import { SignOutModal } from './components/SignOutModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { useAuth } from './hooks/useAuth';
import { detectGeminiWatermarkClientSide, stabilizeGeminiDetections, resolveVideoCandidates } from './engine/gemini_detector';
import { WebGPUCapabilityResult, BrowserEngineProgress, BatchQueueItem } from './types';
import { sampleFramesAtFractions, sampleFrameUrlAtTimestamp, sampleFrameAtTimestamp, sampleThumbnail } from './engine/browser_frame_sampler';
import { BatchQueueTray } from './components/BatchQueueTray';
import { fireCompletionConfetti } from './utils/celebration';
import { HiTechLanding } from './components/HiTechLanding';

if (typeof window !== 'undefined') {
  (window as any).detectGeminiWatermarkClientSide = detectGeminiWatermarkClientSide;
  (window as any).stabilizeGeminiDetections = stabilizeGeminiDetections;
  (window as any).sampleFrameAtTimestamp = sampleFrameAtTimestamp;
}
// Gate 5: Local browser preview via production WebGPU shader
import { browserLocalPreview, browserLocalInpaintPreview } from './engine/browser_preview';
// Gate 6: Real metadata probe via Mediabunny
import { probeBrowserVideoMetadata } from './engine/browser_metadata_probe';
import { analyzeBrowserVideoQuality, buildBrowserEnhancementPlan } from './engine/browser_quality';
import { probeBrowserHDRPipeline } from './engine/browser_hdr';
import {
  CHROME_DOWNLOAD_URL,
  chromeDirectLaunchUrl,
  detectBrowserReleasePolicy,
} from './engine/browser_release_policy';
import { applyLutToImage } from './engine/lut_engine';

interface VideoUploadProgress {
  isUploading: boolean;
  percentage: number;
  loadedBytes: number;
  totalBytes: number;
  stage: 'uploading' | 'processing' | 'completed' | 'error';
  fileName: string;
  message: string;
}

function formatBytes(bytes: number, decimals = 1): string {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

export default function App() {
  const { resolvedTheme } = useTheme();
  const brandLogoSrc = resolvedTheme === 'light' ? '/logo_light_mode.png' : '/logo_dark_mode.png';

  // Auth & Billing Quota state
  const {
    user,
    signIn,
    signOut,
    recordGeneration,
    subscribeToPro,
    cancelProSubscription,
    refreshStats,
  } = useAuth();
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showPricingModal, setShowPricingModal] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [showContactModal, setShowContactModal] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showSignOutModal, setShowSignOutModal] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  // After sign-in, auto-trigger a pending download action
  const pendingDownloadRef = useRef<(() => void) | null>(null);

  const [videoMetadata, setVideoMetadata] = useState<VideoMetadata | null>(null);
  const [currentFrame, setCurrentFrame] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const effectiveFps = videoMetadata && videoMetadata.fps > 0
    ? videoMetadata.fps
    : videoMetadata && videoMetadata.duration > 0 && videoMetadata.total_frames > 0
      ? videoMetadata.total_frames / videoMetadata.duration
      : 30;
  const [activeTool, setActiveTool] = useState<'rect' | 'brush' | 'eraser' | 'polygon'>('rect');
  const [brushRadius, setBrushRadius] = useState<number>(18);
  const [activeView, setActiveView] = useState<'editor' | 'preview'>('editor');
  const [isStageMuted, setIsStageMuted] = useState<boolean>(false);
  const [stageVolume, setStageVolume] = useState<number>(1.0);

  // Video Upload Progress State
  const [uploadProgress, setUploadProgress] = useState<VideoUploadProgress>({
    isUploading: false,
    percentage: 0,
    loadedBytes: 0,
    totalBytes: 0,
    stage: 'completed',
    fileName: '',
    message: '',
  });
  const uploadXhrRef = useRef<XMLHttpRequest | null>(null);

  // Browser release policy + WebGPU state. Release 1 is intentionally Chrome-only.
  const [browserReleasePolicy] = useState(() => detectBrowserReleasePolicy());
  const [showBrowserSupportModal, setShowBrowserSupportModal] = useState(false);
  const [chromeLaunchAttempted, setChromeLaunchAttempted] = useState(false);
  const [chromeLaunchFailed, setChromeLaunchFailed] = useState(false);
  const [chromeLinkCopied, setChromeLinkCopied] = useState(false);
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
  const autoDetectRunRef = useRef(0);

  // Release-1 browser policy is enforced before any local-video work starts.
  useEffect(() => {
    if (!browserReleasePolicy.release1_supported) {
      setShowBrowserSupportModal(true);
    }
    probeWebGPUCapabilities().then((res) => {
      setWebgpuCapabilities(res);
    });
  }, [browserReleasePolicy.release1_supported]);

  // Mode: Simple (1-Click) vs Advanced (Canvas Mask Editor)
  const [isAdvancedMode, setIsAdvancedMode] = useState<boolean>(false);
  const [removalMode, setRemovalMode] = useState<'auto_gemini' | 'custom_manual'>('auto_gemini');
  const [showExportOptions, setShowExportOptions] = useState<boolean>(true);
  const [inspectorMode, setInspectorMode] = useState<'enhance' | 'output' | 'details'>('enhance');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  // Preview & Comparison State
  const [previewResultUrl, setPreviewResultUrl] = useState<string | null>(null);
  const [cleanedFrameUrl, setCleanedFrameUrl] = useState<string | null>(null);
  const [gradedCleanedFrameUrl, setGradedCleanedFrameUrl] = useState<string | null>(null);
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
    export_container: 'mp4',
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
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);

  // Auto-download preference state (persisted across sessions via localStorage)
  const [autoDownload, setAutoDownload] = useState<boolean>(() => {
    try {
      return localStorage.getItem('aive-auto-download') === 'true';
    } catch {
      return false;
    }
  });
  const autoDownloadRef = useRef<boolean>(autoDownload);
  autoDownloadRef.current = autoDownload;
  const autoDownloadedJobIdsRef = useRef<Set<string>>(new Set());
  const autoDownloadedBlobsRef = useRef<Set<string>>(new Set());
  const handleDownloadRef = useRef<(job?: JobManifest) => void>(() => {});
  const handleDownloadBlobRef = useRef<(blobUrl: string) => void>(() => {});

  const toggleAutoDownload = () => {
    setAutoDownload((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('aive-auto-download', String(next));
      } catch (e) {
        console.warn('Failed to save auto-download preference', e);
      }
      showToast(
        'info',
        next ? 'Auto-Download Enabled' : 'Auto-Download Disabled',
        next
          ? 'Finished videos will automatically download to your computer.'
          : 'Auto-download is turned off. You can download manually.'
      );
      return next;
    });
  };

  // Batch Queue State (Max 6 videos)
  const MAX_BATCH_SIZE = 6;
  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [isProcessingBatch, setIsProcessingBatch] = useState<boolean>(false);
  const isProcessingBatchRef = useRef<boolean>(false);
  isProcessingBatchRef.current = isProcessingBatch;
  const cancelBatchRef = useRef<boolean>(false);
  const batchQueueRef = useRef<BatchQueueItem[]>([]);
  batchQueueRef.current = batchQueue;
  const activeEngineRef = useRef<BrowserWebGPUEngine | null>(null);

  // Video In/Out Trimmer State
  const [trimStartFrame, setTrimStartFrame] = useState<number>(0);
  const [trimEndFrame, setTrimEndFrame] = useState<number | null>(null);

  // Auto-sync active item state into batch queue
  useEffect(() => {
    if (!activeBatchId || isProcessingBatchRef.current) return;
    setBatchQueue((prev) =>
      prev.map((it) =>
        it.id === activeBatchId
          ? {
              ...it,
              metadata: videoMetadata,
              maskGeometry,
              settings,
              geminiDetectInfo,
              cleanedFrameUrl,
              resultUrl: previewResultUrl,
            }
          : {
              ...it,
              // Propagate user's updated settings across all pending queue items
              settings: it.status === 'completed' ? it.settings : { ...(it.settings || {}), ...settings },
            }
      )
    );
  }, [activeBatchId, videoMetadata, maskGeometry, settings, geminiDetectInfo, cleanedFrameUrl, previewResultUrl]);

  // Keep one persistent browser-local source URL for real HTML5 video playback.
  useEffect(() => {
    if (!selectedFile) {
      setLocalVideoUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setLocalVideoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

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
    if (
      settings.processing_engine !== 'browser_webgpu' ||
      activeView !== 'editor' ||
      !selectedFile ||
      !videoMetadata
    ) {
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
  }, [currentFrame, selectedFile, settings.processing_engine, videoMetadata, activeView]);

  // Frame URL Cache
  const frameSrc = videoMetadata
    ? `/api/video/${videoMetadata.video_id}/frame/${currentFrame}`
    : null;

  const effectiveOriginalFrameUrl = (
    settings.processing_engine === 'browser_webgpu'
      ? browserOriginalFrameUrl
      : frameSrc
  ) || '';

  // Poll Active Job Progress (Native Reference Engine Only). Run one request at
  // a time: CPU-heavy stages can delay a response, and overlapping intervals
  // may otherwise let an older 0% response overwrite newer progress.
  useEffect(() => {
    const jobId = activeJob?.job_id;
    if (!jobId || settings.processing_engine === 'browser_webgpu') {
      return;
    }

    let stopped = false;
    let nextPoll: number | undefined;
    const controller = new AbortController();

    const pollJob = async () => {
      let shouldContinue = true;
      try {
        const res = await fetch(`/api/job/status/${jobId}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.ok) {
          const updated: JobManifest = await res.json();
          shouldContinue = !['completed', 'failed', 'cancelled'].includes(updated.status);
          if (!stopped) {
            setActiveJob((current) => {
              if (!current || current.job_id !== jobId) return current;
              if (current.updated_at && updated.updated_at && updated.updated_at < current.updated_at) {
                return current;
              }
              return updated;
            });
            if (updated.status === 'completed' && activeJob?.status !== 'completed') {
              const isBatchActive = isProcessingBatchRef.current;
              if (!isBatchActive) {
                fireCompletionConfetti('single');
              }
              const outputUrl = `/api/job/${updated.job_id}/download`;
              setPreviewResultUrl(outputUrl);
              setActiveView('preview');
              if (autoDownloadRef.current && !autoDownloadedJobIdsRef.current.has(updated.job_id)) {
                autoDownloadedJobIdsRef.current.add(updated.job_id);
                // When multiple videos are being processed in batch, suppress individual downloads.
                // The batch processor will download ONLY the ZIP archive at completion.
                if (!isBatchActive) {
                  showToast('success', 'Auto-Download Started', `Downloading "${getDownloadFileName()}"`);
                  handleDownloadRef.current(updated);
                }
              }
            }
            if (activeBatchId) {
              setBatchQueue((prev) =>
                prev.map((it) =>
                  it.id === activeBatchId
                    ? {
                        ...it,
                        progress: {
                          percentage: updated.progress?.percentage ?? it.progress.percentage,
                          fps: (updated.progress as any)?.fps ?? it.progress.fps,
                          current_frame: updated.progress?.current_frame ?? it.progress.current_frame,
                          total_frames: updated.progress?.total_frames ?? it.progress.total_frames,
                          message: updated.progress?.message ?? it.progress.message,
                        },
                        status: updated.status === 'completed' ? 'completed' : updated.status === 'failed' ? 'failed' : 'processing',
                        manifest: updated,
                      }
                    : it
                )
              );
            }
          }
        }
      } catch (err) {
        if (!stopped) console.error('Job polling error:', err);
      } finally {
        if (!stopped && shouldContinue) {
          nextPoll = window.setTimeout(pollJob, 500);
        }
      }
    };

    void pollJob();

    return () => {
      stopped = true;
      controller.abort();
      if (nextPoll !== undefined) window.clearTimeout(nextPoll);
    };
  }, [activeJob?.job_id, settings.processing_engine]);

  // Native/server mode still uses frame stepping. Browser WebGPU uses the actual
  // HTMLVideoElement clock below; never synthesize browser playback from JPEG frames.
  useEffect(() => {
    if (!isPlaying || !videoMetadata || settings.processing_engine === 'browser_webgpu') return;
    const fps = videoMetadata.fps > 0 ? videoMetadata.fps : 30;
    const interval = setInterval(() => {
      setCurrentFrame((f) => {
        if (f + 1 >= videoMetadata.total_frames) {
          setIsPlaying(false);
          return f;
        }
        return f + 1;
      });
    }, 1000 / fps);
    return () => clearInterval(interval);
  }, [isPlaying, videoMetadata, settings.processing_engine]);

  const canPlayFileLocally = async (file: File): Promise<boolean> => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(objectUrl);
        resolve(value);
      };
      const timer = window.setTimeout(() => finish(false), 4000);
      video.onloadedmetadata = () => finish(video.videoWidth > 0 && video.videoHeight > 0);
      video.onerror = () => finish(false);
      video.src = objectUrl;
    });
  };

  // Handle Video Selection
  const handleFileUpload = async (file: File, engineOverride?: 'auto' | 'browser_webgpu' | 'server') => {
    setErrorMessage(null);
    setActiveJob(null);
    setCleanedFrameUrl(null);
    setGradedCleanedFrameUrl(null);
    setPreviewResultUrl(null);
    setTrimStartFrame(0);
    setTrimEndFrame(null);
    autoDetectRunRef.current++;
    setIsDetectingGemini(false);
    setRemovalMode('auto_gemini');
    setGeminiDetectInfo(null);
    setIsPlaying(false);
    setActiveView('editor');
    setBrowserEngineProgress({
      current_frame: 0,
      total_frames: 0,
      percentage: 0,
      fps: 0,
      status: 'idle',
      message: 'Idle',
    });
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

    const engineChoice = resolveProcessingEngine(engineOverride || settings.processing_engine || 'auto', webgpuCapabilities);
    const isBrowserMode = engineChoice.engine === 'browser_webgpu';

    if (uploadXhrRef.current) {
      uploadXhrRef.current.abort();
      uploadXhrRef.current = null;
    }

    setUploadProgress({
      isUploading: true,
      percentage: 0,
      loadedBytes: 0,
      totalBytes: file.size,
      stage: isBrowserMode ? 'processing' : 'uploading',
      fileName: file.name,
      message: isBrowserMode ? 'Inspecting video in browser…' : 'Preparing upload…',
    });

    if (isBrowserMode) {
      setUploadProgress((p) => ({ ...p, percentage: 15, message: 'Validating browser playback…' }));
      const browserCanPlay = await canPlayFileLocally(file);
      if (!browserCanPlay) {
        setUploadProgress((p) => ({ ...p, isUploading: false, stage: 'error' }));
        setVideoMetadata(null);
        setErrorMessage(
          'This file/container or video codec cannot be played by this browser. Use Native Reference for this file, or choose a browser-playable MP4/MOV/WebM source.'
        );
        return;
      }

      // 100% LOCAL BROWSER SOURCE INSPECTION - 0 NETWORK REQUESTS
      // Gate 6: Use Mediabunny to probe real metadata before displaying UI
      setUploadProgress((p) => ({ ...p, percentage: 40, message: 'Probing video streams & metadata…' }));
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
        codec: probed.codec,
        width: w,
        height: h,
        fps: probed.fps > 0 ? probed.fps : 30,
        duration: dur,
        total_frames: totalF,
        is_vfr: Boolean(probed.is_vfr),
        min_fps: probed.min_fps,
        max_fps: probed.max_fps,
        audio_streams: audioStreams,
        rotation: 0,
        pixel_format: probed.pixel_format,
        size_bytes: file.size,
        aspect_ratio: `${w}:${h}`,
      };

      // Build initial enhancement plan immediately
      localMeta.enhancement_plan = buildBrowserEnhancementPlan(localMeta, undefined, settings);

      // Transition to studio immediately with zero blocking delay
      setVideoMetadata(localMeta);
      setActiveView('editor');
      const initialFrame = Math.floor(totalF * 0.35);
      setCurrentFrame(initialFrame);
      setUploadProgress({
        isUploading: false,
        percentage: 100,
        loadedBytes: file.size,
        totalBytes: file.size,
        stage: 'completed',
        fileName: file.name,
        message: '',
      });

      // Background tasks (non-blocking):
      // 1. Asynchronous HDR & Color pipeline inspection
      probeBrowserHDRPipeline(file, localMeta.fps)
        .then((browserHdr) => {
          setVideoMetadata((prev) => {
            if (!prev || prev.video_id !== localMeta.video_id) return prev;
            return {
              ...prev,
              browser_hdr_status: browserHdr,
              color: {
                color_space: browserHdr.source_primaries,
                color_primaries: browserHdr.source_primaries,
                color_transfer: browserHdr.source_transfer,
                matrix_coefficients: browserHdr.source_matrix,
                color_range: browserHdr.source_full_range ? 'pc' : 'tv',
                bit_depth: browserHdr.source_bit_depth,
                chroma_subsampling: '4:2:0',
                hdr_format: browserHdr.status === 'hdr10_pq'
                  ? 'HDR10/PQ'
                  : browserHdr.status === 'hlg'
                    ? 'HLG'
                    : 'SDR',
              },
              hdr_status: {
                is_hdr: browserHdr.source_is_hdr,
                classification: browserHdr.status === 'hdr10_pq'
                  ? 'HDR10_PQ'
                  : browserHdr.status === 'hlg'
                    ? 'HDR_HLG'
                    : browserHdr.source_bit_depth >= 10
                      ? 'SDR_HIGH_BIT_DEPTH'
                      : 'SDR_8BIT',
                hdr_type: browserHdr.status === 'hdr10_pq'
                  ? 'HDR10 / PQ'
                  : browserHdr.status === 'hlg'
                    ? 'HLG'
                    : undefined,
                bit_depth: browserHdr.source_bit_depth,
                primaries: browserHdr.source_primaries,
                transfer: browserHdr.source_transfer,
                matrix: browserHdr.source_matrix,
                safe_for_current_pipeline: browserHdr.source_bit_depth < 10 || Boolean(browserHdr.browser_preserve_supported || browserHdr.preserve_supported),
                warning_message: (browserHdr.browser_preserve_supported || browserHdr.preserve_supported)
                  ? undefined
                  : browserHdr.reasons.join(' '),
              },
            };
          });
        })
        .catch((hdrErr) => console.warn('[App] Browser HDR capability probe unavailable:', hdrErr));

      // 2. Asynchronous source quality analysis
      analyzeBrowserVideoQuality(file, localMeta)
        .then((quality) => {
          setVideoMetadata((prev) => {
            if (!prev || prev.video_id !== localMeta.video_id) return prev;
            const plan = buildBrowserEnhancementPlan(prev, quality, settings);
            return {
              ...prev,
              quality_analysis: quality,
              enhancement_plan: plan,
            };
          });
        })
        .catch((qualityErr) => console.warn('[App] Browser quality analysis unavailable:', qualityErr));

      // 3. Automatic watermark detection on initial frame (asynchronous)
      triggerAutoDetect(localMeta, initialFrame, file, 'browser_webgpu');
      return;
    }

    // NATIVE REFERENCE ENGINE: Server upload workflow with live percentage progress tracking
    try {
      const data = await new Promise<VideoMetadata>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        uploadXhrRef.current = xhr;

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            const percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
            const isDone = event.loaded >= event.total;
            setUploadProgress({
              isUploading: true,
              percentage: isDone ? 100 : percent,
              loadedBytes: event.loaded,
              totalBytes: event.total,
              stage: isDone ? 'processing' : 'uploading',
              fileName: file.name,
              message: isDone
                ? 'Processing video on server… inspecting streams and metadata'
                : `Uploading… ${formatBytes(event.loaded)} of ${formatBytes(event.total)} (${percent}%)`,
            });
          }
        };

        xhr.onload = () => {
          uploadXhrRef.current = null;
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const parsed: VideoMetadata = JSON.parse(xhr.responseText);
              setUploadProgress({
                isUploading: false,
                percentage: 100,
                loadedBytes: file.size,
                totalBytes: file.size,
                stage: 'completed',
                fileName: file.name,
                message: '',
              });
              resolve(parsed);
            } catch {
              reject(new Error('Invalid response received from server'));
            }
          } else {
            try {
              const err = JSON.parse(xhr.responseText);
              reject(new Error(err.detail || 'Upload failed'));
            } catch {
              reject(new Error(`Upload failed with server status ${xhr.status}`));
            }
          }
        };

        xhr.onerror = () => {
          uploadXhrRef.current = null;
          reject(new Error('Network error during upload. Please check connection and try again.'));
        };

        xhr.onabort = () => {
          uploadXhrRef.current = null;
          reject(new Error('Upload cancelled'));
        };

        const formData = new FormData();
        formData.append('file', file);
        xhr.open('POST', '/api/video/upload');
        xhr.send(formData);
      });

      setVideoMetadata(data);
      setActiveView('editor');
      const initialFrame = Math.min(data.total_frames - 1, Math.max(0, Math.floor(data.total_frames * 0.35)));
      setCurrentFrame(initialFrame);
      setUploadProgress((p) => ({ ...p, isUploading: false }));
      triggerAutoDetect(data, initialFrame, null, 'server');
    } catch (err: any) {
      setUploadProgress((p) => ({ ...p, isUploading: false, stage: 'error' }));
      if (err.message !== 'Upload cancelled') {
        setErrorMessage(err.message || 'Failed to upload video');
      }
    }
  };

  const handleCancelUpload = () => {
    if (uploadXhrRef.current) {
      uploadXhrRef.current.abort();
      uploadXhrRef.current = null;
    }
    setUploadProgress({
      isUploading: false,
      percentage: 0,
      loadedBytes: 0,
      totalBytes: 0,
      stage: 'completed',
      fileName: '',
      message: '',
    });
    setSelectedFile(null);
  };

  const handleGoHome = () => {
    handleCancelUpload();
    setVideoMetadata(null);
    setSelectedFile(null);
    setPreviewResultUrl(null);
    setCleanedFrameUrl(null);
    setGradedCleanedFrameUrl(null);
    setActiveJob(null);
    setIsStartingJob(false);
    setIsPlaying(false);
    setCurrentFrame(0);
    setGeminiDetectInfo(null);
    setMaskGeometry({
      type: 'rect',
      dilation_px: 4,
      feather_px: 2,
      ghost_suppression: false,
      semi_transparent: false,
    });
    setErrorMessage(null);
    setActiveView('preview');
    setInspectorMode('enhance');
    setBrowserEngineProgress({
      current_frame: 0,
      total_frames: 0,
      percentage: 0,
      fps: 0,
      status: 'idle',
      message: 'Idle',
    });
  };

  // Auto-Detect Watermark
  const triggerAutoDetect = async (
    meta: VideoMetadata,
    frameIdx: number = currentFrame,
    fileObj: File | null = selectedFile,
    engineOverride?: 'browser_webgpu' | 'server'
  ) => {
    const detectRunId = ++autoDetectRunRef.current;
    setIsDetectingGemini(true);
    const resolvedEngine = resolveProcessingEngine(engineOverride || settings.processing_engine || 'auto', webgpuCapabilities);
    const isBrowserWebGPU = resolvedEngine.engine === 'browser_webgpu';

    const localFile = fileObj || selectedFile;

    if (isBrowserWebGPU && localFile) {
      // Gate 3 & Requirement 6: 100% Client-Side Detection on REAL frame pixels - ZERO Network Requests
      try {
        const isPortrait = meta.height > meta.width;
        const defaultGain = isPortrait ? 0.95 : 1.0;
        const frames = await sampleFramesAtFractions(localFile, [0.08, 0.25, 0.50, 0.75]);
        const sampleResults = frames.map(frameData => detectGeminiWatermarkClientSide(frameData, 0.20));
        const bestDet = stabilizeGeminiDetections(sampleResults);
        if (detectRunId !== autoDetectRunRef.current) return;

        if (bestDet && bestDet.detected && bestDet.x !== undefined && bestDet.y !== undefined && bestDet.width && bestDet.height) {
          setGeminiDetectInfo(bestDet);
          const newGeom: MaskGeometry = {
            type: 'rect',
            rect: { x: bestDet.x, y: bestDet.y, width: bestDet.width, height: bestDet.height },
            dilation_px: 5,
            feather_px: 3,
            ghost_suppression: false,
            semi_transparent: false,
          };
          setMaskGeometry(newGeom);
          const newSettings: ProcessingSettings = {
            ...settings,
            processing_engine: 'browser_webgpu',
            ai_provider: 'reverse_alpha',
            is_gemini_watermark: true,
            reverse_alpha_gain: bestDet.alpha_gain ?? defaultGain,
            reverse_alpha_profile: bestDet.profile && bestDet.profile !== 'auto'
              ? bestDet.profile
              : (bestDet.width <= 40 ? '36' : bestDet.width <= 60 ? '48' : '96-20260520'),
          };
          setSettings(newSettings);
          console.log('[DEBUG_AUTO_DETECT]', JSON.stringify({ bestDet, newGeom, newSettings }));
          await fetchCleanedFramePreview(meta.video_id, frameIdx, newGeom, newSettings, localFile);
        } else {
          // Watermark not confidently detected on sampled frames — initialize canonical catalog geometry
          setGeminiDetectInfo({
            detected: false,
            confidence: 0.0,
            message: 'Clean-up profile not confidently detected',
          });
          const candidates = resolveVideoCandidates(meta.width, meta.height);
          const defCand = candidates[0];
          const defaultRect = defCand
            ? { x: defCand.x, y: defCand.y, width: defCand.width, height: defCand.height }
            : { x: Math.max(0, meta.width - 192), y: Math.max(0, meta.height - 192), width: 96, height: 96 };
          const newGeom: MaskGeometry = {
            type: 'rect',
            rect: defaultRect,
            dilation_px: 5,
            feather_px: 3,
            ghost_suppression: false,
            semi_transparent: false,
          };
          setMaskGeometry(newGeom);
          const newSettings: ProcessingSettings = {
            ...settings,
            processing_engine: 'browser_webgpu',
            ai_provider: 'reverse_alpha',
            is_gemini_watermark: true,
            reverse_alpha_gain: defaultGain,
            reverse_alpha_profile: defCand?.profile || (defaultRect.width <= 40 ? '36' : defaultRect.width <= 60 ? '48' : '96-20260520'),
          };
          setSettings(newSettings);
          await fetchCleanedFramePreview(meta.video_id, frameIdx, newGeom, newSettings, localFile);
        }
      } catch (e) {
        console.warn('[App] Browser auto-detect frame sample error:', e);
        setGeminiDetectInfo({
          detected: false,
          confidence: 0.0,
          message: 'Clean-up profile not confidently detected',
        });
        const candidates = resolveVideoCandidates(meta.width, meta.height);
        const defCand = candidates[0];
        const defaultRect = defCand
          ? { x: defCand.x, y: defCand.y, width: defCand.width, height: defCand.height }
          : { x: Math.max(0, meta.width - 192), y: Math.max(0, meta.height - 192), width: 96, height: 96 };
        const newGeom: MaskGeometry = {
          type: 'rect',
          rect: defaultRect,
          dilation_px: 5,
          feather_px: 3,
          ghost_suppression: false,
          semi_transparent: false,
        };
        setMaskGeometry(newGeom);
        await fetchCleanedFramePreview(meta.video_id, frameIdx, newGeom, settings, localFile);
      } finally {
        if (detectRunId === autoDetectRunRef.current) setIsDetectingGemini(false);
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
        if (detectRunId !== autoDetectRunRef.current) return;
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
            dilation_px: 5,
            feather_px: 3,
            ghost_suppression: false,
            semi_transparent: false,
          };
          setMaskGeometry(newGeom);

          const isPortrait = meta.height > meta.width;
          const newSettings: ProcessingSettings = {
            ...settings,
            processing_engine: 'server',
            ai_provider: 'reverse_alpha',
            is_gemini_watermark: true,
            reverse_alpha_gain: data.alpha_gain || 1.0,
            reverse_alpha_profile: data.profile || '96-20260520',
          };
          setSettings(newSettings);
          await fetchCleanedFramePreview(meta.video_id, frameIdx, newGeom, newSettings);
          return;
        }
      }

      // Fallback: resolution and aspect-ratio aware using canonical candidates
      const w = meta.width;
      const h = meta.height;
      const candidates = resolveVideoCandidates(w, h);
      const defCand = candidates[0];
      const defaultRect = defCand
        ? { x: defCand.x, y: defCand.y, width: defCand.width, height: defCand.height }
        : { x: Math.max(0, w - 192), y: Math.max(0, h - 192), width: 96, height: 96 };
      const defaultGeom: MaskGeometry = {
        type: 'rect',
        rect: defaultRect,
        dilation_px: 4,
        feather_px: 2,
        ghost_suppression: false,
        semi_transparent: false,
      };
      setMaskGeometry(defaultGeom);
      await fetchCleanedFramePreview(meta.video_id, frameIdx, defaultGeom, settings, localFile);
    } catch (err) {
      console.warn('Auto detect fallback:', err);
    } finally {
      if (detectRunId === autoDetectRunRef.current) setIsDetectingGemini(false);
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

    const localFile = fileObj || selectedFile;
    const isGeminiReverseAlpha = sett.ai_provider === 'reverse_alpha' || sett.is_gemini_watermark || removalMode === 'auto_gemini';

    // Gate 5: 100% Client-Side Local Preview via production WebGPU WGSL shader when local file is available
    if (localFile && geom.rect && typeof navigator !== 'undefined' && navigator.gpu) {
      setIsCleaningFrame(true);
      try {
        const timeFraction = videoMetadata && videoMetadata.total_frames > 0 ? (frame_idx / videoMetadata.total_frames) : 0.5;
        const livePlan = videoMetadata ? buildBrowserEnhancementPlan(videoMetadata, videoMetadata.quality_analysis, sett) : undefined;
        const browserEnhancement = livePlan ? {
          enabled: sett.enhancement_mode === 'tv_enhanced',
          deblock_strength: livePlan.deblock_strength || 0,
          denoise_strength: livePlan.denoise_strength || 0,
          deband_strength: livePlan.deband_strength || 0,
          sharpen_strength: livePlan.sharpen_strength || 0,
          grain_protection: sett.grain_preservation !== false,
        } : undefined;
        const isPort = videoMetadata ? (videoMetadata.height > videoMetadata.width) : false;
        const defGain = isPort ? 0.95 : 1.0;
        const previewUrl = !isGeminiReverseAlpha
          ? await browserLocalInpaintPreview(localFile, geom.rect, {
              dilation_px: geom.dilation_px,
              feather_px: geom.feather_px,
              quality_mode: sett.quality_mode,
              temporal_recovery_window: sett.temporal_recovery_window,
              is_gemini_watermark: sett.is_gemini_watermark,
              reverse_alpha_profile: sett.reverse_alpha_profile,
              browser_enhancement: browserEnhancement,
            }, timeFraction)
          : await browserLocalPreview(localFile, geom.rect, {
              reverse_alpha_gain: sett.reverse_alpha_gain ?? defGain,
              reverse_alpha_profile: sett.reverse_alpha_profile,
              browser_enhancement: browserEnhancement,
            }, timeFraction);

        if (previewUrl) {
          setCleanedFrameUrl((previous) => {
            if (previous?.startsWith('blob:')) URL.revokeObjectURL(previous);
            return previewUrl;
          });
          return;
        }
      } catch (e) {
        console.warn('[App] Browser local preview error, falling back to server if available:', e);
      } finally {
        setIsCleaningFrame(false);
      }
    }

    // Only call server if video exists on server (not an un-uploaded client/batch ID)
    const isServerVideo = video_id && !video_id.startsWith('batch_') && !video_id.startsWith('browser_local_');
    if (!isServerVideo) {
      setIsCleaningFrame(false);
      return;
    }

    setIsCleaningFrame(true);

    try {
      if (isGeminiReverseAlpha) {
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
    if (!videoMetadata || !maskGeometry.rect) return;
    const browserMode = resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities).engine === 'browser_webgpu';
    if (browserMode && activeView !== 'editor') return;
    fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, maskGeometry, settings);
  }, [currentFrame, settings, removalMode, activeView]);

  // Preload all 3D LUT presets into WebGL2 texture cache on mount
  useEffect(() => {
  }, []);

  // Real-time Cinematic 3D LUT color grading on inspected cleaned frame (< 2ms)
  useEffect(() => {
    if (!cleanedFrameUrl) {
      setGradedCleanedFrameUrl(null);
      return;
    }
    const preset = settings.lut_preset;
    if (!preset || preset === 'none') {
      setGradedCleanedFrameUrl(cleanedFrameUrl);
      return;
    }
    let isSubscribed = true;
    applyLutToImage(cleanedFrameUrl, preset)
      .then((graded) => {
        if (isSubscribed) {
          setGradedCleanedFrameUrl(graded);
        }
      })
      .catch((err) => {
        console.warn('[App] Failed to apply LUT to cleaned frame:', err);
        if (isSubscribed) {
          setGradedCleanedFrameUrl(cleanedFrameUrl);
        }
      });
    return () => {
      isSubscribed = false;
    };
  }, [cleanedFrameUrl, settings.lut_preset]);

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
    autoDetectRunRef.current++;
    setIsDetectingGemini(false);
    videoElementRef.current?.pause();
    setIsPlaying(false);
    setActiveView('editor');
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
  const handleStartFullProcess = async (forcedEngine?: ProcessingEngine | React.MouseEvent) => {
    if (!videoMetadata) return;
    setErrorMessage(null);
    setActiveView('editor');
    if (videoElementRef.current) {
      try {
        videoElementRef.current.pause();
        videoElementRef.current.removeAttribute('src');
        videoElementRef.current.load();
      } catch {}
    }
    setIsPlaying(false);

    // Generation quota check: if user has exhausted 10 free generations and is not subscribed
    if (user && !user.is_subscribed && (user.free_generations_left ?? 10) <= 0) {
      setShowPricingModal(true);
      setErrorMessage('You have used all 10 free daily generations. Quota resets daily at 5:00 AM IST. Upgrade to Pro Unlimited (₹29/month) for unlimited video enhancements.');
      return;
    }

    const forced = typeof forcedEngine === 'string' ? (forcedEngine as ProcessingEngine) : undefined;
    const effectiveEngineSetting: ProcessingEngine = forced || settings.processing_engine || 'auto';
    const engineChoice = resolveProcessingEngine(effectiveEngineSetting, webgpuCapabilities);

    // Never silently collapse HDR/high-bit sources into the normal 8-bit browser path.
    if (videoMetadata.hdr_status && !videoMetadata.hdr_status.safe_for_current_pipeline) {
      if (engineChoice.engine === 'browser_webgpu') {
        const hdr = videoMetadata.browser_hdr_status;
        const detail = hdr?.reasons?.length ? ` ${hdr.reasons.join(' ')}` : '';
        setErrorMessage(
          `This ${hdr?.source_bit_depth || videoMetadata.hdr_status.bit_depth}-bit ${videoMetadata.hdr_status.hdr_type || 'video'} cannot be preserved by this browser's WebGPU/WebCodecs stack.${detail} Use Native Reference for lossless high-bit/HDR preservation.`
        );
        return;
      }
      if (!settings.allow_hdr_sdr_processing) {
        setErrorMessage(`HDR / 10-bit input detected (${videoMetadata.hdr_status.hdr_type || 'HDR'}). Please acknowledge the Native conversion notice above before starting.`);
        return;
      }
    }

    if (engineChoice.engine === 'browser_webgpu') {
      if (!selectedFile) {
        setErrorMessage('No local video file selected.');
        return;
      }

      const isInpaint = settings.ai_provider === 'local_classical';
      if (isInpaint && (!maskGeometry.rect || maskGeometry.rect.width < 2 || maskGeometry.rect.height < 2)) {
        setErrorMessage('Select a valid rectangular region before starting Browser WebGPU inpainting.');
        return;
      }

      const browserPlan = buildBrowserEnhancementPlan(videoMetadata, videoMetadata.quality_analysis, settings);
      const browserEnhancement = {
        enabled: settings.enhancement_mode === 'tv_enhanced',
        deblock_strength: browserPlan.deblock_strength || 0,
        denoise_strength: browserPlan.denoise_strength || 0,
        deband_strength: browserPlan.deband_strength || 0,
        sharpen_strength: browserPlan.sharpen_strength || 0,
        grain_protection: settings.grain_preservation !== false,
      };
      const browserQualityMode = settings.performance_mode === 'fast'
        ? 'FAST'
        : settings.performance_mode === 'best_quality'
          ? 'HIGH_QUALITY'
          : 'BALANCED';
      const browserSettings: ProcessingSettings = {
        ...settings,
        quality_mode: browserQualityMode,
        ai_provider: settings.ai_provider || 'local_classical',
        browser_enhancement: browserEnhancement,
        browser_hdr_status: videoMetadata.browser_hdr_status,
      };

      // Execute 100% Client-Side Off-Main-Thread Worker WebGPU Engine
      setIsStartingJob(true);
      if (videoElementRef.current) {
        try {
          videoElementRef.current.pause();
        } catch {}
      }
      // Allow browser event loop to flush decoder context before worker allocates WebCodecs VideoDecoder
      await new Promise((r) => setTimeout(r, 80));
      try {
        const engine = new BrowserWebGPUEngine();
        activeEngineRef.current = engine;
        const cleanBlobUrl = await engine.processVideoFile(
          selectedFile,
          maskGeometry,
          browserSettings,
          (prog) => {
            setBrowserEngineProgress(prog);
            if (activeBatchId) {
              setBatchQueue((prev) =>
                prev.map((it) =>
                  it.id === activeBatchId
                    ? {
                        ...it,
                        progress: {
                          percentage: prog.percentage,
                          fps: prog.fps,
                          current_frame: prog.current_frame,
                          total_frames: prog.total_frames,
                          message: prog.message,
                        },
                        status: 'processing',
                      }
                    : it
                )
              );
            }
          }
        );
        setPreviewResultUrl(cleanBlobUrl);
        if (!isProcessingBatchRef.current) {
          fireCompletionConfetti('single');
        }
        if (autoDownloadRef.current && !autoDownloadedBlobsRef.current.has(cleanBlobUrl)) {
          autoDownloadedBlobsRef.current.add(cleanBlobUrl);
          if (!isProcessingBatchRef.current) {
            showToast('success', 'Auto-Download Started', `Downloading "${getDownloadFileName()}"`);
            handleDownloadBlobRef.current(cleanBlobUrl);
          }
        }
        if (activeBatchId) {
          setBatchQueue((prev) =>
            prev.map((it) =>
              it.id === activeBatchId
                ? {
                    ...it,
                    status: 'completed',
                    progress: {
                      percentage: 100,
                      fps: 0,
                      current_frame: 0,
                      total_frames: 0,
                      message: 'Complete',
                    },
                    resultUrl: cleanBlobUrl,
                  }
                : it
            )
          );
        }
        // Record generation in database if logged in
        if (user?.sub) {
          void recordGeneration(
            selectedFile.name,
            'browser_webgpu',
            settings.export_resolution || 'original'
          );
        }
      } catch (err: any) {
        setErrorMessage(err.message || 'Browser WebGPU processing could not continue.');
        if (activeBatchId) {
          setBatchQueue((prev) =>
            prev.map((it) =>
              it.id === activeBatchId
                ? { ...it, status: 'failed', errorMessage: err.message || 'Processing failed' }
                : it
            )
          );
        }
        setBrowserEngineProgress({
          current_frame: 0,
          total_frames: 0,
          percentage: 0,
          fps: 0,
          status: 'idle',
          message: 'Idle',
        });
        // Policy: Do not call native backend fallback on WebGPU failure
      } finally {
        activeEngineRef.current = null;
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

  // Video Trimmer Handlers
  const handleSetTrimIn = () => {
    if (!videoMetadata) return;
    const maxEnd = trimEndFrame !== null ? trimEndFrame : videoMetadata.total_frames - 1;
    const newIn = Math.min(currentFrame, Math.max(0, maxEnd - 1));
    setTrimStartFrame(newIn);
    setSettings((s) => ({ ...s, start_frame: newIn }));
    showToast('info', 'Mark In Set', `Trim In set to frame ${newIn} (${(newIn / effectiveFps).toFixed(1)}s)`);
  };

  const handleSetTrimOut = () => {
    if (!videoMetadata) return;
    const newOut = Math.max(currentFrame, trimStartFrame + 1);
    setTrimEndFrame(newOut);
    setSettings((s) => ({ ...s, end_frame: newOut }));
    showToast('info', 'Mark Out Set', `Trim Out set to frame ${newOut} (${(newOut / effectiveFps).toFixed(1)}s)`);
  };

  const handleResetTrim = () => {
    if (!videoMetadata) return;
    setTrimStartFrame(0);
    setTrimEndFrame(null);
    setSettings((s) => ({ ...s, start_frame: 0, end_frame: undefined }));
    showToast('info', 'Trim Reset', 'Video will be enhanced in full original duration.');
  };

  // Pro Keyboard Shortcuts Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }
      if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
        e.preventDefault();
        setShowShortcutsModal((v) => !v);
      } else if (e.key === 'Escape') {
        setShowShortcutsModal(false);
        setShowAuthModal(false);
        setShowPricingModal(false);
        setShowAboutModal(false);
        setShowPrivacyModal(false);
        setShowTermsModal(false);
        setShowContactModal(false);
        setShowProfileModal(false);
      } else if (e.code === 'Space') {
        e.preventDefault();
        handlePlaybackToggle();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const step = e.shiftKey ? Math.round(effectiveFps) : 1;
        handleTimelineSeek(Math.max(0, currentFrame - step));
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? Math.round(effectiveFps) : 1;
        if (videoMetadata) {
          handleTimelineSeek(Math.min(videoMetadata.total_frames - 1, currentFrame + step));
        }
      } else if (e.key === '[') {
        e.preventDefault();
        handleSetTrimIn();
      } else if (e.key === ']') {
        e.preventDefault();
        handleSetTrimOut();
      } else if (e.key === 'r' || e.key === 'R') {
        if (trimStartFrame > 0 || trimEndFrame !== null) {
          e.preventDefault();
          handleResetTrim();
        }
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        handleToggleStageMute();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentFrame, isPlaying, effectiveFps, videoMetadata, trimStartFrame, trimEndFrame, isStageMuted]);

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
    if (activeEngineRef.current) {
      activeEngineRef.current.abort();
      activeEngineRef.current = null;
      setBrowserEngineProgress((p) => ({ ...p, status: 'idle', message: 'Cancelled' }));
    }
    if (!activeJob) return;
    await fetch(`/api/job/${activeJob.job_id}/cancel`, { method: 'POST' });
  };

  const getDownloadFileName = (customName?: string): string => {
    const rawName = customName || selectedFile?.name || videoMetadata?.filename || 'video.mp4';
    const lastDot = rawName.lastIndexOf('.');
    const baseName = lastDot > 0 ? rawName.slice(0, lastDot) : rawName;
    const rawExt = lastDot > 0 ? rawName.slice(lastDot + 1) : 'mp4';
    const targetExt = settings.export_container === 'mov' ? 'mov' : (settings.export_container === 'mp4' ? 'mp4' : rawExt);
    const prefix = baseName.startsWith('aive_') ? '' : 'aive_';
    return `${prefix}${baseName}.${targetExt}`;
  };

  const handleDownload = (targetJob?: JobManifest | React.MouseEvent) => {
    const jobToDownload = (targetJob && 'job_id' in targetJob) ? (targetJob as JobManifest) : activeJob;
    if (!jobToDownload) return;
    const doDownload = () => {
      const a = document.createElement('a');
      a.href = `/api/job/${jobToDownload.job_id}/download`;
      a.download = getDownloadFileName();
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    };
    const isLocalDev = typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (user || isLocalDev) {
      doDownload();
    } else {
      pendingDownloadRef.current = doDownload;
      setShowAuthModal(true);
    }
  };

  const handleDownloadBlob = (blobUrl: string) => {
    const doDownload = () => {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = getDownloadFileName();
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    };
    const isLocalDev = typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (user || isLocalDev) {
      doDownload();
    } else {
      pendingDownloadRef.current = doDownload;
      setShowAuthModal(true);
    }
  };

  handleDownloadRef.current = handleDownload;
  handleDownloadBlobRef.current = handleDownloadBlob;

  /** Called by AuthModal after the Google credential is successfully verified. */
  const handleAuthSuccess = async (credential: string) => {
    try {
      await signIn(credential);
    } catch (e) {
      console.error('Auth failed:', e);
    }
    setShowAuthModal(false);
    // Fire any pending download that triggered the modal
    if (pendingDownloadRef.current) {
      pendingDownloadRef.current();
      pendingDownloadRef.current = null;
    }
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
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleFilesUpload(Array.from(e.dataTransfer.files));
    }
  };

  // Batch Queue Handlers (Max 6 videos)
  const handleFilesUpload = async (files: File[]) => {
    if (!files || files.length === 0) return;

    // Filter valid video files
    const videoFiles = files.filter(
      (f) => f.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(f.name)
    );

    if (videoFiles.length === 0) {
      showToast('warning', 'Invalid Files', 'Please select valid video files (MP4, MOV, WebM, MKV).');
      return;
    }

    const currentCount = batchQueueRef.current.length;
    const availableSlots = MAX_BATCH_SIZE - currentCount;

    if (availableSlots <= 0) {
      showToast('warning', 'Batch Limit Reached', `Maximum ${MAX_BATCH_SIZE} videos can be in the queue at once.`);
      return;
    }

    let filesToAdd = videoFiles;
    if (filesToAdd.length > availableSlots) {
      filesToAdd = filesToAdd.slice(0, availableSlots);
      showToast('info', 'Batch Limit', `Added ${availableSlots} video${availableSlots > 1 ? 's' : ''}. Maximum queue size is ${MAX_BATCH_SIZE} videos.`);
    }

    const newItems: BatchQueueItem[] = await Promise.all(
      filesToAdd.map(async (file) => {
        let thumb: string | null = null;
        try {
          thumb = await sampleThumbnail(file);
        } catch (err) {
          console.warn('[Batch] Thumbnail generation skipped for', file.name, err);
        }
        return {
          id: `batch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          name: file.name,
          size: file.size,
          status: 'ready' as const,
          progress: {
            percentage: 0,
            fps: 0,
            current_frame: 0,
            total_frames: 0,
            message: 'Ready',
          },
          resultUrl: null,
          errorMessage: null,
          geminiDetectInfo: null,
          cleanedFrameUrl: null,
          thumbnailUrl: thumb || null,
          metadata: null,
          settings: { ...settings },
          maskGeometry: { ...maskGeometry },
        };
      })
    );

    const updatedQueue = [...batchQueueRef.current, ...newItems];
    setBatchQueue(updatedQueue);
    batchQueueRef.current = updatedQueue;

    // If no video was previously selected or active, activate the first one
    if (!selectedFile || !activeBatchId || currentCount === 0) {
      const first = newItems[0];
      setActiveBatchId(first.id);
      await handleFileUpload(first.file);
    }
  };

  const switchActiveBatchItem = async (id: string) => {
    if (id === activeBatchId) return;

    // Persist current active state
    if (activeBatchId) {
      setBatchQueue((prev) =>
        prev.map((it) =>
          it.id === activeBatchId
            ? {
                ...it,
                metadata: videoMetadata,
                maskGeometry,
                settings,
                geminiDetectInfo,
                cleanedFrameUrl,
                resultUrl: previewResultUrl,
                manifest: activeJob || undefined,
              }
            : it
        )
      );
    }

    const target = batchQueueRef.current.find((it) => it.id === id);
    if (!target) return;

    setActiveBatchId(id);
    setSelectedFile(target.file);

    if (target.metadata) {
      setVideoMetadata(target.metadata);
      setMaskGeometry(target.maskGeometry || { type: 'rect', dilation_px: 4, feather_px: 2, ghost_suppression: false, semi_transparent: false });
      setSettings(target.settings || settings);
      setGeminiDetectInfo(target.geminiDetectInfo || null);
      setPreviewResultUrl(target.resultUrl || null);
      setCleanedFrameUrl(target.cleanedFrameUrl || null);
      setActiveJob(target.manifest || null);
      setTrimStartFrame(target.settings?.start_frame || 0);
      setTrimEndFrame(target.settings?.end_frame ?? null);
      setCurrentFrame(Math.floor((target.metadata.total_frames || 100) * 0.35));
      setActiveView(target.resultUrl || target.manifest?.status === 'completed' ? 'preview' : 'editor');
    } else {
      await handleFileUpload(target.file);
    }
  };

  const handleRemoveBatchItem = (id: string) => {
    if (isProcessingBatch) {
      showToast('warning', 'Batch In Progress', 'Please cancel batch processing before removing videos.');
      return;
    }
    const remaining = batchQueueRef.current.filter((it) => it.id !== id);
    setBatchQueue(remaining);
    batchQueueRef.current = remaining;

    if (activeBatchId === id) {
      if (remaining.length > 0) {
        void switchActiveBatchItem(remaining[0].id);
      } else {
        handleGoHome();
      }
    }
  };

  const handleDownloadBatchItem = (item: BatchQueueItem) => {
    const rawName = item.name || 'video.mp4';
    const lastDot = rawName.lastIndexOf('.');
    const baseName = lastDot > 0 ? rawName.slice(0, lastDot) : rawName;
    const rawExt = lastDot > 0 ? rawName.slice(lastDot + 1) : 'mp4';
    const targetExt = (item.settings?.export_container || settings.export_container) === 'mov' ? 'mov' : 'mp4';
    const prefix = baseName.startsWith('aive_') ? '' : 'aive_';
    const fileName = `${prefix}${baseName}.${targetExt}`;

    const doDownload = () => {
      if (item.resultUrl) {
        const a = document.createElement('a');
        a.href = item.resultUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else if (item.manifest?.job_id) {
        const a = document.createElement('a');
        a.href = `/api/job/${item.manifest.job_id}/download`;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    };

    const isLocalDev = typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    if (user || isLocalDev) {
      doDownload();
    } else {
      pendingDownloadRef.current = doDownload;
      setShowAuthModal(true);
    }
  };

  const [isZippingBatch, setIsZippingBatch] = useState<boolean>(false);

  const handleDownloadAllCompleted = async () => {
    const completedItems = batchQueueRef.current.filter((i) => i.status === 'completed' && (i.resultUrl || i.manifest));
    if (completedItems.length === 0) {
      showToast('info', 'No Downloads', 'No completed videos found to download.');
      return;
    }

    const isLocalDev = typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

    if (!user && !isLocalDev) {
      pendingDownloadRef.current = () => void handleDownloadAllCompleted();
      setShowAuthModal(true);
      return;
    }

    if (completedItems.length === 1) {
      handleDownloadBatchItem(completedItems[0]);
      return;
    }

    try {
      setIsZippingBatch(true);
      showToast('info', 'Packaging ZIP', `Bundling ${completedItems.length} videos into a single zip archive…`);

      const JSZipModule = await import('jszip');
      const JSZip = (JSZipModule as any).default || JSZipModule;
      const zip = new JSZip();

      for (const item of completedItems) {
        const rawName = item.name || 'video.mp4';
        const lastDot = rawName.lastIndexOf('.');
        const baseName = lastDot > 0 ? rawName.slice(0, lastDot) : rawName;
        const targetExt = (item.settings?.export_container || settings.export_container) === 'mov' ? 'mov' : 'mp4';
        const prefix = baseName.startsWith('aive_') ? '' : 'aive_';
        const fileName = `${prefix}${baseName}.${targetExt}`;

        let blob: Blob | null = null;
        if (item.resultUrl) {
          const res = await fetch(item.resultUrl);
          blob = await res.blob();
        } else if (item.manifest?.job_id) {
          const res = await fetch(`/api/job/${item.manifest.job_id}/download`);
          blob = await res.blob();
        }

        if (blob) {
          zip.file(fileName, blob);
        }
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const dateStr = new Date().toISOString().slice(0, 10);
      const zipFileName = `aive_batch_${completedItems.length}_videos_${dateStr}.zip`;

      const downloadUrl = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.download = zipFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 10000);

      showToast('success', 'ZIP Downloaded', `Successfully saved ${zipFileName}!`);
    } catch (err: any) {
      console.warn('[Batch] ZIP packaging failed, falling back to sequential download:', err);
      showToast('warning', 'ZIP Fallback', 'Falling back to individual video downloads…');
      completedItems.forEach((item, index) => {
        setTimeout(() => {
          handleDownloadBatchItem(item);
        }, index * 350);
      });
    } finally {
      setIsZippingBatch(false);
    }
  };

  const handleCancelBatch = () => {
    cancelBatchRef.current = true;
    setIsProcessingBatch(false);
    isProcessingBatchRef.current = false;
    if (activeEngineRef.current) {
      activeEngineRef.current.abort();
      activeEngineRef.current = null;
    }
    setBrowserEngineProgress((p) => ({ ...p, status: 'idle', message: 'Batch processing stopped' }));
    if (activeJob) {
      void handleCancelJob();
    }
    showToast('info', 'Batch Stopped', 'Sequential processing was stopped.');
  };

  const handleProcessAllBatch = async () => {
    if (isProcessingBatch) return;

    const queueSnapshot = [...batchQueueRef.current];
    const pendingItems = queueSnapshot.filter((it) => it.status !== 'completed');

    if (pendingItems.length === 0) {
      showToast('info', 'All Videos Done', 'All videos in the queue have already been processed.');
      return;
    }

    if (user && !user.is_subscribed && (user.free_generations_left ?? 10) < pendingItems.length) {
      setShowPricingModal(true);
      setErrorMessage(
        `You need ${pendingItems.length} credits to process this batch, but only have ${user.free_generations_left ?? 0} left today (resets at 5:00 AM IST). Upgrade to Pro Unlimited for ₹29/mo.`
      );
      return;
    }

    setIsProcessingBatch(true);
    isProcessingBatchRef.current = true;
    cancelBatchRef.current = false;
    const batchMasterSettings = { ...settings };
    setBrowserEngineProgress({
      current_frame: 0,
      total_frames: 0,
      percentage: 0,
      fps: 0,
      status: 'idle',
      message: '',
    });

    for (let i = 0; i < pendingItems.length; i++) {
      if (cancelBatchRef.current) {
        console.log('[Batch] Processing cancelled by user.');
        break;
      }

      const item = pendingItems[i];
      console.log(`[Batch] Step ${i + 1}/${pendingItems.length}: Processing "${item.name}"`);

      // Update item status in batch queue
      setBatchQueue((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                status: 'processing',
                progress: {
                  percentage: 0,
                  fps: 0,
                  current_frame: 0,
                  total_frames: 0,
                  message: 'Starting…',
                },
                errorMessage: null,
              }
            : it
        )
      );

      // Focus active item
      setActiveBatchId(item.id);
      setSelectedFile(item.file);

      try {
        let meta = item.metadata;
        let geom = item.maskGeometry;
        let itemSettings: ProcessingSettings = {
          ...batchMasterSettings,
          ...(item.settings || {}),
          // Master settings configured in UI take priority across all batch items
          enhancement_mode: batchMasterSettings.enhancement_mode,
          performance_mode: batchMasterSettings.performance_mode,
          export_resolution: batchMasterSettings.export_resolution,
          dynamic_range_mode: batchMasterSettings.dynamic_range_mode,
          hdr_style: batchMasterSettings.hdr_style,
          hdr_peak: batchMasterSettings.hdr_peak,
          export_codec: batchMasterSettings.export_codec,
          export_quality_preset: batchMasterSettings.export_quality_preset,
          processing_engine: batchMasterSettings.processing_engine,
          playback_target: batchMasterSettings.playback_target,
          lut_preset: batchMasterSettings.lut_preset,
          allow_hdr_sdr_processing: batchMasterSettings.allow_hdr_sdr_processing,
          grain_preservation: batchMasterSettings.grain_preservation,
        };

        // 1. Probe metadata if missing
        if (!meta) {
          let probed;
          try {
            probed = await probeBrowserVideoMetadata(item.file);
          } catch {
            const objectUrl = URL.createObjectURL(item.file);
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
              fps: 30,
              fps_source: 'unknown' as const,
              total_frames: 30,
              audio_codec: null,
              audio_stream_count: 0,
              pixel_format: 'unknown',
              size_bytes: item.file.size,
            };
          }

          const w = probed.width;
          const h = probed.height;
          const dur = probed.duration;
          const totalF = probed.total_frames > 0 ? probed.total_frames : Math.max(1, Math.round(dur * (probed.fps || 30)));
          meta = {
            video_id: `batch_${Date.now()}_${i}`,
            filename: item.file.name,
            file_path: item.file.name,
            codec: probed.codec,
            width: w,
            height: h,
            fps: probed.fps > 0 ? probed.fps : 30,
            duration: dur,
            total_frames: totalF,
            is_vfr: Boolean(probed.is_vfr),
            audio_streams: probed.audio_codec ? [{ index: 1, codec_name: probed.audio_codec }] : [],
            rotation: 0,
            pixel_format: probed.pixel_format,
            size_bytes: item.file.size,
            aspect_ratio: `${w}:${h}`,
          };
          try {
            const browserHdr = await probeBrowserHDRPipeline(item.file, meta.fps);
            meta.browser_hdr_status = browserHdr;
          } catch {}
          try {
            const quality = await analyzeBrowserVideoQuality(item.file, meta);
            meta.quality_analysis = quality;
            meta.enhancement_plan = buildBrowserEnhancementPlan(meta, quality, itemSettings);
          } catch {}
        }
        setVideoMetadata(meta);

        // 2. Client-side auto-detect if missing
        if (!geom || !geom.rect || geom.rect.width === 0) {
          const frames = await sampleFramesAtFractions(item.file, [0.05, 0.12, 0.20, 0.32, 0.50, 0.75]);
          const sampleResults = frames.map((f) => detectGeminiWatermarkClientSide(f, 0.20));
          const bestDet = stabilizeGeminiDetections(sampleResults);
          const isPortrait = meta.height > meta.width;
          const defaultGain = isPortrait ? 0.95 : 1.0;

          if (bestDet && bestDet.detected && bestDet.x !== undefined && bestDet.y !== undefined && bestDet.width && bestDet.height) {
            geom = {
              type: 'rect',
              rect: { x: bestDet.x, y: bestDet.y, width: bestDet.width, height: bestDet.height },
              dilation_px: 5,
              feather_px: 3,
              ghost_suppression: false,
              semi_transparent: false,
            };
            itemSettings = {
              ...itemSettings,
              ai_provider: 'reverse_alpha',
              is_gemini_watermark: true,
              reverse_alpha_gain: bestDet.alpha_gain ?? defaultGain,
              reverse_alpha_profile: bestDet.profile && bestDet.profile !== 'auto'
                ? bestDet.profile
                : (bestDet.width <= 40 ? '36' : bestDet.width <= 60 ? '48' : '96-20260520'),
            };
          } else {
            const w = meta.width;
            const h = meta.height;
            const candidates = resolveVideoCandidates(w, h);
            const defCand = candidates[0];
            let defaultRect = defCand
              ? { x: defCand.x, y: defCand.y, width: defCand.width, height: defCand.height }
              : { x: Math.max(0, w - 192), y: Math.max(0, h - 192), width: 96, height: 96 };
            geom = {
              type: 'rect',
              rect: defaultRect,
              dilation_px: 4,
              feather_px: 2,
              ghost_suppression: false,
              semi_transparent: false,
            };
            // When Smart Clean is active, always use fast reverse alpha at standard position
            if (removalMode === 'auto_gemini' || itemSettings.is_gemini_watermark) {
              itemSettings = {
                ...itemSettings,
                ai_provider: 'reverse_alpha',
                is_gemini_watermark: true,
                reverse_alpha_gain: defaultGain,
                reverse_alpha_profile: 'auto',
              };
            }
          }
        }
        setMaskGeometry(geom);
        // Do not call setSettings(itemSettings) to avoid overwriting user settings in the UI during batch processing

        const engineChoice = resolveProcessingEngine(itemSettings.processing_engine || 'auto', webgpuCapabilities);
        const isBrowserMode = engineChoice.engine === 'browser_webgpu';
        let itemProcessedLocally = false;

        if (isBrowserMode) {
          if (videoElementRef.current) {
            try {
              videoElementRef.current.pause();
              videoElementRef.current.removeAttribute('src');
              videoElementRef.current.load();
            } catch {}
          }
          await new Promise((r) => setTimeout(r, 120));

          const browserPlan = buildBrowserEnhancementPlan(meta, meta.quality_analysis, itemSettings);
          const browserEnhancement = {
            enabled: itemSettings.enhancement_mode === 'tv_enhanced',
            deblock_strength: browserPlan.deblock_strength || 0,
            denoise_strength: browserPlan.denoise_strength || 0,
            deband_strength: browserPlan.deband_strength || 0,
            sharpen_strength: browserPlan.sharpen_strength || 0,
            grain_protection: itemSettings.grain_preservation !== false,
          };
          const browserQualityMode = itemSettings.performance_mode === 'fast'
            ? 'FAST'
            : itemSettings.performance_mode === 'best_quality'
              ? 'HIGH_QUALITY'
              : 'BALANCED';
          const browserSettings: ProcessingSettings = {
            ...itemSettings,
            quality_mode: browserQualityMode,
            ai_provider: itemSettings.ai_provider || 'reverse_alpha',
            browser_enhancement: browserEnhancement,
            browser_hdr_status: meta.browser_hdr_status,
          };

          try {
            const engine = new BrowserWebGPUEngine();
            activeEngineRef.current = engine;
            const cleanBlobUrl = await engine.processVideoFile(
              item.file,
              geom,
              browserSettings,
              (prog) => {
                // Batch mode tracks progress per queue item in the batch queue card,
                // not via the single-video modal overlay.
                setBatchQueue((prev) =>
                  prev.map((it) =>
                    it.id === item.id
                      ? {
                          ...it,
                          progress: {
                            percentage: prog.percentage,
                            fps: prog.fps,
                            current_frame: prog.current_frame,
                            total_frames: prog.total_frames,
                            message: prog.message,
                          },
                        }
                      : it
                  )
                );
              }
            );

            if (cancelBatchRef.current) break;

            setPreviewResultUrl(cleanBlobUrl);
            autoDownloadedBlobsRef.current.add(cleanBlobUrl);
            setBatchQueue((prev) =>
              prev.map((it) =>
                it.id === item.id
                  ? {
                      ...it,
                      status: 'completed',
                      progress: {
                        percentage: 100,
                        fps: 0,
                        current_frame: 0,
                        total_frames: 0,
                        message: 'Complete',
                      },
                      resultUrl: cleanBlobUrl,
                      metadata: meta,
                      maskGeometry: geom,
                      settings: browserSettings,
                    }
                  : it
              )
            );

            if (user?.sub) {
              void recordGeneration(item.file.name, 'browser_webgpu', itemSettings.export_resolution || 'original');
            }
            itemProcessedLocally = true;
          } catch (browserErr: any) {
            console.warn(`[Batch] Browser Local engine failed on "${item.name}":`, browserErr);
            if (cancelBatchRef.current) break;
            // Clear browser local progress overlay so it doesn't block the screen
            setBrowserEngineProgress((p) => ({ ...p, status: 'idle' }));
            setBatchQueue((prev) =>
              prev.map((it) =>
                it.id === item.id
                  ? {
                      ...it,
                      progress: {
                        ...it.progress,
                        message: 'Browser engine fallback; processing via Native Reference...',
                      },
                    }
                  : it
              )
            );
          }
        }

        if (!itemProcessedLocally && !cancelBatchRef.current) {
          // Server pipeline
          const formData = new FormData();
          formData.append('file', item.file);
          const uploadRes = await fetch('/api/video/upload', { method: 'POST', body: formData });
          if (!uploadRes.ok) throw new Error('Failed to upload video to server');
          const srvMeta: VideoMetadata = await uploadRes.json();
          meta = srvMeta;
          setVideoMetadata(srvMeta);

          const jobRes = await fetch('/api/job/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              video_id: srvMeta.video_id,
              mask_geometry: geom,
              settings: itemSettings,
            }),
          });
          if (!jobRes.ok) throw new Error('Failed to start server job');
          const manifest: JobManifest = await jobRes.json();
          setActiveJob(manifest);

          let isDone = false;
          while (!isDone && !cancelBatchRef.current) {
            await new Promise((r) => setTimeout(r, 800));
            const pollRes = await fetch(`/api/job/status/${manifest.job_id}`);
            if (pollRes.ok) {
              const updated: JobManifest = await pollRes.json();
              setActiveJob(updated);
              setBatchQueue((prev) =>
                prev.map((it) =>
                  it.id === item.id
                    ? {
                        ...it,
                        progress: {
                          percentage: updated.progress?.percentage ?? it.progress.percentage,
                          fps: (updated.progress as any)?.fps ?? it.progress.fps,
                          current_frame: updated.progress?.current_frame ?? it.progress.current_frame,
                          total_frames: updated.progress?.total_frames ?? it.progress.total_frames,
                          message: updated.progress?.message ?? it.progress.message,
                        },
                      }
                    : it
                )
              );
              if (updated.status === 'completed') {
                isDone = true;
                autoDownloadedJobIdsRef.current.add(manifest.job_id);
                setBatchQueue((prev) =>
                  prev.map((it) =>
                    it.id === item.id
                      ? {
                          ...it,
                          status: 'completed',
                          progress: {
                            percentage: 100,
                            fps: 0,
                            current_frame: 0,
                            total_frames: 0,
                            message: 'Complete',
                          },
                          manifest: updated,
                          metadata: srvMeta,
                          maskGeometry: geom,
                          settings: itemSettings,
                        }
                      : it
                  )
                );
              } else if (updated.status === 'failed' || updated.status === 'cancelled') {
                throw new Error(updated.error || 'Server job failed');
              }
            }
          }
        }

        // Inter-video hardware cooldown: 400ms flush
        await new Promise((r) => setTimeout(r, 400));
      } catch (err: any) {
        console.error(`[Batch] Error on "${item.name}":`, err);
        setBatchQueue((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? { ...it, status: 'failed', errorMessage: err.message || 'Processing failed' }
              : it
          )
        );
        activeEngineRef.current = null;
      }
    }

    activeEngineRef.current = null;
    setIsProcessingBatch(false);
    isProcessingBatchRef.current = false;
    setBrowserEngineProgress((p) => ({ ...p, status: 'idle' }));
    setActiveJob(null);
    setIsStartingJob(false);
    if (!cancelBatchRef.current) {
      fireCompletionConfetti('batch');
      showToast('success', 'Batch Processing Done', 'Finished sequential processing of batch queue.');
      setActiveView('preview');
      if (autoDownloadRef.current) {
        void handleDownloadAllCompleted();
      }
    }
  };

  const isJobProcessing = isStartingJob || (activeJob !== null && !['completed', 'failed', 'cancelled'].includes(activeJob.status));
  const isJobCompleted = activeJob !== null && activeJob.status === 'completed';

  const isBrowserWebGPUMode = resolveProcessingEngine(
    settings.processing_engine || 'auto',
    webgpuCapabilities
  ).engine === 'browser_webgpu';

  const handlePlaybackToggle = async () => {
    if (isBrowserWebGPUMode && videoElementRef.current) {
      const video = videoElementRef.current;
      if (video.paused || video.ended) {
        const desiredTime = Math.min(
          videoMetadata?.duration || 0,
          currentFrame / Math.max(effectiveFps, 1)
        );
        if (Number.isFinite(desiredTime) && Math.abs(video.currentTime - desiredTime) > 0.15) {
          video.currentTime = desiredTime;
        }
        try {
          await video.play();
          setIsPlaying(true);
          setActiveView('preview');
        } catch (err: any) {
          setErrorMessage(err?.message || 'Browser blocked video playback.');
        }
      } else {
        video.pause();
        setIsPlaying(false);
      }
      return;
    }
    setIsPlaying(v => !v);
  };

  const handleToggleStageMute = () => {
    const nextMuted = !isStageMuted;
    setIsStageMuted(nextMuted);
    if (videoElementRef.current) {
      videoElementRef.current.muted = nextMuted;
    }
  };

  const handleStageVolumeChange = (newVol: number) => {
    setStageVolume(newVol);
    const nextMuted = newVol === 0;
    setIsStageMuted(nextMuted);
    if (videoElementRef.current) {
      videoElementRef.current.volume = newVol;
      videoElementRef.current.muted = nextMuted;
    }
  };

  const handleTimelineSeek = (frame: number) => {
    setCurrentFrame(frame);
    if (isBrowserWebGPUMode && videoElementRef.current) {
      const time = frame / Math.max(effectiveFps, 1);
      videoElementRef.current.currentTime = Math.min(
        Math.max(time, 0),
        Math.max(0, (videoMetadata?.duration || 0) - 0.01)
      );
    }
  };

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

  const browserLocalReady = Boolean(
    browserReleasePolicy.release1_supported &&
    webgpuCapabilities?.has_webgpu &&
    webgpuCapabilities?.has_webcodecs_decoder &&
    webgpuCapabilities?.has_webcodecs_encoder &&
    webgpuCapabilities?.has_h264_encoder !== false
  );

  const copyCurrentLinkForChrome = async () => {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = url;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    setChromeLinkCopied(true);
    window.setTimeout(() => setChromeLinkCopied(false), 2500);
  };

  const tryOpenInChrome = () => {
    setChromeLaunchAttempted(true);
    setChromeLaunchFailed(false);
    const timer = window.setTimeout(() => {
      if (!document.hidden) setChromeLaunchFailed(true);
    }, 1800);
    const onVisibility = () => {
      if (document.hidden) {
        window.clearTimeout(timer);
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Stable Google Chrome registers the google-chrome:// direct-launch scheme.
    // Safari can hand this external protocol to Chrome when it is installed.
    window.location.href = chromeDirectLaunchUrl(window.location.href);
  };

  const downloadChrome = () => {
    window.open(CHROME_DOWNLOAD_URL, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="luma-app flex flex-col w-full text-slate-100 font-sans">
      {showBrowserSupportModal && !browserReleasePolicy.release1_supported && (
        <div className="fixed inset-0 z-[120] bg-[#03050a]/90 backdrop-blur-xl flex items-center justify-center p-5">
          <div className="w-full max-w-lg rounded-3xl border border-blue-500/25 bg-[#0d121d] shadow-2xl shadow-blue-950/60 overflow-hidden">
            <div className="h-1 bg-gradient-to-r from-blue-600 via-cyan-400 to-indigo-500" />
            <div className="p-7 space-y-5">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 shrink-0 rounded-2xl bg-blue-500/10 border border-blue-500/25 flex items-center justify-center">
                  <Monitor size={23} className="text-blue-300" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-xl font-bold text-white">Google Chrome required</h2>
                    <span className="text-[10px] font-bold tracking-wide uppercase px-2 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-300">
                      Release 1
                    </span>
                  </div>
                  <p className="text-sm text-slate-400 mt-2 leading-relaxed">
                    You are using <strong className="text-slate-200">{browserReleasePolicy.displayName}</strong>. This release is verified for Google Chrome only so the WebGPU, WebCodecs, local x265/WASM, HDR and optical-flow pipeline behaves consistently.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px]">
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-2.5 text-center">
                  <div className="font-bold text-emerald-300">Release 1</div>
                  <div className="text-slate-400 mt-0.5">Chrome ✓</div>
                </div>
                <div className="rounded-xl border border-slate-700 bg-slate-900/50 p-2.5 text-center">
                  <div className="font-bold text-slate-300">Release 2</div>
                  <div className="text-slate-500 mt-0.5">Edge</div>
                </div>
                <div className="rounded-xl border border-slate-700 bg-slate-900/50 p-2.5 text-center">
                  <div className="font-bold text-slate-300">Release 3</div>
                  <div className="text-slate-500 mt-0.5">Safari</div>
                </div>
              </div>

              {browserReleasePolicy.family === 'safari' && (
                <div className="rounded-xl bg-cyan-500/5 border border-cyan-500/20 px-4 py-3 text-xs text-slate-300 leading-relaxed">
                  If Chrome is already installed, <strong className="text-white">Open in Chrome</strong> will try to hand this exact page to it. Websites cannot reliably query which desktop apps are installed, so if Chrome does not open, use the download button below.
                </div>
              )}

              {chromeLaunchAttempted && !chromeLaunchFailed && browserReleasePolicy.family === 'safari' && (
                <div className="text-xs text-blue-300 flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin" /> Trying to open Google Chrome…
                </div>
              )}
              {chromeLaunchFailed && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/25 px-4 py-3 text-xs text-amber-200 leading-relaxed">
                  Chrome did not open. It may not be installed, or the browser blocked the external-app handoff. Download Chrome, install it, then reopen this page.
                </div>
              )}

              <div className="space-y-2.5">
                {browserReleasePolicy.family === 'safari' && (
                  <button
                    type="button"
                    onClick={tryOpenInChrome}
                    className="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold flex items-center justify-center gap-2 transition-all shadow-lg shadow-blue-600/20"
                  >
                    <ExternalLink size={16} /> Open this page in Chrome
                  </button>
                )}
                <button
                  type="button"
                  onClick={downloadChrome}
                  className="w-full h-11 rounded-xl bg-white hover:bg-slate-100 text-slate-950 text-sm font-bold flex items-center justify-center gap-2 transition-all"
                >
                  <Download size={16} /> Download Google Chrome
                </button>
                <button
                  type="button"
                  onClick={copyCurrentLinkForChrome}
                  className="w-full h-10 rounded-xl border border-slate-700 hover:border-slate-600 bg-slate-900/60 text-slate-300 text-xs font-semibold flex items-center justify-center gap-2 transition-all"
                >
                  <Copy size={14} /> {chromeLinkCopied ? 'Link copied — paste it in Chrome' : 'Copy page link for Chrome'}
                </button>
              </div>

              <p className="text-[10px] text-center text-slate-600 leading-relaxed">
                Browser Local processing stays on your device. The Chrome download button opens Google’s official Chrome page.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Top Header */}
      <header className="luma-header flex items-center justify-between shrink-0 z-30">
        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
          <button
            type="button"
            onClick={handleGoHome}
            className="flex items-center gap-2.5 shrink-0 bg-transparent border-0 p-0 m-0 cursor-pointer hover:opacity-85 transition-opacity text-left focus:outline-none"
            title="Return to home screen"
            aria-label="AIVE — Return to Home"
          >
            <img
              key={resolvedTheme}
              src={brandLogoSrc}
              alt="AIVE — AI Video Enhancer"
              className="h-7 sm:h-8 w-auto object-contain shrink-0"
            />
          </button>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5">
          {/* Visible Engine Select */}
          <select
            value={settings.processing_engine || 'browser_webgpu'}
            onChange={(e) => {
              const nextEngine = e.target.value as 'browser_webgpu' | 'server';
              if (nextEngine === 'browser_webgpu' && !browserReleasePolicy.release1_supported) {
                setShowBrowserSupportModal(true);
                return;
              }
              if (nextEngine === 'browser_webgpu' && webgpuCapabilities && !browserLocalReady) {
                showToast(
                  'warning',
                  'Browser Local unavailable',
                  webgpuCapabilities.reason || 'Google Chrome is missing one or more required local-processing capabilities.'
                );
                return;
              }
              setSettings(s => ({
                ...s,
                processing_engine: nextEngine,
                export_codec: nextEngine === 'browser_webgpu' ? 'auto' : s.export_codec,
                export_quality_preset: nextEngine === 'browser_webgpu' ? 'high' : s.export_quality_preset,
              }));
              setIsPlaying(false);
              setActiveView('preview');
              if (nextEngine === 'browser_webgpu') setRemovalMode('auto_gemini');
              setBrowserEngineProgress({
                current_frame: 0,
                total_frames: 0,
                percentage: 0,
                fps: 0,
                status: 'idle',
                message: 'Idle',
              });
              setActiveJob(null);
              setPreviewResultUrl(null);
              setCleanedFrameUrl(null);
              setGradedCleanedFrameUrl(null);
              setGeminiDetectInfo(null);
              if (selectedFile) void handleFileUpload(selectedFile, nextEngine);
            }}
            className="luma-engine-select bg-[#0d121d] text-xs font-semibold text-slate-200 border border-slate-700/80 rounded-lg px-2.5 py-1 focus:outline-none focus:border-blue-500 shadow-sm cursor-pointer"
            aria-label="Processing Engine"
          >
            <option value="browser_webgpu">Browser Local — Chrome</option>
            <option value="server">Native Reference</option>
          </select>

          {/* Quota / Subscription Indicator */}
          {user?.is_subscribed ? (
            <button
              type="button"
              onClick={() => setShowProfileModal(true)}
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-bold hover:bg-emerald-500/20 transition-all cursor-pointer"
              title="Pro Unlimited Active"
            >
              <span>👑 Pro Unlimited</span>
            </button>
          ) : (
            <div
              className="hidden md:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/10 text-[11px] luma-stage-quota"
              title={
                user
                  ? `${user.free_generations_left ?? 10} of 10 free daily enhancements left (Resets every 5:00 AM IST)`
                  : '10 Free video enhancements per day (Resets every 5:00 AM IST)'
              }
            >
              <span className="font-semibold text-slate-300 flex items-center gap-1">
                ✨ Free Account
              </span>
              <span className="text-white/20">|</span>
              <span className={`font-mono font-bold ${(user?.free_generations_left ?? 10) <= 2 ? 'text-amber-400' : 'text-sky-400'}`}>
                {`${user?.free_generations_left ?? 10}/10 Free Today`}
              </span>

              <button
                type="button"
                onClick={() => setShowPricingModal(true)}
                className="ml-1 py-0.5 px-2 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 hover:text-emerald-200 text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                title="Upgrade to Pro Unlimited for ₹29/month"
              >
                <Zap size={10} />
                <span>Upgrade to Unlimited (₹29/mo)</span>
              </button>
            </div>
          )}

          {/* Theme Control */}
          <div className="hidden sm:block">
            <ThemeControl />
          </div>

          {/* Shortcuts Quick Button */}
          <button
            type="button"
            onClick={() => setShowShortcutsModal(true)}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 transition-colors cursor-pointer"
            title="Keyboard Shortcuts (Press ?)"
          >
            <Command size={12} className="text-cyan-400" />
            <span className="hidden md:inline">Shortcuts</span>
            <kbd className="text-[10px] font-mono px-1 bg-white/10 rounded text-slate-400">?</kbd>
          </button>

          {/* User Auth & Profile Area */}
          {!user ? (
            <button
              onClick={() => setShowAuthModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-600/20 transition-all cursor-pointer"
            >
              <LogIn size={13} />
              <span>Sign In / Sign Up</span>
            </button>
          ) : (
            <div className="relative group">
              <button
                type="button"
                onClick={() => setShowProfileModal(true)}
                className="luma-header-user-btn flex items-center gap-2 px-2.5 py-1.5 rounded-lg border transition-all cursor-pointer"
                aria-label="User Account"
              >
                {user.picture ? (
                  <img
                    src={user.picture}
                    alt={user.name}
                    referrerPolicy="no-referrer"
                    className="w-5 h-5 rounded-full border border-white/20 object-cover"
                  />
                ) : (
                  <div className="w-5 h-5 rounded-full bg-gradient-to-br from-blue-600 to-teal-600 flex items-center justify-center text-white text-[10px] font-bold">
                    {user.name ? user.name.charAt(0).toUpperCase() : 'U'}
                  </div>
                )}
                <span className="luma-header-user-name text-xs font-semibold max-w-[100px] truncate">{user.name || 'Account'}</span>
              </button>

              {/* User Profile Quick Dropdown */}
              <div className="luma-user-dropdown hidden group-hover:flex flex-col absolute right-0 top-full mt-1.5 w-60 aive-dropdown-spring rounded-xl p-3 z-50">
                <div className="luma-user-dropdown-header pb-2.5 mb-2 border-b space-y-0.5">
                  <div className="luma-user-dropdown-title text-xs font-bold truncate">{user.name}</div>
                  <div className="text-[11px] luma-user-dropdown-subtext truncate font-mono">{user.email || 'Google Account'}</div>
                  <div className="pt-1 flex items-center justify-between text-[10px]">
                    <span className="text-emerald-500 font-semibold flex items-center gap-1">
                      <ShieldCheck size={11} /> Verified
                    </span>
                    <span
                      className="font-mono luma-user-dropdown-quota"
                      title="10 Free Enhancements per day (Resets every 5:00 AM IST)"
                    >
                      {user.is_subscribed ? '👑 Pro' : `✨ ${user.free_generations_left ?? 10}/10 Daily Free`}
                    </span>
                  </div>
                </div>

                <div className="space-y-1 mb-2">
                  <button
                    onClick={() => setShowProfileModal(true)}
                    className="luma-user-dropdown-item w-full text-left px-2 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer flex items-center gap-2"
                  >
                    <User size={13} className="text-sky-500" />
                    <span>User Dashboard &amp; Quota</span>
                  </button>
                  <button
                    onClick={() => setShowPricingModal(true)}
                    className="luma-user-dropdown-item w-full text-left px-2 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer flex items-center gap-2"
                  >
                    <Sparkles size={13} className="text-emerald-500" />
                    <span>{user.is_subscribed ? 'Manage Subscription' : 'Upgrade to Pro (₹29/mo)'}</span>
                  </button>
                </div>

                <button
                  onClick={() => setShowSignOutModal(true)}
                  className="luma-user-dropdown-signout w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer pt-2 border-t"
                >
                  <LogOut size={13} />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          )}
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
        className="luma-main flex-1 flex overflow-hidden relative"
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
          <HiTechLanding
            uploadProgress={uploadProgress}
            onFilesUpload={handleFilesUpload}
            onCancelUpload={handleCancelUpload}
            brandLogoSrc={brandLogoSrc}
            resolvedTheme={resolvedTheme}
            formatBytes={formatBytes}
          />
        ) : (
          /* =================================================================== */
          /* 2. ACTIVE WORKSPACE                                                 */
          /* =================================================================== */
          <div className="luma-workspace flex-1 flex flex-col items-center justify-center p-5 max-w-[1500px] mx-auto w-full overflow-y-auto">
            {batchQueue.length > 1 && (
              <div className="w-full mb-3 shrink-0">
                <BatchQueueTray
                  items={batchQueue}
                  activeId={activeBatchId}
                  onSelect={switchActiveBatchItem}
                  onRemove={handleRemoveBatchItem}
                  onAddFiles={handleFilesUpload}
                  onProcessAll={handleProcessAllBatch}
                  onCancelBatch={handleCancelBatch}
                  isProcessingBatch={isProcessingBatch}
                  onDownloadItem={handleDownloadBatchItem}
                  onDownloadAll={handleDownloadAllCompleted}
                  isZipping={isZippingBatch}
                  maxItems={MAX_BATCH_SIZE}
                />
              </div>
            )}
            <div className="luma-studio-card w-full rounded-2xl p-5 shadow-2xl gap-4">
                {/* 1. TECHNICAL DETAILS COLUMN (LEFT) */}
                <aside className="luma-details-column" aria-label="Technical details">
                  <div className="luma-panel-header flex items-center justify-between pb-1.5 border-b border-white/5 shrink-0">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                      <SlidersHorizontal size={13} className="text-cyan-400" />
                      <span>Technical Details</span>
                    </div>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/20 text-cyan-300 font-semibold">
                      {isBrowserWebGPUMode ? 'WebGPU' : 'Native'}
                    </span>
                  </div>

                  <div className="luma-inspector-compact luma-inspector-advanced overflow-y-auto flex-1 flex flex-col gap-2">
                    <section className="luma-mini-metrics">
                      <div><span>Input codec</span><strong>{videoMetadata.codec.toUpperCase()}</strong></div>
                      <div><span>Bit depth</span><strong>{videoMetadata.hdr_status?.bit_depth || videoMetadata.color?.bit_depth || 8}-bit</strong></div>
                      <div><span>Transfer</span><strong>{videoMetadata.hdr_status?.transfer || videoMetadata.color?.color_transfer || 'BT.709'}</strong></div>
                      <div><span>Primaries</span><strong>{videoMetadata.hdr_status?.primaries || videoMetadata.color?.color_primaries || 'BT.709'}</strong></div>
                    </section>

                    <section className="luma-control-group">
                      <div className="luma-control-label">Codec preference</div>
                      <div className="luma-segmented">
                        <button
                          type="button"
                          className={(settings.export_codec || 'auto') === 'auto' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, export_codec: 'auto' })}
                        >
                          Automatic
                        </button>
                        <button
                          type="button"
                          className={settings.export_codec === 'hevc' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, export_codec: 'hevc' })}
                        >
                          HEVC
                        </button>
                        {!isBrowserWebGPUMode && (
                          <button
                            type="button"
                            className={settings.export_codec === 'prores' ? 'is-active' : ''}
                            onClick={() => setSettings({ ...settings, export_codec: 'prores' })}
                          >
                            ProRes
                          </button>
                        )}
                      </div>
                    </section>

                    <section className="luma-control-group">
                      <div className="luma-control-label">Quality preset</div>
                      <div className="luma-segmented">
                        {(['standard', 'high', 'max'] as const).map((quality) => (
                          <button
                            type="button"
                            key={quality}
                            className={(settings.export_quality_preset || 'high') === quality ? 'is-active' : ''}
                            onClick={() => setSettings({ ...settings, export_quality_preset: quality })}
                          >
                            {quality === 'standard' ? 'Standard' : quality === 'high' ? 'High' : 'Max'}
                          </button>
                        ))}
                      </div>
                    </section>

                    {settings.dynamic_range_mode === 'convert_hdr10' && (
                      <section className="luma-control-group">
                        <div className="luma-control-label">HDR peak</div>
                        <div className="luma-segmented">
                          {[600, 1000, 1400].map((nits) => (
                            <button
                              type="button"
                              key={nits}
                              className={(settings.hdr_peak || 1000) === nits ? 'is-active' : ''}
                              onClick={() => setSettings({ ...settings, hdr_peak: nits })}
                            >
                              {nits} nits
                            </button>
                          ))}
                        </div>
                      </section>
                    )}

                    <section className="luma-pipeline-map">
                      <div className="luma-control-label">Resolved pipeline</div>
                      <div className="luma-pipeline-steps">
                        <span>Clean</span><ChevronRight size={12} />
                        <span>{settings.enhancement_mode === 'preserve' ? 'Preserve' : 'Enhance'}</span><ChevronRight size={12} />
                        <span>{getTargetResolutionDisplay()}</span><ChevronRight size={12} />
                        <span>{settings.dynamic_range_mode === 'convert_hdr10' ? 'HDR10' : settings.dynamic_range_mode === 'enhanced_sdr' ? '10-bit' : 'SDR'}</span>
                      </div>
                    </section>

                    {/* Advertisement Space in Remaining Left Bar Space */}
                    <div className="mt-auto pt-2 flex-1 flex flex-col min-h-[90px]">
                      <AdSlot placement="sidebar" />
                    </div>
                  </div>
                </aside>

                {/* 2. SOURCE MEDIA ANALYSIS CARD (CENTER TOP) */}
                <div className="luma-source-card px-3 py-1 bg-[#080c14] border border-slate-800 rounded-xl flex items-center justify-between gap-2.5 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-1.5 rounded-lg bg-blue-500/10 text-blue-400 shrink-0">
                      <FileVideo size={15} />
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="font-bold text-white truncate max-w-[200px] sm:max-w-xs text-xs">
                        {videoMetadata.filename}
                      </h3>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-400 border border-blue-500/25 shrink-0 font-semibold">
                        {videoMetadata.aspect_ratio || '16:9'}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400 truncate hidden sm:inline">
                        {videoMetadata.media_analysis?.summary_label || `${videoMetadata.width}×${videoMetadata.height} • ${videoMetadata.fps} FPS • ${videoMetadata.codec.toUpperCase()}`}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {videoMetadata.is_vfr && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-500/10 text-violet-300 border border-violet-500/25" title={`Variable frame rate ${videoMetadata.min_fps?.toFixed(1) || '?'}–${videoMetadata.max_fps?.toFixed(1) || '?'} FPS; source timestamps are preserved.`}>
                        VFR
                      </span>
                    )}
                    {/* Audio Policy Badge */}
                    {(() => {
                      if (isBrowserWebGPUMode) {
                        const sourceAudio = videoMetadata.audio_streams?.[0];
                        if (!sourceAudio) {
                          return (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 font-semibold flex items-center gap-1">
                              <VolumeX size={10} /> No Audio
                            </span>
                          );
                        }
                        const codec = (sourceAudio.codec_name || 'unknown').toUpperCase();
                        const compatible = codec === 'AAC';
                        const canTranscode = Boolean(
                          webgpuCapabilities?.has_webcodecs_audio_decoder &&
                          webgpuCapabilities?.has_webcodecs_audio_encoder &&
                          webgpuCapabilities?.supported_audio_encoders?.includes('AAC')
                        );
                        const audioClass = compatible
                          ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25'
                          : canTranscode
                            ? 'bg-blue-500/15 text-blue-300 border-blue-500/25'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/25';
                        return (
                          <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded border font-semibold flex items-center gap-1 ${audioClass}`}
                            title={compatible ? 'AAC will be packet-copied locally.' : canTranscode ? 'Source audio will be decoded and re-encoded to AAC locally.' : 'This browser cannot transcode the source audio codec.'}
                          >
                            <Volume2 size={10} /> {codec} {compatible ? 'Pass-through' : canTranscode ? '→ AAC' : 'Unsupported'}
                          </span>
                        );
                      }
                      const pol = videoMetadata.audio_policy || videoMetadata.media_analysis?.audio_policy;
                      if (!pol || pol.action === 'NO_AUDIO') {
                        return (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700 font-semibold flex items-center gap-1">
                            <VolumeX size={10} /> No Audio
                          </span>
                        );
                      }
                      if (pol.action === 'COPIED') {
                        return (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 font-semibold flex items-center gap-1" title="MP4 stream copy (0 generation loss)">
                            <Volume2 size={10} /> Audio: {(pol.source_codec || 'AAC').toUpperCase()}
                          </span>
                        );
                      }
                      return (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/25 font-semibold flex items-center gap-1" title={pol.reason || 'Transcoded for MP4 compatibility'}>
                          <Volume2 size={10} /> Audio: AAC ({pol.bitrate_kbps || 192}k)
                        </span>
                      );
                    })()}
                    {/* HDR / SDR Badge */}
                    {isBrowserWebGPUMode ? (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 font-semibold">
                        {videoMetadata.browser_hdr_status?.source_is_hdr ? `${videoMetadata.browser_hdr_status.source_bit_depth}-bit ${videoMetadata.browser_hdr_status.source_transfer?.toUpperCase() || 'HDR'}` : 'SDR'}
                      </span>
                    ) : videoMetadata.hdr_status?.is_hdr ? (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 font-semibold flex items-center gap-1">
                        <AlertTriangle size={10} /> HDR ({videoMetadata.hdr_status.hdr_type || '10-bit'})
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 font-semibold">
                        SDR BT.709
                      </span>
                    )}
                  </div>
                </div>

                {/* 3. COMBINED ENHANCE & OUTPUT COLUMN (RIGHT) */}
                <aside className="luma-inspector-column" aria-label="Enhance and output controls">
                  <div className="luma-panel-header flex items-center justify-between pb-1.5 border-b border-white/5 shrink-0">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                      <Sparkles size={13} className="text-blue-400" />
                      <span>Enhance &amp; Output</span>
                    </div>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-500/10 border border-blue-500/20 text-blue-300 font-semibold">
                      Studio
                    </span>
                  </div>

                  <div className="luma-inspector-compact overflow-y-auto">
                    {/* Clean workflow */}
                    <section className="luma-control-group">
                      <div className="luma-control-label">Clean workflow</div>
                      <div className="luma-segmented">
                        <button type="button" className={removalMode === 'auto_gemini' ? 'is-active' : ''} onClick={switchToAutoGemini}>Smart Clean</button>
                        <button type="button" className={removalMode === 'custom_manual' ? 'is-active' : ''} onClick={switchToCustomManual}>Clean Area</button>
                      </div>
                      <div className="luma-strength-row">
                        <span>Strength</span>
                        <input
                          aria-label="Clean strength"
                          type="range"
                          min="0.20"
                          max="1.80"
                          step="0.05"
                          value={settings.reverse_alpha_gain ?? 1.0}
                          onChange={(e) => {
                            const updated = { ...settings, reverse_alpha_gain: parseFloat(e.target.value) };
                            setSettings(updated);
                            if (videoMetadata && maskGeometry.rect) {
                              fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, maskGeometry, updated);
                            }
                          }}
                        />
                        <strong>{Math.round((settings.reverse_alpha_gain ?? 1.0) * 100)}%</strong>
                      </div>
                    </section>

                    {/* Enhancement mode */}
                    <section className="luma-control-group">
                      <div className="luma-control-label">Enhancement mode</div>
                      <div className="luma-segmented">
                        <button type="button" className={(settings.enhancement_mode || 'tv_enhanced') === 'preserve' ? 'is-active' : ''} onClick={() => setSettings({ ...settings, enhancement_mode: 'preserve' })}>Preserve</button>
                        <button type="button" className={(settings.enhancement_mode || 'tv_enhanced') === 'tv_enhanced' ? 'is-active' : ''} onClick={() => setSettings({ ...settings, enhancement_mode: 'tv_enhanced' })}>Enhance</button>
                        {!isBrowserWebGPUMode && <button type="button" className={(settings.enhancement_mode || 'tv_enhanced') === 'archive' ? 'is-active' : ''} onClick={() => setSettings({ ...settings, enhancement_mode: 'archive' })}>Archive</button>}
                      </div>
                    </section>

                    {/* Resolution */}
                    <section className="luma-control-group">
                      <div className="luma-control-label">Resolution</div>
                      <div className="luma-segmented">
                        <button
                          type="button"
                          className={settings.export_resolution === 'original' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, export_resolution: 'original' })}
                        >
                          Original
                        </button>
                        <button
                          type="button"
                          className={settings.export_resolution === '1080p' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, export_resolution: '1080p' })}
                        >
                          1080p
                        </button>
                        <button
                          type="button"
                          className={settings.export_resolution === '1440p' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, export_resolution: '1440p' })}
                        >
                          1440p
                        </button>
                        <button
                          type="button"
                          className={settings.export_resolution === '2160p' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, export_resolution: '2160p' })}
                        >
                          4K
                        </button>
                      </div>
                    </section>

                    {/* Dynamic range */}
                    <section className="luma-control-group">
                      <div className="luma-control-label">Dynamic range</div>
                      <div className="luma-segmented">
                        <button
                          type="button"
                          className={(settings.dynamic_range_mode || 'preserve') === 'preserve' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, dynamic_range_mode: 'preserve' })}
                        >
                          SDR
                        </button>
                        <button
                          type="button"
                          className={settings.dynamic_range_mode === 'enhanced_sdr' ? 'is-active' : ''}
                          onClick={() => {
                            if (isBrowserWebGPUMode && !videoMetadata.browser_hdr_status?.wasm_main10_fallback_available) {
                              showToast('warning', '10-bit path unavailable', 'Use Native Reference on this device for Enhanced SDR.');
                              return;
                            }
                            setSettings({
                              ...settings,
                              dynamic_range_mode: 'enhanced_sdr',
                              ...(isBrowserWebGPUMode ? { export_codec: 'hevc', pixel_format_mode: '10bit_sdr', playback_target: 'modern_4k_tv' } : {})
                            });
                          }}
                        >
                          10-bit SDR
                        </button>
                        <button
                          type="button"
                          className={settings.dynamic_range_mode === 'convert_hdr10' ? 'is-active' : ''}
                          onClick={() => {
                            if (isBrowserWebGPUMode && !videoMetadata.browser_hdr_status?.wasm_main10_fallback_available) {
                              showToast('warning', 'HDR10 path unavailable', 'Use Native Reference on this device for SDR → HDR10.');
                              return;
                            }
                            setSettings({
                              ...settings,
                              dynamic_range_mode: 'convert_hdr10',
                              ...(isBrowserWebGPUMode ? { export_codec: 'hevc', pixel_format_mode: '10bit_sdr', playback_target: 'modern_4k_tv' } : {})
                            });
                          }}
                        >
                          HDR10
                        </button>
                      </div>
                    </section>

                    {/* Performance */}
                    <section className="luma-control-group">
                      <div className="luma-control-label">Performance</div>
                      <div className="luma-segmented">
                        {(['fast', 'balanced', 'best_quality'] as const).map((mode) => (
                          <button
                            type="button"
                            key={mode}
                            className={(settings.performance_mode || 'balanced') === mode ? 'is-active' : ''}
                            onClick={() => setSettings({ ...settings, performance_mode: mode })}
                          >
                            {mode === 'fast' ? 'Fast' : mode === 'balanced' ? 'Balanced' : 'Best Quality'}
                          </button>
                        ))}
                      </div>
                    </section>

                    {/* Playback target */}
                    <section className="luma-control-group">
                      <div className="luma-control-label">Playback target</div>
                      <div className="luma-segmented">
                        <button
                          type="button"
                          className={(settings.playback_target || 'modern_4k_tv') === 'modern_4k_tv' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, playback_target: 'modern_4k_tv' })}
                        >
                          4K TV
                        </button>
                        <button
                          type="button"
                          className={settings.playback_target === 'maximum_compatibility' ? 'is-active' : ''}
                          onClick={() => setSettings({ ...settings, playback_target: 'maximum_compatibility' })}
                        >
                          Max Compat
                        </button>
                        {!isBrowserWebGPUMode && (
                          <button
                            type="button"
                            className={settings.playback_target === 'editing_archive' ? 'is-active' : ''}
                            onClick={() => setSettings({ ...settings, playback_target: 'editing_archive' })}
                          >
                            Master
                          </button>
                        )}
                      </div>
                    </section>

                    {/* Auto-download Toggle */}
                    <section className="luma-control-group">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={toggleAutoDownload}
                        onKeyDown={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault();
                            toggleAutoDownload();
                          }
                        }}
                        className={`luma-toggle-card cursor-pointer ${autoDownload ? 'is-active' : ''}`}
                        title="Automatically download video when processing is finished"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <div className={`p-1.5 rounded-lg transition-colors ${autoDownload ? 'bg-emerald-500/20 text-emerald-400' : 'bg-white/5 text-slate-400'}`}>
                            <Download size={13} />
                          </div>
                          <div className="flex flex-col min-w-0">
                            <span className="text-xs font-semibold text-slate-200 truncate">Auto-download</span>
                            <span className="text-[10px] text-slate-400 truncate">
                              {autoDownload ? 'Download when finished' : 'Disabled'}
                            </span>
                          </div>
                        </div>
                        <div className={`luma-toggle-switch ${autoDownload ? 'is-active' : ''}`}>
                          <span className="luma-toggle-knob" />
                        </div>
                      </div>
                    </section>

                  </div>
                </aside>

                <div className="luma-stage-tabs flex items-center justify-between w-full self-start p-1 rounded-lg">
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          videoElementRef.current?.pause();
                          setIsPlaying(false);
                          setActiveView('editor');
                        }}
                        className={`px-2.5 py-1 text-[11px] rounded-md font-semibold transition-all cursor-pointer ${
                          activeView === 'editor' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Inspect Cleaned Frame
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveView('preview')}
                        className={`px-2.5 py-1 text-[11px] rounded-md font-semibold transition-all cursor-pointer ${
                          activeView === 'preview' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {previewResultUrl ? 'Play Clean Video' : 'Play Video'}
                      </button>
                    </div>
                  </div>

                  {/* Stage Audio Control & Animated Equalizer */}
                  {Boolean(
                    (videoMetadata?.audio_streams && videoMetadata.audio_streams.length > 0) ||
                    (videoMetadata?.audio_policy && videoMetadata.audio_policy.action !== 'NO_AUDIO') ||
                    (videoMetadata?.media_analysis?.audio_policy && videoMetadata.media_analysis.audio_policy.action !== 'NO_AUDIO')
                  ) && (
                    <div className="flex items-center gap-2 bg-slate-900/80 backdrop-blur-sm border border-slate-700/60 px-2.5 py-0.5 rounded-lg text-xs select-none">
                      {/* Equalizer frequency bars */}
                      <div
                        className={`flex items-end gap-[3px] h-3.5 w-3.5 justify-center ${isPlaying && !isStageMuted ? 'aive-eq-playing' : ''}`}
                        title={isPlaying && !isStageMuted ? 'Audio stream playing' : 'Audio idle'}
                      >
                        <div className="aive-eq-bar h-1" />
                        <div className="aive-eq-bar h-2.5" />
                        <div className="aive-eq-bar h-1.5" />
                      </div>

                      {/* Mute toggle button */}
                      <button
                        type="button"
                        onClick={handleToggleStageMute}
                        className="text-slate-300 hover:text-white transition-colors cursor-pointer flex items-center gap-1"
                        title={isStageMuted ? 'Unmute video audio' : 'Mute video audio'}
                      >
                        {isStageMuted || stageVolume === 0 ? (
                          <VolumeX size={13} className="text-amber-400" />
                        ) : (
                          <Volume2 size={13} className="text-emerald-400" />
                        )}
                        <span className="font-mono text-[10px] text-slate-400 hidden sm:inline">
                          {isStageMuted ? 'Muted' : `${Math.round(stageVolume * 100)}%`}
                        </span>
                      </button>

                      {/* Mini Volume Slider */}
                      <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.05"
                        value={isStageMuted ? 0 : stageVolume}
                        onChange={(e) => handleStageVolumeChange(parseFloat(e.target.value))}
                        className="w-12 h-1 accent-emerald-400 bg-slate-700 rounded-lg cursor-pointer"
                        title="Adjust player volume"
                      />
                    </div>
                  )}

                  {/* Change Video button when ComparisonSlider is not active */}
                  {(!cleanedFrameUrl || activeView === 'preview') && (
                    <label
                      className="luma-comparison-change-video flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-lg font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-all cursor-pointer shadow-sm select-none border border-blue-500/30"
                      title="Upload and change video"
                    >
                      <Upload size={12} />
                      <span>Change Video</span>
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
                  )}
                </div>

                {/* INTERACTIVE VIDEO FRAME / COMPARISON VIEWER */}
                <div
                  ref={videoContainerRef}
                  onMouseDown={removalMode === 'custom_manual' ? handleBoxMouseDown : undefined}
                  onMouseMove={removalMode === 'custom_manual' ? handleBoxMouseMove : undefined}
                  onMouseUp={removalMode === 'custom_manual' ? handleBoxMouseUp : undefined}
                  className={`luma-media-stage w-full aspect-video rounded-xl overflow-hidden bg-black border border-slate-800 relative shadow-inner select-none ${
                    removalMode === 'custom_manual' ? 'cursor-crosshair' : 'cursor-default'
                  }`}
                >
                  {activeView === 'preview' && !isStartingJob && browserEngineProgress.status !== 'processing' && (previewResultUrl || localVideoUrl) ? (
                    <video
                      key={previewResultUrl || localVideoUrl || 'main-video'}
                      ref={videoElementRef}
                      src={previewResultUrl || localVideoUrl || undefined}
                      controls
                      playsInline
                      muted={isStageMuted}
                      preload="metadata"
                      className="w-full h-full object-contain"
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onEnded={() => setIsPlaying(false)}
                      onLoadedMetadata={(e) => {
                        if (!previewResultUrl) {
                          const desiredTime = currentFrame / Math.max(effectiveFps, 1);
                          if (Number.isFinite(desiredTime)) {
                            e.currentTarget.currentTime = Math.min(
                              Math.max(desiredTime, 0),
                              Math.max(0, (videoMetadata.duration || 0) - 0.01)
                            );
                          }
                        }
                      }}
                      onTimeUpdate={(e) => {
                        if (!previewResultUrl) {
                          const t = e.currentTarget.currentTime;
                          const frame = Math.min(
                            Math.max(0, Math.round(t * effectiveFps)),
                            Math.max(0, videoMetadata.total_frames - 1)
                          );
                          setCurrentFrame(frame);
                        }
                      }}
                    />
                  ) : cleanedFrameUrl && effectiveOriginalFrameUrl ? (
                    <ComparisonSlider
                      originalSrc={effectiveOriginalFrameUrl}
                      resultSrc={gradedCleanedFrameUrl || cleanedFrameUrl}
                      width={videoMetadata.width}
                      height={videoMetadata.height}
                      targetRect={maskGeometry.rect}
                      onChangeVideo={(file) => handleFileUpload(file)}
                    />
                  ) : effectiveOriginalFrameUrl ? (
                    <img
                      src={effectiveOriginalFrameUrl}
                      alt="Frame preview"
                      className="w-full h-full object-contain pointer-events-none"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                      <Loader2 size={18} className="animate-spin mr-2" /> Sampling local frame…
                    </div>
                  )}

                  {/* Cleaned Badge when complete */}
                  {(previewResultUrl || (isJobCompleted && activeJob)) && (
                    <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/90 text-white text-xs font-bold shadow-lg backdrop-blur-sm pointer-events-none">
                      <CheckCircle2 size={13} />
                      <span>Cleaned Video</span>
                    </div>
                  )}

                  {/* WebGPU Processing Overlay - Only for single video processing, never in batch mode */}
                  {!isProcessingBatch && browserEngineProgress.status !== 'idle' && (
                    <div className="absolute inset-0 z-30 backdrop-blur-md bg-black/60 flex items-center justify-center p-3 sm:p-5">
                      <div className="w-full max-w-lg">
                        <BrowserEnginePreview
                          progress={browserEngineProgress}
                          downloadFileName={getDownloadFileName()}
                          onDownload={handleDownload}
                          onClose={() => {
                            if (activeEngineRef.current) {
                              activeEngineRef.current.abort();
                              activeEngineRef.current = null;
                            }
                            setBrowserEngineProgress((p) => ({ ...p, status: 'idle' }));
                          }}
                          onRetryWithNativeReference={() => {
                            if (activeEngineRef.current) {
                              activeEngineRef.current.abort();
                              activeEngineRef.current = null;
                            }
                            setBrowserEngineProgress((p) => ({ ...p, status: 'idle' }));
                            setSettings((prev) => ({ ...prev, processing_engine: 'server' }));
                            showToast('info', 'Switching Engine', 'Switched to Native Reference engine. Starting job...');
                            void handleStartFullProcess('server');
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Native Reference Server Processing Overlay - Only for single video mode, never in batch */}
                  {!isProcessingBatch && isJobProcessing && activeJob && (
                    <div className="absolute inset-0 z-30 backdrop-blur-md bg-black/60 flex items-center justify-center p-3 sm:p-5">
                      <div className="w-full max-w-lg luma-progress-card rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-5 text-center">
                        <div className="w-12 h-12 rounded-xl luma-progress-icon flex items-center justify-center">
                          <Loader2 size={24} className="animate-spin" />
                        </div>

                        <div className="space-y-1 w-full">
                          <h4 className="text-sm font-bold">Cleaning &amp; enhancing video…</h4>
                          <p className="text-xs luma-progress-message font-mono">
                            {activeJob.progress.message}
                          </p>
                        </div>

                        {/* Progress Bar */}
                        <div className="w-full space-y-1.5">
                          <div className="flex justify-between text-xs font-medium">
                            <span className="luma-progress-label">
                              Processing Frames ({activeJob.progress.current_frame} / {activeJob.progress.total_frames})
                            </span>
                            <span className="luma-progress-percent font-bold font-mono">
                              {activeJob.progress.percentage}%
                            </span>
                          </div>
                          <div className="luma-progress-track w-full h-2.5 rounded-full overflow-hidden">
                            <div
                              className="luma-progress-fill h-full rounded-full transition-all duration-300"
                              style={{ width: `${Math.max(activeJob.progress.percentage, 4)}%` }}
                            />
                          </div>
                        </div>

                        {/* Stats Meter */}
                        <div className="luma-stats-meter grid grid-cols-3 gap-3 p-3 rounded-xl text-center w-full">
                          <div>
                            <div className="luma-stat-label text-[10px] uppercase font-semibold tracking-wider">Speed</div>
                            <div className="luma-stat-value text-sm font-bold font-mono mt-0.5">
                              {activeJob.progress.fps_speed ? `${Number(activeJob.progress.fps_speed).toFixed(1)} FPS` : '—'}
                            </div>
                          </div>
                          <div>
                            <div className="luma-stat-label text-[10px] uppercase font-semibold tracking-wider">Processed</div>
                            <div className="luma-stat-value text-sm font-bold font-mono mt-0.5">
                              {activeJob.progress.current_frame} / {activeJob.progress.total_frames}
                            </div>
                          </div>
                          <div>
                            <div className="luma-stat-label text-[10px] uppercase font-semibold tracking-wider">Status</div>
                            <div className="luma-stat-value-success text-sm font-bold font-mono mt-0.5 capitalize">
                              {activeJob.status}
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleCancelJob}
                          className="px-4 py-1.5 text-xs text-rose-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-all border border-rose-500/20 cursor-pointer"
                        >
                          Cancel Processing
                        </button>
                      </div>
                    </div>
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
                      className="absolute border-2 border-blue-400 bg-blue-500/20 pointer-events-none rounded shadow-[0_0_15px_rgba(37,99,235,0.4)]"
                    >
                      <div className="absolute top-1 left-1 bg-blue-600 text-white text-[9px] font-mono px-1 rounded">
                        Selected Region
                      </div>
                    </div>
                  )}
                </div>

                {/* PRO SCRUBBABLE TIMELINE & IN/OUT TRIMMER */}
                {(() => {
                  const totalFrames = Math.max(1, videoMetadata.total_frames);
                  const maxFrameIdx = Math.max(1, totalFrames - 1);
                  const inFrame = Math.min(Math.max(0, trimStartFrame), maxFrameIdx);
                  const outFrame = trimEndFrame !== null ? Math.min(Math.max(inFrame + 1, trimEndFrame), maxFrameIdx) : maxFrameIdx;
                  const isTrimmed = inFrame > 0 || trimEndFrame !== null;
                  const trimLeftPct = (inFrame / maxFrameIdx) * 100;
                  const trimRightPct = (outFrame / maxFrameIdx) * 100;
                  const trimWidthPct = Math.max(0.5, trimRightPct - trimLeftPct);
                  const playheadPct = (Math.min(Math.max(0, currentFrame), maxFrameIdx) / maxFrameIdx) * 100;

                  const formatTime = (seconds: number) => {
                    if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
                    const m = Math.floor(seconds / 60);
                    const s = Math.floor(seconds % 60);
                    const ms = Math.floor((seconds % 1) * 10);
                    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${ms}`;
                  };

                  const currentSec = currentFrame / Math.max(effectiveFps, 1);
                  const totalSec = videoMetadata.duration || (totalFrames / Math.max(effectiveFps, 1));
                  const trimmedFramesCount = Math.max(1, outFrame - inFrame + 1);
                  const trimmedSec = trimmedFramesCount / Math.max(effectiveFps, 1);

                  return (
                    <div className="luma-timeline flex flex-col gap-2 bg-[#080c14]/95 p-3 rounded-xl border border-slate-800 shadow-xl select-none">
                      {/* Controls & Timecode Bar */}
                      <div className="flex items-center justify-between flex-wrap gap-2 text-xs">
                        {/* Playback Transport Controls */}
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handlePlaybackToggle}
                            className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer"
                            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                          >
                            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleTimelineSeek(Math.max(0, currentFrame - 1))}
                            className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer"
                            title="Step 1 Frame Back (← Left Arrow, Shift for 1s)"
                          >
                            <ChevronLeft size={14} />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleTimelineSeek(Math.min(maxFrameIdx, currentFrame + 1))}
                            className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition-colors cursor-pointer"
                            title="Step 1 Frame Forward (→ Right Arrow, Shift for 1s)"
                          >
                            <ChevronRight size={14} />
                          </button>

                          {/* Timecode Badge */}
                          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 border border-slate-700/60 font-mono text-[11px] text-slate-300">
                            <span className="text-cyan-400 font-bold">{formatTime(currentSec)}</span>
                            <span className="text-slate-500">/</span>
                            <span>{formatTime(totalSec)}</span>
                            <span className="text-slate-600 ml-1">|</span>
                            <span className="text-slate-400">F: {currentFrame}/{maxFrameIdx}</span>
                          </div>
                        </div>

                        {/* In/Out Trim Controls */}
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleSetTrimIn}
                            className={`px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 border transition-all cursor-pointer ${
                              inFrame > 0
                                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 shadow-sm'
                                : 'bg-slate-800/70 hover:bg-slate-700 text-slate-300 border-slate-700'
                            }`}
                            title="Set Trim In point at current playhead (Shortcut: [)"
                          >
                            <span className="font-mono text-cyan-400 font-bold">[</span>
                            <span>Mark In</span>
                            {inFrame > 0 && <span className="font-mono text-[10px] text-cyan-400 ml-0.5">{formatTime(inFrame / effectiveFps)}</span>}
                          </button>

                          <button
                            type="button"
                            onClick={handleSetTrimOut}
                            className={`px-2 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 border transition-all cursor-pointer ${
                              trimEndFrame !== null
                                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 shadow-sm'
                                : 'bg-slate-800/70 hover:bg-slate-700 text-slate-300 border-slate-700'
                            }`}
                            title="Set Trim Out point at current playhead (Shortcut: ])"
                          >
                            <span>Mark Out</span>
                            <span className="font-mono text-cyan-400 font-bold">]</span>
                            {trimEndFrame !== null && <span className="font-mono text-[10px] text-cyan-400 ml-0.5">{formatTime(outFrame / effectiveFps)}</span>}
                          </button>

                          {isTrimmed && (
                            <div className="flex items-center gap-1.5 animate-in fade-in duration-200">
                              <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-[11px] font-mono flex items-center gap-1">
                                <Scissors size={11} className="text-cyan-400" />
                                <span>{trimmedSec.toFixed(1)}s ({trimmedFramesCount} frames)</span>
                              </span>

                              <button
                                type="button"
                                onClick={handleResetTrim}
                                className="px-2 py-1 rounded-lg bg-slate-800/70 hover:bg-slate-700 text-slate-400 hover:text-white border border-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                                title="Reset trim back to full duration"
                              >
                                <RotateCcw size={11} />
                                <span>Reset</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Scrubber Track with Trim Highlight & Playhead */}
                      <div className="relative w-full h-7 bg-slate-900/90 rounded-lg border border-slate-800/90 overflow-hidden cursor-ew-resize group">
                        {/* Tick Marks Grid Background */}
                        <div className="absolute inset-0 flex justify-between px-1 pointer-events-none opacity-20">
                          {Array.from({ length: 11 }).map((_, idx) => (
                            <div key={idx} className="h-full w-[1px] bg-slate-500" />
                          ))}
                        </div>

                        {/* Dimmed Left Span (Pre-Trim In) */}
                        {inFrame > 0 && (
                          <div
                            className="absolute top-0 bottom-0 left-0 bg-black/60 pointer-events-none z-10"
                            style={{ width: `${trimLeftPct}%` }}
                          />
                        )}

                        {/* Active Trimmed Region */}
                        <div
                          className={`absolute top-0 bottom-0 pointer-events-none z-10 transition-all ${
                            isTrimmed
                              ? 'bg-gradient-to-r from-cyan-500/25 via-blue-500/20 to-cyan-500/25 border-x-2 border-cyan-400 shadow-[0_0_15px_rgba(34,211,238,0.3)]'
                              : 'bg-blue-500/10'
                          }`}
                          style={{
                            left: `${trimLeftPct}%`,
                            width: `${trimWidthPct}%`,
                          }}
                        >
                          {isTrimmed && (
                            <>
                              <div className="absolute left-1 top-1 font-mono text-[9px] text-cyan-300 font-bold leading-none pointer-events-none">
                                [ In
                              </div>
                              <div className="absolute right-1 top-1 font-mono text-[9px] text-cyan-300 font-bold leading-none pointer-events-none">
                                Out ]
                              </div>
                            </>
                          )}
                        </div>

                        {/* Dimmed Right Span (Post-Trim Out) */}
                        {trimEndFrame !== null && (
                          <div
                            className="absolute top-0 bottom-0 right-0 bg-black/60 pointer-events-none z-10"
                            style={{ left: `${trimRightPct}%` }}
                          />
                        )}

                        {/* Playhead Vertical Needle & Indicator */}
                        <div
                          className="absolute top-0 bottom-0 z-20 pointer-events-none"
                          style={{ left: `${playheadPct}%` }}
                        >
                          <div className="w-[2px] h-full bg-white shadow-[0_0_8px_#38bdf8] -translate-x-1/2" />
                          <div className="w-2 h-2 bg-cyan-400 rounded-full shadow-md -translate-x-1/2 -translate-y-1/2 absolute top-1" />
                        </div>

                        {/* Interactive Range Input */}
                        <input
                          type="range"
                          min="0"
                          max={maxFrameIdx}
                          value={currentFrame}
                          onChange={(e) => handleTimelineSeek(parseInt(e.target.value, 10))}
                          className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize z-30 m-0 p-0"
                          title="Click or drag to scrub playhead"
                        />
                      </div>
                    </div>
                  );
                })()}

                {/* BIG 1-CLICK ACTION BUTTON */}
                {(() => {
                  const engineChoice = resolveProcessingEngine(settings.processing_engine || 'auto', webgpuCapabilities);
                  const isBrowserMode = engineChoice.engine === 'browser_webgpu';
                  const isDetectionFailed = isBrowserMode && removalMode === 'auto_gemini' && (!geminiDetectInfo || geminiDetectInfo.detected !== true || (geminiDetectInfo.confidence || 0) < 0.20);
                  const isProcessDisabled = isJobProcessing || !maskGeometry.rect || isDetectionFailed;

                  const dynamicRangeLabel = videoMetadata.hdr_status?.is_hdr
                    ? `Preserve ${videoMetadata.hdr_status.hdr_type || 'HDR'}`
                    : settings.dynamic_range_mode === 'convert_hdr10'
                      ? 'Convert → HDR10'
                      : settings.dynamic_range_mode === 'enhanced_sdr'
                        ? 'Enhanced SDR 10-bit'
                        : 'Preserve SDR';
                  const audioPolicy = videoMetadata.audio_policy || videoMetadata.media_analysis?.audio_policy;
                  const audioLabel = !audioPolicy || audioPolicy.action === 'NO_AUDIO'
                    ? 'No audio stream'
                    : audioPolicy.action === 'COPIED'
                      ? `Copy ${(audioPolicy.source_codec || 'AAC').toUpperCase()}`
                      : `Encode ${(audioPolicy.output_codec || 'AAC').toUpperCase()}`;

                  const isCompleted = Boolean(previewResultUrl || (isJobCompleted && activeJob));
                  const isCurrentlyProcessing = isJobProcessing || browserEngineProgress.status === 'initializing' || browserEngineProgress.status === 'encoding';

                  if (isCompleted) {
                    return (
                      <div className="luma-primary-action is-completed pt-2 flex flex-col items-center gap-2.5 w-full">
                        <div className="flex items-center gap-2.5 w-full">
                          {previewResultUrl ? (
                            <button
                              onClick={() => {
                                const doDownload = () => {
                                  const a = document.createElement('a');
                                  a.href = previewResultUrl;
                                  a.download = getDownloadFileName();
                                  a.click();
                                };
                                const isLocalDev = typeof window !== 'undefined' &&
                                  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
                                if (user || isLocalDev) {
                                  doDownload();
                                } else {
                                  pendingDownloadRef.current = doDownload;
                                  setShowAuthModal(true);
                                }
                              }}
                              className="aive-shimmer-btn flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
                            >
                              <Download size={17} />
                              <span>Download Clean Video</span>
                            </button>
                          ) : (
                            <button
                              onClick={handleDownload}
                              className="aive-shimmer-btn flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
                            >
                              <Download size={17} />
                              <span>Download Clean Video</span>
                            </button>
                          )}

                          <button
                            onClick={() => {
                              setActiveJob(null);
                              setPreviewResultUrl(null);
                              setBrowserEngineProgress({
                                current_frame: 0,
                                total_frames: 0,
                                percentage: 0,
                                fps: 0,
                                status: 'idle',
                                message: 'Idle',
                              });
                              setActiveView('editor');
                            }}
                            className="luma-btn-secondary py-3 px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shrink-0"
                          >
                            <Sliders size={14} />
                            <span>Adjust & Re-render</span>
                          </button>

                          <label className="luma-btn-secondary py-3 px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shrink-0">
                            <Plus size={14} />
                            <span>Add / New Video</span>
                            <input
                              type="file"
                              multiple
                              accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                              onChange={(e) => {
                                if (e.target.files && e.target.files.length > 0) {
                                  void handleFilesUpload(Array.from(e.target.files));
                                }
                              }}
                              className="hidden"
                            />
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                          <span className="luma-pill-status font-mono px-2.5 py-1 rounded-lg flex items-center gap-1.5">
                            <CheckCircle2 size={12} className="text-emerald-400" />
                            <span>Clean &amp; Enhanced Video Ready</span>
                          </span>
                          {autoDownload && (
                            <span className="luma-pill-status font-mono px-2.5 py-1 rounded-lg flex items-center gap-1.5 text-emerald-300 border-emerald-500/30 bg-emerald-500/10">
                              <Download size={12} className="text-emerald-400" />
                              <span>{batchQueue.filter((i) => i.status === 'completed').length > 1 ? 'Auto-downloaded as ZIP' : 'Auto-downloaded'}</span>
                            </span>
                          )}
                          {isBrowserMode && (
                            <span className="luma-pill-status font-mono px-2.5 py-1 rounded-lg flex items-center gap-1.5">
                              <ShieldCheck size={12} className="text-emerald-400" />
                              <span>Processed locally on device</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  }

                  if (isCurrentlyProcessing) {
                    const currentPercentage = activeJob?.progress.percentage ?? browserEngineProgress.percentage;
                    return (
                      <div className="luma-primary-action is-processing pt-2 flex flex-col items-center gap-2.5 w-full">
                        <div className="flex items-center gap-2.5 w-full">
                          <button
                            disabled
                            className="flex-1 py-3.5 px-6 bg-gradient-to-r from-blue-600 to-blue-500 opacity-80 cursor-not-allowed text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2.5 shadow-xl shadow-blue-600/30"
                          >
                            <Loader2 size={18} className="animate-spin" />
                            <span>Enhancing video ({currentPercentage}%)…</span>
                          </button>

                          {activeJob ? (
                            <button
                              onClick={handleCancelJob}
                              className="py-3 px-3.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded-xl text-xs font-semibold border border-rose-500/30 transition-all shrink-0 cursor-pointer"
                            >
                              Cancel
                            </button>
                          ) : (
                            <button
                              onClick={() => setBrowserEngineProgress(p => ({ ...p, status: 'idle' }))}
                              className="py-3 px-3.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded-xl text-xs font-semibold border border-rose-500/30 transition-all shrink-0 cursor-pointer"
                            >
                              Cancel
                            </button>
                          )}
                        </div>

                        <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                          <Sparkles size={13} className="text-blue-400 animate-pulse" />
                          <span>Enhancing frames in background. Controls will unlock when complete.</span>
                        </p>
                      </div>
                    );
                  }

                  return (
                    <div className="luma-primary-action pt-2 flex flex-col items-center gap-2.5 w-full">
                      <div className="luma-preflight" aria-label="Export preflight summary">
                        <div className="luma-preflight-heading">
                          <span>Ready to enhance</span>
                          <span className="luma-preflight-engine">{isBrowserMode ? 'Browser Local · Chrome' : 'Native Reference'}</span>
                        </div>
                        <div className="luma-preflight-grid">
                          <div><span>Source</span><strong>{videoMetadata.width}×{videoMetadata.height}</strong></div>
                          <div><span>Output</span><strong>{getTargetResolutionDisplay()}</strong></div>
                          <div><span>Dynamic range</span><strong>{dynamicRangeLabel}</strong></div>
                          <div><span>Audio</span><strong>{audioLabel}</strong></div>
                        </div>
                      </div>

                      <div className="luma-action-group flex items-center gap-2.5 w-full">
                        <button
                          onClick={handleStartFullProcess}
                          disabled={isProcessDisabled}
                          className="aive-shimmer-btn flex-1 py-3.5 px-6 bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-600 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2.5 shadow-xl shadow-blue-600/30 hover:shadow-blue-600/50 transition-all cursor-pointer transform hover:-translate-y-0.5 active:translate-y-0"
                        >
                          {isStartingJob ? (
                            <Loader2 size={18} className="animate-spin" />
                          ) : (
                            <Sparkles size={18} />
                          )}
                          <span>
                            {isStartingJob ? 'Preparing enhancement…' : batchQueue.length > 1 ? 'Clean Current Video' : 'Clean & Enhance Video'}
                          </span>
                          {!isStartingJob && <ArrowRight size={18} />}
                        </button>

                        {batchQueue.length > 1 && (
                          <button
                            type="button"
                            onClick={handleProcessAllBatch}
                            disabled={isProcessingBatch || isProcessDisabled}
                            className="aive-shimmer-btn py-3.5 px-5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 disabled:opacity-50 text-white rounded-xl text-sm font-bold flex items-center gap-2 shadow-xl shadow-purple-600/25 transition-all cursor-pointer shrink-0 transform hover:-translate-y-0.5 active:translate-y-0"
                            title="Process all queued videos sequentially step by step"
                          >
                            <Sparkles size={16} />
                            <span>Process All ({batchQueue.length})</span>
                          </button>
                        )}
                      </div>

                      <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
                        <ShieldCheck size={13} className="text-emerald-400" />
                        <span>{isBrowserWebGPUMode ? 'Local processing on this device' : 'Configured native processing path'} · Settings above are used for this export.</span>
                      </p>
                    </div>
                  );
                })()}
                </div>
              </div>
        )}
      </main>

      <footer className="luma-footer">
        <div className="flex items-center gap-3">
          <span className="luma-status-live"><span /> AIVE Studio ready</span>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowAboutModal(true)}
            className="hover:text-white transition-colors cursor-pointer hidden md:inline bg-transparent border-0 p-0 text-inherit text-xs"
          >
            About
          </button>
          <button
            type="button"
            onClick={() => setShowPrivacyModal(true)}
            className="hover:text-white transition-colors cursor-pointer hidden md:inline bg-transparent border-0 p-0 text-inherit text-xs"
          >
            Privacy
          </button>
          <button
            type="button"
            onClick={() => setShowTermsModal(true)}
            className="hover:text-white transition-colors cursor-pointer hidden md:inline bg-transparent border-0 p-0 text-inherit text-xs"
          >
            Terms
          </button>
          <button
            type="button"
            onClick={() => setShowContactModal(true)}
            className="hover:text-white transition-colors cursor-pointer hidden md:inline bg-transparent border-0 p-0 text-inherit text-xs"
          >
            Contact
          </button>
        </div>
      </footer>

      {/* Dynamic Range Toast Notification */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 max-w-md w-full animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div className={`p-4 rounded-2xl shadow-2xl border backdrop-blur-xl flex items-start gap-3 ${
            toast.type === 'warning'
              ? 'bg-[#1a1307]/95 border-amber-500/50 text-amber-200'
              : toast.type === 'success'
              ? 'bg-[#071a10]/95 border-emerald-500/50 text-emerald-200'
              : 'bg-[#0d162e]/95 border-blue-500/50 text-blue-200'
          }`}>
            <div className="mt-0.5 shrink-0">
              {toast.type === 'warning' ? (
                <AlertTriangle size={18} className="text-amber-400" />
              ) : toast.type === 'success' ? (
                <CheckCircle2 size={18} className="text-emerald-400" />
              ) : (
                <Info size={18} className="text-blue-400" />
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

      {/* Upload Progress Modal (when uploading/changing video from within active studio) */}
      {uploadProgress.isUploading && videoMetadata && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200 select-none">
          <div className="w-full max-w-md luma-progress-card rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-5 text-center">
            <div className="w-16 h-16 rounded-2xl luma-progress-icon flex items-center justify-center text-blue-400 shadow-inner">
              <FileVideo size={32} className="animate-pulse" />
            </div>

            <div className="space-y-1.5 w-full">
              <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-sky-400">
                {uploadProgress.stage === 'processing' ? 'Processing on Server' : 'Uploading New Video'}
              </div>
              <h3 className="text-base font-bold truncate max-w-xs mx-auto" title={uploadProgress.fileName}>
                {uploadProgress.fileName}
              </h3>
              <p className="text-xs luma-progress-message font-mono">
                {formatBytes(uploadProgress.totalBytes)}
              </p>
            </div>

            <div className="w-full space-y-2">
              <div className="flex items-center justify-between text-xs px-0.5">
                <span className="luma-progress-label font-medium flex items-center gap-1.5">
                  {uploadProgress.stage === 'processing' ? (
                    <>
                      <Loader2 size={13} className="animate-spin text-sky-400" />
                      <span>Inspecting streams &amp; metadata…</span>
                    </>
                  ) : (
                    <span>{formatBytes(uploadProgress.loadedBytes)} / {formatBytes(uploadProgress.totalBytes)}</span>
                  )}
                </span>
                <span className="text-lg font-extrabold font-mono luma-progress-percent">
                  {uploadProgress.percentage}%
                </span>
              </div>

              <div className="luma-progress-track w-full h-3 rounded-full overflow-hidden p-0.5 shadow-inner">
                <div
                  className={`h-full rounded-full transition-all duration-150 ease-out shadow-sm ${
                    uploadProgress.stage === 'processing'
                      ? 'bg-gradient-to-r from-blue-500 via-sky-400 to-teal-400 animate-pulse'
                      : 'bg-gradient-to-r from-blue-600 via-sky-500 to-emerald-400'
                  }`}
                  style={{ width: `${Math.max(4, uploadProgress.percentage)}%` }}
                />
              </div>

              <p className="text-[11px] luma-progress-message text-center truncate pt-1">
                {uploadProgress.message}
              </p>
            </div>

            <button
              type="button"
              onClick={handleCancelUpload}
              className="px-4 py-1.5 rounded-lg border border-rose-500/25 hover:border-rose-500/50 hover:bg-rose-500/10 text-rose-500 hover:text-rose-400 text-xs font-semibold transition-all mt-1 flex items-center gap-1.5 cursor-pointer"
            >
              <X size={13} />
              <span>Cancel Upload</span>
            </button>
          </div>
        </div>
      )}

      {/* Google Sign-In & Auth Modal */}
      {showAuthModal && (
        <AuthModal
          onSuccess={handleAuthSuccess}
          onClose={() => {
            setShowAuthModal(false);
            pendingDownloadRef.current = null;
          }}
          reason="Sign in with your Google account to access all enhancer features and downloads."
        />
      )}

      {/* Pricing & Autopay Modal */}
      <PricingModal
        isOpen={showPricingModal}
        onClose={() => setShowPricingModal(false)}
        user={user}
        onSubscribe={subscribeToPro}
        onCancelSubscription={cancelProSubscription}
        onOpenAuth={() => {
          setShowPricingModal(false);
          setShowAuthModal(true);
        }}
      />

      {/* About Modal */}
      <AboutModal
        isOpen={showAboutModal}
        onClose={() => setShowAboutModal(false)}
        onOpenPricing={() => {
          setShowAboutModal(false);
          setShowPricingModal(true);
        }}
      />

      {/* Privacy Policy Modal */}
      <PrivacyModal
        isOpen={showPrivacyModal}
        onClose={() => setShowPrivacyModal(false)}
      />

      {/* Terms of Service Modal */}
      <TermsModal
        isOpen={showTermsModal}
        onClose={() => setShowTermsModal(false)}
        onOpenPricing={() => {
          setShowTermsModal(false);
          setShowPricingModal(true);
        }}
      />

      {/* Contact & Support Modal */}
      <ContactModal
        isOpen={showContactModal}
        onClose={() => setShowContactModal(false)}
        user={user}
      />

      {/* User Account & Quota Profile Modal */}
      {user && (
        <UserProfileModal
          isOpen={showProfileModal}
          onClose={() => setShowProfileModal(false)}
          user={user}
          onSignOut={() => {
            signOut();
            setShowProfileModal(false);
          }}
          onOpenPricing={() => {
            setShowProfileModal(false);
            setShowPricingModal(true);
          }}
          onCancelSubscription={cancelProSubscription}
        />
      )}
      {/* Keyboard Shortcuts Cheatsheet Modal */}
      <ShortcutsModal
        isOpen={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
      />

      {/* Hi-Tech Session Sign Out Confirmation Modal */}
      {user && (
        <SignOutModal
          isOpen={showSignOutModal}
          onClose={() => setShowSignOutModal(false)}
          onConfirmSignOut={() => {
            signOut();
            setShowSignOutModal(false);
          }}
          userName={user.name}
          userEmail={user.email}
        />
      )}
    </div>
  );
}
