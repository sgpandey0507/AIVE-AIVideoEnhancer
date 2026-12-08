/**
 * useAuth — AIVE Google Sign-In & Billing Quota Hook
 *
 * Stores the verified user in localStorage so the session persists across refreshes.
 * Communicates with backend SQLite database for counting generations (10 free)
 * and managing the ₹29/month Pro Unlimited autopay subscription.
 */

import { useState, useCallback, useEffect } from 'react';

export interface AuthUser {
  sub: string;
  email: string;
  name: string;
  picture: string;
  generations_count?: number;
  free_generations_left?: number;
  free_limit?: number;
  is_subscribed?: boolean;
  subscription_plan?: string;
  can_generate?: boolean;
}

const STORAGE_KEY = 'aive_user';

export const IS_DEV = typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

const DEV_USER: AuthUser = {
  sub: 'dev_user',
  email: 'dev@localhost',
  name: 'Dev User',
  picture: '',
  generations_count: 0,
  free_generations_left: 10,
  free_limit: 10,
  is_subscribed: false,
  subscription_plan: 'free',
  can_generate: true,
};

function readStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(readStoredUser);
  const [isRefreshing, setIsRefreshing] = useState(false);

  /** Refresh the user's latest generation count & subscription status from the backend DB. */
  const refreshStats = useCallback(async (currentSub?: string): Promise<AuthUser | null> => {
    const targetSub = currentSub || user?.sub;
    if (!targetSub) return null;

    try {
      setIsRefreshing(true);
      const res = await fetch(`/api/user/profile?sub=${encodeURIComponent(targetSub)}`);
      if (res.ok) {
        const stats = await res.json();
        setUser((prev) => {
          if (!prev) return null;
          const merged: AuthUser = {
            ...prev,
            generations_count: stats.generations_count,
            free_generations_left: stats.free_generations_left,
            free_limit: stats.free_limit ?? 10,
            is_subscribed: stats.is_subscribed,
            subscription_plan: stats.subscription_plan,
            can_generate: stats.can_generate,
          };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
          return merged;
        });
        return stats;
      }
    } catch (err) {
      console.warn('Failed to refresh user stats:', err);
    } finally {
      setIsRefreshing(false);
    }
    return null;
  }, [user?.sub]);

  // Sync latest stats on initial mount if a user is logged in
  useEffect(() => {
    if (user?.sub) {
      void refreshStats(user.sub);
    }
  }, [user?.sub]);

  /**
   * Verify a Google ID token credential with the backend, then store the user.
   */
  const signIn = useCallback(async (credential: string): Promise<AuthUser> => {
    if (credential === 'dev_mode') {
      // Create or load dev user in backend DB
      try {
        const res = await fetch('/api/user/profile?sub=dev_user');
        if (res.ok) {
          const stats = await res.json();
          const devWithStats = { ...DEV_USER, ...stats };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(devWithStats));
          setUser(devWithStats);
          return devWithStats;
        }
      } catch {}
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DEV_USER));
      setUser(DEV_USER);
      return DEV_USER;
    }

    const res = await fetch('/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ detail: 'Auth failed' }));
      throw new Error(err.detail ?? 'Google sign-in failed');
    }

    const verified: AuthUser = await res.json();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(verified));
    setUser(verified);
    return verified;
  }, []);

  const signOut = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setUser(null);
    if (typeof window !== 'undefined' && (window as any).google?.accounts?.id) {
      (window as any).google.accounts.id.disableAutoSelect();
    }
  }, []);

  /**
   * Record a video generation in the SQLite database.
   * Decrements free quota or checks active subscription.
   */
  const recordGeneration = useCallback(async (
    videoName: string = '',
    mode: string = 'browser_webgpu',
    resolution: string = 'original'
  ): Promise<{ success: boolean; limit_reached?: boolean }> => {
    if (!user?.sub) {
      return { success: true, limit_reached: false };
    }
    const sub = user.sub;
    try {
      const res = await fetch('/api/user/record-generation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sub, video_name: videoName, mode, resolution }),
      });

      if (res.status === 402) {
        // Free tier quota reached!
        const data = await res.json();
        await refreshStats(sub);
        return { success: false, limit_reached: true };
      }

      if (res.ok) {
        await refreshStats(sub);
        return { success: true, limit_reached: false };
      }
    } catch (err) {
      console.error('Failed to record generation:', err);
    }
    return { success: true };
  }, [user?.sub, refreshStats]);

  /**
   * Subscribe to Pro Unlimited plan (₹29/month with recurring autopay).
   */
  const subscribeToPro = useCallback(async (): Promise<boolean> => {
    const sub = user?.sub || 'dev_user';
    try {
      const res = await fetch('/api/billing/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sub, plan: 'monthly_unlimited_29', payment_method: 'upi_autopay' }),
      });

      if (res.ok) {
        await refreshStats(sub);
        return true;
      }
    } catch (err) {
      console.error('Failed to subscribe to pro:', err);
    }
    return false;
  }, [user?.sub, refreshStats]);

  /**
   * Cancel recurring Pro Unlimited autopay subscription.
   */
  const cancelProSubscription = useCallback(async (): Promise<boolean> => {
    const sub = user?.sub;
    if (!sub) return false;

    try {
      const res = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sub }),
      });

      if (res.ok) {
        await refreshStats(sub);
        return true;
      }
    } catch (err) {
      console.error('Failed to cancel subscription:', err);
    }
    return false;
  }, [user?.sub, refreshStats]);

  return {
    user,
    signIn,
    signOut,
    refreshStats,
    recordGeneration,
    subscribeToPro,
    cancelProSubscription,
    isRefreshing,
  };
}
