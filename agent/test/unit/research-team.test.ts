// Three agents, one board, one simulated hour: which research topic the team puts first, and what it says when none can run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { researchDuty, speedOf, supplyOf, AGAIN_MS, SAY_AGAIN_MS, SWITCH_MS } from '../../src/research-duty.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const RED = 'automation-science-pack', GREEN = 'logistic-science-pack', MIL = 'military-science-pack', BLUE = 'chemical-science-pack', PROD = 'production-science-pack';
const tech = (name: string, units: number, ...packs: string[]): Tech => ({ name, units, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const LABS = 29, STEP = 10_000, HOUR = 3_600_000, START = 1_000_000, AGENTS = ['juno', 'mira', 'pax'];

type Sim = {
  rates: (ms: number) => Record<string, number>;
  /** Packs lying in stock at the start, never used up in the count the agents see. */
  stock?: Record<string, number>;
  obey?: boolean;
  /** Looks at the technology screen fail until this time. */
  failUntil?: number;
  /** All three processes are started anew at this time. */
  restart?: number;
  /** At this time somebody puts the first queue back. */
  undo?: number;
};

async function hour(topics: Tech[], queue: string[], o: Sim) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), first = [...queue];
  let t = START, looks = 0, made = 0;
  const lying: Record<string, number> = {}, units: Record<string, number> = {}, done: string[] = [];
  const jobs: { at: number; by: string; text: string }[] = [];
  const of = (n: string) => topics.find((x) => x.name === n)!;
  const current = () => (queue[0] ? { name: queue[0], progress: (units[queue[0]] ?? 0) / of(queue[0]).units } : null);
  const view = (): ResearchView => ({ current: current(), queue: [...queue], researched: [...done], by_action: [], available: topics.filter((x) => !done.includes(x.name)) });
  const agent = (name: string) => {
    const board = new Board(dir, { now: () => t });
    return { name, duty: researchDuty({
      now: () => t, glance: async () => current(), view: async () => { if (t - START < (o.failUntil ?? 0)) return undefined; looks++; return view(); }, goals: async () => [], labs: async () => LABS,
      packs: async () => Object.keys(o.rates(t - START)), rates: async () => o.rates(t - START), stock: async () => ({ ...o.stock }),
      claim: (ms) => board.claimResearch(name, ms), record: (f) => board.researchRecord(f),
      stuck: async (s) => { const due = await board.holdPack(name, s, SAY_AGAIN_MS); if (due) await board.message(name, 'all', s!.line); return due; },
    }) };
  };
  try {
    let team = AGENTS.map(agent);
    for (; t < START + HOUR; t += STEP) {
      if (t - START === o.restart) team = AGENTS.map(agent);
      if (t - START === o.undo) queue.splice(0, queue.length, ...first);
      for (const a of team) {
        const text = await a.duty.job();
        if (!text) continue;
        jobs.push({ at: t - START, by: a.name, text });
        if (o.obey === false) continue;
        const names = [...text.matchAll(/^- (\S+)/gm)].map((m) => m[1]!);
        if (text.includes('first: true')) queue.splice(0, queue.length, ...names, ...queue.filter((n) => !names.includes(n)));
        else queue.push(...names.filter((n) => !queue.includes(n)).slice(0, 7 - queue.length));
      }
      for (const [p, r] of Object.entries(o.rates(t - START))) lying[p] = Math.min((lying[p] ?? 0) + r * STEP / 60_000, 200);
      const head = queue[0];
      if (!head) continue;
      const needs = Object.keys(of(head).packs);
      const n = Math.min(LABS * STEP / 30_000, ...needs.map((p) => (lying[p] ?? 0) + (o.stock?.[p] ?? 0)));
      for (const p of needs) lying[p] = Math.max(0, (lying[p] ?? 0) - n);
      units[head] = (units[head] ?? 0) + n;
      made += n;
      if (units[head]! >= of(head).units - 1e-6) { done.push(head); queue.shift(); }
    }
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as { messages: { text: string }[] };
    const lines = state.messages.map((m) => m.text).filter((x) => x.startsWith('research waits'));
    return { jobs, switches: jobs.filter((j) => j.text.includes('first: true')), looks, queue, done, lines, made };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const flat = (r: Record<string, number>) => () => r;
const military = tech('military-3', 2000, RED, GREEN, MIL), space = tech('productivity', 5000, RED, GREEN, PROD);

test('1: a topic with no packs made and military packs at 9 a minute: military is first within 2 minutes', async (ctx) => {
  const g = await hour([space, military], ['productivity'], { rates: flat({ [RED]: 58, [GREEN]: 58, [MIL]: 9, [PROD]: 0 }) });
  ctx.diagnostic(`first switch at ${g.switches[0]?.at! / 1000} s, switches ${g.switches.length}, looks ${g.looks}, units ${g.made}`);
  assert.ok(g.switches[0]!.at <= 2 * 60_000);
  assert.equal(g.switches.length, 1);
  assert.equal(g.queue[0], 'military-3');
});

test('2: military packs at 9 a minute and current, nothing faster open: no job, no line, the labs work on', async (ctx) => {
  const g = await hour([military, space, tech('military-4', 100, MIL)], ['military-3', 'military-4'], { rates: flat({ [RED]: 58, [GREEN]: 58, [MIL]: 9 }) });
  ctx.diagnostic(`jobs ${g.jobs.length}, lines ${g.lines.length}, looks ${g.looks}, units ${g.made}`);
  assert.deepEqual([g.jobs.length, g.lines.length], [0, 0]);
  assert.ok(g.made > 500);
});

test('3: two topics of about the same speed that go up and down: at most 1 switch in 10 minutes', async (ctx) => {
  const swing = (ms: number) => (Math.floor(ms / (4 * 60_000)) % 2 ? { [MIL]: 4, [BLUE]: 12 } : { [MIL]: 12, [BLUE]: 4 });
  const g = await hour([tech('m', 5000, MIL), tech('b', 5000, BLUE)], ['m', 'b'], { rates: swing });
  const at = g.switches.map((j) => j.at);
  ctx.diagnostic(`switches ${at.length} at ${at.map((a) => a / 1000)} s, looks ${g.looks}`);
  assert.ok(at.length >= 1);
  assert.ok(at.slice(1).every((a, i) => a - at[i]! >= SWITCH_MS), String(at));
});

test('4: a switch is respected by the others, also after a restart', async (ctx) => {
  const g = await hour([space, military], ['productivity'], { rates: flat({ [RED]: 58, [GREEN]: 58, [MIL]: 9, [PROD]: 1 }), restart: 3 * 60_000, undo: 3 * 60_000 });
  const at = g.switches.map((j) => j.at);
  ctx.diagnostic(`switches at ${at.map((a) => a / 1000)} s`);
  assert.equal(at.length, 2);
  assert.ok(at[1]! - at[0]! >= SWITCH_MS);
});

test('5: a job nobody carries out: at most 12 openings of the screen in the hour', async (ctx) => {
  const g = await hour([space, military], ['productivity', 'military-3'], { rates: flat({ [MIL]: 9, [RED]: 58, [GREEN]: 58 }), obey: false });
  ctx.diagnostic(`openings ${g.looks}, jobs ${g.jobs.length}`);
  assert.ok(g.jobs.length >= 2 && g.looks <= 12, String(g.looks));
});

test('5: a full queue or a failed look holds the first switch back at most 90 s', async (ctx) => {
  const topics = [space, military], rates = flat({ [MIL]: 9, [RED]: 58, [GREEN]: 58 });
  const at = async (queue: string[], failUntil: number) => (await hour(topics, queue, { rates, failUntil })).switches[0]!.at;
  const full = ['productivity', 'military-3'];
  const clean = await at(['productivity'], 0), queued = await at([...full], 0), failed = await at(full, 90_000);
  ctx.diagnostic(`first switch at ${clean / 1000} s, full queue ${queued / 1000} s, looks failing until 90 s: ${failed / 1000} s`);
  assert.ok(queued - clean <= AGAIN_MS);
  assert.ok(failed - 90_000 <= AGAIN_MS, String(failed)); // from the end of the failures
});

test('6: 6,400 red packs in stock and none made: one line every 20 minutes, and it does not ask for red', async (ctx) => {
  const g = await hour([tech('a', 100, RED, MIL), tech('b', 100, RED, MIL), tech('c', 100, RED, BLUE)], ['a', 'b'], { rates: flat({}), stock: { [RED]: 6400 } });
  ctx.diagnostic(`lines ${g.lines.length}: ${g.lines[0]}`);
  assert.equal(g.jobs.length, 0);
  assert.ok(g.lines.length >= 2 && g.lines.length <= HOUR / SAY_AGAIN_MS, String(g.lines.length));
  assert.match(g.lines[0]!, /no military or chemical science packs/);
  assert.doesNotMatch(g.lines[0]!, /automation|red/);
});

test('speed is what the scarcest pack allows; stock counts spread over 10 minutes', () => {
  const t: Tech = { ...tech('x', 100, RED), packs: { [RED]: 1, [MIL]: 2 } };
  assert.equal(speedOf(t, supplyOf({ [RED]: 9, [MIL]: 4 }, { [MIL]: 60 })), 5);
  assert.equal(speedOf(t, supplyOf({ [RED]: 9 }, {})), 0);
});
