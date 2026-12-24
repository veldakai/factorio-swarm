// Who goes to an attack on the base: the board picks one agent, the others are told its name and are called only when it needs them.
import '../../../rig/test/unit/skip-waits.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Alert, Combat } from '../../../rig/src/combat.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board, ATTACK_TILES, ANSWER_MS, ANSWERED_MS, ATTACK_TTL_MS, UPTO_ONE, UPTO_TWO, LOST_MS, BREAK_BUILDINGS, FAR_TILES, REACH_TILES, WALK_TILES_PER_S, POSITION_FRESH_MS, buildings, RUN_TILES, POLE_TILES, SEEN_MS, GOES_ON_MS, TIDY_TILES, FORWARD_TILES, CALL_TILES, OVER_MS, ONE_TILES, LONE_TILES, RECALL_MS, STILL_HIT_MS } from '../../src/board.ts';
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
  assert.deepEqual(bare(await b.answerAttack('mira', { x: 500, y: 0 }, HIT, at(100))), { by: 'mira', call: true, others: false });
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
    assert.equal((await ask(1000)).call, false);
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
  await b.standing('juno', at(100));
  await ask(1000);
  await b.message('kit', 'all', 'help with the belt');
  assert.equal((await ask(1000)).call, false, 'another asking for help is not the one answering');
  await b.message('juno', 'all', 'need HELP here');
  assert.equal((await ask(1000)).all, 'asked for help');
  clock.t += 1; // the help message above is older than this record
  await ask(2000);
  assert.equal((await ask(2000, 'entity_destroyed')).call, false);
}));

const combat = (o: Partial<Combat>): Combat => ({ tick: 10_000, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: 'firearm-magazine', magazines: 5, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [], ...o });
const alert = (tick: number, type: Alert['type'] = HIT): Alert => ({ type, name: 'gun-turret', x: 76, y: -12, tick });

test('two watches on one board: one is called and woken, the other reads who answers and works on; a destroyed turret then calls it as the second', () => withBoard(async (b) => {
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
  assert.equal(await juno.line(), 'ATTACK at 76, -12: gun-turret hit 0 s ago. You are the nearest and answer it for the team: go and fight (fight tool). If you need the others, send board_message with the word help.');
  list = [alert(10_000, 'entity_destroyed')];
  assert.equal(await mira.wake(), true);
  assert.equal(await mira.line(), 'ATTACK at 76, -12: gun-turret destroyed 0 s ago. juno answers it and you are the second: go and fight (fight tool).');
  assert.equal(await mira.line(), undefined);
  assert.equal(await juno.line(), undefined, 'told already');
}));

test('alone on the board the line is the one of a player alone', () => withBoard(async (b) => {
  const w = attackWatch(async () => combat({ alerts: [alert(10_000)] }), new Memory(), () => 0, { board: b, agent: 'mira' });
  assert.equal(await w.wake(), true);
  assert.equal(await w.line(), 'ATTACK at 76, -12: gun-turret hit 0 s ago. Go and fight (fight tool), or say who does.');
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
  const ask = () => b.answerAttack('mira', { x: 0, y: 0 }, HIT, { ...at(200), armed: true });
  assert.equal((await ask()).by, 'juno');
  for (const s of [at(10), { ...at(10), armed: true, foes: true }, { ...fights(10), armed: false }, { ...at(30), foes: false }, fights(60)]) await b.standing('juno', s);
  clock.t += ANSWER_MS;
  assert.equal((await ask()).all, 'no answer');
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

test('the answerer is never heard of again and the alert grows old: the other is still called', () => withBoard(async (b, clock) => {
  let tick = 10_000;
  await b.standing('juno', { ...at(80), armed: true });
  const model = new ScriptedModel([async () => {
    clock.t += ANSWER_MS; tick += 40 * 60; // past NEW_ALERT_TICKS
    await sleep(3100); // the watch reads again
    return use('nothing');
  }, say('done')]);
  await runA1(b, model, async () => combat({ tick, position: { x: 250, y: 0 }, alerts: [alert(10_000)] }));
  assert.match(said(model), /juno answers it/);
  assert.match(said(model), /ATTACK at 76, -12: gun-turret hit 40 s ago\. juno was to answer and has not got there: go and fight/);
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
    out[n] = v.repair ? 'repair' : v.call && (v.all ?? true);
  }
  return out;
};
/** juno sees n enemies at the place. */
const sees = (b: Board, n: number, x = 20) => b.standing('juno', { ...at(x), armed: true, enemies: n });

test(`up to ${UPTO_ONE} enemies the nearest, up to ${UPTO_TWO} the two nearest, more everybody`, () => withBoard(async (b) => {
  await three(b);
  await calls(b);
  await sees(b, UPTO_ONE);
  assert.deepEqual(await calls(b), { juno: true, kit: false, mira: false });
  await sees(b, UPTO_ONE + 1);
  assert.deepEqual(await calls(b), { juno: true, kit: 'second', mira: false });
  await sees(b, UPTO_TWO);
  assert.deepEqual(await calls(b), { juno: true, kit: 'second', mira: false });
  await sees(b, UPTO_TWO + 1);
  assert.deepEqual(await calls(b), { juno: 'large', kit: 'large', mira: 'large' });
  const v = await b.answerAttack('mira', hit(1), HIT, at(100));
  assert.match(attackText(alert(10_000), combat({}), 'mira', v), /The attack is large, so everyone is called: go and fight \(fight tool\)\. Large attack: 41 enemies seen there, \d buildings? hit\. Bring ammunition and turrets\.$/);
}));

test('a fallen turret calls two; two fallen, or many buildings within 20 s, everybody; slower losses do not', () => withBoard(async (b, clock) => {
  await three(b);
  assert.deepEqual(await calls(b, 0, 'gun-turret', 1, 'entity_destroyed'), { juno: true, kit: 'second', mira: false });
  clock.t += 1000;
  assert.equal((await calls(b, 3, 'gun-turret', 2, 'entity_destroyed')).mira, 'large');

  clock.t += LOST_MS + 1; // the turrets above are out of the base-wide count
  await three(b);
  const lose = (i: number) => calls(b, 1000 + 3 * i, 'inserter', i + 1, 'entity_destroyed');
  await three(b, { juno: 1020, kit: 1060, mira: 1100 });
  for (let i = 0; i < BREAK_BUILDINGS - 1; i++) assert.equal((await lose(i)).mira, 'second'); // thin place: two at once, and kit is still on the attack above
  clock.t += LOST_MS + 1;
  await three(b, { juno: 1020, kit: 1060, mira: 1100 });
  assert.notEqual((await lose(BREAK_BUILDINGS - 1)).mira, 'large', 'the earlier ones fell too long ago');
  clock.t += LOST_MS + 1;
  await three(b, { juno: 2020, kit: 2060, mira: 2100 });
  const burst = (i: number) => calls(b, 2000 + 3 * i, 'inserter', 100 + i, 'entity_destroyed');
  for (let i = 0; i < BREAK_BUILDINGS - 1; i++) assert.equal((await burst(i)).mira, 'second');
  assert.equal((await burst(BREAK_BUILDINGS - 1)).mira, 'large');
}));

test('turrets that shoot and only a belt fallen: nobody hurries, the nearest repairs after, and no answer is not waited for', () => withBoard(async (b, clock) => {
  await three(b);
  await b.turretLooks('kit', [{ x: 2, y: 0, ammo: 10, tick: 1 }, { x: 4, y: 0, ammo: 10, tick: 1 }]);
  assert.deepEqual(await calls(b, 0, 'transport-belt', 1, 'entity_destroyed'), { juno: 'repair', kit: false, mira: false });
  clock.t += 60_000;
  await three(b);
  assert.deepEqual(await calls(b, 0, 'transport-belt', 2), { juno: 'repair', kit: false, mira: false });
  const v = await b.answerAttack('juno', hit(3), HIT, at(20));
  assert.equal(attackText(alert(10_000), combat({}), 'juno', v), 'Attack at 76, -12: the turrets there handle it. Keep on with your work and repair there after the fight.');
  let t = 0;
  const w = attackWatch(async () => combat({ position: { x: 20, y: 0 }, alerts: [{ type: HIT, name: 'wall', x: 0, y: 0, tick: 9999 }] }), new Memory(), () => (t += 5000), { board: b, agent: 'juno' });
  assert.equal(await w.wake(), false);
  // a turret falls: now two are called
  assert.deepEqual(await calls(b, 2, 'gun-turret', 4, 'entity_destroyed'), { juno: true, kit: 'second', mira: false });
}));

test(`an agent beyond ${FAR_TILES} tiles is not the second; a large attack calls it`, () => withBoard(async (b) => {
  await three(b, { juno: 20, kit: FAR_TILES + 1, mira: 400 });
  await calls(b);
  await sees(b, UPTO_ONE + 1);
  assert.deepEqual(await calls(b), { juno: true, kit: false, mira: false });
  await three(b, { juno: 20, kit: FAR_TILES, mira: 400 });
  assert.equal((await calls(b)).kit, 'second');
  await sees(b, UPTO_TWO + 1);
  assert.equal((await calls(b)).mira, 'large');
}));

test('one fighting elsewhere or holding turrets by a NOW order is picked last and not called for size; it is when nobody answers', () => withBoard(async (b, clock) => {
  await three(b);
  await b.standing('juno', { ...at(60, 0), y: 60, armed: true, fighting: true });
  await b.addPlan('human:owner', 'NOW kit: hold the forward turrets');
  await b.endFuel('mira', [{ key: 'd', name: 'burner-mining-drill', x: 1000, y: 0, fuel: 1, status: 'working', tick: 1 }]); // the base is elsewhere: kit's turret is forward
  await b.turretLooks('kit', [{ x: 62, y: 0, ammo: 10, tick: 1 }]);
  await b.standing('mira', { ...at(100), armed: true, enemies: 0 });
  const first = await b.answerAttack('mira', hit(1), HIT, at(100));
  assert.equal(first.by, 'mira');
  await b.standing('mira', { ...at(20), armed: true, enemies: UPTO_TWO + 1 });
  const ask = (n: string) => b.answerAttack(n, hit(1), HIT, n === 'kit' ? at(60) : { ...at(60), y: 60, fighting: true });
  assert.deepEqual([(await ask('kit')).call, (await ask('juno')).call], [false, false]);
  clock.t += ANSWER_MS;
  assert.equal((await ask('kit')).all, 'no answer');
}));

test('a NOW order exempts only at loaded, recently seen, forward turrets', () => withBoard(async (b, clock) => {
  await b.addPlan('human:owner', 'NOW kit: hold the forward turrets');
  const second = async (x: number, ammo: number, age: number) => {
    clock.t += ATTACK_TTL_MS;
    await b.turretLooks('kit', [{ x, y: 0, ammo, tick: clock.t }]);
    clock.t += age;
    await b.standing('kit', { ...at(x), armed: true });
    await b.standing('juno', { ...at(x + 100), y: 300, armed: true });
    await b.standing('mira', { ...at(x + 100), armed: true, enemies: UPTO_ONE + 1 });
    const place = { x: x + 100, y: 0, name: 'gun-turret', tick: clock.t };
    await b.answerAttack('mira', place, HIT, { ...at(x + 100), armed: true, enemies: UPTO_ONE + 1 });
    return (await b.answerAttack('kit', place, HIT, { ...at(x), armed: true })).all;
  };
  await b.endFuel('mira', [{ key: 'd', name: 'burner-mining-drill', x: 1000, y: 0, fuel: 1, status: 'working', tick: 1 }]);
  assert.equal(await second(100, 10, SEEN_MS), undefined, 'forward, loaded, seen');
  assert.equal(await second(300, 0, 0), 'second', 'empty');
  assert.equal(await second(500, 10, SEEN_MS + 1), 'second', 'stale');
  assert.equal(await second(1000 - FORWARD_TILES, 10, 0), 'second', 'at the base');
}));

test('losses at two places count together; a dead second is replaced', () => withBoard(async (b) => {
  await three(b);
  assert.equal((await calls(b, 0, 'gun-turret', 1, 'entity_destroyed')).kit, 'second');
  await b.standing('kit', at(0, 0, false));
  assert.equal((await calls(b, 1, 'gun-turret', 2)).mira, 'second');
  assert.equal((await calls(b, 100, 'gun-turret', 3, 'entity_destroyed')).mira, 'large');
}));

test('damage only with turrets not looked at lately: the nearest goes', () => withBoard(async (b, clock) => {
  await b.turretLooks('kit', [{ x: 2, y: 0, ammo: 10, tick: 1 }, { x: 4, y: 0, ammo: 10, tick: 1 }]);
  clock.t += SEEN_MS + 1;
  await b.standing('juno', { ...at(10), armed: true });
  const v = await b.answerAttack('juno', { x: 0, y: 0, name: 'wall', tick: 1 }, HIT, at(10));
  assert.deepEqual([v.call, v.repair], [true, undefined]);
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

test('two large attacks at once: each agent is called to the nearer one', () => withBoard(async (b) => {
  await three(b, { juno: 10, kit: 290, mira: 250 });
  await b.standing('juno', { ...at(10), armed: true, enemies: UPTO_TWO + 1 });
  await b.standing('kit', { ...at(290), armed: true, enemies: UPTO_TWO + 1 });
  assert.equal((await b.answerAttack('juno', hit(1, 0), HIT, { ...at(10), enemies: UPTO_TWO + 1 })).by, 'juno');
  assert.equal((await b.answerAttack('kit', hit(1, 300), HIT, { ...at(290), enemies: UPTO_TWO + 1 })).by, 'kit');
  const mira = (x: number) => b.answerAttack('mira', hit(2, x), HIT, at(250));
  assert.deepEqual([(await mira(0)).call, (await mira(300)).all], [false, 'large']);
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
  const call = (id: string) => ({ alert: { x: 76, y: -12, type: HIT, name: 'wall', tick: 1 }, verdict: { by: 'juno', call: true, others: true, all: 'large' as const, id } });
  let id = 'first';
  const board = { attackLook: async () => ({ verdicts: [], calls: [call(id)] }) } as unknown as Board;
  const w = attackWatch(async () => combat({}), new Memory(), () => (clock.t += 5000), { board, agent: 'mira' });
  assert.match((await w.line())!, /The attack is large/);
  assert.equal(await w.line(), undefined);
  id = 'second';
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /The attack is large/);
}));

test('a new pick that names an agent already told is told to it, also with an alert no newer than what woke it', () => withBoard(async (b, clock) => {
  let tick = 10_000, list = [alert(10_000)], t = 0;
  await b.standing('mira', at(500));
  await b.standing('juno', { ...at(300), armed: true });
  const w = attackWatch(async () => combat({ tick, position: { x: 300, y: 0 }, alerts: list }), new Memory(), () => (t += 5000), { board: b, agent: 'juno' });
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /You are the nearest/);
  await b.standing('juno', fights(80));
  clock.t += 25_000; tick += 25 * 60;
  list = [alert(tick)];
  assert.equal(await w.wake(), true);
  assert.match((await w.line())!, /You are the nearest/);
}));

test('an alert that keeps its first tick: after the answer lapses the 20 s run and the others are called', () => withBoard(async (b, clock) => {
  await b.standing('juno', { ...at(10), armed: true });
  await b.answerAttack('mira', hit(1), HIT, at(200));
  await b.standing('juno', fights(10));
  await b.standing('juno', at(300));
  clock.t += ANSWERED_MS;
  assert.deepEqual(await b.attackCalls('mira', at(200), [hit(1)]), []);
  clock.t += ANSWER_MS - 1;
  assert.deepEqual(await b.attackCalls('mira', at(200), [hit(1)]), []);
  clock.t += 1;
  assert.equal((await b.attackCalls('mira', at(200), [hit(1)]))[0]!.verdict.all, 'no answer');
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

test('a lone agent reads the plain line also on large or no answer; the answerer is never "You was"', () => {
  const c = combat({});
  for (const all of ['large', 'no answer'] as const) {
    assert.match(attackText(alert(10_000), c, 'mira', { by: 'mira', call: true, others: false, all }), /ago\. Go and fight \(fight tool\), or say who does\.$/);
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

test(`no answer calls the next nearest only, one at a time; one beyond ${CALL_TILES} tiles stays at its work`, () => withBoard(async (b, clock) => {
  await tonight(b);
  assert.equal((await askAt(b, 'mira', 20)).by, 'mira');
  clock.t += ANSWER_MS - 1;
  await tonight(b);
  assert.equal((await askAt(b, 'juno', 120)).call, false);
  clock.t += 1;
  assert.equal((await askAt(b, 'juno', 120)).all, 'no answer');
  assert.equal((await askAt(b, 'mira', 20)).call, true, 'the first stays called');
  assert.equal((await askAt(b, 'kit', 480)).call, false);
  clock.t += ANSWER_MS;
  await tonight(b);
  assert.equal((await askAt(b, 'kit', 480)).call, false, 'nobody nearer is left, and still not the far one');
}));

test('with nobody within reach of the first pick either, the far one is called when the answer is late', () => withBoard(async (b, clock) => {
  await b.standing('mira', { ...at(CALL_TILES + 40), armed: true });
  await b.standing('kit', { ...at(480), armed: true });
  assert.equal((await askAt(b, 'mira', CALL_TILES + 40)).by, 'mira');
  clock.t += ANSWER_MS + 30_000; // the first one's walk is on top
  await b.standing('mira', { ...at(CALL_TILES + 40), armed: true });
  assert.equal((await askAt(b, 'kit', 480)).all, 'no answer');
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
  clock.t += OVER_MS - 1;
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

test('a lone belt lost at one place does not call everybody when buildings fall at another', () => withBoard(async (b) => {
  await three(b);
  await calls(b, 1000, 'transport-belt', 1, 'entity_destroyed');
  await three(b, { juno: 20, kit: 60, mira: 100 });
  let v: Awaited<ReturnType<Board['answerAttack']>> | undefined;
  for (let i = 0; i < BREAK_BUILDINGS; i++) v = await b.answerAttack('juno', hit(2 + i, 3 * i, 'inserter'), 'entity_destroyed', at(20));
  assert.equal(v!.all, 'large');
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
  await b.standing('juno', { ...at(300), armed: true });
  assert.equal((await b.answerAttack('juno', hit(1), HIT, { ...at(300), armed: true })).call, true);
  await b.standing('juno', at(ATTACK_TILES));
  await b.standing('juno', at(300));
  clock.t += OVER_MS;
  assert.deepEqual(await b.attackCalls('juno', at(300)), []);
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
  await b.standing('juno', { ...at(300), armed: true });
  await b.answerAttack('juno', hit(1), HIT, { ...at(300), armed: true });
  await b.standing('juno', at(ATTACK_TILES));
  await b.standing('juno', at(ATTACK_TILES, 0, false));
  await b.standing('juno', at(300));
  clock.t += OVER_MS;
  assert.equal((await b.attackCalls('juno', at(300)))[0]?.verdict.over, true);
}));

/** Turrets with magazines round 0, 0, as looked at now. */
const stand4 = (b: Board, n = 4) => b.turretLooks('kit', Array.from({ length: n }, (_, i) => ({ x: 2 * i, y: 0, ammo: 10, tick: 1 })));
const hitAt = (b: Board, name: string, x: number, y: number, tick: number, type: Alert['type'] = HIT) => b.answerAttack('mira', { x, y, name, tick }, type, at(500));

test('a strong place calls one agent within ONE_TILES without an order, else nobody; two turrets lost there call a second', () => withBoard(async (b) => {
  await stand4(b, 6);
  await b.standing('juno', at(ONE_TILES + 1));
  // an inserter hit: with only turrets hit nobody is called at all (alone.test.ts)
  assert.deepEqual(bare(await hitAt(b, 'inserter', 0, 0, 1)), { by: '', call: false, others: true, nobody: 'held' });
  await b.addPlan('human:lead', 'NOW kit: build the silo');
  await b.standing('kit', at(20));
  assert.equal((await hitAt(b, 'inserter', 0, 0, 2)).by, '', 'an agent with an order is left to it');
  await b.standing('juno', at(ONE_TILES));
  assert.equal((await hitAt(b, 'inserter', 0, 0, 3)).by, 'juno');
  await b.standing('nia', at(130));
  assert.equal((await hitAt(b, 'gun-turret', 0, 0, 4, 'entity_destroyed')).call, false, 'one lost: still one agent');
  await hitAt(b, 'gun-turret', 2, 0, 5, 'entity_destroyed');
  const s = JSON.parse(fs.readFileSync(path.join(b.dir, 'board.json'), 'utf8'));
  assert.ok(s.attacks[0].helper, 'two lost: a second is called');
}));

test('few turrets and a machine hit: the nearest two at once', () => withBoard(async (b) => {
  await stand4(b, 3);
  await b.standing('juno', at(30));
  await b.standing('kit', at(60));
  await hitAt(b, 'assembling-machine-1', 0, 0, 1);
  assert.equal((await b.attackCalls('kit', at(60)))[0]?.verdict.all, 'second');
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

test('after an attack one agent, the nearest, is told to refill and repair', () => withBoard(async (b, clock) => {
  await stand4(b, 2);
  await b.standing('juno', at(50));
  await b.standing('kit', at(90));
  await hitAt(b, 'wall', 0, 0, 1);
  clock.t += OVER_MS;
  const told = async (n: string, x: number) => (await b.attackCalls(n, at(x))).some((c) => c.verdict.tidy);
  assert.deepEqual([await told('kit', 90), await told('juno', 50), await told('mira', 500)], [false, true, false]);
}));

test('turrets last seen 150 s ago do not hold back the call: a machine hit, or wall damage that goes on, calls the nearest at once', () => withBoard(async (b, clock) => {
  await stand4(b, 6);
  clock.t += 150_000;
  await b.standing('juno', at(ONE_TILES + 100));
  assert.equal((await hitAt(b, 'stone-wall', 0, 0, 1)).nobody, 'held');
  for (const ms of [5000, 5000, 5000, GOES_ON_MS - 15_001]) { clock.t += ms; assert.equal((await hitAt(b, 'stone-wall', 0, 0, 2)).nobody, 'held'); }
  clock.t += 1;
  await b.standing('juno', at(ONE_TILES + 100));
  assert.equal((await hitAt(b, 'stone-wall', 0, 0, 3)).by, 'juno');
  clock.t += ATTACK_TTL_MS;
  await stand4(b, 6);
  clock.t += SEEN_MS + 1;
  await b.standing('juno', at(ONE_TILES + 100));
  const v = await b.answerAttack('juno', { x: 0, y: 0, name: 'assembling-machine-1', tick: 4 }, HIT, at(ONE_TILES + 100));
  assert.deepEqual([v.by, v.call, v.repair], ['juno', true, undefined]);
}));

test('refilling after an attack is offered to one near or without a task, never to a busy one far off, and interrupts nobody', () => withBoard(async (b, clock) => {
  await stand4(b, 2);
  await b.post('smelt');
  await b.claimTask((await b.allTasks('juno'))[0]!.id, 'juno');
  await b.standing('juno', at(TIDY_TILES + 1));
  await b.answerAttack('juno', { x: 0, y: 0, name: 'wall', tick: 1 }, HIT, at(TIDY_TILES + 1));
  clock.t += OVER_MS;
  const offered = async (x: number) => (await b.attackCalls('juno', at(x))).some((c) => c.verdict.tidy);
  assert.equal(await offered(TIDY_TILES + 1), false);
  await b.standing('juno', at(TIDY_TILES));
  const w = attackWatch(async () => combat({ position: { x: TIDY_TILES, y: 0 }, alerts: [] }), new Memory(), () => clock.t, { board: b, agent: 'juno' });
  assert.equal(await w.wake(), false);
  assert.equal(await w.pending(), false);
  assert.match((await w.line())!, /is over\. When your work allows, refill/);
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
    if (wave % 4 === 0) await b.turretLooks('kit', Array.from({ length: 6 }, (_, i) => ({ x: 2 * i, y: 0, ammo: 10, tick: tick + 1 })));
    alerts = [{ type: HIT, name: 'stone-wall', x: 0, y: 0, tick: tick + 300 }];
    await run(10);
    alerts = [];
    await run(110);
  }
  assert.ok(woken <= 2, `${woken} interruptions`);
  clock.t += SEEN_MS;
  woken = 0;
  alerts = [{ type: HIT, name: 'assembling-machine-1', x: 0, y: 0, tick: tick + 300 }];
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
  await withBoard(async (b) => { // the second of two
    await ordered(b);
    await b.standing('juno', { ...at(20), armed: true, enemies: UPTO_ONE + 1 });
    assert.equal((await b.answerAttack('juno', hit(1), HIT, { ...at(20), armed: true, enemies: UPTO_ONE + 1 })).by, 'juno');
    assert.equal((await b.answerAttack('mira', hit(1), HIT, at(x.mira))).all, 'second');
    assert.equal((await b.answerAttack('kit', hit(1), HIT, at(x.kit))).call, false);
  });
});

test('with every agent under an order, refilling and repairing goes to the nearest one', () => withBoard(async (b, clock) => {
  await stand4(b, 2);
  await b.addPlan('human:owner', 'NOW: smelt iron');
  await b.standing('juno', at(50));
  await b.standing('kit', at(90));
  await hitAt(b, 'wall', 0, 0, 1);
  clock.t += OVER_MS;
  const told = async (n: string, x: number) => (await b.attackCalls(n, at(x))).some((c) => c.verdict.tidy);
  assert.deepEqual([await told('kit', 90), await told('juno', 50)], [false, true]);
}));
