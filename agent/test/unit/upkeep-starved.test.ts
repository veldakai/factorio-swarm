// Unit: a plant whose boilers run out of fuel falls to one agent, however far off (upkeep.ts, trips.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boardBoilerTeam, STARVED_SILENT_MS, type BoilerTeam } from '../../src/upkeep.ts';
import { Board } from '../../src/board.ts';
import { Trips } from '../../src/trips.ts';
import { createTracer } from '../../src/trace.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { Player } from '../../../rig/src/player.ts';

type P = { x: number; y: number };
const PLANT: P = { x: 42, y: -58 };
const WHERE: Record<string, P> = { kit: { x: 272, y: -58 }, mira: { x: 42, y: 262 }, juno: { x: -458, y: -58 }, otto: { x: -718, y: -58 } };

async function rig() {
  const clock = { t: 1_000_000 };
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'starved-')), { now: () => clock.t });
  for (const [n, p] of Object.entries(WHERE)) await board.standing(n, { ...p, alive: true });
  const teams = Object.fromEntries(Object.keys(WHERE).map((n) => [n, boardBoilerTeam(board, n, async () => 1000)])) as Record<string, BoilerTeam>;
  const ask = async () => { const yes: string[] = []; for (const n of Object.keys(WHERE)) if (await teams[n]!.starved!(PLANT, WHERE[n]!)) yes.push(n); return yes; };
  return { clock, board, teams, ask };
}

test('four agents 230 to 760 tiles off: the plant falls to the nearest one alone; the next one once it refused', async () => {
  const r = await rig();
  assert.deepEqual(await r.ask(), ['kit']);
  assert.deepEqual(await r.ask(), ['kit']);
  await r.teams.kit!.passStarved!(PLANT);
  assert.deepEqual(await r.ask(), ['mira']);
});

test('the nearest in a laser strike or a fight is not taken; one that never asks is waited for only so long', async () => {
  const r = await rig();
  await r.board.strikes('kit', (book) => { book.list.push({ id: 's', by: 'kit', pid: 1, tick: 0, seen: book.now } as never); });
  await r.board.standing('mira', { ...WHERE.mira!, alive: true, fighting: true });
  assert.deepEqual(await r.ask(), ['juno']);
  const s = await rig();
  assert.equal(await s.teams.mira!.starved!(PLANT, WHERE.mira!), false);
  s.clock.t += STARVED_SILENT_MS;
  for (const [n, p] of Object.entries(WHERE)) await s.board.standing(n, { ...p, alive: true });
  assert.equal(await s.teams.mira!.starved!(PLANT, WHERE.mira!), true);
});

test('that the plant needs a belt is said once', async () => {
  const r = await rig();
  await r.teams.kit!.needsBelt!(PLANT, 1000);
  await r.teams.mira!.needsBelt!(PLANT, 2000);
  assert.equal((await r.board.list('juno')).messages.filter((m) => /needs a coal or solid fuel belt/.test(m.text)).length, 1);
});

test('the distance limits are lifted for the power trip it fell to, and for no other trip or plant with fuel', async () => {
  const walked: P[] = [];
  const c = { tick: 60_000, position: { x: 272, y: -58 }, health: 250, gun: 'submachine-gun', magazines: 90, spare: 0, armour: 'heavy-armor', alerts: [], enemies: [], turrets: [] } as unknown as Combat;
  const p = Object.assign(Object.create(Player.prototype), { name: 'a1', travel: async (to: P) => { walked.push(to); return { ok: true, position: to }; } }) as Player;
  const trips = new Trips({ agent: 'a1', tracer: createTracer({ sink: () => {} }), hands: {}, read: async () => structuredClone(c), orders: async () => ['p1: build at 272,-58'] });
  trips.guard(p);
  const go = (kind: string, mine?: boolean) => trips.run(kind, async () => { trips.long(mine); const r = await p.walkTo(PLANT); return r.ok ? 'there' : r.reason; });
  assert.match((await go('power')).value!, /230 tiles off \(60 at most\)/);
  assert.match((await go('power', false)).value!, /left to a nearer teammate/);
  assert.match((await go('fuel', true)).value!, /60 at most/);
  assert.equal((await go('power', true)).value, 'there');
  assert.equal(walked.length, 1);
});
