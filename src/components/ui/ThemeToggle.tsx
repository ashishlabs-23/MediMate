import { Moon, Sun, Monitor } from 'lucide-react';
import { useTheme } from '../../contexts/ThemeContext';

interface ThemeToggleProps {
  variant?: 'default' | 'navbar';
  showLabelOnDesktop?: boolean;
}

export function ThemeToggle({
  variant = 'default',
  showLabelOnDesktop = false,
}: ThemeToggleProps) {
  const { theme, setTheme } = useTheme();

  const cycles: Array<typeof theme> = ['light', 'dark', 'system'];
  const nextTheme = cycles[(cycles.indexOf(theme) + 1) % cycles.length];

  const labels = {
    light: 'Switch to dark mode',
    dark: 'Switch to system theme',
    system: 'Switch to light mode',
  };

  const shortLabels = {
    light: 'Light',
    dark: 'Dark',
    system: 'System',
  };

  const variantClass =
    variant === 'navbar'
      ? 'px-2.5 sm:px-3 py-2 bg-white/10 text-white hover:bg-white/20 active:bg-white/30 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-brand-teal'
      : 'px-2.5 py-2 border border-slate-300 bg-surface text-ink-secondary hover:text-ink-primary hover:bg-slate-100';

  return (
    <button
      type="button"
      onClick={() => setTheme(nextTheme)}
      aria-label={`Theme: ${shortLabels[theme]} — ${labels[theme]}`}
      title={`Theme: ${shortLabels[theme]} — ${labels[theme]}`}
      className={`inline-flex items-center justify-center gap-1.5 min-h-touch min-w-touch rounded-btn text-sm font-medium transition-colors ${variantClass}`}
    >
      {theme === 'dark' ? (
        <Moon className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
      ) : theme === 'system' ? (
        <Monitor className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
      ) : (
        <Sun className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
      )}
      {showLabelOnDesktop && (
        <span className="hidden md:inline">{shortLabels[theme]}</span>
      )}
    </button>
  );
}
