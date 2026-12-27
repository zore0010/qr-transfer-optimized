import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { describe, expect, it } from 'vitest';
import { QUICK_PRESET, calibrationSource } from './core/calibration';
import { RoiTracker, boxOfCorners } from './core/roi';
import { parseAny } from './core/frames';
import { maxChunkBytes } from './sender/qr';

await prepareZXingModule({ overrides: { wasmBinary: readFileSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm') as never }, fireImmediately: true });

const payloadBytes = (v: number, e: 'L' | 'M' | 'Q' | 'H') => (maxChunkBytes(v, e) - 16) & ~3;
const opts = { formats: ['QRCode'] as 'QRCode'[], tryHarder: true, tryRotate: false, tryInvert: false };

/** Draw symbols into a gray W x H frame; returns the image and where each symbol was placed. */
function scene(texts: string[], v: number, W: number, H: number, ppm: number, at: { x: number; y: number }[]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 128; data[i * 4 + 3] = 255; }
  const placed: { x: number; y: number; side: number }[] = [];
  texts.forEach((t, k) => {
    const qr = QRCode.create([{ data: t, mode: 'alphanumeric' } as never], { version: v, errorCorrectionLevel: 'L' });
    const N = qr.modules.size, q = 4, side = (N + 2 * q) * ppm;
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const r = Math.floor(y / ppm) - q, c = Math.floor(x / ppm) - q;
      const dark = r >= 0 && c >= 0 && r < N && c < N && qr.modules.get(r, c);
      const i = ((at[k].y + y) * W + at[k].x + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = dark ? 20 : 235;
    }
    placed.push({ ...at[k], side });
  });
  return { image: { data, width: W, height: H, colorSpace: 'srgb' } as unknown as ImageData, placed };
}

const crop = (img: ImageData, x0: number, y0: number, w: number, h: number) => {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) out.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x0 + w) * 4), y * w * 4);
  return { data: out, width: w, height: h, colorSpace: 'srgb' } as unknown as ImageData;
};

describe('scanner pipeline pieces', () => {
  it('reads two stacked symbols from one image (2 codes per frame)', async () => {
    const src = calibrationSource([{ v: 30, e: 'L', fps: 4, codes: 2, seconds: 8 }], 'ABCDEF12', payloadBytes);
    const texts = src.texts(10);
    const { image } = scene(texts, 30, 900, 1300, 4, [{ x: 150, y: 40 }, { x: 150, y: 640 }]);
    const res = await readBarcodes(image, { ...opts, maxNumberOfSymbols: 2 });
    expect(res.map((r) => r.text).sort()).toEqual([...texts].sort());
    for (const r of res) expect(parseAny(r.text)).toMatchObject({ kind: 'T', codes: 2 });
  });

  it('tracks the region: full-frame hit, then a crop decodes the same symbol, with positions mapped back', async () => {
    const src = calibrationSource([{ v: 40, e: 'L', fps: 3, codes: 1, seconds: 8 }], 'ABCDEF12', payloadBytes);
    const W = 1920, H = 1080, at = { x: 700, y: 150 };
    const first = scene(src.texts(5), 40, W, H, 3, [at]);
    const tracker = new RoiTracker();
    expect(tracker.next()).toBeNull();
    const full = await readBarcodes(first.image, { ...opts, maxNumberOfSymbols: 1 });
    expect(full[0]?.text).toBe(src.text(5));
    const p = full[0].position;
    const box = boxOfCorners([p.topLeft, p.topRight, p.bottomRight, p.bottomLeft]);
    expect(Math.abs(box.x0 - at.x - 12)).toBeLessThan(10); // quiet zone is 4 modules of 3px
    tracker.report([box], null, W, H);
    const roi = tracker.next()!;
    expect(roi.w).toBeLessThan(W / 2);
    const second = scene(src.texts(6), 40, W, H, 3, [at]);
    const hit = await readBarcodes(crop(second.image, roi.x, roi.y, roi.w, roi.h), { ...opts, maxNumberOfSymbols: 1 });
    expect(hit[0]?.text).toBe(src.text(6));
    // positions inside the crop map back to the real location
    const cp = hit[0].position;
    expect(Math.abs(roi.x + cp.topLeft.x - (at.x + 12))).toBeLessThan(10);
  });

  it('region decoding is faster than scanning the whole frame', async () => {
    const src = calibrationSource([{ v: 40, e: 'L', fps: 3, codes: 1, seconds: 8 }], 'ABCDEF12', payloadBytes);
    const { image } = scene(src.texts(1), 40, 1920, 1080, 3, [{ x: 700, y: 150 }]);
    const small = crop(image, 640, 90, 640, 640);
    const time = async (img: ImageData) => { const t: number[] = []; for (let i = 0; i < 7; i++) { const s = performance.now(); await readBarcodes(img, { ...opts, maxNumberOfSymbols: 1 }); t.push(performance.now() - s); } return t.sort((a, b) => a - b)[3]; };
    const tFull = await time(image), tCrop = await time(small);
    console.log(`full ${tFull.toFixed(1)} ms, region ${tCrop.toFixed(1)} ms`);
    expect(tCrop).toBeLessThan(tFull);
  });
});

describe('symbol limit', () => {
  const box = { x0: 100, y0: 100, x1: 300, y1: 300 };
  const used = { x: 40, y: 40, w: 320, h: 320 };
  it('asks a crop only for what was seen, and a full frame for the maximum', () => {
    const t = new RoiTracker();
    expect(t.symbolLimit(used, 4)).toBe(4);
    t.report([box], null, 1920, 1080);
    expect(t.symbolLimit(used, 4)).toBe(1);
    expect(t.symbolLimit(null, 4)).toBe(4);
  });
  it('keeps the higher count through partial reads and clears it after losing the region', () => {
    const t = new RoiTracker();
    t.report([box, box], null, 1920, 1080);
    t.report([box], used, 1920, 1080);
    expect(t.symbolLimit(used, 4)).toBe(2);
    for (let i = 0; i < 3; i++) t.report([], used, 1920, 1080);
    expect(t.symbolLimit(used, 4)).toBe(4);
  });
});
