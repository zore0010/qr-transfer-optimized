/** Privacy-safe session summaries: no file contents, no hashes, no raw frames; the file name is masked or encrypted. */

export function maskName(name: string): { masked: string; ext: string; length: number } {
  const m = /(\.[A-Za-z0-9]{1,5})$/.exec(name);
  const ext = m ? m[1].toLowerCase() : '';
  const base = name.length - ext.length;
  return { masked: '\u2022'.repeat(Math.min(Math.max(base, 1), 8)) + ext, ext, length: name.length };
}

export const mimeClass = (mime: string): string => {
  const c = mime.split('/')[0].toLowerCase();
  return ['image', 'video', 'audio', 'text', 'application', 'font'].includes(c) ? c : 'other';
};

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const PREFIX = 'QRS1.';
const ITER = 200_000;

async function key(pass: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** AES-GCM with a PBKDF2-derived key. Output: QRS1.<base64url(salt|iv|ciphertext)> */
export async function encryptText(pass: string, text: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(pass, salt), new TextEncoder().encode(text)));
  return PREFIX + b64(Uint8Array.from([...salt, ...iv, ...ct]));
}

export async function decryptText(pass: string, blob: string): Promise<string> {
  if (!blob.startsWith(PREFIX)) throw new Error('Not an encrypted name');
  const raw = unb64(blob.slice(PREFIX.length).trim());
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(16, 28) }, await key(pass, raw.slice(0, 16)), raw.slice(28));
  return new TextDecoder().decode(plain);
}

export async function fileSection(f: { name: string; mime: string; size: number; gzip: boolean }, passphrase: string) {
  const m = maskName(f.name);
  return {
    nameMasked: m.masked, nameLength: m.length, extension: m.ext, mimeClass: mimeClass(f.mime), bytes: f.size, gzip: f.gzip,
    ...(passphrase ? { nameEncrypted: await encryptText(passphrase, f.name) } : {}),
  };
}

export function percentile(a: number[], q: number): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** Count events per whole second since t0 (ms timestamps), capped to maxBins. */
export function timelineBins(times: number[], t0: number, maxBins = 600): number[] {
  const bins: number[] = [];
  for (const t of times) {
    const i = Math.floor((t - t0) / 1000);
    if (i < 0 || i >= maxBins) continue;
    while (bins.length <= i) bins.push(0);
    bins[i]++;
  }
  return bins;
}

export const environment = () => ({
  cores: navigator.hardwareConcurrency ?? null,
  touch: 'ontouchstart' in globalThis,
  dpr: globalThis.devicePixelRatio ?? 1,
});
