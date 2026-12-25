// Unit: what keeps a steam plant from running, on the row of a live game: six boilers facing south with their engines, water from the east,
// four of them rebuilt facing north. And fix_power on such a plant: it turns them, names a gap with its tile, says when a pump or coal lacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boilersOf, faultOf, pipeGap, whyDry, wrongWay, type Boiler, type End, type Engine, type Plant, type Port, type Run } from '../../src/plant.ts';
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
  assert.match(wrongWay(p.boilers[0]!, p)!, /^the boiler at -168\.5, 125 faces north, its steam-engine stands to the south of it at -168\.5, 128\.5$/);
  assert.deepEqual(p.boilers.map((b) => faultOf(b, p)?.kind), ['turned', 'turned', 'turned', 'turned', undefined, undefined]);
  assert.deepEqual(boilersOf(p.engines[0]!, p).map((b) => b.x), [-168.5]);
  const good = plant({});
  assert.deepEqual(good.boilers.map((b) => faultOf(b, good)), Array(6).fill(undefined));
});

test('without an engine the water line shows it; a boiler with nothing on either side is not called turned', () => {
  const p = plant({ north: [-159.5] });
  p.engines = [];
  assert.match(wrongWay(p.boilers[3]!, p)!, /faces north, the boiler at .* only reaches it when it faces south$/);
  p.runs = p.runs.filter((r) => r.id === p.boilers[3]!.run);
  assert.equal(wrongWay(p.boilers[3]!, p), undefined);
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
function world(o: Parameters<typeof plant>[0] & { coal?: number; refuse?: string }) {
  const st = { north: [...(o.north ?? [])], empty: [...(o.empty ?? [])], coal: o.coal ?? 0, log: [] as string[], pos: { x: -160, y: 120 }, selected: null as null | { name: string; position: XY } };
  const type = (n: string) => (n === 'boiler' ? 'boiler' : n === 'steam-engine' ? 'generator' : 'offshore-pump');
  const read = () => plant({ ...o, north: st.north, empty: st.empty });
  const hands: any = {
    name: 'a1', bridge: { raw: async (r: any) => ({ ok: true, result: JSON.stringify(r.code.includes('local e = P.selected') ? { ...st.selected, type: type(st.selected!.name), status: read().boilers.find((b) => b.x === st.selected!.position.x)?.status ?? 'no_input_fluid' } : {}) }) },
    self: async () => ({ position: st.pos, reach: { build: 10, reach: 10, resource: 2.7 }, inventory: st.coal ? [{ name: 'coal', count: st.coal }] : [], cursor: null, crafting: [] }),
    nearby: async (_r: number, q: any) => [{ name: q.names[0], type: type(q.names[0]), position: q.center, box: around(q.center, 1, 1), direction: 0, minable: true, dist: 0 }],
    walkTo: async (p: XY) => { st.pos = p; return { ok: true, position: p }; }, select: async (e: any) => { st.selected = e; return { ok: true }; },
    closeGui: async () => ({ ok: true }), clearCursor: async () => ({ ok: true }), releaseAll: async () => { st.log.push('release'); },
    rotateEntity: async (e: any, d: string) => { if (o.refuse) return { ok: false, reason: o.refuse }; st.log.push(`${e.position.x} ${d}`); st.north = st.north.filter((x) => x !== e.position.x); return { ok: true, entity: e }; },
    insertInto: async (e: any, _i: string, n: number) => { st.log.push(`coal ${e.position.x}`); st.coal -= n; st.empty = st.empty.filter((x) => x !== e.position.x); return { ok: true, moved: n }; },
  };
  const go = (name: string, x: number, y: number) => fixPower(hands as FixHands, { machine: { name, position: { x, y } }, plant: async () => read(), map: async (a) => ({ ok: true, value: { rect: a } }) });
  return { st, go };
}

test('fix_power on a boiler, or its engine, turns every wrongly turned boiler of the row and says so', async () => {
  for (const [name, y] of [['boiler', BY], ['steam-engine', EY]] as const) {
    const w = world({ north: XS.slice(0, 4) }), r = await w.go(name, -162.5, y);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(w.st.north, []);
    assert.equal(r.did.length, 4);
    assert.match(r.did[0]!, /^turned the boiler at -162\.5, 125 from north to south$/);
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

test('the way of a row: the running ones decide, and only when they agree; what a ghost had and the built thing lacks is named', () => {
  const at = (x: number, direction: number, status?: string) => ({ x, y: 0, direction, ...(status ? { status } : {}) });
  assert.deepEqual(rowFacing([at(3, 0, 'no_input_fluid'), at(6, 8, 'full_output')]), { direction: 8, like: { x: 6, y: 0 } });
  assert.equal(rowFacing([at(3, 0, 'working'), at(6, 8, 'working')]), undefined);
  assert.equal(rowFacing([]), undefined);
  assert.deepEqual(notAsBefore({ direction: 4, recipe: 'sulfur', mirrored: true, set: ['filter iron-plate'] }, { direction: 4 }), ['recipe sulfur', 'mirrored', 'filter iron-plate']);
  assert.deepEqual(notAsBefore({ direction: 4, set: ['request 5 coal'] }, { direction: 4, set: ['request 5 coal'] }), []);
});
