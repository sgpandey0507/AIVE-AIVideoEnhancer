import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'aive-theme';

function readPreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
  } catch {
    return 'system';
  }
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference !== 'system') return preference;
  if (typeof window === 'undefined') return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePreference = preference;
    document.documentElement.style.colorScheme = resolved;
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.classList.toggle('light', resolved === 'light');
  }
  return resolved;
}

let currentPreference: ThemePreference = readPreference();
let currentResolved: ResolvedTheme = resolveTheme(currentPreference);

if (typeof document !== 'undefined') {
  currentResolved = applyTheme(currentPreference);
}

let snapshot = {
  preference: currentPreference,
  resolvedTheme: currentResolved,
};

const listeners = new Set<() => void>();

function notify() {
  snapshot = {
    preference: currentPreference,
    resolvedTheme: currentResolved,
  };
  listeners.forEach((listener) => listener());
}

if (typeof window !== 'undefined') {
  const media = window.matchMedia('(prefers-color-scheme: light)');
  const handleMediaChange = () => {
    if (currentPreference === 'system') {
      currentResolved = applyTheme('system');
      notify();
    }
  };
  media.addEventListener?.('change', handleMediaChange);
}

export function setGlobalThemePreference(next: ThemePreference) {
  currentPreference = next;
  currentResolved = applyTheme(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Restricted storage must never fail
  }
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTheme() {
  const state = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => ({
      preference: 'system' as ThemePreference,
      resolvedTheme: 'dark' as ResolvedTheme,
    })
  );

  return {
    preference: state.preference,
    resolvedTheme: state.resolvedTheme,
    setPreference: setGlobalThemePreference,
  };
}
