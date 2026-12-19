// Port allocation is safe across processes: parallel reservations never share a game or RCON port.
// Hermetic: servers and locks live in a temp directory, so other servers on the machine (or another test run) cannot change the result.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BASE_GAME_PORT, BASE_RCON_PORT, listServers, reserveServer } from '../../src/server.ts';
import { RUNTIME, serverDir } from '../../src/paths.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-ports-'));
process.env.FSWARM_SERVERS_ROOT = path.join(tmp, 'servers'); // children inherit both
process.env.FSWARM_LOCKS_ROOT = path.join(tmp, 'locks');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const serverTs = fileURLToPath(new URL('../../src/server.ts', import.meta.url));
const names = [1, 2, 3, 4, 5, 6].map((i) => `ptest-${i}`);
const clean = () => fs.rmSync(process.env.FSWARM_SERVERS_ROOT!, { recursive: true, force: true });

test('the test reads and writes only its temp directory', () => {
  assert.ok(!serverDir('x').startsWith(RUNTIME));
  assert.deepEqual(listServers(), []);
});

test('six processes reserving at once get six different port pairs', async () => {
  clean();
  const outs = await Promise.all(names.map((n) => new Promise<any>((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', `import { reserveServer } from ${JSON.stringify(serverTs)}; console.log(JSON.stringify(await reserveServer(process.argv[1], {})));`, n]);
    let out = '';
    const timer = setTimeout(() => { c.kill(); reject(new Error('child timed out')); }, 60_000);
    c.stdout.on('data', (d) => (out += d));
    c.on('exit', (code) => { clearTimeout(timer); code === 0 ? resolve(JSON.parse(out)) : reject(new Error('child failed ' + code)); });
  })));
  assert.equal(new Set(outs.map((o) => o.port)).size, 6);
  assert.equal(new Set(outs.map((o) => o.rconPort)).size, 6);
  assert.equal(listServers().length, 6);
});

test('tasks in one process reserving at once are serialised too, and a name cannot be taken twice', async () => {
  clean();
  const got = await Promise.all(names.slice(0, 4).map((n) => reserveServer(n, {})));
  assert.equal(new Set(got.map((o) => o.port)).size, 4);
  assert.equal(new Set(got.map((o) => o.rconPort)).size, 4);
  await assert.rejects(reserveServer(names[0], {}), /already exists/);
});

test('ports of servers already in the root are not handed out again', async () => {
  clean();
  const first = await reserveServer(names[0], {});
  const second = await reserveServer(names[1], {});
  assert.ok(first.port >= BASE_GAME_PORT && first.rconPort >= BASE_RCON_PORT);
  assert.notEqual(second.port, first.port);
  assert.notEqual(second.rconPort, first.rconPort);
});
