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
import { acted, argsOf, speaksOf, withCall, workedLine, type Worked } from '../../src/order-work.ts';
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

const LINE = /Done on this order before \(UTC, ok\): platform_go \(Abriano, fulgora 600 s, nauvis\) 00:1\d\. First check: close it only if every part is done; a standing order stays open\./;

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
  assert.doesNotMatch(seen[0]!.prompt, /on this order before/, 'an order never worked on gets no line');
  const own = seen.find((x) => x.id === ship)!;
  assert.match(own.prompt, LINE);
  assert.ok(LINE.exec(own.prompt)![0].split(/\s+/).length <= 60);

  const after = s.board(); // the agents reloaded: only the stored files
  const again = await run(t, s, after, 2, async () => {});
  assert.match(again.find((x) => x.id === ship)!.prompt, LINE);
  assert.equal((await after.orders('otto')).length, 2, 'nothing was closed');

  await after.removePlan('human:lead', ship); // the lead confirms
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
  assert.doesNotMatch(b.workedNote(ship, 'otto')!, /Newer/);
  s.clock.t += 23 * 60_000;
  await s.call(b, { ...GO, stops: [{ planet: 'vulcanus', wait_seconds: 480 }, { planet: 'nauvis' }] });
  const newer = await s.post(b, 'NOW otto: change of plan: platform_go vulcanus first');
  const line = b.workedNote(ship, 'otto')!;
  assert.match(line, /Newer Abriano plan 00:39: vulcanus 480 s, nauvis\. Newer open order for that ship: /);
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

const AT = (min: number) => T0 + min * 60_000;
const flew: Worked = { at: AT(0), tool: 'platform_go', args: argsOf('platform_go', GO), platform: 'Abriano' };
const order = { id: 'p10', by: 'human:lead', text: SHIP, at: AT(0) };
const other = (n: number, tool: string, args: string): Worked => ({ at: AT(n), tool, args });
const lineOf = (calls: Worked[], o = order, open: typeof order[] = [], ships = {}) => workedLine({ ...o, worked: { otto: calls } }, 'otto', open, ships)!;

test('the flight is never pushed out, and a newer plan is judged by its time', () => {
  let list = [flew];
  for (const [n, tool] of ['craft', 'insert_into', 'take_from', 'set_recipe'].entries()) list = withCall(list, other(20 + n, tool, 'iron-plate'));
  assert.equal(list.length, 3);
  assert.equal(list[0], flew);
  assert.match(lineOf(list, order, [], { Abriano: { at: AT(10), plan: 'vulcanus, nauvis' } }), /Newer Abriano plan 00:26: vulcanus, nauvis\./);
  const held = { ...flew, at: AT(30), args: argsOf('platform_go', { ...GO, hold: true }) };
  list = withCall(list, held);
  for (const n of [31, 32, 33]) list = withCall(list, other(n, 'craft', `gear ${n}`));
  assert.ok(list.includes(flew) && list.includes(held), 'a later hold does not push out the departure');
});

test('a call that held or did not start says so; a dry run is not an act', () => {
  assert.match(argsOf('platform_go', { ...GO, hold: true }), /nauvis, hold: not sent off$/);
  assert.match(argsOf('platform_go', { ...GO, start: false }), /nauvis, not started$/);
  assert.match(argsOf('platform_go', { ...GO, start: 'false', stops: Array(6).fill(GO.stops[0]) }), /not started$/);
  assert.doesNotMatch(argsOf('platform_go', GO), /not /);
  assert.ok(!acted('platform_go', { ...GO, dry_run: true }, {}));
  assert.deepEqual([{ start: true }, { start: 'true' }, { start: false }, { start: true, dry_run: true }].map((i) => acted('platform_go', { stops: [], ...i }, {})), [true, true, false, false]);
});

test('only an order of the lead is advised to be closed, and only when every part is done', () => {
  assert.match(lineOf([flew]), /close it only if every part is done; a standing order stays open\.$/);
  const players = lineOf([flew], { ...order, by: 'human:someplayer' });
  assert.match(players, /platform_go .*First check what is done and do only what is missing\.$/);
  assert.doesNotMatch(players, /close/);
});

test('a newer order is said only when it names the platform or platform_go', () => {
  const next = (text: string) => lineOf([flew], order, [{ ...order, id: 'p11', at: AT(5), text }]);
  assert.doesNotMatch(next('NOW otto: ship the plates to the mall'), /p11/);
  assert.match(next('NOW otto: load Abriano with iron'), /p11/);
  assert.match(next('NOW otto: platform_go vulcanus'), /p11/);
});

test('driving, the map and reading a window are no acts', () => {
  for (const tool of ['drive_to', 'walk_to', 'open_map', 'close_map', 'open_entity', 'read_opened', 'glance', 'look_at', 'gap_report']) assert.ok(!acted(tool, {}, {}), tool);
});

test('three long calls with a newer plan and order stay about 60 words', () => {
  const calls = [flew, other(1, 'insert_into', 'assembling-machine-2, electronic-circuit, -113.5,111.5'), other(2, 'take_from', 'steel-chest, iron-gear-wheel, -125.5,128.5')];
  const line = lineOf(calls, order, [{ ...order, id: 'p11', at: AT(5), text: 'platform_go vulcanus' }], { Abriano: { at: AT(23), plan: 'vulcanus 480 s, nauvis' } });
  assert.match(line, /platform_go.*insert_into.*take_from.*00:39.*p11/);
  assert.ok(line.split(/\s+/).length <= 62, `${line.split(/\s+/).length}: ${line}`);
});
