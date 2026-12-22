// Unit: the open duties of earlier stages are in the prompt of the two turns a chat line starts: the wake turn of an agent without a unit, and the chat turn while blocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const inv = (n: string, c: number) => ({ kind: 'state', is: 'inventory_at_least', item: n, count: c }) as const;
const part = (n: string) => ({ id: `${n}-part`, title: `${n} part`, kind: 'milestone' as const, children: [{ id: n, title: `Carry 2 ${n}`, kind: 'task' as const, check: inv(n, 2) }] });
const DUTIES = /Open duties from earlier stages[\s\S]*- Carry 5 coal: counts as done .*Last failure: "no coal here"/;
/** Runs until the first prompt that matches, with a chat line waiting once `sleeps` polls are over. */
async function promptOf(match: RegExp, charter: Charter, memory: Memory, extra: Partial<DriverOptions> = {}): Promise<string | undefined> {
  memory.remember('duty', 'coal', { goal: { id: 'coal', title: 'Carry 5 coal', kind: 'task', check: inv('coal', 5) }, stage: 'earlier', why: 'no coal here' }, { tick: 0, wall: 0 });
  const ctl = new AbortController();
  let found: string | undefined, sleeps = 0;
  await runCharter({ agent: 'a1', charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 100 }, signal: ctl.signal,
    stay: { chatWaiting: async () => sleeps >= 2, helpEveryMs: 1e12 },
    sleep: async () => { if (++sleeps > 30) ctl.abort(); await new Promise((r) => setImmediate(r)); },
    runOne: async (goal) => {
      if (match.test(goal)) { found = goal; ctl.abort(); }
      memory.remember('inventory', 'me', [{ name: 'wood', count: 2 }], { tick: 100, wall: 0 });
      return { kind: 'done', text: 'ok', problem: false, steps: 1, costUsd: 0, messages: [] };
    }, ...extra });
  return found;
}

test('the wake turn of an agent without a unit lists the open duties', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duties-')), board = new Board(dir), memory = new Memory();
  const charter: Charter = { name: 'two', version: 1, text: 'Two parts.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [part('wood'), part('stone')] }] };
  await board.ensureTask('wood-part: wood part', 'team');
  await board.claimTask((await board.ensureTask('stone-part: stone part', 'team')).id, 'a2');
  assert.match(await promptOf(/said something in chat[\s\S]*You have no part of your own/, charter, memory, { team: new Team({ board, agent: 'a1', charter, memory }) }) ?? 'no wake turn', DUTIES);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the chat turn while blocked lists the open duties', async () => {
  const charter: Charter = { name: 'one', version: 1, text: 'One part.', profile: {}, goals: [part('stone')] };
  assert.match(await promptOf(/^You are stuck on part of the charter/, charter, new Memory()) ?? 'no chat turn', DUTIES);
});
