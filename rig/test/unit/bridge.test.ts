// Unit: the bridge client when the connection closes. Nothing waits for its timeout, nothing throws outside a call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bridge } from '../../src/bridge.ts';

/** A bridge socket that never answers; hangUp drops the connection as a killed game does. */
async function silent() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
  const seen: string[] = [];
  let conn: net.Socket | undefined;
  let got = () => {};
  const srv = net.createServer((c) => { conn = c; c.on('error', () => {}); c.on('data', (d) => { seen.push(String(d)); got(); }); });
  await new Promise<void>((r) => srv.listen(path.join(dir, 's'), r));
  const b = await Bridge.connect(path.join(dir, 's'));
  return {
    b, seen,
    received: () => new Promise<void>((r) => { if (seen.length) r(); else got = r; }),
    hangUp: () => conn!.destroy(),
    stop: () => { b.close(); conn?.destroy(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
/** The reply, or a failure when it takes longer than a second (the request's own timeout is 60 s). */
const soon = async <T>(p: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('still waiting after 1 s')), 1000); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
};

test('requests waiting when the connection closes are answered at once, and say they may have taken effect', async () => {
  const s = await silent();
  try {
    const waiting = [s.b.raw({ op: 'key', key: 'W', down: true }), s.b.raw({ op: 'lua', code: 'return 1' })];
    await s.received();
    s.hangUp();
    for (const r of await soon(Promise.all(waiting))) {
      assert.equal(r.ok, false);
      assert.match(String(r.error), /bridge connection closed before the reply; the request may have taken effect/);
    }
  } finally { s.stop(); }
});

test('requests after the connection closed fail at once and are not sent', async () => {
  const s = await silent();
  try {
    const first = s.b.raw({ op: 'ping' });
    await s.received();
    s.hangUp();
    await soon(first);
    const sent = s.seen.length;
    for (let i = 0; i < 3; i++) assert.deepEqual(await soon(s.b.raw({ op: 'ping' })), { ok: false, error: 'bridge connection closed' });
    await assert.rejects(soon(s.b.seq([])), /bridge seq: bridge connection closed/);
    assert.equal(s.seen.length, sent);
  } finally { s.stop(); }
});

test('requests after our own close fail at once', async () => {
  const s = await silent();
  try {
    s.b.close();
    assert.deepEqual(await soon(s.b.raw({ op: 'ping' })), { ok: false, error: 'bridge connection closed' });
  } finally { s.stop(); }
});
