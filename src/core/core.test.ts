import { describe, expect, it } from 'vitest';
import { Assembler } from './assembler';
import { base45Decode, base45Encode } from './base45';
import { type Frame, parseFrame } from './protocol';
import { buildSchedule, createPlan, frameText } from './session';

const enc = (s: string) => base45Encode(new TextEncoder().encode(s));

describe('base45 (RFC 9285 vectors)', () => {
  it('encodes', () => {
    expect(enc('AB')).toBe('BB8');
    expect(enc('Hello!!')).toBe('%69 VD92EX0');
    expect(enc('base-45')).toBe('UJCLQE7W581');
    expect(enc('ietf!')).toBe('QED8WEX0');
  });
  it('round-trips random bytes of every length', () => {
    for (let n = 0; n < 40; n++) {
      const d = crypto.getRandomValues(new Uint8Array(n));
      expect(base45Decode(base45Encode(d))).toEqual(d);
    }
  });
});

async function roundTrip(gzip: boolean, size: number, shuffle: boolean) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, Math.min(size, i + 65536)));
  const plan = await createPlan({ bytes, name: 'test.bin', mime: 'application/octet-stream' }, { chunkSize: 2800, gzip });
  const schedule = buildSchedule(plan.meta.total, 7);
  const order = shuffle ? [...schedule].sort(() => Math.random() - 0.5) : schedule;
  const asm = new Assembler();
  for (const entry of [...order, ...order]) {
    const f = parseFrame(frameText(plan, entry));
    expect(f).not.toBeNull();
    expect(f).not.toBe('corrupt');
    asm.ingest(f as Frame);
  }
  expect(asm.complete).toBe(true);
  const r = await asm.finish();
  expect(r.ok).toBe(true);
  if (r.ok) expect(new Uint8Array(await r.blob.arrayBuffer())).toEqual(bytes);
}

describe('transfer', () => {
  it('builds a repeatable schedule with periodic headers', () => {
    expect(buildSchedule(5, 2)).toEqual([-1, 0, 1, -1, 2, 3, -1, 4]);
    expect(buildSchedule(1, 20)).toEqual([-1, 0]);
  });

  it('uses gzip only when it makes the payload smaller', async () => {
    const file = { bytes: new Uint8Array(20_000).fill(65), name: 'repeat.txt', mime: 'text/plain' };
    const compressed = await createPlan(file, { chunkSize: 2800, gzip: true });
    expect(compressed.meta.gzip).toBe(true);
    expect(compressed.payload.length).toBeLessThan(file.bytes.length);
    const random = new Uint8Array(20_000);
    for (let i = 0; i < random.length; i += 65536) crypto.getRandomValues(random.subarray(i, Math.min(i + 65536, random.length)));
    const incompressible = await createPlan({ ...file, bytes: random }, { chunkSize: 2800, gzip: true });
    expect(incompressible.meta.gzip).toBe(false);
    expect(incompressible.payload).toEqual(random);
  });

  it('round-trips in order', () => roundTrip(false, 50_000, false));
  it('round-trips shuffled with duplicates and gzip', () => roundTrip(true, 50_000, true));
  it('handles an empty file and exact chunk multiples', async () => { await roundTrip(false, 0, false); await roundTrip(false, 5600, false); });
  it('rejects a corrupted frame', async () => {
    const plan = await createPlan({ bytes: new Uint8Array(100).fill(7), name: 'a', mime: '' }, { chunkSize: 50, gzip: false });
    const t = frameText(plan, 0);
    const bad = t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA');
    expect(parseFrame(bad)).toBe('corrupt');
  });
  it('detects a hash mismatch', async () => {
    const plan = await createPlan({ bytes: new Uint8Array(100).fill(7), name: 'a', mime: '' }, { chunkSize: 50, gzip: false });
    const asm = new Assembler();
    asm.ingest({ kind: 'H', meta: { ...plan.meta, sha256: 'F'.repeat(64) } });
    for (const e of [0, 1]) asm.ingest(parseFrame(frameText(plan, e)) as Frame);
    expect((await asm.finish()).ok).toBe(false);
  });
});
