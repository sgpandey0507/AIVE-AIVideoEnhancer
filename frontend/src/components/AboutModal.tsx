/**
 * AboutModal — AIVE Next-Gen About & Architecture Cockpit
 *
 * Demonstrates AIVE's mission, local WebGPU processing engine,
 * zero-cloud-upload architecture, and video enhancement pipeline.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import {
  X, Cpu, ShieldCheck, Zap, Layers, Sparkles,
  CheckCircle2, Film, Globe, HeartHandshake, ArrowRight,
  Activity, Monitor, Database, Maximize2
} from 'lucide-react';

interface AboutModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenPricing: () => void;
}

export function AboutModal({ isOpen, onClose, onOpenPricing }: AboutModalProps) {
  if (!isOpen) return null;

  const highlights = [
    {
      icon: Cpu,
      badge: 'HARDWARE DIRECT',
      title: '100% Client-Side WebGPU Engine',
      description:
        'Harnesses your local GPU directly via WebGPU WGSL shaders and WebCodecs. Frame rendering and tensor inpainting execute in your browser tab at 60 FPS hardware-accelerated speeds.',
      glow: '#38bdf8',
    },
    {
      icon: ShieldCheck,
      badge: '0 BYTES CLOUD',
      title: 'Zero Video Upload Privacy',
      description:
        'Your raw video files never touch external servers or third-party cloud queues. Computation stays strictly in local VRAM, ensuring confidential and commercial media remain sovereign.',
      glow: '#34d399',
    },
    {
      icon: Sparkles,
      badge: 'TEMPORAL FLOW',
      title: 'Smart Clean & TV Enhancement',
      description:
        'Multi-frame temporal tensor algorithms seamlessly reconstruct target overlay and artifact regions while preserving sub-pixel film grain, micro-textures, and high-framerate fluid motion.',
      glow: '#818cf8',
    },
    {
      icon: Layers,
      badge: 'BT.2020 10-BIT',
      title: '4K & HDR10 High-Bit Dynamic Range',
      description:
        'Export restored videos in native 1080p, 1440p, or neural-upscaled 4K with cinema-grade 10-bit Rec.2100 PQ HDR10 mastering calibrated for modern OLED displays.',
      glow: '#a855f7',
    },
  ];

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="About AIVE Architecture"
    >
      {/* Backdrop with Blur */}
      <div className="hitech-modal-backdrop-bg" onClick={onClose} />

      {/* Main Cockpit Window */}
      <div className="hitech-modal-window max-w-3xl">
        {/* Rotating Sci-Fi Border Beam */}
        <div className="hitech-modal-beam" aria-hidden="true" />

        {/* Reticles */}
        <div className="hitech-reticle hitech-reticle-tl" aria-hidden="true" />
        <div className="hitech-reticle hitech-reticle-tr" aria-hidden="true" />
        <div className="hitech-reticle hitech-reticle-bl" aria-hidden="true" />
        <div className="hitech-reticle hitech-reticle-br" aria-hidden="true" />

        {/* Top Header */}
        <div className="hitech-modal-header">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-center text-sky-400 shadow-lg shadow-blue-500/15">
              <Film size={22} className="animate-pulse" />
            </div>
            <div>
              <div className="hitech-modal-title">
                <span>About AIVE</span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-sky-500/10 border border-sky-500/30 text-sky-400">
                  CORE V4.2
                </span>
              </div>
              <p className="hitech-modal-subtitle">
                Next-generation on-device AI video restoration &amp; 4K HDR mastering
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="hitech-close-btn"
            aria-label="Close"
          >
            <X size={17} />
          </button>
        </div>

        {/* Content Body */}
        <div className="hitech-modal-body">
          {/* Mission HUD Box */}
          <div className="rounded-xl bg-sky-500/10 border border-sky-500/25 p-4 space-y-2 relative overflow-hidden">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-sky-400 uppercase tracking-wider flex items-center gap-1.5">
                <Zap size={14} /> Mission &amp; Engineering Philosophy
              </h3>
              <span className="text-[10px] font-mono text-sky-300 font-semibold flex items-center gap-1">
                <span className="hitech-status-online" /> LOCAL HARDWARE ACCELERATED
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              AIVE replaces high-latency cloud rendering queues with instantaneous, privacy-preserving browser GPU computation. Leveraging modern WebGPU graphics pipelines and WebCodecs hardware decoders, creators and studios restore AI-generated footage directly inside their browser tab with zero packet uploads and complete data sovereignty.
            </p>
          </div>

          {/* Interactive Neural Pipeline Flowchart (Motion Graphic) */}
          <div className="hitech-pipeline-card">
            <div className="flex items-center justify-between mb-3 text-[11px] font-mono">
              <span className="text-sky-400 font-bold flex items-center gap-1.5">
                <Activity size={13} /> NEURAL PROCESSING PIPELINE
              </span>
              <span className="text-slate-400">LATENCY: 0ms CLOUD</span>
            </div>

            <div className="hitech-pipeline-grid">
              <div className="hitech-pipeline-step">
                <span className="hitech-step-num">STAGE 01</span>
                <Film size={18} className="text-sky-400 mx-auto" />
                <span className="text-xs font-bold text-white">Stream Ingest</span>
                <span className="text-[10px] text-slate-400">WebCodecs Decoders</span>
              </div>
              <div className="hitech-pipeline-step">
                <span className="hitech-step-num">STAGE 02</span>
                <Sparkles size={18} className="text-blue-400 mx-auto" />
                <span className="text-xs font-bold text-white">AI Inpainting</span>
                <span className="text-[10px] text-slate-400">Temporal Flow Shader</span>
              </div>
              <div className="hitech-pipeline-step">
                <span className="hitech-step-num">STAGE 03</span>
                <Maximize2 size={18} className="text-indigo-400 mx-auto" />
                <span className="text-xs font-bold text-white">4K Tensor Upscale</span>
                <span className="text-[10px] text-slate-400">Bicubic Edge Kernel</span>
              </div>
              <div className="hitech-pipeline-step">
                <span className="hitech-step-num">STAGE 04</span>
                <Monitor size={18} className="text-emerald-400 mx-auto" />
                <span className="text-xs font-bold text-white">HDR10 Master</span>
                <span className="text-[10px] text-slate-400">Rec.2100 PQ 10-Bit</span>
              </div>
            </div>
          </div>

          {/* Core Highlights Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {highlights.map((h, i) => {
              const IconComp = h.icon;
              return (
                <div
                  key={i}
                  className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-2 transition-all hover:border-sky-500/40 hover:-translate-y-0.5"
                >
                  <div className="flex items-center justify-between">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center"
                      style={{ background: `${h.glow}20`, color: h.glow }}
                    >
                      <IconComp size={16} />
                    </div>
                    <span
                      className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded"
                      style={{ background: `${h.glow}15`, color: h.glow }}
                    >
                      {h.badge}
                    </span>
                  </div>
                  <h4 className="text-xs font-bold text-white">{h.title}</h4>
                  <p className="text-[11px] text-slate-400 leading-relaxed">{h.description}</p>
                </div>
              );
            })}
          </div>

          {/* Technical Specifications Matrix */}
          <div className="space-y-2.5">
            <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
              <Globe size={13} className="text-sky-400" /> System Specifications
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
              <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3">
                <span className="text-[10px] text-slate-500 uppercase font-mono block">Compute Architecture</span>
                <strong className="text-sky-400 text-xs mt-1 block font-mono">WebGPU (Metal/Vulkan)</strong>
              </div>
              <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3">
                <span className="text-[10px] text-slate-500 uppercase font-mono block">Encoding Codecs</span>
                <strong className="text-white text-xs mt-1 block font-mono">HEVC / ProRes / H.264</strong>
              </div>
              <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3">
                <span className="text-[10px] text-slate-500 uppercase font-mono block">Max Output Fidelity</span>
                <strong className="text-white text-xs mt-1 block font-mono">3840×2160 UHD (4K)</strong>
              </div>
              <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3">
                <span className="text-[10px] text-slate-500 uppercase font-mono block">Cloud Transmission</span>
                <strong className="text-emerald-400 text-xs mt-1 block font-mono">0 MB (100% In-Device)</strong>
              </div>
            </div>
          </div>

          {/* Pricing Banner */}
          <div className="rounded-xl bg-gradient-to-r from-emerald-500/15 via-teal-500/10 to-transparent border border-emerald-500/30 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg shadow-emerald-500/10">
            <div>
              <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                <Sparkles size={14} /> 10 Free Enhancements Every Day
              </div>
              <div className="text-[11px] text-slate-300 mt-0.5">
                Resets daily at 5:00 AM IST. Upgrade to Pro Unlimited for ₹29/mo with 1-click autopay.
              </div>
            </div>
            <button
              onClick={() => {
                onClose();
                onOpenPricing();
              }}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 text-xs font-bold transition-all shadow-md cursor-pointer shrink-0 flex items-center gap-1.5"
            >
              <span>Explore Pricing</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="hitech-modal-footer">
          <span>AIVE // aivideoenhancer.in · © {new Date().getFullYear()}</span>
          <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
            <HeartHandshake size={14} />
            <span>Built for Creators Worldwide</span>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
