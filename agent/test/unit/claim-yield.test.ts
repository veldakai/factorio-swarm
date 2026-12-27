// Old claims end or give way (orders, repairs), two builders side by side still keep apart; where a pipe-to-ground opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, CLAIM_IDLE_MS, POSITION_FRESH_MS } from '../../src/board.ts';
import { pipeOpening } from '../../src/tools.ts';

const R = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2 });
const spot = (x: number, y: number) => [R(x - 0.5, y - 0.5, x + 0.5, y + 0.5)];
async function world(f: (b: Board, wait: (ms: number) => void) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yield-'));
  let t = 1_000_000;
  try { await f(new Board(dir, { now: () => t }), (ms) => { t += ms; }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const owners = async (b: Board) => (await b.list('x')).claims.map((c) => c.owner);
const at = (b: Board, name: string, x: number, y: number) => b.standing(name, { x, y, alive: true });

test('the oil case: an order naming tiles inside a far owner\'s claim goes ahead, and the owner is told once', () => world(async (b) => {
  await b.claimArea('kit', R(0, 0, 24, 17), 'refineries');
  await at(b, 'kit', 220, 8);
  assert.equal((await b.check('juno', spot(10, 8), 'place')).ok, false);
  await b.addPlan('human:owner', 'NOW juno: rebuild the refinery at 10, 8 and the pipe at (13.5, 8.5)');
  assert.ok((await b.check('juno', spot(10, 8), 'place', { probe: true })).ok);
  assert.ok((await b.check('juno', spot(10, 8), 'place')).ok);
  assert.ok((await b.check('juno', spot(20, 3), 'rotate')).ok);
  const told = (await b.list('kit')).messages.filter((m) => m.from === 'juno');
  assert.equal(told.length, 1);
  assert.equal(told[0]!.text, "juno works inside your claimed area (0,0)-(24,17) while you are away, on the lead's order");
  assert.equal((await b.check('mira', spot(10, 8), 'place')).ok, false); // not her order
}));

test('a repair of an open loss passes a far owner; near the loss only', () => world(async (b) => {
  await b.claimArea('kit', R(0, 0, 24, 17), 'refineries');
  await at(b, 'kit', 220, 8);
  await b.losses('juno', (book) => { book.list.push({ name: 'pipe', x: 5.5, y: 5.5, at: book.now } as never); });
  assert.ok((await b.check('juno', spot(5.5, 5.5), 'place')).ok);
  assert.equal((await b.check('juno', spot(15, 15), 'place')).ok, false);
}));

test('an owner who is near keeps the refusal, at exactly 40 tiles too, and it says how to ask', () => world(async (b) => {
  await b.claimArea('kit', R(0, 0, 24, 17), 'refineries');
  await b.addPlan('human:owner', 'NOW juno: fix the pipe at 10, 8');
  await at(b, 'kit', 64, 8);
  const r = await b.check('juno', spot(10, 8), 'place') as { ok: boolean; reason: string };
  assert.equal(r.ok, false);
  assert.match(r.reason, /Ask kit on the board \(board_message or board_request\)/);
  await at(b, 'kit', 65, 8);
  assert.ok((await b.check('juno', spot(10, 8), 'place')).ok);
}));

test('the belt case: a finished order or task ends the claims made for it', () => world(async (b) => {
  const p = await b.addPlan('human:owner', 'NOW mira: a belt from 0, 0 to 9, 0') as { plan: { id: string } };
  await b.claimArea('mira', R(0, 0, 10, 2), 'belt');
  await b.report(p.plan.id, 'mira', 'done', 'belt laid');
  assert.deepEqual(await owners(b), []);
  assert.ok((await b.check('juno', spot(5, 1), 'place')).ok);
  const task = await b.post('iron line');
  await b.claimTask(task.id, 'mira');
  await b.claimArea('mira', R(0, 0, 10, 2), 'iron');
  await b.claimArea('kit', R(30, 0, 40, 2), 'other');
  await b.complete(task.id, 'mira', 'done', 'works');
  assert.deepEqual(await owners(b), ['kit']);
}));

test('a named order elsewhere ends the claim; one nearby or for all does not', () => world(async (b, wait) => {
  await b.claimArea('kit', R(0, 0, 24, 17), 'refineries');
  wait(1000);
  await b.addPlan('human:owner', 'NOW: everyone meet at 500, 500');
  await b.addPlan('human:owner', 'NOW kit: add a pipe at 40, 8');
  await at(b, 'kit', 220, 8);
  assert.deepEqual(await owners(b), ['kit']);
  await b.addPlan('human:owner', 'NOW kit: defend 300, 0');
  assert.deepEqual(await owners(b), []);
}));

test('idle: a 4 minute walk for material keeps the claim, more than 5 minutes ends it, work inside renews it', () => world(async (b, wait) => {
  await b.claimArea('kit', R(0, 0, 24, 17), 'refineries');
  wait(4 * 60_000);
  await b.heartbeat('kit');
  assert.deepEqual(await owners(b), ['kit']);
  await b.check('kit', spot(5, 5), 'place');
  wait(4 * 60_000);
  await b.worked('kit', spot(6, 6));
  wait(CLAIM_IDLE_MS);
  await b.check('kit', spot(100, 100), 'mine'); // outside: does not renew
  assert.deepEqual(await owners(b), ['kit']);
  wait(1);
  assert.deepEqual(await owners(b), []);
}));

test('two agents building side by side do not disturb each other', () => world(async (b, wait) => {
  await b.claimArea('kit', R(0, 0, 10, 10), 'a');
  await b.claimArea('juno', R(11, 0, 20, 10), 'b');
  await at(b, 'kit', 5, 5); await at(b, 'juno', 15, 5);
  for (let i = 0; i < 4; i++) {
    wait(2 * 60_000);
    assert.ok((await b.check('kit', spot(5, 5), 'place')).ok);
    assert.ok((await b.check('juno', spot(15, 5), 'place')).ok);
  }
  assert.equal((await b.check('juno', spot(5, 5), 'place')).ok, false);
  assert.deepEqual(await owners(b), ['kit', 'juno']);
  assert.equal((await b.list('kit')).messages.length, 0);
}));

test('pipe-to-ground wording in four directions, with and without a pair, and turned the wrong way', () => {
  const end = (x: number, y: number, direction: number) => ({ name: 'pipe-to-ground', position: { x, y }, direction });
  const me = { x: 0.5, y: 0.5 };
  for (const [d, n, under, dx, dy, back] of [['north', 0, 'south', 0, 1, 8], ['east', 4, 'west', -1, 0, 12], ['south', 8, 'north', 0, -1, 0], ['west', 12, 'east', 1, 0, 4]] as const) {
    const lead = `opens to the ${d}, underground to the ${under}, `;
    const alone = `${lead}no pair within 10 tiles. Unless its other end is still to be built, the opening at 0.5,0.5 probably has to face ${under}`;
    assert.equal(pipeOpening(me, d, []), alone);
    const partner = end(0.5 + dx * 10, 0.5 + dy * 10, back);
    assert.equal(pipeOpening(me, d, [partner]), lead + `pairs with the one at ${partner.position.x},${partner.position.y}`);
    assert.equal(pipeOpening(me, d, [end(0.5 + dx * 11, 0.5 + dy * 11, back)]), alone);
    // placed the wrong way: turned round it would pair with an end on the d side and join the pipe behind
    const far = end(0.5 - dx * 3, 0.5 - dy * 3, n), pipe = { name: 'pipe', position: { x: 0.5 + dx, y: 0.5 + dy } };
    assert.equal(pipeOpening(me, d, [far, pipe]), `${lead}no pair within 10 tiles. Turned round it would pair with the one at ${far.position.x},${far.position.y} and join the pipe at ${pipe.position.x},${pipe.position.y}: rotate it to ${under}`);
  }
});

test('an end whose opening joins something is not told to turn; side by side ends are told they pair only with each other', () => {
  const end = (x: number, y: number, direction: number) => ({ name: 'pipe-to-ground', position: { x, y }, direction });
  const me = { x: 0.5, y: 0.5 }, lead = 'opens to the north, underground to the south, ';
  const joined = `${lead}no pair within 10 tiles. The underground end has no partner yet: one may stand up to 10 tiles to the south`;
  assert.equal(pipeOpening(me, 'north', [{ name: 'pipe', position: { x: 0.5, y: -0.5 } }]), joined);
  const turret = { name: 'flamethrower-turret', position: { x: 0.5, y: -1.5 }, box: { left_top: { x: -0.5, y: -3 }, right_bottom: { x: 1.5, y: 0 } } };
  assert.equal(pipeOpening(me, 'north', [turret]), joined);
  // swapped ends put back touching: each lies behind the other and opens away from it
  const beside = (y: number) => `pairs with the one at 0.5,${y}. The two are side by side and pair only with each other; if they should join two longer runs, both have to face the other way`;
  assert.equal(pipeOpening(me, 'north', [end(0.5, 1.5, 8)]), lead + beside(1.5));
  assert.equal(pipeOpening({ x: 0.5, y: 1.5 }, 'south', [end(0.5, 0.5, 0)]), 'opens to the south, underground to the north, ' + beside(0.5));
  assert.equal(pipeOpening(me, 'north', [end(0.5, 2.5, 8)]), lead + 'pairs with the one at 0.5,2.5');
});

test('a far order leaves the claim of an owner who is inside it, until a fresh position is more than 40 tiles away', () => world(async (b, wait) => {
  await b.claimArea('kit', R(0, 150, 24, 167), 'refineries');
  wait(1000);
  await at(b, 'kit', 10, 158);
  await b.addPlan('human:owner', 'NOW kit: fix the pipe at y 158.5, then defend 300, 0'); // "y 158.5" is not read as a place
  assert.deepEqual(await owners(b), ['kit']);
  await at(b, 'kit', 64, 158);
  assert.deepEqual(await owners(b), ['kit']);
  await at(b, 'kit', 65, 158);
  assert.deepEqual(await owners(b), []);
}));

test('a position older than POSITION_FRESH_MS counts as near: the claim is neither ended nor given way', () => world(async (b, wait) => {
  await b.claimArea('kit', R(0, 0, 24, 17), 'refineries');
  wait(1000);
  await at(b, 'kit', 220, 8);
  wait(POSITION_FRESH_MS + 1);
  await b.addPlan('human:owner', 'NOW juno: fix the pipe at 10, 8');
  await b.addPlan('human:owner', 'NOW kit: defend 300, 0');
  assert.equal((await b.check('juno', spot(10, 8), 'place')).ok, false);
  assert.deepEqual(await owners(b), ['kit']);
  await at(b, 'kit', 220, 8);
  wait(POSITION_FRESH_MS); // exactly at the limit is still fresh
  assert.deepEqual(await owners(b), []);
}));
