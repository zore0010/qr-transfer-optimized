import { useEffect, useState } from 'react';
import { DecryptError, decryptEnvelope } from '../core/crypto';

export function DecryptPanel({ blob }: { blob: Blob }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [out, setOut] = useState<{ url: string; name: string } | null>(null);
  useEffect(() => () => { if (out) URL.revokeObjectURL(out.url); }, [out]);

  const unlock = async () => {
    setBusy(true); setError('');
    try {
      const file = await decryptEnvelope(new Uint8Array(await blob.arrayBuffer()), password);
      setOut({ url: URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: file.mime })), name: file.name });
      setPassword('');
    } catch (e) {
      setError(e instanceof DecryptError ? e.message : 'Decryption failed.');
    }
    setBusy(false);
  };

  if (out) return <a className="primary button" href={out.url} download={out.name}>Download {out.name}</a>;
  return (
    <div className="settings">
      <p>This file is password-encrypted. Enter the password to unlock it.</p>
      <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && password && !busy) void unlock(); }} aria-label="Password" />
      <button className="primary" disabled={!password || busy} onClick={() => void unlock()}>{busy ? 'Decrypting…' : 'Decrypt'}</button>
      {error && <p className="warn">{error}</p>}
    </div>
  );
}
