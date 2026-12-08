/**
 * TermsModal — AIVE Terms of Service & Licensing Cockpit
 *
 * Governs free trial usage (10 generations/day), ₹29/month Pro Unlimited autopay
 * subscription terms, cancellation policy, intellectual property, and acceptable use.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import {
  X, FileText, CheckCircle2, RefreshCw, CreditCard,
  AlertTriangle, Scale, Mail, ArrowRight, ShieldCheck,
  Check, Award
} from 'lucide-react';

interface TermsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenPricing: () => void;
}

export function TermsModal({ isOpen, onClose, onOpenPricing }: TermsModalProps) {
  if (!isOpen) return null;

  const sections = [
    {
      icon: CheckCircle2,
      badge: 'DAILY RESET 5 AM IST',
      title: '1. Daily Free Tier (10 Generations / Day)',
      content:
        'Every user account registered via Google OAuth receives 10 complimentary full video enhancements daily, resetting automatically every morning at 5:00 AM IST. Each completed video export decrements your daily count. Once your daily quota is reached, further video enhancements require either waiting for the 5:00 AM IST reset or upgrading to Pro Unlimited.',
      glow: '#38bdf8',
    },
    {
      icon: RefreshCw,
      badge: '₹29/MONTH AUTOPAY',
      title: '2. Pro Unlimited Subscription & Monthly Autopay',
      content:
        'The Pro Unlimited tier is priced at ₹29 per month (inclusive of applicable GST). Upon subscribing, recurring autopay is established via UPI Autopay, Debit Card, or Credit Card. Your subscription will renew automatically every 30 days for uninterrupted unlimited video enhancement.',
      glow: '#34d399',
    },
    {
      icon: CreditCard,
      badge: '1-CLICK CANCELLATION',
      title: '3. Cancellation & Refund Policy',
      content:
        'You may cancel your recurring autopay subscription at any time with immediate effect through the account menu or pricing panel. Zero cancellation fees apply. Following cancellation, your unlimited access remains active until the end of the current 30-day billing period. Refund inquiries may be submitted to support@aivideoenhancer.in within 7 days of renewal.',
      glow: '#818cf8',
    },
    {
      icon: Scale,
      badge: '100% USER OWNED',
      title: '4. Intellectual Property & Commercial Rights',
      content:
        'You retain 100% of the ownership, copyright, and commercial distribution rights to all video files processed through AIVE. Because video computation is executed strictly on your local device graphics hardware, AIVE claims zero license, ownership, or intellectual property rights over any source media or enhanced outputs.',
      glow: '#10b981',
    },
    {
      icon: AlertTriangle,
      badge: 'COMPLIANCE',
      title: '5. Acceptable Use Policy',
      content:
        'You agree not to use AIVE to process unlawful, defamatory, infringing, or malicious content. You are solely responsible for ensuring you have the legal right or license to modify, enhance, or distribute any video footage you process.',
      glow: '#f59e0b',
    },
    {
      icon: FileText,
      badge: 'WEBGPU / METAL',
      title: '6. Hardware & Performance Limitations',
      content:
        'AIVE relies on your browser’s local graphics hardware (WebGPU/WebCodecs). Processing speed, maximum export resolution (e.g. 4K/HDR10), and frame rendering throughput depend on your computer’s GPU memory and browser version. Release 1 is optimized for Google Chrome on desktop.',
      glow: '#a855f7',
    },
  ];

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="AIVE Terms of Service"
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
            <div className="w-11 h-11 rounded-xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shadow-lg shadow-indigo-500/15">
              <FileText size={22} className="animate-pulse" />
            </div>
            <div>
              <div className="hitech-modal-title">
                <span>Terms of Service</span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-indigo-500/10 border border-indigo-500/30 text-indigo-400">
                  SPEC V2.4
                </span>
              </div>
              <p className="hitech-modal-subtitle">
                Clear terms, 100% user copyright retention &amp; flexible autopay · October 2026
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
          {/* Quick Rights Matrix Banner */}
          <div className="rounded-xl bg-gradient-to-r from-indigo-500/15 via-blue-500/10 to-transparent border border-indigo-500/30 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-indigo-300 uppercase tracking-wider flex items-center gap-1.5">
                <Award size={14} /> Core Licensing Agreement
              </h3>
              <span className="text-[10px] font-mono text-indigo-400 font-bold">
                COMMERCIAL RIGHTS: 100% YOURS
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Because AIVE processes video entirely inside your local browser memory, we hold no claims over your footage, your copyright, or your creations. Cleaned and upscaled videos are completely yours to monetize, broadcast, or share.
            </p>
          </div>

          {/* Detailed Terms Sections */}
          <div className="space-y-3">
            {sections.map((sec, i) => {
              const IconComp = sec.icon;
              return (
                <div
                  key={i}
                  className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-1.5 transition-all hover:border-indigo-500/40 hover:-translate-y-0.5"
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

          {/* Autopay Recurring Notice */}
          <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/20 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-indigo-300 flex items-center gap-1.5">
                <RefreshCw size={13} /> Monthly Autopay Security Guarantee
              </div>
              <div className="text-[11px] text-slate-400">
                Cancel your ₹29/month subscription at any time with a single click. Zero lock-in.
              </div>
            </div>
            <button
              onClick={() => {
                onClose();
                onOpenPricing();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-md shrink-0 cursor-pointer"
            >
              <span>View Pricing</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="hitech-modal-footer">
          <span>AIVE Legal // aivideoenhancer.in</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold transition-all cursor-pointer text-xs"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
