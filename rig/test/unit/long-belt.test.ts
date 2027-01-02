// long_belt on a fake world 1100 tiles wide with lakes, a cliff line and nests: the plan, gaps in what stands, and the legs of the building
// (time, a stop, another agent, a death, an empty bag, enemies), all without a game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cancelled, endingSoon, runningSignal } from '../../src/cancel.ts';
import { DIR_NUM, vec, type Dir } from '../../src/build.ts';
import { Memory } from '../../src/memory.ts';
import { BELTS, groundOf, mark, TAKEN, UNDER_EW, UNKNOWN, NATURAL, type Ground } from '../../src/routines/belt-route.ts';
import { useKnown, type Known } from '../../src/threats.ts';
import type { PlanEntry } from '../../src/routines/build-plan.ts';
import { calmly, comes, CROWD_MS, foeOf, follow, inTheWay, nextBack, KEEPS, layLongBelt, LEAST_MAGAZINES, loose, nestsBy, offTheMap, othersBy, planLong, planSteps, readRun, type Belts, type Crowd, type LongHands, type LongOptions, type Piece } from '../../src/routines/long-belt.ts';

type P = { x: number; y: number };
const P = (x: number, y: number): P => ({ x, y });
const key = (p: P) => `${Math.floor(p.x)},${Math.floor(p.y)}`;
const box = (g: Ground, x0: number, y0: number, x1: number, y1: number, bits = TAKEN) => { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) mark(g, P(x, y), bits); };

/** 1300 x 500 tiles: a lake across the way at x 300, a river 3 wide at x 500 over the whole height, a cliff line 2 wide at x 700, three nests. */
function land(): { ground: Ground; nests: P[] } {
  const ground = groundOf(-100, -200, 1300, 600);
  box(ground, 280, -40, 330, 60);
  box(ground, 500, -200, 502, 399);
  box(ground, 700, -200, 701, 399);
  box(ground, 820, 0, 840, 30, NATURAL);
  return { ground, nests: [P(420, 90), P(422, 95), P(900, 60)] };
}
const A = P(0, 0), B = P(1000, 180), RUN = { from: A, to: B, under: 4 };
const NONE: Belts = { at: new Map(), drops: new Set() };
/** Belts as they stand once these parts are built. */
function built(line: PlanEntry[], but: (e: PlanEntry, i: number) => boolean = () => false): Belts {
  const at = new Map<string, Piece>();
  line.forEach((e, i) => {
    if (but(e, i)) return;
    const kind = e.underground === 'input' ? 1 : e.underground === 'output' ? 2 : 0, other = kind === 1 ? line[i + 1] : kind === 2 ? line[i - 1] : undefined;
    const pair = other && !but(other, kind === 1 ? i + 1 : i - 1) ? key(other) : undefined;
    at.set(key(e), { x: Math.floor(e.x), y: Math.floor(e.y), d: e.direction!, kind, name: e.name, ...(pair ? { pair } : {}) });
  });
  return { at, drops: new Set() };
}
/** The land with these belts standing on it, as the look gives it. */
function withBelts(belts: Belts) {
  const l = land();
  for (const p of belts.at.values()) mark(l.ground, p, 17 | (p.kind ? (p.d === 'north' || p.d === 'south' ? 2 : 4) : 0));
  return { ...l, belts, laid: new Set(belts.at.keys()) };
}
const planned = (belts = NONE) => { const p = planLong(RUN, withBelts(belts)); assert.ok(p.ok, JSON.stringify(p)); return p; };

test('the whole way: under the river and the cliff line, round the lake and the nests, from the first tile to the last', () => {
  const p = planned();
  assert.ok(p.line.length > 1000 && p.line.length < 1500, String(p.line.length));
  assert.equal(p.keep, KEEPS[0]);
  assert.ok(nestsBy(p.line, land().nests)[0]!.tiles >= 60, JSON.stringify(nestsBy(p.line, land().nests)));
  assert.equal(p.line.filter((e) => e.underground === 'input').length, 2);
  const c = follow(built(p.line), built(p.line).at.get('0,0')!, B);
  assert.equal(c.end.why, 'last');
  assert.equal(c.line.length, p.line.length);
});

test('no way 64 tiles off a nest: the next number, and it is said', () => {
  const l = { ...withBelts(NONE), nests: Array.from({ length: 7 }, (_, i) => ({ ...P(600, -190 + i * 96), worm: true })) }; // small worms 96 apart: 45 tiles fit between two, 64 do not
  const p = planLong(RUN, l);
  assert.ok(p.ok && p.keep === 45, JSON.stringify(p.ok ? p.keep : p));
});

test('land that is not on the map: no way, and the first tile to go to', () => {
  const l = withBelts(NONE);
  box(l.ground, 600, -200, 640, 399, UNKNOWN);
  assert.ok(!planLong(RUN, l).ok);
  assert.equal(offTheMap(RUN, l)?.x, 600);
  const wet = withBelts(NONE);
  box(wet.ground, 600, -200, 640, 399);
  assert.equal(offTheMap(RUN, wet), undefined);
});

test('gaps: single tiles, a corner, either end of an underground, both, the first and the last tile are filled, nothing else is built', () => {
  const full = planned().line, under = full.findIndex((e) => e.underground === 'input'), corner = full.findIndex((e, i) => i > 0 && full[i - 1]!.direction !== e.direction);
  const cases: Record<string, number[]> = { one: [400], two: [100, 101], corner: [corner], input: [under], output: [under + 1], pair: [under, under + 1], first: [0], last: [full.length - 1],
    many: [0, 50, 51, 52, corner, under, 600, 800, 801, full.length - 1] };
  for (const [name, gone] of Object.entries(cases)) {
    const p = planned(built(full, (_, i) => gone.includes(i)));
    assert.equal(p.parts.length, gone.length, `${name}: ${JSON.stringify(p.parts)}`);
    assert.deepEqual(p.line.map((e) => [key(e), e.direction]), full.map((e) => [key(e), e.direction]), name);
  }
});

test('a belt turned the wrong way is turned back', () => {
  const full = planned().line, belts = built(full), i = 200, side: Dir = full[i]!.direction === 'east' ? 'south' : 'east';
  belts.at.get(key(full[i]!))!.d = side;
  const p = planned(belts);
  assert.deepEqual(p.parts.map((e) => [key(e), e.direction]), [[key(full[i]!), full[i]!.direction]]);
  assert.equal(p.line.length, full.length);
});

test('a leg that ended in the middle goes on from its end; a belt of somebody else that a drill feeds is no part of the run', () => {
  const full = planned().line;
  const p = planned(built(full, (_, i) => i >= 437));
  assert.equal(p.line.length - p.parts.length, 437);
  const belts = built(full, (_, i) => i >= 437), t = P(Math.floor(full[437]!.x) + 6, Math.floor(full[437]!.y) + 9);
  for (let i = 0; i < 5; i++) belts.at.set(key(P(t.x + i, t.y)), { ...P(t.x + i, t.y), d: 'east', kind: 0, name: 'transport-belt' });
  assert.equal(loose(belts, B).length, 2);
  belts.drops.add(key(t));
  assert.equal(loose(belts, B).length, 1);
  const q = planned(belts);
  assert.ok(!q.line.some((e) => key(e) === key(t)));
});

test('two agents, two runs: the stretch that begins just after the last tile is not taken in', () => {
  const full = planned().line, mid = 600, M = P(Math.floor(full[mid]!.x), Math.floor(full[mid]!.y)), endDirection = full[mid]!.direction!;
  const l = { ...withBelts(built(full, (_, i) => i > mid && i < 660 ? false : i >= 560)), laid: new Set(full.slice(0, 560).map(key)) }; // the first stands to 560, the second from 601 to 659
  const p = planLong({ from: A, to: M, under: 4, join: true, endDirection }, l);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.parts.length, mid - 560 + 1);
  assert.equal(key(p.line.at(-1)!), key(M));
});

test('a belt that stands runs out of the strip looked at: no plan and no tile to blame, so the wider strip is looked at', () => {
  const at = new Map<string, Piece>([0, -1, -2, -3].map((y) => [key(P(0, y)), { ...P(0, y), d: 'north', kind: 0, name: 'transport-belt' }]));
  const ask = { from: A, to: P(40, 0), under: 4 }, over = (top: number) => ({ ground: groundOf(-10, top, 60, 20), belts: { at, drops: new Set<string>() }, nests: [] });
  const p = planLong(ask, over(-3));
  assert.ok(!p.ok && p.at === undefined && /runs off the land looked at/.test(p.reason), JSON.stringify(p));
  assert.ok(planLong(ask, over(-10)).ok);
});

test('a run that another belt cuts says where', () => {
  const full = planned().line, belts = built(full), e = full[300]!;
  belts.at.get(key(e))!.kind = 3;
  const p = planLong(RUN, withBelts(belts));
  assert.ok(!p.ok && /does not come to 1000,180: at .* a splitter/.test(p.reason), JSON.stringify(p));
});

test('enemies: units near the body, or a nest nobody knew by the way still to be laid', () => {
  const todo = [{ name: 'transport-belt', x: 100.5, y: 0.5 }];
  assert.equal(foeOf({ tick: 1, nests: [], units: [P(41, 0)] }, P(0, 0), 40, [], todo), undefined);
  assert.match(foeOf({ tick: 1, nests: [], units: [P(40, 0), P(20, 0)] }, P(0, 0), 40, [], todo)!.text, /^2 enemies within 40 tiles, the nearest 20 tiles off at 20,0$/);
  const nest = { x: 130, y: 0, worm: false };
  assert.equal(foeOf({ tick: 1, nests: [nest], units: [] }, P(0, 0), 40, [], todo)?.nest, true);
  assert.equal(foeOf({ tick: 1, nests: [nest], units: [] }, P(0, 0), 40, [P(130, 0)], todo), undefined);
  assert.equal(foeOf({ tick: 1, nests: [{ ...nest, x: 170 }], units: [] }, P(0, 0), 40, [], todo), undefined);
});

// ----- the legs, with hands that build in the fake world -----

function world(bag = 3000) {
  const l = land(), at = new Map<string, Piece>(), st = { places: 0, units: [] as P[], ms: 0, maps: 0, walked: [] as P[], health: 250, gun: 'submachine-gun' as string | null, magazines: 60, beyond: 7, on: [] as { name: string; x: number; y: number }[], drops: [] as [number, number][], wet: '' }, laid = new Set<string>();
  let pos = P(0.5, 5.5), tick = 10;
  const proto = (name: string, more = {}) => ({ name, item: name, supports_direction: true, tile_width: 1, tile_height: 1, box: { left_top: P(-0.4, -0.4), right_bottom: P(0.4, 0.4) }, fluidboxes: {}, ...more });
  const pairUp = () => { for (const p of at.values()) { if (p.kind !== 1) continue; delete p.pair; for (let k = 1; k <= 5; k++) { const q = at.get(key(P(p.x + vec(p.d).x * k, p.y + vec(p.d).y * k))); if (q?.kind === 2 && q.d === p.d) { p.pair = key(q); break; } } } };
  const stock = { 'transport-belt': bag, 'underground-belt': 20 } as Record<string, number>;
  const h: any = {
    name: 'a1', window: { w: 1280, h: 720, pxPerPt: 2 }, ptsPerTile: () => 48, guiRects: async () => [],
    self: async () => ({ tick: (tick += 5), position: pos, render_mode: 'game', cursor: null, reach: { build: 10, reach: 10 }, scale: 1, inventory: Object.entries(stock).map(([name, count]) => ({ name, count })).filter((x) => x.count) }),
    view: async () => ({ position: pos, zoom: 1.5, render_mode: 'game', density: 2 }),
    closeGui: async () => ({ ok: true }), closeMap: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => {},
    walkTo: async (p: P) => { st.ms += Math.hypot(p.x - pos.x, p.y - pos.y) * 120; st.walked.push(p); pos = { ...p }; return { ok: true, position: p }; },
    place: async (item: string, p: P, o: { direction?: Dir }) => {
      st.places++; st.ms += 400; stock[item]!--;
      at.set(key(p), { x: Math.floor(p.x), y: Math.floor(p.y), d: o.direction ?? 'north', kind: item === 'underground-belt' ? 1 : 0, name: item });
      return { ok: true, entity: {} };
    },
    rotateEntity: async (e: { position: P }, d: Dir) => { const p = at.get(key(e.position))!; if (p.kind) p.kind = 2; p.d = d; return { ok: true }; },
    looks: { memory: new Memory(), map: async (a: any) => { st.maps++; st.ms += 3000; return { ok: true, value: { rect: a } }; } },
    bridge: { raw: async (r: any) => {
      const A = JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]), code: string = r.code;
      pairUp();
      const cell = (x: number, y: number) => { const c = l.ground.cells[(y - l.ground.y) * l.ground.w + x - l.ground.x]; return x < l.ground.x || y < l.ground.y || x >= l.ground.x + l.ground.w || y >= l.ground.y + l.ground.h ? st.beyond : at.has(`${x},${y}`) ? 17 : c!; };
      const answer = code.includes('string.format') ? Array.from({ length: A.h }, (_, j) => Array.from({ length: A.w }, (_, i) => cell(A.x + i, A.y + j).toString(36)).join(''))
        : code.includes('{belts = belts, drops = drops}') ? { belts: [...at.values()].filter((p) => p.x >= A.area.left_top.x && p.x <= A.area.right_bottom.x && p.y >= A.area.left_top.y && p.y <= A.area.right_bottom.y).map((p) => [p.x + 0.5, p.y + 0.5, DIR_NUM[p.d], p.kind, p.name, ...(p.pair ? p.pair.split(',').map(Number) : [])]), drops: st.drops }
        : code.includes('polluted') ? { nests: l.nests.map((n) => ({ worm: false, ...n })), own: {}, polluted: {}, turrets: {} }
        : code.includes('units = units') ? { tick, nests: {}, units: st.units }
        : code.includes('get_alerts') ? { tick, position: pos, health: st.health, maxHealth: 250, gun: st.gun, ammo: 'firearm-magazine', magazines: 10, spare: st.magazines - 10, loadedSlot: 1, selectedSlot: 1, enemies: {}, turrets: {}, friends: {}, alerts: {} }
        : code.includes('beside = beside') ? { on: st.on, beside: [], ...(st.wet ? { ground: st.wet, water: true } : {}) }
        : code.includes('names = out') ? { names: A.tiles.map((t: P) => (t.x >= 500 && t.x <= 508 ? 'water' : t.x === 700 || t.x === 701 ? 'cliff' : 'obstacle')) }
        : code.includes('fluidbox_prototypes') ? { 'transport-belt': proto('transport-belt'), 'underground-belt': proto('underground-belt', { max_underground: 5 }) }
        : code.includes('#res > 0') ? []
        : code.includes('can_place_entity') ? A.list.map(() => [true, false])
        : code.includes('belt_to_ground_type') ? A.list.map((c: any) => { const p = at.get(key(c.position)); return { type: c.name, water: false, hits: {}, ...(p ? { there: { name: p.name, direction: DIR_NUM[p.d], ...(p.kind ? { end: p.kind === 1 ? 'input' : 'output' } : {}) } } : {}) }; })
        : {};
      return { ok: true, result: JSON.stringify(answer) };
    } },
  };
  /** A call as the tool makes it: what the calls before it laid is known. */
  const lay = (o: Partial<LongOptions> = {}) => layLongBelt(h as LongHands, { from: A, to: B, now: () => st.ms, laid, laying: async (tiles) => { for (const t of tiles) laid.add(key(t)); }, ...o });
  return { h: h as LongHands, l, lay, laid, at, st, stock, now: () => st.ms, move: (p: P) => { pos = p; }, where: () => pos };
}

test('dry run: tiles, needs, the water it crosses, the nests by the way and the time; nothing is built', async () => {
  const w = world(200), r = await w.lay({ dryRun: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(r.tiles! > 1100 && r.minutes! > 5 && r.left! > 1000 && !r.through);
  assert.deepEqual(r.crossings!.map((c) => [c.from.x < 500 || c.from.x >= 690, c.over]), [[true, 'water'], [true, 'cliff']]);
  assert.equal(r.missing!['transport-belt'], r.needs!['transport-belt']! - 200);
  assert.ok(r.nests!.length && r.nests!.every((n) => n.tiles >= 60) && r.keep === 64, JSON.stringify(r.nests));
  assert.equal(w.st.places, 0);
});

test('in legs: each call ends in its time with the tile reached, the next one goes on by looking alone, the last one has followed it to the end', async () => {
  const w = world();
  let calls = 0, r;
  do {
    (w.h.looks as any).memory = new Memory(); // another agent, or the same one after a restart
    const t = w.now();
    r = await w.lay({ maxSeconds: 200 });
    assert.ok(r.ok, JSON.stringify({ ...r, line: 0 }));
    assert.ok(w.now() - t <= 200_000 + 15_000, String(w.now() - t));
    if (!r.through) { assert.match(r.next!, /call long_belt again with the same ends/i); assert.ok(r.stand! > 0 && r.reached); }
  } while (!r.through && ++calls < 12);
  assert.ok(r.through && calls >= 2, `${calls} calls`);
  assert.equal(w.st.places, w.at.size, 'no tile was built twice or off the run');
  const again = await w.lay();
  assert.ok(again.ok && again.through && !Object.keys(again.placed).length);
});

test('a stop by an order and a death in the middle: ok with what stands; the call after it goes on', async () => {
  const w = world();
  for (const [why, after] of [['chat', 150], ['died', 420]] as const) {
    const ctl = new AbortController(), place = (w.h as any).place;
    (w.h as any).place = async (...a: unknown[]) => { if (w.st.places >= after) { ctl.abort(new Cancelled(why)); throw new Cancelled(why); } return place(...a); };
    const r = await w.lay({ signal: ctl.signal, maxSeconds: 4000 });
    assert.ok(r.ok && r.interrupted === why, JSON.stringify({ ...r, line: 0 }));
    assert.match(r.next!, /goes on from what stands/);
    (w.h as any).place = place;
    if (why === 'died') w.move(P(-50, 0));
  }
  const r = await w.lay({ maxSeconds: 4000 });
  assert.ok(r.ok && r.through, JSON.stringify({ ...r, line: 0 }));
  assert.equal(w.st.places, w.at.size);
});

test('an empty bag: what is there is laid, and it says what more is needed; nothing in the bag lays nothing', async () => {
  const w = world(100), r = await w.lay({ maxSeconds: 4000 });
  assert.ok(!r.ok && /bag is empty of transport-belt/.test(r.reason) && r.stand === 100, JSON.stringify({ ...r, line: 0 }));
  assert.equal(r.missing!['transport-belt'], r.needs!['transport-belt']);
  const none = await w.lay();
  assert.ok(!none.ok && /nothing laid: the bag is short of/.test(none.reason));
});

test('holes hundreds of tiles apart are walked to one by one and mended in one call', async () => {
  const w = world(), all = await w.lay({ maxSeconds: 4000 });
  assert.ok(all.ok && all.through && all.line);
  for (const i of [300, 700, 701, 1100]) w.at.delete(key(all.line[i]!));
  const r = await w.lay({ maxSeconds: 420 });
  assert.ok(r.ok && r.through && Object.values(r.placed).reduce((a, b) => a + b, 0) === 4, JSON.stringify({ ...r, line: 0 }));
});

test('a body caught between trees: it steps out over the belt it laid and goes on; the tile it did not reach is not given up', async () => {
  const w = world(), walkTo = (w.h as any).walkTo;
  let caught = false, out = 0;
  (w.h as any).walkTo = async (p: P, ...a: unknown[]) => {
    if (w.st.places >= 120 && !out) caught = true;
    if (!caught) return walkTo(p, ...a);
    if (w.at.has(key(p)) && a[0] === 0.6) { caught = false; out++; return walkTo(p); }
    w.st.ms += 8000;
    return { ok: false, reason: 'timeout', position: w.where() };
  };
  const r = await w.lay({ maxSeconds: 4000 });
  assert.ok(r.ok && r.through && out === 1, JSON.stringify({ ...r, line: 0 }));
  assert.equal(w.st.places, w.at.size);
});

/** From this many parts on the enemies are there, `off` from the body, and keep up with it until `until` says stop. The build waits for the alarm: no clock decides. */
function attack(w: ReturnType<typeof world>, places: number, foes: (body: P) => P[]) {
  const place = (w.h as any).place;
  (w.h as any).place = async (...a: any[]) => {
    if (w.st.places !== places) return place(...a);
    w.st.units = foes(w.where());
    const s = runningSignal()!;
    if (!s.aborted) await new Promise((r) => { const t = setTimeout(r, 20_000); s.addEventListener('abort', () => { clearTimeout(t); r(0); }, { once: true }); });
    throw new Cancelled('alarm');
  };
}

test('enemies in sight: it stops, goes back along the belt until they are far behind, and says so', async () => {
  const w = world(), met: Crowd[] = [];
  attack(w, 200, (p) => [P(p.x + 30, p.y)]);
  const r = await w.lay({ maxSeconds: 4000, met: async (c) => { met.push(c); } });
  assert.ok(!r.ok && /^stopped: 1 enemy within 40 tiles/.test(r.reason) && /You went back \d+ tiles along the belt to -?\d+,-?\d+, nothing follows/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  assert.match(r.next!, /then call long_belt again/);
  assert.ok(w.at.has(key(w.where())), 'it stands on the belt it laid');
  assert.ok(Math.hypot(w.where().x - w.st.units[0]!.x, w.where().y - w.st.units[0]!.y) > 60);
  assert.deepEqual(met.map((c) => [c.x, c.count]), [[w.st.units[0]!.x, 1]]);
});

test('they come running from far off: it goes before they are within 40 tiles; those that stand or stroll there do not stop it', async () => {
  for (const speed of [14, 2, 0]) {
    const w = world(), view = (w.h as any).view, place = (w.h as any).place;
    let from: P | undefined, since = 0, gone = false; // speed: tiles a second
    (w.h as any).view = async () => { if (from && !gone) w.st.units = [P(from.x + Math.max(50, 95 - (speed * (Date.now() - since)) / 1000), from.y)]; return view(); };
    (w.h as any).place = async (...a: any[]) => {
      if (w.st.places !== 200 || from) return place(...a);
      from = w.where();
      since = Date.now();
      const s = runningSignal()!;
      while (!s.aborted && Date.now() - since < 4000) await new Promise((r) => setTimeout(r, 50));
      if (s.aborted) throw new Cancelled('alarm');
      w.st.units = []; gone = true;
      return place(...a);
    };
    const r = await w.lay({ maxSeconds: 150 });
    if (speed === 14) assert.ok(!r.ok && /^stopped: 1 enemy within \d+ tiles, the nearest [5-8]\d tiles off/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
    else assert.ok(r.ok, `${speed}: ${JSON.stringify({ ...r, line: 0 })}`);
  }
});

test('coming: one that runs at the body; not one that hatches, comes in sight, strolls, or is at home by a nest', () => {
  const body = P(0, 0), far = P(90, 0), nest = [P(94, 0)];
  assert.equal(comes([far], [P(83, 0)], body, 0.5, []), 83);
  assert.equal(comes([far], [P(89, 0)], body, 0.5, []), undefined, 'strolls');
  assert.equal(comes([], [P(79, 0)], body, 0.5, []), undefined, 'comes in sight');
  assert.equal(comes([far], [far, P(60, 0)], body, 0.5, []), undefined, 'another one hatches');
  assert.equal(comes([far], [P(83, 0)], body, 0.5, nest), undefined, 'at home');
});

test('back: along the belt; from its end on, straight away from them and never along it to them again', () => {
  const line = Array.from({ length: 100 }, (_, x) => ({ name: 'transport-belt', x: x + 0.5, y: 0.5, direction: 'east' as Dir })), foes = [P(120, 0)];
  assert.deepEqual(nextBack(line, P(60, 1), foes, []), { x: 34.5, y: 0.5 });
  const off = nextBack(line, P(1, 1), foes, [])!;
  assert.ok(off.x < -10, JSON.stringify(off));
});

test('they stand behind, on the belt already laid: it goes another way, off the belt', async () => {
  const w = world();
  attack(w, 200, () => [170, 160].map((i) => { const b = [...w.at.values()][i]!; return P(b.x, b.y); }));
  const r = await w.lay({ maxSeconds: 4000 });
  assert.ok(!r.ok && /You went back \d+ tiles to .*nothing follows/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  assert.ok(w.st.units.every((u) => Math.hypot(w.where().x - u.x, w.where().y - u.y) > 60));
});

test('they are faster and catch up: it shoots, then goes on back until nothing follows', async () => {
  const w = world(), shots: P[] = [];
  attack(w, 200, (p) => [P(p.x + 30, p.y)]);
  const walkTo = (w.h as any).walkTo;
  (w.h as any).walkTo = async (p: P, ...a: unknown[]) => { const r = await walkTo(p, ...a); if (w.st.units.length) w.st.units = [P(p.x + 6, p.y)]; return r; };
  const r = await w.lay({ maxSeconds: 4000, defend: async (at) => { shots.push(at); w.st.units = []; return { ok: true }; } });
  assert.ok(!r.ok && /and shot at those that caught up, nothing follows/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  assert.equal(shots.length, 1);
});

test('the next call: a crowd seen by the next tile lately is not walked into, later or when it is gone the work goes on', async () => {
  const w = world(200);
  await w.lay({ maxSeconds: 4000 });
  w.stock['transport-belt'] = 3000;
  const end = w.where(), crowd = (ago: number): Crowd => ({ x: end.x + 20, y: end.y, count: 10, at: w.now() - ago }), before = w.st.places;
  w.move(P(end.x - 100, end.y));
  const no = await w.lay({ crowds: [crowd(CROWD_MS - 60_000)] });
  assert.ok(!no.ok && /^not gone there: 10 enemies were seen at \d+,-?\d+ 2 min ago, \d+ tiles from the next tile/.test(no.reason), JSON.stringify({ ...no, line: 0 }));
  assert.match(no.next!, /^wait 1 min in a safe place or fight them, then call long_belt again/);
  assert.equal(w.st.places, before);
  assert.ok((await w.lay({ crowds: [crowd(CROWD_MS)], maxSeconds: 60 })).ok, 'three minutes later it goes there');
  assert.ok(w.st.places > before);
  // near enough to see the place, and nobody there
  for (const [chunks, gone] of [[0, true], [2, true], [3, false]] as const) { // the map shows two chunks beyond the body's own
    const seen = w.where(), later = await w.lay({ crowds: [{ x: (Math.floor(seen.x / 32) + chunks) * 32 + 16, y: seen.y, count: 10, at: w.now() - 60_000 }], maxSeconds: 60 });
    assert.ok(/10 enemies were seen at .* 1 min ago/.test(later.danger!) && /, and gone now/.test(later.danger!) === gone, `${chunks}: ${JSON.stringify({ ...later, line: 0 })}`);
  }
});

test('a crowd farther along is gone round', async () => {
  const w = world(), c = planned().line[150]!, r = await w.lay({ crowds: [{ x: c.x, y: c.y, count: 10, at: w.now() }], maxSeconds: 200 });
  assert.ok(r.ok && w.st.places > 200, JSON.stringify({ ...r, line: 0 }));
  assert.ok([...w.at.values()].every((p) => Math.hypot(p.x + 0.5 - c.x, p.y + 0.5 - c.y) >= 60));
});

test('not started when hurt, without a gun or with too few magazines; a dry run is', async () => {
  const w = world();
  for (const [set, why] of [[{ health: 124 }, /health is 124 of 250/], [{ health: 125, gun: null }, /no gun/], [{ gun: 'pistol', magazines: LEAST_MAGAZINES - 1 }, /39 magazines with you, 40 are/]] as const) {
    Object.assign(w.st, set);
    const r = await w.lay();
    assert.ok(!r.ok && why.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  }
  assert.equal(w.st.places, 0);
  assert.ok((await w.lay({ dryRun: true })).ok);
  w.st.magazines = LEAST_MAGAZINES;
  assert.ok((await w.lay({ maxSeconds: 60 })).ok && w.st.places);
  const more = await w.lay({ magazines: 100 });
  assert.ok(!more.ok && /40 magazines with you, 100 are/.test(more.reason));
});

test('dry run: a nest within 100 tiles of the way is told in words', async () => {
  assert.match((await world().lay({ dryRun: true })).danger!, /^the way passes \d\d tiles from the nest at \d+,\d+: under 100, its biters may come/);
  const w = world();
  w.l.nests.splice(0, 3, P(600, -190));
  const r = await w.lay({ dryRun: true });
  assert.ok(r.ok && r.danger === undefined, r.danger);
});

test('a new order ends the long walk to the next tile', async () => {
  const w = world(200);
  await w.lay({ maxSeconds: 4000 });
  w.stock['transport-belt'] = 3000;
  w.move(P(-90, 150));
  let wanted = false, on = false;
  (w.h as any).walkTo = async () => { wanted = on = true; const s = runningSignal()!; await new Promise((r) => { const t = setTimeout(r, 15_000); s.addEventListener('abort', () => { clearTimeout(t); r(0); }, { once: true }); }); return s.aborted ? { ok: false, reason: 'stopped' } : { ok: true }; };
  const t = Date.now(), before = w.st.places, r = await endingSoon(() => wanted, () => w.lay({ maxSeconds: 4000 }));
  assert.ok(on && r.ok && r.interrupted === 'takeover' && /goes on from what stands/.test(r.next!), JSON.stringify({ ...r, line: 0 }));
  assert.ok(Date.now() - t < 12_000, String(Date.now() - t));
  assert.equal(w.st.places, before);
});

// ----- the plan: what is no way, what is not ours, what stands after the last belt -----

/** 1500 x 800 tiles with a lake over the whole height before the end. */
function shut(bits = TAKEN) {
  const ground = groundOf(-100, -300, 1500, 800);
  box(ground, 900, -300, 940, 499, bits);
  return { ground, belts: NONE, nests: [P(420, 90), P(600, -100), P(700, 260)] };
}

test('no way: other work goes on while it is looked for, and the tile it gets to is told', async () => {
  for (const [what, land] of [['lake', shut()], ['dark', shut(UNKNOWN)]] as const) {
    let turns = 0, most = 0, last = process.cpuUsage();
    const count = () => { const c = process.cpuUsage(last); most = Math.max(most, (c.user + c.system) / 1000); last = process.cpuUsage(); turns++; next = setImmediate(count); };
    let next = setImmediate(count);
    const far: { at?: P } = {}, began = process.cpuUsage(), p = await calmly(planSteps(RUN, land, far), performance.now() + 60_000);
    clearImmediate(next);
    const all = process.cpuUsage(began);
    assert.ok(p && !p.ok && p.gets && p.gets.x === 899, `${what} ${JSON.stringify(p)}`);
    assert.ok(turns >= 5 && most < 150, `${what}: ${turns} turns, the longest ${most} ms`);
    assert.ok((all.user + all.system) / 1000 < 6000, `${what}: ${(all.user + all.system) / 1000} ms`);
    assert.deepEqual(far.at, p.gets);
  }
  const { tiles } = inTheWay(shut(), P(899, 180), B);
  assert.deepEqual([tiles[0], tiles.at(-1)], [P(900, 180), P(940, 180)]);
});

test('planning has an end: after its time it gives nothing', async () => {
  function* forever() { for (;;) yield; }
  const t = performance.now();
  assert.equal(await calmly(forever(), t + 200), undefined);
  assert.ok(performance.now() - t < 5000);
});

test('no way, as the caller reads it: how far a belt gets and what is in the way there', async () => {
  const w = world();
  box(w.l.ground, 940, -200, 960, 399);
  w.st.beyond = 1; // sea all round
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /^no land way from 0,0 to 1000,180 on the charted land\. Narrowest barrier: 21 tiles from 940,\d+ to 960,\d+ \(things that stand there\)\. A belt gets as far as 939,\d+ \(\d+ tiles\), \d+ tiles short of the end$/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  assert.ok(r.part!.tiles! > 900);
  assert.equal(r.next, undefined, 'a belt to there would end nowhere');
});

test('no way: the call to the tile it gets to only when that lies within 10 tiles of the end', async () => {
  for (const [x, off] of [[991, 10], [990, 11]] as const) {
    const w = world();
    box(w.l.ground, x, -200, 996, 399);
    w.st.beyond = 1;
    const r = await w.lay({ dryRun: true });
    assert.ok(!r.ok && r.part!.to.x === x - 1 && r.part!.to.y === 180, JSON.stringify({ ...r, line: 0 }));
    assert.equal(r.next, off <= 10 ? `call long_belt with to_x ${x - 1}, to_y 180` : undefined);
  }
});

test('the last tile is taken: what stands there, and the nearest free tile that a way arrives at', async () => {
  const w = world();
  mark(w.l.ground, B, TAKEN);
  w.st.on = [{ name: 'stone-furnace', ...B }];
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'the last tile 1000,180 is taken: stone-furnace at 1000,180 stands there');
  assert.equal(r.next, 'call long_belt with to_x 1000, to_y 179');
  assert.ok((await w.lay({ dryRun: true, to: P(1000, 179) })).ok);
});

test('the last tile lies in open water: the nearest land farther off that a way arrives at, with how far', async () => {
  const w = world();
  box(w.l.ground, 997, 177, 1003, 183);
  w.st.wet = 'deepwater';
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok);
  assert.equal(r.next, 'call long_belt with to_x 1000, to_y 176 (4 tiles off)');
  assert.ok((await w.lay({ dryRun: true, to: P(1000, 176) })).ok);
});

test('an end within reach of a nest: the nearest tile out of reach, when one lies within 20', async () => {
  for (const [off, found] of [[50, true], [20, false]] as const) {
    const w = world();
    w.l.nests.push(P(1000, 180 + off));
    const r = await w.lay({ dryRun: true });
    assert.ok(!r.ok && /lies \d+ tiles from the nest/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
    if (found) assert.match(r.next!, /^call long_belt with to_x \d+, to_y \d+: \d+ tiles off, out of reach/);
    else assert.match(r.reason, /a way was found to none of the nearest tried within 20 of it/);
  }
});

test('water too wide to dive under: how many tiles of landfill, said to pass only when a way was planned so', async () => {
  const w = world();
  box(w.l.ground, 500, -200, 508, 399);
  w.st.beyond = 1;
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /Narrowest water to cross: 9 tiles from 500,(\d+) to 508,\1; landfill on 9 water tiles lets the belt pass/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
});

test('a belt stands on the last tile: the call that ends before it with join, from behind', async () => {
  const w = world();
  w.at.set(key(B), { ...B, d: 'east', kind: 0, name: 'transport-belt' });
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok);
  assert.equal(r.reason, 'a belt stands already on the last tile 1000,180');
  assert.equal(r.next, 'call long_belt with to_x 999, to_y 180, join true, end_direction east: it ends on the tile before that belt and feeds it');
  const again = await w.lay({ dryRun: true, to: P(999, 180), join: true, endDirection: 'east' });
  assert.ok(again.ok && again.joined?.name === undefined, JSON.stringify({ ...again, line: 0 }));
});

test('a belt on the last tile that is part of a line: named, and no join is given as the next call', async () => {
  const east = { kind: 0, name: 'transport-belt' } as const;
  for (const [what, set] of [
    ['fed from behind', (w: ReturnType<typeof world>) => { w.at.set(key(P(999, 180)), { ...P(999, 180), d: 'east', ...east }); }],
    ['fed from the side', (w: ReturnType<typeof world>) => { w.at.set(key(P(1000, 179)), { ...P(1000, 179), d: 'south', ...east }); }],
    ['dropped on', (w: ReturnType<typeof world>) => { w.st.drops = [[B.x, B.y]]; }],
  ] as const) {
    const w = world();
    w.at.set(key(B), { ...B, d: 'east', ...east });
    set(w);
    const r = await w.lay({ dryRun: true });
    assert.ok(!r.ok && r.next === undefined, `${what}: ${JSON.stringify({ ...r, line: 0 })}`);
    assert.equal(r.reason, 'a belt stands already on the last tile 1000,180: the transport-belt there, facing east: it is part of a line: check what it carries before joining; to join all the same call with join true, the end on the tile before that belt', what);
  }
});

test('the open start of a line with the tile behind it taken: no join from a side is offered', async () => {
  const w = world();
  w.at.set(key(B), { ...B, d: 'east', kind: 0, name: 'transport-belt' });
  mark(w.l.ground, P(999, 180), TAKEN);
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && r.next === undefined && /nothing feeds it, but no way to it from behind \(999,180\)/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
});

test('a taken end behind a wall: no tile two off with a taken tile between is named; what was tried is said', async () => {
  const ring = async (d: number) => {
    const w = world();
    mark(w.l.ground, B, TAKEN);
    const out = d === 1 ? 1 : d + 5; // thicker than an underground pair passes under
    for (let y = -out; y <= out; y++) for (let x = -out; x <= out; x++) if (Math.max(Math.abs(x), Math.abs(y)) >= d) mark(w.l.ground, P(B.x + x, B.y + y), TAKEN);
    w.st.on = [{ name: 'stone-furnace', ...B }];
    const r = await w.lay({ dryRun: false });
    assert.ok(!r.ok);
    return r;
  };
  for (const [d, off] of [[1, 2], [3, 1]] as const) {
    const r = await ring(d);
    assert.match(r.reason, new RegExp(`^the last tile 1000,180 is taken: stone-furnace at 1000,180 stands there\\. The nearest free land is \\d+,\\d+, ${off} tiles? off$`));
    assert.match(r.next!, /^a dry run with to_x \d+, to_y \d+ tells the way from there/);
  }
});

// ----- one dry run answers with a way, or with what a way would cost -----

/** Open land but for what is drawn: A at 0,0, B at 1000,180. */
function plain(draw: (g: Ground) => void) {
  const w = world();
  w.l.ground = groundOf(-700, -700, 2400, 1700);
  w.l.nests.length = 0;
  w.st.beyond = 0;
  draw(w.l.ground);
  return w;
}
/** The calls an answer gives. */
const callsOf = (next: string) => [...next.matchAll(/from_x (-?\d+) from_y (-?\d+) to_x (-?\d+) to_y (-?\d+)(?: end_direction (\w+))?/g)].map((m) => ({ from: P(Number(m[1]), Number(m[2])), to: P(Number(m[3]), Number(m[4])), ...(m[5] ? { endDirection: m[5] as Dir } : {}) }));

test('a lake to walk round, farther off than the strips: the dry run gives the calls, and each of them has a way', async () => {
  const w = plain((g) => box(g, 300, -700, 340, 520));
  const r = await w.lay({ dryRun: true });
  assert.ok(r.ok && /^No way within 288 tiles of the straight line, but one over the land known: \d+ tiles, \d+ transport-belt.*To build, lay it as \d+ calls/.test(r.next!), JSON.stringify({ ...r, line: 0 }));
  assert.ok(r.tiles! > 1500 && r.needs!['transport-belt']! > 1500);
  const calls = callsOf(r.next!);
  assert.ok(calls.length >= 2, r.next);
  assert.deepEqual([calls[0]!.from, calls.at(-1)!.to], [A, B]);
  for (const [i, c] of calls.entries()) {
    const next = calls[i + 1];
    if (next) assert.equal(Math.abs(c.to.x - next.from.x) + Math.abs(c.to.y - next.from.y), 1, 'a piece ends beside the next one');
    const one = await w.lay({ dryRun: true, ...c });
    assert.ok(one.ok, `${i}: ${JSON.stringify({ ...one, line: 0 })}`);
  }
  assert.equal(w.st.places, 0);
});

test('a nest in the only gap: no land way, said once, with the nest and how far it is', async () => {
  const w = plain((g) => { box(g, 500, -700, 520, 60); box(g, 500, 121, 520, 999); });
  w.l.nests.push(P(510, 90));
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /no land way from 0,0 to 1000,180 on the charted land\..*The nest at 510,90, 51\d tiles from the first tile, blocks: without it a way passes \d+ tiles from it/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  assert.equal(r.reason.match(/no land way/g)!.length, 1);
});

test('an island: no land way, and the landfill of the narrowest water', async () => {
  const w = plain((g) => { box(g, 900, 80, 1100, 280); for (let x = 950; x <= 1050; x++) for (let y = 130; y <= 230; y++) g.cells[(y - g.y) * g.w + x - g.x] = 0; });
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /no land way .*Narrowest (water to cross|barrier): 50 tiles from/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
});

test('an end in the middle of a lake: one dry run goes on to the nearest free land and plans to it', async () => {
  const w = plain((g) => box(g, 970, 150, 1030, 210));
  w.st.wet = 'deepwater';
  const r = await w.lay({ dryRun: true });
  assert.ok(r.ok && /The nearest free land is \d+,\d+, 31 tiles off; this is the plan to there: call long_belt with from_x 0 from_y 0 to_x \d+ to_y \d+$/.test(r.next!), JSON.stringify({ ...r, line: 0 }));
  assert.ok(r.tiles! > 900);
});

test('a line of somebody else beside the way, fed by nothing, is not taken in, 1 tile or 10 tiles off; it is told', () => {
  for (const off of [1, 10]) {
    const at = new Map<string, Piece>();
    for (let x = 0; x < 300; x++) at.set(key(P(x, off)), { ...P(x, off), d: 'east', kind: 0, name: 'transport-belt' });
    const ground = groundOf(-50, -60, 500, 150), belts = { at, drops: new Set<string>() };
    for (const p of at.values()) mark(ground, p, 17);
    mark(ground, P(300, off), TAKEN);
    const p = planLong({ from: A, to: P(310, 0), under: 4 }, { ground, belts, nests: [], laid: new Set() });
    assert.ok(p.ok && p.parts.length === p.line.length && !p.line.some((e) => at.has(key(e))), `${off}: ${p.ok ? `${p.parts.length} of ${p.line.length}` : p.reason}`);
    assert.deepEqual(othersBy(p.line, belts, P(310, 0)), [{ from: P(0, off), to: P(299, off), belts: 300 }]);
  }
});

test('the tile after the last belt is blocked: the last belts are turned round it, as few as do', () => {
  const ask = { from: A, to: P(60, 0), under: 4 };
  const stand = (n: number, ...blocked: P[]) => {
    const belts = built(Array.from({ length: n }, (_, x) => ({ name: 'transport-belt', x: x + 0.5, y: 0.5, direction: 'east' as Dir }))), ground = groundOf(-20, -30, 120, 60);
    for (const p of belts.at.values()) mark(ground, p, 17);
    for (const p of blocked) mark(ground, p, UNKNOWN);
    return { ground, belts, nests: [], laid: new Set(belts.at.keys()) };
  };
  const one = planLong(ask, stand(20, P(20, 0)));
  assert.ok(one.ok, JSON.stringify(one));
  assert.ok(key(one.parts[0]!) === '19,0' && one.parts[0]!.direction !== 'east' && one.parts[0]!.name === 'transport-belt', JSON.stringify(one.parts[0]));
  assert.equal(follow(built(one.line), built(one.line).at.get('0,0')!, P(60, 0)).end.why, 'last');
  // a pocket: the belt has to turn off four tiles before
  const pocket = [P(20, 0), ...[17, 18, 19].flatMap((x) => [P(x, 1), P(x, -1)])], four = planLong(ask, stand(20, ...pocket));
  assert.ok(four.ok && key(four.parts[0]!) === '16,0', JSON.stringify(four.ok ? four.parts[0] : four));
  assert.ok(!four.line.some((e) => ['17,0', '18,0', '19,0'].includes(key(e))), 'the belts cut off are no part of the run');
  // the call after it, with those three still standing there
  const left = stand(20, ...pocket);
  for (const e of four.parts) { left.belts.at.set(key(e), { x: Math.floor(e.x), y: Math.floor(e.y), d: e.direction!, kind: 0, name: e.name }); mark(left.ground, P(Math.floor(e.x), Math.floor(e.y)), 17); left.laid.add(key(e)); }
  left.belts.at.delete('40,' + [...left.belts.at.values()].find((p) => p.x === 40)!.y);
  const again = planLong(ask, { ...left, ground: (() => { const g = groundOf(-20, -30, 120, 60); for (const p of left.belts.at.values()) mark(g, p, 17); for (const p of pocket) mark(g, p, UNKNOWN); return g; })() });
  assert.ok(again.ok && again.parts.length === 1, JSON.stringify(again.ok ? again.parts : again));
});

test('with join: never into the side of an underground belt, where one lane only gets in', () => {
  const at = new Map<string, Piece>([['60,-1', { ...P(60, -1), d: 'east', kind: 1, name: 'underground-belt', pair: '64,-1' }], ['64,-1', { ...P(64, -1), d: 'east', kind: 2, name: 'underground-belt', pair: '60,-1' }]]);
  const ground = groundOf(-20, -30, 120, 60), belts = { at, drops: new Set<string>() };
  for (const p of at.values()) mark(ground, p, TAKEN | BELTS | UNDER_EW);
  const p = planLong({ from: P(60, 20), to: P(60, 0), under: 4, join: true, endDirection: 'north' }, { ground, belts, nests: [] });
  assert.ok(!p.ok && /into the side of the underground at 60,-1/.test(p.reason), JSON.stringify(p));
});

test('an underground output whose input is gone, over the full 4 tiles: the input goes back to its place', () => {
  const ground = groundOf(-20, -30, 120, 60);
  box(ground, 11, -30, 14, 29);
  const line: PlanEntry[] = Array.from({ length: 41 }, (_, x) => x).filter((x) => x < 11 || x > 14).map((x) => ({ name: x === 10 || x === 15 ? 'underground-belt' : 'transport-belt', x: x + 0.5, y: 0.5, direction: 'east' as Dir, ...(x === 10 ? { underground: 'input' as const } : x === 15 ? { underground: 'output' as const } : {}) }));
  const belts = built(line, (e) => key(e) === '10,0');
  for (const p of belts.at.values()) mark(ground, p, 17 | (p.kind ? UNDER_EW : 0));
  const p = planLong({ from: A, to: P(40, 0), under: 4 }, { ground, belts, nests: [], laid: new Set(belts.at.keys()) });
  assert.ok(p.ok && p.parts.length === 1 && key(p.parts[0]!) === '10,0' && p.parts[0]!.underground === 'input', JSON.stringify(p));
});

test('an underground input whose output is gone does not pair with one beyond another pair on the same axis', () => {
  const ground = groundOf(-20, -30, 120, 60), at = new Map<string, Piece>();
  for (let x = 0; x < 10; x++) at.set(key(P(x, 0)), { ...P(x, 0), d: 'east', kind: 0, name: 'transport-belt' });
  at.set('10,0', { ...P(10, 0), d: 'east', kind: 1, name: 'underground-belt' });
  // a rock beside it, then somebody else's end: an output beyond that one would pair with it
  mark(ground, P(11, 0), TAKEN);
  at.set('12,0', { ...P(12, 0), d: 'west', kind: 1, name: 'underground-belt' });
  for (const p of at.values()) mark(ground, p, 17 | (p.kind ? UNDER_EW : 0));
  const p = planLong({ from: A, to: P(40, 0), under: 4 }, { ground, belts: { at, drops: new Set() }, nests: [], laid: new Set() });
  assert.ok(!p.ok && /10,0 has no room for its other end/.test(p.reason), JSON.stringify(p.ok ? p.parts.slice(0, 3) : p));
});

// ----- reach of nests and worms, a line of somebody else at from, bounded reads -----

const strip = (nests: (P & { worm?: boolean; name?: string })[], belts = NONE) => ({ ground: groundOf(-10, -4, 230, 8), belts, nests });
const nearest = (line: PlanEntry[], n: P) => Math.min(...line.map((e) => Math.hypot(e.x - n.x, e.y - n.y)));
const ASK = { from: A, to: P(200, 0), under: 4 };

test('a big worm is kept 48 tiles off and a behemoth 58, where 45 would have had a way', () => {
  const at = P(100, 50);
  const big = planLong(ASK, strip([{ ...at, worm: true, name: 'big-worm-turret' }]));
  assert.ok(big.ok && nearest(big.line, at) >= 48, JSON.stringify(big.ok ? nearest(big.line, at) : big));
  const behemoth = planLong(ASK, strip([{ ...at, worm: true, name: 'behemoth-worm-turret' }]));
  assert.ok(!behemoth.ok, JSON.stringify(behemoth.ok && nearest(behemoth.line, at)));
});

test('an end inside the reach of a nest is refused with the nest and the distance; just outside it is kept', () => {
  const near = planLong(ASK, strip([P(220, 0)]));
  assert.ok(!near.ok && /^the last tile 200,0 lies 19 tiles from the nest at 220,0, and a belt keeps 60 from it/.test(near.reason), JSON.stringify(near));
  const worm = planLong(ASK, strip([{ ...P(-30, 0), worm: true, name: 'behemoth-worm-turret' }]));
  assert.ok(!worm.ok && /^the first tile 0,0 lies 30 tiles from the behemoth worm at -30,0, and a belt keeps 58/.test(worm.reason), JSON.stringify(worm));
  const out = planLong(ASK, strip([P(261, 0)]));
  assert.ok(out.ok && nearest(out.line, P(261, 0)) >= 60, JSON.stringify(out));
});

test('a gap in a standing belt within reach of a nest is not mended', () => {
  const full = planLong(ASK, strip([]));
  assert.ok(full.ok);
  const belts = built(full.line, (_, i) => i === 100);
  const p = planLong(ASK, { ...strip([P(100, 40)], belts), laid: new Set(belts.at.keys()) });
  assert.ok(!p.ok && /^the part at 100,0 would lie \d+ tiles from the nest or worm at 100,40/.test(p.reason), JSON.stringify(p));
});

test('the look carries what kind of worm it is, also where the map read does not say', async () => {
  const w = world(200), worm = { x: 1000, y: 232, worm: true, name: 'behemoth-worm-turret' };
  w.l.nests.splice(0, 3, { x: 1000, y: 232, worm: true } as P);
  useKnown(w.h.bridge, { dangers: async () => [worm] } as unknown as Known);
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /^the last tile 1000,180 lies 51 tiles from the behemoth worm at 1000,232/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
});

test('dry run: from on a line that no call laid is told, with the place the run would start', async () => {
  const w = world(200);
  for (let x = 0; x < 12; x++) w.at.set(key(P(x, 0)), { ...P(x, 0), d: 'east', kind: 0, name: 'transport-belt' });
  const r = await w.lay({ dryRun: true });
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.carried_on!, /stands at 0,0 and runs 12 belts to 11,0: .* first new part at \d+,-?\d+$/);
  for (let x = 0; x < 12; x++) w.laid.add(key(P(x, 0)));
  assert.equal((await w.lay({ dryRun: true })).carried_on, undefined);
});

test('a long way is read in pieces of 128 tiles a side at most, and the pieces make one belt', async () => {
  const areas: { left_top: P; right_bottom: P }[] = [];
  const bridge = { raw: async (r: { code: string }) => {
    areas.push(JSON.parse(r.code.match(/\[==\[(.*)\]==\]/s)![1]!).area);
    return { ok: true, result: JSON.stringify({ belts: [[128.5, 0.5, DIR_NUM.east, 0, 'transport-belt']], drops: [[1, 2]] }) };
  } };
  const got = await readRun({ name: 'a1', bridge } as unknown as LongHands, { left_top: P(0, 0), right_bottom: P(1000, 300) });
  assert.equal(areas.length, 8 * 3);
  assert.ok(areas.every((a) => a.right_bottom.x - a.left_top.x <= 128 && a.right_bottom.y - a.left_top.y <= 128));
  assert.equal(areas.reduce((n, a) => n + (a.right_bottom.x - a.left_top.x) * (a.right_bottom.y - a.left_top.y), 0), 1000 * 300);
  assert.deepEqual([[...got.at.keys()], [...got.drops]], [['128,0'], ['1,2']]);
});

test('a remembered nest the map no longer shows blocks no belt; one that is listed (standing, or under fog) still does', async () => {
  const nest = { x: B.x + 19, y: B.y, worm: false };
  const run = async (listed: boolean) => {
    const w = world(), gone: P[] = [];
    w.l.nests.length = 0;
    if (listed) w.l.nests.push(nest);
    useKnown(w.h.bridge, { dangers: async () => [nest], turrets: async () => [], allows: async () => undefined, noClearing: async () => false, gone: async (n) => { gone.push(...n); } } as Known);
    return { r: await w.lay({ dryRun: true }), gone, maps: w.st.maps };
  };
  const off = await run(false), on = await run(true);
  assert.ok(off.r.ok, JSON.stringify(off.r));
  assert.deepEqual(off.gone.map(({ x, y }) => ({ x, y })), [{ x: nest.x, y: nest.y }]);
  assert.ok(!on.r.ok && /18 tiles from/.test(on.r.reason), JSON.stringify(on.r));
  assert.deepEqual(on.gone, []);
  assert.equal(off.maps, on.maps, 'no gesture of its own: the map shown for the belt is the one read');
});

/** A wall with one gap, and in the gap a loose stub of belts that nothing feeds. */
function stubbed(drops: [number, number][] = []) {
  const w = plain((g) => { box(g, 500, -700, 505, 89); box(g, 500, 91, 505, 999); });
  for (let x = 496; x <= 507; x++) w.at.set(key(P(x, 90)), { ...P(x, 90), d: 'west', kind: 0, name: 'transport-belt' });
  w.st.drops = drops;
  return w;
}

test('loose belts block the only gap: the answer names those to lift, and with them gone there is the way', async () => {
  const w = stubbed();
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /no way past the loose belts that stand\. With (\d+) of them lifted a way was planned: \d+ tiles/.test(r.reason) && !/no land way|landfill|train/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  const lift = r.next!.match(/^lift the belts at (.*) \(pick_up_entity/)![1]!.split(' ');
  assert.ok(lift.length >= 4 && lift.every((k) => /^\d+,90$/.test(k)), r.next);
  for (const k of lift) w.at.delete(k);
  assert.ok((await w.lay({ dryRun: true })).ok);
});

test('belts a machine drops on are never named to lift', async () => {
  const r = await stubbed([[507, 90]]).lay({ dryRun: true });
  assert.ok(!r.ok && !/lift/.test(`${r.reason} ${r.next ?? ''}`), JSON.stringify({ ...r, line: 0 }));
});

test('the standing run is named, what blocks is measured from its end, and landfill that does not help is not advised', async () => {
  const w = plain((g) => { box(g, 500, -700, 520, 60); box(g, 500, 121, 520, 999); box(g, 800, -700, 801, 999); });
  w.l.nests.push(P(510, 90));
  for (let x = 0; x <= 200; x++) w.at.set(key(P(x, 0)), { ...P(x, 0), d: 'east', kind: 0, name: 'transport-belt' });
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /^The run from 0,0 stands 201 belts to 200,0\. no land way from the run's end 200,0 to 1000,180/.test(r.reason) && !/landfill on \d+ water tiles lets|train/.test(r.reason), JSON.stringify({ ...r, line: 0 }));
  const far = Number(r.reason.match(/(\d+) tiles from the run's end, blocks/)?.[1]);
  assert.ok(far > 300 && far < 340, r.reason);
});

test('a search that runs out of time says so, and nothing about the land', async (t) => {
  const w = plain((g) => box(g, 500, -700, 520, 999));
  let now = 0;
  t.mock.method(performance, 'now', () => (now += 6000));
  const r = await w.lay({ dryRun: true });
  assert.ok(!r.ok && /planning time \(20 s\) ran out.*whether there is a way is not known/.test(r.reason) && !/no land way|landfill/.test(r.reason) && !r.seen, JSON.stringify({ ...r, line: 0 }));
});

test('a belt that already stands on a long way round is said to stand: no calls to lay it', async () => {
  const w = plain((g) => box(g, 300, -700, 340, 520));
  for (const c of callsOf((await w.lay({ dryRun: true })).next!)) assert.ok((await w.lay(c)).ok);
  const r = await w.lay({ dryRun: true });
  assert.ok(r.ok && r.through && r.left === 0 && !r.next, JSON.stringify({ ...r, line: 0 }));
});
