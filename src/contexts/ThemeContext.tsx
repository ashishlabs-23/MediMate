import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type ThemeMode = 'light' | 'dark' | 'system';

interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  setTheme: (t: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'system',
  resolvedTheme: 'light',
  setTheme: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      return (localStorage.getItem('medimate_theme') as ThemeMode) || 'system';
    } catch {
      return 'system';
    }
  });

  const getSystemTheme = (): 'light' | 'dark' => {
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
    } catch {
      // Fallback to light theme if matchMedia is unavailable
    }
    return 'light';
  };

  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    theme === 'system' ? getSystemTheme() : theme
  );

  useEffect(() => {
    const resolved = theme === 'system' ? getSystemTheme() : theme;
    setResolvedTheme(resolved);
    const root = document.documentElement;
    root.classList.remove('dark', 'light');
    root.classList.add(resolved);
    root.setAttribute('data-theme', resolved);
    try {
      localStorage.setItem('medimate_theme', theme);
    } catch {
      // Storage unavailable or quota exceeded
    }
  }, [theme]);

  useEffect(() => {
    if (theme !== 'system') return undefined;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    let cleanup: (() => void) | undefined;
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (!mq) return undefined;
      const handler = () => {
        const resolved = mq.matches ? 'dark' : 'light';
        setResolvedTheme(resolved);
        document.documentElement.classList.remove('dark', 'light');
        document.documentElement.classList.add(resolved);
        document.documentElement.setAttribute('data-theme', resolved);
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handler);
        cleanup = () => mq.removeEventListener('change', handler);
      } else {
        const legacyMq = mq as unknown as {
          addListener?: (cb: () => void) => void;
          removeListener?: (cb: () => void) => void;
        };
        if (typeof legacyMq.addListener === 'function') {
          legacyMq.addListener(handler);
          cleanup = () => legacyMq.removeListener?.(handler);
        }
      }
    } catch {
      // Media query listener not supported
    }
    return cleanup;
  }, [theme]);

  function setTheme(t: ThemeMode) {
    setThemeState(t);
  }

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme() {
  return useContext(ThemeContext);
}

export default ThemeProvider;
