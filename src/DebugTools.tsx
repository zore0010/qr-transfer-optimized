import { useState } from 'react';
import { decryptText } from './core/summary';

/** Shown in debug mode: passphrase for encrypting file names in summaries, and a tool to read them back. */
export function DebugTools({ passphrase, onPassphrase }: { passphrase: string; onPassphrase: (p: string) => void }) {
  const [blob, setBlob] = useState('');
  const [out, setOut] = useState('');
  const reveal = async () => {
    try { setOut(await decryptText(passphrase, blob.trim())); } catch { setOut('Could not decrypt. Check the passphrase and the text.'); }
  };
  return (
    <div className="debug">
      <strong>Debug tools</strong>
      <small>Summaries never contain file contents, hashes or the real file name. The name is shown masked (extension only). Add a passphrase to also include the name encrypted, so only you can read it.</small>
      <label>Passphrase (optional, kept in memory only)
        <input type="password" autoComplete="off" value={passphrase} onChange={(e) => onPassphrase(e.target.value)} />
      </label>
      <label>Reveal an encrypted name
        <textarea rows={2} value={blob} onChange={(e) => setBlob(e.target.value)} placeholder="QRS1...." />
      </label>
      <button className="quiet" onClick={reveal} disabled={!passphrase || !blob}>Reveal</button>
      {out && <small role="status">{out}</small>}
    </div>
  );
}
