import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { judge, packJam, sourceText, LONG, PACKED, type End, type Source, type Taker } from '../../src/belt-junk.ts';

const taker = (name: string, takes: Taker['takes'], waiting: boolean): Taker => ({ name, x: 0, y: 0, takes, waiting });
const tail = (...items: string[][]) => items.map((i, k) => ({ x: 0.5 + k, y: -58, items: i }));
const inserter = (from: string, ...items: string[]) => ({ name: 'inserter', x: 3, y: 4, from, items });

test('a boiler at the end of a coal belt: ore and gears stand on the last tiles', () => {
  const [j] = judge([{ tail: lanes([['iron-ore'], []], [['iron-gear-wheel'], []], [['iron-ore'], ['coal']], [['coal'], []]), takers: [taker('boiler', ['coal'], true)], sources: [inserter('assembling-machine-1', 'iron-gear-wheel'), inserter('wooden-chest', 'copper-ore')] }]);
  assert.deepEqual(j!.foreign, ['iron-gear-wheel', 'iron-ore']);
  assert.deepEqual(j!.at, { x: 0.5, y: -58 });
  assert.deepEqual(j!.from, { x: 2.5, y: -58 }, 'the clean tile upstream stays');
  assert.equal(sourceText(j!.sources), 'the inserter at 3, 4 (from assembling-machine-1)');
});

test('brick and steel at the end of the plate belt stop the green science inserter machine', () => {
  const jams = judge([{ tail: lanes([['stone-brick'], []], [['steel-plate'], []], [['iron-plate'], []]), takers: [taker('assembling-machine-1', ['iron-plate'], true)], sources: [] }]);
  assert.deepEqual(jams[0]!.foreign, ['steel-plate', 'stone-brick']);
});

test('steel dropped on the iron plate belt, copper on the gear lane: the needed item is held behind on the same lane', () => {
  const made = (t: string[], b: string) => [{ tail: lanes([t, []], [[b], []]), takers: [taker('assembling-machine-1', [b], true)], sources: [] }];
  assert.deepEqual(judge(made(['steel-plate'], 'iron-plate'))[0]!.foreign, ['steel-plate']);
  assert.deepEqual(judge(made(['copper-plate'], 'iron-gear-wheel'))[0]!.foreign, ['copper-plate']);
});

test('a belt full of magazines up to the inserter of a pack chest: the packs wait in the chest', () => {
  const MAG = ['firearm-magazine'], PACK = 'chemical-science-pack';
  const full = lanes([MAG, []], [MAG, []], [MAG, []]), lab = taker('lab', [PACK], true);
  const feeds = (to: { x: number; y: number }, from = 'steel-chest', items = [...MAG, PACK]) => ({ name: 'inserter', x: 3.5, y: -58, from, to, items });
  const [j] = judge([{ tail: full, takers: [lab], sources: [feeds({ x: 2.3, y: -58 })] }]);
  assert.deepEqual([j!.foreign, j!.at, j!.from], [MAG, { x: 0.5, y: -58 }, { x: 2.5, y: -58 }]);
  assert.deepEqual(judge([{ tail: full, takers: [lab], sources: [feeds({ x: 3.3, y: -58 })] }]), [], 'the inserter drops behind the last magazine: the belt still runs there');
  assert.deepEqual(judge([{ tail: lanes([MAG, []], [[], ['wood']], [MAG, []]), takers: [lab], sources: [feeds({ x: 2.3, y: -58 })] }]), [], 'a gap on that lane');
  assert.deepEqual(judge([{ tail: full, takers: [lab], sources: [feeds({ x: 2.3, y: -58 }, 'steel-chest', MAG)] }]), [], 'no packs in the chest: clearing the belt helps nobody');
  assert.deepEqual(judge([{ tail: full, takers: [lab], sources: [feeds({ x: 2.3, y: -58 }, 'assembling-machine-1')] }]), [], 'a machine only may make it');
  const long = lanes(...Array.from({ length: 30 }, () => [MAG, []] as [string[], string[]]));
  assert.equal(judge([{ tail: long, takers: [lab], sources: [feeds({ x: 50.3, y: -58 })] }]).length, 1, 'full as far as is read');
  assert.deepEqual(judge([{ tail: long.slice(0, 29), takers: [lab], sources: [feeds({ x: 50.3, y: -58 })] }]), []);
});

test('healthy: copper on its own lane while iron on the other is short (not built, or joined by side-loading)', () => {
  const iron = ['iron-plate'], copper = ['copper-plate'];
  const machine = { ...taker('assembling-machine-1', iron, true), lacks: iron, here: [], only: true };
  const own = lanes([[], copper], [[], copper], [[], copper]);
  const short = lanes([[], copper], [[], copper], [iron, []]);
  const side = [...lanes([[], copper], [[], copper]), { x: 2.5, y: -58, items: iron }];
  assert.deepEqual(judge([end(own, machine), end(short, machine), end(side, machine)]), []);
});

test('healthy: a stub behind a splitter, its items wanted on the other branch', () => {
  const t = [...lanes([['copper-plate'], ['copper-plate']]), { x: 1.5, y: -58, items: ['copper-plate', 'iron-plate'] }];
  const far = { ...taker('assembling-machine-1', ['copper-plate'], false), lacks: ['copper-plate'] };
  const near = { ...taker('assembling-machine-1', ['iron-plate'], true), lacks: ['iron-plate'], here: [], only: true };
  assert.deepEqual(judge([end(t, far, near)]), []);
});

test('healthy: a full coal belt with all fed, a smelting row with ore and coal lanes', () => {
  const full: End = { tail: tail(['coal'], ['coal'], ['coal']), takers: [taker('boiler', ['coal'], false), taker('stone-furnace', ['coal'], false)], sources: [] };
  const row: End = { tail: tail(['coal', 'iron-ore'], ['coal', 'iron-ore']), takers: [taker('stone-furnace', ['coal', 'iron-ore'], true)], sources: [] };
  assert.deepEqual(judge([full, row]), []);
});

test('not reported: a stub, a chest downstream, nobody waiting', () => {
  const t = tail(['iron-ore']);
  assert.deepEqual(judge([{ tail: t, takers: [], sources: [] }, { tail: t, takers: [taker('wooden-chest', 'any', false), taker('boiler', [], true)], sources: [] }, { tail: t, takers: [taker('boiler', [], false)], sources: [] }]), []);
});

test('a boiler with coal at its pickup tile is not waiting; a furnace far upstream that takes the ore keeps it wanted', () => {
  const t = lanes([['iron-ore'], []], [['coal'], []]);
  const boiler = { ...taker('boiler', ['coal'], true), here: ['coal'] };
  assert.deepEqual(judge([{ tail: t, takers: [boiler], sources: [] }]), []);
  assert.deepEqual(judge([{ tail: t, takers: [{ ...boiler, here: [] }, taker('stone-furnace', ['coal', 'iron-ore'], false)], sources: [] }]), []);
  assert.equal(judge([{ tail: t, takers: [{ ...boiler, here: [] }], sources: [] }]).length, 1);
});

test('a line not known whole is not judged', () => {
  assert.deepEqual(judge([{ tail: tail(['iron-ore']), takers: [taker('boiler', ['coal'], true)], sources: [], whole: false }]), []);
});

// automation-science-pack is 1 copper-plate + 1 iron-gear-wheel
const RED = ['copper-plate', 'iron-gear-wheel'];
const red = (lacks: string[], over: Partial<Taker> = {}): Taker => ({ ...taker('assembling-machine-1', RED, true), lacks, here: ['copper-plate'], only: true, ...over });
const lanes = (...tiles: [string[], string[]][]) => tiles.map((l, k) => ({ x: 0.5 + k, y: -58, items: [...new Set(l.flat())].sort(), lanes: l }));
const cu = ['copper-plate'], gear = ['iron-gear-wheel'];
const end = (t: End['tail'], ...takers: Taker[]): End => ({ tail: t, takers, sources: [], dead: true, whole: true });

test('red science: copper on the gear lane, seen by the gears behind it; both lanes full of copper is not told', () => {
  const [behind] = judge([end(lanes([cu, cu], [cu, cu], [[], gear]), red(gear))]);
  assert.deepEqual(behind!.foreign, cu);
  assert.deepEqual(behind!.from, { x: 1.5, y: -58 }, 'the last tile with copper on the wrong lane');
  assert.deepEqual(judge([end(lanes([cu, cu], [cu, cu]), red(gear))]), []); // gears may come by hand or by a drill
});

test('red science, healthy or not to be told apart: nothing is said', () => {
  const stuck = lanes([cu, cu], [cu, cu]);
  for (const e of [
    end(lanes([cu, gear], [cu, gear]), red([], { waiting: false })),
    end(lanes([cu, gear], [cu, gear]), red(cu)), // it waits for the item that stands
    end(lanes([cu, []], [cu, []]), red(gear)), // the gear lane is empty
    end(stuck, red(gear, { only: false })), // gears may come from another side
    end(stuck, red(gear), red(cu)), // another machine wants the copper
    { ...end(stuck, red(gear)), dead: false },
  ]) assert.deepEqual(judge([e]), []);
});

test('healthy: smelting row, one furnace waits for the item of the other lane; a full coal belt with all fed', () => {
  const coal = ['coal'], ore = ['iron-ore'];
  const furnace = (lacks: string[], waiting: boolean): Taker => ({ ...taker('stone-furnace', ['coal', 'iron-ore'], waiting), lacks, here: [], only: true });
  assert.deepEqual(judge([end(lanes([coal, ore], [coal, ore]), furnace([], false), furnace(coal, true))]), []);
  assert.deepEqual(judge([end(lanes([[], ore], [[], ore]), furnace(coal, true))]), []);
  assert.deepEqual(judge([end(lanes([coal, coal], [coal, coal]), { ...taker('boiler', coal, false), lacks: [], only: true })]), []);
});

test('the front: foreign on the third tile counts, on the fourth it does not', () => {
  const end = (k: number): End => ({ tail: lanes(...Array.from({ length: 5 }, (_, n): [string[], string[]] => [[n === k ? 'iron-ore' : 'coal'], []])), takers: [taker('boiler', ['coal'], true)], sources: [] });
  assert.equal(judge([end(2)]).length, 1);
  assert.equal(judge([end(3)]).length, 0);
});

// healthy layouts: none may be judged
const on = (name: string, takes: string[], lacks: string[] = [], over: Partial<Taker> = {}): Taker => ({ ...taker(name, takes, lacks.length > 0), lacks, here: [], only: true, ...over });
const [coal, ore, plate, cable, circuit, steel] = [['coal'], ['iron-ore'], ['iron-plate'], ['copper-cable'], ['electronic-circuit'], ['steel-plate']];
const row = (l: string[], r: string[]) => lanes([l, r], [l, r], [l, r], [l, r]);
const quiet = (...ends: End[]) => assert.deepEqual(judge(ends), []);

test('healthy: smelting row with ore and coal lanes, one furnace waits', () => {
  const takes = [...ore, ...coal];
  for (const lacks of [ore, coal, takes]) quiet(end(row(ore, coal), on('stone-furnace', takes), on('stone-furnace', takes, lacks)));
});

test('healthy: a plate belt feeds circuits, gears and magazines while gears wait', () => {
  quiet(end(row(plate, plate), on('assembling-machine-1', [...plate, ...cable], cable), on('assembling-machine-1', plate, plate), on('assembling-machine-1', plate)));
});

test('healthy: red science belt with copper standing and gears short', () => {
  for (const t of [row(cu, cu), row(cu, []), row(cu, gear), lanes([cu, cu], [cu, cu], [[], cu])]) quiet(end(t, red(gear)));
});

test('healthy: steel and circuits share a belt to two consumers', () => {
  const a = (lacks: string[]) => on('assembling-machine-1', steel, lacks), b = (lacks: string[]) => on('assembling-machine-2', [...circuit, ...cable], lacks);
  for (const t of [row(steel, circuit), row(circuit, circuit), lanes([circuit, []], [steel, []], [circuit, []])]) {
    quiet(end(t, a(steel), b([])), end(t, a(steel), b(cable)), end(t, a([]), b(circuit)));
  }
});

test('healthy: a machine without a recipe leaves the line not whole; a half-built mine; a belt fed by hand', () => {
  quiet({ ...end(row(coal, ore), on('boiler', coal, coal)), whole: false });
  quiet(end(row(ore, ore)), end(row(ore, []), on('burner-mining-drill', coal)));
  quiet(end(row(cu, cu), red(gear)), end(row(plate, []), on('assembling-machine-1', plate, plate)), end(row(coal, coal), on('boiler', coal)));
});

test('real: ore and gears at the end of a boiler coal belt, the last boiler has no fuel', () => {
  const [j] = judge([end(lanes([ore, gear], [ore, gear], [coal, coal]), on('boiler', coal), on('boiler', coal, coal))]);
  assert.deepEqual(j!.foreign, ['iron-gear-wheel', 'iron-ore']);
});

test('real: steel at the end of a circuit belt whose only consumer is an inserter machine without circuits', () => {
  const [j] = judge([end(lanes([steel, steel], [circuit, []]), on('assembling-machine-1', [...circuit, ...gear, ...plate], circuit))]);
  assert.deepEqual(j!.foreign, steel);
});

// a dead end is judged by who takes at its tile or nearer to the end, whatever hangs on the line further up
const pipe = ['pipe'];
const acid = (n = 0, over: Partial<Taker> = {}): Taker => on('chemical-plant', ['iron-plate', 'sulfur', 'water'], plate, { x: 7, y: 9, on: n, here: pipe, ...over });
const upstream = [on('stone-furnace', plate, plate, { x: 60 }), on('chemical-plant', [...plate, ...pipe], [], { x: 80 }), { ...on('passive-provider-chest', []), takes: 'any' as const, x: 90 }];
const long = (t: End['tail'], ...takers: Taker[]): End => ({ ...end(t, ...takers, ...upstream), whole: false });
const pipes = lanes([pipe, []], [[...plate, ...pipe], []], [plate, []], [plate, []]);

test('real: 3 pipes at the dead end of an iron belt of over 400 tiles with a chest and pipe users upstream; the acid plant starves', () => {
  const [j] = judge([long(pipes, acid())]);
  assert.deepEqual([j!.foreign, j!.at, j!.from], [pipe, { x: 0.5, y: -58 }, { x: 1.5, y: -58 }]);
  assert.deepEqual(j!.waiting.map((t) => t.name), ['chemical-plant']);
  assert.equal(judge([{ ...long(pipes, acid()), whole: true }]).length, 1, 'a chest upstream of a line known whole');
  const mixed = [...lanes([pipe, pipe]), { x: 1.5, y: -58, items: [...plate, ...pipe] }];
  assert.equal(judge([long(mixed, acid())]).length, 1, 'both lanes stuck: what lies behind a side-load is held too');
  assert.deepEqual(judge([long([...lanes([pipe, []]), mixed[1]!], acid())]), [], 'one lane stuck: it may come on the other');
});

test('a long dead end: who can still take the item, or may, keeps it silent', () => {
  quiet(
    { ...long(pipes, acid()), dead: false },
    long(pipes, acid(0, { waiting: false })),
    long(pipes, acid(0, { here: [...plate, ...pipe] })),
    long(pipes, acid(), on('assembling-machine-2', pipe, [], { on: 0 })), // it uses pipes at the end
    long(pipes, acid(), { ...on('iron-chest', []), takes: 'any', on: 0 }),
    { ...long(pipes, acid()), unknown: [0] }, // a machine without a recipe, an inserter not seen
    long(pipes, acid(), acid(3, { here: plate })), // its other inserter finds plates
    long(pipes, acid(1)), // plates lie on its own tile
    long(lanes([pipe, []], [pipe, []]), acid()), // no plates seen behind: not arrived
    long(lanes([pipe, []], [[], plate]), acid()), // they come on the other lane
    long(lanes([[], []], [pipe, []], [plate, []]), acid(1)), // the pipe still moves on
    long(row(plate, circuit), on('assembling-machine-1', [...plate, ...circuit], circuit, { on: 0, here: plate })), // a two item belt, one short
    long(row(plate, plate), acid(0, { here: plate })),
    long(pipes),
  );
});

test('a long dead end: only those at the tile or nearer to the end count', () => {
  const user = (n: number) => on('assembling-machine-2', pipe, [], { x: 20, on: n });
  assert.equal(judge([long(pipes, acid(), user(1))]).length, 1, 'the pipes on the last tile went past the pipe user');
  assert.deepEqual(judge([long(pipes, acid(), user(1))])[0]!.from, { x: 0.5, y: -58 }, 'the one at its tile is left to it');
  assert.equal(judge([{ ...long(pipes, acid()), unknown: [1] }]).length, 1);
  const past = lanes([plate, []], [pipe, []], [plate, []]);
  assert.deepEqual(judge([long(past, acid(1))])[0]!.foreign, pipe, 'plates beyond the last machine are not named');
  quiet(long(past, acid(1), acid(0, { x: 30, waiting: false, lacks: [], here: plate }))); // a machine at the end still draws plates
});

test('more of the same item further up is named by stretches, the lifted tiles not', () => {
  const at = (x: number, item = 'pipe') => ({ x: x + 0.5, y: -58, item });
  const [j] = judge([{ ...long(pipes, acid()), more: [at(0), at(1), at(40), at(41), at(42, 'wood'), at(300)] }]);
  assert.deepEqual(j!.more, [{ from: { x: 41.5, y: -58 }, to: { x: 40.5, y: -58 } }, { from: { x: 300.5, y: -58 }, to: { x: 300.5, y: -58 } }]);
  assert.equal(judge([long(pipes, acid())])[0]!.more, undefined);
});

// a lane packed up to a starving machine with what nobody takes: nothing it lacks can come on it, seen behind or not
const fuel = ['solid-fuel'], plastic = ['plastic-bar'], CIRCUIT = [...cable, ...circuit, ...plastic];
const redCircuit = (n: number, over: Partial<Taker> = {}): Taker => on('assembling-machine-2', CIRCUIT, plastic, { x: 4 * n, on: n, here: [...circuit, ...fuel], only: false, brings: cable, ...over });
const full = (n: number, l = circuit, r = fuel) => lanes(...Array.from({ length: n }, () => [l, r] as [string[], string[]]));
const chest = (n: number, over: Partial<Taker> = {}): Taker => ({ ...on('iron-chest', []), takes: 'any', x: 99, on: n, full: [], ...over });

test('packed: fuel up to the end of a circuit belt, the plastic nowhere to be seen', () => {
  const [j] = judge([end(full(30), redCircuit(0), redCircuit(8))]);
  assert.deepEqual([j!.foreign, j!.at.x, j!.from.x, j!.waiting.length, j!.drain], [fuel, 0.5, 29.5, 2, { at: { x: 0.5, y: -58 }, tiles: 30 }]);
  assert.equal(judge([end(full(30), redCircuit(0, { only: true, brings: undefined }))]).length, 1, 'fed from this line alone');
  assert.equal(judge([end(full(30, []), redCircuit(0))]).length, 1, 'nothing on the other lane');
});

test('packed: what keeps it silent', () => {
  const t = full(30);
  const at = (k: number, l: string[], r: string[]) => [...t.slice(0, k), { ...lanes([l, r])[0]!, x: 0.5 + k }, ...t.slice(k + 1)];
  quiet(
    end(t, redCircuit(0, { waiting: false })),
    end(t, redCircuit(0, { lacks: [] })), // it waits for a fluid
    end(t, redCircuit(0, { brings: [...cable, ...plastic] })),
    end(t, redCircuit(0, { brings: 'unknown' })), // its other inserter does not show what it brings
    end(t, redCircuit(0, { takes: [...cable, ...circuit] })), // the filter of its inserter lets no plastic through
    end(t, redCircuit(0), chest(0)), // a chest with room
    end(t, redCircuit(0), chest(0, { takes: fuel })), // the drain
    end(t, redCircuit(4), chest(2, { full: circuit })),
    end(at(2, circuit, []), redCircuit(4)), // a gap: the lane moves
    end(at(9, plastic, fuel), redCircuit(0)), // plastic comes on the other lane
    end(t, redCircuit(0), on('boiler', fuel, [], { x: 70 })), // the fuel lane of a boiler further up
    { ...end(t, redCircuit(0)), unknown: [0] },
    { ...end(t, redCircuit(0)), dead: false },
  );
});

test('packed: a stub of 3 tiles is silent, 4 are told; a full chest frees nothing; the machine past the packed tiles is not held', () => {
  quiet(end(full(PACKED - 1), redCircuit(0)));
  assert.equal(judge([end(full(PACKED), redCircuit(0))]).length, 1);
  assert.equal(judge([end(full(30), redCircuit(4), chest(2, { full: fuel }))]).length, 1);
  const half = [...full(5), ...full(5, circuit, []).map((x, k) => ({ ...x, x: 5.5 + k }))];
  assert.equal(judge([end(half, redCircuit(4))]).length, 1, 'its pickup tile is the last packed one');
  quiet(end(half, redCircuit(5)));
});

test('packed: a drain from 13 tiles on; tiles a chest further up empties do not count', () => {
  assert.equal(judge([end(full(LONG), redCircuit(0))])[0]!.drain, undefined);
  assert.equal(judge([end(full(LONG + 1), redCircuit(0))])[0]!.drain!.tiles, LONG + 1);
  const [j] = judge([end(full(30), redCircuit(1), chest(4))]);
  assert.deepEqual([j!.from.x, j!.drain], [3.5, undefined]);
  // an item a machine further up uses is lifted as before, not drained for good
  const mixed = lanes(...Array.from({ length: 20 }, () => [pipe, []] as [string[], string[]]), [plate, []]);
  const [old] = judge([long(mixed, acid())]);
  assert.deepEqual([old!.foreign, old!.drain], [pipe, undefined]);
});

test('the source of a packed lane is followed through its chest, also when the chest is empty now', () => {
  const fed = (item: string, x: number) => ({ name: 'inserter', x, y: 8, from: 'transport-belt', at: { x, y: 9 }, items: [item], filtered: false });
  const s: Source = { name: 'inserter', x: 3, y: 4, from: 'iron-chest', items: [], filtered: false, fed: [fed('solid-fuel', 5), fed('stone', 6)] };
  const [j] = judge([{ ...end(full(30), redCircuit(0)), sources: [s, { ...s, x: 40, fed: [fed('stone', 7)] }] }]);
  assert.equal(sourceText(j!.sources), 'the inserter at 3, 4 (from iron-chest, no filter; the chest is filled by the inserter at 5, 8 (from the transport-belt at 5, 9, no filter))');
});

test('real, 2026-12-25: the belt ends of a base whose red circuits stood for hours', () => {
  // cut from the reading of all 51 ends; it does not tell yet that the chest at -99.5, 143.5 was full, and names fluids among what a machine takes
  type Cut = Omit<End, 'tail' | 'takers' | 'sources'> & { tail: (string | number)[][]; takers: Taker[]; sources: Source[] };
  const split = (s: unknown) => String(s).split('+').filter(Boolean);
  const real = (JSON.parse(fs.readFileSync(new URL('./fixtures/belt-ends-2026-12-25.json', import.meta.url), 'utf8')) as Cut[]).map((e): End => ({
    ...e,
    tail: e.tail.map(([x, y, ...l]) => ({ x: Number(x), y: Number(y), items: [...new Set(l.flatMap(split))], ...(l.length === 2 ? { lanes: [split(l[0]), split(l[1])] as [string[], string[]] } : {}) })),
    takers: e.takers.map((t) => ({ ...t, takes: t.takes === 'any' ? 'any' : t.takes.filter((i) => !/^(water|sulfuric-acid|petroleum-gas)$/.test(i)) })),
  }));
  const told = () => judge(real).map((j) => ({ at: [j.at.x, j.at.y], foreign: j.foreign, drain: [j.drain?.at.x, j.drain?.at.y, j.drain?.tiles], short: [...new Set(j.waiting.flatMap((t) => t.lacks!))], from: j.sources.map((s) => s.x) }));
  // the low density machines at -29.5, 148.5 stand behind the same fuel on their plastic lane
  const steelRow = { at: [-29.5, 148.5], foreign: fuel, drain: [-30.5, 148.5, 15], short: ['electronic-circuit', 'plastic-bar'], from: [] };
  const redRow = { at: [25.5, 157.5], foreign: fuel, drain: [25.5, 157.5, 30], short: plastic, from: [-19.5] };
  assert.deepEqual(told(), [steelRow, redRow]);
  for (const t of real.flatMap((e) => e.takers)) if (t.x === -99.5 && t.y === 143.5) t.full = [...circuit, ...fuel];
  // past the side-load its lanes are those of the end that joins there; the fuel begins 12 tiles from the end, behind plastic
  assert.deepEqual(told(), [{ at: [-114.5, 146.5], foreign: fuel, drain: [-104.5, 145.5, 18], short: plastic, from: [] }, steelRow, redRow]);
});

// 2026-12-25 05:40: all 29 labs stood for military packs, 90 on their belt; 4 space packs on the same lane at its last tile 19.5,117.5
const SPACE = 'space-science-pack', MIL = 'military-science-pack';
const labBelt = () => [[SPACE], ...Array.from({ length: 29 }, () => [MIL])].map((items, k) => ({ x: 19.5 + k, y: 117.5, items, lanes: [items, []] as [string[], string[]] }));
/** As the read tells a lab that holds two or three space packs and no military, under a research of military alone. */
const labs = (spare: (n: number) => boolean = () => false) => Array.from({ length: 29 }, (_, n): Taker => ({
  name: 'lab', x: 19.5 + n, y: 120.5, takes: spare(n) ? [MIL, SPACE] : [MIL], spare: spare(n) ? [SPACE] : [], waiting: true, lacks: [MIL], here: n ? [MIL] : [SPACE], only: true, on: n }));
const labEnd = (takers: Taker[], tail = labBelt()): End => ({ tail, takers, sources: [], dead: true, whole: true });

test('real: space packs the research does not need hold 90 military behind them from 29 waiting labs', () => {
  const [j] = judge([labEnd(labs())]);
  assert.deepEqual([j!.foreign, j!.at, j!.from], [[SPACE], { x: 19.5, y: 117.5 }, { x: 19.5, y: 117.5 }]);
  assert.ok(j!.waiting.length >= 1 && j!.waiting.every((t) => t.name === 'lab'));
  assert.ok(packJam(j!));
});

test('one lab upstream still holds under two space packs: those at the end of a dead end never come back to it', () => {
  const [j] = judge([labEnd(labs((n) => n === 20))]);
  assert.deepEqual(j!.foreign, [SPACE]);
});

test('no jam at labs: they take the space pack, none waits, or nothing they lack is held behind', () => {
  assert.deepEqual(judge([labEnd(labs(() => true))]), [], 'every lab holds under two: the pack is taken');
  assert.deepEqual(judge([labEnd(labs().map((t) => ({ ...t, waiting: false, lacks: [] })))]), [], 'all labs are satisfied');
  const none = labBelt().map((t, k) => (k ? { ...t, items: [], lanes: [[], []] as [string[], string[]] } : t));
  assert.deepEqual(judge([labEnd(labs(), none)]), [], 'no military behind');
});

test('packed: silent for a chest filled up to its red bar with the item, and while the other lane has a gap', () => {
  assert.equal(judge([end(full(6), redCircuit(0), chest(3, { full: fuel }))]).length, 1);
  quiet(end(full(6), redCircuit(0), chest(3, { full: fuel, barred: fuel })));
  const gap = full(6).map((x, k) => (k ? x : { ...x, items: fuel, lanes: [[], fuel] as [string[], string[]] })); // the circuits have a hole at the end
  quiet(end(gap, redCircuit(0)));
});

test('no drain for a line not read to its start: a boiler further up may burn the items', () => {
  const taker = on('assembling-machine-2', CIRCUIT, plastic, { x: 0, on: 1, here: circuit });
  const tail = [...full(29), { ...lanes([circuit, plastic])[0]!, x: 29.5 }];
  const [j] = judge([{ ...end(tail, taker), whole: false }]);
  assert.deepEqual([j!.foreign, j!.drain, j!.partial], [fuel, undefined, true]);
  assert.equal(judge([end(tail, taker)])[0]!.drain!.tiles, 29);
});
