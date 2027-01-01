// Unit: the board hears of a ring once, wherever in it the body stands (real driver and walk_to, fake map).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { describeRing } from '../../../rig/src/wayfind.ts';
import { Board } from '../../src/board.ts';
import { Budget } from '../../src/budget.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { Team } from '../../src/team.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const charter: Charter = {
  name: 'tiny', version: 1, text: 'Collect.', profile: { speed: 'relaxed', preferences: [] },
  goals: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }],
};

/** A ring: pipes on the north and south, water on the west, `east` on the east. */
const ring = (east: string) => {
  const tiles = [], names = [];
  for (let k = -4; k <= 4; k++) for (const [x, y, n] of [[k, -4, 'pipe'], [k, 4, 'pipe'], [-4, k, 'water'], [4, k, east]] as const) { tiles.push({ x, y }); names.push(n); }
  return { tiles, names };
};

test('two spots in one ring post once; another ring posts again', async () => {
  const one = ring('transport-belt'), two = ring('stone-wall');
  // Spot, ring: the second spot is west of the water (other side word) and nearest to the belt (other order).
  const walks = [describeRing({ x: -1, y: -1 }, one.tiles, one.names), describeRing({ x: -6, y: 0 }, one.tiles, one.names), describeRing({ x: 0, y: 0 }, two.tiles, two.names)];
  assert.notEqual(walks[0], walks[1]);
  assert.match(walks[0]!, /water on the west/);
  assert.match(walks[1]!, /water on the east/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walled-'));
  try {
    const board = new Board(dir), memory = new Memory(), events: never[] = [], tracer = createTracer({ sink: () => {} });
    const team = new Team({ board, agent: 'a1', charter, memory });
    const model = new ScriptedModel(walks.flatMap(() => [calls([['walk_to', { x: 60, y: 0 }]]), say('stuck')]));
    let walk = 0, tick = 100;
    const hands = { ...fakeHands().hands, walkTo: async () => ({ ok: false, reason: `walled in, no path: the ring round you is ${walks[walk++]}`, position: { x: 0, y: 0 } }) };
    const ac = new AbortController();
    await runCharter({ agent: 'a1', charter, memory, events, tracer, team, signal: ac.signal, sleep: async () => {}, clock: { tick: async () => (tick += 10) },
      runOne: async (goal, t) => {
        const r = await runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 5, timeoutMs: 5000 });
        if (walk >= walks.length) ac.abort(new Error('over'));
        return r;
      } });
    const said = (await board.list('a2')).messages.map((m) => m.text).filter((x) => x.startsWith('I am walled in'));
    assert.equal(walk, 3);
    assert.equal(said.length, 2, said.join('\n'));
    assert.ok(said[0]!.includes(walks[0]!) && said[1]!.includes(walks[2]!), said.join('\n'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
