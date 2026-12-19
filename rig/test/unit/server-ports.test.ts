// Port allocation is safe across processes: parallel reservations never share a game or RCON port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reserveServer } from '../../src/server.ts';
import { serverDir } from '../../src/paths.ts';

const serverTs = fileURLToPath(new URL('../../src/server.ts', import.meta.url));
const names = [1, 2, 3, 4, 5, 6].map((i) => `ptest-${i}`);
const clean = () => names.forEach((n) => fs.rmSync(serverDir(n), { recursive: true, force: true }));

test('six processes reserving at once get six different port pairs', async () => {
  clean();
  try {
    const outs = await Promise.all(names.map((n) => new Promise<any>((resolve, reject) => {
      const c = spawn(process.execPath, ['--input-type=module', '-e', `import { reserveServer } from ${JSON.stringify(serverTs)}; console.log(JSON.stringify(await reserveServer(process.argv[1], {})));`, n]);
      let out = '';
      c.stdout.on('data', (d) => (out += d));
      c.on('exit', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error('child failed ' + code))));
    })));
    assert.equal(new Set(outs.map((o) => o.port)).size, 6);
    assert.equal(new Set(outs.map((o) => o.rconPort)).size, 6);
  } finally { clean(); }
});

test('tasks in one process reserving at once are serialised too, and a name cannot be taken twice', async () => {
  clean();
  try {
    const got = await Promise.all(names.slice(0, 4).map((n) => reserveServer(n, {})));
    assert.equal(new Set(got.map((o) => o.port)).size, 4);
    await assert.rejects(reserveServer(names[0], {}), /already exists/);
  } finally { clean(); }
});
