// robot_build as a model calls it: loose rows, what is refused before the routine, that the ghosts are the robots' for the team, that a
// claim refuses it, and that the hands it gets over the real Player and the guard have every method the routine uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Player } from '../../../rig/src/player.ts';
import { Looks } from '../../../rig/src/looks.ts';
import { Board } from '../../src/board.ts';
import { Ownership } from '../../src/ownership.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { guardTools } from '../../src/board-tools.ts';
import { robotBuildTool, robotRows } from '../../src/robot-build-tool.ts';
import { ToolRegistry, validateInput } from '../../src/tools.ts';
import { madeAChange } from '../../src/team.ts';

const ROW = { name: 'laser-turret', x: 20, y: 10 }, input = { entities: [ROW], dry_run: false };
function spy(answer: object = { ok: true }) {
  const got: { h: any; o: any }[] = [];
  return { got, tool: robotBuildTool(undefined, (async (h: unknown, o: unknown) => { got.push({ h, o }); if (answer instanceof Error) throw answer; return answer; }) as never) };
}

test('rows as text, empty fields and an inserter by what it carries reach the routine; a bad row is named and calls nothing', async () => {
  const s = spy(), stale: string[] = [], hands = { looks: { changed: (k: string) => stale.push(k) } } as never;
  assert.equal(validateInput(s.tool.input_schema, { entities: JSON.stringify([ROW]), dry_run: false }), null);
  await s.tool.run(hands, { entities: JSON.stringify([{ ...ROW, recipe: null }]), dry_run: 'true' });
  assert.deepEqual([s.got[0]!.o.entities, s.got[0]!.o.dryRun], [[ROW], true]);
  assert.deepEqual(stale, ['at', 'around', 'map']);
  const carried = robotRows([{ name: 'inserter', x: 1.5, y: 1.5, carries: 'east' }]) as { rows: { direction?: string }[] };
  assert.equal(carried.rows[0]!.direction, 'west'); // it stands facing what it takes from
  for (const [e, why] of [[[], /is a list/], ['x', /is a list/], [[ROW, { name: 'pipe', x: 1 }], /row 2 is not like/], [[{ name: 'inserter', x: 1.5, y: 1.5 }], /^nothing was drawn/]] as const) {
    assert.match(String((await s.tool.run(hands, { entities: e, dry_run: false })).reason), why);
  }
  assert.equal(s.got.length, 1);
});

test('it counts as work done, a dry run does not', () => {
  const turn = (dry_run: boolean) => [
    { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'robot_build', input: { ...input, dry_run } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: '{"ok":true}' }] },
  ] as never;
  assert.deepEqual([madeAChange(turn(false)), madeAChange(turn(true))], [true, false]);
});

test('behind the board and the guard: a claim there refuses it; else the routine gets the real Player with every method it uses', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rbuild-'));
  try {
    const bridge = { raw: async (r: { op: string }) => (r.op === 'lua' ? { ok: true, result: '[]' } : { ok: true }), close() {} };
    const p = new Player(bridge as never, 't');
    const board = new Board(dir), hands = guardHands(Object.assign(p, { looks: new Looks(p) }) as never, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' } as never);
    const s = spy(), reg = new ToolRegistry();
    reg.add(s.tool);
    const guarded = guardTools(reg, board, 'a1').get('robot_build')!;
    const claim = await board.claimArea('b1', { x1: 20, y1: 10, x2: 24, y2: 14 }, 'mine') as { ok: boolean; claim: { id: string } };
    assert.equal(claim.ok, true);
    assert.deepEqual([(await guarded.run(hands as never, input)).refused, s.got.length], [true, 0]);
    await board.release('b1', claim.claim.id);
    const r = await guarded.run(hands as never, input);
    assert.equal(r.ok, true, String(r.reason));
    const h = s.got[0]!.h;
    for (const m of ['click', 'tap', 'type', 'view', 'toScreen', 'moveMouse', 'seq', 'openMap', 'closeMap', 'releaseAll']) assert.equal(typeof h[m], 'function', m);
    assert.deepEqual([typeof h.looks.map, h.name, typeof h.bridge.raw, typeof h.window.pxPerPt], ['function', 't', 'function', 'number']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the routine can ask the team board whether ground it was not called for is claimed', async () => {
  const s = spy(), asked: unknown[] = [];
  const claimOn = async (rects: unknown) => { asked.push(rects); return { reason: 'claimed' }; };
  await s.tool.run({ claimOn, looks: { changed: () => {} } } as never, input);
  assert.equal(await s.got[0]!.o.claimed([ROW]), true);
  assert.equal(asked.length, 1);
});
