import { describe, expect, it } from 'vitest';
import { DecryptError, ENVELOPE_MIME, decryptEnvelope, encryptFile, isEnvelope, safeName } from './crypto';
import { createPlan } from './session';
import { sha256Hex } from './hash';

const FAST = { iterations: 1000 };
const text = (s: string) => new TextEncoder().encode(s);
const find = (hay: Uint8Array, needle: Uint8Array) => { for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((b, j) => hay[i + j] === b)) return true; return false; };
const code = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e instanceof DecryptError ? e.code : 'other'; } };

describe('password encryption', () => {
  it('round-trips compressible text, keeping the name and type', async () => {
    const file = { bytes: text('hello world. '.repeat(500)), name: 'Tài liệu bí mật.txt', mime: 'text/plain' };
    const env = await encryptFile(file, 'correct horse', FAST);
    expect(isEnvelope(env.bytes)).toBe(true);
    expect(env.mime).toBe(ENVELOPE_MIME);
    expect(env.bytes.length).toBeLessThan(file.bytes.length / 4); // gzip ran before encryption
    const back = await decryptEnvelope(env.bytes, 'correct horse');
    expect(back.name).toBe(file.name); expect(back.mime).toBe('text/plain');
    expect(Array.from(back.bytes)).toEqual(Array.from(file.bytes));
  });

  it('round-trips random and empty files', async () => {
    const rnd = crypto.getRandomValues(new Uint8Array(3000));
    for (const bytes of [rnd, new Uint8Array(0)]) {
      const back = await decryptEnvelope((await encryptFile({ bytes, name: 'a.bin', mime: '' }, 'pw12345678', FAST)).bytes, 'pw12345678');
      expect(Array.from(back.bytes)).toEqual(Array.from(bytes));
    }
  });

  it('works with the default (strong) iteration count', async () => {
    const env = await encryptFile({ bytes: text('x'), name: 'x.txt', mime: 'text/plain' }, 'pw12345678');
    expect((await decryptEnvelope(env.bytes, 'pw12345678')).name).toBe('x.txt');
  });

  it('rejects a wrong password', async () => {
    const env = await encryptFile({ bytes: text('secret'), name: 's.txt', mime: 'text/plain' }, 'right-one-1', FAST);
    expect(await code(decryptEnvelope(env.bytes, 'wrong-one-1'))).toBe('wrong-password');
  });

  it('rejects tampering with the ciphertext, the flags, the salt or the iteration count', async () => {
    const env = await encryptFile({ bytes: text('secret '.repeat(50)), name: 's.txt', mime: 'text/plain' }, 'pw12345678', FAST);
    for (const at of [env.bytes.length - 1, 5, 12, 9]) {
      const bad = env.bytes.slice(); bad[at] ^= 1;
      expect(await code(decryptEnvelope(bad, 'pw12345678'))).not.toBeNull();
    }
  });

  it('refuses absurd iteration counts and non-envelopes', async () => {
    const env = await encryptFile({ bytes: text('hi'), name: 'h.txt', mime: 'text/plain' }, 'pw12345678', FAST);
    const bad = env.bytes.slice(); new DataView(bad.buffer).setUint32(6, 4_000_000_000);
    expect(await code(decryptEnvelope(bad, 'pw12345678'))).toBe('unsupported');
    expect(await code(decryptEnvelope(text('plain file'), 'x'))).toBe('not-encrypted');
  });

  it('does not leak the file name, type or content', async () => {
    const env = await encryptFile({ bytes: text('TOP-SECRET-CONTENT '.repeat(20)), name: 'payroll-2026.xlsx', mime: 'application/vnd.ms-excel' }, 'pw12345678', FAST);
    for (const s of ['payroll', 'xlsx', 'ms-excel', 'TOP-SECRET']) expect(find(env.bytes, text(s))).toBe(false);
  });

  it('uses a fresh salt and nonce each time', async () => {
    const f = { bytes: text('same'), name: 'a.txt', mime: 'text/plain' };
    const a = await encryptFile(f, 'pw12345678', FAST), b = await encryptFile(f, 'pw12345678', FAST);
    expect(Array.from(a.bytes)).not.toEqual(Array.from(b.bytes));
  });

  it('travels through the QRT1 planner as an opaque file', async () => {
    const env = await encryptFile({ bytes: text('data '.repeat(300)), name: 'd.txt', mime: 'text/plain' }, 'pw12345678', FAST);
    const plan = await createPlan(env, { chunkSize: 400, gzip: true });
    expect(plan.meta.name).toBe('encrypted.qrenc'); expect(plan.meta.mime).toBe(ENVELOPE_MIME);
    expect(plan.meta.gzip).toBe(false);
    expect(plan.meta.sha256).toBe(await sha256Hex(env.bytes));
    expect(Array.from(plan.payload)).toEqual(Array.from(env.bytes));
  });

  it('cleans file names from the sender', () => {
    const n = safeName('../../etc/passwd');
    expect(n).not.toMatch(/[\\/]/); expect(n.startsWith('.')).toBe(false);
    expect(safeName('a\\b\u0001c.txt')).toBe('a_b_c.txt');
    expect(safeName('')).toBe('file');
  });
});
