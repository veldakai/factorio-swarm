import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upgrade, type UpgradeHands, type Found } from '../../src/routines/upgrade.ts';

const NEW = 'assembling-machine-2';
function fake(bag: number, extra: Partial<UpgradeHands> = {}) {
  const world: Found[] = [1, 5, 9].map((x) => ({ name: 'assembling-machine-1', position: { x, y: 0 }, direction: 0, recipe: 'iron-gear-wheel', ok: true, already: false, back: 'assembling-machine-1', room: 50 }));
  const clicked: number[] = [];
  const h = {
    name: 'a1',
    self: async () => ({ position: { x: 0, y: 0 }, inventory: bag ? [{ name: NEW, count: bag }] : [], cursor: null }),
    replaceEntity: async (e: { position: { x: number } }) => {
      clicked.push(e.position.x);
      const w = world.find((f) => f.position.x === e.position.x)!;
      Object.assign(w, { name: NEW, ok: false, already: true });
      return { ok: true, entity: w };
    },
    clearCursor: async () => ({ ok: true }),
    releaseAll: async () => {},
    ...extra,
  } as unknown as UpgradeHands;
  // the read, answered from the fake world
  (h as { bridge: unknown }).bridge = { raw: async (req: { code: string }) => {
    const a = JSON.parse(req.code.split(']==]')[0]!.split('[==[')[1]!);
    const points = a.points as { x: number }[];
    const list = a.area ? world.map((f) => ({ ...f })) : points.flatMap((p, k) => world.filter((f) => f.position.x === p.x).map((f) => ({ ...f, k: k + 1 })));
    return { ok: true, result: JSON.stringify({ to: NEW, list }) };
  } };
  return { h, clicked, world };
}
const area = { x1: -5, y1: -5, x2: 15, y2: 5 };

test('upgrade: a short bag is told before the start, the nearest are swapped, the rest are named', async () => {
  const { h, clicked } = fake(2);
  const r = await upgrade(h, { item: NEW, area });
  assert.deepEqual(r.missing, { item: NEW, need: 3, have: 2 }, JSON.stringify(r));
  assert.deepEqual(clicked, [1, 5]);
  assert.equal(r.swapped.length, 2);
  assert.match(r.not[0]!.reason, /no more assembling-machine-2/);
});

test('upgrade: dry run clicks nothing; a bag with exactly enough misses nothing', async () => {
  const { h, clicked } = fake(3);
  const r = await upgrade(h, { item: NEW, area, dryRun: true });
  assert.equal(r.would?.length, 3, JSON.stringify(r));
  assert.equal(r.missing, undefined);
  assert.deepEqual(clicked, []);
});

test('upgrade: a sense that throws mid-run ends with ok false, keys released, what was done kept', async () => {
  let released = false;
  const { h } = fake(3, { releaseAll: async () => { released = true; } });
  let n = 0;
  const self = h.self.bind(h);
  h.self = async () => { if (++n > 2) throw new Error('you are dead'); return self(); };
  const r = await upgrade(h, { item: NEW, area });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /you are dead/);
  assert.equal(r.swapped.length, 1);
  assert.ok(released);
});

test('upgrade: room for the old one exactly at the need swaps, one short stops before the click', async () => {
  for (const [room, clicks] of [[1, 3], [0, 0]] as const) {
    const { h, clicked, world } = fake(3);
    for (const f of world) f.room = room;
    const r = await upgrade(h, { item: NEW, area });
    assert.equal(clicked.length, clicks, JSON.stringify(r));
    if (!clicks) assert.match(r.reason!, /no room for the old assembling-machine-1/);
  }
});
