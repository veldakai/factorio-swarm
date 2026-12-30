// Unit: an agent away from Nauvis whose stand-by turns do no work is woken every 30 minutes instead of every 5, and at once for what concerns it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { AWAY_IDLE_MS, runCharter, STAND_BY_MS } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const charter: Charter = { name: 'away', version: 1, text: 'Away.', profile: {}, goals: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] };
const LOOKED = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'look_around', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }];
const CHANGED = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'insert_into', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }];

/** A stay run on Vulcanus on a clock of its own. turns: the minute each model turn began, and its prompt. */
async function away(t: { mock: { method: any } }, o: { minutes: number; did?: (turn: number) => boolean; at?: { minute: number; act: (w: { orders: string[]; board: Board }) => unknown } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'away-')), board = new Board(dir), ac = new AbortController();
  const T0 = 1_000_000_000, w = { ms: T0, orders: [] as string[], board }, min = () => (w.ms - T0) / 60_000;
  t.mock.method(Date, 'now', () => w.ms);
  const turns: { min: number; prompt: string }[] = [], memory = new Memory();
  let acted = false;
  try {
    await runCharter({
      agent: 'juno', charter, memory, events: [], tracer: createTracer({ sink: () => {} }), signal: ac.signal, clock: { tick: async () => Math.floor(w.ms * 0.06) },
      team: new Team({ board, agent: 'juno', charter, memory }), stay: {}, away: () => ({ surface: 'vulcanus', aboard: false, text: 'You are on Vulcanus.' }) as any, orders: async () => [...w.orders],
      sleep: async (ms: number) => {
        w.ms += ms;
        if (o.at && !acted && min() >= o.at.minute) { acted = true; await o.at.act(w); }
        if (min() >= o.minutes) ac.abort(new Error('over'));
      },
      runOne: async (prompt: string) => {
        turns.push({ min: min(), prompt });
        if (turns.length > 50) ac.abort(new Error('too many'));
        return { kind: 'done', steps: 2, costUsd: 0, text: 'x', messages: o.did?.(turns.length) ? CHANGED : LOOKED } as any;
      },
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return turns;
}
const gaps = (ts: { min: number }[]) => ts.slice(1).map((x, i) => Math.round(x.min - ts[i]!.min));
const SHORT = STAND_BY_MS / 60_000, LONG = AWAY_IDLE_MS / 60_000;

test('after two stand-by turns without work the next comes after 30 minutes, and so on', async (t) => {
  const turns = await away(t, { minutes: 75 }); // the first is the arrival turn, then two by the timer
  assert.deepEqual(gaps(turns), [SHORT, SHORT, LONG, LONG]);
});

test('a turn with a real action keeps the 5 minutes, and ends a row of turns without', async (t) => {
  assert.deepEqual(gaps(await away(t, { minutes: 22, did: () => true })), [SHORT, SHORT, SHORT, SHORT]);
  assert.deepEqual(gaps(await away(t, { minutes: 22, did: (n) => n === 3 })), [SHORT, SHORT, SHORT, SHORT]);
});

test('a new order during the long wait gets its turn at once', async (t) => {
  const turns = await away(t, { minutes: 25, at: { minute: 17, act: (w) => { w.orders.push('p1: NOW juno: mine tungsten'); } } });
  const first = turns.find((x) => /mine tungsten/.test(x.prompt))!;
  assert.ok(first && first.min >= 17 && first.min < 18, String(first?.min));
});

test('a board message to the agent by name ends the long wait at once; one to all does not', async (t) => {
  const run = (to: string) => away(t, { minutes: 25, at: { minute: 17, act: (w) => w.board.message('lead', to, 'come and see', 1) } });
  const mine = await run('juno'), woken = mine[3]!;
  assert.ok(woken.min >= 17 && woken.min < 18, String(woken.min));
  assert.match(woken.prompt, /A message to you is on the board/);
  assert.equal((await run('all')).length, 3);
});
