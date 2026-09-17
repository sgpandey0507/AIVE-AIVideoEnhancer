import React, { useState, useRef } from 'react';

interface ComparisonSliderProps {
  originalSrc: string;
  resultSrc: string;
  width: number;
  height: number;
}

export const ComparisonSlider: React.FC<ComparisonSliderProps> = ({
  originalSrc,
  resultSrc,
  width,
  height,
}) => {
  const [sliderPos, setSliderPos] = useState<number>(50); // percentage 0-100
  const [mode, setMode] = useState<'slider' | 'side-by-side'>('slider');
  const containerRef = useRef<HTMLDivElement>(null);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    setSliderPos((x / rect.width) * 100);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[#0b0f17] p-4 select-none">
      <div className="flex items-center justify-between pb-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-slate-200">Result Comparison Preview</span>
          <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono">
            Inpainted
          </span>
        </div>
        <div className="flex items-center gap-1 bg-dark-800 p-1 rounded-lg border border-dark-600">
          <button
            onClick={() => setMode('slider')}
            className={`px-3 py-1 text-xs rounded-md font-medium transition-all ${
              mode === 'slider' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Split Slider
          </button>
          <button
            onClick={() => setMode('side-by-side')}
            className={`px-3 py-1 text-xs rounded-md font-medium transition-all ${
              mode === 'side-by-side' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Side by Side
          </button>
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center overflow-hidden">
        {mode === 'slider' ? (
          <div
            ref={containerRef}
            onMouseMove={handleMouseMove}
            className="relative max-w-full max-h-full aspect-video rounded-lg overflow-hidden border border-dark-700 shadow-2xl cursor-ew-resize select-none"
            style={{ width: `${Math.min(width, 960)}px` }}
          >
            {/* Background: Inpainted Result */}
            <img
              src={resultSrc}
              alt="Inpainted"
              className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            />

            {/* Foreground: Original (clipped by slider) */}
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

            {/* Divider Line */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_10px_rgba(255,255,255,0.8)] pointer-events-none"
              style={{ left: `${sliderPos}%` }}
            >
              <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 bg-white text-dark-900 rounded-full flex items-center justify-center shadow-lg text-xs font-bold">
                ⬌
              </div>
            </div>

            <div className="absolute bottom-3 left-3 bg-black/60 backdrop-blur-md px-2.5 py-1 rounded text-xs font-mono text-white pointer-events-none">
              Original
            </div>
            <div className="absolute bottom-3 right-3 bg-blue-600/80 backdrop-blur-md px-2.5 py-1 rounded text-xs font-mono text-white pointer-events-none">
              Inpainted
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 w-full max-w-5xl">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-mono text-slate-400">Original Frame</span>
              <div className="relative rounded-lg overflow-hidden border border-dark-700 aspect-video bg-black flex items-center justify-center">
                <img src={originalSrc} alt="Original" className="max-w-full max-h-full object-contain" />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-mono text-emerald-400">Inpainted Result</span>
              <div className="relative rounded-lg overflow-hidden border border-emerald-500/30 aspect-video bg-black flex items-center justify-center shadow-lg shadow-emerald-500/10">
                <img src={resultSrc} alt="Inpainted" className="max-w-full max-h-full object-contain" />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
