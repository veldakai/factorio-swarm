// A job outside the loaded turrets is an armed agent's (arms-first.ts), and a car found gone is forgotten by the whole team. The places
// and numbers of the first tests are those of 24 December: a pistol, 546 magazines, a lost turret 400 tiles away.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LossRead } from '../../../rig/src/losses.ts';
import { Memory } from '../../../rig/src/memory.ts';
import type { GapGhost } from '../../../rig/src/ghost-gaps.ts';
import type { DriveToOptions } from '../../../rig/src/routines/drive-to.ts';
import { SimCar } from '../../../rig/test/unit/drive-sim.ts';
import { armedFor, ARMS_FORGET_MS, ARMS_REST_MS, ArmsRest, leadsOutside, OWN_ROUNDS, type Arms } from '../../src/arms-first.ts';
import { Board } from '../../src/board.ts';
import { driveTool } from '../../src/drive-tool.ts';
import { standingOf } from '../../src/fight-tool.ts';
import { ghostSweep, SWEEP_MS } from '../../src/ghost-sweep.ts';
import { guardHands } from '../../src/hands-guard.ts';
import { say, ScriptedModel } from '../../src/model.ts';
import { executeRun } from '../../src/run.ts';
import { lossTracker, QUIET_MS, type Loss } from '../../src/losses.ts';
import { Ownership } from '../../src/ownership.ts';
import { fakeHands } from './helpers.ts';

type Pos = { x: number; y: number };
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const folder = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'arms-')); dirs.push(d); return d; };

const SMG = 'submachine-gun';
/** Loaded turrets from the eastern edge to the western line, none beyond it. */
const LINE: Pos[] = Array.from({ length: 12 }, (_, i) => ({ x: 98 - 30 * i, y: 46 }));
const OUTPOST: Pos = { x: -326, y: 294 }, INSIDE: Pos = { x: 60, y: 46 }, EAST: Pos = { x: 88, y: 50 };

/** Lost turrets, long enough ago; agents with their arms, their position on the board and their stocks. */
async function base(lost: Pos[] = [OUTPOST]) {
  const dir = folder(), clock = { t: 1_000_000 }, board = new Board(dir, { now: () => clock.t });
  const gone = lost.map((p): Loss => ({ name: 'gun-turret', kind: 'ammo-turret', ...p, tick: 1, at: clock.t, anchored: true, near: true, feeds: true } as Loss)); // a pumpjack works there
  const read = async (places: Loss[]): Promise<LossRead> => ({ tick: 1000, position: EAST, lost: [], hot: [], places: places.map((p) => ({ name: p.name, x: p.x, y: p.y, stands: false, ends: [] })) });
  await board.losses('lead', (b) => { b.list.push(...gone); });
  await board.turretLooks('lead', LINE.map((t) => ({ ...t, ammo: 10, tick: 1 })));
  clock.t += QUIET_MS;
  const agent = async (name: string, arms: Arms, o: { stock?: number } = {}) => {
    const me = { arms, waits: [] as string[], trips: [] as { turrets: number; magazines: number }[] };
    const stand = () => board.standing(name, { ...EAST, alive: true, armed: true, gun: me.arms.gun, magazines: me.arms.magazines });
    await stand();
    const t = lossTracker({ board, agent: name, memory: new Memory(), read, now: () => clock.t, arms: async () => me.arms, waits: (w) => me.waits.push(w),
      supply: async (need) => {
        me.trips.push(need);
        const n = Math.min(o.stock ?? 0, Math.max(0, need.magazines - me.arms.magazines));
        me.arms = { ...me.arms, magazines: me.arms.magazines + n };
        return n ? `Fetched ${n}` : undefined;
      } });
    return Object.assign(me, { stand, job: () => t.job() });
  };
  const holder = () => board.losses('lead', (b) => b.list.map((l) => l.by));
  return { dir, board, clock, agent, holder };
}

test('outside: more than 60 tiles in a row with no loaded turret in range, not exactly 60', () => {
  const at = (x: number) => ({ x, y: 0 });
  assert.equal(leadsOutside(at(0), at(78), [at(0)]), false); // 18 covered and 60 bare
  assert.equal(leadsOutside(at(0), at(84), [at(0)]), true);
  assert.equal(leadsOutside(at(0), at(84), [at(0), at(50)]), false);
  assert.equal(leadsOutside(at(0), at(60), []), false);
  assert.equal(leadsOutside(at(0), at(61), []), true);
  assert.equal(leadsOutside(EAST, OUTPOST, LINE), true);
  assert.equal(leadsOutside(EAST, INSIDE, LINE), false);
});

test('armed: a gun better than the pistol and 40 magazines beyond what the job loads', () => {
  assert.equal(OWN_ROUNDS, 40);
  assert.equal(armedFor({ gun: SMG, magazines: 40 }), true);
  assert.equal(armedFor({ gun: SMG, magazines: 39 }), false);
  assert.equal(armedFor({ gun: SMG, magazines: 50 }, 10), true);
  assert.equal(armedFor({ gun: SMG, magazines: 49 }, 10), false);
  assert.equal(armedFor({ gun: 'pistol', magazines: 546 }), false);
  assert.equal(armedFor({ gun: null, magazines: 546 }), false);
});

test('the case of 24 December: with a pistol the job far outside is left to an armed teammate, and the car a teammate drove off is not walked to', async () => {
  const s = await base(), juno = await s.agent('juno', { gun: 'pistol', magazines: 546 }), otto = await s.agent('otto', { gun: SMG, magazines: 200 });
  assert.equal(await juno.job(), undefined);
  assert.deepEqual(juno.trips, []); // no stock holds a gun
  assert.match(juno.waits.join(), /1 gun-turret round -326, 294 lies outside the loaded turrets: pistol, 546 magazines of 50; left to an armed teammate for 5 minutes/);
  assert.deepEqual(await s.holder(), [undefined]);
  assert.match((await otto.job())!, /round -326, 294/);
  assert.deepEqual(await s.holder(), ['otto']);
  // both had the car at -271, 182 on their record; otto took it at 09:05, kit looked for it at 09:08, juno walked there at 09:12
  const car = { x: -270.75, y: 182.16 }, home = { x: 32.9, y: 92.7 }, [o, j] = ['otto', 'juno'].map((n) => new Ownership(s.dir, n));
  o!.record('car', car); j!.record('car', car); j!.record('car', home);
  o!.move('car', car, { x: -226.8, y: 91.7 });
  const sim = new SimCar({ solid: () => false }, { x: -326, y: 294 });
  sim.gone = true; sim.seated = false;
  const hands = guardHands({ ...fakeHands().hands, ...sim.hands() } as never, { board: s.board, agent: 'juno', own: j! });
  const r = await driveTool(() => async () => undefined).run(hands, { x: 700, y: 294, dry_run: true });
  assert.match(String(r.reason), /Your car stands at 33,93/);
  assert.doesNotMatch(JSON.stringify(r), /-271,182/);
});

test('short of rounds only: fetched first, with 40 of its own beside the turret\'s; the job then goes to it', async () => {
  const s = await base(), kit = await s.agent('kit', { gun: SMG, magazines: 12 }, { stock: 500 });
  await s.agent('otto', { gun: SMG, magazines: 200 });
  const text = await kit.job();
  assert.match(text!, /round -326, 294[^]*Fetched 38/);
  assert.deepEqual(kit.trips[0], { turrets: 1, magazines: 50 });
  assert.equal(kit.arms.magazines, 50);
  assert.deepEqual(kit.waits, []);
});

test('the stocks have none: it rests for this agent, 5 minutes, one trip; work inside the turrets is still taken', async () => {
  const s = await base([OUTPOST, INSIDE]), kit = await s.agent('kit', { gun: SMG, magazines: 12 }), otto = await s.agent('otto', { gun: SMG, magazines: 200 });
  await s.board.losses('lead', (b) => { b.list[0]!.at -= 1; }); // the outpost waits longer: it comes first
  assert.match((await kit.job())!, /round 60, 46/);
  assert.equal(kit.waits.length, 1);
  assert.equal(kit.trips.filter((t) => t.magazines === 50).length, 1);
  await s.board.losses('lead', (b) => { b.list[1]!.done = true; });
  const wait = async (ms: number) => { s.clock.t += ms; await otto.stand(); await kit.stand(); };
  await wait(ARMS_REST_MS - 1);
  kit.arms = { gun: SMG, magazines: 300 };
  assert.equal(await kit.job(), undefined);
  await wait(1);
  assert.match((await kit.job())!, /round -326, 294/);
});

test('nobody comes for it: after 15 minutes it is taken with a pistol too; a teammate under an urgent order does not count as one who can', async () => {
  const s = await base(), juno = await s.agent('juno', { gun: 'pistol', magazines: 546 }), otto = await s.agent('otto', { gun: SMG, magazines: 200 });
  const wait = async (ms: number) => { s.clock.t += ms; await otto.stand(); await juno.stand(); };
  for (let i = 0; i < 3; i++, await wait(ARMS_REST_MS)) assert.equal(await juno.job(), undefined);
  assert.equal(juno.waits.length, 3);
  assert.match((await juno.job())!, /round -326, 294/);
  const t = await base(), kit = await t.agent('kit', { gun: 'pistol', magazines: 546 });
  await t.agent('otto', { gun: SMG, magazines: 200 });
  assert.ok((await t.board.postHuman('human:lead', 'otto', ['URGENT, look at the reactor at 900,900.'])).ok);
  assert.match((await kit.job())!, /round -326, 294/);
});

test('no outpost is left without care: no armed teammate, or one as short of the job\'s rounds, and the job is taken as it is', async () => {
  const s = await base(), juno = await s.agent('juno', { gun: 'pistol', magazines: 546 });
  await s.agent('kit', { gun: 'pistol', magazines: 500 });
  assert.match((await juno.job())!, /round -326, 294/);
  // twenty turrets at 10 magazines each: neither has 240
  const far = Array.from({ length: 20 }, (_, i) => ({ x: -326 + 2 * (i % 10), y: 294 + 2 * Math.floor(i / 10) }));
  const t = await base(far), a = await t.agent('kit', { gun: SMG, magazines: 100 });
  await t.agent('otto', { gun: SMG, magazines: 100 });
  assert.match((await a.job())!, /20 gun-turret/);
  assert.equal(a.waits.length, 0);
});

test('an order of a human that names the place is not held up', async () => {
  const s = await base(), juno = await s.agent('juno', { gun: 'pistol', magazines: 5 });
  await s.agent('otto', { gun: SMG, magazines: 200 });
  assert.ok((await s.board.postHuman('human:lead', 'juno', ['Build the lost turret at -326,294 again.'])).ok);
  assert.match((await juno.job())!, /round -326, 294/);
});

test('a gap outside the turrets: the same, and one inside is still given out', async () => {
  const pole = (x: number, y: number): GapGhost => ({ name: 'small-electric-pole', type: 'electric-pole', x, y, direction: 0, dark: ['1,1'] });
  const run = async (arms: Arms, mate: Arms, ghosts: GapGhost[]) => {
    const s = await base([]), waits: string[] = [], memory = new Memory();
    await s.agent('otto', mate);
    const bag = { 'small-electric-pole': 20 };
    s.clock.t += SWEEP_MS;
    await s.board.standing('otto', { ...EAST, alive: true, armed: true, ...mate });
    const sweep = ghostSweep({ agent: 'kit', board: s.board, memory, now: () => s.clock.t, trouble: () => false, arms: async () => arms, waits: (w) => waits.push(w), hands: {
      self: async () => ({ position: EAST, opened: 'none', cursor: null }), combat: async () => ({ tick: 1000, alerts: [], enemies: [] }) as never,
      bag: async () => { memory.remember('inventory', 'me', Object.entries(bag).map(([name, count]) => ({ name, count })), { tick: 1000, wall: s.clock.t }); return bag; }, look: async () => ghosts } });
    await sweep.job(); // looks; far gaps are left to nearer agents for a while
    s.clock.t += 5 * 60_000 - 1000;
    await s.board.standing('otto', { ...EAST, alive: true, armed: true, ...mate });
    return { text: (await sweep.job())?.text, waits };
  };
  const armed = { gun: SMG, magazines: 300 }, bare = { gun: SMG, magazines: 11 };
  const held = await run(bare, armed, [pole(-207.5, 220.5)]);
  assert.equal(held.text, undefined);
  assert.match(held.waits[0]!, /1 small-electric-pole at -207.5,220.5 lies outside/);
  assert.match((await run(bare, armed, [pole(-207.5, 220.5), pole(60.5, 46.5)])).text!, /at 60.5, 46.5/);
  assert.match((await run(armed, armed, [pole(-207.5, 220.5)])).text!, /-207.5, 220.5/);
  assert.match((await run(bare, bare, [pole(-207.5, 220.5)])).text!, /-207.5, 220.5/);
});

test('the board hears the gun from the screen read', async () => {
  const c = { position: EAST, health: 250, maxHealth: 250, gun: 'pistol', loadedSlot: 1, magazines: 10, spare: 5, enemies: [], turrets: [], alerts: [], tick: 1 };
  const me = standingOf(c as never);
  assert.equal(me.gun, 'pistol');
  const board = new Board(folder());
  await board.standing('juno', me);
  assert.deepEqual(await board.losses('juno', (b) => b.who!.map((w) => w.arms)), [{ gun: 'pistol', magazines: 15 }]);
});

test('a resting job is taken at the first ask 15 minutes or more after it first rested, however seldom it is asked; after an hour it is another job', () => {
  const MIN = 60_000, T0 = 1_000_000;
  for (const [every, taken] of [[5, 15], [11, 22], [16, 16], [59, 59], [60, 60]] as const) {
    const rest = new ArmsRest();
    let at = 0;
    while (at < 240 && rest.add('a', T0 + at * MIN)) at += every;
    assert.equal(at, taken, `asked every ${every} minutes`);
  }
  const rest = new ArmsRest();
  assert.equal(rest.add('a', T0), true);
  assert.equal(rest.add('a', T0 + ARMS_FORGET_MS), false);
  assert.equal(rest.add('a', T0 + ARMS_FORGET_MS + 1), true);
});

// ----- a car that is gone

const CAR = { x: 20.25, y: 0.5 };
/** Three agents of three processes with the same car on their record; it is gone. */
const team = () => {
  const dir = folder(), [kit, juno, otto] = ['kit', 'juno', 'otto'].map((n) => new Ownership(dir, n)) as [Ownership, Ownership, Ownership];
  for (const o of [kit, juno, otto]) o.record('car', CAR);
  const sim = new SimCar({ solid: () => false }, { x: 0.5, y: 0.5 });
  sim.gone = true; sim.seated = false;
  const drive = (own: Ownership, dry: boolean) => driveTool(() => async () => undefined).run(guardHands({ ...fakeHands().hands, ...sim.hands() } as never, { board: new Board(dir), agent: own.me, own }), { x: 700, y: 0, dry_run: dry });
  return { dir, kit, juno, otto, drive, sim };
};

for (const dry of [true, false]) test(`the drive tool finds the car gone (dry_run ${dry}): every agent forgets it at once, also after a restart`, async () => {
  const t = team();
  assert.match(String((await t.drive(t.kit, dry)).reason), /Your car is not at 20,1 any more/);
  for (const o of [t.kit, t.juno, t.otto, new Ownership(t.dir, 'juno')]) assert.deepEqual(o.placesOf(['car', 'tank']), []);
  assert.equal(t.juno.ownsCar('car', CAR), false);
});

for (const dry of [true, false]) test(`a car somebody sits in, and one pushed 0.8 tiles, are not gone (dry_run ${dry}): nobody forgets them`, async () => {
  for (const [people, x, says] of [[[CAR], 0.5, /Somebody sits in your car at 20,1, or stands beside it/], [[], CAR.x + 0.8, /The car at 21,1 may be yours, moved a little: your record has it at 20,1/]] as const) {
    const t = team();
    t.sim.world.people = () => [...people];
    t.sim.world.foot = { x: 0.5, y: 0.5 };
    if (!people.length) { t.sim.gone = false; t.sim.x = x; }
    const r = await t.drive(t.kit, dry), text = JSON.stringify(r);
    assert.equal(r.ok, false);
    assert.match(String(r.reason), says);
    assert.doesNotMatch(text, /any more|somebody else's/);
    for (const o of [t.kit, t.juno, new Ownership(t.dir, 'juno')]) assert.deepEqual(o.placesOf(['car']), [{ name: 'car', position: CAR }], text);
    assert.equal(fs.existsSync(path.join(t.dir, 'cars-gone.json')), false);
  }
});

test('a car put down there later is on record again; another one stays, a car of a teammate two tiles off too', async () => {
  const t = team();
  t.juno.record('car', { x: 300, y: 0 }); t.otto.record('car', { x: CAR.x + 2, y: CAR.y });
  t.kit.carGone('car', CAR);
  await new Promise((r) => setTimeout(r, 5));
  t.juno.record('car', CAR);
  assert.deepEqual(t.juno.placesOf(['car']).map((c) => c.position.x), [300, CAR.x]);
  assert.deepEqual(new Ownership(t.dir, 'juno').placesOf(['car']).length, 2);
  assert.deepEqual(t.otto.placesOf(['car']).map((c) => c.position.x), [CAR.x + 2]);
});

test('driven off by one: the others do not look for it where it stood; the driver keeps it where it stands, also back at the old place', async () => {
  const t = team(), h = guardHands(fakeHands().hands, { board: new Board(t.dir), agent: 'otto', own: t.otto });
  let o: DriveToOptions = {};
  await driveTool(() => async () => undefined, (async (_h: unknown, _to: unknown, opts: DriveToOptions) => { o = opts; return { ok: true }; }) as never).run(h, { x: 700, y: 0, dry_run: false });
  o.underWay!('car', CAR, { x: 60, y: 0 }, { speed: 20, tick: 5 });
  assert.deepEqual(t.juno.placesOf(['car']), []);
  o.moved!('car', { x: 60, y: 0 }, { x: 90, y: 0 });
  assert.deepEqual(t.otto.placesOf(['car']), [{ name: 'car', position: { x: 90, y: 0 } }]);
  await new Promise((r) => setTimeout(r, 5));
  o.moved!('car', { x: 90, y: 0 }, CAR);
  assert.deepEqual(new Ownership(t.dir, 'otto').placesOf(['car']), [{ name: 'car', position: CAR }]);
});

test('a run: the job waits for an agent with a pistol, and the trace says why; with a submachine gun it is its first turn', async () => {
  const first = async (gun: string) => {
    const dir = folder(), board = new Board(path.join(dir, 'board'), { now: () => Date.now() }), ctl = new AbortController(), seen: string[] = [];
    await board.losses('lead', (b) => { b.list.push({ name: 'gun-turret', kind: 'ammo-turret', ...OUTPOST, tick: 1, at: Date.now() - QUIET_MS, anchored: true, near: true, feeds: true } as Loss); });
    await board.turretLooks('lead', LINE.map((t) => ({ ...t, ammo: 10, tick: 1 })));
    await board.standing('otto', { ...EAST, alive: true, armed: true, gun: SMG, magazines: 200 });
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ name: 'c', version: 1, text: 'x', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 2 } }] }));
    const scripted = new ScriptedModel([say('ok')]);
    const model = { id: scripted.id, call: async (...a: Parameters<typeof scripted.call>) => { seen.push(JSON.stringify(a[0])); ctl.abort(); return scripted.call(...a); } } as never;
    const combat = async () => ({ tick: 1000, position: EAST, health: 250, maxHealth: 250, gun, loadedSlot: 1, magazines: 100, spare: 446, armour: 'heavy-armor', enemies: [], turrets: [], alerts: [] });
    await executeRun({ agent: 'juno', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 2 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 's.json'), lockFile: path.join(dir, 'l.lock'), chartersDir: dir, signal: ctl.signal, board,
      connect: async () => ({ hands: { ...fakeHands().hands, name: 'juno' } as never, close: () => {}, memory: new Memory(), tick: async () => 1000, combat: combat as never,
        losses: async (places) => ({ tick: 1000, position: EAST, lost: [], hot: [], places: places.map((p) => ({ name: p.name, x: p.x, y: p.y, stands: false, ends: [] })) }) }) });
    const traces = fs.readdirSync(path.join(dir, 'traces'), { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl') && !f.includes('.model.')).map((f) => fs.readFileSync(path.join(dir, 'traces', f), 'utf8')).join('');
    return { prompt: seen[0] ?? '', waits: traces.split('\n').filter((l) => l.includes('job_waits')) };
  };
  const pistol = await first('pistol');
  assert.doesNotMatch(pistol.prompt, /destroyed 1 gun-turret round -326, 294/);
  assert.match(pistol.waits.join(), /pistol, 546 magazines of 50/);
  const smg = await first(SMG);
  assert.match(smg.prompt, /destroyed 1 gun-turret round -326, 294/);
  assert.deepEqual(smg.waits, []);
});
