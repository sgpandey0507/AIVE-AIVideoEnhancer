import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Upload,
  Sparkles,
  Maximize2,
  Monitor,
  Cpu,
  ShieldCheck,
  FileVideo,
  Loader2,
  X,
  Play,
  Layers,
  Activity,
  Zap,
  CheckCircle2,
  Scan
} from 'lucide-react';

export interface UploadProgressState {
  isUploading: boolean;
  fileName: string;
  loadedBytes: number;
  totalBytes: number;
  percentage: number;
  stage: 'uploading' | 'processing' | 'done' | string;
  message: string;
}

export interface HiTechLandingProps {
  uploadProgress: UploadProgressState;
  onFilesUpload: (files: File[]) => void;
  onCancelUpload: () => void;
  brandLogoSrc: string;
  resolvedTheme: 'light' | 'dark';
  formatBytes: (bytes: number) => string;
}

/* =================================================================== */
/* 1. INTERACTIVE CYBER PARTICLE CANVAS                                */
/* =================================================================== */
interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  baseAlpha: number;
}

const CyberParticleCanvas: React.FC<{ theme: 'light' | 'dark' }> = ({ theme }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mouseRef = useRef<{ x: number; y: number; active: boolean }>({ x: -1000, y: -1000, active: false });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let width = (canvas.width = canvas.parentElement?.clientWidth || window.innerWidth);
    let height = (canvas.height = canvas.parentElement?.clientHeight || window.innerHeight);

    const handleResize = () => {
      if (!canvas) return;
      width = canvas.width = canvas.parentElement?.clientWidth || window.innerWidth;
      height = canvas.height = canvas.parentElement?.clientHeight || window.innerHeight;
    };

    window.addEventListener('resize', handleResize);

    // Reduced motion check
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Create particle network (scaled based on screen width)
    const particleCount = Math.min(75, Math.max(35, Math.floor(width / 22)));
    const particles: Particle[] = [];

    for (let i = 0; i < particleCount; i++) {
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * (prefersReducedMotion ? 0 : 0.45),
        vy: (Math.random() - 0.5) * (prefersReducedMotion ? 0 : 0.45),
        radius: Math.random() * 1.6 + 0.8,
        alpha: Math.random() * 0.5 + 0.3,
        baseAlpha: Math.random() * 0.5 + 0.3
      });
    }

    const isLight = theme === 'light';
    const nodeColor = isLight ? 'rgba(2, 132, 199, ' : 'rgba(56, 189, 248, ';
    const linkColor = isLight ? 'rgba(2, 132, 199, ' : 'rgba(56, 189, 248, ';
    const maxDist = 115;
    const mouseRadius = 140;

    let lastTime = performance.now();

    const render = (currentTime: number) => {
      const dt = Math.min(2, (currentTime - lastTime) / 16.67);
      lastTime = currentTime;

      ctx.clearRect(0, 0, width, height);

      const mouse = mouseRef.current;

      // Update and draw particles
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        if (!prefersReducedMotion) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;

          // Bounce off bounds
          if (p.x < 0) { p.x = 0; p.vx *= -1; }
          else if (p.x > width) { p.x = width; p.vx *= -1; }
          if (p.y < 0) { p.y = 0; p.vy *= -1; }
          else if (p.y > height) { p.y = height; p.vy *= -1; }

          // Mouse interaction (gentle repulsion)
          if (mouse.active) {
            const dx = p.x - mouse.x;
            const dy = p.y - mouse.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < mouseRadius && dist > 0) {
              const force = (1 - dist / mouseRadius) * 0.8;
              p.x += (dx / dist) * force * 3;
              p.y += (dy / dist) * force * 3;
            }
          }
        }

        // Draw particle dot
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = `${nodeColor}${p.alpha})`;
        ctx.fill();

        // Connect with nearby particles
        for (let j = i + 1; j < particles.length; j++) {
          const p2 = particles[j];
          const dx = p.x - p2.x;
          const dy = p.y - p2.y;
          const dist = Math.sqrt(dx * dx + dy * dy);

          if (dist < maxDist) {
            const lineAlpha = (1 - dist / maxDist) * (isLight ? 0.2 : 0.24);
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.strokeStyle = `${linkColor}${lineAlpha})`;
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }

        // Connect to mouse pointer if close
        if (mouse.active) {
          const dx = p.x - mouse.x;
          const dy = p.y - mouse.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < mouseRadius) {
            const lineAlpha = (1 - dist / mouseRadius) * (isLight ? 0.35 : 0.4);
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(mouse.x, mouse.y);
            ctx.strokeStyle = `${linkColor}${lineAlpha})`;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }
      }

      if (!prefersReducedMotion) {
        animId = requestAnimationFrame(render);
      }
    };

    if (prefersReducedMotion) {
      render(performance.now());
    } else {
      animId = requestAnimationFrame(render);
    }

    const handleMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      mouseRef.current = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        active: true
      };
    };

    const handleMouseLeave = () => {
      mouseRef.current.active = false;
    };

    window.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, [theme]);

  return <canvas ref={canvasRef} className="hitech-canvas-overlay" aria-hidden="true" />;
};

/* =================================================================== */
/* 2. HOLOGRAPHIC AI VIDEO MOTION GRAPHIC VISUALIZER                   */
/* =================================================================== */
const HolographicVisualizer: React.FC = () => {
  const [sliderPos, setSliderPos] = useState<number>(50);
  const [isManual, setIsManual] = useState<boolean>(false);
  const frameRef = useRef<HTMLDivElement | null>(null);

  // Auto-scan oscillation when not manually scrubbing
  useEffect(() => {
    if (isManual) return;
    let startTime = performance.now();
    let animId: number;

    const animate = (time: number) => {
      const elapsed = (time - startTime) / 1000;
      // Smoothly sweep across canvas, thoroughly covering the watermarked circle at 75%
      const val = 52 + Math.sin(elapsed * 1.35) * 35;
      setSliderPos(val);
      animId = requestAnimationFrame(animate);
    };

    animId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animId);
  }, [isManual]);

  const handlePointerDown = (e: React.PointerEvent) => {
    setIsManual(true);
    handlePointerMove(e);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isManual && e.buttons === 0) return;
    if (!frameRef.current) return;
    const rect = frameRef.current.getBoundingClientRect();
    const x = Math.max(10, Math.min(rect.width - 10, e.clientX - rect.left));
    const pct = (x / rect.width) * 100;
    setSliderPos(pct);
  };

  const handlePointerUp = () => {
    // Return to auto-scan after 3 seconds of inactivity
    const timer = setTimeout(() => setIsManual(false), 3000);
    return () => clearTimeout(timer);
  };

  return (
    <div className="hitech-visualizer-card" aria-label="Interactive AI Video Enhancement Demo">
      {/* Top HUD Status Bar */}
      <div className="hitech-hud-header">
        <div className="hitech-hud-tag">
          <span className="hitech-live-dot" />
          <span>NEURAL SCANNER // ACTIVE</span>
        </div>
        <div className="hitech-hud-metrics">
          <span>LATENCY: 12ms</span>
          <span>FPS: 60.0</span>
          <span className="hidden sm:inline">ARTIFACTS: RESOLVED (99.8%)</span>
        </div>
      </div>

      {/* Main Holographic Video Preview Stage */}
      <div
        ref={frameRef}
        className="hitech-stage-frame cursor-ew-resize"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        {/* Enhanced Side (Full Background - 4K Crisp Horizon) */}
        <div className="hitech-demo-art">
          <div className="hitech-art-mesh" />
          <div className="hitech-art-sun">
            <div className="hitech-art-sun-glow" />
          </div>
          <div className="hitech-art-horizon" />

          {/* Clean 4K Telemetry Badge (Visible on the right side) */}
          <div className="hitech-clean-target">
            <CheckCircle2 size={13} className="text-emerald-400" />
            <span>4K HDR10 · RESTORED</span>
          </div>
        </div>

        {/* Raw Side (Clipped to Slider Width - Watermarked 720p) */}
        <div
          className="hitech-split-raw"
          style={{ width: `${sliderPos}%` }}
        >
          <div className="hitech-demo-art" style={{ width: frameRef.current?.clientWidth || '100%' }}>
            <div className="hitech-art-mesh" style={{ filter: 'contrast(0.85) brightness(0.88)' }} />
            <div className="hitech-art-sun">
              <div className="hitech-art-sun-glow" style={{ filter: 'blur(8px) contrast(0.8)' }} />
              <div className="hitech-sun-target-reticle" aria-hidden="true" />
              {/* Embedded Gemini Watermark hint inside the circle */}
              <div className="hitech-gemini-watermark-hint" aria-hidden="true">
                <svg viewBox="0 0 100 100" className="hitech-gemini-star-svg">
                  <defs>
                    <linearGradient id="hitechGeminiGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#ffffff" stopOpacity="0.92" />
                      <stop offset="45%" stopColor="#e0e7ff" stopOpacity="0.82" />
                      <stop offset="100%" stopColor="#93c5fd" stopOpacity="0.70" />
                    </linearGradient>
                    <filter id="hitechGeminiGlow" x="-30%" y="-30%" width="160%" height="160%">
                      <feGaussianBlur stdDeviation="1.8" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                  </defs>
                  {/* Primary 4-pointed Gemini watermark star */}
                  <path
                    d="M 50 6 C 50 34 66 50 94 50 C 66 50 50 66 50 94 C 50 66 34 50 6 50 C 34 50 50 34 50 6 Z"
                    fill="url(#hitechGeminiGrad)"
                    filter="url(#hitechGeminiGlow)"
                  />
                  {/* Secondary subtle Gemini satellite sparkle */}
                  <path
                    d="M 80 14 C 80 23 85 27 94 27 C 85 27 80 31 80 40 C 80 31 75 27 66 27 C 75 27 80 23 80 14 Z"
                    fill="url(#hitechGeminiGrad)"
                    opacity="0.82"
                  />
                </svg>
              </div>
            </div>
            <div className="hitech-art-horizon" style={{ filter: 'brightness(0.8)' }} />

            {/* Scanlines & compression noise */}
            <div className="hitech-raw-overlay" />

            {/* Faux Watermark Overlay Target */}
            <div className="hitech-watermark-target">
              <Scan size={13} className="text-rose-400 animate-spin" />
              <span>ARTIFACT DETECTED</span>
            </div>
          </div>
        </div>

        {/* Dynamic Laser Scanline */}
        <div
          className="hitech-scanline-laser"
          style={{ left: `${sliderPos}%` }}
        >
          <div className="hitech-laser-glow-pill">
            AI SCAN
          </div>
        </div>
      </div>

      {/* Bottom Telemetry HUD Bar */}
      <div className="hitech-hud-footer">
        <div className="flex items-center gap-3">
          <div className="hitech-equalizer-wrap" title="Neural Activity Stream">
            <div className="hitech-eq-bar" />
            <div className="hitech-eq-bar" />
            <div className="hitech-eq-bar" />
            <div className="hitech-eq-bar" />
            <div className="hitech-eq-bar" />
            <div className="hitech-eq-bar" />
          </div>
          <span className="text-[10px] text-slate-400">
            {isManual ? 'Scrubbing Mode' : 'Continuous Neural Scan'}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-sky-400 font-mono">
          <span>RAW 720p SDR</span>
          <span className="text-slate-500">➔</span>
          <strong className="text-emerald-400">4K HDR10 10-BIT</strong>
        </div>
      </div>
    </div>
  );
};

/* =================================================================== */
/* 3. MAIN COMPONENT: HITECH LANDING PAGE                              */
/* =================================================================== */
export const HiTechLanding: React.FC<HiTechLandingProps> = ({
  uploadProgress,
  onFilesUpload,
  onCancelUpload,
  brandLogoSrc,
  resolvedTheme,
  formatBytes
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onFilesUpload(Array.from(e.target.files));
    }
  };

  return (
    <div className="hitech-landing-container">
      {/* 1. Cyber Grid & Glowing Orbs Background */}
      <div className="hitech-cyber-grid" aria-hidden="true" />
      <div className="hitech-ambient-orb hitech-orb-1" aria-hidden="true" />
      <div className="hitech-ambient-orb hitech-orb-2" aria-hidden="true" />
      <div className="hitech-ambient-orb hitech-orb-3" aria-hidden="true" />

      {/* 2. Interactive Particle Network Canvas */}
      <CyberParticleCanvas theme={resolvedTheme} />

      {/* 3. Hero Section (Left Copy + Motion Graphic Demo, Right Upload Cockpit) */}
      <div className="hitech-hero-grid">
        {/* Left Column: Hero Copy & Holographic Visualizer */}
        <div className="flex flex-col gap-4">
          <div className="hitech-eyebrow">
            <span className="hitech-live-dot" />
            <span>AIVE // V4.2 NEURAL RESTORATION CORE</span>
          </div>

          <h1 className="hitech-hero-heading">
            Enhance AI Video Into <br />
            <span className="hitech-gradient-text">Cinema-Grade 4K HDR</span>
          </h1>

          <p className="hitech-hero-subtext">
            Eliminate hardcoded overlays, logos, and compression artifacts with zero temporal ghosting.
            Upscale 720p/1080p footage up to 3840×2160 UHD and re-master in 10-bit HDR10 color.
          </p>

          <div className="hitech-capabilities" aria-label="Core Capabilities">
            <span className="hitech-cap-pill">
              <Sparkles size={13} className="text-sky-400" />
              <span>Smart Inpainting <strong>Zero Ghosting</strong></span>
            </span>
            <span className="hitech-cap-pill">
              <Maximize2 size={13} className="text-blue-400" />
              <span>Neural <strong>4K UHD</strong> Upscaling</span>
            </span>
            <span className="hitech-cap-pill">
              <Monitor size={13} className="text-violet-400" />
              <span><strong>HDR10</strong> 10-Bit Color</span>
            </span>
            <span className="hitech-cap-pill">
              <ShieldCheck size={13} className="text-emerald-400" />
              <span><strong>WebGPU</strong> Private Mode</span>
            </span>
          </div>

          {/* Holographic Motion Graphic Visualizer */}
          <HolographicVisualizer />
        </div>

        {/* Right Column: Sci-Fi Upload Cockpit */}
        <div className="hitech-upload-cockpit" aria-label="Upload Video Section">
          {/* Rotating Border Beam */}
          <div className="hitech-cockpit-beam" aria-hidden="true" />

          {/* Corner Reticles */}
          <div className="hitech-reticle hitech-reticle-tl" aria-hidden="true" />
          <div className="hitech-reticle hitech-reticle-tr" aria-hidden="true" />
          <div className="hitech-reticle hitech-reticle-bl" aria-hidden="true" />
          <div className="hitech-reticle hitech-reticle-br" aria-hidden="true" />

          {uploadProgress.isUploading ? (
            /* Upload Progress Telemetry View */
            <div className="w-full flex flex-col items-center justify-center gap-5 py-4 animate-in fade-in duration-200">
              <div className="w-18 h-18 rounded-2xl bg-blue-500/15 border border-blue-500/40 flex items-center justify-center text-blue-400 shadow-lg shadow-blue-500/20">
                <FileVideo size={36} className="animate-pulse" />
              </div>

              <div className="space-y-1.5 text-center w-full">
                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-sky-400 flex items-center justify-center gap-1.5">
                  <span className="hitech-live-dot" />
                  <span>{uploadProgress.stage === 'processing' ? 'Processing on Server Engine' : 'Ingesting Video Stream'}</span>
                </div>
                <h3 className="text-base font-bold truncate max-w-xs mx-auto" title={uploadProgress.fileName}>
                  {uploadProgress.fileName}
                </h3>
                <p className="text-xs text-slate-400 font-mono">
                  {formatBytes(uploadProgress.totalBytes)}
                </p>
              </div>

              <div className="w-full space-y-2.5">
                <div className="flex items-center justify-between text-xs px-1 font-mono">
                  <span className="text-slate-400 font-medium flex items-center gap-1.5">
                    {uploadProgress.stage === 'processing' ? (
                      <>
                        <Loader2 size={13} className="animate-spin text-sky-400" />
                        <span>Inspecting streams &amp; metadata…</span>
                      </>
                    ) : (
                      <span>{formatBytes(uploadProgress.loadedBytes)} / {formatBytes(uploadProgress.totalBytes)}</span>
                    )}
                  </span>
                  <span className="text-xl font-extrabold text-sky-400">
                    {uploadProgress.percentage}%
                  </span>
                </div>

                <div className="w-full h-3.5 bg-slate-800/80 rounded-full overflow-hidden p-0.5 border border-sky-500/30 shadow-inner">
                  <div
                    className={`h-full rounded-full transition-all duration-150 ease-out shadow-sm ${
                      uploadProgress.stage === 'processing'
                        ? 'bg-gradient-to-r from-blue-500 via-sky-400 to-teal-400 animate-pulse'
                        : 'bg-gradient-to-r from-blue-600 via-sky-500 to-emerald-400'
                    }`}
                    style={{ width: `${Math.max(5, uploadProgress.percentage)}%` }}
                  />
                </div>

                <p className="text-[11px] text-slate-400 text-center truncate pt-1">
                  {uploadProgress.message}
                </p>
              </div>

              <button
                type="button"
                onClick={onCancelUpload}
                className="px-4 py-1.5 rounded-lg border border-rose-500/30 hover:border-rose-500/60 hover:bg-rose-500/10 text-rose-400 text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm"
              >
                <X size={13} />
                <span>Cancel Upload</span>
              </button>
            </div>
          ) : (
            /* Ready to Upload State */
            <>
              {/* Brand Logo */}
              <div className="flex items-center justify-center w-full">
                <img
                  key={resolvedTheme}
                  src={brandLogoSrc}
                  alt="AIVE — AI Video Enhancer"
                  className="h-12 sm:h-14 w-auto max-w-[280px] object-contain"
                />
              </div>

              {/* Pulsing Core Reactor */}
              <div className="hitech-pulse-core" aria-hidden="true">
                <div className="hitech-reactor-ring hitech-reactor-ring-1" />
                <div className="hitech-reactor-ring hitech-reactor-ring-2" />
                <div className="hitech-reactor-ring hitech-reactor-ring-3" />
                <div className="hitech-core-icon-node">
                  <Upload size={26} />
                </div>
              </div>

              {/* Dropzone Headline */}
              <div className="space-y-1.5">
                <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight hitech-cockpit-title">
                  Drop Your Video to Enhance
                </h2>
                <p className="text-xs sm:text-sm hitech-cockpit-subtitle max-w-sm mx-auto leading-relaxed">
                  Fast hardware-accelerated processing. Clean up to 6 videos at once.
                </p>
              </div>

              {/* Primary Upload CTA Button */}
              <div className="flex flex-col items-center gap-3 w-full">
                <label className="hitech-cta-button aive-shimmer-btn">
                  <Upload size={18} />
                  <span>Choose Videos (up to 6)</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>

                <div className="text-[11px] text-slate-400 font-medium">
                  or drag &amp; drop video files anywhere
                </div>
              </div>

              {/* Supported Format Pills */}
              <div className="hitech-formats-row" aria-label="Supported Video Formats">
                <span className="hitech-format-chip">MP4 (H.264 / HEVC)</span>
                <span className="hitech-format-chip">MOV (ProRes)</span>
                <span className="hitech-format-chip">WebM (VP9/AV1)</span>
                <span className="hitech-format-chip">MKV</span>
              </div>

              {/* Batch Processing Tag */}
              <div className="hitech-batch-callout">
                <Zap size={13} />
                <span>Concurrent Batch Processing (Up to 6 Videos)</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 4. Core Technology Pillars Grid */}
      <div className="hitech-features-grid" aria-label="Key Technologies">
        {/* Card 1 */}
        <div className="hitech-feature-card" style={{ '--card-glow': '#38bdf8' } as React.CSSProperties}>
          <div className="hitech-card-glow-line" />
          <div className="flex items-center justify-between">
            <div className="hitech-card-icon-wrap">
              <Sparkles size={20} />
            </div>
            <span className="hitech-card-badge">TEMPORAL FLOW</span>
          </div>
          <h3 className="hitech-card-title">Neural Artifact Eradication</h3>
          <p className="hitech-card-desc">
            Multi-frame temporal inpainting eliminates overlays, logos, timestamps, and subtitles with zero ghosting or edge flicker.
          </p>
        </div>

        {/* Card 2 */}
        <div className="hitech-feature-card" style={{ '--card-glow': '#60a5fa' } as React.CSSProperties}>
          <div className="hitech-card-glow-line" />
          <div className="flex items-center justify-between">
            <div className="hitech-card-icon-wrap">
              <Maximize2 size={20} />
            </div>
            <span className="hitech-card-badge">UP TO 3840×2160</span>
          </div>
          <h3 className="hitech-card-title">4K Ultra Super-Resolution</h3>
          <p className="hitech-card-desc">
            Edge-directed tensor scaling reconstructs lost micro-textures, facial geometry, and sharp details from 720p/1080p.
          </p>
        </div>

        {/* Card 3 */}
        <div className="hitech-feature-card" style={{ '--card-glow': '#a855f7' } as React.CSSProperties}>
          <div className="hitech-card-glow-line" />
          <div className="flex items-center justify-between">
            <div className="hitech-card-icon-wrap">
              <Monitor size={20} />
            </div>
            <span className="hitech-card-badge">BT.2020 10-BIT</span>
          </div>
          <h3 className="hitech-card-title">Cinema HDR10 Mastering</h3>
          <p className="hitech-card-desc">
            Transforms 8-bit SDR into 10-bit Rec.2100 PQ dynamic range with wide color gamut and up to 1400 nits peak luminance.
          </p>
        </div>

        {/* Card 4 */}
        <div className="hitech-feature-card" style={{ '--card-glow': '#34d399' } as React.CSSProperties}>
          <div className="hitech-card-glow-line" />
          <div className="flex items-center justify-between">
            <div className="hitech-card-icon-wrap">
              <Cpu size={20} />
            </div>
            <span className="hitech-card-badge">DUAL ENGINE</span>
          </div>
          <h3 className="hitech-card-title">Native &amp; WebGPU Engines</h3>
          <p className="hitech-card-desc">
            Choose client-side WebGPU for 100% private in-browser processing, or native server acceleration via VideoToolbox/CUDA.
          </p>
        </div>
      </div>

      {/* 5. Live Telemetry Status Ticker */}
      <div className="hitech-system-ticker">
        <div className="hitech-ticker-item">
          <span className="hitech-status-online" />
          <span>SERVER CLUSTER: <strong>ONLINE</strong></span>
        </div>
        <div className="hitech-ticker-item">
          <span className="hitech-status-online" />
          <span>WEBGPU ENGINE: <strong>READY</strong></span>
        </div>
        <div className="hitech-ticker-item">
          <ShieldCheck size={13} className="text-emerald-400" />
          <span>PRIVACY: <strong>ZERO UNNECESSARY LOGGING</strong></span>
        </div>
        <div className="hitech-ticker-item hidden md:flex">
          <Activity size={13} className="text-sky-400" />
          <span>COMPATIBLE: <strong>SORA · RUNWAY · LUMA · KLING · MINIMAX</strong></span>
        </div>
      </div>
    </div>
  );
};
