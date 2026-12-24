// Zones: on a wide base each agent looks after its own area. The case of the live session of 2026-12-23: three agents, five places attacked at once.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALONE_AMMO, Board, ABSENT_MS, ANSWER_MS, ATTACK_TTL_MS, CALL_TILES, FALLEN_MS, HUMAN_PREFIX, OVER_MS, STILL_HIT_MS, FIT_BACK_MS, ZONE_CHECK_MS, ZONE_SETTLE_MS, type Pos, type Standing } from '../../src/board.ts';
import { claimGroup, ZONE_WAIT_MS, type Loss } from '../../src/losses.ts';
import { attackText } from '../../src/fight-tool.ts';
import { zoneLines } from '../../../rig/src/lead-cmd.ts';
import { divide, parseZone, placesOfTurrets, widthOf, zoneText } from '../../src/zones.ts';

const WEST = { x: -250, y: 95 }, FAR_WEST = { x: -324, y: 146 }, MIDDLE = { x: -76, y: 190 }, SOUTH = { x: 50, y: 180 }, HOME = { x: 104, y: -32 };
const PLACES = [WEST, FAR_WEST, MIDDLE, SOUTH, HOME];
const AT: Record<string, Pos> = { juno: { x: -287, y: 120 }, kit: { x: -76, y: 170 }, mira: { x: 77, y: 60 }, nova: { x: 50, y: 175 } };
const NAMES = ['juno', 'kit', 'mira'];

/** A board with a clock, three turrets with too few magazines to need nobody at each place, and the agents at their places. */
async function setup(c: TestContext, places: Pos[] = PLACES, names = NAMES, on = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zones-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_000_000, tick: 0 }, o = { now: () => clock.t };
  const b = new Board(dir, o);
  if (on) await b.switchZones(true);
  const say = (n: string, s: Partial<Standing> = {}) => b.standing(n, { ...AT[n]!, alive: true, armed: true, foes: false, ...s });
  /** Time goes by and every agent (but those in without) says where it is. */
  const pass = async (ms: number, without: string[] = [], dead: string[] = []) => {
    for (const end = clock.t + ms; clock.t < end;) {
      const step = Math.min(5000, end - clock.t);
      clock.t += step; clock.tick += Math.round(step * 0.06);
      for (const n of names) if (!without.includes(n)) await say(n, dead.includes(n) ? { alive: false } : {});
    }
  };
  await b.turretLooks(names[0]!, places.flatMap((p) => [0, 2, 4].map((d) => ({ x: p.x + d, y: p.y + 3, ammo: ALONE_AMMO - 1, tick: 1 }))));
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
  s.clock.t += STILL_HIT_MS;
  const next = await s.b.attackLook('juno', [], { ...FAR_WEST, alive: true, armed: true, foes: false }, [WEST]); // hit there all the time
  assert.deepEqual(next.calls.filter((x) => x.verdict.call).map((x) => key(x.alert)), [key(WEST)]);
});

test('a zone agent at a place that is still hit, with no enemy on its screen, does not answer for it: another is called in ANSWER_MS, in FALLEN_MS once a turret fell', async (c) => {
  for (const [fallen, limit] of [[false, 50], [true, 25]] as const) {
    const s = await setup(c), near = { ...WEST, x: WEST.x + 10 }, from = s.clock.t, tick = s.clock.tick;
    let at: number | undefined;
    for (; at === undefined && s.clock.t - from <= 90_000; s.clock.t += 1000, s.clock.tick += 60) {
      const alerts = [s.alert(WEST), ...(fallen ? [{ ...s.alert({ x: WEST.x, y: WEST.y + 3 }, 'gun-turret', 'entity_destroyed'), tick }] : [])];
      const called = await s.look(alerts, NAMES, { juno: near });
      if (called.kit!.length || called.mira!.length) at = (s.clock.t - from) / 1000;
    }
    assert.ok(at !== undefined && at <= limit, `fallen ${fallen}: another called after ${at} s`);
    assert.ok(at! >= (fallen ? FALLEN_MS : ANSWER_MS) / 1000 - 1, `not before its time: ${at} s`);
  }
  // no new damage: it is quiet, and nobody is called
  const s = await setup(c), near = { ...WEST, x: WEST.x + 10 }, first = [s.alert(WEST)];
  await s.look(first, NAMES, { juno: near });
  for (let i = 0; i < 90; i++) {
    s.clock.t += 1000; s.clock.tick += 60;
    const called = await s.look([], NAMES, { juno: near });
    assert.deepEqual([called.kit, called.mira], [[], []]);
  }
});

test('the owner takes a zone back: the computed ones stand at once, and the old ones until there is somebody to compute for', async (c) => {
  const s = await setup(c), before = s.zones();
  await s.b.setZone('kit', parseZone('x -150..-40, y 100..200')!);
  assert.deepEqual(Object.keys(s.zones()), ['juno', 'kit', 'mira']);
  await s.b.setZone('kit', undefined);
  assert.deepEqual(s.zones(), before);
  // everybody silent: nobody to compute for
  s.clock.t += ABSENT_MS;
  await s.b.setZone('kit', undefined);
  assert.deepEqual(s.zones(), before);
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
  // alive again: it is called, once it is fit
  await t.pass(FIT_BACK_MS + 5000);
  assert.deepEqual((await t.look([t.alert(WEST)], ['juno'])).juno, [key(WEST)]);
});

test('a large attack has one agent; asked for help, the next within 200 tiles whose zone is quiet comes, and nobody across the base', async (c) => {
  const s = await setup(c);
  const lost = [0, 2, 4].map((d) => s.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed'));
  const called = await s.look(lost, NAMES, { mira: { x: 70 } });
  assert.deepEqual([called.kit!.length > 0, called.mira, called.juno], [true, [], []]);
  await s.b.message('kit', 'all', 'I need help here');
  const helped = await s.look([], NAMES, { mira: { x: 70 } });
  assert.deepEqual([helped.mira!.length, helped.juno!.length], [1, 0], 'mira is near enough: nobody comes from farther');
  const t = await setup(c);
  const both = await t.look([...[0, 2, 4].map((d) => t.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed')), t.alert(HOME)]);
  assert.deepEqual(both.mira, [key(HOME)], 'its own zone is attacked');
  await t.b.message('kit', 'all', 'I need help here');
  await t.look([], ['kit']);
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
  assert.deepEqual(r.first, { [`juno ${key(FAR_WEST)}`]: 0, [`kit ${key(WEST)}`]: WAIT, [`mira ${key(FAR_WEST)}`]: WAIT }); // juno stands there and does not fight
  assert.deepEqual(r.last, { juno: [key(FAR_WEST)], kit: [key(WEST)], mira: [key(FAR_WEST)] });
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

test('overdue: not while somebody fights there, nor within the time after it stopped', async (c) => {
  const s = await setup(c), at = { x: WEST.x - 30, y: WEST.y };
  const r = await siege(s, [WEST], 3 * ANSWER_MS, NAMES, { juno: { ...at, foes: true, fighting: true } });
  assert.deepEqual(r.first, { [`juno ${key(WEST)}`]: 0 });
  s.clock.t += 5000; s.clock.tick += 300;
  const gone = await siege(s, [WEST], ANSWER_MS + 10_000, NAMES, { juno: at }); // it still stands there and fights no more: 10 s and the time from the next damage
  assert.equal(gone.first[`kit ${key(WEST)}`], WAIT + 5);
  // one who only passes by, with no assignment, and fights there
  const t = await setup(c);
  const by = await siege(t, [WEST], 3 * ANSWER_MS, NAMES, { mira: { x: WEST.x + 30, y: WEST.y, foes: true, fighting: true } });
  assert.deepEqual(by.first, { [`juno ${key(WEST)}`]: 0 });
});

test('is there: one who stands there without fighting counts for 45 s, 20 s once a turret fell, one assigned elsewhere not at all', async (c) => {
  const near = { x: WEST.x - 20, y: WEST.y };
  const s = await setup(c);
  assert.deepEqual((await siege(s, [WEST], ANSWER_MS + 20_000, NAMES, { juno: near })).first, { [`juno ${key(WEST)}`]: 0, [`kit ${key(WEST)}`]: WAIT });
  const f = await setup(c);
  await f.look([f.alert({ x: WEST.x, y: WEST.y + 3 }, 'gun-turret', 'entity_destroyed')], NAMES, { juno: near });
  assert.equal((await siege(f, [WEST], ANSWER_MS, NAMES, { juno: near })).first[`kit ${key(WEST)}`], FALLEN_MS / 1000);
  // juno is called to a place 60 tiles from here and stands 32 tiles from this one
  const t = await setup(c), other = { x: WEST.x - 60, y: WEST.y }, between = { x: WEST.x - 32, y: WEST.y };
  assert.deepEqual(await t.look([t.alert(other)], NAMES, { juno: between }), { juno: [key(other)], kit: [], mira: [] });
  t.clock.t += 5000; t.clock.tick += 300;
  const r = await siege(t, [other, WEST], ANSWER_MS, NAMES, { juno: between });
  assert.equal(r.first[`kit ${key(WEST)}`] ?? r.first[`mira ${key(WEST)}`], WAIT, JSON.stringify(r.first));
  // one that arrives has its time from then on: nobody else is called the moment it comes
  const u = await setup(c);
  await siege(u, [WEST], ANSWER_MS + 15_000);
  const came = await siege(u, [WEST], ANSWER_MS - 5000, NAMES, { kit: { x: WEST.x + 30, y: WEST.y } });
  assert.deepEqual(came.last, { juno: [key(WEST)], kit: [key(WEST)], mira: [] });
  assert.deepEqual((await siege(u, [WEST], 10_000, NAMES, { kit: { x: WEST.x + 30, y: WEST.y } })).last.mira, [key(WEST)]);
});

/**
 * Plays a story in steps of 2.5 s: who is called walks there (8 tiles a second, up to 20 tiles from the place), who has not been for 10 s
 * goes home; the deaf ones stay where they are. hit: the places damaged now; foes: is there an enemy. Returns every change of a call or of being there, and of "over".
 */
async function story(s: Setup, ms: number, o: { deaf: string[]; hit: (t: number) => Pos[]; foes: (t: number, p: Pos) => boolean; stop?: number; from?: Record<string, Pos> }) {
  const at = structuredClone({ ...AT, ...o.from }), home = structuredClone(at), was: Record<string, string> = {}, last: Record<string, number> = {}, lines: string[] = [], from = s.clock.t;
  const names: Record<string, string> = { [key(WEST)]: 'WEST', [key(MIDDLE)]: 'MIDDLE' }, places: Pos[] = [WEST, MIDDLE];
  for (; s.clock.t - from <= ms; s.clock.t += 2500, s.clock.tick += 150) {
    const t = (s.clock.t - from) / 1000, hit = o.hit(t), alerts = hit.map((p) => s.alert(p));
    for (const n of NAMES) {
      const here = places.find((p) => Math.hypot(p.x - at[n]!.x, p.y - at[n]!.y) <= 40), foes = !!here && o.foes(t, here);
      const r = await s.b.attackLook(n, alerts, { ...at[n]!, alive: true, armed: true, foes, fighting: foes && !o.deaf.includes(n), ...(foes ? { enemies: 4 } : {}) }, hit);
      const to = [...new Set([...r.verdicts.flatMap((v, i) => (v.call ? [key(alerts[i]!)] : [])), ...r.calls.flatMap((x) => (x.verdict.call ? [key(x.alert)] : []))])];
      const now = `${n} ${to.length ? 'called to ' + to.map((k) => names[k]).join(' and ') : 'free'}${here ? ', at ' + names[key(here)] : ''}`;
      if (now !== (was[n] ?? `${n} free`)) lines.push(`${t} ${now}`);
      was[n] = now;
      if (r.calls.some((x) => x.verdict.over) && to.length) lines.push(`${t} ${n} told that it is over`);
      if (to.length) last[n] = t;
      if (o.deaf.includes(n) || (!to.length && t - (last[n] ?? -10) < 10)) continue;
      const goal = to.length ? places.find((p) => key(p) === to[0])! : home[n]!, d = Math.hypot(goal.x - at[n]!.x, goal.y - at[n]!.y), go = Math.min(20, Math.max(0, d - (to.length ? o.stop ?? 20 : 0)));
      if (d > 0) at[n] = { x: at[n]!.x + (goal.x - at[n]!.x) * go / d, y: at[n]!.y + (goal.y - at[n]!.y) * go / d };
    }
  }
  return lines;
}

for (const stop of [20, 8]) test(`a called neighbour stays while the damage goes on, though it sees no enemy for 20 s (${stop} tiles from the place)`, async (c) => {
  const s = await setup(c);
  for (const n of NAMES) await order(s, n, 'research faster');
  const lines = await story(s, 240_000, { deaf: ['juno'], stop, hit: (t) => (t < 180 ? [WEST] : []), foes: (t, p) => p === WEST && t < 180 && !(t >= 90 && t < 110) });
  assert.deepEqual(lines.filter((l) => !/juno free/.test(l)), ['0 juno called to WEST', '0 kit free, at MIDDLE', '45 kit called to WEST, at MIDDLE', '50 kit called to WEST', '65 kit called to WEST, at WEST',
    '180 kit free, at WEST', '192.5 kit free', '207.5 kit free, at MIDDLE']);
});

test('a second agent still walking there stays called when the first sees no enemy', async (c) => {
  const s = await setup(c), far = { mira: { x: 300, y: 60 } };
  // kit is there and does not fight at first: mira is called 45 s after it came, and is on its way when kit begins, pauses and goes on
  const lines = await story(s, 200_000, { deaf: ['juno'], from: far, hit: () => [WEST], foes: (t, p) => p === WEST && t >= 115 && !(t >= 120 && t < 140) });
  assert.deepEqual(lines.filter((l) => !/juno free/.test(l)), ['0 juno called to WEST', '0 kit free, at MIDDLE', '45 kit called to WEST, at MIDDLE', '50 kit called to WEST', '65 kit called to WEST, at WEST',
    '110 mira called to WEST', '175 mira called to WEST, at WEST']);
});

test('a called neighbour goes home for an attack in its own zone, and comes back after it', async (c) => {
  const s = await setup(c);
  const lines = await story(s, 300_000, { deaf: ['juno'], hit: (t) => [...(t < 240 ? [WEST] : []), ...(t >= 80 && t < 110 ? [MIDDLE] : [])], foes: (t, p) => (p === WEST ? t < 240 : t >= 80 && t < 110) });
  assert.deepEqual(lines, ['0 juno called to WEST', '0 kit free, at MIDDLE', '45 kit called to WEST, at MIDDLE', '50 kit called to WEST', '65 kit called to WEST, at WEST',
    '80 kit called to MIDDLE, at WEST', '85 kit called to MIDDLE', '97.5 kit called to MIDDLE, at MIDDLE', '110 kit free, at MIDDLE',
    '112.5 kit called to WEST, at MIDDLE', '117.5 kit called to WEST', '130 kit called to WEST, at WEST', '240 juno free', '240 kit free, at WEST', '252.5 kit free', '267.5 kit free, at MIDDLE']);
});

test('a called neighbour that walks off while the damage goes on hears the call again, not when the attack ends', async (c) => {
  for (const urgent of [false, true]) {
    const s = await setup(c), on = { x: WEST.x + 20, y: WEST.y }, off = { x: WEST.x + 60, y: WEST.y };
    const where = { juno: { x: WEST.x - 37, y: WEST.y - 66 } };
    if (urgent) await order(s, 'juno', 'URGENT load the wagons');
    const kit = async (me: Partial<Standing>, damage = true) => {
      s.clock.t += 5000; s.clock.tick += 300;
      const r = await s.b.attackLook('kit', damage ? [s.alert(WEST)] : [], { alive: true, armed: true, foes: false, ...AT.kit!, ...me }, damage ? [WEST] : []);
      return r.verdicts[0]?.call ? r.verdicts[0].id : undefined;
    };
    await siege(s, [WEST], ANSWER_MS, NAMES, where);
    const first = await kit({});
    assert.ok(first);
    const fight = { ...on, foes: true, fighting: true };
    assert.equal(await kit(fight), first);
    assert.equal(await kit(off), first, 'it fought 5 s ago');
    const again = await kit(off);
    assert.ok(again && again !== first, `urgent ${urgent}`);
    assert.equal(await kit(off), again, 'once');
    assert.equal(await kit(on), again);
    const third = await kit(off);
    assert.ok(third && third !== again, 'it left once more');
    await kit(fight);
    assert.equal(await kit(off, false), undefined); // the end: no damage since its fight
    const board = () => (JSON.parse(fs.readFileSync(path.join(s.dir, 'board.json'), 'utf8')) as { attacks: { again?: number }[] }).attacks[0]!.again;
    const n = board();
    await kit(off, false);
    assert.equal(board(), n);
  }
});

test('a zone agent held by an URGENT order is not called while another can go', async (c) => {
  const away = { juno: { x: WEST.x - 37, y: WEST.y - 66 } }; // 76 tiles
  const far = { ...away, kit: { x: 0, y: 170 } };
  for (const [text, where] of [[() => 'research faster', away], [(n: string) => (n === 'kit' ? 'build a wall at -70, 180' : 'build a wall at 80, 60'), away], [() => 'research faster', far]] as const) for (const thing of ['boiler', 'stone-wall']) {
    const s = await setup(c);
    await order(s, 'juno', 'URGENT load the wagons');
    for (const n of ['kit', 'mira']) await order(s, n, text(n));
    for (let i = 0; i < 9; i++) {
      assert.deepEqual(await s.look([s.alert(WEST, thing)], NAMES, where), { juno: [], kit: [key(WEST)], mira: [] }, `${thing} ${text('kit')} ${i * 5} s`);
      s.clock.t += 5000; s.clock.tick += 300;
    }
  }
  // the order names the place, or ends within 40 tiles of it: the zone agent goes
  const s = await setup(c);
  await order(s, 'juno', 'URGENT repair the wall at -250, 120');
  assert.deepEqual(await s.look([s.alert(WEST)], NAMES, away), { juno: [key(WEST)], kit: [], mira: [] });
});

test('all agents under URGENT orders: the nearest goes; an URGENT order given later frees the zone agent, one that ends leaves the neighbour called', async (c) => {
  const away = { juno: { x: WEST.x - 37, y: WEST.y - 66 } };
  const s = await setup(c);
  for (const n of NAMES) await order(s, n, 'URGENT load the wagons');
  assert.deepEqual(await s.look([s.alert(WEST)], NAMES, away), { juno: [key(WEST)], kit: [], mira: [] });
  const f = await setup(c), off = { juno: { x: WEST.x, y: WEST.y - 250 }, kit: { x: WEST.x + 210, y: WEST.y } };
  for (const n of NAMES) await order(f, n, 'URGENT load the wagons');
  assert.deepEqual(await f.look([f.alert(WEST)], NAMES, off), { juno: [], kit: [key(WEST)], mira: [] });
  for (const thing of ['boiler', 'stone-wall']) {
    const t = await setup(c);
    for (const n of ['kit', 'mira']) await order(t, n, 'build a wall at ' + (n === 'kit' ? '-70, 180' : '80, 60'));
    const go = () => { t.clock.t += 5000; t.clock.tick += 300; };
    assert.deepEqual(await t.look([t.alert(WEST, thing)], NAMES, away), { juno: [key(WEST)], kit: [], mira: [] });
    await order(t, 'juno', 'URGENT load the wagons');
    go(); await t.look([t.alert(WEST, thing)], NAMES, away);
    assert.deepEqual(await t.look([t.alert(WEST, thing)], NAMES, away), { juno: [], kit: [key(WEST)], mira: [] }, thing);
    const id = (await t.b.plans()).find((p) => /URGENT/.test(p.text))!.id;
    await t.b.report(id, 'juno', 'done', 'loaded');
    for (let i = 0; i < 4; i++) { go(); assert.deepEqual((await t.look([t.alert(WEST, thing)], NAMES, away)).kit, [key(WEST)], 'on its way it stays called'); }
  }
});

test('the board text reads the zone with the orders: no more writes than without zones', async (c) => {
  const s = await setup(c), small = await setup(c, [HOME]);
  const writes = async (x: Setup) => { let n = 0; const real = fs.renameSync; c.mock.method(fs, 'renameSync', (...a: Parameters<typeof real>) => { n++; real(...a); }); try { assert.match(await x.b.summary('kit'), /^Board/); } finally { c.mock.restoreAll(); } return n; };
  const zoned = await writes(s), plain = await writes(small);
  assert.equal(zoned, 1);
  assert.equal(plain, 1);
  assert.ok(zoned <= plain, 'zones cause no write of their own');
  assert.match(await s.b.summary('kit'), /Your zone: x > -161, y > 77\./);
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

test('a call for help: ordinary orders keep nobody away', async (c) => {
  const fallen = (s: Setup) => [0, 2, 4].map((d) => s.alert({ x: MIDDLE.x + d, y: MIDDLE.y + 3 }, 'gun-turret', 'entity_destroyed'));
  const s = await setup(c);
  for (const n of NAMES) await order(s, n, 'research faster');
  await s.look(fallen(s), NAMES, { mira: { x: 70 } });
  await s.b.message('kit', 'all', 'I need help here');
  const large = await s.look([], NAMES, { mira: { x: 70 } });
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
  assert.equal((await one.look([one.alert(WEST)])).juno!.length, 1);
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

// ----- the switch -----
const FOUR = [...NAMES, 'nova'];
/** Two minutes of the four agents' looks with the zones off: nothing of zones shows. */
async function without(s: Setup, all: number) {
  for (let t = 0; t < 120_000; t += 5000) { await s.look([]); s.clock.t += 5000; s.clock.tick += 300; }
  assert.deepEqual([s.b.zonesOn(), s.b.zones(), zoneLines(s.b)], [false, [], []]);
  for (const n of FOUR) {
    assert.doesNotMatch(await s.b.summary(n), /zone/i);
    assert.equal((await s.b.turretLooks(n, [])).length, all, `${n} hears of every turret`);
  }
  assert.equal(await s.b.turretJob('juno', true), 'juno');
  assert.equal(await s.b.turretJob('kit', true), 'juno', 'one turret job for all');
  await s.b.turretJob('juno', false);
  assert.deepEqual(await s.look([s.alert(WEST)], FOUR), { juno: [key(WEST)], kit: [], mira: [], nova: [] }, 'the nearest');
}

test('the switch is off by default: four agents on a wide base for 2 minutes, and no zones', async (c) => {
  const s = await setup(c, PLACES, FOUR, false);
  await without(s, 15);
  assert.equal(s.b.events('zones').length, 0, 'nothing is computed');
});

test('zones already on the board, computed or set, count for nothing while the switch is off', async (c) => {
  const s = await setup(c, PLACES, FOUR), file = path.join(s.dir, 'board.json');
  await s.b.setZone('mira', parseZone('x < -150'));
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(st.zones.auto.length && st.zones.set.length);
  delete st.zones.on; // as a board written before there was a switch
  fs.writeFileSync(file, JSON.stringify(st));
  const again = new Board(s.dir, s.o);
  assert.deepEqual([again.zonesOn(), again.zones()], [false, []]);
  await without(s, 15);
});

test('zones on, then off, then on again', async (c) => {
  const s = await setup(c, PLACES, FOUR, false);
  await s.b.switchZones(true);
  assert.deepEqual(Object.keys(s.zones()), FOUR, 'at once');
  assert.match(await s.b.summary('juno'), /Your zone: /);
  assert.ok((await s.b.turretLooks('juno', [])).length < 15);
  await s.b.switchZones(false);
  await without(s, 15);
  await s.b.switchZones(true);
  assert.deepEqual(new Board(s.dir, s.o).zones().map((z) => z.agent), FOUR);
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
