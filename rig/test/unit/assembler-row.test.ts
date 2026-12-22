// Unit: the row of assembling machines as a plan (no game): nothing overlaps, every inserter takes and drops where it should, everything has
// power, and the ingredients keep to a lane each. Then its numbers, the place with its belts and poles, and the routine on a fake world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAssemblers, layoutRow, MAX_LABS, MAX_MACHINES, MAX_REPEATS, placeRow, poleLine, rowRates, tilesOf, type Feed, type RowHands, type RowLayout, type RowOptions, type ClaimGround, type RowRect, type RowSpec, type RowSurvey, type Source } from '../../src/routines/assembler-row.ts';
import { Cancelled } from '../../src/cancel.ts';
import { DIR_NUM, DIRS, dirOf, opposite, tileOf, turn, vec, type Dir } from '../../src/build.ts';
import { groundOf, mark, TAKEN, UNKNOWN } from '../../src/routines/belt-route.ts';
import { Memory } from '../../src/memory.ts';
import type { PlanEntry } from '../../src/routines/build-plan.ts';

type P = { x: number; y: number };
const key = (p: P) => Math.round(p.x * 10) / 10 + ',' + Math.round(p.y * 10) / 10;
const step = (p: P, d: Dir, n = 1): P => ({ x: p.x + n * vec(d).x, y: p.y + n * vec(d).y });
const M = 'assembling-machine-1';
const FEEDS: { feeds: Feed[]; joined?: boolean }[] = [{ feeds: ['belt'] }, { feeds: ['chest'] }, { feeds: ['belt', 'belt'] }, { feeds: ['belt', 'belt'], joined: true }, { feeds: ['belt', 'chest'] }, { feeds: ['chest', 'belt'] }, { feeds: ['chest', 'chest'] },
  { feeds: ['belt', 'belt', 'belt'] }, { feeds: ['belt', 'belt', 'belt'], joined: true }, { feeds: ['chest', 'belt', 'chest'] }, { feeds: ['chest', 'chest', 'chest'] }];
const every: RowSpec[] = [];
for (let machines = 1; machines <= MAX_MACHINES; machines++) for (const [i, f] of FEEDS.entries()) for (const [j, output] of (['belt', 'chest', 'labs'] as const).entries()) for (const grows of DIRS) for (const side of ['left', 'right'] as const)
  every.push({ recipe: 'x', machine: M, machines, ...f, swap: (machines + i) % 2 === 1, handsIn: 1 + (machines + j) % 2, handsOut: 1 + (i + j) % 2, output, ...(output === 'labs' ? { labs: Math.min(MAX_LABS, 1 + (machines * 5 + i) % (2 * machines)) } : {}), grows, side });

/** What stands on each tile, checked for overlaps on the way. */
function grid(l: RowLayout, why: string): Map<string, PlanEntry> {
  const m = new Map<string, PlanEntry>();
  for (const e of l.entries) for (const t of tilesOf({ ...e, x: e.x + 0.5, y: e.y + 0.5 })) { assert.ok(!m.has(key(t)), why + ': overlap at ' + key(t)); m.set(key(t), e); }
  return m;
}
/** The lane (seen along the belt) that something coming from the side "from" lands on: a side belt fills the near one, an inserter the far one. */
const lane = (runs: Dir, from: Dir, how: 'belt' | 'hand') => { const near = from === turn(runs, 3) ? 'left' : 'right'; return how === 'belt' ? near : near === 'left' ? 'right' : 'left'; };

test('every size, feed, output, direction and side: no overlaps, each inserter works between the right two things, all powered by one network', () => {
  assert.equal(every.length, 12 * 11 * 3 * 8);
  for (const s of every) {
    const why = JSON.stringify(s), l = layoutRow(s), g = grid(l, why), at = (p: P) => g.get(key(p));
    const input = new Set(l.input.map(key)), second = new Set(l.second.map(key)), used = new Set<string>();
    const hand = (p: P, name: string, reach = 1) => { const e = at(p)!; assert.equal(e?.name, name, why); used.add(key(p)); return { from: step(p, e.direction!, reach), to: step(p, opposite(e.direction!), reach) }; };
    assert.equal(l.machines.length, s.machines, why);
    for (const m of l.machines) {
      const machine = at(m.position)!;
      assert.deepEqual([machine.name, machine.recipe], [M, 'x'], why);
      const third = s.feeds.length === 3, plain = third ? m.inputs.slice(0, 1) : m.inputs;
      assert.equal(plain.length, third ? 1 : s.handsIn, why);
      for (const p of plain) { const e = hand(p, 'inserter'); assert.ok(input.has(key(e.from)) && at(e.to) === machine, why + ': input'); }
      if (third) { const e = hand(m.inputs[1], 'long-handed-inserter', 2); assert.ok(second.has(key(e.from)) && at(e.to) === machine, why + ': third input'); }
      assert.equal(m.outputs.length, s.handsOut, why);
      for (const p of m.outputs) { const e = hand(p, 'inserter'); assert.ok(at(e.from) === machine && at(e.to)?.name === (s.output === 'chest' ? 'wooden-chest' : 'transport-belt') && !input.has(key(e.to)), why + ': output'); }
    }
    for (const f of l.feeds) if ('chest' in f) { const e = hand(f.inserter, 'inserter'); assert.ok(at(e.from)?.name === 'wooden-chest' && key(e.from) === key(f.chest) && at(e.to)?.name === 'transport-belt', why + ': chest'); }
    assert.equal(l.labs.length, s.labs ?? 0, why);
    l.labs.forEach((x, k) => { const e = hand(x.inserter, 'inserter'), from = at(e.from)!; assert.ok(at(e.to) === at(x.position) && at(x.position)!.name === 'lab' && (k < s.machines ? from.name === 'transport-belt' : from === at(l.labs[k - s.machines].position)), why + ': lab ' + k); });
    assert.equal(used.size, l.entries.filter((e) => /inserter$/.test(e.name)).length, why + ': no inserter without a job');
    const poles = l.entries.filter((e) => e.name === 'small-electric-pole');
    for (const e of l.entries) if (/inserter$|machine|lab/.test(e.name)) assert.ok(tilesOf({ ...e, x: e.x + 0.5, y: e.y + 0.5 }).some((t) => poles.some((p) => Math.abs(p.x - t.x) <= 2 && Math.abs(p.y - t.y) <= 2)), why + ': power at ' + key(e));
    const joined = [poles[0]];
    for (let k = 0; k < joined.length; k++) for (const p of poles) if (!joined.includes(p) && Math.hypot(p.x - joined[k].x, p.y - joined[k].y) <= 7.4) joined.push(p);
    assert.equal(joined.length, poles.length, why + ': one network');
    for (const p of l.keepFree) assert.ok(!g.has(key(p)), why + ': a dead end points at ' + key(p));
  }
});

test('lanes: two ingredients never share one, and a second science pack comes on the lane the machines leave free', () => {
  for (const s of every) {
    const why = JSON.stringify(s), l = layoutRow(s), g = grid(l, why);
    for (const list of [l.input, l.second]) list.forEach((p, k) => { assert.equal(g.get(key(p))!.direction, s.grows, why); if (k) assert.equal(key(step(list[k - 1], s.grows)), key(p), why); });
    assert.equal(key(l.input[0]), '0,0', why);
    for (const f of l.feeds) if ('belt' in f) { const to = step(f.belt.position, f.belt.direction); assert.ok(!g.has(key(f.belt.position)) && [key(l.input[0]), key(l.second[0] ?? { x: 99, y: 99 })].includes(key(to)), why + ': the feed runs into the row'); }
    if (s.feeds.length > 1 && !s.joined) {
      const lanes = l.feeds.slice(0, 2).map((f) => ('belt' in f ? lane(s.grows, opposite(f.belt.direction), 'belt') : lane(s.grows, g.get(key(step(f.inserter, opposite(g.get(key(f.inserter))!.direction!))))! && g.get(key(f.inserter))!.direction!, 'hand')));
      assert.notEqual(lanes[0], lanes[1], why);
      const behind = g.get(key(step({ x: 0, y: 0 }, opposite(s.grows))));
      assert.deepEqual([behind?.name, behind?.direction], ['transport-belt', s.grows], why + ': a stub keeps the start straight');
    }
    if (!l.end) { assert.equal(s.output, 'chest'); continue; }
    assert.equal(l.end.direction, opposite(s.grows), why);
    if (l.packs) {
      const into = step(l.packs.position, l.packs.direction), on = g.get(key(into))!, back = g.get(key(step(into, s.grows)))!;
      assert.deepEqual([on.name, on.direction, back.name, back.direction], ['transport-belt', opposite(s.grows), 'transport-belt', opposite(s.grows)], why);
      const out = g.get(key(l.machines[0].outputs[0]))!;
      assert.notEqual(lane(on.direction!, opposite(l.packs.direction), 'belt'), lane(on.direction!, out.direction!, 'hand'), why);
    }
  }
});

test('a longer row keeps every part of the shorter one and the end of its output belt', () => {
  for (const s of every.filter((x) => x.machines <= MAX_MACHINES - 2 && x.output !== 'labs')) {
    const a = layoutRow(s), b = layoutRow({ ...s, machines: s.machines + 2 }), all = new Set(b.entries.map((e) => JSON.stringify(e)));
    for (const e of a.entries) assert.ok(all.has(JSON.stringify(e)), JSON.stringify(s));
    assert.deepEqual(a.end, b.end);
  }
});

test('limits: 1 and 12 machines, 1 and 10 labs and two labs a machine pass, one more or less does not', () => {
  const s: RowSpec = { recipe: 'x', machine: M, machines: 5, feeds: ['belt'], handsIn: 1, handsOut: 1, output: 'labs', labs: 10, grows: 'east', side: 'right' };
  assert.equal(layoutRow(s).labs.length, 10);
  for (const machines of [0, 13, 1.5]) assert.throws(() => layoutRow({ ...s, output: 'belt', machines }), /from 1 to 12/);
  assert.throws(() => layoutRow({ ...s, machines: 12, labs: 11 }), /from 1 to 10/);
  assert.throws(() => layoutRow({ ...s, labs: 0 }), /from 1 to 10/);
  assert.throws(() => layoutRow({ ...s, machines: 4, labs: 9 }), /from 1 to 8/);
});

// ---------- the numbers ----------

const GEAR = { speed: 0.5, energy: 0.5, ingredients: [{ name: 'iron-plate', amount: 2 }], products: [{ name: 'iron-gear-wheel', amount: 1 }] };
const RED = { speed: 0.5, energy: 5, ingredients: [{ name: 'copper-plate', amount: 1 }, { name: 'iron-gear-wheel', amount: 1 }], products: [{ name: 'automation-science-pack', amount: 1 }] };
test('rates: what the inserters can carry counts, not only the machines; a chest feeds at the speed of its inserter', () => {
  assert.deepEqual(rowRates(GEAR, 3, ['belt']), { perMinute: 144, needs: [{ name: 'iron-plate', perMinute: 288 }], limit: 'inserters', handsIn: 2, handsOut: 2 });
  assert.deepEqual(rowRates(RED, 10, ['belt', 'belt']), { perMinute: 60, needs: [{ name: 'copper-plate', perMinute: 60 }, { name: 'iron-gear-wheel', perMinute: 60 }], limit: 'machines', handsIn: 1, handsOut: 1 });
  const chest = rowRates(RED, 10, ['belt', 'chest']);
  assert.deepEqual([chest.perMinute, chest.limit], [48, 'chest inserter']);
  assert.deepEqual([rowRates(GEAR, 12, ['belt']).perMinute, rowRates(GEAR, 12, ['belt']).limit], [450, 'belt lane']);
  const inserter = { speed: 0.5, energy: 0.5, ingredients: ['a', 'b', 'c'].map((name) => ({ name, amount: 1 })), products: [{ name: 'inserter', amount: 1 }] };
  assert.deepEqual([rowRates(inserter, 1, ['belt', 'belt', 'belt']).perMinute, rowRates(inserter, 1, ['belt', 'belt', 'belt']).limit], [24, 'inserters']);
});

// ---------- the place ----------

const END = (x: number, y: number, direction: Dir) => ({ position: { x, y }, direction });
const land = (ends: Source[], taken: P[] = []): RowSurvey => {
  const ground = groundOf(-80, -80, 160, 160);
  for (const t of taken) mark(ground, t, TAKEN);
  for (const e of ends) if (e !== 'chest') { for (let k = 0; k < 4; k++) mark(ground, tileOf(step(e.position, opposite(e.direction), k)), TAKEN); mark(ground, tileOf(step(e.position, e.direction)), TAKEN); }
  return { ground, entities: [] };
};
const spec = (o: Partial<RowSpec> = {}): RowSpec => ({ recipe: 'x', machine: M, machines: 6, feeds: ['belt', 'belt'], handsIn: 1, handsOut: 1, output: 'belt', grows: 'east', side: 'right', ...o });
/** Follows belts and underground pairs from a tile until they leave the list. */
const follow = (list: PlanEntry[], from: P): P => { const m = new Map(list.map((e) => [key(e), e])); let p = from; for (let k = 0; k < 400; k++) { const e = m.get(key(p)); if (!e) return p; p = step(p, e.direction!); if (e.underground === 'input') while (m.get(key(p))?.underground !== 'output') p = step(p, e.direction!); } throw new Error('a loop'); };

test('the place: both belts reach the start, the poles reach the network, nothing overlaps, from every side the belts can come', () => {
  for (const grows of DIRS) for (const side of ['left', 'right'] as const) for (const a of [END(-20.5, -9.5, 'east'), END(12.5, -25.5, 'south')]) for (const b of [END(-20.5, 14.5, 'east'), END(-12.5, 25.5, 'north')]) {
    const why = [grows, side, a.direction, b.direction].join(' '), start = { x: 0.5, y: 0.5 }, sources = [a, b], poles = [{ x: -30.5, y: 0.5 }];
    const r = placeRow(land(sources), spec({ grows, side }), start, sources, poles);
    assert.ok(r.ok, why + JSON.stringify(r));
    const { place } = r, l = layoutRow(spec({ grows, side, swap: place.swap }));
    for (const s of sources) assert.equal(key(follow(place.links, step(s.position, s.direction))), key(start), why);
    const tiles = [...l.entries.map((e) => ({ ...e, x: e.x + 0.5, y: e.y + 0.5 })), ...place.links, ...place.line].flatMap(tilesOf).map(key);
    assert.equal(new Set(tiles).size, tiles.length, why);
    let at = poles[0];
    for (const p of place.line) { assert.ok(Math.hypot(p.x - at.x, p.y - at.y) <= 7.4, why); at = p; }
    assert.ok(l.entries.some((e) => e.name === 'small-electric-pole' && Math.hypot(e.x + 0.5 - at.x, e.y + 0.5 - at.y) <= 7.4), why);
  }
});

test('three belts from one side, whatever their order: each reaches its place without undergrounds', () => {
  const three = [END(-14.5, -14.5, 'east'), END(-14.5, -9.5, 'east'), END(-14.5, -4.5, 'east')], start = { x: 0.5, y: 0.5 }, s = spec({ feeds: ['belt', 'belt', 'belt'], machines: 2 });
  for (const o of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const sources = o.map((i) => three[i]), r = placeRow(land(sources), s, start, sources, [{ x: -20.5, y: 5.5 }]);
    assert.ok(r.ok && !r.place.links.some((e) => e.underground), JSON.stringify(r));
    const l = layoutRow({ ...s, swap: r.place.swap }), into = [start, start, { x: l.second[0].x + 0.5, y: l.second[0].y + 0.5 }];
    r.place.order.forEach((i, slot) => { const e = sources[i] as (typeof three)[number]; assert.equal(key(follow(r.place.links, step(e.position, e.direction))), key(into[slot]), o.join()); });
  }
});

test('ground in the way: what it is and the nearest start that fits; land off the map is not built on', () => {
  const a = END(-20.5, 0.5, 'east'), start = { x: 0.5, y: 0.5 }, one = spec({ feeds: ['belt'] });
  const r = placeRow(land([a], [{ x: 10, y: 6 }]), one, start, [a], [{ x: -5.5, y: 3.5 }]);
  assert.ok(!r.ok && r.fits && /in the way at 10.5, 6.5/.test(r.reason), JSON.stringify(r));
  assert.ok(placeRow(land([a], [{ x: 10, y: 6 }]), one, r.fits, [a], [{ x: -5.5, y: 3.5 }]).ok);
  const w = land([a]);
  for (let y = 0; y < 160; y++) w.ground.cells[y * 160 + 90] = UNKNOWN;
  const off = placeRow(w, one, start, [a], [{ x: -5.5, y: 3.5 }]);
  assert.ok(!off.ok && /not on the map yet/.test(off.reason));
});

test('the pole line goes round a lake and says when there is no way', () => {
  const g = groundOf(-40, -40, 80, 80);
  for (let y = -30; y < 40; y++) for (let x = -5; x < 5; x++) mark(g, { x, y }, TAKEN);
  const line = poleLine(g, [{ x: -20.5, y: 0.5 }], [{ x: 20.5, y: 0.5 }])!;
  assert.ok(line.some((p) => p.y < -30), JSON.stringify(line));
  for (let y = -40; y < -30; y++) for (let x = -5; x < 5; x++) mark(g, { x, y }, TAKEN);
  assert.equal(poleLine(g, [{ x: -20.5, y: 0.5 }], [{ x: 20.5, y: 0.5 }]), null);
  assert.deepEqual(poleLine(g, [{ x: 13.5, y: 0.5 }], [{ x: 20.5, y: 0.5 }]), []);
});

// ---------- the routine on a fake world ----------

type Ent = { name: string; type: string; x: number; y: number; dir: number; recipe?: string };
const TYPE: Record<string, string> = { [M]: 'assembling-machine', lab: 'lab', 'transport-belt': 'transport-belt', 'underground-belt': 'underground-belt', inserter: 'inserter', 'long-handed-inserter': 'inserter', 'small-electric-pole': 'electric-pole', 'wooden-chest': 'container' };
const wide = (n: string) => (n === M || n === 'lab' ? 1.2 : 0.35);
/** status: what every machine shows; belts: what lies on a tile (default both ingredients everywhere, products on the output belt). */
function world(o: { bag?: Record<string, number>; status?: string; recipe?: object; belts?: (p: P) => { left?: string[]; right?: string[] } } = {}) {
  const st = { pos: { x: 0, y: -10 } as P, ents: [] as Ent[], bag: { ...(o.bag ?? BAG) } as Record<string, number>, n: 0, releases: 0, t: 0 };
  const add = (name: string, x: number, y: number, d: Dir) => st.ents.push({ name, type: TYPE[name], x, y, dir: DIR_NUM[d] });
  add('transport-belt', -9.5, -5.5, 'east'); add('transport-belt', -9.5, 9.5, 'east'); add('small-electric-pole', -6.5, 0.5, 'north');
  const find = (name: string, p: P, eps = 0.1) => st.ents.find((e) => e.name === name && Math.abs(e.x - p.x) < eps && Math.abs(e.y - p.y) < eps);
  const box = (e: { name: string; x: number; y: number }) => ({ left_top: { x: e.x - wide(e.name), y: e.y - wide(e.name) }, right_bottom: { x: e.x + wide(e.name), y: e.y + wide(e.name) } });
  const answer = (code: string): unknown => {
    const A = JSON.parse(code.match(/\[==\[(.*)\]==\]/s)![1]);
    if (code.includes('get_crafting_speed')) return { known: true, enabled: true, can: true, machineKnown: true, longHanded: true, ...RED, ...o.recipe };
    if (code.includes('fluidbox_prototypes')) return Object.fromEntries(A.names.map((n: string) => { const w = wide(n) > 1 ? 3 : 1; return [n, { name: n, item: n, supports_direction: /belt|inserter/.test(n), tile_width: w, tile_height: w, box: box({ name: n, x: 0, y: 0 }), fluidboxes: {} }]; }));
    if (code.includes('can_place_entity{name = c.name')) return A.list.map((c: any) => { const hit = st.ents.find((e) => Math.abs(e.x - c.position.x) < wide(e.name) + wide(c.name) && Math.abs(e.y - c.position.y) < wide(e.name) + wide(c.name)); return hit ? [false, hit.name] : [true, false]; });
    if (code.includes('belt_to_ground_type or nil')) return A.list.map((c: any) => { const t = find(c.name, c.position); return { type: TYPE[c.name], water: false, hits: {}, ...(c.recipe ? { recipe: { known: true, enabled: true, can: true } } : {}), ...(t ? { there: { name: t.name, direction: t.dir, recipe: t.recipe } } : {}) }; });
    if (code.includes('get_transport_line')) return A.list.map((p: P) => o.belts?.(p) ?? (p.x > 0 && p.y === 6.5 ? { left: ['automation-science-pack'] } : { left: ['copper-plate'], right: ['iron-gear-wheel'] }));
    if (code.includes('string.format')) {
      const g = groundOf(A.x, A.y, A.w, A.h);
      for (const e of st.ents) { for (const t of tilesOf(e)) mark(g, t, TAKEN); if (e.type === 'transport-belt') mark(g, step(tileOf(e), dirOf(e.dir)!), TAKEN); }
      return Array.from({ length: A.h }, (_, y) => Array.from({ length: A.w }, (_, x) => g.cells[y * A.w + x].toString(16)).join(''));
    }
    if (code.includes('out[i] = e and shown(e)')) return A.list.map((c: any) => { const e = find(c.name, c, 0.3); return !!e && (c.direction === undefined || c.direction === e.dir); });
    if (code.includes('collision_mask')) return {};
    throw new Error('unexpected lua ' + code.slice(0, 80));
  };
  const h: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, bridge: { raw: async (r: any) => ({ ok: true, result: JSON.stringify(answer(r.code)) }) },
    self: async () => ({ tick: (st.t += 5), position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, render_mode: 'game', scale: 1.25, opened: 'none', cursor: null, inventory: Object.entries(st.bag).map(([name, count]) => ({ name, count })) }),
    view: async () => ({ position: st.pos, zoom: 1.5, render_mode: 'game', density: 2 }), ptsPerTile: () => 48, guiRects: async () => [],
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.releases++; },
    walkTo: async (p: P) => { st.pos = { x: p.x, y: p.y }; return { ok: true, position: p }; },
    nearby: async () => st.ents.map((e) => ({ name: e.name, type: e.type, position: { x: e.x, y: e.y }, direction: e.dir, box: box(e) })),
    place: async (item: string, p: P, q: any = {}) => { if (!st.bag[item]) return { ok: false, reason: 'not in inventory' }; st.bag[item]--; st.n++; add(item, p.x, p.y, q.direction ?? 'north'); return { ok: true, entity: {} }; },
    looks: {
      memory: new Memory(),
      setRecipe: async (m: any, recipe: string) => { find(m.name, m.position)!.recipe = recipe; return { ok: true }; },
      map: async (a: any) => ({ ok: true, value: { rect: a, patches: [] } }),
      at: async (e: any) => ({ ok: true, value: { name: e.name, position: e.position, status: e.name === M ? o.status ?? 'working' : 'working', contents: e.name === M ? [] : [{ name: 'automation-science-pack', count: 1 }] } }),
    },
  };
  let clock = 0;
  return { h: h as RowHands, st, opts: { now: () => clock, sleep: async (ms: number) => { clock += ms; } } };
}
const BAG = { [M]: 12, lab: 10, inserter: 60, 'long-handed-inserter': 12, 'transport-belt': 300, 'underground-belt': 10, 'small-electric-pole': 30, 'wooden-chest': 20 };
const want = (o: Partial<RowOptions> = {}): RowOptions => ({ recipe: 'automation-science-pack', machines: 4, machine: M, start: { x: 0, y: 0 }, grows: 'east', side: 'right', sources: [END(-9.5, -5.5, 'east'), END(-9.5, 9.5, 'east')], output: 'belt', ...o });

test('builds the row it said, the start tile last, sees it run; the same call builds nothing; a longer row only adds', async () => {
  const w = world(), dry = await buildAssemblers(w.h, { ...want({ dryRun: true }), ...w.opts });
  assert.ok(dry.ok && w.st.n === 0 && dry.rates!.perMinute === 24, JSON.stringify(dry));
  const r = await buildAssemblers(w.h, { ...want(), ...w.opts });
  assert.ok(r.ok && !r.next && r.flow!.running && r.flow!.output, JSON.stringify(r));
  assert.deepEqual(r.bill, dry.bill);
  assert.equal(w.st.n, Object.values(r.bill).reduce((a, b) => a + b, 0));
  assert.deepEqual([w.st.ents.at(-1)!.name, w.st.ents.at(-1)!.x, w.st.ents.at(-1)!.y], ['transport-belt', 0.5, 0.5]);
  const n = w.st.n, again = await buildAssemblers(w.h, { ...want(), ...w.opts });
  assert.ok(again.ok && !again.next && w.st.n === n && again.already === n, JSON.stringify(again));
  const longer = await buildAssemblers(w.h, { ...want({ machines: 6 }), ...w.opts });
  assert.ok(longer.ok && !longer.next && longer.already === n && w.st.ents.filter((e) => e.name === M).length === 6, JSON.stringify(longer));
  assert.deepEqual(longer.row!.end, r.row!.end);
  (w.h as any).looks.memory = new Memory(); // a new session: nothing remembered
  const later = await buildAssemblers(w.h, { ...want({ machines: 6 }), ...w.opts });
  assert.ok(later.ok && !Object.keys(later.placed).length, JSON.stringify(later));
});

test('refused before anything is touched: not researched, fluids, inputs that do not match, too few parts, a wrong belt end', async () => {
  const no = async (o: Partial<RowOptions>, re: RegExp, recipe: object = {}, bag?: Record<string, number>) => { const w = world({ recipe, ...(bag ? { bag } : {}) }), r = await buildAssemblers(w.h, { ...want(o), ...w.opts }); assert.ok(!r.ok && re.test(r.reason), JSON.stringify(r)); assert.equal(w.st.n, 0); return r; };
  await no({}, /automation-science-pack is not researched/, { enabled: false });
  await no({}, /needs or makes a fluid/, { ingredients: [{ name: 'water', amount: 1, fluid: true }] });
  await no({ sources: ['chest'] }, /takes 2 ingredients \(copper-plate, iron-gear-wheel\), but 1 input is given/);
  await no({ sources: ['chest', 'chest', 'chest'] }, /long-handed inserters, which are not researched/, { longHanded: false, ingredients: [...RED.ingredients, { name: 'c', amount: 1 }] });
  await no({ output: 'labs', labs: 2 }, /labs take science packs/, { products: GEAR.products });
  await no({ sources: [END(-9.5, -5.5, 'south'), 'chest'] }, /runs east, not south/);
  await no({ sources: [END(-10.5, -5.5, 'east'), 'chest'] }, /one near it: it ends at -9.5, -5.5 running east/);
  const short = await no({}, /short of 2 assembling-machine-1/, {}, { ...BAG, [M]: 2 });
  assert.deepEqual(short.missing, { [M]: 2 });
});

test('it stands but does not run: no power, no recipe, full output, a belt that stops, a wrong item and a lane that is taken are named', async () => {
  const broken = async (status: string, belts?: (p: P) => { left?: string[]; right?: string[] }) => { const w = world({ status, ...(belts ? { belts } : {}) }), r = await buildAssemblers(w.h, { ...want(), ...w.opts }); assert.ok(r.ok && !r.flow!.running, JSON.stringify(r)); return r.flow!.broken!; };
  assert.match(await broken('no_power'), /^no power: the first machine/);
  assert.match(await broken('no_recipe'), /^no recipe/);
  assert.match(await broken('full_output'), /^full output: .*ends at 0.5, 6.5 running west: lead it on with route_belt/);
  const only = (f: (p: P) => boolean, items: object) => (p: P) => (f(p) ? items : {}) as object;
  assert.match(await broken('item_ingredient_shortage', () => ({})), /^no ingredients: .*no copper-plate at the end of its belt/);
  assert.match(await broken('item_ingredient_shortage', only((p) => p.x < 0, { left: ['copper-plate'], right: ['iron-gear-wheel'] })), /copper-plate stops between the end of its belt .* and /);
  assert.match(await broken('item_ingredient_shortage', (p) => (p.x < 0 ? { left: ['copper-plate'] } : { left: ['stone'] })), /wrong item: stone/);
  assert.match(await broken('item_ingredient_shortage', () => ({ left: ['iron-gear-wheel'], right: ['iron-gear-wheel'] })), /both lanes .* carry iron-gear-wheel, so copper-plate has no lane/);
});

test('clicks the game lost are made good twice in one call, not a third time; an entry with something in its way is not tried again', async () => {
  const lossy = async (times: number, reason: string) => {
    const w = world(), place = (w.h as any).place; let lost = 0;
    (w.h as any).place = async (item: string, ...a: any[]) => (item === M && lost < times && ++lost ? { ok: false, reason } : place(item, ...a));
    return { w, r: await buildAssemblers(w.h, { ...want({ machines: 1 }), ...w.opts }), lost: () => lost };
  };
  const two = await lossy(MAX_REPEATS, 'not placed (blocked or out of reach)');
  assert.ok(two.r.ok && !two.r.next && two.r.failed.length === 0 && two.r.already === 0, JSON.stringify(two.r));
  assert.equal(Object.values(two.r.placed).reduce((a, b) => a + b, 0), two.w.st.n);
  for (const reason of ['your own character stands on the spot', 'stands, but faces south', 'the cursor is not on the target: nothing clicked', 'still walking: nothing clicked', 'off screen: nothing clicked', 'off screen (under the hotbar or the side panel): nothing clicked']) {
    const x = await lossy(1, reason);
    assert.ok(x.r.ok && x.r.failed.length === 0 && x.lost() === 1, reason + JSON.stringify(x.r));
  }
  const three = await lossy(MAX_REPEATS + 1, 'not placed (blocked or out of reach)');
  assert.ok(!three.r.ok && three.r.failed.length === 1 && /same arguments/.test(three.r.reason), JSON.stringify(three.r));
  const blocked = await lossy(1, 'not placed (blocked or out of reach): stone-furnace in the way');
  assert.ok(!blocked.r.ok && blocked.lost() === 1, JSON.stringify(blocked.r));
});

test('a click made good after a lost one does not turn a broken standing belt into success', async () => {
  const w = world(), place = (w.h as any).place, raw = w.h.bridge.raw.bind(w.h.bridge);
  const stood = () => w.st.ents.filter((e) => e.type === 'transport-belt').map((e) => ({ x: e.x, y: e.y, name: e.name, d: e.dir, to: [] }));
  (w.h.bridge as any).raw = async (r: any) => (r.code.includes('stood = true') ? { ok: true, result: JSON.stringify({ stood: true, belts: stood() }) } : raw(r));
  (w.h as any).rotateEntity = async () => ({ ok: false, reason: 'out of reach' });
  let lost = false;
  (w.h as any).place = async (item: string, ...a: any[]) => {
    if (item !== M || lost) return place(item, ...a);
    lost = true;
    w.st.ents[0].dir = DIR_NUM.south; // the click landed on the source belt and turned it
    return { ok: false, reason: 'not placed (blocked or out of reach)' };
  };
  const r = await buildAssemblers(w.h, { ...want({ machines: 1 }), ...w.opts });
  assert.ok(!r.ok && /A STANDING BELT IS BROKEN/.test(r.reason) && r.belts_broken?.length === 1, JSON.stringify(r));
});

test('stopped by chat half way: the next call goes on; a sense that throws comes back as a result with the keys released', async () => {
  const w = world(), ctl = new AbortController(), place = (w.h as any).place;
  (w.h as any).place = async (...a: any[]) => { const x = await place(...a); if (w.st.n === 15) ctl.abort(new Cancelled('chat')); return x; };
  const cut = await buildAssemblers(w.h, { ...want(), ...w.opts, signal: ctl.signal });
  assert.ok(cut.ok && cut.interrupted === 'chat' && /same arguments/.test(cut.next!) && w.st.n === 15, JSON.stringify(cut));
  (w.h as any).place = place;
  const r = await buildAssemblers(w.h, { ...want(), ...w.opts });
  assert.ok(r.ok && !r.next && r.already === 15, JSON.stringify(r));
  const d = world(), n = d.st.releases;
  (d.h as any).place = async () => { throw new Error('attempt to index nil value'); };
  const dead = await buildAssemblers(d.h, { ...want(), ...d.opts });
  assert.ok(!dead.ok && /no character/.test(dead.reason) && d.st.releases > n, JSON.stringify(dead));
});

test('ore: no machine, inserter, pole or lab goes on it; the refusal names it and a free start, belts may cross it', async () => {
  const w = world(), ore: P[] = [];
  for (let x = 0; x < 6; x++) for (let y = 2; y < 5; y++) ore.push({ x: x + 0.5, y: y + 0.5 }); // under the first machines
  const near = (w.h as any).nearby;
  (w.h as any).nearby = async (r: number, o: any) => (o?.types?.includes('resource') ? ore.map((position) => ({ name: 'iron-ore', type: 'resource', position, box: { left_top: position, right_bottom: position } })) : near(r, o));
  for (const dryRun of [true, false]) {
    const r = await buildAssemblers(w.h, { ...want({ dryRun }), ...w.opts });
    assert.ok(!r.ok && /iron-ore under the assembling-machine-1/.test(r.reason) && r.fits, JSON.stringify(r));
    assert.equal(w.st.n, 0);
  }
  const moved = await buildAssemblers(w.h, { ...want({ start: (await buildAssemblers(w.h, { ...want(), ...w.opts })).fits! }), ...w.opts });
  assert.ok(moved.ok, JSON.stringify(moved));
  for (const e of w.st.ents) if (e.name !== 'transport-belt') assert.ok(!tilesOf(e).some((t) => ore.some((o) => Math.floor(o.x) === t.x && Math.floor(o.y) === t.y)), e.name + ' on ore at ' + key(e));
});

test('ore under the input belt only is no obstacle', async () => {
  const w = world(), near = (w.h as any).nearby;
  (w.h as any).nearby = async (r: number, o: any) => (o?.types?.includes('resource') ? [0.5, 1.5, 2.5].map((x) => ({ name: 'copper-ore', type: 'resource', position: { x, y: 0.5 }, box: {} })) : near(r, o));
  const r = await buildAssemblers(w.h, { ...want(), ...w.opts });
  assert.ok(r.ok && !r.next && r.row!.start.x === 0.5, JSON.stringify(r));
});

test('stopped in the middle of an input link and called again with the memory gone: the pieces are used and the row completes', async () => {
  const sources: Source[] = [END(-9.5, -5.5, 'east'), END(-9.5, 9.5, 'east')];
  const whole = world(), full = await buildAssemblers(whole.h, { ...want({ sources }), ...whole.opts });
  assert.ok(full.ok && !full.next, JSON.stringify(full));
  const linkAt = full.built.filter((e) => e.name === 'transport-belt' && e.x < -0.5); // west of the row: the links
  assert.ok(linkAt.length > 6, 'links ' + linkAt.length);
  for (const cut of [1, 4, linkAt.length - 2]) {
    const w = world(), ctl = new AbortController(), place = (w.h as any).place;
    let seen = 0;
    (w.h as any).place = async (item: string, p: P, q: any) => { const x = await place(item, p, q); if (item === 'transport-belt' && p.x < -0.5 && ++seen === cut) ctl.abort(new Cancelled('chat')); return x; };
    const stopped = await buildAssemblers(w.h, { ...want({ sources }), ...w.opts, signal: ctl.signal });
    assert.equal(stopped.ok && stopped.interrupted, 'chat', JSON.stringify(stopped));
    (w.h as any).place = place; (w.h as any).looks.memory = new Memory();
    const r = await buildAssemblers(w.h, { ...want({ sources }), ...w.opts });
    assert.ok(r.ok && !r.next, 'cut ' + cut + ': ' + JSON.stringify(r));
    assert.deepEqual(w.st.ents.map((e) => e.name + key(e) + e.dir).sort(), whole.st.ents.map((e) => e.name + key(e) + e.dir).sort(), 'cut ' + cut);
  }
});

test('a teammate holds part of the ground: nothing is placed or claimed, the holder and a free start are named, also in a dry run', async () => {
  const held = { x1: 13, y1: 2, x2: 18, y2: 5 }, claimed: RowRect[] = [];
  const over = (a: RowRect, b: RowRect) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
  const claim: ClaimGround = async (r, probe) => { if (over(r, held)) return { ok: false, holder: 'kit' }; if (!probe) claimed.push(r); return { ok: true }; };
  const w = world();
  let fits: P | undefined;
  for (const dryRun of [true, false]) {
    const r = await buildAssemblers(w.h, { ...want({ dryRun, claim }), ...w.opts });
    assert.ok(!r.ok && /kit has claimed/.test(r.reason) && r.fits, JSON.stringify(r));
    assert.deepEqual([w.st.n, claimed.length], [0, 0]);
    fits = r.fits;
  }
  const r = await buildAssemblers(w.h, { ...want({ start: fits!, claim }), ...w.opts });
  assert.ok(r.ok && !r.next, JSON.stringify(r));
  assert.equal(claimed.length, 1);
  for (const t of r.built.flatMap(tilesOf)) assert.ok(t.x >= claimed[0].x1 && t.x < claimed[0].x2 && t.y >= claimed[0].y1 && t.y < claimed[0].y2, 'outside the claim at ' + key(t));
});

test('a belt line of somebody else across the way of a link is not taken over', () => {
  const a = END(-20.5, 0.5, 'east'), start = { x: 0.5, y: 0.5 }, w = land([a]);
  const line: [number, number, Dir][] = [];
  for (let y = -6.5; y <= -0.5; y++) line.push([-12.5, y, 'south']);
  for (let x = -12.5; x <= -6.5; x++) line.push([x, 0.5, 'east']);
  w.entities = [[a.position.x, a.position.y, a.direction] as (typeof line)[number], ...line].map(([x, y, d]) => ({ name: 'transport-belt', type: 'transport-belt', position: { x, y }, direction: DIR_NUM[d], box: { left_top: { x: x - 0.35, y: y - 0.35 }, right_bottom: { x: x + 0.35, y: y + 0.35 } } }));
  for (const [x, y, d] of line) for (const p of [{ x, y }, step({ x, y }, d)]) mark(w.ground, tileOf(p), TAKEN);
  const r = placeRow(w, spec({ feeds: ['belt'], machines: 2 }), start, [a], [{ x: -5.5, y: 3.5 }]);
  assert.ok(r.ok, JSON.stringify(r));
  const foreign = new Set(line.map(([x, y]) => key({ x, y })));
  assert.deepEqual(r.place.links.map(key).filter((k) => foreign.has(k) || k === key({ x: -5.5, y: 0.5 })), []);
});

/** A claim that is refused at first, so a free start is looked for; probe is called on each later one. */
const refusing = (probe: (r: RowRect, n: number) => boolean = () => false) => {
  const seen = { n: 0 };
  const claim: ClaimGround = async (r) => (++seen.n > 1 && probe(r, seen.n) ? { ok: true } : { ok: false, holder: 'kit' });
  return { seen, claim };
};

test('the search for unclaimed ground ends at a stop, also one that arrives between two candidates', async () => {
  for (const late of [false, true]) {
    const w = world(), ctl = new AbortController(), stop = () => ctl.abort(new Cancelled('chat'));
    const { seen, claim } = refusing((_, n) => { if (n === 5) late ? setImmediate(stop) : stop(); return false; });
    const r = await buildAssemblers(w.h, { ...want({ claim }), ...w.opts, signal: ctl.signal });
    assert.ok(r.ok && r.interrupted === 'chat', JSON.stringify(r));
    assert.equal(seen.n, 5);
  }
});

test('the search for unclaimed ground ends at the deadline, exactly on it too', async () => {
  const w = world();
  let t = 0;
  const { seen, claim } = refusing((_, n) => { if (n === 5) t = 60_000; return false; });
  const r = await buildAssemblers(w.h, { ...want({ claim, maxSeconds: 60 }), ...w.opts, now: () => t });
  assert.ok(!r.ok && /kit has claimed/.test(r.reason) && !r.fits, JSON.stringify(r));
  assert.equal(seen.n, 5);
});

test('the search for unclaimed ground tries only a few starts, also when the row fits on none of them', async () => {
  const w = world(), near = (w.h as any).nearby;
  // Ore on every tile east of the start that the row leaves free: it fits where it was asked for and nowhere close by.
  const used = new Set(layoutRow(spec({ machines: 4 })).entries.flatMap((e) => tilesOf({ ...e, x: e.x + 0.5, y: e.y + 0.5 })).map(key));
  const ore: P[] = [];
  for (let x = 0; x < 40; x++) for (let y = -20; y < 30; y++) if (!used.has(key({ x, y }))) ore.push({ x: x + 0.5, y: y + 0.5 });
  (w.h as any).nearby = async (d: number, o: any) => (o?.types?.includes('resource') ? ore.map((position) => ({ name: 'iron-ore', type: 'resource', position, box: { left_top: position, right_bottom: position } })) : near(d, o));
  let tried = 0;
  const { claim } = refusing((r) => { const own = r.x1 > -7; if (own) tried++; return own; });
  const r = await buildAssemblers(w.h, { ...want({ claim }), ...w.opts });
  assert.ok(!r.ok && /kit has claimed/.test(r.reason) && !r.fits, JSON.stringify(r));
  assert.equal(tried, 8);
});
