// Unit: the final evaluation reports fresh verdicts for goals that can decay, the final sequence supplies through upkeep, and watch rounds
// feed a sustained working goal between model steps. Fake clock, fake upkeep, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import type { Hovered } from '../../../rig/src/senses.ts';
import { runCharter, type CharterResult, type RunOne, type TaskHooks } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import type { Outcome } from '../../src/loop.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import type { Upkeep, UpkeepReport, WatchSpec } from '../../src/upkeep.ts';

const done = (): Outcome => ({ kind: 'done', text: 'ok', problem: false, steps: 1, costUsd: 0, messages: [] });
const furnace = (x: number, over: Partial<Hovered> = {}): Hovered => ({ name: 'stone-furnace', type: 'furnace', position: { x, y: 0 }, status: 'working', fuel: [{ name: 'coal', count: 5 }], ...over });
const see = (m: Memory, h: Hovered, tick: number) => m.remember('at', `${h.name}@${h.position.x},${h.position.y}`, h, { tick, wall: 0 });

const fuelCharter: Charter = { name: 'f', version: 1, text: 't', profile: {}, goals: [
  { id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } },
  { id: 'fuel', title: 'A fuelled furnace', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'stone-furnace', count: 1 } },
] };

function fixture(c: Charter, upkeep?: Upkeep) {
  const memory = new Memory();
  const spans: SpanRecord[] = [];
  const st = { tick: 100 };
  const tracer = createTracer({ sink: (r) => spans.push(r) });
  const run = (runOne: RunOne, limits = { maxAttempts: 2, maxFinalAttempts: 1 }): Promise<CharterResult> =>
    runCharter({ agent: 'a1', charter: c, memory, events: [], tracer, clock: { tick: async () => st.tick }, limits, runOne, ...(upkeep ? { upkeep } : {}) });
  const attr = (name: string, key: string) => spans.filter((s) => s.name === name).map((s) => s.attributes[key]);
  return { memory, spans, st, run, attr };
}
const fakeUpkeep = (over: Partial<Upkeep> = {}): Upkeep => ({ step: async () => undefined, supply: async () => ({ ran: false, ok: true, line: 'supply' }), rounds: () => 0, notes: () => 0, watches: () => 0, ...over });

for (const how of ['not_done', 'unknown'] as const) {
  test(`final evaluation: a latched has_fuel goal that no longer holds reads ${how}, in the evaluate span and the run summary, not done`, async () => {
    const supplied: string[] = [];
    const up = fakeUpkeep({ supply: async () => { supplied.push('supply'); return { ran: true, ok: true, line: 'supply' }; } });
    const f = fixture(fuelCharter, up);
    let n = 0;
    const out = await f.run(async (_g, _t, hooks) => {
      n++;
      if (n === 1) { // the first task looks: wood and a fuelled furnace; both latch
        f.memory.remember('inventory', 'me', [{ name: 'wood', count: 3 }], { tick: f.st.tick, wall: 0 });
        see(f.memory, furnace(5), f.st.tick);
        await hooks.afterTool('look_at');
        // then the fuel burns out (a fresh look shows it) or the look grows old
        if (how === 'not_done') see(f.memory, furnace(5, { status: 'no_fuel', fuel: undefined }), f.st.tick + 10);
        else f.st.tick += 60 * 600;
      }
      return done();
    }, { maxAttempts: 2, maxFinalAttempts: 1 });
    // How it ends here: the final check task ran once (n === 2) and the fuel goal still did not hold
    assert.equal(supplied.length >= 1, true);
    assert.equal(n, 2);
    assert.equal(out.outcome, 'stuck');
    assert.equal(out.goals.find((g) => g.id === 'fuel')!.status === 'done', false, JSON.stringify(out.goals));
    assert.equal(out.goals.find((g) => g.id === 'wood')!.status, 'done'); // a placed or carried fact stays latched
    const charterSpan = f.spans.find((s) => s.name === 'charter')!;
    assert.match(String(charterSpan.attributes['swarm.goal.fuel']), /^(not_done|unknown)/);
    assert.equal(charterSpan.attributes['swarm.verdict.fuel'] === 'done', false);
    assert.equal(charterSpan.attributes['swarm.verdict.wood'], 'done');
    const finals = f.spans.filter((s) => s.name === 'evaluate' && s.attributes['swarm.final'] === true);
    assert.ok(finals.length >= 1);
    assert.equal(finals.at(-1)!.attributes['swarm.verdict.fuel'] === 'done', false);
    // during the run the latch still serves progress: an evaluate span before the final one shows the goal done
    const early = f.spans.filter((s) => s.name === 'evaluate' && s.attributes['swarm.final'] === false);
    assert.ok(early.some((s) => /^done/.test(String(s.attributes['swarm.goal.fuel']))), early.map((s) => s.attributes['swarm.goal.fuel']).join(' | '));
  });
}

test('final evaluation: an unknown verdict carries the age of the look in seconds', async () => {
  const f = fixture(fuelCharter, fakeUpkeep());
  let n = 0;
  await f.run(async (_g, _t, hooks) => {
    if (++n === 1) { f.memory.remember('inventory', 'me', [{ name: 'wood', count: 3 }], { tick: f.st.tick, wall: 0 }); see(f.memory, furnace(5), f.st.tick); await hooks.afterTool('look_at'); f.st.tick += 60 * 600; } // ten minutes pass
    return done();
  });
  const charterSpan = f.spans.find((s) => s.name === 'charter')!;
  assert.equal(charterSpan.attributes['swarm.verdict.fuel'], 'unknown');
  assert.ok(Number(charterSpan.attributes['swarm.verdict_age_s.fuel']) >= 600, String(charterSpan.attributes['swarm.verdict_age_s.fuel']));
});

test('final evaluation: when every goal holds fresh the run is complete and the verdicts are done', async () => {
  const f = fixture(fuelCharter, fakeUpkeep({ supply: async () => { see(f.memory, furnace(5), f.st.tick); return { ran: true, ok: true, line: 'supply' }; } }));
  const out = await f.run(async () => { f.memory.remember('inventory', 'me', [{ name: 'wood', count: 3 }], { tick: f.st.tick, wall: 0 }); see(f.memory, furnace(5), f.st.tick); return done(); });
  assert.equal(out.outcome, 'complete');
  assert.equal(f.spans.find((s) => s.name === 'charter')!.attributes['swarm.verdict.fuel'], 'done');
});

test('the final sequence supplies through upkeep.supply (the one code path), and the plain refuel round is only the fallback', async () => {
  const log: string[] = [];
  const memory = new Memory();
  const tracer = createTracer({ sink: () => {} });
  const base = { agent: 'a1', charter: fuelCharter, memory, events: [], tracer, clock: { tick: async () => 100 }, limits: { maxAttempts: 1, maxFinalAttempts: 1 },
    runOne: async (_g: string, _t: unknown, hooks: TaskHooks) => { memory.remember('inventory', 'me', [{ name: 'wood', count: 3 }], { tick: 100, wall: 0 }); see(memory, furnace(5), 100); await hooks.afterTool('look_at'); see(memory, furnace(5, { status: 'no_fuel', fuel: undefined }), 110); return done(); } };
  await runCharter({ ...base, upkeep: fakeUpkeep({ supply: async () => { log.push('supply'); return { ran: true, ok: true, line: 'x' }; } }), refuelRound: async () => { log.push('round'); } });
  assert.deepEqual([...new Set(log)], ['supply']);
  log.length = 0; memory.invalidate('at');
  await runCharter({ ...base, refuelRound: async () => { log.push('round'); } });
  assert.deepEqual([...new Set(log)], ['round']);
});

// ---- watch rounds ----
const windowCharter: Charter = { name: 'w', version: 1, text: 't', profile: {}, goals: [
  { id: 'working', title: 'Two furnaces working', kind: 'task', sustainMinutes: 2, check: { kind: 'state', is: 'working_count', entity: 'stone-furnace', count: 2 } },
] };

/** A task of model steps: before each one the clock moves 'gap' ticks, the hook runs, and the lines it gave are collected. */
function watchRun(statuses: string[], gap = 2400) {
  const specs: WatchSpec[] = [];
  const lines: (string | undefined)[] = [];
  let fx: ReturnType<typeof fixture>;
  let k = 0;
  const up = fakeUpkeep({
    watches: () => k,
    step: async (o): Promise<UpkeepReport | undefined> => {
      if (!o?.watch) return undefined;
      specs.push(o.watch);
      const status = statuses[k++ % statuses.length];
      for (const m of o.watch.machines) see(fx.memory, furnace(m.position.x, { status }), fx.st.tick); // the tour hovered each machine
      return { ran: true, ok: true, watch: true, line: `Watch round: ${status}` };
    },
  });
  fx = fixture(windowCharter, up);
  const out = (async () => {
    // placed furnaces are known by Memory before anything was looked at
    for (const x of [5, 9]) fx.memory.remember('placed', `stone-furnace@${x},0`, { name: 'stone-furnace', position: { x, y: 0 } }, { tick: 50, wall: 0 });
    const r = await fx.run(async (_g, _t, hooks: TaskHooks) => {
      for (let i = 0; i < statuses.length; i++) { fx.st.tick += gap; lines.push(await hooks.beforeStep?.()); }
      return done();
    }, { maxAttempts: 1, maxFinalAttempts: 1 });
    return r;
  })();
  return { out, specs, lines, fx };
}

test('watch round: while a sustained working goal is open, each step may run a tour of the machines it names; the window fills without the model looking', async () => {
  const w = watchRun(['working', 'working', 'working', 'working', 'working']);
  await w.out;
  assert.equal(w.specs.length, 5);
  assert.equal(w.specs[0].goal, 'working');
  assert.equal(w.specs[0].entity, 'stone-furnace');
  assert.deepEqual(w.specs[0].machines.map((m) => m.position.x).sort((a, b) => a - b), [5, 9]);
  assert.equal(w.specs[0].sustainMinutes, 2);
  // four tours 40 s apart span the 2 minute window: the fourth line says the check reads done
  assert.doesNotMatch(String(w.lines[2]), /reads done/);
  assert.match(String(w.lines[3]), /now reads done: finish_task/);
  const upkeepSpans = w.fx.spans.filter((s) => s.name === 'upkeep');
  assert.ok(upkeepSpans.length >= 4 && upkeepSpans.every((s) => s.attributes['swarm.watch'] === true));
  assert.equal(w.fx.spans.find((s) => s.name === 'charter')!.attributes['swarm.watch_rounds'], 5);
});

test('watch round: working, idle, working, idle never makes the window hold (half the samples work, two thirds are needed)', async () => {
  const w = watchRun(['working', 'no_ingredients', 'working', 'no_ingredients', 'working', 'no_ingredients']);
  const out = await w.out;
  assert.ok(w.lines.every((l) => !/reads done/.test(String(l))), JSON.stringify(w.lines));
  assert.equal(out.goals.find((g) => g.id === 'working')!.status === 'done', false);
});

test('without a sustained working goal no watch is asked for', async () => {
  const specs: unknown[] = [];
  const f = fixture(fuelCharter, fakeUpkeep({ step: async (o) => { specs.push(o?.watch); return undefined; } }));
  await f.run(async (_g, _t, hooks) => { await hooks.beforeStep?.(); return done(); }, { maxAttempts: 1, maxFinalAttempts: 1 });
  assert.deepEqual(specs, [undefined]);
});

// ---- a sustained goal that held its window once stays done for the final check ----
const heldCharter = (extra: Charter['goals'] = []): Charter => ({ name: 'h', version: 1, text: 't', profile: {}, goals: [...windowCharter.goals, ...extra] });
/** A task whose looks at two furnaces span three minutes of working: the window goal holds once, then the clock moves on. */
const holdWindow = (f: ReturnType<typeof fixture>) => async (_g: string, _t: unknown, hooks: TaskHooks) => {
  for (const t of [0, 3600, 7200, 10800]) {
    f.st.tick = 100 + t;
    for (const x of [5, 9]) see(f.memory, furnace(x), f.st.tick);
    await hooks.afterTool('look_at');
  }
  return done();
};

test('final check: sustained goals that held their window once end the run without a new window, even with a machine idle at the end', async () => {
  let supplies = 0;
  let f: ReturnType<typeof fixture>;
  f = fixture(heldCharter(), fakeUpkeep({ supply: async () => { supplies++; f.st.tick += 60; for (const x of [5, 9]) see(f.memory, furnace(x, { status: x === 5 ? 'no_ingredients' : 'working' }), f.st.tick); return { ran: true, ok: true, line: 'supply' }; } }));
  let n = 0;
  const run = holdWindow(f);
  const out = await f.run(async (g, t, hooks) => {
    n++;
    const r = await run(g, t, hooks);
    for (const x of [5, 9]) see(f.memory, furnace(x, { status: 'no_fuel', fuel: undefined }), f.st.tick + 60); // both idle at the final check
    return r;
  });
  assert.equal(out.outcome, 'complete', JSON.stringify(out.goals));
  assert.equal(n, 1); // no final-check task: nothing to do again
  assert.equal(supplies, 0); // no final goal open: no refuel round, no wait
  const working = out.goals.find((g) => g.id === 'working')!;
  assert.equal(working.status, 'done');
  assert.match(working.reason, /held the full window once, at tick \d+/);
  assert.equal(f.spans.find((s) => s.name === 'charter')!.attributes['swarm.verdict.working'], 'done');
});

test('final check: with a sustained goal done, a reserve (fuel) goal that fails at the end is still repaired by the final check', async () => {
  const fuel = { id: 'fuel', title: 'A fuelled furnace', kind: 'task' as const, check: { kind: 'state' as const, is: 'has_fuel' as const, entity: 'stone-furnace', count: 1 } };
  let supplies = 0;
  let f: ReturnType<typeof fixture>;
  f = fixture(heldCharter([fuel]), fakeUpkeep({ supply: async () => { supplies++; return { ran: true, ok: true, line: 'supply' }; } }));
  let n = 0;
  const run = holdWindow(f);
  const out = await f.run(async (g, t, hooks) => {
    n++;
    if (n > 1) { for (const x of [5, 9]) see(f.memory, furnace(x, { status: 'no_fuel', fuel: undefined }), f.st.tick + n); return done(); } // the final task cannot refuel
    const r = await run(g, t, hooks);
    for (const x of [5, 9]) see(f.memory, furnace(x, { status: 'no_fuel', fuel: undefined }), f.st.tick + 5); // the fuel burns out after the window
    return r;
  });
  assert.equal(out.outcome, 'stuck');
  assert.ok(n >= 2, 'the final check task ran');
  assert.ok(supplies >= 1);
  assert.equal(out.goals.find((g) => g.id === 'fuel')!.status === 'done', false);
  assert.equal(out.goals.find((g) => g.id === 'working')!.status, 'done');
});
