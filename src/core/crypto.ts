import { gunzip, gzip } from './compress';
import type { InputFile } from './session';

/**
 * Password encryption for whole files. The result is an opaque "envelope" that travels through
 * QRT1/QRT2 like any other file, so the transport protocols stay unchanged.
 *
 * Layout: "QRE1" | version(1) | flags(1: bit0 = gzip) | iterations(u32 BE) | salt(16) | iv(12) | AES-GCM(ciphertext + tag)
 * Plaintext: nameLen(u16) | name | mimeLen(u16) | mime | content (gzip'd when flag set).
 * The header is authenticated as AES-GCM additional data. Key: PBKDF2-SHA-256, AES-256.
 */
export const ENVELOPE_MIME = 'application/x-qrt-encrypted';
export const ENVELOPE_NAME = 'encrypted.qrenc';
export const DEFAULT_ITERATIONS = 600_000;
const MAX_ITERATIONS = 5_000_000;
const MAGIC = [0x51, 0x52, 0x45, 0x31]; // "QRE1"
const HEADER = 4 + 1 + 1 + 4 + 16 + 12;

export type DecryptCode = 'not-encrypted' | 'unsupported' | 'wrong-password' | 'corrupt';
export class DecryptError extends Error {
  constructor(readonly code: DecryptCode, message: string) { super(message); }
}

export const isEnvelope = (b: Uint8Array) => b.length > HEADER + 16 && MAGIC.every((m, i) => b[i] === m);

async function deriveKey(password: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const u16 = (n: number) => Uint8Array.of(n >> 8, n & 255);

export async function encryptFile(file: InputFile, password: string, opts: { iterations?: number } = {}): Promise<InputFile> {
  const iterations = opts.iterations ?? DEFAULT_ITERATIONS;
  let content = file.bytes, flags = 0;
  try {
    const z = await gzip(file.bytes);
    if (z.length < file.bytes.length) { content = z; flags = 1; }
  } catch { /* gzip unavailable: keep the original bytes */ }

  const enc = new TextEncoder();
  const name = enc.encode(file.name.slice(0, 200)), mime = enc.encode((file.mime || 'application/octet-stream').slice(0, 100));
  const plain = new Uint8Array(2 + name.length + 2 + mime.length + content.length);
  let o = 0;
  for (const part of [u16(name.length), name, u16(mime.length), mime, content]) { plain.set(part, o); o += part.length; }

  const head = new Uint8Array(HEADER);
  head.set(MAGIC, 0); head[4] = 1; head[5] = flags;
  new DataView(head.buffer).setUint32(6, iterations);
  crypto.getRandomValues(head.subarray(10, 38)); // salt + iv
  const key = await deriveKey(password, head.subarray(10, 26), iterations);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: head.subarray(26, 38) as BufferSource, additionalData: head as BufferSource }, key, plain));
  const out = new Uint8Array(HEADER + ct.length);
  out.set(head, 0); out.set(ct, HEADER);
  return { bytes: out, name: ENVELOPE_NAME, mime: ENVELOPE_MIME };
}

export async function decryptEnvelope(bytes: Uint8Array, password: string): Promise<InputFile> {
  if (!isEnvelope(bytes)) throw new DecryptError('not-encrypted', 'This file is not password-encrypted.');
  const head = bytes.slice(0, HEADER);
  const iterations = new DataView(head.buffer).getUint32(6);
  if (head[4] !== 1 || iterations < 1 || iterations > MAX_ITERATIONS) throw new DecryptError('unsupported', 'Unsupported encryption settings.');
  let plain: Uint8Array;
  try {
    const key = await deriveKey(password, head.subarray(10, 26), iterations);
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: head.subarray(26, 38) as BufferSource, additionalData: head as BufferSource }, key, bytes.subarray(HEADER) as BufferSource));
  } catch {
    // The transfer was already verified by SHA-256, so a GCM failure almost always means a wrong password.
    throw new DecryptError('wrong-password', 'Wrong password.');
  }
  try {
    const dec = new TextDecoder('utf-8', { fatal: true });
    const nameLen = (plain[0] << 8) | plain[1];
    const name = dec.decode(plain.subarray(2, 2 + nameLen));
    const m = 2 + nameLen;
    const mimeLen = (plain[m] << 8) | plain[m + 1];
    const mime = dec.decode(plain.subarray(m + 2, m + 2 + mimeLen));
    const content = plain.subarray(m + 2 + mimeLen);
    return { bytes: head[5] & 1 ? await gunzip(content) : content.slice(), name: safeName(name), mime };
  } catch {
    throw new DecryptError('corrupt', 'The decrypted data is damaged.');
  }
}

/** The name comes from the sender: drop path parts and control characters before offering a download. */
export const safeName = (n: string) => n.replace(/[\\/\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 200) || 'file';
