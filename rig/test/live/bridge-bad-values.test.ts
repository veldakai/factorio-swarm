// Live: a request with a value of the wrong type gets an error reply and never ends the client.
// Needs a client with the bridge of this checkout (make -C bridge exp, swarm client start NAME --bridge exp).
import '../../src/live-guard.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bridge, type Step } from '../../src/bridge.ts';
import { connect, env } from './fixture.ts';

const { p, rcon, truth } = await connect();
const b = await Bridge.connect(env.sock);
await truth('return 1').catch(() => {}); // the first command on a fresh server is answered with a warning
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bad-values-'));
after(() => { b.close(); p.close(); rcon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const shot = path.join(dir, 'x.jpg');
const pid = (await b.raw({ op: 'ping' })).pid;

const BAD: [Step, RegExp][] = [
  [{ op: 'mouse_move', x: null, y: 5 }, /x must be a finite number/],
  [{ op: 'mouse_move', x: 5, y: '5' }, /y must be a finite number/],
  [{ op: 'mouse_move', x: 5 }, /x and y required/],
  [{ op: 'mouse_wheel', x: 0, y: null }, /y must be a finite number/],
  [{ op: 'mouse_button', button: null, down: true }, /button must be a finite number/],
  [{ op: 'mouse_button', button: 1, down: null }, /down must be true or false/],
  [{ op: 'mouse_button', down: true }, /button required/],
  [{ op: 'mouse_button', button: 0, down: true }, /unknown button/],
  [{ op: 'key', key: null, down: true }, /key must be a string/],
  [{ op: 'key', key: 'W', down: [] }, /down must be true or false/],
  [{ op: 'key', scancode: null, down: true }, /scancode must be a finite number/],
  [{ op: 'key', scancode: -7, down: true }, /unknown key/],
  [{ op: 'key', scancode: 512, down: true }, /unknown key/],
  [{ op: 'text', text: null }, /text must be a string/],
  [{ op: 'text' }, /text required/],
  [{ op: 'seq', steps: null }, /steps must be a list/],
  [{ op: 'seq', steps: ['x'] }, /not an object/],
  [{ op: 'seq', steps: [{ op: 'wait', ms: null }] }, /ms must be a finite number/],
  [{ op: 'screenshot', path: null }, /path must be a string/],
  [{ op: 'screenshot', path: '' }, /path required/],
  [{ op: 'screenshot', path: shot, scale: null }, /scale must be a finite number/],
  [{ op: 'screenshot', path: shot, scale: 1e6 }, /scale must be from 0 to 4/],
  [{ op: 'screenshot', path: shot, scale: 1e-9 }, /bad scale/],
  [{ op: 'screenshot', path: shot, quality: 'high' }, /quality must be a finite number/],
  [{ op: 'lua', code: null }, /code must be a string/],
  [{ op: 'console', limit: null }, /limit must be a finite number/],
  [{ op: 'gui', limit: {} }, /limit must be a finite number/],
  [{ op: 'window', detached: null }, /detached must be true or false/],
  [{ op: 'window', order: null }, /order must be a string/],
  [{ op: 'window', frame: [0, 0, null, 720] }, /frame must be a list of 4 numbers/],
  [{ op: 'window', frame: null }, /frame must be a list of 4 numbers/],
  [{ op: null as unknown as string }, /op required/],
];
for (const [req, why] of BAD) test(`${JSON.stringify(req).replace(dir, 'DIR')} is an error and the client goes on`, async () => {
  const r = await b.raw(req, 10_000);
  assert.equal(r.ok, false);
  assert.match(String(r.error), why);
  const ping = await b.raw({ op: 'ping' }, 10_000);
  assert.equal(ping.ok, true, String(ping.error));
  assert.equal(ping.pid, pid);
});

test('a bad step in the middle: the good release after it runs, a bad one after it is skipped', async () => {
  const walking = () => truth('return P.walking_state.walking') as Promise<boolean>;
  const r = await b.raw({ op: 'seq', steps: [{ op: 'key', key: 'W', down: true }, { op: 'wait', ms: 300 }, { op: 'mouse_move', x: null, y: 1 },
    { op: 'mouse_button', button: null, down: false }, 'x', { op: 'key', key: 'W', down: false }] });
  assert.equal(r.failed_step, 2);
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(await walking(), false);
  assert.equal((await b.raw({ op: 'ping' })).pid, pid);
});

test('good values still work: a move arrives where it was sent and the window stays parked', async () => {
  assert.ok((await b.raw({ op: 'mouse_move', x: 333, y: 222 })).ok);
  const r = await b.raw({ op: 'ping' });
  assert.deepEqual(r.mouse, { x: 333, y: 222 });
  assert.equal(r.app_active, false);
  assert.ok(r.ns_windows.every((w: { level: number; key: boolean }) => w.level === -1 && !w.key), JSON.stringify(r.ns_windows));
  assert.equal(await truth('return P.connected'), true);
});
