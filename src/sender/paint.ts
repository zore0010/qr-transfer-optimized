export interface Modules { size: number; modules: Uint8Array }
export type Layout = 'row' | 'stack';
const QUIET = 4;

/** Stack codes vertically in a portrait box, side by side otherwise. */
export function pickLayout(box: HTMLElement | null): Layout {
  return box && box.clientHeight > box.clientWidth * 1.15 ? 'stack' : 'row';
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
  const W = layout === 'row' ? cells.reduce((a, b) => a + b, 0) : Math.max(...cells);
  const H = layout === 'stack' ? cells.reduce((a, b) => a + b, 0) : Math.max(...cells);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const image = ctx.createImageData(W, H);
  image.data.fill(255);
  let ox = 0, oy = 0;
  codes.forEach((qr, k) => {
    for (let y = 0; y < qr.size; y++) {
      const row = (oy + y + QUIET) * W + ox + QUIET;
      for (let x = 0; x < qr.size; x++) {
        if (qr.modules[y * qr.size + x]) {
          const at = (row + x) * 4;
          image.data[at] = image.data[at + 1] = image.data[at + 2] = 0;
        }
      }
    }
    if (layout === 'row') ox += cells[k]; else oy += cells[k];
  });
  ctx.putImageData(image, 0, 0);
  fitCanvas(canvas, W, H);
}
