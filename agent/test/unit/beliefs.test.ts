// Unit: one belief record per goal, and the one rule that says what counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../../../rig/src/memory.ts';
import { Beliefs, charterSig, contradictsWord, type BeliefOptions, type LatchState, type Word } from '../../src/beliefs.ts';
import type { Charter, GameEvent, Goal } from '../../src/goals.ts';

const DRILL = 'burner-mining-drill';
const wood: Goal = { id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } };
const fuel: Goal = { id: 'fuel', title: 'A fuelled drill', kind: 'task', check: { kind: 'state', is: 'has_fuel', entity: DRILL, count: 1 } };
const aim: Goal = { id: 'aim', title: 'A drill into a furnace', kind: 'task', check: { kind: 'state', is: 'output_into', entity: DRILL, into: ['stone-furnace'], count: 1 } };
const part = (id: string, ...children: Goal[]): Goal => ({ id, title: id, kind: 'milestone', children });
const charterOf = (...goals: Goal[]): Charter => ({ name: 'one', version: 1, text: 'x', profile: {}, goals });

/** Beliefs over a fresh Memory, with hands to change what was looked at. */
function setup(c: Charter, o: Partial<BeliefOptions> = {}) {
  const memory = new Memory(), events: GameEvent[] = [];
  return { memory, events, b: new Beliefs({ charter: c, memory, events, ...o }),
    bag: (tick: number, n: number) => memory.remember('inventory', 'me', [{ name: 'wood', count: n }], { tick, wall: 0 }),
    drill: (tick: number, coal: number, into = 'stone-furnace') => memory.remember('at', 'd', { name: DRILL, type: 'mining-drill', position: { x: 5, y: 5 }, status: 'working', fuel: coal ? [{ name: 'coal', count: coal }] : [], drop_target: { name: into, position: { x: 5, y: 7 } } } as any, { tick, wall: tick }) };
}
const status = (b: Beliefs, ...ids: string[]) => ids.map((id) => b.standing(id).status);

test('a milestone counts by what was ever done, a condition by what holds now', () => {
  const s = setup(charterOf(part('p', wood, fuel)));
  assert.deepEqual([...status(s.b, 'wood', 'fuel'), s.b.now('wood').reason], ['unknown', 'unknown', 'not evaluated']);
  s.bag(100, 2); s.drill(100, 5); s.b.evaluate(100);
  assert.deepEqual(status(s.b, 'wood', 'fuel', 'p'), ['done', 'done', 'done']);
  s.bag(200, 0); s.drill(200, 0); s.b.evaluate(200);
  assert.deepEqual([s.b.now('wood').status, s.b.now('fuel').status], ['not_done', 'not_done']);
  assert.deepEqual([s.b.everDone('wood'), s.b.everDone('fuel'), s.b.everDone('p')], [true, true, true]);
  assert.deepEqual(status(s.b, 'wood', 'fuel', 'p'), ['done', 'not_done', 'not_done']);
  assert.equal(s.b.standing('p').reason, '1 of 2 done, 1 not done', 'the part counts its parts as they stand');
  assert.equal(s.b.reached().get('p')!.status, 'done');
});

test('goal_done is recorded once per goal, parts after their goals', () => {
  const s = setup(charterOf(part('p', wood)));
  s.bag(100, 2); s.b.evaluate(100); s.bag(200, 0); s.b.evaluate(200); s.bag(300, 2); s.b.evaluate(300);
  assert.deepEqual(s.events.map((e) => [e.tick, e.data!.id]), [[100, 'wood'], [100, 'p']]);
});

test('a part was done once each of its goals was, also when never all at the same time', () => {
  const s = setup(charterOf(part('p', wood, fuel)));
  s.bag(100, 2); s.drill(100, 0); s.b.evaluate(100);
  assert.equal(s.b.everDone('p'), false);
  s.bag(200, 0); s.drill(200, 5); s.b.evaluate(200);
  assert.equal(s.b.everDone('p'), true);
});

test('age is that of the look behind the verdict, taken at the evaluation', () => {
  const s = setup(charterOf(wood, fuel));
  s.bag(600, 2); s.b.evaluate(1200);
  assert.deepEqual([s.b.age('wood'), s.b.age('fuel')], [10, undefined]);
  s.bag(1800, 2);
  assert.equal(s.b.age('wood'), 10, 'a newer look counts from the next evaluation on');
});

test('told: done with source and age, never part of the record, gone when it is withdrawn', () => {
  let word: Word | undefined = { by: 'mira', ageMs: 5000 };
  const s = setup(charterOf(part('p', wood)), { word: (id) => (id === 'wood' ? word : undefined) });
  s.b.evaluate(100);
  assert.deepEqual(s.b.standing('wood'), { status: 'done', reason: 'told by mira 5 s ago', source: 'told' });
  assert.deepEqual(s.b.standing('p'), { status: 'done', reason: 'all 1 done (told)', source: 'told' });
  assert.deepEqual([s.b.now('wood').status, s.b.everDone('wood'), s.b.everDone('p'), s.events.length], ['unknown', false, false, 0]);
  assert.equal(s.b.nextOpen(), undefined, 'told work is not open');
  const a = s.b.attributes(s.b.reached(), s.b.report());
  assert.deepEqual([a['swarm.verdict.wood'], a['swarm.verdict_source.wood'], a['swarm.told_by.wood'], a['swarm.told_age_s.wood']], ['done', 'told', 'mira', 5]);
  word = { by: 'mira', ageMs: 90_000 };
  assert.match(s.b.standing('wood').reason, /2 min ago/);
  word = undefined;
  assert.deepEqual(status(s.b, 'wood', 'p'), ['unknown', 'unknown']);
});

test('the lists: never done, broken, unknown, conditions that do not hold', () => {
  const s = setup(charterOf(part('p', fuel, wood, { ...aim, later: 'not yet' })));
  s.drill(100, 5); s.b.evaluate(100);
  const ids = (gs: Goal[]) => gs.map((g) => g.id), p = s.b.nodes[0]!.g;
  assert.deepEqual([ids(s.b.open(p, true)), ids(s.b.unknown(p)), ids(s.b.failing())], [['wood'], ['wood'], []]);
  s.drill(200, 0); s.b.evaluate(200);
  assert.deepEqual([ids(s.b.open(p, false)), ids(s.b.open(p, true)), ids(s.b.broken()), ids(s.b.failing())], [['wood'], ['wood', 'fuel'], ['fuel'], ['fuel']], 'never done comes first, a later goal never');
  assert.equal(s.b.nextOpen()?.id, 'wood');
  assert.equal(s.b.nextOpen(new Set(['wood'])), undefined);
  s.bag(300, 0); s.b.evaluate(300);
  assert.deepEqual(ids(s.b.open(p, true)), ['wood', 'fuel'], 'a goal never done and not done now is listed once');
});

test('failing: in a team only the conditions this agent owns, by its own looks whatever it was told', () => {
  const s = setup(charterOf(fuel, aim), { owns: (id) => id === 'fuel', word: () => ({ by: 'mira' }) });
  s.b.evaluate(100);
  assert.deepEqual(s.b.failing().map((g) => g.id), ['fuel']);
  assert.equal(s.b.standing('fuel').status, 'done');
});

test('a stage that moves on: fuel that held once stands and is left to upkeep, where a drill drops is not', () => {
  const s = setup(charterOf(part('p', fuel, aim)), { moving: true });
  s.drill(100, 0, 'wooden-chest'); s.b.evaluate(100);
  assert.deepEqual([status(s.b, 'fuel', 'aim'), s.b.leftToUpkeep()], [['not_done', 'not_done'], []], 'never held: no allowance');
  s.drill(200, 5); s.b.evaluate(200); s.drill(300, 0, 'wooden-chest'); s.b.evaluate(300);
  assert.deepEqual(status(s.b, 'fuel'), ['done']);
  assert.match(s.b.standing('fuel').reason, /^held earlier, left to upkeep \(now: 0 of 1/);
  assert.notEqual(s.b.standing('aim').status, 'done');
  assert.equal(s.b.report().get('fuel')!.status, 'not_done', 'the trace and the summary say what holds now');
  assert.deepEqual(s.b.leftToUpkeep().map((g) => g.id), ['fuel']);
});

test('a part whose only broken goal is left to upkeep stands itself', () => {
  const s = setup(charterOf(part('p', fuel)), { moving: true });
  s.drill(100, 5); s.b.evaluate(100); s.drill(200, 0); s.b.evaluate(200);
  assert.deepEqual(status(s.b, 'fuel', 'p'), ['done', 'done']);
});

test('a part is late at its deadline, not a tick before', () => {
  const s = setup(charterOf({ ...part('p', wood), deadlineHours: 1 }));
  s.b.evaluate(215_999);
  assert.equal(s.b.standing('p').status, 'unknown');
  s.b.evaluate(216_000);
  assert.match(s.b.standing('p').reason, /^not done after 1 game hours/);
  assert.equal(s.b.standing('p').status, 'late');
});

test('the saved state keeps its format, survives a round trip and is refused for another goal tree', () => {
  const c = charterOf(part('p', wood, fuel)), s = setup(c);
  s.bag(100, 2); s.b.evaluate(100);
  const saved = s.b.save((id) => (id === 'fuel' ? { attempts: 2, lookTurns: 1 } : { attempts: 0, lookTurns: 0 }), true);
  assert.deepEqual(saved, { charter: 'one', version: 1, sig: charterSig(c), doneSaid: true, goals: {
    wood: { done: true, reason: '2 wood in the inventory', tick: 100, attempts: 0, lookTurns: 0 }, fuel: { done: false, reason: '', tick: 0, attempts: 2, lookTurns: 1 } } });
  const old = JSON.parse(JSON.stringify(saved)) as LatchState, n = setup(c);
  assert.equal(n.b.load(old), true);
  assert.deepEqual([n.b.everDone('wood'), n.b.everDone('fuel'), n.b.standing('wood').reason], [true, false, '2 wood in the inventory']);
  assert.deepEqual(n.events, [{ tick: 100, name: 'goal_done', data: { id: 'wood' } }]);
  n.b.evaluate(500);
  assert.deepEqual(n.b.save(() => ({ attempts: 0, lookTurns: 0 }), false).goals, { wood: old.goals.wood }, 'the first tick and reason stay');
  for (const bad of [undefined, { ...old, version: 2 }, { ...old, sig: undefined }, { ...old, charter: 'two' }]) assert.equal(setup(c).b.load(bad as LatchState | undefined), false);
});

test('a condition done in a saved state is read anew', () => {
  const c = charterOf(fuel), s = setup(c);
  s.b.load({ charter: 'one', version: 1, sig: charterSig(c), goals: { fuel: { done: true, reason: 'held', tick: 5, attempts: 0, lookTurns: 0 } } });
  s.b.evaluate(100);
  assert.deepEqual([s.b.reached().get('fuel')!.status, s.b.standing('fuel').status], ['done', 'unknown']);
});

test('a new tree from the planner keeps the records of the goals it kept', () => {
  const s = setup(charterOf(part('p', wood)));
  s.bag(100, 2); s.b.evaluate(100);
  s.b.setCharter(charterOf(part('p', wood, fuel)));
  s.b.evaluate(200);
  assert.deepEqual([status(s.b, 'wood', 'fuel', 'p'), s.b.nextOpen()?.id], [['done', 'unknown', 'unknown'], 'fuel']);
});

test('contradictsWord: only a look since the word, at the reported place', () => {
  const s = setup(charterOf(fuel)), no = { status: 'not_done', reason: 'x' } as const, at = (x: number) => [{ name: DRILL, x, y: 5 }];
  assert.equal(contradictsWord(s.memory, fuel, no, at(5), 0), false, 'never looked');
  s.drill(100, 0);
  assert.equal(contradictsWord(s.memory, fuel, no, at(5), 99), true);
  assert.equal(contradictsWord(s.memory, fuel, no, at(5), 100), false, 'not newer than the word');
  assert.equal(contradictsWord(s.memory, fuel, no, at(9), 99), false, 'another place');
  assert.equal(contradictsWord(s.memory, fuel, { status: 'unknown', reason: 'x' }, at(5), 99), false);
  assert.equal(contradictsWord(s.memory, wood, no, at(5), 99), false, 'no entity to look at');
});
