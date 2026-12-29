// No wait for an ok over what nobody else built (needs.ts okGate, wired in loop.ts).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { runTask } from '../../src/loop.ts';
import { needLine, needRule, okGate, readWaitsFor, type Known } from '../../src/needs.ts';
import { calls, ScriptedModel } from '../../src/model.ts';
import { ownPlaces } from '../../src/own-places.ts';
import { Ownership } from '../../src/ownership.ts';
import { finishTask, ToolRegistry, type PlacedHands } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const ROW = 'clear the belt row at y 83.5 near x -174 (or ok to remove it)';
const claim = (waits_for: string, reason = 'The sinks cannot be placed.') => ({ status: 'blocked', reason, waits_for });

/** One task of juno that calls finish_task with this until it is taken (at most 3 times). */
async function finish(input: Record<string, unknown>, builder?: 'juno' | 'mira', then = input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ok-gate-'));
  new Ownership(dir, 'mira').record('stone-furnace', { x: 500, y: 500 });
  if (builder) new Ownership(dir, builder).record('transport-belt', { x: -176.5, y: 83.5 });
  const { hands, memory } = fakeHands();
  (hands as PlacedHands).places = ownPlaces({ agent: 'juno', memory, own: new Ownership(dir, 'juno') });
  const model = new ScriptedModel([input, then, then].map((i) => calls([['finish_task', i]])));
  const out = await runTask({ agent: 'juno', goal: 'G', system: 'S', model, tools: new ToolRegistry().add(finishTask), hands, budget: new Budget({ capUsdPerHour: 1000 }), tracer: createTracer({ sink: () => {} }), maxSteps: 20, timeoutMs: 60_000 });
  assert.ok(out.kind === 'done' && out.claim, JSON.stringify(out));
  const said = JSON.stringify(out.messages);
  return { tries: model.requests.length, claim: out.claim, refusal: /not ended: .*?(?:finish_task again|own build)\./.exec(said)?.[0].replace(/\\+"/g, '"') ?? '' };
}

test('own tiles: refused once, then accepted', async () => {
  const r = await finish(claim(ROW), 'juno');
  assert.equal(r.tries, 2);
  assert.match(r.refusal, /^not ended: nobody else is on record at -174,83\.5\. If a human player built it, say so and ask; otherwise take up, move or rebuild it yourself now: you need no ok for your own build\./);
  assert.equal(r.claim.reason, 'The sinks cannot be placed.');
});

test("nobody's tiles: refused once", async () => {
  assert.equal((await finish(claim('clear 120,-340'))).tries, 2);
  assert.equal((await finish(claim('', 'The belt at -174,83.5 needs an ok to remove it.'))).tries, 2);
});

test("another agent's tiles: accepted, and the claim names who", async () => {
  const r = await finish(claim(ROW), 'mira');
  assert.equal(r.tries, 1);
  assert.match(r.claim.reason, /^Built there by mira\. /);
});

test('an ok with no place: refused once, unless someone else is named', async () => {
  const r = await finish(claim('an ok to move the sinks'));
  assert.equal(r.tries, 2);
  assert.match(r.refusal, /^not ended: nobody else is on record for what you would ask an ok for\. If a human player built it, say so and ask; .*your own build\./);
  assert.equal((await finish(claim('a decision from the lead on the sink line'))).tries, 1);
  assert.equal((await finish(claim('permission', 'mira built that line.'))).tries, 1);
});

test('an item need, a nest and a task that is not blocked are untouched', async () => {
  assert.equal((await finish(claim('stone-brick 400', 'No ok needed, bricks are lacking.'))).tries, 1);
  assert.equal((await finish(claim('clear -344,232', 'Trees beside the spawner.'))).tries, 1);
  assert.equal((await finish({ ...claim(ROW), status: 'goes_on' })).tries, 1);
});

// agent-juno, run 20261228-052845, finish_task at 05:44:55 UTC.
const JUNO = 'Scrap order p15340 needs the belt row at y 83.5 near x -174 cleared (or an ok to remove it). Two sink recyclers at -186,94 and -180,96 stand fed but have no output taker; I carry 4 recyclers, 50 concrete, 1006 gears and 752 iron plates for the rest. No attack or biter threat within reach (no nest charted within about 320 tiles). Posted this on the board.';

test('a negated enemy word does not open the gate', async () => {
  assert.equal((await finish(claim('clear 174,83.5', JUNO))).tries, 2);
  assert.equal((await finish(claim('clear 174,83.5', 'No ok yet. A spawner stands beside it.'))).tries, 1);
});

test('the next task after an accepted own clear or ok is told to do it itself, told or not', async () => {
  const know: Known = { bag: new Map(), chests: [], researched: [], now: 1000 };
  for (const input of [claim('clear 174,83.5', JUNO), claim('an ok to move the sinks')]) {
    const r = await finish(input);
    const need = needRule(r.claim, 'x', know)(undefined, 1000).need!;
    for (const n of [need, { ...need, told: 900, times: 3 }]) {
      const line = needLine(n, know, undefined, 0);
      assert.match(line, /^ FIRST get what it waits for: .*Nobody else is on record for it\. If a human player built it, say so and ask; otherwise take up, move or rebuild it yourself now: you need no ok for your own build\.$/);
      assert.doesNotMatch(line, /Do what ends that|Do not try/);
    }
  }
  assert.equal(((await finish(claim('clear 174,83.5', 'mira may know.'))).claim as { own?: boolean }).own, undefined, 'another is named');
  assert.equal(((await finish(claim(ROW), 'mira')).claim as { own?: boolean }).own, undefined, 'another built it');
});

// A report the gate and the next task's line misread on 2026-12-29: juno 182316:213 (cliff).
const REAL: [string, string][] = [
  ['clear cliff line -89,85 to -127,137 (cliff-explosives) or a route round it', 'Scouting is done: the scrap field at -331,418 (621 tiles, about 600k) is walkable. But no belt route reaches it: the cliff line from -89,85 to -127,137 blocks the straight route, and the belt gets only to -88,84. Something hostile hurt me near -415,533.'],
];

test('terrain, an enemy and a refusal pass as they are', async () => {
  for (const [waits, reason] of REAL) assert.equal((await finish(claim(waits, reason))).tries, 1, waits);
  for (const reason of ['Water at the spot.', 'A teflilly stands there.', 'The game refuses every tile there.', 'A small wriggler pack is there.']) {
    assert.equal((await finish(claim('clear 120,-340', reason))).tries, 1, reason);
  }
});

test('a built thing in the way still gets the demand, also beside water pipes and denied nests', async () => {
  for (const reason of ['A transport-belt is in the way.', 'The water pipes are in the way. No trees, no nest there.']) {
    const r = await finish(claim('clear 120,-340', reason));
    assert.equal(r.tries, 2, reason);
    assert.match(r.refusal, /^not ended: nobody else is on record at 120,-340\. .*rebuild it yourself now/);
  }
});

test('nothing named: asked once what stands there, and the claim is not the own to do', async () => {
  const r = await finish(claim('clear 120,-340', 'I cannot get past.'));
  assert.equal(r.tries, 2);
  assert.equal(r.refusal, 'not ended: keep waits_for as "clear 120,-340", name in reason what stands there, then call finish_task again.');
  assert.equal((r.claim as { own?: boolean }).own, undefined);
});

test('a bare built name right after the question is the thing standing there, not an item to get', async () => {
  const know: Known = { bag: new Map(), chests: [], researched: [], now: 1000 };
  const r = await finish(claim('clear 10,20', 'I cannot get past.'), undefined, claim('transport-belt', 'I cannot get past.'));
  assert.equal(r.tries, 2);
  const need = needRule(r.claim, 'x', know)(undefined, 1000).need!;
  assert.deepEqual([need.kind, need.what, need.own], ['place', '10, 20', true]);
  assert.match(r.claim.reason, /^Standing there: transport-belt\. /);
  const counted = await finish(claim('clear 10,20', 'I cannot get past.'), undefined, claim('100 transport-belt'));
  assert.equal(counted.claim.waits_for, '100 transport-belt');
  assert.equal((await finish(claim('transport-belt'))).claim.waits_for, 'transport-belt', 'nothing was asked');
});

/** A task whose first call is asked what stands there, and whose second call names it in reason. */
const answered = (reason: string) => finish(claim('clear 10,20', 'I cannot get past.'), undefined, claim('clear 10,20', reason));

test('the answer in reason keeps the need a place: a belt is the own to rebuild, a cliff passes', async () => {
  const know: Known = { bag: new Map(), chests: [], researched: [], now: 1000 };
  const belt = await answered('A transport belt stands there.');
  assert.equal(belt.tries, 2);
  const need = needRule(belt.claim, 'x', know)(undefined, 1000).need!;
  assert.deepEqual([need.kind, need.what, need.own], ['place', '10, 20', true]);
  assert.match(needLine(need, know, undefined, 0), /rebuild it yourself now/);
  const cliff = await answered('A cliff stands there.');
  assert.equal(cliff.tries, 2);
  assert.equal((cliff.claim as { own?: boolean }).own, undefined);
  assert.equal(needRule(cliff.claim, 'x', know)(undefined, 1000).need!.kind, 'place');
});

test('a refusal that names a built thing still gets the demand', async () => {
  for (const reason of ['refused: my transport-belt row is in the way.', 'not placed, the belt row is there.']) {
    assert.equal((await finish(claim('clear 120,-340', reason))).tries, 2, reason);
  }
});

test('no way past a cliff names the cliff', async () => {
  for (const way of ['past', 'around', 'through']) assert.equal((await finish(claim('clear 120,-340', `There is no way ${way} the cliff.`))).tries, 1, way);
});

test('the wrapped finish_task gets the converted answer, not the bare name', async () => {
  const got: Record<string, unknown>[] = [];
  const reg = new ToolRegistry().add({ ...finishTask, run: async (_h, i) => { got.push(i); return { ok: true }; } });
  const { tools } = okGate(reg, 20);
  const tool = tools.get('finish_task')!;
  const { hands } = fakeHands();
  (hands as PlacedHands).places = { builders: () => ({ there: [], team: [] }) } as unknown as PlacedHands['places'];
  await tool.run(hands, claim('clear 10,20', 'I cannot get past.'));
  await tool.run(hands, claim('transport-belt', 'I cannot get past.'));
  assert.deepEqual(got.map((i) => [i.waits_for, i.reason]), [['clear 10,20', 'Standing there: transport-belt. I cannot get past.']]);
});

test('spots joined by "and" before "to be cleared" give the first', () => {
  assert.deepEqual(readWaitsFor('10,20 and 14,20 to be cleared'), { kind: 'place', what: '10, 20' });
});
