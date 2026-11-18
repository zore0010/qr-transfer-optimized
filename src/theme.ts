export type Theme = 'system' | 'light' | 'dark';
export const THEME_KEY = 'qr-transfer-theme';
const ORDER: Theme[] = ['system', 'light', 'dark'];
const COLOR: Record<'light' | 'dark', string> = { light: '#16303a', dark: '#0f1a1f' };

export function readTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch { return 'system'; }
}

export function nextTheme(t: Theme): Theme { return ORDER[(ORDER.indexOf(t) + 1) % ORDER.length]; }

export function applyTheme(t: Theme): void {
  const root = document.documentElement;
  if (t === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
  const dark = t === 'dark' || (t === 'system' && typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', COLOR[dark ? 'dark' : 'light']);
}

export function saveTheme(t: Theme): void {
  try { if (t === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, t); } catch { /* storage unavailable */ }
}
