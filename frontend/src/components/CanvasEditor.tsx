import React, { useRef, useEffect, useState, useCallback } from 'react';
import { MaskGeometry, BrushStroke, RectSelection } from '../types';
import { ZoomIn, ZoomOut, RotateCcw, Square, Brush, Eraser, Pentagon } from 'lucide-react';

interface CanvasEditorProps {
  frameImageSrc: string | null;
  videoWidth: number;
  videoHeight: number;
  maskGeometry: MaskGeometry;
  onMaskChange: (geometry: MaskGeometry) => void;
  activeTool: 'rect' | 'brush' | 'eraser' | 'polygon';
  setActiveTool: (tool: 'rect' | 'brush' | 'eraser' | 'polygon') => void;
  brushRadius: number;
  setBrushRadius: (r: number) => void;
}

export const CanvasEditor: React.FC<CanvasEditorProps> = ({
  frameImageSrc,
  videoWidth,
  videoHeight,
  maskGeometry,
  onMaskChange,
  activeTool,
  setActiveTool,
  brushRadius,
  setBrushRadius,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement>(null); // In-memory offscreen mask

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isDrawing, setIsDrawing] = useState<boolean>(false);
  const [panStart, setPanStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [rectStart, setRectStart] = useState<{ x: number; y: number } | null>(null);
  const [currentRect, setCurrentRect] = useState<RectSelection | null>(null);
  const [currentStroke, setCurrentStroke] = useState<[number, number][]>([]);
  const [polygonPts, setPolygonPts] = useState<[number, number][]>([]);
  const [imgElement, setImgElement] = useState<HTMLImageElement | null>(null);

  // Load Frame Image
  useEffect(() => {
    if (!frameImageSrc) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = frameImageSrc;
    img.onload = () => {
      setImgElement(img);
      // Auto fit zoom on initial load
      if (containerRef.current) {
        const cw = containerRef.current.clientWidth;
        const ch = containerRef.current.clientHeight;
        const scale = Math.min((cw - 40) / img.width, (ch - 40) / img.height, 1);
        setZoom(scale > 0 ? scale : 1);
        setPan({
          x: (cw - img.width * scale) / 2,
          y: (ch - img.height * scale) / 2,
        });
      }
    };
  }, [frameImageSrc]);

  // Sync mask geometry to offscreen canvas
  const redrawMaskCanvas = useCallback(() => {
    if (!videoWidth || !videoHeight) return;
    let mCanvas = maskCanvasRef.current;
    if (!mCanvas) {
      mCanvas = document.createElement('canvas');
      maskCanvasRef.current = mCanvas;
    }
    mCanvas.width = videoWidth;
    mCanvas.height = videoHeight;
    const ctx = mCanvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, videoWidth, videoHeight);

    // Draw Rect
    if (maskGeometry.rect) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(
        maskGeometry.rect.x,
        maskGeometry.rect.y,
        maskGeometry.rect.width,
        maskGeometry.rect.height
      );
    }

    // Draw Polygon
    if (maskGeometry.polygon_points && maskGeometry.polygon_points.length >= 3) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(maskGeometry.polygon_points[0][0], maskGeometry.polygon_points[0][1]);
      for (let i = 1; i < maskGeometry.polygon_points.length; i++) {
        ctx.lineTo(maskGeometry.polygon_points[i][0], maskGeometry.polygon_points[i][1]);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Draw Brush Strokes
    if (maskGeometry.brush_strokes) {
      for (const stroke of maskGeometry.brush_strokes) {
        ctx.strokeStyle = stroke.is_erase ? '#000000' : '#ffffff';
        ctx.fillStyle = stroke.is_erase ? '#000000' : '#ffffff';
        ctx.globalCompositeOperation = stroke.is_erase ? 'destination-out' : 'source-over';
        ctx.lineWidth = stroke.radius * 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (stroke.points.length === 1) {
          ctx.beginPath();
          ctx.arc(stroke.points[0][0], stroke.points[0][1], stroke.radius, 0, Math.PI * 2);
          ctx.fill();
        } else if (stroke.points.length > 1) {
          ctx.beginPath();
          ctx.moveTo(stroke.points[0][0], stroke.points[0][1]);
          for (let i = 1; i < stroke.points.length; i++) {
            ctx.lineTo(stroke.points[i][0], stroke.points[i][1]);
          }
          ctx.stroke();
        }
      }
    }
  }, [maskGeometry, videoWidth, videoHeight]);

  useEffect(() => {
    redrawMaskCanvas();
  }, [redrawMaskCanvas]);

  // Main Render Loop
  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imgElement) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = videoWidth;
    canvas.height = videoHeight;

    // 1. Draw original frame
    ctx.clearRect(0, 0, videoWidth, videoHeight);
    ctx.drawImage(imgElement, 0, 0, videoWidth, videoHeight);

    // 2. Draw active temporary elements
    if (maskCanvasRef.current) {
      // Draw mask overlay with translucent red & outline
      ctx.save();
      // Draw translucent red tint
      ctx.globalAlpha = 0.45;
      const patternCanvas = document.createElement('canvas');
      patternCanvas.width = videoWidth;
      patternCanvas.height = videoHeight;
      const pCtx = patternCanvas.getContext('2d');
      if (pCtx) {
        pCtx.drawImage(maskCanvasRef.current, 0, 0);
        pCtx.globalCompositeOperation = 'source-in';
        pCtx.fillStyle = '#ef4444'; // Red
        pCtx.fillRect(0, 0, videoWidth, videoHeight);
        ctx.drawImage(patternCanvas, 0, 0);
      }
      ctx.restore();
    }

    // 3. Draw live rect if currently dragging
    if (currentRect) {
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.strokeRect(currentRect.x, currentRect.y, currentRect.width, currentRect.height);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.3)';
      ctx.fillRect(currentRect.x, currentRect.y, currentRect.width, currentRect.height);
    }

    // 4. Draw live polygon
    if (polygonPts.length > 0) {
      ctx.strokeStyle = '#eab308';
      ctx.fillStyle = 'rgba(234, 179, 8, 0.25)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(polygonPts[0][0], polygonPts[0][1]);
      for (let i = 1; i < polygonPts.length; i++) {
        ctx.lineTo(polygonPts[i][0], polygonPts[i][1]);
      }
      ctx.stroke();

      // Draw point handles
      for (const pt of polygonPts) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }, [imgElement, videoWidth, videoHeight, currentRect, polygonPts]);

  useEffect(() => {
    render();
  }, [render, maskGeometry]);

  // Coordinate transformation from screen to canvas
  const getCanvasCoords = (e: React.MouseEvent<HTMLDivElement>): [number, number] => {
    if (!canvasRef.current) return [0, 0];
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = videoWidth / rect.width;
    const scaleY = videoHeight / rect.height;
    const x = Math.max(0, Math.min(videoWidth, (e.clientX - rect.left) * scaleX));
    const y = Math.max(0, Math.min(videoHeight, (e.clientY - rect.top) * scaleY));
    return [Math.round(x), Math.round(y)];
  };

  // Mouse Handlers
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // Middle click or Space/Alt key -> Pan
    if (e.button === 1 || e.altKey || e.shiftKey) {
      setIsPanning(true);
      setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
      return;
    }

    const [cx, cy] = getCanvasCoords(e);
    setIsDrawing(true);

    if (activeTool === 'rect') {
      setRectStart({ x: cx, y: cy });
      setCurrentRect({ x: cx, y: cy, width: 0, height: 0 });
    } else if (activeTool === 'brush' || activeTool === 'eraser') {
      setCurrentStroke([[cx, cy]]);
    } else if (activeTool === 'polygon') {
      const newPts: [number, number][] = [...polygonPts, [cx, cy]];
      setPolygonPts(newPts);
      if (newPts.length >= 3) {
        onMaskChange({
          ...maskGeometry,
          type: 'polygon',
          polygon_points: newPts,
        });
      }
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isPanning) {
      setPan({ x: e.clientX - panStart.x, y: e.clientY - panStart.y });
      return;
    }

    if (!isDrawing) return;
    const [cx, cy] = getCanvasCoords(e);

    if (activeTool === 'rect' && rectStart) {
      const rx = Math.min(rectStart.x, cx);
      const ry = Math.min(rectStart.y, cy);
      const rw = Math.abs(cx - rectStart.x);
      const rh = Math.abs(cy - rectStart.y);
      setCurrentRect({ x: rx, y: ry, width: rw, height: rh });
    } else if (activeTool === 'brush' || activeTool === 'eraser') {
      setCurrentStroke((prev) => [...prev, [cx, cy]]);
    }
  };

  const handleMouseUp = () => {
    if (isPanning) {
      setIsPanning(false);
      return;
    }

    if (!isDrawing) return;
    setIsDrawing(false);

    if (activeTool === 'rect' && currentRect && currentRect.width > 3 && currentRect.height > 3) {
      onMaskChange({
        ...maskGeometry,
        type: 'rect',
        rect: currentRect,
      });
      setRectStart(null);
      setCurrentRect(null);
    } else if ((activeTool === 'brush' || activeTool === 'eraser') && currentStroke.length > 0) {
      const newStroke: BrushStroke = {
        points: currentStroke,
        radius: brushRadius,
        is_erase: activeTool === 'eraser',
      };
      const existingStrokes = maskGeometry.brush_strokes || [];
      onMaskChange({
        ...maskGeometry,
        type: 'brush',
        brush_strokes: [...existingStrokes, newStroke],
      });
      setCurrentStroke([]);
    }
  };

  // Zoom handlers
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
    const newZoom = Math.min(Math.max(zoom * zoomFactor, 0.2), 6.0);
    setZoom(newZoom);
  };

  const handleClearMask = () => {
    setPolygonPts([]);
    setCurrentRect(null);
    setCurrentStroke([]);
    onMaskChange({
      ...maskGeometry,
      rect: undefined,
      brush_strokes: [],
      polygon_points: [],
      custom_mask_data_url: undefined,
    });
  };

  return (
    <div className="relative flex-1 flex flex-col h-full bg-[#0b0f17] overflow-hidden select-none">
      {/* Top Floating Toolbar */}
      <div className="absolute top-4 left-4 z-20 flex items-center gap-1.5 p-1.5 bg-dark-800/90 backdrop-blur-md rounded-xl border border-dark-600 shadow-2xl">
        <button
          onClick={() => setActiveTool('rect')}
          title="Rectangle Selection"
          className={`p-2 rounded-lg transition-all ${
            activeTool === 'rect'
              ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/30'
              : 'text-slate-400 hover:text-white hover:bg-dark-700'
          }`}
        >
          <Square size={18} />
        </button>
        <button
          onClick={() => setActiveTool('brush')}
          title="Brush Mask"
          className={`p-2 rounded-lg transition-all ${
            activeTool === 'brush'
              ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/30'
              : 'text-slate-400 hover:text-white hover:bg-dark-700'
          }`}
        >
          <Brush size={18} />
        </button>
        <button
          onClick={() => setActiveTool('eraser')}
          title="Erase from Mask"
          className={`p-2 rounded-lg transition-all ${
            activeTool === 'eraser'
              ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/30'
              : 'text-slate-400 hover:text-white hover:bg-dark-700'
          }`}
        >
          <Eraser size={18} />
        </button>
        <button
          onClick={() => setActiveTool('polygon')}
          title="Polygon Selection"
          className={`p-2 rounded-lg transition-all ${
            activeTool === 'polygon'
              ? 'bg-blue-600 text-white shadow-lg shadow-blue-500/30'
              : 'text-slate-400 hover:text-white hover:bg-dark-700'
          }`}
        >
          <Pentagon size={18} />
        </button>

        <div className="w-px h-6 bg-dark-600 mx-1" />

        {/* Brush radius slider */}
        {(activeTool === 'brush' || activeTool === 'eraser') && (
          <div className="flex items-center gap-2 px-2">
            <span className="text-xs text-slate-400 font-mono">{brushRadius}px</span>
            <input
              type="range"
              min="3"
              max="60"
              value={brushRadius}
              onChange={(e) => setBrushRadius(parseInt(e.target.value))}
              className="w-20 accent-blue-500 h-1.5 bg-dark-700 rounded-lg cursor-pointer"
            />
          </div>
        )}

        <button
          onClick={handleClearMask}
          title="Clear Mask"
          className="p-2 text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-lg transition-all text-xs flex items-center gap-1 font-medium"
        >
          <RotateCcw size={16} />
          Clear
        </button>
      </div>

      {/* Zoom / View controls */}
      <div className="absolute top-4 right-4 z-20 flex items-center gap-1.5 p-1.5 bg-dark-800/90 backdrop-blur-md rounded-xl border border-dark-600 shadow-2xl">
        <button
          onClick={() => setZoom((z) => Math.max(z * 0.85, 0.2))}
          className="p-2 text-slate-400 hover:text-white hover:bg-dark-700 rounded-lg"
          title="Zoom Out"
        >
          <ZoomOut size={16} />
        </button>
        <span className="text-xs font-mono text-slate-300 px-1 min-w-[45px] text-center">
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(z * 1.15, 5))}
          className="p-2 text-slate-400 hover:text-white hover:bg-dark-700 rounded-lg"
          title="Zoom In"
        >
          <ZoomIn size={16} />
        </button>
        <button
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
          className="p-2 text-slate-400 hover:text-white hover:bg-dark-700 rounded-lg text-xs"
          title="Reset View"
        >
          Fit
        </button>
      </div>

      {/* Main Interactive Canvas Area */}
      <div
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onWheel={handleWheel}
        className="flex-1 w-full h-full relative overflow-hidden cursor-crosshair canvas-container"
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
            transition: isPanning ? 'none' : 'transform 0.05s ease-out',
          }}
          className="absolute inset-0 pointer-events-none"
        >
          <canvas
            ref={canvasRef}
            style={{
              width: `${videoWidth}px`,
              height: `${videoHeight}px`,
              maxWidth: 'none',
            }}
            className="shadow-2xl rounded-sm border border-dark-700 pointer-events-auto"
          />
        </div>
      </div>
    </div>
  );
};
