// Zones: on a wide base each agent looks after its own area. The case of the live session of 2026-12-23: three agents, five places attacked at once.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, ABSENT_MS, ANSWER_MS, ATTACK_TTL_MS, CALL_TILES, FALLEN_MS, HUMAN_PREFIX, OVER_MS, ZONE_CHECK_MS, ZONE_SETTLE_MS, type Pos, type Standing } from '../../src/board.ts';
import { claimGroup, ZONE_WAIT_MS, type Loss } from '../../src/losses.ts';
import { attackText } from '../../src/fight-tool.ts';
import { zoneLines } from '../../../rig/src/lead-cmd.ts';
import { divide, parseZone, placesOfTurrets, widthOf, zoneText } from '../../src/zones.ts';

const WEST = { x: -250, y: 95 }, FAR_WEST = { x: -324, y: 146 }, MIDDLE = { x: -76, y: 190 }, SOUTH = { x: 50, y: 180 }, HOME = { x: 104, y: -32 };
const PLACES = [WEST, FAR_WEST, MIDDLE, SOUTH, HOME];
const AT: Record<string, Pos> = { juno: { x: -287, y: 120 }, kit: { x: -76, y: 170 }, mira: { x: 77, y: 60 }, nova: { x: 50, y: 175 } };
const NAMES = ['juno', 'kit', 'mira'];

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
type Setup = Awaited<ReturnType<typeof setup>>;
/** The places stay under attack for ms and nobody moves: the second at which each agent was first called to each place, and the calls of the last look. */
async function siege(s: Setup, places: Pos[], ms: number, who = NAMES, standing: Record<string, Partial<Standing>> = {}) {
  const from = s.clock.t, first: Record<string, number> = {};
  let last: Record<string, string[]> = {};
  for (;;) {
    last = await s.look(places.map((p) => s.alert(p)), who, standing);
    for (const n of who) for (const p of last[n]!) first[`${n} ${p}`] ??= (s.clock.t - from) / 1000;
    if (s.clock.t - from >= ms) return { first, last };
    s.clock.t += 5000; s.clock.tick += 300;
  }
}
const order = async (s: Setup, n: string, text: string) => assert.ok((await s.b.postHuman(HUMAN_PREFIX + 'lead', n, [text])).ok);
const WAIT = ANSWER_MS / 1000;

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
  assert.equal(called.juno!.length, 0, 'mira is near enough: nobody comes from farther');
  const t = await setup(c);
  const both = await t.look([...[0, 2, 4].map((d) => t.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed')), t.alert(HOME)]);
  assert.deepEqual(both.mira, [key(HOME)], 'its own zone is attacked');
  assert.deepEqual((await t.look([], ['juno'])).juno, [key({ x: MIDDLE.x, y: MIDDLE.y + 3 })], 'nobody free within 200 tiles: the nearest free one comes from 222');
});

test('overdue: the zone agent lives and never moves; the next one is called at the limit, not before, and the call stands', async (c) => {
  const s = await setup(c);
  await order(s, 'kit', 'build a wall at -70, 180'); // an ordinary order in its own zone does not hold it back
  const r = await siege(s, [WEST], ANSWER_MS + 20_000);
  assert.deepEqual(r.first, { [`juno ${key(WEST)}`]: 0, [`kit ${key(WEST)}`]: WAIT });
  assert.deepEqual(r.last, { juno: [key(WEST)], kit: [key(WEST)], mira: [] });
  // on its way it stays called; with an alarm of its own it goes home
  assert.deepEqual((await s.look([s.alert(WEST)], ['kit'], { kit: { x: -180, y: 130 } })).kit, [key(WEST)]);
  assert.deepEqual((await s.look([s.alert(WEST), s.alert(MIDDLE)], ['kit'])).kit, [key(MIDDLE)]);
});

test('overdue: a call from another zone outlives the 3 minutes an attack is kept', async (c) => {
  const s = await setup(c);
  for (const ms of [ATTACK_TTL_MS - 5000, 5000, 30_000]) assert.deepEqual((await siege(s, [WEST], ms)).last.kit, [key(WEST)]);
  s.clock.t += OVER_MS; // the damage stops: over, and the next wave is the zone agent's again
  s.clock.tick += 600;
  assert.deepEqual(await s.look([s.alert(WEST)]), { juno: [key(WEST)], kit: [], mira: [] });
});

test('overdue: two places in the zone of one agent; the other one gets somebody else', async (c) => {
  const s = await setup(c);
  const r = await siege(s, [WEST, FAR_WEST], ANSWER_MS + 20_000, NAMES, { juno: { x: FAR_WEST.x + 20, y: FAR_WEST.y, foes: true } });
  assert.deepEqual(r.first, { [`juno ${key(FAR_WEST)}`]: 0, [`kit ${key(WEST)}`]: WAIT });
  assert.deepEqual(r.last, { juno: [key(FAR_WEST)], kit: [key(WEST)], mira: [] });
});

test('overdue: the zone agent is dead and the others hold orders without a place', async (c) => {
  const s = await setup(c);
  for (const n of ['kit', 'mira']) await order(s, n, 'research faster');
  await s.say('juno', { alive: false });
  const r = await siege(s, [WEST], ANSWER_MS + 20_000, ['kit', 'mira']);
  assert.deepEqual(r.first, { [`kit ${key(WEST)}`]: WAIT });
  assert.deepEqual(r.last, { kit: [key(WEST)], mira: [] });
});

test('overdue: the zone agent is silent and the others are over 200 tiles away: the nearest comes, whatever the walk', async (c) => {
  const s = await setup(c), far = { kit: { x: 0, y: 170 } };
  assert.ok(Math.hypot(far.kit.x - WEST.x, far.kit.y - WEST.y) > CALL_TILES);
  const r = await siege(s, [WEST], ANSWER_MS + 15_000, ['kit', 'mira'], far);
  assert.deepEqual(r.first, { [`kit ${key(WEST)}`]: WAIT });
  assert.deepEqual(r.last, { kit: [key(WEST)], mira: [] }, 'one at a time: kit gets the time of its walk');
});

test('overdue: 20 s once a turret has fallen there', async (c) => {
  const s = await setup(c);
  await s.look([s.alert({ x: WEST.x, y: WEST.y + 3 }, 'gun-turret', 'entity_destroyed')]);
  const go = (ms: number) => { s.clock.t += ms; s.clock.tick += Math.round(ms * 0.06); };
  for (let i = 0; i < 3; i++) { go(5000); await s.look([s.alert(WEST)]); }
  go(FALLEN_MS - 15_000 - 1);
  assert.deepEqual((await s.look([s.alert(WEST)], ['juno', 'kit'])).kit, []);
  go(1);
  assert.ok((await s.look([s.alert(WEST)], ['juno', 'kit'])).kit!.length);
});

test('overdue: not while somebody of the team is there, nor within the time after it left', async (c) => {
  const s = await setup(c);
  const r = await siege(s, [WEST], 2 * ANSWER_MS, NAMES, { juno: { x: WEST.x - 30, y: WEST.y, foes: true } });
  assert.deepEqual(r.last.kit, []);
  const gone = await siege(s, [WEST], ANSWER_MS, NAMES); // juno walks off without having fought
  assert.equal(gone.first[`kit ${key(WEST)}`], WAIT);
});

test('overdue: an URGENT order, an attack it answers or being sent back still hold an agent back', async (c) => {
  const s = await setup(c), late = ANSWER_MS + 10_000;
  await order(s, 'kit', 'URGENT load the wagons');
  assert.deepEqual((await siege(s, [WEST], late)).last, { juno: [key(WEST)], kit: [], mira: [key(WEST)] });
  const t = await setup(c);
  const both = await siege(t, [WEST, MIDDLE], late, NAMES, { kit: { x: MIDDLE.x + 20, y: MIDDLE.y, foes: true } });
  assert.deepEqual(both.last, { juno: [key(WEST)], kit: [key(MIDDLE)], mira: [key(WEST)] });
  const u = await setup(c);
  await u.look([u.alert(WEST)]);
  await u.b.sentBack('kit', WEST);
  assert.deepEqual((await siege(u, [WEST], late)).last, { juno: [key(WEST)], kit: [], mira: [key(WEST)] });
});

test('overdue never applies to a place its turrets hold or one written off', async (c) => {
  const s = await setup(c), looks = () => s.b.turretLooks('mira', [0, 2, 4, 6].map((d) => ({ x: WEST.x + d, y: WEST.y + 3, ammo: 20, tick: s.clock.tick })));
  for (let i = 0; i < 20; i++) {
    await looks();
    const called = await s.look([s.alert({ x: WEST.x, y: WEST.y + 3 }, 'gun-turret')]);
    assert.deepEqual([called.kit, called.mira], [[], []], `${i * 5} s`);
    s.clock.t += 5000; s.clock.tick += 300;
  }
  const t = await setup(c);
  for (let i = 0; i < 20; i++) {
    const alert = { ...t.alert(WEST, 'stone-wall'), stands: [{ x: WEST.x + 1, y: WEST.y, name: 'stone-wall' }] };
    assert.deepEqual(await t.look([alert]), { juno: [], kit: [], mira: [] }, `${i * 5} s`);
    t.clock.t += 5000; t.clock.tick += 300;
  }
});

test('a large attack and a call for help: ordinary orders keep nobody away', async (c) => {
  const fallen = (s: Setup) => [0, 2, 4].map((d) => s.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed'));
  const s = await setup(c);
  for (const n of NAMES) await order(s, n, 'research faster');
  const large = await s.look(fallen(s), NAMES, { mira: { x: 70 } });
  assert.deepEqual([large.juno!.length, large.kit!.length > 0, large.mira!.length > 0], [0, true, true], JSON.stringify(large));
  const t = await setup(c);
  for (const n of NAMES) await order(t, n, 'research faster');
  await t.look([t.alert(WEST)]);
  t.clock.t += 5000; t.clock.tick += 300;
  await t.b.message('juno', 'all', 'I need help here');
  assert.deepEqual(await t.look([t.alert(WEST)]), { juno: [key(WEST)], kit: [key(WEST)], mira: [] });
  // nobody within 200 tiles: the nearest free one
  const u = await setup(c), far = { kit: { x: 0, y: 170 } };
  for (const n of NAMES) await order(u, n, 'research faster');
  await u.look([u.alert(WEST)], NAMES, far);
  await u.b.message('juno', 'all', 'I need help here');
  assert.deepEqual(await u.look([u.alert(WEST)], NAMES, far), { juno: [key(WEST)], kit: [key(WEST)], mira: [] });
});

test('four agents: the areas are given out so that all walk least together', async (c) => {
  const s = await setup(c, PLACES, [...NAMES, 'nova']), z = s.zones();
  assert.equal(Object.keys(z).length, 4);
  assert.ok(s.b.zones().find((o) => o.agent === 'juno')!.rect.x2 <= -161, JSON.stringify(z));
  const kit = s.b.zones().find((o) => o.agent === 'kit')!.rect;
  assert.ok(kit.x2 > -285, JSON.stringify(z));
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
