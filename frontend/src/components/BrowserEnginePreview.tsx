import React from 'react';
import { BrowserEngineProgress } from '../types';
import { Download, Cpu, Sparkles, CheckCircle2, AlertCircle, X } from 'lucide-react';

interface BrowserEnginePreviewProps {
  progress: BrowserEngineProgress;
  downloadFileName?: string;
  onDownload?: () => void;
  onClose?: () => void;
  onRetryWithNativeReference?: () => void;
}

export const BrowserEnginePreview: React.FC<BrowserEnginePreviewProps> = ({
  progress,
  downloadFileName,
  onDownload,
  onClose,
  onRetryWithNativeReference,
}) => {
  if (progress.status === 'idle') return null;

  const fpsFormatted = Number(progress.fps || 0).toFixed(1);

  return (
    <div className="luma-progress-card p-5 rounded-2xl space-y-4 shadow-2xl transition-all">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="luma-progress-icon p-2.5 rounded-xl flex items-center justify-center shrink-0">
            <Cpu className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h4 className="text-sm font-bold flex items-center gap-2">
              <span>{progress.status === 'completed' ? 'Video enhancement complete' : 'Browser Local Engine'}</span>
              <span className="luma-progress-badge text-[10px] font-semibold px-2 py-0.5 rounded-full">
                Chrome • 100% Local GPU
              </span>
            </h4>
            <p className="luma-progress-message text-[11px] font-mono mt-0.5">
              {progress.message || 'Processing video frames…'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {progress.status === 'completed' && (
            <span className="luma-badge-success flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-lg">
              <CheckCircle2 className="w-4 h-4" /> Ready to Download
            </span>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-slate-500/10 text-slate-400 hover:text-slate-200 transition-colors"
              title="Close"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs font-medium">
          <span className="luma-progress-label">
            Processing Frames ({progress.current_frame} / {progress.total_frames})
          </span>
          <span className="luma-progress-percent font-bold font-mono">
            {progress.percentage}%
          </span>
        </div>
        <div className="luma-progress-track w-full h-2.5 rounded-full overflow-hidden">
          <div
            className="luma-progress-fill h-full rounded-full transition-all duration-300"
            style={{ width: `${Math.max(progress.percentage, 2)}%` }}
          />
        </div>
      </div>

      {/* Stats Meter */}
      <div className="luma-stats-meter grid grid-cols-3 gap-3 p-3 rounded-xl text-center">
        <div>
          <div className="luma-stat-label text-[10px] uppercase font-semibold tracking-wider">GPU Speed</div>
          <div className="luma-stat-value text-sm font-bold flex items-center justify-center gap-1 font-mono mt-0.5">
            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
            {fpsFormatted} FPS
          </div>
        </div>
        <div>
          <div className="luma-stat-label text-[10px] uppercase font-semibold tracking-wider">Processed</div>
          <div className="luma-stat-value text-sm font-bold font-mono mt-0.5">
            {progress.current_frame} / {progress.total_frames}
          </div>
        </div>
        <div>
          <div className="luma-stat-label text-[10px] uppercase font-semibold tracking-wider">Server Upload</div>
          <div className="luma-stat-value-success text-sm font-bold font-mono mt-0.5">
            0 MB (Local)
          </div>
        </div>
      </div>

      {/* Download Action */}
      {progress.status === 'completed' && progress.blob_url && (
        <div className="pt-2 flex gap-3">
          <a
            href={progress.blob_url}
            download={downloadFileName || "aive_video.mp4"}
            onClick={onDownload}
            className="luma-btn-download flex-1 py-2.5 px-4 text-white text-xs font-bold rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <Download className="w-4 h-4" /> Download Clean Video
          </a>
        </div>
      )}

      {progress.status === 'failed' && (
        <div className="flex flex-col gap-2.5 p-3.5 bg-rose-500/10 border border-rose-500/25 rounded-xl">
          <div className="flex items-center gap-2 text-xs text-rose-400">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="leading-snug">{progress.error_message || 'Browser Local execution failed. Switch to Native Reference.'}</span>
          </div>
          {onRetryWithNativeReference && (
            <button
              type="button"
              onClick={onRetryWithNativeReference}
              className="mt-1 w-full py-2.5 px-3 text-xs font-semibold text-white bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 rounded-lg shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer border border-white/10"
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
              <span>Process with Native Reference (Server Engine)</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
