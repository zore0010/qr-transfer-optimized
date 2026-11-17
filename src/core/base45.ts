// Base45 (RFC 9285). Its alphabet is exactly the QR alphanumeric set, so frames
// encode in QR alphanumeric mode (5.5 bits/char) instead of byte mode.
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const LOOKUP = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));

export function base45EncodedLength(byteLength: number): number {
  return Math.floor(byteLength / 2) * 3 + (byteLength % 2) * 2;
}

export function base45Encode(data: Uint8Array): string {
  const out: string[] = [];
  let i = 0;
  for (; i + 1 < data.length; i += 2) {
    const n = data[i] * 256 + data[i + 1];
    out.push(ALPHABET[n % 45], ALPHABET[Math.floor(n / 45) % 45], ALPHABET[Math.floor(n / 2025)]);
  }
  if (i < data.length) {
    const n = data[i];
    out.push(ALPHABET[n % 45], ALPHABET[Math.floor(n / 45)]);
  }
  return out.join('');
}

export function base45Decode(text: string): Uint8Array {
  const len = text.length;
  if (len % 3 === 1) throw new Error('Invalid Base45 length');
  const out = new Uint8Array(Math.floor(len / 3) * 2 + (len % 3 === 2 ? 1 : 0));
  const val = (ch: string): number => {
    const v = LOOKUP.get(ch);
    if (v === undefined) throw new Error('Invalid Base45 character');
    return v;
  };
  let o = 0;
  for (let i = 0; i < len; i += 3) {
    if (len - i >= 3) {
      const n = val(text[i]) + val(text[i + 1]) * 45 + val(text[i + 2]) * 2025;
      if (n > 0xffff) throw new Error('Invalid Base45 group');
      out[o++] = n >> 8;
      out[o++] = n & 0xff;
    } else {
      const n = val(text[i]) + val(text[i + 1]) * 45;
      if (n > 0xff) throw new Error('Invalid Base45 group');
      out[o++] = n;
    }
  }
  return out;
}
