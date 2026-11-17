# QR Transfer v4

Offline file transfer through animated QR codes. Runs entirely in the browser.

    npm install
    npm run dev       # camera needs HTTPS or localhost
    npm test          # protocols, simulations, calibration, scanner pieces, V40 render/decode round trips
    npm run build

## Protocols
* **QRT1**: fixed chunks, looped. Simple and proven.
* **QRT2**: fountain code (random linear over GF(2)). Tolerates missed frames. See `docs/QRT2.md`.

The receiver detects the protocol automatically. The protocol is chosen manually on the Send tab.

## New in v4
* **Calibrate** (Send tab): the sender cycles through QR sizes, speeds and 1 or 2 codes per frame. The Receive tab
  on the other device shows what it could read at each step and recommends the fastest steady setting.
* **Faster receiver**: after a code is found, only the area around it is captured and decoded (full frame again on a
  miss and every 20th frame), and frames are decoded by a pool of 2 workers.
* **2 codes per frame** (experimental): two symbols stacked (portrait screens) or side by side. Roughly twice the data
  per frame if the camera can read both.
* **Find a chunk** (player, file streams): jump to one chunk and hold it on screen, loop only a list of chunks
  (paste the receiver's "Copy missing list"), or skip to repair frames (QRT2).
* **Debug mode** (toggle in the header): pipeline statistics, event log, scanner options, and a session summary.

## Session summaries and privacy
"Copy session summary" produces JSON for troubleshooting. It never contains file contents, hashes or raw frames.
The file name appears masked (for example `••••••••.pdf`). If you type a passphrase in the debug tools, the name is also
included encrypted (AES-GCM, PBKDF2-SHA256); the same tool can reveal it again. The passphrase is kept in memory only.

## Measuring
Compare **throughput** (bytes per second until SHA-256 verifies), not frames per second.
Run Calibrate first, then a real transfer with the recommended settings, and copy the receiver's summary.
*Replay a video* (Receive tab) decodes a recorded video instead of the live camera, so one filmed session can be
re-run at 0.5x or 0.25x to tell whether the decoder or the optics is the limit.
