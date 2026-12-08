/**
 * SignOutModal — Hi-Tech Cyberpunk Session Disconnect & Logout Confirmation
 *
 * Provides a cinematic session termination confirmation dialog before executing
 * state cleanup and local token revocation.
 */

import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, LogOut, ShieldAlert, ShieldCheck, AlertTriangle, RefreshCw, Lock } from 'lucide-react';

interface SignOutModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirmSignOut: () => void;
  userName?: string;
  userEmail?: string;
}

export function SignOutModal({
  isOpen,
  onClose,
  onConfirmSignOut,
  userName,
  userEmail,
}: SignOutModalProps) {
  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="Confirm Session Sign Out"
    >
      {/* Backdrop */}
      <div className="hitech-modal-backdrop" onClick={onClose} />

      {/* Main Holographic Window */}
      <div className="hitech-modal-window hitech-signout-card">
        {/* Animated Conic Border Beam with Crimson Tone */}
        <div
          className="hitech-modal-beam"
          style={{
            background:
              'conic-gradient(from 0deg, transparent 0deg, transparent 270deg, #f43f5e 320deg, #fb7185 360deg)',
          }}
        />

        {/* Top Cyber HUD Header */}
        <div className="hitech-modal-header">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
              <span className="font-mono text-[10px] tracking-wider uppercase text-rose-400 font-bold">
                TERMINATION // SESSION DISCONNECT
              </span>
            </div>
            <h2 className="hitech-modal-title text-base sm:text-lg text-white">
              Disconnect Session?
            </h2>
            <p className="hitech-modal-subtitle text-xs">
              Confirm logout to end your current authenticated workstation session.
            </p>
          </div>
          <button
            onClick={onClose}
            className="hitech-close-btn"
            aria-label="Cancel Logout"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="hitech-modal-body gap-5 text-center">
          {/* Animated Crimson Warning Crest */}
          <div className="flex flex-col items-center justify-center pt-2">
            <div className="hitech-signout-warning-crest">
              <div className="hitech-signout-ring" />
              <LogOut size={26} className="text-rose-400" />
            </div>
          </div>

          {/* User Details Notice */}
          <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/5 space-y-1">
            <div className="text-xs font-bold text-white">
              {userName || 'Active User'}
            </div>
            <div className="text-[11px] font-mono text-slate-400 truncate">
              {userEmail || 'creator@aivideoenhancer.in'}
            </div>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed max-w-[340px] mx-auto">
            Your active local WebGPU caches and scratch frames will be purged from browser memory. Your saved daily quota and Pro status remain sovereign on your account.
          </p>

          {/* Action Buttons */}
          <div className="flex items-center gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="hitech-signout-cancel-btn"
            >
              <ShieldCheck size={14} className="text-sky-400" />
              <span>Stay Signed In</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onConfirmSignOut();
              }}
              className="hitech-signout-confirm-btn"
            >
              <LogOut size={14} />
              <span>Confirm Sign Out</span>
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="hitech-modal-footer">
          <div className="flex items-center gap-2">
            <Lock size={12} className="text-rose-400" />
            <span>Zero Data Leakage Protocol</span>
          </div>
          <span className="text-[10px] text-slate-500 font-mono">STATUS: PENDING</span>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

