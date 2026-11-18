import { useState } from 'react';
import { DebugTools } from './DebugTools';
import { ReceiverPage } from './receiver/ReceiverPage';
import { SenderPage } from './sender/SenderPage';
import { ThemeToggle } from './ThemeToggle';

const KEY = 'qr-transfer-debug';
const readDebug = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export default function App() {
  const [tab, setTab] = useState<'send' | 'receive'>('send');
  const [debug, setDebug] = useState(readDebug);
  const [passphrase, setPassphrase] = useState('');
  const toggleDebug = () => {
    setDebug((d) => { try { localStorage.setItem(KEY, d ? '0' : '1'); } catch { /* storage unavailable */ } return !d; });
  };
  return (
    <main>
      <header>
        <div className="top">
          <h1>QR Transfer</h1>
          <ThemeToggle />
          <button className="quiet" aria-pressed={debug} onClick={toggleDebug}>Debug {debug ? 'on' : 'off'}</button>
        </div>
        <p>Move a file between devices through the camera. No network, no upload.</p>
        <nav role="tablist">
          <button role="tab" aria-selected={tab === 'send'} onClick={() => setTab('send')}>Send</button>
          <button role="tab" aria-selected={tab === 'receive'} onClick={() => setTab('receive')}>Receive</button>
        </nav>
      </header>
      {debug && <DebugTools passphrase={passphrase} onPassphrase={setPassphrase} />}
      {tab === 'send' ? <SenderPage debug={debug} passphrase={passphrase} /> : <ReceiverPage debug={debug} passphrase={passphrase} />}
    </main>
  );
}
