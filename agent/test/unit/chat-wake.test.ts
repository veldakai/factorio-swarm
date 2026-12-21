// Unit: a chat line wakes the driver in every wait path that has a model turn: stand-by, the team wait, the model-down wait; the stuck wait (stuck_chat) and the idle helper (team_wake, shared by the team wait) are covered in stay-stuck.test.ts and team.test.ts. The death wait has no model turn (a dead player cannot act).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { createTracer } from '../../src/trace.ts';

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
  assert.match(prompts[0]!, /Every goal of the charter holds.*answer anything the owner said in chat/);
});

test('model-down wait: with a chat line waiting the retry comes after 30 s of waiting instead of the whole backoff', async () => {
  const waits: number[] = [];
  for (const chat of [false, true]) {
    const dir = tmp(), memory = new Memory(), c: Charter = { name: 'w', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: inv('wood', 99) }] };
    let calls = 0, slept = 0; const ctl = new AbortController();
    await runCharter({
      agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 1 }, signal: ctl.signal,
      stay: { chatWaiting: async () => chat, helpEveryMs: 1e12, waitMs: 0, say: async () => {} },
      sleep: async () => { slept += 5000; },
      runOne: async () => { if (++calls === 3) ctl.abort(new Error('over')); return { kind: 'stopped', reason: 'model_error', detail: 'overloaded: x', steps: 0, costUsd: 0, messages: [] } as any; },
    });
    waits.push(slept);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(waits[1]! < waits[0]!, `a chat line shortens the model-down wait: ${waits.join(' vs ')} ms`);
});
