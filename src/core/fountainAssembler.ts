import { type Ingest, type Result, type TransferAssembler } from './assembler';
import { type GenInfo, GenDecoder, maskFor, planGenerations } from './fountain';
import type { AnyFrame } from './frames';
import type { Frame2, Meta2 } from './protocol2';
import { verifyPayload } from './verify';

type Coded = Extract<Frame2, { kind: 'C' }>;
const MAX_PENDING = 512; // coded frames kept while waiting for the header

/** QRT2: collects linearly independent symbols per generation, then solves. */
export class FountainAssembler implements TransferAssembler {
  readonly proto = 'QRT2' as const;
  id: string | null = null;
  meta: Meta2 | null = null;
  private gens: GenInfo[] = [];
  private dec: GenDecoder[] = [];
  private pending: Coded[] = [];

  get total(): number { return this.meta?.total ?? 0; }
  get received(): number { return this.dec.reduce((n, d) => n + d.rank, 0); }
  get complete(): boolean { return this.meta !== null && this.dec.every((d) => d.complete); }

  ingest(f: AnyFrame): Ingest {
    if (f.kind !== 'H2' && f.kind !== 'C') return 'foreign'; // QRT1 or calibration frames
    if (this.id === null) this.id = f.kind === 'H2' ? f.meta.id : f.id;
    if (f.kind === 'H2') {
      if (f.meta.id !== this.id) return 'foreign';
      if (this.meta) return 'duplicate';
      this.meta = f.meta;
      this.gens = planGenerations(f.meta.total, f.meta.genSize);
      this.dec = this.gens.map((g) => new GenDecoder(g.n));
      const queued = this.pending;
      this.pending = [];
      for (const c of queued) this.add(c);
      return 'header';
    }
    if (f.id !== this.id) return 'foreign';
    if (!this.meta) {
      if (this.pending.length >= MAX_PENDING) this.pending.shift();
      this.pending.push(f);
      return 'pending';
    }
    return this.add(f);
  }

  private add(f: Coded): Ingest {
    const meta = this.meta!;
    const g = this.gens[f.gen];
    if (!g || f.data.length !== meta.chunkSize) return 'foreign';
    const d = this.dec[f.gen];
    if (d.complete) return 'duplicate';
    const words = new Uint32Array(meta.chunkSize / 4);
    new Uint8Array(words.buffer).set(f.data);
    return d.add(maskFor(meta.id, f.gen, f.seed, g.n), words) ? 'new' : 'duplicate';
  }

  /** One cell per source chunk; filled cells = rank so far (progress, not positions). */
  bitmap(): Uint8Array {
    const out = new Uint8Array(this.total);
    this.gens.forEach((g, i) => out.fill(1, g.start, g.start + this.dec[i].rank));
    return out;
  }

  hint(): string {
    return this.meta ? `Needs about ${this.total - this.received} more useful frames.` : 'Waiting for the header frame.';
  }

  async finish(): Promise<Result> {
    const meta = this.meta;
    if (!meta || !this.complete) return { ok: false, reason: 'Transfer is not complete yet.' };
    const joined = new Uint8Array(meta.total * meta.chunkSize);
    let o = 0;
    for (const d of this.dec) {
      for (const w of d.solve()) { joined.set(new Uint8Array(w.buffer), o); o += meta.chunkSize; }
    }
    return verifyPayload(meta, joined.subarray(0, meta.payloadLen));
  }
}
