import { describe, expect, it } from 'vitest';
import { Assembler, type TransferAssembler } from './assembler';
import { FountainAssembler } from './fountainAssembler';
import { maskFor, mulberry32 } from './fountain';
import { parseAny } from './frames';
import { createPlan, createPlan2, sourceV1, sourceV2 } from './session';

const hex = (m: Uint32Array) => [...m].map((w) => w.toString(16).padStart(8, '0'));
const rng = (seed: number) => { const r = mulberry32(seed); return () => r() / 2 ** 32; };
const randBytes = (n: number, seed = 1) => { const r = mulberry32(seed); return Uint8Array.from({ length: n }, () => r() & 255); };
const file = (bytes: Uint8Array) => ({ bytes, name: 'f.bin', mime: '' });

describe('QRT2 mask (vectors produced by an independent Python implementation)', () => {
  it('systematic symbol is a unit vector', () => {
    expect(hex(maskFor('0123ABCD', 0, 5, 70))).toEqual(['00000020', '00000000', '00000000']);
    expect(hex(maskFor('00000001', 0, 9, 9))).toEqual(['00000100']);
  });
  it('repair symbols match the reference', () => {
    expect(hex(maskFor('0123ABCD', 0, 70, 70))).toEqual(['878bad65', 'fafb72bf', '00000016']);
    expect(hex(maskFor('0123ABCD', 0, 1000, 70))).toEqual(['f0bad279', '8a7d6194', '00000008']);
    expect(hex(maskFor('FFFFFFFF', 3, 12345, 256))).toEqual(['1e4ade11', 'a73966b5', 'cb97c288', 'c44d9600', 'f6292a88', '2c822bbd', 'df3d2156', '7d803e67']);
  });
});

/** Feed frames chosen by `pick` until complete; returns frames shown, or -1 if it never finished. */
async function run(asm: TransferAssembler, src: { length: number; text(i: number): string }, pick: (t: number) => boolean, maxFrames: number) {
  for (let t = 0; t < maxFrames; t++) {
    if (!pick(t)) continue;
    const f = parseAny(src.text(t % src.length));
    expect(f).not.toBeNull();
    expect(f).not.toBe('corrupt');
    asm.ingest(f as never);
    if (asm.complete) return t + 1;
  }
  return -1;
}

async function roundTrip(size: number, opts: { gzip?: boolean; genSize?: number; chunkSize?: number }, pick: (t: number) => boolean) {
  const bytes = randBytes(size, size + 7);
  const plan = await createPlan2(file(bytes), { chunkSize: opts.chunkSize ?? 2836, gzip: opts.gzip ?? false, genSize: opts.genSize });
  const src = sourceV2(plan, 7);
  const asm = new FountainAssembler();
  const frames = await run(asm, src, pick, src.length * 3);
  expect(frames).toBeGreaterThan(0);
  const r = await asm.finish();
  expect(r.ok).toBe(true);
  if (r.ok) expect(new Uint8Array(await r.blob.arrayBuffer())).toEqual(bytes);
  return { frames, k: plan.meta.total };
}

describe('QRT2 transfer', () => {
  it('lossless: needs no more frames than the source chunks (+headers)', async () => {
    const { frames, k } = await roundTrip(50_000, {}, () => true);
    expect(frames).toBeLessThanOrEqual(k + Math.ceil(k / 7) + 1);
  });
  it('recovers from heavy random loss (60% of frames dropped)', async () => {
    const r = rng(11);
    await roundTrip(50_000, {}, () => r() < 0.4);
  });
  it('handles empty, tiny and exact-multiple files', async () => {
    for (const size of [0, 1, 5, 2836, 2836 * 3]) await roundTrip(size, {}, () => true);
  });
  it('works with several generations and with gzip', async () => {
    const r = rng(5);
    const out = await roundTrip(30_000, { genSize: 4, chunkSize: 1000 }, () => r() < 0.5);
    expect(out.k).toBeGreaterThan(4);
    const zeros = new Uint8Array(40_000);
    const plan = await createPlan2(file(zeros), { chunkSize: 2836, gzip: true });
    expect(plan.meta.gzip).toBe(true);
    const asm = new FountainAssembler();
    const src = sourceV2(plan, 5);
    expect(await run(asm, src, () => true, src.length)).toBeGreaterThan(0);
    expect((await asm.finish()).ok).toBe(true);
  });
  it('buffers coded frames that arrive before the header', async () => {
    const plan = await createPlan2(file(randBytes(20_000, 3)), { chunkSize: 2836, gzip: false });
    const src = sourceV2(plan, 50);
    const asm = new FountainAssembler();
    for (let i = 1; i < 6; i++) expect(asm.ingest(parseAny(src.text(i)) as never)).toBe('pending');
    expect(asm.ingest(parseAny(src.text(0)) as never)).toBe('header');
    expect(asm.received).toBe(5);
    expect(await run(asm, src, () => true, src.length)).toBeGreaterThan(0);
  });
  it('rejects damaged frames and ignores foreign sessions', async () => {
    const a = await createPlan2(file(randBytes(5000, 1)), { chunkSize: 2836, gzip: false });
    const b = await createPlan2(file(randBytes(5000, 2)), { chunkSize: 2836, gzip: false });
    const t = sourceV2(a, 10).text(1);
    expect(parseAny(t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA'))).toBe('corrupt');
    const asm = new FountainAssembler();
    asm.ingest(parseAny(sourceV2(a, 10).text(0)) as never);
    expect(asm.ingest(parseAny(sourceV2(b, 10).text(1)) as never)).toBe('foreign');
    expect(asm.ingest(parseAny(sourceV1(await createPlan(file(randBytes(100)), { chunkSize: 50, gzip: false }), 5).text(1)) as never)).toBe('foreign');
  });
  it('detects a wrong hash', async () => {
    const plan = await createPlan2(file(randBytes(6000, 4)), { chunkSize: 2836, gzip: false });
    const src = sourceV2({ ...plan, meta: { ...plan.meta, sha256: 'F'.repeat(64) } }, 10);
    const asm = new FountainAssembler();
    await run(asm, src, () => true, src.length);
    expect((await asm.finish()).ok).toBe(false);
  });
});

describe('simulation: QRT1 loop vs QRT2 under loss', () => {
  const N = 40;
  const bytes = randBytes(N * 2836 - 10, 99);
  async function frames(proto: 'QRT1' | 'QRT2', pick: (t: number) => boolean, max: number) {
    if (proto === 'QRT1') {
      const plan = await createPlan(file(bytes), { chunkSize: 2836, gzip: false });
      return run(new Assembler(), sourceV1(plan, 20), pick, max);
    }
    const plan = await createPlan2(file(bytes), { chunkSize: 2836, gzip: false });
    return run(new FountainAssembler(), sourceV2(plan, 20), pick, max);
  }
  it('random loss: QRT2 finishes in clearly fewer frames', async () => {
    const mk = () => { const r = rng(42); return () => r() < 0.7; };
    const a = await frames('QRT1', mk(), 100000);
    const b = await frames('QRT2', mk(), 100000);
    console.log(`loss 30%: QRT1 ${a} frames, QRT2 ${b} frames (N=${N})`);
    expect(b).toBeGreaterThan(0);
    expect(b).toBeLessThan(a);
  });
  it('periodic capture (every 3rd frame, pass length divisible by 3): QRT1 stalls, QRT2 finishes', async () => {
    const plan1 = await createPlan(file(bytes), { chunkSize: 2836, gzip: false });
    const L = sourceV1(plan1, 20).length;
    expect(L % 3).toBe(0); // 1 + 40 + 1 header = 42
    const pick = (t: number) => t % 3 === 0;
    const a = await frames('QRT1', pick, L * 30);
    const b = await frames('QRT2', pick, 5000);
    console.log(`every 3rd frame: QRT1 ${a} (never = -1), QRT2 ${b}`);
    expect(a).toBe(-1);
    expect(b).toBeGreaterThan(0);
  });
});
