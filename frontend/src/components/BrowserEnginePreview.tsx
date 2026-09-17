import React from 'react';
import { BrowserEngineProgress } from '../types';
import { Download, Cpu, Sparkles, CheckCircle2, AlertCircle } from 'lucide-react';

interface BrowserEnginePreviewProps {
  progress: BrowserEngineProgress;
  onDownload?: () => void;
  onClose?: () => void;
}

export const BrowserEnginePreview: React.FC<BrowserEnginePreviewProps> = ({
  progress,
  onDownload,
  onClose,
}) => {
  if (progress.status === 'idle') return null;

  return (
    <div className="bg-[#0b0f19] border border-violet-900/60 rounded-2xl p-5 shadow-2xl space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-violet-950/80 border border-violet-800 text-violet-400">
            <Cpu className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-white flex items-center gap-2">
              Browser WebGPU Engine V1
              <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-950 border border-emerald-800 px-2 py-0.5 rounded-full">
                100% Local GPU
              </span>
            </h4>
            <p className="text-[11px] text-slate-400">{progress.message}</p>
          </div>
        </div>

        {progress.status === 'completed' && (
          <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 bg-emerald-950/60 border border-emerald-800 px-3 py-1 rounded-lg">
            <CheckCircle2 className="w-4 h-4" /> Ready to Download
          </span>
        )}
      </div>

      {/* Progress Bar */}
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs font-medium text-slate-300">
          <span>Processing Frames ({progress.current_frame} / {progress.total_frames})</span>
          <span className="text-violet-400 font-bold">{progress.percentage}%</span>
        </div>
        <div className="w-full h-2.5 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
          <div
            className="h-full bg-gradient-to-r from-violet-600 via-indigo-500 to-emerald-400 transition-all duration-300 rounded-full"
            style={{ width: `${progress.percentage}%` }}
          />
        </div>
      </div>

      {/* Stats Meter */}
      <div className="grid grid-cols-3 gap-3 bg-[#070a12] p-3 rounded-xl border border-slate-800/80 text-center">
        <div>
          <div className="text-[10px] uppercase font-semibold text-slate-500">GPU Speed</div>
          <div className="text-sm font-bold text-slate-200 flex items-center justify-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-violet-400" />
            {progress.fps} FPS
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase font-semibold text-slate-500">Processed</div>
          <div className="text-sm font-bold text-slate-200">
            {progress.current_frame} / {progress.total_frames}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase font-semibold text-slate-500">Server Upload</div>
          <div className="text-sm font-bold text-emerald-400">0 MB (Local)</div>
        </div>
      </div>

      {/* Download Action */}
      {progress.status === 'completed' && progress.blob_url && (
        <div className="pt-2 flex gap-3">
          <a
            href={progress.blob_url}
            download="watermark_removed_webgpu.webm"
            onClick={onDownload}
            className="flex-1 py-2.5 px-4 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-violet-600/30 flex items-center justify-center gap-2 transition-all"
          >
            <Download className="w-4 h-4" /> Download Cleaned Video (WebGPU Local)
          </a>
        </div>
      )}

      {progress.status === 'failed' && (
        <div className="flex items-center gap-2 text-xs text-rose-400 bg-rose-950/40 border border-rose-900/60 p-3 rounded-xl">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{progress.error_message || 'Browser WebGPU execution failed. Switch to Server Native Engine.'}</span>
        </div>
      )}
    </div>
  );
};
