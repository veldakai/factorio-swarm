// The round after an attack goes only to a free agent near the place, or farther to one called where nobody mends (board.ts, roundable). The recorded case of
// 2026-12-26 (run 20261226-012224): kit at the front, 470 tiles from 137, 146, was sent there for one gun turret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead, Lost } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, BUSY_KEPT_MS, CALL_TILES, UNSEEN_MS, type Standing } from '../../src/board.ts';
import { attackText } from '../../src/fight-tool.ts';
import { lossTracker, QUIET_MS } from '../../src/losses.ts';

type Spot = { x: number; y: number };
const BASE = { x: 137, y: 146 }, KIT = { x: -306, y: 87 }, LATER = { x: -335, y: 80 }, OTTO = { x: -775, y: -278 };
const NEAR = { x: BASE.x - 100, y: BASE.y };
const stand = (p: Spot, o: Partial<Standing> = {}): Standing => ({ ...p, alive: true, armed: true, armour: true, health: 1, ...o });
const lasers = Array.from({ length: 32 }, (_, i) => ({ x: BASE.x - 10 + 3 * (i % 8), y: BASE.y - 4 - 3 * Math.floor(i / 8), tick: 1, power: true }));
const port = [{ name: 'roboport', x: BASE.x + 30, y: BASE.y + 30 }];

async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'round-near-')), clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** A gun turret falls at BASE, and this agent's screen shows the alert. */
async function falls(b: Board, agent: string, who: Standing, stands: ({ name: string } & Spot)[] = []) {
  await b.standing(agent, who);
  return (await b.attackLook(agent, [{ type: 'entity_destroyed', name: 'gun-turret', tick: 100, ...BASE, ...(stands.length ? { stands } : {}) }], who)).verdicts[0]!;
}
/** What the agent is told once the place has been silent long enough. */
async function after(b: Board, clock: { t: number }, agent: string, who: Standing) {
  clock.t += UNSEEN_MS + 1000;
  return (await b.attackCalls(agent, who)).map((c) => attackText(c.alert, { tick: 9999, enemies: [] }, agent, c.verdict));
}
const rounds = (lines: string[]) => lines.filter((l) => l.includes('do one round'));

test('the recorded case: robots and turrets there, so nobody is named and nobody gets a round', () => withBoard(async (b, clock) => {
  await b.standing('otto', stand(OTTO));
  await b.laserLooks('otto', lasers);
  const v = await falls(b, 'kit', stand(KIT), port);
  assert.deepEqual([v.call, v.by], [false, '']);
  assert.deepEqual(rounds(await after(b, clock, 'kit', stand(LATER))), []);
  assert.deepEqual(rounds(await after(b, clock, 'otto', stand(OTTO))), []);
}));

test('nobody there and no robots known: the agent called from far off gets the round, one not called does not', () => withBoard(async (b, clock) => {
  await b.standing('otto', stand(OTTO));
  assert.deepEqual((await falls(b, 'kit', stand(KIT))).by, 'kit');
  assert.equal(rounds(await after(b, clock, 'kit', stand(LATER))).length, 1);
  assert.deepEqual(rounds(await after(b, clock, 'otto', stand(OTTO))), []);
}));

test('robots and 8 turrets there: the one called gets its round at CALL_TILES from the place, not one tile farther', async () => {
  for (const [tiles, n] of [[CALL_TILES, 1], [CALL_TILES + 1, 0]] as const) await withBoard(async (b, clock) => {
    assert.equal((await falls(b, 'kit', stand(NEAR), port)).call, true); // no turret known yet
    await b.laserLooks('otto', lasers.slice(0, 8));
    assert.equal(rounds(await after(b, clock, 'kit', stand({ x: BASE.x - tiles, y: BASE.y }))).length, n, `${tiles} tiles`);
  });
});

test('nobody mends there: the one called gets its round also from farther than CALL_TILES', () => withBoard(async (b, clock) => {
  assert.equal((await falls(b, 'kit', stand(NEAR))).call, true);
  await b.laserLooks('otto', lasers.slice(0, 8)); // turrets, but no roboport
  assert.equal(rounds(await after(b, clock, 'kit', stand({ x: BASE.x - CALL_TILES - 1, y: BASE.y }))).length, 1);
}));

test('an agent with an open NOW order gets no round; once it has reported it, it does', async () => {
  for (const open of [true, false]) await withBoard(async (b, clock) => {
    assert.equal((await falls(b, 'kit', stand(NEAR))).call, true);
    const made = await b.postHuman('human:owner', 'kit', ['lay the line at the front']);
    assert.ok(made.ok);
    if (!open) assert.ok((await b.report(made.posted[0]!.id, 'kit', 'done', 'laid')).ok);
    assert.equal(rounds(await after(b, clock, 'kit', stand(NEAR))).length, open ? 0 : 1);
  });
});

test('a laser_strike that runs keeps the round away, also when a later note does not say so', async () => {
  // noted busy this long before the round is judged
  for (const [ago, n] of [[BUSY_KEPT_MS - 1, 0], [BUSY_KEPT_MS, 1]] as const) await withBoard(async (b, clock) => {
    assert.equal((await falls(b, 'kit', stand(NEAR))).call, true);
    clock.t += UNSEEN_MS + 1000 - ago;
    await b.standing('kit', stand(NEAR, { busy: true }));
    clock.t += ago - UNSEEN_MS - 1000;
    assert.equal(rounds(await after(b, clock, 'kit', stand(NEAR))).length, n);
  });
});

test('a loss that got no round is offered to an agent near it as a rebuild job', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers);
  await falls(b, 'kit', stand(KIT), port);
  const lost: Lost[] = [{ name: 'gun-turret', ...BASE, kind: 'ammo-turret', tick: 100 }];
  const read = async (places: Spot[]): Promise<LossRead> => ({
    tick: 200, position: NEAR, lost, hot: [], places: places.map((p) => ({ name: 'gun-turret', x: p.x, y: p.y, stands: false, ends: [] })),
  });
  const juno = lossTracker({ board: b, agent: 'juno', memory: new Memory(), read, now: () => clock.t });
  await juno.scan();
  assert.deepEqual(rounds(await after(b, clock, 'kit', stand(LATER))), []);
  clock.t += QUIET_MS;
  await b.standing('juno', stand(NEAR));
  assert.match((await juno.job()) ?? '', /gun-turret/);
}));
