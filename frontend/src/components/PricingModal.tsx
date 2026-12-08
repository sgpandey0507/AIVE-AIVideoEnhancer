/**
 * PricingModal — AIVE High-Tech Subscription & Pricing Cockpit
 *
 * Details the 10 daily free trial generations (resets 5:00 AM IST) and ₹29/month
 * Pro Unlimited autopay tier. Includes interactive UPI/Card autopay activation checkout
 * and 1-click cancellation controls.
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X, Check, Sparkles, Shield, Zap, ArrowRight,
  HelpCircle, CreditCard, RefreshCw, CheckCircle2, Lock,
  ChevronDown, Activity
} from 'lucide-react';
import { AuthUser } from '../hooks/useAuth';

interface PricingModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: AuthUser | null;
  onSubscribe: () => Promise<boolean>;
  onCancelSubscription: () => Promise<boolean>;
  onOpenAuth: () => void;
}

export function PricingModal({
  isOpen,
  onClose,
  user,
  onSubscribe,
  onCancelSubscription,
  onOpenAuth,
}: PricingModalProps) {
  const [isProcessing, setIsProcessing] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [activeFaq, setActiveFaq] = useState<number | null>(null);

  if (!isOpen) return null;

  const isSubscribed = Boolean(user?.is_subscribed);
  const freeLeft = user?.free_generations_left ?? 10;

  const handleSubscribeClick = async () => {
    if (!user) {
      onOpenAuth();
      return;
    }
    setIsProcessing(true);
    setSuccessMessage(null);
    try {
      const ok = await onSubscribe();
      if (ok) {
        setSuccessMessage('🎉 Pro Unlimited Activated! Your ₹29/month autopay subscription is active.');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCancelClick = async () => {
    setIsProcessing(true);
    setSuccessMessage(null);
    try {
      const ok = await onCancelSubscription();
      if (ok) {
        setSuccessMessage('Your monthly autopay subscription has been cancelled. You can resubscribe anytime.');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const faqs = [
    {
      q: 'How does the ₹29/month autopay subscription work?',
      a: 'When you subscribe, ₹29 is set up via monthly recurring autopay (UPI Autopay, Debit/Credit Card). It renews automatically every 30 days for continuous unlimited video enhancement.',
    },
    {
      q: 'Can I cancel my autopay subscription anytime?',
      a: 'Yes, absolutely. You can cancel with 1 click directly from your account menu or this pricing modal at any time with zero penalties or questions asked.',
    },
    {
      q: 'When does the daily free quota reset?',
      a: 'Every day at 5:00 AM IST, your free tier resets back to 10 full video enhancements. If you need more before 5:00 AM IST, upgrade to Pro Unlimited for ₹29/month.',
    },
    {
      q: 'Are my videos uploaded to any cloud server?',
      a: 'No! AIVE processes your video frames locally inside your browser tab using client-side WebGPU acceleration. Your raw videos never leave your computer.',
    },
  ];

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="AIVE Pricing & Plans"
    >
      {/* Backdrop */}
      <div className="hitech-modal-backdrop-bg" onClick={onClose} />

      {/* Main Cockpit Window */}
      <div className="hitech-modal-window max-w-4xl">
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
              <Sparkles size={22} className="animate-pulse" />
            </div>
            <div>
              <div className="hitech-modal-title">
                <span>Transparent Creator Pricing</span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                  ₹29 / MO AUTOPAY
                </span>
              </div>
              <p className="hitech-modal-subtitle">
                10 free enhancements daily (resets 5:00 AM IST) or unlimited for ₹29/month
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
          {successMessage && (
            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2 animate-in fade-in duration-150">
              <CheckCircle2 size={16} className="shrink-0 text-emerald-400" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Pricing Grid */}
          <div className="hitech-pricing-grid">
            {/* 1. Free Starter Tier */}
            <div className="hitech-pricing-card">
              <div className="space-y-4">
                <div className="flex justify-between items-start">
                  <div>
                    <h3 className="text-lg font-bold text-white">Free Starter</h3>
                    <p className="text-xs text-slate-400">Perfect for casual AI video cleanup</p>
                  </div>
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-white/5 text-slate-300 border border-white/10 font-bold">
                    DAILY FREE
                  </span>
                </div>

                <div className="flex items-baseline gap-1 text-white">
                  <span className="text-3xl font-black">₹0</span>
                  <span className="text-xs text-slate-400">/ forever</span>
                </div>

                {/* Daily Quota Meter */}
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10 text-xs text-slate-300 space-y-1.5">
                  <div className="flex justify-between font-medium">
                    <span>Daily free enhancements:</span>
                    <span className="text-sky-400 font-mono font-bold" title="Resets daily at 5:00 AM IST">
                      {user ? `${freeLeft} of 10 left today` : '10 / day'}
                    </span>
                  </div>
                  <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden p-0.5 border border-sky-500/20">
                    <div
                      className="bg-gradient-to-r from-blue-500 to-sky-400 h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.min(100, (freeLeft / 10) * 100)}%` }}
                    />
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono pt-0.5">
                    Resets every morning at 5:00 AM IST
                  </div>
                </div>

                <ul className="space-y-2.5 text-xs text-slate-300 pt-1">
                  {[
                    '10 Free enhancements / day (5:00 AM IST reset)',
                    'Smart Clean AI overlay & artifact removal',
                    'Up to 1080p Full HD export',
                    '100% private in-browser WebGPU execution',
                    'No payment details or credit card required',
                  ].map((feat, i) => (
                    <li key={i} className="flex items-center gap-2">
                      <Check size={14} className="text-sky-400 shrink-0" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-6">
                <div className="w-full py-2.5 text-center text-xs font-semibold text-slate-400 bg-white/5 rounded-xl border border-white/5 font-mono">
                  {user && !isSubscribed ? 'Active Daily Plan' : 'Free Trial Ready'}
                </div>
              </div>
            </div>

            {/* 2. Pro Unlimited Tier */}
            <div className="hitech-pricing-card is-pro">
              {/* Most Popular Badge */}
              <div className="absolute top-3 right-4 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 text-[10px] font-extrabold tracking-wider uppercase shadow-md">
                MOST POPULAR
              </div>

              <div className="space-y-4">
                <div className="flex justify-between items-start">
                  <div>
                    <h3 className="text-lg font-bold text-white flex items-center gap-1.5">
                      <span>Pro Unlimited</span>
                      <Zap size={15} className="text-emerald-400 fill-emerald-400" />
                    </h3>
                    <p className="text-xs text-emerald-400/90 font-medium">Uncapped power for creators &amp; studios</p>
                  </div>
                </div>

                <div className="flex items-baseline gap-1.5 text-white">
                  <span className="text-4xl font-black text-white">₹29</span>
                  <span className="text-xs text-slate-400">/ month</span>
                  <span className="text-[10px] text-emerald-400 font-mono ml-2 font-bold px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30">
                    MONTHLY AUTOPAY
                  </span>
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">
                  Automatic monthly recurring payment via UPI Autopay or Card. Cancel anytime with 1 click directly from your profile.
                </p>

                <ul className="space-y-2.5 text-xs text-slate-200 pt-1">
                  {[
                    'Unlimited video enhancements & exports',
                    'Up to 4K UHD resolution & HDR10 conversion',
                    'Smart Clean & precision temporal inpainting',
                    'Zero server video uploads (100% private in browser)',
                    'Concurrent multi-video batch processing (up to 6)',
                    'Instant 1-click cancellation anytime with zero fee',
                  ].map((feat, i) => (
                    <li key={i} className="flex items-center gap-2">
                      <Check size={14} className="text-emerald-400 shrink-0 font-bold" />
                      <span className="font-medium text-white">{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-6">
                {isSubscribed ? (
                  <div className="space-y-2">
                    <div className="w-full py-2.5 px-4 bg-emerald-500/20 text-emerald-300 rounded-xl text-xs font-bold flex items-center justify-center gap-2 border border-emerald-500/30 font-mono">
                      <CheckCircle2 size={15} />
                      <span>Active Subscription (₹29/mo Autopay)</span>
                    </div>
                    <button
                      onClick={handleCancelClick}
                      disabled={isProcessing}
                      className="w-full py-2 text-center text-xs font-medium text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer"
                    >
                      {isProcessing ? 'Processing...' : 'Cancel Monthly Autopay'}
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={handleSubscribeClick}
                    disabled={isProcessing}
                    className="w-full py-3.5 px-4 bg-gradient-to-r from-emerald-500 via-teal-500 to-sky-500 hover:from-emerald-400 hover:to-sky-400 text-slate-950 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition-all cursor-pointer disabled:opacity-50 aive-shimmer-btn transform hover:-translate-y-0.5 active:translate-y-0"
                  >
                    {isProcessing ? (
                      <RefreshCw size={14} className="animate-spin" />
                    ) : (
                      <>
                        <CreditCard size={15} />
                        <span>Activate Pro Unlimited (₹29/mo)</span>
                        <ArrowRight size={14} />
                      </>
                    )}
                  </button>
                )}
                <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400 mt-2 font-mono">
                  <Lock size={10} className="text-emerald-400" />
                  <span>Bank-grade encryption • UPI Autopay • Cancel anytime</span>
                </div>
              </div>
            </div>
          </div>

          {/* Interactive FAQs Accordion */}
          <div className="pt-4 border-t border-white/10 space-y-3">
            <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-2 font-mono">
              <HelpCircle size={15} className="text-sky-400" />
              <span>Frequently Asked Questions</span>
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {faqs.map((faq, idx) => (
                <div
                  key={idx}
                  onClick={() => setActiveFaq(activeFaq === idx ? null : idx)}
                  className="hitech-faq-item"
                >
                  <div className="flex items-center justify-between text-xs font-bold text-white">
                    <span>{faq.q}</span>
                    <ChevronDown
                      size={14}
                      className={`text-slate-400 transition-transform ${activeFaq === idx ? 'rotate-180 text-sky-400' : ''}`}
                    />
                  </div>
                  {(activeFaq === idx || activeFaq === null) && (
                    <p className="text-[11px] text-slate-400 leading-relaxed mt-2 pt-1 border-t border-white/5">
                      {faq.a}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="hitech-modal-footer">
          <span>AIVE Autopay Billing // aivideoenhancer.in</span>
          <div className="flex items-center gap-1.5 text-emerald-400 font-mono text-[10px]">
            <Lock size={12} />
            <span>PCI-DSS LEVEL 1 VERIFIED GATEWAY</span>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
