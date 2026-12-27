// Orders with alarm areas (swarm play order --alarms): alarms call the agent only to places inside them. And the line for an attack that is over.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ANSWER_MS, Board, HUMAN_PREFIX, OVER_MS, type AlertKind, type Pos, type Rect, type Standing } from '../../src/board.ts';
import { attackText } from '../../src/fight-tool.ts';

const LEAD = HUMAN_PREFIX + 'lead', HIT = 'entity_under_attack', FALLEN = 'entity_destroyed';
const OUT = { x: 100, y: 0 }, IN = { x: 0, y: 0 };
/** Where kit is told to answer alarms. */
const AREA: Rect = { x1: -30, y1: -30, x2: 30, y2: 30 };
const AT: Record<string, Pos> = { kit: { x: 60, y: 0 }, mira: { x: 260, y: 0 } };

function setup(c: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'areas-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_000_000 }, w = { b: new Board(dir, { now: () => clock.t }) };
  const pass = (ms: number) => { clock.t += ms; };
  const reload = () => { w.b = new Board(dir, { now: () => clock.t }); };
  /** What each agent is told of this alarm. */
  const look = async (at: Pos, type: AlertKind = HIT, standing: Record<string, Partial<Standing>> = {}, name = 'boiler', who = Object.keys(AT)) => {
    const out: Record<string, { call: boolean; by: string; nobody?: string; text: string }> = {};
    for (const n of who) await w.b.standing(n, { ...AT[n]!, alive: true, armed: true, foes: false, ...standing[n] });
    for (const n of who) {
      const alert = { ...at, name, type, tick: Math.round(clock.t * 0.06) };
      const r = await w.b.attackLook(n, [alert], { ...AT[n]!, alive: true, armed: true, foes: false, ...standing[n] }), v = r.verdicts[0]!;
      out[n] = { call: v.call || r.calls.some((x) => x.verdict.call), by: v.by, nobody: v.nobody, text: attackText(alert, { tick: alert.tick, enemies: [] }, n, v) };
    }
    return out;
  };
  const called = async (...a: Parameters<typeof look>) => Object.entries(await look(...a)).filter(([, v]) => v.call).map(([n]) => n);
  const order = async (n: string, areas: Rect[] = [AREA], text = 'hold the middle') => { const r = await w.b.postHuman(LEAD, n, [text], false, areas); assert.ok(r.ok); return r.posted[0]!.id; };
  return { w, clock, pass, reload, look, called, order };
}
const DEAD = { mira: { alive: false } };

test('inside its area the agent is called as ever; outside another goes, however far', async (c) => {
  const s = setup(c);
  assert.deepEqual(await s.called(OUT), ['kit'], 'without the order kit is the nearest');
  const t = setup(c);
  await t.order('kit');
  assert.deepEqual(await t.called(IN), ['kit']);
  const u = setup(c);
  await u.order('kit');
  assert.deepEqual(await u.called(OUT), ['mira']);
  assert.match((await u.look(OUT)).kit!.text, /mira answers it/);
});

test('several areas; an attack that reaches into one is inside', async (c) => {
  const s = setup(c);
  await s.order('kit', [{ x1: 500, y1: 0, x2: 600, y2: 10 }, { x1: 90, y1: -10, x2: 110, y2: 10 }]);
  assert.deepEqual(await s.called(OUT), ['kit']);
  const t = setup(c);
  await t.order('kit', [{ x1: 110, y1: -10, x2: 120, y2: 10 }]);
  assert.deepEqual(await t.called({ x: 109, y: 0 }), ['mira']);
  // the same attack hits something in the area: kit is one of those who may come when mira is no more
  const v = (await t.look({ x: 112, y: 0 }, HIT, DEAD)).kit!;
  assert.equal(v.call, true);
  assert.doesNotMatch(v.text, /area/);
});

test('nobody else free: called once something has fallen there, not before; it stays called, and its time runs from then', async (c) => {
  const s = setup(c);
  await s.order('kit');
  const first = (await s.look(OUT, HIT, DEAD)).kit!;
  assert.deepEqual([first.call, first.nobody], [false, 'area']);
  assert.equal(first.text, 'Attack at 100, 0: outside the area your order gives you for alarms, and nothing has fallen there. Keep on with your work; you are called if it needs you.');
  s.pass(ANSWER_MS - 5000);
  assert.deepEqual(await s.called(OUT, HIT, DEAD), []);
  s.pass(5000);
  assert.deepEqual(await s.called(OUT, FALLEN, DEAD), ['kit']);
  s.pass(5000);
  assert.deepEqual(await s.called(OUT), ['kit'], 'mira is back: kit is on its way, one call is enough');
});

test('another that is free goes although something has fallen; two with areas: one goes, the next when it does not come', async (c) => {
  const s = setup(c);
  await s.order('kit');
  assert.deepEqual(await s.called(OUT, FALLEN), ['mira']);
  const t = setup(c), AWAY = { kit: { x: 55 } }; // 45 tiles from it
  await t.order('kit'); await t.order('mira');
  assert.deepEqual(await t.called(OUT, HIT, AWAY), []);
  t.pass(1000);
  assert.deepEqual(await t.called(OUT, FALLEN, AWAY, 'gun-turret'), ['kit']);
  let second: number | undefined;
  for (let ms = 5000; ms <= ANSWER_MS + 10_000 && second === undefined; ms += 5000) { t.pass(5000); if ((await t.called(OUT, HIT, AWAY)).includes('mira')) second = ms; }
  assert.ok(second !== undefined && second >= ANSWER_MS, `mira after ${second} ms`);
});

test('an order given while it is on its way lets it go; one without areas, a report or a removal ends the rule', async (c) => {
  const s = setup(c);
  assert.deepEqual(await s.called(OUT), ['kit']);
  await s.order('kit');
  s.pass(3000);
  assert.deepEqual(await s.called(OUT), ['mira']);
  for (const end of ['replaced', 'reported', 'removed'] as const) {
    const t = setup(c), id = await t.order('kit');
    assert.match(await t.w.b.summary('kit'), / Alarms call you only inside x -30\.\.30, y -30\.\.30 while your order lasts, elsewhere only when something fell and nobody else is free\.$/);
    assert.doesNotMatch(await t.w.b.summary('mira'), /Alarms call/);
    if (end === 'replaced') await t.order('kit', [], 'build a wall');
    if (end === 'reported') assert.ok((await t.w.b.report(id, 'kit', 'done', 'it is held', undefined, { state: 'reached', said: 'seen' })).ok);
    if (end === 'removed') assert.ok((await t.w.b.removePlan(LEAD, id)).ok);
    assert.doesNotMatch(await t.w.b.summary('kit'), /Alarms call/, end);
    assert.deepEqual(await t.called(OUT), ['kit'], end);
  }
});

test('the areas survive a reload, and need no zones', async (c) => {
  const s = setup(c);
  await s.order('kit');
  s.reload();
  assert.equal(s.w.b.zonesOn(), false);
  assert.deepEqual(await s.called(OUT), ['mira']);
  assert.deepEqual(s.w.b.read()[0]!.alarms, [AREA]);
});

test('a large attack and a call for help outside the area leave it alone while another is free; hit beside it, it answers for itself', async (c) => {
  const s = setup(c);
  await s.order('kit');
  assert.deepEqual(await s.called(OUT, HIT, { mira: { ...OUT, foes: true, fighting: true, enemies: 60 } }), ['mira']);
  await s.w.b.message('mira', 'all', 'help at 100, 0', null);
  s.pass(1000);
  assert.ok(!(await s.look(OUT, HIT, { mira: { ...OUT, foes: true, fighting: true, enemies: 60 } })).kit!.nobody);
  const t = setup(c);
  await t.order('kit');
  assert.deepEqual(await t.called({ x: 62, y: 0 }, HIT, {}, 'character'), ['kit']);
});

test('with zones on: a zone agent whose order keeps it out is replaced at once', async (c) => {
  const s = setup(c), b = s.w.b;
  await b.switchZones(true);
  for (const n of Object.keys(AT)) await b.standing(n, { ...AT[n]!, alive: true, armed: true, foes: false });
  await b.setZone('kit', { x1: -200, y1: -200, x2: 200, y2: 200 });
  await b.setZone('mira', { x1: 200, y1: -200, x2: 400, y2: 200 });
  await s.order('kit');
  assert.deepEqual(await s.called(OUT), ['mira']);
});

test('a belt fell where no turrets stand, and the answerer looks 15 s later: the line says it is over, no word of turrets', async (c) => {
  const s = setup(c), fallen = { x: 100, y: 0, name: 'transport-belt', type: FALLEN as AlertKind, tick: Math.round(s.clock.t * 0.06), stands: [{ name: 'boiler', x: 102, y: 0 }] };
  const ask = async (n: string) => { const v = (await s.w.b.attackLook(n, [fallen], { ...AT[n]!, alive: true, armed: true, foes: false })).verdicts[0]!; return { v, text: attackText(fallen, { tick: fallen.tick + 900, enemies: [] }, n, v) }; };
  await s.w.b.standing('kit', { ...AT.kit!, alive: true, armed: true, foes: false });
  assert.equal((await ask('mira')).v.by, 'kit');
  s.pass(OVER_MS + 5000);
  for (const n of ['kit', 'mira']) {
    const { v, text } = await ask(n);
    assert.equal(v.call, false);
    assert.equal(text, 'The attack at 100, 0 is over; keep on with your work. No chat line is wanted.', n);
  }
});

/** The session of 2026-12-23: four agents with areas, at the places where they were. */
const FOUR: Record<string, Rect[]> = {
  otto: [{ x1: -340, y1: 60, x2: -180, y2: 175 }, { x1: -330, y1: 180, x2: -262, y2: 310 }, { x1: -135, y1: -10, x2: -50, y2: 75 }],
  mira: [{ x1: -770, y1: -310, x2: -680, y2: -230 }], juno: [{ x1: -135, y1: 110, x2: -75, y2: 185 }], kit: [{ x1: -130, y1: -80, x2: 130, y2: 220 }],
};
const WERE: Record<string, Pos> = { otto: { x: -226, y: 145 }, mira: { x: -361, y: 58 }, juno: { x: -108, y: 158 }, kit: { x: -21, y: 74 } };
const WEST = { x: -247, y: 85 }, STANDS = Array.from({ length: 10 }, (_, i) => ({ name: 'electric-mining-drill', x: -250 + 3 * i, y: 100 }));

/** Everybody notes where it is (fighting: the fight tool runs, also on the walk) and looks; who is called, with the text. */
async function team(c: TestContext, areas: Record<string, Rect[]> = FOUR, urgent: string[] = []) {
  const s = setup(c), pos: Record<string, Pos> = structuredClone(WERE), is: Record<string, Partial<Standing>> = {};
  for (const [n, r] of Object.entries(areas)) await s.order(n, r, urgent.includes(n) ? 'URGENT: load the ship' : 'your round');
  const round = async (at: Pos, type: AlertKind, tick: number, name = 'gun-turret', stands = STANDS) => {
    const out: Record<string, string> = {}, me = (n: string): Standing => ({ ...pos[n]!, alive: true, armed: true, foes: false, ...is[n] });
    for (const n of Object.keys(pos)) await s.w.b.standing(n, me(n));
    for (const n of Object.keys(pos)) {
      const alert = { ...at, name, type, tick, stands }, r = await s.w.b.attackLook(n, [alert], me(n), [at]);
      const v = [...r.verdicts, ...r.calls.map((x) => x.verdict)].find((x) => x.call);
      if (v) out[n] = attackText(alert, { tick, enemies: [] }, n, v);
    }
    return out;
  };
  return { ...s, pos, is, round };
}
const tickOf = (s: { clock: { t: number } }) => Math.round(s.clock.t * 0.06);

for (const large of [false, true]) test(`the real case: a turret fell in the area of otto, who is on his way with the fight tool; nobody from outside is called${large ? ', nor for a large attack' : ''}`, async (c) => {
  const s = await team(c), t0 = tickOf(s);
  assert.deepEqual(Object.keys(await s.round(WEST, FALLEN, t0)), ['otto']);
  s.is.otto = { fighting: true }; // 63 tiles off: the fight tool walks there
  for (let i = 1; i <= 8; i++) {
    s.pass(3000);
    s.pos.otto = { x: -226 - 1.5 * i, y: 145 - 5 * i };
    if (large && i === 3) s.is.otto = { fighting: true, foes: true, enemies: 60 };
    assert.deepEqual(Object.keys(await s.round(WEST, HIT, tickOf(s))).filter((n) => n !== 'otto'), [], `after ${3 * i} s`);
  }
});

test('the second case: a core place in the area of kit, on its way with the fight tool; the ones under URGENT orders and otto are left alone', async (c) => {
  const s = await team(c, { ...FOUR, mira: [{ x1: -340, y1: 60, x2: -280, y2: 120 }] }, ['mira', 'juno']), north = { x: 2, y: -78 };
  const power = Array.from({ length: 10 }, (_, i) => ({ name: 'solar-panel', x: 3 * i, y: -70 }));
  Object.assign(s.pos, { kit: { x: 34, y: 100 }, mira: { x: -17, y: 140 }, juno: { x: -200, y: 150 }, otto: { x: -247, y: 90 } });
  assert.deepEqual(Object.keys(await s.round(north, FALLEN, tickOf(s), 'gun-turret', power)), ['kit']);
  s.is.kit = { fighting: true };
  for (let i = 1; i <= 7; i++) {
    s.pass(3000);
    s.pos.kit = { x: 34 - 3 * i, y: 100 - 20 * i };
    assert.deepEqual(Object.keys(await s.round(north, i === 3 ? FALLEN : HIT, tickOf(s), i === 3 ? 'solar-panel' : 'gun-turret', power)).filter((n) => n !== 'kit'), [], `after ${3 * i} s`);
  }
  // kit dies there: otto is the one left without an URGENT order, however far
  s.is.kit = { alive: false };
  s.pass(3000);
  const after = await s.round(north, HIT, tickOf(s), 'gun-turret', power);
  assert.deepEqual(Object.keys(after).filter((n) => n !== 'kit'), ['otto']);
});

for (const how of ['died', 'help'] as const) test(`the one whose area it is ${how === 'died' ? 'died there' : 'asked for help'}: the nearest from outside goes, not one that travels or is far; the text says why`, async (c) => {
  const s = await team(c);
  s.pos.juno = { x: -130, y: 130 }; // 125 tiles off; mira is nearer, and travelling
  await s.round(WEST, FALLEN, tickOf(s));
  s.pass(3000);
  s.pos.otto = { ...WEST };
  if (how === 'died') s.is.otto = { alive: false }; else await s.w.b.message('otto', 'all', 'help at -247, 85', null);
  const out = await s.round(WEST, HIT, tickOf(s));
  assert.deepEqual(Object.keys(out).filter((n) => n !== 'otto'), ['juno']);
  assert.match(out.juno!, / The place is outside the area your order gives you for alarms\. You are called because something has fallen there and nobody whose area it is can come now\./);
  s.pass(3000);
  s.is.juno = { fighting: true };
  assert.deepEqual(Object.keys(await s.round(WEST, HIT, tickOf(s))).filter((n) => n !== 'otto' && n !== 'juno'), [], 'one from outside is enough while it is on its way');
});

test('the limits: 150 tiles from the place and 100 from its own area still count as near; beyond them only when nobody else is left', async (c) => {
  // kit and mira have areas elsewhere; IN is in nobody's area
  const at = async (kit: Pos, area: Rect, mira: Pos | undefined) => {
    const s = setup(c);
    await s.order('kit', [area]); await s.order('mira', [{ x1: 0, y1: 100, x2: 10, y2: 110 }]);
    const standing = { kit, mira: mira ?? { alive: false } };
    return { s, out: await s.look(IN, FALLEN, standing) };
  };
  const calls = async (...a: Parameters<typeof at>) => Object.entries((await at(...a)).out).filter(([, v]) => v.call).map(([n]) => n);
  const near100: Rect = { x1: 120, y1: 0, x2: 130, y2: 10 };
  assert.deepEqual(await calls({ x: 20, y: 0 }, near100, { x: 0, y: 149 }), ['kit'], '100 tiles from its area');
  assert.deepEqual(await calls({ x: 19, y: 0 }, near100, { x: 0, y: 149 }), ['mira'], '101 tiles: it travels');
  assert.deepEqual(await calls({ x: 19, y: 0 }, near100, { x: 0, y: 150 }), ['mira'], '150 tiles from the place');
  assert.deepEqual(await calls({ x: 19, y: 0 }, near100, { x: 0, y: 151 }), ['kit'], 'both are remote: the nearest');
  const { out } = await at({ x: 19, y: 0 }, near100, undefined);
  assert.ok(out.kit!.call, 'nobody else is left');
  assert.match(out.kit!.text, /You are called because something has fallen there and it is in nobody's area\. When it is over/);
});

test('one that is called there and does not come keeps the others away only for its time; one that fights at another attack not at all', async (c) => {
  const s = await team(c);
  s.pos.juno = { x: -130, y: 130 };
  await s.round(WEST, FALLEN, tickOf(s));
  s.is.otto = { fighting: true };
  let next: number | undefined;
  for (let ms = 3000; ms <= 90_000 && next === undefined; ms += 3000) { s.pass(3000); if ((await s.round(WEST, HIT, tickOf(s))).juno) next = ms; }
  assert.ok(next !== undefined && next >= ANSWER_MS && next <= ANSWER_MS + 6000, `juno after ${next} ms`);
  const t = await team(c);
  t.pos.juno = { x: -130, y: 130 };
  await t.round(WEST, FALLEN, tickOf(t));
  t.pass(3000);
  Object.assign(t.pos, { otto: { x: -300, y: 160 } });
  t.is.otto = { fighting: true };
  await t.round({ x: -300, y: 170 }, HIT, tickOf(t));
  assert.ok((await t.round(WEST, HIT, tickOf(t))).juno);
});
