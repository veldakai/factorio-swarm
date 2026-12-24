// Unit: the power routine's layout and pole planning, and the routine against a fake player and fake bridge (no game).
import './skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled } from '../../src/cancel.ts';
import { layouts, polePath, covers, power, missingLine, facingProblem, type PowerHands } from '../../src/routines/power.ts';
import { DIR_NUM, type Proto } from '../../src/build.ts';

const P = (x: number, y: number) => ({ x, y });
const rot = (a: [number, number][]) => a.map(([x, y]) => P(x, y));
const box = (x0: number, y0: number, x1: number, y1: number) => ({ left_top: P(x0, y0), right_bottom: P(x1, y1) });
const pump: Proto = { name: 'offshore-pump', item: 'offshore-pump', supportsDirection: true, box: box(-0.6, -1.05, 0.6, 0.3),
  fluidboxes: [{ production: 'output', conns: [{ positions: rot([[0, 0], [0, 0], [0, 0], [0, 0]]), dir: 'south', flow: 'output' }] }] };
const boiler: Proto = { name: 'boiler', item: 'boiler', supportsDirection: true, box: box(-1.29, -0.79, 1.29, 0.79),
  fluidboxes: [
    { production: 'input', conns: [
      { positions: rot([[-1, 0.5], [-0.5, -1], [1, -0.5], [0.5, 1]]), dir: 'west', flow: 'input-output' },
      { positions: rot([[1, 0.5], [-0.5, 1], [-1, -0.5], [0.5, -1]]), dir: 'east', flow: 'input-output' }] },
    { production: 'output', conns: [{ positions: rot([[0, -0.5], [0.5, 0], [0, 0.5], [-0.5, 0]]), dir: 'north', flow: 'output' }] }] };
const engine: Proto = { name: 'steam-engine', item: 'steam-engine', supportsDirection: true, box: box(-1.25, -2.35, 1.25, 2.35),
  fluidboxes: [{ production: 'input', conns: [
    { positions: rot([[0, 2], [-2, 0], [0, -2], [2, 0]]), dir: 'south', flow: 'input-output' },
    { positions: rot([[0, -2], [2, 0], [0, 2], [-2, 0]]), dir: 'north', flow: 'input-output' }] }] };
const pole: Proto = { name: 'small-electric-pole', item: 'small-electric-pole', supportsDirection: false, box: box(-0.15, -0.15, 0.15, 0.15), fluidboxes: [], supplyArea: 2.5, wireReach: 7.5 };
const all = { pump, boiler, engine };

test('layouts reproduce the arrangement the live game connected (steam reached the engine)', () => {
  const [first] = layouts(all, { position: P(57.5, 29.5), direction: 'south' }, P(70, 27.5), 1, 0);
  assert.deepEqual(first.map((x) => [x.name, x.position.x, x.position.y, x.direction]), [['boiler', 58, 27.5, 'east'], ['steam-engine', 61.5, 27.5, 'east']]);
});

test('a pipe shifts the boiler one tile; two engines chain end to end; none overlap', () => {
  const [one] = layouts(all, { position: P(57.5, 29.5), direction: 'south' }, P(70, 27.5), 1, 1);
  assert.equal(one[0].name, 'pipe');
  assert.deepEqual(one[0].position, P(57.5, 28.5));
  assert.equal(one[1].name, 'boiler');
  const [two] = layouts(all, { position: P(57.5, 29.5), direction: 'south' }, P(70, 27.5), 2, 0);
  const es = two.filter((x) => x.name === 'steam-engine');
  assert.equal(es.length, 2);
  assert.ok(Math.abs(es[1].position.x - es[0].position.x) === 5 && es[1].position.y === es[0].position.y, JSON.stringify(es));
});

test('layouts prefers the one nearest the consumer', () => {
  const west = layouts(all, { position: P(57.5, 29.5), direction: 'south' }, P(40, 27.5), 1, 0)[0];
  const east = layouts(all, { position: P(57.5, 29.5), direction: 'south' }, P(80, 27.5), 1, 0)[0];
  assert.ok(west[1].position.x < 57.5 && east[1].position.x > 57.5, JSON.stringify([west, east]));
});

test('covers: a supply square that only touches a box does not cover it', () => {
  const lab = box(10, 10, 12, 12);
  assert.ok(covers(P(7.5, 11), 2.5, lab) === false); // edge at 10.0 touches
  assert.ok(covers(P(7.75, 11), 2.5, lab)); // overlaps by a quarter tile
});

test('polePath: chain within wire reach, first covers the engine, last covers the consumer', async () => {
  const eng = box(0, 0, 2.5, 4.7), lab = box(30, 0, 32.4, 2.4);
  const chain = (await polePath({ engines: [eng], consumer: lab, keepOut: [eng], supply: 2.5 }, async (t) => t.map(() => true)))!;
  assert.ok(chain && chain.length >= 5, JSON.stringify(chain));
  assert.ok(covers(chain[0], 2.5, eng));
  assert.ok(covers(chain[chain.length - 1], 2.5, lab));
  for (let i = 1; i < chain.length; i++) assert.ok(Math.hypot(chain[i].x - chain[i - 1].x, chain[i].y - chain[i - 1].y) <= 7.4 + 1e-9);
});

test('polePath: nothing free means null; too many poles means null', async () => {
  const eng = box(0, 0, 2.5, 4.7), lab = box(30, 0, 32.4, 2.4);
  assert.equal(await polePath({ engines: [eng], consumer: lab, keepOut: [eng], supply: 2.5 }, async (t) => t.map(() => false)), null);
  assert.equal(await polePath({ engines: [eng], consumer: lab, keepOut: [eng], supply: 2.5, max: 3 }, async (t) => t.map(() => true)), null);
  const ok = await polePath({ engines: [eng], consumer: lab, keepOut: [eng], supply: 2.5, max: 6 }, async (t) => t.map(() => true));
  assert.ok(ok, 'six poles are enough for 30 tiles'); // boundary: the same distance fits in 6
});

// ---- the routine against a fake player ----
const rawProto = (p: Proto) => ({ name: p.name, item: p.item, supports_direction: p.supportsDirection, box: p.box, supply_area: p.supplyArea, wire: p.wireReach,
  fluidboxes: p.fluidboxes.map((f) => ({ production: f.production, conns: f.conns.map((c) => ({ positions: c.positions, dir: DIR_NUM[c.dir], flow: c.flow })) })) });
function world(o: { water?: boolean; have?: Record<string, number>; nearbyThrows?: number; placeFails?: string; powered?: boolean; failAt?: { n: number; entity?: boolean; offset?: boolean }; fuelFails?: boolean; stand?: { name: string; x: number; y: number; dir: number }[]; poweredAfter?: boolean; craftFails?: boolean; blocked?: (name: string, p: { x: number; y: number }) => boolean; poles?: number[][] } = {}) {
  const st = { placed: [] as any[], placeCalls: 0, releases: 0, clears: 0, nearbyCalls: 0, fueled: false, crafted: [] as string[], view: P(50, 28), radii: [] as number[], walks: [] as any[] };
  const bag: Record<string, number> = { ...(o.have ?? { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 8, coal: 20 }) };
  const protoMap: Record<string, Proto> = { 'offshore-pump': pump, boiler, 'steam-engine': engine, 'small-electric-pole': pole };
  const bridge = {
    raw: async (r: any) => {
      const code: string = r.code ?? '';
      if (code.includes('fluidbox_prototypes')) { const names = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]).names as string[]; return { ok: true, result: JSON.stringify(Object.fromEntries(names.filter((n) => protoMap[n]).map((n) => [n, rawProto(protoMap[n])]))) }; }
      if (code.includes("name = 'offshore-pump'")) return { ok: true, result: JSON.stringify(o.water === false ? { spots: [], water: 0 } : { spots: [{ x: 57.5, y: 29.5, dir: 8 }], water: 40 }) };
      if (code.includes('local e = P.selected')) return { ok: true, result: JSON.stringify(o.powered || (o.poweredAfter && st.fueled) ? { name: 'lab', type: 'lab', position: P(40, 27.5), status: 'working' } : {}) };
      if (code.includes('can_place_entity')) { const list = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]).list as { name: string; position: any }[]; return { ok: true, result: JSON.stringify(list.map((c) => (o.blocked?.(c.name, c.position) ? [false, 'tree-01'] : [true, false]))) }; }
      throw new Error('unexpected query ' + code.slice(0, 80));
    },
  };
  const entities: any[] = [...(o.stand ?? []).map((s) => ({ name: s.name, position: P(s.x, s.y), box: box(s.x - 1, s.y - 1, s.x + 1, s.y + 1), direction: s.dir, type: 'x', minable: true, dist: 0 })), { name: 'lab', position: P(40, 27.5), box: box(38.8, 26.3, 41.2, 28.7), direction: 0, type: 'lab', minable: true, dist: 0 },
    ...(o.poles ?? []).map(([x, y]) => ({ name: 'small-electric-pole', position: P(x, y), box: box(x - 0.15, y - 0.15, x + 0.15, y + 0.15), direction: 0, type: 'electric-pole', minable: true, dist: 0 }))];
  const hands = {
    bridge, name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 },
    self: async () => ({ reach: { build: 10, reach: 10, resource: 2.7 }, inventory: Object.entries(bag).map(([name, count]) => ({ name, count })), cursor: null, crafting: [] }),
    craft: async (item: string, n: number) => { if (o.craftFails) return { ok: false, reason: 'missing ingredients' }; bag[item] = (bag[item] ?? 0) + n; st.crafted.push(item + ' x' + n); return { ok: true, queued: n }; },
    view: async () => ({ position: st.view, zoom: 1, render_mode: 'game', density: 2 }),
    toWorld: (s: any) => P(st.view.x + (s.x - 640) / 16, st.view.y + (s.y - 360) / 16),
    nearby: async (r: number, q: any) => {
      if (o.nearbyThrows && ++st.nearbyCalls >= o.nearbyThrows) throw new Error('No manual crafter');
      st.radii.push(r);
      const d = (e: any) => Math.hypot(e.position.x - q.center.x, e.position.y - q.center.y);
      return entities.filter((e) => q.names.includes(e.name) && d(e) < r + 0.1).sort((a, b) => d(a) - d(b)).slice(0, q.limit ?? 200); // nearest first, as the sense
    },
    place: async (name: string, position: any, opts: any) => {
      st.placeCalls++;
      if (o.placeFails) return { ok: false, reason: o.placeFails };
      if (o.failAt && st.placeCalls === o.failAt.n && !o.failAt.offset) {
        const stuck = { name, position, box: box(position.x - 1, position.y - 1, position.x + 1, position.y + 1), direction: 0, type: 'x', minable: true, dist: 0 };
        entities.push(stuck);
        return o.failAt.entity ? { ok: false, reason: 'placed facing north, turning it failed: boom', entity: stuck } : { ok: false, reason: 'not placed (blocked or out of reach)' };
      }
      if (o.failAt?.offset && st.placeCalls === o.failAt.n) position = { x: position.x + 1, y: position.y };
      const e = { name, position, box: box(position.x - 1, position.y - 1, position.x + 1, position.y + 1), direction: DIR_NUM[opts.direction as keyof typeof DIR_NUM], type: 'x', minable: true, dist: 0 };
      entities.push(e); st.placed.push(e);
      return { ok: true, entity: e };
    },
    insertInto: async (_e: unknown, _i: string, n: number) => { if (o.fuelFails) return { ok: false, reason: 'nothing moved' }; st.fueled = true; return { ok: true, moved: n, requested: n }; },
    select: async () => ({ ok: true, screen: P(1, 1) }),
    closeGui: async () => ({ ok: true }),
    clearCursor: async () => { st.clears++; return { ok: true }; },
    releaseAll: async () => { st.releases++; },
    walkTo: async (to: any) => { st.walks.push(to); st.view = to; return { ok: true, position: to }; }, // the screen follows the character
  };
  return { hands: hands as unknown as PowerHands, st };
}
const lab = { name: 'lab', position: P(40, 27.5) };

test('power: a missing item fails before anything is placed', async () => {
  const w = world({ craftFails: true, have: { 'offshore-pump': 1, boiler: 1, 'small-electric-pole': 8, coal: 20 } });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!r.ok && /missing steam-engine: have 0, need 1/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
});

test('power: missing coal does not stop the build: whole plant placed, the coal there is put in, and with none the one next step is named', async () => {
  const none = world({ have: { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 8 } });
  const r0 = await power(none.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r0.ok && r0.powered === false, JSON.stringify(r0));
  assert.deepEqual(r0.placed.slice(0, 3).map((x) => x.name), ['offshore-pump', 'boiler', 'steam-engine']);
  const boilerAt0 = r0.placed.find((x) => x.name === 'boiler')!;
  assert.ok(r0.next!.startsWith('plant built and connected; the boiler has 0 coal: put coal in the boiler at ' + boilerAt0.position.x + ', ' + boilerAt0.position.y), r0.next);
  assert.equal(none.st.fueled, false, 'nothing was inserted');
  // some coal, under the 10 asked (boundary 9): it is all put in and the build goes on to the power check
  const nine = world({ have: { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 8, coal: 9 }, poweredAfter: true });
  const r9 = await power(nine.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r9.ok && r9.powered === undefined && nine.st.fueled && /boiler got 9 coal \(asked 10\)/.test((r9.notes ?? []).join()), JSON.stringify(r9));
  // a piece that cannot be crafted still stops it, before anything is placed
  const part = world({ craftFails: true, have: { 'offshore-pump': 1, boiler: 1, 'small-electric-pole': 8 } });
  const rp = await power(part.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rp.ok && /missing steam-engine/.test(rp.reason) && part.st.placeCalls === 0, JSON.stringify(rp));
});

test('power: a consumer that already works is left alone, even with an empty bag', async () => {
  const w = world({ powered: true, have: {} });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(r.ok && r.placed.length === 0 && r.statuses.lab === 'working', JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
});

test('power: no water in view says so and places nothing', async () => {
  const w = world({ water: false });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!r.ok && /no water in view/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
});

test('power: a place failure is reported with what was placed, the hand is cleared', async () => {
  const w = world({ placeFails: 'not placed (blocked or out of reach): tree in the way' });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!r.ok && /offshore-pump at .*tree in the way/.test(r.reason), JSON.stringify(r));
  assert.ok(w.st.clears >= 1 && w.st.releases >= 1);
});

test('power: a sense that throws mid-run ends as ok false, never a throw', async () => {
  const w = world({ nearbyThrows: 6 });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!r.ok && /No manual crafter/.test(r.reason), JSON.stringify(r));
  assert.ok(w.st.releases >= 1 && w.st.clears >= 1);
  assert.ok(r.placed.length >= 1, 'what was placed is reported');
});

test('power: every stage that fails reports what stands in the world, as it really is', async () => {
  // boiler (2nd piece) placed but the turn failed: recorded with the reason
  const a = world({ failAt: { n: 2, entity: true } });
  const ra = await power(a.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!ra.ok && /boiler at/.test(ra.reason), JSON.stringify(ra));
  assert.deepEqual(ra.placed.map((x) => [x.name, x.state ?? 'ok']), [['offshore-pump', 'ok'], ['boiler', 'placed facing north, turning it failed: boom']]);
  assert.equal(ra.placed[1].direction, 'north', 'the direction is the real one');
  // boiler refused outright: only the pump stands
  const b = world({ failAt: { n: 2 } });
  const rb = await power(b.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rb.ok && rb.placed.map((x) => x.name).join() === 'offshore-pump', JSON.stringify(rb));
  // engine stands one tile off: recorded at its real position, marked, and the routine stops
  const c = world({ failAt: { n: 3, offset: true } });
  const rc = await power(c.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rc.ok && /connections do not line up/.test(rc.reason), JSON.stringify(rc));
  const engine = rc.placed.find((x) => x.name === 'steam-engine')!;
  assert.equal(engine.state, 'not where planned');
  assert.equal(rc.placed.length, 3);
  // fuel fails: everything placed is listed
  const d = world({ fuelFails: true });
  const rd = await power(d.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rd.ok && /fuel:/.test(rd.reason), JSON.stringify(rd));
  assert.deepEqual(rd.placed.map((x) => x.name).slice(0, 3), ['offshore-pump', 'boiler', 'steam-engine']);
  assert.ok(rd.placed.length >= 4 && rd.placed.every((x) => !x.state));
});

test('missingLine: every missing item with how many to craft, in one line, and to call again; poles asked for at 4', () => {
  const bag = (b: Record<string, number>) => (item: string) => b[item] ?? 0;
  const need = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, coal: 10 };
  const line = missingLine(need, bag({ 'offshore-pump': 1, coal: 4, 'small-electric-pole': 1 }), 1)!;
  assert.ok(!line.includes('\n'));
  assert.ok(line.startsWith('missing boiler: have 0, need 1.'), line);
  assert.ok(line.includes('boiler x1, steam-engine x1, coal x6, small-electric-pole x3'), line);
  assert.ok(line.endsWith('Then call setup_power again.'), line);
  assert.equal(missingLine(need, bag({ 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, coal: 10, 'small-electric-pole': 1 }), 1), null, 'one pole is enough to start');
  assert.match(missingLine(need, bag({ 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, coal: 10 }), 0)!, /^missing small-electric-pole: have 0, need at least 1\. .*small-electric-pole x4/);
  assert.equal(missingLine(need, bag({ 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, coal: 10, 'small-electric-pole': 4 }), 4), null);
  assert.match(missingLine(need, bag({ 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, coal: 9, 'small-electric-pole': 4 }), 4)!, /missing coal: have 9, need 10\. Still to craft or collect: coal x1\./);
});

test('facingProblem: the pump keeps the shore facing, the engine counts south as north, a boiler must match, poles have none', () => {
  assert.equal(facingProblem('offshore-pump', 'south', 8), null);
  assert.match(facingProblem('offshore-pump', 'south', 0)!, /took the facing north from the shore, not south/);
  assert.equal(facingProblem('steam-engine', 'south', 0), null);
  assert.equal(facingProblem('steam-engine', 'west', 4), null);
  assert.match(facingProblem('steam-engine', 'north', 4)!, /faces east, not north/);
  assert.equal(facingProblem('boiler', 'east', 4), null);
  assert.match(facingProblem('boiler', 'east', 12)!, /faces west, not east/);
  assert.equal(facingProblem('small-electric-pole', 'north', 8), null);
});

test('power: an engine is placed facing north or east only; the pump gets the shore facing', async () => {
  {
    const w = world();
    const calls: [string, string | undefined][] = [];
    const orig = (w.hands as any).place;
    (w.hands as any).place = (n: string, p: any, o: any) => { calls.push([n, o?.direction]); return orig(n, p, o); };
    const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
    assert.ok(r.placed.length >= 3, JSON.stringify(r));
    for (const [n, d] of calls) if (n === 'steam-engine') assert.ok(d === 'north' || d === 'east', 'engine asked ' + d);
    assert.equal(calls.find(([n]) => n === 'offshore-pump')![1], 'south');
  }
});

test('power: far from water it uses the shore look, walks to the stand tile and builds; the look is asked at most twice', async () => {
  const o = { water: false } as NonNullable<Parameters<typeof world>[0]>;
  const w = world(o);
  const walked: any[] = [];
  (w.hands as any).walkTo = async (to: any) => { walked.push(to); o.water = true; return { ok: true, position: to }; };
  const asked: any[] = [];
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5, lookShore: async (near) => { asked.push(near); return { ok: true, spots: [{ position: P(57.5, 29.5), direction: 'south', stand: P(57.5, 27.5) }] }; } });
  assert.equal(asked.length, 1);
  assert.deepEqual(walked, [P(57.5, 27.5)]);
  assert.ok(r.placed.length >= 3 && r.placed[0].name === 'offshore-pump', JSON.stringify(r));
  // the walk never brings water into view: two looks, then the reason
  const dry = world({ water: false });
  let n = 0;
  const rd = await power(dry.hands, { consumer: lab, maxSeconds: 5, lookShore: async () => { n++; return { ok: true, spots: [{ position: P(1.5, 1.5), direction: 'south', stand: P(1.5, -0.5) }] }; } });
  assert.equal(n, 2);
  assert.ok(!rd.ok && /no water in view or charted near/.test(rd.reason) && dry.st.placeCalls === 0, JSON.stringify(rd));
  // the look finds nothing: the reason, one look
  let m = 0;
  const rn = await power(world({ water: false }).hands, { consumer: lab, maxSeconds: 5, lookShore: async () => { m++; return { ok: true, spots: [] }; } });
  assert.ok(!rn.ok && m === 1);
  // the walk fails: its reason, nothing placed
  const wf = world({ water: false });
  (wf.hands as any).walkTo = async () => ({ ok: false, reason: 'no path (water)' });
  const rw = await power(wf.hands, { consumer: lab, maxSeconds: 5, lookShore: async () => ({ ok: true, spots: [{ position: P(1.5, 1.5), direction: 'south', stand: P(1.5, -0.5) }] }) });
  assert.ok(!rw.ok && /walking to the shore at .*no path/.test(rw.reason) && wf.st.placeCalls === 0, JSON.stringify(rw));
});

test('power: a shore search gets min(45 s, time left), the crafting wait and every walk come off it, and it is not started with under 3 s left', async () => {
  const spot = { position: P(1.5, 1.5), direction: 'south' as const, stand: P(1.5, -0.5) };
  const noBoiler = { 'offshore-pump': 1, 'steam-engine': 1, 'small-electric-pole': 8, coal: 20 }; // the routine hand-crafts the boiler: 8 s on the fake clock
  /** One call on a clock that only moves when the hands spend time: craftMs per craft, walkMs per walk. Returns the budgets the searches were given. */
  const searches = async (maxSeconds: number, craftMs: number, walkMs: number, spots: typeof spot[]) => {
    let clock = 0;
    const budgets: number[] = [];
    const w = world({ water: false, have: noBoiler });
    const craft = (w.hands as any).craft;
    (w.hands as any).craft = async (...a: any[]) => { clock += craftMs; return craft(...a); };
    (w.hands as any).walkTo = async (to: any) => { clock += walkMs; return { ok: true, position: to }; };
    const r = await power(w.hands, { consumer: lab, maxSeconds, now: () => clock, lookShore: async (_n, ms) => { budgets.push(ms); return { ok: true as const, spots }; } });
    return { budgets, r };
  };
  assert.deepEqual((await searches(130, 8000, 0, [])).budgets, [45000], 'capped at 45 s');
  assert.deepEqual((await searches(20, 8000, 0, [])).budgets, [12000], 'the crafting wait comes off the time left');
  assert.deepEqual((await searches(11, 8000, 0, [])).budgets, [3000], 'exactly 3 s left: the search is started');
  const late = await searches(10.9, 8000, 0, []);
  assert.deepEqual(late.budgets, []);
  assert.ok(!late.r.ok && /out of time after 8 s while looking for a shore\. Built: nothing/.test(late.r.reason), JSON.stringify(late.r));
  assert.deepEqual((await searches(30, 8000, 5000, [spot])).budgets, [22000, 17000], 'the walk to the first shore comes off the second search');
});

test('power: a slow walk ends before the cap in a partial result that says what is built and missing; a walk is given the time left', async () => {
  let clock = 0;
  const o = { water: false } as NonNullable<Parameters<typeof world>[0]>;
  const w = world(o);
  const limits: number[] = [];
  (w.hands as any).walkTo = async (to: any, _tol: number, timeoutMs: number) => { limits.push(timeoutMs); clock += 100_000; o.water = true; return { ok: true, position: to }; }; // a long way
  const r = await power(w.hands, { consumer: lab, maxSeconds: 100, now: () => clock, lookShore: async () => ({ ok: true, spots: [{ position: P(57.5, 29.5), direction: 'south', stand: P(57.5, 27.5) }] }) });
  assert.deepEqual(limits, [60000]); // at most 60 s, never more than the time left
  assert.ok(!r.ok && /out of time after 100 s while looking for a shore\. Built: nothing\. Missing: offshore-pump, boiler, steam-engine, small-electric-pole\. Call setup_power again\./.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
  assert.ok(w.st.releases >= 1 && w.st.clears >= 1);
  // the walk is cut off by its limit at the cap: the partial result, no further walk
  let c2 = 0;
  const w2 = world({ water: false });
  const lim2: number[] = [];
  (w2.hands as any).walkTo = async (_to: any, _t: number, ms: number) => { lim2.push(ms); c2 += 100_000; return { ok: false, reason: 'timeout' }; };
  const r2 = await power(w2.hands, { consumer: lab, maxSeconds: 100, now: () => c2, lookShore: async () => ({ ok: true, spots: [{ position: P(1.5, 1.5), direction: 'south', stand: P(1.5, -0.5) }] }) });
  assert.deepEqual(lim2, [60000]);
  assert.ok(!r2.ok && /out of time after 100 s while walking to the shore/.test(r2.reason), JSON.stringify(r2));
  // part built: the fuel walk runs out of time
  let c3 = 0;
  const w3 = world();
  const pl = (w3.hands as any).place;
  (w3.hands as any).place = async (...a: any[]) => { c3 += 1000; return pl(...a); };
  (w3.hands as any).self = async () => ({ position: P(49.4, 31), reach: { build: 10, reach: 10, resource: 2.7 }, inventory: [{ name: 'offshore-pump', count: 1 }, { name: 'boiler', count: 1 }, { name: 'steam-engine', count: 1 }, { name: 'small-electric-pole', count: 8 }, { name: 'coal', count: 20 }], cursor: null });
  (w3.hands as any).walkTo = async () => { c3 += 50_000; return { ok: true, position: P(0, 0) }; };
  const r3 = await power(w3.hands, { consumer: lab, maxSeconds: 52, now: () => c3 });
  assert.ok(!r3.ok && /out of time .* while (walking back to the boiler|fuelling the boiler)\. Standing: offshore-pump at [-\d.,]+, boiler at .*Remaining: fuel in the boiler\. Call setup_power again: it continues from what stands\./.test(r3.reason), JSON.stringify(r3));
  assert.ok(!/finish by hand|do not call setup_power/i.test(r3.reason), r3.reason);
  // fuelled, then the status looks run out of time
  c3 = 0;
  const r4 = await power(w3.hands, { consumer: lab, maxSeconds: 60, now: () => c3 });
  assert.ok(!r4.ok && /out of time .* while checking power .*everything is built and fuelled\. Standing: .*Remaining: nothing\. Call setup_power again: it continues from what stands\./.test(r4.reason), JSON.stringify(r4));
  // a partial result tells the model to call setup_power again (it continues from what stands), never to finish by hand
  assert.ok(!/do not call setup_power|by hand/i.test(r3.reason + r4.reason));
});

test('power: a shore in view with no way on foot to any stand tile is not chosen; the search is asked near the lab and its advice is the reason', async () => {
  const w = world({ water: true });
  const asked: any[] = [], tried: any[] = [];
  const r = await power(w.hands, {
    consumer: lab, maxSeconds: 5,
    reach: async (s) => { tried.push(s); return null; },
    lookShore: async (near) => { asked.push(near); return { ok: true, spots: [], advice: 'no water charted within 150 tiles of 41,12: walk east, then look_shore again' }; },
  });
  assert.ok(tried.length >= 1, 'every stand tile is tested');
  assert.deepEqual(asked, [lab.position]);
  assert.ok(!r.ok && /^no water in view or charted near: no water charted within 150 tiles/.test(r.reason) && w.st.placeCalls === 0, JSON.stringify(r));
  const failed = await power(world({ water: true }).hands, { consumer: lab, maxSeconds: 5, reach: async () => null, lookShore: async () => ({ ok: false, reason: 'map would not open' }) });
  assert.ok(!failed.ok && /map would not open/.test(failed.reason));
});

test('power: with a way to the stand tile the shore in view is used and the search is not asked', async () => {
  const w = world({ water: true });
  let asked = 0;
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5, reach: async () => 7, lookShore: async () => { asked++; return { ok: true, spots: [] }; } });
  assert.equal(asked, 0);
  assert.ok(w.st.placeCalls > 0, JSON.stringify(r));
});

// ---- setup_power continues what stands ----
const pumpAt = { name: 'offshore-pump', x: 57.5, y: 29.5, dir: 8 };
const boilerAt = { name: 'boiler', x: 57, y: 27.5, dir: 12 };
const engineAt = { name: 'steam-engine', x: 53.5, y: 27.5, dir: 4 };
const polesAt = [{ name: 'small-electric-pole', x: 49.5, y: 27.5, dir: 0 }, { name: 'small-electric-pole', x: 42.5, y: 27.5, dir: 0 }];

test('power: a standing pump and boiler are kept: only the engine and the poles are built, from what the bag holds', async () => {
  const w = world({ stand: [pumpAt, boilerAt], have: { 'steam-engine': 1, 'small-electric-pole': 8, coal: 20 }, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.placed.map((x) => x.name), ['steam-engine', 'small-electric-pole', 'small-electric-pole']);
  assert.deepEqual((r.standing ?? []).map((x) => x.name), ['offshore-pump', 'boiler']);
  assert.equal(w.st.placed.filter((x) => x.name === 'boiler' || x.name === 'offshore-pump').length, 0, 'no second boiler or pump');
});

test('power: a full standing plant is only fuelled and checked', async () => {
  const w = world({ stand: [pumpAt, boilerAt, engineAt, ...polesAt], have: { coal: 20 }, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
  assert.equal(r.placed.length, 0);
  assert.equal(r.standing?.length, 3, 'pump, boiler, engine; the standing poles already reach the lab');
  assert.ok(w.st.fueled);
});

test('power: a boiler that does not join the pump is named with where it stands and what to do; nothing is built', async () => {
  const w = world({ stand: [pumpAt, { name: 'boiler', x: 60.5, y: 31.5, dir: 0 }] });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!r.ok && /the boiler at 60\.5,31\.5 facing north does not join the pump at 57\.5,29\.5 \(at 57,27\.5 facing west it would join\)\. Pick it up/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
});

test('power: small parts the bag lacks are hand-crafted first and said so; a failed craft is reported as one line with counts', async () => {
  const w = world({ have: { 'offshore-pump': 1, boiler: 0, 'steam-engine': 1, coal: 20 }, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.crafted?.includes('boiler x1') && r.crafted.some((c) => c.startsWith('small-electric-pole')), JSON.stringify(r.crafted));
  const f = world({ have: { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, coal: 20 }, craftFails: true });
  const rf = await power(f.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rf.ok && /missing small-electric-pole: have 0, need at least 1\. Still to craft or collect: small-electric-pole x4\. Could not craft: small-electric-pole: missing ingredients\. Then call setup_power again\./.test(rf.reason), JSON.stringify(rf));
  assert.equal(f.st.placeCalls, 0);
});

test('power: a second call on a powered plant changes nothing and says so', async () => {
  const w = world({ powered: true, stand: [pumpAt, boilerAt, engineAt, ...polesAt], have: {} });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(r.ok && w.st.placeCalls === 0 && /nothing built, nothing changed/.test((r.notes ?? []).join()), JSON.stringify(r));
});

test('polePath: standing poles joined to an engine are used; only the rest of the way is new', async () => {
  const eng = box(0, 0, 2.5, 4.7), lab2 = box(30, 0, 32.4, 2.4);
  const ex = [P(4.5, 2), P(11.5, 2)];
  const chain = (await polePath({ engines: [eng], consumer: lab2, keepOut: [eng], supply: 2.5, existing: ex }, async (t) => t.map(() => true)))!;
  assert.ok(chain.length >= 3 && chain.length <= 4 && Math.hypot(chain[0].x - 11.5, chain[0].y - 2) <= 7.4, JSON.stringify(chain));
  assert.deepEqual(await polePath({ engines: [eng], consumer: lab2, keepOut: [eng], supply: 2.5, existing: [P(4.5, 2), P(11.5, 2), P(18.5, 2), P(25.5, 2), P(30.5, 2)] }, async (t) => t.map(() => true)), []);
});

// ---- the plant is found only from what the agent remembers, sees, or the map look showed ----
const farPump = { name: 'offshore-pump', x: 102.5, y: 29.5, dir: 8 }; // 45 tiles east of the lab: off the screen (the box ends at x 90)
const farBoiler = { name: 'boiler', x: 102, y: 27.5, dir: 12 };
const farEngine = { name: 'steam-engine', x: 98.5, y: 27.5, dir: 4 };
const KIT = { 'offshore-pump': 1, boiler: 1, 'steam-engine': 1, 'small-electric-pole': 20, coal: 20 };

test('power: a pump nobody told of and the screen does not show is not found: a fresh plant is planned and no wide read is made', async () => {
  const w = world({ stand: [farPump, farBoiler], have: KIT, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.placed.slice(0, 2).map((x) => x.name), ['offshore-pump', 'boiler'], 'a whole new plant');
  assert.equal(r.standing, undefined);
  assert.ok(w.st.radii.every((x) => x < 60), 'only screen-sized reads: ' + w.st.radii.join());
  assert.ok(w.st.walks.every((x) => x.x < 90), 'it never walked to the far pump');
});

test('power: a remembered pump is walked to, the plant read from the screen there, and continued', async () => {
  const w = world({ stand: [farPump, farBoiler], have: KIT, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20, remembered: [{ name: 'offshore-pump', position: P(102.5, 29.5) }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(w.st.walks[0], P(102.5, 29.5), 'it walked to the remembered pump first');
  assert.deepEqual(r.placed.map((x) => x.name)[0], 'steam-engine');
  assert.ok(!r.placed.some((x) => x.name === 'offshore-pump' || x.name === 'boiler'), 'no second pump or boiler');
  assert.deepEqual((r.standing ?? []).map((x) => x.name), ['offshore-pump', 'boiler']);
  // a remembered boiler leads to the pump beside it; a remembered piece that is gone says so and a fresh plant follows
  const b = world({ stand: [farPump, farBoiler], have: KIT, poweredAfter: true });
  const rb = await power(b.hands, { consumer: lab, maxSeconds: 20, remembered: [{ name: 'boiler', position: P(102, 27.5) }] });
  assert.ok(rb.ok && !rb.placed.some((x) => x.name === 'offshore-pump'), JSON.stringify(rb));
  const gone = world({ have: KIT, poweredAfter: true });
  const rg = await power(gone.hands, { consumer: lab, maxSeconds: 20, remembered: [{ name: 'offshore-pump', position: P(102.5, 29.5) }] });
  assert.ok(rg.ok && rg.placed[0].name === 'offshore-pump' && /offshore-pump at 102\.5,29\.5 is no longer there/.test((rg.notes ?? []).join()), JSON.stringify(rg));
});

test('power: more than 150 poles near the lab do not hide the pump; a read that hits its limit says so and builds nothing', async () => {
  const poles: number[][] = [];
  for (let i = 0; i < 200; i++) poles.push([12 + (i % 100) * 0.7, i < 100 ? 40.5 : 41.5]);
  const w = world({ stand: [pumpAt, boilerAt], have: { 'steam-engine': 1, 'small-electric-pole': 8, coal: 20 }, poles, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok && !r.placed.some((x) => x.name === 'offshore-pump' || x.name === 'boiler'), JSON.stringify(r));
  assert.deepEqual((r.standing ?? []).map((x) => x.name), ['offshore-pump', 'boiler']);
  const many: number[][] = [];
  for (let i = 0; i < 400; i++) many.push([12 + (i % 100) * 0.7, 36.5 + Math.floor(i / 100)]);
  const m = world({ stand: [pumpAt, boilerAt], have: KIT, poles: many });
  const rm = await power(m.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rm.ok && /hit its limit of 300 poles and pipes/.test(rm.reason) && m.st.placeCalls === 0, JSON.stringify(rm));
});

test('power: 50 entities in the off-screen corners neither trigger the limit nor hide the pump on screen', async () => {
  // the view is 80 x 45 tiles round (50, 28): x 10..90, y 5.5..50.5; the circle round it reaches x 1..99 and y -4..60
  const corners: { name: string; x: number; y: number; dir: number }[] = [];
  for (let i = 0; i < 60; i++) corners.push({ name: 'boiler', x: i < 30 ? 2 + (i % 5) * 0.7 : 96 + (i % 5) * 0.7, y: i % 2 ? -3 : 58, dir: 0 }); // 60 boilers (the limit is 50) in the corners, outside the box
  const w = world({ stand: [...corners, pumpAt, boilerAt], have: { 'steam-engine': 1, 'small-electric-pole': 8, coal: 20 }, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok && !r.placed.some((x) => x.name === 'offshore-pump' || x.name === 'boiler'), JSON.stringify(r));
  assert.deepEqual((r.standing ?? []).map((x) => x.name), ['offshore-pump', 'boiler']);
  const w2 = world({ stand: [...corners, pumpAt, boilerAt], have: KIT });
  const asked: number[] = [];
  const inner = w2.hands.nearby;
  (w2.hands as any).nearby = async (rad: number, q: any) => { if (q.limit > 1) asked.push(q.limit); return inner(rad, q); };
  await power(w2.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(asked.length > 0 && asked.every((l) => l > 300), 'the sense is asked for more than the in-box limit: ' + asked);
});

test('power: a pump with no layout falls through to the next, then a fresh shore; a failure names each pump and why', async () => {
  const near = { name: 'offshore-pump', x: 45.5, y: 29.5, dir: 8 };
  const blockWest = (name: string, p: { x: number }) => name !== 'offshore-pump' && name !== 'small-electric-pole' && p.x < 52;
  const w = world({ stand: [near, pumpAt, boilerAt], have: { 'steam-engine': 1, 'small-electric-pole': 8, coal: 20 }, blocked: blockWest, poweredAfter: true });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual((r.standing ?? []).map((x) => [x.name, x.position.x]), [['offshore-pump', 57.5], ['boiler', 57]], 'the second pump was used');
  const both = world({ stand: [near, pumpAt, boilerAt], have: KIT, blocked: (name: string) => name !== 'offshore-pump' && name !== 'small-electric-pole' });
  const rb = await power(both.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!rb.ok && /offshore-pump at 45\.5,29\.5: no layout fits.*offshore-pump at 57\.5,29\.5: no layout fits.*No other shore/.test(rb.reason), JSON.stringify(rb));
  assert.equal(both.st.placeCalls, 0);
});

test('power: a stray piece that blocks the layout is named with its position; one that does not is ignored with a note', async () => {
  const stray = { name: 'boiler', x: 56.5, y: 27.5, dir: 0 };
  const w = world({ stand: [pumpAt, stray], have: KIT, blocked: (name, p) => name !== 'offshore-pump' && name !== 'small-electric-pole' && Math.hypot(p.x - 56.5, p.y - 27.5) < 6 });
  const r = await power(w.hands, { consumer: lab, maxSeconds: 5 });
  assert.ok(!r.ok && /pick up the boiler at 56\.5,27\.5/.test(r.reason), JSON.stringify(r));
  assert.equal(w.st.placeCalls, 0);
  const ok = world({ stand: [pumpAt, boilerAt, engineAt, ...polesAt, { name: 'boiler', x: 60.5, y: 31.5, dir: 0 }], have: { coal: 20 }, poweredAfter: true });
  const rk = await power(ok.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(rk.ok && ok.st.placeCalls === 0 && /unused: the boiler at 60\.5,31\.5/.test((rk.notes ?? []).join()), JSON.stringify(rk));
});

test('power: stopped while a piece goes down: nothing more is built, that piece is reported, and the next call goes on from there', async () => {
  const w = world({ poweredAfter: true });
  const ctl = new AbortController();
  const place = w.hands.place;
  const hands = { ...w.hands, place: async (...a: Parameters<typeof place>) => { const r = await place(...a); if (w.st.placeCalls === 2) { ctl.abort(new Cancelled('chat')); throw new Cancelled('chat'); } return r; } } as PowerHands; // the click was sent, the look after it was cut off
  const r = await power(hands, { consumer: lab, maxSeconds: 20, signal: ctl.signal });
  assert.ok(!r.ok && r.interrupted === 'chat', JSON.stringify(r));
  assert.match(r.reason, /^stopped: a chat line is waiting\. Standing: offshore-pump at .*, boiler at .*Remaining: steam-engine at .*fuel in the boiler\. Call setup_power again/);
  assert.deepEqual(r.placed.map((x) => x.name), ['offshore-pump', 'boiler']);
  assert.equal(w.st.placeCalls, 2);
  const again = await power(w.hands, { consumer: lab, maxSeconds: 20 });
  assert.ok(again.ok, JSON.stringify(again));
  assert.deepEqual((again.standing ?? []).map((x) => x.name), ['offshore-pump', 'boiler']);
});

test('power: stopped while it waits for power: it ends at once', async () => {
  const w = world();
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new Cancelled('timeout')), 300);
  const t0 = Date.now();
  const r = await power(w.hands, { consumer: lab, maxSeconds: 20, signal: ctl.signal });
  assert.ok(!r.ok && r.interrupted === 'timeout', JSON.stringify(r));
  assert.ok(Date.now() - t0 < 600, String(Date.now() - t0));
});
