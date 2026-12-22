// Every live test file imports the live guard first, and the guard ends a file that was not asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = path.join(root, 'rig/src/live-guard.ts');

test('every file in the live test directories imports the guard first', () => {
  for (const dir of ['rig/test/live', 'agent/test/live']) {
    const files = fs.readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length > 0, dir);
    for (const f of files) {
      const file = path.join(root, dir, f);
      const first = fs.readFileSync(file, 'utf8').match(/^import\b.*$/m)?.[0] ?? '';
      const spec = first.match(/^import '(.+)';$/)?.[1];
      assert.equal(spec && path.resolve(path.dirname(file), spec), guard, `${dir}/${f}: first import must be the live guard`);
    }
  }
});

test('a guarded file runs only with FSWARM_LIVE=1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-guard-'));
  try {
    const file = path.join(dir, 'fake.test.ts'), ran = path.join(dir, 'ran');
    fs.writeFileSync(file, `import ${JSON.stringify(guard)};
import fs from 'node:fs';
import { test } from 'node:test';
fs.writeFileSync(${JSON.stringify(ran)}, '');
test('fake', () => {});
`);
    const run = (value?: string) => {
      const env: NodeJS.ProcessEnv = { ...process.env, FSWARM_LIVE: value };
      delete env.NODE_TEST_CONTEXT; // else the inner runner reports to this one
      if (value === undefined) delete env.FSWARM_LIVE;
      return spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { env, encoding: 'utf8', timeout: 30000 });
    };
    for (const value of [undefined, '0', 'true']) {
      const r = run(value);
      assert.equal(r.status, 0, r.stdout);
      assert.match(r.stdout, /live test not run: FSWARM_LIVE=1 node --test .*# SKIP/);
      assert.match(r.stdout, /# skipped 1/);
      assert.equal(fs.existsSync(ran), false);
    }
    assert.match(run('1').stdout, /# pass 1/);
    assert.equal(fs.existsSync(ran), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
