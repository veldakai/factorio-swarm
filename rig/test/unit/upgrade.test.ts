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

// ---------- a belt line ----------
type Kind = 'transport-belt' | 'underground-belt' | 'splitter';
const east = (name: string, x: number, extra: Partial<Found> = {}): Found => ({ name, position: { x, y: 0.5 }, direction: 4, ok: true, already: false, back: name, room: 50, ...extra });
/** A line running east, answered as the read does: for each item only its own kind, inside the area or at the points. */
function lineFake(bag: Record<string, number>, world: Found[]) {
  const clicked: string[] = [];
  const h = {
    name: 'a1',
    self: async () => ({ position: { x: 0, y: 0 }, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })), cursor: null }),
    replaceEntity: async (e: { position: { x: number } }, item: string) => {
      clicked.push(`${item}@${e.position.x}`);
      const w = world.find((f) => f.position.x === e.position.x)!;
      w.name = item;
      return { ok: true, entity: w };
    },
    clearCursor: async () => ({ ok: true }),
    releaseAll: async () => {},
    bridge: { raw: async (req: { code: string }) => {
      const a = JSON.parse(req.code.split(']==]')[0]!.split('[==[')[1]!);
      const part = (/(transport-belt|underground-belt|splitter)$/.exec(a.item)![1]) as Kind;
      const of = (f: Found) => ({ ...f, ok: f.name === part, already: f.name === a.item });
      const list = a.area
        ? world.filter((f) => f.name.endsWith(part) && f.position.x >= a.area.x1 && f.position.x <= a.area.x2 && (!a.name || f.name === a.name || f.name === a.item)).map(of)
        : (a.points as { x: number }[]).flatMap((p, k) => world.filter((f) => f.position.x === p.x).map((f) => ({ ...of(f), k: k + 1 })));
      return { ok: true, result: JSON.stringify({ to: a.item, list }) };
    } },
  } as unknown as UpgradeHands;
  return { h, clicked, world };
}
const line = () => [
  east('transport-belt', 0.5),
  east('underground-belt', 1.5, { end: 'input', pair: { x: 6.5, y: 0.5 } }),
  east('underground-belt', 6.5, { end: 'output', pair: { x: 1.5, y: 0.5 } }),
  east('splitter', 7.5),
  east('transport-belt', 8.5),
];
const fast = 'fast-transport-belt';
const span = { x1: 0, y1: 0, x2: 9, y2: 1 };

for (const name of ['transport-belt', '']) {
  test(`upgrade line (name "${name}"): belts, both underground ends and the splitter, each with its own item`, async () => {
    const { h, clicked } = lineFake({ [fast]: 2, 'fast-underground-belt': 2, 'fast-splitter': 1 }, line());
    const r = await upgrade(h, { item: fast, name, area: span });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.swapped.length, 5);
    assert.deepEqual(clicked.sort(), ['fast-splitter@7.5', 'fast-transport-belt@0.5', 'fast-transport-belt@8.5', 'fast-underground-belt@1.5', 'fast-underground-belt@6.5']);
    assert.equal(r.slower, undefined);
    assert.equal(r.missing, undefined);
  });
}

test('upgrade line: the other end of a pair outside the area goes along', async () => {
  const { h, clicked } = lineFake({ 'fast-underground-belt': 2, [fast]: 1 }, line());
  await upgrade(h, { item: fast, name: 'transport-belt', area: { x1: 0, y1: 0, x2: 2, y2: 1 } });
  assert.ok(clicked.includes('fast-underground-belt@6.5'), clicked.join());
});

test('upgrade line: short of undergrounds and splitter, the belts are done and the rest is said first, ok false', async () => {
  const { h, clicked } = lineFake({ [fast]: 2 }, line());
  const r = await upgrade(h, { item: fast, name: 'transport-belt', area: span });
  assert.equal(r.ok, false);
  assert.equal(clicked.length, 2);
  assert.match(r.reason!, /^3 slower pieces are left in this line, they hold it at 900 a minute: /);
  assert.match(r.reason!, /underground-belt at 1.5, 0.5/);
  assert.match(r.reason!, /splitter at 7.5, 0.5/);
  assert.match(r.reason!, /2 fast-underground-belt \(.*underground-belt.*\); 1 fast-splitter \(.*splitter/);
  assert.equal(r.slower?.count, 3);
});

test('upgrade line: nothing to swap them with and no plain belt left still says the line', async () => {
  const world = line();
  for (const f of world) if (f.name === 'transport-belt') f.name = fast;
  const { h, clicked } = lineFake({}, world);
  const r = await upgrade(h, { item: fast, area: span });
  assert.equal(r.ok, false);
  assert.deepEqual(clicked, []);
  assert.match(r.reason!, /^3 slower pieces are left.*no fast-underground-belt in your bag: 2 needed/);
});

test('upgrade line: slower pieces before and after the area are named, at most 8; a belt beside the line is not', async () => {
  const world = [...Array.from({ length: 14 }, (_, x) => east('transport-belt', x + 0.5)), { ...east('transport-belt', 11.5), position: { x: 11.5, y: 3.5 } }];
  const { h } = lineFake({ [fast]: 2 }, world);
  const r = await upgrade(h, { item: fast, area: { x1: 3, y1: 0, x2: 5, y2: 1 } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.swapped.length, 2);
  assert.equal(r.slower?.count, 12);
  assert.equal(r.slower?.named.length, 8);
  assert.ok(!r.slower?.named.some((n) => n.endsWith(', 3.5')));
});

test('upgrade line: at places, an underground there is taken with its tier', async () => {
  const { h, clicked } = lineFake({ 'fast-underground-belt': 2 }, line());
  const r = await upgrade(h, { item: fast, name: 'transport-belt', points: [{ x: 1.5, y: 0.5 }] });
  assert.deepEqual(clicked, ['fast-underground-belt@1.5', 'fast-underground-belt@6.5'], JSON.stringify(r));
});

test('upgrade line: a side branch that joins further down is not named', async () => {
  const branch = [1.5, 2.5].map((y) => ({ ...east('transport-belt', 3.5, { direction: 0 }), position: { x: 3.5, y } }));
  const world = [...[0.5, 1.5, 2.5, 3.5, 4.5].map((x) => east('transport-belt', x)), ...branch];
  const { h } = lineFake({ [fast]: 1 }, world);
  const r = await upgrade(h, { item: fast, area: { x1: 0, y1: 0, x2: 1, y2: 1 } });
  assert.equal(r.slower?.count, 4, JSON.stringify(r));
  assert.ok(r.slower!.named.every((n) => n.endsWith(', 0.5')), r.slower!.named.join());
});

test('upgrade line: places too far apart to look at the line, ok false only when the splitter is short', async () => {
  for (const [splitters, ok] of [[0, false], [1, true]] as const) {
    const { h } = lineFake({ [fast]: 1, 'fast-splitter': splitters }, [east('transport-belt', 0.5), east('splitter', 300.5)]);
    const r = await upgrade(h, { item: fast, points: [{ x: 0.5, y: 0.5 }, { x: 300.5, y: 0.5 }] });
    assert.equal(r.ok, ok, JSON.stringify(r));
    assert.match(r.reason!, /the line was not looked at for slower pieces: the places span more than 200 tiles/);
    if (!ok) assert.match(r.reason!, /Short: 1 fast-splitter/);
  }
});

test('upgrade line: a braided pair with the target tier between its ends is left and named', async () => {
  const world = [
    east('underground-belt', 1.5, { end: 'input', pair: { x: 5.5, y: 0.5 } }),
    east('fast-underground-belt', 3.5, { end: 'input', pair: { x: 7.5, y: 0.5 } }),
    east('underground-belt', 5.5, { end: 'output', pair: { x: 1.5, y: 0.5 } }),
    east('fast-underground-belt', 7.5, { end: 'output', pair: { x: 3.5, y: 0.5 } }),
  ];
  const { h, clicked } = lineFake({ 'fast-underground-belt': 2 }, world);
  const r = await upgrade(h, { item: fast, area: { x1: 0, y1: 0, x2: 9, y2: 1 } });
  assert.deepEqual(clicked, [], JSON.stringify(r));
  assert.equal(r.swapped.length, 0);
  assert.deepEqual(r.not.map((n) => n.x).sort(), [1.5, 5.5]);
  assert.match(r.not[0]!.reason, /a fast-underground-belt at 3\.5, 0\.5 faces the same way between the two ends/);
});

/** A fast pair around what lies between 3.5 and 5.5, or around a lone end. */
const around = (inner: Found[]) => [
  east('fast-underground-belt', 1.5, { end: 'input', pair: { x: 7.5, y: 0.5 } }),
  ...inner,
  east('fast-underground-belt', 7.5, { end: 'output', pair: { x: 1.5, y: 0.5 } }),
];

test('upgrade line: a pair nested in a pair of the target tier is left and the outer pair named', async () => {
  const { h, clicked } = lineFake({ 'fast-underground-belt': 2 }, around([
    east('underground-belt', 3.5, { end: 'input', pair: { x: 5.5, y: 0.5 } }),
    east('underground-belt', 5.5, { end: 'output', pair: { x: 3.5, y: 0.5 } }),
  ]));
  const r = await upgrade(h, { item: fast, area: { x1: 3, y1: 0, x2: 6, y2: 1 } });
  assert.deepEqual(clicked, [], JSON.stringify(r));
  assert.equal(r.ok, false);
  assert.deepEqual(r.not.map((n) => n.x).sort(), [3.5, 5.5]);
  assert.match(r.not[0]!.reason, /fast-underground-belt pair from 1\.5, 0\.5 to 7\.5, 0\.5 runs around it.*neither end swapped/);
});

test('upgrade line: a lone underground end inside a pair of the target tier is left and the outer pair named', async () => {
  for (const end of ['input', 'output']) {
    const { h, clicked } = lineFake({ 'fast-underground-belt': 2 }, around([east('underground-belt', 4.5, { end })]));
    const r = await upgrade(h, { item: fast, area: { x1: 4, y1: 0, x2: 5, y2: 1 } });
    assert.deepEqual(clicked, [], JSON.stringify(r));
    assert.equal(r.ok, false);
    assert.match(r.not[0]!.reason, /pair from 1\.5, 0\.5 to 7\.5, 0\.5 runs around it.*it is not swapped/);
  }
});
