/**
 * QRT2 fountain code: random linear coding over GF(2), organised in "generations".
 * Full specification and test vectors: docs/QRT2.md
 */
export interface GenInfo { start: number; n: number } // first source chunk, chunk count

/** Split k source chunks into generations of at most genSize chunks. */
export function planGenerations(k: number, genSize: number): GenInfo[] {
  const gens: GenInfo[] = [];
  for (let s = 0; s < k; s += genSize) gens.push({ start: s, n: Math.min(genSize, k - s) });
  return gens;
}

/** mulberry32: returns a function producing uint32 values. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

export function stateSeed(id: string, gen: number, seed: number): number {
  return (parseInt(id, 16) ^ Math.imul(gen + 1, 0x9e3779b1) ^ Math.imul(seed + 1, 0x85ebca6b)) >>> 0;
}

/** Coefficient bit-mask (LSB-first, one bit per source chunk of the generation). */
export function maskFor(id: string, gen: number, seed: number, n: number): Uint32Array {
  const words = (n + 31) >>> 5;
  const m = new Uint32Array(words);
  if (seed < n) { m[seed >>> 5] = (1 << (seed & 31)) >>> 0; return m; } // systematic symbol
  const next = mulberry32(stateSeed(id, gen, seed));
  for (let w = 0; w < words; w++) m[w] = next();
  if (n & 31) m[words - 1] &= (2 ** (n & 31)) - 1;
  if (!m.some((x) => x !== 0)) { const b = seed % n; m[b >>> 5] |= (1 << (b & 31)) >>> 0; }
  return m;
}

const xorInto = (dst: Uint32Array, src: Uint32Array) => { for (let i = 0; i < dst.length; i++) dst[i] ^= src[i]; };

function lowestBit(m: Uint32Array): number {
  for (let w = 0; w < m.length; w++) {
    const x = m[w];
    if (x !== 0) return w * 32 + (31 - Math.clz32(x & -x));
  }
  return -1;
}

export class FountainEncoder {
  readonly gens: GenInfo[];
  readonly k: number;
  private readonly words: number;
  private readonly u32: Uint32Array;

  constructor(payload: Uint8Array, readonly chunkSize: number, genSize: number, readonly id: string) {
    if (chunkSize % 4 !== 0) throw new Error('chunkSize must be a multiple of 4');
    this.k = Math.max(1, Math.ceil(payload.length / chunkSize));
    this.gens = planGenerations(this.k, genSize);
    this.words = chunkSize / 4;
    const padded = new Uint8Array(this.k * chunkSize); // last chunk is zero-padded
    padded.set(payload);
    this.u32 = new Uint32Array(padded.buffer);
  }

  /** The chunkSize bytes of symbol (gen, seed). */
  symbol(gen: number, seed: number): Uint8Array {
    const g = this.gens[gen];
    const out = new Uint32Array(this.words);
    const mask = maskFor(this.id, gen, seed, g.n);
    for (let i = 0; i < g.n; i++) {
      if (!((mask[i >>> 5] >>> (i & 31)) & 1)) continue;
      const base = (g.start + i) * this.words;
      for (let j = 0; j < this.words; j++) out[j] ^= this.u32[base + j];
    }
    return new Uint8Array(out.buffer);
  }
}

/** Incremental Gaussian elimination for one generation. */
export class GenDecoder {
  private readonly pivots: ({ mask: Uint32Array; data: Uint32Array } | undefined)[];
  rank = 0;
  constructor(readonly n: number) { this.pivots = new Array(n); }

  get complete(): boolean { return this.rank === this.n; }

  /** True if the symbol was linearly independent (useful). Inputs are copied. */
  add(maskIn: Uint32Array, dataIn: Uint32Array): boolean {
    const mask = maskIn.slice();
    const data = dataIn.slice();
    for (;;) {
      const c = lowestBit(mask);
      if (c < 0) return false;
      const p = this.pivots[c];
      if (!p) { this.pivots[c] = { mask, data }; this.rank++; return true; }
      xorInto(mask, p.mask);
      xorInto(data, p.data);
    }
  }

  /** Back-substitute; returns the n source chunks (as words). Requires complete. */
  solve(): Uint32Array[] {
    if (!this.complete) throw new Error('Generation is not full rank');
    for (let c = this.n - 1; c >= 0; c--) {
      const row = this.pivots[c]!;
      for (let j = c + 1; j < this.n; j++)
        if ((row.mask[j >>> 5] >>> (j & 31)) & 1) xorInto(row.data, this.pivots[j]!.data);
    }
    return this.pivots.map((p) => p!.data);
  }
}
