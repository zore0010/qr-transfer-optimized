import { gunzip } from './compress';
import { sha256Hex } from './hash';
import type { Meta } from './protocol';

export type Result = { ok: true; blob: Blob; name: string } | { ok: false; reason: string };

/** Shared final step: decompress if needed, then check size and SHA-256. */
export async function verifyPayload(meta: Meta, payload: Uint8Array): Promise<Result> {
  let file: Uint8Array;
  try {
    file = meta.gzip ? await gunzip(payload) : payload;
  } catch {
    return { ok: false, reason: 'Could not decompress the received data.' };
  }
  if (file.length !== meta.size) return { ok: false, reason: `Size mismatch: expected ${meta.size} bytes, got ${file.length}.` };
  if ((await sha256Hex(file)) !== meta.sha256) return { ok: false, reason: 'SHA-256 mismatch: the file is corrupted. Reset and scan again.' };
  return { ok: true, blob: new Blob([file as BlobPart], { type: meta.mime }), name: meta.name };
}
