// An order carried out inside another order's task and never reported comes again: its task says what was done, also after a reload of
// the agents. Nothing closes it.
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { speaksOf } from '../../src/order-work.ts';
import { ToolRegistry, finishTask, type Tool } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const SHIP = 'NOW otto: the ship is loaded. Send it now: platform_go fulgora wait 600, nauvis, hold false, go_anyway true. One call, then on with your foundry.';
const OTHER = 'NOW otto: raise the rail output';
const GO = { platform: 'Abriano', stops: [{ planet: 'fulgora', wait_seconds: 600 }, { planet: 'nauvis' }], start: true, dry_run: false };
const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
const T0 = Date.parse('2026-12-27T00:16:00Z');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worked-')), clock = { t: T0 };
  const board = () => new Board(dir, { now: () => clock.t });
  const go: Tool = { name: 'platform_go', description: 'x', effect: 'global', input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => ({ ok: true }) };
  const call = (b: Board, input: Record<string, unknown>) => { const reg = new ToolRegistry(); reg.add(go, finishTask); return withBoard(reg, b, 'otto').tools.get('platform_go')!.run(fakeHands().hands, input); };
  const post = async (b: Board, text: string) => ((await b.addPlan('human:lead', text)) as { plan: { id: string } }).plan.id;
  return { clock, board, call, post, rm: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A stay run of otto on the board: every task takes a minute and claims goes_on; act is what it does meanwhile. Returns the order tasks. */
async function run(t: { mock: { method: any } }, s: ReturnType<typeof setup>, b: Board, tasks: number, act: (id: string, n: number) => Promise<void>) {
  t.mock.method(Date, 'now', () => s.clock.t);
  const ac = new AbortController(), seen: { id: string; prompt: string }[] = [], until = s.clock.t + 3_600_000;
  await runCharter({
    agent: 'otto', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => Math.floor(s.clock.t * 0.06) }, signal: ac.signal, stay: {},
    sleep: async (ms: number) => { s.clock.t += ms; if (s.clock.t > until) ac.abort(new Error('over')); },
    orders: async () => (await b.orders('otto')).map((p) => `${p.id}: ${p.text}`), orderWorked: (id: string) => b.workedNote(id, 'otto'), orderEnded: async () => {},
    runOne: async (prompt: string) => {
      const id = /Your task now is this order[^\n]*?"(p\d+):/.exec(prompt)?.[1];
      s.clock.t += 60_000;
      if (id) { seen.push({ id, prompt }); await act(id, seen.length); }
      if (seen.length >= tasks || s.clock.t > until) ac.abort(new Error('enough'));
      return { kind: 'done', steps: 1, costUsd: 0, text: '', claim: { status: 'goes_on', reason: 'more to do' }, messages: [] } as any;
    },
  } as unknown as DriverOptions);
  return seen;
}

const LINE = /You worked on this order before; answered ok: platform_go \(Abriano, fulgora 600 s, nauvis\) at 00:1\d UTC\. First check whether it is already fulfilled; if so, close it instead of repeating it\./;

test('an order carried out in another order\'s task says so when its own task comes, also after a reload', async (t) => {
  const s = setup(), b = s.board();
  const other = await s.post(b, OTHER);
  let ship = '';
  const seen = await run(t, s, b, 3, async (_id, n) => {
    if (n !== 1) return;
    ship = await s.post(b, SHIP);
    await s.call(b, GO);
  });
  assert.equal(seen[0]!.id, other);
  assert.doesNotMatch(seen[0]!.prompt, /worked on this order/, 'an order never worked on gets no line');
  const own = seen.find((x) => x.id === ship)!;
  assert.match(own.prompt, LINE);
  assert.ok(LINE.exec(own.prompt)![0].split(/\s+/).length <= 60);

  const after = s.board(); // the agents reloaded: only the stored files
  const again = await run(t, s, after, 2, async () => {});
  assert.match(again.find((x) => x.id === ship)!.prompt, LINE);
  assert.equal((await after.orders('otto')).length, 2, 'nothing was closed');

  await after.report(ship, 'otto', 'done', 'it left');
  assert.ok((await run(t, s, s.board(), 2, async () => {})).every((x) => x.id !== ship), 'a closed order does not return');
  s.rm();
});

test('a newer plan and a newer order for the ship are said; dry runs, looks and other plans record nothing', async () => {
  const s = setup(), b = s.board(), ship = await s.post(b, SHIP);
  await s.call(b, { ...GO, dry_run: true });
  await s.call(b, { platform: 'Abriano', stops: [], dry_run: false });
  await s.call(b, { platform: 'Abriano', stops: [{ planet: 'nauvis' }], hold: true });
  assert.equal(b.workedNote(ship, 'otto'), undefined);
  await s.call(b, GO);
  assert.doesNotMatch(b.workedNote(ship, 'otto')!, /newer/);
  s.clock.t += 23 * 60_000;
  await s.call(b, { ...GO, stops: [{ planet: 'vulcanus', wait_seconds: 480 }, { planet: 'nauvis' }] });
  const newer = await s.post(b, 'NOW otto: change of plan: fly the ship to vulcanus first');
  const line = b.workedNote(ship, 'otto')!;
  assert.match(line, /Since then Abriano got a newer plan \(00:39 UTC: vulcanus 480 s, nauvis\)\. A newer open order for that ship: /);
  assert.ok(line.includes(newer));
  assert.ok(line.split(/\s+/).length <= 60, line);
  assert.equal(b.workedNote(ship, 'mira'), undefined);
  s.rm();
});

test('a placement belongs to the order that names its place, not to one that only names the tool', () => {
  const text = 'place an underground-belt at -113.5,111.5 with robot_build';
  assert.ok(speaksOf(text, 'build_plan', { entities: [{ name: 'underground-belt', x: -113.5, y: 111.5 }] }));
  assert.ok(!speaksOf(text, 'robot_build', { entities: [{ name: 'chemical-plant', x: -125.5, y: 128.5 }] }));
});
