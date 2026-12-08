import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { currentTheme } from './shop-layout';
import { shopThemeColor } from './shop-theme';

export type Theme = 'light' | 'dark';
export const themeStorageKey = 'lms-theme';

/** Each template remembers its own light/dark choice, so dark-first templates start dark. */
export function themeStorageKeyFor(code: string): string {
  return `${themeStorageKey}:${code}`;
}

export function readPreferredTheme(
  storage?: Pick<Storage, 'getItem'>,
  fallback: Theme = 'light',
  key: string = themeStorageKey,
): Theme {
  try {
    const saved = (
      storage ?? (typeof window === 'undefined' ? undefined : window.localStorage)
    )?.getItem(key);
    return saved === 'dark' || saved === 'light' ? saved : fallback;
  } catch {
    return fallback;
  }
}

/** The running template's remembered scheme, or the scheme it is designed to open in. */
export function templateTheme(storage?: Pick<Storage, 'getItem'>): Theme {
  const theme = currentTheme();
  return readPreferredTheme(storage, theme.tokens.scheme, themeStorageKeyFor(theme.code));
}

export function nextTheme(theme: Theme): Theme {
  return theme === 'light' ? 'dark' : 'light';
}
const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({
  theme: 'light',
  toggle: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  // The latest choice follows the learner across full-page navigation and reloads.
  // New browsers still start light; no account or server state is changed.
  const [theme, setTheme] = useState<Theme>(() => templateTheme());
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    // Installed app: the phone status bar follows the page surface.
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', shopThemeColor(theme));
    try {
      window.localStorage.setItem(themeStorageKeyFor(currentTheme().code), theme);
    } catch {
      // Storage may be blocked; the toggle still works for the current page.
    }
  }, [theme]);
  useEffect(() => {
    const syncTheme = (event: StorageEvent) => {
      if (event.key === themeStorageKeyFor(currentTheme().code) || event.key === null) {
        setTheme(templateTheme());
      }
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);
  return (
    <ThemeContext.Provider value={{ theme, toggle: () => setTheme(nextTheme) }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useContext(ThemeContext);
  const label = theme === 'light' ? 'เปลี่ยนเป็นโหมดมืด' : 'เปลี่ยนเป็นโหมดสว่าง';
  return (
    <button
      className="theme-toggle"
      onClick={toggle}
      aria-label={label}
      title={label}
      aria-pressed={theme === 'dark'}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24">
        {theme === 'light' ? (
          <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />
        ) : (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
          </>
        )}
      </svg>
    </button>
  );
}
