import { describe, expect, it } from 'vitest';
import { CalibTracker, QUICK_PRESET, THOROUGH_PRESET, SETTLE_SECONDS, calibrationSource, framesIn, recommend, symbolsIn } from './calibration';
import { formatChunkList, parseChunkList } from './chunkList';
import { mulberry32 } from './fountain';
import { parseAny } from './frames';
import { RoiTracker, boxOfCorners, roiFromBoxes } from './roi';
import { createPlan, createPlan2, playlistFor, sourceV1, sourceV2, withCodes } from './session';
import { decryptText, encryptText, fileSection, maskName, percentile, timelineBins } from './summary';
import { buildModules, maxChunkBytes } from '../sender/qr';

const bytesOf = (n: number, seed = 1) => { const r = mulberry32(seed); return Uint8Array.from({ length: n }, () => r() & 255); };
const file = (b: Uint8Array) => ({ bytes: b, name: 'secret-report.pdf', mime: 'application/pdf' });

describe('chunk list', () => {
  it('parses 1-based lists and ranges, reports bad tokens', () => {
    expect(parseChunkList('4, 9-12 20', 50)).toEqual({ chunks: [3, 8, 9, 10, 11, 19], errors: [] });
    expect(parseChunkList('0, 51, x, 5-3', 50).errors).toHaveLength(4);
    expect(parseChunkList('', 10).chunks).toEqual([]);
  });
  it('formats back', () => {
    expect(formatChunkList([3, 8, 9, 10, 11, 19])).toBe('4, 9-12, 20');
    expect(parseChunkList(formatChunkList([0, 1, 2, 7]), 10).chunks).toEqual([0, 1, 2, 7]);
  });
});

describe('ROI tracker', () => {
  it('pads and clamps the box to the frame', () => {
    const r = roiFromBoxes([{ x0: 10, y0: 10, x1: 110, y1: 110 }], 200, 150);
    expect(r.x).toBe(0); expect(r.y).toBe(0);
    expect(r.x + r.w).toBeLessThanOrEqual(200); expect(r.y + r.h).toBeLessThanOrEqual(150);
    expect(r.w).toBeGreaterThan(110);
  });
  it('covers two symbols', () => {
    const r = roiFromBoxes([{ x0: 100, y0: 100, x1: 300, y1: 300 }, { x0: 100, y0: 350, x1: 300, y1: 550 }], 1920, 1080);
    expect(r.y).toBeLessThanOrEqual(100); expect(r.y + r.h).toBeGreaterThanOrEqual(550);
  });
  it('goes full-frame first, tracks, probes, and gives up after misses', () => {
    const t = new RoiTracker(3, 5);
    expect(t.next()).toBeNull();
    t.report([{ x0: 500, y0: 300, x1: 900, y1: 700 }], null, 1920, 1080);
    const roi = t.next();
    expect(roi).not.toBeNull();
    t.report([], roi, 1920, 1080); t.report([], roi, 1920, 1080);
    expect(t.roi).not.toBeNull();
    t.report([], roi, 1920, 1080);
    expect(t.roi).toBeNull(); // three misses
    t.report([{ x0: 0, y0: 0, x1: 300, y1: 300 }], null, 1920, 1080);
    const seen: (unknown)[] = [];
    for (let i = 0; i < 5; i++) seen.push(t.next());
    expect(seen.filter((x) => x === null)).toHaveLength(1); // one probe in 5
  });
  it('box of corners', () => {
    expect(boxOfCorners([{ x: 5, y: 9 }, { x: 20, y: 7 }, { x: 22, y: 30 }, { x: 3, y: 28 }])).toEqual({ x0: 3, y0: 7, x1: 22, y1: 30 });
  });
});

describe('summary privacy', () => {
  it('masks names, keeps only the extension', () => {
    expect(maskName('secret-report.pdf')).toEqual({ masked: '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022.pdf', ext: '.pdf', length: 17 });
    expect(maskName('LICENSE').masked).toBe('\u2022\u2022\u2022\u2022\u2022\u2022\u2022');
  });
  it('file section has no plain name; encrypts only when a passphrase is set', async () => {
    const plain = await fileSection({ name: 'secret-report.pdf', mime: 'application/pdf', size: 1234, gzip: true }, '');
    expect(JSON.stringify(plain)).not.toContain('secret');
    expect(plain).not.toHaveProperty('nameEncrypted');
    const enc = await fileSection({ name: 'secret-report.pdf', mime: 'application/pdf', size: 1234, gzip: true }, 'correct horse');
    expect(JSON.stringify(enc)).not.toContain('secret');
    expect(await decryptText('correct horse', enc.nameEncrypted!)).toBe('secret-report.pdf');
  });
  it('encryption round-trips, is randomised, and rejects a wrong passphrase', async () => {
    const a = await encryptText('pw', 'h\u00e9llo.txt'), b = await encryptText('pw', 'h\u00e9llo.txt');
    expect(a).not.toBe(b);
    expect(await decryptText('pw', a)).toBe('h\u00e9llo.txt');
    await expect(decryptText('nope', a)).rejects.toThrow();
  });
  it('timeline and percentile helpers', () => {
    expect(timelineBins([0, 100, 900, 1100, 3500], 0)).toEqual([3, 1, 0, 1]);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(10);
  });
});

describe('chunk search maps to the right frame', () => {
  it('QRT1', async () => {
    const plan = await createPlan(file(bytesOf(30_000)), { chunkSize: 1000, gzip: false });
    const src = sourceV1(plan, 7);
    for (const c of [0, 6, 7, 13, 29]) {
      const f = parseAny(src.text(src.chunkFrame!(c)!));
      expect(f).toMatchObject({ kind: 'D', idx: c });
    }
    expect(src.chunkFrame!(30)).toBeUndefined();
  });
  it('QRT2 raw frames carry the requested chunk (single and multi-generation)', async () => {
    for (const genSize of [256, 4]) {
      const payload = bytesOf(30_000, 5);
      const plan = await createPlan2(file(payload), { chunkSize: 1000, gzip: false, genSize });
      const src = sourceV2(plan, 7);
      for (const c of [0, 3, 4, 17, 29]) {
        const f = parseAny(src.text(src.chunkFrame!(c)!)) as { kind: 'C'; gen: number; seed: number; data: Uint8Array };
        expect(f.kind).toBe('C');
        expect(f.gen).toBe(Math.floor(c / genSize));
        expect(f.seed).toBe(c % genSize);
        expect(f.data).toEqual(payload.subarray(c * 1000, (c + 1) * 1000));
      }
      expect(src.label(src.repairStart!)).toContain('repair');
      // with several groups the smaller last group starts its repair frames earlier, by design
      if (genSize === 256) expect(src.label(src.repairStart! - 1)).not.toContain('repair');
    }
  });
  it('two codes per frame still reach every chunk', async () => {
    const plan = await createPlan(file(bytesOf(30_000)), { chunkSize: 1000, gzip: false });
    const two = withCodes(sourceV1(plan, 7), 2);
    expect(two.codes).toBe(2);
    for (const c of [0, 5, 12, 29]) {
      const found = two.texts(two.chunkFrame!(c)!).map((t) => parseAny(t)).some((f) => f && f !== 'corrupt' && f.kind === 'D' && f.idx === c);
      expect(found).toBe(true);
    }
  });
  it('playlist starts with the header and lists only requested chunks', async () => {
    const plan = await createPlan(file(bytesOf(30_000)), { chunkSize: 1000, gzip: false });
    const src = sourceV1(plan, 7);
    const pl = playlistFor(src, [3, 9, 9, 20]);
    expect(pl[0]).toBe(0);
    expect(pl).toHaveLength(4);
  });
});

describe('calibration', () => {
  const payloadBytes = (v: number, e: 'L' | 'M' | 'Q' | 'H') => (maxChunkBytes(v, e) - 16) & ~3;
  it('every preset symbol fits its QR version', () => {
    const seen = new Set<string>();
    for (const s of [...QUICK_PRESET, ...THOROUGH_PRESET]) {
      const key = `${s.v}${s.e}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const src = calibrationSource([s], 'ABCDEF12', payloadBytes);
      for (const t of src.texts(0)) expect(() => buildModules(t, s.v, s.e)).not.toThrow();
    }
  });
  it('source follows the step table', () => {
    const src = calibrationSource(QUICK_PRESET, 'ABCDEF12', payloadBytes);
    expect(src.once).toBe(true);
    expect(src.length).toBe(QUICK_PRESET.reduce((n, s) => n + framesIn(s), 0));
    expect(src.qr!(0)).toEqual({ version: 40, ecc: 'L' });
    expect(src.intervalMs!(0)).toBeCloseTo(1000 / 3);
    const first2up = QUICK_PRESET.slice(0, 6).reduce((n, s) => n + framesIn(s), 0);
    expect(src.texts(first2up)).toHaveLength(2);
    const f = parseAny(src.text(first2up)) as { kind: 'T'; step: number; codes: number };
    expect(f).toMatchObject({ kind: 'T', step: 6, codes: 2 });
  });
  it('tracker measures capture rates and recommends the best steady setting', () => {
    // Simulated camera: decode chance falls as fps rises and as codes get denser.
    const chance = (s: { v: number; fps: number; codes: number }) => Math.max(0.05, Math.min(1, 1.15 - 0.09 * s.fps - (s.v - 20) * 0.004 - (s.codes - 1) * 0.1));
    const src = calibrationSource(QUICK_PRESET, 'ABCDEF12', payloadBytes);
    const rnd = (() => { const r = mulberry32(3); return () => r() / 2 ** 32; })();
    const tracker = new CalibTracker();
    let now = 0;
    for (let i = 0; i < src.length; i++) {
      now += 100;
      for (const t of src.texts(i)) {
        const f = parseAny(t) as { kind: 'T'; v: number; fps: number; codes: number };
        if (rnd() < chance(f)) tracker.ingest(f as never, now);
      }
    }
    const res = tracker.results(now + 5000);
    expect(res).toHaveLength(QUICK_PRESET.length);
    expect(res.every((r) => r.done)).toBe(true);
    for (const r of res) expect(Math.abs(r.p - chance(r)) < 0.2).toBe(true);
    expect(res[0].p).toBeGreaterThan(res[2].p); // 3 fps reads better than 8 fps at V40
    const { peak, steady } = recommend(res);
    expect(peak).toBeDefined();
    expect(steady!.p).toBeGreaterThanOrEqual(0.4);
    expect(steady!.bytesPerSec).toBeLessThanOrEqual(peak!.bytesPerSec);
    expect(SETTLE_SECONDS).toBeGreaterThan(0);
    expect(symbolsIn(QUICK_PRESET[6])).toBe(framesIn(QUICK_PRESET[6]) * 2);
  });
  it('a new run id starts over', () => {
    const src = calibrationSource([QUICK_PRESET[0]], 'AAAAAAA1', payloadBytes);
    const src2 = calibrationSource([QUICK_PRESET[0]], 'BBBBBBB2', payloadBytes);
    const t = new CalibTracker();
    t.ingest(parseAny(src.text(20)) as never, 0);
    t.ingest(parseAny(src2.text(20)) as never, 1);
    expect(t.run).toBe('BBBBBBB2');
    expect(t.results(2)).toHaveLength(1);
  });
});
