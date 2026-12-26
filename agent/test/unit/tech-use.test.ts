// New technology is put to use: one review for the team, one decision, one upgrade job at a time (tech-use.ts, board.ts, team.ts, driver.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { loadGameData } from '../../../rig/src/gamedata.ts';
import type { ResearchView } from '../../../rig/src/research.ts';
import { Board } from '../../src/board.ts';
import { CARRY_OPEN_MS, CARRY_TRIES } from '../../src/carry.ts';
import { BACK_MS, MAX_TURNS, PROVE_MS } from '../../src/projects.ts';
import { runCharter } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { FINISHED_MS, researchDuty } from '../../src/research-duty.ts';
import { Team } from '../../src/team.ts';
import { AGAIN_MS, betterThan, COUNT_EVERY_MS, kindOf, nextReview, nextUse, readBatch, readDecision, readUntil, REVIEW, reviewGoal, REVIEW_EVERY_MS, standing, UPGRADE_TURN_MS, USE, useGoal, useNow, useWord, type Facts, type TechBook } from '../../src/tech-use.ts';
import { createTracer } from '../../src/trace.ts';

const MIN = 60_000, data = loadGameData();
/** 90 technologies as a long game has them: the ones that need the fewest others first. */
const depth = (n: string): number => 1 + Math.max(0, ...data.techs[n]!.prerequisites.map(depth));
const NINETY = Object.keys(data.techs).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1)).slice(0, 90);
/** A review is a task of the board, an upgrade a project. */
const finish = (b: Board, id: string, agent: string, what: 'done' | 'failed', reason: string) => (id.startsWith('j') ? b.projectWord(agent, id, { status: what === 'done' ? 'done' : 'blocked', reason }) : b.complete(id, agent, what, reason));
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-')), clock = { t: 100 * 3600_000 };
  const open = () => new Board(dir, { now: () => clock.t }), board = open();
  const say = (researched: string[], stands: Record<string, number> = {}, b = board, agent = 'a1') => b.newTech(agent, researched, () => ({ stands: new Map(Object.entries(stands)) }), () => data);
  /** What lies in the team's chests on this board's surface. */
  const chest = (items: Record<string, number>, b = board) => b.chests('a1', () => [{ name: 'steel-chest', x: 1, y: 1, items, tick: 1 }]);
  const jobs = async (what = REVIEW) => (await board.allTasks('lead')).filter((t) => t.goal.startsWith(what));
  /** The upgrade projects. */
  const uses = (b = board) => b.projects().filter((p) => p.source === 'use');
  const book = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).techs;
  const end = async (what: 'done' | 'failed', reason: string, b = board, agent = 'a1') => { const j = await b.carryJob(agent, true); assert.ok(j, 'a job is there'); const r = await finish(b, j.id, agent, what, reason); assert.ok(r.ok); return j; };
  return { dir, clock, open, board, say, chest, jobs, uses, book, end, over: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('a better one is told by the prototypes: speed, tier, reach, what it works on, and whether the game swaps it', () => {
  const how = (b: string, a: string) => betterThan(data.tiers[b]!, data.tiers[a]!, data.tiers);
  assert.equal(how('steel-furnace', 'stone-furnace'), 'in place');
  assert.equal(how('electric-furnace', 'stone-furnace'), 'rebuild');
  assert.equal(how('electric-furnace', 'steel-furnace'), undefined, 'the same speed');
  assert.equal(how('assembling-machine-3', 'assembling-machine-1'), 'in place');
  assert.equal(how('assembling-machine-1', 'assembling-machine-2'), undefined);
  assert.equal(how('foundry', 'assembling-machine-2'), undefined, 'it does other work');
  assert.equal(how('big-mining-drill', 'electric-mining-drill'), 'rebuild');
  assert.equal(how('electric-mining-drill', 'pumpjack'), undefined);
  assert.equal(how('fast-transport-belt', 'transport-belt'), 'in place');
  assert.equal(how('bulk-inserter', 'fast-inserter'), 'in place');
  assert.equal(how('long-handed-inserter', 'inserter'), undefined, 'made for something else');
  assert.equal(how('flamethrower-turret', 'gun-turret'), undefined, 'it needs a fluid');
  assert.equal(how('laser-turret', 'gun-turret'), 'rebuild');
  assert.equal(how('substation', 'medium-electric-pole'), 'rebuild');
  assert.equal(how('substation', 'big-electric-pole'), undefined, 'its wires reach less far');
  assert.equal(how('speed-module-2', 'speed-module'), 'rebuild');
  assert.equal(how('speed-module-2', 'productivity-module'), undefined);
  assert.equal(how('rocket-turret', 'laser-turret'), undefined, 'it has to be loaded');
  assert.equal(how('railgun-turret', 'tesla-turret'), undefined);
  assert.equal(how('tesla-turret', 'laser-turret'), 'rebuild');
  assert.equal(how('rocket-turret', 'gun-turret'), 'rebuild', 'both have to be loaded');
  assert.equal(how('inserter', 'burner-inserter'), undefined, 'it starts the boilers again after a blackout');
  assert.equal(how('fast-inserter', 'burner-inserter'), undefined);
  assert.equal(how('electric-mining-drill', 'burner-mining-drill'), 'rebuild');
});

test('a new unlock gives exactly one job with two agents at once, and only one of them gets it', async () => {
  const s = setup(), other = s.open();
  await s.say(['automation'], { 'assembling-machine-1': 30, 'long-handed-inserter': 3 });
  assert.equal((await s.jobs()).length, 0, 'what is in use everywhere is no job');
  const now = ['automation', 'automation-2'], stands = { 'assembling-machine-1': 64, 'long-handed-inserter': 3 };
  await Promise.all([s.say(now, stands), s.say(now, stands, other, 'a2')]); // at once: a fresh unlock does not wait for the pace
  const [job, ...more] = await s.jobs();
  assert.equal(more.length, 0);
  assert.match(job!.goal, /^Review the new technology automation-2: .*\n- assembling-machine-2 \(0\.75 speed\): none remembered in use; better than assembling-machine-1 \(0\.5 speed; 64 remembered; swapped where it stands by upgrade\)/);
  const got = await Promise.all([s.board.carryJob('a1', true), other.carryJob('a2', true)]);
  assert.equal(got.filter(Boolean).length, 1);
  s.over();
});

test('a start with 90 researched technologies gives one job; the next after 4 minutes and not while one is open', async () => {
  const s = setup(), stands = { 'stone-furnace': 206, 'assembling-machine-1': 64 };
  for (let i = 0; i < 5; i++) await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 1);
  assert.match((await s.jobs())[0]!.goal, /stone-furnace \(1 speed; 206 remembered/);
  s.clock.t += 10 * REVIEW_EVERY_MS;
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 1, 'the first is still open');
  await s.end('done', 'NOT NOW steel-furnace: steel goes into rails');
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 2);
  await s.end('done', 'NOT NOW: x');
  s.clock.t += REVIEW_EVERY_MS - 1;
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 2);
  s.clock.t++;
  await s.say(NINETY, stands, s.open());
  assert.equal((await s.jobs()).length, 3);
  s.over();
});

test('a teammate with an older list neither writes nor holds up what was researched since; while nothing is due nothing is written', async () => {
  const s = setup(), old = ['advanced-material-processing'], stands = { 'stone-furnace': 206 }, file = path.join(s.dir, 'board.json');
  await s.say(old, stands);
  await s.end('done', 'NOT NOW steel-furnace: x');
  s.clock.t += 3 * REVIEW_EVERY_MS;
  const before = fs.statSync(file).mtimeMs, text = fs.readFileSync(file, 'utf8');
  let counts = 0;
  const poll = (b: Board, list: string[]) => b.newTech('a2', list, () => { counts++; return { stands: new Map(Object.entries(stands)) }; }, () => data);
  const b = s.open();
  for (let i = 0; i < 20; i++) { s.clock.t += 1000; await poll(b, old); }
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.equal(fs.statSync(file).mtimeMs, before, 'no write per poll');
  assert.equal(counts, 1, 'and no count per poll');
  await poll(s.open(), [...old, 'cliff-explosives']);
  assert.match((await s.jobs()).at(-1)!.goal, /technology cliff-explosives/, 'the teammate with the newer list has it at once');
  s.clock.t += COUNT_EVERY_MS;
  await poll(b, old);
  assert.equal(counts, 2, 'the newer one is reviewed: nothing to count');
  s.over();
});

test('a decision is on the board and is not asked again for a day, also after a restart; what was researched later comes first', async () => {
  const s = setup(), stands = { 'stone-furnace': 206 }, first = ['advanced-material-processing', 'effect-transmission'];
  await s.say(first, stands);
  await s.end('done', 'NOT NOW steel-furnace: electric ones come');
  assert.equal(s.book().said['advanced-material-processing'].text, 'NOT NOW steel-furnace: electric ones come');
  await s.say([...first, 'cliff-explosives'], stands, s.open());
  assert.match((await s.jobs()).at(-1)!.goal, /technology cliff-explosives/, 'at once');
  await s.end('failed', 'no word');
  const on = async (ms: number) => { s.clock.t += ms; await s.say([...first, 'cliff-explosives'], stands, s.open()); if ((await s.jobs()).some((t) => t.state === 'open')) await s.end('done', 'NOT NOW x: y'); };
  for (let i = 0; i < 12; i++) await on(REVIEW_EVERY_MS);
  const asked = async () => (await s.jobs()).map((t) => /technology (\S+):/.exec(t.goal)![1]);
  assert.deepEqual(await asked(), ['advanced-material-processing', 'cliff-explosives', 'effect-transmission']);
  assert.match(s.book().said['cliff-explosives'].text, /^no decision: no word/);
  await on(AGAIN_MS - 13 * REVIEW_EVERY_MS); assert.equal((await asked()).length, 3);
  await on(2 * REVIEW_EVERY_MS); assert.equal((await asked()).length, 4, 'a day later it is asked again');
  s.over();
});

test('NOT NOW with a condition: asked again when the chests hold it or a tool is there, not when it held already', async () => {
  const s = setup(), stands = { 'stone-furnace': 206 }, t = ['advanced-material-processing-2'];
  const n = async () => { s.clock.t += REVIEW_EVERY_MS; await s.say(t, stands); return (await s.jobs()).length; };
  await s.chest({ 'advanced-circuit': 199, 'steel-plate': 900 });
  await s.say(t, stands);
  await s.end('done', 'NOT NOW electric-furnace: circuits go into modules, until advanced-circuit >= 200');
  assert.deepEqual(s.book().said[t[0]!].until, { item: 'advanced-circuit', count: 200 });
  assert.equal(await n(), 1);
  await s.chest({ 'advanced-circuit': 200 });
  assert.equal(await n(), 2, 'exactly at the number');
  await s.end('done', 'NOT NOW electric-furnace: not yet, until advanced-circuit >= 150');
  assert.equal(s.book().said[t[0]!].until, undefined, 'it holds already: a day');
  assert.equal(await n(), 2);
  const c = setup();
  await c.say(['cliff-explosives']);
  await c.end('done', 'NOT NOW cliff-explosives: nothing throws them, until a tool for it exists');
  c.clock.t += REVIEW_EVERY_MS;
  await c.say(['cliff-explosives']); assert.equal((await c.jobs()).length, 1);
  const newer = c.open(); newer.toolFor = (item) => item === 'cliff-explosives';
  await c.say(['cliff-explosives'], {}, newer); assert.equal((await c.jobs()).length, 2);
  s.over(); c.over();
});

test('a decision to use it becomes one project worked in batches; reviews go on beside it; one that moves nothing is given up for a day', async () => {
  const s = setup(), stands = { 'stone-furnace': 206 }, all = ['advanced-material-processing', 'effect-transmission'], told = async () => (await s.board.carryJob('a1', true))!.text;
  await s.chest({ 'steel-plate': 10691, 'stone-brick': 6192 });
  await s.say(all, stands);
  await s.end('done', 'USE steel-furnace: iron field; instead of stone-furnace; 206; 1236 steel');
  await s.say(all, stands);
  assert.equal(s.uses().length, 1);
  s.clock.t += REVIEW_EVERY_MS;
  await s.say(all, stands);
  assert.equal((await s.jobs()).length, 2, 'beacons do not wait for the furnaces');
  await s.end('done', 'NOT NOW beacon: x');
  assert.match(await told(), /team decided \(data\): "USE steel-furnace: iron field.*\n.*all 206: 1236 steel-plate \(10691 seen\), 2060 stone-brick \(6192 seen\); the chests cover it/);
  await s.end('done', '20 swapped, 186 left');
  await s.say(all, stands);
  assert.match(await told(), /186 old ones left.*all 186: 1116 steel-plate/);
  assert.equal(await s.board.carryJob('a2', 'unit'), undefined, 'its owner goes on with it');
  for (let i = 1; i < MAX_TURNS; i++) await s.end('failed', 'the biters are there'); // the first batch counts as the first turn
  assert.deepEqual([s.uses().length, s.uses()[0]!.state], [1, 'given_up']);
  const given = s.clock.t, u = s.book().uses[0];
  assert.deepEqual([u.left, u.rest], [186, given + BACK_MS]); // for a version without projects
  assert.match(u.why, /not done in 8 turns: the biters are there/);
  s.clock.t = given + BACK_MS - 1; await s.say([all[0]!], stands);
  assert.equal(await s.board.carryJob('a1', true), undefined, 'it rests');
  s.clock.t++;
  assert.match((await s.board.carryJob('a1', true))!.goal, new RegExp('^' + USE));
  assert.equal(s.uses().length, 1);
  s.over();
});

test('a scarce item is no failure: a project brings it, and the upgrade goes on when the chests hold a batch of it', async () => {
  const s = setup(), t = ['advanced-material-processing'], stands = { 'stone-furnace': 206 };
  await s.say(t, stands); await s.end('done', 'USE steel-furnace: here'); await s.say(t, stands);
  await s.end('done', 'none swapped, no steel');
  const [use, steel] = s.board.projects();
  assert.deepEqual([use!.state, use!.needs!.child, steel!.key, steel!.brings], ['waits', steel!.id, 'make>steel-plate', { kind: 'item', what: 'steel-plate', count: 120 }]);
  assert.match((await s.board.carryJob('a1', true))!.text, /GOAL: 120 steel-plate in the chests of the team\.\nWHY: the upgrade to steel-furnace \(j\d+\) waits for it\. DONE WHEN: the chests hold 120 steel-plate\. NOW: 0 of 120 in the chests\./);
  await s.chest({ 'steel-plate': 119 }); await s.board.carryJob('a1', true); assert.equal(s.uses()[0]!.state, 'waits');
  await s.chest({ 'steel-plate': 120 });
  assert.equal((await s.board.carryJob('a1', true))!.id, use!.id, 'the same owner goes on with it');
  assert.equal(s.board.projects()[1]!.state, 'done');
  await s.end('failed', 'waits for steel-plate, needed by rails');
  assert.match((await s.board.carryJob('a1', true))!.text, /\nNext step: fetch 120 steel-plate, they lie in chests: 120 in the steel-chest at 1, 1\. Stopped\?/);
  s.over();
});

test('only "0 left" ends the upgrade; no count, "0 swapped" and a number that does not fall are turns without a result', async () => {
  const s = setup(), t = ['advanced-material-processing', 'advanced-material-processing-2'], stands = { 'stone-furnace': 40 };
  await s.say(t, stands); await s.end('done', 'Decision: USE steel-furnace: here'); await s.say(t, stands);
  const batch = async (said: string) => { await s.end('done', said); return [s.book().uses[0].left, s.uses()[0]!.tries, s.uses()[0]!.state]; };
  assert.deepEqual(await batch('20 swapped, 20 old ones left'), [20, 1, 'held']);
  assert.deepEqual(await batch('3 swapped, 20 left'), [20, 2, 'held']);
  assert.deepEqual(await batch('0 swapped, 19 remain'), [20, 3, 'held']);
  assert.deepEqual(await batch('5 swapped, left: 15'), [15, 1, 'held']);
  assert.deepEqual(await batch('all the furnaces are swapped'), [15, 2, 'held']);
  assert.deepEqual(await batch('15 swapped, 0 left'), [15, 1, 'proving']);
  s.clock.t += PROVE_MS; await s.board.carryJob('a1', true);
  assert.deepEqual(s.book().uses, []);
  assert.ok(s.book().said['advanced-material-processing-2'].again <= s.clock.t, 'the electric one is asked for next');
  s.over();
});

test('what a batch came to is read from many wordings', () => {
  const read = (x: string, item = 'steel-furnace') => readBatch(x, item, data);
  for (const x of ['20 swapped, 186 old ones left', '186 remain', 'left: 186', '20 swapped, 186 left', '186 stone furnaces left', '20 of 206 swapped, 186 still to go', '20 swapped; remaining 186', '186 are left, 20 swapped at 12, 40', '20 done, 186 not yet swapped', 'swapped 20 on the left side, 186 remaining', '20 swapped, 186 left; 0 left in this row', 'left: 186, 20 swapped', '186 of 206 left'])
    assert.deepEqual(read(x), { left: 186, none: false, waits: false }, x);
  assert.equal(read('20 swapped, 1,186 left').left, 1186);
  for (const x of ['20 swapped, 0 left', '0 left', 'left: 0', '0 old ones left', '0 stone-furnaces remain', '20 swapped, zero left']) assert.equal(read(x).left, 0, x);
  for (const x of ['20 swapped', 'done', 'all swapped, works', '20 swapped, 0 steel-plate left', '20 swapped on the left side', 'no steel left', '20 swapped, 40 left of the belt', '0 left side ones']) assert.equal(read(x).left, undefined, x);
  for (const x of ['none swapped, no steel', 'waits for steel-plate, needed by rails', 'steel is missing', 'not enough steel plates', 'out of steel', 'short of steel, 0 swapped', 'waiting for steel-plate', 'not built in 4 turns: no steel']) { assert.equal(read(x).short, 'steel-plate', x); assert.equal(read(x).waits, true, x); }
  for (const x of ['none swapped, no steel', '0 swapped', 'nothing swapped', 'no furnaces swapped', 'swapped: 0', 'none were replaced']) assert.equal(read(x).none, true, x);
  for (const x of ['120 swapped, 86 left', '20 swapped', '10 replaced', '30 upgraded, 0 left', 'swapped 20']) assert.equal(read(x).none, false, x);
  for (const x of ['the biters are there', '0 swapped', 'not built in 4 turns: no word of it', 'no turns left', '20 swapped, no stone furnaces here any more']) assert.equal(read(x).waits, false, x);
});

test('0 ends an upgrade only when it counts the old machines, in figures or as "none"', () => {
  const left = (x: string, item = 'steel-furnace') => readBatch(x, item, data).left;
  for (const x of ['20 swapped, 0 left in the bag', '20 swapped, none left in my bag', '0 left in the steel chest', '20 swapped, bag: 0 left', '20 swapped, steel: 0 left', '20 swapped, steel-plate left: 0', '0 left in this row', '20 swapped, steel furnaces: none left', 'none swapped, no steel, none left', '20 swapped, no furnaces left', '20 swapped, nothing to swap with']) assert.equal(left(x), undefined, x);
  for (const x of ['186 left, 0 left in the bag', '186 left; 14 left in the bag', '20 swapped, 186 left, none left in the chest', '186 left, no steel left']) assert.equal(left(x), 186, x);
  for (const x of ['No old ones left', '20 swapped, no old ones left', 'none left standing', '6 swapped, none left', 'all swapped, none of the old ones left', 'no stone furnaces left', 'stone-furnace: 0 left', 'iron field: 0 left', '0 left in the whole factory', '6 swapped, left: none', '0 left at 10, 20']) assert.equal(left(x), 0, x);
});

/** One batch of an open upgrade ends with these words. */
const settled = (said: string, left?: number, item = 'steel-furnace') => {
  const u = { tech: 'advanced-material-processing', text: 'USE it', item, ...(left === undefined ? {} : { left }) };
  return { ...useWord(u, 'done', said, { stands: new Map(), stock: new Map() }, data), left: (u as { left?: number }).left };
};

test('with old ones left, only a wait for an item asks for that item', () => {
  assert.deepEqual(settled('20 swapped, 146 left, no problems with iron'), { over: false, got: true, left: 146 });
  for (const x of ['waits for steel-plate', 'wait for steel-plate', 'waiting for steel-plate']) assert.deepEqual(settled(`20 swapped, 146 left, ${x}`).short, { item: 'steel-plate', count: 120 }, x);
});

test('a 0 left at one place does not end the upgrade', () => {
  for (const x of ['0 left here', '20 swapped, none left here', '0 left at the copper array', '0 left at this row']) { assert.equal(settled(x, 186).over, false, x); assert.equal(settled(x, 186).left, 186, x); }
  for (const x of ['0 left at 10, 20', '0 left at all', '0 left at the whole field', '0 left in the whole factory', '0 left on this planet']) assert.equal(settled(x, 186).over, true, x);
});

test('an item of the book named constructor does not throw', () => {
  assert.equal(settled('20 swapped, 146 left, waits for steel', undefined, 'constructor').left, 146);
  const uses = ['a', 'b'].map((tech) => ({ tech, text: 'USE it', item: 'constructor' })), facts = { stands: new Map(), stock: new Map() };
  assert.equal(nextUse({ first: [], said: {}, at: 0, uses }, facts, () => data, () => false)?.tech, 'a');
  assert.equal(useNow(uses[0]!, facts, data), '');
  assert.ok(useGoal(uses[0]!).startsWith(USE));
});

test('a decision is read after a lead-in, never out of NOT NOW', () => {
  const read = (x: string) => readDecision(x, ['steel-furnace', 'electric-furnace'], data);
  for (const x of ['USE steel-furnace: iron field', 'Decision: USE steel-furnace', '**USE steel-furnace** at 3, 4', 'use steel-furnace at the iron field', 'We decided to USE steel furnaces', 'I looked at the field. USE steel-furnace', 'Decision: use 206 steel-furnace', 'steel-furnace, decision: USE it at 3, 4', 'There is no bottleneck: USE steel-furnace; electric-furnace NOT NOW', 'Verdict - USE the steel-furnace'])
    assert.deepEqual(read(x), { item: 'steel-furnace' }, x);
  for (const x of ['NOT NOW steel-furnace: use electric-furnace', 'NOT NOW: later USE steel-furnace', 'Decision: NOT NOW, we USE stone', 'no use for steel-furnace', 'Do not use steel-furnace', 'not yet: use steel-furnace when there is steel', 'We use steel-furnace everywhere already', 'The use of beacon costs too much', 'Decision: to use beacon we need 20 circuits, so NOT NOW beacon', 'done'])
    assert.equal(read(x), undefined, x);
});

test('USE is read clause by clause: another item behind a NOT NOW counts; nothing and none are no USE', () => {
  const read = (x: string) => readDecision(x, ['steel-furnace', 'electric-furnace'], data);
  for (const x of ['NOT NOW electric-furnace: circuits go into modules; USE steel-furnace: at 10, 20', 'NOT NOW electric-furnace: scarce. USE steel-furnace at 10, 20', 'electric-furnace NOT NOW; but USE steel-furnace: here', 'NOT NOW electric-furnace: too dear, USE 206 steel furnaces at 10, 20', 'use steel-furnace: at 10, 20; NOT NOW electric-furnace: scarce'])
    assert.deepEqual(read(x), { item: 'steel-furnace' }, x);
  for (const x of ['USE nothing', 'USE none', 'Decision: USE nothing: steel-furnace has to wait', 'USE none of them', 'NOT NOW steel-furnace: scarce; USE steel-furnace later', 'NOT NOW: steel is short; USE steel-furnace when there is steel', 'NOT NOW steel-furnace: scarce; we USE stone', 'NOT NOW steel-furnace: scarce; USE stone-furnace', 'To use steel-furnace we need 20 bricks; NOT NOW steel-furnace', 'There are too few bricks to use steel-furnace; NOT NOW'])
    assert.equal(read(x), undefined, x);
});

test('a condition is read from many wordings', () => {
  const read = (x: string, items = ['electric-furnace']) => readUntil(`NOT NOW ${items[0]}: scarce, ${x}`, items, data);
  for (const x of ['until advanced-circuit >= 200', 'until 200 advanced-circuit', 'until there are 200 advanced circuits', 'until advanced-circuit is at least 200', 'until advanced-circuit reaches 200', 'until advanced-circuit > 200', 'until we have 200 of advanced-circuit']) assert.deepEqual(read(x), { item: 'advanced-circuit', count: 200 }, x);
  assert.deepEqual(read('until steel >= 2k'), { item: 'steel-plate', count: 2000 });
  assert.deepEqual(read('until stone-brick >= 1,500'), { item: 'stone-brick', count: 1500 });
  for (const x of ['until a tool for it exists', 'until there is a tool', 'until tools for cliff-explosives exist', 'until some tool throws them', 'until a tool for this is made']) assert.deepEqual(read(x, ['cliff-explosives']), { tool: 'cliff-explosives' }, x);
  for (const x of ['later', 'until 12 h', 'until the rails are done', 'needs 200 advanced-circuit', 'until steel is there']) assert.equal(read(x), undefined, x);
});

test('unlocks of one kind are one review; what replaces nothing that stands is left out, but for beacons, modules, cliffs, robots and gear', () => {
  const f = (stands: Record<string, number>, stock: Record<string, number> = {}, more: Partial<Facts> = {}): Facts => ({ stands: new Map(Object.entries(stands)), stock: new Map(Object.entries(stock)), ...more });
  const all = (known: string[], facts: Facts, first = known) => { const book = { first, said: {} as TechBook['said'] }, out: string[][] = []; for (let r; (r = nextReview(book, known, facts, data, 0));) { out.push(r.techs); for (const t of r.techs) book.said[t] = { text: 'x', again: 1 }; } return out; };
  assert.deepEqual(all(['logistics-2', 'logistics-3', 'circuit-network', 'lamp', 'radar', 'solar-energy'], f({ 'transport-belt': 100 })), [['logistics-2', 'logistics-3']]);
  assert.deepEqual(all(['speed-module', 'productivity-module', 'effect-transmission', 'cliff-explosives', 'construction-robotics', 'heavy-armor', 'exoskeleton-equipment'], f({})).map((x) => x.join()).sort(), ['cliff-explosives', 'construction-robotics', 'effect-transmission', 'heavy-armor,exoskeleton-equipment', 'speed-module,productivity-module']);
  assert.deepEqual(all(['speed-module', 'lamp', 'logistics-2'], f({ 'transport-belt': 100, 'stone-furnace': 9 }), ['speed-module', 'logistics-2']), [['lamp'], ['speed-module'], ['logistics-2']], 'a fresh one is asked for first, also when it replaces nothing');
  // by use: stock and gain before the count
  const real = f({ 'stone-furnace': 206, 'assembling-machine-1': 64, 'transport-belt': 10421 }, { 'steel-plate': 10691, 'stone-brick': 6192 });
  assert.deepEqual(all(['logistics-2', 'automation-2', 'advanced-material-processing', 'speed-module'], real), [['advanced-material-processing'], ['speed-module'], ['automation-2'], ['logistics-2']]);
  assert.deepEqual(all(['logistics-2', 'automation-2', 'speed-module'], { ...real, limits: new Set(['assembling-machine-1']) })[0], ['automation-2'], 'the step research waits for');
  // on another planet
  assert.deepEqual(all(['heavy-armor', 'speed-module', 'lamp'], f({ 'stone-furnace': 9 }, {}, { away: true }), []), [['speed-module']]);
  assert.deepEqual(all(['speed-module'], f({}, {}, { away: true })), [], 'nothing stands there');
});

test('an unlock outdone by a better one that is researched too is not asked for when it replaces nothing', () => {
  const f: Facts = { stands: new Map(), stock: new Map() }, both = ['speed-module', 'speed-module-2'], ask = (said: TechBook['said'], first: string[]) => nextReview({ first, said }, both, f, data, 0);
  for (const first of [[], both]) {
    assert.deepEqual(ask({}, first)!.chances.map((c) => c.item), ['speed-module-2']);
    assert.equal(ask({ 'speed-module-2': { text: 'x', again: 1 } }, first), undefined);
  }
});

test('a technology that unlocks several kinds shows all of them in its one review', () => {
  const f = (stands: Record<string, number> = {}): Facts => ({ stands: new Map(Object.entries(stands)), stock: new Map() });
  const several = Object.values(data.techs).filter((t) => new Set((t.gives ?? []).map((i) => kindOf(data.tiers[i]!))).size > 1);
  assert.equal(several.length, 18);
  for (const t of several) {
    const r = nextReview({ first: [], said: {} }, [t.name], f(), data, 0)!, text = reviewGoal(r, f(), data);
    assert.deepEqual(r.chances.map((c) => c.item).sort(), [...t.gives!].sort(), t.name);
    for (const i of t.gives!) assert.match(text, new RegExp(`\\n- (also new: .*)?${i}\\b`), `${t.name}: ${i}`);
  }
  const old = (more: Record<string, number>) => nextReview({ first: ['tesla-weapons'], said: {} }, ['tesla-weapons'], f({ 'laser-turret': 40, ...more }), data, 0)!.chances.map((c) => c.item);
  assert.deepEqual(old({}), ['tesla-turret', 'teslagun', 'tesla-ammo'], 'researched before the start: what replaces something first');
  assert.deepEqual(old({ teslagun: 1 }), ['tesla-turret', 'tesla-ammo'], 'what is in use is left out');
  const gear = Object.values(data.techs).filter((t) => t.gives?.some((i) => data.tiers[i]!.use === 'gear')).map((t) => t.name), g = nextReview({ first: gear, said: {} }, gear, f(), data, 0)!;
  for (const c of g.chances) assert.ok(reviewGoal(g, f(), data).includes(c.item), `${c.item}: a long list names the rest`);
});

test('a new kind of machine that does the work of one that stands is reviewed once, on every planet, also when it was researched before the start', () => {
  const kinds = ['foundry', 'electromagnetic-plant', 'cryogenic-plant', 'recycling', 'biochamber'], others = ['oil-processing', 'uranium-processing', 'rocket-silo', 'space-platform'], known = [...kinds, ...others];
  for (const away of [false, true]) {
    const asked = (stands: Record<string, number>) => { const book = { first: known, said: {} as TechBook['said'] }, out: string[] = []; for (let r; (r = nextReview(book, known, { stands: new Map(Object.entries(stands)), stock: new Map(), ...(away ? { away } : {}) }, data, 0));) { out.push(...r.techs); for (const t of r.techs) book.said[t] = { text: 'x', again: 1 }; } return out.sort(); };
    assert.deepEqual(asked({ 'assembling-machine-2': 30, 'stone-furnace': 9, 'chemical-plant': 4 }), [...kinds].sort(), `away ${away}`);
    assert.deepEqual(asked({ 'assembling-machine-2': 30, foundry: 1, 'electromagnetic-plant': 1, 'cryogenic-plant': 1, recycler: 1, biochamber: 1, 'chemical-plant': 4 }), [], 'in use already');
    assert.deepEqual(asked({ 'stone-furnace': 9, 'steel-chest': 5 }).filter((x) => others.includes(x)), []);
  }
  const f: Facts = { stands: new Map([['assembling-machine-2', 30]]), stock: new Map() };
  assert.match(reviewGoal(nextReview({ first: ['foundry'], said: {} }, ['foundry'], f, data, 0)!, f, data), /\n- foundry: none remembered in use; does work that assembling-machine-2 does now; one costs/);
});

test('an upgrade job without any stock remembered says so, and to look in the chests', () => {
  const u = { tech: 'advanced-material-processing', text: 'USE steel-furnace: here', item: 'steel-furnace' }, goal = (stock: Record<string, number>) => useNow(u, { stands: new Map([['stone-furnace', 206]]), stock: new Map(Object.entries(stock)) }, data);
  assert.match(goal({}), /; 0 seen, look in the chests first$/);
  assert.match(goal({ coal: 50 }), /0 seen, look in the chests first/);
  assert.doesNotMatch(goal({ 'steel-plate': 1 }), /look in the chests first/);
});

test('a board whose techs or review have another shape never stops the jobs: it is converted or left out', async () => {
  const known = ['advanced-material-processing', 'effect-transmission'], stands = { 'stone-furnace': 206 };
  const run = async (techs: unknown) => {
    const s = setup(), file = path.join(s.dir, 'board.json');
    await s.say(known, stands); await s.end('done', 'NOT NOW steel-furnace: x'); await s.board.mallLacks('a1', ['pipe']);
    s.clock.t += REVIEW_EVERY_MS;
    const id = (await s.jobs())[0]!.id, b = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...b, techs: JSON.parse(JSON.stringify(techs).replaceAll('ENDED', id)) }));
    const board = s.open();
    for (let i = 0; i < 3; i++) { await s.say(known, stands, board); const j = await board.carryJob('a1', true); if (j) await finish(board, j.id, 'a1', 'done', 'NOT NOW beacon: y'); s.clock.t += REVIEW_EVERY_MS; }
    const out = s.book(); s.over(); return out as TechBook;
  };
  const old = await run({ first: known, said: { 'effect-transmission': 'NOT NOW beacon: power' }, at: 1e8, uses: [], review: { task: 'ENDED', tech: 'advanced-material-processing' } });
  assert.equal(old.said['advanced-material-processing']!.text, 'NOT NOW steel-furnace: x', 'an ended review of one tech is decided');
  assert.equal(typeof old.said['effect-transmission']!.text, 'string');
  for (const bad of ['x', 5, null, [], {}, { first: 'x', said: [], at: 'x', uses: {}, review: 'x', job: [] }, { first: [1], said: { a: 1, b: null, c: { text: 1 }, d: { text: 'x', again: 1, until: 5 } }, uses: [null, 'x', { tech: 'a' }, { tech: 'a', text: 'b', with: 5 }, { tech: 'a', text: 'b', wake: 5 }], review: { task: 'ENDED', techs: 'x' }, job: { task: 'ENDED' } }])
    assert.ok(Array.isArray((await run(bad)).uses), JSON.stringify(bad));
});

test('a review names the cost, the stock and the item that is short; belts only with a place', async () => {
  const s = setup(), stands = { 'stone-furnace': 206, 'transport-belt': 10421 }, t = ['advanced-material-processing', 'advanced-material-processing-2'];
  await s.chest({ 'steel-plate': 10691, 'stone-brick': 6192 });
  await s.say(t, stands);
  const goal = (await s.jobs())[0]!.goal;
  assert.match(goal, /^Review the new technology advanced-material-processing, advanced-material-processing-2: .*\n- steel-furnace .*saves fuel; one costs 6 steel-plate, 10 stone-brick; all 206: 1236 steel-plate \(10691 seen\), 2060 stone-brick \(6192 seen\); the chests cover it\n- electric-furnace .*short for the first 20: advanced-circuit \(0 of 100\)/);
  assert.match((await s.board.carryJob('a1', true))!.goal, /steel-furnace/);
  s.over();
  const c = setup();
  await c.say(['logistics-2'], stands);
  assert.match((await c.jobs())[0]!.goal, /helps only where a run is full.*name that place/);
  await c.end('done', 'USE fast-transport-belt: everywhere');
  assert.deepEqual(c.book().uses, []);
  assert.match(c.book().said['logistics-2'].text, /^no place of a full run was named/);
  c.clock.t += AGAIN_MS;
  await c.say(['logistics-2'], stands);
  await c.end('done', 'USE fast-transport-belt: the iron run at -40, 112; 80 belts');
  assert.equal(c.book().uses[0].item, 'fast-transport-belt');
  s.over(); c.over();
});

test('order: a review, one upgrade an hour, what is carried by hand, then another upgrade', async () => {
  for (const [ms, first] of [[UPGRADE_TURN_MS - 1, 'carry'], [UPGRADE_TURN_MS, 'upgrade']] as const) {
    const s = setup(), t = ['advanced-material-processing'], stands = { 'stone-furnace': 206 }, take = async (who: string, b = s.board) => { const j = await b.carryJob(who, true); return j && (/mall lacks/.test(j.goal) ? 'carry' : j.goal.startsWith(REVIEW) ? 'review' : 'upgrade'); };
    await s.board.mallLacks('a1', ['pipe']);
    await s.say(t, stands);
    assert.ok((await s.board.carryJob('a3', 'unit'))!.goal.startsWith(REVIEW), 'at once, also for one with a part of its own');
    await s.board.carryJob('a3', false);
    assert.equal(await take('a1'), 'review');
    await s.end('done', 'USE steel-furnace: here');
    await s.say(t, stands);
    assert.equal(await take('a1'), 'upgrade', 'before what is carried by hand');
    assert.equal(await take('a2'), 'carry', 'which is not held up');
    await s.end('done', '20 swapped, 186 left');
    assert.equal(await take('a1'), 'upgrade', 'its owner goes on with it');
    s.clock.t += ms; // both are silent and lose theirs
    assert.equal(await take('a3', s.open()), first, 'also after a restart');
    s.over();
  }
});

test('a planet has its own book: counted, reviewed and upgraded there', async () => {
  const s = setup(), there = s.open(), t = ['advanced-material-processing']; there.surface = 'vulcanus';
  await s.say(t, {}); await s.say(t, { 'stone-furnace': 30 }, there, 'a2');
  assert.equal(s.book().review, undefined, 'none stand on Nauvis');
  const v = () => JSON.parse(fs.readFileSync(path.join(s.dir, 'board.json'), 'utf8')).surfaces.vulcanus;
  assert.deepEqual(v().techs.review.techs, t);
  assert.equal(await s.board.carryJob('a1', true), undefined, 'not for one on Nauvis');
  await s.end('done', 'USE steel-furnace: here', there, 'a2');
  await s.say(t, { 'stone-furnace': 30 }, there, 'a2');
  assert.match((await there.carryJob('a2', true))!.text, /all 30: /);
  assert.equal(s.book().uses.length, 0);
  s.over();
});

test('what is remembered is counted by place, the newest sight first', () => {
  const m = new Memory(), e = (name: string, x: number) => ({ name, position: { x, y: 0 } });
  m.remember('around', 'a', { entities: [e('stone-furnace', 1), e('stone-furnace', 3), e('beacon', 9)] }, { tick: 5, wall: 0 });
  m.remember('built', '1,0', e('steel-furnace', 1), { tick: 9, wall: 0 });
  assert.deepEqual([...standing(m, new Map([['3,0', { name: 'gun-turret', tick: 1 }], ['7,0', { name: 'stone-furnace', tick: 1 }]]))].sort(), [['beacon', 1], ['steel-furnace', 1], ['stone-furnace', 2]]);
});

test('a technology of the queue that is over gives one look when the team\'s last is 15 minutes old', async () => {
  let t = 1e9, looks = 0, at = 0;
  const queue = ['a', 'b', 'c', 'd'], rec = {} as any;
  const view = (): ResearchView => ({ current: { name: queue[at]!, progress: 0.1 }, queue: queue.slice(at), available: [], by_action: [], researched: queue.slice(0, at) });
  const duty = researchDuty({ now: () => t, glance: async () => view().current, view: async () => { looks++; return view(); }, packs: async () => [], goals: async () => [], record: async (f) => f(rec) });
  await duty.job(); assert.equal(looks, 1);
  at = 1; t += FINISHED_MS - 1; await duty.job(); assert.equal(looks, 1);
  t += FINISHED_MS; await duty.job(); assert.equal(looks, 2);
  t += FINISHED_MS * 3; await duty.job(); assert.equal(looks, 2, 'nothing more was finished');
});

const charter = { name: 'c', version: 1, text: 'T', profile: {}, goals: [{ id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }] } as unknown as Charter;
/** What a turn on a job of new technology ends with; undefined: the job stays open. */
type Play = { known: string[]; stands: Record<string, number>; stock: Record<string, number>; answer: (what: string, goal: string) => string | undefined };
/**
 * Play of agents without a part of their own: every turn costs two minutes and one runOne (one model task). Without play it is two agents for
 * an hour, whose upgrade can never be finished; with it four for three hours, with a job for what is carried by hand always open.
 */
const hour = async (o: { order?: boolean; every?: boolean; none?: boolean; science?: boolean; play?: Play } = {}) => {
  const s = setup(), from = s.clock.t, end = (o.play ? 180 : 60) * MIN, turns: { agent: string; what: string; goal: string; min: number }[] = [], ctl = new AbortController();
  if (o.play) await s.chest(o.play.stock);
  const unit = await s.board.ensureTask('wood-part: Wood part', 'team');
  await s.board.claimTask(unit.id, 'juno');
  const names = o.play ? ['ada', 'pax', 'otto', 'kit'] : ['ada', 'pax'], waiting = new Map<string, { at: number; go: () => void }>();
  const pass = (who: string, ms: number) => new Promise<void>((go) => {
    waiting.set(who, { at: s.clock.t + ms, go });
    if (waiting.size < names.length) return;
    const [next, w] = [...waiting].sort(([, a], [, b]) => a.at - b.at)[0]!;
    s.clock.t = w.at;
    if (s.clock.t - from >= end) { ctl.abort(); for (const x of waiting.values()) x.go(); return; }
    waiting.delete(next); w.go();
  });
  await Promise.all(names.map(async (agent) => {
    const board = s.open(), memory = new Memory(), tick = () => 5000 + Math.round((s.clock.t - from) * 0.06);
    if (!o.none) memory.remember('technologies', 'me', { current: null, queue: [], researched: o.play?.known ?? NINETY }, { tick: 1, wall: 0 });
    memory.remember('around', 'x', { entities: Object.entries(o.play?.stands ?? { 'stone-furnace': 206 }).flatMap(([name, n], y) => Array.from({ length: n }, (_, i) => ({ name, position: { x: 2 * i, y } }))) }, { tick: 1, wall: 0 });
    const team = new Team({ board, agent, charter, memory, now: () => s.clock.t });
    await runCharter({
      agent, charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, team, signal: ctl.signal,
      stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 30_000 }, sleep: (ms) => pass(agent, Math.max(ms, 1000)),
      ...(o.science ? { science: async () => (s.clock.t - from < 20 * MIN ? { text: 'The science line stands: mend it', done: async () => {} } : undefined) } : {}),
      ...(o.order ? { orders: async () => ['p9: NOW all: build a wall'] } : {}),
      runOne: async (goal) => {
        const what = /^Project j\d+, yours/m.test(goal) ? 'use' : goal.includes('A job for you alone in the team') ? 'review' : /this order/.test(goal) ? 'order' : /The science line stands/.test(goal) ? 'science' : 'other', id = (/^Project (j\d+), yours/m.exec(goal) ?? /\((t\d+)\)/.exec(goal))?.[1];
        const kind = what === 'use' && !goal.includes(USE) ? 'carry' : what;
        turns.push({ agent, what: kind, goal, min: (s.clock.t - from) / MIN });
        await board.heartbeat('juno');
        if (o.play) await board.mallLacks(agent, [`part-${turns.length}`]);
        await pass(agent, 2 * MIN);
        const said = o.play?.answer(kind, goal);
        if (said && id && s.clock.t - from < end) await finish(board, id, agent, said.startsWith('waits') ? 'failed' : 'done', said);
        if (o.play) return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'done', reason: 'ok' }, messages: [] } as any;
        if (what === 'review') { await board.complete(id!, agent, 'done', o.every || goal.includes('advanced-material-processing-2:') ? 'USE steel-furnace: iron field; instead of stone-furnace; 206; steel' : 'NOT NOW x: the bottleneck is elsewhere'); }
        return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'blocked', reason: 'no steel' }, messages: [] } as any;
      },
    });
  }));
  const jobs = [...await s.jobs(), ...s.uses()], said = s.book()?.uses;
  s.over();
  return { turns, jobs, said };
};

test('an hour with an upgrade that can never be finished: a few turns, then it rests; the worst is when none of them can', async () => {
  const count = (h: Awaited<ReturnType<typeof hour>>) => (what: string) => h.turns.filter((t) => t.what === what).length;
  const r = await hour(), n = count(r), worst = count(await hour({ every: true })), none = await hour({ none: true });
  console.log(`ℹ model turns of two agents in the hour: without ${none.turns.length}; with ${r.turns.length}, of them review ${n('review')}, upgrade ${n('use')}; every upgrade impossible: review ${worst('review')}, upgrade ${worst('use')}`);
  assert.equal(n('use'), MAX_TURNS);
  const kinds = r.turns.filter((t) => t.what === 'review').map((t) => /technology ([^:]+):/.exec(t.goal)![1]!);
  assert.equal(new Set(kinds).size, kinds.length, 'each kind once');
  assert.equal(n('review'), 3, 'one in 4 minutes, until nothing is left to ask');
  assert.equal(worst('review'), 3);
  assert.ok(worst('use') <= 3 * MAX_TURNS, 'one project each');
  assert.equal(new Set(r.turns.filter((t) => t.what === 'use').map((t) => t.agent)).size, 1);
  assert.match(r.said[0].why, /not done in 8 turns/);
  assert.match(r.turns.find((t) => t.what === 'review')!.goal, /Look, decide, and say in chat/);
});

test('with an order of the owner nobody is given a review or an upgrade', async () => {
  const r = await hour({ order: true });
  assert.ok(r.turns.some((t) => t.what === 'order'));
  const first = r.turns.findIndex((t) => t.what === 'review' || t.what === 'use');
  assert.ok(first < 0 || r.turns.slice(0, first).filter((t) => t.what === 'order').length >= 2, 'only once the order rests for both');
});

test('a stopped science line gets the free turns before any review or upgrade', async () => {
  const r = await hour({ science: true }), first = r.turns.findIndex((t) => t.what === 'review' || t.what === 'use');
  assert.ok(r.turns.slice(0, first).filter((t) => t.what === 'science').length >= 10);
  assert.ok(r.turns.slice(first).every((t) => t.what !== 'science'));
});

/** What a long game has: all that needs no pack of Gleba, Fulgora or Aquilo, those that give something first. */
const LATE = Object.values(data.techs).filter((t) => !t.packs.some(([p]) => /agricultural|electromagnetic|cryogenic|promethium/.test(p)) && !/^(agriculture|biochamber|bioflux|recycling|heating-tower|cryogenic-plant|electromagnetic-plant)$/.test(t.name)).sort((a, b) => Number(!!b.gives) - Number(!!a.gives) || (a.name < b.name ? -1 : 1)).slice(0, 90).map((t) => t.name);
test('three hours of four agents with the numbers of the real factory: what matters is reviewed in the first, the first upgrade that the stock covers begins at once, the third is free', async () => {
  let left = 206, turn = 0;
  const r = await hour({ play: {
    known: LATE, stands: { 'stone-furnace': 206, 'assembling-machine-1': 64, 'transport-belt': 10421, 'electric-mining-drill': 124, 'gun-turret': 627, inserter: 1239 },
    stock: { 'steel-plate': 10691, 'stone-brick': 6192, 'advanced-circuit': 0 },
    // takes the first of the list when the chests cover it, else says what is short; a batch of 20 takes three turns
    answer: (what, goal) => {
      if (what === 'review') {
        const [, item, line] = /\n- (\S+)(?: \(|:)(.*)/.exec(goal)!, short = /short for the first \d+: (\S+) \(\d+ of (\d+)\)/.exec(line!);
        return short ? `NOT NOW ${item}: scarce, until ${short[1]} >= ${short[2]}` : `USE ${item}: at 10, 20`;
      }
      if (what !== 'use') return 'built';
      if (++turn % 3) return undefined;
      const n = Math.min(20, left);
      return `${n} swapped, ${left -= n} old ones left`;
    } } });
  const of = (what: string) => r.turns.filter((t) => t.what === what), reviews = of('review'), use = of('use');
  const old = (t?: { goal: string }) => `${/(USE \S+)/.exec(t?.goal ?? '')?.[1]} ${/(\d+ old ones left)/.exec(t?.goal ?? '')?.[1] ?? 'first batch'}`, batches = use.filter((t, i) => old(t) !== old(use[i - 1]));
  console.log(`ℹ reviews, minute and technologies:\n${reviews.map((t) => `    ${Math.round(t.min)}: ${/technology ([^:]+):/.exec(t.goal)![1]} | first ${/\n- (\S+?):? /.exec(t.goal)![1]}`).join('\n')}`);
  console.log(`ℹ upgrades:\n${batches.map((t) => `    ${Math.round(t.min)}: ${old(t)}`).join('\n')}`);
  console.log(`ℹ turns of 2 minutes: ${r.turns.length}, of them review ${reviews.length}, upgrade ${use.length}, carried by hand ${of('carry').length}, other ${of('other').length}`);
  assert.match(reviews[0]!.goal, /\n- steel-furnace /);
  assert.match(use[0]!.goal, /USE steel-furnace/);
  assert.ok(use[0]!.min <= 10);
  assert.ok(reviews.slice(0, 5).every((t) => !t.goal.includes('transport-belt')), 'belts are not among the first five');
  const asked = reviews.filter((t) => t.min <= 58).map((t) => /technology ([^:]+):/.exec(t.goal)![1]!).join();
  for (const x of ['advanced-material-processing', 'laser-turret', 'automation-2', 'fast-inserter', 'big-mining-drill', 'speed-module', 'effect-transmission', 'construction-robotics', 'cliff-explosives', 'power-armor', 'logistics-2']) assert.ok(asked.includes(x), `${x} in the first hour`);
  assert.match(reviews.at(-1)!.goal, /technology advanced-material-processing-2:.*\n- electric-furnace/, 'what was reviewed with the steel furnace is asked for after it');
  assert.match(reviews.filter((t) => t.min <= 58).at(-1)!.goal, /\n- fast-transport-belt /, 'belts last');
  assert.deepEqual(r.turns.filter((t) => t.min >= 120 && (t.what === 'review' || t.what === 'use')), [], 'nothing is due in the third hour');
  assert.ok(of('carry').length > use.length, 'what is carried by hand goes on');
});
