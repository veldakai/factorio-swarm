// Which way an underground end faced: from the builder's memory or a look, through the team's store, to the build_plan entry;
// and what a wreck or a look after the loss does to it (nothing).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Details, factsOf, WRITE_EVERY_MS } from '../../src/details.ts';
import { planOf, unknownLine, type Loss } from '../../src/losses.ts';

const clock = (tick: number) => ({ tick, wall: 0 });
const position = { x: 3.5, y: 4.5 };
const loss = (name: string, more: Partial<Loss> = {}): Loss => ({ name, kind: name, ...position, tick: 500, at: 0, ...more });
const ENDS = [
  { name: 'pipe-to-ground', underground: undefined },
  { name: 'underground-belt', underground: 'input' as const },
  { name: 'underground-belt', underground: 'output' as const },
];

test('four directions of each underground end come back as built, whatever a later look at the wreck shows', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'facing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const { name, underground } of ENDS) for (const [n, word] of [[0, 'north'], [4, 'east'], [8, 'south'], [12, 'west']] as const) for (const kind of ['built', 'at', 'around']) {
    fs.rmSync(path.join(dir, 'layout.json'), { force: true });
    let now = 0;
    const store = new Details(dir, undefined, () => now);
    const memory = new Memory();
    const seen = { name, type: name, position, direction: n, ...(underground ? { underground } : {}) };
    memory.remember(kind, 'k', kind === 'around' ? { entities: [seen] } : seen, clock(10));
    await store.add(factsOf(memory), 10);
    // after the loss: the wreck of it, facing another way, and a thing of type corpse
    const wreck = { name: `${name}-remnants`, type: 'corpse', position, direction: (n + 8) % 16, recipe: 'x' };
    memory.remember('around', 'k2', { entities: [wreck, { ...seen, type: 'corpse', direction: (n + 4) % 16 }] }, clock(600));
    memory.remember('at', 'k3', wreck, clock(600));
    now += WRITE_EVERY_MS;
    await store.add(factsOf(memory).filter((f) => f.tick === 600), 600);
    const d = new Details(dir).lookup()(name, position)!;
    const plan = planOf([loss(name, { ...(d.direction === undefined ? {} : { direction: d.direction }), ...(d.underground ? { underground: d.underground } : {}) })]);
    assert.deepEqual(plan.entries, [{ name, ...position, direction: word, ...(underground ? { underground } : {}) }], `${name} ${word} ${kind}`);
  }
});

test('a pipe-to-ground whose way nobody knows is not guessed: it is unknown and its neighbours are named', () => {
  const ends = [{ name: 'pipe', x: 3.5, y: 3.5 }, { name: 'pipe-to-ground', x: 4.5, y: 4.5, direction: 4 }];
  const l = loss('pipe-to-ground', { ends });
  assert.deepEqual(planOf([l]).entries, []);
  assert.deepEqual(planOf([l]).unknown, [l]);
  assert.equal(unknownLine(l), 'pipe-to-ground at 3.5, 4.5 (standing beside it: pipe at 3.5, 3.5, pipe-to-ground at 4.5, 4.5 opening east)');
});
