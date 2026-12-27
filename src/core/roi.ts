/** Region-of-interest tracking: after a code is found, only the area around it is captured and decoded. */
export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface Roi { x: number; y: number; w: number; h: number }

export function roiFromBoxes(boxes: Box[], W: number, H: number, margin = 0.3): Roi {
  const x0 = Math.min(...boxes.map((b) => b.x0)), y0 = Math.min(...boxes.map((b) => b.y0));
  const x1 = Math.max(...boxes.map((b) => b.x1)), y1 = Math.max(...boxes.map((b) => b.y1));
  const pad = Math.max(32, margin * Math.max(x1 - x0, y1 - y0));
  const rx0 = Math.max(0, Math.floor(x0 - pad)), ry0 = Math.max(0, Math.floor(y0 - pad));
  const rx1 = Math.min(W, Math.ceil(x1 + pad)), ry1 = Math.min(H, Math.ceil(y1 + pad));
  return { x: rx0, y: ry0, w: Math.max(1, rx1 - rx0), h: Math.max(1, ry1 - ry0) };
}

/** Corner points of a decoded symbol -> bounding box. */
export function boxOfCorners(p: { x: number; y: number }[]): Box {
  return { x0: Math.min(...p.map((c) => c.x)), y0: Math.min(...p.map((c) => c.y)), x1: Math.max(...p.map((c) => c.x)), y1: Math.max(...p.map((c) => c.y)) };
}

export class RoiTracker {
  roi: Roi | null = null;
  private misses = 0;
  private since = 0;
  private counts: number[] = [];
  constructor(private maxMisses = 3, private probeEvery = 20, private margin = 0.3) {}

  /** Region to capture next, or null for the full frame (also every probeEvery frames, to notice movement). */
  next(): Roi | null {
    if (!this.roi) return null;
    if (++this.since >= this.probeEvery) { this.since = 0; return null; }
    return this.roi;
  }

  /**
   * How many symbols to ask the decoder for. Asking for more than are on screen makes it keep searching,
   * so a cropped frame asks only for the most seen recently; a full frame always searches for up to max.
   */
  symbolLimit(used: Roi | null, max: number): number {
    const seen = Math.max(0, ...this.counts);
    return used && seen ? Math.min(seen, max) : max;
  }

  /** boxes are in full-frame coordinates; empty = nothing decoded. */
  report(boxes: Box[], used: Roi | null, W: number, H: number) {
    if (boxes.length) { this.counts.push(boxes.length); if (this.counts.length > 40) this.counts.shift(); }
    if (boxes.length) { this.roi = roiFromBoxes(boxes, W, H, this.margin); this.misses = 0; return; }
    if (used && ++this.misses >= this.maxMisses) { this.roi = null; this.misses = 0; this.counts = []; }
  }

  reset() { this.roi = null; this.misses = 0; this.since = 0; this.counts = []; }
}
