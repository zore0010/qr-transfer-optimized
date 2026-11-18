import { mulberry32, stateSeed } from './fountain';
import { type CalibFrame, encodeCalib } from './protocol2';
import type { FrameSource } from './session';
import type { Ecc } from './types';

/** Calibration: the sender cycles through QR settings and the receiver measures how many frames get through. */
export interface CalibStep { v: number; e: Ecc; fps: number; codes: 1 | 2 | 3 | 4; seconds: number }
export const SETTLE_SECONDS = 1.5; // camera refocus time at the start of each step, not counted

const step = (v: number, fps: number, codes: 1 | 2 | 3 | 4, seconds: number): CalibStep => ({ v, e: 'L', fps, codes, seconds });

export const QUICK_PRESET: CalibStep[] = [
  step(40, 3, 1, 8), step(40, 5, 1, 8), step(40, 8, 1, 8),
  step(30, 5, 1, 8), step(30, 8, 1, 8), step(30, 10, 1, 8),
  step(30, 4, 2, 8), step(30, 6, 2, 8),
  step(25, 6, 2, 8), step(25, 8, 2, 8),
  step(25, 4, 3, 8), step(25, 6, 3, 8),
  step(20, 4, 4, 8), step(20, 6, 4, 8),
];

/** More codes per frame need smaller versions to stay readable, so each count gets its own versions. */
const VERSIONS_FOR: Record<1 | 2 | 3 | 4, number[]> = { 1: [40, 30, 25, 20], 2: [30, 25, 20], 3: [25, 20], 4: [25, 20] };
export const THOROUGH_PRESET: CalibStep[] = ([1, 2, 3, 4] as const).flatMap((c) =>
  VERSIONS_FOR[c].flatMap((v) => [3, 6, 9].map((f) => step(v, f, c, 6))));

export const framesIn = (s: CalibStep) => Math.round(s.fps * s.seconds);
export const symbolsIn = (s: CalibStep) => framesIn(s) * s.codes;
export const totalSeconds = (steps: CalibStep[]) => steps.reduce((n, s) => n + s.seconds, 0);

/** Deterministic pseudo-random filler so every symbol is as dense as a real one. */
export function filler(run: string, stepNo: number, seq: number, bytes: number): Uint8Array {
  const next = mulberry32(stateSeed(run, stepNo, seq));
  const out = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i += 4) { const w = next(); for (let k = 0; k < 4 && i + k < bytes; k++) out[i + k] = (w >>> (8 * k)) & 255; }
  return out;
}

export function calibrationSource(steps: CalibStep[], run: string, payloadBytes: (v: number, e: Ecc) => number): FrameSource {
  const starts: number[] = [];
  let acc = 0;
  for (const s of steps) { starts.push(acc); acc += framesIn(s); }
  const length = acc;
  const locate = (i: number) => {
    let k = steps.length - 1;
    while (k > 0 && starts[k] > i) k--;
    return { k, within: i - starts[k] };
  };
  const texts = (i: number) => {
    const { k, within } = locate(i);
    const s = steps[k];
    return Array.from({ length: s.codes }, (_, j) => {
      const seq = within * s.codes + j;
      return encodeCalib({ run, step: k, seq, total: symbolsIn(s), v: s.v, e: s.e, fps: s.fps, codes: s.codes, data: filler(run, k, seq, payloadBytes(s.v, s.e)) });
    });
  };
  return {
    proto: 'CALIB', length, passFrames: length, codes: Math.max(...steps.map((s) => s.codes)), once: true,
    text: (i) => texts(i)[0], texts,
    label: (i) => { const { k } = locate(i); const s = steps[k]; return `Step ${k + 1}/${steps.length} \u00b7 V${s.v} ${s.e} \u00b7 ${s.codes} code${s.codes > 1 ? 's' : ''} \u00b7 ${s.fps} fps`; },
    qr: (i) => { const s = steps[locate(i).k]; return { version: s.v, ecc: s.e }; },
    intervalMs: (i) => 1000 / steps[locate(i).k].fps,
    codesAt: (i) => steps[locate(i).k].codes,
  };
}

// ------------------------------------------------------------------ receiver side

export interface StepResult {
  step: number; v: number; e: string; fps: number; codes: number;
  payloadBytes: number; expected: number; received: number;
  p: number; bytesPerSec: number; done: boolean;
}

interface Acc { v: number; e: string; fps: number; codes: number; total: number; payload: number; seen: Set<number>; maxSeq: number }

export class CalibTracker {
  run: string | null = null;
  private steps = new Map<number, Acc>();
  private lastAt = 0;

  get active(): boolean { return this.steps.size > 0; }

  ingest(f: CalibFrame, now: number) {
    if (this.run === null || f.run !== this.run) { this.run = f.run; this.steps.clear(); }
    this.lastAt = now;
    let a = this.steps.get(f.step);
    if (!a) { a = { v: f.v, e: f.e, fps: f.fps, codes: f.codes, total: f.total, payload: f.data.length, seen: new Set(), maxSeq: -1 }; this.steps.set(f.step, a); }
    a.seen.add(f.seq);
    a.maxSeq = Math.max(a.maxSeq, f.seq);
  }

  /** A step is final once a later step has been seen, or the stream has gone quiet for 3 s. */
  results(now: number, forceDone = false): StepResult[] {
    const last = Math.max(-1, ...this.steps.keys());
    const quiet = now - this.lastAt > 3000;
    return [...this.steps.entries()].sort((x, y) => x[0] - y[0]).map(([k, a]) => {
      const done = forceDone || quiet || k < last;
      const settle = Math.ceil(SETTLE_SECONDS * a.fps) * a.codes;
      const sent = done ? a.total : Math.min(a.total, a.maxSeq + 1);
      const expected = Math.max(1, sent - settle);
      let received = 0;
      for (const s of a.seen) if (s >= settle) received++;
      const p = Math.min(1, received / expected);
      return { step: k, v: a.v, e: a.e, fps: a.fps, codes: a.codes, payloadBytes: a.payload, expected, received, p, bytesPerSec: a.payload * p * a.fps * a.codes, done };
    });
  }
}

/** Best step overall, and best step that still reads at least minP of its frames (steadier choice). */
export function recommend(results: StepResult[], minP = 0.4): { peak?: StepResult; steady?: StepResult } {
  const done = results.filter((r) => r.done && r.expected >= 6);
  const best = (a: StepResult[]) => a.reduce<StepResult | undefined>((m, r) => (!m || r.bytesPerSec > m.bytesPerSec ? r : m), undefined);
  return { peak: best(done), steady: best(done.filter((r) => r.p >= minP)) };
}
