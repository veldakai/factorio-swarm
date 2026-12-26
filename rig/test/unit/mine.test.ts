// Unit: the build_mine planner on drawn patches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BIG, bigFor, buildMine, chooseMine, choosePole, MINE_LOOK, ELECTRIC, entriesOf, MINE_DRILLS, planMine, sampleTiles, shortNote, type MinePlan, type DrillName, type MineSurvey, type Stand } from '../../src/routines/mine.ts';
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

// ---------- big mining drills ----------

/** Prototype values of 2.1.28: tiles, the drop point facing north, the reach of the search for ore. */
const PROTO = { [ELECTRIC]: { size: 3, drop: 1.85, radius: 2.49 }, [BIG]: { size: 5, drop: 2.85, radius: 6.49 } };
const WAY = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] } as const;
const TYPE: Record<string, string> = { [ELECTRIC]: 'mining-drill', [BIG]: 'mining-drill', 'small-electric-pole': 'electric-pole', 'medium-electric-pole': 'electric-pole' };
const asStood = (list: { name: string; x: number; y: number; direction?: any; underground?: any }[]): Stand[] => list.map((e) => ({ name: e.name, x: e.x, y: e.y, direction: e.direction ?? null, type: TYPE[e.name] ?? e.name, ...(e.underground ? { underground: e.underground } : {}) }));
const footprint = (e: { name: string; x: number; y: number; direction?: any }): string[] => {
  const n = e.name in PROTO ? (PROTO[e.name as typeof BIG].size - 1) / 2 : 0, along = e.direction === 'east' || e.direction === 'west';
  const [a, b] = e.name === 'splitter' ? (along ? [0, 0.5] : [0.5, 0]) : [n, n], out: string[] = [];
  for (let x = e.x - a; x <= e.x + a; x++) for (let y = e.y - b; y <= e.y + b; y++) out.push(`${Math.floor(x)},${Math.floor(y)}`);
  return out;
};
/** For any kind and side: no two parts on a tile nor on what stands, every drill drops on a belt, is powered and on this ore only, the poles are one network, the belts lead on to the output. */
function works(p: MinePlan, w: MineSurvey, ore = IRON) {
  const all = entriesOf(p), taken = new Set<string>(), have = new Set(all.map((e) => `${e.name}@${e.x},${e.y}`));
  for (const e of w.entities) if (!have.has(`${e.name}@${e.x},${e.y}`)) for (const k of footprint(e)) taken.add(k);
  for (const e of all) for (const k of footprint(e)) { assert.ok(!taken.has(k), `two parts on ${k} (${e.name})`); taken.add(k); }
  const belts = new Map(p.belts.flatMap((e) => footprint(e).map((k) => [k, e] as const)));
  for (const d of p.drills) {
    const t = PROTO[d.name as typeof BIG], [x, y] = WAY[d.direction!];
    assert.ok(belts.has(`${Math.floor(d.x + x * t.drop)},${Math.floor(d.y + y * t.drop)}`), `${d.name} at ${d.x},${d.y} drops on no belt`);
    assert.ok(p.poles.some((q) => Math.abs(q.x - d.x) < 2.5 + t.size / 2 && Math.abs(q.y - d.y) < 2.5 + t.size / 2), `${d.name} at ${d.x},${d.y} has no power`);
    let mines = 0;
    for (const [k, names] of w.ore) { const [a, b] = k.split(',').map(Number); if (Math.abs(a + 0.5 - d.x) < t.radius && Math.abs(b + 0.5 - d.y) < t.radius) { assert.deepEqual(names, [ore]); mines++; } }
    assert.ok(mines, 'it stands on ore');
  }
  const net = new Set([p.poles[0]]);
  for (const a of net) for (const q of p.poles) if (Math.hypot(a.x - q.x, a.y - q.y) <= 7.5) net.add(q);
  assert.equal(net.size, p.poles.length, 'the poles are one network');
  // From every belt under a drill on to the output tile.
  for (const e of p.belts) if (e.name === 'transport-belt') {
    const [x, y] = WAY[e.direction!], out = e.x === p.output.position.x && e.y === p.output.position.y;
    const next = belts.get(`${Math.floor(e.x + x)},${Math.floor(e.y + y)}`);
    assert.ok(out || next && !(next.direction && WAY[next.direction][0] === -x && WAY[next.direction][1] === -y), `the belt at ${e.x},${e.y} leads nowhere`);
  }
}
const SIDES = ['north', 'east', 'south', 'west'] as const;
const rich = (w: MineSurvey, amount = 5000): MineSurvey => ({ ...w, amounts: sampled(() => amount) });
const chosen = (w: MineSurvey, o: object = {}, saved?: Parameters<typeof chooseMine>[2], bag = 0) => { const r = chooseMine(w, { ...wish, ...o } as any, saved, bag); assert.ok(r.ok, r.ok ? '' : r.reason); return r; };

test('big drills, all four sides: apart, dropping on the belt, powered, one pole network', () => {
  const shapes: [string, (x: number, y: number) => boolean, number, number][] = [['round', round, 3, 1], ['wide', long, 6, 1], ['narrow either way', rect(-3, -22, 3, 22), 6, 1], ['large', rect(-18, -18, 18, 18), 12, 1]];
  let joined = 0;
  for (const side of SIDES) for (const [name, patch, drills, least] of shapes) {
    const w = survey([[IRON, patch]]), p = plan(w, { side, drills, drill: BIG } as any);
    assert.equal(p.drills.length, drills, `${name}, ${side}`);
    assert.ok(p.drills.every((d) => d.name === BIG));
    assert.equal(p.output.direction, side);
    assert.ok(p.trunks >= least);
    joined += Number(p.trunks > 1);
    works(p, w);
  }
  assert.ok(joined >= 2, 'mines of several belts were among them');
});

test('big drills beside obstacles, and with every number from 1 to 12', () => {
  for (let drills = 1; drills <= 12; drills++) { const w = survey([[IRON, long]], [[0, 0], [3, -7], [-9, 5]]); works(plan(w, { drills, drill: BIG } as any), w); }
});

test('the number asked for in electric drills becomes the big ones of the same ore rate, up to a full belt', () => {
  assert.deepEqual([4, 5, 6, 14, 15, 16, 29, 30, 31, 60].map((n) => bigFor(n)), [1, 1, 2, 3, 3, 4, 6, 6, 6, 6]);
  assert.equal(bigFor(14, 'tungsten-ore'), 3);
  assert.equal(bigFor(60, 'tungsten-ore'), 12);
  const w = rich(survey([[IRON, long]])), r = chosen(w, { drills: 30 }, undefined, 6);
  assert.equal(r.plan.perMinute, 900);
  assert.match(r.say.join(' '), /^6 big mining drills used in place of the 30 electric ones asked for: 900 ore a minute, 1800 kW$/);
  // Half of what comes out is taken from the ground.
  assert.equal(r.plan.hours, Math.round(r.plan.oreTotal! / 450 / 6) / 10);
});

test('which kind: big when the bag holds enough for this mine, else electric with what is missing', () => {
  const w = survey([[IRON, round]]);
  for (const [bag, kind, missing] of [[3, BIG, undefined], [2, ELECTRIC, 1], [0, ELECTRIC, 3]] as const) {
    const r = chosen(w, {}, undefined, bag);
    assert.equal(r.plan.drill, kind);
    assert.equal(r.plan.drills.length, kind === BIG ? 3 : 14);
    assert.equal(r.bigMissing, missing);
    works(r.plan, w);
  }
  assert.match(chosen(w, {}, undefined, 2).say.join(' '), /takes 3 big mining drills, the bag holds 2, 1 missing/);
  assert.equal(chosen(w, { drill: BIG }).plan.drill, BIG);
  const asked = chosen(w, { drill: ELECTRIC }, undefined, 9);
  assert.deepEqual([asked.plan.drill, asked.bigMissing], [ELECTRIC, undefined]);
});

test('big drills would mine the copper beside it: electric ones bring more, and it says so; tungsten takes big ones only', () => {
  const w = survey([[IRON, rect(-4, -18, 4, 18)], ['copper-ore', (x, y) => rect(-12, -18, 12, 18)(x, y) && Math.abs(x) > 4]]);
  const r = chosen(w, {}, undefined, 9);
  assert.equal(r.plan.drill, ELECTRIC);
  assert.match(r.say.join(' '), /big ones (would bring only|do not fit)/);
  works(r.plan, w);
  const hard = survey([['tungsten-ore', round]]), t = chosen(hard, { ore: 'tungsten-ore' });
  assert.equal(t.plan.drill, BIG);
  assert.equal(t.plan.perMinute, 90);
  works(t.plan, hard, 'tungsten-ore');
  const no = chooseMine(hard, { ...wish, ore: 'tungsten-ore', drill: ELECTRIC });
  assert.ok(!no.ok && /only big mining drills/.test(no.reason));
});

test('standing drills of either kind are never built over and count as others', () => {
  const field = rect(-20, -20, 20, 20);
  for (const [theirs, mine] of [[BIG, ELECTRIC], [ELECTRIC, BIG], [BIG, BIG]] as const) for (const side of SIDES) {
    const old = plan(survey([[IRON, field]]), { drills: 4, drill: theirs, side } as any);
    const w = withStanding(field, asStood(entriesOf(old)), () => 5000);
    const r = chosen(w, { drills: 20, drill: mine, side });
    assert.equal(r.mine, 'new', `${theirs}, then ${mine}, ${side}`);
    assert.equal(r.plan.drill, mine);
    assert.equal(r.plan.others, 4);
    assert.ok(r.plan.drills.every((d) => !old.drills.some((e) => e.x === d.x && e.y === d.y)));
    works(r.plan, w);
  }
});

test('an unfinished mine is completed with the kind it has, whatever is asked for or in the bag', () => {
  for (const kind of [BIG, ELECTRIC]) for (const side of SIDES) {
    const n = kind === BIG ? 6 : 14, first = plan(rich(survey([[IRON, long]])), { drills: n, drill: kind, side } as any);
    works(first, survey([[IRON, long]]));
    for (const [what, list] of [['drills gone', [...first.belts, ...first.drills.slice(0, 2)]], ['poles gone', [...first.belts, ...first.drills]], ['belts gone', [...first.drills, ...first.poles]]] as const) {
      const w = withStanding(long, asStood([...list]), () => 5000);
      for (const o of [{ drill: kind === BIG ? ELECTRIC : BIG }, {}]) {
        const r = chosen(w, { ...o, side, drills: 20 }, undefined, kind === BIG ? 0 : 9), says = `${kind}, ${side}, ${what}`;
        assert.equal(r.mine, 'completed', says);
        assert.ok(r.plan.drills.every((d) => d.name === kind), says);
        for (const d of first.drills) assert.ok(r.plan.drills.some((e) => e.x === d.x && e.y === d.y), `${says}: drill at ${d.x},${d.y}`);
        assert.match(r.say.join(' '), kind === BIG ? /completed with big mining drills/ : /completed with electric mining drills/);
        works(r.plan, w);
      }
    }
  }
});

test('a finished big mine of any number is not unfinished', () => {
  const kinds: DrillName[] = [BIG, ELECTRIC];
  for (let n = 1; n <= 6; n++) {
    const p = plan(rich(survey([[IRON, long]])), { drills: n, drill: BIG } as any), w = withStanding(long, asStood(entriesOf(p)), () => 5000);
    for (const drill of kinds) {
      const r = planMine(w, { ...wish, drill, finish: true });
      assert.ok(!r.ok && r.reason === 'nothing unfinished', `${n}, ${drill}`);
    }
  }
});

/** What stands, with every tile under it taken in the ground, as the game shows it. */
const standingOn = (patch: (x: number, y: number) => boolean, list: MinePlan['drills'], amounts = true): MineSurvey => {
  const w = survey([[IRON, patch]], list.flatMap(footprint).map((k) => k.split(',').map(Number) as [number, number]), asStood(list));
  return amounts ? rich(w) : w;
};
const places = (list: { x: number; y: number }[]) => list.map((d) => `${d.x},${d.y}`).sort();
const strip = rect(-5, -1, 5, 1), narrow = rect(-3, -30, 3, 30);

test('a big mine without its last drill is completed after a restart, to the number it was planned with', () => {
  const seen = new Set<string>();
  for (const side of SIDES) for (const [name, patch, asked, amounts] of [['long', long, [14, 16, 20, 30], true], ['long', long, [14, 16], false], ['narrow', narrow, [10, 25], true], ['strip', strip, [16, 30], true]] as const) for (const drills of asked) {
    const bare = survey([[IRON, patch]]), first = chosen(amounts ? rich(bare) : bare, { side, drills, ...(name === 'strip' ? { drill: BIG } : {}) }, undefined, 6).plan;
    assert.equal(first.drill, BIG);
    for (const poles of [true, false]) {
      const w = standingOn(patch, [...first.belts, ...first.drills.slice(0, -1), ...(poles ? first.poles : [])], amounts), says = `${name}, ${side}, ${drills} asked, poles ${poles}, amounts ${amounts}`;
      const r = chosen(w, { side, drills }, undefined, 1);
      assert.deepEqual([r.mine, r.plan.drill], ['completed', BIG], says);
      assert.deepEqual(places(r.plan.drills), places(first.drills), says);
      assert.deepEqual(r.plan.output, first.output, says);
      works(r.plan, w);
      // An even number shows the same ground as an odd one that is whole: the answer says what was taken for true.
      if (first.trunks === 1 && first.drills.length % 2 === 0) assert.match(r.plan.notes.join(' '), /assumed: the empty drill place at .* is a lost or unbuilt drill, because \d big mining drills stand and this call plans \d/, says);
      seen.add(`${first.drills.length} of ${bigFor(drills)}`).add(`${first.trunks} belts`);
    }
  }
  for (const s of ['2 of 2', '3 of 3', '4 of 4', '5 of 5', '6 of 6', '4 of 6', '2 belts']) assert.ok(seen.has(s), `${s} was not among ${[...seen].join(', ')}`);
});

test('14 asked, 1 or 2 of the 3 big drills stand: exactly the missing ones are wanted', () => {
  for (const side of SIDES) for (const poles of [true, false]) for (const n of [1, 2]) {
    const first = chosen(rich(survey([[IRON, long]])), { side }, undefined, 3).plan;
    const r = chosen(standingOn(long, [...first.belts, ...first.drills.slice(0, n), ...(poles ? first.poles : [])]), { side }, undefined, 3 - n);
    assert.equal(r.mine, 'completed');
    assert.deepEqual(places(r.plan.drills), places(first.drills), `${side}, ${n} stand, poles ${poles}`);
  }
});

test('a finished big mine of an odd number gets no drill more: not by the same call, nor one for another number', () => {
  for (const side of SIDES) for (const [drills, n] of [[14, 3], [25, 5]] as const) {
    const first = chosen(rich(survey([[IRON, long]])), { side, drills }, undefined, 6).plan, whole = standingOn(long, entriesOf(first));
    assert.equal(first.drills.length, n);
    const r = planMine(whole, { ...wish, side, drills: n, drill: BIG, finish: true });
    assert.ok(!r.ok && r.reason === 'nothing unfinished' && r.odd, `${n}, ${side}`);
    // Only the poles are gone: they alone are wanted.
    const dark = chosen(standingOn(long, [...first.belts, ...first.drills]), { side, drills }, undefined, 0);
    assert.equal(dark.mine, 'completed');
    assert.deepEqual(places(dark.plan.drills), places(first.drills));
    assert.deepEqual(places(dark.plan.poles), places(first.poles));
  }
  // Room for more: a separate mine, and the answer says the old one was taken as finished.
  const field = rect(-20, -20, 20, 20), three = chosen(rich(survey([[IRON, field]])), {}, undefined, 3).plan;
  for (const o of [{ drills: 14 }, { drills: 30 }, { drills: 16, drill: ELECTRIC }]) {
    const r = chosen(standingOn(field, entriesOf(three)), o, undefined, 6);
    assert.equal(r.mine, 'new', JSON.stringify(o));
    assert.match(r.say.join(' '), /assumed: the mine of big mining drills that stands here is finished with an odd number of them/);
  }
});

test('the same call again keeps its big plan when the bag is empty; a plan of which nothing stands gives way to big drills that came', () => {
  const w = rich(survey([[IRON, long]])), big = chosen(w, {}, undefined, 3), saved = { plan: big.plan, completes: false };
  const half = withStanding(long, asStood([...big.plan.belts, big.plan.drills[0]]), () => 5000), r = chosen(half, {}, saved, 0);
  assert.equal(r.mine, 'same');
  assert.deepEqual(entriesOf(r.plan), entriesOf(big.plan));
  const poor = { plan: chosen(w).plan, completes: false };
  assert.equal(chosen(w, {}, poor, 3).plan.drill, BIG);
  assert.equal(chosen(w, {}, poor, 0).mine, 'same');
});

test('a big drill is not put where its far reach finds almost nothing', () => {
  const w = rich(survey([[IRON, rect(-6, -6, 6, 6)]]), 400), p = plan(w, { drills: 6, drill: BIG } as any);
  works(p, w);
  for (const d of p.drills) {
    const n = [...w.ore.keys()].map((k) => k.split(',').map(Number)).filter(([x, y]) => Math.abs(x + 0.5 - d.x) < 6.49 && Math.abs(y + 0.5 - d.y) < 6.49).length;
    assert.ok(n * 400 >= 75 * 30, `drill at ${d.x},${d.y} has ${n} ore tiles`);
  }
  const none = planMine(rich(w, 5), { ...wish, drill: BIG });
  assert.ok(!none.ok && /mined out/.test(none.reason));
});

test('the check reads the status of both kinds', () => { assert.match(MINE_DRILLS, /name = \{'electric-mining-drill', 'big-mining-drill'\}/); });

// ---------- which pole ----------
const item = (name: string, amount: number) => ({ name, amount });
const recipe = (name: string, makes: number, ...of: [string, number][]) => ({ name, categories: ['crafting'], time: 1, ingredients: of.map(([n, a]) => item(n, a)), results: [item(name, makes)] });
const RECIPES: Parameters<typeof choosePole>[3] = {
  'small-electric-pole': recipe('small-electric-pole', 2, ['wood', 1], ['copper-cable', 2]),
  'copper-cable': recipe('copper-cable', 2, ['copper-plate', 1]),
  'medium-electric-pole': recipe('medium-electric-pole', 1, ['steel-plate', 2], ['iron-stick', 2], ['copper-plate', 2]),
  'iron-stick': recipe('iron-stick', 2, ['iron-plate', 1]),
};
const pole = (bag: Record<string, number>, surface = 'nauvis', n = 3) => choosePole(n, new Map(Object.entries(bag)), surface, RECIPES);

test('which pole: small from the bag or crafted, else medium, else both are named', () => {
  assert.deepEqual(pole({ 'small-electric-pole': 3, 'medium-electric-pole': 9 }), { pole: 'small-electric-pole' });
  assert.deepEqual(pole({ wood: 2, 'copper-plate': 2 }), { pole: 'small-electric-pole' });
  assert.deepEqual(pole({ 'small-electric-pole': 2, 'medium-electric-pole': 3 }), { pole: 'medium-electric-pole' });
  assert.deepEqual(pole({ 'steel-plate': 6, 'iron-plate': 3, 'copper-plate': 6 }), { pole: 'medium-electric-pole' });
  const none = pole({ 'medium-electric-pole': 2 }, 'vulcanus');
  assert.equal(none.pole, 'medium-electric-pole');
  assert.match(none.neither!, /3 medium-electric-pole \(1 made of 2 steel-plate and 2 iron-stick and 2 copper-plate\) or 3 small-electric-pole \(2 made of 1 wood and 2 copper-cable\)$/);
  assert.equal(pole({}, 'fulgora').pole, 'medium-electric-pole');
  const home = pole({});
  assert.equal(home.pole, 'small-electric-pole');
  assert.ok(home.neither!.indexOf('small-electric-pole') < home.neither!.indexOf('medium-electric-pole'));
});

test('a mine with medium poles that stand is planned again with them, and no pole more', () => {
  for (const drill of [ELECTRIC, BIG] as const) {
    const w = rich(survey([[IRON, long]])), first = plan(w, { drills: drill === BIG ? 6 : 14, drill } as any);
    const medium = { ...first, poles: first.poles.map((p) => ({ ...p, name: 'medium-electric-pole' })) };
    const half = withStanding(long, asStood(entriesOf({ ...medium, drills: medium.drills.slice(0, 2) })), () => 5000);
    const r = chosen(half, { drills: drill === BIG ? 6 : 14, drill });
    const places = (l: typeof r.plan.poles) => l.map((p) => `${p.x},${p.y}`).sort();
    assert.deepEqual(places(r.plan.poles), places(medium.poles), drill);
    assert.ok(r.plan.poles.every((p) => p.name === 'medium-electric-pole'), drill);
  }
});

/** A dry run on the round patch, through a fake bridge and fake hands. */
async function dryRun(bag: Record<string, number>, surface: string) {
  const ore: [number, number, string][] = [];
  for (let x = -11; x <= 11; x++) for (let y = -11; y <= 11; y++) if (round(x, y)) ore.push([x, y, IRON]);
  const bridge = { raw: async ({ code }: { code: string }) => {
    const args = JSON.parse(/\[==\[(.*?)\]==\]/s.exec(code)![1]!);
    if (code.endsWith(MINE_LOOK)) return { ok: true, result: JSON.stringify({ ore, ents: [], nature: [] }) };
    return { ok: true, result: JSON.stringify(Array.from({ length: args.h }, () => '0'.repeat(args.w))) };
  } };
  const inventory = Object.entries(bag).map(([name, count]) => ({ name, count }));
  const hands = {
    name: 'a1', bridge, closeGui: async () => ({ ok: true }), releaseAll: async () => {},
    self: async () => ({ tick: 1, position: { x: 0, y: 0 }, reach: { build: 10 }, inventory, cursor: null, surface }),
    looks: { map: async (box: object) => ({ ok: true, value: { rect: box } }), richness: async (o: { centroid: object }) => ({ ok: true, value: { position: o.centroid, amount: 5000 } }), memory: { recall: () => undefined } },
  };
  return await buildMine(hands as never, { ...wish, dryRun: true });
}

test('build_mine takes medium poles where the bag has no small ones', async () => {
  const r = await dryRun({ 'medium-electric-pole': 40, 'electric-mining-drill': 14, 'transport-belt': 100 }, 'vulcanus');
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.needs['medium-electric-pole']! > 0);
  assert.equal(r.needs['small-electric-pole'], undefined);
  assert.deepEqual(r.missing, {});
});

test('build_mine with no pole of either kind names both', async () => {
  const r = await dryRun({}, 'vulcanus');
  assert.ok(r.missing['medium-electric-pole']! > 0);
  assert.match(r.notes.join(' '), /not enough poles for this mine.*medium-electric-pole.* or .*small-electric-pole/);
});
