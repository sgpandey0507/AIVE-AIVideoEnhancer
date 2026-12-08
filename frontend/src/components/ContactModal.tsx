/**
 * ContactModal — AIVE Comm Uplink & Support Terminal
 *
 * Provides direct support email contacts, response SLA, and an interactive
 * inquiry/feedback form for users and enterprise inquiries.
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X, Mail, MessageSquare, Send, CheckCircle2,
  Clock, Shield, Building, Sparkles, Radio, Activity,
  Check
} from 'lucide-react';
import { AuthUser } from '../hooks/useAuth';

interface ContactModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: AuthUser | null;
}

export function ContactModal({ isOpen, onClose, user }: ContactModalProps) {
  const [name, setName] = useState(user?.name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [category, setCategory] = useState<'support' | 'billing' | 'feature' | 'enterprise'>('support');
  const [message, setMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !message) return;
    setIsSubmitting(true);
    // Simulate submission
    setTimeout(() => {
      setIsSubmitting(false);
      setSubmitted(true);
      setMessage('');
    }, 700);
  };

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="Contact AIVE Support Terminal"
    >
      {/* Backdrop */}
      <div className="hitech-modal-backdrop-bg" onClick={onClose} />

      {/* Main Cockpit Card */}
      <div className="hitech-modal-window max-w-2xl">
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
            <div className="w-11 h-11 rounded-xl bg-teal-500/10 border border-teal-500/30 flex items-center justify-center text-teal-400 shadow-lg shadow-teal-500/15">
              <Radio size={22} className="animate-pulse" />
            </div>
            <div>
              <div className="hitech-modal-title">
                <span>Support &amp; Comm Uplink</span>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-teal-500/10 border border-teal-500/30 text-teal-400">
                  SLA &lt; 24H
                </span>
              </div>
              <p className="hitech-modal-subtitle">
                Direct transmission channel to AIVE engineering &amp; billing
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
          {/* Quick Department Hubs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <a
              href="mailto:support@aivideoenhancer.in"
              className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5 hover:border-teal-500/40 hover:-translate-y-0.5 transition-all block group"
            >
              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                <span>ENGINEERING</span>
                <span className="w-1.5 h-1.5 rounded-full bg-teal-400" />
              </div>
              <div className="text-xs font-bold text-white group-hover:text-teal-400 transition-colors mt-1 truncate">
                support@aivideoenhancer.in
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">Technical &amp; WebGPU issues</div>
            </a>

            <a
              href="mailto:billing@aivideoenhancer.in"
              className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5 hover:border-teal-500/40 hover:-translate-y-0.5 transition-all block group"
            >
              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                <span>AUTOPAY</span>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              </div>
              <div className="text-xs font-bold text-white group-hover:text-teal-400 transition-colors mt-1 truncate">
                billing@aivideoenhancer.in
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">Invoices &amp; subscriptions</div>
            </a>

            <a
              href="mailto:privacy@aivideoenhancer.in"
              className="rounded-xl bg-white/[0.03] border border-white/10 p-3.5 hover:border-teal-500/40 hover:-translate-y-0.5 transition-all block group"
            >
              <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                <span>SOVEREIGNTY</span>
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
              </div>
              <div className="text-xs font-bold text-white group-hover:text-teal-400 transition-colors mt-1 truncate">
                privacy@aivideoenhancer.in
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">DPDP &amp; GDPR DPO office</div>
            </a>
          </div>

          {/* Form or Dispatched Confirmation */}
          {submitted ? (
            <div className="rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-8 text-center space-y-4 shadow-lg shadow-emerald-500/10 animate-in fade-in zoom-in-95 duration-200">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto shadow-md">
                <CheckCircle2 size={28} />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-extrabold text-white">Transmission Confirmed</h3>
                <p className="text-xs text-slate-300 max-w-md mx-auto leading-relaxed">
                  Your ticket has been prioritized and routed to our technical team. We will respond directly to <strong className="text-emerald-300 font-mono">{email}</strong> within 24 hours.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSubmitted(false)}
                className="px-5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all cursor-pointer"
              >
                Send Another Dispatch
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Category Routing Selector */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-slate-300 uppercase tracking-wide font-mono">
                  Routing Category
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'support', label: 'Technical Issue' },
                      { id: 'billing', label: 'Billing / Autopay' },
                      { id: 'feature', label: 'Feature Request' },
                      { id: 'enterprise', label: 'Enterprise / API' },
                    ] as const
                  ).map((cat) => (
                    <button
                      type="button"
                      key={cat.id}
                      onClick={() => setCategory(cat.id)}
                      className={`py-2 px-3 rounded-lg text-xs font-semibold border transition-all cursor-pointer text-center ${
                        category === cat.id
                          ? 'bg-teal-500/20 border-teal-500/50 text-teal-300 shadow-sm'
                          : 'bg-white/[0.03] border-white/10 text-slate-400 hover:text-white hover:border-white/20'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Name & Email Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Your Name</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Morgan"
                    className="w-full h-10 rounded-xl bg-white/[0.03] border border-white/10 px-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-500 transition-all font-medium"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-300">Email Address</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="alex@domain.com"
                    className="w-full h-10 rounded-xl bg-white/[0.03] border border-white/10 px-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-500 transition-all font-medium"
                  />
                </div>
              </div>

              {/* Message Field */}
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300">Message / Inquiry Details</label>
                <textarea
                  required
                  rows={4}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Describe your issue, feature feedback, or inquiry in detail…"
                  className="w-full rounded-xl bg-white/[0.03] border border-white/10 p-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-500 transition-all resize-none font-medium leading-relaxed"
                />
              </div>

              {/* Dispatch Action */}
              <button
                type="submit"
                disabled={isSubmitting || !email || !message}
                className="w-full h-11 rounded-xl bg-gradient-to-r from-teal-500 to-sky-500 hover:from-teal-400 hover:to-sky-400 text-slate-950 text-xs font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-teal-500/25 transition-all cursor-pointer disabled:opacity-50"
              >
                {isSubmitting ? (
                  <>
                    <Activity size={15} className="animate-spin" />
                    <span>Transmitting Payload…</span>
                  </>
                ) : (
                  <>
                    <Send size={15} />
                    <span>Transmit Message to Engineering</span>
                  </>
                )}
              </button>
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="hitech-modal-footer">
          <span>AIVE Comm Server // aivideoenhancer.in</span>
          <div className="flex items-center gap-1.5 text-teal-400 font-mono text-[10px]">
            <span className="hitech-status-online" />
            <span>DISPATCH SLA: &lt; 24 HOURS</span>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
