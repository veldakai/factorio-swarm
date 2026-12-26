// Projects: causes and needs with one owner until the result has held (projects.ts, board.ts, team.ts, driver.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import { PLACED } from '../../src/board-surface.ts';
import { withBoard } from '../../src/board-tools.ts';
import { Board, type BoardEvent } from '../../src/board.ts';
import { CARRY_OPEN_MS, CARRY_WINDOW_MS, CARRY_WRITE_MS } from '../../src/carry.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { BACK_MS, BEHIND_MS, FETCHES, MAX_OPEN, MAX_TURNS, MAX_WORK_MS, Projects, nestText, projectText, PROVE_MS, sameKey, SAME_PLACE_TILES, SILENT_MS, type Project, type TurnEnd, type Wanted } from '../../src/projects.ts';
import { Team } from '../../src/team.ts';
import { ToolRegistry, type Hands } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';

const MIN = 60_000, HOUR = 60 * MIN;
const item = (what: string, count = 10): Wanted => ({ kind: 'item', what, count });
/** The rules alone, over a list kept from call to call; every call is one operation of the board. */
const world = () => {
  const w = { now: 1e9, list: [] as Project[], stock: {} as Record<string, number>, researched: [] as string[], seen: {} as Record<string, number>, gone: new Set<string>(), surface: 'nauvis', n: 0, moves: [] as string[], tells: [] as string[] };
  const op = <T>(f: (ps: Projects) => T): T => {
    const ps = new Projects(w.list, { now: w.now, surface: w.surface, stock: (i) => w.stock[i] ?? 0, researched: w.researched, seen: (a) => w.seen[a], gone: (a) => w.gone.has(a), newId: () => 'j' + ++w.n });
    ps.tidy();
    const out = f(ps);
    w.moves.push(...ps.moves.map((m) => `${m.p.id} ${m.from ?? '-'}>${m.to}`)); w.tells.push(...ps.tells);
    return out;
  };
  const open = (key: string, source = 'test') => op((ps) => { const p = ps.open({ key, title: key, goal: `goal ${key}`, check: 'it runs', source }); assert.ok('id' in p, 'refused' in p ? p.refused : ''); return p; });
  const take = (agent: string) => op((ps) => { const p = ps.heldBy(agent) ?? ps.next(agent, () => 0); if (p && p.state !== 'held') ps.take(p, agent); return p; });
  /** The agent takes what is next for it, which has to be this one, and ends a turn so. */
  const turn = (agent: string, id: string, end: Partial<TurnEnd>) => { assert.equal(take(agent)?.id, id); return op((ps) => { const p = ps.get(id)!; ps.ended(p, { reason: 'x', ...end }); return p; }); };
  const states = () => w.list.map((p) => `${p.id} ${p.state}`).join(', ');
  return Object.assign(w, { op, open, take, turn, states });
};

test('a missing thing becomes a child of the same owner; done, it wakes its parent, whose next step is to fetch', () => {
  const w = world(), p = w.open('use>furnace');
  w.turn('kit', p.id, { status: 'blocked', reason: 'no bricks', want: item('stone-brick', 270) });
  const child = w.list[1]!;
  assert.deepEqual([p.state, p.owner, p.needs!.child, child.key, child.owner, child.for, child.state], ['waits', 'kit', child.id, 'make>stone-brick', 'kit', p.id, 'open']);
  assert.equal(w.take('juno'), undefined, 'both are kept for their owner');
  w.turn('kit', child.id, { status: 'done', reason: 'the furnaces run' });
  assert.equal(child.state, 'proving');
  assert.equal(w.take('kit'), undefined, 'the owner is free meanwhile');
  w.now += PROVE_MS - 1; w.op(() => {});
  assert.equal(child.state, 'proving');
  w.now++; w.op(() => {});
  assert.deepEqual([child.state, p.state, p.owner], ['done', 'open', 'kit']);
  // the chests show it before the ten minutes are over: at once
  w.turn('kit', p.id, { status: 'blocked', want: item('stone-brick', 270) });
  assert.equal(p.state, 'waits');
  w.stock['stone-brick'] = 269; w.op(() => {}); assert.equal(p.state, 'waits');
  w.stock['stone-brick'] = 270; w.op(() => {});
  assert.deepEqual([p.state, w.list[2]!.state], ['open', 'done']);
  w.turn('kit', p.id, { status: 'blocked', want: item('stone-brick', 270) });
  assert.deepEqual([p.state, p.needs!.fetched, w.list.length], ['held', 1, 3], 'the chests hold it: fetching is the next step, no child');
});

test('what the chests hold and is named again after two turns of fetching is there for something else: given up until more than twice as much and the need lie there, once a day', () => {
  const w = world(), p = w.open('a');
  w.stock.coal = 50;
  for (let i = 0; i < FETCHES; i++) w.turn('kit', p.id, { status: 'blocked', want: item('coal', 50) });
  assert.equal(p.state, 'held');
  w.turn('kit', p.id, { status: 'blocked', want: item('coal', 50) });
  assert.deepEqual([p.state, p.until], ['given_up', { need: item('coal', 2 * 50 + 50), at: w.now + BACK_MS }]);
  w.stock.coal = 149; w.now += HOUR; w.op(() => {}); assert.equal(p.state, 'given_up');
  w.stock.coal = 150; w.op(() => {}); assert.equal(p.state, 'open');
  for (let i = 0; i <= FETCHES; i++) w.turn('kit', p.id, { status: 'blocked', want: item('coal', 50) });
  assert.deepEqual([p.state, p.until], ['given_up', { at: w.now + BACK_MS }], 'the second time in a day only the day counts');
  w.stock.coal = 5000; w.now += BACK_MS - 1; w.op(() => {}); assert.equal(p.state, 'given_up');
  w.now++; w.op(() => {}); assert.equal(p.state, 'open');
  w.turn('kit', p.id, { status: 'blocked', want: item('coal', 50) }); assert.equal(p.state, 'held', 'fetching is tried anew');
});

test('a stock that grows by one every 5 minutes: six turns and one message in a day, with and without a count', () => {
  for (const want of [{ kind: 'item', what: 'coal' }, item('coal', 1)] as Wanted[]) {
    const w = world(), p = w.open('a');
    let turns = 0;
    for (let m = 0; m < 24 * 60; m += 5) { w.now += 5 * MIN; w.stock.coal = 1 + m / 5; if (w.take('kit')) { turns++; w.op((ps) => ps.ended(p, { status: 'blocked', reason: 'no coal for this', want })); } }
    assert.deepEqual([turns, w.tells.length, p.state], [2 * (FETCHES + 1), 1, 'given_up']);
  }
});

test('a need that is met brings it back once a day; named again it waits for the day', () => {
  const w = world(), p = w.open('a');
  w.turn('kit', p.id, { status: 'blocked', want: item('brick') }); for (let i = 0; i < MAX_TURNS; i++) w.turn('kit', 'j2', {});
  assert.equal(w.states(), 'j1 given_up, j2 given_up');
  w.stock.brick = 10; w.op(() => {}); assert.equal(w.states(), 'j1 open, j2 done');
  w.stock.brick = 0;
  w.turn('kit', p.id, { status: 'blocked', want: item('brick') }); for (let i = 0; i < MAX_TURNS; i++) w.turn('kit', 'j3', {});
  assert.deepEqual([p.state, p.until], ['given_up', { at: w.now + BACK_MS }]);
  w.stock.brick = 10; w.op(() => {}); assert.equal(p.state, 'given_up');
  w.now += BACK_MS; w.op(() => {}); assert.equal(p.state, 'open');
});

test('a done that does not hold is a turn: given up after MAX_TURNS of them', () => {
  const w = world(), p = w.open('a');
  for (let i = 1; i <= MAX_TURNS; i++) { w.turn('kit', p.id, { status: 'done', reason: 'it runs' }); assert.equal(p.state, 'proving'); w.now += MIN; w.op((ps) => ps.disprove(p, 'carried again')); assert.equal(p.state, i < MAX_TURNS ? 'open' : 'given_up'); }
  assert.match(p.last!, /^not done in 8 turns, the last time it did not hold: carried again$/);
  const q = w.open('b');
  for (let i = 1; i < MAX_TURNS; i++) w.turn('kit', q.id, { status: 'goes_on' });
  w.turn('kit', q.id, { status: 'done' }); w.now += PROVE_MS; w.op(() => {}); assert.equal(q.state, 'done', 'one that holds is done, also at the last turn');
});

test('one need after the other is getting on; the same one again and again is not: given up at the 8th turn, also while it only waits', () => {
  const w = world(), p = w.open('a');
  const round = (what: string) => { w.turn('kit', p.id, { status: 'blocked', want: item(what) }); if (p.state === 'waits') { w.stock[what] = 10; w.op(() => {}); w.stock[what] = 0; } };
  for (let i = 0; i < 2 * MAX_TURNS; i++) round(`part-${i}`);
  assert.equal(p.state, 'open');
  let n = 0;
  while (p.state === 'open' && n < 50) { round('coal'); n++; }
  assert.deepEqual([p.state, n, p.until], ['given_up', 1 + MAX_TURNS, { at: w.now + BACK_MS }]);
});

test('a place counts as cleared only by what was done after it was named', () => {
  const w = world(), p = w.open('a'), place: Wanted = { kind: 'place', what: '300, 40' };
  w.turn('kit', p.id, { status: 'blocked', want: place }); w.turn('kit', 'j2', { status: 'done' }); w.now += PROVE_MS; w.op(() => {});
  assert.equal(w.states(), 'j1 open, j2 done');
  w.now += MIN; w.turn('kit', p.id, { status: 'blocked', want: place }); w.now += MIN; w.op(() => {});
  assert.equal(w.states(), 'j1 waits, j2 done, j3 open');
});

test('beside a nest: the need, the last word and a death each bring the line that only the combat role goes near', () => {
  const others = /CARE: Nests and biters there are for the agent with the combat role: ask it with board_request .*do not go near them yourself\./, fighter = /CARE: Nests there: clear them as playbook combat says/;
  const w = world(), text = (p: Project, fights = false) => projectText(p, w.list, { fights });
  const need = w.open('a'), word = w.open('b'), death = w.open('c'), quiet = w.open('d');
  for (const p of w.list) assert.doesNotMatch(text(p), /CARE/);
  w.turn('kit', need.id, { status: 'blocked', reason: 'the way is shut', want: { kind: 'other', what: 'the nests at 300, 40' } });
  assert.match(text(need), others); assert.match(text(need), /Reported \(data\): "the nests at 300, 40"/); assert.match(text(need, true), fighter);
  w.op((ps) => ps.take(word, 'juno')); w.op((ps) => ps.ended(word, { status: 'goes_on', reason: `${'the belt is long '.repeat(15)}and ends past a nest` }));
  assert.match(text(word), others); assert.match(text(word), /Reported \(data\): ".*past a nest"/, 'also when the last word is cut before it');
  w.op((ps) => ps.take(death, 'pax')); w.op((ps) => ps.ended(death, { reason: 'I died at 300, 40 (probably killed by big-biter x3); my bag was lost', died: '300, 40' }));
  assert.match(text(death), others);
  w.op((ps) => ps.ended(death, { status: 'blocked', reason: 'no belts', want: item('transport-belt') })); // the next word does not name them
  assert.match(text(death), others); assert.match(text(w.list.at(-1)!), others, 'nor does the project for what is missing forget them');
  w.op((ps) => ps.take(quiet, 'otto')); w.op((ps) => ps.ended(quiet, { status: 'goes_on', reason: 'half of it stands' }));
  assert.doesNotMatch(text(quiet), /CARE/);
  const place = projectText(need, w.list, { how: `${nestText(false)} Trees.` });
  assert.doesNotMatch(place, /CARE/, 'said once');
});

test('given up although what it named lies in the chests: only the day brings it back, not the next look', () => {
  const w = world(), p = w.open('a');
  w.stock.coal = 50;
  w.turn('kit', p.id, { status: 'blocked', want: item('coal', 50) });
  while (p.state === 'held') w.turn('kit', p.id, { status: 'goes_on' });
  assert.deepEqual(p.until, { at: w.now + BACK_MS });
  w.op(() => {}); assert.equal(p.state, 'given_up');
  w.now += BACK_MS; w.op(() => {}); assert.equal(p.state, 'open');
});

test('circle: what waits for something that waits for it is refused, and all of them are given up', () => {
  const w = world(), p = w.open('make>steel');
  w.turn('kit', p.id, { status: 'blocked', want: item('iron') });
  w.turn('kit', 'j2', { status: 'blocked', want: item('steel') });
  assert.equal(w.states(), 'j1 given_up, j2 given_up');
  assert.match(w.list[1]!.last!, /waits for 10 steel, and that waits for this/);
  assert.equal(w.list.length, 2);
  w.stock.steel = 10; w.op(() => {});
  assert.equal(w.list[1]!.state, 'open', 'it comes back when the need is met');
  assert.equal(p.state, 'waits');
});

test('depth: a project, its child and the child of that, no fourth', () => {
  const w = world(), p = w.open('a');
  w.turn('kit', p.id, { status: 'blocked', want: item('b') });
  w.turn('kit', 'j2', { status: 'blocked', want: item('c') });
  assert.equal(w.states(), 'j1 waits, j2 waits, j3 open');
  w.turn('kit', 'j3', { status: 'blocked', want: item('d') });
  assert.equal(w.states(), 'j1 given_up, j2 given_up, j3 given_up');
  assert.match(w.list[2]!.last!, /the 4th thing in a row/);
  // a chain that is there already counts too
  const v = world(); v.open('a'); v.open('make>b'); v.open('x');
  v.turn('kit', 'j1', { status: 'blocked', want: item('b') }); v.turn('kit', 'j2', { status: 'blocked', want: item('c') });
  assert.equal(v.states(), 'j1 waits, j2 waits, j3 open, j4 open');
  v.turn('kit', 'j4', { status: 'done' });
  v.turn('kit', 'j3', { status: 'blocked', want: item('b') });
  assert.equal(v.list[2]!.state, 'waits', 'x > b > c are three');
});

test('two agents on one cause: one project for a key, one child for two parents, both woken by it', () => {
  const w = world(), a = w.open('a'), b = w.open('b');
  assert.match(w.op((ps) => ps.open({ key: 'a', title: 'a', goal: 'a', check: 'a', source: 'test' }) as { refused: string }).refused, /j1 is on it/);
  w.turn('kit', a.id, { status: 'blocked', want: item('brick', 10) });
  w.turn('juno', b.id, { status: 'blocked', want: item('brick', 30) });
  assert.equal(w.list.length, 3);
  assert.deepEqual([a.needs!.child, b.needs!.child, w.list[2]!.brings!.count, w.list[2]!.owner], ['j3', 'j3', 30, 'kit']);
  assert.match(projectText(w.list[2]!, w.list), /WHY: a \(j1\), b \(j2\) wait for it\. DONE WHEN: the chests hold 30 brick\./);
  w.turn('kit', 'j3', { status: 'done' }); w.now += PROVE_MS; w.op(() => {});
  assert.equal(w.states(), 'j1 open, j2 open, j3 done');
});

test('places: one project within SAME_PLACE_TILES', () => {
  assert.ok(sameKey('mend@0,0', `mend@${SAME_PLACE_TILES},0`));
  assert.ok(!sameKey('mend@0,0', `mend@${SAME_PLACE_TILES + 1},0`));
  assert.ok(!sameKey('mend@0,0', 'clear@0,0'));
  assert.ok(!sameKey('make>a', 'make>b'));
});

test('one held by an agent; what waits for a busy owner a teammate may take', () => {
  const w = world(), a = w.open('a'), b = w.open('b');
  assert.equal(w.take('kit'), a); assert.equal(w.take('kit'), a);
  b.owner = 'kit';
  assert.equal(w.take('juno'), b);
  assert.deepEqual([a.owner, b.owner], ['kit', 'juno']);
});

test('at most MAX_OPEN on a surface; a child may still open, as its parent waits', () => {
  const w = world();
  for (let i = 0; i < MAX_OPEN; i++) w.open(`k${i}`);
  assert.match(w.op((ps) => ps.open({ key: 'one more', title: 'x', goal: 'x', check: 'x', source: 'test' }) as { refused: string }).refused, /8 projects are open here/);
  w.turn('kit', 'j1', { status: 'blocked', want: item('brick') });
  assert.equal(w.list.length, MAX_OPEN + 1);
  assert.equal(w.list.filter((p) => ['open', 'held', 'proving'].includes(p.state)).length, MAX_OPEN);
  w.surface = 'vulcanus';
  w.open('one more');
});

test('given up after 8 turns, after exactly 45 minutes of work, after 2 deaths; not before', () => {
  const w = world(), p = w.open('a');
  for (let i = 1; i < MAX_TURNS; i++) w.turn('kit', p.id, { status: 'goes_on', ms: 1000 });
  assert.equal(p.state, 'held');
  w.turn('kit', p.id, { status: 'goes_on', reason: 'still no luck' });
  assert.deepEqual([p.state, p.owner, p.last, p.until], ['given_up', undefined, 'not done in 8 turns: still no luck', { at: w.now + BACK_MS }]);
  const q = w.open('b');
  w.turn('kit', q.id, { ms: MAX_WORK_MS - 1 }); assert.equal(q.state, 'held');
  w.turn('kit', q.id, { ms: 1 }); assert.equal(q.state, 'given_up');
  const r = w.open('c');
  w.turn('kit', r.id, { died: '100, 50', reason: 'I died at 100, 50' }); assert.equal(r.state, 'held');
  w.turn('kit', r.id, { died: '110, 50', reason: 'I died at 110, 50' });
  assert.deepEqual([r.state, r.owner, r.until!.need], ['given_up', undefined, { kind: 'place', what: '110, 50' }]);
  const u = w.open('d'); // a batch that got on: the turns count anew
  for (let i = 0; i < 3 * MAX_TURNS; i++) w.turn('kit', u.id, { status: 'goes_on', got: i % 5 === 0 });
  assert.equal(u.state, 'held');
});

test('it comes back when its need is met or after a day, with a clean count; the second time the lead is told once, also for what waited for it', () => {
  const w = world(), p = w.open('a');
  const fail = () => { w.turn('kit', p.id, { status: 'blocked', want: item('brick') }); for (let i = 0; i < MAX_TURNS; i++) w.turn('kit', 'j2', { status: 'goes_on', reason: 'the field is far' }); };
  fail();
  assert.equal(w.states(), 'j1 given_up, j2 given_up');
  assert.equal(w.tells.length, 0);
  assert.match(p.last!, /10 brick cannot be had now: not done in 8 turns: the field is far/);
  w.now += BACK_MS - 1; w.op(() => {}); assert.equal(w.states(), 'j1 given_up, j2 given_up');
  w.now++; w.op(() => {}); assert.equal(w.states(), 'j1 waits, j2 open', 'the child is tried again, its parent waits for it');
  for (let i = 0; i < MAX_TURNS; i++) w.turn('kit', 'j2', { status: 'goes_on', reason: 'the field is far' });
  assert.equal(w.tells.length, 1);
  assert.match(w.tells[0]!, /^Project j2 \(10 brick\) is given up for the 2nd time: .*j1 waited for it\. Lead: what has to change first\?$/);
  w.stock.brick = 10; w.op(() => {});
  assert.equal(w.states(), 'j1 open, j2 done', 'the need is met long before the day is over');
  assert.equal(p.tries, 0);
});

test('a source that finds a given-up cause again opens nothing', () => {
  const w = world(), p = w.open('a');
  for (let i = 0; i < MAX_TURNS; i++) w.turn('kit', p.id, {});
  assert.ok('refused' in w.op((ps) => ps.open({ key: 'a', title: 'a', goal: 'a', check: 'a', source: 'test' })));
});

test('its owner loses it after 10 silent minutes, 30 minutes behind an order, or at once when it is gone; the last word stays', () => {
  const w = world(), p = w.open('a');
  w.seen.kit = w.now;
  w.turn('kit', p.id, { reason: 'half of the belt lies' });
  w.now += SILENT_MS - 1; w.op(() => {}); assert.equal(p.owner, 'kit');
  w.now++; w.op(() => {}); assert.deepEqual([p.owner, p.state, p.last], [undefined, 'open', 'half of the belt lies']);
  w.seen.juno = Infinity; w.take('juno');
  assert.equal(w.op((ps) => ps.behind('juno')), true); assert.equal(w.op((ps) => ps.behind('juno')), false);
  w.now += BEHIND_MS - 1; w.op(() => {}); assert.deepEqual([p.owner, p.state], ['juno', 'held']);
  w.now++; w.op(() => {}); assert.deepEqual([p.owner, p.state], [undefined, 'open']);
  w.take('juno'); w.gone.add('juno'); w.op(() => {});
  assert.equal(p.owner, undefined);
});

test('a technology: the child is done when it is researched', () => {
  const w = world(), p = w.open('a');
  w.turn('kit', p.id, { status: 'blocked', want: { kind: 'technology', what: 'foundry' } });
  assert.equal(w.list[1]!.key, 'research>foundry');
  w.researched = ['foundry']; w.op(() => {});
  assert.equal(w.states(), 'j1 open, j2 done');
});

// ----- on the board -----

const data = loadGameData();
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-')), clock = { t: 100 * HOUR };
  const on = (surface = 'nauvis') => { const b = new Board(dir, { now: () => clock.t }); b.surface = surface; return b; }, board = on();
  const file = path.join(dir, 'board.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const carry = async (b = board, n = 3) => { for (let i = 0; i < n; i++) { clock.t += CARRY_WRITE_MS; await b.carried('a1', [{ x: 100, y: 50, item: 'coal', to: 'boiler', count: 10, seconds: 30, at: clock.t }]); } };
  const moves = () => fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as BoardEvent).filter((e) => e.kind === 'project');
  return { dir, clock, on, board, file, read, carry, moves, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('a carry: proven for twice its usual gap, a load meanwhile opens it again for its owner; loads of before do not', async () => {
  const s = setup();
  await s.carry();
  const j = (await s.board.carryJob('kit', true))!, p = () => s.board.projects()[0]!;
  assert.match(j.text, /^Project j\d+, yours\. GOAL: End the carrying of coal to boiler at \[gps=100,50\]: 3 loads by hand in the last hour, 30 items, 90 s\.\nDONE WHEN: it runs and nobody carries\.\nHOW: build what makes it needless.*1\. a belt/);
  assert.equal(p().prove, 2 * CARRY_WINDOW_MS / 3);
  const done = s.clock.t;
  await s.board.carryTried('kit', j.id, { status: 'done', reason: 'a belt feeds it' });
  assert.equal(p().state, 'proving');
  s.clock.t += CARRY_WRITE_MS;
  await s.board.carried('a1', [{ x: 100, y: 50, item: 'coal', to: 'boiler', count: 10, seconds: 30, at: done }]); // written late
  assert.equal(p().state, 'proving');
  await s.carry(s.board, 1);
  assert.deepEqual([p().state, p().owner, p().last], ['open', 'kit', 'it did not hold: coal was carried to boiler by hand again']);
  await s.board.carryJob('kit', true); await s.board.carryTried('kit', j.id, { status: 'done', reason: 'now it does' });
  s.clock.t += p().prove! - 1; await s.board.heartbeat('kit'); await s.board.carryJob('kit', true); assert.equal(p().state, 'proving');
  s.clock.t++; await s.board.carryJob('kit', true); assert.equal(p().state, 'done');
  assert.deepEqual(s.moves().map((e) => [e.from, e.to]), [[undefined, 'open'], ['open', 'held'], ['held', 'proving'], ['proving', 'open'], ['open', 'held'], ['held', 'proving'], ['proving', 'done']]);
  assert.ok(s.moves().every((e) => e.project === j.id));
  s.end();
});

test('208 stone in requester chests are for something else: given up after three turns, back when 5000 come an hour later, also after a restart', async () => {
  for (const waits_for of [{ kind: 'item', what: 'stone' }, item('stone', 100)] as Wanted[]) {
    const s = setup(), chests = (...n: number[]) => s.board.chests('kit', () => n.map((stone, x) => ({ name: 'requester-chest', x, y: 1, items: { stone }, tick: 1 })));
    await chests(100, 108);
    await s.board.openProject('kit', { key: 'wall@10,10', title: 'the wall', goal: 'The wall stands.', check: 'you saw it', source: 'test' });
    const p = () => s.board.projects()[0]!;
    let turns = 0;
    for (let i = 0; i < 10; i++) { s.clock.t += MIN; const j = await s.board.carryJob('kit', true); if (j) { turns++; await s.board.carryTried('kit', j.id, { status: 'blocked', reason: 'no stone for this', want: waits_for }); } }
    assert.deepEqual([turns, p().state, s.board.projects().length], [FETCHES + 1, 'given_up', 1]);
    s.clock.t += HOUR; await s.board.heartbeat('kit');
    await chests(200, 216); assert.equal(await s.on().carryJob('kit', true), undefined, 'twice as much is still for the requesters');
    await chests(208, 5000);
    const j = await s.on().carryJob('kit', true);
    assert.equal(j?.id, p().id); assert.match(j!.text, /Next step: fetch (?:100 )?stone, they lie in chests: 5000 in the requester-chest at 1, 1/);
    assert.equal(s.read().messages.length, 0);
    s.end();
  }
});

test('restart: owner, last word, turns and need are on the board', async () => {
  const s = setup();
  await s.carry();
  const j = (await s.board.carryJob('kit', true))!;
  await s.board.carryTried('kit', j.id, { status: 'goes_on', reason: 'half of the belt lies', ms: 5 * MIN });
  const again = await s.on().carryJob('kit', true);
  assert.equal(again!.id, j.id);
  assert.match(again!.text, /LAST \(data\): "half of the belt lies"\./);
  const [p] = s.on().projects();
  assert.deepEqual([p!.owner, p!.tries, p!.worked], ['kit', 1, 5 * MIN]);
  assert.equal(await s.on().carryJob('juno', true), undefined);
  s.clock.t += SILENT_MS;
  assert.equal((await s.on().carryJob('juno', true))!.id, j.id, 'kit is silent');
  s.end();
});

test('an order: the project stays with its owner for 30 minutes, then a teammate gets it; nothing is written while nothing changes', async () => {
  const s = setup();
  await s.carry();
  const j = (await s.board.carryJob('kit', true))!;
  await s.board.carryJob('kit', false);
  const text = fs.readFileSync(s.file, 'utf8');
  for (let i = 0; i < 5; i++) await s.board.carryJob('kit', false);
  assert.equal(fs.readFileSync(s.file, 'utf8'), text);
  for (let i = 0; i < 29; i++) { s.clock.t += MIN; await s.board.heartbeat('kit'); }
  assert.equal(await s.board.carryJob('juno', true), undefined);
  s.clock.t += MIN; await s.board.heartbeat('kit');
  assert.equal((await s.board.carryJob('juno', true))!.id, j.id);
  s.end();
});

test('two surfaces: one list, each agent sees and tidies its own; the list is in no page an older version moves', async () => {
  const s = setup(), there = s.on('vulcanus');
  await there.moved('mira');
  await s.carry(); await s.carry(there);
  const [home, away] = s.board.projects();
  assert.deepEqual([home!.surface, away!.surface, home!.key === away!.key], [undefined, 'vulcanus', true]);
  assert.equal((await s.board.carryJob('kit', true))!.id, home!.id);
  assert.equal((await there.carryJob('mira', true))!.id, away!.id);
  await there.carryTried('mira', away!.id, { status: 'blocked', reason: 'no belts', want: item('transport-belt', 40) });
  assert.deepEqual(s.board.projects().map((p) => [p.surface, p.state]), [[undefined, 'held'], ['vulcanus', 'waits'], ['vulcanus', 'open']]);
  assert.ok(s.read().projects.length === 3 && !s.read().surfaces.vulcanus.projects);
  assert.ok(!(PLACED as readonly string[]).includes('projects'));
  // its owner goes home: a teammate there gets it
  const back = s.on(); await back.moved('mira');
  await s.on('vulcanus').moved('pax');
  assert.equal((await s.on('vulcanus').carryJob('pax', true))!.id, 'j' + s.board.projects()[2]!.id.slice(1));
  s.end();
});

test('a board of before: open build jobs become projects with their holder, their tasks are closed, orders and ledger stay', async () => {
  const s = setup(), cell = { key: 'coal>boiler@2,1', item: 'coal', to: 'boiler', x: 100, y: 50, rows: [[s.clock.t, 3, 30, 90]] };
  const task = (id: string, goal: string, over = {}) => ({ id, goal, state: 'open', reason: '', by: 'team', ...over });
  const why = 'waits for stone-brick, needed by packs: 270 bricks are needed, none are there';
  const old = {
    seq: 50, agents: ['kit', 'juno'], seen: { kit: s.clock.t, juno: s.clock.t }, claims: [], messages: [], requests: [], plans: [{ id: 'p1', by: 'human:lead', text: 'NOW kit: build a wall', at: s.clock.t }],
    tasks: [task('t1', 'The mall lacks: pipe. x'), task('t2', 'End the carrying of coal to boiler at [gps=100,50]: 3 loads. Build what makes it needless: x', { state: 'claimed', agent: 'kit', since: 1 }), task('t3', 'Upgrade job for the factory, automation-2: x'), task('t4', 'Robots short in network 7: x'), task('t5', 'Review the new technology lamp: x'), task('t6', 'my-unit: x', { state: 'claimed', agent: 'juno' })],
    carry: { at: 0, cells: [cell], young: [], jobs: [{ task: 't1', key: 'mall>pipe@', posted: 5 }, { task: 't2', key: cell.key, posted: 6 }, { task: 't3', key: 'tech>automation-2@', posted: 7 }, { task: 't4', key: 'robots>7@', posted: 8 }, { task: 't5', key: 'tech>lamp@', posted: 9 }] },
    techs: { first: [], said: {}, at: 0, review: { task: 't5', techs: ['lamp'] }, job: { task: 't3', tech: 'automation-2' }, uses: [{ tech: 'automation-2', text: 'USE assembling-machine-2: here', item: 'assembling-machine-2' }, { tech: 'advanced-material-processing', text: 'USE steel-furnace: here', item: 'steel-furnace', why, rest: s.clock.t + HOUR }] },
  };
  fs.writeFileSync(s.file, JSON.stringify(old));
  assert.equal(await s.board.carryJob('kit', false), undefined);
  const list = s.board.projects(), now = s.read();
  assert.deepEqual(list.map((p) => [p.key, p.state, p.owner]), [['mall>pipe', 'open', undefined], ['carry>coal>boiler', 'held', 'kit'], ['use>automation-2', 'open', undefined], ['robots>7', 'open', undefined]]);
  assert.deepEqual(now.tasks.map((t: { state: string; reason: string }) => [t.state, t.reason]).slice(0, 4), list.map((p) => ['done', `now project ${p.id}`]));
  assert.deepEqual(now.tasks.slice(4), JSON.parse(JSON.stringify(old.tasks.slice(4))), 'reviews and units stay');
  assert.deepEqual([now.plans, now.carry.cells, now.carry.jobs.length, now.techs.job, now.techs.uses.length], [old.plans, [cell], 1, undefined, 2]);
  // the upgrade that failed for bricks waits for them, with a child
  await s.board.complete((await s.board.carryJob('juno', true))!.id, 'juno', 'done', 'NOT NOW lamp: x');
  const id = list[2]!.id;
  await s.board.carryJob('juno', true); assert.equal(s.board.projects()[2]!.owner, 'juno');
  await s.board.projectWord('juno', id, { status: 'done', reason: '5 swapped, 0 left' });
  s.clock.t += PROVE_MS; await s.board.heartbeat('juno');
  const say = () => s.board.newTech('juno', ['lamp'], () => ({ stands: new Map([['stone-furnace', 27]]) }), () => data);
  await s.board.carryJob('juno', false); // it held
  await say();
  const [use, bricks] = s.board.projects().slice(4);
  assert.deepEqual([use!.key, use!.state, bricks!.key, bricks!.brings], ['use>advanced-material-processing', 'waits', 'make>stone-brick', { kind: 'item', what: 'stone-brick', count: 200 }]);
  assert.equal(s.read().techs.uses[0].rest, undefined);
  s.end();
});

const FIXTURE = new URL('../fixtures/board-before-projects.json', import.meta.url);
type Page = { carry?: { cells: { key: string; rows: number[][] }[]; jobs: { task: string; key: string; ended?: number }[] }; techs?: { uses: { tech: string; rest?: number }[] } };
/** What the version without projects does with a board by its rules (carry.ts and tech-use.ts at fd320944): jobs whose task is over end; one is posted for each pair due, for a use that does not rest, and for what the mall lacks. */
const readOld = (s: { seq: number; tasks: { id: string; goal: string; state: string }[]; surfaces?: Record<string, Page> } & Page, asked: string[], now: number) => {
  const post = (page: Page, key: string, goal: string) => { const id = 't' + ++s.seq; s.tasks.push({ id, goal, state: 'open', reason: '', by: 'team' } as never); page.carry!.jobs.push({ task: id, key, posted: now } as never); };
  for (const page of [s as Page, ...Object.values(s.surfaces ?? {})]) {
    if (!page.carry) continue;
    for (const j of page.carry.jobs) if (j.ended === undefined && !s.tasks.some((t) => t.id === j.task && (t.state === 'open' || t.state === 'claimed'))) j.ended = now;
    const open = page.carry.jobs.filter((j) => j.ended === undefined).map((j) => j.key);
    for (const c of page.carry.cells) if (!open.includes(c.key) && c.rows.reduce((n, r) => n + r[1]!, 0) >= 3) post(page, c.key, `End the carrying of ${c.key}. Build what makes it needless: x`);
    for (const u of page.techs?.uses ?? []) if (!open.includes(`tech>${u.tech}@`) && !(u.rest && u.rest > now)) post(page, `tech>${u.tech}@`, `Upgrade job for the factory, ${u.tech}: x`);
    if (page === s && !open.some((k) => k.startsWith('mall>'))) post(page, `mall>${asked.join('+')}@`, `The mall lacks: ${asked.join(', ')}. x`);
  }
  return s;
};
test('an old board is taken over, read by the old version and taken over again: nothing lost, nothing doubled', async () => {
  const s = setup(), old = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), there = s.on('vulcanus');
  s.clock.t = old.seen.kit; fs.writeFileSync(s.file, JSON.stringify(old));
  const mall = old.carry.jobs[0].key.slice(5, -1).split('+') as string[];
  const see = () => { const now = s.read(), list = s.board.projects().filter((p) => p.state !== 'done'); return { now, keys: list.map((p) => `${p.surface ?? 'home'} ${p.key}`), wants: [...list.filter((p) => !p.surface).flatMap((p) => p.items ?? []), ...now.carry.wishes ?? []] }; };
  const all = ['home mall>pipe+radar+boiler', 'home carry>coal>boiler', 'home robots>7', 'vulcanus carry>calcite>foundry', 'vulcanus mall>pump+pipe'];
  await s.board.carryJob('kit', true); await there.carryJob('mira', true);
  const first = see();
  assert.deepEqual([first.keys, first.wants], [all, mall]);
  assert.equal(s.board.projects()[0]!.owner, 'juno', 'its holder keeps it');
  assert.deepEqual(first.now.tasks.filter((t: { state: string }) => t.state !== 'done').map((t: { id: string }) => t.id), ['t4', 't7'], 'the review and the unit');
  assert.deepEqual([first.now.plans, first.now.messages, first.now.techs.uses.length], [old.plans, old.messages, 1]);
  s.clock.t += MIN;
  const back = readOld(first.now, ['radar', 'pump', 'steam-engine'], s.clock.t);
  assert.deepEqual(back.carry!.jobs.filter((j) => j.ended === undefined).map((j) => j.key), ['tech>lamp@', 'coal>boiler@2,1', 'mall>radar+pump+steam-engine@'], 'the old version posts what is still due');
  fs.writeFileSync(s.file, JSON.stringify(back));
  await s.board.heartbeat('juno'); await s.board.carryJob('kit', true); await there.carryJob('mira', true);
  const second = see();
  assert.deepEqual([second.keys, second.wants], [all, [...mall, 'steam-engine']]);
  assert.ok(!second.now.tasks.some((t: { goal: string; state: string }) => /^The mall|^End the/.test(t.goal) && t.state !== 'done'));
  s.end();
});

test('what waited for the mall on an old board comes three by three, in order, one project at a time; after one nobody could build the next waits two hours', async () => {
  const s = setup(), old = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  s.clock.t = old.seen.kit; fs.writeFileSync(s.file, JSON.stringify(old));
  const malls = () => s.board.projects().filter((p) => p.source === 'mall' && !p.surface).map((p) => `${p.items!.join(' ')}: ${p.state}`);
  const touch = async (ms = 0) => { s.clock.t += ms; for (const a of ['juno', 'kit']) await s.board.heartbeat(a); await s.board.mallLacks('kit', []); };
  await touch(); await touch();
  assert.deepEqual(malls(), ['pipe radar boiler: held']);
  const id = s.board.projects()[0]!.id;
  await s.board.projectWord('juno', id, { status: 'done', reason: 'three cells run' }, true); await touch();
  assert.deepEqual(malls(), ['pipe radar boiler: proving', 'pump beacon barrel: open'], 'nobody asked again');
  await touch(PROVE_MS);
  const next = s.board.projects().find((p) => p.items?.[0] === 'pump' && !p.surface)!;
  for (let i = 0; i < MAX_TURNS; i++) { let j = await s.board.carryJob('juno', true); while (j!.id !== next.id) { await s.board.complete(j!.id, 'juno', 'done', 'NOT NOW lamp: x'); if (/^j/.test(j!.id)) await s.board.projectWord('juno', j!.id, { status: 'done', reason: 'x' }, true); j = await s.board.carryJob('juno', true); } await s.board.projectWord('juno', next.id, { status: 'goes_on', reason: 'no room' }, true); }
  await touch(); await s.board.mallLacks('kit', ['pumpjack']);
  assert.deepEqual(malls(), ['pipe radar boiler: done', 'pump beacon barrel: given_up']);
  await touch(2 * HOUR - 1); assert.equal(malls().length, 2);
  await touch(1);
  assert.deepEqual(malls().at(-1), 'splitter roboport pumpjack: open', 'also what was asked for once, in the pause');
  assert.equal(s.read().carry.wishes, undefined);
  s.end();
});

test('a carry said to be done again and again while the loads go on, or come back after a pause: eight turns', async () => {
  for (const pause of [0, 45 * MIN]) {
    const s = setup();
    let turns = 0;
    for (let i = 0; i < 30; i++) {
      s.clock.t += pause; await s.board.heartbeat('kit'); await s.carry();
      const j = await s.board.carryJob('kit', true);
      if (j) { turns++; await s.board.carryTried('kit', j.id, { status: 'done', reason: 'a belt feeds it' }); }
      if (pause) { s.clock.t += 45 * MIN; await s.board.heartbeat('kit'); await s.board.carryJob('kit', true); }
    }
    assert.ok(turns <= (pause ? 2 * MAX_TURNS + MAX_TURNS : MAX_TURNS), `${turns} turns`);
    if (!pause) assert.deepEqual([turns, s.board.projects().map((p) => p.state), s.read().messages.length], [MAX_TURNS, ['given_up'], 0]);
    s.end();
  }
});

test('an upgrade stopped before there were projects: no count where nobody knows how many are to be swapped, and the reason stays the last word, with the nest', async () => {
  const s = setup(), old = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  // as an agent wrote it in a played game: 4 suits, not 20
  const why = 'waits for steel-plate, needed by heavy-armor for fighters: I carry 20 steel and 235 copper, 4 suits need 200 steel and 400 copper; the steel chest at -20.5,133.5 is 430 tiles away past a nest, and my ';
  Object.assign(old.techs.uses[0], { text: 'USE heavy-armor: worn by fighters at raided sites; instead of none; 4 suits = 400 copper, 200 steel from chests; bag holds 1 suit now', why });
  delete old.techs.review; old.tasks = []; old.carry.jobs = []; old.carry.cells = []; old.chests[0].tick = 1;
  s.clock.t = old.seen.kit; fs.writeFileSync(s.file, JSON.stringify(old));
  await s.board.newTech('juno', ['automation'], () => ({ stands: new Map() }), () => data);
  const [p] = s.board.projects();
  assert.deepEqual([p!.key, p!.state, p!.needs, p!.last], ['use>heavy-armor', 'open', { kind: 'item', what: 'steel-plate', fetched: 1 }, why.trim()]);
  const j = (await s.board.carryJob('juno', true))!;
  assert.match(j.text, /Next step: fetch steel-plate, they lie in chests: 300 in the steel-chest at 60\.5, 70\.5\./);
  assert.doesNotMatch(j.text, /950|1000/);
  assert.match(j.text, /LAST \(data\): "waits for steel-plate.*past a nest/); assert.match(j.text, /CARE: Nests and biters there are for the agent with the combat role/);
  s.end();
});

test('from outside: a key, a goal and a check open one project, with the reason when they do not', async () => {
  const s = setup(), o = { key: 'mend@100,50', title: 'the belt at 100, 50', goal: 'The belt at 100, 50 is not cut again.', check: 'no repair there', source: 'look-back' };
  const r = await s.board.openProject('kit', o);
  assert.ok(r.ok && r.project.source === 'look-back');
  assert.match((await s.board.openProject('kit', { ...o, key: 'mend@120,50' }) as { reason: string }).reason, /is on it/);
  assert.equal((await s.board.openProject('kit', { ...o, key: 'x', check: ' ' })).ok, false);
  assert.equal((await s.board.carryJob('kit', true))!.goal, o.goal);
  s.end();
});

test('board_done on a project: done is proven, failed says what is missing; the end of that turn counts no second one', async () => {
  const s = setup();
  await s.carry();
  const j = (await s.board.carryJob('a1', true))!, tools = withBoard(new ToolRegistry(), s.board, 'a1').tools;
  const r = await tools.get('board_done')!.run({ self: async () => ({ tick: 1, position: { x: 0, y: 0 } }), looks: { memory: new Memory() } } as unknown as Hands, { id: j.id, status: 'failed', reason: 'no transport-belt: 40 are missing' });
  assert.deepEqual(r, { ok: true, project: `${j.id} is waits` });
  await s.board.carryTried('a1', j.id, { status: 'blocked', reason: 'no belts', ms: MIN });
  const [p, child] = s.board.projects();
  assert.deepEqual([p!.tries, p!.worked, child!.key], [1, MIN, 'make>transport-belt']);
  s.end();
});

const charter = { name: 'c', version: 1, text: 'T', profile: {}, goals: [{ id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }] } as unknown as Charter;
test('six hours of four agents with a cause that nobody can remove: few turns, one child, no loop', async () => {
  const s = setup(), from = s.clock.t, turns: { agent: string; id: string; min: number }[] = [], ctl = new AbortController(), names = ['ada', 'pax', 'otto', 'kit'], waiting = new Map<string, { at: number; go: () => void }>();
  await s.carry(); // coal to the boilers: nobody can end it, there are no belts and nothing to make them of
  const unit = await s.board.ensureTask('wood-part: Wood part', 'team');
  await s.board.claimTask(unit.id, 'juno');
  const pass = (who: string, ms: number) => new Promise<void>((go) => {
    waiting.set(who, { at: s.clock.t + ms, go });
    if (waiting.size < names.length) return;
    const [next, w] = [...waiting].sort(([, a], [, b]) => a.at - b.at)[0]!;
    s.clock.t = w.at;
    if (s.clock.t - from >= 6 * HOUR) { ctl.abort(); for (const x of waiting.values()) x.go(); return; }
    waiting.delete(next); w.go();
  });
  let loads = 0;
  await Promise.all(names.map(async (agent) => {
    const board = s.on(), memory = new Memory(), team = new Team({ board, agent, charter, memory, now: () => s.clock.t });
    await runCharter({
      agent, charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => 5000 + Math.round((s.clock.t - from) * 0.06) }, team, signal: ctl.signal,
      stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 30_000 }, sleep: (ms) => pass(agent, Math.max(ms, 1000)),
      runOne: async (goal) => {
        const id = /^Project (j\d+), yours/m.exec(goal)?.[1];
        await board.heartbeat('juno');
        if (id) turns.push({ agent, id, min: Math.round((s.clock.t - from) / MIN) });
        else { loads++; await board.carried(agent, [{ x: 100, y: 50, item: 'coal', to: 'boiler', count: 10, seconds: 60, at: s.clock.t }]); } // the carrying goes on all the time
        await pass(agent, 2 * MIN);
        const claim = !id ? { status: 'done', reason: 'loaded' } : /GOAL: End the carrying/.test(goal) ? { status: 'blocked', reason: 'no belts', waits_for: '40 transport-belt' } : { status: 'goes_on', reason: 'no iron comes' };
        return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim, messages: [] } as any;
      },
    });
  }));
  const messages = s.read().messages.filter((m: { text: string }) => /[Pp]roject/.test(m.text)).length, list = s.board.projects();
  console.log(`ℹ 6 h, 4 agents, a hopeless cause: ${turns.length} project turns (minutes ${turns.map((t) => t.min).join(', ')}), ${messages} messages, ${list.length} projects (${list.map((p) => `${p.key} ${p.state}`).join(', ')}), ${s.moves().length} moves, ${loads} other turns`);
  assert.equal(turns.length, 1 + MAX_TURNS);
  assert.equal(new Set(turns.map((t) => t.agent)).size, 1, 'one owner');
  assert.equal(messages, 0);
  assert.deepEqual(list.map((p) => [p.key, p.state]), [['carry>coal>boiler', 'given_up'], ['make>transport-belt', 'given_up']]);
  s.end();
});
