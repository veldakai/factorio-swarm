// "No research left with these packs": the line, how often it is said, the step it gives science, and the hold on a name not found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NAME_HOLD_MS, SAY_AGAIN_MS, STUCK_MS, researchDuty, stuckOn, withResearchHold } from '../../src/research-duty.ts';
import { science } from '../../src/science.ts';
import { Board } from '../../src/board.ts';
import { ToolRegistry, type Tool } from '../../src/tools.ts';
import { searchText } from '../../../rig/src/research.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const tech = (name: string, ...packs: string[]): Tech => ({ name, units: 10, seconds: 30, progress: 0, packs: Object.fromEntries(packs.map((p) => [`${p}-science-pack`, 1])) });
const view: ResearchView = { current: null, queue: [], by_action: [], researched: [], available: [tech('a', 'automation', 'chemical'), tech('b', 'logistic', 'chemical'), tech('c', 'military'), tech('d', 'chemical', 'military')] };
const have = ['automation-science-pack', 'logistic-science-pack'];
const LINE = 'no research left with red and green: 29 labs idle; next pack: chemical (opens 2 technologies), military (1)';

test('the search takes the shown name', () => {
  assert.equal(searchText('solar-panel-equipment'), 'portable solar panel');
  assert.equal(searchText('research-speed-2'), 'lab research speed');
  assert.equal(searchText('logistics-2'), 'logistics 2');
});

test('the line counts the technologies one further pack opens', () => {
  assert.deepEqual(stuckOn(view, have, 29), { pack: 'chemical-science-pack', line: LINE });
  assert.equal(stuckOn({ ...view, available: [...view.available, tech('e', 'automation')] }, have, 29), undefined);
});

test('the line is said once and again after 20 minutes; science names the pack', async () => {
  let t = 1_000_000;
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'stuck-')), { now: () => t });
  const duty = researchDuty({ now: () => t, glance: async () => null, view: async () => view, packs: async () => have, goals: async () => [], labs: async () => 29,
    stuck: (s) => board.holdPack('a1', s, SAY_AGAIN_MS) });
  assert.equal(await duty.job(), LINE);
  for (let i = 0; i < 3; i++) { t += STUCK_MS; assert.equal(await duty.job(), undefined); }
  t += STUCK_MS; // exactly 20 minutes after the first time
  assert.equal(await duty.job(), LINE);
  const held = await board.packHold(STUCK_MS);
  const s = science({ machines: [], ingredients: () => [], held: held!, rows: [{ item: 'automation-science-pack', produced: 1, consumed: 0 }] as never });
  assert.equal(s?.step, 'chemical-science-pack');
  assert.match(s!.line, /^science: chemical-science-pack holds it back; no research left with red and green/);
});

test('a name the search did not find is not tried again for 20 minutes by anybody', async () => {
  let t = 1_000_000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  const calls: string[][] = [];
  const tool = () => new ToolRegistry().add({ name: 'start_research', run: async (_h: unknown, i: Record<string, unknown>) => { const n = i.names as string[]; calls.push(n); return n.includes('x') ? { ok: false, reason: n.length > 1 ? 'x: technology was not queued (no match)' : 'technology was not queued (no match)' } : { ok: true }; } } as unknown as Tool);
  const a = withResearchHold(tool(), new Board(dir, { now: () => t })).get('start_research')!, b = withResearchHold(tool(), new Board(dir, { now: () => t })).get('start_research')!;
  const h = undefined as never;
  
  await a.run(h, { names: ['x', 'y'] });
  const again = await b.run(h, { names: ['x'] }) as { ok: boolean; reason: string };
  assert.match(again.reason, /^x: the screen's search did not find it lately/);
  await b.run(h, { names: ['x', 'y'] });
  assert.deepEqual(calls, [['x', 'y'], ['y']]);
  t += NAME_HOLD_MS;
  await b.run(h, { names: ['x'] });
  assert.deepEqual(calls.at(-1), ['x']);
});
