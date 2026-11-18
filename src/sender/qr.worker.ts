import QRCode from 'qrcode';
import type { Ecc } from '../core/types';
import { QR_MASK } from './mask';

interface Request { index: number; texts: string[]; version: number; ecc: Ecc }
self.onmessage = (event: MessageEvent<Request>) => {
  const { index, texts, version, ecc } = event.data;
  try {
    const codes = texts.map((text) => {
      const qr = QRCode.create([{ data: text, mode: 'alphanumeric' } as never], { version, errorCorrectionLevel: ecc, maskPattern: QR_MASK });
      const size = qr.modules.size;
      const modules = new Uint8Array(size * size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) modules[y * size + x] = qr.modules.get(y, x) ? 1 : 0;
      return { size, modules: modules.buffer };
    });
    self.postMessage({ index, codes }, codes.map((c) => c.modules));
  } catch (error) {
    self.postMessage({ index, error: error instanceof Error ? error.message : 'QR generation failed' });
  }
};
