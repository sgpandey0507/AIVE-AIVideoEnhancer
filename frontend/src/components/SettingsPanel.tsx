import React, { useState } from 'react';
import { MaskGeometry, ProcessingSettings, EstimationResponse } from '../types';
import {
  Sliders, Shield, Zap, Sparkles, Layers, Image as ImageIcon,
  Play, Eye, Cpu, HardDrive, Clock, CheckCircle2
} from 'lucide-react';

interface SettingsPanelProps {
  maskGeometry: MaskGeometry;
  onMaskChange: (g: MaskGeometry) => void;
  settings: ProcessingSettings;
  onSettingsChange: (s: ProcessingSettings) => void;
  estimation: EstimationResponse | null;
  onRefreshEstimate: () => void;
  onGeneratePreview: () => void;
  onStartFullProcess: () => void;
  isProcessing: boolean;
  isPreviewing: boolean;
  onTemplateUpload: (file: File) => void;
  hasTemplate: boolean;
  onAutoDetectGemini?: () => void;
  isDetectingGemini?: boolean;
  geminiDetectInfo?: any;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  maskGeometry,
  onMaskChange,
  settings,
  onSettingsChange,
  estimation,
  onRefreshEstimate,
  onGeneratePreview,
  onStartFullProcess,
  isProcessing,
  isPreviewing,
  onTemplateUpload,
  hasTemplate,
  onAutoDetectGemini,
  isDetectingGemini,
  geminiDetectInfo,
}) => {
  const [activeTab, setActiveTab] = useState<'mask' | 'tracking' | 'ai' | 'export'>('mask');

  return (
    <div className="w-84 h-full bg-dark-800 border-l border-dark-700 flex flex-col justify-between select-none overflow-y-auto">
      {/* Top Banner: Smart Clean detection */}
      <div className="p-3 bg-gradient-to-r from-blue-950/40 via-sky-950/30 to-blue-950/30 border-b border-dark-700 space-y-2">
        <button
          onClick={onAutoDetectGemini}
          disabled={isDetectingGemini || isProcessing}
          className="w-full py-2 px-3 bg-gradient-to-r from-blue-600 to-sky-600 hover:from-blue-500 hover:to-sky-500 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-2 shadow-lg shadow-blue-600/30 transition-all cursor-pointer"
        >
          <Sparkles size={14} className={isDetectingGemini ? 'animate-spin' : ''} />
          <span>{isDetectingGemini ? 'Analyzing clean-up region…' : '✨ Smart Clean Detect'}</span>
        </button>

        {geminiDetectInfo && (
          <div className="text-[11px] p-2 bg-dark-900/80 rounded border border-blue-500/30 font-mono text-slate-300 space-y-0.5">
            <div className="flex justify-between">
              <span className="text-emerald-400 font-semibold">✓ Locked:</span>
              <span>{geminiDetectInfo.width}×{geminiDetectInfo.height}px</span>
            </div>
            <div className="flex justify-between text-slate-400">
              <span>Confidence:</span>
              <span className="text-blue-300">{(geminiDetectInfo.confidence * 100).toFixed(1)}%</span>
            </div>
          </div>
        )}
      </div>

      {/* Tab Navigation */}
      <div>
        <div className="flex border-b border-dark-700 bg-dark-900/60 p-1">
          <button
            onClick={() => setActiveTab('mask')}
            className={`flex-1 py-2 text-xs font-medium rounded-md transition-all flex items-center justify-center gap-1 ${
              activeTab === 'mask' ? 'bg-dark-700 text-blue-400 shadow' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers size={14} /> Mask
          </button>
          <button
            onClick={() => setActiveTab('tracking')}
            className={`flex-1 py-2 text-xs font-medium rounded-md transition-all flex items-center justify-center gap-1 ${
              activeTab === 'tracking' ? 'bg-dark-700 text-blue-400 shadow' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sliders size={14} /> Track
          </button>
          <button
            onClick={() => setActiveTab('ai')}
            className={`flex-1 py-2 text-xs font-medium rounded-md transition-all flex items-center justify-center gap-1 ${
              activeTab === 'ai' ? 'bg-dark-700 text-blue-400 shadow' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles size={14} /> Processing & Engine
          </button>
        </div>

        {/* Tab 1: Mask Settings */}
        {activeTab === 'mask' && (
          <div className="p-4 space-y-4">
            {/* Object Behavior */}
            <div>
              <label className="text-xs font-semibold text-slate-300 block mb-2">Overlay Behavior</label>
              <div className="grid grid-cols-3 gap-1.5 bg-dark-900 p-1 rounded-lg border border-dark-600">
                {(['STATIC', 'MOVING', 'SEMI_TRANSPARENT'] as const).map((type) => (
                  <button
                    key={type}
                    onClick={() => {
                      onSettingsChange({ ...settings, object_type: type });
                      if (type === 'SEMI_TRANSPARENT') {
                        onMaskChange({ ...maskGeometry, semi_transparent: true, ghost_suppression: true });
                      }
                    }}
                    className={`py-1.5 px-1 text-[11px] font-medium rounded text-center transition-all ${
                      settings.object_type === type
                        ? 'bg-blue-600 text-white font-semibold shadow'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {type === 'STATIC' ? 'Static' : type === 'MOVING' ? 'Moving' : 'Translucent'}
                  </button>
                ))}
              </div>
            </div>

            {/* Dilation Slider */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <span>Mask Dilation</span>
                <span className="font-mono text-blue-400">{maskGeometry.dilation_px} px</span>
              </div>
              <input
                type="range"
                min="0"
                max="20"
                value={maskGeometry.dilation_px}
                onChange={(e) => onMaskChange({ ...maskGeometry, dilation_px: parseInt(e.target.value) })}
                className="w-full accent-blue-500 h-1.5 bg-dark-900 rounded-lg cursor-pointer"
              />
              <p className="text-[10px] text-slate-500">Expands mask boundary to prevent edge halos.</p>
            </div>

            {/* Feather Slider */}
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <span>Edge Feathering</span>
                <span className="font-mono text-blue-400">{maskGeometry.feather_px} px</span>
              </div>
              <input
                type="range"
                min="0"
                max="10"
                value={maskGeometry.feather_px}
                onChange={(e) => onMaskChange({ ...maskGeometry, feather_px: parseInt(e.target.value) })}
                className="w-full accent-blue-500 h-1.5 bg-dark-900 rounded-lg cursor-pointer"
              />
              <p className="text-[10px] text-slate-500">Smooth Gaussian edge blending with original footage.</p>
            </div>

            {/* Ghost Suppression Toggle */}
            <div className="flex items-center justify-between p-2.5 bg-dark-900 rounded-lg border border-dark-600">
              <div>
                <span className="text-xs font-medium text-slate-200 block">Ghost Suppression</span>
                <span className="text-[10px] text-slate-500">Eliminates semi-transparent shadows</span>
              </div>
              <input
                type="checkbox"
                checked={maskGeometry.ghost_suppression}
                onChange={(e) => onMaskChange({ ...maskGeometry, ghost_suppression: e.target.checked })}
                className="w-4 h-4 accent-blue-600 rounded cursor-pointer"
              />
            </div>

            {/* Reference Template Upload Dropzone */}
            <div className="pt-2 border-t border-dark-700">
              <label className="text-xs font-semibold text-slate-300 block mb-1.5 flex items-center gap-1.5">
                <ImageIcon size={14} className="text-blue-400" /> Reference Template (PNG)
              </label>
              <label className="flex flex-col items-center justify-center p-3 border border-dashed border-dark-600 rounded-lg bg-dark-900/60 hover:bg-dark-900 cursor-pointer transition-all">
                <span className="text-xs text-slate-400">
                  {hasTemplate ? '✓ Template Uploaded (Click to replace)' : 'Upload PNG overlay with Alpha'}
                </span>
                <input
                  type="file"
                  accept="image/png,image/webp"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      onTemplateUpload(e.target.files[0]);
                    }
                  }}
                  className="hidden"
                />
              </label>
            </div>
          </div>
        )}

        {/* Tab 2: Tracking Settings */}
        {activeTab === 'tracking' && (
          <div className="p-4 space-y-4">
            <div className="p-3 bg-blue-950/30 border border-blue-800/40 rounded-lg text-xs text-blue-300 flex items-start gap-2">
              <Shield size={16} className="shrink-0 mt-0.5" />
              <span>
                {settings.object_type === 'STATIC'
                  ? 'Static Mode: Micro-alignment (±4px) adjusts for compression drift without running heavy trackers.'
                  : 'Moving Mode: Dense optical flow tracks positions and adjusts for camera motion.'}
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <span>Neighbor Recovery Window</span>
                <span className="font-mono text-blue-400">±{settings.temporal_recovery_window} frames</span>
              </div>
              <input
                type="range"
                min="0"
                max="30"
                step="5"
                value={settings.temporal_recovery_window}
                onChange={(e) => onSettingsChange({ ...settings, temporal_recovery_window: parseInt(e.target.value) })}
                className="w-full accent-blue-500 h-1.5 bg-dark-900 rounded-lg cursor-pointer"
              />
              <p className="text-[10px] text-slate-500">Searches neighboring unoccluded frames for real clean pixels.</p>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <span>Crop Context Padding</span>
                <span className="font-mono text-blue-400">{Math.round(settings.crop_padding_ratio * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.25"
                max="1.0"
                step="0.05"
                value={settings.crop_padding_ratio}
                onChange={(e) => onSettingsChange({ ...settings, crop_padding_ratio: parseFloat(e.target.value) })}
                className="w-full accent-blue-500 h-1.5 bg-dark-900 rounded-lg cursor-pointer"
              />
              <p className="text-[10px] text-slate-500">Surrounding contextual border sent to inpainting engine.</p>
            </div>
          </div>
        )}

        {/* Tab 3: Processing & Engine Settings */}
        {activeTab === 'ai' && (
          <div className="p-4 space-y-4">
            {/* Dual Processing Engine Selection */}
            <div>
              <label className="text-xs font-semibold text-slate-300 block mb-2">Processing Engine Architecture</label>
              <div className="grid grid-cols-3 gap-1 bg-dark-900 p-1 rounded-lg border border-dark-600">
                {[
                  { id: 'auto', label: '✨ Auto', title: 'Auto-detect GPU capabilities' },
                  { id: 'browser_webgpu', label: '⚡ Browser Local', title: 'Release 1: Google Chrome • 100% local GPU execution' },
                  { id: 'server', label: '🖥️ Native', title: 'Server FFmpeg High-Bit Pipeline' },
                ].map((item) => {
                  const isActive = (settings.processing_engine || 'auto') === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSettingsChange({
                        ...settings,
                        processing_engine: item.id as any,
                        reverse_alpha_gain: item.id === 'browser_webgpu' ? 0.5 : (settings.reverse_alpha_gain === 0.5 ? 1.0 : settings.reverse_alpha_gain),
                      })}
                      className={`py-1.5 text-[10px] font-medium rounded text-center transition-all ${
                        isActive
                          ? 'bg-blue-600 text-white font-semibold shadow'
                          : 'text-slate-400 hover:text-white'
                      }`}
                      title={item.title}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                {(settings.processing_engine || 'auto') === 'browser_webgpu'
                  ? '⚡ Browser Local: Chrome • WebGPU • WebCodecs • 0 upload MB.'
                  : (settings.processing_engine || 'auto') === 'server'
                  ? '🖥️ Server Native: Executes high-bit depth FFmpeg stream server-side.'
                  : '✨ Auto: Selects Browser Local only in supported Google Chrome; otherwise Native Reference.'}
              </p>
            </div>

            {/* Quality Preset */}
            <div>
              <label className="text-xs font-semibold text-slate-300 block mb-2">Quality Preset</label>
              <div className="grid grid-cols-3 gap-1 bg-dark-900 p-1 rounded-lg border border-dark-600">
                {(['FAST', 'BALANCED', 'HIGH_QUALITY'] as const).map((q) => (
                  <button
                    key={q}
                    onClick={() => onSettingsChange({ ...settings, quality_mode: q })}
                    className={`py-1.5 text-[10px] font-medium rounded text-center transition-all ${
                      settings.quality_mode === q
                        ? 'bg-blue-600 text-white font-semibold shadow'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {q === 'FAST' ? '⚡ Fast' : q === 'BALANCED' ? '⚖ Balanced' : '★ High Q'}
                  </button>
                ))}
              </div>
            </div>

            {/* Local Engine Selection */}
            <div>
              <label className="text-xs font-semibold text-slate-300 block mb-2">Cleanup Engine</label>
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 p-2 rounded-lg bg-dark-900 border border-dark-600 cursor-pointer hover:border-blue-500 transition-all">
                  <input
                    type="radio"
                    name="ai_provider"
                    checked={settings.ai_provider === 'local_classical'}
                    onChange={() => onSettingsChange({ ...settings, ai_provider: 'local_classical' })}
                    className="accent-blue-600"
                  />
                  <div className="flex-1">
                    <span className="text-xs font-semibold text-amber-300 flex items-center gap-1">
                      <Sparkles size={13} className="text-amber-400" />
                      AI Temporal Reconstruction & Inpainting (Recommended)
                    </span>
                    <span className="text-[10px] text-slate-400 block">Dense optical-flow temporal recovery + Navier-Stokes diffusion. Cleanly erases static, animated, and wireframe overlays without halos.</span>
                  </div>
                </label>

                <label className="flex items-center gap-2 p-2 rounded-lg bg-dark-900 border border-dark-600 cursor-pointer hover:border-blue-500 transition-all">
                  <input
                    type="radio"
                    name="ai_provider"
                    checked={settings.ai_provider === 'reverse_alpha'}
                    onChange={() => onSettingsChange({ ...settings, ai_provider: 'reverse_alpha' })}
                    className="accent-blue-600"
                  />
                  <div className="flex-1">
                    <span className="text-xs font-medium text-slate-200 block">Precision Reverse-Alpha (Static Only)</span>
                    <span className="text-[10px] text-slate-500">Deterministic inverse alpha blending for static, non-animated overlays</span>
                  </div>
                </label>
              </div>

              {settings.processing_engine === 'browser_webgpu' && settings.ai_provider === 'local_classical' && (
                <div className="mt-2 p-3 bg-blue-950/30 border border-blue-500/30 rounded-lg text-xs space-y-1">
                  <div className="flex items-start gap-2">
                    <CheckCircle2 size={15} className="text-blue-400 shrink-0 mt-0.5" />
                    <div className="text-[11px] leading-snug">
                      <p className="text-blue-200 font-medium">Local WebGPU optical-flow & diffusion active.</p>
                      <p className="text-slate-400 mt-0.5">
                        Uses dense optical-flow donor warping, confidence-weighted temporal recovery, and GPU diffusion fallback. Cleanly restores animated and static overlay regions.
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Alpha Gain Fine-Tuning Slider */}
            {settings.ai_provider === 'reverse_alpha' && (
              <div className="p-3 bg-blue-950/20 border border-blue-800/40 rounded-lg space-y-1.5">
                <div className="flex justify-between text-xs text-slate-300">
                  <span className="font-semibold text-blue-300">Alpha Gain Multiplier</span>
                  <span className="font-mono text-blue-400">{(settings.reverse_alpha_gain ?? (settings.processing_engine === 'browser_webgpu' ? 0.5 : 1.0)).toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min="0.2"
                  max="1.8"
                  step="0.05"
                  value={settings.reverse_alpha_gain ?? (settings.processing_engine === 'browser_webgpu' ? 0.5 : 1.0)}
                  onChange={(e) => onSettingsChange({ ...settings, reverse_alpha_gain: parseFloat(e.target.value) })}
                  className="w-full accent-blue-500 h-1.5 bg-dark-900 rounded-lg cursor-pointer"
                />
                <p className="text-[10px] text-slate-400">Compensates for video compression loss along clean-up region edges.</p>
              </div>
            )}

            {/* Export Resolution */}
            <div>
              <label className="text-xs font-semibold text-slate-300 block mb-1.5">Export Resolution</label>
              <select
                value={settings.export_resolution}
                onChange={(e) => onSettingsChange({ ...settings, export_resolution: e.target.value as any })}
                className="w-full bg-dark-900 text-xs text-slate-200 rounded-lg p-2 border border-dark-600 focus:outline-none focus:border-blue-500"
              >
                <option value="original">Original Source Resolution</option>
                <option value="720p">720p HD</option>
                <option value="1080p">1080p Full HD</option>
                <option value="1440p">1440p QHD</option>
                <option value="2160p">2160p 4K UHD</option>
                <option value="1.5x">1.5× Crisp Upscale</option>
                <option value="2x">2.0× Direct Upscale</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Estimation Card & Action Buttons */}
      <div className="p-4 border-t border-dark-700 bg-dark-900/80 space-y-3">
        {estimation && (
          <div className="p-2.5 rounded-lg bg-dark-800 border border-dark-600 space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-slate-400">
              <span>Workload Estimation:</span>
              <button
                onClick={onRefreshEstimate}
                className="text-[11px] text-blue-400 hover:underline"
              >
                Refresh
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px] pt-1">
              <div className="bg-dark-900/60 p-1.5 rounded flex items-center justify-between">
                <span className="text-slate-400">Frames:</span>
                <span className="text-slate-200 font-bold">{estimation.total_frames}</span>
              </div>
              <div className="bg-dark-900/60 p-1.5 rounded flex items-center justify-between">
                <span className="text-slate-400">Estimated Calls:</span>
                <span className="text-blue-400 font-bold">{estimation.estimated_api_calls}</span>
              </div>
              <div className="bg-dark-900/60 p-1.5 rounded flex items-center justify-between">
                <span className="text-slate-400">Temporal:</span>
                <span className="text-emerald-400 font-bold">{estimation.frames_likely_temporal}</span>
              </div>
              <div className="bg-dark-900/60 p-1.5 rounded flex items-center justify-between">
                <span className="text-slate-400">Est. Time:</span>
                <span className="text-slate-200 font-bold">{Math.round(estimation.estimated_duration_sec)}s</span>
              </div>
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <button
            onClick={onGeneratePreview}
            disabled={isPreviewing || isProcessing}
            className="flex-1 py-2.5 px-3 bg-dark-700 hover:bg-dark-600 disabled:opacity-50 text-slate-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all shadow border border-dark-600"
          >
            <Eye size={14} />
            {isPreviewing ? 'Generating...' : 'Preview 3s'}
          </button>

          <button
            onClick={onStartFullProcess}
            disabled={isProcessing}
            className="flex-1 py-2.5 px-3 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all shadow-lg shadow-blue-500/20"
          >
            <Play size={14} />
            {isProcessing ? 'Processing...' : 'Clean & Enhance'}
          </button>
        </div>
      </div>
    </div>
  );
};

