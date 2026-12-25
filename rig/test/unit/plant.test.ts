// Unit: what keeps a steam plant from running, on the row of a live game: six boilers facing south with their engines, water from the east,
// four of them rebuilt facing north. And fix_power on such a plant: it turns them, names a gap with its tile, says when a pump or coal lacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boilersOf, faultOf, pipeGap, whyDry, wrongWay, type Boiler, type End, type Engine, type Lost, type Plant, type Port, type Run } from '../../src/plant.ts';
import { fixPower, type FixHands } from '../../src/routines/fix-power.ts';
import { notAsBefore, rowFacing } from '../../src/as-it-stood.ts';

type XY = { x: number; y: number };
const XS = [-168.5, -165.5, -162.5, -159.5, -156.5, -153.5], BY = 125, EY = 128.5;
const around = (p: XY, hx: number, hy: number) => ({ left_top: { x: p.x - hx, y: p.y - hy }, right_bottom: { x: p.x + hx, y: p.y + hy } });

/** The row as the game joins it: boilers pass water to their neighbours when both face alike, the pipe comes from the east. */
function plant(o: { north?: number[]; empty?: number[]; /** Missing tiles of the pipe from x -151.5 to -143.5. */ gap?: number[]; pump?: boolean }): Plant {
  const PIPE = Array.from({ length: 9 }, (_, i) => -151.5 + i).filter((x) => !o.gap?.includes(x)), yes = o.pump !== false;
  const up = (x: number) => !!o.north?.includes(x);
  // the pieces of the water line, each with its open sides, west to east
  type Piece = { name: string; x: number; row: number; w: number; e: number; boiler?: number };
  const pieces: Piece[] = [...XS.map((x) => ({ name: 'boiler', x, row: up(x) ? 125.5 : 124.5, w: x - 1.5, e: x + 1.5, boiler: x })), ...PIPE.map((x) => ({ name: 'pipe', x, row: 124.5, w: x - 0.5, e: x + 0.5 })), ...(yes ? [{ name: 'offshore-pump', x: -142.5, row: 124.5, w: -143, e: Infinity }] : [])];
  const east = (p: Piece) => pieces.find((q) => q.row === p.row && Math.abs(q.w - p.e) < 0.1), west = (p: Piece) => pieces.find((q) => q.row === p.row && Math.abs(q.e - p.w) < 0.1);
  const port = (p: Piece, side: 'w' | 'e'): Port => ({ x: side === 'w' ? p.w - 0.5 : p.e + 0.5, y: p.row, dx: side === 'w' ? -1 : 1, dy: 0, ...((side === 'w' ? west(p) : east(p)) ? { to: (side === 'w' ? west(p) : east(p))!.name } : {}) });
  const runs: Run[] = [], runOf = new Map<Piece, number>();
  for (const p of pieces) if (!west(p)) {
    const r: Run = { id: runs.length + 1, pieces: 0, pumps: 0, water: false, ends: [] };
    runs.push(r);
    for (let q: Piece | undefined = p; q; q = east(q)) {
      runOf.set(q, r.id); r.pieces++;
      if (q.name === 'offshore-pump') { r.pumps++; r.water = true; }
      for (const s of (Number.isFinite(q.e) ? ['w', 'e'] : ['w']) as ('w' | 'e')[]) { const e = port(q, s); if (!e.to) r.ends.push({ ...e, name: q.name, of: { x: q.x, y: q.row }, dead: true } as End); }
    }
  }
  const boilers: Boiler[] = XS.map((x) => {
    const p = pieces.find((q) => q.boiler === x)!, run = runOf.get(p)!, wet = runs[run - 1]!.water, fuel = o.empty?.includes(x) ? 0 : 5, steam: Port = up(x) ? { x, y: BY - 1.5, dx: 0, dy: -1 } : { x, y: BY + 1.5, dx: 0, dy: 1, to: 'steam-engine' };
    return { name: 'boiler', x, y: BY, direction: up(x) ? 0 : 8, box: around({ x, y: BY }, 1.29, 0.79), status: wet ? (fuel ? 'working' : 'no_fuel') : 'no_input_fluid', fuel, water: wet ? 200 : 0, steam: wet && fuel ? 200 : 0, ports: [port(p, 'w'), port(p, 'e')], out: [steam], run };
  });
  const engines: Engine[] = XS.map((x, i) => ({ name: 'steam-engine', x, y: EY, box: around({ x, y: EY }, 1.25, 2.35), status: 'working', steam: up(x) ? 0 : boilers[i]!.steam, ports: [{ x, y: EY - 3, dx: 0, dy: -1, ...(up(x) ? {} : { to: 'boiler' }) }, { x, y: EY + 3, dx: 0, dy: 1 }] }));
  return { boilers, engines, pumps: yes ? [{ name: 'offshore-pump', x: -142.5, y: 124.5, status: 'working', run: runs.find((r) => r.pumps)!.id }] : [], runs };
}

test('the case of the game: four boilers facing north, their engines south of them, are the wrong way round; a sound plant has no fault', () => {
  const p = plant({ north: XS.slice(0, 4) });
  assert.match(wrongWay(p.boilers[3]!, p)!, /^the boiler at -159\.5, 125 faces north, its steam-engine stands to the south of it at -159\.5, 128\.5$/);
  // sure only where water waits: each turn makes the next one sure
  assert.deepEqual(p.boilers.map((b) => faultOf(b, p)?.kind), ['water', 'water', 'water', 'turned', undefined, undefined]);
  assert.match(faultOf(p.boilers[0]!, p)!.why, /may stand the wrong way round/);
  assert.deepEqual(boilersOf(p.engines[0]!, p).map((b) => b.x), [-168.5]);
  const good = plant({});
  assert.deepEqual(good.boilers.map((b) => faultOf(b, good)), Array(6).fill(undefined));
});

test('without an engine behind it, or without water that waits for it, a boiler is not turned', () => {
  const bare = plant({ north: [-159.5] });
  bare.engines = [];
  assert.equal(wrongWay(bare.boilers[3]!, bare), undefined);
  assert.equal(faultOf(bare.boilers[3]!, bare)?.kind, 'water');
  const dry = plant({ north: [-159.5], pump: false });
  assert.equal(wrongWay(dry.boilers[3]!, dry), undefined);
});

test('nothing is turned while a part of a plant is missing within 6 tiles of the boiler or its engine, or that cannot be told', () => {
  const p = plant({ north: [-159.5] }), b = p.boilers[3]!, e = p.engines[3]!, sure = () => !!wrongWay(b, p);
  assert.ok(sure());
  for (const [name, x, y, turns] of [['pipe', b.x - 6, b.y, false], ['pipe', b.x - 6.5, b.y, true], ['boiler', e.x, e.y + 6, false], ['steam-engine', b.x, b.y - 6, false], ['steam-engine', b.x, b.y - 6.5, true], ['boiler', b.x, b.y, true] /* it stands again */] as const) {
    p.lost = [{ name, x, y }];
    assert.equal(sure(), turns, `${name} at ${x}, ${y}`);
    if (!turns) assert.match(faultOf(b, p)!.why, new RegExp(`may stand the wrong way round, but the ${name} lost at .* is not built again`));
  }
  p.lost = 'unknown';
  assert.ok(!sure() && /the list of losses could not be read/.test(faultOf(b, p)!.why));
  p.lost = [];
  for (const o of [b, e]) {
    o.ghost = { name: 'pipe', x: 1, y: 2 };
    assert.ok(!sure() && /a ghost of a pipe lies at 1, 2/.test(faultOf(b, p)!.why));
    delete o.ghost; o.edge = true;
    assert.ok(!sure() && /the map shown ends beside/.test(faultOf(b, p)!.why));
    delete o.edge;
  }
  assert.ok(sure());
});

test('a dry boiler behind a turned one names that one; a gap is named with its tile or its ends; no pump is said', () => {
  const p = plant({ north: [-156.5] });
  const behind = faultOf(p.boilers[0]!, p)!;
  assert.equal(behind.kind, 'water');
  assert.match(behind.why, /the boiler at -156\.5, 125 beside it stands the wrong way round/);
  const one = plant({ gap: [-147.5] });
  assert.deepEqual(whyDry(one.boilers[0]!, one), { why: 'the boiler at -168.5, 125 has no water: a pipe is missing at -147.5, 124.5', next: 'place a pipe at -147.5, 124.5' });
  const three = plant({ gap: [-148.5, -147.5, -146.5] });
  assert.match(whyDry(three.boilers[0]!, three).why, /3 pipes are missing from -148\.5, 124\.5 to -146\.5, 124\.5$/);
  const none = plant({ pump: false });
  assert.match(whyDry(none.boilers[0]!, none).why, /no offshore pump on the map/);
});

test('two pipes that run side by side are no gap', () => {
  const run = (id: number, y: number, dead?: true): Run => ({ id, pieces: 3, pumps: 0, water: false, ends: [{ x: 5.5, y, dx: 0, dy: y < 1 ? 1 : -1, name: 'pipe', of: { x: 5.5, y: 0 }, ...(dead ? { dead } : {}) }] });
  assert.equal(pipeGap(run(1, 0.5), run(2, 0.5)), undefined);
  assert.equal(pipeGap(run(1, 0.5, true), run(2, 0.5))?.tiles, 1);
});

/** fix_power on this plant: a turn puts a boiler right, coal fills it. */
function world(o: Parameters<typeof plant>[0] & { coal?: number; /** What the bag holds instead. */ fuel?: string; refuse?: string; /** Boilers a teammate claims. */ claimed?: number[]; /** Boilers an inserter feeds from a belt. */ belted?: number[]; /** Of those inserters. */ inserter?: string; lost?: () => Promise<Lost[]> }) {
  const st = { north: [...(o.north ?? [])], empty: [...(o.empty ?? [])], coal: o.coal ?? 0, log: [] as string[], pos: { x: -160, y: 120 }, selected: null as null | { name: string; position: XY } };
  const type = (n: string) => (n === 'boiler' ? 'boiler' : n === 'steam-engine' ? 'generator' : 'offshore-pump');
  const read = () => { const p = plant({ ...o, north: st.north, empty: st.empty }); for (const b of p.boilers) if (o.belted?.includes(b.x)) b.belt = { x: b.x, y: BY - 2.5, status: o.inserter ?? 'waiting_for_source_items' }; return p; };
  const hands: any = {
    name: 'a1', bridge: { raw: async (r: any) => ({ ok: true, result: JSON.stringify(r.code.includes('local e = P.selected') ? { ...st.selected, type: type(st.selected!.name), status: read().boilers.find((b) => b.x === st.selected!.position.x)?.status ?? 'no_input_fluid' } : {}) }) },
    self: async () => ({ position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, inventory: st.coal ? [{ name: o.fuel ?? 'coal', count: st.coal }] : [], cursor: null, crafting: [] }),
    nearby: async (_r: number, q: any) => [{ name: q.names[0], type: type(q.names[0]), position: q.center, box: around(q.center, 1, 1), direction: 0, minable: true, dist: 0 }],
    walkTo: async (p: XY) => { st.pos = p; return { ok: true, position: p }; }, select: async (e: any) => { st.selected = e; return { ok: true }; },
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.log.push('release'); },
    rotateEntity: async (e: any, d: string) => { if (o.refuse || o.claimed?.includes(e.position.x)) return { ok: false, reason: o.refuse ?? 'refused: claimed by kit' }; st.log.push(`${e.position.x} ${d}`); st.north = st.north.filter((x) => x !== e.position.x); return { ok: true, entity: e }; },
    insertInto: async (e: any, i: string, n: number) => { st.log.push(`${i} ${e.position.x}`); st.coal -= n; st.empty = st.empty.filter((x) => x !== e.position.x); return { ok: true, moved: n }; },
  };
  const go = (name: string, x: number, y: number) => fixPower(hands as FixHands, { machine: { name, position: { x, y } }, ...(o.lost ? { lost: o.lost } : {}), plant: async () => read(), map: async (a) => ({ ok: true, value: { rect: a } }) });
  const quick = (name: string, x: number, y: number) => { let t = 0; return fixPower(hands as FixHands, { machine: { name, position: { x, y } }, ...(o.lost ? { lost: o.lost } : {}), plant: async () => read(), map: async (a) => ({ ok: true, value: { rect: a } }), now: () => (t += 1500) }); };
  return { st, go, /** The same on a clock that runs ahead. */ quick };
}

/** Rows one behind the other, all facing north: boiler, its engine north of it; the engine of the next row ends at the back of the first. */
function stacked(o: { fed?: 'boiler' | 'pipe' | 'ghost' | 'engine'; water?: number; own?: 'ghost' | 'lost'; rear?: 'lost'; mate?: boolean; joined?: boolean; /** No water at its back. */ far?: boolean }): Plant {
  const b = (x: number, y: number, to?: string): Boiler => ({ name: 'boiler', x, y, direction: 0, box: around({ x, y }, 1.29, 0.79), status: 'no_input_fluid', fuel: 5, water: 0, steam: 0, ports: [{ x: x - 2, y: y + 0.5, dx: -1, dy: 0 }, { x: x + 2, y: y + 0.5, dx: 1, dy: 0 }], out: [{ x, y: y - 1.5, dx: 0, dy: -1, ...(to ? { to } : {}) }], run: 1 });
  const e = (y: number, south: Partial<Port>, north: Partial<Port> = {}): Engine => ({ name: 'steam-engine', x: 0, y, box: around({ x: 0, y }, 1.25, 2.35), steam: 0, ports: [{ x: 0, y: y - 3, dx: 0, dy: -1, ...north }, { x: 0, y: y + 3, dx: 0, dy: 1, ...south }] });
  const first = { ...b(0, 0), water: o.water ?? 0 };
  if (o.own === 'ghost') first.ghost = { name: 'steam-engine', x: 0, y: -3.5 };
  if (o.joined) first.ports[0]!.to = 'pipe';
  const lost = [...(o.own === 'lost' ? [{ name: 'steam-engine', x: 0, y: -3.5 }] : []), ...(o.rear ? [{ name: 'boiler', x: 0, y: 7 }] : [])];
  // a neighbour's pipe with water ends at its back, where its own water side would be after a turn
  const wet: Run = { id: 2, pieces: 3, pumps: 1, water: true, ends: [{ x: -1, y: -0.5, dx: 1, dy: 0, name: 'pipe', of: { x: -2, y: -0.5 }, dead: true }] };
  const boilers = [first], engines = [e(3.5, o.fed === 'boiler' ? { to: 'boiler' } : o.fed === 'pipe' ? { to: 'pipe' } : o.fed === 'ghost' ? { ghost: 'boiler' } : o.fed === 'engine' ? { to: 'steam-engine' } : {})];
  if (o.fed === 'boiler') boilers.push(b(0, 7, 'steam-engine'));
  if (o.fed === 'engine') { engines.push(e(8.5, { to: 'boiler' }, { to: 'steam-engine' })); boilers.push(b(0, 12, 'steam-engine')); }
  if (o.mate) boilers.push(b(3, 0, 'steam-engine'));
  return { boilers, engines, pumps: [], runs: [{ id: 1, pieces: 1, pumps: 0, water: false, ends: [] }, ...(o.far ? [] : [wet])], lost };
}

test('stacked rows, its own engine gone, water of a neighbour at its back: a boiler that may stand right is named, not turned', () => {
  for (const o of [{ fed: 'boiler' }, { fed: 'pipe' }, { fed: 'ghost' }, { fed: 'engine' }, { water: 200 }, { own: 'ghost' }, { own: 'lost' }, { rear: 'lost' }, { mate: true }, { joined: true }, { far: true }] as Parameters<typeof stacked>[0][]) {
    const p = stacked(o);
    assert.equal(wrongWay(p.boilers[0]!, p), undefined, JSON.stringify(o));
    assert.match(faultOf(p.boilers[0]!, p)!.why, /the steam-engine at 0, 3\.5 behind it has an open end, so it may stand the wrong way round/, JSON.stringify(o));
  }
  const alone = stacked({});
  assert.match(wrongWay(alone.boilers[0]!, alone)!, /faces north, its steam-engine stands to the south/);
});

test('a wrong boiler a teammate claims is passed over and named, the others are turned', async () => {
  const w = world({ north: [-165.5, -162.5, -159.5], claimed: [-165.5] }), r = await w.go('boiler', -156.5, BY);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(w.st.north, [-165.5]);
  assert.equal(r.did.length, 2);
  assert.ok(r.also?.some((a) => /could not turn the boiler at -165\.5, 125 to south: refused: claimed by kit/.test(a)), JSON.stringify(r));
});

test('fix_power turns nothing near a part the team noted as lost, nor when that list cannot be read', async () => {
  for (const [lost, why] of [[async () => [{ name: 'pipe', x: -159.5, y: 120.5 }], /the pipe lost at -159\.5, 120\.5 is not built again/], [async () => { throw new Error('locked'); }, /the list of losses could not be read/]] as const) {
    const w = world({ north: [-159.5], lost }), r = await w.go('boiler', -159.5, BY);
    assert.ok(!r.ok && !r.did.length && why.test(r.cause), JSON.stringify(r));
    assert.deepEqual(w.st.north, [-159.5]);
  }
  assert.ok((await world({ north: [-159.5], lost: async () => [] }).go('boiler', -159.5, BY)).ok);
});

test('the empty boiler asked about gets any fuel the bag holds, also when it is dry; never one an inserter feeds from a belt', async () => {
  const solid = world({ empty: [-162.5], coal: 8, fuel: 'solid-fuel' }), r = await solid.go('boiler', -162.5, BY);
  assert.ok(r.ok && r.did[0] === 'put 8 solid-fuel in the boiler at -162.5, 125', JSON.stringify(r));
  const dry = world({ empty: [-168.5], gap: [-147.5], coal: 30 }), d = await dry.go('boiler', -168.5, BY);
  assert.ok(!d.ok && d.did[0] === 'put 20 coal in the boiler at -168.5, 125' && /a pipe is missing at -147\.5/.test(d.cause), JSON.stringify(d));
  const turned = world({ north: [-162.5], empty: [-162.5], coal: 30 }), t = await turned.go('boiler', -168.5, BY);
  assert.ok(t.did.includes('put 20 coal in the boiler at -162.5, 125'), JSON.stringify(t));
  const dark = world({ empty: [-162.5], belted: [-162.5], inserter: 'no_power', coal: 30 }), k = await dark.go('boiler', -162.5, BY);
  assert.ok(k.ok && k.did[0] === 'put 20 coal in the boiler at -162.5, 125' && /the inserter that feeds it from the belt at -162\.5, 122\.5 has no power/.test(k.cause), JSON.stringify(k));
  const belt = world({ empty: [-162.5], belted: [-162.5], coal: 30 }), b = await belt.quick('boiler', -162.5, BY);
  assert.ok(!b.ok && !b.did.length && /an inserter \(waiting_for_source_items\) feeds it from the belt at -162\.5, 122\.5/.test(b.cause) && /not by hand/.test(b.reason), JSON.stringify(b));
});

test('fix_power on a boiler, or its engine, turns every wrongly turned boiler of the row and says so', async () => {
  for (const [name, y] of [['boiler', BY], ['steam-engine', EY]] as const) {
    const w = world({ north: XS.slice(0, 4) }), r = await w.go(name, -162.5, y);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(w.st.north, []);
    assert.equal(r.did.length, 4);
    assert.deepEqual(r.did.map((d) => /at (-[\d.]+), 125 from north to south$/.exec(d)?.[1]), ['-159.5', '-162.5', '-165.5', '-168.5']); // from the water on
    assert.match(r.cause, /faces north, its steam-engine stands to the south/);
  }
});

test('fix_power names the missing pipe, feeds an empty boiler, says when coal lacks and names the others that do not run', async () => {
  const gap = await world({ gap: [-147.5] }).go('offshore-pump', -142.5, 124.5);
  assert.ok(!gap.ok && gap.reason === 'place a pipe at -147.5, 124.5' && /has no water: a pipe is missing at/.test(gap.cause) && gap.also?.length, JSON.stringify(gap));
  const fed = world({ empty: [-162.5, -165.5], coal: 30 }), r = await fed.go('boiler', -162.5, BY);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(fed.st.log.filter((l) => l !== 'release'), ['coal -162.5']);
  assert.deepEqual(r.also, ['the boiler at -165.5, 125 has no fuel']);
  const bare = await world({ empty: [-162.5] }).go('boiler', -162.5, BY);
  assert.ok(!bare.ok && /you carry no coal/.test(bare.reason) && bare.missing?.coal, JSON.stringify(bare));
  const fine = await world({}).go('boiler', -162.5, BY);
  assert.ok(fine.ok && /^nothing is wrong/.test(fine.cause) && !fine.did.length, JSON.stringify(fine));
});

test('a turn that is refused ends the call with the reason, hands released', async () => {
  const w = world({ north: [-162.5], refuse: 'refused: claimed by kit' }), r = await w.go('boiler', -162.5, BY);
  assert.ok(!r.ok && /could not turn the boiler at -162\.5, 125 to south: refused: claimed by kit/.test(r.reason), JSON.stringify(r));
  assert.ok(w.st.log.includes('release'));
});

test('the way of a row: only the next ones side by side with it, at least one running, and all agreeing', () => {
  const o = (x: number, y: number, direction: number, status = 'working') => ({ x, y, direction, status }), me = { x: 0, y: 0 };
  assert.deepEqual(rowFacing(me, [o(3, 0, 8, 'full_output')]), { direction: 8, like: { x: 3, y: 0 } });
  // past others that are lost too, not over an aisle
  assert.deepEqual(rowFacing(me, [o(9, 0, 8)], [{ x: 3, y: 0 }, { x: 6, y: 0 }]), { direction: 8, like: { x: 9, y: 0 } });
  assert.equal(rowFacing(me, [o(9, 0, 8)]), undefined);
  assert.ok(rowFacing(me, [o(4, 0, 8)]));
  assert.equal(rowFacing(me, [o(5, 0, 8)]), undefined);
  // the opposite row over the belt, its own row gone or dry
  assert.equal(rowFacing(me, [o(0, 4, 0)]), undefined);
  assert.equal(rowFacing(me, [o(0, 4, 0), o(3, 0, 8, 'no_input_fluid')]), undefined);
  assert.equal(rowFacing(me, [o(-3, 0, 8), o(3, 0, 0, 'no_input_fluid')]), undefined);
  assert.equal(rowFacing(me, []), undefined);
});

test('what a ghost had and the built thing lacks is named', () => {
  assert.deepEqual(notAsBefore({ direction: 4, recipe: 'sulfur', mirrored: true, set: ['filter iron-plate'] }, { direction: 4 }), ['recipe sulfur', 'mirrored', 'filter iron-plate']);
  assert.deepEqual(notAsBefore({ direction: 4, set: ['request 5 coal'] }, { direction: 4, set: ['request 5 coal'] }), []);
});
