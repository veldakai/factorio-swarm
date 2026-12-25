// laser_strike as a model calls it: what reaches the routine, that the ghosts are the robots' for the team, that it counts as work, that chat
// does not cut it, and that the hands it gets over the real Player and the guard have every method the routine uses.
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
import { laserStrikeTool } from '../../src/laser-strike-tool.ts';
import { defaultTools, ToolRegistry, validateInput } from '../../src/tools.ts';
import { UNCUT } from '../../src/losses-line.ts';
import { madeAChange } from '../../src/team.ts';

const input = { action: 'strike', x: 20, y: 10, dry_run: false };
function spy(answer: object = { ok: true }) {
  const got: { h: any; o: any }[] = [];
  return { got, tool: laserStrikeTool(undefined, (async (h: unknown, o: unknown) => { got.push({ h, o }); return answer; }) as never) };
}

test('the place and the action reach the routine; a wrong action or place calls nothing; what it built is not in the answer', async () => {
  const s = spy({ ok: true, line: 'x', built: [] }), stale: string[] = [], hands = { looks: { changed: (k: string) => stale.push(k) } } as never;
  assert.equal(validateInput(s.tool.input_schema, input), null);
  assert.deepEqual(await s.tool.run(hands, { ...input, dry_run: 'true' }), { ok: true, line: 'x' });
  assert.deepEqual([s.got[0]!.o.action, s.got[0]!.o.x, s.got[0]!.o.y, s.got[0]!.o.dryRun], ['strike', 20, 10, true]);
  assert.deepEqual(stale, ['at', 'around', 'map', 'threats']);
  assert.match(String((await s.tool.run(hands, { ...input, action: 'go' })).reason), /strike, take_back, clear_ghosts/);
  assert.match(String((await s.tool.run(hands, { ...input, x: 'there' })).reason), /look_threats/);
  assert.equal(s.got.length, 1);
});

test('it counts as work done, a dry run does not; chat and a broken line do not cut it, a death does', async () => {
  const turn = (dry_run: boolean) => [
    { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'laser_strike', input: { ...input, dry_run } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: '{"ok":true}' }] },
  ] as never;
  assert.deepEqual([madeAChange(turn(false)), madeAChange(turn(true))], [true, false]);
  const real = defaultTools({ interrupted: async () => true }).get('laser_strike')!;
  assert.notEqual(await real.watch!({ self: async () => ({ health: 100 }) } as never)(), 'chat');
  assert.ok(UNCUT.has('laser_strike'));
});

test('behind the board and the guard the routine gets the real Player with every method it uses', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strike-'));
  try {
    const bridge = { raw: async (r: { op: string }) => (r.op === 'lua' ? { ok: true, result: '[]' } : { ok: true }), close() {} };
    const p = new Player(bridge as never, 't'), board = new Board(dir);
    const hands = guardHands(Object.assign(p, { looks: new Looks(p) }) as never, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' } as never);
    const s = spy(), reg = new ToolRegistry();
    reg.add(s.tool);
    const r = await guardTools(reg, board, 'a1').get('laser_strike')!.run(hands as never, input);
    assert.equal(r.ok, true, String(r.reason));
    const h = s.got[0]!.h;
    for (const m of ['click', 'tap', 'type', 'view', 'toScreen', 'moveMouse', 'seq', 'openMap', 'closeMap', 'releaseAll']) assert.equal(typeof h[m], 'function', m);
    assert.deepEqual([typeof h.looks.map, h.name, typeof h.bridge.raw, typeof h.window.pxPerPt], ['function', 't', 'function', 'number']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
