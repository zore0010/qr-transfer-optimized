import { describe, expect, it } from 'vitest';
import { crc32, makeZip, zipNames } from './zip';

const te = new TextEncoder();
/** Independent minimal reader: walks the central directory and checks every CRC. */
function readZip(z: Uint8Array) {
  const v = new DataView(z.buffer, z.byteOffset, z.byteLength);
  const e = z.length - 22;
  expect(v.getUint32(e, true)).toBe(0x06054b50);
  const n = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const out: { name: string; data: Uint8Array }[] = [];
  for (let i = 0; i < n; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true), size = v.getUint32(p + 24, true), nl = v.getUint16(p + 28, true), lo = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nl));
    expect(v.getUint32(lo, true)).toBe(0x04034b50);
    const start = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
    const data = z.slice(start, start + size);
    expect(crc32(data)).toBe(crc);
    out.push({ name, data });
    p += 46 + nl;
  }
  return out;
}

describe('zip', () => {
  it('crc32 matches the standard check value', () => expect(crc32(te.encode('123456789'))).toBe(0xcbf43926));

  it('stores several files that read back identically, including empty and non-ASCII names', () => {
    const rnd = Uint8Array.from({ length: 5000 }, (_, i) => (i * 31 + 7) & 255);
    const items = [{ name: 'ảnh đẹp.jpg', bytes: rnd }, { name: 'notes.txt', bytes: te.encode('hello') }, { name: 'empty.bin', bytes: new Uint8Array(0) }];
    const back = readZip(makeZip(items));
    expect(back.map((b) => b.name)).toEqual(['ảnh đẹp.jpg', 'notes.txt', 'empty.bin']);
    items.forEach((it, i) => expect(back[i].data).toEqual(it.bytes));
  });

  it('makes names unique and safe', () => {
    expect(zipNames(['a.txt', 'A.txt', 'a.txt', 'dir/b.txt', '../x'])).toEqual(['a.txt', 'A (2).txt', 'a (3).txt', 'dir_b.txt', '_x']);
  });

  it('rejects an empty list', () => expect(() => makeZip([])).toThrow());
});
