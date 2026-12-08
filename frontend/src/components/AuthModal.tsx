/**
 * AuthModal — Next-Gen Hi-Tech Authentication & Identity Gateway
 *
 * Provides Google Identity Services integration with biometric passkey aesthetics,
 * one-click instant development access, direct email sign-in, and motion graphics.
 */

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X, ShieldCheck, Mail, ArrowRight, Sparkles, User, LogIn,
  KeyRound, Shield, CheckCircle2, Lock, Cpu, Zap
} from 'lucide-react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const GOOGLE_CLIENT_ID = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID as string | undefined;

interface AuthModalProps {
  onSuccess: (credential: string) => void;
  onClose: () => void;
  reason?: string;
  initialMode?: 'signin' | 'signup';
}

/** Lazy-load Google Identity Services script once */
function loadGsiScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.getElementById('gsi-script')) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.id = 'gsi-script';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google Identity Services'));
    document.head.appendChild(script);
  });
}

export function AuthModal({ onSuccess, onClose, reason, initialMode = 'signin' }: AuthModalProps) {
  const buttonRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup'>(initialMode);

  // Initialize Google Identity Services
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return;

    setLoading(true);
    loadGsiScript()
      .then(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const google = (window as any).google;
        if (!google?.accounts?.id) {
          setError('Google Identity Services failed to initialize.');
          return;
        }

        google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (response: { credential: string }) => {
            onSuccess(response.credential);
          },
          auto_select: false,
          cancel_on_tap_outside: false,
        });

        if (buttonRef.current) {
          google.accounts.id.renderButton(buttonRef.current, {
            type: 'standard',
            theme: 'outline',
            size: 'large',
            text: mode === 'signup' ? 'signup_with' : 'signin_with',
            shape: 'rectangular',
            logo_alignment: 'left',
            width: 290,
          });
        }

        // Trigger One-Tap
        google.accounts.id.prompt();
        setLoading(false);
      })
      .catch((e) => {
        setError(e.message);
        setLoading(false);
      });

    return () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).google?.accounts?.id?.cancel?.();
      } catch {
        /* noop */
      }
    };
  }, [onSuccess, mode]);

  // Close on Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleInstantLogin = (customEmail?: string) => {
    const targetEmail = customEmail || emailInput || 'creator@aivideoenhancer.in';
    onSuccess(`demo:${targetEmail}`);
  };

  const modal = (
    <div
      className="hitech-modal-overlay"
      aria-modal="true"
      role="dialog"
      aria-label="AIVE Authentication Gateway"
    >
      {/* Backdrop */}
      <div className="hitech-modal-backdrop" onClick={onClose} />

      {/* Main Holographic Window */}
      <div className="hitech-modal-window hitech-auth-card">
        {/* Animated Conic Border Beam */}
        <div className="hitech-modal-beam" />

        {/* Top Cyber HUD Header */}
        <div className="hitech-modal-header">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="hitech-live-dot" />
              <span className="font-mono text-[10px] tracking-wider uppercase text-sky-400 font-bold">
                NEURAL GATEWAY // AUTH PROTOCOL
              </span>
            </div>
            <h2 className="hitech-modal-title text-base sm:text-lg">
              {mode === 'signup' ? 'Create AIVE Account' : 'Welcome to AIVE'}
            </h2>
            <p className="hitech-modal-subtitle text-xs">
              {reason ?? (mode === 'signup' 
                ? 'Register now to claim 10 free full-length daily enhancements.' 
                : 'Sign in to access sovereign client-side GPU video processing.')}
            </p>
          </div>
          <button
            onClick={onClose}
            className="hitech-close-btn"
            aria-label="Close Authentication Gateway"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content Body */}
        <div className="hitech-modal-body gap-5">
          {/* Cyberpunk Animated Crest */}
          <div className="flex flex-col items-center justify-center pt-2">
            <div className="hitech-auth-crest">
              <div className="hitech-auth-crest-ring" />
              <KeyRound size={26} className="text-sky-400" />
            </div>
          </div>

          {/* Dual Cyber Mode Switcher */}
          <div className="hitech-auth-tabs">
            <button
              type="button"
              onClick={() => setMode('signin')}
              className={`hitech-auth-tab ${mode === 'signin' ? 'is-active' : ''}`}
            >
              <LogIn size={13} />
              <span>Sign In</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('signup')}
              className={`hitech-auth-tab ${mode === 'signup' ? 'is-active' : ''}`}
            >
              <Sparkles size={13} />
              <span>Sign Up (10 Free)</span>
            </button>
          </div>

          {/* Official Google GSI Button Container */}
          {GOOGLE_CLIENT_ID && (
            <div className="flex flex-col items-center gap-2 w-full pt-1">
              {loading ? (
                <div className="h-10 w-[290px] rounded-xl bg-white/5 border border-white/10 animate-pulse flex items-center justify-center text-xs text-slate-400 font-mono">
                  Initializing Google Services…
                </div>
              ) : (
                <div ref={buttonRef} className="flex justify-center" />
              )}
            </div>
          )}

          {/* Instant One-Click Access Button */}
          <div className="w-full space-y-3">
            <button
              type="button"
              onClick={() => handleInstantLogin('creator@aivideoenhancer.in')}
              className="hitech-auth-instant-btn"
              title="Instant 1-Click Access (10 Free Enhancements Every Day)"
            >
              <Zap size={15} />
              <span>
                {mode === 'signup' 
                  ? '✨ One-Click Instant Sign Up (10 Free / Day)' 
                  : '⚡ One-Click Instant Sign In'}
              </span>
            </button>

            {/* Cyber Divider */}
            <div className="flex items-center gap-3">
              <div className="h-[1px] bg-sky-500/15 flex-1" />
              <span className="text-[10px] text-slate-400 font-mono font-semibold uppercase tracking-wider">
                or sign in via email
              </span>
              <div className="h-[1px] bg-sky-500/15 flex-1" />
            </div>

            {/* Direct Email Access Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (emailInput.trim()) handleInstantLogin(emailInput.trim());
              }}
              className="hitech-auth-input-group"
            >
              <Mail size={15} className="hitech-auth-input-icon" />
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="creator@gmail.com"
                className="hitech-auth-input"
              />
              <button
                type="submit"
                className="hitech-auth-input-btn"
                title="Authenticate with email"
                aria-label="Submit Email"
              >
                <ArrowRight size={14} />
              </button>
            </form>
          </div>

          {/* Error Message Alert */}
          {error && (
            <div className="w-full p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs text-center leading-relaxed font-mono">
              {error}
            </div>
          )}

          {/* Sovereign Security & Privacy Telemetry Matrix */}
          <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[10px]">
            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5 flex items-center gap-2 text-slate-300">
              <ShieldCheck size={13} className="text-emerald-400 shrink-0" />
              <span>0 Bytes Cloud Upload</span>
            </div>
            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/5 flex items-center gap-2 text-slate-300">
              <Cpu size={13} className="text-sky-400 shrink-0" />
              <span>WebGPU Hardware VRAM</span>
            </div>
          </div>
        </div>

        {/* Bottom Cyber HUD Footer */}
        <div className="hitech-modal-footer">
          <div className="flex items-center gap-2">
            <Lock size={12} className="text-emerald-400" />
            <span>End-to-End Client Sovereignty Guaranteed</span>
          </div>
          <span className="text-[10px] text-slate-500">v2.4.0-WEBGPU</span>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
