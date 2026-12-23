import type { ThemeConfig, ThemeMode } from '@mashmellow/shared';

export const DEFAULT_THEME: ThemeConfig = {
  mode: 'light',
};

export function normalizeThemeConfig(raw?: Partial<ThemeConfig> | null): ThemeConfig {
  const mode: ThemeMode = raw?.mode === 'dark' ? 'dark' : 'light';
  return { mode };
}

export function applyThemeConfig(raw?: Partial<ThemeConfig> | null): ThemeConfig {
  const theme = normalizeThemeConfig(raw);
  if (typeof document === 'undefined') return theme;

  const root = document.documentElement;
  root.dataset.theme = theme.mode;
  root.style.colorScheme = theme.mode;

  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', theme.mode === 'dark' ? '#0B202E' : '#123B50');
  }
  const appleStatusMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (appleStatusMeta) {
    appleStatusMeta.setAttribute('content', 'black-translucent');
  }

  const styleId = 'mashmellow-theme-overrides';
  let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = styleId;
    document.head.appendChild(styleEl);
  }

  if (theme.mode === 'light') {
    styleEl.textContent = '';
    return theme;
  }

  styleEl.textContent = `
    :root[data-theme="dark"],
    :root[data-theme="dark"] body {
      background-color: #0B131B;
      color: #E2E8F0;
    }

    :root[data-theme="dark"] h1,
    :root[data-theme="dark"] h2,
    :root[data-theme="dark"] h3,
    :root[data-theme="dark"] h4 {
      color: #F1F5F9;
    }

    /* Main canvas & subtle tinted surfaces */
    :root[data-theme="dark"] .bg-\\[\\#F5F7F6\\],
    :root[data-theme="dark"] .bg-\\[\\#F5F7F6\\]\\/60,
    :root[data-theme="dark"] .bg-\\[\\#F5F7F6\\]\\/70,
    :root[data-theme="dark"] .bg-\\[\\#F5F7F6\\]\\/80,
    :root[data-theme="dark"] .bg-slate-50,
    :root[data-theme="dark"] .bg-slate-50\\/70 {
      background-color: #162230;
    }

    :root[data-theme="dark"] .bg-slate-100,
    :root[data-theme="dark"] .bg-slate-200\\/70,
    :root[data-theme="dark"] .bg-slate-200 {
      background-color: #1C2B3B;
    }

    /* Elevated cards, modals & sticky bars */
    :root[data-theme="dark"] .bg-white,
    :root[data-theme="dark"] .bg-white\\/95,
    :root[data-theme="dark"] .bg-white\\/90,
    :root[data-theme="dark"] .bg-white\\/85,
    :root[data-theme="dark"] .bg-white\\/80 {
      background-color: #111B26;
      color: #E2E8F0;
    }

    /* Deep Navy bars stay rich deep ocean in dark mode */
    :root[data-theme="dark"] .bg-\\[\\#123B50\\] {
      background-color: #0B202E;
    }
    :root[data-theme="dark"] .border-\\[\\#0E2E3F\\] {
      border-color: #1D3446;
    }

    /* Borders & Dividers */
    :root[data-theme="dark"] .border-slate-100,
    :root[data-theme="dark"] .border-slate-200,
    :root[data-theme="dark"] .border-slate-200\\/90,
    :root[data-theme="dark"] .border-slate-200\\/80,
    :root[data-theme="dark"] .border-slate-300,
    :root[data-theme="dark"] .divide-slate-100 > :not(:last-child),
    :root[data-theme="dark"] .divide-slate-200 > :not(:last-child) {
      border-color: #243548;
    }

    /* Form Controls */
    :root[data-theme="dark"] input:not([type="checkbox"]):not([type="radio"]):not([type="color"]),
    :root[data-theme="dark"] select,
    :root[data-theme="dark"] textarea {
      background-color: #0D1620;
      border-color: #2A3D52;
      color: #F1F5F9;
    }

    :root[data-theme="dark"] input::placeholder,
    :root[data-theme="dark"] textarea::placeholder {
      color: #64748B;
    }

    :root[data-theme="dark"] input:disabled,
    :root[data-theme="dark"] select:disabled,
    :root[data-theme="dark"] textarea:disabled {
      background-color: #162230;
      color: #94A3B8;
    }

    /* Text Contrast */
    :root[data-theme="dark"] .text-\\[\\#123B50\\],
    :root[data-theme="dark"] .text-slate-900 {
      color: #F1F5F9;
    }
    :root[data-theme="dark"] .text-\\[\\#263238\\],
    :root[data-theme="dark"] .text-slate-800,
    :root[data-theme="dark"] .text-slate-700 {
      color: #CBD5E1;
    }
    :root[data-theme="dark"] .text-slate-600,
    :root[data-theme="dark"] .text-slate-500 {
      color: #94A3B8;
    }
    :root[data-theme="dark"] .text-slate-400 {
      color: #7D91A8;
    }

    /* Hover Surfaces */
    :root[data-theme="dark"] .hover\\:bg-slate-50:hover,
    :root[data-theme="dark"] .hover\\:bg-slate-100:hover,
    :root[data-theme="dark"] .hover\\:bg-\\[\\#F5F7F6\\]:hover,
    :root[data-theme="dark"] .hover\\:bg-slate-200\\/70:hover {
      background-color: #1E2E40;
    }

    :root[data-theme="dark"] .hover\\:text-\\[\\#123B50\\]:hover {
      color: #FFFFFF;
    }

    /* Keep dark ink inside Warm Sand badges & buttons */
    :root[data-theme="dark"] .bg-\\[\\#F2C078\\],
    :root[data-theme="dark"] .bg-\\[\\#F2C078\\] .text-\\[\\#123B50\\],
    :root[data-theme="dark"] .bg-\\[\\#F2C078\\].text-\\[\\#123B50\\] {
      color: #123B50;
    }

    /* Keep crisp white text inside dark navy & teal containers */
    :root[data-theme="dark"] .bg-\\[\\#123B50\\] .text-white,
    :root[data-theme="dark"] .bg-\\[\\#159A9C\\] .text-white,
    :root[data-theme="dark"] .text-white {
      color: #FFFFFF;
    }
  `;

  return theme;
}
