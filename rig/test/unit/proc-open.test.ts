import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openArgs } from '../../src/proc.ts';

test('openArgs: a new instance, in the background, our environment and output file, then the game arguments', () => {
  const a = openArgs('/r/factorio.app', ['-c', '/c/config.ini', '--mp-connect', 'h:1'], { env: { A: '1', DYLD_INSERT_LIBRARIES: '/b.dylib' }, outFile: '/c/client.out', background: true });
  assert.deepEqual(a, [
    '-n', '-g', '-a', '/r/factorio.app', '--stdout', '/c/client.out', '--stderr', '/c/client.out',
    '--env', 'A=1', '--env', 'DYLD_INSERT_LIBRARIES=/b.dylib', '--args', '-c', '/c/config.ini', '--mp-connect', 'h:1',
  ]);
});

test('openArgs: an attached client (a human drives it) may come to the front', () => {
  assert.ok(!openArgs('/x.app', [], { env: {}, outFile: '/o', background: false }).includes('-g'));
});
