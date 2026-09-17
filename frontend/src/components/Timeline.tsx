import React from 'react';
import { Play, Pause, SkipBack, SkipForward, Clock } from 'lucide-react';

interface TimelineProps {
  currentFrame: number;
  totalFrames: number;
  fps: number;
  duration: number;
  onSeekFrame: (frame: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
}

export const Timeline: React.FC<TimelineProps> = ({
  currentFrame,
  totalFrames,
  fps,
  duration,
  onSeekFrame,
  isPlaying,
  onTogglePlay,
}) => {
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 100);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
  };

  const currentTimeSec = fps > 0 ? currentFrame / fps : 0;

  return (
    <div className="h-16 bg-dark-800 border-t border-dark-700 flex items-center px-4 gap-4 select-none">
      {/* Play / Step Controls */}
      <div className="flex items-center gap-1">
        <button
          onClick={() => onSeekFrame(Math.max(0, currentFrame - 1))}
          className="p-1.5 text-slate-400 hover:text-white rounded hover:bg-dark-700"
          title="Previous Frame"
        >
          <SkipBack size={16} />
        </button>

        <button
          onClick={onTogglePlay}
          className="p-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg shadow transition-all"
          title={isPlaying ? 'Pause' : 'Play Preview'}
        >
          {isPlaying ? <Pause size={16} /> : <Play size={16} />}
        </button>

        <button
          onClick={() => onSeekFrame(Math.min(totalFrames - 1, currentFrame + 1))}
          className="p-1.5 text-slate-400 hover:text-white rounded hover:bg-dark-700"
          title="Next Frame"
        >
          <SkipForward size={16} />
        </button>
      </div>

      {/* Timecode & Frame Counter */}
      <div className="flex items-center gap-3 font-mono text-xs text-slate-300 min-w-[200px]">
        <div className="flex items-center gap-1 text-slate-400">
          <Clock size={13} />
          <span>{formatTime(currentTimeSec)} / {formatTime(duration)}</span>
        </div>
        <span className="text-slate-600">|</span>
        <span className="text-blue-400 font-semibold">
          F: {currentFrame} / {totalFrames}
        </span>
      </div>

      {/* Scrubbing Track */}
      <div className="flex-1 flex items-center relative">
        <input
          type="range"
          min="0"
          max={Math.max(0, totalFrames - 1)}
          value={currentFrame}
          onChange={(e) => onSeekFrame(parseInt(e.target.value))}
          className="w-full h-2 bg-dark-900 rounded-lg appearance-none cursor-pointer accent-blue-500 hover:h-2.5 transition-all"
        />
      </div>
    </div>
  );
};

