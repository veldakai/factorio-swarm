// mall_cell as a model calls it: what reaches the routine, what is refused before it, where the board looks for claims, and that the
// hands it gets over the real Player and the guard have every method the routine uses.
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
import { mallTool } from '../../src/mall-tool.ts';
import { defaultTools, ToolRegistry, validateInput } from '../../src/tools.ts';
import { madeAChange } from '../../src/team.ts';

const input = { item: 'laser-turret', x: 20, y: 10, target: 0, dry_run: false };
function spy(answer: object = { ok: true }) {
  const got: { h: any; o: unknown }[] = [], stale: string[] = [];
  const tool = mallTool((async (h: unknown, o: unknown) => { got.push({ h, o }); if (answer instanceof Error) throw answer; return answer; }) as never);
  return { got, stale, tool, hands: { looks: { changed: (k: string) => stale.push(k) } } as never };
}

test('the arguments reach the routine, loose ones too, and the remembered looks go stale, also when it throws', async () => {
  const s = spy();
  assert.equal(validateInput(s.tool.input_schema, { ...input, target: '20' }), null);
  await s.tool.run(s.hands, input);
  await s.tool.run(s.hands, { ...input, target: '20', dry_run: true });
  await s.tool.run(s.hands, { ...input, target: '' });
  const o = { item: 'laser-turret', at: { x: 20, y: 10 }, target: 0, dryRun: false };
  const plain = () => s.got.map((g) => JSON.parse(JSON.stringify(g.o))); // without the functions
  assert.deepEqual(plain(), [o, { ...o, target: 20, dryRun: true }, o]);
  s.got.length = 0;
  for (const i of [{ x: 0, y: 0, cells: 3 }, { x: undefined, y: undefined, cells: '3' }, { cells: 0 }]) await s.tool.run(s.hands, { ...input, ...i });
  const { at, ...nowhere } = o;
  assert.deepEqual(plain(), [{ ...nowhere, cells: 3 }, { ...nowhere, cells: 3 }, o], 'no place named; cells 0 is none asked for');
  assert.deepEqual([...new Set(s.stale)], ['inventory', 'at', 'around', 'map']);
  const t = spy(new Error('gone'));
  await assert.rejects(t.tool.run(t.hands, input));
  assert.equal(t.stale.length, 4);
});

test('a wrong target, place or item calls nothing', async () => {
  const s = spy();
  for (const [i, why] of [[{ target: -1 }, /whole number/], [{ target: 2.5 }, /whole number/], [{ target: 'many' }, /whole number/], [{ x: NaN }, /middle of the machine/], [{ item: ' ' }, /name the item/], [{ cells: 11 }, /at most 10/], [{ cells: -1 }, /"cells"/], [{ cells: 1.5 }, /"cells"/]] as const) {
    assert.match(String((await s.tool.run(s.hands, { ...input, ...i })).reason), why);
  }
  assert.equal(s.got.length, 0);
});

test('it counts as work done, a dry run does not', () => {
  const turn = (dry_run: boolean) => [
    { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'mall_cell', input: { ...input, dry_run } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: '{"ok":true}' }] },
  ] as never;
  assert.deepEqual([madeAChange(turn(false)), madeAChange(turn(true))], [true, false]);
});

test('behind the board and the guard: a claim on the chests refuses it; else the routine gets the real Player with every method it uses', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mall-'));
  try {
    const bridge = { raw: async (r: { op: string }) => (r.op === 'lua' ? { ok: true, result: '[]' } : { ok: true }), close() {} };
    const p = new Player(bridge as never, 't');
    const board = new Board(dir), hands = guardHands(Object.assign(p, { looks: new Looks(p) }) as never, { board, agent: 'a1', own: new Ownership(dir, 'a1'), mode: 'norm' } as never);
    const s = spy(), reg = new ToolRegistry();
    reg.add(s.tool);
    const guarded = guardTools(reg, board, 'a1').get('mall_cell')!;
    // The row of the chests only: 3 tiles south of the machine.
    const claim = await board.claimArea('b1', { x1: 21.2, y1: 13.2, x2: 24, y2: 14 }, 'mine') as { ok: boolean; claim: { id: string } };
    assert.equal(claim.ok, true);
    assert.deepEqual([(await guarded.run(hands as never, input)).refused, s.got.length], [true, 0]);
    await board.release('b1', claim.claim.id);
    const r = await guarded.run(hands as never, input);
    assert.equal(r.ok, true, String(r.reason));
    // A place the tool finds itself: the routine asks for each whether somebody claims it.
    const { claim: other } = await board.claimArea('b1', { x1: 50, y1: 50, x2: 60, y2: 60 }, 'mine') as { claim: { id: string } };
    assert.equal((await guarded.run(hands as never, { ...input, x: 0, y: 0, cells: 2 })).ok, true);
    const { claimed } = s.got.pop()!.o as { claimed: (b: object) => Promise<string | undefined> };
    assert.match((await claimed({ left_top: { x: 55, y: 55 }, right_bottom: { x: 58, y: 61 } }))!, /b1/);
    assert.equal(await claimed({ left_top: { x: 70, y: 55 }, right_bottom: { x: 73, y: 61 } }), undefined);
    await board.release('b1', other.id);
    const h = s.got[0].h;
    for (const m of ['click', 'tap', 'type', 'until', 'closeGui', 'clearCursor', 'ensureAltMode', 'self', 'view', 'toScreen', 'moveMouse', 'seq', 'closeMap', 'standForClick', 'walkTo', 'releaseAll']) assert.equal(typeof h[m], 'function', m);
    assert.equal(typeof h.looks.map, 'function');
    assert.deepEqual([h.name, typeof h.bridge.raw, typeof h.window.pxPerPt], ['t', 'function', 'number']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the registered tool walks first when the place is too far', () => {
  const t = defaultTools().get('mall_cell')!;
  assert.equal(t.deadlineSeconds!(input) > mallTool().deadlineSeconds!(input), true);
  assert.deepEqual((t.effect as { cells: (i: object) => unknown }).cells({ ...input, x: 20.9 }), [{ x1: 19, y1: 9, x2: 22, y2: 15 }]);
});
