import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { LAB_NICE, giveWay, niceFor, runningPlays } from '../../src/priority.ts';

const plays = [{ name: 'first', server: { port: 34391 } }];

test('the game of a running play session keeps its priority, a lab game gives way', () => {
  assert.equal(niceFor({ server: 'first' }, plays), 0);
  assert.equal(niceFor({ port: 34391 }, plays), 0);
  assert.equal(niceFor({ server: 'lab7' }, plays), LAB_NICE);
  assert.equal(niceFor({ port: 34788 }, plays), LAB_NICE);
  assert.equal(niceFor({ port: NaN }, [{ name: 'starting' }]), LAB_NICE);
});

test('a session counts only while its supervisor runs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plays-'));
  try {
    for (const [name, supervisor] of [['live', 11], ['old', 12]] as const) {
      fs.mkdirSync(path.join(root, name));
      fs.writeFileSync(path.join(root, name, 'session.json'), JSON.stringify({ name, supervisor, server: { port: supervisor } }));
    }
    fs.mkdirSync(path.join(root, 'empty'));
    assert.deepEqual(runningPlays(root, (pid) => pid === 11), [{ name: 'live', server: { port: 11 } }]);
    assert.deepEqual(runningPlays(path.join(root, 'none')), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a lab process really runs at the low priority', () => {
  const child = spawn('sleep', ['20'], { stdio: 'ignore' });
  try {
    giveWay(child.pid!, { server: 'no-such-play-session' });
    assert.ok(os.getPriority(child.pid!) >= LAB_NICE); // more when the test itself runs under nice
  } finally { child.kill(); }
});
