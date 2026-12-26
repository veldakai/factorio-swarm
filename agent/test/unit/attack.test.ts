// Who goes to an attack on the base: the board picks one agent, the others are told its name and are called only when it needs them.
import '../../../rig/test/unit/skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, ATTACK_TILES, ANSWER_MS, ANSWERED_MS, ATTACK_TTL_MS, LARGE_FOES, FIT_BACK_MS, FIT_MAGAZINES, SECOND_MS, LOST_MS, BREAK_BUILDINGS, FAR_TILES, REACH_TILES, WALK_TILES_PER_S, POSITION_FRESH_MS, buildings, RUN_TILES, POLE_TILES, SEEN_MS, GOES_ON_MS, FORWARD_TILES, CALL_TILES, OVER_MS, ONE_TILES, LONE_TILES, ALONE_AMMO, RAID_AMMO, HELD_ENDS_MS, RECALL_MS, STILL_HIT_MS, UNSEEN_MS } from '../../src/board.ts';
import { fightTool } from '../../src/fight-tool.ts';
import { attackText, attackWatch } from '../../src/fight-tool.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, say, reply } from '../../src/model.ts';
import { fakeHands, sleep } from './helpers.ts';

const HIT = 'entity_under_attack' as const;
/** A verdict without the attack's id. */
const bare = ({ id: _, ...v }: Awaited<ReturnType<Board['answerAttack']>>) => v;
const at = (x: number, y = 0, alive = true) => ({ x, y, alive });
/** Armed, in a fight, enemies on screen. */
const fights = (x: number) => ({ ...at(x), armed: true, fighting: true, foes: true });

async function withBoard(f: (b: Board, clock: { t: number }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-'));
  const clock = { t: 1_000_000 };
  try { await f(new Board(dir, { now: () => clock.t }), clock); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the nearest living agent with a fresh position answers; a tie goes by name; the same place within 40 tiles calls nobody else', () => withBoard(async (b, clock) => {
  await b.standing('mira', at(100));
  await b.standing('juno', at(-100));
  await b.standing('kit', at(10, 0, false)); // dead, though nearest
  assert.deepEqual(bare(await b.answerAttack('mira', { x: 0, y: 0 }, HIT, at(100))), { by: 'juno', call: false, others: true });
  assert.deepEqual(bare(await b.answerAttack('juno', { x: 0, y: 0 }, HIT, at(-100))), { by: 'juno', call: true, others: true });
  // 40 tiles on: the same place, although mira is nearer to it now; 41: a new one
  assert.equal((await b.answerAttack('mira', { x: 40, y: 0 }, HIT, at(100))).by, 'juno');
  assert.equal((await b.answerAttack('mira', { x: 41, y: 0 }, HIT, at(100))).by, 'mira');
  clock.t += ATTACK_TTL_MS; // forgotten: picked anew
  await b.standing('juno', at(-100));
  assert.equal((await b.answerAttack('mira', { x: 0, y: 0 }, HIT, at(5))).by, 'mira');
}));

test('a position older than the limit does not count; at the limit it does', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(1));
  clock.t += POSITION_FRESH_MS;
  assert.equal((await b.answerAttack('mira', { x: 0, y: 0 }, HIT, at(100))).by, 'juno');
  clock.t += 1;
  assert.deepEqual(bare(await b.answerAttack('mira', { x: 300, y: 0 }, HIT, at(100))), { by: 'mira', call: true, others: false });
}));

test('nobody there after 20 s of damage: the others are called; fighting there armed, or seeing it quiet, is an answer', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  const ask = (x = 0) => b.answerAttack('mira', { x, y: 0 }, HIT, at(x + 200));
  await ask();
  clock.t += ANSWER_MS - 1;
  assert.equal((await ask()).call, false);
  clock.t += 1;
  assert.deepEqual(bare(await ask()), { by: 'juno', call: true, others: true, all: 'no answer' });
  for (const answer of [() => b.standing('juno', fights(1040)), () => b.standing('juno', { ...at(1015), foes: false })]) {
    await b.standing('juno', at(1100));
    await ask(1000);
    clock.t += STILL_HIT_MS;
    await answer();
    clock.t += ANSWER_MS;
    assert.notEqual((await ask(1000)).all, 'no answer'); // the second, as the damage goes on, or nobody
    clock.t += ATTACK_TTL_MS;
  }
}));

test('turrets firing call nobody else, however long; the 20 s count from the first damage', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  const ask = (kind: Alert['type']) => b.answerAttack('mira', { x: 0, y: 0 }, kind, at(200));
  await ask('turret_fire');
  clock.t += 60_000;
  await b.standing('juno', at(100));
  assert.equal((await ask('turret_fire')).call, false);
  assert.equal((await ask(HIT)).call, false);
  clock.t += ANSWER_MS;
  assert.equal((await ask(HIT)).call, true);
}));

test('the others are called when the one answering dies or asks for help; a destroyed wall calls nobody else', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  const ask = (x: number, kind: Alert['type'] = HIT) => b.answerAttack('mira', { x, y: 0 }, kind, at(x + 2000));
  await ask(0);
  await b.standing('juno', at(20, 0, false));
  assert.equal((await ask(0)).all, 'died');
  await b.standing('juno', at(900));
  clock.t += FIT_BACK_MS;
  await b.standing('juno', at(900));
  await ask(1000);
  await b.message('kit', 'all', 'help with the belt');
  assert.equal((await ask(1000)).call, false, 'another asking for help is not the one answering');
  await b.message('juno', 'all', 'need HELP here');
  assert.equal((await ask(1000)).all, 'asked for help');
  clock.t += 1; // the help message above is older than this record
  await ask(2000);
  assert.equal((await ask(2000, 'entity_destroyed')).call, false);
}));

const combat = (o: Partial<Combat>): Combat => ({ tick: 10_000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'submachine-gun', ammo: 'firearm-magazine', magazines: 5, loadedSlot: 1, selectedSlot: 1, spare: 20, armour: null, enemies: [], turrets: [], alerts: [], ...o });
const alert = (tick: number, type: Alert['type'] = HIT): Alert => ({ type, name: 'gun-turret', x: 76, y: -12, tick });

test('two watches on one board: one is called and woken, the other reads who answers and works on; a destroyed turret then calls nobody else', () => withBoard(async (b) => {
  let clock = 0, list = [alert(10_000)];
  const memories = { mira: new Memory(), juno: new Memory() };
  const watch = (agent: 'mira' | 'juno', x: number) => attackWatch(async () => combat({ position: { x, y: 0 }, alerts: list }), memories[agent], () => (clock += 5000), { board: b, agent });
  await b.standing('juno', at(90));
  const mira = watch('mira', 200), juno = watch('juno', 90);
  assert.equal(await mira.wake(), false);
  assert.equal(await mira.pending(), false);
  assert.equal(await mira.line(), 'Attack at 76, -12: juno answers it. Keep on with your work; you are called if it needs you, and no chat line is wanted.');
  assert.equal(await mira.line(), undefined);
  assert.equal(await juno.wake(), true);
  assert.equal(await juno.line(), 'ATTACK at 76, -12: gun-turret hit 0 s ago. You are the nearest and answer it for the team: go and fight (fight tool). If you need the others, send board_message with the word help. When it is over, do one round there (rebuild what fell, repair, magazines into the turrets), then go back to your order.');
  list = [alert(10_000, 'entity_destroyed')];
  assert.equal(await mira.wake(), false);
  assert.equal(await mira.line(), undefined);
  assert.equal(await juno.line(), undefined, 'told already');
}));

test('alone on the board the line is the one of a player alone', () => withBoard(async (b) => {
  const w = attackWatch(async () => combat({ alerts: [alert(10_000)] }), new Memory(), () => 0, { board: b, agent: 'mira' });
  assert.equal(await w.wake(), true);
  assert.equal(await w.line(), 'ATTACK at 76, -12: gun-turret hit 0 s ago. Go and fight (fight tool), or say who does. When it is over, do one round there (rebuild what fell, repair, magazines into the turrets), then go back to your order.');
}));

test('a board that fails leaves the agent called, as one alone', async () => {
  const board = { answering: async () => {}, attackLook: async () => { throw new Error('lock'); } } as unknown as Board;
  const w = attackWatch(async () => combat({ alerts: [alert(10_000)] }), new Memory(), () => 0, { board, agent: 'mira' });
  assert.match((await w.line())!, /or say who does/);
});

test('a run with a board writes its position and answers through the board', () => withBoard(async (b) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-run-'));
  try {
    await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 }, {
      model: new ScriptedModel([say('all done')]), run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), board: b,
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), combat: async () => combat({ position: { x: 7, y: 8 }, alerts: [alert(10_000)] }) }),
    });
    await sleep(50); // the position write is not awaited
    const s = JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'));
    assert.deepEqual([s.where.a1.x, s.where.a1.y, s.where.a1.alive], [7, 8, true]);
    assert.equal(s.attacks[0].by, 'a1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('an idle, unarmed or merely walking agent does not answer; an unarmed one is not picked', () => withBoard(async (b, clock) => {
  await b.standing('kit', { ...at(5), armed: false });
  await b.standing('juno', at(100));
  const ask = () => b.answerAttack('mira', { x: 0, y: 0 }, HIT, { ...at(FAR_TILES), armed: true });
  assert.equal((await ask()).by, 'juno');
  for (const s of [at(10), { ...at(10), armed: true, foes: true }, { ...fights(10), armed: false }, { ...at(30), foes: false }, fights(60)]) await b.standing('juno', s);
  clock.t += ANSWER_MS;
  assert.equal((await ask()).all, 'second');
}));

/** One run of agent a1 on the board, through the real loop. */
async function runA1(b: Board, model: ScriptedModel, read: () => Promise<Combat>, over: Parameters<typeof fakeHands>[0] = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-run-'));
  try {
    await executeRun({ agent: 'a1', goal: 'g', model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 5 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), board: b,
      connect: async () => ({ hands: fakeHands(over).hands, close: () => {}, memory: new Memory(), combat: read }),
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const use = (name: string, input: Record<string, unknown> = {}) => reply([{ type: 'tool_use', id: 't1', name, input }], { stopReason: 'tool_use' });
const said = (m: ScriptedModel) => JSON.stringify(m.requests.at(-1)!.messages);

test('the answerer is never heard of again and the damage goes on: the other is still called', () => withBoard(async (b, clock) => {
  let tick = 10_000, reads = 0, line: string | undefined;
  await b.standing('juno', { ...at(80), armed: true });
  const w = attackWatch(async () => combat({ tick, position: { x: 250, y: 0 }, alerts: [alert(tick)] }), new Memory(), () => (reads += 5000), { board: b, agent: 'mira' }); // the game moves the tick with every hit
  assert.match((await w.line())!, /juno answers it/);
  const from = clock.t;
  while (!line && clock.t - from <= ANSWER_MS + 20_000) { clock.t += 5000; tick += 300; line = await w.line(); }
  assert.match(line ?? '', /^ATTACK at 76, -12: gun-turret hit 0 s ago\. juno was to answer and has not got there: go and fight/);
  assert.ok(clock.t - from >= ANSWER_MS, `after ${clock.t - from} ms`);
}));

test('a call for help after the answerer was fighting still calls, once; after 3 minutes nothing is left', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(90));
  const ask = () => b.answerAttack('mira', { x: 0, y: 0, name: 'wall', tick: 5 }, HIT, at(300));
  await ask();
  await b.standing('juno', fights(20));
  clock.t += ANSWER_MS;
  assert.deepEqual(await b.attackCalls('mira', at(300)), []);
  await b.message('juno', 'all', 'need help');
  let t = 10_000;
  const w = attackWatch(async () => combat({ tick: t += 600, position: { x: 300, y: 0 } }), new Memory(), () => (clock.t += 3000), { board: b, agent: 'mira' });
  assert.equal(await w.wake(), true);
  assert.equal(await w.wake(), false);
  assert.match((await w.line())!, /juno asked for help/);
  t += 3600;
  assert.equal(await w.line(), 'The attack at 0, 0 is over: turn back to your work. No chat line is wanted. You were at 300, 0.');
  assert.equal(await w.line(), undefined);
  clock.t += ATTACK_TTL_MS;
  assert.deepEqual(await b.attackCalls('mira', at(300)), []);
}));

test('the end counts from the last hit, not from the last look at its alert; a new hit is a new call', () => withBoard(async (b, clock) => {
  const look = async (ageMs: number, tick: number, type: 'entity_under_attack' | 'entity_destroyed' = HIT) => b.attackLook('juno', [{ x: 0, y: 0, name: 'gun-turret', type, tick, ageMs }], { ...at(180), armed: true });
  assert.equal((await look(0, 1000)).verdicts[0]!.call, true);
  clock.t += STILL_HIT_MS - 1;
  assert.equal((await look(STILL_HIT_MS - 1, 1000)).verdicts[0]!.call, true, 'biters may still be there');
  clock.t += 1;
  const over = await look(STILL_HIT_MS, 1000); // the game lists the alert for 5 s more
  assert.deepEqual([over.verdicts[0]!.call, over.calls[0]!.verdict.over, over.calls[0]!.verdict.lost], [false, true, undefined]);
  clock.t += 1000;
  assert.equal((await look(0, 1360)).verdicts[0]!.call, true);
  // something fell: silence says nothing of the enemies, who was called goes on; the end is said after UNSEEN_MS
  clock.t += 1000;
  await look(0, 1420, 'entity_destroyed');
  clock.t += UNSEEN_MS - 1;
  assert.deepEqual((await b.attackLook('juno', [], { ...at(180), armed: true })).calls, []);
  clock.t += 1;
  assert.deepEqual((await b.attackLook('juno', [], { ...at(180), armed: true })).calls.map((c) => [c.verdict.over, c.verdict.lost]), [[true, true]]);
}));

test('the watch: over 5 s after the last hit, though its alert was read 4.5 s after it', () => withBoard(async (b, clock) => {
  let tick = 10_000, reads = 0;
  const w = attackWatch(async () => combat({ tick, position: { x: 250, y: 0 }, alerts: [alert(10_000)] }), new Memory(), () => (reads += 5000), { board: b, agent: 'mira' });
  assert.match((await w.line())!, /^ATTACK/);
  clock.t += 4500; tick += 270;
  assert.equal(await w.line(), undefined);
  clock.t += 500; tick += 30;
  assert.match((await w.line())!, /^The attack at 76, -12 is over: turn back/);
}));

test('the first is sent back by a crowd it sees 56 tiles off: the second, 200 tiles off, is called at once, and the crowd at the place does not block its way', () => withBoard(async (b, clock) => {
  const fell = (n: string, me: object, tick = 1000) => b.attackLook(n, [{ x: 180, y: 0, name: 'gun-turret', type: 'entity_destroyed', tick, ageMs: 0 }], { ...at(0), armed: true, ...me });
  await b.standing('kit', { ...at(-20), armed: true });
  assert.equal((await fell('juno', {})).verdicts[0]!.call, true);
  clock.t += OVER_MS - 1;
  await b.standing('juno', { ...at(124), armed: true, fighting: true, foes: true, enemies: 17, foesAt: [{ x: 172, y: 1 }] });
  clock.t += 2000; // the enemies it saw there keep the attack alive
  await b.sentBack('juno', { x: 180, y: 0 });
  const kit = (await b.attackLook('kit', [], { ...at(-20), armed: true })).calls;
  assert.deepEqual(kit.map((c) => [c.verdict.by, c.verdict.call]), [['kit', true]]);
  assert.deepEqual((await b.attackLook('juno', [], { ...at(124), armed: true })).calls, []);
  clock.t += ANSWER_MS - 1; // time for the second to come near
  assert.equal((await b.attackLook('kit', [], { ...at(120), armed: true })).calls.some((c) => c.verdict.over), false);
  // elsewhere on the way such a crowd does block it
  await b.standing('mira', { ...at(400, 0), armed: true, enemies: 17, foesAt: [{ x: 500, y: 0 }] });
  assert.notEqual((await b.answerAttack('kit', { x: 700, y: 0, name: 'boiler', tick: 2000 }, 'entity_destroyed', { ...at(300), armed: true })).by, 'kit');
}));

test('a fight that is sent back does not hear the call of before again', () => withBoard(async (b) => {
  const memory = new Memory(), list: Alert[] = [{ type: 'entity_destroyed', name: 'gun-turret', x: 180, y: 0, tick: 10_000 } as Alert];
  const w = attackWatch(async () => combat({ position: { x: 124, y: 0 }, alerts: list }), memory, () => 0, { board: b, agent: 'juno' }); // the clock stands: what was read stays read
  assert.match((await w.line())!, /You are the nearest|Go and fight/);
  list.push({ type: 'entity_destroyed', name: 'electric-mining-drill', x: 176, y: 0, tick: 10_001 } as Alert);
  const biters = { name: 'medium-biter', kind: 'unit', count: 17, near: 17, nearest: { x: 134, y: 0 }, distance: 10 };
  const seen = combat({ position: { x: 124, y: 0 }, enemies: [biters] });
  const none = async () => ({ ok: true });
  const hands = { name: 'juno', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(seen) }) }, looks: { memory, changed: () => {} }, self: async () => ({ tick: 10_002 }), key: none, tap: none, releaseAll: none, closeMap: none, closeGui: none, wheel: none, moveMouse: none, walkTo: none, view: async () => ({ position: seen.position, zoom: 1, density: 1, render_mode: 'game' }), toScreen: (p: object) => p };
  const r = await fightTool().run(hands as never, { x: 180, y: 0, max_seconds: 10 }) as { ok: boolean; fell_back?: object };
  assert.deepEqual([r.ok, !!r.fell_back], [false, true]);
  assert.doesNotMatch((await w.line()) ?? '', /^ATTACK/);
}));

test('the round after an attack nobody called is left for: one that was sent back, else the nearest, also with few magazines; told once', () => withBoard(async (b, clock) => {
  const few = { armed: true, health: 1, magazines: 10 };
  const look = async (n: string, x: number) => (await b.attackLook(n, [], { ...at(x), ...few })).calls.map((c) => c.verdict);
  await b.standing('kit', { ...at(-20), ...few });
  const v = (await b.attackLook('juno', [{ x: 180, y: 0, name: 'gun-turret', type: 'entity_destroyed', tick: 1000, ageMs: 0 }], { ...at(0), ...few })).verdicts[0]!;
  assert.deepEqual([v.call, v.nobody], [false, 'far'], 'nobody is fit');
  clock.t += OVER_MS - 1;
  assert.deepEqual([await look('kit', -20), await look('juno', 0)], [[], []]);
  clock.t += 1;
  assert.deepEqual(await look('kit', -20), []);
  const w = attackWatch(async () => combat({ position: { x: 0, y: 0 } }), new Memory(), Date.now, { board: b, agent: 'juno' });
  assert.match((await w.line())!, /^The attack at 180, 0 is over: do one round there/);
  assert.equal(await w.line(), undefined);
}));

test('the round goes to one that was sent back before a nearer one, and not to one that died there', () => withBoard(async (b, clock) => {
  const few = { armed: true, health: 1, magazines: 10 };
  const look = async (n: string, x: number) => (await b.attackLook(n, [], { ...at(x), ...few })).calls.map((c) => c.verdict);
  await b.standing('kit', { ...at(1000), armed: true });
  await b.attackLook('kit', [{ x: 1180, y: 0, name: 'gun-turret', type: 'entity_destroyed', tick: 2000, ageMs: 0 }], { ...at(1000), armed: true });
  await b.sentBack('kit', { x: 1180, y: 0 });
  await b.standing('juno', { ...at(1170), ...few });
  clock.t += ANSWER_MS + OVER_MS;
  assert.deepEqual([(await look('juno', 1170)).length, (await look('kit', 1000)).map((x) => x.round)], [0, [true]]);
  // live: the first died there and stood at home again, the second had been sent back: nobody was told
  const fell = [{ x: 0, y: 500, name: 'gun-turret', type: 'entity_destroyed' as const, tick: 9000, ageMs: 0 }], by = (x: number, y: number) => ({ x, y, alive: true, armed: true });
  assert.equal((await b.attackLook('mira', fell, by(0, 400))).verdicts[0]!.call, true);
  await b.standing('mira', { ...by(0, 480), foes: true, enemies: 25 });
  await b.standing('mira', { ...by(0, 480), alive: false });
  clock.t += 12_000;
  await b.standing('mira', { ...by(0, 350), ...few });
  await b.sentBack('kit', { x: 0, y: 500 });
  clock.t += ANSWER_MS + OVER_MS;
  await b.standing('kit', { ...by(0, 320), ...few });
  const told = async (n: string, me: Parameters<Board['attackLook']>[2]) => (await b.attackLook(n, [], me)).calls.filter((c) => c.alert.y === 500).map((c) => [c.verdict.over, c.verdict.lost, c.verdict.round]);
  assert.deepEqual([await told('mira', { ...by(0, 350), ...few }), await told('kit', { ...by(0, 320), ...few })], [[[true, undefined, undefined]], [[true, true, true]]]);
}));

/** kit is called to a fallen turret at 180, 0 and killed there by 30. The others have too few magazines to be called: juno is unarmed, mira is nearer than ned. */
const killed = (f: (w: { clock: { t: number }; b: Board; look: (n: string, x: number, more?: object, alerts?: Parameters<Board['attackLook']>[1]) => Promise<string[]> }) => Promise<void>, seconds = 0) => withBoard(async (b, clock) => {
  const few = { armed: true, health: 1, magazines: 10 };
  const look = async (n: string, x: number, more: object = {}, alerts: Parameters<Board['attackLook']>[1] = []) => (await b.attackLook(n, alerts, { ...at(x), ...few, ...more })).calls
    .filter((c) => c.alert.x === 180).map(({ verdict: v }) => (v.round ? 'round' : v.over ? `over${v.lost ? ', do the round' : ''}` : 'called'));
  const fell = (tick: number) => [{ x: 180, y: 0, name: 'gun-turret', type: 'entity_destroyed' as const, tick, ageMs: 0 }];
  assert.equal((await b.attackLook('kit', fell(1000), { ...at(100), armed: true })).verdicts[0]!.call, true);
  for (let s = 0; s < seconds; s += 5) { clock.t += 5000; await b.attackLook('kit', fell(1300 + s * 60), { ...fights(170), enemies: 30 }); }
  await b.standing('kit', { ...fights(170), enemies: 30 });
  await b.standing('kit', { ...at(170, 0, false), armed: false });
  await f({ b, clock, look });
});

test('a crowd killed the answerer: nobody is told of the round for UNSEEN_MS, then the nearest with a gun that is not in another fight', async () => {
  for (const seconds of [0, 170]) await killed(async ({ clock, look }) => {
    const all = async () => [await look('juno', 150, { armed: false }), await look('mira', 280, { fighting: true, foes: true }), await look('ned', 340)];
    await all();
    clock.t += 12_000;
    assert.deepEqual(await all(), [[], [], []], '12 s after the death');
    clock.t += UNSEEN_MS - 12_000 - 1;
    assert.deepEqual(await all(), [[], [], []], 'a moment too early');
    clock.t += 1;
    assert.deepEqual(await all(), [[], [], ['round']], `the attack had gone on for ${seconds} s`);
  }, seconds);
});

test('after a death a quiet look at the place is enough for the round', () => killed(async ({ b, clock, look }) => {
  await look('ned', 340);
  clock.t += 12_000;
  assert.deepEqual(await look('ned', 340), []);
  assert.equal(await b.placeSeen('ned', { x: 180, y: 0 }, { enemies: 0, worth: 0, loaded: [], weak: [] }), 'quiet');
  assert.deepEqual(await look('ned', 340), ['round']);
}));

const other = (tick: number, type: 'entity_destroyed' | typeof HIT = HIT) => [{ x: 480, y: 0, name: 'gun-turret', type, tick, ageMs: 0 }];
test('a dead agent that says so again does not die again: the round is told UNSEEN_MS after the death', () => killed(async ({ b, clock, look }) => {
  await look('ned', 340);
  for (let s = 5; s < UNSEEN_MS / 1000; s += 5) {
    clock.t += 5000;
    await b.standing('kit', { ...at(170, 0, false), armed: false });
    assert.deepEqual(await look('ned', 340), [], `${s} s after the death`);
  }
  clock.t += 5000;
  await b.standing('kit', { ...at(170, 0, false), armed: false });
  assert.deepEqual(await look('ned', 340), ['round']);
}));

test('one that was sent back from another live attack is free for the round', () => killed(async ({ b, clock, look }) => {
  for (let s = 0; s < UNSEEN_MS / 1000; s += 5) { await look('mira', 360, { magazines: 200 }, other(5000 + s * 60, 'entity_destroyed')); clock.t += 5000; }
  assert.deepEqual(await look('mira', 360, {}, other(9000)), []); // it answers the other attack
  await b.sentBack('mira', { x: 480, y: 0 });
  assert.deepEqual(await look('mira', 360, {}, other(9060)), ['over, do the round']); // it had been called there too when kit died
}));

test('one back from death without a gun hears of the end first: the round is still there for the next that is free', () => killed(async ({ clock, look }) => {
  const fighting = { fighting: true, foes: true };
  await look('ned', 340, fighting);
  clock.t += UNSEEN_MS;
  assert.deepEqual([await look('ned', 340, fighting), await look('kit', -200, { armed: false })], [[], ['over']]);
  clock.t += ANSWERED_MS;
  assert.deepEqual(await look('ned', 340), ['round']);
}));

test('one called to the place that answers another live attack does not keep the round from one that is free', () => killed(async ({ clock, look }) => {
  await look('mira', 360, { magazines: 200 }, other(5000, 'entity_destroyed'));
  for (let s = 5; s <= UNSEEN_MS / 1000; s += 5) { clock.t += 5000; await look('mira', 360, {}, other(5000 + s * 60)); }
  assert.deepEqual([await look('ned', 340), await look('ned', 340)], [['round'], ['round']]);
  assert.deepEqual(await look('mira', 360), ['over']);
}));

test('the round goes past one that answers another live attack, and to it when that is over; one back from death without a gun is not told to do it', () => killed(async ({ clock, look }) => {
  await look('mira', 360, { magazines: 200 }, other(5000, 'entity_destroyed'));
  for (let s = 5; s <= UNSEEN_MS / 1000; s += 5) { clock.t += 5000; await look('mira', 360, {}, other(5000 + s * 60)); }
  assert.deepEqual([await look('mira', 360), await look('kit', -200, { armed: false })], [[], ['over']]);
  clock.t += OVER_MS - 1;
  assert.deepEqual(await look('mira', 360), []);
  clock.t += 1;
  assert.deepEqual(await look('mira', 360), ['over, do the round']); // it had been called there too when kit died
}));

test('enemies an agent sees at the place from farther than ATTACK_TILES keep the attack on; those it sees elsewhere do not', async () => {
  for (const [x, over] of [[172, false], [180 - ATTACK_TILES, false], [180 - ATTACK_TILES - 1, true]] as const) await withBoard(async (b, clock) => {
    const hit = (ageMs: number, me: object) => b.answerAttack('kit', { x: 180, y: 0, name: 'gun-turret', tick: 1000, ageMs }, HIT, { ...at(-20), armed: true, ...me });
    await hit(0, {});
    clock.t += OVER_MS - 1;
    await b.standing('juno', { ...at(124), armed: true, foes: true, enemies: 17, foesAt: [{ x, y: 0 }] });
    clock.t += 2000;
    assert.equal((await hit(OVER_MS + 1999, {})).nobody === 'over', over, `seen at ${x}`);
  });
});

test('the fight sent the first back and nothing has fallen: the second does not hear that it is over before it can have come near', () => withBoard(async (b, clock) => {
  const kit = async (x: number) => (await b.attackLook('kit', [], { ...at(x), armed: true })).calls.map((c) => (c.verdict.over ? 'over' : c.verdict.call));
  await kit(-20);
  assert.equal((await b.attackLook('juno', [{ x: 180, y: 0, name: 'gun-turret', type: HIT, tick: 1000, ageMs: 0 }], { ...at(0), armed: true })).verdicts[0]!.call, true);
  await b.sentBack('juno', { x: 180, y: 0 });
  assert.deepEqual(await kit(-20), [true]);
  clock.t += ANSWER_MS + STILL_HIT_MS - 1;
  assert.deepEqual((await kit(100)).filter((c) => c === 'over'), []);
  clock.t += 1;
  assert.deepEqual(await kit(100), ['over']);
}));

test('sent back from a crowd: not called there again for ten minutes of damage, another free agent is, and new turrets let it back', () => withBoard(async (b, clock) => {
  const called: Record<string, Set<string>> = { juno: new Set(), kit: new Set() };
  const spots = { juno: at(10), kit: at(100) };
  let tick = 0;
  const look = async (n: 'juno' | 'kit') => {
    const { verdicts, calls } = await b.attackLook(n, [{ x: 0, y: 0, name: 'wall', tick: tick, type: HIT }], { ...spots[n], armed: true });
    let told = false;
    for (const v of [...verdicts, ...calls.map((c) => c.verdict)]) if (v.call) { called[n]!.add(v.id!); told = true; }
    return told;
  };
  const minutes = async (m: number) => {
    for (let i = 0; i < m * 20; i++) {
      clock.t += 3000; tick += 180;
      await b.standing('juno', { ...spots.juno, armed: true });
      await b.standing('kit', { ...spots.kit, armed: true });
      // juno fights each time it is told, and is sent back each time
      if (await look('juno')) {
        await b.standing('juno', { ...spots.juno, armed: true, fighting: true, foes: true });
        await b.sentBack('juno', { x: 0, y: 0 });
      }
      await look('kit');
    }
  };
  await minutes(10);
  assert.ok(called.juno!.size >= 1 && called.juno!.size <= 3, `juno called ${called.juno!.size} times`);
  assert.ok(called.kit!.size >= 1, 'the free agent is called');
  const before = called.juno!.size;
  await b.turretLooks('kit', [{ x: 5, y: 0, ammo: 10, tick }]);
  await minutes(1);
  assert.equal(called.juno!.size, before + 1);
}));

test('sent back from a crowd: at most 3 ATTACK lines each in ten minutes of alerts, alone or two, however often it looks', async () => {
  const got: Record<string, number> = {};
  for (const agents of [['juno'], ['juno', 'kit']]) {
    for (const every of [3, 9, 15]) {
      await withBoard(async (b, clock) => {
        let tick = 10_000;
        const all = agents.map((name, i) => {
          const position = { x: 10 + 90 * i, y: 0 };
          const read = async () => combat({ tick, position, alerts: [{ type: HIT, name: 'wall', x: 0, y: 0, tick }] });
          return { name, position, lines: 0, watch: attackWatch(read, new Memory(), () => clock.t, { board: b, agent: name }) };
        });
        for (let s = 0; s < 600; s += every) {
          clock.t += every * 1000; tick += every * 60;
          for (const a of all) await b.standing(a.name, { ...a.position, alive: true, armed: true });
          for (const a of all) {
            if (!(await a.watch.line())?.startsWith('ATTACK')) continue;
            a.lines++;
            await b.standing(a.name, { ...a.position, alive: true, armed: true, fighting: true, foes: true });
            await b.sentBack(a.name, { x: 0, y: 0 });
          }
        }
        for (const a of all) got[`${agents.length} agents, every ${every}s, ${a.name}`] = a.lines;
      });
    }
  }
  assert.ok(Object.values(got).every((n) => n >= 1 && n <= 3), JSON.stringify(got));
});

test('nobody armed: four agents hear ten minutes of damage and none is called; one alone still is', async () => {
  for (const names of [['juno', 'kit', 'mira', 'ned'], ['juno']]) await withBoard(async (b, clock) => {
    let tick = 10_000, calls = 0;
    const lines: string[] = [];
    const all = names.map((name, i) => {
      const position = { x: 10 + 40 * i, y: 0 };
      const read = async () => combat({ tick, position, gun: null, ammo: null, magazines: 0, loadedSlot: null, spare: 0, alerts: [{ type: HIT, name: 'wall', x: 0, y: 0, tick }] });
      return { name, position, watch: attackWatch(read, new Memory(), () => clock.t, { board: b, agent: name }) };
    });
    for (let s = 0; s < 600; s += 5) {
      clock.t += 5000; tick += 300;
      for (const a of all) await b.standing(a.name, { ...a.position, alive: true, armed: false });
      for (const a of all) {
        if (await a.watch.wake()) calls++;
        const line = await a.watch.line();
        if (line) lines.push(line);
      }
    }
    const one = await b.answerAttack('juno', { x: 0, y: 0, tick }, HIT, { ...at(10), armed: false });
    if (names.length > 1) {
      assert.deepEqual([calls, lines.filter((l) => l.startsWith('ATTACK')).length], [0, 0]);
      assert.match(lines[0]!, /^Attack at 0, 0: nobody goes/);
      assert.deepEqual(one, { by: '', call: false, others: true, nobody: 'far' });
    } else {
      assert.ok(calls > 0 && lines.length > 0 && lines.every((l) => l.startsWith('ATTACK')), JSON.stringify(lines));
      assert.deepEqual(one, { by: 'juno', call: true, others: false });
    }
  });
});

test('sent back, but machines keep being destroyed: the nearest is called again, at most once in 3 minutes', async () => {
  for (const names of [['juno'], ['juno', 'kit', 'mira']]) {
    await withBoard(async (b, clock) => {
      let tick = 10_000, lost = 0;
      const calls: { name: string; at: number }[] = [];
      const all = names.map((name, i) => {
        const position = { x: 10 + 40 * i, y: 0 };
        const read = async () => combat({ tick, position, alerts: [{ type: 'entity_destroyed', name: 'assembling-machine-1', x: lost % 20, y: 0, tick }] });
        return { name, position, watch: attackWatch(read, new Memory(), () => clock.t, { board: b, agent: name }) };
      });
      for (let s = 0; s < 600; s += 5) {
        clock.t += 5000; tick += 300; lost++;
        for (const a of all) await b.standing(a.name, { ...a.position, alive: true, armed: true });
        for (const a of all) {
          if (!(await a.watch.line())?.startsWith('ATTACK')) continue;
          calls.push({ name: a.name, at: clock.t });
          await b.standing(a.name, { ...a.position, alive: true, armed: true, fighting: true, foes: true });
          await b.sentBack(a.name, { x: 0, y: 0 });
        }
      }
      // the first minute calls who it always did; after that only the nearest, spaced
      const first = calls.filter((c) => c.at < calls[0]!.at + 60_000), again = calls.slice(first.length);
      assert.ok(again.length >= 2 && again.length <= 3, JSON.stringify(calls));
      assert.ok(again.every((c) => c.name === 'juno'), JSON.stringify(calls));
      const gaps = again.map((c, i) => c.at - (i ? again[i - 1]!.at : first.at(-1)!.at));
      assert.ok(gaps.every((g) => g >= RECALL_MS), JSON.stringify(gaps));
    });
  }
});

test('the fight tool tells the board when it is sent back from a crowd', () => withBoard(async (b) => {
  const memory = new Memory();
  const enemy = { name: 'medium-biter', kind: 'unit', count: 20, nearest: { x: 36, y: 0 }, distance: 36 };
  const screen = combat({ enemies: [enemy], alerts: [{ type: HIT, name: 'wall', x: 36, y: 0, tick: 10_000 }] });
  await attackWatch(async () => screen, memory, Date.now, { board: b, agent: 'mira' }).line();
  const hands = {
    looks: { memory, changed: () => {} }, name: 'mira', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(screen) }) },
    self: async () => ({ tick: 10_000 }), key: async () => {}, tap: async () => {}, walkTo: async () => ({ ok: true }), releaseAll: async () => {},
    closeMap: async () => ({ ok: true }), closeGui: async () => ({ ok: true }), wheel: async () => {}, moveMouse: async () => {},
    view: async () => ({ position: { x: 0, y: 0 }, zoom: 1, density: 1, render_mode: 'game' }), toScreen: (p: { x: number; y: number }) => p,
  };
  const r = await fightTool().run(hands as never, { x: 36, y: 0, max_seconds: 20 }) as { reason: string };
  assert.match(r.reason, /did not go in/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8')).sentBack?.[0]?.agent, 'mira');
}));

test('during the fight tool the loop says on the board where the agent is and that it fights', () => withBoard(async (b) => {
  const enemy = { name: 'small-biter', kind: 'unit', count: 1, nearest: { x: 90, y: -12 }, distance: 30 };
  const model = new ScriptedModel([use('fight', { x: 76, y: -12, max_seconds: 10 }), say('done')]);
  let during: boolean | undefined;
  await runA1(b, model, async () => combat({ position: { x: 60, y: -12 }, enemies: [enemy], alerts: [alert(10_000)] }), {
    closeMap: async () => { // the fight's first step: still running while the watch looks
      await sleep(1000);
      during ??= JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8')).attacks[0].answeredAt !== undefined;
      return { ok: true };
    },
  });
  assert.equal(during, true);
}));

test('a board that never answers does not hold up self-defence', () => withBoard(async (b) => {
  const never = () => new Promise<never>(() => {});
  const stuck = Object.assign(Object.create(b) as Board, { standing: never, attackLook: never });
  const enemy = { name: 'small-biter', kind: 'unit', count: 2, nearest: { x: 2, y: 0 }, distance: 2 };
  const model = new ScriptedModel([async () => { await sleep(500); return use('nothing'); }, say('done')]);
  const t0 = Date.now();
  await runA1(stuck, model, async () => combat({ enemies: [enemy], loadedSlot: null }));
  assert.match(said(model), /ATTACKED at 0, 0/);
  assert.ok(Date.now() - t0 < 8000);
}));

/** An alert as a watch hands it to the board. */
const hit = (tick: number, x = 0, name = 'wall') => ({ x, y: 0, name, tick });

test('the answer holds 10 s after the last sample of fighting; a later hit starts the 20 s again and picks anew', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(10), armed: true });
  const ask = (tick: number) => b.answerAttack('mira', hit(tick), HIT, { ...at(100), armed: true });
  assert.equal((await ask(1)).by, 'juno');
  await b.standing('juno', fights(10));
  await b.standing('juno', { ...at(300), armed: false }); // out of ammunition, gone
  clock.t += ANSWERED_MS - 1;
  assert.equal((await ask(2)).by, 'juno', 'still held');
  clock.t += 1;
  assert.deepEqual(bare(await ask(2)), { by: 'juno', call: false, others: true }, 'no new hit: nothing to answer');
  assert.deepEqual(bare(await ask(3)), { by: 'mira', call: true, others: true }, 'a new hit: the nearest armed one now');
  await b.standing('juno', at(300));
  clock.t += ANSWER_MS - 1;
  assert.equal((await b.attackCalls('juno', at(150), [hit(3)])).length, 0);
  clock.t += 1;
  assert.equal((await b.attackCalls('juno', at(150), [hit(3)]))[0]!.verdict.all, 'no answer');
}));

test('a second wave 125 s later is a new one: whoever stands there answers it', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(10), armed: true });
  await b.answerAttack('mira', hit(1), HIT, { ...at(100), armed: true });
  await b.standing('juno', fights(10));
  clock.t += 125_000;
  await b.standing('juno', { ...at(400), armed: true });
  assert.deepEqual(bare(await b.answerAttack('mira', hit(7500), HIT, { ...at(3), armed: true })), { by: 'mira', call: true, others: true });
}));

/** Three agents on one board; juno is nearest to the place, then kit, then mira. */
async function three(b: Board, xs = { juno: 20, kit: 60, mira: 100 }) {
  for (const [n, x] of Object.entries(xs)) await b.standing(n, { ...at(x), armed: true });
}
const calls = async (b: Board, x = 0, name = 'gun-turret', tick = 1, kind: Alert['type'] = HIT) => {
  const out: Record<string, string | boolean> = {};
  for (const n of ['juno', 'kit', 'mira']) {
    const w = JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8')).where[n];
    const v = await b.answerAttack(n, { x, y: 0, name, tick }, kind, w);
    out[n] = v.call && (v.all ?? true);
  }
  return out;
};
/** juno sees n enemies at the place. */
const sees = (b: Board, n: number, x = 20) => b.standing('juno', { ...at(x), armed: true, enemies: n });

/** For ms, a hit every 5 s with juno fighting there: who is called at the end. */
const goesOn = async (b: Board, clock: { t: number }, ms: number, where = { kit: 60, mira: 100 }, enemies = 5) => {
  let r = await calls(b);
  for (const end = clock.t + ms; clock.t <= end; clock.t += 5000) {
    await b.standing('juno', { ...fights(10), enemies });
    for (const [n, x] of Object.entries(where)) await b.standing(n, { ...at(x), armed: true });
    r = await calls(b, 0, 'gun-turret', Math.round(clock.t * 0.06));
  }
  return r;
};

for (const n of [1, LARGE_FOES, LARGE_FOES + 1]) test(`${n} enemies: ${n > LARGE_FOES ? 'two are called at once' : 'one agent is called; the second when the damage goes on SECOND_MS after it got there, not before'}`, () => withBoard(async (b, clock) => {
  await three(b);
  assert.deepEqual(await goesOn(b, clock, SECOND_MS - 5000, undefined, n), { juno: true, kit: n > LARGE_FOES && 'second', mira: false });
  assert.deepEqual(await goesOn(b, clock, 0, undefined, n), { juno: true, kit: 'second', mira: false });
  const v = await b.answerAttack('juno', hit(1), HIT, at(10)), text = attackText(alert(10_000), combat({}), 'juno', v);
  if (n > LARGE_FOES) assert.match(text, /You are the nearest and answer it.* Large attack: 41 enemies seen there, \d buildings? hit\. Bring ammunition and turrets\. When it is over/);
  else assert.doesNotMatch(text, /Large attack/);
}));

test('the second is not called while the first is on its way, nor when the damage has stopped', () => withBoard(async (b, clock) => {
  await three(b, { juno: 90, kit: 120, mira: 150 });
  for (let t = 0; t < SECOND_MS + 5000; t += 5000) { // 8 tiles/s would be there by now; it is still in its tool
    assert.deepEqual(await calls(b, 0, 'gun-turret', 10 + t), { juno: true, kit: false, mira: false });
    clock.t += 5000;
    await three(b, { juno: 90, kit: 120, mira: 150 });
  }
}));


test('fallen turrets and buildings call one; two turrets, or many buildings within 20 s, are told as a large attack; slower losses are not', () => withBoard(async (b, clock) => {
  const one = { juno: true, kit: false, mira: false }, large = async () => !!(await b.answerAttack('juno', hit(9), HIT, at(20))).large;
  await three(b);
  assert.deepEqual(await calls(b, 0, 'gun-turret', 1, 'entity_destroyed'), one);
  assert.equal(await large(), false);
  clock.t += 1000;
  assert.deepEqual(await calls(b, 3, 'gun-turret', 2, 'entity_destroyed'), one);
  assert.equal(await large(), true);
  for (const [x, gap, is] of [[1000, 5000, false], [2000, 0, true]] as const) {
    clock.t += LOST_MS + 1;
    await three(b, { juno: x + 20, kit: x + 60, mira: x + 100 });
    let v: Awaited<ReturnType<Board['answerAttack']>> | undefined;
    for (let i = 0; i < BREAK_BUILDINGS; i++) { v = await b.answerAttack('juno', hit(100 + i, x + 3 * i, 'inserter'), 'entity_destroyed', at(x + 20)); clock.t += gap; }
    assert.equal(!!v!.large, is, String(x));
    assert.deepEqual([(await b.attackCalls('kit', at(x + 60))).length, (await b.attackCalls('mira', at(x + 100))).length], [0, 0]);
  }
}));

test('turrets that shoot and a belt hit: nobody; the belt fallen calls one', () => withBoard(async (b, clock) => {
  await three(b);
  await b.turretLooks('kit', [{ x: 2, y: 0, ammo: 10, tick: 1 }, { x: 4, y: 0, ammo: 10, tick: 1 }]);
  assert.deepEqual(await calls(b, 0, 'transport-belt', 1), { juno: false, kit: false, mira: false });
  clock.t += 5000;
  let t = 0;
  const w = attackWatch(async () => combat({ position: { x: 20, y: 0 }, alerts: [{ type: HIT, name: 'wall', x: 0, y: 0, tick: 9999 }] }), new Memory(), () => (t += 5000), { board: b, agent: 'juno' });
  assert.equal(await w.wake(), false);
  assert.deepEqual(await calls(b, 2, 'transport-belt', 4, 'entity_destroyed'), { juno: true, kit: false, mira: false });
}));

test('a far agent is not called while nothing fell; at once when something did', () => withBoard(async (b, clock) => {
  const far = { ...at(CALL_TILES + 1), armed: true };
  const first = await b.answerAttack('juno', hit(1), HIT, far);
  assert.deepEqual([first.by, first.call, first.nobody], ['', false, 'far']);
  assert.match(attackText(alert(10_000), combat({}), 'juno', first), /nobody goes: who could is too far off, has no safe way there, or is not fit \(half of its health, a gun with 20 magazines, a minute after a death\)\. Keep on with your work/);
  clock.t += 5000;
  assert.equal((await b.answerAttack('juno', { ...hit(2), name: 'gun-turret' }, 'entity_destroyed', far)).call, true);
}));

test('something fell: the nearest free agent is called at once, however far; not one whose order keeps its alarms elsewhere', () => withBoard(async (b, clock) => {
  const juno = { ...at(900), armed: true }, mira = { ...at(700), armed: true };
  await b.standing('mira', { ...mira, fighting: true });
  await b.standing('kit', { ...at(500), armed: true });
  assert.equal((await b.postHuman('human:owner', 'kit', ['guard the west'], false, [{ x1: 400, y1: -50, x2: 600, y2: 50 }])).ok, true);
  assert.deepEqual([(await b.answerAttack('juno', { ...hit(1), name: 'gun-turret' }, 'entity_destroyed', juno)).by, (await b.answerAttack('juno', { ...hit(1), name: 'gun-turret' }, 'entity_destroyed', juno)).call], ['juno', true]);
  clock.t += OVER_MS;
  assert.deepEqual(await b.attackCalls('juno', juno), [], 'it goes on and sees for itself');
  clock.t += UNSEEN_MS - OVER_MS;
  assert.deepEqual((await b.attackCalls('juno', juno)).map((c) => [c.verdict.call, c.verdict.over]), [[false, true]]);
}));

test('the second agent is at most FAR_TILES off, unless the first died or asked for help', async () => {
  for (const [x, all] of [[FAR_TILES, 'second'], [FAR_TILES + 1, false]] as const) await withBoard(async (b, clock) => {
    await three(b);
    await b.standing('kit', { ...at(x), armed: true });
    await b.standing('mira', { ...at(1000), armed: true });
    assert.equal((await goesOn(b, clock, SECOND_MS + 5000, { kit: x, mira: 1000 })).kit, all);
  });
  await withBoard(async (b, clock) => {
    await three(b);
    await goesOn(b, clock, SECOND_MS, { kit: FAR_TILES + 1, mira: 1000 });
    await b.standing('juno', at(0, 0, false));
    assert.equal((await b.answerAttack('kit', hit(Math.round(clock.t * 0.06)), HIT, { ...at(FAR_TILES + 1), armed: true })).call, true);
  });
});

/** An outpost with 6 turrets and a drill 600 tiles and more from everybody loses three turrets in each of ten attacks an hour. The agents do what they are told. */
test('one fighting elsewhere or holding turrets by a NOW order is picked last and not the second for size; it is when the first asks for help', () => withBoard(async (b, clock) => {
  await three(b);
  await b.standing('juno', { ...at(60, 0), y: 60, armed: true, fighting: true });
  await b.addPlan('human:owner', 'NOW kit: hold the forward turrets');
  await b.endFuel('mira', [{ key: 'd', name: 'burner-mining-drill', x: 1000, y: 0, fuel: 1, status: 'working', tick: 1 }]); // the base is elsewhere: kit's turret is forward
  await b.turretLooks('kit', [{ x: 62, y: 0, ammo: 10, tick: 1 }]);
  await b.standing('mira', { ...at(100), armed: true, enemies: 0 });
  const first = await b.answerAttack('mira', hit(1), HIT, at(100));
  assert.equal(first.by, 'mira');
  await b.standing('mira', { ...at(20), armed: true, enemies: LARGE_FOES + 1 });
  const ask = (n: string) => b.answerAttack(n, hit(1), HIT, n === 'kit' ? at(60) : { ...at(60), y: 60, fighting: true });
  assert.deepEqual([(await ask('kit')).call, (await ask('juno')).call], [false, false]);
  await b.message('mira', 'all', 'help');
  assert.deepEqual([(await ask('kit')).all, (await ask('juno')).all], [undefined, 'asked for help']);
}));

test('a NOW order exempts only at loaded, recently seen, forward turrets', () => withBoard(async (b, clock) => {
  await b.addPlan('human:owner', 'NOW kit: hold the forward turrets');
  const second = async (x: number, ammo: number, age: number) => {
    clock.t += ATTACK_TTL_MS;
    await b.turretLooks('kit', [{ x, y: 0, ammo, tick: clock.t }]);
    clock.t += age;
    let all: string | undefined;
    for (let i = 0; i <= SECOND_MS / 5000 + 1; i++, clock.t += 5000) {
    await b.standing('kit', { ...at(x), armed: true });
    await b.standing('juno', { ...at(x + 100), y: 300, armed: true });
    await b.standing('mira', fights(x + 100));
    const place = { x: x + 100, y: 0, name: 'gun-turret', tick: clock.t };
    await b.answerAttack('mira', place, HIT, fights(x + 100));
    all = (await b.answerAttack('kit', place, HIT, { ...at(x), armed: true })).all;
    }
    return all;
  };
  await b.endFuel('mira', [{ key: 'd', name: 'burner-mining-drill', x: 1000, y: 0, fuel: 1, status: 'working', tick: 1 }]);
  assert.equal(await second(100, 10, SEEN_MS - SECOND_MS - 10_000), undefined, 'forward, loaded, seen');
  assert.equal(await second(300, 0, 0), 'second', 'empty');
  assert.equal(await second(500, 10, SEEN_MS + 1), 'second', 'stale');
  assert.equal(await second(1000 - FORWARD_TILES, 10, 0), 'second', 'at the base');
}));

test('losses at two places count together; the second dies and is replaced', () => withBoard(async (b, clock) => {
  await three(b);
  assert.equal((await goesOn(b, clock, SECOND_MS)).kit, 'second');
  await b.standing('kit', at(0, 0, false));
  await b.standing('mira', { ...at(100), armed: true });
  assert.equal((await calls(b, 1, 'gun-turret', Math.round(clock.t * 0.06) + 1)).mira, 'second');
  const tick = Math.round(clock.t * 0.06) + 2;
  await b.answerAttack('juno', hit(tick, 0, 'gun-turret'), 'entity_destroyed', fights(10));
  assert.ok((await b.answerAttack('juno', hit(tick, 100, 'gun-turret'), 'entity_destroyed', fights(10))).large);
}));

test('damage only, and turrets not looked at lately: they are taken to hold it, and one agent looks on the map', () => withBoard(async (b, clock) => {
  await b.turretLooks('kit', [{ x: 2, y: 0, ammo: 10, tick: 1 }, { x: 4, y: 0, ammo: 10, tick: 1 }]);
  clock.t += SEEN_MS + 1;
  await b.standing('juno', { ...at(10), armed: true });
  const v = await b.answerAttack('juno', { x: 0, y: 0, name: 'wall', tick: 1 }, HIT, at(10));
  assert.deepEqual([v.call, v.nobody, v.look], [false, 'held', true]);
}));

test('a call an older board file holds is told, not thrown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-'));
  try {
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ seq: 0, tasks: [], claims: [], messages: [], attacks: [{ x: 76, y: -12, by: 'juno', at: Date.now(), all: 'destroyed', hit: { type: HIT, name: 'wall', tick: 9_000 } }] }));
    const w = attackWatch(async () => combat({}), new Memory(), () => 0, { board: new Board(dir), agent: 'mira' });
    assert.match((await w.line())!, /You are called to it: go and fight/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an answerer far off gets the walking time on top of the 20 s', () => withBoard(async (b, clock) => {
  const far = REACH_TILES + 10 * WALK_TILES_PER_S;
  await b.standing('juno', { ...at(far), armed: true });
  const ask = () => b.answerAttack('mira', hit(1), HIT, at(190));
  await ask();
  clock.t += ANSWER_MS + 9999;
  assert.equal((await ask()).call, false);
  clock.t += 1;
  assert.equal((await ask()).all, 'no answer');
}));

test('two large attacks at once: each has its nearest agent, and the free one near enough is the second of one', () => withBoard(async (b) => {
  await three(b, { juno: 10, kit: 290, mira: 250 });
  await b.standing('juno', { ...at(10), armed: true, enemies: LARGE_FOES + 1 });
  await b.standing('kit', { ...at(290), armed: true, enemies: LARGE_FOES + 1 });
  assert.equal((await b.answerAttack('juno', hit(1, 0), HIT, { ...at(10), enemies: LARGE_FOES + 1 })).by, 'juno');
  assert.equal((await b.answerAttack('kit', hit(1, 300), HIT, { ...at(290), enemies: LARGE_FOES + 1 })).by, 'kit');
  const mira = (x: number) => b.answerAttack('mira', hit(2, x), HIT, at(250));
  assert.deepEqual([(await mira(0)).call, (await mira(300)).call], [false, true]);
  assert.equal((await b.answerAttack('juno', hit(2, 300), HIT, at(10))).call, false);
  assert.equal((await b.answerAttack('kit', hit(2, 0), HIT, at(290))).call, false);
}));

test('a slow board: line() beside wake() waits for the same read and calls no quiet agent', async () => {
  let reads = 0;
  const board = { attackLook: async () => { await sleep(100); return { verdicts: [{ by: 'juno', call: false, others: true }], calls: [] }; } } as unknown as Board;
  const w = attackWatch(async () => { reads++; return combat({ alerts: [alert(10_000)] }); }, new Memory(), () => 0, { board, agent: 'mira' });
  const [woke, line] = await Promise.all([w.wake(), w.line()]);
  assert.deepEqual([woke, reads], [false, 1]);
  assert.match(line!, /juno answers it/);
});

test('after an all-call or a won fight, a building destroyed later at the place is told', async () => {
  let tick = 10_000, list = [alert(10_000, 'entity_destroyed')], clock = 0;
  const memory = new Memory();
  const w = attackWatch(async () => combat({ tick, alerts: list }), memory, () => (clock += 5000));
  assert.match((await w.line())!, /destroyed/);
  tick += 35 * 60;
  assert.equal(await w.line(), undefined, 'the same destroyed building stays told');
  list = [alert(tick, 'entity_destroyed')];
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /ATTACK at 76, -12: gun-turret destroyed/);
});

test('a newer all-call is told over an earlier mark at the place', () => withBoard(async (b, clock) => {
  const call = (id: string) => ({ alert: { x: 76, y: -12, type: HIT, name: 'wall', tick: 1 }, verdict: { by: 'juno', call: true, others: true, all: 'second' as const, id } });
  let id = 'first';
  const board = { attackLook: async () => ({ verdicts: [], calls: [call(id)] }) } as unknown as Board;
  const w = attackWatch(async () => combat({}), new Memory(), () => (clock.t += 5000), { board, agent: 'mira' });
  assert.match((await w.line())!, /juno goes too and is not enough: you are the second/);
  assert.equal(await w.line(), undefined);
  id = 'second';
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /juno goes too and is not enough: you are the second/);
}));

test('a new pick that names an agent already told is told to it, also with an alert no newer than what woke it', () => withBoard(async (b, clock) => {
  let tick = 10_000, list = [alert(10_000)], t = 0;
  await b.standing('mira', at(500));
  await b.standing('juno', { ...at(250), armed: true });
  const w = attackWatch(async () => combat({ tick, position: { x: 250, y: 0 }, alerts: list }), new Memory(), () => (t += 5000), { board: b, agent: 'juno' });
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /You are the nearest/);
  await b.standing('juno', fights(80));
  clock.t += 25_000; tick += 25 * 60;
  list = [alert(tick)];
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /You are the nearest/);
}));

test('an alert that keeps its first tick: after the answer lapses the damage that goes on calls the second', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(10), armed: true });
  await b.answerAttack('mira', hit(1), HIT, at(FAR_TILES));
  await b.standing('juno', fights(10));
  await b.standing('juno', at(300));
  clock.t += ANSWERED_MS;
  assert.deepEqual(await b.attackCalls('mira', at(FAR_TILES), [hit(1)]), []);
  clock.t += SECOND_MS - ANSWERED_MS - 1;
  assert.deepEqual(await b.attackCalls('mira', at(FAR_TILES), [hit(1)]), []);
  clock.t += 1;
  assert.equal((await b.attackCalls('mira', at(FAR_TILES), [hit(1)]))[0]!.verdict.all, 'second');
}));

test('a listed alert at a place seen quiet calls nobody', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(10), armed: true });
  await b.answerAttack('mira', hit(1), HIT, at(200));
  clock.t += STILL_HIT_MS;
  await b.standing('juno', { ...at(10), foes: false });
  clock.t += ANSWERED_MS;
  await b.attackCalls('mira', at(200), [hit(1)]);
  clock.t += ANSWER_MS;
  assert.deepEqual(await b.attackCalls('mira', at(200), [hit(1)]), []);
}));

test('after a new pick, alerts still listed from the earlier wave are not counted', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(10), armed: true });
  const ask = (x: number, tick: number, kind: Alert['type'] = HIT) => b.answerAttack('mira', hit(tick, x), kind, at(200));
  await ask(0, 1);
  await ask(1, 2, 'entity_destroyed');
  await b.standing('juno', fights(10));
  clock.t += ANSWERED_MS;
  await ask(2, 3); // the new wave: picked anew
  await ask(0, 1);
  const v = await ask(1, 2, 'entity_destroyed');
  assert.deepEqual([v.all, v.large], [undefined, undefined]);
}));

test('belts, pipes and poles next to each other are one building for the size', () => {
  assert.equal(buildings(['transport-belt@0,0', 'transport-belt@1,0', 'transport-belt@2,0']), 1);
  assert.equal(buildings(['pipe@0,0', `transport-belt@${RUN_TILES},0`]), 1);
  assert.equal(buildings(['pipe@0,0', `pipe@${RUN_TILES + 1},0`]), 2);
  assert.equal(buildings(['small-electric-pole@0,0', `small-electric-pole@${POLE_TILES},0`]), 1);
  assert.equal(buildings(['gun-turret@0,0', 'gun-turret@2,0']), 2);
});

test('three damaged belt pieces with no enemy seen call nobody else', () => withBoard(async (b) => {
  await b.standing('juno', at(10));
  for (let i = 0; i < 3; i++) assert.equal((await b.answerAttack('mira', hit(i, i, 'transport-belt'), HIT, at(200))).call, false);
}));

test('a lone agent reads the plain line also as the second or on no answer; the answerer is never "You was"', () => {
  const c = combat({});
  for (const all of ['second', 'no answer'] as const) {
    assert.match(attackText(alert(10_000), c, 'mira', { by: 'mira', call: true, others: false, all }), /ago\. Go and fight \(fight tool\), or say who does\. When it is over, do one round there/);
  }
  assert.match(attackText(alert(10_000), c, 'mira', { by: 'mira', call: true, others: true, all: 'no answer' }), /You are the nearest and answer it/);
});

/** mira was called to 0,-85 (5 biters, loaded turrets there) and was in a long tool; kit was at the oil field 480 tiles off. */
const PLACE = { x: 0, y: -85, name: 'wall' };
async function tonight(b: Board) {
  await b.standing('mira', { ...at(20), armed: true });
  await b.standing('juno', { ...at(120), armed: true });
  await b.standing('kit', { ...at(480), armed: true });
}
const askAt = (b: Board, n: string, x: number, tick = 1) => b.answerAttack(n, { ...PLACE, tick }, HIT, { ...at(x), armed: true });

test('the first does not get there in time: one more is called as the second, and no third', () => withBoard(async (b, clock) => {
  const from = clock.t, called: Record<string, number> = {};
  for (let i = 1; clock.t <= from + 3 * ANSWER_MS; clock.t += 5000, i++) for (const [n, x] of [['mira', 50], ['juno', 120], ['kit', 140]] as const) {
    if (i === 1) for (const [m, d] of [['juno', 120], ['kit', 140]] as const) await b.standing(m, { ...at(d), armed: true });
    if ((await askAt(b, n, x, i)).call) called[n] ??= clock.t - from;
  }
  assert.deepEqual(called, { mira: 0, juno: ANSWER_MS });
}));

test('a nearer one in a fight elsewhere is passed over for the next', () => withBoard(async (b, clock) => {
  await b.standing('mira', { ...at(20), armed: true });
  await askAt(b, 'mira', 20);
  clock.t += ANSWER_MS;
  await b.standing('juno', { x: 60, y: 0, alive: true, armed: true, fighting: true });
  await b.standing('pax', { ...at(150), armed: true });
  assert.equal((await askAt(b, 'juno', 60)).call, false);
  assert.equal((await askAt(b, 'pax', 150)).all, 'no answer');
}));

test('a called agent on its way hears that the attack is over, once; one not called hears nothing; the fight walk is stopped', () => withBoard(async (b, clock) => {
  await tonight(b);
  const memory = new Memory();
  let list: Alert[] = [{ type: HIT, ...PLACE, tick: 10_000 }], reads = 0;
  const w = attackWatch(async () => combat({ position: { x: 100, y: 0 }, alerts: list }), memory, () => (reads += 5000), { board: b, agent: 'mira' });
  assert.match((await w.line())!, /You are the nearest/);
  list = [];
  clock.t += STILL_HIT_MS - 1; // nothing has fallen: no hit for this long, and the biters are dead
  assert.equal(await w.line(), undefined);
  clock.t += 1;
  assert.equal(await w.wake(), true);
  assert.equal(await w.line(), 'The attack at 0, -85 is over: turn back to your work. No chat line is wanted. You were at 100, 0.');
  assert.equal(await w.line(), undefined);
  assert.equal(await w.wake(), false);
  assert.equal(w.place!(), undefined);
  assert.deepEqual(await b.attackCalls('kit', at(480)), []);
  // the walk there: the fight tool's signal is ended by the board's word (the fake has no screen, so the fight itself stops at its first read)
  const hands = { looks: { memory, changed: () => {} }, releaseAll: async () => {}, self: async () => ({ tick: 1 }), closeMap: async () => { await sleep(1500); return { ok: true }; } };
  const r = await fightTool().run(hands as never, { x: 0, y: -85, max_seconds: 30 }) as { advice?: string };
  assert.match(r.advice ?? '', /over: turn back/);
}));

test('a lone belt lost at one place is no large attack when buildings fall at another', () => withBoard(async (b) => {
  await three(b);
  await calls(b, 1000, 'transport-belt', 1, 'entity_destroyed');
  await three(b, { juno: 20, kit: 60, mira: 100 });
  let v: Awaited<ReturnType<Board['answerAttack']>> | undefined;
  for (let i = 0; i < BREAK_BUILDINGS; i++) v = await b.answerAttack('juno', hit(2 + i, 3 * i, 'inserter'), 'entity_destroyed', at(20));
  assert.ok(v!.large);
  assert.equal((await b.answerAttack('mira', hit(1, 1000, 'transport-belt'), 'entity_destroyed', at(100))).large, undefined);
}));

test('with no base machine known, a turret is not taken as a forward one', () => withBoard(async (b) => {
  await b.addPlan('human:owner', 'NOW kit: hold the forward turrets');
  await b.turretLooks('kit', [{ x: 62, y: 0, ammo: 10, tick: 1 }]);
  await b.standing('kit', { ...at(60), armed: true });
  await b.standing('juno', { ...at(CALL_TILES + 50), armed: true }); // a free one within CALL_TILES would be preferred anyway
  assert.equal((await b.answerAttack('juno', hit(1), HIT, at(CALL_TILES + 50))).by, 'kit');
}));

test('an agent that got there and left again does not hear that the attack is over', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(190), armed: true });
  assert.equal((await b.answerAttack('juno', hit(1), HIT, { ...at(190), armed: true })).call, true);
  await b.standing('juno', at(ATTACK_TILES));
  await b.standing('juno', at(190));
  clock.t += OVER_MS;
  assert.deepEqual(await b.attackCalls('juno', at(190)), []);
}));

test('damage again after a lull: the next agent is not called at once', () => withBoard(async (b, clock) => {
  await three(b);
  const ask = (tick: number) => b.answerAttack('mira', hit(tick), HIT, at(100));
  await ask(1);
  clock.t += Math.max(OVER_MS, ANSWER_MS);
  await three(b);
  await ask(2);
  assert.equal((await b.answerAttack('kit', hit(2), HIT, at(60))).call, false);
  clock.t += ANSWER_MS;
  assert.equal((await b.answerAttack('kit', hit(2), HIT, at(60))).all, 'no answer');
}));

test('damage again after a lull: the nearest is picked anew, not the old answerer now far away', () => withBoard(async (b, clock) => {
  await three(b);
  assert.equal((await b.answerAttack('mira', hit(1), HIT, at(100))).by, 'juno');
  clock.t += OVER_MS;
  await three(b, { juno: 600, kit: 60, mira: 100 });
  assert.equal((await b.answerAttack('mira', hit(2), HIT, at(100))).by, 'kit');
}));

test('one that got there, died and respawned far away hears that the attack is over', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(190), armed: true });
  await b.answerAttack('juno', hit(1), HIT, { ...at(190), armed: true });
  await b.standing('juno', at(ATTACK_TILES));
  await b.standing('juno', at(ATTACK_TILES, 0, false));
  await b.standing('juno', at(190));
  clock.t += OVER_MS;
  assert.equal((await b.attackCalls('juno', at(190)))[0]?.verdict.over, true);
}));

/** Turrets with magazines round 0, 0, as looked at now. */
const stand4 = (b: Board, n = 4) => b.turretLooks('kit', Array.from({ length: n }, (_, i) => ({ x: 2 * i, y: 0, ammo: 10, tick: 1 })));
const hitAt = (b: Board, name: string, x: number, y: number, tick: number, type: Alert['type'] = HIT) => b.answerAttack('mira', { x, y, name, tick }, type, at(500));

test('a strong place calls nobody, however near; turrets lost there still have one', () => withBoard(async (b) => {
  await stand4(b, 6);
  await b.standing('juno', at(ONE_TILES + 1));
  // an inserter hit: with only turrets hit nobody is called at all (alone.test.ts)
  assert.deepEqual(bare(await hitAt(b, 'inserter', 0, 0, 1)), { by: '', call: false, others: true, nobody: 'held' });
  await b.addPlan('human:lead', 'NOW kit: build the silo');
  await b.standing('kit', at(20));
  assert.equal((await hitAt(b, 'inserter', 0, 0, 2)).by, '', 'an agent with an order is left to it');
  await b.standing('juno', at(ONE_TILES));
  assert.equal((await hitAt(b, 'inserter', 0, 0, 3)).by, '');
  await b.standing('nia', at(130));
  assert.equal((await hitAt(b, 'gun-turret', 0, 0, 4, 'entity_destroyed')).call, false, 'one lost: another agent goes');
  await hitAt(b, 'gun-turret', 2, 0, 5, 'entity_destroyed');
  const s = JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'));
  assert.deepEqual([s.attacks[0].by !== '', s.attacks[0].helper], [true, undefined], 'two lost: one agent');
}));

test('few turrets and a machine hit, nothing lost: nobody', () => withBoard(async (b) => {
  await stand4(b, 3);
  await b.standing('juno', at(30));
  await b.standing('kit', at(60));
  await hitAt(b, 'assembling-machine-1', 0, 0, 1);
  assert.deepEqual([(await b.attackCalls('juno', at(30))).length, (await b.attackCalls('kit', at(60))).length], [0, 0]);
}));

test('a lone turret calls nobody and is written off in one line; with something of the team near it is answered', () => withBoard(async (b, clock) => {
  await b.turretLooks('kit', [{ x: 0, y: 0, ammo: 10, tick: 1 }]);
  await b.standing('juno', at(150));
  assert.equal((await hitAt(b, 'gun-turret', 0, 0, 1)).nobody, 'lone');
  clock.t += ATTACK_TTL_MS;
  await b.standing('juno', at(150));
  await hitAt(b, 'gun-turret', 0, 0, 2);
  const s = () => JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'));
  assert.deepEqual(s().messages.map((m: { text: string }) => m.text), ['The lone turret at 0, 0 is attacked with nothing else of ours near it: nobody goes, it is written off.']);
  await b.turretLooks('kit', [{ x: LONE_TILES, y: 0, ammo: 0, tick: 2 }]);
  clock.t += ATTACK_TTL_MS;
  await b.standing('juno', at(150));
  assert.equal((await hitAt(b, 'gun-turret', 0, 0, 3)).by, 'juno');
}));

test('10 s after the alert ended the attack is over for the one on its way; not before', () => withBoard(async (b, clock) => {
  await b.standing('juno', at(100));
  await hitAt(b, 'wall', 0, 0, 1);
  clock.t += 9_999;
  assert.deepEqual(await b.attackCalls('juno', at(100)), []);
  clock.t += 1;
  assert.equal((await b.attackCalls('juno', at(100)))[0]?.verdict.over, true);
  assert.equal(OVER_MS, 10_000);
}));

test('who is called hears of one round of repair there, then its order', () => withBoard(async (b) => {
  await b.standing('kit', at(90));
  const v = await b.answerAttack('juno', hit(1), HIT, at(50));
  assert.match(attackText(alert(10_000), combat({}), 'juno', v), /When it is over, do one round there \(rebuild what fell, repair, magazines into the turrets\), then go back to your order\.$/);
}));

test('a hit on a wall that goes on for HELD_ENDS_MS calls the nearest, however long ago the turrets were seen loaded', () => withBoard(async (b, clock) => {
  await stand4(b, 6);
  clock.t += 150_000;
  const ask = async () => { await b.standing('juno', at(ONE_TILES + 50)); return hitAt(b, 'stone-wall', 0, 0, Math.round(clock.t * 0.06)); };
  for (let t = 0; t < HELD_ENDS_MS; t += 5000) { assert.equal((await ask()).nobody, 'held', `${t} ms`); clock.t += 5000; }
  assert.equal((await ask()).by, 'juno');
}));

test('a game hour with three agents and 30 waves the turrets hold: at most 2 interruptions; a breakthrough calls within 5 s', () => withBoard(async (b, clock) => {
  const names = ['juno', 'kit', 'mira'], x = [150, 250, 350];
  for (const n of names) { await b.post(`work of ${n}`); await b.claimTask((await b.allTasks(n)).find((t) => t.state === 'open')!.id, n); }
  let alerts: Alert[] = [], tick = 0, woken = 0;
  const watches = names.map((n, i) => attackWatch(async () => combat({ tick, position: { x: x[i]!, y: 0 }, alerts }), new Memory(), () => clock.t, { board: b, agent: n }));
  const run = async (seconds: number) => {
    let first: number | undefined;
    for (let s = 0; s < seconds; s += 5) {
      clock.t += 5000; tick += 300;
      for (const w of watches) if (await w.wake()) { woken++; first ??= s + 5; await w.line(); } else await w.line();
    }
    return first;
  };
  for (let wave = 0; wave < 30; wave++) {
    if (wave % 4 === 0) await b.turretLooks('kit', Array.from({ length: 6 }, (_, i) => ({ x: 2 * i, y: 0, ammo: 4 * RAID_AMMO + ALONE_AMMO, tick: tick + 1 })));
    alerts = [{ type: HIT, name: 'stone-wall', x: 0, y: 0, tick: tick + 300 }];
    await run(10);
    alerts = [];
    await run(110);
  }
  assert.ok(woken <= 2, `${woken} interruptions`);
  clock.t += SEEN_MS;
  woken = 0;
  alerts = [{ type: 'entity_destroyed', name: 'assembling-machine-1', x: 0, y: 0, tick: tick + 300 }];
  assert.equal(await run(5), 5);
}));

test('a free agent within CALL_TILES is picked, called next and called second before a nearer one with an order', async () => {
  const x = { kit: 50, mira: 130 };
  const ordered = async (b: Board) => { await b.addPlan('human:owner', 'NOW kit: smelt iron'); for (const [n, d] of Object.entries(x)) await b.standing(n, { ...at(d), armed: true }); };
  await withBoard(async (b) => { // pick
    await ordered(b);
    assert.equal((await b.answerAttack('kit', hit(1), HIT, at(x.kit))).by, 'mira');
  });
  await withBoard(async (b, clock) => { // no answer: the next one
    await ordered(b);
    await b.standing('juno', { ...at(20), armed: true });
    assert.equal((await b.answerAttack('kit', hit(1), HIT, at(x.kit))).by, 'juno');
    clock.t += ANSWER_MS;
    await b.standing('juno', { ...at(500), armed: true });
    await b.answerAttack('kit', hit(1), HIT, at(x.kit));
    assert.equal((await b.answerAttack('mira', hit(1), HIT, at(x.mira))).all, 'no answer');
    assert.equal((await b.answerAttack('kit', hit(1), HIT, at(x.kit))).call, false);
  });
  await withBoard(async (b, clock) => { // the second of two
    await ordered(b);
    for (let i = 0; i <= SECOND_MS / 5000; i++, clock.t += 5000) {
      for (const [n, d] of Object.entries(x)) await b.standing(n, { ...at(d), armed: true });
      assert.equal((await b.answerAttack('juno', hit(1 + i), HIT, fights(20))).by, 'juno');
    }
    assert.equal((await b.answerAttack('mira', hit(1), HIT, at(x.mira))).all, 'second');
    assert.equal((await b.answerAttack('kit', hit(1), HIT, at(x.kit))).call, false);
  });
});


test('an answerer who died is sent again only as anybody else: half health, a gun, FIT_MAGAZINES magazines, FIT_BACK_MS after the death', () => withBoard(async (b, clock) => {
  const fit = { armed: true, health: 1, magazines: FIT_MAGAZINES };
  const ask = async (me: object) => (await b.attackLook('juno', [{ x: 0, y: 0, type: HIT, name: 'gun-turret', tick: 1 }], { ...at(50), ...fit, ...me })).verdicts[0]!;
  assert.equal((await ask({})).call, true);
  await b.standing('juno', { ...at(50, 0, false), ...fit });
  const back = await ask({ magazines: 0 });
  assert.deepEqual([back.call, back.nobody], [false, 'far'], '0 s after coming back, with 0 magazines');
  clock.t += FIT_BACK_MS - 1;
  assert.equal((await ask({})).call, false, 'not yet a minute');
  clock.t += 1;
  for (const unfit of [{ magazines: FIT_MAGAZINES - 1 }, { health: 0.49 }, { armed: false }]) assert.equal((await ask(unfit)).call, false, JSON.stringify(unfit));
  assert.equal((await ask({ health: 0.5 })).call, true);
  assert.equal((await ask({ magazines: 3 })).call, true, 'called again, it stays called as anybody');
}));

test('the line of an attack that is over says the one round when something was destroyed there, and else to turn back', () => withBoard(async (b, clock) => {
  const c = { tick: 10_000, enemies: [] }, over = (lost?: boolean) => attackText({ type: HIT, name: 'wall', x: 0, y: 0, tick: 1 }, c, 'mira', { by: 'juno', call: false, others: false, over: true, ...(lost ? { lost } : {}) });
  assert.equal(over(), 'The attack at 0, 0 is over: turn back to your work. No chat line is wanted.');
  assert.equal(over(true), 'The attack at 0, 0 is over: do one round there (rebuild what fell, repair, magazines into the turrets), then go back to your order. No chat line is wanted.');
  for (const [x, type, lost] of [[0, HIT, undefined], [500, 'entity_destroyed' as const, true]] as const) {
    await b.attackLook('juno', [{ x, y: 0, type, name: 'gun-turret', tick: 1 }], at(x + 100));
    clock.t += lost ? UNSEEN_MS : OVER_MS;
    const call = (await b.attackCalls('juno', at(x + 100))).find((s) => s.alert.x === x)!;
    assert.deepEqual([call.verdict.over, call.verdict.lost], [true, lost]);
  }
}));

test('a clock that moves inside one update: after a pause the attack is looked at anew', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-'));
  const clock = { t: 1_000_000 };
  try {
    const b = new Board(dir, { now: () => clock.t++ });
    const hit = (tick: number) => b.attackLook('juno', [{ x: 0, y: 0, type: HIT, name: 'gun-turret', tick }], at(100));
    const saved = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).attacks[0];
    await hit(1);
    assert.equal(await b.lookingAt('juno', { x: 0, y: 0 }), true);
    clock.t += 130_000;
    await hit(2);
    assert.equal(saved().looked, undefined);
    assert.equal(await b.lookingAt('juno', { x: 0, y: 0 }), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// attacked far off, a turret destroyed there: called from any distance
const fallen = (b: Board, n: string, x: number, more: object = {}, stands?: { name: string; x: number; y: number }[]) => b.answerAttack(n, { x: 0, y: 0, name: 'gun-turret', tick: 1, ...(stands ? { stands } : {}) }, 'entity_destroyed', { ...at(x), armed: true, ...more });
/** otto wears armour and cannot go (no gun): somebody of the team has armour. */
const armoured = (b: Board) => b.standing('otto', { ...at(10), armed: false, armour: true });

test('while somebody wears armour, one without it or hurt is not sent far: nobody goes', () => withBoard(async (b) => {
  await armoured(b);
  for (const more of [{ armour: false }, { armour: true, health: 0.7 }]) {
    await b.standing('kit', { ...at(600), armed: true, ...more });
    assert.deepEqual(bare(await fallen(b, 'kit', 600, more)), { by: '', call: false, others: true, nobody: 'far' });
  }
}));

test('while somebody wears armour, one without it still answers 30 tiles off', () => withBoard(async (b) => {
  await armoured(b);
  await b.standing('kit', { ...at(30), armed: true, armour: false });
  assert.equal((await fallen(b, 'kit', 30, { armour: false })).call, true);
}));

test('nobody of the team wears armour: the bare one is sent far as before', () => withBoard(async (b) => {
  await b.standing('otto', { ...at(10), armed: false, armour: false });
  await b.standing('kit', { ...at(600), armed: true, armour: false });
  assert.equal((await fallen(b, 'kit', 600, { armour: false })).call, true);
}));

test('a crowd: the second one is not a bare agent from far off', () => withBoard(async (b) => {
  await b.standing('otto', { ...at(10), armed: true, armour: true, enemies: LARGE_FOES + 1 });
  await b.standing('kit', { ...at(600), armed: true, armour: false });
  assert.equal((await fallen(b, 'otto', 10, { armour: true, enemies: LARGE_FOES + 1 })).by, 'otto');
  assert.equal((await fallen(b, 'kit', 600, { armour: false })).call, false);
}));

test('a core place still gets its defender, bare and far off', () => withBoard(async (b) => {
  await armoured(b);
  await b.standing('kit', { ...at(600), armed: true, armour: false });
  const stands = [{ name: 'lab', x: 2, y: 2 }, { name: 'boiler', x: 4, y: 4 }];
  assert.equal((await fallen(b, 'kit', 600, { armour: false }, stands)).call, true);
}));

/** Zones are on; the attacked place (0,0) is in zed's zone, the others have zones far off. */
const zoned = async (b: Board) => {
  await b.switchZones(true);
  await b.setZone('zed', { x1: -50, y1: -50, x2: 50, y2: 50 });
  for (const [i, n] of ['kit', 'mira'].entries()) await b.setZone(n, { x1: 2000 + 100 * i, y1: 0, x2: 2050 + 100 * i, y2: 50 });
};

test('zones: the zone agent is bare and too far off to be sent: an armoured one is called at once', () => withBoard(async (b) => {
  await zoned(b);
  await b.standing('zed', { ...at(250), armed: true, armour: false });
  await b.standing('kit', { ...at(-120), armed: true, armour: true });
  const v = await fallen(b, 'kit', -120, { armour: true });
  assert.deepEqual([v.by, v.call], ['kit', true]);
}));

test('zones: a call to all, the nearest free one bare and too far off to be sent: the armoured one behind it is called', () => withBoard(async (b) => {
  await zoned(b);
  await b.standing('zed', { ...at(30), armed: true, armour: true });
  assert.equal((await fallen(b, 'zed', 30, { armour: true })).by, 'zed');
  await b.standing('kit', { ...at(220), armed: true, armour: false });
  await b.standing('mira', { ...at(300), armed: true, armour: true });
  await b.message('zed', 'all', 'need HELP here');
  await fallen(b, 'zed', 30, { armour: true });
  const v = await fallen(b, 'mira', 300, { armour: true });
  assert.deepEqual([v.call, v.all], [true, 'asked for help']);
}));
