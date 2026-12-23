// A loaded turret block holds its place: nobody is pulled off work from far away, and the usual rule returns when it does not hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, HELD_AMMO, HELD_CALL_TILES, HELD_ENDS_MS, HELD_FRESH_MS, HELD_TURRETS, OVER_MS, type AlertKind } from '../../src/board.ts';

const HIT = 'entity_under_attack';
const at = (x: number) => ({ x, y: 0, alive: true, armed: true });

/** A block at the lab at 0,0 (a core place): n turrets of ammo magazines; juno stands x tiles off. */
async function block(n: number, x: number, run: (b: Board, clock: { t: number }, hit: (name?: string, kind?: AlertKind) => ReturnType<Board['answerAttack']>, tick: () => number) => Promise<void>, ammo = HELD_AMMO) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  const clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t });
    const tick = () => Math.round((clock.t - 1_000_000) * 0.06);
    await b.turretLooks('kit', Array.from({ length: n }, (_, i) => ({ x: 2 * (i % 4), y: 3 + 2 * Math.floor(i / 4), ammo, tick: 0 })));
    await b.standing('juno', at(x));
    const hit = (name = 'lab', kind: AlertKind = HIT) => b.answerAttack('juno', { x: 0, y: 0, name, tick: tick() }, kind, at(x));
    await run(b, clock, hit, tick);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('rule 1: held needs HELD_TURRETS turrets, HELD_AMMO magazines in each, looked at within HELD_FRESH_MS', async () => {
  await block(HELD_TURRETS, 100, async (_b, clock, hit) => {
    clock.t += HELD_FRESH_MS;
    assert.equal((await hit()).nobody, 'held');
  });
  await block(HELD_TURRETS - 1, 100, async (_b, _c, hit) => assert.equal((await hit()).by, 'juno'));
  await block(HELD_TURRETS, 100, async (_b, _c, hit) => assert.equal((await hit()).by, 'juno'), HELD_AMMO - 1);
  await block(HELD_TURRETS, 100, async (_b, clock, hit) => { clock.t += HELD_FRESH_MS + 1; assert.equal((await hit()).by, 'juno'); });
});

test('rule 2: only an agent within HELD_CALL_TILES is called, however large the wave; else nobody, and nothing is interrupted', async () => {
  await block(12, HELD_CALL_TILES, async (_b, _c, hit) => { const v = await hit(); assert.deepEqual([v.by, v.call], ['juno', true]); });
  await block(12, HELD_CALL_TILES + 1, async (b, clock, hit, tick) => {
    await b.standing('mira', { ...at(3), alive: false });
    const v = await b.answerAttack('juno', { x: 0, y: 0, name: 'lab', tick: tick() }, HIT, { ...at(HELD_CALL_TILES + 1), enemies: 150 });
    assert.deepEqual([v.by, v.call, v.nobody, v.large], ['', false, 'held', undefined]);
    clock.t += 5000;
    assert.deepEqual((await b.attackCalls('juno', at(HELD_CALL_TILES + 1))), []);
    assert.equal((await hit()).call, false);
  });
});

test('rule 3: a turret destroyed ends the hold at once, and the core place gets its defender', () => block(12, 200, async (b, _c, hit, tick) => {
  assert.equal((await hit()).nobody, 'held');
  const v = await b.answerAttack('juno', { x: 2, y: 3, name: 'gun-turret', tick: tick() + 1 }, 'entity_destroyed', at(200));
  assert.deepEqual([v.by, v.call], ['juno', true]);
}));

test('rule 3: damage still coming HELD_ENDS_MS after the first ends the hold', () => block(12, 200, async (_b, clock, hit) => {
  await hit();
  for (let t = 5000; t < HELD_ENDS_MS; t += 5000) { clock.t += 5000; assert.equal((await hit()).nobody, 'held', `after ${t} ms`); }
  clock.t += 5000;
  const v = await hit();
  assert.deepEqual([v.by, v.call], ['juno', true]);
}));

test('rule 3: a machine hit away from the block is not held', () => block(12, 200, async (b, _c, _hit, tick) => {
  const v = await b.answerAttack('juno', { x: 0, y: -30, name: 'lab', tick: tick() }, HIT, at(100));
  assert.equal(v.by, 'juno');
}));

test('rule 4: after the attack one agent is offered the refill, busy and far as it may be', () => block(12, 200, async (b, clock, hit) => {
  await b.post('smelt');
  await b.claimTask((await b.allTasks('juno'))[0]!.id, 'juno');
  await hit();
  clock.t += OVER_MS;
  const calls = await b.attackCalls('juno', at(200));
  assert.deepEqual(calls.map((c) => [c.verdict.tidy, c.verdict.call]), [[true, false]]);
}));
