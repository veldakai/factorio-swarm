// Unit: readiness wait of the senses and the bridge client's retry of read-only requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bridge } from '../../src/bridge.ts';
import { ready } from '../../src/senses.ts';

const BUSY = 'main thread did not service the request within 5s';

/** A bridge socket whose replies come from `answer(request, nth request)`. */
async function server(answer: (r: any, n: number) => any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
  const sock = path.join(dir, 's');
  const seen: any[] = [];
  const srv = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const r = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        seen.push(r);
        c.write(JSON.stringify({ id: r.id, ...answer(r, seen.length) }) + '\n');
      }
    });
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  const b = await Bridge.connect(sock);
  return { b, seen, stop: () => { b.close(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a read-only request that the main thread did not service is sent once more', async () => {
  const s = await server((_r, n) => (n === 1 ? { ok: false, error: BUSY } : { ok: true, result: '1' }));
  try {
    const r = await s.b.raw({ op: 'lua', code: 'return 1' });
    assert.ok(r.ok);
    assert.equal(s.seen.length, 2);
  } finally { s.stop(); }
});

test('it retries only once', async () => {
  const s = await server(() => ({ ok: false, error: BUSY }));
  try {
    const r = await s.b.raw({ op: 'lua', code: 'return 1' });
    assert.ok(!r.ok);
    assert.equal(s.seen.length, 2);
  } finally { s.stop(); }
});

test('input is never sent twice', async () => {
  const s = await server(() => ({ ok: false, error: BUSY }));
  try {
    for (const req of [{ op: 'key', key: 'W', down: true }, { op: 'mouse_button', button: 1, down: true }, { op: 'seq', steps: [] }, { op: 'text', text: 'x' }]) {
      s.seen.length = 0;
      const r = await s.b.raw(req);
      assert.ok(!r.ok);
      assert.equal(s.seen.length, 1, req.op);
    }
  } finally { s.stop(); }
});

test('other errors are not retried', async () => {
  const s = await server(() => ({ ok: false, error: 'lua: boom' }));
  try {
    await s.b.raw({ op: 'lua', code: 'x' });
    assert.equal(s.seen.length, 1);
  } finally { s.stop(); }
});

test('ready waits for the character, gives a reason on timeout, and does not swallow plumbing errors', async () => {
  let n = 0;
  const selfJson = (character: boolean) => JSON.stringify({ name: 't', render_mode: 'game', health: character ? 250 : '\0', reach: character ? { build: 10, reach: 10, resource: 2.7 } : '\0', inventory: [], crafting: [] });
  const s = await server(() => (++n < 3 ? { ok: true, result: selfJson(false) } : { ok: true, result: selfJson(true) }));
  try {
    const r = await ready(s.b, 't', 5000);
    assert.ok(r.ok);
    assert.ok(n >= 3);
  } finally { s.stop(); }
  const never = await server(() => ({ ok: true, result: selfJson(false) }));
  try {
    const r = await ready(never.b, 't', 300);
    assert.ok(!r.ok);
    assert.match((r as any).reason, /player t not ready after .*character has not appeared/);
  } finally { never.stop(); }
  const lua = await server(() => ({ ok: false, error: 'lua: No manual crafter.' }));
  try {
    const r = await ready(lua.b, 't', 300);
    assert.ok(!r.ok);
    assert.match((r as any).reason, /No manual crafter/);
  } finally { lua.stop(); }
  const gone = await server(() => ({ ok: false, error: 'bridge connection closed' }));
  try {
    await assert.rejects(ready(gone.b, 't', 300), /bridge connection closed/);
  } finally { gone.stop(); }
});
