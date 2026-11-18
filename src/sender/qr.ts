import QRCode from 'qrcode';
import { DATA_OVERHEAD } from '../core/protocol';
import { base45EncodedLength } from '../core/base45';
import { QR_MASK } from './mask';

import type { Ecc } from '../core/types';
export type { Ecc };

/** Frames are alphanumeric-only; force that mode so V40 holds ~4296 chars at ECC L. */
const build = (text: string, version: number, ecc: Ecc) =>
  QRCode.create([{ data: text, mode: 'alphanumeric' } as never], { version, errorCorrectionLevel: ecc, maskPattern: QR_MASK });

const cache = new Map<string, number>();

/** Largest chunk (bytes) whose data frame still fits the chosen version + ECC. */
export function maxChunkBytes(version: number, ecc: Ecc): number {
  const key = `${version}${ecc}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const fits = (n: number) => {
    try {
      build('A'.repeat(DATA_OVERHEAD + base45EncodedLength(n)), version, ecc);
      return true;
    } catch {
      return false;
    }
  };
  let lo = 1, hi = 3200;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(mid)) lo = mid; else hi = mid - 1;
  }
  cache.set(key, lo);
  return lo;
}

/** Module matrix for a frame (used on the main thread when module workers are unavailable). */
export function buildModules(text: string, version: number, ecc: Ecc): { size: number; modules: Uint8Array } {
  const { modules } = build(text, version, ecc);
  const size = modules.size;
  const out = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) out[r * size + c] = modules.get(r, c) ? 1 : 0;
  return { size, modules: out };
}
