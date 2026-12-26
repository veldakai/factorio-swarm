// The border: what the report counts, where the next gun goes, and the standing duty of the combat role (an hour simulated, orders, count 0).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { borderCount, borderOf, borderText, gunPlaces, toCloud, EDGE_TILES, PLACE_FAR, PLACE_NEAR, PLACE_REACH, type BorderRead } from '../../src/border.ts';
import { GUN_RANGE } from '../../src/artillery-cover.ts';
import { CombatLoop, CALLS_AN_HOUR, CHECK_MS, SCOUT_MS, type CombatDeps, type CombatJob } from '../../src/combat.ts';
import { Board, type CombatRole } from '../../src/board.ts';
import { say, ScriptedModel } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { hasArtillery, lookTargets } from '../../src/threats-tool.ts';
import { Memory } from '../../../rig/src/memory.ts';
import { fakeHands } from './helpers.ts';

const spawner = (x: number, y = 0) => ({ x, y, worm: false });
/** The cloud over the chunks 0 to 4: its edge is at x = 160. */
const CLOUD = [0, 1, 2, 3, 4].map((cx) => ({ cx, cy: 0, p: 5 }));
const read = (o: Partial<BorderRead> = {}): BorderRead => ({ nests: [], own: [{ x: 0, y: 0, n: 3 }], polluted: CLOUD, turrets: [], from: { x: 0, y: 0 }, ports: [], guns: [], ...o });

test('counted: spawners in the cloud and up to 100 tiles from its edge, no worms, none farther', () => {
  assert.equal(toCloud({ x: 150, y: 10 }, CLOUD), 0);
  assert.equal(toCloud({ x: 160 + EDGE_TILES, y: 10 }, CLOUD), EDGE_TILES);
  const b = borderOf(read({ nests: [spawner(150), spawner(160 + EDGE_TILES), spawner(161 + EDGE_TILES), { x: 155, y: 0, worm: true }] }));
  assert.deepEqual([b.inCloud, b.near], [1, 1]);
  assert.deepEqual([borderOf(read({ polluted: [], nests: [spawner(10)] })).near, borderOf(read()).inCloud], [0, 0]);
});

test('groups: nearest to our machines first, with direction and place; covered up to 224 tiles from a gun', () => {
  const b = borderOf(read({ nests: [spawner(240), spawner(100, 5), spawner(110, 5)], guns: [{ x: 240 - GUN_RANGE, y: 0 }] }));
  assert.deepEqual(b.groups.map((g) => [g.x, g.spawners, g.direction, g.inCloud, g.covered]), [[100, 2, 'east', true, true], [240, 1, 'east', false, true]]);
  assert.deepEqual([b.covered, b.guns], [3, [{ x: 16, y: 0, spawners: 3 }]]);
  assert.equal(borderOf(read({ nests: [spawner(240)], guns: [{ x: 239 - GUN_RANGE, y: 0 }] })).covered, 0);
});

test('places: nearest nest 80 to 115 tiles off, the most uncovered spawners first, at most 3 and not beside each other', () => {
  const nests = [spawner(0), spawner(0, 30)];
  const at = (x: number) => gunPlaces([{ x, y: 0 }], nests, []).length;
  assert.deepEqual([PLACE_NEAR - 1, PLACE_NEAR, PLACE_FAR, PLACE_FAR + 1].map(at), [0, 1, 1, 0]);
  assert.equal(gunPlaces([{ x: 100, y: 0 }], [spawner(0), spawner(100 - PLACE_REACH), spawner(99 - PLACE_REACH)], [])[0]!.reaches, 2);
  // a worm keeps a gun off as a spawner does, and is not counted
  assert.equal(gunPlaces([{ x: 100, y: 0 }], [spawner(0), { x: 60, y: 0, worm: true }], []).length, 0);
  const far = [spawner(0), spawner(1000), spawner(1010), spawner(2000), spawner(3000)];
  const ports = [{ x: 100, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 40 }, { x: 1900, y: 0 }, { x: 2900, y: 0 }];
  assert.deepEqual(gunPlaces(ports, far, []).map((p) => [p.x, p.reaches]), [[900, 2], [100, 1], [1900, 1]]);
  assert.deepEqual(gunPlaces(ports, far, [{ x: 1000, y: 0 }]).map((p) => p.x), [100, 1900, 2900]); // what a gun has is no reason for another
});

test('no fitting roboport: the first step is one, toward the nearest nest; unread ones are said and none is called missing', () => {
  const nests = [spawner(200)];
  assert.match(borderText(borderOf(read({ nests, ports: [{ x: 40, y: 0 }] }))), /First step now: no roboport of ours stands 80 to 115 tiles .*\(the nearest to the nest at 200, 0 is at 40, 0, 160 tiles\): build one with power about 100 tiles/);
  const blind = borderText(borderOf(read({ nests, ports: undefined, guns: undefined, unread: 'our roboports and guns could not be read: busy' })));
  assert.match(blind, /how many a gun of ours reaches is not known \(our roboports and guns could not be read: busy\)/);
  assert.match(blind, /First step now: look_robots/);
  assert.doesNotMatch(blind, /no roboport of ours|are in range of a standing/);
});

test('a cloud that goes on beyond the map looked at is said, and so are nests under fog', () => {
  const box = { left_top: { x: -160, y: -160 }, right_bottom: { x: 160, y: 160 } };
  assert.match(borderCount(borderOf(read({ box }))), /^0 spawners in the pollution cloud, 0 more within 100 tiles of its edge \(at least: .* in the east\)$/);
  assert.deepEqual(borderOf(read({ box: { left_top: { x: -320, y: -320 }, right_bottom: { x: 320, y: 320 } } })).cut, []);
  assert.match(borderText(borderOf(read({ nests: [{ ...spawner(150), fogged: true }] }))), /1 under fog, seen earlier/);
});

function world(first: Partial<BorderRead> = {}, o: { artillery?: boolean } = {}) {
  const role: CombatRole = { by: 'a1', phase: 'scout', since: 0, rests: [] };
  const w = { map: first as Partial<BorderRead> | undefined, looks: [] as (boolean | undefined)[], tank: 0, open: false, halted: false, ms: 0, events: [] as Record<string, unknown>[], phases: [] as string[] };
  const deps: CombatDeps = {
    agent: 'a1', role: () => role, now: () => w.ms, lasers: () => true, ...(o.artillery === false ? {} : { artillery: () => true }),
    note: async (p) => { if (p.phase) { role.phase = p.phase; w.phases.push(p.phase); } if (p.free === false) delete role.free; else if (p.free) role.free = true; },
    alone: async () => false, ordered: async () => w.open, halted: async () => w.halted,
    look: async (border) => { w.looks.push(border); return w.map && read(w.map); },
    tank: async () => { w.tank++; return { ok: true }; }, chests: async () => '', say: async () => {}, event: async (kind, f) => { w.events.push({ kind, ...f }); },
  };
  return { loop: new CombatLoop(deps), role, w };
}
const NESTS = { nests: [spawner(150), spawner(240)], ports: [{ x: 60, y: 0 }] };
/** An hour, a step every 5 s, a turn of so many model calls that takes 2 minutes. */
async function hour(t: ReturnType<typeof world>, steps: number) {
  let turns = 0;
  while (t.w.ms < 60 * 60_000) {
    const r = await t.loop.step();
    assert.notEqual(r, 'acted');
    if (typeof r === 'object') { turns++; t.w.ms += 120_000; r.done(steps); }
    t.w.ms += 5000;
  }
  return { turns, calls: turns * steps, looks: t.w.looks.length };
}

test('an hour with a border that is never cleared: the turns come with a growing pause, the calls and the map openings are bounded', async (t) => {
  for (const steps of [3, 10, 40]) {
    const h = await hour(world(NESTS), steps);
    t.diagnostic(`${steps} calls a turn: ${h.turns} turns, ${h.calls} model calls, ${h.looks} map openings`);
    assert.ok(h.calls <= Math.max(steps, CALLS_AN_HOUR), `${h.calls}`);
    assert.ok(h.turns >= 1 && h.turns <= 3 && h.looks <= 6, `${h.turns} ${h.looks}`);
  }
});

test('the hour with a map that cannot be looked at: no turn, no more openings, and it is recorded', async () => {
  const t = world(); t.w.map = undefined;
  assert.deepEqual(await hour(t, 10), { turns: 0, calls: 0, looks: 6 });
  assert.ok(t.w.events.every((e) => e.kind === 'border' && e.failed === true) && t.w.events.length === 6);
  assert.match(t.loop.besides()!, /It was not looked at yet/);
});

test('the turn: report, place, rule, one first step; the holder stays free for the team, and the phase does not change', async () => {
  const { loop, role, w } = world(NESTS);
  const job = await loop.step() as CombatJob;
  assert.match(job.text, /^Combat role, yours alone: the border/); // run.ts adds the role line to every other goal only
  assert.match(job.text, /Now: 1 spawner in the pollution cloud, 1 more within 100 tiles of its edge\. Of these 2, 0 are in range of a standing gun/);
  assert.match(job.text, /1\. beside the roboport at 60, 0, 2 spawners in range that no gun has, nearest nest 90 tiles/);
  assert.match(job.text, /before the first shell, protection stands on every side and has power: 8 working turrets within 30 tiles/);
  assert.equal(job.text.match(/First step now/g)!.length, 1);
  assert.deepEqual([w.looks, w.tank, role.free, role.phase, loop.preparing()], [[true], 0, true, 'scout', false]);
  job.done(5);
  assert.deepEqual([role.phase, w.phases], ['scout', ['scout']]);
  assert.match(loop.besides()!, /with it the border: no nest in the pollution cloud .* 1 spawner in the pollution cloud, 1 more within 100 tiles of its edge \(just looked at\).* laser_strike is for a nest no gun can reach/);
});

test('count 0: no turn, the map is watched on, and a nest that comes near the cloud gets its turn at the next look', async () => {
  const { loop, w } = world({ nests: [spawner(400)] });
  for (; w.ms < SCOUT_MS; w.ms += CHECK_MS) assert.equal(await loop.step(), 'idle');
  assert.equal(w.looks.length, 1);
  assert.match(loop.besides()!, /0 spawners in the pollution cloud, 0 more/);
  w.map = NESTS;
  assert.equal(typeof await loop.step(), 'object'); // exactly SCOUT_MS after the last look
  assert.equal(w.looks.length, 2);
});

test('a count that falls is gone on with; at 0 the pause is forgotten, the calls of the hour are not', async () => {
  const { loop, w } = world({ ...NESTS, nests: [spawner(150), spawner(155), spawner(240)] });
  (await loop.step() as CombatJob).done(12);
  w.ms += SCOUT_MS;
  (await loop.step() as CombatJob).done(12); // no fewer: the pause is 20 minutes now
  w.ms += SCOUT_MS;
  assert.equal(await loop.step(), 'idle');
  w.map = { ...NESTS, nests: [spawner(150)] };
  w.ms += SCOUT_MS;
  (await loop.step() as CombatJob).done(CALLS_AN_HOUR);
  w.map = { nests: [] };
  w.ms += SCOUT_MS;
  assert.equal(await loop.step(), 'idle');
  w.map = NESTS;
  w.ms += SCOUT_MS;
  assert.equal(await loop.step(), 'idle'); // the hour's calls are used up
});

test('an open order: no turn while it is open, the map is watched; a full stop holds the look too', async () => {
  const { loop, w } = world(NESTS);
  w.open = true;
  for (let i = 0; i < 3; i++) { assert.equal(await loop.step(), 'idle'); w.ms += CHECK_MS; }
  assert.equal(w.looks.length, 1);
  w.open = false;
  assert.equal(typeof await loop.step(), 'object');
  const s = world(NESTS); s.w.halted = true;
  assert.equal(await s.loop.step(), 'idle');
  assert.equal(s.w.looks.length, 0);
});

test('without artillery nothing changes: no look, no turn, the nests are left to laser_strike', async () => {
  const { loop, role, w } = world(NESTS, { artillery: false });
  assert.deepEqual(await hour({ loop, role, w }, 10), { turns: 0, calls: 0, looks: 0 });
  assert.equal(loop.besides(), 'You hold the combat role. Laser turrets and construction robots are researched, so no tank attack starts: the nests are left to laser_strike (playbook defence). Do this work meanwhile.');
  assert.deepEqual([w.events, w.tank], [[], 0]);
});

test('nests a standing gun has in range and that still stand (no shells in it): the first step is that gun, not a new one', async () => {
  const { loop } = world({ ...NESTS, guns: [{ x: 60, y: 5 }] });
  const { text } = await loop.step() as CombatJob;
  assert.match(text, /Of these 2, 2 are in range of a standing gun of ours/);
  assert.match(text, /Guns with such nests in range: 60, 5 \(2 spawners\)\. Their shells are not known from the map/);
  assert.match(text, /First step now: the gun at 60, 5: 2 spawners in its range are on the map still\. Look whether its protection stands with power, then whether it has shells/);
  assert.doesNotMatch(text, /Next gun/);
});

test('the look for the border reads our roboports and guns on the open map, inside it only; other looks do not; a failed read is said', async () => {
  const box = { left_top: { x: -100, y: -100 }, right_bottom: { x: 100, y: 100 } };
  const run = async (border: boolean, fails = false) => {
    let open = false, own = 0;
    const bridge = { raw: async ({ code }: { code: string }) => {
      assert.ok(open, 'read with the map open');
      if (!code.includes('artillery-turret')) return { ok: true, result: JSON.stringify({ tick: 1, nests: [spawner(50)], own: {}, polluted: {}, turrets: {} }) };
      own++;
      if (fails) return { ok: false, error: 'busy' };
      return { ok: true, result: JSON.stringify([{ name: 'roboport', position: { x: 10, y: 0 } }, { name: 'artillery-turret', position: { x: 20, y: 0 } }, { name: 'roboport', position: { x: 120, y: 0 } }]) };
    } };
    const looks = { p: { bridge, name: 't' }, memory: new Memory(), map: async () => { open = true; return { ok: true, value: { rect: box } }; } };
    const r = await lookTargets({ looks, closeMap: async () => { open = false; return { ok: true }; } } as never, { x: 0, y: 0 }, border);
    assert.equal(open, false);
    return { r: r!, own };
  };
  const { r } = await run(true);
  assert.deepEqual([r.ports, r.guns, r.box, r.nests.length], [[{ x: 10, y: 0 }], [{ x: 20, y: 0 }], box, 1]);
  assert.deepEqual([(await run(false)).own, Object.hasOwn((await run(false)).r, 'ports')], [0, false]);
  const bad = (await run(true, true)).r;
  assert.equal(bad.ports, undefined);
  assert.match(bad.unread!, /could not be read: .*busy/);
});

test('artillery counts as researched by the last look at the research screen', () => {
  const memory = new Memory();
  assert.equal(hasArtillery(memory), false);
  memory.remember('technologies', 'me', { researched: ['laser-turret', 'artillery-shell-range-1'] }, { tick: 1, wall: 1 });
  assert.equal(hasArtillery(memory), false);
  memory.remember('technologies', 'me', { researched: ['artillery'] }, { tick: 2, wall: 2 });
  assert.equal(hasArtillery(memory), true);
});

/** The first prompt of a run of the role's holder, and the board's border events. */
async function firstPrompt(o: { order?: boolean; researched: string[] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'border-run-'));
  try {
    const board = new Board(path.join(dir, 'board'));
    await board.heartbeat('a2');
    await board.setCombat('a1');
    if (o.order) await board.addPlan('human:pat', 'NOW a1: build the wall');
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 200 } }] }));
    const memory = new Memory(), { hands } = fakeHands(), ctl = new AbortController(), scripted = new ScriptedModel([say('ok')]);
    memory.remember('technologies', 'me', { current: null, queue: [], researched: o.researched }, { tick: 1, wall: Date.now() });
    const bridge = { raw: async ({ code }: { code?: string }) => (!code ? { ok: false, error: 'none' } : { ok: true, result: JSON.stringify(code.includes('artillery-turret') && code.includes('"roboport"') ? [{ name: 'roboport', position: { x: 60, y: 0 } }]
      : { tick: 1, nests: [spawner(150)], own: [{ x: 0, y: 0, n: 3 }], polluted: CLOUD, turrets: {} }) }) };
    Object.assign(hands.looks, { p: { bridge, name: 'a1' }, memory, map: async () => ({ ok: true, value: { rect: { left_top: { x: -320, y: -320 }, right_bottom: { x: 320, y: 320 } } } }) });
    let text = '';
    const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { text ||= JSON.stringify(a[0].messages); ctl.abort(); return scripted.call(...a); } } as never;
    await executeRun({ agent: 'a1', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 100, maxSteps: 5 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board, agentNames: ['a1', 'a2'],
      connect: async () => ({ hands, close: () => {}, memory, tick: async () => 100 }) });
    return { text, looks: board.events().filter((e) => e.kind === 'border') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('in a run (run.ts): with artillery researched the holder gets the border as its turn, an open order goes first, without artillery nothing is looked at', { timeout: 60_000 }, async () => {
  const all = ['laser-turret', 'construction-robotics', 'artillery'];
  const turn = await firstPrompt({ researched: all });
  assert.match(turn.text, /Combat role, yours alone: the border .*1\. beside the roboport at 60, 0, 1 spawner in range that no gun has/);
  assert.deepEqual(turn.looks.map((e) => [e.agent, e.in_cloud, e.near, e.covered]), [['a1', 1, 0, 0]]);
  const order = await firstPrompt({ researched: all, order: true });
  assert.match(order.text, /Your task now is this order.*build the wall/);
  assert.doesNotMatch(order.text, /Combat role, yours alone/);
  const none = await firstPrompt({ researched: all.slice(0, 2) });
  assert.doesNotMatch(none.text, /the border/);
  assert.deepEqual(none.looks, []);
});
