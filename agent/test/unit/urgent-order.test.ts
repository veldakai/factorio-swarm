// An URGENT order keeps its agent from far attacks, and an agent goes back to its order after a fight.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, ATTACK_TILES, ANSWER_MS, URGENT_HOLD_MS, RETURN_TILES, HUMAN_PREFIX } from '../../src/board.ts';

const HIT = 'entity_under_attack' as const;
const at = (x: number, y = 0) => ({ x, y, alive: true });
const LEAD = HUMAN_PREFIX + 'lead';

async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'urgent-'));
  const clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const order = async (b: Board, agent: string, text: string) => {
  const r = await b.postHuman(LEAD, agent, [text]);
  assert.ok(r.ok);
  return r.posted[0]!.id;
};
/** Is kit called to an attack at x, as the only one near it besides mira far behind? */
const who = async (b: Board, x: number) => (await b.answerAttack('mira', { x, y: 0 }, HIT, at(x + 500))).by;

test('the replay: kit repairs the refinery under an URGENT order; a turret 250 tiles off is the next nearest one\'s, kit\'s only when nobody gets there', () => withBoard(async (b, clock) => {
  await b.standing('kit', at(0));
  const id = await order(b, 'kit', 'URGENT refinery at 10, 0: rebuild_losses');
  await b.orderRunning('kit', id);
  await b.standing('juno', at(600));
  assert.equal(await who(b, 250), 'juno');
  clock.t += ANSWER_MS * 2;
  await b.standing('kit', at(0));
  await b.standing('juno', at(600));
  assert.equal((await b.answerAttack('kit', { x: 250, y: 0 }, HIT, at(0))).call, true); // a defender must come: juno is overdue
}));

test('an attack within 40 tiles of the agent or of the place the order names calls it as before', async () => {
  for (const x of [ATTACK_TILES, 300 + ATTACK_TILES]) await withBoard(async (b) => {
    await b.standing('kit', at(0));
    await b.orderRunning('kit', await order(b, 'kit', 'URGENT refinery at 300, 0'));
    await b.standing('juno', at(2000)); // juno, without an order, would take anything farther
    assert.equal((await b.answerAttack('juno', { x, y: 0 }, HIT, at(2000))).by, 'kit', String(x));
  });
});

test('the hold ends 6 minutes after the first task, and while another task runs; it holds before the first', async () => {
  /** kit 250 tiles from the attack, juno 350: who answers, after what happened to kit's order. */
  const answers = async (then: (b: Board, id: string, clock: { t: number }) => Promise<void>) => {
    let by = '';
    await withBoard(async (b, clock) => {
      const id = await order(b, 'kit', 'URGENT refinery');
      await then(b, id, clock);
      await b.standing('kit', at(0));
      by = (await b.answerAttack('juno', { x: 250, y: 0 }, HIT, at(600))).by;
    });
    return by;
  };
  assert.equal(await answers(async () => {}), 'juno');
  assert.equal(await answers(async (b, id, clock) => { await b.orderRunning('kit', id); clock.t += URGENT_HOLD_MS - 1; }), 'juno');
  assert.equal(await answers(async (b, id, clock) => { await b.orderRunning('kit', id); clock.t += URGENT_HOLD_MS; }), 'kit');
  assert.equal(await answers(async (b, id) => { await b.orderRunning('kit', id); await b.orderRunning('kit'); }), 'kit');
});

test('with every agent under an urgent order the nearest goes', () => withBoard(async (b) => {
  await b.standing('kit', at(0));
  await b.standing('juno', at(600));
  await order(b, 'kit', 'URGENT refinery');
  await order(b, 'juno', 'URGENT power');
  assert.equal((await b.answerAttack('juno', { x: 250, y: 0 }, HIT, at(600))).by, 'kit');
  assert.equal((await b.answerAttack('kit', { x: 250, y: 0 }, HIT, at(0))).call, true);
  assert.equal((await b.answerAttack('juno', { x: 250, y: 0 }, HIT, at(600))).call, false);
}));

test('after a fight an agent with an open order is not taken by a far attack that began during it, somebody else being there for it', () => withBoard(async (b, clock) => {
  await order(b, 'kit', 'refinery');
  await b.standing('juno', at(600));
  await b.standing('kit', { ...at(0), fighting: true });
  clock.t += 5000;
  await b.standing('juno', at(600));
  const x = RETURN_TILES + 1;
  assert.equal((await b.answerAttack('juno', { x, y: 0 }, HIT, at(600))).by, 'juno');
  clock.t += ANSWER_MS * 2;
  await b.standing('juno', at(600));
  assert.equal((await b.answerAttack('kit', { x, y: 0 }, HIT, at(0))).call, false);
  // one that begins well after the fight is kit's to answer as usual
  await b.standing('juno', at(2000));
  await b.standing('kit', at(0));
  assert.equal((await b.answerAttack('kit', { x: -150, y: 0 }, HIT, at(0))).by, 'kit');
}));

/** All three under URGENT orders, kit nearest to the attack at 250, 0, mira farthest. */
const allUrgent = async (b: Board) => {
  for (const [n, x] of [['kit', 100], ['juno', 0], ['mira', -100]] as const) {
    await b.standing(n, at(x));
    await order(b, n, 'URGENT refinery at 0, 900');
  }
};
const hit = (b: Board, n: string, x: number, tick = 0) => b.answerAttack(n, { x: 250, y: 0, tick }, HIT, at(x));

test('all under URGENT and the one on it fights elsewhere: the next nearest goes at once', () => withBoard(async (b) => {
  await allUrgent(b);
  assert.equal((await hit(b, 'kit', 100)).call, true);
  assert.equal((await hit(b, 'juno', 0)).call, false);
  await b.standing('kit', { ...at(100), fighting: true });
  assert.equal((await hit(b, 'juno', 0, 60)).call, true);
  assert.equal((await hit(b, 'mira', -100, 60)).call, false, 'one at a time');
}));

test('all under URGENT and the nearest already fights elsewhere: the next one is picked', () => withBoard(async (b) => {
  await allUrgent(b);
  await b.standing('kit', { ...at(100), fighting: true });
  assert.equal((await hit(b, 'juno', 0)).by, 'juno');
}));

test('all under URGENT and the one on it asks for help: the next nearest goes, one at a time', () => withBoard(async (b) => {
  await allUrgent(b);
  await hit(b, 'kit', 100);
  await b.request('kit', 'help at the turrets');
  assert.equal((await hit(b, 'juno', 0, 60)).call, true);
  assert.equal((await hit(b, 'mira', -100, 60)).call, false);
}));

test('all under URGENT and nobody gets there: one more after the usual time, then the next', () => withBoard(async (b, clock) => {
  await allUrgent(b);
  await hit(b, 'kit', 100);
  const joined: [string, number][] = [];
  for (let i = 1; i <= 48; i++) { // a hit every 5 s, nobody moving
    clock.t += 5000;
    for (const [n, x] of [['kit', 100], ['juno', 0], ['mira', -100]] as const) await b.standing(n, at(x));
    for (const [n, x] of [['juno', 0], ['mira', -100]] as const) if ((await hit(b, n, x, i)).call && !joined.some(([m]) => m === n)) joined.push([n, i * 5]);
  }
  assert.deepEqual(joined.map(([n]) => n), ['juno', 'mira']);
  assert.ok(joined[0]![1] >= ANSWER_MS / 1000 && joined[1]![1] >= joined[0]![1] + ANSWER_MS / 1000, JSON.stringify(joined));
}));

test('a large attack on the core calls two, though all are under URGENT orders', () => withBoard(async (b) => {
  await allUrgent(b);
  const lose = (x: number, name: string) => b.answerAttack('kit', { x, y: 0, name, stands: [{ x: 250, y: 3, name: 'boiler' }] }, 'entity_destroyed', at(100));
  await lose(250, 'gun-turret');
  await lose(252, 'gun-turret');
  assert.equal((await hit(b, 'juno', 0)).call, true);
  assert.equal((await hit(b, 'kit', 100)).call, true);
  assert.equal((await hit(b, 'mira', -100)).call, false);
}));

test('an order that never gets a start holds for 6 minutes from its posting', () => withBoard(async (b, clock) => {
  await order(b, 'kit', 'URGENT refinery');
  clock.t += URGENT_HOLD_MS;
  await b.standing('kit', at(0));
  assert.equal((await b.answerAttack('juno', { x: 250, y: 0 }, HIT, at(600))).by, 'kit');
}));
