import React, { useRef, useState } from 'react';
import {
  Film,
  Play,
  CheckCircle2,
  AlertCircle,
  Loader2,
  X,
  Download,
  Plus,
  Square,
  Sparkles,
  ArrowRight,
  Archive,
  Clock,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { BatchQueueItem } from '../types';

interface BatchQueueTrayProps {
  items: BatchQueueItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onAddFiles: (files: File[]) => void;
  onProcessAll: () => void;
  onCancelBatch: () => void;
  isProcessingBatch: boolean;
  onDownloadItem: (item: BatchQueueItem) => void;
  onDownloadAll: () => void;
  isZipping?: boolean;
  maxItems?: number;
}

export const BatchQueueTray: React.FC<BatchQueueTrayProps> = ({
  items,
  activeId,
  onSelect,
  onRemove,
  onAddFiles,
  onProcessAll,
  onCancelBatch,
  isProcessingBatch,
  onDownloadItem,
  onDownloadAll,
  isZipping = false,
  maxItems = 6,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Remember collapsed preference in localStorage
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('aive_batch_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const toggleCollapse = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('aive_batch_collapsed', String(next));
      } catch {
        /* noop */
      }
      return next;
    });
  };

  if (items.length === 0) return null;

  const completedCount = items.filter((i) => i.status === 'completed').length;
  const pendingCount = items.filter((i) => i.status === 'ready' || i.status === 'pending').length;
  const canAddMore = items.length < maxItems;

  // Real-time Queue Time Estimator
  const processingItem = items.find((i) => i.status === 'processing');
  const upcomingItems = items.filter((i) => i.status === 'ready' || i.status === 'pending');
  const fps = processingItem?.progress?.fps || 0;

  let timeEstimateStr = '';
  if (isProcessingBatch && processingItem) {
    const curRemaining = Math.max(
      0,
      (processingItem.progress.total_frames || processingItem.metadata?.total_frames || 100) -
        processingItem.progress.current_frame
    );
    const upcomingFrames = upcomingItems.reduce(
      (sum, it) => sum + (it.metadata?.total_frames || 150),
      0
    );
    const totalFramesRemaining = curRemaining + upcomingFrames;

    if (fps > 2) {
      const secLeft = Math.round(totalFramesRemaining / fps);
      const m = Math.floor(secLeft / 60);
      const s = secLeft % 60;
      timeEstimateStr = m > 0 ? `~${m}m ${s}s left` : `~${s}s left`;
    } else {
      timeEstimateStr = 'calculating…';
    }
  }

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onAddFiles(Array.from(e.target.files));
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  return (
    <div
      className={`w-full luma-batch-tray rounded-2xl border border-white/10 backdrop-blur-md transition-all duration-200 z-10 shrink-0 ${
        isCollapsed ? 'px-3.5 py-1.5 shadow-sm' : 'px-4 py-2.5 flex flex-col gap-2.5 shadow-md'
      }`}
    >
      {/* Top Header of the Batch Tray */}
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {/* Collapsible Toggle Badge Pill */}
          <button
            type="button"
            onClick={toggleCollapse}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-blue-400 text-[11px] font-bold tracking-wide transition-all cursor-pointer shrink-0 select-none shadow-sm"
            title={isCollapsed ? 'Click to expand video cards' : 'Click to collapse queue strip and save vertical space'}
          >
            <Film size={12} />
            <span>BATCH QUEUE</span>
            <span className="text-white font-mono bg-blue-600/40 px-1.5 py-0.2 rounded text-[10px]">
              {items.length}/{maxItems}
            </span>
            {isCollapsed ? (
              <ChevronDown size={13} className="text-sky-300 transition-transform" />
            ) : (
              <ChevronUp size={13} className="text-sky-300 transition-transform" />
            )}
          </button>

          {/* Quick-switch numbered pills when collapsed */}
          {isCollapsed && (
            <div className="hidden md:flex items-center gap-1 shrink-0">
              {items.map((it, idx) => {
                const isSelected = it.id === activeId;
                const isProcessing = it.status === 'processing';
                const isCompleted = it.status === 'completed';

                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect(it.id);
                    }}
                    className={`w-5 h-5 rounded-md text-[10px] font-bold font-mono flex items-center justify-center transition-all cursor-pointer select-none ${
                      isSelected
                        ? 'bg-blue-600 text-white shadow-sm ring-1 ring-blue-400'
                        : isCompleted
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/30'
                        : isProcessing
                        ? 'bg-sky-500 text-white animate-pulse'
                        : 'bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white'
                    }`}
                    title={`#${idx + 1}: ${it.name} (${it.status})`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          )}

          {/* Real-time Status and Telemetry */}
          <div className="flex items-center gap-2 min-w-0 text-xs text-slate-400 font-medium">
            {isProcessingBatch && processingItem ? (
              <div className="flex items-center gap-1.5 text-sky-400 font-semibold font-mono text-[11px] min-w-0">
                <Loader2 size={12} className="animate-spin text-sky-400 shrink-0" />
                <span className="truncate max-w-[130px] sm:max-w-[200px] text-white">
                  {processingItem.name}
                </span>
                <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-bold shrink-0">
                  {Math.round(processingItem.progress?.percentage || 0)}%
                </span>
                {timeEstimateStr && (
                  <span className="px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300 border border-sky-500/25 font-bold hidden sm:inline-flex items-center gap-1 shrink-0">
                    <Clock size={10} />
                    <span>{timeEstimateStr}</span>
                    {fps > 2 && <span className="opacity-70">({fps.toFixed(0)} fps)</span>}
                  </span>
                )}
              </div>
            ) : (
              <span className="truncate hidden sm:inline">
                {completedCount > 0 && (
                  <span className="text-emerald-400 font-semibold mr-1.5">
                    {completedCount} completed
                  </span>
                )}
                {pendingCount > 0 ? (
                  <span>{pendingCount} ready to process</span>
                ) : (
                  <span>All finished</span>
                )}
              </span>
            )}
          </div>
        </div>

        {/* Right Action Buttons */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Add more videos button (up to max 6) */}
          {canAddMore && !isProcessingBatch && (
            <>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white border border-white/10 transition-all cursor-pointer"
                title={`Add more videos (up to ${maxItems - items.length} more)`}
              >
                <Plus size={13} className="text-sky-400" />
                <span className="hidden md:inline">Add Video</span>
                <span className="md:hidden">Add</span>
                <span className="text-[10px] text-slate-500">({maxItems - items.length})</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="video/mp4,video/quicktime,video/webm,video/x-matroska"
                onChange={handleFileInputChange}
                className="hidden"
              />
            </>
          )}

          {/* Download all completed button */}
          {completedCount > 0 && !isProcessingBatch && (
            <button
              type="button"
              onClick={onDownloadAll}
              disabled={isZipping}
              className="flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 transition-all cursor-pointer shadow-sm shadow-emerald-950 disabled:opacity-60"
              title="Download all cleaned videos as a single ZIP archive"
            >
              {isZipping ? (
                <>
                  <Loader2 size={13} className="animate-spin text-emerald-300" />
                  <span className="hidden sm:inline">Packaging…</span>
                </>
              ) : (
                <>
                  <Archive size={13} />
                  <span>ZIP ({completedCount})</span>
                </>
              )}
            </button>
          )}

          {/* Process / Cancel Button */}
          {isProcessingBatch ? (
            <button
              type="button"
              onClick={onCancelBatch}
              className="flex items-center gap-1 px-3 py-1 text-xs font-bold rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30 transition-all cursor-pointer"
              title="Stop sequential queue"
            >
              <Square size={12} className="fill-rose-400" />
              <span>Stop Queue</span>
            </button>
          ) : pendingCount > 0 ? (
            <button
              type="button"
              onClick={onProcessAll}
              className="aive-shimmer-btn flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-md shadow-blue-600/20 transition-all cursor-pointer"
              title="Process all videos in queue sequentially step-by-step"
            >
              <Sparkles size={13} />
              <span>Process All ({pendingCount})</span>
              <ArrowRight size={12} className="opacity-70" />
            </button>
          ) : null}

          {/* Explicit Expand / Collapse Button */}
          <button
            type="button"
            onClick={toggleCollapse}
            className="flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-lg bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border border-white/10 transition-all cursor-pointer"
            title={isCollapsed ? 'Expand queue grid' : 'Collapse queue grid to gain screen height'}
            aria-label={isCollapsed ? 'Expand batch queue' : 'Collapse batch queue'}
          >
            {isCollapsed ? (
              <>
                <ChevronDown size={13} className="text-sky-400" />
                <span className="hidden lg:inline text-[11px]">Expand</span>
              </>
            ) : (
              <>
                <ChevronUp size={13} />
                <span className="hidden lg:inline text-[11px]">Collapse</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Expanded Video Cards Grid / Strip (1 to 6 items) */}
      {!isCollapsed && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2 w-full pt-1">
          {items.map((item, idx) => {
            const isSelected = item.id === activeId;
            const isProcessing = item.status === 'processing';
            const isCompleted = item.status === 'completed';
            const isError = item.status === 'error';

            return (
              <div
                key={item.id}
                onClick={() => onSelect(item.id)}
                className={`group relative flex flex-col justify-between p-2 rounded-xl border transition-all cursor-pointer select-none text-left overflow-hidden aive-card-hover ${
                  isSelected
                    ? 'bg-blue-950/50 border-blue-400 aive-glow-active ring-1 ring-blue-400/50'
                    : 'bg-white/[0.03] hover:bg-white/[0.06] border-white/10 hover:border-white/20'
                }`}
              >
                {/* Top Row: Index Badge & Filename & Delete */}
                <div className="flex items-start justify-between gap-1 w-full mb-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-4 h-4 rounded text-[10px] font-bold flex items-center justify-center shrink-0 ${
                        isCompleted
                          ? 'bg-emerald-500 text-white'
                          : isProcessing
                          ? 'bg-blue-500 text-white animate-pulse'
                          : isSelected
                          ? 'bg-blue-600 text-white'
                          : 'bg-white/10 text-slate-400'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span
                      className={`text-xs font-semibold truncate ${
                        isSelected ? 'text-white' : 'text-slate-300'
                      }`}
                      title={item.name}
                    >
                      {item.name}
                    </span>
                  </div>

                  {!isProcessing && !isProcessingBatch && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemove(item.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 hover:bg-white/15 rounded p-0.5 text-slate-400 hover:text-rose-300 transition-all shrink-0 cursor-pointer"
                      title="Remove from batch"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {/* Middle Row: Thumbnail Preview & Meta Info */}
                <div className="flex items-center gap-2 my-1">
                  <div className="w-12 h-10 rounded bg-black/60 border border-white/10 overflow-hidden shrink-0 flex items-center justify-center relative">
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt={item.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Film size={16} className="text-slate-600" />
                    )}

                    {isCompleted && (
                      <div className="absolute inset-0 bg-emerald-950/50 flex items-center justify-center">
                        <CheckCircle2 size={16} className="text-emerald-400" />
                      </div>
                    )}

                    {isProcessing && (
                      <div className="absolute inset-0 bg-blue-950/60 flex items-center justify-center">
                        <Loader2 size={16} className="text-blue-400 animate-spin" />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col min-w-0 text-[10px] text-slate-400 leading-tight">
                    <span className="font-mono text-slate-300">
                      {item.metadata
                        ? `${item.metadata.width}×${item.metadata.height}`
                        : `${(item.size / (1024 * 1024)).toFixed(1)} MB`}
                    </span>
                    <span className="truncate">
                      {item.metadata && item.metadata.duration > 0
                        ? `${item.metadata.duration.toFixed(1)}s • ${item.metadata.fps.toFixed(0)}fps`
                        : 'Pending probe'}
                    </span>
                  </div>
                </div>

                {/* Bottom Row: Status Badge & Progress / Download Button */}
                <div className="mt-1 pt-1 border-t border-white/5 flex items-center justify-between gap-1 text-[10px]">
                  {isCompleted ? (
                    <>
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                        <CheckCircle2 size={11} /> Cleaned
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadItem(item);
                        }}
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 font-bold border border-emerald-500/30 transition-all cursor-pointer"
                        title="Download cleaned video"
                      >
                        <Download size={10} />
                        <span>Save</span>
                      </button>
                    </>
                  ) : isProcessing ? (
                    <div className="w-full flex flex-col gap-1">
                      <div className="flex items-center justify-between text-sky-400 font-semibold font-mono">
                        <span>{item.progress.percentage.toFixed(0)}%</span>
                        {item.progress.fps > 0 && <span>{item.progress.fps.toFixed(0)} fps</span>}
                      </div>
                      <div className="w-full h-1 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-blue-500 to-sky-400 transition-all duration-150"
                          style={{ width: `${Math.max(3, item.progress.percentage)}%` }}
                        />
                      </div>
                    </div>
                  ) : isError ? (
                    <span className="inline-flex items-center gap-1 text-rose-400 font-semibold truncate" title={item.errorMessage || 'Error'}>
                      <AlertCircle size={11} className="shrink-0" />
                      <span className="truncate">Failed</span>
                    </span>
                  ) : (
                    <>
                      <span className="text-slate-400 font-medium">Ready</span>
                      <span className="text-[9px] text-slate-500 font-mono">Queued</span>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
