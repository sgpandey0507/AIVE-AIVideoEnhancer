import React from 'react';
import { X, Command, Play, Scissors, Eye, Volume2, HelpCircle } from 'lucide-react';

interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
}

interface ShortcutCategory {
  title: string;
  icon: React.ReactNode;
  shortcuts: ShortcutItem[];
}

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  const categories: ShortcutCategory[] = [
    {
      title: 'Transport & Playback',
      icon: <Play size={15} className="text-blue-400" />,
      shortcuts: [
        { keys: ['Space'], description: 'Play / Pause video preview' },
        { keys: ['←'], description: 'Step backward 1 frame' },
        { keys: ['→'], description: 'Step forward 1 frame' },
        { keys: ['Shift', '←'], description: 'Jump backward 1 second' },
        { keys: ['Shift', '→'], description: 'Jump forward 1 second' },
        { keys: ['M'], description: 'Toggle audio Mute / Unmute' },
      ],
    },
    {
      title: 'Trimming & Sub-Clips',
      icon: <Scissors size={15} className="text-cyan-400" />,
      shortcuts: [
        { keys: ['['], description: 'Set Mark In point at current playhead' },
        { keys: [']'], description: 'Set Mark Out point at current playhead' },
        { keys: ['R'], description: 'Reset Trim back to full duration' },
      ],
    },
    {
      title: 'Inspection & Comparison',
      icon: <Eye size={15} className="text-emerald-400" />,
      shortcuts: [
        { keys: ['Hold Space'], description: 'Peek original reference frame in Split Slider' },
        { keys: ['D'], description: 'Toggle between Split Slider, Side-by-Side & Heatmap' },
      ],
    },
    {
      title: 'General',
      icon: <Command size={15} className="text-purple-400" />,
      shortcuts: [
        { keys: ['?'], description: 'Toggle this Shortcuts Guide' },
        { keys: ['Esc'], description: 'Close active modal / deselect' },
      ],
    },
  ];

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/80 backdrop-blur-md transition-opacity"
        onClick={onClose}
      />

      {/* Modal Card */}
      <div className="relative z-10 w-full max-w-2xl luma-modal-card bg-[#0d121d] border border-white/10 rounded-3xl shadow-2xl overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-200">
        {/* Decorative Top Accent Bar */}
        <div className="h-1 bg-gradient-to-r from-blue-500 via-cyan-400 to-emerald-400" />

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-500/15 text-blue-400 border border-blue-500/30">
              <Command size={18} />
            </div>
            <div>
              <h3 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
                <span>Keyboard Shortcuts</span>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-400 text-[10px] font-mono font-semibold border border-cyan-500/30">
                  PRO
                </span>
              </h3>
              <p className="text-xs text-slate-400">
                Speed up your video enhancement and inspection workflow
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            aria-label="Close shortcuts modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-5 max-h-[70vh] overflow-y-auto">
          {categories.map((cat, idx) => (
            <div key={idx} className="flex flex-col gap-2.5 bg-white/5 p-3.5 rounded-2xl border border-white/5">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                {cat.icon}
                <span>{cat.title}</span>
              </div>

              <div className="flex flex-col gap-2">
                {cat.shortcuts.map((sc, sIdx) => (
                  <div key={sIdx} className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-400 text-[11px] leading-tight">{sc.description}</span>
                    <div className="flex items-center gap-1 shrink-0 font-mono">
                      {sc.keys.map((k, kIdx) => (
                        <kbd
                          key={kIdx}
                          className="px-2 py-0.5 rounded-md bg-[#161f30] text-cyan-300 border border-cyan-500/30 text-[10px] font-semibold shadow-sm"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-black/40 border-t border-white/5 flex items-center justify-between text-xs text-slate-400 font-mono">
          <span className="flex items-center gap-1.5">
            <HelpCircle size={13} className="text-cyan-400" />
            <span>Press <kbd className="px-1.5 py-0.5 rounded bg-white/10 text-slate-200">?</kbd> anytime to toggle</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer transition-colors"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};

