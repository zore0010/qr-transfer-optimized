import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { describe, expect, it } from 'vitest';
import { QR_MASK } from './sender/mask';
import { arrange, pickLayout } from './sender/paint';
import { QUICK_PRESET, THOROUGH_PRESET } from './core/calibration';

await prepareZXingModule({ overrides: { wasmBinary: readFileSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm') as never }, fireImmediately: true });

const ALPHA = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const text = (n: number, seed: number) => { let s = ''; let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += ALPHA[x % ALPHA.length]; } return s; };

function render(t: string, version: number, ppm = 4) {
  const qr = QRCode.create([{ data: t, mode: 'alphanumeric' } as never], { version, errorCorrectionLevel: 'L', maskPattern: QR_MASK });
  const N = qr.modules.size, q = 4, side = (N + 2 * q) * ppm;
  const data = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const r = Math.floor(y / ppm) - q, c = Math.floor(x / ppm) - q;
    const v = r >= 0 && c >= 0 && r < N && c < N && qr.modules.get(r, c) ? 20 : 235;
    const i = (y * side + x) * 4; data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { image: { data, width: side, height: side, colorSpace: 'srgb' } as unknown as ImageData, qr };
}

describe('fixed mask', () => {
  it('uses the requested mask and still decodes dense frames at every version we offer', async () => {
    for (const [version, len] of [[40, 4000], [30, 2300], [25, 1400], [20, 900]] as const) {
      const t = text(len, version);
      const { image, qr } = render(t, version);
      expect(qr.maskPattern).toBe(QR_MASK);
      const [r] = await readBarcodes(image, { formats: ['QRCode'], tryHarder: true, tryRotate: false, tryInvert: false });
      expect(r?.text).toBe(t);
    }
  });
});

describe('layout for 1-4 codes', () => {
  const portrait = { clientWidth: 400, clientHeight: 800 }, landscape = { clientWidth: 800, clientHeight: 400 };
  it('picks stack/row for 1-2, grid for 3-4 in portrait and 4 in landscape', () => {
    expect(pickLayout(portrait, 2)).toBe('stack'); expect(pickLayout(landscape, 2)).toBe('row');
    expect(pickLayout(portrait, 3)).toBe('grid'); expect(pickLayout(portrait, 4)).toBe('grid');
    expect(pickLayout(landscape, 3)).toBe('row'); expect(pickLayout(landscape, 4)).toBe('grid');
    expect(pickLayout(null, 1)).toBe('row');
  });
  it('arranges a 2 x 2 grid with equal cells and no overlap', () => {
    const { at, W, H } = arrange([60, 60, 60, 60], 'grid');
    expect([W, H]).toEqual([120, 120]);
    expect(at).toEqual([{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 60 }, { x: 60, y: 60 }]);
    expect(arrange([60, 60, 60], 'grid')).toMatchObject({ W: 120, H: 120 });
  });
  it('keeps row and stack arrangements', () => {
    expect(arrange([50, 50], 'row')).toMatchObject({ W: 100, H: 50, at: [{ x: 0, y: 0 }, { x: 50, y: 0 }] });
    expect(arrange([50, 50], 'stack')).toMatchObject({ W: 50, H: 100, at: [{ x: 0, y: 0 }, { x: 0, y: 50 }] });
  });
});

describe('calibration presets', () => {
  it('cover 3 and 4 codes per frame, and no step pairs many codes with a huge version', () => {
    for (const p of [QUICK_PRESET, THOROUGH_PRESET]) {
      expect(new Set(p.map((s) => s.codes))).toEqual(new Set([1, 2, 3, 4]));
      for (const s of p) { if (s.codes === 2) expect(s.v).toBeLessThanOrEqual(30); if (s.codes >= 3) expect(s.v).toBeLessThanOrEqual(25); }
    }
  });
});
