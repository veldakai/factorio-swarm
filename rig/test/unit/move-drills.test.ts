// Unit: which drills count as empty, and where move_drills puts them, on drawn fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRILLS, emptyFields, EMPTY, type DrillSeen } from '../../src/dry-drills.ts';
import { groundOf, LAVA, TAKEN, BELTS } from '../../src/routines/belt-route.ts';
import { emptyGroup, MIN_MINUTES, planMove, POLES, type MoveLook, type MovePlan, type SeenBelt, type SeenDrill } from '../../src/routines/move-drills.ts';
import { vec, type Dir } from '../../src/build.ts';

const X = -50, Y = -50, S = 100;
const cell = (x: number, y: number) => (Math.floor(y) - Y) * S + Math.floor(x) - X;
type Draw = { ore: (x: number, y: number) => number; other?: (x: number, y: number) => boolean; blocked?: (x: number, y: number) => number; kind?: string; time?: number };
/** Ten empty drills on both sides of a belt that runs east at y 0 into a chest at x 20, small poles beside them. */
function field(o: Draw): MoveLook {
  const kind = o.kind ?? 'electric-mining-drill', size = DRILLS[kind]!.size, half = (size - 1) / 2;
  const l: MoveLook = { ground: groundOf(X, Y, S, S), ore: new Float64Array(S * S), other: new Uint8Array(S * S), drills: [], belts: [], poles: [], time: o.time ?? 1 };
  for (let x = X; x < X + S; x++) for (let y = Y; y < Y + S; y++) { l.ore[cell(x, y)] = o.ore(x, y); l.other[cell(x, y)] = o.other?.(x, y) ? 1 : 0; l.ground.cells[cell(x, y)] = o.blocked?.(x, y) ?? 0; }
  const start = 19 - 5 * size;
  for (let x = start; x < 20; x++) { l.belts.push({ name: 'transport-belt', type: 'transport-belt', x: x + 0.5, y: 0.5, direction: 'east' }); l.ground.cells[cell(x, 0)] = TAKEN | BELTS; }
  l.ground.cells[cell(20, 0)] = TAKEN;
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) {
    const x = start + i * size + half + 0.5, y = 0.5 + s * (half + 1);
    l.drills.push({ name: kind, x, y, drop: { x: Math.floor(x), y: 0 }, status: EMPTY, carries: [], digs: true });
    for (let a = -half; a <= half; a++) for (let b = -half; b <= half; b++) l.ground.cells[cell(x + a, y + b)] = TAKEN;
  }
  for (let x = start; x < 20; x += 6) { const y = -size - 0.5; l.poles.push({ name: 'small-electric-pole', x: x + 0.5, y }); l.ground.cells[cell(x, y)] = TAKEN; }
  return l;
}
const wishOf = (l: MoveLook, bag: Record<string, number>) => { const g = emptyGroup(l, 'coal', { x: 10, y: 0 }); return { kind: g.drills[0]!.name, count: g.drills.length, drops: g.drills.map((d) => d.drop), leave: g.drills.map((d) => ({ x: d.x, y: d.y })), bag }; };
const BAG = { 'transport-belt': 200, 'small-electric-pole': 40 };
const plan = (l: MoveLook, bag: Record<string, number> = BAG): MovePlan => { const r = planMove(l, wishOf(l, bag)); assert.ok(r.ok, JSON.stringify(r)); return r.plan; };

/** Parts overlap nothing, every drill drops on a new belt, digs only its ore, has power from the old network, and the belts lead to the old one. */
function sound(l: MoveLook, p: MovePlan): void {
  const taken = new Set<string>(), belts = new Map<string, Dir>(), left = new Set(l.drills.flatMap((d) => { const h = (DRILLS[d.name]!.size - 1) / 2, out = []; for (let a = -h; a <= h; a++) for (let b = -h; b <= h; b++) out.push(cell(d.x + a, d.y + b)); return out; }));
  const put = (x: number, y: number, what: string) => { const k = `${Math.floor(x)},${Math.floor(y)}`; assert.ok(!taken.has(k), `two parts on ${k} (${what})`); taken.add(k); assert.ok(left.has(cell(x, y)) || !(l.ground.cells[cell(x, y)]! & TAKEN), `${what} on taken ground ${k}`); };
  for (const b of p.belts) { put(b.x, b.y, b.name); belts.set(`${b.x},${b.y}`, b.direction!); }
  for (const d of p.drills) {
    const { size, reach } = DRILLS[d.name]!, h = (size - 1) / 2, v = vec(d.direction);
    for (let a = -h; a <= h; a++) for (let b = -h; b <= h; b++) put(d.x + a, d.y + b, d.name);
    assert.ok(belts.has(`${d.x + v.x * (h + 1)},${d.y + v.y * (h + 1)}`), `the drill at ${d.x},${d.y} drops on no new belt`);
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) assert.ok(!l.other[cell(d.x + a, d.y + b)], 'digs another ore');
    assert.ok(p.poles.some((q) => { const k = POLES[q.name]!; return Math.abs(q.x - d.x) < k.supply + size / 2 && Math.abs(q.y - d.y) < k.supply + size / 2; }), `the drill at ${d.x},${d.y} has no power`);
    assert.ok(d.minutes >= MIN_MINUTES, `${d.minutes} minutes under the drill at ${d.x},${d.y}`);
  }
  for (const q of p.poles) if (POLES[q.name]!.size === 1) put(q.x, q.y, q.name); else for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) put(q.x + a, q.y + b, q.name);
  const net = new Set([...l.poles.slice(0, 1)] as { name: string; x: number; y: number }[]);
  for (const a of net) for (const q of [...l.poles, ...p.poles]) if (Math.hypot(a.x - q.x, a.y - q.y) <= Math.min(POLES[a.name]!.wire, POLES[q.name]!.wire)) net.add(q);
  for (const q of p.poles) assert.ok(net.has(q), `the pole at ${q.x},${q.y} is not in the old network`);
  // from the first belt of the plan on to the old line
  const old = new Set(l.belts.map((b) => `${b.x},${b.y}`)), byAt = new Map(p.belts.map((b) => [`${b.x},${b.y}`, b]));
  for (const b of p.belts) {
    let cur = b, n = 0;
    for (; n < 500; n++) {
      const v = vec(cur.direction!);
      let k = 1;
      if (cur.underground === 'input') while (k < 6 && byAt.get(`${cur.x + v.x * k},${cur.y + v.y * k}`)?.underground !== 'output') k++;
      const to = `${cur.x + v.x * k},${cur.y + v.y * k}`;
      if (old.has(to)) break;
      assert.ok(byAt.has(to), `the belt ends at ${cur.x},${cur.y}`);
      cur = byAt.get(to)!;
    }
    assert.ok(n < 500, 'the belt runs in a ring');
  }
}
const north = (x: number, y: number) => (x >= -12 && x <= 25 && y >= -30 && y <= -9 ? 3000 : 0);

test('ten drills with ore 9 tiles north of them: all go there, on one belt into the old one, with power', () => {
  const l = field({ ore: north }), p = plan(l);
  sound(l, p);
  assert.equal(p.drills.length, 10);
  assert.deepEqual(p.notes, []);
});

test('big drills, with medium poles and with big ones only: no small pole is asked for', () => {
  const l = field({ ore: (x, y) => (x >= -30 && x <= 40 && y >= -48 && y <= -12 ? 9000 : 0), kind: 'big-mining-drill' });
  for (const pole of ['medium-electric-pole', 'big-electric-pole']) {
    const p = plan(l, { 'turbo-transport-belt': 200, [pole]: 40 });
    sound(l, p);
    assert.equal(p.drills.length, 10);
    assert.deepEqual([...new Set(p.poles.map((q) => q.name))], [pole]);
  }
});

test('nothing of the kind of pole in the bag: medium ones are named, they need no wood', () => {
  const l = field({ ore: north }), p = plan(l, {});
  assert.deepEqual([...new Set(p.poles.map((q) => q.name))], ['medium-electric-pole']);
});

test('lava and a cliff inside the field are built round', () => {
  const lava = (x: number, y: number) => (x >= -2 && x <= 7 && y >= -24 && y <= -14 ? LAVA : x >= 14 && x <= 15 && y >= -20 && y <= -6 ? TAKEN : 0);
  const l = field({ ore: (x, y) => (lava(x, y) ? 0 : north(x, y)), blocked: lava }), p = plan(l);
  sound(l, p);
  assert.equal(p.drills.length, 10);
});

test('ground that would dig another ore too, and ground with a few minutes of ore, is no place', () => {
  const l = field({ ore: (x, y) => (y >= -14 && y <= -5 ? 20 : north(x, y)), other: (x, y) => x >= 5 && y < -5 }), p = plan(l);
  sound(l, p);
  assert.ok(p.drills.every((d) => d.x < 5 && d.y < -11), JSON.stringify(p.drills)); // each reaches the rich ground from y -15 on
});

test('exactly MIN_MINUTES of ore is enough, a little less is not', () => {
  // one drill of 5x5 tiles alone on a spot of 5x5: 30 a minute
  const one = (n: number) => { const l = field({ ore: (x, y) => (x >= 0 && x < 5 && y >= -20 && y < -15 ? n : 0) }); return planMove(l, { ...wishOf(l, BAG), count: 1 }); };
  assert.equal(one((MIN_MINUTES * 30) / 25).ok, true);
  assert.equal((one((MIN_MINUTES * 30) / 25 - 1) as { usedUp?: boolean }).usedUp, true);
});

test('a field used up says so', () => {
  const l = field({ ore: () => 0 }), r = planMove(l, wishOf(l, BAG));
  assert.ok(!r.ok && r.usedUp);
});

test('drills that still work, those under the fog and those of another belt or ore are left alone', () => {
  const l = field({ ore: north });
  l.drills[0]!.status = 'working'; l.drills[1]!.status = EMPTY; l.drills[1]!.hidden = true; l.drills[2]!.carries = ['iron-ore'];
  l.drills.push({ ...l.drills[3]!, x: 5.5, y: 12.5, drop: { x: 5, y: 14 } } as SeenDrill);
  l.belts.push({ name: 'transport-belt', type: 'transport-belt', x: 5.5, y: 14.5, direction: 'east' } as SeenBelt);
  const g = emptyGroup(l, 'coal', { x: 10, y: 0 });
  assert.equal(g.drills.length, 7);
  assert.equal(g.rest, 1);
});

const drill = (x: number, y: number, empty: boolean, o: Partial<DrillSeen> = {}): DrillSeen => ({ name: 'electric-mining-drill', x, y, drop: { x: Math.floor(x), y: 0 }, empty, ore: 'coal', ...o });
test('two empty drills of a field are work; one is only when half of its belt row is empty', () => {
  assert.equal(emptyFields([drill(0, 2, true), drill(3, 2, true), drill(6, 2, false), drill(9, 2, false), drill(12, 2, false)])[0]!.drills.length, 2);
  assert.equal(emptyFields([drill(0, 2, true), drill(3, 2, false), drill(6, 2, false)]).length, 0);
  assert.equal(emptyFields([drill(0, 2, true), drill(3, 2, false)])[0]!.of, 2); // exactly half
  assert.equal(emptyFields([drill(0, 2, true), drill(300, 2, true), drill(3, 2, false), drill(6, 2, false), drill(303, 2, false), drill(306, 2, false)]).length, 0); // two fields
  assert.equal(emptyFields([drill(0, 2, true, { ore: undefined }), drill(3, 2, true, { ore: undefined })]).length, 0); // nothing says what they dug
});
