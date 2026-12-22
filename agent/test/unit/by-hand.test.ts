// Unit: what arrives by itself (rig/src/by-hand.ts), the look_by_hand tool over a fake map, and the runs_itself goal check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { assess, report, BEYOND, type HandRead, type Part } from '../../../rig/src/by-hand.ts';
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
  const chest = part('container', 'iron-chest', { holds: ['iron-plate'] }), a = gear();
  const feed = ins(chest, a);
  assert.deepEqual(missing([chest, a, feed], a), [`iron-plate: comes from the chest at ${chest.x},0 that only hands fill`]);
  const b = part('transport-belt');
  const drill = part('mining-drill', 'electric-mining-drill', { makes: ['iron-plate'], drop: b.id });
  assert.deepEqual(missing([chest, a, feed, b, drill, ins(b, chest)], a), []);
});

test('a belt counts only when fed: empty, fed upstream, fed from a hand chest, running out of the area', () => {
  const up = part('transport-belt'), down = part('transport-belt', 'transport-belt', { inputs: [up.id] }), a = gear();
  const feed = ins(down, a);
  assert.match(missing([up, down, a, feed], a)[0], /belt at .* that nothing feeds \(belt empty\)/);
  const src = gear({ needs: [], makes: ['iron-plate'] });
  assert.deepEqual(missing([up, down, a, feed, src, ins(src, up)], a), []);
  const chest = part('container', 'iron-chest');
  assert.match(missing([up, down, a, feed, chest, ins(chest, up)], a)[0], /chest at .* that only hands fill/);
  assert.match(missing([part('transport-belt', 'transport-belt', { id: up.id, more: true }), down, a, feed], a)[0], /runs out of the area/);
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
  assert.deepEqual(of(f).missing, ['fuel: nothing that arrives by itself carries it']);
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
