import { gzip } from './compress';
import { FountainEncoder, planGenerations } from './fountain';
import { sha256Hex } from './hash';
import { type Meta, type Tag, encodeData, encodeHeader } from './protocol';
import { type Meta2, encodeCoded, encodeHeader2 } from './protocol2';
import type { Ecc } from './types';

export interface InputFile { bytes: Uint8Array; name: string; mime: string }
export const DEFAULT_GEN_SIZE = 256;

async function prepare(file: InputFile, wantGzip: boolean) {
  const sha256 = await sha256Hex(file.bytes);
  // Compression is opportunistic: never send a larger gzip payload than the original.
  let compressed = file.bytes;
  if (wantGzip) {
    try { compressed = await gzip(file.bytes); } catch { /* unavailable: send the original bytes */ }
  }
  const useGzip = wantGzip && compressed.length < file.bytes.length;
  return { sha256, useGzip, payload: useGzip ? compressed : file.bytes };
}

const sessionId = async (parts: (string | number)[]) =>
  (await sha256Hex(new TextEncoder().encode(parts.join(':')))).slice(0, 8);

const baseMeta = (file: InputFile, p: { sha256: string; useGzip: boolean }) => ({
  size: file.bytes.length, sha256: p.sha256, gzip: p.useGzip,
  mime: file.mime || 'application/octet-stream', name: file.name.slice(0, 200),
});

// ---------------------------------------------------------------- QRT1

export interface SendPlan {
  meta: Meta;
  payload: Uint8Array; // bytes to chunk (gzipped if meta.gzip)
  headerFrame: string;
}

export async function createPlan(file: InputFile, opts: { chunkSize: number; gzip: boolean }): Promise<SendPlan> {
  const p = await prepare(file, opts.gzip);
  const total = Math.max(1, Math.ceil(p.payload.length / opts.chunkSize));
  const id = await sessionId([p.sha256, opts.chunkSize, p.useGzip ? 1 : 0]);
  const meta: Meta = { id, total, chunkSize: opts.chunkSize, ...baseMeta(file, p) };
  return { meta, payload: p.payload, headerFrame: encodeHeader(meta) };
}

export const chunkAt = (p: SendPlan, idx: number) =>
  p.payload.subarray(idx * p.meta.chunkSize, (idx + 1) * p.meta.chunkSize);

/** -1 = header frame, otherwise a chunk index. Header repeats so late joiners can sync. */
export function buildSchedule(total: number, headerEvery: number): number[] {
  const s: number[] = [-1];
  for (let i = 0; i < total; i++) {
    s.push(i);
    if ((i + 1) % headerEvery === 0 && i + 1 < total) s.push(-1);
  }
  return s;
}

export const frameText = (p: SendPlan, entry: number) =>
  entry < 0 ? p.headerFrame : encodeData(p.meta.id, entry, p.meta.total, chunkAt(p, entry));

// ---------------------------------------------------------------- QRT2

export interface SendPlan2 {
  meta: Meta2;
  encoder: FountainEncoder;
}

/** chunkSize must be a multiple of 4. */
export async function createPlan2(file: InputFile, opts: { chunkSize: number; gzip: boolean; genSize?: number }): Promise<SendPlan2> {
  const genSize = opts.genSize ?? DEFAULT_GEN_SIZE;
  const p = await prepare(file, opts.gzip);
  const id = await sessionId(['2', p.sha256, opts.chunkSize, p.useGzip ? 1 : 0, genSize]);
  const encoder = new FountainEncoder(p.payload, opts.chunkSize, genSize, id);
  const meta: Meta2 = { id, total: encoder.k, chunkSize: opts.chunkSize, genSize, payloadLen: p.payload.length, ...baseMeta(file, p) };
  return { meta, encoder };
}

// ---------------------------------------------------------------- what the player shows

/** A finite, repeatable list of frames. The player loops over it (unless `once`). */
export interface FrameSource {
  proto: 'QRT1' | 'QRT2' | 'CALIB';
  meta?: Meta;
  length: number;
  /** Frames in one pass over every source chunk once (header frames included). */
  passFrames: number;
  /** Symbols (QR codes) shown at the same time in each frame. */
  codes: number;
  once?: boolean;
  text(i: number): string; // first symbol of frame i
  texts(i: number): string[]; // all symbols of frame i
  label(i: number): string;
  /** Per-frame QR settings and display time (calibration only). */
  qr?(i: number): { version: number; ecc: Ecc };
  intervalMs?(i: number): number;
  codesAt?(i: number): number;
  /** Frame index that shows source chunk c (0-based), for the chunk search. */
  chunkFrame?(c: number): number | undefined;
  chunks?: number;
  /** First frame that carries only repair symbols (QRT2). */
  repairStart?: number;
}

export function sourceV1(plan: SendPlan, headerEvery: number, tag?: Tag): FrameSource {
  const schedule = buildSchedule(plan.meta.total, headerEvery);
  const header = encodeHeader({ ...plan.meta, tag });
  const where = new Map<number, number>();
  schedule.forEach((e, i) => { if (e >= 0) where.set(e, i); });
  const text = (i: number) => (schedule[i] < 0 ? header : frameText(plan, schedule[i]));
  return {
    proto: 'QRT1', meta: plan.meta, length: schedule.length, passFrames: schedule.length, codes: 1,
    text, texts: (i) => [text(i)],
    label: (i) => (schedule[i] < 0 ? 'Header' : `Chunk ${schedule[i] + 1} of ${plan.meta.total}`),
    chunkFrame: (c) => where.get(c), chunks: plan.meta.total,
  };
}

/** Repair horizon: how many times the raw chunks' worth of frames the player holds before it wraps. */
export const QRT2_HORIZON = 4;

export function sourceV2(plan: SendPlan2, headerEvery: number, tag?: Tag): FrameSource {
  const { encoder, meta } = plan;
  const gens = planGenerations(meta.total, meta.genSize);
  const G = gens.length;
  const maxN = Math.max(...gens.map((g) => g.n));
  const rounds = Math.max(8, maxN * QRT2_HORIZON);
  const D = G * rounds; // data frames
  const length = D + Math.ceil(D / headerEvery);
  const header = encodeHeader2({ ...meta, tag });
  const period = headerEvery + 1;
  const dataIndex = (i: number) => i - (Math.floor(i / period) + 1);
  const frameOf = (m: number) => m + Math.floor(m / headerEvery) + 1;
  const rawFrames = gens.reduce((n, g) => n + g.n, 0);
  const text = (i: number) => {
    if (i % period === 0) return header;
    const m = dataIndex(i);
    const gen = m % G, seed = Math.floor(m / G);
    return encodeCoded(meta.id, gen, seed, encoder.symbol(gen, seed));
  };
  return {
    proto: 'QRT2', meta, length, passFrames: rawFrames + Math.ceil(rawFrames / headerEvery), codes: 1,
    text, texts: (i) => [text(i)], chunks: meta.total,
    chunkFrame: (c) => (c < 0 || c >= meta.total ? undefined : frameOf((c % meta.genSize) * G + Math.floor(c / meta.genSize))),
    repairStart: frameOf(maxN * G),
    label: (i) => {
      if (i % period === 0) return 'Header';
      const m = dataIndex(i);
      const gen = m % G, seed = Math.floor(m / G);
      const kind = seed < gens[gen].n ? 'raw' : 'repair';
      return `Frame ${m + 1} of ${D} (${kind}${G > 1 ? `, group ${gen + 1}/${G}` : ''})`;
    },
  };
}

/** Show n symbols per frame (stacked or side by side). Fountain/loop sources need no other change. */
export function withCodes(src: FrameSource, n: number): FrameSource {
  if (n <= 1) return src;
  const len = Math.ceil(src.length / n);
  const texts = (i: number) => Array.from({ length: n }, (_, j) => src.text((i * n + j) % src.length));
  return {
    ...src, codes: n, length: len, passFrames: Math.ceil(src.passFrames / n),
    text: (i) => texts(i)[0], texts,
    label: (i) => `${src.label((i * n) % src.length)} +${n - 1}`,
    chunkFrame: src.chunkFrame && ((c) => { const f = src.chunkFrame!(c); return f === undefined ? undefined : Math.floor(f / n); }),
    repairStart: src.repairStart === undefined ? undefined : Math.floor(src.repairStart / n),
  };
}

/** Frames to loop over when only some chunks are needed: the header, then those chunks. */
export function playlistFor(src: FrameSource, chunks: number[]): number[] {
  const frames = new Set<number>([0]);
  for (const c of chunks) { const f = src.chunkFrame?.(c); if (f !== undefined) frames.add(f); }
  return [...frames].sort((a, b) => a - b);
}
