// An attack on the laser block of a strike, bait, calls nobody (bait-call.ts). The numbers are of 2026-12-26: otto's front block round
// -556, -242, and kit at home at -188, 152, called to it again and again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, type AlertKind, type Standing } from '../../src/board.ts';
import { attackText } from '../../src/fight-tool.ts';
import { STRIKE_KEPT_MS, type StrikeNote } from '../../src/strike-note.ts';

const HIT = 'entity_under_attack', FELL = 'entity_destroyed';
const LASERS = [-239, -242, -245].flatMap((y) => [{ x: -554, y }, { x: -557, y }]);
const at: Record<string, { x: number; y: number }> = { otto: { x: -420, y: -200 }, kit: { x: -188, y: 152 }, juno: { x: -500, y: -200 } };
const stand = (n: string): Standing => ({ ...at[n]!, alive: true, armed: true, armour: true, health: 1 });
type Alert = { type: AlertKind; name: string; x: number; y: number; tick: number };
const hit = (tick: number, x = -554, y = -239, name = 'laser-turret', type: AlertKind = HIT): Alert => ({ type, name, x, y, tick });

async function world(f: (w: { b: Board; clock: { t: number }; look: (n: string, a: Alert[]) => Promise<Awaited<ReturnType<Board['attackLook']>>> }) => Promise<void>, note: Partial<StrikeNote> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bait-')), clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t });
    await b.strikes('otto', (book) => { book.list.push({ id: 'otto 1', by: 'otto', pid: 1, tick: 1, seen: clock.t, asleep: clock.t, holds: true, bait: true,
      box: { left_top: { x: -560, y: -246 }, right_bottom: { x: -553, y: -238 } }, lasers: LASERS, poles: [{ name: 'substation', x: -559, y: -242 }], ways: [], ...note }); });
    for (const n of Object.keys(at)) await b.standing(n, stand(n));
    await f({ b, clock, look: (n, a) => b.attackLook(n, a, stand(n)) });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const calls = async (look: (n: string, a: Alert[]) => Promise<Awaited<ReturnType<Board['attackLook']>>>, a: Alert[]) =>
  Object.fromEntries(await Promise.all(Object.keys(at).map(async (n) => [n, (await look(n, a)).verdicts.some((v) => v.call)] as const)));
const NOBODY = { otto: false, kit: false, juno: false };

test('hits and single turrets destroyed on a standing block call nobody, however long they go on; the verdict says why', () => world(async ({ clock, look, b }) => {
  for (let i = 0; i < 12; i++) {
    clock.t += 30_000;
    assert.deepEqual(await calls(look, [hit(100 + i), hit(100 + i, -564, -235)]), NOBODY);
  }
  assert.deepEqual(await calls(look, [hit(500, -554, -239, 'laser-turret', FELL), hit(500, -557, -239, 'laser-turret', FELL), hit(500, -554, -242, 'laser-turret', FELL)]), NOBODY, 'half is not more than half');
  const v = (await look('kit', [hit(600)])).verdicts[0]!;
  assert.equal(attackText(hit(600), { tick: 600, enemies: [] }, 'kit', v), "Attack at -554, -239: otto's laser bait block, meant to be hit; nobody goes. Keep on with your work.");
  assert.deepEqual((await b.attackCalls('kit', stand('kit'))), []);
}));

test('an attack written down before the block stood is dropped, not called on', () => world(async ({ b, look, clock }) => {
  await b.strikes('otto', (book) => { book.list[0]!.given_up = 'x'; });
  assert.equal((await calls(look, [hit(10)])).juno, true, 'no standing block: an attack as any');
  await b.strikes('otto', (book) => { delete book.list[0]!.given_up; book.list[0]!.asleep = clock.t; });
  assert.deepEqual(await calls(look, [hit(20)]), NOBODY);
}));

test('outside the block and 15 tiles, after an hour, or a character hit there: an attack as anywhere', async () => {
  for (const [a, later] of [[hit(1, -576, -242), 0], [hit(1), STRIKE_KEPT_MS + 1], [hit(1, -554, -239, 'character'), 0]] as const) await world(async ({ clock, look }) => {
    clock.t += later;
    for (const n of Object.keys(at)) await look(n, []);
    for (const n of Object.keys(at)) await look(n, [a]);
    assert.ok(Object.values(await calls(look, [a])).some(Boolean), `${a.name} at ${a.x} after ${later}`);
  });
});

test('the block lost calls the striker once: substation or roboport destroyed, or more than half the turrets within 2 minutes', async () => {
  for (const a of [[hit(7, -559, -242, 'substation', FELL)], [hit(7, -568, -244, 'roboport', FELL)], LASERS.slice(0, 4).map((p) => hit(7, p.x, p.y, 'laser-turret', FELL))]) await world(async ({ look }) => {
    assert.deepEqual(await calls(look, a), { ...NOBODY, otto: true });
    const v = (await look('otto', a)).verdicts[0]!;
    assert.match(attackText(a[0]!, { tick: 7, enemies: [] }, 'otto', v), /^ATTACK at .* bait block of your laser_strike is lost/);
    assert.equal(v.id, (await look('otto', [hit(9)])).verdicts[0]!.id, 'the same call, so told once');
    assert.equal((await look('kit', a)).verdicts[0]!.call, false);
  });
  await world(async ({ look, clock }) => {
    await look('kit', LASERS.slice(0, 3).map((p) => hit(7, p.x, p.y, 'laser-turret', FELL)));
    clock.t += 2 * 60_000 + 1;
    assert.deepEqual(await calls(look, [hit(9000, -557, -245, 'laser-turret', FELL)]), NOBODY, 'the first three are older than 2 minutes');
  });
});

test('a lost block whose striker is gone calls only one nearer than 150 tiles; the striker who has no alert of it is told', () => world(async ({ b, look }) => {
  await b.standing('otto', { ...stand('otto'), alive: false });
  const a = [hit(7, -559, -242, 'substation', FELL)];
  assert.deepEqual([(await look('kit', a)).verdicts[0]!.call, (await look('juno', a)).verdicts[0]!.call], [false, true]);
  assert.equal((await b.attackCalls('otto', stand('otto'))).length, 1);
}));
