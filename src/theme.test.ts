import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, nextTheme, readTheme, saveTheme } from './theme';

const store = new Map<string, string>();
const attrs = new Map<string, string>();
const meta = { content: '', setAttribute(_: string, v: string) { this.content = v; } };

beforeEach(() => {
  store.clear(); attrs.clear(); meta.content = '';
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('document', {
    documentElement: {
      setAttribute: (k: string, v: string) => { attrs.set(k, v); },
      removeAttribute: (k: string) => { attrs.delete(k); },
    },
    querySelector: () => meta,
  });
});

describe('theme', () => {
  it('cycles system -> light -> dark -> system', () => {
    expect(nextTheme('system')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('system');
  });
  it('defaults to system and ignores junk values', () => {
    expect(readTheme()).toBe('system');
    store.set('qr-transfer-theme', 'purple');
    expect(readTheme()).toBe('system');
  });
  it('persists light/dark and clears on system', () => {
    saveTheme('dark'); expect(readTheme()).toBe('dark');
    saveTheme('system'); expect(store.has('qr-transfer-theme')).toBe(false);
  });
  it('sets data-theme and the theme-color meta', () => {
    applyTheme('dark');
    expect(attrs.get('data-theme')).toBe('dark');
    expect(meta.content).toBe('#0f1a1f');
    applyTheme('system');
    expect(attrs.has('data-theme')).toBe(false);
    expect(meta.content).toBe('#16303a');
  });
});
