import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ZoomIn, Lock, Unlock, X } from 'lucide-react';

interface MagnifierLoupeProps {
  active: boolean;
  onToggle: () => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  imageSrc: string;
  sourceWidth: number;
  sourceHeight: number;
  targetRect?: { x: number; y: number; width: number; height: number };
  containerRef: React.RefObject<HTMLDivElement | null>;
}

export const MagnifierLoupe: React.FC<MagnifierLoupeProps> = ({
  active,
  onToggle,
  zoom,
  onZoomChange,
  imageSrc,
  sourceWidth,
  sourceHeight,
  targetRect,
  containerRef,
}) => {
  const [mousePos, setMousePos] = useState<{ x: number; y: number } | null>(null);
  const [isLockedToROI, setIsLockedToROI] = useState<boolean>(false);
  const LOUPE_DIAMETER = 150; // pixels

  useEffect(() => {
    if (!active || !containerRef.current) return;
    const container = containerRef.current;

    const handleMouseMove = (e: MouseEvent) => {
      if (isLockedToROI) return;
      const rect = container.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
        setMousePos({ x, y });
      } else {
        setMousePos(null);
      }
    };

    const handleMouseLeave = () => {
      if (!isLockedToROI) setMousePos(null);
    };

    container.addEventListener('mousemove', handleMouseMove);
    container.addEventListener('mouseleave', handleMouseLeave);
    return () => {
      container.removeEventListener('mousemove', handleMouseMove);
      container.removeEventListener('mouseleave', handleMouseLeave);
    };
  }, [active, isLockedToROI, containerRef]);

  // If locked to watermark ROI, calculate center in container coordinates
  useEffect(() => {
    if (isLockedToROI && targetRect && containerRef.current && sourceWidth > 0 && sourceHeight > 0) {
      const rect = containerRef.current.getBoundingClientRect();
      const centerX = ((targetRect.x + targetRect.width / 2) / sourceWidth) * rect.width;
      const centerY = ((targetRect.y + targetRect.height / 2) / sourceHeight) * rect.height;
      setMousePos({ x: centerX, y: centerY });
    }
  }, [isLockedToROI, targetRect, sourceWidth, sourceHeight, containerRef]);

  if (!active) {
    return (
      <button
        type="button"
        onClick={onToggle}
        className="px-2.5 py-1 text-xs rounded-lg font-semibold bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
        title="Open Inspection Magnifier (2x / 3x / 4x)"
      >
        <ZoomIn size={13} className="text-cyan-400" />
        <span>Loupe (Zoom)</span>
      </button>
    );
  }

  // Calculate background position for magnifying
  let bgPosX = 0;
  let bgPosY = 0;
  let containerW = 800;
  let containerH = 450;

  if (containerRef.current) {
    containerW = containerRef.current.clientWidth || 800;
    containerH = containerRef.current.clientHeight || 450;
  }

  if (mousePos) {
    const normX = mousePos.x / containerW;
    const normY = mousePos.y / containerH;
    bgPosX = normX * containerW * zoom - LOUPE_DIAMETER / 2;
    bgPosY = normY * containerH * zoom - LOUPE_DIAMETER / 2;
  }

  return (
    <>
      {/* Floating Toolbar Pill */}
      <div className="flex items-center gap-1.5 bg-[#0d121d]/90 backdrop-blur-md border border-cyan-500/40 px-2.5 py-1 rounded-xl shadow-lg z-30 animate-in fade-in duration-150">
        <div className="flex items-center gap-1 text-cyan-300 font-bold text-xs mr-1">
          <ZoomIn size={13} />
          <span>Loupe</span>
        </div>

        {/* Zoom selector */}
        <div className="flex items-center bg-white/5 p-0.5 rounded-lg border border-white/10 text-[10px] font-mono">
          {[2, 3, 4].map((z) => (
            <button
              key={z}
              type="button"
              onClick={() => onZoomChange(z)}
              className={`px-1.5 py-0.5 rounded font-bold transition-all cursor-pointer ${
                zoom === z
                  ? 'bg-cyan-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {z}x
            </button>
          ))}
        </div>

        {/* Lock to Watermark Button */}
        {targetRect && (
          <button
            type="button"
            onClick={() => {
              setIsLockedToROI(!isLockedToROI);
              if (!isLockedToROI && containerRef.current && sourceWidth > 0 && sourceHeight > 0) {
                const rect = containerRef.current.getBoundingClientRect();
                const cx = ((targetRect.x + targetRect.width / 2) / sourceWidth) * rect.width;
                const cy = ((targetRect.y + targetRect.height / 2) / sourceHeight) * rect.height;
                setMousePos({ x: cx, y: cy });
              }
            }}
            className={`px-2 py-0.5 text-[10px] font-semibold rounded-md border transition-all cursor-pointer flex items-center gap-1 ${
              isLockedToROI
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-white/5 hover:bg-white/10 text-slate-300 border-white/10'
            }`}
            title="Lock Loupe directly onto the target overlay"
          >
            {isLockedToROI ? <Lock size={10} /> : <Unlock size={10} />}
            <span>Lock Target ROI</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggle}
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors ml-0.5 cursor-pointer"
          title="Close Loupe"
        >
          <X size={12} />
        </button>
      </div>

      {/* Circular Floating Magnifier Lens */}
      {mousePos && containerRef.current && createPortal(
        <div
          className="pointer-events-none absolute z-40 rounded-full border-2 border-cyan-400 shadow-[0_0_25px_rgba(34,211,238,0.55)] overflow-hidden transition-opacity duration-100"
          style={{
            width: `${LOUPE_DIAMETER}px`,
            height: `${LOUPE_DIAMETER}px`,
            left: `${mousePos.x - LOUPE_DIAMETER / 2}px`,
            top: `${mousePos.y - LOUPE_DIAMETER / 2}px`,
            backgroundImage: `url(${imageSrc})`,
            backgroundRepeat: 'no-repeat',
            backgroundSize: `${containerW * zoom}px ${containerH * zoom}px`,
            backgroundPosition: `-${bgPosX}px -${bgPosY}px`,
          }}
        >
          {/* Subtle Crosshairs */}
          <div className="absolute inset-0 flex items-center justify-center opacity-40">
            <div className="w-full h-[1px] bg-cyan-400" />
            <div className="h-full w-[1px] bg-cyan-400 absolute" />
          </div>

          {/* Central Target Ring */}
          <div className="absolute inset-0 m-auto w-6 h-6 rounded-full border border-cyan-400/60 opacity-60" />

          {/* Floating Zoom Label Badge */}
          <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-sm border border-cyan-400/40 text-[9px] font-mono font-bold text-cyan-300">
            {zoom}.0x ZOOM
          </div>
        </div>,
        containerRef.current
      )}
    </>
  );
};
