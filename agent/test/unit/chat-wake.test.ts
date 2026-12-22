// Unit: a chat line wakes the driver in every wait path that has a model turn: stand-by, the team wait, the model-down wait; the stuck wait (stuck_chat) and the idle helper (team_wake, shared by the team wait) are covered in stay-stuck.test.ts and team.test.ts. The death wait has no model turn (a dead player cannot act).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Budget } from '../../src/budget.ts';
import { BUDGET_WAIT_MS, REFUSAL_WAIT_MS, runCharter } from '../../src/driver.ts';
import { Ears } from '../../src/ears.ts';
import type { Charter } from '../../src/goals.ts';
import { runTask } from '../../src/loop.ts';
import { calls, say, ScriptedModel, type ScriptStep } from '../../src/model.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wake-'));
const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const charter: Charter = { name: 'wake', version: 1, text: 'Wake.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [
  { id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] },
  { id: 'stone-part', title: 'Stone part', kind: 'milestone', children: [{ id: 'stone', title: 'Carry 3 stone', kind: 'task', check: inv('stone', 3) }] },
] }] };
const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any;

test('stand-by: every goal holds; a chat line makes the model turn at once, with no timer', async () => {
  const dir = tmp(), memory = new Memory(), spans: string[] = [];
  const c: Charter = { name: 'w', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 2) }] };
  memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: 100, wall: 0 });
  let sleeps = 0, chat = false; const prompts: string[] = []; const ctl = new AbortController();
  await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: (s: any) => { spans.push(s.name); } }), clock: { tick: async () => 100 }, signal: ctl.signal,
    stay: { chatWaiting: async () => chat, helpEveryMs: 1e12, waitMs: 0, say: async () => {} },
    sleep: async () => { sleeps++; if (sleeps === 3) chat = true; },
    runOne: async (goal) => { prompts.push(goal); chat = false; ctl.abort(new Error('over')); return OK; },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(sleeps, 3, 'it waited until the chat line came, not for the stand-by timer');
  assert.ok(spans.includes('stand_by'));
  assert.match(prompts[0]!, /answer it first[\s\S]*Every goal of the charter holds/);
});

test('model-down wait: with a chat line waiting the retry comes at once instead of after the whole backoff', async () => {
  const waits: number[] = [];
  for (const chat of [false, true]) {
    const dir = tmp(), memory = new Memory(), c: Charter = { name: 'w', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 99) }] };
    let calls = 0, slept = 0; const ctl = new AbortController();
    await runCharter({
      agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 1 }, signal: ctl.signal,
      stay: { chatWaiting: async () => chat, helpEveryMs: 1e12, waitMs: 0, say: async () => {} },
      sleep: async () => { slept += 5000; },
      runOne: async () => { if (++calls === 3) ctl.abort(new Error('over')); return { kind: 'stopped', reason: 'model_down', detail: 'overloaded: x', steps: 0, costUsd: 0, messages: [] } as any; },
    });
    waits.push(slept);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(waits[1]! < waits[0]!, `a chat line shortens the model-down wait: ${waits.join(' vs ')} ms`);
});

test('final sequence: a chat line arriving during the coded refuel supply aborts it at once, once; a line already waiting at the start does not', async () => {
  const finalCharter: Charter = { name: 'fin', version: 1, text: 'Fuel.', profile: {}, goals: [
    { id: 'fuelled', title: 'A drill holds fuel', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: 'burner-mining-drill', count: 1 } },
    { id: 'rate', title: 'Plates later', kind: 'task', later: 'not yet', check: { kind: 'rate', item: 'iron-plate', perMinute: 5, windowMinutes: 10 } },
  ] };
  const result: { atStart: boolean; ms: number; aborted: boolean }[] = [];
  for (const atStart of [false, true]) {
    const memory = new Memory();
    memory.remember('at', 'd0', { name: 'burner-mining-drill', type: 'mining-drill', position: { x: 12, y: 3 }, fuel: [{ name: 'coal', count: 5 }], status: 'working' }, { tick: 0, wall: 0 });
    let n = 0, tick = 0, chat = atStart, supplyStart = 0, ms = -1, aborted = false; const ctl = new AbortController();
    await runCharter({
      agent: 'a1', charter: finalCharter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick = n++ === 0 ? 0 : 8000 + n) }, signal: ctl.signal,
      stay: { chatWaiting: async () => chat, helpEveryMs: 1e12, waitMs: 0, say: async () => {} },
      sleep: async () => {},
      upkeep: { step: async () => undefined, supply: async (s: { signal?: AbortSignal }) => {
        supplyStart = Date.now(); setTimeout(() => { chat = true; }, 100); // the line arrives 100 ms into the round
        await new Promise<void>((r) => { let over = false; const t = setTimeout(() => { over = true; r(); }, 3000); s.signal?.addEventListener('abort', () => { if (over) return; clearTimeout(t); aborted = true; r(); }); });
        ms = Date.now() - supplyStart; ctl.abort(new Error('over'));
        return { ok: true } as never;
      } } as never,
      lookProduction: async () => {},
      runOne: async () => OK,
    }).catch(() => {});
    result.push({ atStart, ms, aborted });
  }
  assert.equal(result[0]!.aborted, true, 'the line that came during the round stopped it');
  assert.ok(result[0]!.ms < 2800, 'at its next poll (2 s), not after the whole round: ' + result[0]!.ms + ' ms');
  assert.equal(result[1]!.aborted, false, 'a line already waiting at the start is the next model turn, not a reason to skip the round');
});

/** The driver with the real task loop, ears and budget; one chat line arrives during the wait after the first stopped turn. The run ends with the answer. */
async function lineInWait(o: { spentUsd: number; model: ScriptStep[]; lineAtMs: number }) {
  const dir = tmp(), memory = new Memory(), spans: string[] = [], ctl = new AbortController(), f = fakeHands(), tracer = createTracer({ sink: (s) => { spans.push(s.name); } });
  const c: Charter = { name: 'w', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 99) }] };
  let ms = 0, answeredAt = -1;
  const budget = new Budget({ capUsdPerHour: 1, now: () => ms }), model = new ScriptedModel(o.model);
  budget.spend(o.spentUsd);
  const heard = async (since: number) => (ms >= o.lineAtMs && since < 50 ? [{ tick: 50, kind: 'chat' as const, from: 'hana', text: 'a1, still there?', pings: [] }] : []);
  const provider = { id: 'claude-haiku-5-5', complete: async () => ({ text: JSON.stringify({ kind: 'question', addressed_to: 'me', confidence: 0.9 }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' }) };
  const typed: string[] = [], ears = new Ears({ heard, say: async (t) => { typed.push(t); }, book: new Rulebook(), me: 'a1', owners: ['hana'], ask: { provider, budget, tracer } as any, minGapMs: 0, nowMs: () => ms });
  const out = await runCharter({
    agent: 'a1', charter: c, memory, events: [], tracer, clock: { tick: async () => 100 + ms * 0.06 }, signal: ctl.signal,
    stay: { chatWaiting: () => ears.waiting(), helpEveryMs: 1e12, waitMs: 0, say: async () => {} },
    sleep: async () => { ms += 5000; if (ms > 3 * 3_600_000) ctl.abort(new Error('never answered')); },
    runOne: async (goal, t) => {
      const r = await runTask({ agent: 'a1', goal, system: 'S', model, tools: defaultTools(), hands: f.hands, budget, tracer: t, maxSteps: 3, timeoutMs: 5000,
        beforeStep: () => ears.poll(), afterModel: (ok, tools) => (ok ? ears.handled(!!tools?.includes('chat')) : ears.failed()) });
      if (f.calls.some(([name]) => name === 'chat')) { answeredAt = ms; ctl.abort(new Error('answered')); }
      return r;
    },
  });
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, answeredAt, spans, typed, prompts: model.requests.map((r) => JSON.stringify(r.messages)) };
}
const ANSWER = calls([['chat', { text: 'yes, here', places: [] }], ['finish_task', { status: 'done', reason: 'answered' }]]);

test('a chat line that arrives during the wait after a refusal is answered at once', async () => {
  const r = await lineInWait({ spentUsd: 0, model: [say('', { stopReason: 'refusal' }), ANSWER], lineAtMs: 10_000 });
  assert.equal(r.out.stopReason, 'interrupted');
  assert.ok(r.answeredAt >= 10_000 && r.answeredAt < REFUSAL_WAIT_MS, `answered at ${r.answeredAt} ms`);
  assert.match(r.prompts[1]!, /still there/);
});

test('a chat line that arrives while the budget is spent is answered in the first turn after it is back, and never dropped', async () => {
  const r = await lineInWait({ spentUsd: 1, model: [ANSWER], lineAtMs: 10_000 });
  assert.equal(r.out.stopReason, 'interrupted');
  assert.ok(r.answeredAt >= 3_600_000 && r.answeredAt <= 3_600_000 + BUDGET_WAIT_MS, `answered at ${r.answeredAt} ms`);
  assert.equal(r.prompts.length, 1, 'no model call before the budget is back');
  assert.match(r.prompts[0]!, /still there/);
  assert.ok(!r.spans.includes('chat_dropped'));
  assert.deepEqual(r.typed, []);
});
