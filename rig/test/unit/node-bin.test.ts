// Unit tests for nodeBin: which Node binary a child is started with after the running one was removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeBin } from '../../src/node-bin.ts';

const OLD = '/cellar/node/1_2/bin/node';
const has = (...files: string[]) => (p: string) => files.includes(p);
const run = (files: string[], execPath = OLD) => {
  const said: string[] = [];
  const bin = nodeBin({ execPath, exists: has(...files), path: 'rel:/a:/b', say: (l) => said.push(l) });
  return { bin, said };
};

test('the running binary is used while its file is there', () => {
  assert.deepEqual(run([OLD, '/a/node']), { bin: OLD, said: [] });
});

test('a removed binary is replaced by the node on PATH, said once per path', () => {
  assert.deepEqual(run(['/b/node', '/opt/homebrew/bin/node']), { bin: '/b/node', said: [`Node at ${OLD} is gone (package update?): starting children with /b/node`] });
  assert.deepEqual(run(['/b/node']), { bin: '/b/node', said: [] });
  assert.equal(run(['/usr/local/bin/node']).bin, '/usr/local/bin/node');
});

test('with no other node the running path is returned, so the error names it', () => {
  assert.deepEqual(run([]), { bin: OLD, said: [] });
});
