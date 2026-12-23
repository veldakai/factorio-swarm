// The research job that puts a topic with flowing packs first while the current one waits for a scarce pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import { researchDuty, SAY_AGAIN_MS, SWITCH_MS, type DutyOptions, type Stuck } from '../../src/research-duty.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const RED = 'automation-science-pack', GREEN = 'logistic-science-pack', MIL = 'military-science-pack';
const tech = (name: string, units: number, ...packs: string[]): Tech => ({ name, units, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const LABS = 29, STEP = 10_000, HOUR = 3_600_000;

/** A game where the labs use a pack as fast as they can, except military packs, made at 3 a minute. */
function game(topics: Tech[], queue: string[], extra: Partial<DutyOptions> = {}) {
  let t = 0, stock = 0, idleMs = 0, looks = 0, checkMs = 0, checks = 0;
  const units = new Map<string, number>(), done: string[] = [], jobs: { at: number; text: string }[] = [], said: (Stuck | undefined)[] = [];
  const of = (n: string) => topics.find((x) => x.name === n)!;
  const current = () => (queue[0] ? { name: queue[0], progress: (units.get(queue[0]) ?? 0) / of(queue[0]).units } : null);
  const view = (): ResearchView => ({ current: current(), queue: [...queue], researched: [...done], by_action: [], available: topics.filter((x) => !done.includes(x.name)) });
  const duty = researchDuty({
    now: () => t, glance: async () => current(), view: async () => { looks++; return view(); }, goals: async () => [], labs: async () => LABS,
    packs: async () => [RED, GREEN, MIL], rates: async () => ({ [RED]: 58, [GREEN]: 58, [MIL]: 3 }), stuck: async (s) => { if (s) said.push(s); return !!s; }, ...extra,
  });
  const run = async (ms: number, obey = true) => {
    for (const end = t + ms; t < end; t += STEP) {
      const t0 = performance.now();
      const text = await duty.job();
      if (text) jobs.push({ at: t, text }); else { checkMs += performance.now() - t0; checks++; }
      // The model turn does what the job says: names in the offered order, ahead with first: true.
      if (text && obey) {
        const names = [...text.matchAll(/^- (\S+)/gm)].map((m) => m[1]!);
        if (text.includes('first: true')) queue.splice(0, queue.length, ...names, ...queue.filter((n) => !names.includes(n)));
        else queue.push(...names.filter((n) => !queue.includes(n)).slice(0, 7 - queue.length));
      }
      // One step of the labs: a unit per lab each 30 s, military topics only as far as their packs last.
      if (stock >= 0) stock += 3 * STEP / 60_000;
      const head = queue[0];
      if (!head) { idleMs += STEP; continue; }
      let n = LABS * STEP / 30_000;
      if (of(head).packs[MIL]) { if (stock < n / 2) idleMs += STEP; n = Math.min(n, stock); stock -= n; }
      units.set(head, (units.get(head) ?? 0) + n);
      if (units.get(head)! >= of(head).units) { done.push(head); queue.shift(); }
    }
  };
  return { run, stop: () => { stock = -1e9; }, jobs, said, queue, view, done, idle: () => idleMs, looks: () => looks, check: () => checkMs / checks };
}

const military = tech('military-3', 2000, RED, GREEN, MIL);
const others = Array.from({ length: 30 }, (_, i) => tech(`braking-force-${i + 2}`, 200 + i, RED, GREEN));

test('a simulated hour with military packs at 3 a minute: labs idle under 3 minutes, at most 8 jobs', async (ctx) => {
  const g = game([military, ...others, tech('military-4', 100, RED, MIL)], ['military-3']);
  await g.run(HOUR);
  ctx.diagnostic(`jobs (model turns) ${g.jobs.length}, labs idle ${g.idle() / 60_000} min, looks ${g.looks()}, a step without a job ${g.check().toFixed(3)} ms`);
  assert.ok(g.idle() < 3 * 60_000, `idle ${g.idle()}`);
  assert.ok(g.jobs.length >= 1 && g.jobs.length <= 8, `jobs ${g.jobs.length}`);
  assert.ok(g.check() < 5);
  const ahead = g.jobs.filter((j) => j.text.includes('first: true'));
  assert.match(ahead[0]!.text, /short of military science packs \(about 3 made a minute\)/);
  assert.match(ahead[0]!.text, /first: true \(military-3 stays queued behind them\)/);
  assert.ok(ahead.every((j) => !j.text.includes('- military')));
  assert.equal(g.queue.includes('military-3') || g.done.includes('military-3'), true);
});

test('no second switch within 10 minutes, also when the first was not carried out', async () => {
  const g = game([military, ...others], ['military-3', 'braking-force-2']);
  await g.run(HOUR / 2, false);
  const at = g.jobs.filter((j) => j.text.includes('first: true')).map((j) => j.at);
  assert.ok(at.length >= 2);
  assert.ok(at.slice(1).every((a, i) => a - at[i]! >= SWITCH_MS), String(at));
});

test('the current research stands at speed 0: the next switch needs no 10 minutes', async () => {
  let mil = 3;
  const h = game([military, tech('a', 100, RED), tech('b', 100, RED)], ['military-3'], { rates: async () => ({ [RED]: 58, [MIL]: mil }) });
  await h.run(150_000);
  mil = 0; // nothing feeds the labs any more
  h.stop();
  h.queue.splice(0, h.queue.length, 'military-3'); h.done.push('a');
  await h.run(3 * 60_000);
  assert.equal(h.jobs.filter((j) => j.text.includes('first: true')).length, 2);
});

test('every open topic needs the scarce pack: no job, one line at most every 20 minutes naming the pack', async () => {
  const g = game([military, tech('military-4', 100, MIL), tech('military-5', 100, MIL)], ['military-3', 'military-4'], { rates: async () => ({ [RED]: 58, [GREEN]: 58 }) });
  await g.run(HOUR);
  assert.equal(g.jobs.length, 0);
  assert.ok(g.said.length >= 2 && g.said.length <= HOUR / SAY_AGAIN_MS, String(g.said.length));
  assert.equal(g.said[0]!.pack, MIL);
  assert.match(g.said[0]!.line, /no military science packs made lately or in stock, make them/);
});

test('a research goal: nothing off the way to it is put first', async () => {
  const topics = [military, ...others];
  const goal = { name: 'tank', known: true, researched: false, chain: [{ name: 'military-3', prerequisites: [], packs: {}, units: 1 }, { name: 'braking-force-5', prerequisites: [], packs: {}, units: 1 }] };
  const base = game(topics, ['military-3', 'braking-force-2']);
  const g = game(topics, ['military-3', 'braking-force-2'], { view: async () => ({ ...base.view(), goal }) });
  await g.run(150_000, false);
  assert.deepEqual([...g.jobs[0]!.text.matchAll(/^- (\S+)/gm)].map((m) => m[1]), ['braking-force-5']);
});

test('slow with every pack made plentifully (power): no job', async () => {
  const g = game([military, ...others], ['military-3', 'braking-force-2'], { rates: async () => ({ [RED]: 58, [GREEN]: 58, [MIL]: 58 }), glance: async () => ({ name: 'military-3', progress: 0.1 }) });
  await g.run(10 * 60_000);
  assert.equal(g.jobs.length, 0);
});
