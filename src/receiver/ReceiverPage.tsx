import { useCallback, useEffect, useRef, useState } from 'react';
import { ENVELOPE_MIME } from '../core/crypto';
import { DecryptPanel } from './DecryptPanel';
import { Assembler, type Result, type TransferAssembler } from '../core/assembler';
import { isSaveable, newAssembler } from '../core/resume';
import { ProgressSaver, type SavedProgress, clearSaved, loadSaved } from './savedProgress';
import { CalibTracker, recommend } from '../core/calibration';
import { formatChunkList } from '../core/chunkList';
import { formatBytes } from '../core/format';
import { type AnyFrame, parseAny } from '../core/frames';
import { environment, fileSection, percentile, timelineBins } from '../core/summary';
import { CalibrationPanel } from './CalibrationPanel';
import { ProgressGrid } from './ProgressGrid';
import { useScanner } from './useScanner';

interface Counters { valid: number; useful: number; duplicate: number; pending: number; corrupt: number; foreign: number; calib: number; t0: number; t1: number; usefulAt: number[] }
const fresh = (): Counters => ({ valid: 0, useful: 0, duplicate: 0, pending: 0, corrupt: 0, foreign: 0, calib: 0, t0: 0, t1: 0, usefulAt: [] });

interface Report {
  protocol: string; verified: boolean; source: 'camera' | 'video'; durationS: number;
  framesValid: number; usefulFrames: number; duplicateFrames: number; corruptReads: number;
  fileBytes: number; chunkSize: number; sourceChunks: number; goodputBytesPerSec: number;
  sender?: { qrVersion: number; ecc: string; fps: number };
}

const describe = (f: AnyFrame): string =>
  f.kind === 'D' ? `chunk ${f.idx + 1}` : f.kind === 'C' ? `group ${f.gen + 1} #${f.seed}` : f.kind === 'T' ? 'calibration' : 'header';

export function ReceiverPage({ debug, passphrase }: { debug: boolean; passphrase: string }) {
  const asm = useRef<TransferAssembler | null>(null);
  const counters = useRef<Counters>(fresh());
  const finishing = useRef(false);
  const raf = useRef<number | null>(null);
  const mode = useRef<'camera' | 'video'>('camera');
  const calib = useRef(new CalibTracker());
  const log = useRef<string[]>([]);
  const saver = useRef(new ProgressSaver());
  const replaying = useRef(false);
  const [saved, setSaved] = useState<SavedProgress | null>(null);
  const [, setTick] = useState(0);
  const [foreign, setForeign] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [url, setUrl] = useState('');
  const [rate, setRate] = useState(1);
  const [copied, setCopied] = useState('');
  const [calibActive, setCalibActive] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const render = () => {
    // Batch bursts of decoded frames into one UI update per animation frame.
    if (raf.current === null) raf.current = requestAnimationFrame(() => { raf.current = null; setTick((t) => t + 1); });
  };
  const note = (c: Counters, text: string) => {
    const t = c.t0 ? ((performance.now() - c.t0) / 1000).toFixed(1) : '0.0';
    log.current.push(`${t}s ${text}`);
    if (log.current.length > 60) log.current.shift();
  };

  const onText = useCallback((text: string) => {
    const c = counters.current;
    const frame = parseAny(text);
    if (frame === null) return;
    if (frame === 'corrupt') { c.corrupt++; note(c, 'bad read (CRC or format)'); render(); return; }
    if (frame.kind === 'T') {
      calib.current.ingest(frame, performance.now());
      c.calib++;
      setCalibActive(true);
      render();
      return;
    }
    if (!asm.current) asm.current = newAssembler(frame);
    const a = asm.current;
    const outcome = a.ingest(frame);
    if (outcome === 'foreign') { c.foreign++; setForeign(true); note(c, `foreign ${describe(frame)}`); return; }
    if (!c.t0) c.t0 = performance.now();
    if (!replaying.current && a.id && isSaveable(outcome)) saver.current.push(a.id, text);
    c.valid++;
    if (outcome === 'new') { c.useful++; if (c.usefulAt.length < 5000) c.usefulAt.push(performance.now()); }
    else if (outcome === 'duplicate') c.duplicate++;
    else if (outcome === 'pending') c.pending++;
    note(c, `${outcome} ${describe(frame)}`);
    render();
    if (a.complete && !finishing.current) {
      finishing.current = true;
      c.t1 = performance.now();
      a.finish().then((r) => {
        saver.current.discard(); void clearSaved();
        setResult(r);
        if (r.ok) setUrl(URL.createObjectURL(r.blob));
        const m = a.meta!;
        const durationS = Math.max(0.001, (c.t1 - c.t0) / 1000);
        setReport({
          protocol: a.proto, verified: r.ok, source: mode.current, durationS: Number(durationS.toFixed(2)),
          framesValid: c.valid, usefulFrames: c.useful, duplicateFrames: c.duplicate, corruptReads: c.corrupt,
          fileBytes: m.size, chunkSize: m.chunkSize, sourceChunks: m.total,
          goodputBytesPerSec: Math.round(m.size / durationS),
          sender: m.tag ? { qrVersion: m.tag.v, ecc: m.tag.e, fps: m.tag.f } : undefined,
        });
        if (navigator.vibrate) navigator.vibrate(r.ok ? 120 : [80, 60, 80]);
        stop();
      });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const { video, state, error, scanRate, start, stop, options, setOptions, getStats } = useScanner(onText);

  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
    if (raf.current !== null) cancelAnimationFrame(raf.current);
  }, [url]);

  // Keep the live views fresh while something is running (calibration also needs a clock to detect the end).
  useEffect(() => {
    if (!(debug || calibActive) || state !== 'running') return;
    const t = setInterval(() => setTick((n) => n + 1), 700);
    return () => clearInterval(t);
  }, [debug, calibActive, state]);
  useEffect(() => {
    if (!calibActive || state === 'running') return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [calibActive, state]);

  // Offer to resume a transfer that was interrupted (tab unloaded, app closed).
  useEffect(() => {
    void loadSaved().then(setSaved);
    const s = saver.current;
    const hide = () => { if (document.visibilityState === 'hidden') s.flush(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', () => s.flush());
    return () => { document.removeEventListener('visibilitychange', hide); s.flush(); };
  }, []);

  const resume = () => {
    if (!saved) return;
    replaying.current = true;
    for (const t of saved.frames) onText(t);
    replaying.current = false;
    saver.current.adopt(saved.id, saved.nextSeq);
    setSaved(null);
    render();
  };
  const discardSaved = () => { void clearSaved(); setSaved(null); };

  const reset = () => {
    saver.current.discard(); void clearSaved(); setSaved(null);
    asm.current = null;
    counters.current = fresh();
    calib.current = new CalibTracker();
    log.current = [];
    finishing.current = false;
    if (raf.current !== null) { cancelAnimationFrame(raf.current); raf.current = null; }
    setResult(null); setReport(null); setUrl(''); setForeign(false); setCopied(''); setCalibActive(false); setTick((t) => t + 1);
  };

  const begin = (file?: File) => { mode.current = file ? 'video' : 'camera'; start(file, rate); };
  const flash = (what: string) => { setCopied(what); setTimeout(() => setCopied((c) => (c === what ? '' : c)), 2500); };
  const copy = async (what: string, text: string) => {
    try { await navigator.clipboard.writeText(text); flash(what); } catch { /* clipboard blocked */ }
  };

  const a = asm.current;
  const total = a?.total ?? 0;
  const received = a?.received ?? 0;
  const pct = total ? Math.floor((received / total) * 100) : 0;
  const c = counters.current;
  const now = performance.now();
  const calibResults = calib.current.active ? calib.current.results(now) : [];

  /** One session, privacy-safe: no content, no hashes, file name masked (or encrypted with the passphrase). */
  const buildSummary = async () => {
    const stats = getStats();
    const decode = {
      videoWidth: stats.videoW, videoHeight: stats.videoH, workers: stats.workers, roi: options.roi, maxSymbols: options.maxSymbols, tryHarder: options.tryHarder,
      framesCaptured: stats.captured, framesProcessed: stats.processed, framesDropped: stats.dropped, framesWithCode: stats.hits,
      roiShare: stats.captured ? Number((stats.roiFrames / stats.captured).toFixed(2)) : 0,
      decodeMsAvg: Math.round(stats.avgMs), decodeMsP90: Math.round(stats.p90Ms), readsPerSec: Number(scanRate.toFixed(1)),
    };
    const base = { format: 'qr-transfer-summary/1', role: 'receiver', source: mode.current, env: environment(), decode };
    if (calibResults.length) {
      const { peak, steady } = recommend(calib.current.results(now, true));
      const slim = (r: (typeof calibResults)[number] | undefined) => r && { qrVersion: r.v, ecc: r.e, codes: r.codes, fps: r.fps, readPercent: Math.round(r.p * 100), bytesPerSec: Math.round(r.bytesPerSec) };
      return { ...base, mode: 'calibration', steps: calib.current.results(now, true).map(slim), recommended: slim(steady), peak: slim(peak) };
    }
    const m = a?.meta;
    const ok = result ? result.ok : null;
    const durationS = c.t0 ? ((c.t1 || now) - c.t0) / 1000 : 0;
    return {
      ...base, mode: 'transfer', protocol: a?.proto ?? null,
      status: ok === null ? 'incomplete' : ok ? 'verified' : 'failed',
      ...(m ? { file: await fileSection(m, passphrase) } : {}),
      settings: m ? { sender: m.tag ?? null, chunks: m.total, chunkSize: m.chunkSize } : null,
      timing: { durationS: Number(durationS.toFixed(2)), throughputBytesPerSec: m && durationS > 0 ? Math.round(m.size / durationS) : null },
      frames: { valid: c.valid, useful: c.useful, duplicate: c.duplicate, pending: c.pending, corrupt: c.corrupt, foreign: c.foreign },
      usefulFramesPerSecond: timelineBins(c.usefulAt, c.t0),
      progress: { received, total },
      ...(a instanceof Assembler && a.total && !a.complete ? { missingChunks: formatChunkList(a.missingChunks()) } : {}),
    };
  };

  const stats = debug ? getStats() : null;

  return (
    <section className="panel">
      {saved && !asm.current && (
        <div className="done">
          <p>Saved progress from an earlier scan: {saved.frames.length} frames, {new Date(saved.updated).toLocaleTimeString()}. It is kept only on this device and expires after a day.</p>
          <div className="row"><button className="primary" onClick={resume}>Resume</button><button onClick={discardSaved}>Discard</button></div>
        </div>
      )}
      <div className="camera">
        <video ref={video} playsInline muted />
        {state !== 'running' && <div className="camera-off">{state === 'starting' ? 'Starting…' : 'Camera is off'}</div>}
      </div>
      <div className="row">
        {state === 'running'
          ? <button onClick={stop}>Stop</button>
          : <button className="primary" onClick={() => begin()} disabled={state === 'starting' || !!result?.ok}>Start scanning</button>}
        <button className="quiet" onClick={reset}>Reset</button>
      </div>
      <div className="row replay">
        <button className="quiet" disabled={state === 'running' || state === 'starting'} onClick={() => fileInput.current?.click()}>Replay a video</button>
        <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Replay speed">
          <option value={1}>1× speed</option><option value={0.5}>0.5×</option><option value={0.25}>0.25×</option>
        </select>
        <input ref={fileInput} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) begin(f); }} />
      </div>
      {state === 'error' && <p className="warn">{error} Camera access needs HTTPS and your permission.</p>}
      {foreign && <p className="warn">Codes from a different transfer are being shown. Reset to switch to it.</p>}

      {calibResults.length > 0 && (
        <CalibrationPanel results={calibResults} copied={copied === 'calib'} onCopy={async () => copy('calib', JSON.stringify(await buildSummary(), null, 2))} />
      )}

      {!calibResults.length && (
        <>
          <div className="stats">
            <div><strong>{received}/{total || '–'}</strong><span>{a?.proto === 'QRT2' ? 'useful' : 'chunks'}</span></div>
            <div><strong>{pct}%</strong><span>received</span></div>
            <div><strong>{scanRate.toFixed(1)}</strong><span>reads/sec</span></div>
            <div><strong>{c.corrupt}</strong><span>bad reads</span></div>
          </div>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>

          {a?.meta
            ? <p className="summary">{a.meta.name} · {formatBytes(a.meta.size)} · {a.proto}</p>
            : a && <p className="summary">Waiting for the header frame. It repeats, so keep scanning.</p>}

          <ProgressGrid bitmap={a ? a.bitmap() : new Uint8Array(0)} total={total} version={c.valid} />
          {a && !result && received > 0 && received < total && <p className="missing">{a.hint()}</p>}
          {a instanceof Assembler && !result && received > 0 && received < total && (
            <button className="quiet" onClick={() => copy('missing', formatChunkList(a.missingChunks()))}>{copied === 'missing' ? 'Copied' : 'Copy missing list for the sender'}</button>
          )}
          {a?.proto === 'QRT2' && !result && received > 0 && received < total && <p className="missing">Tip: on the sender, "Find a chunk" then "Skip to repair frames" keeps useful frames coming.</p>}
        </>
      )}

      {result?.ok && (
        <div className="done">
          <p>Verified. The SHA-256 matches the original file.</p>
          {result.blob.type === ENVELOPE_MIME
            ? <DecryptPanel blob={result.blob} />
            : <a className="primary button" href={url} download={result.name}>Download {result.name}</a>}
        </div>
      )}
      {result && !result.ok && <p className="warn">{result.reason}</p>}

      {report && (
        <div className="report">
          <dl>
            <dt>Protocol</dt><dd>{report.protocol}</dd>
            <dt>Time to complete</dt><dd>{report.durationS}s</dd>
            <dt>Throughput</dt><dd>{formatBytes(report.goodputBytesPerSec)}/s</dd>
            <dt>Valid frames read</dt><dd>{report.framesValid}</dd>
            <dt>Useful / duplicate</dt><dd>{report.usefulFrames} / {report.duplicateFrames}</dd>
            <dt>Bad reads</dt><dd>{report.corruptReads}</dd>
            {report.sender && <><dt>Sender</dt><dd>V{report.sender.qrVersion} {report.sender.ecc} · {report.sender.fps} fps</dd></>}
          </dl>
        </div>
      )}

      {debug && stats && (
        <div className="debug">
          <strong>Receiver debug</strong>
          <dl>
            <dt>Video</dt><dd>{stats.videoW ? `${stats.videoW}×${stats.videoH}` : '-'}</dd>
            <dt>Workers / mode</dt><dd>{stats.workers || options.workers} · {stats.roiActive ? 'region' : 'full frame'}</dd>
            <dt>Captured / processed / dropped</dt><dd>{stats.captured} / {stats.processed} / {stats.dropped}</dd>
            <dt>Frames with a code</dt><dd>{stats.processed ? Math.round((stats.hits / stats.processed) * 100) : 0}%</dd>
            <dt>Decode ms avg / p90 / last</dt><dd>{stats.avgMs.toFixed(0)} / {stats.p90Ms.toFixed(0)} / {stats.lastMs.toFixed(0)}</dd>
            <dt>Region share</dt><dd>{stats.captured ? Math.round((stats.roiFrames / stats.captured) * 100) : 0}%</dd>
            <dt>Valid / useful / dup / bad / foreign</dt><dd>{c.valid} / {c.useful} / {c.duplicate} / {c.corrupt} / {c.foreign}</dd>
          </dl>
          <label className="toggle"><input type="checkbox" checked={options.roi} onChange={(e) => setOptions({ roi: e.target.checked })} /> Track the code region (faster)</label>
          <label className="toggle"><input type="checkbox" checked={options.tryHarder} onChange={(e) => setOptions({ tryHarder: e.target.checked })} /> Try harder (slower, more tolerant)</label>
          <label className="toggle">Workers
            <select value={options.workers} onChange={(e) => setOptions({ workers: Number(e.target.value) })}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select>
            <small>(next start)</small>
          </label>
          <label className="toggle">Codes per image
            <select value={options.maxSymbols} onChange={(e) => setOptions({ maxSymbols: Number(e.target.value) })}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option><option value={4}>4</option></select>
          </label>
          <pre className="log" aria-label="Recent frames">{log.current.slice(-40).join('\n') || 'No frames yet.'}</pre>
          <button className="quiet" onClick={async () => copy('summary', JSON.stringify(await buildSummary(), null, 2))}>{copied === 'summary' ? 'Copied' : 'Copy session summary'}</button>
          <small>{passphrase ? 'File name is encrypted with your passphrase.' : 'File name is masked. No file content or hash is included.'}</small>
        </div>
      )}
    </section>
  );
}
