import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board, MAX_HUMAN_PLANS, MAX_PLANS } from '../../src/board.ts';
import { boardTools } from '../../src/board-tools.ts';
import { shortened } from '../../src/loop.ts';

const make = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-view-'));
  return { b: new Board(dir), dir, rm: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const listOf = async (b: Board) => (await boardTools(b, 'juno').find((t) => t.name === 'board_list')!.run({} as never, {})) as any;

for (const k of [1, 3]) test(`board_list fits a board ${k} times the size of one of 8 hours`, async () => {
  const { b, dir, rm } = make();
  const long = 'x'.repeat(150), now = Date.now();
  const n = (count: number) => Array.from({ length: count * k }, (_, i) => i);
  fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({
    seq: 1000, agents: ['juno'], claims: [],
    tasks: n(38).map((i) => ({ id: 't' + i, goal: long, state: ['open', 'claimed', 'done'][i % 3], agent: i % 3 ? (i % 6 === 1 ? 'juno' : 'mira') : undefined, reason: '', by: 'x' })),
    requests: n(54).map((i) => ({ id: 'r' + i, from: 'mira', text: long, state: 'open', at: now })),
    messages: n(172).map((i) => ({ id: i + 1, from: 'mira', to: 'all', text: `m${i} ${long}`, tick: null, at: now })),
    losses: n(106).map((i) => ({ name: 'transport-belt', x: i * 100, y: 0, at: now, tick: 1 })),
  }));
  for (let i = 0; i < 14; i++) await b.addPlan('human:lead', `plan ${i} ${long}`);
  await b.addPlan('human:lead', 'NOW juno: mine');
  const r = await listOf(b);
  assert.ok(JSON.stringify(r).length < 12_000, String(JSON.stringify(r).length));
  assert.equal(r.plans.length, 15);
  assert.match(r.plans[0], /NOW juno/);
  assert.match(r.plans[1], /plan 13/);
  assert.match(r.messages[0], new RegExp(`m${172 * k - 1} `));
  assert.match(r.messages.at(-1), /^\d+ older messages left out$/);
  assert.ok(r.other_tasks.done > 0);
  const text = await b.summary('juno');
  assert.ok(text.slice(text.indexOf('Agreed builds')).length < 2700);
  rm();
});

test('plan caps: 14 per human, 20 in all, orders apart, and the answer names what went or was refused', async () => {
  const { b, rm } = make();
  await b.addPlan('human:lead', 'NOW mira: ' + 'belts '.repeat(20));
  for (let i = 0; i < MAX_HUMAN_PLANS; i++) assert.ok((await b.addPlan('human:lead', 'part ' + i + ' ' + 'y'.repeat(100))).ok);
  const next = await b.addPlan('human:lead', 'part 14');
  assert.ok(next.ok);
  assert.match(next.dropped!, /"part 0 /);
  assert.equal((await b.orders('mira')).length, 1);
  for (let i = MAX_HUMAN_PLANS; i < MAX_PLANS; i++) await b.addPlan('human:ana', 'ana ' + i + ' ' + 'y'.repeat(100));
  const over = await b.addPlan('human:bo', 'one too many');
  assert.ok(!over.ok);
  assert.match(over.reason, /"one too many" was not posted/);
  assert.ok((await b.addPlan('human:bo', 'NOW: stop')).ok);
  const line = await b.summary('juno');
  const plans = line.slice(line.indexOf('Agreed builds'));
  assert.ok(plans.length < 2700, String(plans.length));
  assert.ok(plans.indexOf('NOW: stop') < plans.indexOf('ana 19'));
  assert.match(plans, /older plans .* left out/);
  assert.match(plans, /NOW mira: belts.*\.\.\./);
  rm();
});

test('a long result has its largest list cut and says how many entries went', () => {
  const r = { ok: true, few: [1, 2], nest: [{ list: Array.from({ length: 2000 }, (_, i) => 'entry ' + i) }] };
  const out = JSON.parse(shortened(JSON.stringify(r), 12_000)!);
  assert.ok(JSON.stringify(out).length <= 12_000);
  assert.deepEqual(out.few, [1, 2]);
  assert.equal(out.nest[0].list.length + out.left_out, 2000);
  assert.equal(shortened(JSON.stringify({ ok: true, text: 'x'.repeat(100) }), 50), undefined);
});
