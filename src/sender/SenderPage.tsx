import { useEffect, useMemo, useRef, useState } from 'react';
import { QUICK_PRESET, THOROUGH_PRESET, calibrationSource, totalSeconds } from '../core/calibration';
import { formatBytes, formatDuration } from '../core/format';
import { encryptFile } from '../core/crypto';
import { makeZip } from '../core/zip';
import { type FrameSource, type SendPlan, type SendPlan2, createPlan, createPlan2, sourceV1, sourceV2, withCodes } from '../core/session';
import type { Ecc } from '../core/types';
import { QrPlayer } from './QrPlayer';
import { maxChunkBytes } from './qr';

const VERSIONS = [40, 35, 30, 25, 20];
type Proto = 'QRT1' | 'QRT2';
type Planned = { proto: 'QRT1'; plan: SendPlan } | { proto: 'QRT2'; plan: SendPlan2 };
interface Picked { bytes: Uint8Array; name: string; mime: string }

const runId = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

export function SenderPage({ debug, passphrase }: { debug: boolean; passphrase: string }) {
  const [mode, setMode] = useState<'file' | 'calibrate'>('file');
  const [file, setFile] = useState<Picked | null>(null);
  const [proto, setProto] = useState<Proto>('QRT1');
  const [version, setVersion] = useState(40);
  const [ecc, setEcc] = useState<Ecc>('L');
  const [fps, setFps] = useState(3);
  const [codes, setCodes] = useState(1);
  const [gzip, setGzip] = useState(true);
  const [count, setCount] = useState(1); // files in the selection (more than one is sent as a single zip)
  const [password, setPassword] = useState('');
  const [committed, setCommitted] = useState(''); // password after a short pause, so key derivation does not run on every keystroke
  const [headerEvery, setHeaderEvery] = useState(20);
  const [preset, setPreset] = useState<'quick' | 'thorough'>('quick');
  const [planned, setPlanned] = useState<Planned | null>(null);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<FrameSource | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const maxBytes = useMemo(() => maxChunkBytes(version, ecc), [version, ecc]);
  const chunkSize = proto === 'QRT2' ? maxBytes - (maxBytes % 4) : maxBytes;

  useEffect(() => {
    const t = setTimeout(() => setCommitted(password), 500);
    return () => clearTimeout(t);
  }, [password]);

  useEffect(() => {
    if (!file) return;
    let stale = false;
    setBusy(true);
    const source = committed ? encryptFile(file, committed) : Promise.resolve(file);
    const job: Promise<Planned> = source.then((f) => proto === 'QRT2'
      ? createPlan2(f, { chunkSize, gzip }).then((plan) => ({ proto: 'QRT2' as const, plan }))
      : createPlan(f, { chunkSize, gzip }).then((plan) => ({ proto: 'QRT1' as const, plan })));
    job.then((p) => { if (!stale) { setPlanned(p); setBusy(false); } }, () => { if (!stale) setBusy(false); });
    return () => { stale = true; };
  }, [file, proto, chunkSize, gzip, committed]);

  const buildSource = (p: Planned, tag?: { v: number; e: string; f: number }): FrameSource =>
    withCodes(p.proto === 'QRT2' ? sourceV2(p.plan, headerEvery, tag) : sourceV1(p.plan, headerEvery, tag), codes);

  const preview = useMemo(() => (planned ? buildSource(planned) : null), [planned, headerEvery, codes]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (list: ArrayLike<File> | null | undefined) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    setPlanned(null);
    if (files.length === 1) {
      setCount(1);
      setFile({ bytes: new Uint8Array(await files[0].arrayBuffer()), name: files[0].name, mime: files[0].type });
      return;
    }
    try {
      const items = await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      setCount(files.length);
      setFile({ bytes: makeZip(items), name: 'qr-transfer-files.zip', mime: 'application/zip' });
    } catch { setFile(null); }
  };

  if (running)
    return <QrPlayer source={running} version={version} ecc={ecc} fps={fps} onFpsChange={setFps} onClose={() => setRunning(null)} debug={debug} passphrase={passphrase} />;

  const steps = preset === 'quick' ? QUICK_PRESET : THOROUGH_PRESET;
  const startCalibration = () =>
    setRunning(calibrationSource(steps, runId(), (v, e) => (maxChunkBytes(v, e) - 16) & ~3));

  const payloadLen = planned ? (planned.proto === 'QRT2' ? planned.plan.meta.payloadLen : planned.plan.payload.length) : 0;
  const meta = planned?.plan.meta;
  const groups = planned?.proto === 'QRT2' ? planned.plan.encoder.gens.length : 1;

  return (
    <section className="panel">
      <nav className="modes" role="tablist" aria-label="Sender mode">
        <button role="tab" aria-selected={mode === 'file'} onClick={() => setMode('file')}>Send a file</button>
        <button role="tab" aria-selected={mode === 'calibrate'} onClick={() => setMode('calibrate')}>Calibrate</button>
      </nav>

      {mode === 'calibrate' ? (
        <>
          <p className="summary">
            Finds the fastest settings for this pair of devices. This screen cycles through QR sizes, speeds and one to four codes per frame; the Receive tab on the other device measures what it can read and recommends a setting. No file is sent.
          </p>
          <div className="settings">
            <label>Test plan
              <select value={preset} onChange={(e) => setPreset(e.target.value as 'quick' | 'thorough')}>
                <option value="quick">Quick: {QUICK_PRESET.length} steps, about {formatDuration(totalSeconds(QUICK_PRESET))}</option>
                <option value="thorough">Thorough: {THOROUGH_PRESET.length} steps, about {formatDuration(totalSeconds(THOROUGH_PRESET))}</option>
              </select>
              <small>Start scanning on the other device first, keep both devices still, and set this screen brightness to maximum.</small>
            </label>
          </div>
          <button className="primary" onClick={startCalibration}>Start calibration</button>
        </>
      ) : (
        <>
          <div
            className={`drop ${drag ? 'over' : ''}`}
            onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files); }}
          >
            <input ref={input} type="file" multiple hidden onChange={(e) => pick(e.target.files)} />
            {file ? <><strong>{count > 1 ? `${count} files, sent as one zip` : file.name}</strong><span>{formatBytes(file.bytes.length)}</span></> : <><strong>Choose files to send</strong><span>Several files are sent as one zip. Or drop them here. Nothing leaves your device.</span></>}
          </div>

          <div className="settings">
            <label>Protocol
              <select value={proto} onChange={(e) => setProto(e.target.value as Proto)}>
                <option value="QRT1">QRT1: fixed chunks, repeated in a loop (proven)</option>
                <option value="QRT2">QRT2: fountain code, recovers from missed frames (new)</option>
              </select>
              <small>{proto === 'QRT2' ? 'Any useful frames work, in any order. The receiver detects the protocol by itself.' : 'The receiver must catch every chunk, so the last missing one can cost a full extra pass.'}</small>
            </label>
            <label>Code size
              <select value={version} onChange={(e) => setVersion(Number(e.target.value))}>
                {VERSIONS.map((v) => <option key={v} value={v}>Version {v} ({17 + 4 * v} × {17 + 4 * v}){v === 40 ? ', densest' : ''}</option>)}
              </select>
            </label>
            <label>Codes per frame
              <select value={codes} onChange={(e) => setCodes(Number(e.target.value))}>
                <option value={1}>1 (standard)</option>
                <option value={2}>2 (experimental: twice the data per frame)</option>
                <option value={3}>3 (experimental)</option>
                <option value={4}>4 (experimental, 2 x 2 grid)</option>
              </select>
              {codes > 1 && <small>Use Version {codes === 2 ? 30 : codes === 3 ? 25 : 20} or smaller so every code stays large enough to read. Run Calibrate to compare.</small>}
            </label>
            <label>Error correction
              <select value={ecc} onChange={(e) => setEcc(e.target.value as Ecc)}>
                <option value="L">Low (most data per code)</option>
                <option value="M">Medium (more forgiving)</option>
              </select>
            </label>
            <label>Frame rate: {fps} fps
              <input type="range" min={1} max={10} step={0.5} value={fps} onChange={(e) => setFps(Number(e.target.value))} />
              <small>Higher rates may exceed the camera's decoding speed. Run Calibrate to find the best one.</small>
            </label>
            <label>Repeat header every {headerEvery} frames
              <input type="range" min={5} max={60} step={5} value={headerEvery} onChange={(e) => setHeaderEvery(Number(e.target.value))} />
            </label>
            <label>Password (optional)
              <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
              <small>Encrypts the file (AES-256) before it becomes QR codes and hides its name. The password is never sent: tell it to the receiver another way.</small>
            </label>
            {password && password.length < 8 && <p className="warn">Use at least 8 characters. Anyone who films the screen can try to guess a short password offline.</p>}
            <label className="check"><input type="checkbox" checked={gzip} onChange={(e) => setGzip(e.target.checked)} /> Try gzip automatically (used only when smaller)</label>
          </div>

          {file && (
            <p className="summary">
              {busy || !planned || !preview || !meta ? 'Preparing…' : <>
                {meta.total} chunks of {proto === 'QRT2' ? '' : 'up to '}{formatBytes(chunkSize)}{groups > 1 ? ` in ${groups} groups` : ''}. {meta.gzip ? 'Gzip reduced the payload. ' : gzip ? 'Gzip was not smaller, so the original is used. ' : ''}<br />
                Payload {formatBytes(payloadLen)}. {proto === 'QRT2' ? 'First pass' : 'One pass'} takes about {formatDuration(preview.passFrames / fps)} at {fps} fps{codes > 1 ? ` with ${codes} codes per frame` : ''}{proto === 'QRT2' ? ', then repair frames follow' : ''}.
              </>}
            </p>
          )}
          {committed && meta && !busy && <p className="summary">Encrypted. The file name is hidden, and the receiver needs the password.</p>}
          {meta && meta.total > 2000 && <p className="warn">This file needs {meta.total} chunks. Consider compressing it first or sending a smaller file.</p>}
          <button className="primary" disabled={!planned || busy || password !== committed} onClick={() => planned && setRunning(buildSource(planned, { v: version, e: ecc, f: fps }))}>Start sending</button>
        </>
      )}
    </section>
  );
}
