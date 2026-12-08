import React, { useState, useRef, useEffect } from 'react';
import { MagnifierLoupe } from './MagnifierLoupe';
import { Loader2, Activity, Upload } from 'lucide-react';

interface ComparisonSliderProps {
  originalSrc: string;
  resultSrc: string;
  width: number;
  height: number;
  targetRect?: { x: number; y: number; width: number; height: number };
  lutLabel?: string;
  onChangeVideo?: (file: File) => void;
}

export const ComparisonSlider: React.FC<ComparisonSliderProps> = ({
  originalSrc,
  resultSrc,
  width,
  height,
  targetRect,
  lutLabel,
  onChangeVideo,
}) => {
  const [sliderPos, setSliderPos] = useState<number>(50); // percentage 0-100
  const [mode, setMode] = useState<'slider' | 'side-by-side' | 'delta'>('slider');
  const [isPeekingOriginal, setIsPeekingOriginal] = useState<boolean>(false);
  const [loupeActive, setLoupeActive] = useState<boolean>(false);
  const [loupeZoom, setLoupeZoom] = useState<number>(3);
  const containerRef = useRef<HTMLDivElement>(null);

  // Delta / Difference Heatmap State
  const [deltaCanvasUrl, setDeltaCanvasUrl] = useState<string | null>(null);
  const [isComputingDelta, setIsComputingDelta] = useState<boolean>(false);
  const [deltaStats, setDeltaStats] = useState<{ modifiedPercent: number; maxDelta: number } | null>(null);
  const [deltaBoost, setDeltaBoost] = useState<number>(4);

  const updatePosition = (clientX: number) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    setSliderPos((x / rect.width) * 100);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    updatePosition(e.clientX);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches && e.touches[0]) {
      updatePosition(e.touches[0].clientX);
    }
  };

  // Compute Delta Difference Heatmap
  useEffect(() => {
    if (mode !== 'delta' || !originalSrc || !resultSrc) return;

    let cancelled = false;
    setIsComputingDelta(true);

    const computeDelta = async () => {
      try {
        const loadImage = (src: string): Promise<HTMLImageElement> =>
          new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = (err) => reject(err);
            img.src = src;
          });

        const [imgA, imgB] = await Promise.all([loadImage(originalSrc), loadImage(resultSrc)]);
        if (cancelled) return;

        const w = imgA.naturalWidth || width || 1280;
        const h = imgA.naturalHeight || height || 720;

        const cA = document.createElement('canvas');
        cA.width = w;
        cA.height = h;
        const ctxA = cA.getContext('2d');
        if (!ctxA) return;
        ctxA.drawImage(imgA, 0, 0, w, h);
        const dataA = ctxA.getImageData(0, 0, w, h);

        const cB = document.createElement('canvas');
        cB.width = w;
        cB.height = h;
        const ctxB = cB.getContext('2d');
        if (!ctxB) return;
        ctxB.drawImage(imgB, 0, 0, w, h);
        const dataB = ctxB.getImageData(0, 0, w, h);

        const outData = ctxA.createImageData(w, h);
        const pA = dataA.data;
        const pB = dataB.data;
        const pOut = outData.data;

        let modifiedCount = 0;
        let maxDiffFound = 0;
        const totalPixels = w * h;

        for (let i = 0; i < pA.length; i += 4) {
          const dr = Math.abs(pA[i] - pB[i]);
          const dg = Math.abs(pA[i + 1] - pB[i + 1]);
          const db = Math.abs(pA[i + 2] - pB[i + 2]);
          const diff = Math.max(dr, dg, db);

          if (diff > maxDiffFound) maxDiffFound = diff;

          if (diff > 1) {
            modifiedCount++;
            // Neon cyan / electric blue heatmap
            const intensity = Math.min(255, diff * deltaBoost);
            pOut[i] = Math.min(255, Math.floor(intensity * 0.1));     // R
            pOut[i + 1] = Math.min(255, Math.floor(intensity * 0.95)); // G
            pOut[i + 2] = Math.min(255, Math.floor(intensity * 1.3));  // B
            pOut[i + 3] = 255;
          } else {
            // Subtle dark background reference
            pOut[i] = Math.floor(pB[i] * 0.12);
            pOut[i + 1] = Math.floor(pB[i + 1] * 0.12);
            pOut[i + 2] = Math.floor(pB[i + 2] * 0.12);
            pOut[i + 3] = 255;
          }
        }

        const destCanvas = document.createElement('canvas');
        destCanvas.width = w;
        destCanvas.height = h;
        destCanvas.getContext('2d')?.putImageData(outData, 0, 0);

        if (!cancelled) {
          setDeltaCanvasUrl(destCanvas.toDataURL('image/png'));
          setDeltaStats({
            modifiedPercent: (modifiedCount / totalPixels) * 100,
            maxDelta: maxDiffFound,
          });
        }
      } catch (err) {
        console.warn('[ComparisonSlider] Delta computation error:', err);
      } finally {
        if (!cancelled) setIsComputingDelta(false);
      }
    };

    void computeDelta();

    return () => {
      cancelled = true;
    };
  }, [mode, originalSrc, resultSrc, deltaBoost, width, height]);

  const effectiveLoupeSrc =
    mode === 'delta' && deltaCanvasUrl
      ? deltaCanvasUrl
      : isPeekingOriginal
        ? originalSrc
        : resultSrc;

  return (
    <div className="flex-1 flex flex-col h-full luma-comparison-card bg-[#080c14]/90 p-4 select-none">
      <div className="flex items-center justify-between pb-3 flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold text-white tracking-tight">Result Comparison Preview</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-mono font-semibold border border-emerald-500/30 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            Inpainted
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Magnifier Loupe Inspection Lens */}
          <MagnifierLoupe
            active={loupeActive}
            onToggle={() => setLoupeActive(!loupeActive)}
            zoom={loupeZoom}
            onZoomChange={setLoupeZoom}
            imageSrc={effectiveLoupeSrc}
            sourceWidth={width}
            sourceHeight={height}
            targetRect={targetRect}
            containerRef={containerRef}
          />

          {/* Delta Boost Selector */}
          {mode === 'delta' && (
            <div className="flex items-center gap-1 bg-[#0d121d] px-2 py-1 rounded-lg border border-cyan-500/30 text-xs">
              <span className="text-[10px] font-mono text-cyan-300 mr-1">Boost:</span>
              {[1, 4, 8, 16].map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setDeltaBoost(b)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold transition-all cursor-pointer ${
                    deltaBoost === b
                      ? 'bg-cyan-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {b}x
                </button>
              ))}
            </div>
          )}

          {/* Quick Peek button (only in Split Slider mode) */}
          {mode === 'slider' && (
            <button
              type="button"
              onMouseDown={() => setIsPeekingOriginal(true)}
              onMouseUp={() => setIsPeekingOriginal(false)}
              onMouseLeave={() => setIsPeekingOriginal(false)}
              onTouchStart={() => setIsPeekingOriginal(true)}
              onTouchEnd={() => setIsPeekingOriginal(false)}
              className={`px-2.5 py-1 text-xs rounded-lg font-semibold transition-all border cursor-pointer select-none ${
                isPeekingOriginal
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-md shadow-amber-500/10'
                  : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/10'
              }`}
              title="Press and hold to view the original frame"
            >
              {isPeekingOriginal ? 'Viewing Original…' : 'Hold to Peek Original'}
            </button>
          )}

          {/* View Modes Segmented Control */}
          <div className="flex items-center gap-1 bg-[#0d121d] p-1 rounded-lg border border-white/10">
            <button
              type="button"
              onClick={() => setMode('slider')}
              className={`px-2.5 py-1 text-xs rounded-md font-semibold transition-all cursor-pointer ${
                mode === 'slider' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'
              }`}
            >
              Split Slider
            </button>
            <button
              type="button"
              onClick={() => setMode('side-by-side')}
              className={`px-2.5 py-1 text-xs rounded-md font-semibold transition-all cursor-pointer ${
                mode === 'side-by-side' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'
              }`}
            >
              Side by Side
            </button>
            <button
              type="button"
              onClick={() => setMode('delta')}
              className={`px-2.5 py-1 text-xs rounded-md font-semibold transition-all cursor-pointer flex items-center gap-1 ${
                mode === 'delta' ? 'bg-cyan-600 text-white shadow' : 'text-slate-400 hover:text-white'
              }`}
              title="View bit-level mathematical difference between original and inpainted"
            >
              <Activity size={12} className={mode === 'delta' ? 'text-white' : 'text-cyan-400'} />
              <span>Difference Heatmap</span>
            </button>
          </div>

          {/* Change Video button */}
          {onChangeVideo && (
            <label
              className="luma-comparison-change-video flex items-center gap-1.5 px-3 py-1 text-xs rounded-lg font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-all cursor-pointer shadow-sm select-none border border-blue-500/30"
              title="Change video"
            >
              <Upload size={12} />
              <span>Change Video</span>
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    onChangeVideo(e.target.files[0]);
                  }
                }}
                className="hidden"
              />
            </label>
          )}
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center overflow-hidden">
        {mode === 'slider' ? (
          <div
            ref={containerRef}
            onMouseMove={handleMouseMove}
            onTouchMove={handleTouchMove}
            onTouchStart={handleTouchMove}
            className="relative max-w-full max-h-full aspect-video rounded-xl overflow-hidden border border-white/15 shadow-2xl cursor-ew-resize select-none touch-none group"
            style={{ width: `${Math.min(width, 1080)}px` }}
          >
            {/* Background: Inpainted Result (or Original when peeking) */}
            <img
              src={isPeekingOriginal ? originalSrc : resultSrc}
              alt={isPeekingOriginal ? 'Original' : 'Inpainted'}
              className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            />

            {/* Foreground: Original (clipped by slider) - hidden when peeking original full */}
            {!isPeekingOriginal && (
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ width: `${sliderPos}%` }}
              >
                <img
                  src={originalSrc}
                  alt="Original"
                  className="absolute inset-0 w-full h-full object-contain max-w-none"
                  style={{ width: containerRef.current ? `${containerRef.current.clientWidth}px` : '100%' }}
                />
              </div>
            )}

            {/* Divider Line & Laser Handle */}
            {!isPeekingOriginal && (
              <div
                className="absolute top-0 bottom-0 w-[2px] bg-gradient-to-b from-cyan-400 via-white to-blue-500 shadow-[0_0_12px_rgba(56,189,248,0.9)] pointer-events-none transition-transform"
                style={{ left: `${sliderPos}%` }}
              >
                <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-8 h-8 bg-[#0d121d] border-2 border-cyan-400 text-cyan-300 rounded-full flex items-center justify-center shadow-lg shadow-cyan-500/40 text-xs font-bold transform group-hover:scale-110 transition-transform">
                  ⬌
                </div>
              </div>
            )}

            <div className="absolute bottom-3 left-3 bg-black/70 backdrop-blur-md px-2.5 py-1 rounded-lg text-[11px] font-mono text-white border border-white/10 pointer-events-none shadow">
              Original
            </div>
            <div className="absolute top-3 right-3 bg-blue-600/80 backdrop-blur-md px-2.5 py-1 rounded-lg text-[11px] font-mono text-white border border-blue-400/30 pointer-events-none shadow z-10">
              Enhanced Frame{lutLabel ? ` • LUT (${lutLabel})` : ''}
            </div>
          </div>
        ) : mode === 'side-by-side' ? (
          <div className="grid grid-cols-2 gap-4 w-full max-w-5xl">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-mono font-semibold text-slate-300">Original Frame</span>
              <div className="relative rounded-xl overflow-hidden border border-white/10 aspect-video bg-black flex items-center justify-center shadow-lg">
                <img src={originalSrc} alt="Original" className="max-w-full max-h-full object-contain" />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-mono font-semibold text-emerald-400 flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                Enhanced Frame{lutLabel ? ` • LUT (${lutLabel})` : ''}
              </span>
              <div className="relative rounded-xl overflow-hidden border border-emerald-500/40 aspect-video bg-black flex items-center justify-center shadow-xl shadow-emerald-500/10">
                <img src={resultSrc} alt="Enhanced Frame" className="max-w-full max-h-full object-contain" />
              </div>
            </div>
          </div>
        ) : (
          /* Difference Heatmap Mode */
          <div
            ref={containerRef}
            onMouseMove={handleMouseMove}
            onTouchMove={handleTouchMove}
            onTouchStart={handleTouchMove}
            className="relative max-w-full max-h-full aspect-video rounded-xl overflow-hidden border border-cyan-500/40 shadow-2xl bg-black select-none group flex items-center justify-center"
            style={{ width: `${Math.min(width, 1080)}px` }}
          >
            {isComputingDelta ? (
              <div className="flex flex-col items-center justify-center gap-2 text-cyan-400 text-xs font-mono">
                <Loader2 size={24} className="animate-spin text-cyan-400" />
                <span>Computing pixel delta heatmap…</span>
              </div>
            ) : deltaCanvasUrl ? (
              <img
                src={deltaCanvasUrl}
                alt="Difference Heatmap"
                className="w-full h-full object-contain pointer-events-none"
              />
            ) : null}

            {/* Floating Top-Left Heatmap Stats HUD */}
            {deltaStats && (
              <div className="absolute top-3 left-3 flex items-center gap-2.5 bg-black/85 backdrop-blur-md px-3 py-1.5 rounded-lg border border-cyan-500/30 text-[11px] font-mono shadow-xl pointer-events-none">
                <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>Untouched Frame: {(100 - deltaStats.modifiedPercent).toFixed(1)}%</span>
                </div>
                <span className="text-slate-600">|</span>
                <div className="flex items-center gap-1.5 text-cyan-300 font-semibold">
                  <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
                  <span>Artifact Delta: {deltaStats.modifiedPercent.toFixed(2)}%</span>
                </div>
              </div>
            )}

            {/* Floating Bottom Legend */}
            <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between bg-black/80 backdrop-blur-md px-3 py-1.5 rounded-lg border border-white/10 text-[11px] font-mono pointer-events-none">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1.5 text-slate-400">
                  <span className="w-2.5 h-2.5 rounded bg-black border border-slate-700" />
                  Black = 100% Bit-Preserved
                </span>
                <span className="flex items-center gap-1.5 text-cyan-300 font-semibold">
                  <span className="w-2.5 h-2.5 rounded bg-cyan-400 shadow-[0_0_8px_#22d3ee]" />
                  Neon Cyan = Artifact Eradicated
                </span>
              </div>
              <span className="text-slate-400 text-[10px]">
                Amplified {deltaBoost}x
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

