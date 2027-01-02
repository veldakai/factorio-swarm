// look_at of something far off: read on the map where it is in sight, and no walk into or past a nest only to look or open.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { useNests } from '../../src/losses-nests.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const run = (name: string, h: any, input: Record<string, unknown>): Promise<any> => defaultTools().get(name)!.run(h, input);
const seen = (name: string, position: { x: number; y: number }) => ({ ok: true, value: { name, type: 'electric-pole', position }, tick: 1, ageTicks: 0, remembered: false });
const offScreen = async () => ({ ok: false, reason: 'off screen' });
const stands = (x: number, y: number) => ({ self: async () => ({ position: { x, y } }), nearby: async () => [] });
const walks = (calls: unknown[][]) => calls.filter((c) => c[0] === 'walkTo').length;
const nestAt = (memory: any, x: number, y: number) => memory.remember('threats', 'me', { nests: [{ x, y, worm: false }] }, { tick: 0, wall: 0 });

test('a pole 40 tiles off that the map shows is read there, without a step', async () => {
  const pole = { name: 'medium-electric-pole', x: -713.5, y: -245 };
  const { hands, calls, memory } = fakeHands(stands(-672, -244), { at: offScreen, atOnMap: async () => seen(pole.name, pole) });
  nestAt(memory, -763, -179);
  const r = await run('look_at', hands, pole);
  assert.deepEqual([r.ok, r.name, r.seen_on_map, r.walked], [true, pole.name, true, undefined]);
  assert.equal(walks(calls), 0);
  assert.deepEqual(calls.find((c) => c[0] === 'looks.atOnMap')![1], { name: pole.name, position: { x: pole.x, y: pole.y } });
});

test('nothing there on the map is the answer: no walk to see it again', async () => {
  const { hands, calls } = fakeHands(stands(0, 0), { at: offScreen, atOnMap: async () => ({ ok: false, reason: 'nothing there' }) });
  assert.deepEqual(await run('look_at', hands, { x: 60, y: 0 }), { ok: false, reason: 'nothing there: nothing stands within 5 tiles of 60, 0', seen_on_map: true });
  assert.equal(walks(calls), 0);
});

test('a machine 60 tiles off at home that the map does not show is walked to, as before', async () => {
  let walked = false;
  const at = async () => (walked ? seen('stone-furnace', { x: 60, y: 0 }) : { ok: false, reason: 'off screen' });
  const { hands, calls, memory } = fakeHands({ ...stands(0, 0), walkTo: async (p: any) => { walked = true; return { ok: true, position: p }; } }, { at });
  nestAt(memory, 0, 500);
  const r = await run('look_at', hands, { name: 'stone-furnace', x: 60, y: 0 });
  assert.deepEqual([r.ok, r.walked.tiles, r.seen_on_map], [true, 60, undefined]);
  assert.equal(walks(calls), 1);
});

test('a place out of sight with a nest near is not walked to, by look_at and by open_entity, with the nest and the other ways to look', async () => {
  for (const tool of ['look_at', 'open_entity']) {
    const { hands, calls, memory } = fakeHands({ ...stands(0, 0), openEntity: offScreen }, { at: offScreen });
    nestAt(memory, 100, 0);
    const r = await run(tool, hands, { x: 60, y: 0 });
    assert.equal(r.ok, false, tool);
    assert.match(r.reason, /^not walked there: a spawner at 100, 0 is 40 tiles from it\. .*walk_to is not barred by it\. .*roboport or radar/, tool);
    assert.doesNotMatch(r.reason, /look_map|look_robots/, tool);
    assert.equal(walks(calls), 0, tool);
  }
});

test('under 25 tiles the walk goes even beside a nest; at 25 it does not', async () => {
  for (const [far, steps] of [[24.9, 1], [25, 0]] as const) {
    const { hands, calls, memory } = fakeHands(stands(0, 0), { at: offScreen });
    nestAt(memory, far, 30);
    await run('look_at', hands, { x: far, y: 0 });
    assert.equal(walks(calls), steps, `${far}`);
  }
});

/** A team board with loaded turrets (and attacks it noted), in an own directory. */
function team(memory: any, turrets: [number, number][], hot: { x: number; y: number; at: number }[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-map-')), now = Date.now();
  const book = { now, turrets: turrets.map(([x, y]) => ({ x, y, ammo: 20, tick: 50, at: now })), lasers: [], hot };
  useNests(memory, { dir, losses: async (_a: string, f: (b: any) => unknown) => f(book) } as any, 'a1');
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
const HOME: [number, number][] = [[-690, -230], [-660, -230], [-675, -270]];
const look = async (from: [number, number], to: { x: number; y: number }, turrets: [number, number][], nest?: [number, number], hot: { x: number; y: number; at: number }[] = []) => {
  const { hands, calls, memory } = fakeHands(stands(...from), { at: offScreen });
  const end = team(memory, turrets, hot);
  if (nest) nestAt(memory, ...nest);
  const r = await run('look_at', hands, to);
  end();
  return { r, steps: walks(calls) };
};

test('the incident: no walk past the turrets with a nest 82 tiles off, out of sight on the map', async () => {
  const { r, steps } = await look([-672, -244], { x: -713.5, y: -245 }, HOME, [-763, -179]);
  assert.equal(steps, 0);
  assert.match(r.reason, /^not walked there: the way there leads \d+ tiles beyond the loaded turrets|^not walked there: it lies \d+ tiles beyond/);
  assert.match(r.reason, /a nest is known within 150 tiles of that way\. .*roboport or radar/);
});

test('the same way with no nest goes', async () => {
  assert.equal((await look([-672, -244], { x: -713.5, y: -245 }, HOME)).steps, 1);
});

test('60 tiles at home, inside the turrets, still goes with a nest 130 tiles off the way', async () => {
  assert.equal((await look([0, 0], { x: 60, y: 0 }, [[-30, 0], [60, -45], [60, 45]], [30, 130])).steps, 1);
});

test('an attack the team noted near the way stops the walk', async () => {
  const { r, steps } = await look([0, 0], { x: 60, y: 0 }, [], undefined, [{ x: 100, y: 0, at: Date.now() }]);
  assert.equal(steps, 0);
  assert.match(r.reason, /^not walked there: an attack 40 tiles from it/);
});

test('an enemy group on screen near the way stops the walk', async () => {
  const combat = async () => ({ tick: 0, alerts: [], enemies: [{ name: 'small-biter', kind: 'unit', count: 3, nearest: { x: 60, y: 30 } }] });
  const { hands, calls } = fakeHands(stands(0, 0), { at: offScreen, combat: async () => ({ ok: true }) });
  (hands.looks as any).combat = combat;
  assert.match((await run('look_at', hands, { x: 60, y: 0 })).reason, /^not walked there: an attack 30 tiles from/);
  assert.equal(walks(calls), 0);
});

test('nothing there on the map: a removed machine is forgotten, so goals stop counting it', async () => {
  const { hands, memory } = fakeHands(stands(0, 0), { at: offScreen, atOnMap: async () => ({ ok: false, reason: 'nothing there' }) });
  memory.remember('at', 'stone-furnace@60,0', { name: 'stone-furnace', position: { x: 60, y: 0 } }, { tick: 1, wall: 0 });
  await run('look_at', hands, { name: 'stone-furnace', x: 60, y: 0 });
  assert.equal(memory.recall('at', 'stone-furnace@60,0', { tick: 2, wall: 0 }), undefined);
});

/** A bridge that answers the belt line and the look at what feeds a machine. */
const bridge = (asked: string[]) => ({ raw: async ({ code }: { code: string }) => {
  asked.push(code);
  const held = { machines: [{ name: 'assembling-machine-2', x: 60, y: 0, lacks: ['iron-plate'], lines: [], hands: [{ name: 'inserter', x: 61, y: 0, item: 'coal', count: 1 }], stands: [] }], lines: [] };
  return { ok: true, result: JSON.stringify(/entity_status/.test(code) ? held : { belts: 4, loaded_by: [], also_loaded_downstream: [], feeds: [], ends: [], sides: [] }) };
} });
const onMap = async (value: Record<string, unknown>) => {
  const area = { left_top: { x: 20, y: -30 }, right_bottom: { x: 100, y: 30 } }, asked: string[] = [];
  const { hands } = fakeHands(stands(0, 0), { at: offScreen, atOnMap: async () => ({ ok: true, value, tick: 1, ageTicks: 0, remembered: false, area }) });
  Object.assign(hands.looks, { p: { bridge: bridge(asked), name: 'a1' } });
  return { r: await run('look_at', hands, { x: 60, y: 0 }), asked };
};

test('a map look gives belt_line, held_up (within what the map showed) and the power advice', async () => {
  const belt = await onMap({ name: 'transport-belt', type: 'transport-belt', position: { x: 60, y: 0 } });
  assert.match(belt.r.belt_line, /a line of 4 belts/);
  const machine = await onMap({ name: 'assembling-machine-2', type: 'assembling-machine', position: { x: 60, y: 0 }, status: 'no_ingredients', electric: { connected: false } });
  assert.match(machine.r.held_up, /coal/);
  assert.match(machine.r.power, /^no power: it is outside every pole's supply area\. Call fix_power/);
  assert.equal(machine.r.seen_on_map, true);
  assert.ok(machine.asked.some((c) => c.includes('"left_top":{"x":20,"y":-30}') || c.includes('"x":20,"y":-30')));
});
