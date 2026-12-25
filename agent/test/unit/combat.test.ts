// The combat role: how targets are ranked, the loop (kit, attack, rests), and its bound on model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CombatLoop, endsAssault, lackingItems, rankTargets, resting, CALLS_AN_HOUR, CHECK_MS, SHORT_LOOK_MS, STALL_MS, kitBag, DEATH_REST_MS, FAIL_REST_MS, type CombatDeps, type CombatJob, type Scouted } from '../../src/combat.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPlaybook } from '../../src/playbooks.ts';
import { STAY_NEAR_BASE, stayNearBase } from '../../src/team.ts';
import { threatLines } from '../../src/threats-tool.ts';
import { assess } from '../../../rig/src/threats.ts';
import { Board, type CombatRole } from '../../src/board.ts';
import { Ears } from '../../src/ears.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { callTool } from '../../src/loop.ts';
import type { Tool } from '../../src/tools.ts';
import { tankNestTool } from '../../src/tank-nest-tool.ts';
import { fakeHands } from './helpers.ts';

const spawner = (x: number, y = 0) => ({ x, y, worm: false });
const cloud = (...xs: number[]) => xs.map((x) => ({ cx: Math.floor(x / 32), cy: 0, p: 5 }));
const read = (nests: Scouted['nests'], polluted: Scouted['polluted']): Scouted => ({ nests, own: [{ x: 0, y: 0, n: 3 }], polluted, turrets: [], from: { x: 0, y: 0 } });

test('ranking: on the cloud by distance, then near it, none far from it; the place is a real nest, not the centre', () => {
  const wide = [spawner(300), spawner(330), spawner(360)];
  const t = rankTargets(read([spawner(600), spawner(-200), spawner(-1000), ...wide], cloud(300, 600)));
  assert.deepEqual(t.map((x) => [x.at.x, x.pollution]), [[300, 'on'], [600, 'on']]);
  assert.equal(t[0]!.spawners, 3);
  const n = rankTargets(read([spawner(-200), spawner(600)], cloud(600, -130)));
  assert.deepEqual(n.map((x) => [x.at.x, x.pollution]), [[600, 'on'], [-200, 'near']]);
});

test('a nest too big for tank_nest says so', () => {
  const t = rankTargets(read(Array.from({ length: 31 }, (_, i) => spawner(100 + i * 5)), cloud(100)));
  assert.match(t[0]!.big!, /^too big/);
});

test('a rest covers its place until it is over; the lacking lines become items', () => {
  const t = rankTargets(read([spawner(100)], cloud(100)))[0]!;
  assert.equal(resting(t, [{ x: 110, y: 0, until: 5, why: '' }], 4), true);
  assert.equal(resting(t, [{ x: 110, y: 0, until: 5, why: '' }], 5), false);
  assert.deepEqual(lackingItems(['30 more cannon-shell (you have 20, need 50)', 'fuel for the tank: 60 coal, 20 solid-fuel or 3 rocket-fuel in all', 'heavy-armor or better worn (you wear none)', 'a tank within 50 tiles or in your bag']),
    { 'cannon-shell': 30, 'solid-fuel': 20, 'heavy-armor': 1, tank: 1 });
});

type Answer = Record<string, unknown>;
function world(o: { nests?: Scouted['nests']; dry?: () => Answer; go?: () => Answer; alone?: boolean } = {}) {
  const role: CombatRole = { by: 'a1', phase: 'scout', since: 0, rests: [] };
  const log = { said: [] as string[], events: [] as Answer[], tank: [] as { x: number; dry_run: boolean }[], looks: 0, rests: [] as { ms: number; why: string }[] };
  const clock = { ms: 0 };
  const deps: CombatDeps = {
    agent: 'a1', role: () => role, now: () => clock.ms,
    note: async (p) => { if (p.phase) role.phase = p.phase; if (p.target === null) delete role.target; else if (p.target) role.target = p.target; if (p.left === null) delete role.left; else if (p.left) role.left = p.left; if (p.free === false) delete role.free; else if (p.free) role.free = true; if (p.rest) { log.rests.push({ ms: p.rest.ms, why: p.rest.why }); role.rests.push({ x: p.rest.x, y: p.rest.y, until: clock.ms + p.rest.ms, why: p.rest.why }); } },
    alone: async () => !!o.alone,
    look: async () => { log.looks++; const nests = o.nests ?? [spawner(100)]; return read(nests, cloud(...nests.map((n) => n.x))); },
    // the shape of tank_nest as the tool returns it
    tank: async (i) => { log.tank.push({ x: i.x, dry_run: i.dry_run }); return i.dry_run
      ? { ok: true, dry_run: true, cleared: false, spawners_left: 1, worms_left: 0, lacking: [], advice: 'go: about 300 seconds', ...o.dry?.() }
      : { seconds: 200, shells_used: 4, rounds_used: 100, turrets_lost: 0, tank_health: '2000/2000', seated: true, spawners_left: 0, worms_left: 0, ...(o.go?.() ?? { ok: true, cleared: true, killed: '1 spawners, 0 worms' }) }; },
    chests: async () => 'iron-chest at 1, 2: 40 cannon-shell (seen 2 minutes ago)',
    say: async (t) => { log.said.push(t); }, event: async (_, f) => { log.events.push(f); },
  };
  return { loop: new CombatLoop(deps), deps, role, log, clock };
}

test('a whole kit: the attack starts with no model call, and is told and recorded', async () => {
  const w = world();
  assert.equal(await w.loop.step(), 'acted');
  assert.deepEqual(w.log.tank.map((t) => t.dry_run), [true, false]);
  assert.deepEqual(w.log.said, ['Cleared the nest at 100, 0: 1 spawners, 0 worms destroyed, 4 shells.']);
  assert.equal(w.log.events[0]!.cleared, true);
  assert.equal(await w.loop.step(), 'idle'); // not again at once
});

test('with lasers and construction robots researched no tank attack starts: the nest is left to laser_strike and the status says so', async () => {
  const w = world();
  let lasers = true;
  w.deps.lasers = () => lasers;
  assert.equal(await w.loop.step(), 'idle');
  assert.deepEqual([w.log.tank, w.log.looks, w.log.said, w.role.free], [[], 0, [], true]);
  assert.match(w.loop.besides()!, /no tank attack starts: the nests are left to laser_strike/);
  lasers = false;
  w.clock.ms += CHECK_MS;
  assert.equal(await w.loop.step(), 'acted'); // gives the team's work back first
});

test('a word that ends the attack is not the nest\'s fault, and the next step waits a minute', async () => {
  const w = world({ go: () => ({ ok: false, cleared: false, reason: 'somebody waits for you: a new order or a chat line' }) });
  for (let i = 0; i < 3; i++) { assert.equal(await w.loop.step(), 'acted'); assert.equal(await w.loop.step(), 'idle'); w.clock.ms += 60_000; }
  assert.deepEqual(w.log.rests, []);
});

/** The ears of the fighter, with the owner's lines as they are typed. */
function hears() {
  const lines: { tick: number; kind: 'chat'; from: string; text: string; pings: [] }[] = [];
  const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async () => ({ ok: true }), book: new Rulebook(), me: 'a1', owners: ['hana'], agentNames: ['a1', 'a2'], isAgent: (n) => n === 'a2',
    ask: { provider: { id: 'x', complete: async () => { throw new Error('no model here'); } } }, minGapMs: 0 });
  return { ears, type: (text: string, from = 'hana') => { lines.push({ tick: 100 * (lines.length + 1), kind: 'chat', from, text, pings: [] }); } };
}

test('a full stop of the owner, to all or to the fighter, ends its tank_nest at the next safe point; other lines do not', async () => {
  for (const [text, from, ends] of [['stop', 'hana', true], ['everyone, stop', 'hana', true], ['a1, stop', 'hana', true], ['a2, stop', 'hana', false], ['stop', 'pax', false], ['nice shot', 'hana', false]] as const) {
    const h = hears(), asked: boolean[] = [];
    const tool = tankNestTool(endsAssault(h.ears, () => true), undefined, (async (_p: unknown, o: { ask?: () => Promise<boolean> }) => {
      asked.push(await o.ask!()); // the routine asks at each safe point and goes back between its turrets on a yes
      h.type(text, from);
      asked.push(await o.ask!());
      return { ok: false, cleared: false, killed: [], left: [] };
    }) as never);
    await tool.run(fakeHands().hands, { x: 1, y: 1, dry_run: false }, {} as never).catch((e: Error) => { if (asked.length < 2) throw e; });
    assert.deepEqual(asked, [false, ends], text);
  }
  const h = hears(); // heard already, or let go in the same breath
  h.type('stop'); await h.ears.poll();
  assert.equal(await endsAssault(h.ears, () => true)(), true);
  h.type('go on');
  assert.equal(await endsAssault(h.ears, () => true)(), false);
  const n = hears(); // clear_nest asks waiting(), and walks out of reach first (rig/test/unit/clear-nest.test.ts)
  n.type('stop');
  assert.equal(await n.ears.waiting(), true);
});

test('while a full stop holds no attack, no walk to the tank and no look begins, also when it is said during the look; after the release it goes', async () => {
  const w = world(), h = hears();
  w.deps.halted = () => h.ears.halted();
  h.type('stop');
  assert.equal(await w.loop.step(), 'idle'); // not polled yet
  await h.ears.poll();
  for (let i = 0; i < 3; i++) { w.clock.ms += 60_000; assert.equal(await w.loop.step(), 'idle'); }
  assert.deepEqual([w.log.tank, w.log.looks], [[], 0]);
  h.type('go on building'); await h.ears.poll();
  assert.equal(await w.loop.step(), 'acted');
  assert.deepEqual(w.log.tank.map((t) => t.dry_run), [true, false]);
  const during = hears(), m = world({ dry: () => { during.type('stop'); return {}; } });
  m.deps.halted = () => during.ears.halted();
  assert.equal(await m.loop.step(), 'idle');
  assert.deepEqual(m.log.tank.map((t) => t.dry_run), [true]);
  assert.equal(m.role.phase, 'scout');
});

test('a missing kit gives one turn that names the role, the items and the chests', async () => {
  const w = world({ dry: () => ({ ok: true, lacking: ['30 more cannon-shell (you have 20, need 50)'], advice: 'get what is lacking first' }) });
  const job = await w.loop.step() as CombatJob;
  assert.match(job.text, /^Combat role, yours alone/);
  assert.match(job.text, /30 more cannon-shell/);
  assert.match(job.text, /iron-chest at 1, 2/);
  assert.match(job.text, /Order: take it from chests first, then from machine outputs, then craft it\. The body of a dead player is only an option, and only one named without "careful"\./);
  assert.equal(w.log.tank.length, 1);
});

test('only the holder acts, and it drops its duties unless it is alone', async () => {
  const w = world();
  assert.equal(await w.loop.drops(), true);
  w.role.by = 'a2';
  assert.equal(await w.loop.step(), 'idle');
  assert.equal(await w.loop.drops(), false);
  assert.equal(await world({ alone: true }).loop.drops(), false);
});

test('an attack that broke off for good rests the nest at once, also when some of it was destroyed, and is told', async () => {
  const w = world({ go: () => ({ ok: false, cleared: false, broke_off: true, killed: '3 spawners, 0 worms', reason: 'broke off for good: only 19 of the turrets are left' }) });
  assert.equal(await w.loop.step(), 'acted');
  assert.equal(w.log.rests[0]!.ms, FAIL_REST_MS);
  assert.match(w.log.said[0]!, /^I gave up the nest at 100, 0 and drove home after destroying 3 spawners, 0 worms/);
});

test('a death rests the target; two failures without a kill rest it longer, and the next one is taken', async () => {
  const dead = world({ go: () => ({ ok: false, cleared: false, interrupted: 'died' }) });
  await dead.loop.step();
  assert.equal(dead.log.rests[0]!.ms, DEATH_REST_MS);
  const w = world({ nests: [spawner(100), spawner(300)], go: () => ({ ok: false, cleared: false, reason: 'the tank did not get there', next: 'another nest' }) });
  for (let i = 0; i < 3; i++) { await w.loop.step(); w.clock.ms += 60_000; }
  assert.deepEqual(w.log.rests.map((r) => r.ms), [FAIL_REST_MS]);
  assert.deepEqual(w.log.tank.filter((t) => !t.dry_run).map((t) => t.x), [100, 100, 300]);
});

test('an attack ended by an order is no failure', async () => {
  const w = world({ go: () => ({ ok: false, cleared: false, interrupted: 'takeover' }) });
  for (let i = 0; i < 4; i++) { await w.loop.step(); w.clock.ms += 60_000; }
  assert.equal(w.log.rests.length, 0);
});

test('nothing fits: said once, and the kit is stocked for the largest; a whole kit starts no attack', async () => {
  const big = Array.from({ length: 32 }, (_, i) => spawner(100 + i * 5));
  const w = world({ nests: big, dry: () => ({ ok: true, lacking: [], advice: 'do not: too big' }) });
  for (let i = 0; i < 3; i++) { assert.equal(await w.loop.step(), 'idle'); w.clock.ms += 60_000; }
  assert.equal(w.log.said.length, 1);
  assert.ok(w.log.tank.every((t) => t.dry_run));
});

/** A game hour of steps every 5 s, each turn taking `steps` model calls. */
async function hour(w: ReturnType<typeof world>, steps: number): Promise<number> {
  let calls = 0;
  for (; w.clock.ms < 60 * 60_000; w.clock.ms += 5000) {
    const r = await w.loop.step();
    if (typeof r === 'object') { calls += steps; r.done(steps); }
  }
  return calls;
}

test('an hour with no target that fits and a kit that never gets complete: at most 30 model calls', async (t) => {
  const big = Array.from({ length: 32 }, (_, i) => spawner(100 + i * 5));
  const lacking = () => ({ ok: true, lacking: ['50 more cannon-shell (you have 0, need 50)'], advice: 'do not: too big' });
  for (const steps of [3, 10, 40]) {
    const calls = await hour(world({ nests: big, dry: lacking }), steps);
    t.diagnostic(`${steps} calls a turn: ${calls} in the hour`);
    assert.ok(calls <= Math.max(steps, CALLS_AN_HOUR), `${calls}`);
  }
  // a gap that goes back and forth is no progress
  let n = 0;
  const swaying = () => ({ ok: true, lacking: [`${n++ % 2 ? 50 : 49} more cannon-shell (x)`] });
  const calls = await hour(world({ nests: big, dry: swaying }), 10);
  assert.ok(calls <= CALLS_AN_HOUR + 10, `${calls}`);
});

test('a gap that gets smaller is gone on with after a minute', async () => {
  let need = 50;
  const w = world({ dry: () => ({ ok: true, lacking: [`${need} more cannon-shell (x)`] }) });
  w.deps.bag = async () => String(need); // shells fetched show in the bag
  (await w.loop.step() as CombatJob).done(10);
  need = 30; w.clock.ms += 60_000;
  assert.equal(typeof await w.loop.step(), 'object');
});

const POS = { x: 100, y: 0 };

test('an interrupted attack that left turrets out there goes back to the same target, also after a new loop', async () => {
  let goes = 0;
  const w = world({ nests: [spawner(100), spawner(400)], dry: () => ({ ok: true, lacking: [], advice: 'go: about 300 seconds', ...(goes === 1 ? { left_standing: [{ x: 80, y: 0 }] } : {}) }),
    go: () => (++goes === 1 ? { ok: false, cleared: false, interrupted: 'order', reason: 'somebody waits for you', left_standing: [{ x: 80, y: 0 }] } : { ok: true, cleared: true, killed: '1 spawners, 0 worms' }) });
  assert.equal(await w.loop.step(), 'acted');
  assert.deepEqual(w.role.left, POS);
  w.clock.ms += 2 * 60_000;
  const again = new CombatLoop(w.deps); // a restart: only the board is left
  assert.equal(await again.step(), 'acted');
  assert.deepEqual(w.log.tank.filter((t) => !t.dry_run).map((t) => t.x), [100, 100]);
  assert.equal(w.log.looks, 1, 'the kept place needs no new look');
  assert.equal(w.role.left, undefined);
});

test('turrets picked up meanwhile: the note goes', async () => {
  const w = world();
  w.role.left = POS;
  await w.loop.step();
  assert.equal(w.role.left, undefined);
});

test('a phase of a crashed attack is cleared when the run begins, its target kept for the turrets', async () => {
  const w = world();
  w.role.phase = 'attack';
  w.role.target = POS;
  await w.loop.start();
  assert.deepEqual([w.role.phase, w.role.target, w.role.left], ['scout', undefined, POS]);
});

test('a short kit: the dry run comes every 4 minutes, at once when the bag changed', async () => {
  let bag = 'a';
  const w = world({ dry: () => ({ ok: true, lacking: ['30 more cannon-shell (you have 0, need 30)'], advice: 'get what is lacking first' }) });
  w.deps.bag = async () => bag;
  const step = async (ms: number) => { w.clock.ms = ms; await w.loop.step(); return w.log.tank.length; };
  assert.equal(await step(0), 1);
  assert.equal(await step(60_000), 1);
  assert.equal(await step(SHORT_LOOK_MS - 1), 1);
  assert.equal(await step(SHORT_LOOK_MS + CHECK_MS), 2);
  bag = 'b';
  assert.equal(await step(SHORT_LOOK_MS + 2 * CHECK_MS), 3);
});

test('a teammate that is away does not take the duties: the holder drops none; one at home does', async (c) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'combat-alone-'));
  c.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [surface, drops] of [['vulcanus', false], ['nauvis', true]] as const) {
    const board = new Board(path.join(dir, surface));
    await board.heartbeat('kit');
    await board.heartbeat('mira');
    board.surface = surface;
    await board.moved('mira');
    board.surface = 'nauvis';
    await board.setCombat('kit');
    const w = world();
    const loop = new CombatLoop({ ...w.deps, agent: 'kit', role: () => board.combat(), alone: async () => !board.combatAside('kit') });
    assert.equal(await loop.drops(), drops, surface);
  }
});

test('with no holder the prompt texts are those of main', async () => {
  assert.equal(loadPlaybook('defence').hash, '57d8ecfc');
  assert.match(STAY_NEAR_BASE, /\(playbook defence\)/);
  assert.equal(stayNearBase(false), STAY_NEAR_BASE);
  assert.match(stayNearBase(true), /\(playbook combat\)/);
  const t = assess(read([spawner(100)], cloud(100)), { x: 0, y: 0 });
  assert.match(threatLines(t, 320).join('\n'), /\(playbook defence\)/);
  assert.match(threatLines(t, 320, 'combat').join('\n'), /\(playbook combat\)/);
});

const STOOD = { left_standing: [{ x: 80, y: 0 }] };
const SHORT = { lacking: ['30 more cannon-shell (you have 0, need 30)'], advice: 'get what is lacking first: 30 more cannon-shell (you have 0, need 30)' };

test('turrets stand and the kit is short: the note stays, a turn fetches them; after two tries the place rests with one line', async () => {
  const w = world({ dry: () => ({ ...SHORT, ...STOOD }) });
  w.role.left = POS;
  for (let i = 0; i < 60; i++) {
    const r = await w.loop.step();
    if (typeof r === 'object') { assert.match(r.text, /1 turret of your attack on the nest at 100, 0 still stand round 80, 0[^]*not to the nest[^]*pick_up_entity/); r.done(3); }
    assert.deepEqual(w.role.left, POS);
    w.clock.ms += 60_000;
  }
  assert.deepEqual(w.log.rests, [{ ms: FAIL_REST_MS, why: 'turrets left standing' }]);
  assert.deepEqual(w.log.said, ['My turrets at 100, 0 still stand after two tries. I leave them for now.']);
  assert.ok(w.log.tank.every((t) => t.dry_run));
});

test('turrets stand at a dead nest: the call without dry_run fetches them, also with a short kit', async () => {
  const w = world({ dry: () => ({ ...SHORT, ...STOOD, spawners_left: 0 }), go: () => ({ ok: true, cleared: true }) });
  w.role.left = POS;
  assert.equal(await w.loop.step(), 'acted');
  assert.deepEqual([w.log.tank.map((t) => t.dry_run), w.role.left], [[true, false], undefined]);
  assert.deepEqual(w.log.said, ['I picked up my turrets at 100, 0.']);
});

test('a cleared nest that leaves turrets standing twice rests; the note goes when none stands', async () => {
  let stand = true;
  const w = world({ dry: () => (stand ? STOOD : {}), go: () => ({ ok: true, cleared: true, killed: '1 spawners, 0 worms', ...(stand ? STOOD : {}) }) });
  for (let i = 0; i < 4; i++) { await w.loop.step(); w.clock.ms += 60_000; }
  assert.deepEqual([w.log.tank.filter((t) => !t.dry_run).length, w.log.rests.map((r) => r.ms), w.role.left], [2, [FAIL_REST_MS], POS]);
  stand = false;
  w.clock.ms += FAIL_REST_MS;
  await w.loop.step();
  assert.equal(w.role.left, undefined);
});

const AWAY = { where: 'away' as const, x: 100, y: 50, tiles: 100, holds: { 'cannon-shell': 42, 'gun-turret': 29, 'piercing-rounds-magazine': 1910, stone: 3 }, seen: '12 min ago' };
const FIRST_WALK = { tank: AWAY, lacking: [], advice: 'first walk to your tank, it stands at 100, 50, 100 tiles from you; then the same call' };

test('a whole kit in a tank parked far off: code walks there, with no model call, and attacks', async () => {
  let there = false;
  const w = world({ dry: () => (there ? {} : FIRST_WALK) }), walked: unknown[] = [];
  w.deps.walk = async (p) => { walked.push(p); there = true; return { ok: true }; };
  assert.deepEqual([await w.loop.step(), await w.loop.step()], ['acted', 'acted']);
  assert.deepEqual([walked, w.log.tank.map((t) => t.dry_run)], [[{ x: 100, y: 50 }], [true, true, false]]);
});

test('a full stop during the walk to the tank ends that walk, and it is no failed try: after the release it walks again', async () => {
  const h = hears(), w = world({ dry: () => FIRST_WALK }), ends: unknown[] = [];
  w.deps.halted = () => h.ears.halted();
  const tool = { name: 'walk_to', description: '', input_schema: { type: 'object', properties: {} }, run: (_h: unknown, _i: unknown, o: { signal: AbortSignal }) => new Promise((done) => {
    const late = setTimeout(() => done({ ok: false, reason: 'walked on' }), 3000);
    o.signal.addEventListener('abort', () => { clearTimeout(late); done({ ok: false, reason: 'on the way' }); }, { once: true });
    setTimeout(() => h.type('stop'), 50);
  }) } as unknown as Tool;
  w.deps.walk = async (p, ordered) => { const c = await callTool(tool, fakeHands().hands, p, { limitMs: 10_000, ...(ordered ? { ordered } : {}) }); ends.push(c.why); return c.result; };
  for (let i = 1; i <= 4; i++) { // more often than the tries it has
    assert.equal(await w.loop.step(), 'acted');
    assert.equal(ends.length, i);
    assert.equal(await w.loop.step(), 'idle');
    h.type('go on'); await h.ears.poll();
  }
  assert.deepEqual(ends, ['takeover', 'takeover', 'takeover', 'takeover']);
});

test('three walks that do not get to the tank: the model gets the way as its job, not a fourth walk', async () => {
  let walks = 0;
  const w = world({ dry: () => FIRST_WALK });
  w.deps.walk = async () => { walks++; throw new Error('stuck'); };
  for (let i = 0; i < 3; i++) assert.equal(await w.loop.step(), 'acted');
  const job = await w.loop.step() as CombatJob;
  assert.match(job.text, /Your tank stands at 100, 50, 100 tiles from you[^]*3 walks there failed, the last one: stuck\. Find another way round/);
  assert.equal(walks, 3);
  job.done(2);
  for (w.clock.ms = CHECK_MS; w.clock.ms <= STALL_MS + CHECK_MS; w.clock.ms += CHECK_MS) assert.equal(await w.loop.step(), 'idle');
  assert.equal(w.role.free, true, 'it does not stand still for a tank it cannot reach');
  assert.ok(w.log.tank.length <= 6, `the map is not opened every minute for it: ${w.log.tank.length}`);
});

test('a tank it could not walk to and that comes in sight later: looked at in the next minute, the team\'s work goes back, the attack starts', async () => {
  let near = false;
  const w = world({ dry: () => (near ? {} : FIRST_WALK) });
  w.deps.bag = async () => String(near);
  w.deps.walk = async () => ({ ok: false, reason: 'water all round' });
  for (let i = 0; i < 3; i++) await w.loop.step();
  (await w.loop.step() as CombatJob).done(2);
  for (w.clock.ms = CHECK_MS; w.clock.ms <= STALL_MS + CHECK_MS; w.clock.ms += CHECK_MS) await w.loop.step();
  assert.equal(w.role.free, true);
  assert.match(w.loop.besides()!, /still lacks the way to your tank/);
  near = true;
  assert.deepEqual([await w.loop.step(), w.role.free, await w.loop.step()], ['acted', undefined, 'acted']);
  assert.equal(w.log.tank.at(-1)!.dry_run, false);
});

test('the prepare text says where the tank stands, what it held, what is really missing, and to wait no longer than a minute', async () => {
  const w = world({ dry: () => ({ ...SHORT, tank: AWAY }) });
  const { text } = await w.loop.step() as CombatJob;
  assert.match(text, /Your tank stands at 100, 50, 100 tiles from you, and held 42 cannon-shell, 1910 piercing-rounds-magazine, 29 gun-turret \(seen 12 min ago\)\. That is counted already: do not ask for a tank/);
  assert.match(text, /Get exactly this, nothing more: 30 more cannon-shell[^]*Known places: iron-chest at 1, 2[^]*clear_belt[^]*no wait is longer than 60 seconds/);
  assert.equal(w.loop.preparing(), true);
});

test('the kit text names the health of the tank in percent, and nothing when it is not known', async () => {
  const text = async (tank: Answer) => (await world({ dry: () => ({ ...SHORT, tank }) }).loop.step() as CombatJob).text;
  assert.match(await text({ ...AWAY, health: 1210, max_health: 2000 }), /\(seen 12 min ago\); its health was 60 %\. That is counted already/);
  assert.match(await text({ ...AWAY, where: 'parked', seen: undefined, health: 2000, max_health: 2000 }), /29 gun-turret; its health is 100 %\./);
  assert.doesNotMatch(await text(AWAY), /health/);
});

test('a kit that comes no nearer for 3 minutes frees the holder for the team\'s work, close to its tank; a whole kit takes it back before the attack', async () => {
  let short = true;
  const w = world({ dry: () => (short ? { ...SHORT, tank: AWAY } : {}) });
  w.deps.bag = async () => String(short);
  (await w.loop.step() as CombatJob).done(3);
  w.clock.ms = STALL_MS - 1;
  assert.equal(await w.loop.step(), 'idle');
  assert.deepEqual([w.role.free, w.loop.besides()], [undefined, undefined]);
  w.clock.ms = STALL_MS + CHECK_MS;
  assert.equal(await w.loop.step(), 'idle');
  assert.equal(w.role.free, true);
  assert.match(w.loop.besides()!, /still lacks 30 more cannon-shell[^]*within 200 tiles of your tank at 100, 50/);
  short = false; w.clock.ms += CHECK_MS;
  assert.equal(await w.loop.step(), 'acted');
  assert.deepEqual([w.role.free, w.log.tank.every((t) => t.dry_run)], [undefined, true], 'the units go back first');
  assert.equal(await w.loop.step(), 'acted');
  assert.equal(w.log.tank.at(-1)!.dry_run, false);
});

test('the short waits hold while it prepares and in its own turns, not in the team\'s work of a free holder', async () => {
  let need = 30;
  const w = world({ dry: () => ({ lacking: [`${need} more cannon-shell (x)`] }) });
  w.deps.bag = async () => String(need);
  (await w.loop.step() as CombatJob).done(1);
  assert.equal(w.loop.preparing(), true, 'not free: also between its turns');
  w.clock.ms = STALL_MS + CHECK_MS;
  assert.equal(await w.loop.step(), 'idle');
  assert.deepEqual([w.role.free, w.role.phase, w.loop.preparing()], [true, 'prepare', false], 'the team\'s work: its waits are not cut');
  need = 20; w.clock.ms += CHECK_MS;
  const job = await w.loop.step() as CombatJob;
  assert.deepEqual([w.role.free, w.loop.preparing()], [true, true], 'its own turn');
  job.done(1);
  assert.equal(w.loop.preparing(), false);
  need = 10; w.clock.ms += CHECK_MS;
  assert.equal(typeof await w.loop.step(), 'object');
  w.clock.ms += CHECK_MS; // that turn threw: done was never told
  assert.equal(await w.loop.step(), 'idle');
  assert.equal(w.loop.preparing(), false);
});

test('progress puts the 3 minutes off, a gap that sways does not; a restart ends the free time', async () => {
  let need = 30;
  const w = world({ dry: () => ({ lacking: [`${need} more cannon-shell (x)`] }) });
  w.deps.bag = async () => String(need);
  const at = async (ms: number, n: number) => { need = n; w.clock.ms = ms; const r = await w.loop.step(); if (typeof r === 'object') r.done(1); return w.role.free; };
  await at(0, 30);
  assert.equal(await at(170_000, 20), undefined);
  assert.equal(await at(240_000, 25), undefined, '70 s after the last progress');
  assert.equal(await at(330_000, 21), undefined);
  assert.equal(await at(170_000 + STALL_MS + CHECK_MS, 24), true);
  await new CombatLoop(w.deps).start();
  assert.equal(w.role.free, undefined);
});

test('only the kit in the bag and the tank count as a change', () => {
  const kit = [{ name: 'cannon-shell', count: 8 }, { name: 'tank', count: 1 }];
  assert.equal(kitBag([...kit, { name: 'iron-plate', count: 5 }]), kitBag([{ name: 'stone', count: 50 }, ...kit]));
  assert.notEqual(kitBag(kit), kitBag(kit.slice(1)));
  assert.notEqual(kitBag(kit, [42]), kitBag(kit, [40]));
});

test('fuel counts as a change only when it becomes enough or too little, with what the tank holds', () => {
  const coal = (count: number) => [{ name: 'cannon-shell', count: 8 }, { name: 'coal', count }];
  assert.equal(kitBag(coal(70)), kitBag(coal(65)));
  assert.notEqual(kitBag(coal(70)), kitBag(coal(50)));
  assert.deepEqual([kitBag(coal(60)) === kitBag(coal(70)), kitBag(coal(59)) === kitBag(coal(60))], [true, false], '60 are enough');
  assert.equal(kitBag([{ name: 'cannon-shell', count: 8 }, { name: 'solid-fuel', count: 20 }]), kitBag(coal(70)), 'of whatever kind');
  const tank = [{ name: 'coal', count: 45 }];
  assert.notEqual(kitBag(coal(10), undefined, tank), kitBag(coal(15), undefined, tank));
  assert.equal(kitBag(coal(15), undefined, tank), kitBag(coal(40), undefined, tank));
});
