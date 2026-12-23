// Three agents, one board, one game: what they do about a research topic that waits for a scarce pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { researchDuty, fed, LOOK_MS, SAY_AGAIN_MS, SHARE, FLOW_A_MINUTE } from '../../src/research-duty.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const RED = 'automation-science-pack', GREEN = 'logistic-science-pack', MIL = 'military-science-pack', BLUE = 'chemical-science-pack';
const tech = (name: string, units: number, ...packs: string[]): Tech => ({ name, units, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const LABS = 29, STEP = 10_000, HOUR = 3_600_000, AGENTS = ['juno', 'mira', 'pax'];
const made: Record<string, number> = { [RED]: 58, [GREEN]: 58, [MIL]: 3, [BLUE]: 1 };

async function hour(topics: Tech[], queue: string[], o: { obey?: boolean; rates?: Record<string, number> } = {}) {
  const rates = o.rates ?? made, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  let t = 1_000_000, looks = 0;
  const stock: Record<string, number> = {}, units: Record<string, number> = {}, done: string[] = [], jobs: { by: string; text: string }[] = [];
  const of = (n: string) => topics.find((x) => x.name === n)!;
  const current = () => (queue[0] ? { name: queue[0], progress: (units[queue[0]] ?? 0) / of(queue[0]).units } : null);
  const view = (): ResearchView => ({ current: current(), queue: [...queue], researched: [...done], by_action: [], available: topics.filter((x) => !done.includes(x.name)) });
  const agent = (name: string) => {
    const board = new Board(dir, { now: () => t });
    return { name, duty: researchDuty({
      now: () => t, glance: async () => current(), view: async () => { looks++; return view(); }, goals: async () => [], labs: async () => LABS,
      packs: async () => Object.keys(rates), rates: async () => rates, claim: (ms) => board.claimResearch(name, ms),
      switches: { read: () => board.researchSwitch(), turn: (k, ms) => board.researchTurn(k, ms), put: (to, behind) => board.putResearchFirst(name, to, behind) },
      stuck: async (s) => { const due = await board.holdPack(name, s, SAY_AGAIN_MS); if (due) await board.message(name, 'all', s!.line); return due; },
    }) };
  };
  try {
    const team = AGENTS.map(agent);
    for (const end = t + HOUR; t < end; t += STEP) {
      for (const a of team) {
        const text = await a.duty.job();
        if (!text) continue;
        jobs.push({ by: a.name, text });
        if (o.obey === false) continue;
        const names = [...text.matchAll(/^- (\S+)/gm)].map((m) => m[1]!);
        if (text.includes('first: true')) queue.splice(0, queue.length, ...names, ...queue.filter((n) => !names.includes(n)));
        else queue.push(...names.filter((n) => !queue.includes(n)).slice(0, 7 - queue.length));
      }
      for (const [p, r] of Object.entries(rates)) stock[p] = Math.min((stock[p] ?? 0) + r * STEP / 60_000, 200);
      const head = queue[0];
      if (!head) continue;
      const needs = Object.keys(of(head).packs);
      const n = Math.min(LABS * STEP / 30_000, ...needs.map((p) => stock[p]!));
      for (const p of needs) stock[p]! -= n;
      units[head] = (units[head] ?? 0) + n;
      if (units[head]! >= of(head).units - 1e-6) { done.push(head); queue.shift(); }
    }
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as { messages: { text: string }[] };
    return { jobs, switches: jobs.filter((j) => j.text.includes('first: true')), looks, queue, done, lines: state.messages.filter((m) => m.text.startsWith('research waits')).length };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('topics whose packs are made at 1 a minute are not put first', async (ctx) => {
  const g = await hour([tech('military-3', 2000, RED, GREEN, MIL), tech('lubricant', 100, RED, GREEN, BLUE), tech('rails', 100, BLUE)], ['military-3', 'lubricant']);
  ctx.diagnostic(`switches ${g.switches.length}, looks ${g.looks}, lines ${g.lines}`);
  assert.equal(g.switches.length, 0);
});

test('military packs at 3 a minute, two flowing topics: one switch, then military is resumed', async (ctx) => {
  const g = await hour([tech('military-3', 2000, RED, GREEN, MIL), tech('a', 300, RED, GREEN), tech('b', 300, RED, GREEN)], ['military-3']);
  ctx.diagnostic(`switches ${g.switches.length}, looks ${g.looks}, lines ${g.lines}, then ${g.queue}`);
  assert.equal(g.switches.length, 1);
  assert.deepEqual(g.done, ['a', 'b']);
  assert.equal(g.queue[0], 'military-3');
});

test('nothing flowing: one line for the whole team every 20 minutes', async (ctx) => {
  const g = await hour([tech('military-3', 2000, RED, MIL), tech('military-4', 100, MIL), tech('rails', 100, BLUE)], ['military-3', 'military-4']);
  ctx.diagnostic(`lines ${g.lines}, looks ${g.looks}`);
  assert.equal(g.jobs.length, 0);
  assert.ok(g.lines >= 2 && g.lines <= 3, String(g.lines));
});

test('a job nobody carries out: at most 12 openings of the screen', async (ctx) => {
  const g = await hour([tech('military-3', 2000, RED, GREEN, MIL), tech('a', 300, RED, GREEN), tech('b', 300, RED, GREEN)], ['military-3', 'a'], { obey: false });
  ctx.diagnostic(`openings ${g.looks}, jobs ${g.jobs.length}`);
  assert.ok(g.looks >= 2 && g.looks <= HOUR / LOOK_MS, String(g.looks));
});

test('a new process reads the switch from the board: nothing is put first again within 10 minutes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  let t = 1_000_000, looks = 0;
  try {
    await new Board(dir, { now: () => t }).putResearchFirst('juno', ['a'], 'military-3');
    const board = new Board(dir, { now: () => t });
    const current = { name: 'military-3', progress: 0.1 };
    const duty = researchDuty({
      now: () => t, glance: async () => current, goals: async () => [], packs: async () => [RED], rates: async () => made, labs: async () => LABS,
      view: async () => { looks++; return { current, queue: ['military-3', 'a'], researched: [], by_action: [], available: [tech('military-3', 2000, MIL), tech('a', 300, RED)] }; },
      switches: { read: () => board.researchSwitch(), turn: (k, ms) => board.researchTurn(k, ms), put: (to, behind) => board.putResearchFirst('mira', to, behind) },
    });
    const jobs: string[] = [];
    for (; t < 1_000_000 + 9 * 60_000; t += STEP) { const j = await duty.job(); if (j) jobs.push(j); }
    assert.deepEqual(jobs, []);
    assert.ok(looks <= 2, String(looks));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a pack flows from its share on; the labs\' supply stands in when it covers the topic', () => {
  const t = tech('x', 100, RED), least = SHARE * LABS * 60 / 30;
  assert.equal(fed(t, { [RED]: least }, LABS, {}, []), true);
  assert.equal(fed(t, { [RED]: least - 0.1 }, LABS, {}, []), false);
  assert.equal(fed(t, { [RED]: FLOW_A_MINUTE }, undefined, {}, []), true);
  assert.equal(fed(t, {}, LABS, { [RED]: 100 }, [RED]), true);
  assert.equal(fed(t, {}, LABS, { [RED]: 99 }, []), false);
});
