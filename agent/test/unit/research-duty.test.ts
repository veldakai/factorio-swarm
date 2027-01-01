// Unit: the research job (when it is given, to whom, what it offers), the state line, and what ends a nearOnly tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGAIN_MS, closeAlarm, LAND_MS, researchDuty, researchState, SAY_AGAIN_MS, STUCK_MS, type DutyOptions } from '../../src/research-duty.ts';
import { callTool } from '../../src/loop.ts';
import { startResearch } from '../../src/tools.ts';
import type { ResearchView } from '../../../rig/src/research.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { fakeHands } from './helpers.ts';
import { Board } from '../../src/board.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RED = 'automation-science-pack', GREEN = 'logistic-science-pack';
const tech = (name: string, packs: string[], unlocks: string[] = []) => ({ name, units: 40, seconds: 30, packs: Object.fromEntries(packs.map((p) => [p, 1])), progress: 0, unlocks });
const view = (queue: string[], available = [tech('automation-2', [RED, GREEN], ['assembling-machine-2']), tech('lubricant', [RED, GREEN, 'chemical-science-pack'])]): ResearchView =>
  ({ current: queue[0] ? { name: queue[0], progress: 0.4 } : null, queue, available, by_action: [], researched: [] });

const duty = (o: { queue: string[]; seen?: ResearchView } & Partial<Pick<DutyOptions, 'claim' | 'trouble'>>) => {
  let t = 0, looks = 0;
  const d = researchDuty({
    glance: async () => view(o.queue).current,
    view: async () => { looks++; return o.seen ?? view(o.queue); },
    packs: async () => [RED, GREEN], goals: async () => ['green science at 60 a minute'], now: () => t,
    ...(o.claim ? { claim: o.claim } : {}), ...(o.trouble ? { trouble: o.trouble } : {}),
  });
  return { d, wait: (ms: number) => { t += ms; }, looks: () => looks };
};

test('the state line says name, percent and how many wait, or LABS IDLE', () => {
  assert.equal(researchState({ name: 'lamp', progress: 0.404 }, undefined), 'Research: lamp 40%.');
  assert.equal(researchState({ name: 'lamp', progress: 0.404 }, ['lamp', 'radar']), 'Research: lamp 40%, 1 queued behind it.');
  assert.match(researchState(null, []), /LABS IDLE/);
});

test('idle labs and a queue about to end give the job, with what can be started with the packs made; two queued give none', async () => {
  for (const queue of [[], ['lamp']]) {
    const text = await duty({ queue }).d.job();
    assert.match(text!, queue.length ? /only 1 technology is in the research queue \(lamp\)/ : /labs stand idle/);
    assert.match(text!, /- automation-2 \(unlocks assembling-machine-2; 40 x automation \+ logistic\)/);
    assert.doesNotMatch(text!, /lubricant/);
    assert.match(text!, /Startable now with the science packs to be had \(automation, logistic\):/);
    assert.doesNotMatch(text!, /being made/);
    assert.match(text!, /green science at 60 a minute/);
  }
  const full = duty({ queue: ['lamp', 'radar'] });
  assert.equal(await full.d.job(), undefined);
  full.wait(AGAIN_MS);
  assert.equal(await full.d.job(), undefined);
  assert.equal(full.looks(), 1, 'the queue is remembered from the one look');
  assert.equal(await full.d.line(), 'Research: lamp 40%, 1 queued behind it.');
});

test('one agent of the team: a taken claim means no look and no job', async () => {
  const d = duty({ queue: [], claim: async () => false });
  assert.equal(await d.d.job(), undefined);
  assert.equal(d.looks(), 0);
});

test('the job comes again after AGAIN_MS, and only after STUCK_MS when nothing can be started', async () => {
  const d = duty({ queue: [] });
  assert.ok(await d.d.job());
  d.wait(AGAIN_MS - 1); assert.equal(await d.d.job(), undefined);
  d.wait(1); assert.ok(await d.d.job());
  const stuck = duty({ queue: [], seen: view([], []) });
  assert.match((await stuck.d.job())!, /Nothing can be started/);
  stuck.wait(STUCK_MS - 1); assert.equal(await stuck.d.job(), undefined);
  stuck.wait(1); assert.ok(await stuck.d.job());
});

test('no job in a fight or when the screen cannot be looked at or read', async () => {
  assert.equal(await duty({ queue: [], trouble: () => true }).d.job(), undefined);
  const busy = researchDuty({ glance: async () => null, view: async () => undefined, packs: async () => undefined, goals: async () => [] });
  assert.equal(await busy.job(), undefined);
  const broken = researchDuty({ glance: async () => { throw new Error('dead'); }, view: async () => view([]), packs: async () => undefined, goals: async () => [] });
  assert.equal(await broken.job(), undefined);
  assert.equal(await broken.line(), undefined);
});

const combat = (distance: number | null, health = 250): Combat => ({ health, enemies: distance === null ? [] : [{ distance }] }) as unknown as Combat;

test('closeAlarm: an enemy at 25 tiles or a hit; not one farther away', async () => {
  let c = combat(26), t = 0;
  const alarm = closeAlarm(async () => c, () => (t += 1000))();
  assert.equal(await alarm(), false);
  c = combat(25);
  assert.equal(await alarm(), true);
  const hit = closeAlarm(async () => c, () => (t += 1000))();
  c = combat(null); assert.equal(await hit(), false);
  c = combat(null, 200); assert.equal(await hit(), true);
});

test('start_research is not ended by the defence alarm (a call far away) when near is given; it is when an enemy is close', async () => {
  const defence = { alarm: async () => true, defend: async () => {} } as never;
  const slow = { startResearch: async () => { await new Promise((r) => setTimeout(r, 1200)); return { ok: true }; } };
  const far = await callTool(startResearch, fakeHands({}, slow).hands, { names: ['lamp'] }, { limitMs: 5000, defence, near: () => async () => false });
  assert.equal(far.why, undefined);
  const near = await callTool(startResearch, fakeHands({}, slow).hands, { names: ['lamp'] }, { limitMs: 5000, defence, near: () => async () => true });
  assert.equal(near.why, 'alarm');
});

/** Three agents over one board for an hour, a step every 10 s, each on a fuel round between its steps. */
async function teamHour(seen: ResearchView) {
  let t = 0;
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'research-board-')), { now: () => t });
  const jobs: { agent: string; at: number }[] = [];
  const team = ['ada', 'bo', 'cy'].map((agent) => ({ agent, duty: researchDuty({
    glance: async () => seen.current, view: async () => seen, packs: async () => [RED, GREEN], goals: async () => [],
    claim: (ms) => board.claimResearch(agent, ms), now: () => t,
  }) }));
  for (; t < 60 * 60_000; t += 10_000) {
    for (const a of team) {
      await board.claimFuel(a.agent, [`drill-${a.agent}`], 60_000);
      if (await a.duty.job()) jobs.push({ agent: a.agent, at: t });
      await board.endFuel(a.agent, []);
    }
  }
  return jobs;
}
const gaps = (jobs: { at: number }[]) => jobs.slice(1).map((j, i) => j.at - jobs[i].at);

test('a simulated hour, three agents with fuel rounds: one agent holds the job, a fuel round does not free it', async () => {
  const jobs = await teamHour(view([]));
  assert.equal(jobs.length, 60 * 60_000 / AGAIN_MS);
  assert.ok(gaps(jobs).every((g) => g >= AGAIN_MS));
});

test('a simulated hour, three agents, nothing to start: the team gets the job every 5 minutes, not each agent', async () => {
  const jobs = await teamHour(view([], []));
  assert.equal(jobs.length, 12);
  assert.ok(gaps(jobs).every((g) => g >= STUCK_MS));
});

test('technologies finished by an action are named also when something can be started', async () => {
  const text = await duty({ queue: [], seen: { ...view([]), by_action: [{ name: 'oil-processing', trigger: 'mine-entity crude-oil' }] } }).d.job();
  assert.match(text!, /automation-2/);
  assert.match(text!, /oil-processing \(mine-entity crude-oil\)/);
});

test('a restart with no pack seen and none noted: the job is given, not held as if no pack were made', async () => {
  const d = researchDuty({ glance: async () => null, view: async () => view([]), goals: async () => [], packs: async () => [], known: async () => [] });
  assert.match((await d.job())!, /labs stand idle[^]*automation-2/);
});

test('store 0: no switch while a lab holds the pack, a switch when no lab holds it', async () => {
  const BLUE = 'chemical-science-pack';
  // 5000 units, so that 1% per look is a fast pace: only the empty store can ask for a switch
  const topics = [tech('carbon-fiber', [RED, BLUE]), tech('steel-axe', [RED])].map((x) => ({ ...x, units: 5000 }));
  for (const held of [true, false]) {
    let t = 1_000_000_000, progress = 0.5;
    const queue = topics.map((x) => x.name), puts: string[] = [];
    const rec: Parameters<Parameters<NonNullable<DutyOptions['record']>>[0]>[0] = { topics, labs: { '1,1': { tick: 1, items: held ? { [BLUE]: 477 } : { [BLUE]: 0 } } } };
    const d = researchDuty({ now: () => t, record: async (f) => f(rec), glance: async () => ({ name: queue[0]!, progress }), goals: async () => [], packs: async () => [RED, BLUE], rates: async () => ({ [RED]: 75 }), labs: async () => 29,
      view: async () => ({ current: { name: queue[0]!, progress }, queue: [...queue], researched: [], by_action: [], available: topics }),
      store: async () => ({ [BLUE]: 0 }),
      start: async (name) => { puts.push(name); queue.splice(0, queue.length, name, ...queue.filter((n) => n !== name)); return { ok: true, queue: [...queue] }; } });
    for (let i = 0; i < 3; i++) { await d.job(); t += 30_000; progress += 0.01; }
    assert.deepEqual(puts, held ? [] : ['steel-axe'], `held: ${held}`);
  }
});

const AGRI = 'agricultural-science-pack', SPACE = 'space-science-pack';

/** mining runs while carbon-fiber is an ordered wish kept for want of agricultural packs; `landed` is what the robot networks hold. */
function wishGame(o: { labs?: number; gain?: number; inLabs?: number; needs?: string[]; fail?: 'rates' | 'start' | 'read' | 'store'; lacking?: string } = {}) {
  const rec: Parameters<Parameters<NonNullable<DutyOptions['record']>>[0]>[0] = { labs: { '1,1': { tick: 1, items: { [AGRI]: o.inLabs ?? 0 } } } };
  if (o.lacking) rec.labs = Object.fromEntries([0, 1, 2].map((i) => [`${i},1`, { tick: 1, items: { [AGRI]: 1, [SPACE]: 1, ...(i ? {} : { [o.lacking!]: 1 }) } }]));
  let blind = false;
  const missed: string[] = [], said: { at: number; pack: string; line: string }[] = [], opened: number[] = [];
  let t = 0, landed = 0, progress = 0.1, jobs = 0, views = 0;
  const looks: number[] = [], starts: number[] = [], queue = ['mining', 'carbon-fiber'];
  const topics = [tech('mining', [SPACE]), tech('carbon-fiber', o.needs ?? [SPACE, AGRI])].map((x) => ({ ...x, units: 1000 }));
  const d = researchDuty({
    now: () => t, record: async (f) => f(rec), labs: async () => o.labs ?? 4, goals: async () => [], packs: async () => [SPACE, AGRI],
    glance: async () => ({ name: queue[0]!, progress }),
    view: async () => { views++; return { current: { name: queue[0]!, progress }, queue: [...queue], available: topics, by_action: [], researched: [] }; },
    rates: async () => (o.fail === 'rates' ? undefined : { [SPACE]: 60 }),
    store: async () => { if (o.fail === 'store') throw new Error('unreadable'); return { [AGRI]: 0 }; }, // the team's reading is from before the landing
    stuck: async (s) => { if (s) said.push({ at: t, pack: s.pack, line: s.line }); return !!s; },
    wishes: async () => ({ names: ['carbon-fiber'], at: 1, ordered: ['carbon-fiber'] }),
    arrived: async () => {
      looks.push(t);
      if (blind) return undefined; // the screen is not free: nothing opens
      opened.push(t);
      return o.fail === 'read' ? null : { [AGRI]: landed };
    },
    missed: (why) => { missed.push(why); },
    start: async (name) => { if (o.fail === 'start') return undefined; starts.push(t); queue.splice(queue.indexOf(name), 1); queue.unshift(name); progress = 0.1; return { ok: true, queue: [...queue] }; },
  });
  const run = async (ms: number) => {
    for (const end = t + ms; t < end; t += 10_000) {
      if (await d.job()) jobs++;
      if (queue[0] === 'mining') progress += 0.005;
      else if (landed > 0) progress += o.gain ?? 0.005;
    }
  };
  return { run, missed, said, opened, blind: (v: boolean) => { blind = v; }, land: (n: number) => { landed = n; }, queue, looks, starts, jobs: () => jobs, views: () => views, now: () => t };
}

test('a kept wish for a pack that spoils: packs in the robot networks put it first within one look; used up, the stand-in moves on', async () => {
  const g = wishGame();
  await g.run(5 * LAND_MS);
  assert.equal(g.queue[0], 'mining');
  const at = g.now();
  g.land(1000);
  await g.run(LAND_MS);
  assert.equal(g.queue[0], 'carbon-fiber');
  assert.equal(g.starts.length, 1);
  assert.ok(g.starts[0]! - at <= LAND_MS);
  await g.run(5 * 60_000);
  assert.equal(g.starts.length, 1, 'the store reading of before the landing does not move it off');
  g.land(0);
  await g.run(5 * 60_000);
  assert.equal(g.queue[0], 'mining');
  assert.equal(g.starts.length, 2);
  g.land(800); // the next load, right after the switch: no wait
  await g.run(LAND_MS);
  assert.equal(g.queue[0], 'carbon-fiber');
});

test('a refused look does not use up the minute: tried again at every turn, and reported', async () => {
  const g = wishGame();
  await g.run(LAND_MS);
  assert.deepEqual(g.missed, [], 'a look that finds nothing new is no miss');
  await g.run(LAND_MS - 10_000);
  g.blind(true); g.land(900);
  const looked = g.looks.length;
  await g.run(2 * LAND_MS);
  assert.ok(g.looks.length - looked >= 6, 'tried each turn, not once a minute');
  assert.equal(g.missed.length, g.looks.length - looked);
  assert.equal(g.missed[0], 'store not looked at');
  g.blind(false);
  await g.run(10_000);
  assert.equal(g.queue[0], 'carbon-fiber');
});

test('a look that opened the map and then failed uses up the minute', async () => {
  const MIL = 'military-science-pack';
  for (const fail of ['rates', 'start', 'read', 'store'] as const) {
    const g = wishGame({ fail, ...(fail === 'rates' ? { needs: [SPACE, AGRI, MIL] } : {}) });
    g.land(500);
    await g.run(10 * LAND_MS);
    assert.ok(g.opened.length >= 9, fail);
    assert.ok(g.opened.every((at, i) => !i || at - g.opened[i - 1]! >= LAND_MS), fail);
  }
});

test('held and hardly moving with the packs used up: released within 5 minutes, whatever the lab records say', async () => {
  const g = wishGame({ inLabs: 5, gain: 0 });
  g.land(500);
  await g.run(10 * LAND_MS);
  assert.equal(g.queue[0], 'carbon-fiber');
  g.land(20); // 20 are none
  await g.run(5 * 60_000);
  assert.equal(g.queue[0], 'mining');
  await g.run(20 * 60_000);
  assert.equal(g.queue[0], 'mining', 'the stale records do not bring it back');
  g.land(21);
  await g.run(LAND_MS);
  assert.equal(g.queue[0], 'carbon-fiber', 'more landed');
});

test('held and hardly moving with the packs there: the pack the labs lack is said, once in SAY_AGAIN_MS', async () => {
  const MIL = 'military-science-pack';
  const g = wishGame({ needs: [AGRI, SPACE, MIL], gain: 0, lacking: MIL });
  g.land(21);
  await g.run(SAY_AGAIN_MS - LAND_MS);
  assert.deepEqual([g.queue[0], g.said.length], ['carbon-fiber', 1]);
  assert.equal(g.said[0]!.pack, MIL);
  assert.equal(g.said[0]!.line, 'research waits: carbon-fiber hardly moves while spoiling packs wait: too few military science packs reach the labs, bring or make more');
  await g.run(SAY_AGAIN_MS);
  assert.equal(g.said.length, 2);
  assert.ok(g.said[1]!.at - g.said[0]!.at >= SAY_AGAIN_MS);
});

test('packs that never come: one look a minute at most, over an hour, and nothing else', async () => {
  const g = wishGame();
  await g.run(60 * 60_000);
  assert.equal(g.looks.length, 60);
  assert.ok(g.looks.every((at, i) => !i || at - g.looks[i - 1]! >= LAND_MS));
  assert.deepEqual([g.starts.length, g.jobs()], [0, 0]);
  assert.ok(g.views() <= 1); // the queue's first look, as before
});

test('first and only a few labs at work: 10 minutes on, it is still first; packs used up, the stand-in moves on', async () => {
  for (const gain of [0.00087, 0]) { // 5 of 29 labs of 1000 units of 30 s, and none at all
    const g = wishGame({ labs: 29, gain });
    g.land(436);
    await g.run(LAND_MS);
    assert.equal(g.queue[0], 'carbon-fiber');
    await g.run(10 * 60_000);
    assert.deepEqual([g.queue[0], g.starts.length], ['carbon-fiber', 1], `gain ${gain}`);
    g.land(0);
    await g.run(5 * 60_000);
    assert.equal(g.queue[0], 'mining');
  }
});

test('packs that lie there and are moved off by somebody: first again within a minute', async () => {
  const g = wishGame();
  g.land(500);
  await g.run(LAND_MS);
  g.queue.reverse();
  await g.run(LAND_MS);
  assert.deepEqual([g.queue[0], g.starts.length], ['carbon-fiber', 2]);
});

test('20 packs in the networks are none; any in a lab count', async () => {
  const few = wishGame();
  few.land(20);
  await few.run(5 * LAND_MS);
  assert.equal(few.queue[0], 'mining');
  const inLab = wishGame({ inLabs: 1 });
  await inLab.run(2 * LAND_MS);
  assert.equal(inLab.queue[0], 'carbon-fiber');
});

test('a queued research that lacks another pack is not put first', async () => {
  const g = wishGame({ needs: [SPACE, AGRI, 'production-science-pack'] });
  g.land(500);
  await g.run(5 * LAND_MS);
  assert.deepEqual([g.queue[0], g.starts.length], ['mining', 0]);
});
