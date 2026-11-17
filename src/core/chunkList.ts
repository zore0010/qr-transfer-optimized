/** Parse "4, 9-12" (1-based, as shown on screen) into sorted unique 0-based chunk indices. */
export function parseChunkList(text: string, total: number): { chunks: number[]; errors: string[] } {
  const set = new Set<number>();
  const errors: string[] = [];
  for (const raw of text.split(/[,\s;]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-\u2013]\s*(\d+))?$/.exec(raw);
    if (!m) { errors.push(`"${raw}" is not a number or range`); continue; }
    const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a || b > total) { errors.push(`"${raw}" is outside 1-${total}`); continue; }
    for (let i = a; i <= b; i++) set.add(i - 1);
  }
  return { chunks: [...set].sort((x, y) => x - y), errors };
}

/** Inverse: 0-based indices -> "4, 9-12" (1-based). */
export function formatChunkList(chunks: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    let j = i;
    while (j + 1 < chunks.length && chunks[j + 1] === chunks[j] + 1) j++;
    out.push(i === j ? `${chunks[i] + 1}` : `${chunks[i] + 1}-${chunks[j] + 1}`);
    i = j;
  }
  return out.join(', ');
}
