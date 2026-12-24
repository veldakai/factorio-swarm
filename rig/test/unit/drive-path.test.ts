// The way for a car: room for its body, nests kept off, where it may end, what is said when there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAR, FARTHEST, planDrive, speedFor, speeds, type Drive } from '../../src/drive-path.ts';
import { BLOCK, type ReadBlock } from '../../src/wayfind.ts';

type Pos = { x: number; y: number };
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const map = (cell: (x: number, y: number) => string): ReadBlock => async (bx, by) => {
  let s = '';
  for (let y = by * BLOCK; y < (by + 1) * BLOCK; y++) for (let x = bx * BLOCK; x < (bx + 1) * BLOCK; x++) s += cell(x, y);
  return s;
};
const ok = (d: Drive) => { assert.ok(d.ok, JSON.stringify(d)); return d; };
const A = { x: 0.5, y: 0.5 }, B = { x: 300.5, y: 0.5 };

test('no point of the way comes nearer than 2 tiles to something solid while there is another way', async () => {
  const solid = (x: number, y: number) => (x * 7 + y * 13) % 61 === 0 && Math.hypot(x, y) > 6;
  const d = ok(await planDrive(map((x, y) => (solid(x, y) ? '1' : '0')), A, B, CAR));
  for (const p of d.way) for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
    const x = Math.floor(p.x) + i, y = Math.floor(p.y) + j;
    if (solid(x, y)) assert.ok(Math.hypot(i, j) >= 2, `${p.x},${p.y} beside ${x},${y}`);
  }
  assert.equal(d.narrow, undefined);
});

test('nests: 45 tiles kept, 28 when there is no other way, told; none at all is a refusal', async () => {
  const nest = [{ x: 150, y: 5 }];
  const wide = ok(await planDrive(map(() => '0'), A, B, CAR, nest));
  assert.ok(Math.min(...wide.way.map((p) => dist(p, nest[0]!))) >= 44);
  assert.equal(wide.keeps, undefined);
  const walls = (half: number) => map((x, y) => (x === 150 && Math.abs(y) > half ? 'w' : '0'));
  const near = ok(await planDrive(walls(4), A, B, CAR, [{ x: 150, y: 35 }]));
  assert.equal(near.keeps, 28);
  const none = await planDrive(walls(4), A, B, CAR, [{ x: 150, y: 10 }]);
  assert.match(String((none as { reason?: string }).reason), /keeps 28 tiles from the known nests/);
});

test('a foe with a least is not passed nearer than that; from inside its reach the way leads out and no nearer', async () => {
  const walls = map((x, y) => (x === 150 && Math.abs(y) > 4 ? 'w' : '0')), near = (d: Drive, f: Pos) => Math.min(...ok(d).way.map((p) => dist(p, f)));
  assert.equal(ok(await planDrive(walls, A, B, CAR, [{ x: 150, y: 35, least: 34 }])).keeps, 34);
  assert.match((await planDrive(walls, A, B, CAR, [{ x: 150, y: 35, least: 42 }]) as { reason: string }).reason, /keeps 42 tiles from the known nests/);
  const wide = await planDrive(map(() => '0'), A, B, CAR, [{ x: 150, y: 5, least: 52 }]);
  assert.ok(near(wide, { x: 150, y: 5 }) >= 51);
  assert.equal(ok(wide).keeps, undefined);
  const beside = { x: 30, y: 0 };
  assert.ok(near(await planDrive(map(() => '0'), A, B, CAR, [{ ...beside, least: 42 }]), beside) >= 28);
});

test('it ends within reach, beside belts and not on them; belts on the way are driven over', async () => {
  const d = ok(await planDrive(map((x, y) => (x === 100 || (x > 290 && Math.abs(y) < 5) ? 'b' : '0')), A, B, CAR));
  const end = d.way.at(-1)!;
  assert.ok(d.way.some((p) => Math.floor(p.x) === 100));
  assert.ok(!(end.x > 289 && Math.abs(end.y) < 5), `${end.x},${end.y}`);
  assert.ok(d.gap < 14, String(d.gap));
  assert.equal(end.v, 0);
});

test('a place inside dense buildings: as near as a car comes; a lake between does not count as near', async () => {
  const d = ok(await planDrive(map((x, y) => (Math.hypot(x - 300, y) < 25 ? '1' : '0')), A, B, CAR));
  assert.ok(d.gap > 24 && d.gap < 32, String(d.gap));
  const lake = ok(await planDrive(map((x, y) => (Math.hypot(x - 270, y) < 20 ? 'w' : '0')), A, B, CAR));
  assert.ok(lake.gap <= 8, String(lake.gap));
});

test('no way and too far are told; at exactly the farthest it is planned', async () => {
  const shut = await planDrive(map((x, y) => (x === 150 ? 'w' : '0')), A, B, CAR);
  assert.match(String((shut as { reason?: string }).reason), /no way for a car/);
  const far = (n: number) => planDrive(map(() => '0'), { x: 0, y: 0 }, { x: n, y: 0 }, CAR);
  assert.equal((await far(FARTHEST)).ok, true);
  assert.match(String(((await far(FARTHEST + 1)) as { reason?: string }).reason), /too far for one drive/);
});

test('speed: by room, less in a bend, and slowing down in time', () => {
  assert.deepEqual([1.4, 2, 3, 4, 5, 6].map((c) => speedFor(c, CAR.top)), [4, 8, 13, 18, 22, 26]);
  const line = [...Array.from({ length: 40 }, (_, i) => ({ x: i, y: 0 })), ...Array.from({ length: 40 }, (_, i) => ({ x: 40, y: i }))];
  const way = speeds(line, CAR, () => ({ v: 26 }));
  assert.ok(way[40]!.v < 8 && way[20]!.v > 20, `${way[40]!.v} ${way[20]!.v}`);
  for (let i = 1; i < way.length; i++) assert.ok(way[i - 1]!.v ** 2 <= way[i]!.v ** 2 + 2 * CAR.brake * dist(way[i - 1]!, way[i]!) + 0.01);
});

test('people: the way keeps some 4 tiles off somebody on it, gets away from one beside the start, and names one in the only gap', async () => {
  const round = ok(await planDrive(map(() => '0'), A, B, CAR, [], undefined, [{ x: 150.5, y: 0.5 }]));
  assert.ok(Math.min(...round.way.map((p) => dist(p, { x: 150.5, y: 0.5 }))) > 3.4);
  ok(await planDrive(map(() => '0'), A, B, CAR, [], undefined, [{ x: 2.1, y: 0.5 }, { x: 0.5, y: -1.5 }]));
  const gap = map((x, y) => (x === 150 && Math.abs(y) > 3 ? 'w' : '0'));
  const shut = await planDrive(gap, A, B, CAR, [], undefined, [{ x: 20, y: 50 }, { x: 150.5, y: 0.6 }]) as any;
  assert.deepEqual(shut.person, { x: 150.5, y: 0.6 });
  assert.match(shut.reason, /somebody stands in the only way for a car, at 151,1/);
  const none = await planDrive(map((x) => (x === 150 ? 'w' : '0')), A, B, CAR, [], undefined, [{ x: 20, y: 50 }]) as any;
  assert.equal(none.person, undefined); // not theirs to clear
});
