import { useCallback, useEffect, useRef, useState } from 'react';
import { type FrameSource, playlistFor } from '../core/session';
import { environment, fileSection, percentile } from '../core/summary';
import type { Ecc } from '../core/types';
import { ChunkSearch } from './ChunkSearch';
import { type Modules, fitCanvas, paintCodes, pickLayout } from './paint';
import { buildModules } from './qr';

interface Props {
  source: FrameSource;
  version: number;
  ecc: Ecc;
  fps: number;
  onFpsChange: (fps: number) => void;
  onClose: () => void;
  debug: boolean;
  passphrase: string;
}

const PREFETCH = 8;
const CACHE_LIMIT = 12;
const MAX_FPS = 10;

export function QrPlayer({ source, version, ecc, fps, onFpsChange, onClose, debug, passphrase }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const cache = useRef(new Map<number, Modules[]>());
  const requested = useRef(new Set<number>());
  const posRef = useRef(0);
  const failedRef = useRef(false);
  const lastShown = useRef(0);
  const intervals = useRef<number[]>([]);
  const shown = useRef(0);
  const len = source.length;
  const isCalibration = source.proto === 'CALIB';
  const [pos, setPos] = useState(0);
  const [loops, setLoops] = useState(1);
  const [playing, setPlaying] = useState(true);
  const [stalls, setStalls] = useState(0);
  const [workerFailed, setWorkerFailed] = useState(false);
  const [playlist, setPlaylist] = useState<number[] | null>(null);
  const [finished, setFinished] = useState(false);
  const [copied, setCopied] = useState(false);
  const [, setTick] = useState(0);
  const playlistRef = useRef<number[] | null>(null);
  playlistRef.current = playlist;

  const paramsAt = useCallback((i: number) => source.qr?.(i) ?? { version, ecc }, [source, version, ecc]);

  const goto = useCallback((i: number) => { posRef.current = i; setPos(i); }, []);

  /** Frame that follows i in the current view (full stream or short list); null at the end of a one-shot source. */
  const nextAfter = useCallback((i: number): number | null => {
    const pl = playlistRef.current;
    if (pl) { const at = pl.indexOf(i); return pl[(at + 1) % pl.length]; }
    if (i + 1 < len) return i + 1;
    return source.once ? null : 0;
  }, [len, source.once]);

  const advance = useCallback((d: number) => {
    const pl = playlistRef.current;
    const cur = posRef.current;
    if (d > 0) {
      const n = nextAfter(cur);
      if (n === null) { setPlaying(false); setFinished(true); return; }
      if (n <= cur) setLoops((l) => l + 1);
      goto(n);
      return;
    }
    if (pl) { const at = Math.max(0, pl.indexOf(cur)); goto(pl[(at - 1 + pl.length) % pl.length]); } else goto((cur - 1 + len) % len);
  }, [goto, len, nextAfter]);

  const paintCached = useCallback((index: number) => {
    const codes = cache.current.get(index);
    if (codes && canvas.current) paintCodes(canvas.current, codes, pickLayout(canvas.current.parentElement, codes.length));
  }, []);

  const requestAround = useCallback((center: number) => {
    const worker = workerRef.current;
    if (!worker || failedRef.current) return;
    let index: number | null = center;
    for (let k = 0; k <= PREFETCH && index !== null; k++) {
      if (!cache.current.has(index) && !requested.current.has(index)) {
        requested.current.add(index);
        const p = paramsAt(index);
        worker.postMessage({ index, texts: source.texts(index), version: p.version, ecc: p.ecc });
      }
      index = nextAfter(index);
      if (index === center) break;
    }
  }, [source, paramsAt, nextAfter]);

  // Worker lifecycle: frames are encoded off the main thread, a few ahead of the display.
  useEffect(() => {
    cache.current.clear();
    requested.current.clear();
    failedRef.current = false;
    setWorkerFailed(false);
    const fail = () => { failedRef.current = true; setWorkerFailed(true); };
    let worker: Worker;
    try {
      worker = new Worker(new URL('./qr.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      fail();
      return;
    }
    workerRef.current = worker;
    worker.onmessage = (e: MessageEvent<{ index: number; codes?: { size: number; modules: ArrayBuffer }[]; error?: string }>) => {
      const { index, codes, error } = e.data;
      requested.current.delete(index);
      if (error) { fail(); worker.terminate(); workerRef.current = null; return; }
      if (!codes) return;
      cache.current.set(index, codes.map((c) => ({ size: c.size, modules: new Uint8Array(c.modules) })));
      while (cache.current.size > CACHE_LIMIT) {
        const oldest = [...cache.current.keys()].find((k) => k !== posRef.current);
        if (oldest === undefined) break;
        cache.current.delete(oldest);
      }
      if (index === posRef.current) paintCached(index);
      requestAround(posRef.current);
    };
    worker.onerror = () => { fail(); worker.terminate(); workerRef.current = null; };
    requestAround(posRef.current);
    return () => { worker.terminate(); workerRef.current = null; requested.current.clear(); };
  }, [requestAround, paintCached]);

  useEffect(() => {
    if (workerFailed) {
      const p = paramsAt(pos);
      if (canvas.current) paintCodes(canvas.current, source.texts(pos).map((t) => buildModules(t, p.version, p.ecc)), pickLayout(canvas.current.parentElement, source.codes));
      return;
    }
    paintCached(pos);
    requestAround(pos);
  }, [pos, playlist, workerFailed, source, paramsAt, paintCached, requestAround]);

  // Keep modules an equal whole number of device pixels wide, and re-pick the stacking when the window changes.
  useEffect(() => {
    const box = canvas.current?.parentElement;
    if (!box) return;
    const ro = new ResizeObserver(() => { if (source.codes > 1) paintCached(posRef.current); else if (canvas.current) fitCanvas(canvas.current, canvas.current.width, canvas.current.height); });
    ro.observe(box);
    return () => ro.disconnect();
  }, [paintCached, source.codes]);

  const intervalFor = useCallback((i: number) => source.intervalMs?.(i) ?? 1000 / Math.max(1, Math.min(MAX_FPS, fps)), [source, fps]);

  // Timing: never skip a frame that is still being encoded; hold the current one and retry shortly.
  useEffect(() => {
    if (!playing) return;
    let nextAt = performance.now() + intervalFor(posRef.current);
    let timer = 0;
    lastShown.current = 0;
    const tick = () => {
      const now = performance.now();
      if (now >= nextAt) {
        const upcoming = nextAfter(posRef.current);
        if (upcoming === null || failedRef.current || cache.current.has(upcoming)) {
          if (lastShown.current) { intervals.current.push(now - lastShown.current); if (intervals.current.length > 400) intervals.current.shift(); }
          lastShown.current = now;
          shown.current++;
          advance(1);
          nextAt = now + intervalFor(posRef.current);
          if (upcoming === null) return;
        } else {
          setStalls((s) => s + 1);
          nextAt = now + 8; // not ready: retry soon, do not lose the time slot
        }
      }
      timer = window.setTimeout(tick, Math.max(0, nextAt - performance.now()));
    };
    timer = window.setTimeout(tick, Math.max(0, nextAt - performance.now()));
    return () => window.clearTimeout(timer);
  }, [playing, intervalFor, advance, nextAfter]);

  useEffect(() => {
    if (!playing || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {});
    return () => { lock?.release().catch(() => {}); };
  }, [playing]);

  useEffect(() => {
    if (!debug) return;
    const t = setInterval(() => setTick((n) => n + 1), 700);
    return () => clearInterval(t);
  }, [debug]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      if (e.code === 'ArrowRight') advance(1);
      if (e.code === 'ArrowLeft') advance(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [advance]);

  // ------------------------------------------------ chunk search
  const jumpTo = (c: number): string => {
    const f = source.chunkFrame?.(c);
    if (f === undefined) return `Chunk ${c + 1} is not in this stream.`;
    setPlaylist(null); goto(f); setPlaying(false);
    return `Holding chunk ${c + 1}. Aim the receiver at it, then press Play to continue.`;
  };
  const focusOn = (chunks: number[]): string => {
    const pl = playlistFor(source, chunks);
    if (pl.length < 2) return 'None of those chunks are in this stream.';
    setPlaylist(pl); goto(pl[1]); setPlaying(true);
    return `Looping the header and ${pl.length - 1} chunk${pl.length > 2 ? 's' : ''}.`;
  };
  const toRepair = (): string => {
    if (source.repairStart === undefined) return 'This stream has no repair frames.';
    setPlaylist(null); goto(source.repairStart); setPlaying(true);
    return 'Playing repair frames only (any of them helps).';
  };

  // ------------------------------------------------ debug summary (no file contents, name masked or encrypted)
  const copySummary = async () => {
    const iv = intervals.current;
    const target = intervalFor(posRef.current);
    const summary = {
      format: 'qr-transfer-summary/1', role: 'sender', protocol: source.proto,
      ...(source.meta ? { file: await fileSection({ ...source.meta, size: source.meta.size }, passphrase) } : {}),
      settings: { qrVersion: version, ecc, fps, codesPerFrame: source.codes, chunks: source.chunks ?? null, chunkSize: source.meta?.chunkSize ?? null },
      playback: {
        framesShown: shown.current, passes: loops, lateFrames: stalls, workerFallback: workerFailed, focusedList: playlist ? playlist.length - 1 : 0,
        targetIntervalMs: Math.round(target), avgIntervalMs: iv.length ? Math.round(iv.reduce((a, b) => a + b, 0) / iv.length) : 0,
        p90IntervalMs: Math.round(percentile(iv, 0.9)), maxIntervalMs: Math.round(Math.max(0, ...iv)),
      },
      env: environment(),
    };
    try { await navigator.clipboard.writeText(JSON.stringify(summary, null, 2)); setCopied(true); } catch { /* clipboard blocked */ }
  };

  const view = playlist;
  const sliderMax = view ? view.length - 1 : len - 1;
  const sliderValue = view ? Math.max(0, view.indexOf(pos)) : pos;
  const iv = intervals.current;

  return (
    <div className="player" ref={stage}>
      <div className="player-qr"><canvas ref={canvas} /></div>
      <div className="player-bar">
        <div className="player-status">
          <strong>{finished ? 'Calibration finished' : source.label(pos)}</strong>
          <span>{source.proto === 'CALIB' ? 'calibration' : `${source.proto} \u00b7 pass ${loops}`}{stalls ? ` \u00b7 ${stalls} late` : ''}</span>
        </div>
        {finished && <p className="summary">Open the Receive tab on the other device to read the recommended settings.</p>}
        {!isCalibration && (
          <>
            <input type="range" min={0} max={sliderMax} value={sliderValue} onChange={(e) => goto(view ? view[Number(e.target.value)] : Number(e.target.value))} aria-label="Frame position" />
            <label className="fps">
              Speed {fps} fps
              <input type="range" min={1} max={MAX_FPS} step={0.5} value={fps} onChange={(e) => onFpsChange(Number(e.target.value))} />
            </label>
          </>
        )}
        <div className="row">
          {!finished && <button onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>}
          {!isCalibration && <><button onClick={() => advance(-1)} aria-label="Previous frame">Back</button><button onClick={() => advance(1)} aria-label="Next frame">Next</button></>}
          {typeof document !== 'undefined' && document.fullscreenEnabled && <button onClick={() => stage.current?.requestFullscreen?.()}>Full screen</button>}
          <button className="quiet" onClick={onClose}>{finished ? 'Done' : 'Stop'}</button>
        </div>
        {!isCalibration && source.chunks !== undefined && (
          <ChunkSearch total={source.chunks} onJump={jumpTo} onFocus={focusOn} onClear={() => { setPlaylist(null); goto(0); }} focused={!!playlist} onRepair={source.repairStart === undefined ? undefined : toRepair} />
        )}
        {debug && (
          <div className="debug">
            <dl>
              <dt>Frame</dt><dd>{pos + 1}/{len}{source.codes > 1 ? ` \u00b7 ${source.codes} codes` : ''}</dd>
              <dt>QR</dt><dd>V{paramsAt(pos).version} {paramsAt(pos).ecc}</dd>
              <dt>Interval target / avg / p90 / max</dt><dd>{Math.round(intervalFor(pos))} / {iv.length ? Math.round(iv.reduce((a, b) => a + b, 0) / iv.length) : '-'} / {iv.length ? Math.round(percentile(iv, 0.9)) : '-'} / {iv.length ? Math.round(Math.max(...iv)) : '-'} ms</dd>
              <dt>Late frames</dt><dd>{stalls}</dd>
              <dt>Encoder</dt><dd>{workerFailed ? 'main thread (fallback)' : 'worker'} \u00b7 cached {cache.current.size}</dd>
            </dl>
            <button className="quiet" onClick={copySummary}>{copied ? 'Copied' : 'Copy session summary'}</button>
            <small>{passphrase ? 'File name is encrypted with your passphrase.' : 'File name is masked. No file content or hash is included.'}</small>
          </div>
        )}
      </div>
    </div>
  );
}
