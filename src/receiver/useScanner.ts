import { useCallback, useEffect, useRef, useState } from 'react';
import { type Roi, RoiTracker, boxOfCorners } from '../core/roi';
import { percentile } from '../core/summary';

export type ScanState = 'idle' | 'starting' | 'running' | 'error';
const MAX_WIDTH = 1920;

export interface ScanOptions { workers: number; roi: boolean; maxSymbols: number; tryHarder: boolean }
export const DEFAULT_OPTIONS: ScanOptions = { workers: 2, roi: true, maxSymbols: 4, tryHarder: true };

export interface ScanStats {
  captured: number; dropped: number; processed: number; hits: number; roiFrames: number; fullFrames: number;
  avgMs: number; p90Ms: number; lastMs: number; videoW: number; videoH: number; workers: number; roiActive: boolean;
}

interface Job { sx: number; sy: number; k: number; roi: Roi | null }

/**
 * Frames -> canvas -> worker pool (zxing-wasm). Drops frames while every worker is busy.
 * After a symbol is found, only the area around it is captured and decoded (full frame again on a miss or a periodic probe).
 * The source is the live camera, or a recorded video file for repeatable replays.
 */
export function useScanner(onText: (text: string) => void) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<ScanState>('idle');
  const [error, setError] = useState('');
  const [scanRate, setScanRate] = useState(0);
  const [options, setOptionsState] = useState<ScanOptions>(DEFAULT_OPTIONS);
  const optRef = useRef(options);
  const handler = useRef(onText);
  handler.current = onText;
  const cleanup = useRef<() => void>(() => {});
  const st = useRef({ captured: 0, dropped: 0, processed: 0, hits: 0, roiFrames: 0, fullFrames: 0, ms: [] as number[], videoW: 0, videoH: 0, workers: 0, roiActive: false });

  const setOptions = useCallback((o: Partial<ScanOptions>) => {
    setOptionsState((prev) => { const next = { ...prev, ...o }; optRef.current = next; return next; });
  }, []);

  const stop = useCallback(() => { cleanup.current(); cleanup.current = () => {}; setState('idle'); setScanRate(0); }, []);

  const getStats = useCallback((): ScanStats => {
    const s = st.current;
    const ms = s.ms;
    return {
      captured: s.captured, dropped: s.dropped, processed: s.processed, hits: s.hits, roiFrames: s.roiFrames, fullFrames: s.fullFrames,
      avgMs: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0, p90Ms: percentile(ms, 0.9), lastMs: ms.length ? ms[ms.length - 1] : 0,
      videoW: s.videoW, videoH: s.videoH, workers: s.workers, roiActive: s.roiActive,
    };
  }, []);

  const start = useCallback(async (file?: File, playbackRate = 1) => {
    setState('starting');
    setError('');
    st.current = { captured: 0, dropped: 0, processed: 0, hits: 0, roiFrames: 0, fullFrames: 0, ms: [], videoW: 0, videoH: 0, workers: 0, roiActive: false };
    try {
      const v = video.current!;
      let release = () => {};
      if (file) {
        const url = URL.createObjectURL(file);
        v.srcObject = null;
        v.src = url;
        v.loop = false;
        v.playbackRate = playbackRate;
        release = () => { v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); };
        v.onended = () => stop();
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        const track = stream.getVideoTracks()[0];
        try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as never] }); } catch { /* not supported */ }
        v.srcObject = stream;
        release = () => { stream.getTracks().forEach((t) => t.stop()); v.srcObject = null; };
      }
      await v.play();

      const count = Math.max(1, Math.min(3, optRef.current.workers));
      st.current.workers = count;
      const pool = Array.from({ length: count }, () => new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' }));
      const busy = new Set<Worker>();
      const jobs = new Map<number, Job>();
      const tracker = new RoiTracker();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let alive = true, nextId = 1, decoded = 0, since = performance.now();

      pool.forEach((worker) => {
        worker.onmessage = (e: MessageEvent<{ id: number; ms: number; found: { text: string; corners: { x: number; y: number }[] }[] }>) => {
          busy.delete(worker);
          const job = jobs.get(e.data.id);
          jobs.delete(e.data.id);
          const s = st.current;
          s.processed++;
          s.ms.push(e.data.ms);
          if (s.ms.length > 200) s.ms.shift();
          if (e.data.found.length) s.hits++;
          if (job && optRef.current.roi) {
            const boxes = e.data.found.map((f) => boxOfCorners(f.corners.map((p) => ({ x: job.sx + p.x / job.k, y: job.sy + p.y / job.k }))));
            tracker.report(boxes, job.roi, v.videoWidth, v.videoHeight);
            s.roiActive = tracker.roi !== null;
          }
          decoded += e.data.found.length;
          e.data.found.forEach((f) => handler.current(f.text));
          const now = performance.now();
          if (now - since > 2000) { setScanRate(decoded / ((now - since) / 1000)); decoded = 0; since = now; }
        };
      });

      const tick = () => {
        if (!alive) return;
        if (v.readyState >= 2 && v.videoWidth) {
          const s = st.current;
          s.videoW = v.videoWidth; s.videoH = v.videoHeight;
          const worker = pool.find((w) => !busy.has(w));
          if (!worker) {
            s.dropped++;
          } else {
            const roi = optRef.current.roi ? tracker.next() : null;
            const sx = roi ? roi.x : 0, sy = roi ? roi.y : 0, sw = roi ? roi.w : v.videoWidth, sh = roi ? roi.h : v.videoHeight;
            const k = Math.min(1, MAX_WIDTH / sw);
            const cw = Math.max(1, Math.round(sw * k)), ch = Math.max(1, Math.round(sh * k));
            // Assigning canvas dimensions clears its backing store, even when unchanged.
            if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
            ctx.drawImage(v, sx, sy, sw, sh, 0, 0, cw, ch);
            const img = ctx.getImageData(0, 0, cw, ch);
            const id = nextId++;
            jobs.set(id, { sx, sy, k, roi });
            busy.add(worker);
            s.captured++;
            if (roi) s.roiFrames++; else s.fullFrames++;
            worker.postMessage({ id, width: img.width, height: img.height, buffer: img.data.buffer, maxSymbols: tracker.symbolLimit(roi, optRef.current.maxSymbols), tryHarder: optRef.current.tryHarder }, [img.data.buffer]);
          }
        }
        if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
      };
      tick();

      cleanup.current = () => { alive = false; v.onended = null; pool.forEach((w) => w.terminate()); release(); };
      setState('running');
    } catch (err) {
      cleanup.current();
      setError(err instanceof Error ? err.message : 'Could not start the camera.');
      setState('error');
    }
  }, [stop]);

  useEffect(() => () => cleanup.current(), []);
  return { video, state, error, scanRate, start, stop, options, setOptions, getStats };
}
