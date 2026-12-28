// No wait for an ok over what nobody else built (needs.ts okGate, wired in loop.ts).
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Budget } from '../../src/budget.ts';
import { runTask } from '../../src/loop.ts';
import { calls, ScriptedModel } from '../../src/model.ts';
import { ownPlaces } from '../../src/own-places.ts';
import { Ownership } from '../../src/ownership.ts';
import { finishTask, ToolRegistry, type PlacedHands } from '../../src/tools.ts';
import { createTracer } from '../../src/trace.ts';
import { fakeHands } from './helpers.ts';

const ROW = 'clear the belt row at y 83.5 near x -174 (or ok to remove it)';
const claim = (waits_for: string, reason = 'The sinks cannot be placed.') => ({ status: 'blocked', reason, waits_for });

/** One task of juno that calls finish_task with this until it is taken (at most 3 times). */
async function finish(input: Record<string, unknown>, builder?: 'juno' | 'mira') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ok-gate-'));
  new Ownership(dir, 'mira').record('stone-furnace', { x: 500, y: 500 });
  if (builder) new Ownership(dir, builder).record('transport-belt', { x: -176.5, y: 83.5 });
  const { hands, memory } = fakeHands();
  (hands as PlacedHands).places = ownPlaces({ agent: 'juno', memory, own: new Ownership(dir, 'juno') });
  const model = new ScriptedModel([0, 1, 2].map(() => calls([['finish_task', input]])));
  const out = await runTask({ agent: 'juno', goal: 'G', system: 'S', model, tools: new ToolRegistry().add(finishTask), hands, budget: new Budget({ capUsdPerHour: 1000 }), tracer: createTracer({ sink: () => {} }), maxSteps: 20, timeoutMs: 60_000 });
  assert.ok(out.kind === 'done' && out.claim, JSON.stringify(out));
  const said = JSON.stringify(out.messages);
  return { tries: model.requests.length, claim: out.claim, refusal: /not ended: [^"]*/.exec(said)?.[0] ?? '' };
}

test('own tiles: refused once, then accepted', async () => {
  const r = await finish(claim(ROW), 'juno');
  assert.equal(r.tries, 2);
  assert.match(r.refusal, /^not ended: the tiles at -174,83\.5 are yours \(or nobody's on record\)/);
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
  assert.match(r.refusal, /what you would ask an ok for is yours/);
  assert.equal((await finish(claim('a decision from the lead on the sink line'))).tries, 1);
  assert.equal((await finish(claim('permission', 'mira built that line.'))).tries, 1);
});

test('an item need, a nest and a task that is not blocked are untouched', async () => {
  assert.equal((await finish(claim('stone-brick 400', 'No ok needed, bricks are lacking.'))).tries, 1);
  assert.equal((await finish(claim('clear -344,232', 'Trees beside the spawner.'))).tries, 1);
  assert.equal((await finish({ ...claim(ROW), status: 'goes_on' })).tries, 1);
});
