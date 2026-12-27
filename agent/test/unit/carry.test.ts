// What is carried by hand again and again becomes one project for the team (carry.ts, board.ts, board-tools.ts, team.ts, driver.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { Budget } from '../../src/budget.ts';
import { CARRY_OPEN_MS, CARRY_WINDOW_MS, CARRY_WRITE_MS, loadsOf, NEW_MACHINE_MS, type CarryLoad } from '../../src/carry.ts';
import { runCharter } from '../../src/driver.ts';
import { HOME } from '../../../rig/src/place.ts';
import { ORDER_REST_TICKS } from '../../src/order-pace.ts';
import type { Charter } from '../../src/goals.ts';
import { BACK_MS, BEHIND_MS, MAX_TURNS, SILENT_MS } from '../../src/projects.ts';
import { runTask } from '../../src/loop.ts';
import { calls, say, ScriptedModel } from '../../src/model.ts';
import { Ears } from '../../src/ears.ts';
import { OwnerWords } from '../../src/owner-words.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { executeRun } from '../../src/run.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';
import { Team } from '../../src/team.ts';
import { defaultTools, ToolRegistry, type Hands, type Tool, type ToolResult } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const MIN = 60_000;
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-')), clock = { t: 100 * 3600_000 };
  const open = () => new Board(dir, { now: () => clock.t }), board = open();
  const load = (over: Partial<CarryLoad> = {}): CarryLoad => ({ x: 100, y: 50, item: 'firearm-magazine', to: 'gun-turret', count: 10, seconds: 30, at: clock.t, ...over });
  /** One load, and time for the next write. */
  const carry = async (over: Partial<CarryLoad> = {}, b = board, agent = 'a1') => { clock.t += CARRY_WRITE_MS; await b.carried(agent, [load(over)]); };
  const jobs = async (b = board) => b.projects().filter((p) => p.source === 'carry').map((p) => ({ id: p.id, goal: p.goal, state: p.state, agent: p.owner, reason: p.last ?? '', tries: p.tries, opened: p.opened }));
  /** What an agent that takes a job is told. */
  const told = async (agent = 'a1') => (await board.carryJob(agent, true))!.text;
  return { dir, clock, board, open, load, carry, jobs, told, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

test('the third load of one item into one kind of machine in one cell posts one job with the numbers; more loads post none', async () => {
  const s = setup();
  await s.carry(); await s.carry({ x: 110 }, s.board, 'a2');
  assert.equal((await s.jobs()).length, 0);
  await s.carry({ item: 'coal', to: 'stone-furnace' }); // another pair
  await s.carry({ x: 400 }); // another cell
  assert.equal((await s.jobs()).length, 0);
  await s.carry({ x: 104, count: 20 });
  const [job, ...more] = await s.jobs();
  assert.equal(more.length, 0);
  assert.match(job!.goal, /^End the carrying of firearm-magazine to gun-turret at \[gps=104,50\]: 3 loads by hand in the last hour, 40 items, 90 s\./);
  assert.match(await s.told(), /1\. laser turrets .*20 steel-plate, 20 electronic-circuit and 12 battery.*2\. a belt .*3\. a chest .*4\. logistic robots with a requester chest/);
  for (let i = 0; i < 5; i++) await s.carry();
  assert.equal((await s.jobs()).length, 1);
  s.end();
});

test('burner machines: electric ones first; a lab: no such way', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) { await s.carry({ item: 'coal', to: 'burner-mining-drill' }); await s.carry({ item: 'automation-science-pack', to: 'lab' }); }
  assert.match(await s.told('a1'), /1\. electric-mining-drill in their place/);
  assert.match(await s.told('a2'), /1\. a belt that brings automation-science-pack/);
  s.end();
});

test('what costs under 60 s in the hour posts none, exactly 60 s does; loads older than an hour do not count', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.carry({ seconds: 19.9 });
  assert.equal((await s.jobs()).length, 0);
  for (let i = 0; i < 3; i++) await s.carry({ seconds: 20, x: 400 });
  assert.equal((await s.jobs()).length, 1);
  const other = { x: 800, item: 'piercing-rounds-magazine' }; // a pair of its own: no open job holds it back
  await s.carry(other); await s.carry(other);
  s.clock.t += CARRY_WINDOW_MS;
  await s.carry(other);
  assert.equal((await s.jobs()).length, 1);
  s.end();
});

test('loads during an attack near by give none, those far from it do', async () => {
  const s = setup(), me = { x: 0, y: 0, alive: true, armed: true };
  for (let i = 0; i < 4; i++) {
    await s.board.attackLook('a1', [{ x: 110, y: 50, name: 'gun-turret', type: 'entity_under_attack', tick: i }], me);
    await s.carry({ seconds: 40 }); await s.carry({ x: 600 }); // counted, the first would be the one with the job
  }
  const jobs = await s.jobs();
  assert.equal(jobs.length, 1);
  assert.match(jobs[0]!.goal, /gps=600,50/);
  s.end();
});

test('the first load of a machine placed less than 10 minutes ago gives none; the second one counts, and so does a first one at 10 minutes', async () => {
  const s = setup(), at = [100, 104, 108, 112];
  await s.board.carried('a2', [], at.map((x) => ({ name: 'gun-turret', x, y: 50, at: s.clock.t })));
  for (const x of at) await s.carry({ x });
  assert.equal((await s.jobs()).length, 0);
  await s.carry({ x: 100 }); await s.carry({ x: 100 });
  assert.equal((await s.jobs()).length, 0);
  await s.carry({ x: 100 });
  assert.equal((await s.jobs()).length, 1);
  await s.board.projectWord('a1', (await s.board.carryJob('a1', true))!.id, { status: 'done', reason: 'a belt feeds them' }); // one project for the pair at a time
  s.clock.t += CARRY_WINDOW_MS;
  const t = s.clock.t;
  s.clock.t += CARRY_WRITE_MS;
  await s.board.carried('a2', [], [400, 404, 408].map((x) => ({ name: 'gun-turret', x, y: 50, at: t })));
  s.clock.t = t + NEW_MACHINE_MS;
  for (const x of [400, 404, 408]) await s.board.carried('a1', [s.load({ x })]);
  s.clock.t += CARRY_WRITE_MS;
  await s.board.carried('a1', [s.load({ x: 2000 })]);
  assert.equal((await s.jobs()).length, 2);
  s.end();
});

test('ledger and job survive a restart; one agent has the job, a silent holder loses it, an order lets go of it after 30 minutes', async () => {
  const s = setup();
  await s.carry(); await s.carry();
  const b = s.open();
  await s.carry({}, b);
  const id = (await s.jobs(b))[0]!.id, c = s.open();
  assert.equal((await c.carryJob('a1', true))!.id, id);
  assert.equal((await s.open().carryJob('a1', true))!.id, id, 'its own again');
  assert.equal(await c.carryJob('a2', true), undefined);
  assert.equal(await c.carryJob('a1', false), undefined);
  assert.equal(await c.carryJob('a2', true), undefined, 'kept for its owner');
  for (let i = 0; i < 6; i++) { s.clock.t += BEHIND_MS / 6; await c.heartbeat('a1'); }
  assert.equal((await c.carryJob('a2', true))!.id, id);
  await s.carry({}, c);
  assert.equal((await s.jobs(c)).length, 1);
  s.clock.t += SILENT_MS;
  assert.equal((await c.carryJob('a1', true))!.id, id);
  s.end();
});

test('a job given up rests for a day with its reason, then comes again; one that is done needs new loads', async () => {
  const s = setup(), end = { status: 'goes_on' as const, reason: 'no steel yet' };
  for (let i = 0; i < 3; i++) await s.carry();
  const first = (await s.board.carryJob('a1', true))!;
  for (let i = 1; i < MAX_TURNS; i++) await s.board.carryTried('a1', first.id, end);
  assert.equal((await s.jobs())[0]!.state, 'held');
  await s.board.carryTried('a1', first.id, end);
  const given = s.clock.t;
  assert.equal((await s.jobs())[0]!.state, 'given_up');
  assert.match((await s.jobs())[0]!.reason, /no steel/);
  assert.equal(await s.board.carryJob('a1', true), undefined);
  s.clock.t = given + BACK_MS - 5 * MIN;
  for (let i = 0; i < 4; i++) await s.carry();
  assert.deepEqual((await s.jobs()).map((j) => j.state), ['given_up']);
  s.clock.t = given + BACK_MS - 1;
  assert.equal(await s.board.carryJob('a1', true), undefined);
  s.clock.t++;
  const j = (await s.board.carryJob('a2', true))!;
  assert.equal(j.id, first.id);
  assert.equal((await s.board.projectWord('a2', j.id, { status: 'done', reason: 'a belt feeds them' })).ok, true);
  s.clock.t += CARRY_WINDOW_MS;
  await s.carry(); await s.carry();
  assert.deepEqual((await s.jobs()).map((x) => x.state), ['done']);
  await s.carry();
  assert.deepEqual((await s.jobs()).map((x) => x.state), ['done', 'open']);
  s.end();
});

test('an hour with 300 loads of four agents makes at most 60 writes of the board', async () => {
  const s = setup(), file = path.join(s.dir, 'board.json'), boards = [1, 2, 3, 4].map(() => s.open());
  let writes = 0, was = '';
  for (let i = 0; i < 300; i++) {
    s.clock.t += 12_000;
    await boards[i % 4]!.carried(`a${(i % 4) + 1}`, [s.load({ x: 100 + 40 * (i % 5), seconds: 5 })]);
    const now = fs.readFileSync(file, 'utf8');
    if (now !== was) { writes++; was = now; }
  }
  s.clock.t += CARRY_WRITE_MS;
  for (const [i, b] of boards.entries()) { await b.carried(`a${i + 1}`, [s.load({ x: 5000 + i, seconds: 1 })]); s.clock.t += CARRY_WRITE_MS; }
  assert.ok(writes <= 60, `${writes} writes`);
  const jobs = await s.jobs();
  assert.equal(jobs.length, 1); // five cells of one pair
  console.log(`ℹ 300 loads in an hour: ${writes} board writes, ${jobs.length} jobs, board ${was.length} bytes`);
  s.end();
});

test('no load of several agents that write in turn is lost', async () => {
  const s = setup(), boards = [1, 2, 3, 4].map(() => s.open());
  for (let i = 0; i < 100; i++) { s.clock.t += 12_000; await boards[i % 4]!.carried(`a${i % 4}`, [s.load({ seconds: 0.1 })]); }
  for (const [i, b] of boards.entries()) { s.clock.t += CARRY_WRITE_MS; await b.carried(`a${i}`, [s.load({ seconds: 0.1 })]); }
  const [cell] = JSON.parse(fs.readFileSync(path.join(s.dir, 'board.json'), 'utf8')).carry.cells as { rows: number[][] }[];
  assert.equal(cell!.rows.reduce((n, r) => n + r[1]!, 0), 104);
  s.end();
});

/** Tools of the real names over hands that only answer; each call takes the seconds given. */
const toolsOf = (board: Board, clock: { t: number }, answers: Record<string, () => ToolResult>, memory = new Memory()) => {
  const reg = new ToolRegistry();
  for (const name of Object.keys(answers)) reg.add({ name, description: name, input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, run: async () => { clock.t += 10_000; return answers[name]!(); } } as Tool);
  const hands = { self: async () => ({ tick: 5000, position: { x: 0, y: 0 } }), looks: { memory } } as unknown as Hands, tools = withBoard(reg, board, 'a1').tools;
  return { memory, call: (name: string, i: Record<string, unknown>) => tools.get(name)!.run(hands, i) };
};

test('through the tools: insert_into and feed_lab are noted with the way there; a failed call and a chest are not', async () => {
  const s = setup();
  let ok = true;
  const t = toolsOf(s.board, s.clock, { walk_to: () => ({ ok: true }), insert_into: () => (ok ? { ok: true, moved: 5 } : { ok: false, reason: 'x', moved: 0 }), feed_lab: () => ({ ok: true, moved: 7 }), place: () => ({ ok: true }) });
  const into = { name: 'gun-turret', x: 100, y: 50, item: 'firearm-magazine', also: [] };
  for (let i = 0; i < 3; i++) { await t.call('walk_to', { x: 1, y: 1 }); await t.call('insert_into', into); s.clock.t += CARRY_WRITE_MS; }
  assert.match((await s.jobs())[0]!.goal, /3 loads by hand in the last hour, 15 items, 60 s/);
  ok = false;
  for (let i = 0; i < 5; i++) { await t.call('insert_into', { ...into, x: 400 }); s.clock.t += CARRY_WRITE_MS; }
  ok = true;
  for (let i = 0; i < 9; i++) { await t.call('insert_into', { ...into, name: 'steel-chest', item: 'coal' }); s.clock.t += CARRY_WRITE_MS; }
  assert.equal((await s.jobs()).length, 1);
  for (let i = 0; i < 3; i++) { await t.call('walk_to', { x: 1, y: 1 }); await t.call('feed_lab', { name: 'lab', x: 10, y: 10, pack: 'logistic-science-pack' }); s.clock.t += CARRY_WRITE_MS; }
  assert.match((await s.jobs())[1]!.goal, /logistic-science-pack to lab .*21 items, 60 s/);
  s.end();
});

test('through the tools: one insert_into over two machines books each of them, not the whole at the first', async () => {
  const s = setup();
  const machines = [{ x: 100, y: 50, moved: 20 }, { x: 400, y: 50, moved: 12 }];
  const t = toolsOf(s.board, s.clock, { insert_into: () => ({ ok: true, moved: 32, requested: 40, machines }) });
  await t.call('insert_into', { name: 'stone-furnace', x: 100, y: 50, item: 'iron-ore', also: [{ x: 400, y: 50 }] });
  s.clock.t += CARRY_WRITE_MS;
  await s.board.carried('a1', []);
  const cells = JSON.parse(fs.readFileSync(path.join(s.dir, 'board.json'), 'utf8')).carry.cells as { x: number; rows: number[][] }[];
  assert.deepEqual(cells.map((c) => [c.x, c.rows.map((r) => r[2])]), [[100, [20]], [400, [12]]]);
  s.end();
});

test('through the tools: machines that build_plan or place just put down are new, so their first loads are none', async () => {
  const s = setup(), memory = new Memory();
  const t = toolsOf(s.board, s.clock, { build_plan: () => ({ ok: true }), insert_into: () => ({ ok: true, moved: 10 }) }, memory);
  const at = [100, 104, 108, 112], wall = Date.now();
  for (const [i, x] of at.entries()) memory.remember(i % 2 ? 'placed' : 'built', `${x}`, { name: 'gun-turret', position: { x, y: 50 } }, { tick: 1, wall });
  const fill = async () => { for (const x of at) { await t.call('insert_into', { name: 'gun-turret', x, y: 50, item: 'firearm-magazine', also: [] }); s.clock.t += CARRY_WRITE_MS; } };
  await fill();
  const cells = () => JSON.parse(fs.readFileSync(path.join(s.dir, 'board.json'), 'utf8')).carry.cells.length;
  assert.equal(cells(), 0);
  await fill();
  assert.equal(cells(), 1);
  s.end();
});

test('a coded trip is one load for each kind of machine and cell, its seconds shared', () => {
  const rows = [0, 2, 4, 90].map((x) => ({ name: 'gun-turret', x, y: 0, item: 'firearm-magazine', count: 10 }));
  assert.deepEqual(loadsOf([...rows, { ...rows[0]!, count: 0 }], 40, 7).map((l) => [l.x, l.count, l.seconds, l.spots!.length]), [[0, 30, 30, 3], [90, 10, 10, 1]]);
});

const charter = { name: 'two', version: 1, text: 'Wood.', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'wood-part', title: 'Wood part', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }] }] } as unknown as Charter;

test('a turret that refused rounds is not low for the team until it may have fired or a look shows it low', async () => {
  const s = setup();
  const t = toolsOf(s.board, s.clock, { insert_into: () => ({ ok: false, reason: 'nothing moved (full, or it does not take this item)', moved: 0 }) });
  const note = async () => (await s.board.turretLooks('a2', [])).find((x) => x.x === 100)!;
  await s.board.turretLooks('a2', [{ x: 100, y: 50, ammo: 0, tick: 1 }]);
  const team = new Team({ board: s.board, agent: 'a2', charter, memory: new Memory(), now: () => s.clock.t });
  team.enableIdleWork(true);
  assert.equal((await team.assign(new Map())).kind, 'turrets');
  await t.call('insert_into', { name: 'gun-turret', x: 100, y: 50, item: 'firearm-magazine', also: [] });
  assert.equal((await note()).refused, 'firearm-magazine');
  assert.notEqual((await team.assign(new Map())).kind, 'turrets');
  await s.board.turretLooks('a2', [{ x: 100, y: 50, ammo: 10, tick: 6000 }]);
  assert.equal((await note()).refused, 'firearm-magazine', 'a look that shows it full changes nothing');
  await s.board.turretLooks('a2', [{ x: 100, y: 50, ammo: 2, tick: 7000 }]);
  assert.equal((await note()).refused, undefined);
  await t.call('insert_into', { name: 'gun-turret', x: 100, y: 50, item: 'firearm-magazine', also: [] });
  await s.board.attackLook('a1', [{ x: 120, y: 50, name: 'gun-turret', type: 'turret_fire', tick: 8000 }], { x: 0, y: 0, alive: true, armed: true });
  assert.equal((await note()).refused, undefined, 'it may have fired');
  s.end();
});

test('a refusal mark is the team\'s: another agent\'s look reads it, and its own full turret does not clear it', async () => {
  const s = setup();
  await s.board.turretLooks('a1', [{ x: 100, y: 50, ammo: 0, tick: 1, refused: 'firearm-magazine' }]);
  const [seen] = await s.board.turretLooks('a2', [{ x: 100, y: 50, ammo: 10, tick: 2 }]);
  assert.equal(seen!.refused, 'firearm-magazine');
  s.end();
});

test('the turret job offers laser turrets first once they are researched, with the parts and the look at the power', async () => {
  const s = setup(), memory = new Memory();
  await s.board.turretLooks('a2', [{ x: 100, y: 50, ammo: 0, tick: 1 }]);
  const text = async () => { const team = new Team({ board: s.board, agent: 'a2', charter, memory, now: () => s.clock.t }); team.enableIdleWork(true); const t = await team.assign(new Map()); return t.kind === 'turrets' ? t.job.text : ''; };
  assert.doesNotMatch(await text(), /laser/i);
  memory.remember('technologies', 'me', { current: null, queue: [], researched: ['laser-turret'] }, { tick: 1, wall: 0 });
  assert.match(await text(), /Laser turrets are researched.*20 steel-plate, 20 electronic-circuit and 12 battery.*power has room/);
  assert.match(await text(), /load no magazines.*robot_remove.*military science/);
  assert.doesNotMatch(await text(), /Craft \d+ magazines|fill each|load with nobody carrying/);
  s.end();
});

/** A driver run in stay mode: a teammate holds the only unit, so this agent helps. */
const drive = async (loads: number, o: { order?: boolean } = {}) => {
  const s = setup(), memory = new Memory(), ctl = new AbortController(), prompts: string[] = [];
  const unit = await s.board.ensureTask('wood-part: Wood part', 'team');
  await s.board.claimTask(unit.id, 'juno');
  for (let i = 0; i < loads; i++) await s.carry({}, s.board, 'juno');
  if (loads < 3) s.clock.t += (3 - loads) * CARRY_WRITE_MS;
  await s.board.allTasks('juno');
  const team = new Team({ board: s.board, agent: 'pax', charter, memory, now: () => s.clock.t });
  const model = new ScriptedModel(Array.from({ length: 30 }, () => calls([['finish_task', { status: 'goes_on', reason: 'more parts needed' }]])));
  let tick = 100, sleeps = 0;
  await runCharter({
    agent: 'pax', charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, team, signal: ctl.signal,
    stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 0 }, ...(o.order ? { orders: async () => ['p9: NOW pax: build a wall'] } : {}),
    sleep: async () => { if (++sleeps >= 3) ctl.abort(); },
    runOne: async (goal, t) => { prompts.push(goal); if (prompts.length >= MAX_TURNS + 4) ctl.abort(); return runTask({ agent: 'pax', goal, system: 'S', model, tools: defaultTools(), hands: fakeHands().hands, budget: new Budget({ capUsdPerHour: 100 }), tracer: t, maxSteps: 3, timeoutMs: 5000 }); },
  });
  const jobs = await s.jobs();
  s.end();
  return { prompts, jobs };
};

test('driver: the job comes before the fuel round, gets its turns and is given up after them; no repeated load, no change of any prompt', async () => {
  const r = await drive(3);
  const mine = r.prompts.filter((p) => /^Project j\d+, yours/m.test(p));
  assert.equal(mine.length, MAX_TURNS);
  assert.match(mine[0]!, /You have no part of your own to take now[^]*Project j\d+, yours\. GOAL: .*3 loads by hand/);
  assert.match(mine[1]!, /LAST \(data\): "more parts needed"/);
  assert.ok(r.prompts.findIndex((p) => /refuel_round/.test(p)) > r.prompts.indexOf(mine.at(-1)!), 'filler comes after');
  assert.equal(r.jobs[0]!.state, 'given_up');
  assert.match(r.jobs[0]!.reason, /not done in 8 turns: more parts needed/);
  assert.deepEqual((await drive(2)).prompts, (await drive(0)).prompts);
});

test('driver: an agent with an open order is not told of the job, which stays open for a teammate', async () => {
  const r = await drive(3, { order: true });
  assert.ok(r.prompts.length > 0);
  assert.ok(r.prompts.every((p) => !/^Project j/m.test(p)));
  assert.equal(r.jobs[0]!.state, 'open');
});

test('an agent with a part of its own takes a job from 5 minutes after the posting on, and none while a teammate has one; a free agent at once', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) { await s.carry(); await s.carry({ item: 'coal', to: 'boiler' }); }
  await s.board.carried('a1', []);
  s.clock.t += CARRY_WRITE_MS;
  const [first, second] = await s.jobs();
  s.clock.t = first!.opened + CARRY_OPEN_MS - 1;
  assert.equal(await s.open().carryJob('a1', 'unit'), undefined);
  s.clock.t++;
  assert.equal((await s.open().carryJob('a1', 'unit'))!.id, first!.id, 'the time of the posting survives a restart');
  s.clock.t = second!.opened + CARRY_OPEN_MS;
  await s.board.heartbeat('a1');
  assert.equal(await s.board.carryJob('a2', 'unit'), undefined, 'a teammate has one');
  assert.equal((await s.board.carryJob('a1', 'unit'))!.id, first!.id, 'and keeps it');
  assert.equal((await s.board.carryJob('a3', true))!.id, second!.id);
  s.clock.t += SILENT_MS;
  assert.equal((await s.board.carryJob('a2', 'unit'))!.id, first!.id, 'a silent holder does not count');
  s.end();
});

test('a job claimed on Vulcanus is open again when its holder goes home, and a teammate there gets it; one held at home stays', async () => {
  const s = setup(), on = async (agent: string, surface: string, b = s.open()) => { b.surface = surface; await b.moved(agent); return b; };
  const a1 = await on('a1', 'vulcanus'), a2 = await on('a2', 'vulcanus');
  for (let i = 0; i < 3; i++) await s.carry({}, a1);
  const { id } = (await a1.carryJob('a1', true))!;
  assert.equal(await a2.carryJob('a2', true), undefined);
  await on('a1', HOME, a1);
  assert.equal((await a2.carryJob('a2', true))!.id, id);
  for (let i = 0; i < 3; i++) await s.carry({}, a1);
  const home = (await a1.carryJob('a1', true))!;
  assert.notEqual(home.id, id);
  await on('a1', HOME, a1); // a run that starts again at home says so too
  assert.equal((await s.jobs(a1)).find((t) => t.id === home.id)!.agent, 'a1');
  await on('a1', 'gleba', a1);
  await s.board.carryJob('a2', false); // any look at the projects at home
  assert.deepEqual((await s.jobs(a1)).filter((t) => t.id === home.id).map((t) => [t.state, t.agent]), [['open', undefined]]);
  s.end();
});

test('ten cells of one pair give one job, for the cell that costs most; given up, none of them gives one for a day; another surface has its own', async () => {
  const s = setup(), cells = Array.from({ length: 10 }, (_, i) => i);
  const round = async (b = s.board) => { s.clock.t += CARRY_WRITE_MS; await b.carried('a1', cells.flatMap((i) => [1, 2, 3].map(() => s.load({ x: 100 + 400 * i, seconds: i === 4 ? 50 : 30 })))); };
  await round();
  assert.deepEqual((await s.jobs()).map((t) => /gps=(\d+)/.exec(t.goal)![1]), ['1700']);
  const { id } = (await s.board.carryJob('a1', true))!;
  for (let i = 0; i < MAX_TURNS; i++) await s.board.carryTried('a1', id, { reason: 'no steel' });
  for (let i = 0; i < 150; i++) await round();
  assert.equal((await s.jobs()).length, 1);
  const there = s.open();
  there.surface = 'vulcanus';
  await round(there);
  assert.equal((await s.jobs()).length, 2);
  s.end();
});

test('the text of a job for gun turrets keeps each until its laser turret has power', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) { await s.carry(); await s.carry({ item: 'coal', to: 'boiler' }); }
  const guns = await s.told('a1'), boiler = await s.told('a2');
  assert.match(guns, /1\. laser turrets [^;]*;[^;]*keep each gun turret until the laser turret beside it has power; 2\. a belt/);
  assert.doesNotMatch(boiler, /laser/);
  s.end();
});

test('a load made 9:40 after the machine was placed is its first one also when it is written later', async () => {
  for (const between of [9 * MIN + 45_000, 10 * MIN + 2000]) { // a teammate writes first, the second time after the 10 minutes
    const s = setup(), t = s.clock.t, cells = () => (JSON.parse(fs.readFileSync(path.join(s.dir, 'board.json'), 'utf8')).carry.cells as { to: string }[]).filter((c) => c.to === 'gun-turret').length;
    const mate = s.open(), coal = { item: 'coal', to: 'boiler' };
    await s.board.carried('a1', [], [{ name: 'gun-turret', x: 100, y: 50, at: t }]);
    s.clock.t = t + 9 * MIN;
    await mate.carried('a2', [s.load(coal)]);
    s.clock.t = t + 9 * MIN + 40_000;
    await s.board.carried('a1', [s.load()]);
    s.clock.t = t + between;
    if (between > 10 * MIN) await mate.carried('a2', [s.load(coal)]);
    s.clock.t = t + (between > 10 * MIN ? between + CARRY_WRITE_MS : 10 * MIN + 45_000);
    await s.board.carried('a1', [s.load(coal)]);
    assert.equal(cells(), 0);
    s.clock.t += CARRY_WRITE_MS;
    await s.board.carried('a1', [s.load()]);
    assert.equal(cells(), 1, 'the second one counts');
    s.end();
  }
});

type Turn = { agent: string; what: 'job' | 'goal' | 'order' | 'other'; at: number };
/** Agents of one board in simulated time, each with a unit that stays open: the clock moves when all of them wait. A turn takes turnMs, with a sign of life every 45 s. */
const simulate = async (s: ReturnType<typeof setup>, names: string[], o: { turnMs: number; forMs: number; order?: boolean; dies?: boolean }): Promise<Turn[]> => {
  const from = s.clock.t, turns: Turn[] = [], ctl = new AbortController(), waiting = new Map<string, { at: number; go: () => void }>();
  const pass = (who: string, ms: number) => new Promise<void>((go) => {
    waiting.set(who, { at: s.clock.t + ms, go });
    if (waiting.size < names.length) return;
    const [next, w] = [...waiting].sort(([, a], [, b]) => a.at - b.at)[0]!;
    s.clock.t = w.at;
    if (s.clock.t - from >= o.forMs) { ctl.abort(); for (const x of waiting.values()) x.go(); return; }
    waiting.delete(next); w.go();
  });
  const units = { ...charter, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: names.map((n) => ({ id: `part-${n}`, title: `Part ${n}`, kind: 'milestone', children: [{ id: `wood-${n}`, title: `Wood ${n}`, kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] })) }] } as unknown as Charter;
  const tick = () => 5000 + Math.round((s.clock.t - from) * 0.06);
  await Promise.all(names.map(async (agent) => {
    const memory = new Memory(), board = s.open(), team = new Team({ board, agent, charter: units, memory, now: () => s.clock.t });
    let dead = false;
    await runCharter({
      agent, charter: units, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, team, signal: ctl.signal, limits: { maxAttempts: 1000 },
      stay: { chatWaiting: async () => false, helpEveryMs: 1e12, waitMs: 30_000 }, sleep: (ms) => pass(agent, Math.max(ms, 1000)),
      ...(o.order ? { orders: async () => ['p9: NOW pax: build a wall'] } : {}),
      ...(o.dies ? { death: { probe: async () => (dead ? { at: { x: 0, y: 0 }, tick: 1, cause: 'x' } : undefined), recover: async () => { dead = false; return { ok: true, reason: 'I died at 0, 0', respawnS: 5 }; } } as any } : {}),
      runOne: async (goal) => {
        const what = /^Project j\d+, yours/m.test(goal) ? 'job' : /Your task now is this order/.test(goal) ? 'order' : /Your goal (now|after that)/.test(goal) ? 'goal' : 'other';
        turns.push({ agent, what, at: s.clock.t - from });
        for (let left = o.turnMs; left > 0 && !ctl.signal.aborted; left -= 45_000) { await pass(agent, Math.min(left, 45_000)); await board.heartbeat(agent); }
        memory.remember('inventory', 'me', [{ name: 'wood', count: 1 }], { tick: tick(), wall: Date.now() });
        dead = !!o.dies && what === 'job';
        return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: what === 'order' ? 'blocked' : what === 'job' ? 'goes_on' : 'done', reason: 'more parts needed' }, messages: [] } as any;
      },
    });
  }));
  return turns;
};

test('driver: of four agents that all have a unit exactly one starts the job within 10 minutes; its goal turns go on and it keeps its unit', async () => {
  for (const turnMs of [3 * MIN, 4 * MIN]) {
    const s = setup(), names = ['ada', 'juno', 'kit', 'pax'];
    for (let i = 0; i < 3; i++) await s.carry();
    const turns = await simulate(s, names, { turnMs, forMs: 80 * MIN }), job = turns.filter((t) => t.what === 'job');
    assert.deepEqual([...new Set(job.map((t) => t.agent))].length, 1);
    assert.ok(job[0]!.at >= CARRY_OPEN_MS && job[0]!.at <= 10 * MIN, `started after ${job[0]!.at / MIN} min`);
    const mine = turns.filter((t) => t.agent === job[0]!.agent && t.at >= job[0]!.at).map((t) => t.what);
    assert.deepEqual(mine.slice(0, 8), ['job', 'goal', 'job', 'goal', 'job', 'goal', 'job', 'goal']);
    assert.equal(job.length, MAX_TURNS);
    assert.ok(turns.filter((t) => t.agent !== job[0]!.agent).every((t) => t.what === 'goal'));
    const tasks = await s.board.allTasks('lead'), units = tasks.filter((t) => t.goal.startsWith('part-'));
    assert.equal(units.length, 4);
    assert.deepEqual(units.map((t) => t.state), ['claimed', 'claimed', 'claimed', 'claimed']);
    const back = fs.readFileSync(path.join(s.dir, 'events.jsonl'), 'utf8').split('\n').filter((l) => /task_reopened/.test(l));
    assert.deepEqual(back, [], 'nothing was given back');
    assert.equal((await s.jobs())[0]!.state, 'given_up');
    console.log(`ℹ turns of ${turnMs / MIN} min: the job waited ${job[0]!.at / MIN} min`);
    s.end();
  }
});

test('driver: an agent whose only order rests takes the job; before that it does not', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.carry();
  s.clock.t += CARRY_OPEN_MS;
  const turns = await simulate(s, ['pax'], { turnMs: 2 * MIN, forMs: 60 * MIN, order: true });
  const orders = turns.filter((t) => t.what === 'order'), first = turns.find((t) => t.what === 'job')!;
  assert.ok(first, turns.map((t) => t.what).join());
  assert.equal(orders.filter((t) => t.at < first.at).length, 1, turns.map((t) => t.what).join()); // its task ends as blocked
  const rests = orders[0]!.at + 2 * MIN;
  assert.ok(first.at >= rests && first.at < rests + ORDER_REST_TICKS / 60 * 1000);
  s.end();
});

test('driver: a turn on the job that ends in a death counts: the second one gives it up', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.carry();
  const turns = await simulate(s, ['pax'], { turnMs: 2 * MIN, forMs: 60 * MIN, dies: true });
  assert.equal(turns.filter((t) => t.what === 'job').length, 2);
  const [job] = await s.jobs();
  assert.equal(job!.state, 'given_up');
  assert.match(job!.reason, /2 deaths at 0, 0: I died at 0, 0/);
  s.end();
});

test('the holder of the combat role lets go of its job', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.carry();
  await s.board.heartbeat('juno');
  const team = new Team({ board: s.board, agent: 'pax', charter, memory: new Memory(), now: () => s.clock.t });
  team.enableIdleWork(true);
  assert.ok(await team.carryJob('unit') === undefined && await team.carryJob(true));
  await s.board.setCombat('pax');
  await team.leaveUnits();
  assert.deepEqual((await s.jobs()).map((j) => [j.state, j.agent]), [['open', undefined]]);
  assert.equal(await team.carryJob(true), undefined);
  s.end();
});

const chatLine = (tick: number, text: string): ConsoleLine => ({ tick, kind: 'chat', from: 'hana', text, pings: [] });
const noModel = { id: 'none', complete: async () => { throw new Error('no model'); } };

test('driver with real ears: a stop during a long tool of the job is no try; the job stays claimed, has no turn while the stop holds, and goes on after "go on"', async () => {
  for (const unit of [true, false]) {
    const s = setup();
    for (let i = 0; i < 3; i++) await s.carry();
    s.clock.t += CARRY_OPEN_MS;
    const memory = new Memory(), lines: ConsoleLine[] = [], book = new Rulebook(), ctl = new AbortController(), from = s.clock.t, tick = () => 5000 + Math.round((s.clock.t - from) * 0.06);
    const team = new Team({ board: s.board, agent: 'pax', charter, memory, now: () => s.clock.t });
    const ears = new Ears({ heard: async (since) => lines.filter((l) => l.tick > since), say: async () => ({ ok: true }), book, me: 'pax', owners: ['hana'], agentNames: ['pax'], ask: { provider: noModel }, words: new OwnerWords({ board: s.board, me: 'pax', team: [] }), nowMs: () => s.clock.t, minGapMs: 0 });
    const triesOf = () => s.board.projects()[0]!.tries;
    const turns: { job: boolean; stopped: boolean }[] = [];
    let held = 0;
    if (!unit) { // nothing of its own: a teammate has the only part
      const mate = new Team({ board: s.open(), agent: 'ada', charter, memory: new Memory(), now: () => s.clock.t });
      await mate.assign(new Map(), new Map());
    }
    await runCharter({
      agent: 'pax', charter, memory, events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => tick() }, team, signal: ctl.signal, limits: { maxAttempts: 1000 },
      stay: { chatWaiting: () => ears.waiting(), stopped: () => ears.stopped(), helpEveryMs: 60_000, waitMs: 30_000 },
      sleep: async (ms) => { s.clock.t += Math.max(ms, 1000); await s.board.heartbeat('pax'); if (!unit) await s.open().heartbeat('ada'); if (s.clock.t - from > 120 * MIN) ctl.abort(); },
      runOne: async (goal) => {
        const stopped = ears.stopped(), job = /^Project j\d+, yours/m.test(goal);
        turns.push({ job, stopped });
        s.clock.t += 2 * MIN;
        if (turns.filter((t) => t.job).length === 1 && job) lines.push(chatLine(tick(), 'stop')); // in the middle of a long tool
        if (stopped) {
          const [t] = await s.jobs();
          assert.deepEqual([t!.state, t!.agent, triesOf()], ['held', 'pax', 0]);
          if (++held === 3) lines.push(chatLine(tick(), 'go on'));
        }
        s.clock.t += MIN;
        await ears.poll(); // the next step of the loop
        ears.handled(true);
        memory.remember('inventory', 'me', [{ name: 'wood', count: 1 }], { tick: tick(), wall: Date.now() });
        if (turns.filter((t) => t.job).length === 3) ctl.abort();
        return { kind: 'done', steps: 1, costUsd: 0, text: 'ok', claim: { status: 'blocked', reason: 'the owner said stop' }, messages: [] } as any;
      },
    });
    const seen = turns.map((t) => `${t.job ? 'job' : 'other'}${t.stopped ? ' (stopped)' : ''}`);
    assert.equal(seen[turns.findIndex((t) => t.job)], 'job', seen.join());
    assert.equal(held, 3, seen.join());
    assert.ok(!seen.includes('job (stopped)'), seen.join());
    assert.equal(seen.filter((x) => x === 'job').length, 3, seen.join());
    assert.equal(triesOf(), 1); // the second turn on it; the third was cut off with the run
    s.end();
  }
});

test('through swarm agent run: with a stop of the owner in the rulebook the first turn is not the job, without one it is', async () => {
  for (const stopped of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-run-')), boardDir = path.join(dir, 'board');
    try {
      let at = Date.now() - 3 * CARRY_OPEN_MS;
      const past = new Board(boardDir, { now: () => at });
      for (let i = 0; i < 3; i++) { at += CARRY_WRITE_MS; await past.carried('a2', [{ x: 100, y: 50, item: 'firearm-magazine', to: 'gun-turret', count: 10, seconds: 30, at }]); }
      fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }));
      if (stopped) new Rulebook(path.join(dir, 'rulebook.json')).add({ words: 'stop', speaker: 'hana', tick: 50, kind: 'instruction', rule: 'stop', scope: { kind: 'phase', value: '' } });
      const ctl = new AbortController(), scripted = new ScriptedModel([say('ok')]), seen: string[] = [];
      const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { seen.push(JSON.stringify(a[0].messages)); ctl.abort(); return scripted.call(...a); } } as never;
      let tick = 100;
      await executeRun({ agent: 'a1', charter: 'c', stay: true, team: true, owners: ['hana'], model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
        model, run: 'r1', agentDir: dir, reflexProvider: noModel as never, agentNames: ['a1', 'a2'], tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal,
        board: new Board(boardDir), connect: async () => ({ hands: { ...fakeHands().hands, name: 'a1' } as never, close: () => {}, memory: new Memory(), tick: async () => (tick += 10), heard: async () => [] }),
      });
      assert.equal(seen.length, 1);
      assert.equal(/Project j\d+, yours/.test(seen[0]!), !stopped);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});
