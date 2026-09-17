import React, { useState, useEffect, useRef } from 'react';
import {
  VideoMetadata, MaskGeometry, ProcessingSettings, JobManifest,
  EstimationResponse, RectSelection, GeminiDetectResponse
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
  RotateCcw, Sparkle
} from 'lucide-react';

export default function App() {
  const [videoMetadata, setVideoMetadata] = useState<VideoMetadata | null>(null);
  const [currentFrame, setCurrentFrame] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [activeTool, setActiveTool] = useState<'rect' | 'brush' | 'eraser' | 'polygon'>('rect');
  const [brushRadius, setBrushRadius] = useState<number>(18);
  const [activeView, setActiveView] = useState<'editor' | 'preview'>('preview');

  // Mode: Simple (1-Click) vs Advanced (Canvas Mask Editor)
  const [isAdvancedMode, setIsAdvancedMode] = useState<boolean>(false);
  const [removalMode, setRemovalMode] = useState<'auto_gemini' | 'custom_manual'>('auto_gemini');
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
    quality_mode: 'BALANCED',
    object_type: 'STATIC',
    ai_provider: 'local_classical',
    is_gemini_watermark: false,
    reverse_alpha_gain: 1.0,
    crop_padding_ratio: 0.5,
    temporal_recovery_window: 50,
    max_parallel_ai_requests: 2,
    export_resolution: 'original',
    start_frame: 0,
  });

  // Interactive Selection Drag State on Video Preview
  const [isSelectingBox, setIsSelectingBox] = useState<boolean>(false);
  const [boxStart, setBoxStart] = useState<{ x: number; y: number } | null>(null);
  const videoContainerRef = useRef<HTMLDivElement>(null);

  // Estimation & Job Manifest
  const [estimation, setEstimation] = useState<EstimationResponse | null>(null);
  const [activeJob, setActiveJob] = useState<JobManifest | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Frame URL Cache
  const frameSrc = videoMetadata
    ? `/api/video/${videoMetadata.video_id}/frame/${currentFrame}`
    : null;

  // Poll Active Job Progress
  useEffect(() => {
    if (!activeJob || ['completed', 'failed', 'cancelled'].includes(activeJob.status)) {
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
  }, [activeJob]);

  // Video Playback Simulation in Editor
  useEffect(() => {
    if (!isPlaying || !videoMetadata) return;
    const interval = setInterval(() => {
      setCurrentFrame((f) => (f + 1) % videoMetadata.total_frames);
    }, 1000 / videoMetadata.fps);
    return () => clearInterval(interval);
  }, [isPlaying, videoMetadata]);

  // Handle Video Upload
  const handleFileUpload = async (file: File) => {
    setErrorMessage(null);
    setActiveJob(null);
    setCleanedFrameUrl(null);
    setPreviewResultUrl(null);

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

      // Jump to middle frame (~30% into video) where logos/watermarks are usually prominent
      const initialFrame = Math.min(data.total_frames - 1, Math.max(0, Math.floor(data.total_frames * 0.35)));
      setCurrentFrame(initialFrame);

      // Check if Gemini watermark exists on middle frame
      await triggerAutoDetect(data, initialFrame);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to upload video');
    }
  };

  // Auto-Detect Watermark
  const triggerAutoDetect = async (meta: VideoMetadata, frameIdx: number = currentFrame) => {
    setIsDetectingGemini(true);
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

      // If no corner Gemini star detected with high confidence, use resolution-adaptive corner candidate
      const w = meta.width;
      const h = meta.height;
      let sz = 48;
      let mr = 96;
      let mb = 96;

      if (w >= 1900 || h >= 1900) {
        sz = 72;
        mr = 108;
        mb = 108;
      } else if (w === 1280 && h === 720) {
        sz = 48;
        mr = 96;
        mb = 96;
      } else if (w === 720 && h === 1280) {
        sz = 48;
        mr = 96;
        mb = 96;
      } else {
        const scale = Math.min(w / 1920.0, h / 1080.0);
        sz = Math.max(24, Math.round(72 * scale));
        mr = Math.max(16, Math.round(108 * scale));
        mb = Math.max(16, Math.round(108 * scale));
      }

      const defaultGeom: MaskGeometry = {
        type: 'rect',
        rect: { x: w - mr - sz, y: h - mb - sz, width: sz, height: sz },
        dilation_px: 2,
        feather_px: 2,
        ghost_suppression: false,
        semi_transparent: true,
      };
      setMaskGeometry(defaultGeom);

      const defaultSettings: ProcessingSettings = {
        ...settings,
        ai_provider: 'reverse_alpha',
        is_gemini_watermark: true,
        reverse_alpha_gain: 1.0,
        reverse_alpha_profile: '96',
      };
      setSettings(defaultSettings);
      await fetchCleanedFramePreview(meta.video_id, frameIdx, defaultGeom, defaultSettings);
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
    sett: ProcessingSettings = settings
  ) => {
    if (!geom.rect) return;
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
  }, [currentFrame]);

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
      // Re-fetch cleaned frame preview on new box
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

  const applyBottomRightPreset = () => {
    if (!videoMetadata) return;
    const w = videoMetadata.width;
    const h = videoMetadata.height;

    let sz = 48;
    let mr = 96;
    let mb = 96;

    if (w >= 1900 || h >= 1900) {
      sz = 72;
      mr = 108;
      mb = 108;
    } else if (w === 1280 && h === 720) {
      sz = 48;
      mr = 96;
      mb = 96;
    } else if (w === 720 && h === 1280) {
      sz = 48;
      mr = 96;
      mb = 96;
    } else {
      const scale = Math.min(w / 1920.0, h / 1080.0);
      sz = Math.max(24, Math.round(72 * scale));
      mr = Math.max(16, Math.round(108 * scale));
      mb = Math.max(16, Math.round(108 * scale));
    }

    const newGeom: MaskGeometry = {
      type: 'rect',
      rect: { x: w - mr - sz, y: h - mb - sz, width: sz, height: sz },
      dilation_px: 2,
      feather_px: 2,
      ghost_suppression: false,
      semi_transparent: true,
    };
    setMaskGeometry(newGeom);
    const newSett: ProcessingSettings = { ...settings, ai_provider: 'reverse_alpha', is_gemini_watermark: true };
    setSettings(newSett);
    fetchCleanedFramePreview(videoMetadata.video_id, currentFrame, newGeom, newSett);
  };

  // Start Full Video Processing
  const handleStartFullProcess = async () => {
    if (!videoMetadata) return;
    setErrorMessage(null);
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

  return (
    <div className="flex flex-col h-screen w-screen bg-[#090d14] text-slate-100 overflow-hidden select-none font-sans">
      {/* Top Header */}
      <header className="h-14 bg-[#0e131f] border-b border-slate-800/80 flex items-center justify-between px-6 shrink-0 shadow-sm z-30">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 via-indigo-500 to-cyan-400 flex items-center justify-center shadow-lg shadow-blue-500/25">
            <Sparkles size={17} className="text-white" />
          </div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-sm font-bold tracking-tight text-white">
              Midyim Gemini Watermark Remover
            </h1>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/20">
              100% Local • Apple Silicon Accelerated
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {videoMetadata && !isJobProcessing && !isJobCompleted && (
            <button
              onClick={() => setIsAdvancedMode(!isAdvancedMode)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                isAdvancedMode
                  ? 'bg-blue-600 text-white border-blue-500 shadow'
                  : 'bg-slate-800/60 text-slate-300 border-slate-700 hover:text-white hover:bg-slate-800'
              }`}
            >
              <SlidersHorizontal size={13} />
              <span>{isAdvancedMode ? 'Simple Mode' : 'Advanced Brush & Masks'}</span>
            </button>
          )}

          <label className="flex items-center gap-1.5 px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-medium text-slate-200 cursor-pointer transition-all shadow">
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
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[#090d14]">
            <div className="max-w-xl w-full p-10 rounded-3xl bg-[#0f1422] border-2 border-dashed border-slate-800 hover:border-blue-500/80 transition-all shadow-2xl flex flex-col items-center gap-5">
              <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-500/10 to-indigo-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shadow-inner">
                <Video size={40} />
              </div>

              <div className="space-y-1.5">
                <h2 className="text-xl font-bold text-white tracking-tight">
                  Upload video to remove watermark
                </h2>
                <p className="text-xs text-slate-400 max-w-sm mx-auto">
                  Works on Gemini watermarks, logos, subtitles, and animated titles with AI multi-frame background recovery.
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
                <span className="flex items-center gap-1">
                  <ShieldCheck size={14} className="text-emerald-400" />
                  100% Local on Mac
                </span>
                <span>•</span>
                <span>MP4, MOV, WebM</span>
                <span>•</span>
                <span>Lossless Audio Copy</span>
              </div>
            </div>
          </div>
        ) : isAdvancedMode ? (
          /* =================================================================== */
          /* 2. ADVANCED MODE: CANVAS EDITOR & EXTENDED SETTINGS                  */
          /* =================================================================== */
          <>
            {activeView === 'editor' ? (
              <CanvasEditor
                frameImageSrc={frameSrc}
                videoWidth={videoMetadata.width}
                videoHeight={videoMetadata.height}
                maskGeometry={maskGeometry}
                onMaskChange={(geom) => setMaskGeometry(geom)}
                activeTool={activeTool}
                setActiveTool={setActiveTool}
                brushRadius={brushRadius}
                setBrushRadius={setBrushRadius}
              />
            ) : (
              <ComparisonSlider
                originalSrc={frameSrc || ''}
                resultSrc={cleanedFrameUrl || previewResultUrl || frameSrc || ''}
                width={videoMetadata.width}
                height={videoMetadata.height}
              />
            )}

            <SettingsPanel
              maskGeometry={maskGeometry}
              onMaskChange={(geom) => setMaskGeometry(geom)}
              settings={settings}
              onSettingsChange={(sett) => setSettings(sett)}
              estimation={estimation}
              onRefreshEstimate={() => {}}
              onGeneratePreview={() => {}}
              onStartFullProcess={handleStartFullProcess}
              isProcessing={isJobProcessing}
              isPreviewing={isPreviewing}
              onTemplateUpload={() => {}}
              hasTemplate={false}
              onAutoDetectGemini={() => triggerAutoDetect(videoMetadata)}
              isDetectingGemini={isDetectingGemini}
              geminiDetectInfo={geminiDetectInfo}
            />
          </>
        ) : (
          /* =================================================================== */
          /* 3. SIMPLE INTERFACE: SCRUBBABLE PLAYER + CLICK & DRAG SELECTION     */
          /* =================================================================== */
          <div className="flex-1 flex flex-col items-center justify-center p-6 max-w-4xl mx-auto w-full overflow-y-auto">
            {/* COMPLETED STATE: PLAY CLEANED VIDEO & DOWNLOAD */}
            {isJobCompleted && activeJob ? (
              <div className="w-full bg-[#0f1422] border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col items-center gap-5">
                <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-full">
                  <CheckCircle2 size={16} />
                  <span>Watermark Removed Successfully!</span>
                </div>

                {/* Cleaned Video Player */}
                <div className="w-full max-w-2xl aspect-video rounded-xl overflow-hidden bg-black border border-slate-800 shadow-xl">
                  <video
                    src={`/api/job/${activeJob.job_id}/download`}
                    controls
                    autoPlay
                    loop
                    className="w-full h-full object-contain"
                  />
                </div>

                {/* Action Buttons */}
                <div className="flex items-center gap-2.5 w-full max-w-lg pt-2">
                  <button
                    onClick={handleDownload}
                    className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer"
                  >
                    <Download size={17} />
                    <span>Download Clean Video</span>
                  </button>

                  <button
                    onClick={() => setActiveJob(null)}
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
            ) : isJobProcessing && activeJob ? (
              /* PROCESSING STATE: LIVE PROGRESS BAR */
              <div className="w-full max-w-xl bg-[#0f1422] border border-slate-800 rounded-2xl p-8 shadow-2xl flex flex-col items-center gap-6 text-center">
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
                      <span className="text-emerald-400">{activeJob.progress.fps_speed} FPS</span>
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
              /* READY STATE: INTERACTIVE VIDEO FRAME + 1-CLICK REMOVE */
              <div className="w-full max-w-3xl bg-[#0f1422] border border-slate-800 rounded-2xl p-6 shadow-2xl flex flex-col gap-4">
                {/* Header with Mode Tabs */}
                <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-blue-500/10 text-blue-400">
                      <FileVideo size={18} />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-white tracking-tight truncate max-w-xs">
                        {videoMetadata.filename}
                      </h3>
                      <p className="text-[11px] font-mono text-slate-400">
                        {videoMetadata.width}×{videoMetadata.height} • {videoMetadata.fps} FPS • {videoMetadata.duration.toFixed(1)}s
                      </p>
                    </div>
                  </div>

                  {/* Mode Tabs */}
                  <div className="flex items-center bg-[#090d16] p-1 rounded-xl border border-slate-800">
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

                {/* Status & Instructions */}
                {removalMode === 'auto_gemini' ? (
                  <div className="flex flex-col gap-2">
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

                    {/* Removal Strength / Alpha Tuning Slider */}
                    <div className="px-3.5 py-2 bg-[#090d18] border border-blue-900/40 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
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
                  <div className="px-3.5 py-2 bg-indigo-950/20 border border-indigo-800/30 rounded-xl flex items-center justify-between text-xs text-slate-300">
                    <div className="flex items-center gap-2">
                      <MousePointer size={14} className="text-indigo-400 shrink-0" />
                      <span>Click and drag on the video to select the unwanted area/title.</span>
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
                )}

                {/* Interactive Video Frame / Comparison Viewer */}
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
                      originalSrc={frameSrc || ''}
                      resultSrc={cleanedFrameUrl}
                      width={videoMetadata.width}
                      height={videoMetadata.height}
                    />
                  ) : (
                    <img
                      src={frameSrc || ''}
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

                {/* Scrubbable Timeline Bar */}
                <div className="flex items-center gap-3 bg-[#0a0e17] p-2 rounded-xl border border-slate-800">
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

                {/* Big 1-Click Action Button */}
                <div className="pt-2 flex flex-col items-center gap-2.5">
                  <button
                    onClick={handleStartFullProcess}
                    disabled={isJobProcessing || !maskGeometry.rect}
                    className="w-full py-3.5 px-6 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-500 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2.5 shadow-xl shadow-blue-600/30 hover:shadow-blue-600/50 transition-all cursor-pointer transform hover:-translate-y-0.5 active:translate-y-0"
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
                    <span>Hardware Accelerated VideoToolbox • Lossless Audio Preserved</span>
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
