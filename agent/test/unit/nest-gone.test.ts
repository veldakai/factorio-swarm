// Unit: a nest that is gone stays gone after a restart: it leaves the remembered look, not only the client's memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { readThreats } from '../../../rig/src/threats.ts';
import { dropNests, recallNests } from '../../src/threats-tool.ts';

const gone = { x: 10, y: 10, worm: false }, worm = { x: 14, y: 10, worm: true }, stands = { x: 90, y: 90, worm: false };

/** A new client (as after a restart) over the same memory: what does the sense get told of? */
async function toldAfterRestart(memory: Memory) {
  let known: unknown[] = [];
  const bridge = { raw: async (r: { code: string }) => {
    known = JSON.parse(/\[==\[(.*)\]==\]/.exec(r.code)![1]).known;
    return { ok: true, result: JSON.stringify({ nests: [], own: {}, polluted: {}, turrets: {} }) };
  } };
  recallNests({ p: { bridge }, memory });
  await readThreats(bridge as never, 't', { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 100 } });
  return known;
}

test('destroyed nests are not recalled after a restart', async () => {
  const memory = new Memory();
  memory.remember('threats', 'me', { lines: ['a nest'], radius: 96, nests: [gone, worm, stands] }, { tick: 5, wall: 5 });
  dropNests({ p: { bridge: {} }, memory }, (n) => n.y === 10);
  assert.equal(memory.recall('threats', 'me', { tick: 5, wall: 5 })!.invalid, true);
  assert.deepEqual(await toldAfterRestart(memory), [stands]);
});
