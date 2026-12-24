// Unit: an agent that is attacked shoots back at once, whatever it is doing, and is told afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { attacker, selfDefence, type DefenceOptions } from '../../src/self-defence.ts';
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
