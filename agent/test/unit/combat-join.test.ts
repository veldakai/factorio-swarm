// The combat role the whole way through the driver: the role on the board, a teammate playing, the kit, the attack, orders
// that arrive during it, the chat line and the board event. The model, the map, tank_nest and the game's time are fakes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { endWanted } from '../../../rig/src/cancel.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { CombatLoop, type Scouted } from '../../src/combat.ts';
import { runCharter } from '../../src/driver.ts';
import { Ears } from '../../src/ears.ts';
import { loadCharter } from '../../src/goals.ts';
import { callTool } from '../../src/loop.ts';
import { Team } from '../../src/team.ts';
import type { Tool } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

type Run = { kitAfterTurn: boolean; stopAfterMs: number; steps: number; during?: ((board: Board) => Promise<unknown>)[]; /** The timed wake is always due, science always has a job. */ pressed?: boolean; /** A chat line waits after this long. */ chatAfterMs?: number; /** A teammate brings the kit after this long. */ kitAfterMs?: number };

async function run(c: TestContext, o: Run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-join-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 1_000_000;
  const board = new Board(dir, { now: () => now }), charter = loadCharter('burner-city-2');
  const team = new Team({ board, agent: 'kit', charter, now: () => now });
  team.enableIdleWork(true);
  await board.heartbeat('mira');
  assert.equal((await team.assign(new Map())).kind, 'work'); // it holds a unit before it gets the role
  await board.setCombat('kit');
  assert.ok((await board.postHuman('human:lead', 'kit', ['wave once'])).ok);
  const held = async () => (await board.allTasks('kit')).filter((t) => t.agent === 'kit' && t.state === 'claimed').length;

  const log = { turns: [] as string[], said: [] as string[], tank: [] as { dry: boolean; endAsked: boolean; x: number }[], heldAtTurns: [] as number[], heldAtTank: [] as number[], waits: [] as number[], scienceAt: [] as number[], calls: 0, texts: [] as string[], science: 0 };
  let kit = false, cleared = 0;
  const began = now, whole = () => (kit ||= now - began >= (o.kitAfterMs ?? Infinity));
  const nests = [{ x: 100, y: 0, worm: false }, { x: 400, y: 0, worm: false }];
  const tankNest: Tool = {
    name: 'tank_nest', description: 'fake', input_schema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    async run(_h, input) {
      whole();
      log.heldAtTank.push(await held());
      if (input.dry_run) { log.tank.push({ dry: true, endAsked: false, x: Number(input.x) }); return { ok: true, lacking: kit ? [] : ['30 more cannon-shell (you have 0, need 30)'], advice: kit ? 'go: about 300 seconds' : 'get what is lacking first' }; }
      await o.during?.[cleared]?.(board);
      const until = Date.now() + 1500; // the order watch looks every 500 ms
      while (!endWanted() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      log.tank.push({ dry: false, endAsked: endWanted(), x: Number(input.x) });
      cleared++;
      return { ok: true, cleared: true, killed: '1 spawners, 0 worms', shells_used: 4 };
    },
  };
  const hands = fakeHands().hands;
  const loop = new CombatLoop({
    agent: 'kit', role: () => board.combat(), note: (p) => board.noteCombat('kit', p), now: () => board.time(), alone: async () => !board.combatAside('kit'), bag: async () => String(whole()),
    look: async (): Promise<Scouted> => { const left = nests.slice(cleared); return { nests: left, own: [{ x: 0, y: 0, n: 3 }], polluted: left.map((n) => ({ cx: Math.floor(n.x / 32), cy: 0, p: 5 })), turrets: [], from: { x: 0, y: 0 } }; },
    tank: async (input, ordered) => (await callTool(tankNest, hands, input, { limitMs: 10_000, ...(ordered ? { ordered } : {}) })).result,
    chests: async () => '', say: async (t) => { log.said.push(t); }, event: (kind, fields) => board.noted('kit', kind, fields),
  });
  const ac = new AbortController(), end = now + o.stopAfterMs, chatFrom = now + (o.chatAfterMs ?? Infinity);
  let chatAnswered = false;
  let tick = 100;
  await runCharter({
    agent: 'kit', charter, memory: new Memory(), events: [], tracer: createTracer({ sink: () => {} }), clock: { tick: async () => (tick += 10) }, signal: ac.signal,
    team, combat: loop, stay: { chatWaiting: async () => !chatAnswered && now >= chatFrom, helpEveryMs: o.pressed ? 0 : 1e12, waitMs: 5000 },
    ...(o.pressed ? { science: async () => { log.science++; log.scienceAt.push(now - began); return { text: 'science job: feed the labs', done: async () => {} }; } } : {}),
    sleep: async (ms) => { log.waits.push(ms); now += Math.max(ms, 1000); await board.heartbeat('mira'); if (now >= end) ac.abort(new Error('over')); },
    orders: async () => (await board.orders('kit')).map((p) => `${p.id}: ${p.text}`),
    posted: async () => (await board.posted('kit')).map((p) => `${p.id}: ${p.text}`),
    orderEnded: async (id, claim, text) => { await board.orderTaskEnded(id, 'kit', claim, text); },
    runOne: async (goal) => {
      log.texts.push(goal);
      if (/A player said something in chat/.test(goal)) chatAnswered = true;
      const role = goal.startsWith('Combat role, yours alone');
      log.turns.push(role ? 'combat' : /Your task now is this order[^\n]*?(wave once|build the wall|URGENT come)/.exec(goal)?.[1] ?? `other: ${goal.slice(0, 80)}`);
      log.heldAtTurns.push(await held());
      if (role) { log.calls += o.steps; kit ||= o.kitAfterTurn; }
      return { kind: 'done', steps: o.steps, costUsd: 0, text: 'ok', claim: { status: 'done', reason: 'done' }, messages: [] } as any;
    },
  });
  return { log, board, held };
}

test('role on the board to cleared nests: one kit turn, the attack with no order, a plain order waits, the next target', async (c) => {
  const post = (text: string) => (board: Board) => board.postHuman('human:lead', 'kit', [text]);
  const r = await run(c, { kitAfterTurn: true, stopAfterMs: 10 * 60_000, steps: 3, during: [post('build the wall'), post('URGENT come home')] });
  assert.deepEqual(r.log.turns, ['wave once', 'combat', 'build the wall', 'URGENT come']);
  assert.deepEqual(r.log.heldAtTurns, [0, 0, 0, 0], 'the unit was given back before anything else, and none taken since');
  const gone = r.log.tank.filter((t) => !t.dry);
  assert.deepEqual(gone.map((t) => [t.x, t.endAsked]), [[100, false], [400, true]], 'a plain order does not end the attack, an URGENT one does');
  assert.deepEqual(r.log.said, ['Cleared the nest at 100, 0: 1 spawners, 0 worms destroyed, 4 shells.', 'Cleared the nest at 400, 0: 1 spawners, 0 worms destroyed, 4 shells.']);
  assert.equal(r.board.events().filter((e) => e.kind === 'assault' && e.cleared === true).length, 2);
});

test('an hour in which the kit never gets complete: at most 30 model calls of the role', async (c) => {
  const r = await run(c, { kitAfterTurn: false, stopAfterMs: 60 * 60_000, steps: 10 });
  assert.ok(r.log.calls > 0 && r.log.calls <= 30, `${r.log.calls} calls`);
  assert.ok(r.log.tank.every((t) => t.dry));
});

test('the first 3 minutes of a short kit with the timed wake always due and a science job waiting: neither is taken up, chat is answered', async (c) => {
  const r = await run(c, { kitAfterTurn: false, stopAfterMs: 3 * 60_000 - 1000, steps: 3, pressed: true, chatAfterMs: 60_000 });
  assert.equal(r.log.science, 0);
  const others = r.log.texts.filter((t) => !t.startsWith('Combat role, yours alone') && !t.includes('wave once'));
  assert.equal(others.length, 1, others.map((t) => t.slice(0, 200)).join(' | '));
  assert.match(others[0]!, /A player said something in chat/);
  assert.doesNotMatch(r.log.texts.join('\n'), /fuel the machines|do one useful thing|make the base better|build defence|science job/);
});

test('a kit nobody can get: after 3 minutes the holder works for the team, no wait is over 60 s; when the kit is brought its unit goes back and the attack starts', async (c) => {
  const r = await run(c, { kitAfterTurn: false, stopAfterMs: 20 * 60_000, steps: 3, kitAfterMs: 12 * 60_000 });
  const team = r.log.turns.findIndex((t) => t.startsWith('other'));
  assert.ok(team > 0 && r.log.heldAtTurns[team] === 1, JSON.stringify(r.log.turns.slice(0, 6)));
  assert.ok(Math.max(...r.log.waits) <= 60_000, `${Math.max(...r.log.waits)}`);
  const go = r.log.tank.findIndex((t) => !t.dry);
  assert.ok(go > 0 && r.log.heldAtTank[go] === 0, 'no unit is held while it attacks');
});

test('only a human line that names the holder counts as named', async () => {
  const named = (from: string, text: string) => Ears.prototype.named.call({ d: { me: 'kit', book: { heardUntil: 0 }, heard: async () => [{ kind: 'chat', from, text, tick: 1 }] }, isAgent: (n: string) => n === 'mira' } as unknown as Ears);
  assert.equal(await named('owner', 'Kit, come back'), true);
  assert.equal(await named('owner', 'nice work everyone'), false);
  assert.equal(await named('owner', 'the kitchen is done'), false);
  assert.equal(await named('mira', 'kit I have shells'), false);
});
