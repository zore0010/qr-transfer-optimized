import { safeName } from './crypto';

/**
 * Minimal ZIP writer (method 0 = stored, UTF-8 names) so several files travel as one transfer.
 * The transfer layer already gzips when that helps, and the receiver gets a normal .zip that Files and
 * desktop tools open directly.
 */
export interface ZipItem { name: string; bytes: Uint8Array }

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Clean and de-duplicate names: "a.txt", "a (2).txt", ... */
export function zipNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((raw) => {
    const clean = safeName(raw);
    const dot = clean.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
    let name = clean, n = 2;
    while (seen.has(name.toLowerCase())) name = `${stem} (${n++})${ext}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

export function makeZip(items: ZipItem[], now = new Date()): Uint8Array {
  if (!items.length || items.length > 65535) throw new Error('A zip needs between 1 and 65535 files.');
  const names = zipNames(items.map((i) => i.name)).map((n) => new TextEncoder().encode(n));
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((Math.max(now.getFullYear(), 1980) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const total = items.reduce((s, it, i) => s + 30 + names[i].length + it.bytes.length + 46 + names[i].length, 22);
  if (total > 0xffffffff) throw new Error('Too large for a zip file.');

  const out = new Uint8Array(total), v = new DataView(out.buffer);
  let o = 0;
  const offsets: number[] = [];
  items.forEach((it, i) => {
    offsets.push(o);
    v.setUint32(o, 0x04034b50, true); v.setUint16(o + 4, 20, true); v.setUint16(o + 6, 0x0800, true); v.setUint16(o + 8, 0, true);
    v.setUint16(o + 10, time, true); v.setUint16(o + 12, date, true);
    v.setUint32(o + 14, crc32(it.bytes), true); v.setUint32(o + 18, it.bytes.length, true); v.setUint32(o + 22, it.bytes.length, true);
    v.setUint16(o + 26, names[i].length, true); v.setUint16(o + 28, 0, true);
    out.set(names[i], o + 30); out.set(it.bytes, o + 30 + names[i].length);
    o += 30 + names[i].length + it.bytes.length;
  });
  const cd = o;
  items.forEach((it, i) => {
    v.setUint32(o, 0x02014b50, true); v.setUint16(o + 4, 20, true); v.setUint16(o + 6, 20, true); v.setUint16(o + 8, 0x0800, true); v.setUint16(o + 10, 0, true);
    v.setUint16(o + 12, time, true); v.setUint16(o + 14, date, true);
    v.setUint32(o + 16, crc32(it.bytes), true); v.setUint32(o + 20, it.bytes.length, true); v.setUint32(o + 24, it.bytes.length, true);
    v.setUint16(o + 28, names[i].length, true); // extra, comment, disk, attributes stay 0
    v.setUint32(o + 42, offsets[i], true);
    out.set(names[i], o + 46);
    o += 46 + names[i].length;
  });
  v.setUint32(o, 0x06054b50, true); v.setUint16(o + 8, items.length, true); v.setUint16(o + 10, items.length, true);
  v.setUint32(o + 12, o - cd, true); v.setUint32(o + 16, cd, true);
  return out;
}
