import React from 'react';
import { JobManifest } from '../types';
import { Play, Pause, XCircle, Download, CheckCircle, AlertTriangle, Loader2 } from 'lucide-react';

interface ProgressBarProps {
  job: JobManifest;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onDownload: () => void;
}

const STAGES = [
  { key: 'extracting', label: 'Extracting' },
  { key: 'analyzing', label: 'Analyzing' },
  { key: 'tracking', label: 'Tracking' },
  { key: 'inpainting', label: 'Reconstructing' },
  { key: 'encoding', label: 'Encoding' },
  { key: 'completed', label: 'Complete' },
];

export const ProgressBar: React.FC<ProgressBarProps> = ({
  job,
  onPause,
  onResume,
  onCancel,
  onDownload,
}) => {
  const { progress, status } = job;
  const currentStageIndex = STAGES.findIndex((s) => s.key === progress.stage);

  return (
    <div className="bg-dark-900 border-t border-dark-700 p-3 flex flex-col gap-2 select-none shadow-2xl">
      {/* Top Row: Stages and Action Controls */}
      <div className="flex items-center justify-between">
        {/* Stage Badges */}
        <div className="flex items-center gap-2 overflow-x-auto py-1">
          {STAGES.map((s, idx) => {
            const isDone = currentStageIndex > idx || status === 'completed';
            const isCurrent = progress.stage === s.key && status !== 'completed';

            return (
              <div
                key={s.key}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-all ${
                  isDone
                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    : isCurrent
                    ? 'bg-blue-600 text-white font-semibold shadow-lg shadow-blue-500/20 animate-pulse'
                    : 'bg-dark-800 text-slate-500 border border-dark-700'
                }`}
              >
                {isCurrent && <Loader2 size={12} className="animate-spin" />}
                {isDone && <CheckCircle size={12} />}
                <span>{s.label}</span>
              </div>
            );
          })}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2">
          {status === 'completed' ? (
            <button
              onClick={onDownload}
              className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 shadow-lg shadow-emerald-600/20 transition-all"
            >
              <Download size={14} /> Download Final Video
            </button>
          ) : status === 'failed' ? (
            <div className="flex items-center gap-1.5 text-xs text-rose-400 font-mono">
              <AlertTriangle size={14} /> Failed: {job.error || progress.message}
            </div>
          ) : status === 'cancelled' ? (
            <div className="text-xs text-slate-400 font-mono">Cancelled</div>
          ) : (
            <div className="flex items-center gap-1.5">
              {status === 'paused' ? (
                <button
                  onClick={onResume}
                  className="px-3 py-1 bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium rounded-lg flex items-center gap-1 transition-all"
                >
                  <Play size={13} /> Resume
                </button>
              ) : (
                <button
                  onClick={onPause}
                  className="px-3 py-1 bg-dark-700 hover:bg-dark-600 text-slate-200 text-xs font-medium rounded-lg flex items-center gap-1 border border-dark-600 transition-all"
                >
                  <Pause size={13} /> Pause
                </button>
              )}

              <button
                onClick={onCancel}
                className="px-3 py-1 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 text-xs font-medium rounded-lg flex items-center gap-1 border border-rose-800/40 transition-all"
              >
                <XCircle size={13} /> Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Progress Bar & Details */}
      <div className="space-y-1">
        <div className="w-full bg-dark-800 rounded-full h-2 overflow-hidden border border-dark-700">
          <div
            className="bg-gradient-to-r from-blue-600 to-emerald-500 h-full rounded-full transition-all duration-300"
            style={{ width: `${progress.percentage}%` }}
          />
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
          <span>{progress.message}</span>
          <div className="flex items-center gap-4">
            <span>
              Frames: <strong className="text-slate-200">{progress.current_frame} / {progress.total_frames}</strong> ({progress.percentage}%)
            </span>
            {progress.fps_speed !== undefined && (
              <span>Speed: <strong className="text-blue-400">{progress.fps_speed} fps</strong></span>
            )}
            {progress.eta_sec !== undefined && (
              <span>ETA: <strong className="text-slate-200">{Math.round(progress.eta_sec)}s</strong></span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

