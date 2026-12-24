// Unit: an agent that is attacked shoots back at once, whatever it is doing, and is told afterwards.
import { noteSeen } from '../../../rig/src/refuge.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { attacker, CAR_LOOK_MS, DRIVE_AGAIN_MS, selfDefence, TANK_HOME, TANK_LEAST, type DefenceOptions } from '../../src/self-defence.ts';
import { callTool } from '../../src/loop.ts';
import type { Combat, Enemy } from '../../../rig/src/combat.ts';
import type { FightResult } from '../../../rig/src/routines/fight.ts';
import { rest } from '../../../rig/src/cancel.ts';
import type { Hands, Tool } from '../../src/tools.ts';
import { noteFoes } from '../../src/fight-tool.ts';
import { seenEnemies } from '../../src/death.ts';
import { Memory } from '../../../rig/src/memory.ts';

const biter = (distance: number, count = 3): Enemy => ({ name: 'small-biter', kind: 'unit', count, nearest: { x: distance, y: 0 }, distance });
const worm = (distance: number): Enemy => ({ name: 'small-worm-turret', kind: 'turret', count: 1, nearest: { x: distance, y: 0 }, distance });
const combat = (o: Partial<Combat> = {}): Combat => ({ tick: 0, position: { x: 0, y: 0 }, health: 250, maxHealth: 250, gun: 'pistol', ammo: 'firearm-magazine', magazines: 10, loadedSlot: 1, selectedSlot: 1, spare: 0, armour: null, enemies: [], turrets: [], alerts: [], ...o });
const won: FightResult = { ok: true, reason: 'no enemy on screen any more', enemies_seen: { 'small-biter': 3 }, enemies_left: 0, health: 200, max_health: 250, magazines_left: 2, destroyed: [] };

function body(over: Partial<DefenceOptions> = {}) {
  const st = { c: combat(), fights: 0, steps: [] as { x: number; y: number }[], t: 0 };
  const d = selfDefence({
    read: async () => st.c, hands: {}, now: () => st.t,
    fight: async () => { st.fights++; st.c = combat({ health: 200 }); return won; },
    stepAway: async (to) => { st.steps.push(to); return { ok: true }; }, ...over,
  });
  return { st, d, later: (ms = 1000) => { st.t += ms; } };
}

test('what counts as an attack: a moving enemy within 12 tiles, or any enemy while health falls', () => {
  assert.equal(attacker(combat({ enemies: [biter(12)] }), false)?.name, 'small-biter');
  assert.equal(attacker(combat({ enemies: [biter(12.1)] }), false), undefined);
  assert.equal(attacker(combat({ enemies: [biter(20)] }), true)?.name, 'small-biter');
  assert.equal(attacker(combat({ enemies: [worm(10)] }), false), undefined, 'a worm that does not hit is left alone');
  assert.equal(attacker(combat({ enemies: [] }), true), undefined, 'hurt by something else: nothing to shoot');
  assert.equal(attacker(combat({ health: null, enemies: [biter(1)] }), true), undefined, 'dead');
});

test('biters come during a long tool: it is stopped, the body fights without a model call, and one line tells it', async () => {
  const { st, d, later } = body();
  let ended = '';
  const gather = { name: 'gather', description: '', input_schema: { type: 'object' }, run: async (_h: Hands, _i: unknown, ctx?: { signal: AbortSignal }) => { later(); st.c = combat({ enemies: [biter(5)] }); await rest(20_000, ctx!.signal); ended = 'stopped'; return { ok: false, reason: 'stopped' }; } } as unknown as Tool;
  const r = await callTool(gather, {} as Hands, {}, { limitMs: 30_000, defence: d });
  assert.equal(r.why, 'alarm');
  assert.equal(ended, 'stopped');
  await d.defend();
  assert.equal(st.fights, 1);
  const line = d.lines()!;
  assert.match(line, /^You were attacked at 0, 0 by 3 small-biter and shot back \(done for you\): no enemy on screen any more; 0 left, health 200 of 250; only 2 magazines left/);
  assert.equal(d.lines(), undefined, 'said once');
});

test('the fight tool and a chat line are not stopped by the alarm', async () => {
  const { st, d } = body();
  st.c = combat({ enemies: [biter(3)] });
  for (const name of ['fight', 'chat']) {
    const t = { name, description: '', input_schema: { type: 'object' }, run: async () => { await rest(700); return { ok: true }; } } as unknown as Tool;
    assert.equal((await callTool(t, {} as Hands, {}, { limitMs: 5000, defence: d })).why, undefined);
  }
});

test('health falls while the model thinks: the body fights, and the end of the wait waits for the fight', async () => {
  const { st, d } = body({ now: Date.now });
  st.c = combat({ health: 240, enemies: [biter(4)] });
  const calm = d.whileIdle();
  await rest(100);
  await calm();
  assert.equal(st.fights, 1);
});

test('no ammunition: said once in 30 s, no fight, and the work is not stopped again and again', async () => {
  const { st, d, later } = body();
  st.c = combat({ magazines: 0, ammo: null, loadedSlot: null, enemies: [biter(4)] });
  await d.defend();
  assert.equal(st.fights, 0);
  assert.match(d.lines()!, /^ATTACKED at 0, 0 by 3 small-biter, health 250 of 250, and you cannot shoot: your pistol has no ammunition/);
  later(29_000); assert.equal(await d.alarm(), false);
  later(1100); assert.equal(await d.alarm(), true);
});

test('a worm that hits is stepped away from, not fought', async () => {
  const { st, d, later } = body();
  st.c = combat({ enemies: [worm(15)] }); assert.equal(await d.alarm(), false);
  later(); st.c = combat({ health: 200, enemies: [worm(15)] });
  await d.defend();
  assert.equal(st.fights, 0);
  assert.deepEqual(st.steps, [{ x: -14, y: 0 }], 'outside its 25 tiles');
});

test('a worm that hits, own turrets behind: the step goes behind them, out of its reach', async () => {
  const { st, d, later } = body();
  const turrets = [{ x: -14, y: 0, loaded: true }];
  st.c = combat({ enemies: [worm(15)], turrets }); await d.alarm();
  later(); st.c = combat({ health: 200, enemies: [worm(15)], turrets });
  await d.defend();
  assert.deepEqual(st.steps, [{ x: -22, y: 0 }]);
});

test('hurt with nothing to shoot, on acid: it steps off and says so', async () => {
  const acid = async () => ({ box: { x1: -20, y1: -10, x2: 20, y2: 10 }, nests: [], turrets: [], acid: [{ x: 1, y: 0 }] });
  const { st, d, later } = body({ screen: acid });
  await d.defend();
  later();
  st.c = combat({ health: 220 });
  await d.defend();
  assert.equal(st.fights, 0);
  assert.equal(st.steps.length, 1);
  assert.ok(st.steps[0]!.x < -3);
  assert.match(d.lines()!, /stepped out of it.*Acid lies there/);
});

test('the line of a fight by a worm says where it reaches', async () => {
  const { st, d } = body({ fight: async () => ({ ...won, worm: { x: 24, y: 0, name: 'small-worm-turret' } }) });
  st.c = combat({ enemies: [biter(5)] });
  await d.defend();
  assert.match(d.lines()!, /small-worm at 24, 0 reaches 25 tiles round it: do not walk or stand there/);
});

test('few magazines in peace: said once in 10 minutes, nothing is stopped', async () => {
  const { st, d, later } = body();
  st.c = combat({ magazines: 2 });
  assert.equal(await d.alarm(), false);
  assert.match(d.lines()!, /^You carry only 2 magazines: take some from a team stock, else craft 10 firearm-magazine soon/);
  later(599_000); await d.alarm(); assert.equal(d.lines(), undefined);
  later(2000); await d.alarm(); assert.ok(d.lines());
});

test('a fight that can wait fetches ammunition first; a bite does not', async () => {
  let fetched = 0;
  const { st, d, later } = body({ rearm: async () => { fetched++; return 'Done for you first: you fetched 200.'; } });
  st.c = combat({ enemies: [biter(12)] });
  await d.defend();
  assert.equal(fetched, 1);
  assert.equal(st.fights, 1);
  assert.match(d.lines()!, /^Done for you first: you fetched 200\./);
  later(); st.c = combat({ health: 240, enemies: [biter(12)] }); await d.alarm();
  later(); st.c = combat({ health: 200, enemies: [biter(12)] });
  await d.defend();
  assert.equal(fetched, 1);
});

test('after rearming only unseen damage is left: the body steps away, no fight and no exception', async () => {
  const b = body({
    rearm: async () => { b.st.c = combat({ health: 200 }); return 'Done for you first: you fetched 200.'; },
    farLook: async () => combat({ health: 200 }),
  });
  b.st.c = combat({ enemies: [biter(12)] });
  await b.d.defend();
  assert.equal(b.st.fights, 0);
  assert.equal(b.st.steps.length, 1);
  assert.match(b.d.lines()!, /^Done for you first: you fetched 200\.\nSomething you could not see hurt you/);
});

/** Hurt by something not on the screen: health falls at every look while `burning`. */
function unseenBody(far: Combat['enemies'] = []) {
  let health = 250, burning = true, looks = 0;
  const b = body({ read: async () => combat({ health: burning ? health -= 5 : health }), farLook: async () => { looks++; return combat({ health, enemies: far }); } });
  return { ...b, looks: () => looks, stop: () => { burning = false; } };
}

test('hurt with nothing on the screen: one far look, and what it shows is fought', async () => {
  const b = unseenBody([biter(13)]);
  await b.d.defend(); b.later(); await b.d.defend();
  assert.equal(b.looks(), 1);
  assert.equal(b.st.fights, 1);
  assert.equal(b.st.steps.length, 0);
});

test('nothing even zoomed out (own fire, acid, anything unseen): one step of 8, then it leaves the area, no third interruption', async () => {
  const b = unseenBody();
  for (let i = 0; i < 60; i++) { await b.d.defend(); b.later(); } // the first read has nothing to compare with
  assert.equal(b.st.fights, 0);
  assert.equal(b.looks(), 2);
  assert.deepEqual(b.st.steps, [{ x: -8, y: 0 }, { x: 0, y: -30 }]);
  const said = b.d.lines()!;
  assert.match(said, /^Something you could not see hurt you at 0, 0: nothing to shoot even with the screen zoomed out, so you stepped 8 tiles away/);
  assert.equal(said.match(/you left the area, away \(you know of no turret of yours\)/g)?.length, 1);
  b.stop();
  b.later(2000);
  for (let i = 0; i < 30; i++) { b.later(); assert.equal(await b.d.alarm(), false); }
});

test('a spawner on screen is not the attacker: no step and no claim of a hit; a worm that reaches is', async () => {
  const nest: Enemy = { name: 'biter-spawner', kind: 'unit-spawner', count: 1, nearest: { x: 15, y: 0 }, distance: 15 };
  assert.equal(attacker(combat({ enemies: [nest] }), true), undefined);
  assert.equal(attacker(combat({ enemies: [nest, worm(20)] }), true)?.name, 'small-worm-turret');
  assert.equal(attacker(combat({ enemies: [worm(26)] }), true), undefined, 'out of its reach');
  const { st, d, later } = body();
  st.c = combat({ enemies: [nest] }); await d.defend();
  later(); st.c = combat({ health: 200, enemies: [nest] }); await d.defend();
  assert.equal(st.steps.length, 0);
  assert.equal(d.lines(), undefined);
});

test('a step that fails is not claimed', async () => {
  let health = 250;
  const { d, later } = body({ read: async () => combat({ health: health -= 5 }), farLook: async () => combat(), stepAway: async () => ({ ok: false, reason: 'blocked' }) });
  await d.defend(); later(); await d.defend();
  const said = d.lines()!;
  assert.match(said, /a step away from there failed/);
  assert.doesNotMatch(said, /you stepped/);
});

test('turrets the team saw loaded ten minutes ago are remembered from then, not from now; a later look of the own screen stays', async () => {
  const owner = {}, tick = 1_000_000;
  noteSeen(owner, { tick: tick - 100, turrets: [{ x: 9, y: 0, loaded: true }], friends: [] });
  const { st, d } = body({ owner: () => owner, turrets: async () => [{ x: -30, y: 0, age: 600_000 }, { x: 9, y: 0, age: 600_000 }] });
  st.c = combat({ tick, enemies: [{ ...biter(5), count: 60, near: 60 }] });
  await d.alarm(); await d.defend();
  assert.deepEqual([...noteSeen(owner, { tick, turrets: [], friends: [] }).turrets.values()].map((t) => [t.x, t.tick]), [[9, tick - 100], [-30, tick - 36_000]]);
});

test('an unseen source that goes on: the second time the body leaves towards its nearest own turrets', async () => {
  let health = 250;
  const turrets = [{ x: 60, y: 0, loaded: true }];
  const { st, d, later } = body({ read: async () => combat({ health: health -= 1.5, turrets }), farLook: async () => combat({ turrets }) });
  for (let i = 0; i < 40; i++) { await d.defend(); later(); }
  assert.deepEqual(st.steps, [{ x: -8, y: 0 }, { x: 30, y: 0 }]);
  assert.match(d.lines()!, /you left the area, towards your turrets at 60, 0/);
});

test('a death in self-defence knows what its looks showed: the kinds, or acid', async () => {
  const memory = new Memory();
  const onLook = (c: Combat, acid: { x: number; y: number }[]) => noteFoes(memory, c, acid);
  const acid = async () => ({ box: { x1: -20, y1: -10, x2: 20, y2: 10 }, nests: [], turrets: [], acid: [{ x: 1, y: 0 }] });
  const { st, d, later } = body({ onLook, screen: acid });
  st.c = combat({ tick: 60 }); await d.defend();
  later(); st.c = combat({ tick: 120, health: 220 }); await d.defend();
  assert.deepEqual(seenEnemies(memory, { x: 0, y: 0 }, 180)?.enemies, { 'acid puddle': 1 });
  later(); st.c = combat({ tick: 240, enemies: [biter(5)] }); await d.defend();
  assert.deepEqual(seenEnemies(memory, { x: 0, y: 0 }, 300)?.enemies, { 'small-biter': 3 });
});

test('attacked with an empty gun and magazines in the bag: the gun is loaded, then it shoots back', async () => {
  const loads: (string | undefined)[] = [];
  const { st, d } = body({ loadGun: async (item) => { loads.push(item); st.c = combat({ enemies: [biter(5)], magazines: 10, spare: 20 }); } });
  st.c = combat({ enemies: [biter(5)], ammo: null, magazines: 0, loadedSlot: null, spare: 30 });
  await d.defend();
  assert.deepEqual([loads.length, st.fights], [1, 1]);
});

test('attacked with an empty gun and nothing in the bag: nothing is loaded and it says so', async () => {
  let loads = 0;
  const { st, d } = body({ loadGun: async () => { loads++; } });
  st.c = combat({ enemies: [biter(5)], ammo: null, magazines: 0, loadedSlot: null });
  await d.defend();
  assert.deepEqual([loads, st.fights], [0, 0]);
  assert.match(d.lines()!, /you cannot shoot/);
});

test('in a vehicle there is no fight, which would get out among them: the model is told to drive away, twice a minute at the most', async () => {
  let seated = true;
  const { st, d, later } = body({ seated: async () => seated });
  st.c = combat({ enemies: [biter(5)] });
  await d.defend();
  assert.equal(st.fights, 0);
  assert.match(d.lines()!, /Enemies are at your car at 0, 0 and you sit in it.*drive_to a place away from them\. A walk stays in the car while they are near; when drive_to fails there, walk_to gets out/);
  later(6000);
  assert.equal(await d.alarm(), false);
  assert.equal(d.lines(), undefined);
  seated = false;
  later(6000);
  await d.defend();
  assert.equal(st.fights, 1);
});

// ----- by car

const got = { ok: true as const, from: { x: 0, y: 0 }, position: { x: 200, y: 0 }, tiles: 200, toward: 'turrets' as const };
test('seated idle, enemies come within 40 tiles: the car drives away at once, no fight, and one line tells it', async () => {
  let drives = 0;
  const { st, d, later } = body({ seated: async () => true, driveAway: async () => { drives++; st.c = combat({ position: { x: 200, y: 0 } }); return got; } });
  st.c = combat({ enemies: [biter(40.1, 15)] });
  await d.defend();
  assert.equal(drives, 0);
  later();
  st.c = combat({ enemies: [biter(40, 15)] });
  const calm = d.whileIdle(); // as while the model thinks
  await rest(50);
  await calm();
  assert.deepEqual([drives, st.fights], [1, 0]);
  assert.match(d.lines()!, /^15 enemies came near your car at 0, 0: you drove 200 tiles towards your turrets, to 200, 0 \(done for you\)\. You sit in the car: drive_to goes on from there\.$/);
  later();
  await d.defend();
  assert.equal(drives, 1, 'nothing near any more');
});

test('biters off the screen that come over the map are left in time; idle ones and those that go away are not, nor any with turrets of the team close by', async () => {
  const run = async (from: number, to: number, o: { turrets?: { x: number; y: number }[]; ticks?: number } = {}) => {
    let drives = 0, tick = 0, x = from;
    const { d, later } = body({ seated: async () => true, driveAway: async () => { drives++; return got; }, sight: async () => { const s = { tick, units: [{ x, y: 0 }] }; tick += o.ticks ?? 36; x += to - from; return s; }, turrets: async () => o.turrets ?? [] });
    await d.defend(); // two looks: it does not wait for the next round
    return drives;
  };
  assert.equal(await run(85, 77), 1);
  assert.equal(await run(85, 85), 0, 'idle');
  assert.equal(await run(77, 85), 0, 'goes away');
  assert.equal(await run(85, 77, { turrets: [{ x: 0, y: 40 }] }), 0);
  assert.equal(await run(85, 77, { turrets: [{ x: 0, y: 40.1 }] }), 1);
  assert.equal(await run(85, 77, { ticks: 121 }), 0, 'too long ago to say that it comes');
  assert.equal(await run(40, 40), 1, 'as near as a chaser');
});

test('on foot without a magazine and the car beside: away as soon as they come over the map', async () => {
  let drives = 0, tick = 0, comes = false, x = 80;
  const { st, d, later } = body({ seated: async () => false, carBeside: async () => true, driveAway: async () => { drives++; return got; }, sight: async () => ({ tick: (tick += 30), units: [{ x: comes ? (x -= 6) : x, y: 0 }] }) });
  st.c = combat({ magazines: 0, ammo: null, loadedSlot: null });
  await d.defend();
  assert.equal(drives, 0);
  comes = true; later();
  await d.defend();
  assert.equal(drives, 1);
});

test('seated: a running tool is not cut for it; under loaded turrets nothing is driven unless the body is hurt; an enemy in a turret\'s reach is the turret\'s', async () => {
  let drives = 0;
  const { st, d, later } = body({ seated: async () => true, driveAway: async () => { drives++; return got; } });
  st.c = combat({ enemies: [biter(10)] });
  assert.equal(await d.alarm(), false);
  later();
  st.c = combat({ enemies: [biter(10)], turrets: [{ x: 5, y: 0, loaded: true }] });
  await d.defend();
  assert.equal(drives, 0);
  later();
  st.c = combat({ health: 200, enemies: [biter(10)], turrets: [{ x: 5, y: 0, loaded: true }] });
  await d.defend();
  assert.equal(drives, 1);
});

test('under loaded turrets that do not hold them: the car is bitten, so it leaves', async () => {
  let drives = 0, health = 450;
  const { st, d, later } = body({ seated: async () => health, driveAway: async () => { drives++; return got; } });
  st.c = combat({ enemies: [biter(3)], turrets: [{ x: 5, y: 0, loaded: true }] });
  await d.defend(); later();
  health = 449; await d.defend(); later();
  assert.equal(drives, 0);
  health = 430; await d.defend();
  assert.equal(drives, 1);
});

test('the car cannot drive: said with the reason, tried again only after 10 s', async () => {
  let drives = 0;
  const { st, d, later } = body({ seated: async () => true, driveAway: async () => { drives++; return { ok: false as const, reason: 'the car has no fuel', seated: true }; } });
  st.c = combat({ enemies: [biter(20)] });
  await d.defend();
  assert.match(d.lines()!, /came near your car at 0, 0, and the car did not take you away: the car has no fuel\./);
  later(9999); await d.defend();
  assert.equal(drives, 1);
  later(1); await d.defend();
  assert.equal(drives, 2);
  assert.equal(st.fights, 0);
});

test('on foot with a car beside: without a magazine, or against more than it can shoot, it gets in and away; else it fights, and so it does without a car', async () => {
  const run = async (c: Partial<Combat>, beside = true, ok = true) => {
    let drives = 0;
    const { st, d } = body({ seated: async () => false, carBeside: async () => beside, driveAway: async () => { drives++; return ok ? got : { ok: false as const, reason: 'could not get into the car', seated: false }; } });
    st.c = combat(c);
    await d.defend();
    return { drives, fights: st.fights, line: d.lines() ?? '' };
  };
  const none = { magazines: 0, ammo: null, loadedSlot: null, spare: 0 };
  // juno at 545,-9: 10 magazines in a submachine gun, heavy armour, 31 enemies.
  const juno = { gun: 'submachine-gun', magazines: 10, armour: 'heavy-armor', enemies: [{ ...biter(10, 11) }, { name: 'medium-biter', kind: 'unit', count: 8, nearest: { x: 11, y: 0 }, distance: 11 }] };
  const empty = await run({ ...none, enemies: [biter(8)] });
  assert.deepEqual([empty.drives, empty.fights], [1, 0]);
  assert.match(empty.line, /with your car beside you at 0, 0: you got in and drove 200 tiles/);
  const crowd = await run(juno);
  assert.deepEqual([crowd.drives, crowd.fights], [1, 0]);
  const few = await run({ enemies: [biter(8)] });
  assert.deepEqual([few.drives, few.fights], [0, 1]);
  const turret = await run({ ...juno, turrets: [{ x: -20, y: 0, loaded: true }] });
  assert.deepEqual([turret.drives, turret.fights], [0, 1], 'a loaded turret on the screen: the fight goes behind it');
  const alone = await run(juno, false);
  assert.deepEqual([alone.drives, alone.fights], [0, 1]);
  const failed = await run(juno, true, false);
  assert.deepEqual([failed.drives, failed.fights], [1, 1]);
});

// ----- a tank, and work beside the own vehicle

test('seated in a tank: one small biter does not move it; a bite does, and so do more than 30 that come', async () => {
  const run = async (n: number, health = 2000, enemies: Enemy[] = []) => {
    let drives = 0, tick = 0, x = 85, now = 2000;
    const { st, d, later } = body({ seated: async () => ({ name: 'tank', health: now }), driveAway: async () => { drives++; return got; }, sight: async () => ({ tick: (tick += 36), units: ((x -= 8), Array.from({ length: n }, () => ({ x, y: 0 }))) }) });
    st.c = combat({ enemies });
    await d.defend(); later();
    now = health;
    await d.defend(); later();
    assert.equal(await d.alarm(), false);
    return { drives, fights: st.fights, line: d.lines() };
  };
  assert.deepEqual(await run(1, 2000, [biter(39, 1)]), { drives: 0, fights: 0, line: undefined });
  assert.deepEqual(await run(1, 2000, [biter(3, 1)]), { drives: 0, fights: 0, line: undefined }); // near and nothing lost
  assert.equal((await run(30)).drives, 0);
  assert.equal((await run(31)).drives > 0, true);
  assert.equal((await run(1, 1990, [biter(3, 1)])).drives, 1);
});

/** Two looks at a tank in which its health goes from 2000 to 1400, so long apart, with one small biter at this distance. */
const bitten = async (apart: number, o: { biter?: number; screen?: Combat['turrets']; team?: { x: number; y: number }[]; rounds?: number } = {}) => {
  let drives = 0, shoots = 0, health = 2000;
  const { st, d, later } = body({ seated: async () => ({ name: 'tank', health }), driveAway: async () => { drives++; return got; }, sight: async () => ({ tick: 1, units: [] }), turrets: async () => o.team ?? [],
    tankShoot: async () => { shoots++; return { ok: true, rounds: { cannon: 0, 'machine gun': o.rounds ?? 40 }, health, maxHealth: 2000 }; } });
  st.c = combat({ enemies: [biter(o.biter ?? 3, 1)], turrets: o.screen ?? [] });
  await d.defend();
  later(apart); health = 1400;
  await d.defend();
  return { drives, shoots, fights: st.fights, line: d.lines(), alarm: await d.alarm() };
};

test('seated in a tank: health lost during a long tool is no bite now, up to 3 s between two looks it is', async () => {
  assert.deepEqual(await bitten(120_000, { biter: 25 }), { drives: 0, shoots: 0, fights: 0, line: undefined, alarm: false });
  assert.equal((await bitten(CAR_LOOK_MS + 1)).drives, 0);
  assert.equal((await bitten(CAR_LOOK_MS)).drives, 1);
});

test('a bitten tank within 20 tiles of loaded own turrets stays and shoots, on the screen or known to the team; farther off or beside empty ones it leaves', async () => {
  const at = (x: number, loaded = true) => [{ x, y: 0, loaded }] as Combat['turrets'];
  for (const o of [{ screen: at(4) }, { screen: at(TANK_HOME) }, { team: [{ x: 0, y: TANK_HOME }] }]) {
    const r = await bitten(1000, o);
    assert.deepEqual([r.drives, r.shoots, r.fights, r.alarm], [0, 1, 0, false], JSON.stringify([o, r]));
    assert.match(r.line!, /^Your tank was bitten at 0, 0 beside your loaded turrets: it stayed there and shot back, 40 rounds \(done for you\); tank health 1400 of 2000\. Stay between the turrets until nothing is near\.$/);
  }
  for (const o of [{ screen: at(TANK_HOME + 0.1) }, { screen: at(4, false) }]) assert.deepEqual([(await bitten(1000, o)).drives, (await bitten(1000, o)).shoots], [1, 0], JSON.stringify(o));
  const silent = await bitten(1000, { screen: at(4), rounds: 0 });
  assert.equal(silent.drives, 0);
  assert.match(silent.line!, /it stayed there and did not shoot/);
});

/** A tank that was looked at once, unhurt; what it, the screen and the notes say is changed from there. look: one look, so long after the last. */
const inTank = async (o: { turrets?: Combat['turrets']; team?: { x: number; y: number }[]; shoot?: (over: (s: { health: number; maxHealth: number }) => boolean) => Promise<number> } = {}) => {
  const w = { health: 2000, body: 250, turrets: o.turrets ?? [], enemies: [biter(3, 1)], far: [] as { x: number; y: number }[], drives: 0, shoots: 0 };
  const { d, later } = body({ read: async () => combat({ health: w.body, enemies: w.enemies, turrets: w.turrets, half: { x: 20, y: 11 } }), seated: async () => ({ name: 'tank', health: w.health, maxHealth: 2000 }),
    driveAway: async () => { w.drives++; return got; }, sight: async () => ({ tick: 1, units: w.far }), turrets: async () => o.team ?? [],
    tankShoot: async (_s, over) => { w.shoots++; const n = await (o.shoot?.(over) ?? 40); return { ok: true, rounds: { cannon: 0, 'machine gun': n }, health: w.health, maxHealth: 2000 }; } });
  const look = async (ms = 1000) => { later(ms); await d.defend(); return [w.drives, w.shoots]; };
  await look();
  return { w, d, look };
};
const gun = (x: number, y = 0, loaded = true) => ({ x, y, loaded });

test('a bitten tank: of turrets on the screen only their ammunition counts, a note only for a place off the screen', async () => {
  const run = async (turrets: Combat['turrets'], team: { x: number; y: number }[]) => { const t = await inTank({ turrets, team }); t.w.health = 1400; return t.look(); };
  assert.deepEqual(await run([gun(4, 0, false)], [{ x: 4, y: 0 }]), [1, 0], 'dry on the screen, noted as loaded');
  assert.deepEqual(await run([gun(4, 0, false)], [{ x: 0, y: 15 }]), [1, 0], 'dry on the screen, another noted off it');
  assert.deepEqual(await run([], [{ x: 4, y: 0 }]), [1, 0], 'gone from the screen, still noted');
  assert.deepEqual(await run([], [{ x: 0, y: 11 }]), [1, 0], 'gone at the edge of the screen');
  assert.deepEqual(await run([], [{ x: 0, y: 11.1 }]), [0, 1], 'noted just off the screen');
  assert.deepEqual(await run([gun(4, 0, false), gun(-4)], []), [0, 1], 'one of them is loaded');
});

test('a bitten tank stays at 40 percent of its health and drives away just under it, also from what is off the screen', async () => {
  const run = async (health: number, far = false) => {
    const t = await inTank({ turrets: [gun(4)], team: [{ x: 4, y: 0 }] });
    t.w.health = health;
    if (far) { t.w.enemies = []; t.w.far = [{ x: 0, y: 14 }]; }
    return t.look();
  };
  assert.deepEqual(await run(2000 * TANK_LEAST), [0, 1]);
  assert.deepEqual(await run(2000 * TANK_LEAST - 1), [1, 0]);
  assert.deepEqual(await run(2000 * TANK_LEAST - 1, true), [1, 0]);
});

test('the turrets run dry, or the health falls under 40 percent, during a bout: it ends, and the next look drives, bitten again or not', async () => {
  for (const how of ['dry', 'dry, seen only with the wide screen', 'health'] as const) for (const rounds of [0, 40]) {
    const wide = how === 'dry, seen only with the wide screen';
    const t = await inTank({ turrets: wide ? [] : [gun(4)], team: wide ? [{ x: 0, y: 15 }] : [], shoot: async (over) => {
      assert.equal(over({ health: 2000 * TANK_LEAST, maxHealth: 2000 }), false);
      if (how === 'health') t.w.health = 2000 * TANK_LEAST - 1; else t.w.turrets = [gun(wide ? 0 : 4, wide ? 15 : 0, false)];
      const from = Date.now();
      while (!over({ health: t.w.health, maxHealth: 2000 })) { assert.ok(Date.now() - from < 3000, `${how}: the bout goes on`); await rest(10); }
      if (wide) t.w.turrets = []; // the zoom is back
      return rounds;
    } });
    t.w.health = 1400;
    assert.deepEqual(await t.look(), [0, 1], how);
    assert.match(t.d.lines()!, how === 'health' ? /Under 40 percent of its health it does not stay\.$/ : /No turret there has ammunition any more: do not stay there\.$/);
    assert.deepEqual(await t.look(600), [1, 1], `${how}, ${rounds} rounds`);
  }
});

test('a tank: health the body lost during a long tool is no bite now, up to 3 s between two looks it is', async () => {
  const run = async (apart: number) => { const t = await inTank({ turrets: [gun(4)] }); t.w.body = 200; return t.look(apart); };
  assert.deepEqual(await run(CAR_LOOK_MS + 1), [0, 0]);
  assert.deepEqual(await run(CAR_LOOK_MS), [0, 1]);
});

test('the gun of the tank does not fire: the bout says so and the next look drives away, bitten again or not', async () => {
  for (const rounds of [0, 40]) {
    let drives = 0, shoots = 0, health = 2000;
    const { d, later } = body({ read: async () => combat({ enemies: [biter(3, 1)], turrets: [gun(4)] }), seated: async () => ({ name: 'tank', health, maxHealth: 2000 }), driveAway: async () => { drives++; return got; }, sight: async () => ({ tick: 1, units: [] }),
      tankShoot: async () => { shoots++; return { ok: false, mute: true, reason: 'the machine gun does not fire', rounds: { 'machine gun': rounds }, health, maxHealth: 2000 }; } });
    await d.defend(); later(1000); health = 1400; await d.defend();
    assert.deepEqual([drives, shoots], [0, 1]);
    assert.match(d.lines()!, rounds ? /shot back, 40 rounds .*Its gun does not fire any more \(the machine gun does not fire\): it does not stay\.$/ : /did not shoot \(the machine gun does not fire\).*Its gun does not fire: it does not stay\.$/);
    later(600); await d.defend();
    assert.deepEqual([drives, shoots], [1, 1], String(rounds));
  }
});

test('turrets that run dry during a bout are told once with the look that showed it', async () => {
  const told: Combat['turrets'][] = [];
  let turrets = [gun(4)], health = 2000;
  const { d, later } = body({ read: async () => combat({ enemies: [biter(3, 1)], turrets, half: { x: 20, y: 11 } }), seated: async () => ({ name: 'tank', health, maxHealth: 2000 }), driveAway: async () => got, sight: async () => ({ tick: 1, units: [] }), turretsSeen: async (c) => { told.push(c.turrets); throw new Error('the board is busy'); },
    tankShoot: async (_s, over) => { turrets = [gun(4, 0, false)]; while (!over({ health, maxHealth: 2000 })) await rest(10); return { ok: true, rounds: { 'machine gun': 5 }, health, maxHealth: 2000 }; } });
  await d.defend(); later(1000); health = 1400; await d.defend();
  assert.deepEqual(told, [[gun(4, 0, false)]]);
});

test('a bout without a shot is not begun again for 10 s, one with shots at the next bite', async () => {
  for (const rounds of [0, 40]) {
    const t = await inTank({ turrets: [gun(4)], shoot: async () => rounds });
    const bite = (ms: number) => { t.w.health -= 50; return t.look(ms); };
    assert.deepEqual(await bite(1000), [0, 1]);
    assert.deepEqual(await bite(1000), [0, rounds ? 2 : 1]);
    for (let ms = 3000; ms <= DRIVE_AGAIN_MS - 1000; ms += 2000) await bite(2000);
    if (!rounds) { assert.deepEqual([t.w.drives, t.w.shoots], [0, 1]); await bite(1000); assert.deepEqual([t.w.drives, t.w.shoots], [0, 2]); }
  }
});

test('health lost during a bout is no new bite after it; what is lost from then on is', async () => {
  const t = await inTank({ turrets: [gun(4)], shoot: async () => { t.w.health = 1300; return 40; } });
  t.w.health = 1400;
  assert.deepEqual(await t.look(), [0, 1]);
  assert.deepEqual(await t.look(), [0, 1]);
  t.w.health = 1290;
  assert.deepEqual(await t.look(), [0, 2]);
});

test('at work beside the own vehicle: more than 5 that come, or a big one, end the tool and it gets in and off, whatever its magazines; 5 are fought there', async () => {
  const run = async (n: number, o: { beside?: boolean; enemies?: Enemy[]; turrets?: Combat['turrets'] } = {}) => {
    let drives = 0, tick = 0, x = 85;
    const { st, d, later } = body({ seated: async () => false, carBeside: async () => o.beside ?? true, driveAway: async () => { drives++; return got; }, sight: async () => { x -= 8; return { tick: (tick += 36), units: Array.from({ length: n }, () => ({ x, y: 0 })) }; } });
    st.c = combat({ gun: 'submachine-gun', magazines: 10, spare: 100, armour: 'heavy-armor', enemies: o.enemies ?? [], turrets: o.turrets ?? [] });
    const gather: Tool = { name: 'gather', description: '', input_schema: { type: 'object', properties: {} }, run: async (_h: Hands, _i: unknown, c?: { signal?: AbortSignal }) => { for (let i = 0; i < 12 && !c?.signal?.aborted; i++) { await rest(50); later(700); } return { ok: true, count: 300 }; } } as unknown as Tool;
    const r = await callTool(gather, {} as Hands, {}, { limitMs: 5000, defence: d });
    if (r.why === 'alarm') await d.defend();
    return { why: r.why, drives, fights: st.fights };
  };
  assert.deepEqual(await run(6), { why: 'alarm', drives: 1, fights: 0 });
  assert.deepEqual(await run(5), { why: undefined, drives: 0, fights: 0 }, 'they are not here yet');
  assert.deepEqual(await run(5, { enemies: [biter(10, 5)] }), { why: 'alarm', drives: 0, fights: 1 });
  assert.deepEqual(await run(0, { enemies: [{ ...biter(18, 1), name: 'big-biter' }] }), { why: 'alarm', drives: 1, fights: 0 });
  assert.deepEqual(await run(6, { beside: false }), { why: undefined, drives: 0, fights: 0 });
  assert.deepEqual(await run(6, { turrets: [{ x: 5, y: 0, loaded: true }] as Combat['turrets'] }), { why: undefined, drives: 0, fights: 0 });
});

test('3 biters fought beside the vehicle, then 15 more: the fight ends at once and it drives off; with no vehicle beside it is fought out', async () => {
  const run = async (beside: () => boolean, turrets: { x: number; y: number }[] = []) => {
    let drives = 0, cut = 0;
    const { st, d } = body({
      seated: async () => false, carBeside: async () => beside(), turrets: async () => turrets,
      driveAway: async () => { drives++; st.c = combat({ position: { x: 200, y: 0 } }); return got; },
      fight: async (_t, _s, signal) => { st.fights++; await rest(200, signal); st.c = combat({ enemies: [biter(6, 18)] }); await rest(1500, signal); if (signal.aborted) cut++; else st.c = combat(); return won; },
    });
    st.c = combat({ enemies: [biter(6, 3)] });
    const from = Date.now();
    await d.defend();
    return { drives, cut, fights: st.fights, ms: Date.now() - from, line: d.lines() ?? '' };
  };
  const off = await run(() => true);
  assert.deepEqual([off.drives, off.cut, off.fights], [1, 1, 1]);
  assert.ok(off.ms < 1300, String(off.ms));
  assert.match(off.line, /^18 enemies came near you, with your car beside you at 0, 0: you got in and drove 200 tiles/);
  assert.doesNotMatch(off.line, /shot back/);
  const alone = await run(() => false);
  assert.deepEqual([alone.drives, alone.cut, alone.fights], [0, 0, 1]);
  const home = await run(() => true, [{ x: 30, y: 0 }]);
  assert.deepEqual([home.drives, home.cut, home.fights], [0, 0, 1], 'towards the turrets');
  let n = 0; // beside it during the fight, not any more when it is to get in: three times, then it is fought out
  const flips = await run(() => n++ % 2 === 0);
  assert.deepEqual([flips.drives, flips.cut, flips.fights], [0, 3, 4]);
});

test('at home, a loaded turret of the team within 40 tiles: 6 small biters are fought beside the car, more than it can shoot are left', async () => {
  const run = async (enemies: Enemy[], turret: number) => {
    let drives = 0;
    const { st, d } = body({ seated: async () => false, carBeside: async () => true, driveAway: async () => { drives++; return got; }, turrets: async () => [{ x: turret, y: 0 }] });
    st.c = combat({ gun: 'submachine-gun', magazines: 10, spare: 100, armour: 'heavy-armor', enemies });
    await d.defend();
    return [drives, st.fights];
  };
  assert.deepEqual(await run([biter(8, 6)], 30), [0, 1]);
  assert.deepEqual(await run([biter(8, 6)], 40), [0, 1]);
  assert.deepEqual(await run([biter(8, 6)], 40.1), [1, 0]);
  assert.deepEqual(await run([biter(10, 40)], 30), [1, 0]);
});

test('a group comes, but at the look for the vehicle it was none: nothing is fought before it is there', async () => {
  let looks = 0, tick = 0, x = 85;
  const { d, st, later } = body({ seated: async () => false, carBeside: async () => true, driveAway: async () => got, sight: async () => { x -= 8; return { tick: (tick += 36), units: Array.from({ length: ++looks === 3 ? 5 : 6 }, () => ({ x, y: 0 })) }; } });
  st.c = combat({ magazines: 10, spare: 100 });
  assert.equal(await d.alarm(), false); // the first look says only where they are
  later();
  assert.equal(await d.alarm(), true);
  later();
  await d.defend();
  assert.deepEqual([looks, st.fights], [4, 0]);
  assert.equal(d.lines(), undefined);
});
