/**
 * UserProfileModal — Hi-Tech Neural Workstation & User Dashboard
 *
 * Full-featured cockpit dashboard displaying user identity, daily quota reactor,
 * processing telemetry, Pro subscription status, and integrated session control.
 */

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X, User, ShieldCheck, Sparkles, CreditCard, RefreshCw,
  LogOut, CheckCircle2, AlertCircle, ArrowUpRight, Zap,
  Activity, Cpu, HardDrive, Clock, Lock, Layers, Film
} from 'lucide-react';
import { AuthUser } from '../hooks/useAuth';
import { SignOutModal } from './SignOutModal';

interface UserProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: AuthUser;
  onSignOut: () => void;
  onOpenPricing: () => void;
  onCancelSubscription: () => Promise<boolean>;
}

export function UserProfileModal({
  isOpen,
  onClose,
  user,
  onSignOut,
  onOpenPricing,
  onCancelSubscription,
}: UserProfileModalProps) {
  const [cancelling, setCancelling] = useState(false);
  const [cancelStatus, setCancelStatus] = useState<string | null>(null);
  const [showSignOutModal, setShowSignOutModal] = useState(false);

  if (!isOpen) return null;

  const isSubscribed = Boolean(user.is_subscribed);
  const generationsCount = user.generations_count ?? 0;
  const freeLimit = user.free_limit ?? 10;
  const freeLeft = user.free_generations_left ?? Math.max(0, freeLimit - generationsCount);
  const usedToday = Math.max(0, freeLimit - freeLeft);
  const usagePercent = isSubscribed
    ? 100
    : Math.min(100, Math.round((usedToday / freeLimit) * 100));

  const handleCancelClick = async () => {
    if (
      !window.confirm(
        'Are you sure you want to cancel your ₹29/month Pro autopay subscription? You will retain access until the end of this billing cycle.'
      )
    ) {
      return;
    }
    setCancelling(true);
    setCancelStatus(null);
    try {
      const ok = await onCancelSubscription();
      if (ok) {
        setCancelStatus('Your recurring autopay subscription has been cancelled.');
      }
    } finally {
      setCancelling(false);
    }
  };

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="AIVE User Dashboard & Control Center"
    >
      {/* Backdrop */}
      <div className="hitech-modal-backdrop" onClick={onClose} />

      {/* Main Holographic Window */}
      <div className="hitech-modal-window hitech-dashboard-card">
        {/* Animated Conic Border Beam */}
        <div className="hitech-modal-beam" />

        {/* Top Cyber HUD Header */}
        <div className="hitech-modal-header">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="hitech-live-dot" />
              <span className="font-mono text-[10px] tracking-wider uppercase text-sky-400 font-bold">
                WORKSTATION CONTROL // USER DASHBOARD
              </span>
            </div>
            <h2 className="hitech-modal-title text-base sm:text-xl">
              User Dashboard &amp; Telemetry
            </h2>
            <p className="hitech-modal-subtitle text-xs">
              Hardware-accelerated account quota, subscription tier &amp; session telemetry.
            </p>
          </div>
          <button
            onClick={onClose}
            className="hitech-close-btn"
            aria-label="Close Dashboard"
          >
            <X size={18} />
          </button>
        </div>

        {/* Dashboard Body */}
        <div className="hitech-modal-body gap-5">
          {/* Top Identity & Status Banner */}
          <div className="p-4 sm:p-5 rounded-2xl bg-white/[0.03] border border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="hitech-avatar-stage">
                <div className="hitech-avatar-radar" />
                {user.picture ? (
                  <img
                    src={user.picture}
                    alt={user.name}
                    referrerPolicy="no-referrer"
                    className="w-13 h-13 rounded-full border-2 border-sky-400/40 object-cover shadow-lg relative z-10"
                  />
                ) : (
                  <div className="w-13 h-13 rounded-full bg-gradient-to-br from-blue-600 to-sky-500 flex items-center justify-center text-white text-lg font-black border-2 border-sky-400/40 shadow-lg relative z-10">
                    {user.name ? user.name.charAt(0).toUpperCase() : 'U'}
                  </div>
                )}
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm sm:text-base font-bold text-white truncate">
                    {user.name || 'AIVE Creator'}
                  </h3>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[10px] font-mono font-bold">
                    <ShieldCheck size={11} /> OAUTH VERIFIED
                  </span>
                </div>
                <div className="text-xs text-slate-400 font-mono truncate mt-0.5">
                  {user.email || 'creator@aivideoenhancer.in'}
                </div>
              </div>
            </div>

            {/* Plan Pill */}
            <div className="sm:self-center">
              {isSubscribed ? (
                <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 shadow-lg shadow-emerald-500/10">
                  <Zap size={14} className="text-emerald-400 fill-emerald-400" />
                  <div className="text-left font-mono">
                    <div className="text-xs font-black uppercase tracking-wider">PRO UNLIMITED</div>
                    <div className="text-[9px] text-emerald-400/80">₹29/MO AUTOPAY ACTIVE</div>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-300">
                  <Sparkles size={14} className="text-sky-400" />
                  <div className="text-left font-mono">
                    <div className="text-xs font-black uppercase tracking-wider">FREE STARTER</div>
                    <div className="text-[9px] text-slate-400">10 DAILY ENHANCEMENTS</div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Cockpit 2-Column Grid */}
          <div className="hitech-dashboard-grid">
            {/* Left Column: Daily Quota Reactor & Processing Telemetry */}
            <div className="hitech-dashboard-panel">
              <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
                <div className="text-xs font-bold text-white flex items-center gap-1.5">
                  <Activity size={14} className="text-sky-400" />
                  <span>Daily Quota Reactor</span>
                </div>
                <span className="text-[10px] font-mono text-slate-400 flex items-center gap-1">
                  <Clock size={11} /> 5:00 AM IST Reset
                </span>
              </div>

              {/* Reactor Gauge */}
              <div className="space-y-2">
                <div className="flex justify-between items-baseline text-xs font-mono">
                  <span className="text-slate-300">Active Daily Capacity</span>
                  <span className="text-sky-400 font-bold">
                    {isSubscribed ? 'UNCAPPED (Unlimited)' : `${freeLeft} of ${freeLimit} Left`}
                  </span>
                </div>

                <div className="hitech-meter-bar">
                  <div
                    className="hitech-meter-fill"
                    style={{
                      width: isSubscribed ? '100%' : `${Math.min(100, (freeLeft / freeLimit) * 100)}%`,
                    }}
                  />
                </div>

                <div className="flex justify-between text-[10px] text-slate-400 font-mono pt-1">
                  <span>{isSubscribed ? 'Zero daily limits' : `${usedToday} enhancements used today`}</span>
                  <span>{isSubscribed ? '100% Unlimited' : `${Math.round((freeLeft / freeLimit) * 100)}% Available`}</span>
                </div>
              </div>

              {/* Hardware & Processing Stats */}
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5 font-mono text-[11px]">
                <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 space-y-1">
                  <div className="text-[10px] text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <Film size={11} className="text-sky-400" />
                    <span>Total Runs</span>
                  </div>
                  <div className="text-lg font-black text-white">
                    {generationsCount}
                  </div>
                  <div className="text-[9px] text-slate-500">Processed to date</div>
                </div>

                <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 space-y-1">
                  <div className="text-[10px] text-slate-400 uppercase tracking-wider flex items-center gap-1">
                    <Cpu size={11} className="text-emerald-400" />
                    <span>Engine</span>
                  </div>
                  <div className="text-xs font-bold text-emerald-400 truncate">
                    WebGPU WGSL
                  </div>
                  <div className="text-[9px] text-slate-500">Local VRAM execution</div>
                </div>
              </div>

              {/* Privacy Sovereign Note */}
              <div className="p-2.5 rounded-xl bg-sky-500/5 border border-sky-500/15 text-[10px] text-slate-400 flex items-center gap-2">
                <Lock size={12} className="text-sky-400 shrink-0" />
                <span>Zero Server Video Uploads: Computation stays strictly in local browser VRAM.</span>
              </div>
            </div>

            {/* Right Column: Plan Management & Action Center */}
            <div className="hitech-dashboard-panel justify-between">
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
                  <div className="text-xs font-bold text-white flex items-center gap-1.5">
                    <CreditCard size={14} className="text-emerald-400" />
                    <span>Subscription Plan</span>
                  </div>
                  <span className="text-[10px] font-mono text-emerald-400 font-bold uppercase">
                    {isSubscribed ? 'MONTHLY AUTOPAY' : 'STARTER TIER'}
                  </span>
                </div>

                {/* Plan Card */}
                {!isSubscribed ? (
                  <div className="p-4 rounded-xl bg-gradient-to-br from-emerald-950/30 to-slate-900 border border-emerald-500/30 space-y-3">
                    <div className="flex items-center gap-2">
                      <Zap size={16} className="text-emerald-400" />
                      <div className="text-xs font-bold text-white">Upgrade to Pro Unlimited</div>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      Enjoy uncapped video enhancements, 4K UHD upscale exports, Cinema HDR10 mastering, and batch processing.
                    </p>
                    <div className="flex items-baseline gap-1 text-white font-mono">
                      <span className="text-2xl font-black text-emerald-400">₹29</span>
                      <span className="text-xs text-slate-400">/ month</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenPricing();
                      }}
                      className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-lg shadow-emerald-500/20 cursor-pointer"
                    >
                      <Sparkles size={13} />
                      <span>Upgrade to Pro (₹29/mo)</span>
                    </button>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-3">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 size={16} className="text-emerald-400" />
                      <div className="text-xs font-bold text-white">Pro Unlimited Plan Active</div>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      Automatic recurring payment via UPI Autopay / Card. You have unrestricted access to 4K exports and concurrent batch inpainting.
                    </p>
                    <button
                      type="button"
                      onClick={handleCancelClick}
                      disabled={cancelling}
                      className="w-full py-2 rounded-xl bg-white/5 hover:bg-rose-500/15 border border-white/10 hover:border-rose-500/30 text-slate-400 hover:text-rose-400 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw size={12} className={cancelling ? 'animate-spin' : ''} />
                      <span>Cancel Autopay Subscription</span>
                    </button>
                  </div>
                )}

                {cancelStatus && (
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-300 text-[11px] text-center font-mono">
                    {cancelStatus}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="space-y-2 pt-2 border-t border-white/5">
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md shadow-blue-600/20 transition-all cursor-pointer"
                >
                  <Film size={13} />
                  <span>Launch Video Studio Workspace</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowSignOutModal(true)}
                  className="w-full py-2 rounded-xl bg-white/5 hover:bg-rose-500/10 hover:border-rose-500/20 text-slate-400 hover:text-rose-400 border border-white/5 text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                >
                  <LogOut size={13} />
                  <span>Sign Out Session</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Cyber HUD Footer */}
        <div className="hitech-modal-footer">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>AUTHENTICATED CLIENT NODE // SECURE</span>
          </div>
          <span className="text-[10px] text-slate-500 font-mono">AIVE-ID: {user.sub.slice(0, 12)}…</span>
        </div>
      </div>

      {/* Hi-Tech Sign Out Confirmation Modal */}
      <SignOutModal
        isOpen={showSignOutModal}
        onClose={() => setShowSignOutModal(false)}
        onConfirmSignOut={() => {
          setShowSignOutModal(false);
          onClose();
          onSignOut();
        }}
        userName={user.name}
        userEmail={user.email}
      />
    </div>
  );

  return createPortal(modal, document.body);
}

// Re-export as UserDashboardModal as well for modern imports
export const UserDashboardModal = UserProfileModal;
