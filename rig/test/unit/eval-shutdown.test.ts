// SIGINT and SIGTERM run every registered cleanup once, then the process exits with the signal's code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const shutdownTs = fileURLToPath(new URL('../../src/eval/shutdown.ts', import.meta.url));

for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  test(`${sig}: the cleanups of everything open run once, a failing one does not stop the others, exit code ${code}`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fswarm-sd-'));
    const marks = path.join(dir, 'marks');
    const script = `import fs from 'node:fs'; import { onShutdown } from ${JSON.stringify(shutdownTs)};
      onShutdown(async () => { fs.appendFileSync(${JSON.stringify(marks)}, 'slot-a\\n'); });
      onShutdown(() => { throw new Error('boom'); });
      const un = onShutdown(() => { fs.appendFileSync(${JSON.stringify(marks)}, 'closed-normally\\n'); }); un();
      onShutdown(async () => { await new Promise((r) => setTimeout(r, 200)); fs.appendFileSync(${JSON.stringify(marks)}, 'slot-b\\n'); });
      console.log('ready'); setInterval(() => {}, 1000);`;
    const c = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((r) => c.stdout.once('data', () => r()));
    c.kill(sig);
    const status = await new Promise<number | null>((r) => c.on('exit', (s) => r(s)));
    assert.equal(status, code);
    assert.deepEqual(fs.readFileSync(marks, 'utf8').trim().split('\n').sort(), ['slot-a', 'slot-b']);
  });
}
