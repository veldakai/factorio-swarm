// Unit: the death watch (notice, wait for the respawn without a model call, void the bag, remember, say once) and how the driver uses it:
// the task ends at once, the unit is released with the reason, two deaths in a row, a death during a long tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Life } from '../../../rig/src/senses.ts';
import { Board } from '../../src/board.ts';
import { runCharter, type TaskHooks } from '../../src/driver.ts';
import { DEATH_KIND, DEATH_LINE_TICKS, causeOf, deathChat, deathLine, makeDeathWatch, type DeathFact } from '../../src/death.ts';
import type { Charter } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

/** A game the watch can read: die() starts a countdown of polls; each life read while dead counts one down. */
function sim(countdown = 3) {
  const s = { dead: false, left: 0, body: 1, tick: 1000, corpses: [] as { position: { x: number; y: number }; tick: number }[], at: { x: 21, y: -59 }, enemies: { 'small-biter': 4 } as Record<string, number>, order: [] as string[], lifeReads: 0 };
  const hands = {
    life: async (detail = false): Promise<Life> => {
      s.lifeReads++;
      if (s.dead && --s.left <= 0) { s.dead = false; s.body++; s.order.push('respawn'); }
      const alive = !s.dead;
      return { alive, tick: s.tick, position: alive ? { x: 0, y: 0 } : s.at, respawnTicks: alive ? null : s.left * 60, body: alive ? s.body : null, enemies: detail ? s.enemies : {}, corpses: detail ? s.corpses : [] };
    },
    ready: async () => { s.order.push('ready'); return { ok: true }; },
  };
  const die = (unseen = false) => {
    s.corpses = [{ position: { ...s.at }, tick: s.tick }, ...s.corpses];
    if (unseen) { s.body++; return; } // died and respawned while a long tool ran: only a new body and a new corpse show it
    s.dead = true; s.left = countdown;
  };
  return { s, hands, die };
}
const watchOf = (w: ReturnType<typeof sim>, memory = new Memory(), said: string[] = []) => ({ memory, said, watch: makeDeathWatch({ agent: 'a1', hands: w.hands, memory, clock: { tick: async () => w.s.tick }, say: async (t) => { said.push(t); }, sleep: async () => { w.s.tick += 60; }, pollMs: 1 }) });

test('probe: nothing while alive; dead gives the place, the enemies near and the corpse; the same death again is the same fact', async () => {
  const w = sim(); const { watch } = watchOf(w);
  assert.equal(await watch.probe(), undefined);
  w.die();
  const d = (await watch.probe())!;
  assert.deepEqual(d.at, { x: 21, y: -59 });
  assert.deepEqual(d.corpse, { x: 21, y: -59 });
  assert.match(d.cause, /small-biter x4/);
  assert.equal(await watch.probe(), d);
});

test('recover waits for the respawn with no model call, settles the view after it, voids the bag, remembers one fact and says one line', async () => {
  const w = sim(3); const { watch, memory, said } = watchOf(w);
  memory.remember('inventory', 'me', [{ name: 'iron-plate', count: 50 }], { tick: 1000, wall: 1 });
  await watch.probe(); w.die(); const d = (await watch.probe())!;
  const r = await watch.recover(d);
  assert.equal(r.ok, true);
  assert.deepEqual(w.s.order, ['respawn', 'ready']); // ready (neutralState) only after the new character
  assert.equal(memory.recall('inventory', 'me', { tick: 1000, wall: 1 }), undefined);
  const f = memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 1000, wall: 1 })!.value;
  assert.deepEqual(f.corpse, { x: 21, y: -59 });
  assert.equal(said.length, 1);
  assert.match(said[0]!, /^a1: I was killed by biters at 21, -59; back in a moment\.$/);
  assert.equal(await watch.probe(), undefined); // the new character is alive
});

test('two deaths in a row: two facts, two chat lines, the second corpse is the one named', async () => {
  const w = sim(6); const { watch, memory, said } = watchOf(w);
  await watch.probe();
  for (const at of [{ x: 21, y: -59 }, { x: 5, y: 6 }]) {
    w.s.at = at; w.s.tick += 600; w.die();
    const d = (await watch.probe())!;
    assert.deepEqual(d.corpse, at);
    await watch.recover(d);
  }
  assert.equal(said.length, 2);
  assert.deepEqual(memory.recall<DeathFact>(DEATH_KIND, 'me', { tick: 0, wall: 0 })!.value.at, { x: 5, y: 6 });
});

test('a death during a long tool (died and respawned meanwhile) shows as a new body with a new corpse, once', async () => {
  const w = sim(); const { watch, said } = watchOf(w);
  await watch.probe();
  w.s.tick += 5000; w.die(true);
  const d = (await watch.probe())!;
  assert.ok(d && d.tick === 6000);
  await watch.recover(d);
  assert.equal(said.length, 1);
  assert.equal(await watch.probe(), undefined);
});

test('a respawn that does not come ends the wait with a reason, and the same death is still open', async () => {
  const w = sim(1e9); const memory = new Memory();
  let now = 0;
  const watch = makeDeathWatch({ agent: 'a1', hands: w.hands, memory, clock: { tick: async () => 0 }, sleep: async () => { now += 10_000; }, now: () => now, maxWaitMs: 30_000 });
  await watch.probe(); w.die();
  const d = (await watch.probe())!;
  const r = await watch.recover(d);
  assert.equal(r.ok, false);
  assert.match(r.reason, /did not come within 30 s/);
  assert.equal(await watch.probe(), d);
});

test('the line names the facts, the tool call for the corpse and the danger, and ends after 30 game minutes', () => {
  const f: DeathFact = { tick: 600, at: { x: 21, y: -59 }, enemies: { 'small-biter': 4 }, cause: causeOf({ 'small-biter': 4 }), corpse: { x: 23.2, y: -59.4 }, respawnS: 10 };
  const l = deathLine(f, 1200);
  assert.match(l, /died at 21, -59 at tick 600/);
  assert.match(l, /small-biter x4/);
  assert.match(l, /bag was lost/);
  assert.match(l, /mine with name "character-corpse", x 23\.2, y -59\.4/);
  assert.match(l, /Enemies were near that place 10 s ago/);
  assert.equal(deathLine(f, 600 + DEATH_LINE_TICKS), l.replace('10 s ago', '1800 s ago'));
  assert.equal(deathLine(f, 600 + DEATH_LINE_TICKS + 1), '');
  assert.equal(deathChat('a1', { ...f, enemies: {} }), 'a1: I was killed at 21, -59; back in a moment.');
});

// ---- the driver

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'death-'));
const oneWood = (): Charter => ({ name: 'one', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } as any }] }] });
const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any;
const hook = async (hooks: TaskHooks, tool: string) => hooks.afterTool(tool);

async function drive(opts: { deaths: ('seen' | 'unseen')[]; tool: string; stay?: boolean }) {
  const dir = tmp(), board = new Board(dir), c = oneWood(), w = sim(3), memory = new Memory();
  const said: string[] = [], spans: any[] = [], prompts: string[] = [], boardStates: string[] = [];
  const ac = new AbortController();
  let models = 0, modelsWhileDead = 0, died = 0, tick = 1000;
  const watch = makeDeathWatch({ agent: 'a1', hands: w.hands, memory, clock: { tick: async () => tick }, say: async (t) => { said.push(t); }, sleep: async () => { tick += 60; w.s.tick = tick; }, pollMs: 1 });
  const out = await runCharter({ agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink: (s: any) => spans.push(s) }), clock: { tick: async () => tick }, signal: ac.signal,
    team: new Team({ board, agent: 'a1', charter: c, memory }), death: watch, sleep: async () => { tick += 3600; },
    ...(opts.stay === false ? {} : { stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async () => {} } }),
    runOne: async (goal, _t, hooks) => {
      models++; if (w.s.dead) modelsWhileDead++;
      prompts.push(goal); boardStates.push((await board.allTasks('a1'))[0]?.state ?? '-');
      if (models >= 4) ac.abort(new Error('over'));
      if (died < opts.deaths.length) {
        const kind = opts.deaths[died++]!;
        w.s.tick = tick; w.die(kind === 'unseen'); // the character dies during the tool
        const r = await hook(hooks, opts.tool);
        assert.equal(r, 'stop', 'the death ends the task at once');
        return OK;
      }
      return OK;
    } });
  fs.rmSync(dir, { recursive: true, force: true });
  return { out, said, spans, prompts, models, modelsWhileDead, memory, w, boardStates };
}

test('driver: a death after a tool ends the task, waits for the respawn with no model call, releases the unit, says one line, traces a death span', async () => {
  const r = await drive({ deaths: ['seen'], tool: 'walk_to' });
  assert.equal(r.modelsWhileDead, 0);
  assert.equal(r.said.length, 1);
  assert.match(r.said[0]!, /killed by biters at 21, -59/);
  const d = r.spans.filter((s) => s.name === 'death');
  assert.equal(d.length, 1);
  assert.equal(d[0].attributes['swarm.death_x'], 21);
  assert.match(d[0].attributes['swarm.death_cause'], /small-biter/);
  assert.equal(d[0].attributes['swarm.death_recovered'], true);
  const park = r.spans.filter((s) => s.name === 'team_park');
  assert.equal(park.length, 1);
  assert.match(park[0].attributes['swarm.park_reason'], /I died at 21, -59/);
  assert.match(r.prompts[1]!, /You died at 21, -59/); // the next prompt tells why the bag is empty and where the corpse is
  assert.match(r.prompts[1]!, /character-corpse/);
});

test('driver: a death during a long tool (wait_until, gather) that ended after the respawn is found by the new body', async () => {
  for (const tool of ['wait_until', 'gather']) {
    const r = await drive({ deaths: ['unseen'], tool });
    assert.equal(r.said.length, 1, tool);
    assert.equal(r.spans.filter((s) => s.name === 'death').length, 1, tool);
    assert.match(r.prompts[1]!, /You died at/, tool);
  }
});

test('driver: two deaths in a row give two death spans and two chat lines, and the attempts are not used up', async () => {
  const r = await drive({ deaths: ['seen', 'seen'], tool: 'walk_to' });
  assert.equal(r.said.length, 2);
  assert.equal(r.spans.filter((s) => s.name === 'death').length, 2);
  assert.equal(r.modelsWhileDead, 0);
  assert.doesNotMatch(JSON.stringify(r.spans.filter((s) => s.name === 'evaluate').pop() ?? {}), /attempts exhausted/);
});

test('driver: without stay the death still ends the task and is reported to the next attempt', async () => {
  const r = await drive({ deaths: ['seen'], tool: 'walk_to', stay: false });
  assert.equal(r.said.length, 1);
  assert.match(r.prompts[1]!, /I died at 21, -59|You died at 21, -59/);
});
