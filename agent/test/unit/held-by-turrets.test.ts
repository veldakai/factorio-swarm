// A place enough working turrets hold calls nobody to fight, and the fight tool walks nobody before them or into a worm's reach.
// The first case is kit's on 2026-12-25: 24 laser turrets with power in rows y 201 to 212, a big worm at 15, 253 that only the team knew,
// kit without armour called to 15, 216 and dead after 10 s.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { lookAtAttack } from '../../../rig/src/attack-look.ts';
import { Board, GUARD_FALL, GUARD_FALL_MS, GUARD_LOOK_MS, GUARD_TURRETS, type AlertKind, type Standing } from '../../src/board.ts';
import { attackText, attackWatch, fightTool, notWhole, noteTurrets, standingOf } from '../../src/fight-tool.ts';
import { TeamNests, useNests } from '../../src/losses-nests.ts';
import { turretsShown, turrets as teamTurrets } from '../../src/walk-nests.ts';

const HIT = 'entity_under_attack', FELL = 'entity_destroyed', PLACE = { x: 15, y: 216 };
/** n lasers in rows of 8, 3 tiles apart: y 212 and to the north. */
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ x: 3 + 3 * (i % 8), y: 212 - 3 * Math.floor(i / 8) }));
const lasers = (n: number, power = true, tick = 1) => rows(n).map((p) => ({ ...p, tick, power }));
const NAMES = ['kit', 'juno', 'otto'];
const stand = (i: number, o: Partial<Standing> = {}): Standing => ({ x: 15 + 20 * i, y: 170, alive: true, armed: true, armour: true, health: 1, ...o });
type Clock = { t: number };
async function withBoard(f: (b: Board, clock: Clock, dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-')), clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock, dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** One look of all three at the same alert. */
async function calls(b: Board, name: string, type: AlertKind, tick: number, at = PLACE, o: Partial<Standing> = {}) {
  for (const [i, n] of NAMES.entries()) await b.standing(n, stand(i, o));
  return Promise.all(NAMES.map(async (n, i) => (await b.attackLook(n, [{ type, name, tick, ...at }], stand(i, o))).verdicts[0]!));
}
const called = (v: { call: boolean }[]) => v.filter((x) => x.call).length;

test('24 lasers with power hold the place: three agents look at once, nobody is called, one line, also when the odd turret falls', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(24));
  const v = await calls(b, 'laser-turret', HIT, 100);
  assert.deepEqual(v.map((x) => [x.call, x.by, x.nobody, x.guns]), NAMES.map(() => [false, '', 'held', 24]));
  assert.equal(attackText({ type: HIT, name: 'laser-turret', ...PLACE, tick: 100 }, { tick: 100, enemies: [] }, 'kit', v[0]), 'Attack at 15, 216: held by 24 turrets. Keep on with your work.');
  for (let i = 1; i <= GUARD_FALL; i++) {
    clock.t += 3000;
    assert.equal(called(await calls(b, 'laser-turret', FELL, 100 + i * 180, rows(24)[i]!)), 0);
  }
  clock.t += 3000;
  assert.equal(called(await calls(b, 'construction-robot', FELL, 700)), 0);
  assert.equal(await b.heldBy('kit', PLACE), 22);
  clock.t += 20_000; // over: nobody owes a round there, the robots put them up
  assert.deepEqual((await b.attackCalls('kit', stand(0))).length, 0);
}));

test('the line falls: one agent is called within 10 s, not three', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(24));
  assert.equal(called(await calls(b, 'laser-turret', HIT, 100)), 0);
  const from = clock.t;
  let got: { call: boolean }[] = [], tick = 100;
  for (let i = 0; i < 24 && !called(got); i++) { clock.t += 1000; tick += 60; got = await calls(b, 'laser-turret', FELL, tick, rows(24)[i]!); }
  assert.equal(called(got), 1);
  assert.ok(clock.t - from <= 10_000, String(clock.t - from));
  assert.equal(await b.heldBy('kit', PLACE), undefined);
  for (let i = 0; i < 3; i++) { clock.t += 3000; assert.ok(called(await calls(b, 'laser-turret', FELL, tick)) <= 1); } // kit stands on its way
}));

test('a dozen fallen turrets, one a minute and put up again: nobody is called', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(24));
  let tick = 100;
  for (let i = 0; i < 12; i++) {
    clock.t += GUARD_FALL_MS / 2 + 1000; tick += 4000;
    assert.equal(called(await calls(b, 'laser-turret', FELL, tick, rows(24)[i]!)), 0, String(i));
    await b.laserLooks('otto', [{ ...rows(24)[i]!, tick: tick + 60, power: true }]); // put up again
  }
}));

test('eight hold, seven do not; more enemies than they can beat, and a machine that falls, call one', async () => {
  for (const [n, held] of [[GUARD_TURRETS, true], [GUARD_TURRETS - 1, false]] as const) await withBoard(async (b) => {
    await b.laserLooks('otto', lasers(n));
    assert.equal(called(await calls(b, 'laser-turret', HIT, 100)), held ? 0 : 1, String(n));
  });
  await withBoard(async (b) => {
    await b.laserLooks('otto', lasers(8));
    assert.equal(called(await calls(b, 'laser-turret', HIT, 100, PLACE, { x: 15, y: 200, enemies: 30, foes: true, worth: 300 })), 1);
  });
  await withBoard(async (b) => {
    await b.laserLooks('otto', lasers(24));
    assert.equal(called(await calls(b, 'assembling-machine-2', FELL, 100)), 1);
  });
});

test('guns: enough magazines hold, empty ones do not', async () => {
  for (const [ammo, n] of [[20, 0], [0, 1]] as const) await withBoard(async (b) => {
    await b.turretLooks('otto', rows(16).map((p) => ({ ...p, ammo, tick: 1 })));
    assert.equal(called(await calls(b, 'gun-turret', HIT, 100)), n, `${ammo} magazines`);
  });
});

test('a character hit inside the reach of the turrets calls nobody, one hit where none reaches calls one', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(24));
  assert.equal(called(await calls(b, 'character', HIT, 100)), 0);
  clock.t += 1000;
  assert.equal(called(await calls(b, 'character', HIT, 160, { x: 15, y: 237 })), 1); // the same attack, over 24 tiles before the rows
}));

test('turrets seen empty or under half health by one who stands there are none that work', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(9));
  for (const [weak, held] of [[1, true], [2, false]] as const) {
    await calls(b, 'laser-turret', HIT, 100 + 60 * weak);
    clock.t += 1000;
    await b.standing('otto', stand(2, { x: 15, y: 205, weak: rows(9).slice(0, weak) }));
    const v = (await b.attackLook('kit', [{ type: HIT, name: 'laser-turret', tick: 130 + 60 * weak, ...PLACE }], stand(0))).verdicts[0]!;
    assert.equal(v.nobody === 'held', held, String(weak));
  }
}));

test('power gone: seen on a screen or on the map, one is called', async () => {
  await withBoard(async (b, clock) => {
    await b.laserLooks('otto', lasers(24));
    assert.equal(called(await calls(b, 'laser-turret', HIT, 100)), 0);
    clock.t += 3000;
    await b.placeSeen('kit', PLACE, { enemies: 3, worth: 30, loaded: [], weak: [], tick: 200, lasers: rows(24).map((p) => ({ ...p, power: false })) });
    assert.equal(called(await calls(b, 'laser-turret', HIT, 280)), 1);
  });
});

test('nobody has seen the lasers lately: the nearest looks on the map, the others do not', () => withBoard(async (b, clock) => {
  await b.laserLooks('otto', lasers(24));
  clock.t += GUARD_LOOK_MS + 1;
  assert.deepEqual((await calls(b, 'laser-turret', HIT, 100)).map((v) => [v.call, !!v.look]), [[false, true], [false, false], [false, false]]);
}));

test('no turrets: one is called; a call to lasers nobody has noted is looked at on the map first, and dropped when they hold', () => withBoard(async (b, clock) => {
  assert.equal(called(await calls(b, 'assembling-machine-1', HIT, 100, { x: 120, y: 170 })), 1);
  clock.t += 200_000;
  const v = await calls(b, 'laser-turret', HIT, 20_000);
  assert.deepEqual(v.map((x) => [x.call, !!x.look]), [[true, true], [false, false], [false, false]]);
  assert.equal(await b.placeSeen('kit', PLACE, { enemies: 3, worth: 30, loaded: rows(24), weak: [], tick: 20_100, lasers: rows(24).map((p) => ({ ...p, power: true })) }), 'held');
  assert.equal(called(await calls(b, 'laser-turret', HIT, 20_200)), 0);
}));

test('asked for help, or a place far from the turrets: called as ever', () => withBoard(async (b) => {
  await b.laserLooks('otto', lasers(24));
  assert.equal(called(await calls(b, 'boiler', HIT, 100, { x: 15, y: 300 })), 1);
}));

test('an agent without armour, hurt or just back is not sent while another is whole; with nobody whole the nearest goes', () => withBoard(async (b, clock) => {
  for (const [i, o] of [{ armour: false }, { health: 0.8 }, {}].entries()) await b.standing(NAMES[i]!, stand(i, o));
  assert.equal((await b.answerAttack('kit', { ...PLACE, name: 'boiler', tick: 100 }, HIT, stand(0, { armour: false }))).by, 'otto');
  clock.t += 200_000;
  for (const [i, n] of NAMES.entries()) await b.standing(n, stand(i, { armour: false }));
  assert.equal((await b.answerAttack('kit', { ...PLACE, name: 'boiler', tick: 20_000 }, HIT, stand(0, { armour: false }))).by, 'kit');
}));

test('notWhole: at the boundary', () => {
  const c = { tick: 10_000, health: 250, maxHealth: 250, armour: 'heavy-armor' };
  assert.equal(notWhole(c), undefined);
  assert.match(notWhole({ ...c, armour: null })!, /no armour/);
  assert.equal(notWhole({ ...c, health: 237.5 }), undefined);
  assert.match(notWhole({ ...c, health: 237 })!, /health is 237 of 250/);
  assert.match(notWhole(c, { tick: 6000, respawnS: 10 })!, /a moment ago/);
  assert.equal(notWhole(c, { tick: 5800, respawnS: 10 }), undefined);
});

// ----- the fight tool -----

type World = { r: { ok: boolean; reason: string; advice?: string }; south: number; walks: number };
/** kit at 15, 190; the lasers in kit's own memory or not; the team knows a big worm at 15, 253. */
async function fightAt(b: Board | undefined, o: { at?: { x: number; y: number }; armour?: string | null; health?: number; guns?: number; worm?: boolean; dir: string; from?: { x: number; y: number } }): Promise<World> {
  const memory = new Memory(), none = async () => ({ ok: true });
  const c = { tick: 10_000, position: { ...(o.from ?? { x: 15, y: 190 }) }, half: { x: 30, y: 17 }, health: o.health ?? 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 10, loadedSlot: 1, selectedSlot: 1, spare: 200, armour: o.armour === undefined ? 'heavy-armor' : o.armour, enemies: [], turrets: [], friends: [], alerts: [] } as unknown as Combat;
  const board = b ?? new Board(o.dir);
  useNests(memory, board, 'kit');
  if (o.worm !== false) new TeamNests(o.dir).saw([{ x: 15, y: 253, worm: true, name: 'big-worm-turret' }], 5000);
  noteTurrets(memory, { tick: 9000, turrets: rows(o.guns ?? 24).map((p) => ({ ...p, loaded: true, laser: true })) });
  if (b) attackWatch(async () => c, memory, Date.now, { board: b, agent: 'kit' });
  let south = c.position.y, walks = 0;
  const hands = {
    looks: { memory, changed: () => {}, map: async () => ({ ok: false }), combat: async () => c }, name: 'kit',
    bridge: { raw: async () => ({ ok: true, result: JSON.stringify(c) }) },
    self: async () => ({ tick: c.tick, position: c.position }), key: none, tap: none, releaseAll: none, closeMap: none, closeGui: none, wheel: none, moveMouse: none,
    walkTo: async (to: { x: number; y: number }) => { walks++; c.position = { ...to }; south = Math.max(south, to.y); return { ok: true }; },
    view: async () => ({ position: c.position, zoom: 1, density: 1, render_mode: 'game' }), toScreen: (p: object) => p,
  } as never;
  const end = new AbortController(), stop = setTimeout(() => end.abort(new Error('enough')), 8000);
  try { return { r: await fightTool().run(hands, { ...(o.at ?? PLACE), max_seconds: 10 }, { signal: end.signal } as never) as never, south, walks }; } finally { clearTimeout(stop); }
}

test('the fight tool at a place the board says is held: ok, no walk', () => withBoard(async (b, _clock, dir) => {
  await b.laserLooks('otto', lasers(24));
  await calls(b, 'laser-turret', HIT, 100);
  const { r, walks } = await fightAt(b, { dir, armour: null });
  assert.deepEqual([r.ok, walks], [true, 0]);
  assert.match(r.reason, /^held by 24 turrets at 15, 216: not walked there/);
}));

test('not held by the board: it stands behind the lasers, out of reach of the worm the team knows, and stays there', () => withBoard(async (_b, _clock, dir) => {
  const { r, south, walks } = await fightAt(undefined, { dir });
  assert.ok(walks > 0 && south <= 212, `${south} ${r.reason}`);
  assert.equal(r.ok, true, r.reason);
}));

test('no turret out of the worm\'s reach: refused, no walk, and the worm is named', () => withBoard(async (_b, _clock, dir) => {
  const { r, walks } = await fightAt(undefined, { dir, guns: 0 });
  assert.deepEqual([r.ok, walks], [false, 0]);
  assert.match(r.reason, /a worm reaches that place/);
  assert.match(r.advice!, /big-worm at 15, 253 reaches 38 tiles/);
}));

test('the reach plus 3 tiles: at 41 refused, beyond it walked to', () => withBoard(async (_b, _clock, dir) => {
  assert.equal((await fightAt(undefined, { dir, guns: 0, at: { x: 15, y: 212.5 } })).walks, 0);
  assert.ok((await fightAt(undefined, { dir, guns: 0, at: { x: 15, y: 211.5 } })).walks > 0);
}));

test('no worm: without armour or hurt it never goes before the turrets, whole it does', () => withBoard(async (_b, _clock, dir) => {
  const before = { x: 15, y: 235 };
  for (const o of [{ armour: null }, { health: 200 }]) {
    const { south, walks } = await fightAt(undefined, { dir, worm: false, at: before, ...o });
    assert.ok(walks > 0 && south <= 212, String(south));
  }
  assert.ok((await fightAt(undefined, { dir, worm: false, at: before })).south > 225);
  const far = await fightAt(undefined, { dir, worm: false, at: { x: 15, y: 262 }, armour: null }); // no turret within 40 tiles
  assert.deepEqual([far.r.ok, far.walks], [false, 0]);
  assert.match(far.r.reason, /you wear no armour, and 15, 262 lies before the turrets/);
}));

// ----- what the screen and the map tell -----

test('lasers on a screen are noted for the team, with power or without, and one that is missing is gone; no magazine notes', () => withBoard(async (b) => {
  const memory = new Memory();
  useNests(memory, b, 'kit');
  const c = { tick: 100, position: { x: 0, y: 0 }, half: { x: 30, y: 17 }, turrets: [{ x: 2, y: 0, laser: true, loaded: true }, { x: 5, y: 0, laser: true, loaded: true }, { x: 8, y: 0, laser: true, loaded: false }] };
  await turretsShown(memory, c, 1);
  assert.deepEqual(await teamTurrets(memory), [{ x: 2, y: 0 }, { x: 5, y: 0 }]);
  await turretsShown(memory, { ...c, tick: 200, turrets: c.turrets.slice(1) }, 100_000);
  assert.deepEqual(await teamTurrets(memory), [{ x: 5, y: 0 }]);
  assert.deepEqual(await b.turretLooks('kit', []), []);
}));

test('the map look says which turrets need power and whether they have it', async () => {
  const c = { tick: 7, sight: true, enemies: [], turrets: [{ x: 0, y: 0, loaded: true, laser: true, health: 1 }, { x: 3, y: 0, loaded: false, laser: true, health: 1 }, { x: 6, y: 0, loaded: true, health: 1 }] };
  const look = await lookAtAttack({ looks: { map: async () => ({ ok: true }), combat: async () => c }, closeMap: async () => ({}) } as never, { x: 0, y: 0 });
  assert.deepEqual([look!.loaded, look!.lasers, look!.tick], [[{ x: 0, y: 0 }, { x: 6, y: 0 }], [{ x: 0, y: 0, power: true }, { x: 3, y: 0, power: false }], 7]);
});

test('an agent bitten at a held place: what it says of itself stands, and the self-defence is asked by its own screen, not by the board', () => withBoard(async (b) => {
  await b.laserLooks('otto', lasers(24));
  const me = standingOf({ tick: 100, position: { x: 15, y: 205 }, health: 200, maxHealth: 250, gun: 'submachine-gun', magazines: 10, spare: 0, loadedSlot: 1, armour: null, enemies: [{ name: 'medium-biter', kind: 'unit', count: 1, distance: 2, nearest: { x: 15, y: 207 } }], turrets: [] } as never, true);
  assert.deepEqual([me.armour, me.fighting, me.foes], [false, true, true]);
  for (const [i, n] of NAMES.entries()) await b.standing(n, stand(i));
  assert.equal((await b.attackLook('kit', [{ type: HIT, name: 'character', x: 15, y: 205, tick: 100 }], me)).verdicts[0]!.call, false);
}));
