// Unit tests: the charter science-line-1 loads, names real technologies with the packs they need, its duty goal is reachable by a recorded burst pattern, and its units split for two players.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { evaluate, goalLatch, loadCharter, type Charter, type Goal, type LookSample } from '../../src/goals.ts';
import { unitsOf } from '../../src/team.ts';

const charter = loadCharter('science-line-1');
const leaves = (gs: Goal[]): Goal[] => gs.flatMap((g) => (g.children?.length ? leaves(g.children) : [g]));
const find = (id: string): Goal => { const g = leaves(charter.goals).find((x) => x.id === id); assert.ok(g, id); return g; };
const part = (name: string, x: number, over: Partial<Hovered> = {}): Hovered => ({ name, type: 'x', position: { x, y: 0 }, status: 'working', ...over } as Hovered);
const one = (id: string): Charter => ({ name: 'x', version: 1, text: 't', profile: {}, goals: [find(id)] });

test('science-line-1: loads as version 3, every check kind and state word exists (the loader refuses others), ids are unique, nothing is later', () => {
  assert.equal(charter.name, 'science-line-1');
  assert.equal(charter.version, 3);
  const ids = leaves(charter.goals).map((g) => g.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(leaves(charter.goals).every((g) => !g.later && g.check));
});

test('science-line-1: every technology exists in the game data, red-only ones need only red packs, military-2 needs green, and its prerequisites are goals before it', () => {
  const techs = loadGameData().techs as Record<string, { packs: [string, number][]; prerequisites: string[]; trigger: boolean }>;
  const order = leaves(charter.goals);
  const researched = order.filter((g) => g.check?.kind === 'state' && g.check.is === 'research' && g.check.state === 'done').map((g) => (g.check as { tech: string }).tech);
  const red = ['gun-turret', 'logistic-science-pack', 'steel-processing', 'military'];
  for (const t of [...red, 'military-2']) assert.ok(techs[t] && !techs[t].trigger, t);
  for (const t of red) assert.deepEqual(techs[t].packs.map((p) => p[0]), ['automation-science-pack'], t);
  assert.deepEqual(techs['military-2'].packs.map((p) => p[0]).sort(), ['automation-science-pack', 'logistic-science-pack']);
  for (const t of techs['military-2'].prerequisites) assert.ok(researched.indexOf(t) >= 0 && researched.indexOf(t) < researched.indexOf('military-2'), `prerequisite ${t} of military-2 is a goal before it`);
  const idx = (id: string) => order.findIndex((g) => g.id === id);
  assert.ok(idx('logistic-science-done') < idx('green-packs-made'), 'the green recipe needs its technology first');
  assert.ok(idx('gun-turret-done') < idx('turrets-2'), 'turrets are crafted after their technology');
});

test('science-line-1: items and entities named by checks are real prototypes or recipes', () => {
  const d = loadGameData();
  const names = new Set<string>();
  for (const g of leaves(charter.goals)) {
    const c = g.check!;
    if (c.kind !== 'state' || c.is === 'research') continue;
    for (const n of [c.is === 'inventory_at_least' ? c.item : [(c as { entity: string | string[] }).entity].flat(), c.is === 'holds_item' ? c.item : [], c.is === 'output_into' ? c.into : []].flat()) names.add(n);
  }
  for (const n of names) assert.ok(d.recipes[n] || d.machines[n] || d.drills[n] || d.labs[n] || ['wooden-chest', 'iron-chest', 'steam-engine', 'gun-turret', 'stone-furnace', 'coal'].includes(n), n);
});

// The red line has two assembling machines. The gear machine stops with full_output while the pack machine works in bursts: neither is broken, so a duty goal holds.
function twoMachines(statusFor: (i: number, t: number) => string) {
  const memory = new Memory();
  const looks = new Map<string, LookSample[]>();
  return (tick: number) => {
    for (const i of [0, 1]) memory.remember('at', `assembling-machine-1@${i * 4},0`, part('assembling-machine-1', i * 4, { status: statusFor(i, tick) }), { tick, wall: 0 });
    return evaluate(one('chain-working'), { memory, events: [], tick, looks }).get('chain-working')!;
  };
}

test('chain-working: duty goal, 2 minutes, latched; full_output and idle looks do not break it, and it is done exactly at the 2 minute span', () => {
  const g = find('chain-working');
  assert.equal(g.duty, true);
  assert.equal(g.sustainMinutes, 2);
  assert.equal(goalLatch(g), 'latched');
  const look = twoMachines((i, t) => (i === 0 ? (t % 1200 === 0 ? 'working' : 'full_output') : t % 1800 === 0 ? 'working' : 'waiting_for_source_items'));
  assert.equal(look(0).status, 'not_done');
  assert.equal(look(3599).status, 'not_done');
  assert.equal(look(7200).status, 'done');
});

test('chain-working: no_power on one machine restarts its window, so the goal does not read done', () => {
  const look = twoMachines((i, t) => (i === 1 && t === 3600 ? 'no_power' : t % 600 === 0 ? 'working' : 'waiting_for_source_items'));
  const verdicts = Array.from({ length: 13 }, (_, k) => look(k * 600)); // 0 s .. 120 s
  assert.equal(verdicts[12].status, 'not_done');
  assert.equal(look(7800 + 600).status, 'not_done'); // the new window since no_power spans 60 s only
  assert.equal(look(3600 + 7200 + 600).status, 'done');
});

test('emd-working-4: a duty goal, so a drill throttled by its furnace (waiting_for_space_in_destination) does not break the window, no_power does', () => {
  const g = find('emd-working-4');
  assert.equal(g.duty, true);
  const rig = (status: (t: number) => string) => {
    const memory = new Memory();
    const looks = new Map<string, LookSample[]>();
    return (tick: number) => {
      for (let i = 0; i < 4; i++) memory.remember('at', `electric-mining-drill@${i * 4},0`, part('electric-mining-drill', i * 4, { status: status(tick) }), { tick, wall: 0 });
      return evaluate(one('emd-working-4'), { memory, events: [], tick, looks }).get('emd-working-4')!.status;
    };
  };
  const throttled = rig((t) => (t === 0 ? 'working' : 'waiting_for_space_in_destination'));
  assert.equal(throttled(0), 'not_done');
  assert.equal(throttled(3600), 'done');
  const dead = rig((t) => (t === 1800 ? 'no_power' : 'working'));
  assert.equal(dead(0), 'not_done');
  dead(1800);
  assert.equal(dead(3600), 'not_done'); // the window restarts after no_power
});

test('science-line-1: no goal is true on the continued game before anything is built (placed chests and furnaces of the earlier stage are not goals)', () => {
  const ids = leaves(charter.goals).map((g) => g.id);
  assert.equal(ids.includes('furnaces-7'), false);
  assert.equal(ids.includes('pack-chest-placed'), false);
  assert.equal(find('iron-emd-7').check?.kind === 'state' && (find('iron-emd-7').check as { count: number }).count, 7);
});

test('red-packs-in-chest and green-packs-chest: read the chest contents, 5 exactly is done, 4 is not', () => {
  for (const [id, item] of [['red-packs-in-chest', 'automation-science-pack'], ['green-packs-chest', 'logistic-science-pack']]) {
    const check = (n: number) => {
      const memory = new Memory();
      memory.remember('at', 'wooden-chest@0,0', part('wooden-chest', 0, { status: undefined, contents: [{ name: item, count: n }] }), { tick: 0, wall: 0 });
      return evaluate(one(id), { memory, events: [], tick: 0 }).get(id)!.status;
    };
    assert.equal(check(4), 'not_done');
    assert.equal(check(5), 'done');
  }
});

test('turrets-armed: a turret with no magazines is not working (no_ammo), one with ammunition and no enemy is', () => {
  const check = (status: string) => {
    const memory = new Memory();
    for (const x of [0, 3]) memory.remember('at', `gun-turret@${x},0`, part('gun-turret', x, { status: x === 0 ? 'working' : status }), { tick: 0, wall: 0 });
    return evaluate(one('turrets-armed'), { memory, events: [], tick: 0 }).get('turrets-armed')!.status;
  };
  assert.equal(check('no_ammo'), 'not_done');
  assert.equal(check('working'), 'done');
});

test('science-line-1 units: power, smelting and red line are build units; two players can split smelting and defence from the science line', () => {
  const units = unitsOf(charter);
  assert.deepEqual(units.map((u) => u.id), ['power-capacity', 'boiler-feed', 'smelting-line', 'red-line', 'red-running', 'labs', 'research-red', 'defence', 'smelting-running', 'green-science']);
  const mode = Object.fromEntries(units.map((u) => [u.id, u.mode]));
  assert.deepEqual([mode['power-capacity'], mode['smelting-line'], mode['red-line']], ['build', 'build', 'build']);
  assert.equal(mode['red-running'], 'shared');
  assert.equal(mode['smelting-running'], 'shared');
});

// The boiler feed: a chest of coal, a burner inserter beside the boiler, the inserter working in bursts, the boiler held near 5 coal by it.
const coal = (n: number) => [{ name: 'coal', count: n }];
const feedRig = (id: string, build: (tick: number) => Hovered[]) => {
  const memory = new Memory();
  const looks = new Map<string, LookSample[]>();
  return (tick: number) => {
    for (const h of build(tick)) memory.remember('at', `${h.name}@${h.position!.x},0`, h, { tick, wall: 0 });
    return evaluate(one(id), { memory, events: [], tick, looks }).get(id)!;
  };
};

test('boiler-feed: a unit right after power-capacity, existing check kinds only, the inserter goal is a 2 minute duty window on burner-inserter', () => {
  const ids = leaves(charter.goals).map((g) => g.id);
  assert.ok(ids.indexOf('feed-inserter-working') > ids.indexOf('second-engine') && ids.indexOf('feed-inserter-working') < ids.indexOf('iron-emd-7'));
  const kinds = Object.fromEntries(['feed-inserter-placed', 'feed-chest-stocked', 'feed-inserter-fuelled', 'feed-inserter-working', 'feed-boiler-holds'].map((id) => [id, (find(id).check as { is: string }).is]));
  assert.deepEqual(kinds, { 'feed-inserter-placed': 'seen_at_least', 'feed-chest-stocked': 'holds_item', 'feed-inserter-fuelled': 'has_fuel', 'feed-inserter-working': 'working_count', 'feed-boiler-holds': 'has_fuel' });
  const w = find('feed-inserter-working');
  assert.equal(w.duty, true);
  assert.equal(w.sustainMinutes, 2);
  assert.equal((w.check as { entity: string }).entity, 'burner-inserter');
  assert.equal(unitsOf(charter).find((u) => u.id === 'boiler-feed')!.goal.children!.length, 5);
});

test('feed-inserter-working: seen working now and then over 2 minutes with a fuelled boiler reads done; no_fuel restarts the window; never working is not done', () => {
  const ok = feedRig('feed-inserter-working', (t) => [part('burner-inserter', 0, { status: t % 1200 === 0 ? 'working' : 'waiting_for_source_items' })]);
  assert.equal(ok(0).status, 'not_done');
  assert.equal(ok(7199).status, 'not_done');
  assert.equal(ok(7200).status, 'done');
  const dry = feedRig('feed-inserter-working', (t) => [part('burner-inserter', 0, { status: t === 3600 ? 'no_fuel' : t % 1200 === 0 ? 'working' : 'waiting_for_source_items' })]);
  for (let t = 0; t <= 7200; t += 600) dry(t);
  assert.equal(dry(7800).status, 'not_done'); // the window restarts at the no_fuel look
  const idle = feedRig('feed-inserter-working', () => [part('burner-inserter', 0, { status: 'waiting_for_source_items' })]);
  idle(0);
  assert.equal(idle(7200).status, 'not_done'); // an empty chest: powered, never working
});

test('feed-chest-stocked: 99 coal is not done, 100 is; wrong item is not', () => {
  const at = (n: number, item = 'coal') => feedRig('feed-chest-stocked', () => [part('wooden-chest', 0, { status: undefined, contents: [{ name: item, count: n }] })])(0).status;
  assert.equal(at(99), 'not_done');
  assert.equal(at(100), 'done');
  assert.equal(at(500, 'iron-plate'), 'not_done');
});

test('feed-inserter-fuelled and feed-boiler-holds: an inserter with no fuel is not done; the boiler needs 3 coal, 2 is not', () => {
  const ins = (fuel: { name: string; count: number }[]) => feedRig('feed-inserter-fuelled', () => [part('burner-inserter', 0, { fuel })])(0).status;
  assert.equal(ins([]), 'not_done');
  assert.equal(ins(coal(1)), 'done');
  const boiler = (n: number) => feedRig('feed-boiler-holds', () => [part('boiler', 0, { fuel: n ? coal(n) : [] })])(0).status;
  assert.equal(boiler(2), 'not_done');
  assert.equal(boiler(3), 'done');
  assert.equal(boiler(5), 'done');
});
