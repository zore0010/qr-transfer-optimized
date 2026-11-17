import { useEffect, useRef } from 'react';

const RECEIVED = '#0f8b6d';
const MISSING = '#c5d0d8';

/** One cell per chunk: green = received, grey = still missing. */
export function ProgressGrid({ bitmap, total, version }: { bitmap: Uint8Array; total: number; version: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || total === 0) return;
    const cols = Math.max(1, Math.ceil(Math.sqrt(total * 1.6)));
    const rows = Math.ceil(total / cols);
    const cell = Math.max(3, Math.min(24, Math.floor(640 / cols)));
    c.width = cols * cell;
    c.height = rows * cell;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, c.width, c.height);
    for (let i = 0; i < total; i++) {
      ctx.fillStyle = bitmap[i] ? RECEIVED : MISSING;
      ctx.fillRect((i % cols) * cell, Math.floor(i / cols) * cell, cell - 1, cell - 1);
    }
  }, [bitmap, total, version]);
  if (total === 0) return <div className="grid-empty">Point the camera at the sender. The grid appears when the first code is read.</div>;
  return <canvas ref={ref} className="grid" role="img" aria-label={`${bitmap.reduce((a, b) => a + b, 0)} of ${total} chunks received`} />;
}
