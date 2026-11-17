import { base45Decode, base45Encode } from './base45';
import { crc32Hex } from './hash';
import { type Meta, SEP, splitN } from './protocol';

/**
 * QRT2 frames (alphanumeric-only text):
 *   Header: QRT2*H*<base45(json meta)>
 *   Coded:  QRT2*C*<id>*<gen>*<seed>*<crc32 of payload>*<base45(payload = chunkSize bytes)>
 * See docs/QRT2.md.
 */
export const MAGIC2 = 'QRT2';

export interface Meta2 extends Meta {
  genSize: number; // max source chunks per generation
  payloadLen: number; // bytes before zero-padding (gzipped length if gzip)
}

export interface CalibFrame {
  kind: 'T';
  run: string; step: number; seq: number; total: number; // seq counts symbols within the step
  v: number; e: string; fps: number; codes: number;
  data: Uint8Array;
}

export type Frame2 =
  | { kind: 'H2'; meta: Meta2 }
  | { kind: 'C'; id: string; gen: number; seed: number; data: Uint8Array }
  | CalibFrame;

export function encodeHeader2(m: Meta2): string {
  const json = JSON.stringify({ i: m.id, k: m.total, c: m.chunkSize, s: m.size, h: m.sha256, z: m.gzip ? 1 : 0, m: m.mime, n: m.name, g: m.genSize, l: m.payloadLen, x: m.tag });
  return [MAGIC2, 'H', base45Encode(new TextEncoder().encode(json))].join(SEP);
}

export function encodeCoded(id: string, gen: number, seed: number, payload: Uint8Array): string {
  return [MAGIC2, 'C', id, gen, seed, crc32Hex(payload), base45Encode(payload)].join(SEP);
}

/** Calibration symbol: QRT2*T*<run>*<step>*<seq>*<total>*<qrVersion>*<ecc>*<fps>*<codes>*<crc32>*<base45(filler)> */
export function encodeCalib(f: Omit<CalibFrame, 'kind'>): string {
  return [MAGIC2, 'T', f.run, f.step, f.seq, f.total, f.v, f.e, f.fps, f.codes, crc32Hex(f.data), base45Encode(f.data)].join(SEP);
}

export function parseFrame2(text: string): Frame2 | 'corrupt' | null {
  if (!text.startsWith(MAGIC2 + SEP)) return null;
  try {
    const kind = text[MAGIC2.length + 1];
    if (kind === 'H') {
      const [, , body] = splitN(text, 3);
      const j = JSON.parse(new TextDecoder().decode(base45Decode(body)));
      const meta: Meta2 = { id: j.i, total: j.k, chunkSize: j.c, size: j.s, sha256: j.h, gzip: j.z === 1, mime: j.m, name: j.n, genSize: j.g, payloadLen: j.l, tag: j.x };
      const ok = /^[0-9A-F]{8}$/.test(meta.id) && meta.total >= 1 && meta.chunkSize >= 4 && meta.chunkSize % 4 === 0 && meta.genSize >= 1 && meta.payloadLen >= 0 && meta.payloadLen <= meta.total * meta.chunkSize;
      return ok ? { kind: 'H2', meta } : 'corrupt';
    }
    if (kind === 'C') {
      const [, , id, gen, seed, crc, payload] = splitN(text, 7);
      const g = Number(gen), s = Number(seed);
      if (!/^[0-9A-F]{8}$/.test(id) || !Number.isInteger(g) || !Number.isInteger(s) || g < 0 || s < 0) return 'corrupt';
      const data = base45Decode(payload);
      if (crc32Hex(data) !== crc) return 'corrupt';
      return { kind: 'C', id, gen: g, seed: s, data };
    }
    if (kind === 'T') {
      const [, , run, step, seq, total, v, e, fps, codes, crc, payload] = splitN(text, 12);
      const n = [step, seq, total, v, fps, codes].map(Number);
      if (!/^[0-9A-F]{8}$/.test(run) || !/^[LMQH]$/.test(e) || n.some((x) => !Number.isInteger(x) || x < 0)) return 'corrupt';
      const data = base45Decode(payload);
      if (crc32Hex(data) !== crc) return 'corrupt';
      return { kind: 'T', run, step: n[0], seq: n[1], total: n[2], v: n[3], e, fps: n[4], codes: n[5], data };
    }
  } catch {
    return 'corrupt';
  }
  return 'corrupt';
}
