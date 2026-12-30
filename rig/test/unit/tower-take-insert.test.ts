// An agricultural tower: its window has seeds (input) and harvest (output); only seeds go in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Player } from '../../src/player.ts';
import { readOpened } from '../../src/machines.ts';

const tower = { name: 'agricultural-tower', type: 'agricultural-tower', position: { x: 0.5, y: 0.5 } };
const window = () => ({ ...tower, inventories: {
  input: { size: 3, items: [{ slot: 1, name: 'yumako-seed', count: 2 }] },
  output: { size: 3, items: [{ slot: 1, name: 'yumako', count: 100 }] },
} });

test('the window read names the tower inventories', async () => {
  let code = '';
  await readOpened({ raw: async (q: { code: string }) => { code = q.code; return { ok: true, result: 'null' }; } } as never, 'a');
  for (const role of ['input', 'output']) assert.ok(code.includes(`[defines.inventory.agricultural_tower_${role}] = '${role}'`), role);
});

test('take_from with a count takes the harvest out of output', async () => {
  const p: any = Object.create(Player.prototype);
  let roles: string[] = [];
  Object.assign(p, {
    clearCursor: async () => ({ ok: true }), emptyHand: async () => {}, closeGui: async () => ({ ok: true }),
    openEntity: async () => ({ ok: true, opened: window() }),
    roomInBag: async () => 100,
    moveStacks: async (_o: unknown, r: string[], _i: string, want: number) => { roles = r; return { moved: want }; },
  });
  assert.deepEqual(await p.takeCount(tower, undefined, 10, false), { ok: true, taken: { yumako: 10 }, requested: 10 });
  assert.deepEqual(roles, ['output']);
});

const bridge = { raw: async () => ({ ok: true, result: '{"fuel":false,"stack":10}' }) };

test('a seed goes into the input', async () => {
  const p: any = Object.create(Player.prototype);
  let held = 8;
  const puts: unknown[] = [];
  Object.assign(p, {
    bridge, held: async () => held, openEntity: async () => ({ ok: true, opened: window() }),
    dropItems: async () => ({ moved: 0, why: 'no' }), near: async () => ({ lo: 0, hi: 0 }),
    clearCursor: async () => ({ ok: true }), closeGui: async () => ({ ok: true }),
    putInSlot: async (_e: unknown, role: string, slot: number, o: { n: number }) => { puts.push([role, slot, o.n]); held -= o.n; return { ok: true, count: o.n }; },
  });
  const r = await p.putCarried(tower, tower, 'yumako-seed', 5, {}, false);
  assert.deepEqual([r.ok, r.moved, puts], [true, 5, [['input', 1, 5]]]);
});

test('what is no seed is refused, naming what the tower takes, and the window is shut', async () => {
  const p: any = Object.create(Player.prototype);
  let shut = 0;
  Object.assign(p, { bridge, have: async () => 5, startCost: () => {}, endCost: () => {}, returnBorrowed: async () => {},
    openEntity: async () => ({ ok: true, opened: { ...window(), seeds: ['jellynut-seed', 'tree-seed', 'yumako-seed'] } }),
    closeGui: async () => { shut++; return { ok: true }; } });
  assert.deepEqual(await p.insertInto(tower, 'iron-plate', 5), { ok: false, moved: 0,
    reason: 'an agricultural tower takes only seeds (jellynut-seed, tree-seed, yumako-seed), not iron-plate' });
  assert.equal(shut, 1);
});
