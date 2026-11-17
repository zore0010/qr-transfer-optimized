import type { AnyFrame } from './frames';
import type { Meta } from './protocol';
import { type Result, verifyPayload } from './verify';

export type { Result };
export type Ingest = 'new' | 'duplicate' | 'foreign' | 'header' | 'pending';

/** What the receiver UI needs from either protocol's assembler. */
export interface TransferAssembler {
  readonly proto: 'QRT1' | 'QRT2';
  readonly id: string | null;
  /** Number of cells in the progress grid (source chunks). */
  readonly total: number;
  /** Useful (new / linearly independent) frames so far. */
  readonly received: number;
  readonly meta: Meta | null;
  readonly complete: boolean;
  ingest(f: AnyFrame): Ingest;
  bitmap(): Uint8Array;
  hint(): string;
  finish(): Promise<Result>;
}

/** QRT1: fixed chunks, locks onto the first session id it sees. */
export class Assembler implements TransferAssembler {
  readonly proto = 'QRT1' as const;
  id: string | null = null;
  total = 0;
  meta: Meta | null = null;
  received = 0;
  private chunks: (Uint8Array | undefined)[] = [];

  private lock(id: string, total: number) {
    this.id = id;
    this.total = total;
    this.chunks = new Array(total);
  }

  ingest(f: AnyFrame): Ingest {
    if (f.kind !== 'H' && f.kind !== 'D') return 'foreign';
    if (this.id === null) this.lock(f.kind === 'H' ? f.meta.id : f.id, f.kind === 'H' ? f.meta.total : f.total);
    if (f.kind === 'H') {
      if (f.meta.id !== this.id) return 'foreign';
      const first = !this.meta;
      this.meta = f.meta;
      return first ? 'header' : 'duplicate';
    }
    if (f.id !== this.id || f.total !== this.total) return 'foreign';
    if (this.chunks[f.idx]) return 'duplicate';
    this.chunks[f.idx] = f.data;
    this.received++;
    return 'new';
  }

  get complete(): boolean {
    return this.meta !== null && this.total > 0 && this.received === this.total;
  }

  /** 1 = received, 0 = missing. */
  bitmap(): Uint8Array {
    return Uint8Array.from({ length: this.total }, (_, i) => (this.chunks[i] ? 1 : 0));
  }

  hint(): string { return `Missing: ${this.missingRanges()}`; }

  /** Every missing chunk as 0-based indices (empty before the first frame). */
  missingChunks(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.total; i++) if (!this.chunks[i]) out.push(i);
    return out;
  }

  missingRanges(limit = 12): string {
    const parts: string[] = [];
    for (let i = 0; i < this.total && parts.length < limit; i++) {
      if (this.chunks[i]) continue;
      let j = i;
      while (j + 1 < this.total && !this.chunks[j + 1]) j++;
      parts.push(i === j ? `${i + 1}` : `${i + 1}\u2013${j + 1}`);
      i = j;
    }
    return parts.join(', ');
  }

  async finish(): Promise<Result> {
    const meta = this.meta;
    if (!meta || !this.complete) return { ok: false, reason: 'Transfer is not complete yet.' };
    const joined = new Uint8Array(this.chunks.reduce((n, c) => n + c!.length, 0));
    let o = 0;
    for (const c of this.chunks) { joined.set(c!, o); o += c!.length; }
    return verifyPayload(meta, joined);
  }
}
