// kill_demolisher as a model calls it: what reaches the routine, that it holds off the alarm, and that its turrets are told to the board.
import test from 'node:test';
import assert from 'node:assert/strict';
import { didWork } from '../../src/tool-work.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { demolisherTool } from '../../src/demolisher-tool.ts';
import { noBoardHands } from '../../src/hands-guard.ts';
import { callTool } from '../../src/loop.ts';
import { ToolRegistry, validateInput } from '../../src/tools.ts';
import { endWanted } from '../../../rig/src/cancel.ts';
import { KILL_SECONDS } from '../../../rig/src/routines/kill-demolisher.ts';

const hands = (stale: string[] = []) => ({ looks: { changed: (k: string) => stale.push(k), memory: { invalidate() {} } } });

test('the arguments reach the routine; anything but dry_run false only looks; the looks go stale after a real call', async () => {
  const got: any[] = [], stale: string[] = [], t = demolisherTool(async () => false, (async (_h: unknown, o: unknown) => { got.push(o); return { ok: true, seconds: 1 }; }) as never);
  assert.equal(validateInput(t.input_schema, { x: 1, y: 2, dry_run: true }), null);
  await t.run(noBoardHands(hands(stale) as never), { x: 10, y: -20, dry_run: true });
  await t.run(noBoardHands(hands(stale) as never), { x: 10, y: -20 });
  assert.deepEqual(stale, []);
  await t.run(noBoardHands(hands(stale) as never), { x: 10, y: -20, dry_run: false });
  assert.deepEqual(got.map((g) => [g.at, g.dryRun, typeof g.chat]), [[{ x: 10, y: -20 }, true, 'function'], [{ x: 10, y: -20 }, true, 'function'], [{ x: 10, y: -20 }, false, 'function']]);
  assert.deepEqual(stale, ['inventory', 'around', 'at', 'map']);
  assert.match(String((await t.run(noBoardHands(hands() as never), { x: 'there', y: 0, dry_run: false })).reason), /numbers/);
});

test('the call has the time of the routine and an attack does not end it', () => {
  const t = demolisherTool();
  assert.equal(t.ownAlarm, true);
  assert.ok(t.deadlineSeconds!({ dry_run: false }) > KILL_SECONDS && t.deadlineSeconds!({ dry_run: true }) <= 60);
});

test('the turrets it puts down are written on the board as they go, and those it takes up again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demolisher-tool-'));
  try {
    const board = new Board(dir), told: string[] = [];
    board.assaultTurret = async (_a, at) => { told.push(`put ${at.x}`); };
    board.assaultPickedUp = async (_a, at) => { told.push(`took ${at.x}`); };
    board.assaultOver = async (_a, spots) => { told.push(`over ${spots.length}`); };
    const reg = new ToolRegistry();
    reg.add(demolisherTool(undefined, (async (_h: unknown, o: any) => { await o.put({ x: 1, y: 0 }); await o.put({ x: 3, y: 0 }); await o.took({ x: 1, y: 0 }); throw new Error('broke off'); }) as never));
    await assert.rejects(async () => withBoard(reg, board, 'kit').tools.get('kill_demolisher')!.run(noBoardHands(hands() as never), { x: 0, y: 0, dry_run: false }), /broke off/);
    assert.deepEqual(told, ['put 1', 'put 3', 'took 1', 'over 2']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a new order does not cut it: it is asked to end at its safe point, and the input still passes', async () => {
  let cut: boolean | undefined;
  const t = demolisherTool(undefined, (async (_h: unknown, o: any) => {
    for (let i = 0; i < 100 && !endWanted() && !o.signal.aborted; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 700)); // the walk back, longer than the loop asks for a stop
    cut = o.signal.aborted;
    return { ok: false, reason: 'stopped', interrupted: 'takeover', seconds: 1 };
  }) as never);
  const c = await callTool({ ...t, watch: undefined }, noBoardHands(hands() as never), { x: 0, y: 0, dry_run: false }, { limitMs: 20_000, ordered: async () => 'a new order' });
  assert.equal(cut, false);
  assert.equal(c.why, undefined);
  assert.equal(c.result.interrupted, 'takeover');
});

test('a call that ended before the kill with turrets standing did work on its order, a dry run did not', () => {
  const turn = (input: object, out: object) => [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'kill_demolisher', input }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: JSON.stringify(out) }] }] as never;
  const built = { ok: false, reason: 'it has not come yet', turrets_placed: 98 };
  assert.equal(didWork(turn({ x: 0, y: 0, dry_run: false }, built)), true);
  assert.equal(didWork(turn({ x: 0, y: 0 }, { ok: true, dry_run: true })), false);
  assert.equal(didWork(turn({ x: 0, y: 0, dry_run: false }, { ok: false, reason: 'not started' })), false);
});
