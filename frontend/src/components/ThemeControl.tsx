import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../hooks/useTheme';

export function ThemeControl() {
  const { resolvedTheme, setPreference } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const toggleTheme = () => {
    setPreference(isDark ? 'light' : 'dark');
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={toggleTheme}
      className="luma-theme-toggle cursor-pointer"
    >
      <span className="luma-theme-toggle-track">
        <Sun size={12} className={`luma-theme-icon-sun ${!isDark ? 'active' : ''}`} />
        <Moon size={12} className={`luma-theme-icon-moon ${isDark ? 'active' : ''}`} />
        <span
          className={`luma-theme-toggle-thumb ${isDark ? 'is-dark' : 'is-light'}`}
        >
          {isDark ? (
            <Moon size={11} className="text-sky-300 drop-shadow-[0_0_6px_rgba(56,189,248,0.5)] transition-transform duration-300" />
          ) : (
            <Sun size={11} className="text-amber-500 drop-shadow-[0_0_6px_rgba(245,158,11,0.5)] transition-transform duration-300" />
          )}
        </span>
      </span>
    </button>
  );
}

