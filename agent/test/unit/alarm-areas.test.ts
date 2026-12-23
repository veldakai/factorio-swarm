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
  assert.ok((await t.called({ x: 112, y: 0 })).includes('kit'), 'the same attack hits something in the area');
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
  const t = setup(c);
  await t.order('kit'); await t.order('mira');
  assert.deepEqual(await t.called(OUT), []);
  t.pass(1000);
  assert.deepEqual(await t.called(OUT, FALLEN, {}, 'transport-belt'), ['kit']);
  let second: number | undefined;
  for (let ms = 5000; ms <= ANSWER_MS + 10_000 && second === undefined; ms += 5000) { t.pass(5000); if ((await t.called(OUT)).includes('mira')) second = ms; }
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
    if (end === 'reported') assert.ok((await t.w.b.report(id, 'kit', 'done', 'it is held')).ok);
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
