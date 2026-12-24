// Unit: how the fight tool ends when the attack is over, and that nothing else is taken for that: fresh damage, another attack, an enemy
// on the screen, a chat line, a stop of the run, the time limit, low health. A real Board, attackWatch and fight routine; the hands are a fake that walks.
import '../../../rig/test/unit/skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { Cancelled } from '../../../rig/src/cancel.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, OVER_MS, STILL_HIT_MS, UNSEEN_MS } from '../../src/board.ts';
import { attackWatch, fightTool, HIT_TICKS, NEW_ALERT_TICKS, overResult, OVER_TICKS } from '../../src/fight-tool.ts';
import { callTool } from '../../src/loop.ts';
import { sleep } from './helpers.ts';

const PLACE = { x: 0, y: -85 };
const TICK = 10_000;
const alert = (o: Partial<Alert> = {}): Alert => ({ type: 'entity_destroyed', name: 'gun-turret', ...PLACE, tick: TICK, ...o });
const biters = { name: 'small-biter', kind: 'unit', count: 2, nearest: { x: 300, y: 0 }, distance: 30 };
type Result = { ok: boolean; reason: string; advice?: string; interrupted?: string; enemies_seen: object; enemies_left: number };

/** juno, 200 tiles from the place, was called to it: two turrets fell, and mira is farther. */
async function called(f: (w: { body: { alive: boolean }; b: Board; clock: { t: number }; screen: Combat; watch: ReturnType<typeof attackWatch>; hands: never }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fight-over-')), clock = { t: 1_000_000 }, b = new Board(dir, { now: () => clock.t });
  try {
    const memory = new Memory();
    const screen: Combat = { tick: TICK, position: { x: 200, y: -85 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 12, loadedSlot: 1, selectedSlot: 1, spare: 30, armour: null, enemies: [], turrets: [], friends: [], alerts: [alert(), alert({ x: 4 })] } as Combat;
    let reads = 0;
    const watch = attackWatch(async () => structuredClone(screen), memory, () => (reads += 5000), { board: b, agent: 'juno' });
    await b.standing('mira', { x: -205, y: -85, alive: true, armed: true });
    assert.match((await watch.line())!, /^ATTACK at 0, -85: .*You are the nearest and answer it/);
    const none = async () => ({ ok: true }), body = { alive: true };
    const hands = {
      life: async () => ({ alive: body.alive, body: body.alive ? 1 : null }), looks: { memory, changed: () => {}, map: async () => ({ ok: false }) }, name: 'juno', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(screen) }) },
      self: async () => ({ tick: screen.tick }), key: none, tap: none, releaseAll: none, closeMap: none, closeGui: none, wheel: none, moveMouse: none,
      walkTo: async (to: { x: number; y: number }) => {
        await sleep(200);
        const p = screen.position, d = Math.hypot(to.x - p.x, to.y - p.y), k = Math.min(1, 8 / (d || 1));
        screen.position = { x: p.x + (to.x - p.x) * k, y: p.y + (to.y - p.y) * k };
        return { ok: true };
      },
      view: async () => ({ position: screen.position, zoom: 1, density: 1, render_mode: 'game' }), toScreen: (p: object) => p,
    } as never;
    await f({ body, b, clock, screen, watch, hands });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const run = async (hands: never, o: { chat?: () => Promise<boolean>; limitMs?: number; signals?: AbortSignal[]; at?: { x: number; y: number }; seconds?: number } = {}) =>
  (await callTool(fightTool(o.chat), hands, { ...(o.at ?? PLACE), max_seconds: o.seconds ?? 30 }, { limitMs: o.limitMs ?? 40_000, ...(o.signals ? { signals: o.signals } : {}) })).result as unknown as Result;
/** STILL_HIT_MS after the last damage somebody sees the place on the map and no enemy there: the board takes the attack for over at once. */
const quiet = (b: Board, clock: { t: number }) => { clock.t += STILL_HIT_MS; return b.placeSeen('kit', PLACE, { enemies: 0, worth: 0, loaded: [], weak: [] }); };

test('over on the way: ok, with what was seen, health, magazines and the turrets lost; the next line is no new call', () => called(async ({ b, clock, screen, watch, hands }) => {
  screen.alerts.push(alert({ x: 500 })); // another place
  screen.tick = TICK + NEW_ALERT_TICKS + 1; // no news any more, still listed
  await quiet(b, clock);
  clock.t += OVER_MS;
  const r = await run(hands);
  assert.deepEqual([r.ok, r.interrupted, r.reason], [true, undefined, 'attack over: nothing left to fight here; you stand at 160, -85, a walk_to from here goes round known nests by itself. Enemies seen: none. Health 250 of 250, 42 magazines left.\nTurrets lost there: gun-turret at 0, -85; gun-turret at 4, -85.']);
  assert.equal(r.advice, 'The attack there is over: do one round there (rebuild what fell, repair, magazines into the turrets), then go back to your order.'); // turrets fell
  assert.match((await watch.line())!, /^The attack at 0, -85 is over/);
}));

test('all fell and nothing is hit any more: not over while it goes there, 25 biters may stand in the ruins', () => called(async ({ clock, screen, watch, hands }) => {
  screen.alerts = []; screen.tick = TICK + NEW_ALERT_TICKS + 1;
  clock.t += OVER_MS;
  assert.equal(await watch.line(), undefined);
  assert.match((await run(hands)).reason, /^no enemy on screen any more; you stand at 8, -85/); // it went there and saw
}));

for (const [age, over] of [[OVER_TICKS - 1, false], [OVER_TICKS, true]] as const) {
  test(`seen quiet, the last damage ${age} ticks ago: ${over ? 'over' : 'not over, the fight goes on to the place'}`, () => called(async ({ b, clock, screen, hands }) => {
    await quiet(b, clock);
    screen.tick = TICK + age;
    const r = await run(hands);
    assert.equal(r.ok, true);
    assert.match(r.reason, over ? /^attack over/ : /^no enemy on screen any more(;|$)/);
  }));
}

test('turrets that fired 5 s ago are no attack going on: live, their alert kept the walk up for 10 s', () => called(async ({ b, clock, screen, hands }) => {
  await quiet(b, clock);
  screen.tick = TICK + 3 * OVER_TICKS;
  screen.alerts = [alert({ type: 'turret_fire', tick: screen.tick - HIT_TICKS })];
  assert.match((await run(hands)).reason, /^attack over/);
}));

for (const [age, over] of [[HIT_TICKS - 1, false], [HIT_TICKS, true]] as const) test(`a damage alert still listed, its last hit ${age} ticks ago: ${over ? 'no damage any more' : 'an attack going on'}`, () => called(async ({ b, clock, screen, watch, hands }) => {
  screen.tick = TICK + OVER_TICKS / 2; clock.t += OVER_TICKS / 2 / 0.06;
  screen.alerts = [alert({ type: 'entity_under_attack', tick: screen.tick })];
  await watch.line(); // the board hears of the hit
  screen.tick += age; clock.t += age / 0.06;
  await b.placeSeen('kit', PLACE, { enemies: 0, worth: 0, loaded: [], weak: [] });
  assert.match((await run(hands)).reason, over ? /^attack over/ : /^no enemy on screen any more(;|$)/);
}));

test('the end of one attack does not stop a fight at the turrets named for another that is still on', () => called(async ({ clock, screen, watch, hands }) => {
  screen.alerts = [];
  clock.t += OVER_MS; // the first is over, and not told yet
  screen.alerts = [alert({ x: 60, y: -132, tick: TICK + 1 })];
  screen.tick = TICK + OVER_TICKS + 1;
  assert.match((await watch.line())!, /^ATTACK at 60, -132/);
  assert.match((await run(hands)).reason, /^no enemy on screen any more(;|$)/);
}));

test('the place is looked at on the map before the walk, but not while damage arrives there', () => called(async ({ clock, hands }) => {
  const looks = (hands as unknown as { looks: { map: (r: { left_top: { x: number }; right_bottom: { x: number } }) => Promise<object> } }).looks;
  let seen = 0;
  looks.map = async (r) => { if ((r.left_top.x + r.right_bottom.x) / 2 === PLACE.x) seen++; return { ok: false }; };
  await run(hands, { limitMs: 1000 });
  assert.equal(seen, 0);
  clock.t += STILL_HIT_MS;
  await run(hands, { limitMs: 1000 });
  assert.ok(seen > 0);
}));

test('an enemy on the screen: not stopped until it is gone', () => called(async ({ clock, screen, hands }) => {
  screen.alerts = [];
  clock.t += UNSEEN_MS;
  screen.enemies = [{ ...biters, nearest: { x: screen.position.x + 30, y: -85 } }] as Combat['enemies'];
  let gone = false;
  setTimeout(() => { screen.enemies = []; gone = true; }, 2500);
  const r = await run(hands);
  assert.equal(gone, true);
  assert.deepEqual([r.ok, r.enemies_left], [true, 0]);
  assert.match(r.reason, /Enemies seen: 2 small-biter\./);
}));

test('an enemy in the last look after the stop: never told as over', () => {
  const base = { ok: false, reason: 'stopped: the attack there is over', enemies_seen: { 'small-biter': 1 }, enemies_left: 1, health: 200, max_health: 250, magazines_left: 3, destroyed: [] };
  const r = overResult(base, PLACE);
  assert.deepEqual([r.ok, r.reason], [false, 'stopped on the way, but 1 enemy is on your screen: call fight again']);
  assert.match(overResult({ ...base, enemies_left: 0, magazines_given: 7 }, PLACE).reason, /Enemies seen: 1 small-biter\. Magazines put into turrets: 7\. Health 200 of 250, 3 magazines left\.$/);
});

test('a chat line, a death, the time limit and a stop of the run keep their own cause, and are failures', async () => {
  const stops: [string, RegExp, (body: { alive: boolean }) => Parameters<typeof run>[1]][] = [
    ['died', /you died or your body was replaced/, (body) => { setTimeout(() => { body.alive = false; }, 400); return {}; }],
    ['chat', /a chat line is waiting/, () => { const t = Date.now(); return { chat: async () => Date.now() - t > 400 }; }],
    ['timeout', /the time for this call ran out/, () => ({ limitMs: 700 })],
    ['shutdown', /the run is stopping/, () => { const c = new AbortController(); setTimeout(() => c.abort(new Cancelled('shutdown')), 400); return { signals: [c.signal] }; }],
  ];
  for (const [why, words, o] of stops) {
    await called(async ({ body, hands }) => {
      const r = await run(hands, o(body));
      assert.deepEqual([r.ok, r.interrupted], [false, why]);
      assert.match(r.reason, words);
      assert.doesNotMatch(r.reason, /attack over|: interrupted/);
    });
  }
});

test('low health on the way ends the fight as before, also when the attack is over', () => called(async ({ clock, screen, hands }) => {
  screen.alerts = [];
  clock.t += OVER_MS;
  screen.health = 40;
  const r = await run(hands);
  assert.equal(r.ok, false);
  assert.match(r.reason, /too hurt/);
}));
