import { formatBytes } from '../core/format';
import { type StepResult, recommend } from '../core/calibration';

const label = (r: StepResult) => `V${r.v} ${r.e} \u00b7 ${r.codes}\u00d7 \u00b7 ${r.fps} fps`;

/** Live table of what this receiver could read at each sender setting, plus a recommendation. */
export function CalibrationPanel({ results, onCopy, copied }: { results: StepResult[]; onCopy: () => void; copied: boolean }) {
  const { peak, steady } = recommend(results);
  const mark = steady ?? peak;
  const done = results.filter((r) => r.done).length;
  return (
    <div className="calib">
      <p className="summary"><strong>Calibration</strong>: {done}/{results.length} steps measured so far.</p>
      <div className="overflow">
        <table>
          <thead><tr><th>Setting</th><th>Read</th><th>Speed</th></tr></thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.step} className={mark && r.step === mark.step ? 'best' : ''}>
                <td>{label(r)}</td>
                <td>{Math.round(r.p * 100)}%{r.done ? '' : '…'}</td>
                <td>{formatBytes(Math.round(r.bytesPerSec))}/s</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {steady && (
        <div className="done">
          <p>Recommended: {label(steady)}. About {formatBytes(Math.round(steady.bytesPerSec))}/s with {Math.round(steady.p * 100)}% of frames read.</p>
          {steady.codes > 1 && <p>Set "Codes per frame" to {steady.codes} on the sender.</p>}
          {peak && peak.step !== steady.step && <p>Fastest raw result: {label(peak)} at {formatBytes(Math.round(peak.bytesPerSec))}/s, but only {Math.round(peak.p * 100)}% of frames read.</p>}
          <p>Use QRT2 with these settings, so missed frames cost little.</p>
        </div>
      )}
      {!steady && done > 0 && <p className="warn">No setting read at least 40% of its frames. Try holding the devices closer, raising brightness, or the Thorough plan.</p>}
      <button className="quiet" onClick={onCopy}>{copied ? 'Copied' : 'Copy calibration summary'}</button>
    </div>
  );
}
