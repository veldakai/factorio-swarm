// look_at of something far off: read on the map where it is in sight, and no walk into or past a nest only to look or open.
import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual(await run('look_at', hands, { x: 60, y: 0 }), { ok: false, reason: 'nothing there', seen_on_map: true });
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
    assert.match(r.reason, /^not walked there: a spawner at 100, 0 is 40 tiles from it\. .*look_map or look_robots/, tool);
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
