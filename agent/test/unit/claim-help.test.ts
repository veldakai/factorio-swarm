// Unit: cooperation inside a teammate's claim. What the holder asked for, additive help, building beside and gathering by hand
// pass; the rest is refused once with a way forward, and not tried again. A human's protected area and strict mode stay as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { Ownership, type OwnershipMode } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';

const CLAIM = { x1: 0, y1: 0, x2: 40, y2: 40 };
const at = (name: string, x: number, y: number) => ({ name, position: { x, y } });

/** a1 (the helper) with guarded fake hands; a2 (the holder) has claimed CLAIM. */
async function rig(mode: OwnershipMode = 'norm', over: Parameters<typeof fakeHands>[0] = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimhelp-'));
  const board = new Board(dir);
  await board.claimArea('a2', CLAIM, 'copper line');
  const own = new Ownership(dir, 'a1');
  const f = fakeHands(over, {});
  const hands = guardHands(f.hands, { board, agent: 'a1', own, mode });
  const holder = new Ownership(dir, 'a2');
  return { dir, board, own, f, h: hands as any, holder, ran: (v: string) => f.calls.some((c) => c[0] === v), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("the holder's open request: the partner places the furnace inside the claim, the touch is logged (the mira case)", async () => {
  const r = await rig();
  await r.board.request('a2', 'need: a stone furnace for the copper line');
  const out = await r.h.place('stone-furnace', { x: 10, y: 10 });
  assert.equal(out.ok, true);
  assert.equal(r.ran('place'), true);
  const ev = r.board.events('claim_help');
  assert.deepEqual([ev.length, ev[0].help, ev[0].owner, ev[0].agent], [1, 'request', 'a2', 'a1']);
  assert.equal(r.board.violations('a1'), 0);
  // through the tool guard as well
  const reg = defaultTools();
  const g = guardTools(reg, r.board, 'a1');
  assert.equal(((await g.get('place')!.run(r.h, { item: 'stone-furnace', x: 20, y: 20 })) as any).ok, true);
  r.done();
});

test('no request: refused once with the holder and the box named; the second try returns at once; a request posted later opens the spot', async () => {
  const r = await rig();
  const first = await r.h.place('stone-furnace', { x: 10, y: 10 });
  assert.equal(first.refused, true);
  assert.match(first.reason, /Ask a2 on the board/);
  assert.match(first.reason, /\(0,0\)-\(40,40\)/);
  assert.equal(r.ran('place'), false);
  const events = r.board.events('violation_refused').length;
  const second = await r.h.place('stone-furnace', { x: 10, y: 10 });
  assert.equal(second.repeat, true);
  assert.equal(r.board.events('violation_refused').length, events); // no new check, no hands
  assert.equal(r.ran('place'), false);
  await r.board.request('a2', 'bring a furnace please');
  assert.equal((await r.h.place('stone-furnace', { x: 10, y: 10 })).ok, true);
  r.done();
});

test('a request for something else does not open the claim', async () => {
  const r = await rig();
  await r.board.request('a2', 'need: 20 iron plates');
  assert.equal((await r.h.place('stone-furnace', { x: 10, y: 10 })).refused, true);
  r.done();
});

test("additive help: insert into the holder's machine and build beside its work pass; building elsewhere in the claim does not", async () => {
  const box = (x: number, y: number) => ({ left_top: { x: x - 1, y: y - 1 }, right_bottom: { x: x + 1, y: y + 1 } });
  const furnace = { name: 'stone-furnace', type: 'furnace', position: { x: 20, y: 20 }, box: box(20, 20) };
  const r = await rig('norm', { nearby: async () => [furnace] });
  r.holder.record('stone-furnace', { x: 20, y: 20 });
  assert.equal((await r.h.insertInto(at('stone-furnace', 20, 20), 'coal', 5)).ok, true);
  assert.equal((await r.h.place('wooden-chest', { x: 23, y: 20 })).ok, true); // beside the furnace
  assert.equal((await r.h.place('wooden-chest', { x: 35, y: 35 })).refused, true); // far from any work of the holder
  const helped = r.board.events('claim_help').map((e) => e.help);
  assert.deepEqual(helped, ['additive', 'additive']);
  assert.equal(r.board.events('touch').length, 2);
  r.done();
});

test("gathering by hand inside the claim passes unless the holder's drill stands over the ore", async () => {
  const r = await rig();
  r.holder.record('burner-mining-drill', { x: 30, y: 30 });
  assert.equal((await r.h.mine(at('iron-ore', 10, 10))).ok, true);
  assert.equal(r.board.events('claim_help')[0].help, 'gather');
  const under = await r.h.mine(at('iron-ore', 30.5, 30.5));
  assert.equal(under.refused, true);
  assert.equal((await r.h.mine(at('stone-furnace', 12, 12))).refused, true); // taking another's machine is not gathering
  r.done();
});

test('a human protected area refuses exactly as before, in every mode, whatever is asked or added', async () => {
  for (const mode of ['open', 'norm', 'strict'] as const) {
    const r = await rig(mode);
    await r.board.protect('ana', { x1: 100, y1: 100, x2: 120, y2: 120 }, 'house');
    await r.board.request('a1', 'need: a stone furnace');
    const p = await r.h.place('stone-furnace', { x: 110, y: 110 });
    assert.equal(p.refused, true, mode);
    assert.match(p.reason, /a human; protected/);
    assert.match(p.reason, /Work in your own claimed area or claim another one/);
    assert.equal((await r.h.insertInto(at('stone-furnace', 110, 110), 'coal', 1)).refused, true, mode);
    assert.equal((await r.h.mine(at('iron-ore', 110, 111))).refused, true, mode);
    assert.equal(r.ran('place') || r.ran('insertInto') || r.ran('mine'), false, mode);
    r.done();
  }
});

test("strict mode keeps today's refusal inside a teammate's claim, requests or not", async () => {
  const r = await rig('strict');
  await r.board.request('a2', 'need: a stone furnace');
  assert.equal((await r.h.place('stone-furnace', { x: 10, y: 10 })).refused, true);
  r.done();
});

test('the tool guard without guarded hands under it refuses as before and remembers the spot: the second try is a short line, no new event', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claimhelp-'));
  const board = new Board(dir);
  await board.claimArea('a2', CLAIM, 'copper line');
  const reg = defaultTools();
  const g = guardTools(reg, board, 'a1');
  const hands = fakeHands({}, {}).hands as any;
  const a = await g.get('place')!.run(hands, { item: 'stone-furnace', x: 10, y: 10 }) as any;
  const b = await g.get('place')!.run(hands, { item: 'stone-furnace', x: 10, y: 10 }) as any;
  assert.equal(a.refused, true);
  assert.equal(b.repeat, true);
  assert.equal(board.events('violation_refused').length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
