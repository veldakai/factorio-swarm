// Unit: the one model turn (turn.ts): the word it returns for each way a task can end, its span, the counts, the upkeep and the outage.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Outcome } from '../../src/loop.ts';
import { MODEL_BACK_LINE, MODEL_DOWN_LINE, MODEL_SPENT_LINE, planSpentLine } from '../../src/chat-words.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { BUDGET_WAIT_MS, MODEL_BACKOFF_MS, MODEL_DOWN_MAX_MS, MODEL_DOWN_MARK, MODEL_UP_MARK, REFUSAL_WAIT_MS, Turns, type TaskHooks, type TurnDeps, type TurnGoal } from '../../src/turn.ts';
import { POLL_MS, Waiter } from '../../src/wait.ts';

const DONE = { kind: 'done', text: 'ok', problem: false, steps: 2, costUsd: 0.25, messages: [] } as Outcome;
const stop = (reason: string, steps = 2): Outcome => ({ kind: 'stopped', reason, detail: 'why', steps, costUsd: 0.25, messages: [] }) as Outcome;
function setup(d: Partial<TurnDeps> & { run?: (hooks: TaskHooks) => Promise<Outcome> | Outcome } = {}) {
  const spans: SpanRecord[] = [], said: string[] = [], state = { killed: false, slept: 0, upkeep: 0, killAt: Infinity };
  const tracer = createTracer({ sink: (s) => spans.push(s) }), parent = tracer.startSpan('charter'), killed = () => state.killed;
  const waiter = new Waiter({ tracer, parent, killed, upkeep: async () => { state.upkeep++; }, chat: d.chat, sleep: async (ms) => { state.slept += ms; if (state.slept >= state.killAt) state.killed = true; } });
  const turns = new Turns({ agent: 'juno', tracer, parent, stay: true, killed, waiter, say: async (l) => { said.push(l); }, runOne: async (_p, _t, hooks) => d.run?.(hooks) ?? DONE, ...d });
  return { turns, spans, said, state, waiter };
}
const fact = { at: { x: 1, y: 2 }, tick: 5, cause: 'biters' } as any;
const deathOf = (ok: boolean) => ({ probe: async () => fact, recover: async () => ({ ok, reason: ok ? 'killed by biters' : 'no respawn', respawnS: 10 }) }) as any;

test('every way a task can end has one word, the same for every kind of turn', async () => {
  const claim = { status: 'done', reason: 'x' } as const;
  const cases: [string, Parameters<typeof setup>[0], object][] = [
    ['done', {}, { kind: 'done', text: 'ok' }],
    ['claim', { run: () => ({ ...DONE, claim }) as Outcome }, { kind: 'claim', claim }],
    ['step cap', { run: () => stop('max_steps') }, { kind: 'capped', reason: 'max_steps', detail: 'why' }],
    ['time limit', { run: () => stop('task_limit') }, { kind: 'capped', reason: 'task_limit', detail: 'why' }],
    ['time limit without stay', { stay: false, run: () => stop('task_limit') }, { kind: 'stopped', reason: 'task_limit', detail: 'why' }],
    ['slow tool', { run: () => stop('tool_timeout') }, { kind: 'tool_timeout', reason: 'tool_timeout', detail: 'why' }],
    ['spend cap', { run: () => stop('budget') }, { kind: 'model_down' }],
    ['spend cap without stay', { stay: false, run: () => stop('budget') }, { kind: 'budget', reason: 'budget', detail: 'why' }],
    ['refusal', { run: () => stop('refusal') }, { kind: 'capped', reason: 'refusal', detail: 'why' }],
    ['refusal without stay', { stay: false, run: () => stop('refusal') }, { kind: 'stopped', reason: 'refusal', detail: 'why' }],
    ['late model error', { run: () => stop('model_error') }, { kind: 'model_down' }],
    ['late model error without stay', { stay: false, run: () => stop('model_error') }, { kind: 'stopped', reason: 'model_error', detail: 'why' }],
    ['model down', { run: () => stop('model_down') }, { kind: 'model_down' }],
    ['model down without stay', { stay: false, run: () => stop('model_down') }, { kind: 'stopped', reason: 'model_down', detail: 'why' }],
    ['death', { death: deathOf(true) }, { kind: 'died', why: 'killed by biters' }],
    ['death without a respawn', { stay: false, death: deathOf(false) }, { kind: 'stopped', reason: 'interrupted', detail: 'no respawn' }],
  ];
  for (const [name, d, want] of cases) for (const kind of ['work', 'help', 'stand_by', 'stuck_chat', 'wake'] as const) {
    const s = setup(d), r = await s.turns.modelTurn(kind, 'go');
    assert.deepEqual(r, { steps: 2, messages: [], ...want }, `${name}, ${kind}`);
    assert.deepEqual([s.turns.tasks, s.turns.steps, s.turns.costUsd, s.turns.capped], [1, 2, 0.25, name === 'step cap' ? 1 : 0], name);
  }
});

test('killed and lost: the task is stopped after the next tool; a killed task still counts its cost', async () => {
  const stops: (string | void)[] = [];
  const k = setup({ run: async (h) => { k.state.killed = true; stops.push(await h.afterTool('craft')); return DONE; } });
  assert.equal((await k.turns.modelTurn('work', 'go')).kind, 'killed');
  assert.equal(k.turns.costUsd, 0.25);
  const l = setup({ run: async (h) => { stops.push(await h.afterTool('craft')); return DONE; } });
  assert.deepEqual(await l.turns.modelTurn('work', 'go', { lost: async () => 'pax has it' }), { steps: 2, messages: [], kind: 'lost', why: 'pax has it' });
  assert.deepEqual(stops, ['stop', 'stop']);
});

test('a look that makes the goal hold stops the task, another tool does not', async () => {
  const goal: TurnGoal = { holds: async () => true, watch: async () => undefined, checks: () => [] }, stops: (string | void)[] = [];
  const s = setup({ run: async (h) => { stops.push(await h.afterTool('craft'), await h.afterTool('look_at')); return DONE; } });
  await s.turns.modelTurn('work', 'go', { goal });
  assert.deepEqual(stops, [undefined, 'stop']);
});

test('spans: a goal turn has none of its own, the others one of their kind with the free_play span inside', async () => {
  const s = setup();
  await s.turns.modelTurn('work', 'go');
  assert.equal(s.spans.length, 0);
  await s.turns.modelTurn('help', 'go', { attributes: { 'swarm.team_help_job': 'generic' }, free: { state: 'idle', changed: true, streak: 2 } });
  const [free, help] = s.spans;
  assert.deepEqual([free!.name, help!.name, free!.parentSpanId], ['free_play', 'team_help', help!.spanId]);
  assert.equal(help!.attributes['swarm.team_help_job'], 'generic');
  assert.deepEqual([free!.attributes['swarm.free_play_state'], free!.attributes['swarm.free_play_changed'], free!.attributes['swarm.free_play_streak']], ['idle', true, 2]);
});

test('upkeep runs before a step in every kind of turn; its span begins when the round begins, and a round with nothing to say writes none', async () => {
  for (const kind of ['work', 'wake', 'stand_by'] as const) {
    let n = 0;
    const s = setup({ run: async (h) => { lines.push(await h.beforeStep!(), await h.beforeStep!()); return DONE; }, upkeep: { step: async () => {
      if (n++) return undefined;
      await new Promise((r) => setTimeout(r, 60));
      return { line: 'fuel low at a drill', ran: true, ok: true };
    } } as any }), lines: (string | undefined)[] = [];
    await s.turns.modelTurn(kind, 'go');
    const up = s.spans.filter((x) => x.name === 'upkeep');
    assert.deepEqual(lines, ['fuel low at a drill', undefined]);
    assert.deepEqual([up.length, s.turns.upkeepRounds, s.turns.low], [1, 1, 'fuel low at a drill'], kind);
    assert.ok((Number(up[0]!.endTimeUnixNano) - Number(up[0]!.startTimeUnixNano)) / 1e6 >= 50, 'the length of the round');
  }
});

test('coded work of over two seconds with no line for the model: the span names what was looked at or walked to', async () => {
  const s = setup({ run: async (h) => { await h.beforeStep!(); return DONE; }, upkeep: { did: () => 'fuel 0 s, looked only; repair 2 s, walked to 98, 46 (done)', step: async () => { await new Promise((r) => setTimeout(r, 2100)); return undefined; } } as any });
  await s.turns.modelTurn('work', 'go');
  assert.equal(s.spans.find((x) => x.name === 'upkeep')!.attributes['swarm.upkeep_line'], 'coded upkeep work, 2 s: fuel 0 s, looked only; repair 2 s, walked to 98, 46 (done)');
});

test('the filler has the goal of the turn as its focus, and none in a turn without a goal', async () => {
  const set: boolean[] = [], goal: TurnGoal = { holds: async () => false, watch: async () => undefined, checks: () => [] };
  const s = setup({ filler: { setFocus: (f) => { set.push(!!f); } } });
  await s.turns.modelTurn('work', 'go', { goal });
  await s.turns.modelTurn('wake', 'go');
  assert.deepEqual(set, [true, false]);
});

test('outage: one line, waits of 30, 60, then 120 s, one line when it answers; after 15 minutes the run is over', async () => {
  let down = true;
  const s = setup({ run: () => (down ? stop('model_down') : DONE) }), slept: number[] = [];
  const next = async () => { const from = s.state.slept, r = await s.turns.modelTurn('stand_by', 'go'); slept.push(s.state.slept - from); return r.kind; };
  for (let i = 0; i < 4; i++) assert.equal(await next(), 'model_down');
  assert.deepEqual(slept, [...MODEL_BACKOFF_MS, MODEL_BACKOFF_MS.at(-1)]);
  down = false;
  assert.equal(await next(), 'done');
  assert.deepEqual(s.said, [MODEL_DOWN_LINE, MODEL_BACK_LINE]);
  down = true; s.state.slept = 0;
  while (await next() === 'model_down') assert.ok(s.state.slept < 2 * MODEL_DOWN_MAX_MS);
  assert.ok(s.state.slept >= MODEL_DOWN_MAX_MS);
});

test('outage: each failure and the recovery are reported to the supervisor on one line each', async () => {
  let down = true;
  const lines: string[] = [];
  const s = setup({ run: () => (down ? stop('model_down') : DONE), report: (l) => lines.push(l) });
  await s.turns.modelTurn('work', 'go');
  await s.turns.modelTurn('work', 'go');
  down = false;
  await s.turns.modelTurn('work', 'go');
  await s.turns.modelTurn('work', 'go');
  assert.deepEqual(lines, [`${MODEL_DOWN_MARK}{"error":"why"}`, `${MODEL_DOWN_MARK}{"error":"why"}`, MODEL_UP_MARK]);
});

test('outage: the supervisor hears the model is up at the first answered call, while the turn still runs, and once', async () => {
  let down = true;
  const lines: string[] = [], during: string[][] = [];
  const s: ReturnType<typeof setup> = setup({ report: (l) => lines.push(l), run: () => {
    if (down) return stop('model_down');
    for (let i = 0; i < 2; i++) { const c = s.turns.tracer.startSpan('chat m'); c.setAttributes({ 'swarm.cost_usd': 0 }); c.end(); during.push([...lines]); }
    return DONE;
  } });
  await s.turns.modelTurn('work', 'go');
  down = false;
  await s.turns.modelTurn('work', 'go');
  const want = [`${MODEL_DOWN_MARK}{"error":"why"}`, MODEL_UP_MARK];
  assert.deepEqual([...during, lines], [want, want, want]);
});

test('outage with a chat line that nobody could answer: it cuts one wait short, not every one', async () => {
  const s = setup({ run: () => stop('model_down'), chat: async () => true }), slept: number[] = [];
  for (let i = 0; i < 3; i++) { const from = s.state.slept; await s.turns.modelTurn('stand_by', 'go'); slept.push(s.state.slept - from); }
  assert.deepEqual(slept, [0, MODEL_BACKOFF_MS[1], MODEL_BACKOFF_MS[2]]);
});

test('model error at the first step of the process ends the run (bad credentials); after any step, also in the next stage, it is an outage', async () => {
  const error = (steps: number) => stop('model_error', steps);
  for (const kind of ['work', 'help', 'stand_by', 'stuck_chat', 'wake'] as const) {
    const s = setup({ run: () => error(1) });
    const r = await s.turns.modelTurn(kind, 'go');
    assert.deepEqual([r.kind, s.said, s.state.slept], ['stopped', [], 0], kind);
  }
  const broke = [stop('budget', 0), error(1)], b = setup({ run: () => broke.shift()! }); // no call was made before the error
  assert.deepEqual([(await b.turns.modelTurn('work', 'go')).kind, (await b.turns.modelTurn('work', 'go')).kind], ['model_down', 'stopped']);
  const outs = [{ ...DONE, steps: 1 } as Outcome, error(1), error(1)], runOne = async () => outs.shift()!;
  const one = setup({ runOne }), two = setup({ runOne }); // the runner lives as long as the process, a Turns as long as a stage
  assert.equal((await one.turns.modelTurn('work', 'go')).kind, 'done');
  assert.equal((await one.turns.modelTurn('work', 'go')).kind, 'model_down');
  assert.equal((await two.turns.modelTurn('work', 'go')).kind, 'model_down');
  assert.deepEqual([one.said, two.said], [[MODEL_DOWN_LINE], [MODEL_DOWN_LINE]]);
});

test('refusal: a wait of 30 s with no line in chat; a chat line ends it', async () => {
  const s = setup({ run: () => stop('refusal') });
  await s.turns.modelTurn('work', 'go');
  assert.deepEqual([s.state.slept, s.said], [REFUSAL_WAIT_MS, []]);
  const c = setup({ run: () => stop('refusal'), chat: async () => c.state.slept >= 10_000 });
  assert.equal((await c.turns.modelTurn('work', 'go')).kind, 'capped');
  assert.equal(c.state.slept, 10_000);
});

test('spent budget: one line however long it lasts, waits of 120 s that chat does not end, upkeep in every poll, one line when a turn succeeds', async () => {
  let spent = true;
  const s = setup({ run: () => (spent ? stop('budget') : DONE), chat: async () => true });
  for (let i = 1; i <= 30; i++) { // an hour, past MODEL_DOWN_MAX_MS
    assert.equal((await s.turns.modelTurn('wake', 'go')).kind, 'model_down');
    assert.equal(s.state.slept, i * BUDGET_WAIT_MS);
  }
  assert.ok(s.state.slept > MODEL_DOWN_MAX_MS);
  assert.equal(s.state.upkeep, s.state.slept / POLL_MS);
  assert.deepEqual(s.said, [MODEL_SPENT_LINE]);
  spent = false;
  for (let i = 0; i < 2; i++) assert.equal((await s.turns.modelTurn('wake', 'go')).kind, 'done');
  assert.deepEqual(s.said, [MODEL_SPENT_LINE, MODEL_BACK_LINE]);
  spent = true;
  await s.turns.modelTurn('wake', 'go');
  assert.deepEqual(s.said.slice(2), [MODEL_SPENT_LINE], 'the next outage is said again');
});

test('no room in the plan: the chat line names the time, not the hour', async () => {
  const untilMs = Date.now() + 3 * 3600_000, plan = { ...stop('budget'), detail: 'subscription: 50 % of the 5 h window is used; no calls until 18:00', resumeAtMs: untilMs } as Outcome;
  const s = setup({ run: () => plan });
  for (let i = 0; i < 2; i++) assert.equal((await s.turns.modelTurn('wake', 'go')).kind, 'model_down');
  assert.deepEqual(s.said, [planSpentLine(untilMs)]);
});

test('a kill during the wait for a refusal, a budget or a model error ends the turn as killed, at the next poll', async () => {
  for (const reason of ['refusal', 'budget', 'model_error']) {
    const s = setup({ run: () => stop(reason) });
    s.state.killAt = 10_000;
    assert.equal((await s.turns.modelTurn('work', 'go')).kind, 'killed', reason);
    assert.equal(s.state.slept, 10_000, reason);
  }
});

test('a chat line that comes in during a fuel round ends it; one that waited before does not', async () => {
  for (const waited of [false, true]) {
    let chat = waited, sawAbort = false;
    const s = setup({ chat: async () => chat, upkeep: { step: async (o: any) => {
      chat = true;
      await new Promise<void>((r) => { const t = setTimeout(r, 1500); o.signal.addEventListener('abort', () => { sawAbort = true; clearTimeout(t); r(); }); });
      return undefined;
    } } as any });
    await s.turns.upkeep({ boundary: true });
    assert.equal(sawAbort, !waited);
  }
});
