import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Details, MAX_DETAILS } from '../../src/details.ts';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'details-'));
const belt = (n: number) => ({ name: 'transport-belt', x: n, y: 0, direction: 4, tick: 1000 + n });
const machine = (n: number) => ({ name: 'assembling-machine-1', x: n, y: 5, recipe: 'iron-gear-wheel', tick: 1 + n });

test('an old recipe survives newer belts over the cap', async (t) => {
  const d = dir();
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  await new Details(d, 3).add([machine(0), belt(1), belt(2), belt(3)], 1e6);
  const look = new Details(d, 3).lookup();
  assert.equal(look(machine(0).name, machine(0))?.recipe, 'iron-gear-wheel');
  assert.equal(look('transport-belt', belt(1)), undefined);
  assert.ok(look('transport-belt', belt(3)));
});

test('wrecks in a store of an older version are dropped, a new belt stays', async (t) => {
  const d = dir();
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.writeFileSync(path.join(d, 'layout.json'), JSON.stringify({ n: ['pipe-to-ground-remnants'], e: { '7,7': [0, 4, 999], '8,7': [0, 4, 999] } }));
  await new Details(d, 2).add([belt(1), belt(2)], 1e6);
  const look = new Details(d, 2).lookup();
  assert.ok(look('transport-belt', belt(1)) && look('transport-belt', belt(2)));
  assert.equal(look('pipe-to-ground-remnants', { x: 7, y: 7 }), undefined);
});

test('the order of dropping: what says nothing, plain belts, the rest, recipes', async (t) => {
  const d = dir();
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const chest = { name: 'wooden-chest', x: 0, y: 1, direction: 0, tick: 900 };
  const inserter = { name: 'inserter', x: 0, y: 2, direction: 0, tick: 2 };
  const plain = belt(1);
  const all = [machine(0), inserter, plain, chest];
  for (const [max, gone] of [[3, [chest]], [2, [chest, plain]], [1, [chest, plain, inserter]]] as const) {
    fs.rmSync(path.join(d, 'layout.json'), { force: true });
    await new Details(d, max).add(all, 1e6);
    const look = new Details(d, max).lookup();
    assert.deepEqual(all.filter((f) => !look(f.name, f)), all.filter((f) => (gone as readonly unknown[]).includes(f)), `cap ${max}`);
  }
});

test('5,100 things as in the running game keep all 51 recipes', async (t) => {
  const d = dir();
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const facts = [
    ...Array.from({ length: 51 }, (_, n) => machine(n)),
    ...Array.from({ length: 3756 }, (_, n) => belt(n)),
    ...Array.from({ length: 1293 }, (_, n) => ({ name: 'inserter', x: n, y: 9, direction: 0, tick: 500 + n })),
  ];
  await new Details(d).add(facts, 1e6);
  const look = new Details(d).lookup();
  assert.equal(facts.filter((f) => look(f.name, f)).length, MAX_DETAILS);
  assert.equal(facts.slice(0, 51).filter((f) => look(f.name, f)?.recipe).length, 51);
});
