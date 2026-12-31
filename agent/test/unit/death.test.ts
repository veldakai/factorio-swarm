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
import { rememberBody, type DeadBody } from '../../src/bodies.ts';
import { DEATH_KIND, DEATH_LINE_TICKS, causeOf, deathChat, diedNear, deathLine, makeDeathWatch, type DeathFact } from '../../src/death.ts';
import type { Charter } from '../../src/goals.ts';
import { Team } from '../../src/team.ts';
import { createTracer } from '../../src/trace.ts';

/** A game the watch can read: die() starts a countdown of polls; each life read while dead counts one down. */
function sim(countdown = 3) {
  const s = { dead: false, left: 0, body: 1, tick: 1000, corpses: [] as { position: { x: number; y: number }; tick: number }[], at: { x: 21, y: -59 }, order: [] as string[], lifeReads: 0 };
  const hands = {
    life: async (detail = false): Promise<Life> => {
      s.lifeReads++;
      if (s.dead && --s.left <= 0) { s.dead = false; s.body++; s.order.push('respawn'); }
      const alive = !s.dead;
      return { alive, tick: s.tick, position: alive ? { x: 0, y: 0 } : s.at, respawnTicks: alive ? null : s.left * 60, body: alive ? s.body : null, corpses: detail ? s.corpses : [] };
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
/** What the agent's own last look around showed: 4 small biters near the place of the death, 10 game seconds before it. */
const biters = (): Memory => { const m = new Memory(); m.remember('around', 'k', { rect: { left_top: { x: 0, y: -80 }, right_bottom: { x: 40, y: -40 } }, entities: Array.from({ length: 4 }, (_, i) => ({ name: 'small-biter', type: 'unit', position: { x: 20 + i, y: -58 } })) }, { tick: 400, wall: 1 }); return m; };
const watchOf = (w: ReturnType<typeof sim>, memory = biters(), said: string[] = []) => ({ memory, said, watch: makeDeathWatch({ agent: 'a1', hands: w.hands, memory, clock: { tick: async () => w.s.tick }, say: async (t) => { said.push(t); }, sleep: async () => { w.s.tick += 60; }, pollMs: 1 }) });

test('probe: nothing while alive; dead gives the place, the enemies near and the corpse; the same death again is the same fact', async () => {
  const w = sim(); const { watch } = watchOf(w);
  assert.equal(await watch.probe(), undefined);
  w.die();
  const d = (await watch.probe())!;
  assert.deepEqual(d.at, { x: 21, y: -59 });
  assert.deepEqual(d.corpse, { x: 21, y: -59 });
  assert.match(d.cause, /small-biter x4 \(seen 10 s before\)/);
  assert.equal(await watch.probe(), d);
});

test('cause: only from the agent\'s own looks; no look of enemies near the place (or an old one, or one far away) says cause unknown and the game is never asked', async () => {
  for (const memory of [new Memory(), (() => { const m = biters(); m.remember('around', 'k', { entities: [{ name: 'small-biter', position: { x: 300, y: 300 } }] }, { tick: 400, wall: 1 }); return m; })(),
    (() => { const m = new Memory(); m.remember('around', 'k', { entities: [{ name: 'small-biter', position: { x: 21, y: -59 } }] }, { tick: -20000, wall: 1 }); m.remember('around', 'j', { entities: [] }, { tick: 900, wall: 1 }); return m; })()]) {
    const w = sim(); const { watch } = watchOf(w, memory);
    await watch.probe(); w.die();
    const d = (await watch.probe())!;
    assert.equal(d.cause, 'cause unknown');
    assert.deepEqual(d.enemies, {});
    assert.match(deathLine(d, 1600), /do not know what killed you/);
    assert.doesNotMatch(deathLine(d, 1600), /Enemies were near|small-biter/);
  }
});

test('cause: a fight\'s look of the last minute names a Gleba attacker; a premature one is told as hatched from an egg', async () => {
  const fight = (names: string[], tick: number, x = 90) => { const m = biters(); m.remember('foes', 'fight', { entities: names.map((name) => ({ name, position: { x, y: -59 } })) }, { tick, wall: 1 }); return m; };
  const causeAfter = async (m: Memory) => { const w = sim(); const { watch } = watchOf(w, m); await watch.probe(); w.die(); return (await watch.probe())!.cause; };
  assert.equal(await causeAfter(fight(['big-wriggler-pentapod-premature', 'gleba-spawner-small'], 880)), 'probably killed by big-wriggler-pentapod-premature x1 (seen 2 s before); a premature one hatched from a pentapod egg nearby or in the bag');
  assert.equal(await causeAfter(fight(['small-strafer-pentapod', 'medium-stomper-pentapod'], 880)), 'probably killed by small-strafer-pentapod x1, medium-stomper-pentapod x1 (seen 2 s before)');
  // exactly a minute old still counts; a tick older falls back to the looks near the place
  assert.match(await causeAfter(fight(['small-stomper-pentapod'], 1000 - 3600)), /small-stomper-pentapod x1 \(seen 60 s before\)/);
  assert.equal(await causeAfter(fight(['small-stomper-pentapod'], 999 - 3600)), 'probably killed by small-biter x4 (seen 10 s before)');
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
  assert.match(said[0]!, /^I was killed by biters at \[gps=21,-59\]; back in a moment\.$/);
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
  const f: DeathFact = { tick: 600, at: { x: 21, y: -59 }, enemies: { 'small-biter': 4 }, enemiesAgeS: 10, cause: causeOf({ 'small-biter': 4 }, 10), corpse: { x: 23.2, y: -59.4 }, respawnS: 10 };
  const l = deathLine(f, 1200);
  assert.match(l, /died at 21, -59 at tick 600/);
  assert.match(l, /small-biter x4/);
  assert.match(l, /bag was lost/);
  assert.match(l, /take_from there with name "character-corpse", x 23\.2, y -59\.4, count 0, exact false, no item/);
  assert.match(l, /Your last look near that place showed enemies \(probably killed by small-biter x4 \(seen 10 s before\)\).*10 s have passed/);
  assert.equal(deathLine(f, 600 + DEATH_LINE_TICKS), l.replace('10 s have passed', '1800 s have passed'));
  assert.equal(deathLine(f, 600 + DEATH_LINE_TICKS + 1), '');
  assert.equal(deathChat({ ...f, enemies: {} }), 'I was killed at [gps=21,-59]; back in a moment.');
  assert.match(deathLine({ ...f, enemies: {}, cause: 'cause unknown' }, 1200), /\(cause unknown\)/);
});

test('the line does not send an agent on foot to a corpse on another surface', () => {
  const f: DeathFact = { tick: 600, at: { x: 21, y: -59 }, surface: 'vulcanus', enemies: {}, cause: 'cause unknown', corpse: { x: 23, y: -59 }, respawnS: 10 };
  const l = deathLine(f, 1200, 'nauvis');
  assert.match(l, /died at 21, -59 on vulcanus .*corpse with your items lies at 23, -59 on vulcanus, and you are on nauvis now: it cannot be reached on foot/);
  assert.doesNotMatch(l, /walk there|call mine/);
  assert.match(deathLine(f, 1200, 'vulcanus'), /call take_from there/);
  assert.equal(deathLine(f, 1200, 'vulcanus'), deathLine(f, 1200));
  assert.doesNotMatch(deathLine({ ...f, surface: undefined }, 1200, 'vulcanus'), /walk there/, 'a death at home, told on Vulcanus');
});

// ---- the driver

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'death-'));
const oneWood = (): Charter => ({ name: 'one', version: 1, text: 'x', profile: {}, goals: [{ id: 'root', title: 'Root', kind: 'milestone', children: [{ id: 'wood', title: 'Carry 2 wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } as any }] }] });
const OK = { kind: 'done', steps: 1, costUsd: 0, text: 'ok' } as any;
const hook = async (hooks: TaskHooks, tool: string) => hooks.afterTool(tool);

async function drive(opts: { deaths: ('seen' | 'unseen')[]; tool: string; stay?: boolean; never?: boolean; bodies?: DeadBody[] }) {
  const dir = tmp(), board = new Board(dir), c = oneWood(), w = sim(opts.never ? 1e9 : 3), memory = biters();
  for (const b of opts.bodies ?? []) rememberBody(memory, b);
  const said: string[] = [], told: string[] = [], spans: any[] = [], prompts: string[] = [], boardStates: string[] = [];
  const ac = new AbortController();
  let wall = 0;
  let models = 0, modelsWhileDead = 0, died = 0, tick = 1000;
  const watch = makeDeathWatch({ agent: 'a1', hands: w.hands, memory, clock: { tick: async () => tick }, say: async (t) => { said.push(t); }, sleep: async () => { tick += 60; w.s.tick = tick; wall += 10_000; }, pollMs: 1, now: () => wall, maxWaitMs: 30_000 });
  const sink = (s: any) => { spans.push(s); if (s.name === 'death_wait' && spans.filter((x) => x.name === 'death_wait').length >= 3) ac.abort(new Error('over')); };
  const out = await runCharter({ agent: 'a1', charter: c, memory, events: [], tracer: createTracer({ sink }), clock: { tick: async () => tick }, signal: ac.signal,
    team: new Team({ board, agent: 'a1', charter: c, memory }), death: watch, sleep: async () => { tick += 3600; },
    ...(opts.stay === false ? {} : { stay: { helpEveryMs: 1e12, waitMs: 0, chatWaiting: async () => false, say: async (t: string) => { told.push(t); } } }),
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
  return { out, said, told, spans, prompts, models, modelsWhileDead, memory, w, boardStates };
}

test('driver: a death after a tool ends the task, waits for the respawn with no model call, releases the unit, says one line, traces a death span', async () => {
  const r = await drive({ deaths: ['seen'], tool: 'walk_to' });
  assert.equal(r.modelsWhileDead, 0);
  assert.equal(r.said.length, 1);
  assert.match(r.said[0]!, /killed by biters at \[gps=21,-59\]/);
  const d = r.spans.filter((s) => s.name === 'death');
  assert.equal(d.length, 1);
  assert.equal(d[0].attributes['swarm.death_x'], 21);
  assert.match(d[0].attributes['swarm.death_cause'], /small-biter/);
  assert.equal(d[0].attributes['swarm.death_recovered'], true);
  const park = r.spans.filter((s) => s.name === 'team_park' && /I died/.test(s.attributes['swarm.park_reason']));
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

test('driver: an earlier own death 3 tiles from this one is told with the advice; a mate\'s, one far away or on another planet is not', async () => {
  const before: DeadBody = { x: 21, y: -56, surface: 'nauvis', items: {}, gone: true, tick: 700, died: 500, by: 'a1' };
  const told = async (b: Partial<DeadBody>) => (await drive({ deaths: ['seen'], tool: 'walk_to', bodies: [{ ...before, ...b }] })).prompts[1]!;
  assert.match(await told({}), /You have died 2 times near that place: do not go back without a better kit or a mate\./);
  for (const b of [{ by: 'kit' }, { x: 52 }, { surface: 'vulcanus' }]) assert.doesNotMatch(await told(b), /You have died/, JSON.stringify(b));
});

test('driver: without stay the death still ends the task and is reported to the next attempt', async () => {
  const r = await drive({ deaths: ['seen'], tool: 'walk_to', stay: false });
  assert.equal(r.said.length, 1);
  assert.match(r.prompts[1]!, /I died at 21, -59|You died at 21, -59/);
});

test('driver: a respawn that never comes: no model call after the death, stay mode waits in slices, says one line, traces each wait', async () => {
  const r = await drive({ deaths: ['seen'], tool: 'walk_to', never: true });
  assert.equal(r.models, 1, 'the one model call is the one that died');
  assert.equal(r.modelsWhileDead, 0);
  assert.equal(r.told.filter((s) => /^Still waiting to respawn/.test(s)).length, 1);
  const waits = r.spans.filter((s) => s.name === 'death_wait');
  assert.ok(waits.length >= 3);
  assert.match(waits[0].attributes['swarm.death_wait_reason'], /respawn did not come within 30 s/);
  assert.deepEqual(r.spans.filter((s) => s.name === 'death').map((s) => s.attributes['swarm.death_recovered']), [false], 'one death span, at the end, not recovered');
});

test('driver: a respawn that never comes without stay ends the run with a clear outcome and no second model call', async () => {
  const r = await drive({ deaths: ['seen'], tool: 'walk_to', never: true, stay: false });
  assert.equal(r.models, 1);
  assert.equal(r.out.outcome, 'stopped');
  assert.match(String((r.out as any).detail ?? JSON.stringify(r.out)), /respawn did not come within 30 s/);
});

test('a body in reach of a nest is not to be fetched on foot; the death is kept for the walks', async () => {
  const fact = { tick: 100, at: { x: -307, y: 57 }, enemies: {}, cause: '', corpse: { x: -307, y: 57 }, nest: { x: -280, y: 73, label: 'spawner' } } as DeathFact;
  const line = deathLine(fact, 160);
  assert.match(line, /in reach of a spawner at -280, 73: do not fetch it on foot/);
  assert.doesNotMatch(line, /take_from/);
  assert.match(line, /leave it until loaded turrets of ours cover the place or the nest is gone/);
  const { nest: _, ...open } = fact;
  assert.match(deathLine(open, 160), /fetch it only when the way and the place are open \(no nest in reach without loaded turrets of ours\), else leave it, bodies do not vanish\. When open, call take_from/);
  const w = sim(), { memory, watch } = watchOf(w, (() => { const m = biters(); m.remember('threats', 'me', { nests: [{ x: 30, y: -60, worm: false }] }, { tick: 50, wall: 0 }); return m; })());
  await watch.probe();
  w.die();
  const d = (await watch.probe())!;
  assert.deepEqual(d.nest, { x: 30, y: -60, label: 'spawner' });
  await watch.recover(d);
  assert.equal(diedNear(memory, [d.at]).length, 1);
});
