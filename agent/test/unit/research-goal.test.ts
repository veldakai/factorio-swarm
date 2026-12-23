// Unit: a research goal a human posted on the board narrows the research job to what is on the way to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { researchDuty, researchGoal, researchJob } from '../../src/research-duty.ts';
import { startResearch } from '../../src/tools.ts';
import { Board, type Plan } from '../../src/board.ts';
import type { ResearchView } from '../../../rig/src/research.ts';
import { fakeHands } from './helpers.ts';

const RED = 'automation-science-pack', BLUE = 'chemical-science-pack';
const plan = (by: string, text: string, at: number) => ({ id: 'p' + at, by, text, at }) as Plan;
const way = (name: string, prerequisites: string[], packs = [RED], trigger?: string) => ({ name, prerequisites, packs: Object.fromEntries(packs.map((p) => [p, 1])), units: 10, ...(trigger ? { trigger } : {}), unlocks: [] });
const view = (queue: string[], chain = [way('alpha', []), way('bravo', ['alpha']), way('silo', ['bravo'])]): ResearchView => ({
  current: null, queue, by_action: [], researched: [],
  available: [{ name: 'laser', units: 1, seconds: 1, packs: { [RED]: 1 }, progress: 0, unlocks: [] }],
  goal: { name: 'silo', known: true, researched: false, chain },
});

test('the goal is what the newest plan or order of a human says, not what an agent says', () => {
  assert.equal(researchGoal([plan('human:ann', 'research goal: rocket-silo', 1), plan('bob', 'research goal laser', 3)]), 'rocket-silo');
  assert.equal(researchGoal([plan('human:ann', 'research goal rocket-silo', 1), plan('human:ann', 'NOW: Research goal electric-engine.', 2), plan('human:ann', 'build a mall', 3)]), 'electric-engine');
  assert.equal(researchGoal([plan('human:ann', 'build a mall', 1)]), undefined);
});

test('with a goal the job offers only what is on the way to it, in order, with first when others stand in the queue', () => {
  const job = researchJob(view(['laser']), [RED], [])!;
  assert.equal(job.startable, 3);
  assert.match(job.text, /research goal is silo[\s\S]*with first: true[\s\S]*- alpha[\s\S]*- bravo[\s\S]*- silo/);
  assert.doesNotMatch(job.text, /- laser/);
});

test('packs not made cut the way there; a queued way gives no job; a researched goal gives the usual job', () => {
  const blue = researchJob(view([], [way('alpha', []), way('bravo', ['alpha'], [BLUE]), way('silo', ['bravo'])]), [RED], [])!;
  assert.equal(blue.startable, 1);
  assert.doesNotMatch(blue.text, /- (bravo|silo)/);
  assert.equal(researchJob(view(['alpha', 'bravo', 'silo']), [RED], []), undefined);
  const done = view([]);
  done.goal = { name: 'silo', known: true, researched: true, chain: [] };
  assert.match(researchJob(done, [RED], [])!.text, /- laser/);
});

test('the duty asks the screen for the goal', async () => {
  let asked: string | undefined;
  const d = researchDuty({ glance: async () => null, packs: async () => [RED], goals: async () => [], goal: async () => 'silo', view: async (g) => { asked = g; return view([]); } });
  assert.match((await d.job())!, /research goal is silo/);
  assert.equal(asked, 'silo');
});

test('start_research passes first on to the screen', async () => {
  const seen: unknown[] = [];
  const { hands } = fakeHands({}, { startResearch: async (...a: unknown[]) => { seen.push(a); return { ok: true }; } });
  await startResearch.run(hands, { names: ['silo'], first: true });
  await startResearch.run(hands, { names: ['silo'] });
  assert.deepEqual(seen, [[['silo'], { first: true }], [['silo']]]);
});

test('the goal may be said with is, to, a colon or quotes; one from an order outlives it; an unknown one is answered at its first look', async () => {
  for (const said of ['research goal is rocket-silo', 'research goal to rocket-silo.', 'Research goal: "rocket-silo"', "research goal is: 'rocket-silo'"]) assert.equal(researchGoal([plan('human:ann', said, 1)]), 'rocket-silo', said);
  let t = 1000;
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'goal-')), { now: () => t++ });
  const posted = await board.addPlan('human:ann', 'NOW: research goal is rocket-silo');
  assert.ok(posted.ok);
  await board.removePlan('human:ann', posted.plan.id);
  assert.equal(await board.researchGoal(), 'rocket-silo');
  await board.addPlan('human:ann', 'research goal laser');
  assert.equal(await board.researchGoal(), 'laser');
  const told: string[] = [];
  const unknown = { ...view(['a', 'b']), goal: { name: 'sillo', known: false, researched: false, chain: [] } };
  const d = researchDuty({ glance: async () => ({ name: 'a', progress: 0 }), packs: async () => [RED], goals: async () => [], goal: async () => 'sillo', view: async () => unknown,
    unknownGoal: async (n) => { if (await board.tellUnknownGoal(n)) told.push(n); } });
  await d.job(); // a full queue: looked at all the same
  assert.deepEqual(told, ['sillo']);
  assert.equal(await board.tellUnknownGoal('sillo'), false);
});
