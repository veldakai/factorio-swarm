// Unit: the build_mine planner on drawn patches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseMine, entriesOf, planMine, sampleTiles, shortNote, type MinePlan, type MineSurvey, type Stand } from '../../src/routines/mine.ts';
import { groundOf, TAKEN } from '../../src/routines/belt-route.ts';

const IRON = 'iron-ore';
function survey(patches: [string, (x: number, y: number) => boolean][], blocked: [number, number][] = [], entities: Stand[] = []): MineSurvey {
  const ground = groundOf(-40, -40, 100, 80), ore = new Map<string, string[]>();
  for (let x = -40; x < 60; x++) for (let y = -40; y < 40; y++) for (const [name, inside] of patches) if (inside(x, y)) ore.set(`${x},${y}`, [name]);
  for (const [x, y] of blocked) ground.cells[(y + 40) * 100 + x + 40] = TAKEN;
  return { ground, ore, entities };
}
const rect = (x1: number, y1: number, x2: number, y2: number) => (x: number, y: number) => x >= x1 && x <= x2 && y >= y1 && y <= y2;
const round = (x: number, y: number) => Math.hypot(x, y) <= 11;
const wish = { ore: IRON, at: { x: 0, y: 0 }, side: 'east' as const, drills: 14 };
const plan = (w: MineSurvey, o: Partial<typeof wish> = {}): MinePlan => { const r = planMine(w, { ...wish, ...o }); assert.ok(r.ok, r.ok ? '' : r.reason); return r.plan; };

/** Every part on its own tiles, every drill powered and dropping on a belt, the poles one network. */
function sound(p: MinePlan) {
  const taken = new Set<string>(), belts = new Set<string>();
  for (const e of entriesOf(p)) {
    const half = e.name === 'electric-mining-drill' ? [1, 1] : e.name === 'splitter' ? [0, 0.5] : [0, 0];
    for (let x = e.x - half[0]; x <= e.x + half[0]; x++) for (let y = e.y - half[1]; y <= e.y + half[1]; y++) {
      const k = `${Math.floor(x)},${Math.floor(y)}`;
      assert.ok(!taken.has(k), `two parts on ${k} (${e.name})`);
      taken.add(k);
      if (e.name.endsWith('belt')) belts.add(`${x},${y}`);
    }
  }
  for (const d of p.drills) {
    assert.ok(belts.has(`${d.x},${d.y + (d.direction === 'south' ? 2 : -2)}`), `drill at ${d.x},${d.y} drops on no belt`);
    assert.ok(p.poles.some((q) => Math.abs(q.x - d.x) <= 3.5 && Math.abs(q.y - d.y) <= 3.5), `drill at ${d.x},${d.y} has no power`);
  }
  const net = new Set([p.poles[0]]);
  for (const a of net) for (const q of p.poles) if (Math.hypot(a.x - q.x, a.y - q.y) <= 7.5) net.add(q);
  assert.equal(net.size, p.poles.length, 'the poles are one network');
}

test('a round patch: 14 drills on one belt, both sides, powered', () => {
  const p = plan(survey([[IRON, round]]));
  sound(p);
  assert.equal(p.drills.length, 14);
  assert.equal(p.trunks, 1);
  assert.equal(p.perMinute, 420);
  assert.deepEqual(new Set(p.drills.map((d) => d.direction)), new Set(['south', 'north']));
  assert.equal(p.output.direction, 'east');
});

test('a narrow patch: more belts, joined by splitters into one output', () => {
  const p = plan(survey([[IRON, rect(0, -18, 5, 18)]]), { drills: 16 });
  sound(p);
  assert.ok(p.trunks > 1);
  assert.equal(p.belts.filter((e) => e.name === 'splitter').length, p.trunks - 1);
  assert.equal(p.drills.length, 16);
});

test('the output may leave to any side', () => {
  for (const side of ['north', 'south', 'west'] as const) {
    const p = plan(survey([[IRON, round]]), { side } as any);
    assert.equal(p.output.direction, side);
    assert.equal(p.drills.length, 14);
  }
});

test('another ore beside it: no drill that would mine it, and it says so', () => {
  const p = plan(survey([[IRON, rect(-9, -9, 3, 9)], ['copper-ore', rect(4, -9, 12, 9)]]), { drills: 20 });
  sound(p);
  for (const d of p.drills) assert.ok(d.x + 2.5 < 4.5, `drill at ${d.x} reaches the copper`);
  assert.match(p.notes.join(' '), /another ore/);
});

test('an obstacle on the patch is built round', () => {
  const rock: [number, number][] = [[0, 0], [1, 0], [0, -2]];
  const p = plan(survey([[IRON, round]], rock), { drills: 14 });
  sound(p);
  for (const e of entriesOf(p)) assert.ok(!rock.some(([x, y]) => e.name !== 'electric-mining-drill' && Math.floor(e.x) === x && Math.floor(e.y) === y));
});

test('a half-built mine is completed: what stands is kept in the plan', () => {
  const first = plan(survey([[IRON, round]]));
  const half = [...first.belts.slice(0, 8), ...first.drills.slice(0, 6), ...first.poles.slice(0, 2)];
  const standing: Stand[] = half.map((e) => ({
    name: e.name, x: e.x, y: e.y, direction: e.direction ?? null,
    type: e.name === 'electric-mining-drill' ? 'mining-drill' : e.name === 'small-electric-pole' ? 'electric-pole' : 'transport-belt',
  }));
  const again = plan(survey([[IRON, round]], [], standing), { mine: new Set(first.drills.map((d) => `${d.x},${d.y}`)) } as any);
  assert.equal(again.standing, half.length);
  assert.equal(again.others, 0);
  assert.deepEqual(entriesOf(again), entriesOf(first));
});

test('an exit tile: the output belt is led there', () => {
  const p = plan(survey([[IRON, round]]), { to: { x: 30, y: 0 } } as any);
  assert.deepEqual(p.output.position, { x: 30.5, y: 0.5 });
});

test('no ore at the point is a reason, not a plan', () => {
  const r = planMine(survey([[IRON, round]]), { ...wish, ore: 'coal' });
  assert.ok(!r.ok && /no coal seen/.test(r.reason));
});

test("standing drills of others are not counted: the number asked for is placed new", () => {
  const first = plan(survey([[IRON, round]]), { drills: 6 });
  const theirs: Stand[] = [
    ...first.drills.slice(0, 4).map((e) => ({ name: e.name, type: 'mining-drill', x: e.x, y: e.y, direction: e.direction! })),
    ...first.belts.map((e) => ({ name: e.name, type: 'transport-belt', x: e.x, y: e.y, direction: e.direction! })),
  ];
  const p = plan(survey([[IRON, round]], [], theirs), { drills: 6 });
  assert.equal(p.drills.length, 6);
  assert.equal(p.others, 4);
  for (const d of p.drills) assert.ok(!theirs.some((t) => t.x === d.x && t.y === d.y));
  assert.match(p.notes.join(' '), /4 drills that stand/);
});

/** Samples every 4 tiles with the amount given by y. */
const sampled = (amount: (y: number) => number) => { const out = []; for (let x = -12; x <= 12; x += 4) for (let y = -20; y <= 20; y += 2) out.push({ x, y, amount: amount(y) }); return out; };

test('rows are ranked by the ore amount, not by tiles: a poor wide part loses to a rich narrow one', () => {
  const w = survey([[IRON, (x, y) => rect(-9, -18, 9, -4)(x, y) || rect(-4, -3, 4, 18)(x, y)]]);
  w.amounts = sampled((y) => (y > 0 ? 5000 : 200));
  const p = plan(w, { drills: 6, at: { x: 0, y: 0 } });
  sound(p);
  for (const d of p.drills) assert.ok(d.y > 0, `drill at ${d.x},${d.y} is on the poor side`);
  assert.ok(p.oreTotal! > 100_000);
  assert.equal(p.hours, Math.round(p.oreTotal! / p.perMinute / 6) / 10);
});

test('rows that would run dry within 30 minutes are left out, and the result says so', () => {
  const w = survey([[IRON, rect(-4, -18, 4, 18)]]);
  w.amounts = sampled((y) => (y > 0 ? 5000 : 5));
  const p = plan(w, { drills: 30 });
  assert.ok(p.drills.length < 30);
  assert.match(p.notes.join(' '), /run dry/);
  w.amounts = sampled(() => 5);
  const r = planMine(w, wish);
  assert.ok(!r.ok && /mined out/.test(r.reason));
});

test('sample tiles are few, on free ore only', () => {
  const patch = new Set<string>();
  for (let x = 0; x < 60; x++) for (let y = 0; y < 60; y++) patch.add(`${x},${y}`);
  const got = sampleTiles(patch, new Set(['2,2']));
  assert.ok(got.length > 3 && got.length <= 6);
  assert.ok(!got.some((p) => p.x === 2.5 && p.y === 2.5));
});

const stood = (p: MinePlan, list = entriesOf(p)): Stand[] => list.map((e) => ({
  name: e.name, x: e.x, y: e.y, direction: e.direction ?? null,
  type: e.name === 'electric-mining-drill' ? 'mining-drill' : e.name === 'small-electric-pole' ? 'electric-pole' : e.name,
}));

test('an unfinished mine is completed whatever start point or number is given', () => {
  for (const [name, patch, drills] of [['one trunk', round, 14], ['two trunks', rect(0, -18, 5, 18), 16]] as const) {
    const w = survey([[IRON, patch]]), o = { drills, at: { x: 0, y: 0 } };
    const first = plan(w, o);
    // Built as the routine builds: all belts, then drills from the output end back. Also: belts only, and drills whose belt is gone.
    const cases = {
      half: [...first.belts, ...first.drills.slice(0, first.drills.length - 3)],
      belts: first.belts,
      beltless: first.drills,
    };
    for (const [what, list] of Object.entries(cases)) {
      const r = planMine(survey([[IRON, patch]], [], stood(first, list)), { ...wish, drills: 30, at: { x: 2, y: 3 }, finish: true });
      assert.ok(r.ok, `${name}, ${what}: ${r.ok ? '' : r.reason}`);
      sound(r.plan);
      const have = new Set(r.plan.drills.map((d) => `${d.x},${d.y}`));
      for (const d of first.drills) assert.ok(have.has(`${d.x},${d.y}`), `${name}, ${what}: drill ${d.x},${d.y} missing`);
      assert.equal(r.plan.trunks, first.trunks, `${name}, ${what}`);
    }
  }
});

test('nothing unfinished: an empty patch, a full mine, an odd number of drills, another output side, a belt that crosses', () => {
  const w = survey([[IRON, round]]);
  const none = (entities: Stand[], o: object = {}) => {
    const r = planMine(survey([[IRON, round]], [], entities), { ...wish, ...o, finish: true });
    assert.ok(!r.ok && r.reason === 'nothing unfinished', JSON.stringify(r.ok ? r.plan.drills : r.reason));
  };
  none([]);
  for (const drills of [14, 7]) none(stood(plan(w, { drills })));
  none(stood(plan(w), plan(w).drills.slice(0, 6).concat(plan(w).belts)), { side: 'north' });
  none(Array.from({ length: 40 }, (_, i) => ({ name: 'transport-belt', type: 'transport-belt', x: i - 19.5, y: 0.5, direction: 'east' as const })));
});

/** A survey as the game shows it after a partial build or an attack: what stands is also taken in the ground. */
function withStanding(patch: (x: number, y: number) => boolean, standing: Stand[], amount?: (y: number) => number) {
  const tiles = standing.flatMap((e) => {
    const [a, b] = e.name === 'electric-mining-drill' ? [1, 1] : e.name === 'splitter' ? [0, 0.5] : [0, 0];
    const out: [number, number][] = [];
    for (let x = e.x - a; x <= e.x + a; x++) for (let y = e.y - b; y <= e.y + b; y++) out.push([Math.floor(x), Math.floor(y)]);
    return out;
  });
  const w = survey([[IRON, patch]], tiles, standing);
  if (amount) w.amounts = sampled(amount);
  return w;
}
const long = rect(-16, -11, 16, 11);

/** The completion of what stands of first: every one of its parts is planned again where it was. */
function completes(first: MinePlan, standing: typeof first.drills, what: string, o: { mine?: Set<string> } = {}) {
  const r = planMine(withStanding(long, stood(first, standing), () => 5000), { ...wish, drills: 30, finish: true, ...o });
  assert.ok(r.ok, `${what}: ${r.ok ? '' : r.reason}`);
  sound(r.plan);
  assert.equal(r.plan.trunks, first.trunks, what);
  const have = new Set(entriesOf(r.plan).map((e) => `${e.name}@${e.x},${e.y},${e.direction}`));
  for (const e of [...first.belts, ...first.drills]) assert.ok(have.has(`${e.name}@${e.x},${e.y},${e.direction}`), `${what}: ${e.name} at ${e.x},${e.y} missing`);
  assert.deepEqual(r.plan.output, first.output, what);
  return r.plan;
}
const thirty = () => {
  const w = survey([[IRON, long]]);
  w.amounts = sampled(() => 5000);
  const p = plan(w, { drills: 30 });
  assert.equal(p.drills.length, 30);
  assert.equal(p.trunks, 2);
  return p;
};

test('a half-built mine of 30 drills on two trunks is completed, splitter and all', () => {
  const p = thirty();
  for (const drills of [6, 14, 22]) completes(p, [...p.belts, ...p.drills.slice(0, drills), ...p.poles.slice(0, 3)], `${drills} drills`);
});

test('a mine that lacks only poles is unfinished', () => {
  const p = thirty();
  for (const [what, poles] of [['no poles', []], ['one gone', p.poles.filter((_, i) => i !== 3)], ['a joining pole gone', p.poles.slice(1)]] as const) {
    const r = completes(p, [...p.belts, ...p.drills, ...poles], what);
    assert.ok(r.standing < entriesOf(r).length, what);
  }
});

test('one or two drills missing at the far end: built when the ore is worth it, else named', () => {
  const p = thirty();
  const far = [...p.drills].sort((a, b) => a.x - b.x || a.y - b.y);
  for (const n of [1, 2]) {
    const gone = new Set(far.slice(0, n)), standing = [...p.belts, ...p.drills.filter((d) => !gone.has(d)), ...p.poles];
    completes(p, standing, `${n} missing`);
    for (const amount of [() => 5, undefined]) {
      if (n === 2 && !amount) continue;
      const r = planMine(withStanding(long, stood(p, standing), amount), { ...wish, finish: true });
      assert.ok(!r.ok && r.reason === 'nothing unfinished');
      assert.match(r.notes!.join(' '), /left empty/);
    }
  }
});

test('after an attack: 20 of 30 drills, 38 belts and 6 poles gone, the output belt stands', () => {
  const p = thirty();
  const belts = p.belts.filter((e) => e.name !== 'splitter'), far = [...belts].sort((a, b) => a.x - b.x || a.y - b.y);
  assert.ok(belts.length > 45, `${belts.length}`);
  const gone = new Set([...[...p.drills].sort((a, b) => a.x - b.x || a.y - b.y).slice(0, 20), ...far.slice(0, 38), ...p.poles.slice(0, 6)]);
  // With the far end wholly gone, the drills the first call planned say how far the rows went.
  completes(p, entriesOf(p).filter((e) => !gone.has(e)), 'west destroyed', { mine: new Set(p.drills.map((d) => `${d.x},${d.y}`)) });
  // Without that memory the joining poles still standing say the same.
  const start = new Set([...[...p.drills].sort((a, b) => a.x - b.x || a.y - b.y).slice(0, 4), ...far.slice(0, 4)]);
  completes(p, entriesOf(p).filter((e) => !start.has(e)), 'start destroyed, joining poles stand');
  const eastGone = new Set([...[...p.drills].sort((a, b) => b.x - a.x).slice(0, 20), ...p.poles.slice(-6)]);
  completes(p, entriesOf(p).filter((e) => !eastGone.has(e)), 'east destroyed');
});

/** A first call's plan as it is remembered. */
const first = (drills: number) => {
  const w = survey([[IRON, long]]);
  w.amounts = sampled(() => 5000);
  const r = chooseMine(w, { ...wish, drills });
  assert.ok(r.ok && r.mine === 'new');
  return { plan: r.plan, completes: r.completes };
};
const again = (saved: ReturnType<typeof first>, standing: MinePlan['drills'], drills: number) => {
  const r = chooseMine(withStanding(long, stood(saved.plan, standing), () => 5000), { ...wish, drills }, saved);
  assert.ok(r.ok, r.ok ? '' : r.reason);
  return r;
};

test('the same call again after a stop builds exactly its first plan', () => {
  const saved = first(30), p = saved.plan;
  const stops = { '10 belts': p.belts.slice(0, 10), 'in the drills': [...p.belts, ...p.drills.slice(0, 13)], 'before the poles': [...p.belts, ...p.drills], 'nothing built': [] };
  for (const [what, standing] of Object.entries(stops)) {
    const r = again(saved, standing, 30);
    assert.equal(r.mine, 'same', what);
    assert.deepEqual(entriesOf(r.plan), entriesOf(p), what);
    assert.equal(r.plan.standing, standing.length, what);
  }
});

test('a finished mine of 23 drills, called again, adds nothing', () => {
  for (const n of [23, 25]) {
    const saved = first(n), r = again(saved, entriesOf(saved.plan), n);
    assert.equal(r.plan.drills.length, n);
    assert.equal(r.plan.standing, entriesOf(r.plan).length);
  }
});

test('a remembered plan is dropped only when nothing of it stands and something else is there', () => {
  const saved = first(14), d = saved.plan.drills[0];
  const other: Stand = { name: 'stone-furnace', type: 'furnace', x: d.x, y: d.y, direction: null };
  const r = chooseMine(survey([[IRON, long]], [], [other]), wish, saved);
  assert.ok(r.ok && r.mine === 'new');
});

test('a mine smaller than asked says asked, standing, missing and why', () => {
  const { plan } = first(14);
  assert.equal(shortNote(14, plan, 14, false), null);
  assert.match(shortNote(30, plan, 6, true)!, /asked for 30 drills, 6 stand, 24 missing: .*only 14/);
});
