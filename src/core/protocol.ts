import { base45Decode, base45Encode } from './base45';
import { crc32Hex } from './hash';

/**
 * Every frame is plain text drawn only from the QR alphanumeric set.
 *
 *   Header: QRT1*H*<base45(json meta)>
 *   Data:   QRT1*D*<id>*<idx>*<total>*<crc32 of chunk>*<base45(chunk)>
 *
 * "*" separates fields; the payload is always last, so it may contain "*".
 */
export const MAGIC = 'QRT1';
export const SEP = '*';
/** Worst-case length of a data frame's fields before the payload. */
export const DATA_OVERHEAD = 40;

/** Optional sender settings, carried in the header so a receiver's results are self-describing. */
export interface Tag { v: number; e: string; f: number } // QR version, ECC level, initial fps

export interface Meta {
  id: string; // 8 hex chars, identifies one transfer session
  total: number; // number of data chunks
  chunkSize: number; // bytes per chunk (last may be shorter)
  size: number; // original file size in bytes
  sha256: string; // SHA-256 (uppercase hex) of the ORIGINAL file
  gzip: boolean; // chunks carry gzip(file)
  mime: string;
  name: string;
  tag?: Tag;
}

export type Frame =
  | { kind: 'H'; meta: Meta }
  | { kind: 'D'; id: string; idx: number; total: number; data: Uint8Array };

export function encodeHeader(m: Meta): string {
  const json = JSON.stringify({ i: m.id, t: m.total, c: m.chunkSize, s: m.size, h: m.sha256, z: m.gzip ? 1 : 0, m: m.mime, n: m.name, x: m.tag });
  return [MAGIC, 'H', base45Encode(new TextEncoder().encode(json))].join(SEP);
}

export function encodeData(id: string, idx: number, total: number, chunk: Uint8Array): string {
  return [MAGIC, 'D', id, idx, total, crc32Hex(chunk), base45Encode(chunk)].join(SEP);
}

export function splitN(s: string, n: number): string[] {
  const parts: string[] = [];
  let from = 0;
  while (parts.length < n - 1) {
    const at = s.indexOf(SEP, from);
    if (at < 0) return parts.concat(s.slice(from));
    parts.push(s.slice(from, at));
    from = at + 1;
  }
  parts.push(s.slice(from));
  return parts;
}

/** null = not one of our frames; 'corrupt' = ours, but damaged (CRC/format). */
export function parseFrame(text: string): Frame | 'corrupt' | null {
  if (!text.startsWith(MAGIC + SEP)) return null;
  try {
    const kind = text[MAGIC.length + 1];
    if (kind === 'H') {
      const [, , body] = splitN(text, 3);
      const j = JSON.parse(new TextDecoder().decode(base45Decode(body)));
      const meta: Meta = { id: j.i, total: j.t, chunkSize: j.c, size: j.s, sha256: j.h, gzip: j.z === 1, mime: j.m, name: j.n, tag: j.x };
      if (!/^[0-9A-F]{8}$/.test(meta.id) || !(meta.total >= 1)) return 'corrupt';
      return { kind: 'H', meta };
    }
    if (kind === 'D') {
      const [, , id, idx, total, crc, payload] = splitN(text, 7);
      const i = Number(idx), t = Number(total);
      if (!/^[0-9A-F]{8}$/.test(id) || !Number.isInteger(i) || !Number.isInteger(t) || i < 0 || i >= t) return 'corrupt';
      const data = base45Decode(payload);
      if (crc32Hex(data) !== crc) return 'corrupt';
      return { kind: 'D', id, idx: i, total: t, data };
    }
  } catch {
    return 'corrupt';
  }
  return 'corrupt';
}
