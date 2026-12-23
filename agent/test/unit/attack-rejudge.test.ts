// A written-off place never suppresses a defence that is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ATTACK_TTL_MS, Board, FURNACE_WORKED_TICKS, WORKS_MAX, WORKS_TTL_MS, type AttackVerdict } from '../../src/board.ts';
import { stockOf, Stocks } from '../../src/stocks.ts';
import { Memory } from '../../../rig/src/memory.ts';

type E = { name: string; x: number; y: number; worked?: number };
const e = (name: string, x: number, y: number, worked?: number): E => ({ name, x, y, ...(worked === undefined ? {} : { worked }) });
const TICK = 500_000;

async function withBoard(f: (b: Board) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rejudge-'));
  try { await f(new Board(dir, { now: () => 1_000_000 })); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** One agent near the place gets one alert. */
async function hit(b: Board, at: E, stands: E[], tick = TICK): Promise<AttackVerdict> {
  const me = { x: at.x + 60, y: at.y, alive: true, armed: true };
  await b.standing('juno', me);
  return b.answerAttack('juno', { x: at.x, y: at.y, name: at.name, tick, stands }, 'entity_destroyed', me);
}
const belts = (x: number, y: number) => [e('transport-belt', x, y), e('transport-belt', x + 1, y)];

for (const [what, centre, thing] of [['furnace', [133, 143], e('stone-furnace', 165, 143)], ['pumpjack', [-308, 265], e('pumpjack', -308, 297)]] as const) {
  test(`a ${what} hit 32 tiles from a written-off place calls the nearest at once`, () => withBoard(async (b) => {
    const [x, y] = centre;
    assert.equal((await hit(b, e('transport-belt', x, y), belts(x, y))).nobody, 'bare');
    const v = await hit(b, thing, belts(x, y), TICK + 60);
    assert.deepEqual([v.call, v.by], [true, 'juno']);
  }));
}

test('something working within 25 tiles of a new hit ends the write-off, though 32 from the centre', () => withBoard(async (b) => {
  assert.equal((await hit(b, e('transport-belt', -308, 265), belts(-308, 265))).nobody, 'bare');
  assert.equal((await hit(b, e('transport-belt', -308, 283), [e('pumpjack', -308, 297)], TICK + 60)).call, true);
}));

test('a loss 20 tiles from production stays listed though the written-off centre is farther', () => withBoard(async (b) => {
  await hit(b, e('transport-belt', 0, 0), belts(0, 0));
  await b.losses('juno', (book) => {
    for (const x of [20, -10]) book.list.push({ name: 'gun-turret', kind: 'ammo-turret', x, y: 0, at: 1 } as never);
    book.list.push({ name: 'burner-mining-drill', kind: 'mining-drill', x: 40, y: 0, at: 1, done: false } as never);
  });
  const listed = await b.losses('juno', (book) => book.list.filter((l) => !l.lone && l.kind === 'ammo-turret').map((l) => l.x));
  assert.deepEqual(listed, [20]);
}));

test('the lone turret at -285,265 guards the pumpjacks at -300,297; three turrets guard what is 45 from one', () => withBoard(async (b) => {
  await b.turretLooks('juno', [{ x: -285, y: 265, ammo: 5, tick: 1 }]);
  assert.equal((await hit(b, e('gun-turret', -285, 265), [e('pumpjack', -300, 297)])).call, true);
}));

test('three turrets: a drill 44 tiles from one keeps the place', () => withBoard(async (b) => {
  const turrets = [e('gun-turret', 0, 0), e('gun-turret', 4, 0), e('gun-turret', 8, 0)];
  assert.equal((await hit(b, turrets[0]!, [...turrets, e('burner-mining-drill', 52, 0)])).call, true);
}));

test('a furnace counts when seen working within 30 minutes, to the tick', async () => {
  for (const [worked, off] of [[TICK - FURNACE_WORKED_TICKS, false], [TICK - FURNACE_WORKED_TICKS - 1, true], [undefined, true]] as const) {
    await withBoard(async (b) => assert.equal((await hit(b, e('transport-belt', 0, 0), [...belts(0, 0), e('stone-furnace', 5, 5, worked)])).nobody === 'bare', off));
  }
});

const PROTECTED: [number, number, E][] = [
  [0, -74, e('steam-engine', 0, -60)], [0, -85, e('boiler', 0, -60)],
  [-8, 189, e('assembling-machine-1', -8, 184)], [20, 195, e('assembling-machine-1', 20, 184)],
  [40, 166, e('assembling-machine-1', 44, 170)], [56, 180, e('stone-furnace', 52, 176, TICK)],
  [64, 101, e('electric-mining-drill', 68, 104)], [80, 106, e('lab', 76, 104)],
  [-244, 96, e('electric-mining-drill', -244, 110)], [-244, 108, e('electric-mining-drill', -244, 110)],
  [-308, 265, e('pumpjack', -300, 297)], [-285, 265, e('pumpjack', -300, 297)], [-285, 304, e('pumpjack', -300, 297)],
  [94, -29, e('burner-mining-drill', 98, -26)], [100, -24, e('burner-mining-drill', 98, -26)],
  [94, 42, e('burner-mining-drill', 96, 44)], [98, 46, e('burner-mining-drill', 96, 44)],
  [-214, 122, e('electric-mining-drill', -210, 122)],
];
test('protected places are not written off', async () => {
  for (const [x, y, thing] of PROTECTED) {
    await withBoard(async (b) => assert.equal((await hit(b, e('gun-turret', x, y), [e('gun-turret', x, y), e('gun-turret', x + 2, y), thing])).call, true, `${x},${y}`));
  }
});

test('129..145,128..143 with an idle furnace, and -36,-152, are still written off', async () => {
  for (const [x, y, stands] of [[129, 128, [e('stone-furnace', 139, 136), ...belts(133, 133)]], [145, 143, [e('stone-furnace', 139, 136), ...belts(133, 133)]], [-36, -152, belts(-36, -150)]] as const) {
    await withBoard(async (b) => assert.equal((await hit(b, e('gun-turret', x, y), [e('gun-turret', x, y), ...stands])).nobody, 'bare', `${x},${y}`));
  }
});

test('a chest behind the agent is on the way only with a detour of at most 60 tiles', () => {
  const s = new Stocks({ agent: 'a', memory: new Memory(), tick: async () => 0 });
  const pick = (x: number) => !!s.nearest([stockOf('iron-chest', { x, y: 0 }, [{ name: 'firearm-magazine', count: 100 }], 1)], ['firearm-magazine'], { x: 0, y: 0 }, { to: { x: 200, y: 0 }, attacks: [{ x: 200, y: 0 }] });
  assert.deepEqual([pick(-30), pick(-31)], [true, false]);
});

/** A board with a clock: kit reports what it remembers at a hit, then the attack is long forgotten. */
async function later(f: (b: Board, call: () => Promise<AttackVerdict>, pass: (ms: number) => void) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'works-'));
  let now = 1_000_000;
  try {
    const b = new Board(dir, { now: () => now });
    await hit(b, e('gun-turret', -308, 265), [e('pumpjack', -300, 297)]);
    now += ATTACK_TTL_MS;
    await f(b, () => hit(b, e('gun-turret', -308, 265), [e('gun-turret', -308, 265)], TICK + 60_000), (ms) => { now += ms; });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('pumpjacks only an earlier report knew keep the place', () => later(async (_b, call) => assert.equal((await call()).call, true)));

test('a remembered thing is dropped when taken down, destroyed or older than 6 hours', async () => {
  await later(async (b, call) => { await b.noted('kit', 'touch', { act: 'mine', entity: 'pumpjack', x: -300, y: 297 }); assert.equal((await call()).nobody, 'bare'); });
  await later(async (b, call, pass) => {
    await hit(b, e('pumpjack', -300, 297), [], TICK + 60);
    pass(ATTACK_TTL_MS);
    assert.equal((await call()).nobody, 'bare');
  });
  await later(async (_b, call, pass) => { pass(WORKS_TTL_MS - ATTACK_TTL_MS); assert.equal((await call()).call, true); });
  await later(async (_b, call, pass) => { pass(WORKS_TTL_MS - ATTACK_TTL_MS + 1); assert.equal((await call()).nobody, 'bare'); });
});

test('what is remembered stays a few kilobytes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'works-'));
  try {
    const b = new Board(dir, { now: () => 1_000_000 });
    for (let i = 0; i < 60; i++) await hit(b, e('transport-belt', i * 200, 0), Array.from({ length: 20 }, (_, k) => e('electric-mining-drill', i * 200 + k, 3)), TICK + i);
    const { works } = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as { works: Record<string, number> };
    assert.equal(Object.keys(works).length, WORKS_MAX);
    assert.ok(JSON.stringify(works).length < 6000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
