import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import App from './App';
import { QUICK_PRESET, calibrationSource } from './core/calibration';
import { createPlan, sourceV1 } from './core/session';
import { ReceiverPage } from './receiver/ReceiverPage';
import { QrPlayer } from './sender/QrPlayer';
import { SenderPage } from './sender/SenderPage';

it('renders both pages, with and without debug, without throwing', () => {
  expect(renderToString(<App />)).toContain('QR Transfer');
  const send = renderToString(<SenderPage debug={false} passphrase="" />);
  expect(send).toContain('QRT2');
  expect(send).toContain('Calibrate');
  expect(send).toContain('max="10"');
  const recv = renderToString(<ReceiverPage debug={false} passphrase="" />);
  expect(recv).toContain('Replay a video');
  expect(renderToString(<ReceiverPage debug passphrase="x" />)).toContain('Receiver debug');
});

it('renders the player for a file stream (with chunk search) and for calibration', async () => {
  const plan = await createPlan({ bytes: new Uint8Array(5000).fill(3), name: 'a.bin', mime: '' }, { chunkSize: 1000, gzip: false });
  const fileHtml = renderToString(<QrPlayer source={sourceV1(plan, 5)} version={40} ecc="L" fps={3} onFpsChange={() => {}} onClose={() => {}} debug passphrase="" />);
  expect(fileHtml).toContain('Find a chunk');
  expect(fileHtml).toContain('Copy session summary');
  const cal = renderToString(<QrPlayer source={calibrationSource(QUICK_PRESET, 'ABCDEF12', () => 1000)} version={40} ecc="L" fps={3} onFpsChange={() => {}} onClose={() => {}} debug={false} passphrase="" />);
  expect(cal).toContain('Step 1/10');
  expect(cal).not.toContain('Find a chunk');
});
