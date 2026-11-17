import { useState } from 'react';
import { parseChunkList } from '../core/chunkList';

interface Props {
  total: number;
  /** Each handler returns a message to show (an error, or what happened). */
  onJump: (chunk: number) => string;
  onFocus: (chunks: number[]) => string;
  onClear: () => void;
  focused: boolean;
  onRepair?: () => string;
}

/** Jump to one chunk (holds it on screen), loop only a list of chunks, or skip to the repair frames. */
export function ChunkSearch({ total, onJump, onFocus, onClear, focused, onRepair }: Props) {
  const [one, setOne] = useState('');
  const [list, setList] = useState('');
  const [msg, setMsg] = useState('');

  const jump = () => {
    const { chunks, errors } = parseChunkList(one, total);
    if (errors.length || chunks.length !== 1) setMsg(errors[0] ?? `Enter one chunk number, 1-${total}.`);
    else setMsg(onJump(chunks[0]));
  };
  const focus = () => {
    const { chunks, errors } = parseChunkList(list, total);
    if (errors.length || !chunks.length) setMsg(errors[0] ?? 'Enter chunk numbers, like 4, 9-12.');
    else setMsg(onFocus(chunks));
  };

  return (
    <details className="finder">
      <summary>Find a chunk{focused ? ' (looping a short list)' : ''}</summary>
      <div className="finder-body">
        <label>Go to chunk (1-{total}), then hold it on screen
          <span className="inline">
            <input inputMode="numeric" value={one} onChange={(e) => setOne(e.target.value)} placeholder="e.g. 4" />
            <button onClick={jump}>Go</button>
          </span>
        </label>
        <label>Loop only these chunks (paste the receiver's missing list)
          <span className="inline">
            <input value={list} onChange={(e) => setList(e.target.value)} placeholder="e.g. 4, 9-12" />
            <button onClick={focus}>Loop</button>
            {focused && <button className="quiet" onClick={() => { onClear(); setMsg('Back to the full stream.'); }}>All</button>}
          </span>
        </label>
        {onRepair && <button onClick={() => setMsg(onRepair())}>Skip to repair frames</button>}
        {msg && <small role="status">{msg}</small>}
      </div>
    </details>
  );
}
