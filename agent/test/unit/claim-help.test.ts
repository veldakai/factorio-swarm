// Unit: cooperation inside a teammate's claim. What the holder asked for, additive help, building beside and gathering by hand
// pass; the rest is refused once with a way forward, and not tried again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { guardTools } from '../../src/board-tools.ts';
import { guardHands, sizeOf } from '../../src/hands-guard.ts';
import { Ownership, type OwnershipMode } from '../../src/ownership.ts';
import { defaultTools } from '../../src/tools.ts';
import { fakeHands } from './helpers.ts';
import { feedHands, gatherHands, powerHands, routeHands, smelterHands } from '../../src/hands-guard.ts';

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

test('a big mining drill is judged by all of its 5 by 5 tiles at the edge of a claim', async () => {
  const r = await rig();
  // half of 5 plus the margin of 0.5: 3 from its centre
  const clear = await r.h.place('big-mining-drill', { x: -3.1, y: 10 }), placed = r.f.calls.length;
  assert.equal(clear.ok, true, clear.reason);
  assert.equal((await r.h.place('big-mining-drill', { x: -3, y: 30 })).refused, true);
  assert.equal(r.f.calls.filter((c, i) => i >= placed && c[0] === 'place').length, 0);
  assert.equal(sizeOf('big-mining-drill'), 5);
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

// ----- the full-name rule of a request -----
test('a request asks for an item by its full name or its last word, and for nothing else', async () => {
  const cases: [string, string, boolean][] = [
    ['need 1 stone furnace', 'stone-furnace', true],
    ['Need 2 Stone-Furnaces', 'stone-furnace', true],
    ['need 20 stone', 'stone-furnace', false],
    ['bring iron plates', 'iron-chest', false],
    ['need mining help', 'burner-mining-drill', false],
    ['a drill please', 'burner-mining-drill', true],
    ['two chests', 'iron-chest', true],
    ['furnaces for the line', 'steel-furnace', true],
  ];
  for (const [text, item, want] of cases) {
    const r = await rig();
    await r.board.request('a2', text);
    assert.equal((await r.h.place(item, { x: 10, y: 10 })).ok === true, want, text + ' / ' + item);
    r.done();
  }
});

// ----- every tool in JUDGED_BELOW is judged by a gated hands method inside a teammate's claim -----
const viaTool = async (r: Awaited<ReturnType<typeof rig>>, tool: string, input: Record<string, unknown>) => (await guardTools(defaultTools(), r.board, 'a1').get(tool)!.run(r.h, input)) as any;

test('JUDGED_BELOW place, place_inserter: refused by hands.place with no request, nothing placed', async () => {
  for (const [tool, input] of [['place', { item: 'stone-furnace', x: 10, y: 10 }], ['place_inserter', { x: 10, y: 10, carries: 'east', item: 'inserter' }]] as const) {
    const r = await rig();
    const out = await viaTool(r, tool, input);
    assert.equal(out.refused, true, tool);
    assert.match(out.reason, /Ask a2 on the board/, tool);
    assert.equal(r.ran('place'), false, tool);
    r.done();
  }
});

test('JUDGED_BELOW setup_power: the hands its routine builds with refuse place inside the claim', async () => {
  const r = await rig();
  const out: any = await powerHands(r.h).place('boiler', { x: 10, y: 10 }, { direction: 'north' });
  assert.equal(out.refused, true);
  assert.equal(r.ran('place'), false);
  r.done();
});

test('JUDGED_BELOW route_belt, build_coal_feed, build_smelter, build_assemblers: a plan touching a claim reaches the routine, whose hands refuse piece by piece', async () => {
  const cases: [string, Record<string, unknown>, (h: any) => any][] = [
    ['route_belt', { from_x: 10, from_y: 10, to_x: 60, to_y: 10, end_direction: 'any', undergrounds: false, dry_run: false }, routeHands],
    ['build_coal_feed', { x: 10, y: 10, patch: 'nearest', drills: 0, dry_run: false }, feedHands],
    ['build_smelter', { ore_x: 10, ore_y: 10, ore_direction: 'east', coal_x: 60, coal_y: 10, coal_direction: 'east', furnaces: 4, inserters: 'auto', plates_to: 'chest', to_x: 0, to_y: 0, dry_run: false }, smelterHands],
    ['build_assemblers', { recipe: 'iron-gear-wheel', machines: 2, machine: 'assembling-machine-1', start_x: 10, start_y: 10, grows: 'east', side: 'right', input_a: '60, 10, east', input_b: 'none', input_c: 'none', output: 'belt', labs: 0, power_from: 'nearest', dry_run: false }, smelterHands],
  ];
  for (const [tool, input, handsOf] of cases) {
    const r = await rig();
    const out = await viaTool(r, tool, input);
    assert.notEqual(out.refused, true, tool + ': ' + out.reason); // not stopped at the door (the fake world stops the routine itself)
    assert.equal(r.board.events('violation_refused').length, 0, tool);
    const piece: any = await handsOf(r.h).place('transport-belt', { x: 10, y: 10 }, { direction: 'east' });
    assert.equal(piece.refused, true, tool);
    assert.equal(r.ran('place'), false, tool);
    r.done();
  }
});

test('JUDGED_BELOW mine: refused by hands.mine for a teammate machine; hand-gathering natural ore is allowed by design', async () => {
  const r = await rig();
  const out = await viaTool(r, 'mine', { name: 'stone-furnace', x: 10, y: 10 });
  assert.equal(out.refused, true);
  assert.equal(r.ran('mine'), false);
  const ore = await viaTool(r, 'mine', { name: 'iron-ore', x: 12, y: 12 });
  assert.equal(ore.ok, true);
  assert.equal(r.board.events('claim_help')[0].help, 'gather');
  r.done();
});

test("JUDGED_BELOW gather: the hands its routine mines with refuse ore under the holder's drill (the routine itself is not driven by the fake)", async () => {
  const r = await rig();
  r.holder.record('burner-mining-drill', { x: 10, y: 5 });
  const out: any = await gatherHands(r.h).mine(at('iron-ore', 10, 5), 1000, 3);
  assert.equal(out.refused, true);
  assert.equal(r.ran('mine'), false);
  r.done();
});

test('JUDGED_BELOW insert_into, put_in_slot, feed_lab: additive help passes in a teammate claim (logged), a human\'s machine outside it too', async () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ['insert_into', { name: 'stone-furnace', x: 10, y: 10, item: 'coal', count: 2 }, 'insertInto'],
    ['put_in_slot', { name: 'stone-furnace', x: 10, y: 10, role: 'fuel', slot: 0, item: 'coal', n: 2 }, 'putInSlot'],
    ['feed_lab', { name: 'lab', x: 10, y: 10, pack: 'automation-science-pack', count: 2 }, 'looks.feedLab'],
  ];
  for (const [tool, input, method] of cases) {
    const r = await rig();
    assert.equal((await viaTool(r, tool, input)).ok, true, tool);
    assert.equal(r.ran(method), true, tool);
    assert.equal(r.board.events('claim_help')[0].help, 'additive', tool);
    r.f.calls.length = 0;
    assert.equal((await viaTool(r, tool, { ...input, x: 110, y: 110 })).ok, true, tool);
    assert.equal(r.ran(method), true, tool);
    r.done();
  }
});

test('stashInto is gated like putInSlot: additive help in a teammate claim passes and is logged', async () => {
  const r = await rig();
  const chest = { name: 'wooden-chest', position: { x: 10, y: 10 } };
  assert.equal((await r.h.stashInto(chest, 'coal', 50)).ok, true);
  assert.equal(r.ran('stashInto'), true);
  assert.equal(r.board.events('claim_help')[0].help, 'additive');
  assert.equal(r.board.events('claim_help')[0].owner, 'a2');
  r.done();
});

test('lay_belt is not judged below (it drags with the mouse): the tool guard refuses it inside a claim, nothing is dragged', async () => {
  const r = await rig();
  const out = await viaTool(r, 'lay_belt', { from_x: 5, from_y: 5, to_x: 9, to_y: 5 });
  assert.equal(out.refused, true);
  assert.match(out.reason, /Ask a2 on the board/);
  assert.equal(r.ran('seq'), false);
  r.done();
});

test('a pole passes inside a teammate claim on free ground, and so does what a player drew there as a ghost', async () => {
  const r = await rig('norm', { nearby: async () => [{ name: 'entity-ghost', type: 'entity-ghost', ghost: 'transport-belt', position: { x: 20.5, y: 20.5 }, box: { left_top: { x: 20.1, y: 20.1 }, right_bottom: { x: 20.9, y: 20.9 } } }] } as any);
  assert.equal((await r.h.place('small-electric-pole', { x: 10.5, y: 10.5 })).ok, true);
  assert.equal((await r.h.place('transport-belt', { x: 20.5, y: 20.5 })).ok, true);
  assert.equal((await r.h.place('stone-furnace', { x: 30, y: 30 })).refused, true);
  r.done();
});
