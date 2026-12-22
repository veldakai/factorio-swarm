// Unit: the research job (when it is given, to whom, what it offers), the state line, and what ends a nearOnly tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGAIN_MS, closeAlarm, researchDuty, researchState, STUCK_MS, type DutyOptions } from '../../src/research-duty.ts';
import { callTool } from '../../src/loop.ts';
import { startResearch } from '../../src/tools.ts';
import type { ResearchView } from '../../../rig/src/research.ts';
import type { Combat } from '../../../rig/src/combat.ts';
import { fakeHands } from './helpers.ts';

const RED = 'automation-science-pack', GREEN = 'logistic-science-pack';
const tech = (name: string, packs: string[], unlocks: string[] = []) => ({ name, units: 40, seconds: 30, packs: Object.fromEntries(packs.map((p) => [p, 1])), progress: 0, unlocks });
const view = (queue: string[], available = [tech('automation-2', [RED, GREEN], ['assembling-machine-2']), tech('lubricant', [RED, GREEN, 'chemical-science-pack'])]): ResearchView =>
  ({ current: queue[0] ? { name: queue[0], progress: 0.4 } : null, queue, available, by_action: [], researched: [] });

const duty = (o: { queue: string[]; seen?: ResearchView } & Partial<Pick<DutyOptions, 'claim' | 'trouble'>>) => {
  let t = 0, looks = 0;
  const d = researchDuty({
    glance: async () => ({ current: view(o.queue).current, queue: o.queue }),
    view: async () => { looks++; return o.seen ?? view(o.queue); },
    packs: async () => [RED, GREEN], goals: async () => ['green science at 60 a minute'], now: () => t,
    ...(o.claim ? { claim: o.claim } : {}), ...(o.trouble ? { trouble: o.trouble } : {}),
  });
  return { d, wait: (ms: number) => { t += ms; }, looks: () => looks };
};

test('the state line says name, percent and how many wait, or LABS IDLE', () => {
  assert.equal(researchState({ current: { name: 'lamp', progress: 0.404 }, queue: ['lamp', 'radar'] }), 'Research: lamp 40%, 1 queued behind it.');
  assert.match(researchState({ current: null, queue: [] }), /LABS IDLE/);
});

test('idle labs and a queue about to end give the job, with what can be started with the packs made; two queued give none', async () => {
  for (const queue of [[], ['lamp']]) {
    const text = await duty({ queue }).d.job();
    assert.match(text!, queue.length ? /only 1 technology is in the research queue \(lamp\)/ : /labs stand idle/);
    assert.match(text!, /- automation-2 \(unlocks assembling-machine-2; 40 x automation \+ logistic\)/);
    assert.doesNotMatch(text!, /lubricant/);
    assert.match(text!, /green science at 60 a minute/);
  }
  const full = duty({ queue: ['lamp', 'radar'] });
  assert.equal(await full.d.job(), undefined);
  assert.equal(full.looks(), 0, 'no look at the screen');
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
  const busy = researchDuty({ glance: async () => ({ current: null, queue: [] }), view: async () => undefined, packs: async () => undefined, goals: async () => [] });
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
