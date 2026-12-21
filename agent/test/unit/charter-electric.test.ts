// Unit tests: the charters burner-city-3 and electric-start-1 load, and their power goal stays done after the lab goes idle and the research ends.
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import { runCharter, type TaskHooks } from '../../src/driver.ts';
import { evaluate, goalLatch, loadCharter, type Charter, type Goal, type LookSample } from '../../src/goals.ts';
import type { Outcome } from '../../src/loop.ts';
import { createTracer } from '../../src/trace.ts';

const done = (): Outcome => ({ kind: 'done', text: 'ok', problem: false, steps: 1, costUsd: 0, messages: [] });
const find = (gs: Goal[], id: string): Goal | undefined => { for (const g of gs) { const f = g.id === id ? g : find(g.children ?? [], id); if (f) return f; } return undefined; };
const part = (name: string, x: number, over: Partial<Hovered> = {}): Hovered => ({ name, type: 'x', position: { x, y: 0 }, status: 'working', ...over } as Hovered);

for (const name of ['burner-city-3', 'electric-start-1']) {
  test(`${name}: lab-working is sustained for 12 s and the power goal stays done when the lab idles and the research ends`, async () => {
    const charter = loadCharter(name);
    const lab = find(charter.goals, 'lab-working')!;
    assert.equal(lab.sustainMinutes, 0.2);
    assert.equal(goalLatch(lab), 'latched');
    const power = find(charter.goals, 'power')!;
    const mini: Charter = { ...charter, goals: [power] };
    const memory = new Memory();
    const st = { tick: 100 };
    const see = (h: Hovered) => memory.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick: st.tick, wall: 0 });
    const still = () => { for (const [i, n] of ['offshore-pump', 'steam-engine', 'small-electric-pole'].entries()) see(part(n, i + 1)); see(part('boiler', 0, { fuel: [{ name: 'coal', count: 5 }] })); };
    const out = await runCharter({ agent: 'a1', charter: mini, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => st.tick }, limits: { maxAttempts: 1, maxFinalAttempts: 1 },
      runOne: async (_g: string, _t: unknown, hooks: TaskHooks) => {
        for (const t of [100, 900]) { st.tick = t; still(); see(part('lab', 9, { status: 'working' })); await hooks.afterTool('look_at'); } // 800 ticks: over 12 s
        st.tick = 1000; still(); see(part('lab', 9, { status: 'no_research_in_progress' })); // research ended: the lab idles
        memory.remember('technologies', 'me', { current: null, queue: [], researched: ['automation'] }, { tick: st.tick, wall: 0 });
        await hooks.afterTool('look_at');
        return done();
      } });
    const g = (id: string) => out.goals.find((x) => x.id === id)!;
    assert.equal(g('lab-working').status, 'done', JSON.stringify(out.goals));
    assert.equal(g('power').status, 'done', JSON.stringify(out.goals));
    assert.equal(out.outcome, 'complete');
  });
}

test('electric-start-1: no goal asks for a production rate (hand-crafting counts in the window)', () => {
  const check = (gs: Goal[]): string[] => gs.flatMap((g) => [...(g.check?.kind === 'rate' ? [g.id] : []), ...check(g.children ?? [])]);
  assert.deepEqual(check(loadCharter('electric-start-1').goals), []);
});

// The inserter goal: an inserter is working about 1 s in 10, so looks read working about 1 in 6 (recorded: juno, run 20261221-012920, 8 working of 45 looks).
// The recorded shape, one look every 10 game seconds: five idle looks, one working look, and so on.
const SESSION = ['waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'working', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'working'];
function inserterRig(duty: boolean) {
  const goal = { ...find(loadCharter('electric-start-1').goals, 'inserter-working')!, ...(duty ? {} : { duty: undefined }) } as Goal;
  const charter: Charter = { name: 'x', version: 1, text: 't', profile: {}, goals: [goal] };
  const memory = new Memory();
  const looks = new Map<string, LookSample[]>();
  return (tick: number, status: string) => {
    memory.remember('at', 'inserter@3,0', part('inserter', 3, { status }), { tick, wall: 0 });
    return evaluate(charter, { memory, events: [], tick, looks }).get('inserter-working')!;
  };
}

test('electric-start-1 v5: the drill output goal also accepts a chest', () => {
  const g = find(loadCharter('electric-start-1').goals, 'drill-feeds-belt')!;
  assert.deepEqual((g.check as { into: string[] }).into, ['transport-belt', 'stone-furnace', 'wooden-chest', 'iron-chest', 'steel-chest']);
});

test('electric-start-1 v5: inserter-working is a duty goal, latched, half a minute', () => {
  const g = find(loadCharter('electric-start-1').goals, 'inserter-working')!;
  assert.equal(loadCharter('electric-start-1').version, 5);
  assert.equal(g.duty, true);
  assert.equal(g.sustainMinutes, 0.5);
  assert.equal(goalLatch(g), 'latched');
});

test('inserter-working: the recorded session (working 1 look in 6, never broken) is done within the first minute of looks', () => {
  const look = inserterRig(true);
  const verdicts = SESSION.slice(0, 7).map((s, i) => look(i * 600, s)); // looks at 0 s .. 60 s
  assert.deepEqual(verdicts.slice(0, 5).map((v) => v.status), Array(5).fill('not_done')); // idle looks only: nothing moved yet
  assert.equal(verdicts[5].status, 'done', verdicts[5].reason); // the working look at 50 s, 50 s after the first look
  assert.equal(verdicts[6].status, 'done');
});

test('inserter-working: the same session without duty never reads done (the trap: two idle looks in a row reset the window)', () => {
  const look = inserterRig(false);
  const verdicts = SESSION.map((s, i) => look(i * 600, s));
  assert.equal(verdicts.some((v) => v.status === 'done'), false);
});

test('inserter-working: no_power never reads done; a working look before no_power does not carry over; idle alone is not enough', () => {
  const dead = inserterRig(true);
  assert.equal(Array.from({ length: 12 }, (_, i) => dead(i * 600, 'no_power')).some((v) => v.status === 'done'), false);
  const cut = inserterRig(true);
  const seq = ['working', 'no_power', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items', 'waiting_for_source_items'];
  assert.equal(seq.map((s, i) => cut(i * 600, s)).some((v) => v.status === 'done'), false); // the run restarts after no_power: 30 s of idle looks, no working look
  const idle = inserterRig(true);
  assert.equal(Array.from({ length: 12 }, (_, i) => idle(i * 600, 'waiting_for_source_items')).some((v) => v.status === 'done'), false);
  assert.equal(cut(6 * 600, 'working').status, 'done'); // the run since no_power spans 20 s to 60 s and holds a working look
});

test('inserter-working: exactly the window span, not a second less', () => {
  const look = inserterRig(true);
  look(0, 'working');
  assert.equal(look(1799, 'waiting_for_source_items').status, 'not_done');
  assert.equal(look(1800, 'waiting_for_source_items').status, 'done');
});

test('goals: duty needs sustainMinutes on a working_count check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-duty-'));
  try {
    const load = (g: unknown) => { fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify({ name: 'x', version: 1, text: 't', profile: {}, goals: [g] })); return loadCharter('x', dir); };
    const ok = { id: 'a', title: 'a', kind: 'task', sustainMinutes: 1, duty: true, check: { kind: 'state', is: 'working_count', entity: 'inserter', count: 1 } };
    assert.doesNotThrow(() => load(ok));
    assert.throws(() => load({ ...ok, sustainMinutes: undefined }), /duty/);
    assert.throws(() => load({ ...ok, check: { kind: 'state', is: 'has_fuel', entity: 'inserter', count: 1 } }), /duty/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
