import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { describe, expect, it } from 'vitest';
import { Assembler } from './core/assembler';
import { type Frame, parseFrame } from './core/protocol';
import { createPlan, frameText } from './core/session';
import { maxChunkBytes } from './sender/qr';
import { FountainAssembler } from './core/fountainAssembler';
import { parseAny } from './core/frames';
import { createPlan2, sourceV2 } from './core/session';

await prepareZXingModule({
  overrides: { wasmBinary: readFileSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm') as never },
  fireImmediately: true,
});

function raster(text: string, version: number, ecc: 'L' | 'M', scale = 4) {
  const { modules } = QRCode.create([{ data: text, mode: 'alphanumeric' } as never], { version, errorCorrectionLevel: ecc });
  const n = modules.size, q = 4, w = (n + 2 * q) * scale;
  const data = new Uint8ClampedArray(w * w * 4).fill(255);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const r = Math.floor(y / scale) - q, c = Math.floor(x / scale) - q;
    if (r >= 0 && c >= 0 && r < n && c < n && modules.get(r, c)) { const i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = 0; }
  }
  return { data, width: w, height: w, colorSpace: 'srgb' } as unknown as ImageData;
}

describe('QR V40', () => {
  it('capacity', () => {
    console.log('chunk bytes V40 L/M, V30 L:', maxChunkBytes(40, 'L'), maxChunkBytes(40, 'M'), maxChunkBytes(30, 'L'));
    expect(maxChunkBytes(40, 'L')).toBeGreaterThan(2700);
  });
  it('full-size V40 frames decode and reassemble', async () => {
    const size = maxChunkBytes(40, 'L');
    const bytes = crypto.getRandomValues(new Uint8Array(size * 3 + 123));
    const plan = await createPlan({ bytes, name: 'x.bin', mime: '' }, { chunkSize: size, gzip: false });
    const asm = new Assembler();
    for (const entry of [-1, 0, 1, 2, 3]) {
      const text = frameText(plan, entry);
      const img = raster(text, 40, 'L');
      expect(img.width).toBe((177 + 8) * 4);
      const res = await readBarcodes(img, { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 1 });
      expect(res[0]?.text).toBe(text);
      asm.ingest(parseFrame(res[0].text) as Frame);
    }
    expect(asm.complete).toBe(true);
    expect((await asm.finish()).ok).toBe(true);
  }, 60000);
});

describe('QRT2 over real V40 symbols', () => {
  it('header, raw and repair frames survive render -> zxing -> parse -> solve', async () => {
    const chunk = maxChunkBytes(40, 'L') & ~3;
    const bytes = Uint8Array.from({ length: chunk * 3 - 17 }, (_, i) => (i * 131 + 7) & 255); // fixed data: stable session id and masks
    const plan = await createPlan2({ bytes, name: 'x.bin', mime: '' }, { chunkSize: chunk, gzip: false });
    const src = sourceV2(plan, 20, { v: 40, e: 'L', f: 3 });
    const asm = new FountainAssembler();
    const feed = async (i: number) => {
      const text = src.text(i);
      const res = await readBarcodes(raster(text, 40, 'L'), { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 1 });
      expect(res[0]?.text).toBe(text);
      asm.ingest(parseAny(res[0].text) as never);
    };
    // header, raw chunks 0 and 2 (chunk 1 is "lost"), then repair frames until the missing chunk is solved
    for (const i of [0, 1, 3]) await feed(i);
    for (let i = 4; i < 12 && !asm.complete; i++) await feed(i);
    expect(asm.meta?.tag).toEqual({ v: 40, e: 'L', f: 3 });
    expect(asm.complete).toBe(true);
    const out = await asm.finish();
    expect(out.ok).toBe(true);
    if (out.ok) expect(new Uint8Array(await out.blob.arrayBuffer())).toEqual(bytes);
  }, 60000);
});
