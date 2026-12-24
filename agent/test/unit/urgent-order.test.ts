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

test('the replay: kit repairs the refinery under an URGENT order; a turret 150 tiles off is the next nearest one\'s, also when nobody gets there', () => withBoard(async (b, clock) => {
  await b.standing('kit', at(0));
  const id = await order(b, 'kit', 'URGENT refinery at 10, 0: rebuild_losses');
  await b.orderRunning('kit', id);
  await b.standing('juno', at(340));
  assert.equal(await who(b, 150), 'juno');
  clock.t += ANSWER_MS * 2;
  await b.standing('kit', at(0));
  await b.standing('juno', at(340));
  assert.equal((await b.answerAttack('kit', { x: 150, y: 0 }, HIT, at(0))).call, false);
  assert.ok((await b.attackCalls('kit', at(0))).every((c) => !c.verdict.call));
}));

test('an attack within 40 tiles of the agent or of the place the order names calls it as before', async () => {
  for (const x of [ATTACK_TILES, 160 + ATTACK_TILES]) await withBoard(async (b) => {
    await b.standing('kit', at(0));
    await b.orderRunning('kit', await order(b, 'kit', 'URGENT refinery at 160, 0'));
    await b.standing('juno', at(2000)); // juno, without an order, would take anything farther
    assert.equal((await b.answerAttack('juno', { x, y: 0 }, HIT, at(2000))).by, 'kit', String(x));
  });
});

test('the hold ends 6 minutes after the first task, and while another task runs; it holds before the first', async () => {
  /** kit 150 tiles from the attack, juno out of reach: who answers, after what happened to kit's order. */
  const answers = async (then: (b: Board, id: string, clock: { t: number }) => Promise<void>) => {
    let by = '';
    await withBoard(async (b, clock) => {
      const id = await order(b, 'kit', 'URGENT refinery');
      await then(b, id, clock);
      await b.standing('kit', at(0));
      by = (await b.answerAttack('juno', { x: 150, y: 0 }, HIT, at(600))).by;
    });
    return by;
  };
  assert.equal(await answers(async () => {}), '');
  assert.equal(await answers(async (b, id, clock) => { await b.orderRunning('kit', id); clock.t += URGENT_HOLD_MS - 1; }), '');
  assert.equal(await answers(async (b, id, clock) => { await b.orderRunning('kit', id); clock.t += URGENT_HOLD_MS; }), 'kit');
  assert.equal(await answers(async (b, id) => { await b.orderRunning('kit', id); await b.orderRunning('kit'); }), 'kit');
});

test('with every agent under an urgent order the nearest goes', () => withBoard(async (b) => {
  await b.standing('kit', at(0));
  await b.standing('juno', at(340));
  await order(b, 'kit', 'URGENT refinery');
  await order(b, 'juno', 'URGENT power');
  assert.equal((await b.answerAttack('juno', { x: 150, y: 0 }, HIT, at(340))).by, 'kit');
  assert.equal((await b.answerAttack('kit', { x: 150, y: 0 }, HIT, at(0))).call, true);
  assert.equal((await b.answerAttack('juno', { x: 150, y: 0 }, HIT, at(340))).call, false);
}));

test('after a fight an agent with an open order is not taken by a far attack that began during it, somebody else being there for it', () => withBoard(async (b, clock) => {
  await order(b, 'kit', 'refinery');
  const x = RETURN_TILES + 1, far = x + 190;
  await b.standing('juno', at(far));
  await b.standing('kit', { ...at(0), fighting: true });
  clock.t += 5000;
  await b.standing('juno', at(far));
  assert.equal((await b.answerAttack('juno', { x, y: 0 }, HIT, at(far))).by, 'juno');
  clock.t += ANSWER_MS * 2;
  await b.standing('juno', at(far));
  assert.equal((await b.answerAttack('kit', { x, y: 0 }, HIT, at(0))).call, false);
  // one that begins well after the fight is kit's to answer as usual
  await b.standing('juno', at(2000));
  await b.standing('kit', at(0));
  assert.equal((await b.answerAttack('kit', { x: -150, y: 0 }, HIT, at(0))).by, 'kit');
}));
