// Unit: the threats assessment, the look_threats tool over a fake map, and the reminder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { assess, direction, type ThreatRead } from '../../../rig/src/threats.ts';
import { markFed } from '../../../rig/src/fed.ts';
import { evaluate, loadCharter } from '../../src/goals.ts';
import { Turns } from '../../src/turn.ts';
import { createTracer } from '../../src/trace.ts';
import { noteKinds } from '../../../rig/src/refuge.ts';import { lookThreats, LISTED, PLACED, noCircle, threatLines, threatsReminder, withThreatsReminder, REMEMBER_TICKS, REMIND_TICKS } from '../../src/threats-tool.ts';
import type { Hands } from '../../src/tools.ts';

const origin = { x: 0, y: 0 };
const read: ThreatRead = {
  nests: [{ x: 200, y: 0, worm: false }, { x: 220, y: 10, worm: true }, { x: 0, y: -300, worm: false }],
  own: [{ x: 0, y: 0, n: 6 }],
  polluted: [{ cx: 0, cy: 0, p: 500 }, { cx: 6, cy: 0, p: 3 }],
  turrets: [],
};

test('compass: y grows to the south', () => {
  assert.deepEqual([direction(origin, { x: 0, y: -1 }), direction(origin, { x: 1, y: 0 }), direction(origin, { x: -1, y: 1 })], ['north', 'east', 'south-west']);
});

test('nests group into bases; pollution is on, near or not', () => {
  const t = assess(read, origin);
  assert.deepEqual(t.bases.map((b) => [b.spawners, b.worms, b.direction, b.pollution, Math.round(b.distance)]),
    [[1, 1, 'east', 'on', 200], [1, 0, 'north', 'no', 300]]);
  assert.equal(assess({ ...read, polluted: [{ cx: 4, cy: 0, p: 1 }] }, origin).bases[0].pollution, 'near'); // 2 chunks off
  assert.equal(assess({ ...read, polluted: [{ cx: 3, cy: 0, p: 1 }] }, origin).bases[0].pollution, 'no'); // 3 chunks off
  const lines = threatLines(t, 320).join('\n');
  assert.match(lines, /Pollution reaches the nest at 210, 5 \(east\): attacks come\. Put 4 gun turrets with 10 firearm magazines each on the east side of the base at about 12, 0\./);
  assert.match(lines, /small nest at 210, 5 .* near enough to clear/);
  assert.match(threatLines(assess({ nests: [], own: [], polluted: [], turrets: [] }, origin), 320).join('\n'), /Nothing near/);
});

function fake(o: { fail?: boolean; nests?: ThreatRead['nests'] } = {}) {
  const calls: string[] = [];
  const st = { tick: 1000 };
  const bridge = {
    raw: async (op: { code: string }) => {
      if (op.code.includes('get_pollution')) { if (o.fail) return { ok: false, error: 'boom' }; calls.push('read'); return { ok: true, result: JSON.stringify({ ...read, nests: o.nests ?? {} }) }; }
      return { ok: true, result: JSON.stringify(String(st.tick)) };
    },
  };
  const memory = new Memory();
  const looks = {
    memory, p: { bridge, name: 'bot' },
    map: async (area: unknown) => { calls.push('map'); return { ok: true, value: { rect: area } }; },
  };
  const hands = { looks, self: async () => ({ position: origin }), closeMap: async () => { calls.push('close'); return { ok: true }; } } as unknown as Hands;
  return { hands, calls, st, memory };
}

test('look_threats shows the map, reads, closes it, and remembers for some minutes', async () => {
  const f = fake();
  const a = await lookThreats.run(f.hands, {});
  assert.equal(a.ok, true);
  assert.deepEqual(f.calls.slice(0, 3), ['map', 'read', 'close']);
  f.calls.length = 0;
  f.st.tick += REMEMBER_TICKS;
  assert.equal((await lookThreats.run(f.hands, {})).remembered, true);
  assert.deepEqual(f.calls, []);
  f.st.tick += 1;
  assert.equal((await lookThreats.run(f.hands, {})).remembered, false);
});

test('a remembered nest outside what the look reached keeps the time it was seen', async () => {
  const f = fake(), far = { x: 50_000, y: 0, worm: true };
  f.memory.remember('threats', 'me', { lines: [], radius: 1, nests: [far] }, { tick: 100, wall: 0 });
  const nests = () => f.memory.recall<{ nests: unknown[] }>('threats', 'me', { tick: f.st.tick, wall: 0 })!.value.nests;
  for (let i = 0; i < 2; i++) {
    f.st.tick += REMEMBER_TICKS + 1;
    await lookThreats.run(f.hands, {});
    assert.deepEqual(nests(), [{ ...far, last: 100 }]);
  }
});

test('a fogged nest keeps the time it was last seen, 0 when none is known; one in sight gets the time of the look', async () => {
  const old = { x: 10, y: 0, worm: false }, unknown = { x: 20, y: 0, worm: false }, shown = { x: 30, y: 0, worm: false };
  const f = fake({ nests: [{ ...old, fogged: true }, { ...unknown, fogged: true }, shown] });
  f.memory.remember('threats', 'me', { lines: [], radius: 1, nests: [{ ...old, last: 100 }] }, { tick: 500, wall: 0 });
  f.st.tick = 500 + REMEMBER_TICKS + 1;
  await lookThreats.run(f.hands, {});
  assert.deepEqual(f.memory.recall<{ nests: unknown[] }>('threats', 'me', { tick: f.st.tick, wall: 0 })!.value.nests,
    [{ ...old, last: 100 }, { ...unknown, last: 0 }, shown]);
});

test('a read that fails closes the map and says why', async () => {
  const f = fake({ fail: true });
  const r = await lookThreats.run(f.hands, {});
  assert.equal(r.ok, false);
  assert.match(String(r.reason), /boom/);
  assert.equal(f.calls.at(-1), 'close');
});

test('the reminder: at 5 burners with no look, or an old look; at most once per 10 minutes', async () => {
  const m = new Memory();
  const now = (tick: number) => ({ tick, wall: 0 });
  const burner = (i: number) => m.remember('placed', `stone-furnace@${i},0`, { name: 'stone-furnace', position: { x: i, y: 0 } }, now(0));
  for (let i = 0; i < 4; i++) burner(i);
  assert.equal(threatsReminder(m, now(10)), undefined);
  burner(4);
  assert.match(threatsReminder(m, now(10))!, /not looked/);
  assert.equal(threatsReminder(m, now(9 + REMIND_TICKS)), undefined);
  m.remember('threats', 'me', {}, now(100_000));
  assert.equal(threatsReminder(m, now(100_000 + REMIND_TICKS)), undefined);
  assert.match(threatsReminder(m, now(100_001 + REMIND_TICKS))!, /10 minutes old/);
  const step = withThreatsReminder(async () => ({ line: 'fuel', ran: true, ok: true }), m, async () => 999_999);
  assert.equal((await step())!.line, 'fuel');
});

test('standing turrets within 18 tiles of the spot come off the advice', () => {
  // The spot is 12, 0: 30, 0 is exactly 18 tiles off and counts, 31, 0 does not.
  const at = (n: number) => threatLines(assess({ ...read, turrets: [{ x: 30, y: 0 }, { x: 12, y: 1 }, { x: 12, y: 2 }, { x: 12, y: 3 }].slice(0, n) }, origin), 320).join('\n');
  assert.match(at(0), /Put 4 gun turrets with/);
  assert.match(at(1), /1 gun turret stands there already\. Put 3 more gun turrets/);
  assert.match(at(4), /4 gun turrets stand at about 12, 0 already: keep each loaded\./);
  assert.doesNotMatch(at(4), /Put \d/);
  assert.match(at(0), /as the map shows them/);
  assert.match(threatLines(assess({ ...read, turrets: [{ x: 31, y: 0 }] }, origin), 320).join('\n'), /Put 4 gun turrets with/);
});

test('the reminder counts belt-fed burners too', () => {
  const m = new Memory();
  const now = { tick: 0, wall: 0 };
  for (let i = 0; i < 5; i++) {
    const f = { name: 'stone-furnace', position: { x: i * 3, y: 0 } };
    m.remember('placed', `stone-furnace@${f.position.x},0`, f, now);
    markFed(m, f, now);
  }
  assert.match(threatsReminder(m, { tick: 10, wall: 0 })!, /not looked/);
});

test('a reminder leaves the last shortage in low, and one from a wait is held for the next model step', async () => {
  const reports = [{ line: 'coal is short', ran: false, ok: false }, { line: 'Biter check', ran: false, ok: true, reminder: true }];
  const tracer = createTracer({ sink: () => {} });
  const turns = new Turns({ tracer, parent: tracer.startSpan('run'), killed: () => false, upkeep: { step: async () => reports.shift() } } as any);
  await turns.upkeep({ boundary: true });
  assert.equal((await turns.upkeep({ boundary: true }))!.line, 'Biter check');
  assert.equal(turns.low, 'coal is short');
  assert.equal((turns as any).reminder, 'Biter check');
});

test('turrets-4-armed holds for loaded turrets that are idle', () => {
  const m = new Memory();
  const c = loadCharter('starter-base-60');
  for (let i = 0; i < 4; i++) m.remember('at', `gun-turret@${i * 2},0`, { name: 'gun-turret', type: 'ammo-turret', position: { x: i * 2, y: 0 }, status: 'no_target', ammo: [{ name: 'firearm-magazine', count: 10 }] }, { tick: 0, wall: 0 });
  assert.equal(evaluate(c, { memory: m, events: [], tick: 1, wall: 0 } as any).get('turrets-4-armed')!.status, 'done');
});

test('once clear_nest refuses every nest, look_threats does not advise clearing one, in a remembered answer too', async () => {
  const f = fake(), bridge = (f.hands.looks as unknown as { p: { bridge: object } }).p.bridge;
  const small = threatLines(assess(read, origin), 320);
  assert.equal(noCircle(small, bridge), small);
  noteKinds(bridge, { tick: 1, surface: 'nauvis', enemies: [{ name: 'medium-biter', kind: 'unit', count: 1, nearest: origin, distance: 9 }] });
  assert.match(noCircle(small, bridge).join('\n'), /near enough to clear: turret creep with 4 or more turrets, 400 piercing-rounds-magazine \(medium biters or spitters were seen on this map\)/);
  noteKinds(bridge, { tick: 1, surface: 'nauvis', enemies: [{ name: 'medium-spitter', kind: 'unit', count: 1, nearest: origin, distance: 9 }] });
  const lines = noCircle(small, bridge).join('\n');
  assert.doesNotMatch(lines, /near enough to clear/);
  assert.match(lines, /The small nest at 210, 5 \(1 spawner, 1 worm\) is near, but do not clear it: medium-spitter seen on this map and clear_nest refuses; a tank is what clears it\./);
  const tank = noCircle(small, bridge, true).join('\n');
  assert.match(tank, /The small nest at 210, 5 .* is near, but do not clear it: medium-spitter seen on this map and clear_nest refuses; your tank is at hand: call tank_nest at 210, 5 with dry_run true, it clears up to 30 spawners and worms together\./);
  f.memory.remember('threats', 'me', { lines: small, radius: 320 }, { tick: f.st.tick, wall: Date.now() });
  assert.doesNotMatch((await lookThreats.run(f.hands, {}) as unknown as { lines: string[] }).lines.join(' '), /near enough to clear/);
  const lasers = noCircle(small, bridge, true, true).join('\n');
  assert.match(lasers, /clear_nest refuses; call laser_strike at 210, 5 with dry_run true\./);
  assert.doesNotMatch(lasers, /tank|gun turrets \(playbook defence\)/);
  f.memory.remember('technologies', 'me', { researched: ['laser-turret', 'construction-robotics'] }, { tick: f.st.tick, wall: Date.now() });
  assert.match((await lookThreats.run(f.hands, {}) as unknown as { lines: string[] }).lines.join(' '), /call laser_strike at 210, 5 with dry_run true/);
  f.memory.remember('technologies', 'me', { researched: ['laser-turret'] }, { tick: f.st.tick, wall: Date.now() });
  Object.assign(f.hands, { self: async () => ({ position: origin, inventory: [{ name: 'tank', count: 1 }] }) });
  assert.match((await lookThreats.run(f.hands, {}) as unknown as { lines: string[] }).lines.join(' '), /call tank_nest at 210, 5/, 'a tank in the bag is at hand');
});

test('on gleba look_threats advises turrets for small spawners only, and never creep, laser turrets or laser_strike', async () => {
  const near = { x: 200, y: 0, worm: false }, t = assess({ ...read, nests: [near] }, origin);
  const lines = (name?: string) => threatLines(t, 320, 'defence', true, [{ ...near, ...(name ? { name } : {}) }]).join('\n');
  assert.match(lines('gleba-spawner-small'), /^Pentapod nest at 200, 0 \(1 spawner, 0 worms\): call clear_nest with its x, y and dry_run true for the turret plan; clear_nest does not clear it itself \(playbook gleba-base\)\.$/m);
  for (const name of ['gleba-spawner', undefined]) assert.match(lines(name), /: do not go there; no laser turrets and no laser_strike against pentapods; artillery \(playbook gleba-base\)\.$/m);
  for (const name of ['gleba-spawner-small', 'gleba-spawner']) assert.doesNotMatch(lines(name), /creep|call laser_strike|laser-turrets on/);
  // The tool itself names them on gleba.
  const f = fake({ nests: [near] }), bridge = (f.hands.looks as any).p.bridge, raw = bridge.raw;
  bridge.raw = async (op: { code: string }) => (op.code.includes('A.nests') ? { ok: true, result: JSON.stringify([{ i: 1, name: 'gleba-spawner-small' }]) } : raw(op));
  f.hands.self = async () => ({ position: origin, surface: 'gleba' }) as any;
  assert.match((await lookThreats.run(f.hands, {}) as any).lines.join('\n'), /Pentapod nest at 200, 0 .*dry_run true for the turret plan/);
});

test('look_threats names every nest group, nearest first: so many with a line each, the rest by position', () => {
  const nests = Array.from({ length: LISTED + 3 }, (_, i) => ({ x: 100 * (i + 1), y: 0, worm: false }));
  const t = assess({ ...read, nests: [...nests].reverse() }, origin), lines = threatLines(t, 320);
  const full = lines.filter((l) => l.startsWith('Nest at '));
  assert.equal(full.length, LISTED);
  assert.match(full[0]!, /^Nest at 100, 0,/);
  assert.ok(lines.includes('3 more nest groups farther off, at 2500, 0; 2600, 0; 2700, 0.'));
  const many = Array.from({ length: LISTED + PLACED + 2 }, (_, i) => ({ x: 100 * (i + 1), y: 0, worm: false }));
  assert.match(threatLines(assess({ ...read, nests: many }, origin), 320).join('\n'), /^62 more nest groups farther off, at .* and 2 more \(walk towards them and call look_threats again after 5 minutes to see those\)\.$/m);
  // on gleba a group of only small rafts has its line however far it is
  const named = nests.map((n, i) => ({ ...n, name: i === LISTED + 2 ? 'gleba-spawner-small' : 'gleba-spawner' }));
  const gleba = threatLines(t, 320, 'defence', false, named).join('\n');
  assert.match(gleba, /^Nest at 2700, 0, .*: 1 spawner, 0 worms; only small egg rafts; no pollution near it\.$/m);
  assert.match(gleba, /^Nest at 100, 0, .*; has bigger egg rafts; /m);
  assert.match(gleba, /^2 more nest groups farther off, at 2500, 0; 2600, 0\.$/m);
});

test('look_threats lists nests remembered outside what the map showed, says their pollution was not read, and advises nothing for them', async () => {
  const f = fake();
  f.memory.remember('threats', 'me', { lines: [], radius: 1, nests: [{ x: 5000, y: 0, worm: false }] }, { tick: 100, wall: 0 });
  f.st.tick += REMEMBER_TICKS + 1;
  const lines = (await lookThreats.run(f.hands, {}) as unknown as { lines: string[] }).lines;
  assert.ok(lines.some((l) => /^Nest at 5000, 0, .*remembered, pollution there not read\.$/.test(l)), lines.join('\n'));
  assert.doesNotMatch(lines.join('\n'), /nest at 5000/);
});

test('a group polluted in view keeps its advice when its centre lies outside what the map showed', () => {
  const nests = [310, 345, 380].map((x) => ({ x, y: 0, worm: false }));
  const t = assess({ ...read, nests, polluted: [{ cx: 9, cy: 0, p: 1 }] }, origin);
  const text = threatLines(t, 320, 'defence', false, undefined, (p) => p.x >= 320).join('\n');
  assert.match(text, /^Nest at 345, 0, .*pollution is on it\.$/m);
  assert.match(text, /attacks come/);
  assert.doesNotMatch(text, /not read|No attack expected/);
});
