import { useEffect, useState } from 'react';
import { applyTheme, nextTheme, readTheme, saveTheme } from './theme';

export function ThemeToggle() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    applyTheme(theme);
    if (theme !== 'system' || typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [theme]);
  const cycle = () => setTheme((t) => { const n = nextTheme(t); saveTheme(n); return n; });
  return <button className="quiet" onClick={cycle} aria-label={`Theme: ${theme}. Tap to change`}>Theme: {theme}</button>;
}
