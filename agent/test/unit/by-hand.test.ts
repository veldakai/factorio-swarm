// Unit: what arrives by itself (rig/src/by-hand.ts), the look_by_hand tool over a fake map, and the runs_itself goal check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { assess, report, readByHand, BEYOND, type HandRead, type Part } from '../../../rig/src/by-hand.ts';
import { evaluate, loadCharter, latchOf, BY_HAND_TICKS, type Check } from '../../src/goals.ts';
import { byHandTool } from '../../src/by-hand-tool.ts';
import type { Hands } from '../../src/tools.ts';

let n = 0;
const part = (type: string, name = type, o: Partial<Part> = {}): Part => ({ id: ++n, type, name, x: n, y: 0, ...o });
const read = (parts: Part[], packs: string[] = []): HandRead => ({ parts, fuels: ['coal'], ammo: ['firearm-magazine'], packs });
const ins = (pick: Part | undefined, drop: Part, o: Partial<Part> = {}) => part('inserter', 'inserter', { ...(pick ? { pick: pick.id } : {}), drop: drop.id, ...o });
const gear = (o: Partial<Part> = {}) => part('assembling-machine', 'assembling-machine-1', { needs: ['iron-plate'], makes: ['iron-gear-wheel'], ...o });
const missing = (parts: Part[], of: Part) => assess(read(parts)).find((m) => m.x === of.x)!.missing;

test('a chest nothing fills is by hand; one an inserter fills from a drill-fed belt is not', () => {
  const chest = part('container', 'iron-chest'), a = gear();
  const feed = ins(chest, a);
  assert.deepEqual(missing([chest, a, feed], a), ['iron-plate: comes from a chest that only hands fill']);
  const b = part('transport-belt');
  const drill = part('mining-drill', 'electric-mining-drill', { makes: ['iron-plate'], drop: b.id });
  assert.deepEqual(missing([chest, a, feed, b, drill, ins(b, chest)], a), []);
});

test('a belt counts only when fed: empty, fed upstream, fed from a hand chest, running out of the area', () => {
  const up = part('transport-belt'), down = part('transport-belt', 'transport-belt', { inputs: [up.id] }), a = gear();
  const feed = ins(down, a);
  assert.match(missing([up, down, a, feed], a)[0], /comes from a belt that nothing feeds/);
  const src = gear({ needs: [], makes: ['iron-plate'] });
  assert.deepEqual(missing([up, down, a, feed, src, ins(src, up)], a), []);
  const chest = part('container', 'iron-chest');
  assert.match(missing([up, down, a, feed, chest, ins(chest, up)], a)[0], /a chest that only hands fill/);
  assert.match(missing([part('transport-belt', 'transport-belt', { id: up.id, more: true }), down, a, feed], a)[0], /unknown, a belt runs in from outside the area/);
});

test('the wrong item does not count, and a source outside the area is said', () => {
  const src = gear({ needs: [], makes: ['copper-plate'] }), a = gear();
  assert.deepEqual(missing([src, a, ins(src, a)], a), ['iron-plate: nothing that arrives by itself carries it']);
  assert.match(missing([a, ins(undefined, a, { pick: BEYOND })], a)[0], /outside the area/);
  assert.match(missing([a, ins(undefined, a)], a)[0], /empty tile/);
});

test('furnace, coal pair, burner inserter, lab and turret', () => {
  const f = part('furnace', 'stone-furnace', { burner: true, status: 'no_fuel', makes: ['iron-plate'] });
  const iron = part('mining-drill', 'burner-mining-drill', { burner: true, makes: ['iron-ore'], drop: f.id });
  const coal = part('mining-drill', 'burner-mining-drill', { burner: true, makes: ['coal'] });
  const coal2 = part('mining-drill', 'burner-mining-drill', { burner: true, makes: ['coal'], drop: coal.id });
  coal.drop = coal2.id;
  const all = assess(read([f, iron, coal, coal2]));
  const of = (p: Part) => all.find((m) => m.x === p.x)!;
  assert.deepEqual(of(f).missing, ['fuel: nothing that arrives by itself carries it', 'ore: comes from a burner-mining-drill that does not get fuel by itself']);
  assert.match(of(f).output!, /nothing takes it away/);
  assert.deepEqual(of(coal).missing, []);
  assert.deepEqual(of(iron).missing, ['fuel: no inserter puts it in, only hands bring it']);
  const belt = part('transport-belt');
  const bi = ins(belt, f, { burner: true, name: 'burner-inserter' });
  const mine = part('mining-drill', 'electric-mining-drill', { makes: ['coal'], drop: belt.id });
  assert.deepEqual(assess(read([f, iron, belt, mine, bi])).find((m) => m.x === bi.x)!.missing, []); // it takes its own fuel from what it carries
  const lab = part('lab'), turret = part('ammo-turret', 'gun-turret', { status: 'no_ammo' });
  const got = assess(read([lab, turret], ['automation-science-pack']));
  assert.deepEqual(got.map((m) => m.missing[0].split(':')[0]), ['automation-science-pack', 'ammunition']);
});

test('report: total counts machines with inputs; rows are grouped, standing ones first', () => {
  const t = [1, 2].map(() => part('ammo-turret', 'gun-turret'));
  const f = part('furnace', 'stone-furnace', { burner: true, status: 'no_fuel' });
  const drill = part('mining-drill', 'electric-mining-drill', { makes: ['iron-ore'] });
  const r = report(assess(read([...t, f, drill])));
  assert.equal(r.total, '0 of 3 machines run by themselves'); // the electric drill needs no item
  assert.match(r.rows[0], /^1 stone-furnace .*1 standing now \(no_fuel\)/);
  assert.match(r.rows[1], /^2 gun-turret at /);
});

test('an underground belt is read with the member the 2.1.28 API documents', async () => {
  let lua = '';
  await readByHand({ raw: async (q: { code: string }) => { lua = q.code; return { ok: true, result: '{"parts":{},"cut":true}' }; } } as any, 'a1', { left_top: { x: 0, y: 0 }, right_bottom: { x: 1, y: 1 } }).catch(() => {});
  assert.match(lua, /underground_belt_neighbour/);
  assert.doesNotMatch(lua, /e\.neighbours/);
});

test('what lies on a belt is not supply: ore from a drill and coal from a hand-filled chest on one belt', () => {
  const belt = part('transport-belt'), f = part('furnace', 'stone-furnace', { burner: true, needs: ['iron-ore'], makes: ['iron-plate'] });
  const drill = part('mining-drill', 'electric-mining-drill', { makes: ['iron-ore'], drop: belt.id });
  const chest = part('container', 'iron-chest');
  assert.deepEqual(missing([belt, f, drill, chest, ins(chest, belt), ins(belt, f)], f), ['fuel: comes from a chest that only hands fill']);
});

test('a depleted drill supplies nothing and a source with unknown output is not automatic', () => {
  const f = part('furnace', 'stone-furnace', { burner: true });
  const dead = part('mining-drill', 'electric-mining-drill', { drop: f.id, status: 'no_minable_resources' });
  const got = assess(read([f, dead]));
  assert.deepEqual(got[0].missing.map((m) => m.split(':')[0]), ['fuel', 'ore']);
  assert.match(got[0].missing[1], /a drill that mines nothing/);
  assert.match(got[1].output!, /^mines nothing/);
  const idle = part('furnace', 'stone-furnace'), a = gear();
  const unknown = assess(read([idle, a, ins(idle, a)])).find((m) => m.x === a.x)!;
  assert.match(unknown.missing[0], /^iron-plate: unknown, what a stone-furnace makes/);
  assert.equal(unknown.unknown, true);
});

test('the chain goes back to drills: gears from a furnace that hands feed do not run by themselves', () => {
  const ore = part('container', 'iron-chest'), f = part('furnace', 'stone-furnace', { needs: ['iron-ore'], makes: ['iron-plate'] });
  const chest = part('container', 'wooden-chest'), a = gear();
  const parts = [ore, f, chest, a, ins(ore, f), ins(f, chest), ins(chest, a)];
  assert.deepEqual(missing(parts, a), ['iron-plate: comes from a stone-furnace that does not get iron-ore by itself']);
  const drill = part('mining-drill', 'electric-mining-drill', { makes: ['iron-ore'], drop: ore.id });
  assert.deepEqual(missing([...parts, drill], a), []);
});

test('thirty equal faults make one row with three places', () => {
  const parts: Part[] = [];
  for (let k = 0; k < 30; k++) { const chest = part('container', 'iron-chest'), a = gear(); parts.push(chest, a, ins(chest, a)); }
  const { rows } = report(assess(read(parts)));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /^30 assembling-machine-1 at \d+,0 \d+,0 \d+,0 and more\. /);
  assert.match(rows[0], /Broken at \d+,0 \d+,0 \d+,0 and more$/);
});

test('a long lab chain with two inserters a link is walked once; a pumpjack drops nothing; a cut read is said', () => {
  const labs = Array.from({ length: 200 }, () => part('lab'));
  const links = labs.slice(1).flatMap((l, k) => [ins(labs[k], l), ins(labs[k], l)]);
  const started = Date.now();
  const all = assess(read([...labs, ...links], ['automation-science-pack']));
  assert.ok(Date.now() - started < 2000);
  assert.match(all[199].missing[0], /a lab that only hands fill/);
  const jack = part('mining-drill', 'pumpjack', { fluid: true });
  assert.equal(assess(read([jack]))[0].output, undefined);
  assert.match(report([], true).total, /only 6000 machines and belts were read/);
  const none = report([], false, undefined, undefined, [{ id: 1, name: 'requester-chest', type: 'logistic-container', x: 0, y: 0 }]).total;
  assert.match(none, /^0 machines that .*turrets are not counted.*1 other things of ours.*look_at$/);
  assert.doesNotMatch(none, /0 of 0/);
  const drills = [1, 2].map(() => part('mining-drill', 'electric-mining-drill', { makes: ['coal'] }));
  assert.match(report(assess(read(drills)), false, undefined, undefined, drills).total, /not counted either, as they need no item: 2 electric-mining-drill\. For a single thing/);
  const empty = report(assess(read([])), false, undefined, undefined, []).total;
  assert.match(empty, /only charted land was read/);
  assert.doesNotMatch(empty, /need no item|other things/);
});

function fake(parts: Part[]) {
  const memory = new Memory();
  const calls: string[] = [];
  const looks = {
    memory, p: { name: 'a1', bridge: { query: async () => ({}), raw: async () => ({ ok: true, result: '100' }) } },
    map: async (box: any) => { calls.push('map'); return { ok: true, value: { rect: box } }; },
  };
  const hands = { looks, self: async () => ({ position: { x: 0, y: 0 } }), closeMap: async () => { calls.push('close'); return { ok: true }; } } as unknown as Hands;
  return { memory, calls, hands, tool: byHandTool(async () => { calls.push('read'); return read(parts); }) };
}

test('runs_itself: validation, verdicts and latch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byhand-'));
  try {
    const put = (check: unknown) => fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify({ name: 'x', version: 1, text: 't', goals: [{ id: 'a', title: 'a', kind: 'task', check }] }));
    put({ kind: 'state', is: 'runs_itself', entity: 'lab', count: 1 });
    loadCharter('x', dir);
    put({ kind: 'state', is: 'runs_itself', entity: 'lab' });
    assert.throws(() => loadCharter('x', dir), /count must be/);
    put({ kind: 'state', is: 'runs_itself', entity: 'lab', count: 1, item: '' });
    assert.throws(() => loadCharter('x', dir), /item is missing/);
  } finally { fs.rmSync(dir, { recursive: true }); }
  const c: Check = { kind: 'state', is: 'runs_itself', entity: 'assembling-machine-1', count: 2, item: 'iron-gear-wheel' };
  assert.equal(latchOf(c), 'final');
  const m = new Memory();
  const run = (tick: number) => evaluate({ name: 'c', version: 1, text: '', profile: {}, goals: [{ id: 'a', title: 'a', kind: 'task', check: c }] }, { memory: m, events: [], tick }).get('a')!;
  assert.equal(run(1).look, 'look_by_hand');
  const see = (key: string, miss: string[], makes = ['iron-gear-wheel']) => m.remember('byhand', key, { name: 'assembling-machine-1', makes, missing: miss }, { tick: 10, wall: 0 });
  see('a', []);
  see('b', ['iron-plate: by hand']);
  see('c', [], ['pipe']);
  assert.equal(run(20).status, 'not_done');
  assert.match(run(20).reason, /1 of 2 .*iron-plate: by hand/);
  see('b', []);
  assert.equal(run(10 + BY_HAND_TICKS).status, 'done');
  assert.equal(run(11 + BY_HAND_TICKS).status, 'unknown');
  m.invalidate('byhand');
  assert.equal(run(20).status, 'unknown');
});

test('a smelter looked at with a small radius: ore and coal seen on the belt that runs in count; what is not on it cannot be told, and that is not by hand', () => {
  const edge = (o: Partial<Part>) => part('transport-belt', 'transport-belt', { more: true, ...o });
  const furnace = () => part('furnace', 'stone-furnace', { burner: true, needs: ['iron-ore'], makes: ['iron-plate'] });
  const fed = edge({ brings: ['iron-ore', 'coal'] }), next = part('transport-belt', 'transport-belt', { inputs: [fed.id] }), a = furnace();
  assert.deepEqual(missing([fed, next, a, ins(next, a)], a), []);
  const bare = edge({}), b = furnace(), hand = furnace();
  const all = assess(read([bare, b, ins(bare, b), hand, fed, next, a, ins(next, a)]));
  assert.equal(all.find((m) => m.x === b.x)!.unknown, true);
  assert.equal(all.find((m) => m.x === hand.x)!.unknown, undefined);
  assert.match(report(all).total, /^1 of 3 machines run by themselves, 1 depend on hands, 1 cannot be told \(that is not by hand/);
  const half = edge({ brings: ['iron-ore'] }), c = furnace(), chest = part('container', 'iron-chest'), ore = edge({});
  assert.deepEqual(missing([half, c, ins(half, c)], c).map((l) => l.split(',')[0]), ['fuel: unknown']);
  assert.equal(assess(read([ore, c, chest, ins(chest, c)])).find((m) => m.x === c.x)!.unknown, undefined, 'one input by hand is by hand');
});

test('a requester chest robots serve, a landing pad and a stock of packs supply by themselves', () => {
  const box = part('logistic-container', 'requester-chest', { brings: ['iron-plate'] }), a = gear();
  assert.deepEqual(missing([box, a, ins(box, a)], a), []);
  const pad = part('cargo-landing-pad', 'cargo-landing-pad', { brings: ['space-science-pack'] }), stock = part('container', 'steel-chest', { brings: ['automation-science-pack'] }), belt = part('transport-belt'), lab = part('lab');
  const got = (packs: string[]) => assess(read([pad, stock, belt, lab, ins(pad, belt), ins(stock, belt), ins(belt, lab)], packs)).find((m) => m.x === lab.x)!.missing;
  assert.deepEqual(got(['space-science-pack', 'automation-science-pack']), []);
  assert.equal(got(['logistic-science-pack']).length, 1);
  assert.match(assess(read([pad, lab, ins(pad, lab)], ['utility-science-pack'])).find((m) => m.x === lab.x)!.missing[0]!, /a landing pad that holds none of it/);
});

test('runs_itself: machines whose supply cannot be told make it unknown, not hand-fed; one fed by hand too many makes it not done', () => {
  const m = new Memory(), check: Check = { kind: 'state', is: 'runs_itself', entity: 'stone-furnace', count: 2 };
  const run = () => evaluate({ name: 'c', version: 1, text: '', profile: {}, goals: [{ id: 'a', title: 'a', kind: 'task', check }] }, { memory: m, events: [], tick: 20 }).get('a')!;
  const see = (key: string, miss: string[]) => m.remember('byhand', key, { name: 'stone-furnace', makes: ['iron-plate'], missing: miss }, { tick: 10, wall: 0 });
  const far = 'iron-ore: unknown, a belt runs in from outside the area looked at (look with a larger radius)';
  see('a', []); see('b', [far]);
  assert.equal(run().status, 'unknown');
  assert.match(run().reason, /1 of 2 .* of 1 it cannot be told/);
  assert.match(run().look!, /larger radius/);
  const robots = 'iron-ore: unknown, a chest that asks robots for it, but their network has no robots or holds none';
  see('b', [robots]);
  assert.equal(run().status, 'unknown');
  assert.equal(run().look, 'look_by_hand', 'a larger radius does not fill a network');
  assert.match(run().reason, /it cannot be told: iron-ore: a chest that asks robots for it, but their network has no robots or holds none$/);
  see('b', [robots, far.replace('iron-ore', 'coal')]);
  assert.match(run().look!, /larger radius/);
  assert.match(run().reason, /outside the area looked at; iron-ore: a chest that asks robots/);
  see('b', [far, 'fuel: no inserter puts it in, only hands bring it']);
  assert.equal(run().status, 'not_done');
  assert.match(run().reason, /only hands bring it/);
});

test('look_by_hand says what it could not read', async () => {
  const f = fake([]), r = await byHandTool(async () => ({ ...read([]), unread: 'no such member' })).run(f.hands, { x: 0, y: 0, radius: 20 });
  assert.match(String(r.not_read), /no such member/);
});

test('look_by_hand: a read cut at its cap forgets nothing that it did not read', async () => {
  const known = (cut: boolean) => {
    const f = fake([]);
    f.memory.remember('byhand', 'electric-mining-drill@1,1', { name: 'electric-mining-drill', position: { x: 1, y: 1 }, makes: [], missing: [], output: 'mines nothing: no ore left under it' }, { tick: 1, wall: 0 });
    return byHandTool(async () => ({ ...read([gear({ x: 5, y: 5 })]), ...(cut ? { cut } : {}) })).run(f.hands, { x: 0, y: 0, radius: 20 }).then(() => f.memory.keys('byhand').sort());
  };
  assert.deepEqual(await known(true), ['assembling-machine-1@5,5', 'electric-mining-drill@1,1']);
  assert.deepEqual(await known(false), ['assembling-machine-1@5,5']);
});

test('look_by_hand shows the map, reads, closes it and replaces what it knew of the area', async () => {
  const a = gear({ x: 5, y: 5 });
  const f = fake([a]);
  f.memory.remember('byhand', 'gone', { name: 'lab', position: { x: 1, y: 1 }, makes: [], missing: [] }, { tick: 1, wall: 0 });
  const r = await f.tool.run(f.hands, { x: 0, y: 0, radius: 20 });
  assert.equal(r.ok, true);
  assert.equal(r.total, '0 of 1 machines run by themselves');
  assert.deepEqual(f.calls.slice(0, 3), ['map', 'read', 'close']);
  assert.deepEqual(f.memory.keys('byhand'), ['assembling-machine-1@5,5']);
  const bad = byHandTool(async () => { throw new Error('boom'); });
  f.calls.length = 0;
  assert.match(String((await bad.run(f.hands, { x: 0, y: 0, radius: 0 })).reason), /boom/);
  assert.equal(f.calls.at(-1), 'close');
});

test('the edge of the area is no break: it is said apart from the places that are', () => {
  const edge = part('transport-belt', 'transport-belt', { more: true }), chest = part('container', 'iron-chest');
  const a = gear({ needs: ['iron-plate', 'copper-plate'], status: 'item_ingredient_shortage' }), m = assess(read([edge, chest, a, ins(edge, a), ins(chest, a)])).find((x) => x.x === a.x)!;
  assert.deepEqual([m.edges, m.breaks], [[`${edge.x},0`], undefined], 'the belt that runs in may bring both');
  const row = report([m]).rows[0]!;
  assert.match(row, new RegExp(`\\. Leaves the looked-at area at ${edge.x},0: no break$`));
  assert.doesNotMatch(row, /Broken at/);
  const b = gear(), out = assess(read([b, ins(undefined, b, { pick: BEYOND })])).find((x) => x.x === b.x)!;
  assert.equal(out.breaks, undefined);
  assert.equal(out.edges!.length, 1, 'an inserter that takes from outside');
});

test('a heat exchanger the game calls working, without water, stands; so does a turbine without steam', () => {
  const dry = Array.from({ length: 9 }, () => part('boiler', 'heat-exchanger', { status: 'working', dry: 'water' })), fine = part('boiler', 'heat-exchanger', { status: 'working' });
  const turbine = part('generator', 'steam-turbine', { status: 'no_input_fluid', dry: 'steam' });
  const all = assess(read([...dry, fine, turbine])), { total, rows } = report(all);
  assert.match(rows[0]!, /^9 heat-exchanger at .*, 9 standing now \(without water\)\. no water in it: follow its pipe back$/);
  assert.match(rows[1]!, /^1 steam-turbine at .*, 1 standing now \(without steam\)\. /);
  assert.equal(rows.length, 2, 'the one with water gets no row');
  assert.equal(total, report([]).total.replace('. For a single', '; not counted either, as they need no item: 10 heat-exchanger, 1 steam-turbine. For a single'), 'they need nothing by hand or belt');
  assert.deepEqual(all.map((m) => m.status), [...dry.map(() => 'fluid_ingredient_shortage'), 'working', 'fluid_ingredient_shortage']);
});

test('look_by_hand: the cause of a group comes first, and its machines get no second row that only says it cannot be told; labs keep theirs', async () => {
  const edge = part('transport-belt', 'transport-belt', { more: true });
  const full = [1, 2].map(() => gear({ status: 'full_output' })), other = gear({ status: 'full_output', needs: ['copper-plate'] }), lab = part('lab', 'lab', { status: 'missing_science_packs' });
  const parts = [edge, ...full, other, lab, ...[...full, other, lab].flatMap((m) => [ins(edge, m), ins(m, edge)])];
  const f = fake([]), at = (m: Part) => ({ name: m.name, x: m.x, y: m.y });
  const chest = { k: 'chest' as const, name: 'iron-chest', x: 34.5, y: 101.5, has: [], bar: 3, feeds: [] };
  const none = async () => ({ machines: [], lines: [] }), data = async () => read(parts, ['automation-science-pack']);
  const r: any = await byHandTool(data, none, async () => ({ stops: [{ full: true, item: 'iron-gear-wheel', at: chest, machines: [...full, lab].map(at) }], cut: true, steps: 1 })).run(f.hands, { x: 0, y: 0, radius: 200 });
  assert.match(r.rows[0], /^Stopped: 2 assembling-machine-1 and 1 lab .*iron-chest at 34\.5,101\.5, which is full up to its limit of 3 slots, and robots cannot take from it/);
  assert.deepEqual(r.rows.slice(1).map((x: string) => x.split(' at ')[0]).sort(), ['1 assembling-machine-1', '1 lab']);
  assert.match(r.stops_note, /smaller radius/);
  const bad: any = await byHandTool(data, none, async () => { throw new Error('boom'); }).run(f.hands, { x: 0, y: 0, radius: 200 });
  assert.match(bad.stops_note, /boom/);
  assert.equal(bad.rows.length, 3, 'nothing is left out when the cause could not be read');
  let asked = 0;
  await byHandTool(async () => read([gear({ status: 'working' })]), none, async () => { asked++; return { stops: [], steps: 0 }; }).run(f.hands, { x: 0, y: 0, radius: 20 });
  assert.equal(asked, 0, 'nothing stands: not asked');
});
