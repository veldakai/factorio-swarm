// Unit: which single pieces of a closed ring open a way out, and what walk_to says about it (fake map).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findWay, openings, type At, type Way } from '../../src/wayfind.ts';
import { walkTo, type Hands } from '../../../agent/src/tools.ts';

const FROM = { x: 0.5, y: 0.5 }, TO = { x: 60.5, y: 0.5 };
/** A square ring one tile thick, x and y from -4 to 4; `what` names the piece on a tile. */
const onRing = (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y)) === 4;
const read = async (bx: number, by: number) => {
  let s = '';
  for (let j = 0; j < 64; j++) for (let i = 0; i < 64; i++) s += onRing(bx * 64 + i, by * 64 + j) ? '1' : '0';
  return s;
};
const around = async (what: (x: number, y: number) => string) => {
  const way = await findWay(read, FROM, TO, 1) as Extract<Way, { ok: false }>;
  assert.ok(!way.ok && way.closed);
  const names = way.ring.map((t) => what(t.x, t.y));
  const at = way.ring.map((t): At => ({ x: t.x + 0.5, y: t.y + 0.5, direction: '' }));
  return openings(read, FROM, TO, 1, way, { names, at });
};

const answer = async (open: Awaited<ReturnType<typeof around>>, extra: object) => {
  const h = { self: async () => ({ position: FROM }), walkTo: async () => ({ ok: false, reason: 'walled in, no path: the ring round you is pipe', position: FROM, openings: open }), looks: {}, ...extra } as unknown as Hands;
  return await walkTo.run(h, TO) as { ok: boolean; reason: string; openings?: unknown };
};

test('a pipe ring: the advice names one pipe, the spot beyond it and how to put it back', async () => {
  const open = await around(() => 'pipe');
  assert.ok(open.length > 0);
  assert.ok(onRing(Math.floor(open[0]!.position.x), Math.floor(open[0]!.position.y)));
  assert.equal(Math.max(Math.abs(Math.floor(open[0]!.through.x)), Math.abs(Math.floor(open[0]!.through.y))), 5);
  const r = await answer(open, { places: { own: async () => true } });
  assert.match(r.reason, /way out: 1\) pick_up_entity name "pipe" at [-\d.]+, [-\d.]+; 2\) walk_to [-\d.]+, [-\d.]+; 3\) place item "pipe" .* then walk_to 60\.5, 0\.5$/);
  assert.equal(r.openings, undefined);
});

test('a ring of machines only: no piece to take out, the other ways are named', async () => {
  const open = await around(() => 'electromagnetic-plant');
  assert.deepEqual(open, []);
  assert.match((await answer(open, {})).reason, /no single pipe, wall, pole, belt or chest .* opens a way out\..*landfill.*cliff-explosives.*board_message/);
});

test('a ring with a teammate\'s build: a claimed piece is never named; ours comes before an unknown one', async () => {
  const open = await around((x) => (x < 0 ? 'pipe' : 'transport-belt'));
  assert.ok(open.some((o) => o.name === 'pipe') && open.every((o) => o.name !== 'electromagnetic-plant'));
  const claimOn = async (r: { x1: number }[]) => (r[0]!.x1 < 0 ? { owner: 'mate', reason: 'claimed' } : undefined);
  const left = open.map((o) => o.position.x < 0);
  assert.ok(left.includes(true));
  assert.match((await answer(open, { claimOn })).reason, /no single pipe.*outside a teammate's claim/);
  const mine = open[open.length - 1]!;
  const r = await answer(open, { places: { own: async (_n: string, p: { x: number; y: number }) => p.x === mine.position.x && p.y === mine.position.y } });
  assert.ok(r.reason.includes(`name "${mine.name}" at ${mine.position.x}, ${mine.position.y};`), r.reason);
});

test('a claim that cannot be read: the piece is not named', async () => {
  const open = await around(() => 'pipe');
  const claimOn = async () => { throw new Error('board unreadable'); };
  assert.match((await answer(open, { claimOn })).reason, /no single pipe/);
});

test('a chest piece: the advice warns that the limit, and a storage chest\'s filter, must be restored', async () => {
  const limit = (await answer(await around(() => 'iron-chest'), {})).reason;
  assert.match(limit, /loses its slot limit: look before step 1 and restore it/);
  assert.match((await answer(await around(() => 'storage-chest'), {})).reason, /slot limit and filter:/);
});

test('a second wall behind the ring: no single piece opens a way', async () => {
  const twice = async (bx: number, by: number) => {
    let s = '';
    for (let j = 0; j < 64; j++) for (let i = 0; i < 64; i++) { const m = Math.max(Math.abs(bx * 64 + i), Math.abs(by * 64 + j)); s += m === 4 || m === 6 ? '1' : '0'; }
    return s;
  };
  const way = await findWay(twice, FROM, TO, 1) as Extract<Way, { ok: false }>;
  const at = way.ring.map((t): At => ({ x: t.x + 0.5, y: t.y + 0.5, direction: '' }));
  assert.deepEqual(await openings(twice, FROM, TO, 1, way, { names: at.map(() => 'pipe'), at }), []);
});
