import test from 'node:test';
import assert from 'node:assert/strict';
import { agentLine, capturable, ownerGameRunning, ownerWindow } from '../../src/stream/feeds.ts';

const items = [
  { name: ' ', value: 0 }, { name: '[Code] x', value: 5 }, { name: '[Factorio: Space Age] Factorio: Space Age 2.1.25', value: 18807 },
  { name: '[Factorio: Space Age] Factorio: Space Age 2.1.25', value: 18895 }, { name: '[Factorio] Factorio 2.1.25', value: 20000 },
];

test('the owner window is a Factorio window that is none of our clients', () => {
  assert.equal(ownerWindow(items, new Set([18807, 18895])), 20000);
  assert.equal(ownerWindow(items, new Set([18807, 18895, 20000])), 0);
  assert.equal(ownerWindow([{ name: '[Code] Factorio notes', value: 9 }], new Set()), 0);
});

test('capturable ids exclude the empty entry', () => { assert.deepEqual([...capturable(items)].sort((a, b) => a - b), [5, 18807, 18895, 20000]); });

test('the owner game runs only when a Factorio executable outside the runtime folder is a process', () => {
  const rt = '/Users/x/code/swarm/runtime';
  const ours = `  101 ${rt}/factorio.app/Contents/MacOS/factorio -c /x --mp-connect 127.0.0.1:34312`;
  const steam = '  202 /Users/x/Library/Application Support/Steam/steamapps/common/Factorio/factorio.app/Contents/MacOS/factorio';
  assert.equal(ownerGameRunning(ours, rt), false);
  assert.equal(ownerGameRunning(ours + '\n' + steam, rt), true);
  assert.equal(ownerGameRunning('  7 /usr/bin/vim factorio.txt', rt), false);
});

test('agent line: state and short goal; paused, stopped and unknown agents', () => {
  const s: any = { paused: false, agents: [{ name: 'mira', state: 'running' }, { name: 'kit', state: 'exited' }] };
  assert.equal(agentLine(s, 'mira', 'Mine iron ore'), 'playing: Mine iron ore');
  assert.equal(agentLine({ ...s, paused: true }, 'mira', undefined), 'paused');
  assert.equal(agentLine(s, 'kit', 'x'), 'stopped: x');
  assert.equal(agentLine(s, 'zed', undefined), 'not in a session');
  assert.ok(agentLine(s, 'mira', 'x'.repeat(200)).length <= 80);
});
