import { describe, expect, it } from 'vitest';
import { parseAny } from './frames';
import { isSaveable, newAssembler } from './resume';
import { type FrameSource, createPlan, createPlan2, sourceV1, sourceV2 } from './session';
import type { TransferAssembler } from './assembler';

const file = () => ({ bytes: Uint8Array.from({ length: 6000 }, (_, i) => (i * 7919 + (i >> 3)) & 255), name: 'r.bin', mime: 'application/octet-stream' });

/** Feed frames [from, to) of a source; returns the assembler and the texts a receiver would save. */
function feed(src: FrameSource, from: number, to: number, a: TransferAssembler | null, saved: string[]) {
  for (let i = from; i < to && !(a && a.complete); i++) {
    const text = src.text(i), f = parseAny(text);
    if (!f || f === 'corrupt' || f.kind === 'T') continue;
    a ??= newAssembler(f);
    if (isSaveable(a.ingest(f))) saved.push(text);
  }
  return a;
}

async function interrupted(src: FrameSource) {
  const half = Math.floor(src.passFrames * 0.4);
  const saved: string[] = [];
  const before = feed(src, 0, half, null, saved)!;
  expect(before.complete).toBe(false);
  // The tab is unloaded: only the saved frame texts survive. Replay them into a fresh assembler.
  const after = feed({ ...src, text: (i) => saved[i], length: saved.length }, 0, saved.length, null, [])!;
  expect(after.received).toBe(before.received);
  expect(after.id).toBe(before.id);
  // Keep scanning the loop from the start; the resumed assembler finishes with the rest.
  feed(src, 0, src.length * 3, after, []);
  expect(after.complete).toBe(true);
  return after.finish();
}

describe('resume after interruption', () => {
  it('QRT1: replaying saved frames restores progress and the transfer completes', async () => {
    const f = file();
    const r = await interrupted(sourceV1(await createPlan(f, { chunkSize: 200, gzip: false }), 20));
    expect(r.ok).toBe(true);
    if (r.ok) expect(new Uint8Array(await r.blob.arrayBuffer())).toEqual(f.bytes);
  });

  it('QRT2: replaying saved coded frames restores progress and the transfer completes', async () => {
    const f = file();
    const r = await interrupted(sourceV2(await createPlan2(f, { chunkSize: 200, gzip: false }), 20));
    expect(r.ok).toBe(true);
    if (r.ok) expect(new Uint8Array(await r.blob.arrayBuffer())).toEqual(f.bytes);
  });

  it('does not save duplicates', () => {
    expect(isSaveable('duplicate')).toBe(false);
    expect(isSaveable('foreign')).toBe(false);
    expect(['new', 'header', 'pending'].every((o) => isSaveable(o as never))).toBe(true);
  });
});
