import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

// Serve the WASM from our own origin so scanning works with no network after load.
prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
  fireImmediately: true,
});

interface Request { id: number; width: number; height: number; buffer: ArrayBuffer; maxSymbols: number; tryHarder: boolean }

self.onmessage = async (e: MessageEvent<Request>) => {
  const { id, width, height, buffer, maxSymbols, tryHarder } = e.data;
  const t0 = performance.now();
  try {
    const image = new ImageData(new Uint8ClampedArray(buffer), width, height);
    const results = await readBarcodes(image, { formats: ['QRCode'], tryHarder, tryRotate: false, tryInvert: false, maxNumberOfSymbols: maxSymbols });
    const found = results.filter((r) => r.isValid).map((r) => ({
      text: r.text,
      corners: [r.position.topLeft, r.position.topRight, r.position.bottomRight, r.position.bottomLeft].map((p) => ({ x: p.x, y: p.y })),
    }));
    (self as unknown as Worker).postMessage({ id, ms: performance.now() - t0, found });
  } catch {
    (self as unknown as Worker).postMessage({ id, ms: performance.now() - t0, found: [] });
  }
};
