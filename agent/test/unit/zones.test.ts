// Zones: on a wide base each agent looks after its own area. The case of the live session of 2026-12-23: three agents, five places attacked at once.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, ABSENT_MS, HUMAN_PREFIX, ZONE_CHECK_MS, ZONE_SETTLE_MS, type Pos, type Standing } from '../../src/board.ts';
import { claimGroup, ZONE_WAIT_MS, type Loss } from '../../src/losses.ts';
import { attackText } from '../../src/fight-tool.ts';
import { zoneLines } from '../../../rig/src/lead-cmd.ts';
import { divide, parseZone, placesOfTurrets, widthOf, zoneText } from '../../src/zones.ts';

const WEST = { x: -250, y: 95 }, FAR_WEST = { x: -324, y: 146 }, MIDDLE = { x: -76, y: 190 }, SOUTH = { x: 50, y: 180 }, HOME = { x: 104, y: -32 };
const PLACES = [WEST, FAR_WEST, MIDDLE, SOUTH, HOME];
const AT: Record<string, Pos> = { juno: { x: -287, y: 120 }, kit: { x: -76, y: 170 }, mira: { x: 77, y: 60 } };
const NAMES = Object.keys(AT);

/** A board with a clock, three turrets at each place, and the agents at their places. */
async function setup(c: TestContext, places: Pos[] = PLACES, names = NAMES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zones-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_000_000, tick: 0 }, o = { now: () => clock.t };
  const b = new Board(dir, o);
  const say = (n: string, s: Partial<Standing> = {}) => b.standing(n, { ...AT[n]!, alive: true, armed: true, foes: false, ...s });
  /** Time goes by and every agent (but those in without) says where it is. */
  const pass = async (ms: number, without: string[] = [], dead: string[] = []) => {
    for (const end = clock.t + ms; clock.t < end;) {
      const step = Math.min(5000, end - clock.t);
      clock.t += step; clock.tick += Math.round(step * 0.06);
      for (const n of names) if (!without.includes(n)) await say(n, dead.includes(n) ? { alive: false } : {});
    }
  };
  await b.turretLooks(names[0]!, places.flatMap((p) => [0, 2, 4].map((d) => ({ x: p.x + d, y: p.y + 3, ammo: 5, tick: 1 }))));
  await pass(ZONE_SETTLE_MS + 3 * ZONE_CHECK_MS);
  const alert = (p: Pos, name = 'boiler', type: 'entity_under_attack' | 'entity_destroyed' = 'entity_under_attack') => ({ ...p, name, type, tick: clock.tick });
  /** One look of every agent at these alarms: who is called where. */
  const look = async (alerts: ReturnType<typeof alert>[], who = names, standing: Record<string, Partial<Standing>> = {}) => {
    const called: Record<string, string[]> = {};
    for (const n of who) {
      const r = await b.attackLook(n, alerts, { ...AT[n]!, alive: true, armed: true, foes: false, ...standing[n] });
      called[n] = [...new Set([...r.verdicts.flatMap((v, i) => (v.call ? [`${alerts[i]!.x},${alerts[i]!.y}`] : [])), ...r.calls.flatMap((x) => (x.verdict.call ? [`${x.alert.x},${x.alert.y}`] : []))])];
    }
    return called;
  };
  const zones = () => Object.fromEntries(b.zones().map((z) => [z.agent, zoneText(z.rect)]));
  return { dir, o, b, clock, say, pass, alert, look, zones };
}
const key = (p: Pos) => `${p.x},${p.y}`;

test('the live case, computed zones: five alarms at once, each to its zone, one call at a time, nobody crosses the base', async (c) => {
  const s = await setup(c);
  assert.deepEqual(s.zones(), { juno: 'x < -161', kit: 'x > -161, y > 77', mira: 'x > -161, y < 77' });
  const all = PLACES.map((p) => s.alert(p));
  const first = await s.look(all);
  assert.deepEqual(first, { juno: [key(FAR_WEST)], kit: [key(MIDDLE)], mira: [key(HOME)] }); // WEST and SOUTH wait for their agents
  // the same alarms again: nobody is sent elsewhere
  s.clock.t += 5000; s.clock.tick += 300;
  assert.deepEqual(await s.look(PLACES.map((p) => s.alert(p))), first);
  const waits = (await s.b.attackLook('juno', [s.alert(WEST)], { ...AT.juno!, alive: true, armed: true, foes: false })).verdicts[0]!;
  assert.match(attackText(s.alert(WEST), { tick: s.clock.tick, enemies: [] }, 'juno', waits), /yours too, after the one you are at/);
  // the place juno is at falls quiet: the other one of its zone is next, also with no new alert
  const next = await s.b.attackLook('juno', [], { ...FAR_WEST, alive: true, armed: true, foes: false });
  assert.deepEqual(next.calls.filter((x) => x.verdict.call).map((x) => key(x.alert)), [key(WEST)]);
});

test('the live case with the zones the owner gave', async (c) => {
  const s = await setup(c);
  for (const [n, z] of [['juno', 'x < -150'], ['kit', 'x -150..-40, y 100..200'], ['mira', 'x -40..140']] as const) await s.b.setZone(n, parseZone(z)!);
  assert.deepEqual(await s.look(PLACES.map((p) => s.alert(p))), { juno: [key(FAR_WEST)], kit: [key(MIDDLE)], mira: [key(SOUTH)] });
});

test('a dead zone agent: the nearest other goes when its own zone is quiet and it is within 200 tiles, else nobody', async (c) => {
  const s = await setup(c);
  await s.say('juno', { alive: false });
  const others = ['kit', 'mira'];
  assert.deepEqual(await s.look([s.alert(WEST)], others), { kit: [key(WEST)], mira: [] });
  const t = await setup(c);
  await t.say('juno', { alive: false });
  assert.deepEqual(await t.look([t.alert(WEST), t.alert(MIDDLE)], others), { kit: [key(MIDDLE)], mira: [] }, 'kit has an alarm of its own');
  const v = (await t.b.attackLook('mira', [t.alert(WEST)], { ...AT.mira!, alive: true, armed: true })).verdicts[0]!;
  assert.deepEqual([v.nobody, v.zone], ['zone', 'juno']);
  assert.match(attackText({ ...t.alert(WEST) }, { tick: t.clock.tick, enemies: [] }, 'mira', v), /in the zone of juno, who cannot answer now/);
  // alive again: it is called
  assert.deepEqual((await t.look([t.alert(WEST)], ['juno'])).juno, [key(WEST)]);
});

test('a large attack calls the others within 200 tiles whose zone is quiet, and nobody across the base', async (c) => {
  const s = await setup(c);
  const lost = [0, 2, 4].map((d) => s.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed'));
  const called = await s.look(lost, NAMES, { mira: { x: 70 } });
  assert.ok(called.kit!.length && called.mira!.length, JSON.stringify(called)); // mira is 198 tiles away
  assert.equal(called.juno!.length, 0, 'juno is 222 tiles away');
  const t = await setup(c);
  const both = await t.look([...[0, 2, 4].map((d) => t.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed')), t.alert(HOME)]);
  assert.deepEqual(both.mira, [key(HOME)], 'its own zone is attacked');
});

test('an order inside its own zone keeps an agent from other zones, not from its own', async (c) => {
  const s = await setup(c);
  assert.ok((await s.b.postHuman(HUMAN_PREFIX + 'lead', 'kit', ['build a wall at -70, 180'])).ok);
  await s.say('juno', { alive: false });
  assert.deepEqual(await s.look([s.alert(WEST)], ['kit', 'mira']), { kit: [], mira: [] });
  assert.deepEqual((await s.look([s.alert(SOUTH)], ['kit'])).kit, [key(SOUTH)]);
});

test('a small base, or one agent: no zones', async (c) => {
  const small = await setup(c, [{ x: 0, y: 0 }, { x: 250, y: 0 }]);
  assert.deepEqual(small.zones(), {}, '250 tiles is not wide');
  assert.doesNotMatch(await small.b.summary('kit'), /zone/);
  const wide = await setup(c, [{ x: 0, y: 0 }, { x: 251, y: 0 }]);
  assert.equal(Object.keys(wide.zones()).length, 2);
  const one = await setup(c, PLACES, ['juno']);
  assert.deepEqual(one.zones(), {});
  assert.equal((await one.look([one.alert(HOME)])).juno!.length, 1);
});

test('zones survive a reload, stay while the agents are the same, and change when one is gone for long or comes back', async (c) => {
  const s = await setup(c), before = s.zones();
  s.clock.t += 20 * 60_000; // everybody away for a reload of 20 minutes, then one after the other
  const again = new Board(s.dir, s.o);
  for (const n of NAMES) { await again.standing(n, { ...AT[n]!, alive: true, armed: true }); s.clock.t += 15_000; }
  await s.pass(3 * ZONE_SETTLE_MS);
  assert.deepEqual(s.zones(), before);
  await s.pass(ABSENT_MS - 5000, [], ['juno']); // dead, but not for long
  await s.pass(5000);
  assert.deepEqual(s.zones(), before);
  await s.pass(ABSENT_MS + ZONE_SETTLE_MS + 2 * ZONE_CHECK_MS, [], ['juno']);
  assert.deepEqual(Object.keys(s.zones()), ['kit', 'mira']);
  await s.pass(ZONE_SETTLE_MS + 2 * ZONE_CHECK_MS);
  assert.deepEqual(s.zones(), before);
});

test('a zone set by the owner overrides the computed one until it is removed', async (c) => {
  const s = await setup(c);
  await s.b.setZone('kit', parseZone('x < -150'));
  await s.pass(ZONE_SETTLE_MS + 2 * ZONE_CHECK_MS);
  assert.equal(new Board(s.dir, s.o).zones().find((z) => z.agent === 'kit')!.set, true);
  assert.deepEqual((await s.look([s.alert(WEST)])), { juno: [], kit: [key(WEST)], mira: [] });
  assert.equal(zoneLines(s.b)[1], 'kit: x < -150 (set)');
  assert.match(await s.b.summary('kit'), /Your zone: x < -150 \(set by the owner\)\./);
  await s.b.setZone('kit');
  await s.pass(ZONE_SETTLE_MS + 2 * ZONE_CHECK_MS);
  assert.deepEqual(s.b.zones().map((z) => [z.agent, z.set]), NAMES.map((n) => [n, false]));
});

test('rebuild and turret work goes to the zone first', async (c) => {
  const s = await setup(c);
  const loss = (p: Pos): Loss => ({ name: 'gun-turret', kind: 'ammo-turret', x: p.x, y: p.y + 8, tick: 1, at: s.clock.t - 60_000 }) as unknown as Loss;
  const got = (n: string, wait = 0) => s.b.losses(n, (book) => { book.now += wait; book.list = [loss(WEST)]; return claimGroup(book, n, AT[n]!)?.length ?? 0; });
  assert.equal(await got('mira'), 0);
  assert.equal(await got('juno'), 1);
  assert.equal(await got('mira', ZONE_WAIT_MS - 60_000), 1, 'left alone for long: anybody');
  const turrets = await s.b.turretLooks('juno', []);
  assert.deepEqual([...new Set(turrets.map((t) => t.x < -161))], [true]);
  assert.equal(await s.b.turretJob('juno', true), 'juno');
  assert.equal(await s.b.turretJob('kit', true), 'kit', 'each loads its own');
  assert.equal(await s.b.turretHolder('mira'), undefined);
});

test('zone text and geometry', () => {
  for (const t of ['x < -150', 'x -150..-40, y 100..200', 'y > 77']) assert.equal(zoneText(parseZone(t)!), t);
  for (const t of ['', 'west', 'x 5..1', 'x 1..5, x 2..6', 'x 1..5; y 2..3']) assert.equal(parseZone(t), undefined, t);
  assert.equal(widthOf(placesOfTurrets([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 900, y: 0 }])), 0, 'one turret far out is no place');
  assert.equal(divide([{ x: 0, y: 0, weight: 1 }], [{ agent: 'a', x: 0, y: 0 }, { agent: 'b', x: 1, y: 0 }]).length, 1);
  // a place attacked often weighs more: its agent gets fewer others
  const at = [0, 100, 200, 300].map((x) => ({ x, y: 0, weight: x ? 1 : 5 }));
  assert.equal(zoneText(divide(at, [{ agent: 'a', x: 0, y: 0 }, { agent: 'b', x: 300, y: 0 }])[0]!.rect), 'x < 50');
});
