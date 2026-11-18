export interface Modules { size: number; modules: Uint8Array }
export type Layout = 'row' | 'stack' | 'grid';
const QUIET = 4;

/** Portrait box: stack 1-2 codes, 2 columns for 3-4. Landscape: side by side, 2x2 for 4. */
export function pickLayout(box: Pick<HTMLElement, 'clientHeight' | 'clientWidth'> | null, n = 1): Layout {
  const portrait = !!box && box.clientHeight > box.clientWidth * 1.15;
  if (n >= 3 && portrait) return 'grid';
  if (n >= 4) return 'grid';
  return portrait ? 'stack' : 'row';
}

/** Top-left cell offset of each code, and the total size in cells. */
export function arrange(cells: number[], layout: Layout): { at: { x: number; y: number }[]; W: number; H: number } {
  const m = Math.max(...cells);
  if (layout === 'grid') {
    const cols = Math.min(2, cells.length);
    return { at: cells.map((_, k) => ({ x: (k % 2) * m, y: Math.floor(k / 2) * m })), W: cols * m, H: Math.ceil(cells.length / 2) * m };
  }
  let o = 0;
  const at = cells.map((c) => { const p = layout === 'row' ? { x: o, y: 0 } : { x: 0, y: o }; o += c; return p; });
  return { at, W: layout === 'row' ? o : m, H: layout === 'stack' ? o : m };
}

/** Size the canvas to a whole number of device pixels per module so modules stay evenly sized. */
export function fitCanvas(canvas: HTMLCanvasElement, cellsW: number, cellsH: number) {
  const box = canvas.parentElement;
  if (!box) return;
  const dpr = window.devicePixelRatio || 1;
  const availW = Math.max(1, box.clientWidth - 16), availH = Math.max(1, box.clientHeight - 16);
  const perModule = Math.max(1, Math.floor(Math.min((availW * dpr) / cellsW, (availH * dpr) / cellsH)));
  canvas.style.width = `${(perModule * cellsW) / dpr}px`;
  canvas.style.height = `${(perModule * cellsH) / dpr}px`;
}

/** One canvas pixel per module (each code with its own 4-module quiet zone); CSS scales it pixelated. */
export function paintCodes(canvas: HTMLCanvasElement, codes: Modules[], layout: Layout) {
  const cells = codes.map((c) => c.size + QUIET * 2);
  const { at, W, H } = arrange(cells, layout);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(W, H);
  image.data.fill(255);
  codes.forEach((qr, k) => {
    const { x: ox, y: oy } = at[k];
    for (let y = 0; y < qr.size; y++) {
      const row = (oy + y + QUIET) * W + ox + QUIET;
      for (let x = 0; x < qr.size; x++) {
        if (qr.modules[y * qr.size + x]) {
          const at = (row + x) * 4;
          image.data[at] = image.data[at + 1] = image.data[at + 2] = 0;
        }
      }
    }
  });
  ctx.putImageData(image, 0, 0);
  fitCanvas(canvas, W, H);
}
