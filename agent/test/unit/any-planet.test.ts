// A goal about making an item is met on any planet, is worked where the item is made, and rests where it was blocked twice for one reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { rememberByHand } from '../../src/by-hand-tool.ts';
import { Board } from '../../src/board.ts';
import { Beliefs, charterSig, type LatchState } from '../../src/beliefs.ts';
import { runCharter } from '../../src/driver.ts';
import { evaluate, loadCharter, tasksOf, type Charter, type GameEvent, type Goal } from '../../src/goals.ts';
import { sameReason } from '../../src/order-pace.ts';
import { BLOCKED_REST_TICKS, KEPT_TICKS, LINE_PER_MINUTE, madeOn, noteBlocked, noteMade, restsFor, type Planets } from '../../src/planets.ts';
import { Team, unitText } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

const T = 1_000_000;
const base = loadCharter('automated-base-1');
/** The plastic milestone of the real charter alone. */
const plastic: Charter = { ...base, goals: base.goals.filter((g) => g.id === 'scarce-item') };
const RATE = plastic.goals[0]!.children!.find((g) => g.id === 'plastic-rate-120')!;
const seeRate = (m: Memory, n: number, tick: number, frame = '10m') => m.remember(`production_${frame}`, 'me', { frame, rows: n ? [{ item: 'plastic-bar', produced: n, consumed: 0 }] : [] }, { tick, wall: 0 });
const plants = (m: Memory, n: number, tick: number, o: { modules?: number; missing?: string[] } = {}) =>
  rememberByHand(m, { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 10 } }, Array.from({ length: n }, (_, i) => ({ name: 'chemical-plant', x: 4 * i + 2, y: 5, status: 'working', makes: ['plastic-bar'], inputs: 1, missing: o.missing ?? [], ...(o.modules ? { modules: o.modules } : {}) })), { tick, wall: 0 });
/** What mira saw on Vulcanus: so much plastic a minute, by two plants. */
const vulcanus = (n = 80, tick = T, o: { modules?: number; missing?: string[] } = {}): Memory => { const m = new Memory(); m.moveTo('vulcanus'); seeRate(m, n, tick); plants(m, 2, tick, o); return m; };
const known = (m: Memory, tick = T): Planets => { const p: Planets = {}; noteMade(p, m, plastic, 'mira', tick); return p; };
const verdicts = (memory: Memory, planets: Planets | undefined, tick = T) => evaluate(plastic, { memory, events: [], tick, ...(planets ? { planets } : {}) });

test('a rate counts what all planets make together: 80 on Vulcanus are 80 of 120 on Nauvis, with 40 at home it is met, below that not', () => {
  const p = known(vulcanus()), home = new Memory();
  seeRate(home, 0, T);
  const part = verdicts(home, p).get('plastic-rate-120')!;
  assert.equal(part.status, 'not_done');
  assert.match(part.reason, /^80 of 120 plastic-bar per minute over 10 minutes on all planets \(0 on nauvis; 80 on vulcanus 0 min ago\)$/);
  assert.match(verdicts(home, undefined).get('plastic-rate-120')!.reason, /^0 of 120 plastic-bar per minute over 10 minutes/);
  seeRate(home, 39.99, T);
  assert.equal(verdicts(home, p).get('plastic-rate-120')!.status, 'not_done');
  seeRate(home, 40, T);
  assert.equal(verdicts(home, p).get('plastic-rate-120')!.status, 'done');
});

test('a look on another planet counts for two hours, to the tick; after that it is named and not counted', () => {
  const p = known(vulcanus(120)), home = new Memory();
  assert.equal(verdicts(home, p, T + KEPT_TICKS).get('plastic-rate-120')!.status, 'done');
  seeRate(home, 0, T + KEPT_TICKS + 1);
  const old = verdicts(home, p, T + KEPT_TICKS + 1).get('plastic-rate-120')!;
  assert.equal(old.status, 'not_done');
  assert.match(old.reason, /^0 of 120 .*120 on vulcanus 120 min ago, too old to count/);
});

test('runs_itself and has_modules hold when the machines on another planet do; what lacks there is named', () => {
  const home = new Memory(), both = verdicts(home, known(vulcanus(80, T, { modules: 2 })), T + KEPT_TICKS);
  assert.equal(both.get('plastic-plants')!.status, 'done');
  assert.match(both.get('plastic-plants')!.reason, /^on vulcanus: 2 of 2 chemical-plant making plastic-bar/);
  assert.equal(both.get('plastic-modules')!.status, 'done');
  const bare = verdicts(home, known(vulcanus(80, T, { missing: ['coal: by hand'] })));
  assert.notEqual(bare.get('plastic-plants')!.status, 'done');
  assert.match(bare.get('plastic-plants')!.reason, /on vulcanus: 0 of 2 .*coal: by hand/);
  assert.match(bare.get('plastic-modules')!.reason, /on vulcanus: 0 of 2 chemical-plant making plastic-bar with modules/);
  assert.equal(verdicts(home, known(vulcanus(80, T, { modules: 2 }))).get('plastic-arrives')!.status, 'unknown', 'what must arrive on Nauvis is seen on Nauvis');
});

test('the facts of an agent go to the board from any planet, also from what it remembers of one it left; a machine it no longer sees goes, that of a teammate stays', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
  try {
    const m = vulcanus(), board = new Board(dir);
    m.moveTo('nauvis');
    await board.planets((p) => noteMade(p, m, plastic, 'mira', T));
    const read = await new Board(dir).planets(() => {});
    assert.deepEqual(madeOn(read, 'nauvis', 'plastic-bar'), { surface: 'vulcanus', n: 80 });
    assert.equal(Object.keys(read.made!.vulcanus!.machines).length, 2);
    m.moveTo('vulcanus'); plants(m, 1, T + 10);
    noteMade(read, m, plastic, 'mira', T + 10);
    assert.equal(Object.keys(read.made!.vulcanus!.machines).length, 1);
    noteMade(read, new Memory(), plastic, 'otto', T + 10);
    noteMade(read, new Memory(), plastic, 'mira', T + 10);
    assert.equal(Object.keys(read.made!.vulcanus!.machines).length, 1, 'an agent with an empty memory takes nothing away');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an item is made elsewhere when a line there makes more than here; a mall machine is no line', () => {
  const at = (there: number, here: number): boolean => { const p = known(vulcanus(there)), home = new Memory(); seeRate(home, here, T); noteMade(p, home, plastic, 'otto', T); return !!madeOn(p, 'nauvis', 'plastic-bar'); };
  assert.equal(at(LINE_PER_MINUTE, 0), true);
  assert.equal(at(LINE_PER_MINUTE - 0.1, 0), false);
  assert.equal(at(80, 20), true);
  assert.equal(at(80, 80), false);
  assert.equal(madeOn(undefined, 'nauvis', 'plastic-bar'), undefined);
});

test('the same reason twice rests the goal for three hours, to the tick; another reason starts anew; an edited check is another goal', () => {
  const p: Planets = { places: ['nauvis', 'vulcanus'] }, same = (a: string, b: string) => sameReason(a, b, 'plastic-bar');
  noteBlocked(p, RATE, 'nauvis', 'No reachable coal on Nauvis, the nearest patch is 700 tiles away', T, [], same);
  assert.equal(restsFor(p, RATE, 'nauvis', T, []), undefined);
  noteBlocked(p, RATE, 'nauvis', 'I need 40 pipes for the plastic', T + 10, [], same);
  assert.equal(restsFor(p, RATE, 'nauvis', T + 10, []), undefined, 'another reason');
  noteBlocked(p, RATE, 'nauvis', 'there are no pipes left to connect the plastic plants', T + 20, [], same);
  assert.match(restsFor(p, RATE, 'nauvis', T + 20 + BLOCKED_REST_TICKS - 1, [])!, /no pipes left/);
  assert.equal(restsFor(p, RATE, 'nauvis', T + 20 + BLOCKED_REST_TICKS, []), undefined);
  assert.equal(restsFor(p, RATE, 'vulcanus', T + 21, []), undefined, 'the rest is of the place');
  assert.equal(restsFor(p, { ...RATE, check: { kind: 'rate', item: 'plastic-bar', perMinute: 60, windowMinutes: 10 } }, 'nauvis', T + 21, []), undefined);
});

test('a rest is only for making an item, and only once another planet is known; a technology its reason names ends it when it is researched', () => {
  const same = () => true, rests = (p: Planets, g: Goal, researched: string[] = []) => restsFor(p, g, 'nauvis', T, researched), twice = (p: Planets, g: Goal) => { for (let i = 0; i < 2; i++) noteBlocked(p, g, 'nauvis', 'needs coal-liquefaction first, plastics alone is no help', T, ['plastics'], same); return p; };
  assert.equal(rests(twice({ places: ['nauvis'] }, RATE), RATE), undefined, 'a base on one planet tries again as before');
  const arrives = plastic.goals[0]!.children!.find((g) => g.id === 'plastic-arrives')!;
  assert.equal(rests(twice({ places: ['nauvis', 'vulcanus'] }, arrives), arrives), undefined);
  const p = twice({ places: ['nauvis', 'vulcanus'] }, RATE);
  assert.ok(rests(p, RATE, ['plastics', 'lasers']));
  assert.equal(rests(p, RATE, ['plastics', 'coal-liquefaction']), undefined);
});

test('sameReason: what is lacking counts, not the wording nor the item of the goal', () => {
  const same = (a: string, b: string) => sameReason(a, b, 'plastic-bar');
  assert.ok(same('No reachable coal on Nauvis; the nearest patch is 700 tiles away', 'There is no coal in reach here, a belt of 700 tiles would be needed'));
  assert.ok(!same('no coal for the plastic bars', 'the plastic bars lack a powered refinery'));
  assert.ok(!same('needs 20 steel plates', 'needs 20 copper plates'));
});

// Each pair is told as two agents would; the machines and places are the same in both of a pair that must differ.
for (const [a, b] of [
  ['no power at the purple science machines', 'the purple science machines lack electric furnaces'],
  ['no power at the coal drills', 'no coal reaches the plants'],
  ['the chemical plants lack power', 'the chemical plants lack coal'],
  ['no water reaches the oil refinery', 'no power reaches the oil refinery'],
  ['the labs on Nauvis need purple science', 'the labs on Nauvis need yellow science'],
  ['the chemical plants lack petroleum gas', 'there are no chemical plants left to place'],
  ['needs crude oil at the refinery', 'needs heavy oil at the refinery'],
  ['the purple science machines are not connected', 'the purple science machines cannot be reached, biters'],
  ['no power for the pump that brings the water', 'the pump brings no water'],
  ['missing 30 inserters to feed coal', 'missing 100 transport belts to bring coal'],
] as const) test(`two causes: "${a}" and "${b}"`, () => { assert.ok(!sameReason(a, b, 'plastic-bar')); assert.ok(!sameReason(b, a, 'plastic-bar')); });
for (const [a, b] of [
  ['no coal reaches the plants', 'the chemical plants still wait for coal'],
  ['no coal reaches the plants', 'coal is missing: the nearest field is 700 tiles off'],
  ['no coal reaches the plants', 'the plants are out of coal'],
  ['missing 30 inserters to feed coal', 'needs 12 inserters at the plants'],
  ['no power at the purple science machines', 'the machines for purple science have no electricity'],
  ['the purple science machines lack electric furnaces', 'I need 30 electric furnaces for purple science'],
  ['the refinery needs petroleum gas', 'no petroleum gas comes to the chemical plants'],
  ['no fuel for the boilers', 'the boilers have no coal'],
  ['the silo waits for engine units', 'no engine units are left'],
  ['a human must allow the demolition', 'waits until the human allows the demolition of the wall'],
] as const) test(`one cause: "${a}" and "${b}"`, () => { assert.ok(sameReason(a, b, 'plastic-bar')); assert.ok(sameReason(b, a, 'plastic-bar')); });

test('the newest look says where an item is made: a later 1 minute look that shows none ends the 10 minute one; an old one still keeps the goal off Nauvis', () => {
  const m = vulcanus(80, T), p = known(m);
  assert.equal(madeOn(known(m, T + 10 * KEPT_TICKS), 'nauvis', 'plastic-bar')?.n, 80);
  seeRate(m, 0, T + 3600, '1m');
  noteMade(p, m, plastic, 'mira', T + 3600);
  assert.equal(madeOn(p, 'nauvis', 'plastic-bar'), undefined);
  seeRate(m, 90, T + 7200, '1m');
  noteMade(p, m, plastic, 'mira', T + 7200);
  assert.equal(madeOn(p, 'nauvis', 'plastic-bar')?.n, 90);
});

test('a rate of another planet counts as none once a newer look of any frame shows none there; one at the same tick or older does not end it', () => {
  const rate = (tick: number, frame: string, n = 0) => { const m = vulcanus(130, T); seeRate(m, n, tick, frame); return verdicts(new Memory(), known(m, T + 7200), T + 7200).get('plastic-rate-120')!.status; };
  for (const frame of ['1m', '1h']) {
    assert.notEqual(rate(T + 3600, frame), 'done', frame);
    assert.equal(rate(T, frame), 'done', 'the same tick');
    assert.equal(rate(T - 3600, frame), 'done', 'an older look');
    assert.equal(rate(T + 3600, frame, 5), 'done', 'some is made');
  }
});

test('a space platform is no planet: nothing is made there for good, and knowing one gives no goal a rest', () => {
  const m = new Memory();
  m.moveTo('platform-3');
  seeRate(m, 80, T);
  const p = known(m);
  assert.equal(madeOn(p, 'nauvis', 'plastic-bar'), undefined);
  for (let i = 0; i < 2; i++) noteBlocked(p, RATE, 'nauvis', 'no coal', T, [], () => true);
  assert.equal(restsFor(p, RATE, 'nauvis', T, []), undefined);
});

test('a goal that was done stays done when the look on the other planet gets old, also after a restart; a newer look that shows less ends it, and one never done is not done by an old look', () => {
  const p = known(vulcanus(120, T)), events: GameEvent[] = [], late = T + KEPT_TICKS + 1;
  const home = (tick: number): Memory => { const m = new Memory(); seeRate(m, 0, tick); return m; };
  const at = (b: Beliefs): string[] => ['plastic-rate-120', 'plastic-plants'].map((id) => b.standing(id).status);
  const b = new Beliefs({ charter: plastic, memory: home(T), events });
  b.evaluate(T, false, undefined, p);
  assert.deepEqual(at(b), ['done', 'done']);
  b.evaluate(late, false, undefined, p);
  assert.deepEqual(at(b), ['done', 'done']);
  assert.ok(!b.failing().some((g) => ['plastic-rate-120', 'plastic-plants'].includes(g.id)), 'nor does a final check open its unit again');
  assert.match(b.standing('plastic-rate-120').reason, /held when last looked at.*120 on vulcanus 120 min ago, too old/);
  const again = new Beliefs({ charter: plastic, memory: home(late), events: [] });
  again.load(b.save(() => ({ attempts: 0, lookTurns: 0 }), false));
  again.evaluate(late, false, undefined, p);
  assert.deepEqual(at(again), ['done', 'done']);
  const both = home(T), sum = known(vulcanus(80, T)), c = new Beliefs({ charter: plastic, memory: both, events: [] });
  seeRate(both, 40, T);
  c.evaluate(T, false, undefined, sum);
  c.evaluate(late, false, undefined, sum);
  assert.equal(c.standing('plastic-rate-120').status, 'done', 'made on two planets, both looks old');
  const never = new Beliefs({ charter: plastic, memory: home(late), events: [] });
  never.evaluate(late, false, undefined, p);
  assert.ok(at(never).every((s) => s !== 'done'));
  noteMade(p, vulcanus(50, late), plastic, 'mira', late);
  b.evaluate(late, false, undefined, p);
  assert.notEqual(b.standing('plastic-rate-120').status, 'done', 'a newer look shows 50');
  const stopped = vulcanus(120, T);
  seeRate(stopped, 0, T + 60, '1m');
  const q = known(stopped, T + 60);
  again.evaluate(late, false, undefined, q);
  assert.notEqual(again.standing('plastic-rate-120').status, 'done', 'the line stood still at the newest look');
});

type Said = { prompts: string[]; chat: string[] };
/** A stay run of one agent for some game hours; every turn ends with what claim says. */
async function play(o: { dir?: string; seed?: LatchState; charter?: Charter; memory?: Memory; tick?: number; hours: number; agent?: string; away?: () => { surface: string } | undefined; claim?: (prompt: string) => string | undefined }): Promise<Said> {
  const out: Said = { prompts: [], chat: [] }, ac = new AbortController(), charter = o.charter ?? plastic, memory = o.memory ?? new Memory(), from = o.tick ?? T;
  let tick = from;
  await runCharter({ agent: o.agent ?? 'otto', charter, memory, events: [], ...(o.seed ? { seed: o.seed } : {}), tracer: createTracer({ sink: () => {} }), signal: ac.signal, clock: { tick: async () => tick },
    ...(o.dir ? { team: new Team({ board: new Board(o.dir), agent: o.agent ?? 'otto', charter, memory }) } : {}), ...(o.away ? { away: o.away as never } : {}),
    sleep: async () => { tick += 1800; if (tick - from > o.hours * 216_000) ac.abort(new Error('over')); },
    stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (l: string) => { out.chat.push(l); } },
    runOne: async (prompt: string) => {
      out.prompts.push(prompt);
      tick += 600;
      if (out.prompts.length > 400 || tick - from > o.hours * 216_000) ac.abort(new Error('over'));
      const reason = o.claim?.(prompt);
      return { kind: 'done', steps: 2, costUsd: 0, text: 'x', messages: [], ...(reason ? { claim: { status: 'blocked', reason } } : {}) } as never;
    } });
  return out;
}
const goalsOf = (s: Said): string[] => s.prompts.flatMap((p) => /^Your goal now: (.*)$/m.exec(p)?.[1] ?? []);
const titled = (id: string): string => plastic.goals[0]!.children!.find((g) => g.id === id)!.title;

for (const team of [true, false]) test(`an agent on Nauvis with 80 plastic a minute known on Vulcanus is given what arrives, never the making (${team ? 'on a board' : 'alone'})`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
  try {
    const memory = vulcanus(80, T, { missing: ['coal: by hand'] });
    memory.moveTo('nauvis');
    seeRate(memory, 0, T);
    const run = await play({ ...(team ? { dir } : {}), memory, hours: 2, claim: () => undefined });
    assert.deepEqual([...new Set(goalsOf(run))], [titled('plastic-arrives')]);
    assert.ok(!run.prompts.some((p) => /clear what blocks one of these[^]*120 plastic bars/.test(p)));
    assert.ok(!run.chat.some((l) => /120 plastic|2 chemical plants/.test(l)), run.chat.join(' | '));
    const free = run.prompts.filter((p) => /Not to be worked here/.test(p));
    for (const p of free) assert.match(p, /- 120 plastic bars.*its goods are on vulcanus, where 80 a minute are made/);
    const before = await play({ hours: 0.2, claim: () => undefined });
    assert.equal(goalsOf(before)[0], titled('plastic-plants'), 'nothing known of Vulcanus: as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an agent on Vulcanus is told the goals whose goods are there, as they read now', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
  try {
    const run = await play({ dir, memory: vulcanus(80, T, { modules: 1 }), hours: 0.1, agent: 'mira', away: () => ({ surface: 'vulcanus' }) });
    const p = run.prompts.find((x) => /most useful thing there is to do on this planet/.test(x))!;
    assert.match(p, /Goals of the team that are worked here[^]*- 120 plastic bars.*Now: 80 of 120/);
    assert.ok(!p.includes(titled('plastic-modules')), 'met here');
    assert.ok(!p.includes(titled('plastic-arrives')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an agent on Vulcanus is asked for a new look when the last one there is over two hours old, not before', async () => {
  for (const [age, asked] of [[KEPT_TICKS, false], [KEPT_TICKS + 1, true]] as const) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
    try {
      await new Board(dir).planets((p) => noteMade(p, vulcanus(130, T - age), plastic, 'otto', T));
      const m = new Memory();
      m.moveTo('vulcanus');
      const run = await play({ dir, memory: m, hours: 0.1, agent: 'mira', away: () => ({ surface: 'vulcanus' }) });
      const p = run.prompts.find((x) => /worked here/.test(x))!;
      assert.equal(/120 plastic bars.*The last look at it here is 120 min old.*look_production 10m first/.test(p), asked);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

for (const team of [true, false]) test(`a goal the charter got after its part was done is given to an agent after the reload (${team ? 'on a board' : 'alone'})`, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
  try {
    const part = plastic.goals[0]!, arrives = 'plastic-arrives', was: Charter = { ...plastic, goals: [{ ...part, children: part.children!.filter((g) => g.id !== arrives) }] };
    // another part that nobody can finish keeps the final check, which would open the unit too, from ever coming
    const other = { id: 'other', title: 'Other', kind: 'milestone' as const, children: [{ id: 'iron', title: 'Iron', kind: 'task' as const, check: { kind: 'state' as const, is: 'inventory_at_least' as const, item: 'iron-plate', count: 5 } }] };
    const now: Charter = { ...plastic, was: [charterSig(was)], goals: [part, other] }, done = { done: true, reason: 'made', tick: T - 10, attempts: 0, lookTurns: 0 };
    const seed: LatchState = { charter: plastic.name, version: plastic.version, sig: charterSig(was), goals: Object.fromEntries([part.id, ...tasksOf(was.goals[0]!).map((g) => g.id)].map((id) => [id, done])) };
    const memory = vulcanus(130, T, { modules: 2 });
    memory.moveTo('nauvis');
    if (team) {
      const board = new Board(dir), unit = new Team({ board, agent: 'otto', charter: now, memory }).units.find((u) => u.id === part.id)!;
      await board.ensureTask(unitText(unit), 'team', false);
      const task = (await board.allTasks('otto')).find((t) => t.goal === unitText(unit))!;
      await board.claimTask(task.id, 'otto');
      await board.complete(task.id, 'otto', 'done', 'its goals hold');
    }
    const run = await play({ ...(team ? { dir } : {}), charter: now, seed, memory, hours: 0.2 });
    assert.equal(goalsOf(run)[0], titled(arrives));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the only finisher is on Vulcanus when the charter gets the goal: a teammate on Nauvis is given it, and no other part is opened', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
  try {
    const part = plastic.goals[0]!, arrives = 'plastic-arrives';
    const holds = (id: string, item: string): Goal => ({ id, title: id, kind: 'milestone', children: [{ id: `${id}-held`, title: `${id} held`, kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item, count: 5 } }] });
    const kept = holds('kept', 'copper-plate'), open = holds('open', 'iron-plate'); // open: keeps the final check from ever coming
    const was: Charter = { ...plastic, goals: [{ ...part, children: part.children!.filter((g) => g.id !== arrives) }, kept, open] };
    const now: Charter = { ...plastic, was: [charterSig(was)], goals: [part, kept, open] }, done = { done: true, reason: 'made', tick: T - 10, attempts: 0, lookTurns: 0 };
    const seed: LatchState = { charter: plastic.name, version: plastic.version, sig: charterSig(was), goals: Object.fromEntries(was.goals.slice(0, 2).flatMap((g) => [g.id, ...tasksOf(g).map((x) => x.id)]).map((id) => [id, done])) };
    const board = new Board(dir), units = new Team({ board, agent: 'mira', charter: now, memory: new Memory() }).units;
    for (const u of units.filter((x) => x.id !== 'open')) {
      await board.ensureTask(unitText(u), 'team', false);
      const task = (await board.allTasks('mira')).find((t) => t.goal === unitText(u))!;
      await board.claimTask(task.id, 'mira');
      await board.complete(task.id, 'mira', 'done', 'its goals hold');
    }
    const states = async () => Object.fromEntries((await new Board(dir).allTasks('otto')).flatMap((t) => { const u = units.find((x) => unitText(x) === t.goal); return u ? [[u.id, t.state]] : []; }));
    await play({ dir, charter: now, seed, memory: vulcanus(130, T, { modules: 2 }), hours: 0.1, agent: 'mira', away: () => ({ surface: 'vulcanus' }) });
    const { [part.id]: opened, kept: other } = await states();
    assert.deepEqual([opened, other], ['open', 'done']);
    const memory = vulcanus(130, T, { modules: 2 });
    memory.moveTo('nauvis');
    assert.equal(goalsOf(await play({ dir, charter: now, memory, hours: 0.1 }))[0], titled(arrives));
    assert.equal((await states()).kept, 'done');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a goal blocked twice for the same reason rests for the whole team, also after a restart, and comes back after three hours; with another reason each time it does not rest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-')), other = fs.mkdtempSync(path.join(os.tmpdir(), 'planets-'));
  const one: Charter = { ...plastic, goals: [{ id: 'made', title: 'Made', kind: 'milestone', children: [RATE] }] };
  try {
    for (const d of [dir, other]) await new Board(d).planets((p) => { p.places = ['nauvis', 'vulcanus']; });
    const no = ['no coal in reach on Nauvis', 'there is no coal here, the field is 700 tiles off'];
    let n = 0;
    const first = await play({ dir, charter: one, hours: 2, claim: () => no[n++ % 2] });
    assert.equal(goalsOf(first).length, 2);
    assert.equal(goalsOf(await play({ dir, charter: one, hours: 0.5, tick: T + 2.1 * 216_000, agent: 'juno', claim: () => no[0] })).length, 0, 'a teammate, a new process');
    assert.ok(goalsOf(await play({ dir, charter: one, hours: 1, tick: T + 3.2 * 216_000, agent: 'juno', claim: () => no[0] })).length > 0, 'the rest is over');
    const lacks = ['no coal in reach', 'needs 40 pipes', 'the refinery lacks power', 'needs 20 steel plates'];
    n = 0;
    assert.ok(goalsOf(await play({ dir: other, charter: one, hours: 1, claim: () => lacks[n++ % 4] })).length >= 4);
  } finally { for (const d of [dir, other]) fs.rmSync(d, { recursive: true, force: true }); }
});
