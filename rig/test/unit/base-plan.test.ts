// Unit: ready bases (rig/data/bases): every file is sound, the search finds what an anchor's rule asks for on made-up land and says why
// when there is nothing, the lines name their ends as world places.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APART, anchorAt, baseNames, beltState, endsBeside, keyOf, lineNext, pipeState, polesBetween, realPlace, runsOf, standsOff, type PipeThing, type Thing, findPlaces, footprint, inWorld, L_BLOCKED, L_GUARDED, L_LAVA, L_NATURE, L_THING, L_UNKNOWN, linesOf, markClaims, pickGroup, PLACES, readBase, rivalOf, waysTo, type Base, type Group, type Land } from '../../src/routines/base-plan.ts';
import { DIR_NUM, type Proto } from '../../src/build.ts';

const proto = (name: string, side: number): Proto => ({ name, item: name, supportsDirection: false, box: { left_top: { x: -side / 2 + 0.2, y: -side / 2 + 0.2 }, right_bottom: { x: side / 2 - 0.2, y: side / 2 - 0.2 } }, tileWidth: side, tileHeight: side, fluidboxes: [] });
const PROTOS = { well: proto('well', 3), chest: proto('chest', 1), 'electric-mining-drill': proto('electric-mining-drill', 3), 'transport-belt': proto('transport-belt', 1), shed: proto('shed', 5) };
const land = (w: number, h: number, paint: (x: number, y: number) => number = () => 0, ore: (x: number, y: number) => number = () => 0): Land => {
  const l: Land = { x: 0, y: 0, w, h, cells: new Uint8Array(w * h), ore: new Uint8Array(w * h), ores: ['calcite', 'coal'], wells: [], rocks: [] };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { l.cells[y * w + x] = paint(x, y); l.ore[y * w + x] = ore(x, y); }
  return l;
};
const group = (name: string, anchor: string, rows: Group['rows']): Group => ({ name, anchor, rows });
const base = (anchors: Base['anchors'], groups: Group[], runs: Base['stages'][number]['runs'] = []): Base => ({ name: 't', planet: 'nauvis', about: '', anchors, stages: [{ id: 'A', name: 'first', groups, runs }] });
const inBox = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

test('every file in rig/data/bases: anchors with a rule the search knows, rows that do not overlap, undergrounds with an end', () => {
  assert.ok(baseNames().includes('vulcanus-first'));
  for (const n of baseNames()) {
    const b = readBase(n) as Base, keys = new Set(['on', 'yield', 'ore', 'share', 'free', 'no_ore', 'ways', 'beside']);
    assert.equal(b.name, n);
    for (const [a, r] of Object.entries(b.anchors)) assert.ok(r.is && r.choose && Object.keys(r.find ?? {}).every((k) => keys.has(k)), a);
    for (const s of b.stages) for (const g of s.groups) {
      assert.ok('error' in pickGroup(b, s.id, 'nothing') && !('error' in pickGroup(b, s.id, g.name)), `${s.id} ${g.name}`);
      for (const r of g.rows) {
        assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y) && (!r.direction || ['north', 'east', 'south', 'west'].includes(r.direction)), JSON.stringify(r));
        if (r.name.endsWith('underground-belt')) assert.ok(r.type === 'input' || r.type === 'output', JSON.stringify(r));
      }
      assert.equal(new Set(g.rows.map((r) => `${r.x},${r.y}`)).size, g.rows.length, g.name);
      assert.ok(!g.instead_of || rivalOf(b, g)?.name === g.instead_of, g.name);
      for (const r of g.rows) assert.ok(!r.later || b.unlock?.[r.recipe!], JSON.stringify(r)); // what is set later says what unlocks it
    }
  }
});

test('a name that is not there lists what there is; an empty one is the file of the planet; a group is found without its stage', () => {
  const b = readBase('', undefined, 'vulcanus') as Base;
  assert.deepEqual([b.name, b.planet], ['vulcanus-first', 'vulcanus']);
  assert.match((readBase('nope') as { error: string }).error, /no base is called "nope"; there is: .*vulcanus-first.*build_layout has: .*liquefaction-nauvis/);
  assert.equal((readBase('liquefaction-nauvis') as { error: string }).error, '"liquefaction-nauvis" is a build layout, not a ready base: call build_layout with name liquefaction-nauvis');
  assert.equal((pickGroup(b, '', 'Iron') as any).stage.id, 'C');
  assert.match((pickGroup(b, 'Z', 'iron') as any).error, /no stage "Z"; there is: A \(power\)/);
  assert.match((pickGroup(b, 'A', 'iron') as any).error, /no group "iron"; there is: A: power/);
});

test('an empty name: one base of the planet is the default, two or none are refused with the names; a name still loads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bases-'));
  try {
    for (const [n, planet] of [['one', 'vulcanus'], ['two', 'fulgora'], ['three', 'fulgora']]) fs.writeFileSync(path.join(dir, n + '.json'), JSON.stringify({ name: n, planet, about: '', anchors: {}, stages: [] }));
    assert.equal((readBase('', dir, 'vulcanus') as Base).name, 'one');
    assert.equal((readBase('', dir, 'fulgora') as { error: string }).error, 'name a layout, several are for fulgora: three, two');
    assert.equal((readBase('', dir, 'nauvis') as { error: string }).error, 'no ready base exists for nauvis; each base works on its own planet only: one (vulcanus), three (fulgora), two (fulgora)');
    assert.equal((readBase('two', dir, 'vulcanus') as Base).name, 'two');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a well: a rich one where all groups fit comes first, then a rich one that lacks a group, then a poor one, each with why', () => {
  const b = base({ g: { is: '', choose: '', find: { on: 'geyser', yield: 240 } } }, [group('power', 'g', [{ name: 'well', x: 0, y: 0 }]), group('shop', 'g', [{ name: 'shed', x: 6, y: 0 }])]);
  const l = land(120, 40, (x, y) => (inBox(x, y, 47, 10, 48, 30) ? L_BLOCKED : 0));
  l.wells.push({ name: 'geyser', x: 20.5, y: 20.5, yield: 100 }, { name: 'geyser', x: 41.5, y: 20.5, yield: 300 }, { name: 'geyser', x: 80.5, y: 20.5, yield: 240 }, { name: 'other', x: 60.5, y: 20.5, yield: 999 });
  const r = findPlaces(b, b.stages[0]!.groups[0]!, { x: 41, y: 20 }, l, PROTOS);
  assert.deepEqual(r.places.map((p) => p.x), [80.5, 41.5, 20.5], JSON.stringify(r));
  assert.match(r.places[0]!.why, /geyser of 240 %, power fits, so do shop; 39 tiles/);
  assert.match(r.places[1]!.why, /not shop \(a cliff or water\)/);
  assert.match(r.places[2]!.why, /less than the 240 %/);
});

test('a well with a cliff before the end of its pipe is not proposed; one that stands already is', () => {
  const rows: Group['rows'] = [{ name: 'well', x: 0, y: 0 }], b = base({ w: { is: '', choose: '', find: { on: 'geyser' } } }, [group('acid', 'w', rows)], [{ what: 'pipe', from: 'w 1,-2', to: 'the plant' }]);
  const find = (cliff: number, own?: Thing[]) => { const l = land(40, 40, (x, y) => (x === 21 && y === cliff ? L_BLOCKED : 0)); l.wells.push({ name: 'geyser', x: 20.5, y: 20.5, yield: 100 }); if (own) l.own = own; return findPlaces(b, b.stages[0]!.groups[0]!, { x: 20, y: 20 }, l, PROTOS).places.length; };
  assert.deepEqual([find(18), find(17), find(16)], [0, 0, 1]); // the end, the tile after it, the one after that
  assert.equal(find(17, [{ name: 'well', x: 20.5, y: 20.5 }]), 1);
});

const BLOCK = base({ b: { is: '', choose: '', find: { free: [-3, -3, 6, 3], no_ore: ['calcite'], ways: [{ to: 'lava', from: [0, 4] }, { to: 'calcite', from: [0, -4] }] } } }, [group('iron', 'b', [{ name: 'shed', x: 0, y: 0 }])]);
const iron = BLOCK.stages[0]!.groups[0]!;
/** Lava in the south, calcite in the north, 40 x 60. */
const between = (x: number, y: number) => (y >= 50 ? L_LAVA : 0), calcite = (_: number, y: number) => (y < 10 ? 1 : 0);

test('the block: free of cliffs, lava and calcite in the whole rectangle, the shortest ways first, at most three and apart', () => {
  const l = land(80, 60, (x, y) => between(x, y) | (inBox(x, y, 0, 28, 30, 30) ? L_BLOCKED : 0) | (inBox(x, y, 60, 28, 61, 29) ? L_NATURE : 0), calcite);
  l.rocks.push({ name: 'rock', x: 61, y: 29 });
  const r = findPlaces(BLOCK, iron, { x: 40, y: 30 }, l, PROTOS);
  assert.equal(r.places.length, PLACES);
  for (const p of r.places) {
    const x = Math.floor(p.x), y = Math.floor(p.y);
    for (let j = y - 3; j <= y + 3; j++) for (let i = x - 3; i <= x + 6; i++) assert.ok(!(l.cells[j * 80 + i]! & ~L_NATURE) && !l.ore[j * 80 + i], `${i},${j} of ${p.x},${p.y}`);
    assert.match(p.why, /x -3 to 6, y -3 to 3 round it is free, \d+ tiles to the lava, \d+ tiles to the calcite/);
  }
  for (const a of r.places) for (const b of r.places) assert.ok(a === b || Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= APART);
});

test('the ways go round a wall, and a place without any way is none', () => {
  const l = land(20, 20, (x, y) => (x === 10 && y < 19 ? L_BLOCKED : 0) | (x === 19 ? L_LAVA : 0));
  const d = waysTo(l, (i) => !!(l.cells[i]! & L_LAVA));
  assert.equal(d[0 * 20 + 11], 8);
  assert.equal(d[0 * 20 + 9], 19 + 10, 'down to the gap, then across');
  assert.equal(waysTo(land(20, 20, (x) => (x === 10 ? L_BLOCKED : x === 19 ? L_LAVA : 0)), (i) => i % 20 === 19)[0], -1);
});

test('no place: says whether land is not charted, a demolisher lives there, or the ore is not on the map', () => {
  const why = (l: Land, b = BLOCK) => { const r = findPlaces(b, b.stages[0]!.groups[0]!, { x: 40, y: 30 }, l, PROTOS); assert.deepEqual(r.places, []); return r.none!; };
  assert.match(why(land(80, 60, (x, y) => between(x, y) | (x % 5 === 0 ? L_UNKNOWN : 0), calcite)), /could fit, but part of that is not charted: walk there/);
  assert.match(why(land(80, 60, (x, y) => between(x, y) | L_GUARDED, calcite)), /area of a living demolisher/);
  assert.match(why(land(80, 60, (x, y) => between(x, y) | (x % 5 === 0 ? L_THING : 0), calcite)), /nothing here fits/);
  const mine = base({ m: { is: '', choose: '', find: { ore: 'tungsten-ore', share: 0.88 } } }, [group('mine', 'm', [{ name: 'electric-mining-drill', x: 0, y: 0 }])]);
  assert.match(why(land(80, 60), mine), /no tungsten-ore on the charted map/);
});

/** The own things of these rows at an anchor tile, as the map shows them. */
const built = (rows: Group['rows'], x: number, y: number) => rows.map((r) => ({ name: r.name, x: x + 0.5 + r.x, y: y + 0.5 + r.y, ...(r.name === 'transport-belt' ? { dir: 0 } : {}) }));
const cover = (l: Land, rows: Group['rows'], x: number, y: number): Land => { for (const t of footprint(rows, PROTOS)) l.cells[(y + t.y) * l.w + x + t.x]! |= L_THING; l.own = [...(l.own ?? []), ...built(rows, x, y)]; return l; };

test('a half-built group: its well is still offered, first when searched from there, also a poor one; for the next group too', () => {
  const power = group('power', 'g', [{ name: 'well', x: 0, y: 0 }, { name: 'chest', x: 3, y: 0 }, { name: 'chest', x: 4, y: 0 }, { name: 'chest', x: 5, y: 0 }]), shop = group('shop', 'g', [{ name: 'shed', x: 0, y: 6 }]);
  const b = base({ g: { is: '', choose: '', find: { on: 'gas', yield: 200 } } }, [power, shop]);
  const l = (parts: number): Land => cover({ ...land(80, 60), wells: [{ name: 'gas', x: 20.5, y: 20.5, yield: 100 }, { name: 'gas', x: 60.5, y: 30.5, yield: 250 }] }, power.rows.slice(0, parts), 20, 20);
  const find = (m: Land, g = power, from = 20) => findPlaces(b, g, { x: from, y: 20 }, m, PROTOS).places;
  assert.deepEqual([find(l(3)).map((p) => p.x), find(l(4), shop).map((p) => p.x), find(l(3), power, 60).map((p) => p.x)], [[20.5, 60.5], [20.5, 60.5], [60.5, 20.5]]);
  assert.match(find(l(3))[0]!.why, /^3 parts of the groups of this place stand there already, gas of 100 %/);
  assert.deepEqual(find(l(2)).map((p) => p.x), [60.5, 20.5]); // two parts: offered, by the usual order
  const other = l(3);
  cover(other, [{ name: 'shed', x: 0, y: 0 }], 24, 20); // a thing that is not of the group
  assert.deepEqual(find(other).map((p) => p.x), [60.5]);
});

test('a half-built block is offered first though its ground is taken; a straight belt elsewhere is no begun base', () => {
  const rows: Group['rows'] = [{ name: 'shed', x: 0, y: 0 }, { name: 'chest', x: 4, y: 0 }, { name: 'transport-belt', x: 5, y: 0 }, { name: 'transport-belt', x: 5, y: -1 }, { name: 'transport-belt', x: 5, y: -2 }];
  const b = base(BLOCK.anchors, [group('iron', 'b', rows)]), find = (m: Land) => findPlaces(b, b.stages[0]!.groups[0]!, { x: 20, y: 30 }, m, PROTOS).places;
  const first = find(cover(land(80, 60, between, calcite), rows.slice(0, 3), 20, 30))[0]!;
  assert.deepEqual([first.x, first.y], [20.5, 30.5]);
  assert.match(first.why, /^3 parts of the groups of this place stand there already, the rest fits/);
  for (const some of [rows.slice(0, 2), rows.slice(2)]) assert.ok(!find(cover(land(80, 60, between, calcite), some, 20, 30)).some((p) => /stand there already/.test(p.why)));
  const turned = cover(land(80, 60, between, calcite), rows.slice(0, 3), 20, 30);
  turned.own!.find((t) => t.name === 'transport-belt')!.dir = 4; // a belt that runs the other way is not of it
  assert.ok(!find(turned).some((p) => /stand there already/.test(p.why)));
});

test('claims of others: a well inside one is no place, only claims left says so, and a group that will not be built does not count', () => {
  const b = base({ g: { is: '', choose: '', find: { on: 'gas', yield: 200 } } }, [group('jack', 'g', [{ name: 'well', x: 0, y: 0 }]), group('far', 'g', [{ name: 'shed', x: 0, y: -6 }]), { ...group('other', 'g', [{ name: 'shed', x: 0, y: 6 }]), instead_of: 'far' }]);
  const l = (): Land => ({ ...land(80, 60, (x, y) => (inBox(x, y, 0, 24, 30, 28) ? L_LAVA : 0)), wells: [{ name: 'gas', x: 20.5, y: 20.5, yield: 250 }, { name: 'gas', x: 60.5, y: 30.5, yield: 250 }] });
  const find = (m: Land, leave?: string[]) => findPlaces(b, b.stages[0]!.groups[0]!, { x: 20, y: 20 }, m, PROTOS, leave);
  assert.deepEqual(find(l()).places.map((p) => p.x), [60.5, 20.5]); // lava under one of its groups
  assert.deepEqual(find(l(), ['other']).places.map((p) => p.x), [20.5, 60.5]);
  const m = l();
  markClaims(m, [{ left_top: { x: 62.5, y: 0 }, right_bottom: { x: 80, y: 60 } }]); // a tile round it is closed too: 61 is under the well
  assert.deepEqual(find(m).places.map((p) => p.x), [20.5]);
  markClaims(m, [{ left_top: { x: 0, y: 0 }, right_bottom: { x: 30, y: 22 } }]);
  assert.match(find(m).none!, /the nearest at 20, 20\) lie in the claim of another agent/);
});

test('no well fits every group: the note names the one at the edge of the land that may', () => {
  const b = base({ g: { is: '', choose: '', find: { on: 'gas', yield: 200 } } }, [group('jack', 'g', [{ name: 'well', x: 0, y: 0 }]), group('far', 'g', [{ name: 'shed', x: 0, y: 6 }])]);
  const l = (wells: number[][]): Land => ({ ...land(80, 60, (x, y) => (inBox(x, y, 0, 24, 30, 28) ? L_LAVA : 0)), wells: wells.map(([x, y]) => ({ name: 'gas', x: x! + 0.5, y: y! + 0.5, yield: 250 })) });
  const note = (w: number[][]) => findPlaces(b, b.stages[0]!.groups[0]!, { x: 20, y: 20 }, l(w), PROTOS).note;
  assert.match(note([[20, 20], [50, 57]])!, /^no place here fits every group of the g: one near 50, 57, at the edge of the land looked at, may: find again near it/);
  assert.match(note([[20, 20]])!, /find again near another point before you build$/);
  assert.equal(note([[20, 20], [60, 30]]), undefined);
});

test('a mine: the share of ore under the drills counts, at exactly the limit too', () => {
  const b = base({ m: { is: '', choose: '', find: { ore: 'coal', share: 8 / 9 } } }, [group('mine', 'm', [{ name: 'electric-mining-drill', x: 0, y: 0 }, { name: 'chest', x: 0, y: 2 }])]);
  const patch = (hole: number) => land(40, 40, () => 0, (x, y) => (inBox(x, y, 20, 20, 22, 22) && (y - 20) * 3 + x - 20 >= hole ? 2 : 0));
  assert.deepEqual(findPlaces(b, b.stages[0]!.groups[0]!, { x: 5, y: 5 }, patch(1), PROTOS).places.map((p) => [p.x, p.y]), [[21.5, 21.5]]);
  assert.deepEqual(findPlaces(b, b.stages[0]!.groups[0]!, { x: 5, y: 5 }, patch(2), PROTOS).places, []);
});

test('an anchor without a rule: the nearest free ground where the rows fit', () => {
  const b = base({}, [group('silo', 'anywhere', [{ name: 'shed', x: 0, y: 0 }])]);
  const r = findPlaces(b, b.stages[0]!.groups[0]!, { x: 20, y: 20 }, land(40, 40, (x) => (x < 22 ? L_THING : 0)), PROTOS);
  assert.deepEqual([r.places[0]!.x, r.places[0]!.y], [24.5, 20.5]);
});

test('lines: a known end is a world place, an unknown one says so; the last belt faces the belt that takes over', () => {
  const b = readBase('vulcanus-first') as Base, c = b.stages.find((s) => s.id === 'C')!, block = anchorAt({ x: 100.2, y: -50.9 });
  const lines = linesOf(b, c, 'block', { block }), calc = lines.find((l) => l.why === 'calcite')!;
  assert.deepEqual([calc.with, calc.to, calc.join, calc.end_direction], ['route_belt', '104.5, -68.5', true, 'south']);
  assert.match(calc.from, /^mine 6,2 \(mine has no place yet\)$/);
  assert.equal(linesOf(b, c, 'block', { block, mine: { x: 10.5, y: 20.5 } }).find((l) => l.why === 'calcite')!.from, '16.5, 22.5');
  assert.deepEqual(lines.filter((l) => l.with === 'route_pipe').map((l) => l.from), ['99.5, -42.5']);
  assert.ok(!linesOf(b, c, 'mine', {}).some((l) => l.why === 'lava'), 'only lines that touch the anchor');
  assert.equal(inWorld('ore in the assembler at -5,-4 (86 at a time), at 0.5,1', { x: 100.5, y: 50.5 }), 'ore in the assembler at 95.5, 46.5 (86 at a time), at 101, 51.5');
});

test('a footprint is every tile of every row, relative to the anchor tile', () => {
  assert.equal(footprint([{ name: 'well', x: 0, y: 0 }, { name: 'chest', x: 3, y: 0 }], PROTOS).length, 10);
  assert.deepEqual(footprint([{ name: 'chest', x: 3, y: -1 }], PROTOS), [{ x: 3, y: -1 }]);
});

// ----- where a group stands, and its lines -----
const at0 = (rows: Group['rows'], x: number, y: number): Thing[] => rows.map((r) => ({ name: r.name, x: x + r.x, y: y + r.y }));
const ROWS: Group['rows'] = [{ name: 'chest', x: 0, y: 0 }, { name: 'chest', x: 3, y: 0 }, { name: 'chest', x: 6, y: 0 }, { name: 'transport-belt', x: 0, y: 2 }, { name: 'transport-belt', x: 3, y: 2 }, { name: 'transport-belt', x: 6, y: 2 }];

test('realPlace: six tiles beside a place are that place, seven are not; a repeating row does not make a place of its own', () => {
  const l = { ...land(60, 40), own: at0(ROWS, 20.5, 20.5) }, had = { x: 20.5, y: 20.5 };
  for (const memory of [had, undefined]) {
    assert.deepEqual(realPlace(l, [ROWS], PROTOS, { x: 26.5, y: 20.5 }, memory).at, had);
    assert.deepEqual(realPlace(l, [ROWS], PROTOS, { x: 27.5, y: 20.5 }, memory).at, { x: 27.5, y: 20.5 });
  }
  assert.deepEqual(realPlace(land(60, 40), [ROWS], PROTOS, { x: 21.5, y: 20.5 }, had).at, { x: 21.5, y: 20.5 }); // nothing stands: the place given
  assert.deepEqual(realPlace({ ...l, wells: [{ name: 'well', x: 22.5, y: 20.5, yield: 100 }] }, [ROWS], PROTOS, { x: 22.5, y: 20.5 }, had, 'well').at, { x: 22.5, y: 20.5 });
});

test('standsOff: a group one tile low is named; what other groups of the anchor have there is not taken for it', () => {
  const other = ROWS.map((r) => ({ ...r, y: r.y + 6 })), all = [...ROWS, ...other], at = { x: 20.5, y: 20.5 };
  assert.deepEqual(standsOff({ ...land(60, 40), own: at0(ROWS, 20.5, 21.5) }, ROWS, all, PROTOS, at), { at: { x: 20.5, y: 21.5 }, n: 6 });
  assert.equal(standsOff({ ...land(60, 40), own: at0(other, 20.5, 20.5) }, ROWS, all, PROTOS, at), undefined);
  assert.equal(standsOff({ ...land(60, 40), own: at0(ROWS, 20.5, 20.5).slice(0, 5) }, ROWS, all, PROTOS, at), undefined);
  assert.equal(standsOff({ ...land(60, 40), own: [...at0(ROWS, 20.5, 21.5).slice(2, 4)] }, ROWS, all, PROTOS, at), undefined); // two parts say nothing
});

const D = readBase('vulcanus-first') as Base, stageD = D.stages.find((s) => s.id === 'D')!, PLACES_D = { chem: { x: 35.5, y: 91.5 }, block: { x: 59.5, y: 133.5 }, geyser2: { x: 106.5, y: 51.5 }, coal: { x: -67.5, y: 54.5 } };
test('the state of a pipe: open, laid with an end that joins nothing, joined', () => {
  const run = runsOf(D, stageD, PLACES_D).find((r) => r.pipe)!, pipe = (x: number, y: number, ...to: [number, number][]): PipeThing => ({ name: 'pipe', type: 'pipe', d: 0, x0: x, y0: y, x1: x, y1: y, conns: to.map(([a, b]) => ({ at: { x: a, y: b }, to: { x: a, y: b } })) }) as PipeThing;
  assert.equal(pipeState(D, run, PLACES_D, []).open, true);
  const jack = { ...pipe(105, 50, [107, 49]), name: 'pumpjack', type: 'mining-drill', x1: 107, y1: 52 } as PipeThing;
  const short = pipeState(D, run, PLACES_D, [jack, pipe(107, 49, [107, 50], [106, 49]), pipe(106, 49, [107, 49])]);
  assert.deepEqual([short.ok, short.open], [false, undefined]);
  assert.match(short.said, /^laid, but it ends at 106.5, 49.5 and joins nothing there: its end is 29.5, 83.5/);
  assert.match(lineNext(run, short), /^route_pipe from 107.5, 49.5 to 29.5, 83.5 again/);
});

test('realPlace: groups that stand at two places: the one remembered stays while it has half as many parts; a few that lie there do not hold it', () => {
  const second = [...ROWS.map((r) => ({ ...r, y: r.y + 6 })), { name: 'shed', x: 12, y: 0 }], groups = [ROWS, second], had = { x: 20.5, y: 20.5 }, low = { x: 20.5, y: 21.5 };
  const l = (a: Group['rows']) => ({ ...land(60, 40), own: [...at0(a, had.x, had.y), ...at0(second, low.x, low.y)] });
  for (const given of [had, low]) assert.deepEqual(realPlace(l(ROWS), groups, PROTOS, given, had).at, had);
  assert.deepEqual(realPlace(l(ROWS), groups, PROTOS, had).at, low); // nothing remembered: where most stand
  assert.deepEqual(realPlace(l([ROWS[0]!, ROWS[3]!, ROWS[5]!]), groups, PROTOS, had, had).at, low);
  assert.deepEqual(realPlace({ ...land(60, 40), own: at0(ROWS.slice(1, 3), 20.5, 20.5) }, [ROWS], PROTOS, { x: 22.5, y: 20.5 }, had), { at: { x: 22.5, y: 20.5 }, left: at0(ROWS.slice(1, 3), 20.5, 20.5) });
});

test('standsOff: half of the group is enough, less is not', () => {
  const rows: Group['rows'] = [...ROWS, { name: 'shed', x: 12, y: 0 }, { name: 'well', x: 20, y: 0 }], off = (n: number) => standsOff({ ...land(60, 40), own: at0([rows[0]!, rows[1]!, rows[3]!, rows[4]!].slice(4 - n), 20.5, 21.5) }, rows, rows, PROTOS, { x: 20.5, y: 20.5 });
  assert.deepEqual([off(4), off(3)], [{ at: { x: 20.5, y: 21.5 }, n: 4 }, undefined]);
});

test('the state of a belt: laid and joined, but the belt of its group that feeds it is missing', () => {
  const run = runsOf(D, stageD, PLACES_D).find((r) => r.line.why === 'plastic')!, chem = D.stages.flatMap((s) => s.groups).filter((g) => g.anchor === 'chem').flatMap((g) => g.rows), v = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
  const F = run.from.at!, feeds = chem.filter((r) => /transport-belt$/.test(r.name) && 35.5 + r.x + v[r.direction!][0]! === F.x && 91.5 + r.y + v[r.direction!][1]! === F.y);
  assert.ok(feeds.length);
  const line: Thing[] = [{ name: 'transport-belt', x: F.x, y: F.y, dir: 8 }], group = feeds.map((r) => ({ name: r.name, x: 35.5 + r.x, y: 91.5 + r.y, dir: DIR_NUM[r.direction!] }));
  assert.match(beltState(D, run, PLACES_D, line, 5).said, /^laid, but the belt of its group does not feed it at 32.5, 103.5$/);
  assert.match(beltState(D, run, PLACES_D, [...line, ...group], 5).said, /^laid, but it ends at 32.5, 103.5 and joins nothing there/);
});

test('the state of a belt: open, one tile short of its group', () => {
  const run = runsOf(D, stageD, PLACES_D).find((r) => r.belt && r.from.anchor === 'coal')!;
  assert.equal(beltState(D, run, PLACES_D, [], 5).open, true);
  assert.equal(run.line.end_direction, 'east');
});

test('an end two tiles beside the open end of a line is named, three are not, nor on another planet', () => {
  const at = (k: string) => Object.entries(PLACES_D).find(([a]) => keyOf(D, a) === k)?.[1], off = (x: number, y: number, s = 'vulcanus') => endsBeside(at, s, [{ x, y }], true).map((e) => e.right);
  assert.deepEqual([off(36, 75), off(36, 77), off(36, 78), off(36, 77, 'nauvis')], [[], [{ x: 36, y: 75 }], [], []]);
});

test('polesBetween: as few big poles as the span allows, round what blocks', async () => {
  const p = (x: number) => ({ name: 'big-electric-pole', x, y: 0, wire: 32 }), box = { left_top: { x: -5, y: -30 }, right_bottom: { x: 95, y: 30 } };
  assert.equal((await polesBetween([p(0)], [p(84)], box, () => 0))!.length, 2);
  const round = (await polesBetween([p(0)], [p(84)], box, (t) => (t.x > 20 && t.x < 60 && t.y > -10 ? Infinity : 0)))!;
  assert.ok(round.length >= 2 && round.every((q) => !(q.x > 21 && q.x < 60 && q.y > -10)));
});
