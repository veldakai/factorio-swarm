// An attack on a part of the living laser bait of a strike calls nobody, all else does (bait-call.ts). The numbers are of 2026-12-26: otto's front block round
// -556, -242, and kit at home at -188, 152, called to it again and again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, type AlertKind, type Standing } from '../../src/board.ts';
import { attackText } from '../../src/fight-tool.ts';
import { nestDead, STRIKE_KEPT_MS, type StrikeNote } from '../../src/strike-note.ts';

const HIT = 'entity_under_attack', FELL = 'entity_destroyed';
const LASERS = [-239, -242, -245].flatMap((y) => [{ x: -554, y }, { x: -557, y }]);
const at: Record<string, { x: number; y: number }> = { otto: { x: -420, y: -200 }, kit: { x: -188, y: 152 }, juno: { x: -500, y: -200 }, mo: { x: -100, y: 200 } };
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
const NOBODY = { otto: false, kit: false, juno: false, mo: false };

const SUB = () => hit(7, -559, -242, 'substation', FELL);
const fall = (tick: number, i: number) => hit(tick, LASERS[i]!.x, LASERS[i]!.y, 'laser-turret', FELL);
/** How many of the four, looking at once, are called. */
const called = async (look: Parameters<typeof calls>[0], a: Alert[]) => Object.values(await calls(look, a)).filter(Boolean).length;

test('hits and single lasers destroyed on living bait call nobody, however long they go on; the verdict says why', () => world(async ({ clock, look, b }) => {
  for (let i = 0; i < 12; i++) {
    clock.t += 30_000;
    assert.deepEqual(await calls(look, [hit(100 + i), hit(100 + i, -559, -242, 'substation')]), NOBODY);
  }
  assert.deepEqual(await calls(look, [fall(500, 0), fall(500, 1), fall(500, 2)]), NOBODY, 'half is not more than half');
  const v = (await look('kit', [hit(600)])).verdicts[0]!;
  assert.equal(attackText(hit(600), { tick: 600, enemies: [] }, 'kit', v), "Attack at -554, -239: otto's laser bait block, meant to be hit; nobody goes. Keep on with your work.");
  assert.deepEqual(await b.attackCalls('kit', stand('kit')), []);
}));

test('a drill, belt or gun turret 10 tiles off calls as usual at minute 50, and a character too', async () => {
  for (const [name, x, y] of [['electric-mining-drill', -570, -242], ['transport-belt', -554, -228], ['gun-turret', -543, -239], ['character', -554, -239]] as const) await world(async ({ clock, look }) => {
    clock.t += 50 * 60_000;
    for (const n of Object.keys(at)) await look(n, []);
    assert.equal(await called(look, [hit(1, x, y, name)]), 1, name);
  });
});

test('a block that is no bait, is given up, too old or whose nest is dead is an ordinary guard', async () => {
  for (const [note, later] of [[{ bait: false }, 0], [{ given_up: 'x' }, 0], [{}, STRIKE_KEPT_MS + 1]] as const) await world(async ({ clock, look }) => {
    clock.t += later;
    for (const n of Object.keys(at)) await look(n, []);
    assert.equal(await called(look, [hit(1)]), 1, JSON.stringify(note));
  }, note);
  await world(async ({ b, look }) => {
    await nestDead(b, 'otto', { x: -600, y: -250 });
    assert.equal(await called(look, [hit(1)]), 1);
  });
});

test('an attack written down before the bait was noted is dropped, not called on', () => world(async ({ b, look, clock }) => {
  await b.strikes('otto', (book) => { book.list[0]!.given_up = 'x'; });
  assert.equal(await called(look, [hit(10)]), 1);
  await b.strikes('otto', (book) => { delete book.list[0]!.given_up; book.list[0]!.asleep = clock.t; });
  assert.deepEqual(await calls(look, [hit(20)]), NOBODY);
}));

test('one laser every 3 minutes: the fourth of six is the loss, across a restart; one call, the striker, also when he dies after it', () => world(async ({ b, clock, look }) => {
  for (let i = 0; i < 3; i++) {
    clock.t += 3 * 60_000;
    for (const n of Object.keys(at)) await b.standing(n, stand(n));
    assert.deepEqual(await calls(look, [fall(100 + i, i)]), NOBODY, `laser ${i}`);
  }
  clock.t += 3 * 60_000;
  const again = new Board(b.dir, { now: () => clock.t });
  for (const n of Object.keys(at)) await again.standing(n, stand(n));
  const see = (n: string, a: Alert[]) => again.attackLook(n, a, stand(n));
  assert.deepEqual(await calls(see, [fall(200, 3)]), { ...NOBODY, otto: true });
  const v = (await see('otto', [fall(200, 3)])).verdicts[0]!;
  assert.match(attackText(fall(200, 3), { tick: 200, enemies: [] }, 'otto', v), /^ATTACK at .* bait block of your laser_strike is lost/);
  await again.standing('otto', { ...stand('otto'), alive: false });
  for (const n of ['kit', 'juno']) assert.equal((await see(n, [fall(200, 3)])).verdicts[0]!.call, false, n);
  for (const n of ['kit', 'juno']) assert.deepEqual(await again.attackCalls(n, stand(n)), []);
  assert.equal(await called(see, [hit(900)]), 1, 'after the loss, as anywhere');
}));

test('a rebuilt laser is off the count, by a hit on it or by a look', async () => {
  for (const by of ['hit', 'look'] as const) await world(async ({ b, look }) => {
    await look('kit', [fall(100, 0), fall(100, 1), fall(100, 2)]);
    if (by === 'hit') await look('kit', [hit(200, LASERS[0]!.x, LASERS[0]!.y)]);
    else await b.laserLooks('kit', [{ ...LASERS[0]!, tick: 200, power: true }]);
    assert.deepEqual(await calls(look, [fall(300, 3)]), NOBODY, by);
    assert.deepEqual(await calls(look, [fall(400, 0)]), { ...NOBODY, otto: true }, 'it falls again');
  });
});

test('substation or roboport destroyed is the loss; with the striker dead the nearest within 150 tiles, else nobody', async () => {
  for (const a of [SUB(), hit(7, -568, -244, 'roboport', FELL)]) await world(async ({ look }) => {
    assert.deepEqual(await calls(look, [a]), { ...NOBODY, otto: true });
  });
  await world(async ({ b, look }) => {
    await b.standing('otto', { ...stand('otto'), alive: false });
    assert.deepEqual([(await look('kit', [SUB()])).verdicts[0]!.call, (await look('juno', [SUB()])).verdicts[0]!.call], [false, true]);
    await b.standing('otto', stand('otto'));
    assert.deepEqual(await b.attackCalls('otto', stand('otto')), [], 'juno was called, nobody else is');
    assert.equal((await b.attackCalls('juno', stand('juno'))).length, 1);
  });
});

test('overlapping blocks: the second one\'s substation destroyed calls, the first stays silent', () => world(async ({ b, clock, look }) => {
  const lasers = [{ x: -550, y: -239 }, { x: -550, y: -242 }];
  await b.strikes('otto', (book) => { book.list.push({ ...book.list[0]!, id: 'otto 2', seen: clock.t, box: { left_top: { x: -556, y: -246 }, right_bottom: { x: -546, y: -238 } }, lasers, poles: [{ name: 'substation', x: -546, y: -242 }] }); });
  assert.deepEqual(await calls(look, [hit(5, -550, -239), hit(5)]), NOBODY);
  assert.deepEqual(await calls(look, [hit(7, -546, -242, 'substation', FELL)]), { ...NOBODY, otto: true });
  assert.deepEqual(await calls(look, [hit(9)]), NOBODY, 'the first still lives');
}));

test('a destroyed pole of the way back is the loss, as the substation is', async () => {
  const way = { name: 'medium-electric-pole', x: -565.5, y: -230.5 };
  await world(async ({ look }) => {
    assert.deepEqual(await calls(look, [hit(5, way.x, way.y, way.name)]), NOBODY, 'a hit is silent');
    assert.deepEqual(await calls(look, [hit(7, way.x, way.y, way.name, FELL)]), { ...NOBODY, otto: true });
  }, { ways: [way] });
});

test('rebuilt without a hit and seen by a creep read: never counted up to the loss', () => world(async ({ b, look }) => {
  for (let i = 0; i < 4; i++) {
    const tick = 100 * (i + 1);
    assert.deepEqual(await calls(look, [fall(tick, i)]), NOBODY, `laser ${i}`);
    await b.laserLooks('kit', [{ ...LASERS[i]!, tick: tick + 50, power: true }]);
  }
}));

test('one pole broken and mended: one call, then silent again, and the next loss calls anew', async () => {
  const way = { name: 'medium-electric-pole', x: -565.5, y: -230.5 }, broken = (tick: number) => hit(tick, way.x, way.y, way.name, FELL);
  await world(async ({ look, b }) => {
    assert.deepEqual(await calls(look, [broken(1000)]), { ...NOBODY, otto: true });
    const first = (await look('otto', [broken(1000)])).verdicts[0]!.id;
    assert.equal((await look('juno', [hit(1500)])).verdicts[0]!.call, false, 'robots still mend it');
    for (const tick of [4700, 6000]) assert.deepEqual(await calls(look, [hit(tick)]), NOBODY, 'it lives again');
    assert.deepEqual(await b.attackCalls('juno', stand('juno')), []);
    assert.deepEqual(await calls(look, [broken(9000)]), { ...NOBODY, otto: true });
    assert.notEqual((await look('otto', [broken(9000)])).verdicts[0]!.id, first, 'a new call wakes again');
  }, { ways: [way] });
  await world(async ({ look }) => { // more than half of the lasers gone: a hit on the rest does not make it whole
    await calls(look, [0, 1, 2, 3].map((i) => fall(1000 + i, i)));
    assert.equal(await called(look, [hit(9000, LASERS[5]!.x, LASERS[5]!.y)]), 1);
  });
});
