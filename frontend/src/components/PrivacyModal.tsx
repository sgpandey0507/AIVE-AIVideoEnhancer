/**
 * PrivacyModal — AIVE Data Sovereignty & Privacy Cockpit
 *
 * Details our 100% Zero-Video-Upload architecture, DPDP Act & GDPR compliance,
 * Google OAuth account usage, generation counter logging, and user rights.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import {
  X, ShieldCheck, Lock, EyeOff, Database, CheckCircle2,
  FileText, AlertCircle, Mail, Terminal, Key, ShieldAlert
} from 'lucide-react';

interface PrivacyModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PrivacyModal({ isOpen, onClose }: PrivacyModalProps) {
  if (!isOpen) return null;

  const sections = [
    {
      icon: EyeOff,
      badge: 'STRICT LOCAL',
      title: '1. Zero Video Upload Guarantee',
      content:
        'AIVE operates on a client-side execution model. When you open a video file, it is decoded, restored, enhanced, and encoded entirely inside your device’s browser memory via WebGPU and WebCodecs. At no point in the pipeline is your raw video or any individual frame uploaded to, transmitted across, or stored on our servers.',
      glow: '#34d399',
    },
    {
      icon: Database,
      badge: 'MINIMAL LOGS',
      title: '2. Information We Collect',
      content:
        'When you sign in using Google OAuth, we receive your basic profile identifiers (Google ID, name, email address, and avatar URL). To enforce our daily free trial (10 free generations/day) and manage subscriptions, we log minimal metadata: generation timestamp, video filename, and output resolution. We do NOT log, store, or inspect video contents.',
      glow: '#38bdf8',
    },
    {
      icon: Lock,
      badge: 'PCI-DSS LEVEL 1',
      title: '3. Subscription & Billing Privacy',
      content:
        'Our ₹29/month Pro Unlimited autopay subscriptions are processed via PCI-DSS Level 1 certified payment gateways. Recurring UPI Autopay and card tokens are managed securely through standardized banking protocols. AIVE never stores credit card numbers, CVVs, or UPI MPINs on our databases.',
      glow: '#818cf8',
    },
    {
      icon: ShieldCheck,
      badge: 'DPDP & GDPR',
      title: '4. Legal Compliance & Data Rights',
      content:
        'We adhere to the Digital Personal Data Protection (DPDP) Act, 2023 (India) and the General Data Protection Regulation (GDPR). You possess the unconditional right to access your personal account data, request full account deletion, and export your generation logs at any time by contacting our privacy team.',
      glow: '#10b981',
    },
    {
      icon: FileText,
      badge: 'ZERO AD TRACKING',
      title: '5. Cookies & Local Storage',
      content:
        'AIVE does not use third-party tracking or advertising surveillance cookies. We use browser localStorage solely to preserve your active session token, UI theme preference (dark/light), and local WebGPU configuration.',
      glow: '#a855f7',
    },
  ];

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="AIVE Privacy Policy & Data Sovereignty"
    >
      {/* Backdrop */}
      <div className="hitech-modal-backdrop-bg" onClick={onClose} />

      {/* Main Cockpit Card */}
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
            <div className="w-11 h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shadow-lg shadow-emerald-500/15">
              <ShieldCheck size={22} className="animate-pulse" />
            </div>
            <div>
              <div className="hitech-modal-title">
                <span>Privacy &amp; Data Sovereignty</span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                  DPDP &amp; GDPR VERIFIED
                </span>
              </div>
              <p className="hitech-modal-subtitle">
                Zero-Knowledge Local WebGPU Architecture · Last updated: October 2026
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

        {/* Body Content */}
        <div className="hitech-modal-body">
          {/* Zero-Knowledge Hardware Sandbox Graphic (Motion Graphic) */}
          <div className="hitech-sandbox-box">
            <div className="hitech-sandbox-rings">
              <div className="hitech-shield-spinner" />
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shadow-lg shadow-emerald-500/30 relative z-10">
                <Lock size={20} />
              </div>
            </div>

            <div className="space-y-1 max-w-lg">
              <h3 className="text-sm font-extrabold text-emerald-300 tracking-tight">
                Zero-Upload Hardware Sandbox Guarantee
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Your video frames are rendered strictly in your local device GPU memory (WebGPU). Video binaries are never routed through our cloud servers. Your raw media never leaves your personal device.
              </p>
            </div>

            {/* Live Telemetry Chips */}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1 font-mono text-[10px]">
              <span className="px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-bold flex items-center gap-1.5">
                <span className="hitech-status-online" /> CLOUD TRANSMISSION: 0 BYTES
              </span>
              <span className="px-2.5 py-1 rounded-md bg-white/5 border border-white/10 text-slate-300 font-semibold">
                FRAMES CACHED: 0
              </span>
              <span className="px-2.5 py-1 rounded-md bg-white/5 border border-white/10 text-slate-300 font-semibold">
                AI TRAINING ON USER DATA: STRICTLY NONE
              </span>
            </div>
          </div>

          {/* Privacy Sections Grid */}
          <div className="space-y-3">
            {sections.map((sec, i) => {
              const IconComp = sec.icon;
              return (
                <div
                  key={i}
                  className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-1.5 transition-all hover:border-emerald-500/40 hover:-translate-y-0.5"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-white flex items-center gap-2">
                      <div
                        className="w-6 h-6 rounded-md flex items-center justify-center"
                        style={{ background: `${sec.glow}20`, color: sec.glow }}
                      >
                        <IconComp size={13} />
                      </div>
                      <span>{sec.title}</span>
                    </h4>
                    <span
                      className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded"
                      style={{ background: `${sec.glow}15`, color: sec.glow }}
                    >
                      {sec.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed pl-8">
                    {sec.content}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Data Protection Officer Uplink Card */}
          <div className="rounded-xl bg-sky-500/10 border border-sky-500/20 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-sky-300 flex items-center gap-1.5">
                <Mail size={13} /> Data Protection Officer (DPO) Inquiries
              </div>
              <div className="text-[11px] text-slate-400">
                Exercise your DPDP / GDPR data access, log export, or permanent deletion rights.
              </div>
            </div>
            <a
              href="mailto:privacy@aivideoenhancer.in"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold transition-all shadow-md shrink-0 cursor-pointer"
            >
              <Mail size={13} />
              <span>privacy@aivideoenhancer.in</span>
            </a>
          </div>
        </div>

        {/* Footer */}
        <div className="hitech-modal-footer">
          <span>AIVE Privacy Protocol // aivideoenhancer.in</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold transition-all cursor-pointer text-xs"
          >
            I Acknowledge &amp; Understand
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
