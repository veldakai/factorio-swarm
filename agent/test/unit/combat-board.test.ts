// The combat role on the board: kept over a reload, who is still called to attacks, and that shared units do not wait for its holder.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, type CombatPhase, type Pos, type Standing } from '../../src/board.ts';
import { loadCharter } from '../../src/goals.ts';
import { Team, unitsOf } from '../../src/team.ts';

const AT: Record<string, Pos> = { kit: { x: 60, y: 0 }, mira: { x: 160, y: 0 } };
const PLACE = { x: 0, y: 0 };

function setup(c: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_000_000 }, w = { b: new Board(dir, { now: () => clock.t }) };
  const reload = () => { w.b = new Board(dir, { now: () => clock.t }); };
  /** Who is called to an alarm at PLACE. */
  const called = async (who = Object.keys(AT), standing: Record<string, Partial<Standing>> = {}) => {
    const me = (n: string) => ({ ...AT[n]!, alive: true, armed: true, foes: false, ...standing[n] });
    for (const n of who) await w.b.standing(n, me(n));
    const out: string[] = [];
    for (const n of who) {
      const r = await w.b.attackLook(n, [{ ...PLACE, name: 'boiler', type: 'entity_under_attack', tick: 60 }], me(n));
      if (r.verdicts[0]!.call || r.calls.some((x) => x.verdict.call)) out.push(n);
    }
    return out;
  };
  const role = async (by: string, phase: CombatPhase) => { await w.b.setCombat(by); await w.b.noteCombat(by, { phase }); };
  return { w, clock, reload, called, role };
}

test('the role is kept over a reload; only the holder writes; a new holder starts afresh', async (c) => {
  const s = setup(c);
  assert.equal(s.w.b.combat(), undefined);
  await s.w.b.setCombat('kit');
  assert.deepEqual(s.w.b.combat(), { by: 'kit', phase: 'scout', since: s.clock.t, rests: [] });
  await s.w.b.noteCombat('mira', { phase: 'attack' });
  assert.equal(s.w.b.combat()!.phase, 'scout');
  s.clock.t += 5000;
  await s.w.b.noteCombat('kit', { phase: 'attack', target: { x: 5, y: 6 }, rest: { x: 1, y: 2, ms: 1000, why: 'died there' } });
  s.reload();
  assert.deepEqual(s.w.b.combat(), { by: 'kit', phase: 'attack', since: s.clock.t, target: { x: 5, y: 6 }, rests: [{ x: 1, y: 2, until: s.clock.t + 1000, why: 'died there' }] });
  await s.w.b.setCombat('kit'); // the same holder again changes nothing
  assert.equal(s.w.b.combat()!.phase, 'attack');
  s.clock.t += 1000; // the rest ends exactly now
  await s.w.b.noteCombat('kit', { target: null });
  assert.deepEqual([s.w.b.combat()!.target, s.w.b.combat()!.rests], [undefined, []]);
  await s.w.b.setCombat('mira');
  assert.deepEqual([s.w.b.combat()!.by, s.w.b.combat()!.phase, s.w.b.combat()!.rests], ['mira', 'scout', []]);
  await s.w.b.setCombat(null);
  s.reload();
  assert.equal(s.w.b.combat(), undefined);
});

test('the role seen from another surface is the same', async (c) => {
  const s = setup(c);
  await s.w.b.setCombat('kit');
  s.w.b.surface = 'vulcanus';
  await s.w.b.noteCombat('kit', { phase: 'rest' });
  s.w.b.surface = 'nauvis';
  assert.equal(s.w.b.combat()!.phase, 'rest');
});

test('the nearest without the role; with it, in another phase, after one without an order', async (c) => {
  assert.deepEqual(await setup(c).called(), ['kit']);
  for (const phase of ['scout', 'prepare', 'rest'] as const) {
    const s = setup(c);
    await s.role('kit', phase);
    assert.deepEqual(await s.called(), ['mira'], phase);
  }
});

test('in another phase it is the last to be called, also after one with an order', async (c) => {
  const s = setup(c);
  await s.role('kit', 'prepare');
  assert.ok((await s.w.b.postHuman('human:lead', 'mira', ['build the wall'])).ok);
  assert.deepEqual(await s.called(), ['mira']);
});

test('attacking it is not called, also against one with an ordinary order; it is when nobody else can go', async (c) => {
  const s = setup(c);
  await s.role('kit', 'attack');
  const r = await s.w.b.postHuman('human:lead', 'mira', ['build the wall']);
  assert.ok(r.ok);
  assert.deepEqual(await s.called(), ['mira']);
  const alone = setup(c);
  await alone.role('kit', 'attack');
  assert.deepEqual(await alone.called(['kit']), ['kit'], 'the only agent');
  const unarmed = setup(c);
  await unarmed.role('kit', 'attack');
  assert.deepEqual(await unarmed.called(undefined, { mira: { armed: false } }), ['kit'], 'the other has no gun');
  const dead = setup(c);
  await dead.role('kit', 'attack');
  assert.deepEqual(await dead.called(undefined, { mira: { alive: false } }), ['kit'], 'the other is dead');
});

test('a shared unit does not wait for the holder while a teammate plays', async (c) => {
  const s = setup(c);
  const t = await s.w.b.ensureTask('coal: keep the chest filled', 'team', true);
  for (const n of ['mira', 'kit']) assert.ok((await s.w.b.claimTask(t.id, n)).ok);
  assert.equal(s.w.b.combatAside('kit'), false);
  await s.w.b.setCombat('kit');
  assert.equal(s.w.b.combatAside('kit'), true);
  const done = await s.w.b.complete(t.id, 'mira', 'done', 'its goals hold');
  assert.ok(done.ok);
  assert.equal(done.task.state, 'done');
});

test('the holder gives back its units and gets none; alone on the map it keeps them', async (c) => {
  const s = setup(c), charter = loadCharter('burner-city-2');
  const mk = (agent: string) => { const t = new Team({ board: s.w.b, agent, charter }); t.enableIdleWork(true); return t; };
  const a = mk('kit'), first = await a.assign(new Map());
  assert.ok(first.kind === 'work');
  await s.w.b.setCombat('kit');
  const alone = await a.assign(new Map());
  assert.equal(alone.kind === 'work' && alone.unit.id, first.unit.id, 'nobody else plays');
  const b = mk('mira'), other = await b.assign(new Map());
  assert.ok(other.kind === 'work');
  await s.w.b.claimArea('kit', { x1: 0, y1: 0, x2: 5, y2: 5 }, 'mine');
  assert.deepEqual(await a.assign(new Map()), { kind: 'wait', reason: 'I hold the combat role' });
  const tasks = await s.w.b.allTasks('kit');
  assert.equal(tasks.filter((t) => t.agent === 'kit' && t.state === 'claimed').length, 0);
  assert.equal((await s.w.b.myClaims('kit')).length, 0);
  assert.equal((await a.waitTurn('x', new Map())).kind, 'idle');
  assert.deepEqual(await a.retryFailed(unitsOf(charter).map((u) => u.id), false), []);
  await s.w.b.noteCombat('kit', { free: true });
  assert.equal((await a.assign(new Map())).kind, 'work', 'its kit waits: it works for the team meanwhile');
  await s.w.b.noteCombat('kit', { free: false });
  assert.deepEqual(await a.assign(new Map()), { kind: 'wait', reason: 'I hold the combat role' });
  await s.w.b.setCombat(null);
  assert.equal((await a.assign(new Map())).kind, 'work', 'without the role it takes units again');
});

test('the team ends without the holder\'s verdict on a shared unit', async (c) => {
  const s = setup(c), charter = loadCharter('burner-city-2'), shared = unitsOf(charter).find((u) => u.mode === 'shared')!;
  const t = await s.w.b.ensureTask(`${shared.id}: ${shared.title}`, 'team', true);
  for (const n of ['mira', 'kit']) assert.ok((await s.w.b.claimTask(t.id, n)).ok);
  const b = new Team({ board: s.w.b, agent: 'mira', charter });
  const waits = async () => (await b.completion([])).waiting.filter((w) => w.includes('kit'));
  assert.deepEqual(await waits(), [`${shared.id}: no fresh verdict from kit`]);
  await s.w.b.setCombat('kit');
  assert.deepEqual(await waits(), []);
});
