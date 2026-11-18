/**
 * Resume after an interruption (iOS often unloads a tab in the background): useful frames are appended to
 * IndexedDB in small batches and replayed through the normal receive path when the person taps Resume.
 * Everything here is best-effort: if storage is unavailable, receiving still works.
 */
const DB = 'qr-transfer', STORE = 'batches', MAX_AGE_MS = 24 * 3600 * 1000;

interface Batch { key: string; id: string; seq: number; updated: number; frames: string[] }
export interface SavedProgress { id: string; frames: string[]; nextSeq: number; updated: number }

let opened: Promise<IDBDatabase> | null = null;
const open = () => (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'key' });
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
}));
const wait = (tx: IDBTransaction) => new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });

async function putBatch(id: string, seq: number, frames: string[]) {
  try {
    const tx = (await open()).transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ key: `${id}:${String(seq).padStart(6, '0')}`, id, seq, updated: Date.now(), frames } satisfies Batch);
    await wait(tx);
  } catch { /* storage unavailable or full: resume is optional */ }
}

export async function clearSaved(): Promise<void> {
  try { const tx = (await open()).transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear(); await wait(tx); } catch { /* ignore */ }
}

/** The most recent saved session, or null. Older or expired sessions are deleted. */
export async function loadSaved(): Promise<SavedProgress | null> {
  try {
    const db = await open();
    const all = await new Promise<Batch[]>((res, rej) => { const r = db.transaction(STORE).objectStore(STORE).getAll(); r.onsuccess = () => res(r.result as Batch[]); r.onerror = () => rej(r.error); });
    if (!all.length) return null;
    const latest = all.reduce((a, b) => (b.updated > a.updated ? b : a));
    const keep = all.filter((b) => b.id === latest.id);
    const stale = all.filter((b) => b.id !== latest.id || Date.now() - latest.updated > MAX_AGE_MS);
    if (stale.length) { const tx = db.transaction(STORE, 'readwrite'); stale.forEach((b) => tx.objectStore(STORE).delete(b.key)); await wait(tx); }
    if (Date.now() - latest.updated > MAX_AGE_MS) return null;
    keep.sort((a, b) => a.seq - b.seq);
    return { id: latest.id, frames: keep.flatMap((b) => b.frames), nextSeq: keep[keep.length - 1].seq + 1, updated: latest.updated };
  } catch { return null; }
}

/** Buffers useful frames and writes them in batches (every 40 frames or 2 s, and when the page is hidden). */
export class ProgressSaver {
  private id: string | null = null;
  private seq = 0;
  private buf: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  push(id: string, text: string) {
    if (this.id !== id) { this.id = id; this.seq = 0; this.buf = []; }
    this.buf.push(text);
    if (this.buf.length >= 40) this.flush(); else if (!this.timer) this.timer = setTimeout(() => this.flush(), 2000);
  }
  adopt(id: string, nextSeq: number) { this.id = id; this.seq = nextSeq; }
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.id || !this.buf.length) return;
    const frames = this.buf; this.buf = [];
    void putBatch(this.id, this.seq++, frames);
  }
  discard() { if (this.timer) clearTimeout(this.timer); this.timer = null; this.buf = []; this.id = null; this.seq = 0; }
}
