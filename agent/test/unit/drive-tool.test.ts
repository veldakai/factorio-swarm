// drive_to as a model calls it: which car it may take, what the record says afterwards, and which attack ends the call.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { Ownership } from '../../src/ownership.ts';
import { guardHands, noBoardHands } from '../../src/hands-guard.ts';
import { driveTool, onFootAlarm } from '../../src/drive-tool.ts';
import { callTool } from '../../src/loop.ts';
import { defaultTools, validateInput } from '../../src/tools.ts';
import { loadPlaybook } from '../../src/playbooks.ts';
import { DRIVE_SECONDS, LATE_MS, type DriveToOptions } from '../../../rig/src/routines/drive-to.ts';
import { KnownOrders, orderWatch } from '../../src/order-watch.ts';
import { endWanted, endWish } from '../../../rig/src/cancel.ts';
import { SimCar } from '../../../rig/test/unit/drive-sim.ts';
import { fakeHands } from './helpers.ts';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const guarded = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-'));
  dirs.push(dir);
  const own = new Ownership(dir, 'a1'), f = fakeHands();
  return { own, dir, ...f, hands: guardHands(f.hands, { board: new Board(dir), agent: 'a1', own }) };
};
const IN = { x: 700, y: -20, dry_run: false };
const parked = (x: number, y = 0) => ({ name: 'car', position: { x, y }, dist: 5, fuel: 5 });

test('only a car on this agent\'s record is its own; after a drive the record names the new place, also for a new process', async () => {
  const { hands, own, dir } = guarded();
  own.record('car', { x: 10, y: 0 });
  let o: DriveToOptions = {};
  const t = driveTool(() => async () => undefined, (async (_h: unknown, to: unknown, opts: DriveToOptions) => { o = opts; assert.deepEqual(to, { x: 700, y: -20 }); return { ok: true }; }) as never);
  await t.run(hands, IN);
  assert.equal(o.dryRun, false);
  assert.equal(o.mine!(parked(10)), true);
  assert.equal(o.mine!(parked(20)), false);
  o.moved!('car', { x: 10, y: 0 }, { x: 695, y: -22 });
  const later = new Ownership(dir, 'a1');
  assert.equal(later.owns('car', { x: 695, y: -22 }), true);
  assert.equal(later.owns('car', { x: 10, y: 0 }), false);
});

test('hands without a board take any car; a drive makes remembered looks stale, a dry run does not', async () => {
  const f = fakeHands(), stale: string[] = [], real = f.hands.looks.changed;
  (f.hands.looks as any).changed = (k: string) => { stale.push(k); return real.call(f.hands.looks, k); };
  let o: DriveToOptions = {};
  const t = driveTool(() => async () => undefined, (async (_h: unknown, _to: unknown, opts: DriveToOptions) => { o = opts; return { ok: true }; }) as never);
  await t.run(noBoardHands(f.hands), { ...IN, dry_run: true });
  assert.equal(o.mine, undefined);
  assert.deepEqual(stale, []);
  await t.run(noBoardHands(f.hands), IN);
  assert.deepEqual(stale, ['inventory', 'around', 'at']);
});

test('all its parameters are required, and a wrong type is told', () => {
  const s = defaultTools().get('drive_to')!.input_schema;
  assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
  assert.equal(validateInput(s, IN), null);
  assert.match(validateInput(s, { x: 1, y: 2 })!, /missing "dry_run"/);
});

test('an attack far or near does not cut a drive; the same alarm cuts another tool', async () => {
  const defence = { alarm: async () => true, whileIdle: () => async () => {} } as never;
  const slow = (async () => { await new Promise((r) => setTimeout(r, 900)); return { ok: true, tiles: 700 }; }) as never;
  const t = { ...driveTool(() => async () => undefined, slow) }, f = fakeHands();
  const r = await callTool({ ...t, watch: undefined }, noBoardHands(f.hands), IN, { limitMs: 10_000, defence });
  assert.equal(r.why, undefined, JSON.stringify(r));
  assert.equal(r.result.tiles, 700);
  const other = await callTool({ ...t, watch: undefined, ownAlarm: undefined }, noBoardHands(f.hands), IN, { limitMs: 10_000, defence });
  assert.equal(other.why, 'alarm');
});

test('on foot, hurt with an enemy close: an alarm. Seated, unhurt, or no enemy: none', async () => {
  let s = { seated: false, health: 250 as number | null, close: 3 }, now = 0;
  const alarm = onFootAlarm(async () => s, () => now);
  const ask = async (next: Partial<typeof s>, ms = 1000) => { s = { ...s, ...next }; now += ms; return alarm(); };
  assert.equal(await ask({}), undefined);
  assert.equal(await ask({ health: 249 }), undefined); // exactly 1 less is no hit yet
  assert.equal(await ask({ health: 200, close: 0 }), undefined);
  assert.equal(await ask({ close: 2, seated: true }), undefined);
  assert.equal(await ask({ seated: false }, 999), undefined); // looked at once a second
  assert.equal(await ask({}, 1), 'alarm');
  assert.equal(await ask({ health: null }), undefined);
});

test('the playbook for long games names the tool', () => {
  assert.match(loadPlaybook('road-to-the-edge').body, /from 250 tiles on: drive \(`drive_to`\)/);
});

// ----- its own car, over the simulated one

/** Guarded hands over a simulated car, as a new process has them. */
const process_ = (dir: string, car: SimCar, over: Record<string, unknown> = {}) => {
  const own = new Ownership(dir, 'a1');
  return { own, hands: guardHands({ ...fakeHands().hands, ...car.hands(over) } as never, { board: new Board(dir), agent: 'a1', own }) };
};
const drive = (h: unknown, x: number) => driveTool(() => async () => undefined).run(h as never, { x, y: 0.5, dry_run: false }) as Promise<any>;

test('killed at speed, started again, walk_to gets out, drive_to takes the same car; also when the next call starts in the seat', async (c) => {
  const real = globalThis.setTimeout;
  let car!: SimCar;
  (globalThis as any).setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => { if ((ms ?? 0) <= 700) { car?.run(ms ?? 0); return real(f, 0, ...a); } return real(f, ms, ...a); };
  c.after(() => { globalThis.setTimeout = real; });
  for (const walks of [true, false]) {
    const { dir } = guarded();
    car = new SimCar({ solid: () => false }, { x: 0.5, y: 0.5 });
    car.seated = false;
    const { raw } = car.hands().bridge, { seq } = car.hands();
    new Ownership(dir, 'a1').record('car', { x: 0.5, y: 0.5 }, 77);
    // Killed: from here on nothing of that process reaches the game any more.
    let dead = false;
    const alive = () => { dead ||= car.x > 150; if (dead) throw new Error('killed'); };
    const dying = process_(dir, car, { bridge: { raw: async (r: unknown) => { alive(); return raw(r); } }, seq: async (s: unknown) => { alive(); return seq(s); }, releaseAll: async () => alive() });
    assert.match((await drive(dying.hands, 300.5)).reason, /killed/);
    assert.equal(car.seated, true);
    car.down.clear(); car.run(3000); car.v = 0; // it rolls out
    const at = { x: car.x, y: car.y };
    const next = process_(dir, car, walks ? { walkTo: async function (this: any) { if (car.seated) { car.seated = false; (this as any).leftCar = { name: 'car', position: { x: car.x, y: car.y }, loose: false }; } return { ok: true, position: at }; } } : {});
    if (walks) {
      assert.equal((await (next.hands as any).walkTo({ x: at.x + 5, y: at.y })).ok, true);
      assert.equal(new Ownership(dir, 'a1').owns('car', at), true, 'the record names the new place');
    }
    const r = await drive(next.hands, 400.5);
    assert.equal(r.ok, true, JSON.stringify(r));
    const later = new Ownership(dir, 'a1');
    assert.equal(later.placesOf(['car']).length, 1, 'one car, one record');
    assert.equal(later.owns('car', { x: car.x, y: car.y }), true);
    assert.equal(later.hasLoose('car'), false);
  }
});

test('a car driven off by a real drive: a teammate forgets the old place, the driver names the new one; also when it is killed at speed', async (c) => {
  const real = globalThis.setTimeout;
  let car!: SimCar;
  (globalThis as any).setTimeout = (f: () => void, ms?: number, ...a: unknown[]) => { if ((ms ?? 0) <= 700) { car?.run(ms ?? 0); return real(f, 0, ...a); } return real(f, ms, ...a); };
  c.after(() => { globalThis.setTimeout = real; });
  for (const killed of [true, false]) {
    const { dir } = guarded(), from = { x: 0.5, y: 0.5 }, mate = new Ownership(dir, 'b1');
    car = new SimCar({ solid: () => false }, from);
    car.seated = false;
    const { raw } = car.hands().bridge, { seq } = car.hands();
    for (const o of [new Ownership(dir, 'a1'), mate]) o.record('car', from, 77);
    let dead = false;
    const alive = () => { dead ||= killed && car.x > 150; if (dead) throw new Error('killed'); };
    const r = await drive(process_(dir, car, { bridge: { raw: async (q: unknown) => { alive(); return raw(q); } }, seq: async (s: unknown) => { alive(); return seq(s); }, releaseAll: async () => alive() }).hands, 300.5);
    assert.equal(r.ok, !killed, JSON.stringify(r));
    assert.deepEqual(mate.placesOf(['car']), []);
    assert.deepEqual(new Ownership(dir, 'b1').placesOf(['car']), []);
    const own = new Ownership(dir, 'a1'), [at, ...more] = own.placesOf(['car']);
    assert.deepEqual(more, []);
    assert.equal(own.hasLoose('car'), killed);
    assert.ok(Math.hypot(at!.position.x - car.x, at!.position.y - car.y) < (killed ? 40 : 0.5), JSON.stringify([at, car.x, car.y]));
  }
});

test('the place a car was parked at is kept while it rolls within a tile of it, also over a restart, and given up beyond that', () => {
  const { dir, own } = guarded(), mate = new Ownership(dir, 'b1');
  for (const o of [own, mate]) o.record('car', { x: 0, y: 0 }, 5);
  own.move('car', { x: 0, y: 0 }, { x: 0, y: 0 }, true, { speed: 0, tick: 1000 });
  own.move('car', { x: 0, y: 0 }, { x: 1, y: 0 }, true, { speed: 5, tick: 1060 });
  assert.equal(mate.placesOf(['car']).length, 1);
  const later = new Ownership(dir, 'a1');
  later.move('car', { x: 1, y: 0 }, { x: 1.01, y: 0 }, true, { speed: 5, tick: 1061 });
  assert.deepEqual(mate.placesOf(['car']), []);
  const list = () => JSON.parse(fs.readFileSync(path.join(dir, 'cars-gone.json'), 'utf8'));
  assert.deepEqual(list().map((g: { x: number }) => g.x), [0]);
  later.move('car', { x: 1.01, y: 0 }, { x: 30, y: 0 }, true, { speed: 9, tick: 1120 });
  assert.equal(list().length, 1, 'told once');
});

test('a loose car is found where it can have rolled when the game names this player as its last user, never a car on another agent\'s record, and also after a restart; a parked one only at its place', () => {
  const { dir, own } = guarded(), you = { by: 'you' } as const;
  own.record('car', { x: 0, y: 0 }, 5);
  assert.equal(own.ownsCar('car', { x: 9, y: 0 }, you), false);
  own.move('car', { x: 0, y: 0 }, { x: 100, y: 0 }, true);
  const mate = new Ownership(dir, 'b1');
  mate.record('car', { x: 105, y: 0 });
  const later = new Ownership(dir, 'a1');
  assert.equal(later.ownsCar('car', { x: 105, y: 0 }, you), false);
  assert.equal(later.ownsCar('car', { x: 220.1, y: 0 }, you), false);
  assert.equal(later.ownsCar('car', { x: 220, y: 0 }, you), true);
  assert.deepEqual(new Ownership(dir, 'a1').placesOf(['car', 'tank']), [{ name: 'car', position: { x: 220, y: 0 } }]);
  assert.equal(later.ownsCar('car', { x: 230, y: 0 }, you), false); // it stands now
});

test('a human\'s car 90 tiles from where the own one was last seen rolling is not claimed, and the own one is not forgotten', () => {
  const { dir, own } = guarded(), human = { x: 90, y: 0 };
  own.record('car', { x: 0, y: 0 }, 5);
  own.move('car', { x: 0, y: 0 }, { x: 0, y: 0 }, true, { speed: 25, tick: 1000 });
  for (const user of [undefined, {}, { tick: 90_000 }, { by: 'other', tick: 90_000 }] as const) assert.equal(own.ownsCar('car', human, user), false, JSON.stringify(user));
  assert.equal(own.ownsCar('car', { x: 0.2, y: 0 }, { by: 'other', tick: 90_000 }), false, 'somebody else drove one to that very place');
  const later = new Ownership(dir, 'a1');
  assert.deepEqual(later.placesOf(['car']), [{ name: 'car', position: { x: 0, y: 0 }, within: 120 }]);
  assert.equal(later.ownsCar('car', { x: 0.2, y: 0 }, { tick: 90_000 }), true, 'where it was last seen, and nobody else named');
});

test('how far a loose car can have rolled: by its speed then and by the time since', () => {
  const claims = (speed: number, ticks: number | undefined, x: number) => {
    const { own } = guarded();
    own.record('car', { x: 0, y: 0 }, 5);
    own.move('car', { x: 0, y: 0 }, { x: 0, y: 0 }, true, { speed, tick: 1000 });
    return own.ownsCar('car', { x, y: 0 }, { by: 'you', ...(ticks === undefined ? {} : { tick: 1000 + ticks }) });
  };
  assert.deepEqual([claims(0, 9000, 40), claims(0, 9000, 40.1)], [true, false]);
  assert.deepEqual([claims(-5, 9000, 60), claims(-5, 9000, 60.1)], [true, false]);
  assert.deepEqual([claims(25, 9000, 120), claims(25, 9000, 120.1)], [true, false]);
  assert.deepEqual([claims(25, 60, 30), claims(25, 60, 30.1)], [true, false]);
  assert.equal(claims(25, -60, 10), false, 'a tick from before it: another game');
  assert.equal(claims(25, undefined, 120), true);
});

test('a drive in a car on nobody\'s record, out of reach of the loose one, writes nothing down and leaves the own record', () => {
  const { own } = guarded();
  own.record('car', { x: 0, y: 0 }, 5);
  own.move('car', { x: 0, y: 0 }, { x: 0, y: 0 }, true, { speed: 0, tick: 1000 });
  own.move('car', { x: 90, y: 0 }, { x: 95, y: 0 }, true, { speed: 20, tick: 5000 });
  assert.deepEqual(own.placesOf(['car']), [{ name: 'car', position: { x: 0, y: 0 }, within: 40 }]);
});

test('drive_to beside a human\'s car, the own one last seen rolling 45 tiles away: it takes neither and forgets nothing', async () => {
  const { dir } = guarded(), car = new SimCar({ solid: () => false, user: 'other' }, { x: 0.5, y: 0.5 });
  car.seated = false;
  const { own, hands } = process_(dir, car, { tap: async () => { throw new Error('it gets in'); } });
  own.record('car', { x: 45, y: 0 }, 5);
  own.move('car', { x: 45, y: 0 }, { x: 45, y: 0 }, true, { speed: 25, tick: 900 });
  const r = await drive(hands, 300.5);
  assert.equal(r.ok, false);
  assert.match(r.reason, /The car at 1,1 is somebody else's/);
  assert.equal(car.sent.length, 0);
  assert.equal(new Ownership(dir, 'a1').hasLoose('car'), true);
});

test('a new order asks a drive to end where it is safe and does not cut it; other tools it ends at once', async () => {
  let asked = false;
  const slow = (async () => { for (let i = 0; i < 40 && !endWanted(); i++) await new Promise((r) => setTimeout(r, 50)); asked = endWanted(); return { ok: false, reason: 'a new order came', ended: true }; }) as never;
  const t = { ...driveTool(() => async () => undefined, slow), watch: undefined }, f = fakeHands(), ordered = async () => 'o1: come home';
  const r = await callTool(t, noBoardHands(f.hands), IN, { limitMs: 10_000, ordered } as never);
  assert.equal(asked, true);
  assert.equal(r.why, undefined, JSON.stringify(r));
  assert.equal(r.result.ended, true);
  assert.equal((await callTool({ ...t, name: 'walk_to' }, noBoardHands(f.hands), IN, { limitMs: 10_000, ordered } as never)).why, 'takeover');
});

test('a drive hears whether the order is urgent, from the very line of the order watch', async () => {
  for (const [text, own, wish] of [['NOW juno: URGENT come home', undefined, 'urgent'], ['NOW juno: URGENT come home', 'p1: NOW juno: find coal', 'urgent'], ['NOW juno: gather coal', undefined, 'order']] as const) {
    let seen: unknown;
    const slow = (async () => { for (let i = 0; i < 40 && !endWanted(); i++) await new Promise((r) => setTimeout(r, 50)); seen = endWish(); return { ok: false, reason: 'ended', ended: true }; }) as never;
    const ordered = orderWatch({ posted: async () => [...(own ? [own] : []), `p2: ${text}`], known: new KnownOrders(), ...(own ? { own } : {}) });
    await callTool({ ...driveTool(() => async () => undefined, slow), watch: undefined }, noBoardHands(fakeHands().hands), IN, { limitMs: 10_000, ordered } as never);
    assert.equal(seen, wish, text);
  }
});

test('the deadline of the tool leaves the drive its 90 s to a safe place', () => {
  assert.ok(driveTool(() => async () => undefined).deadlineSeconds!(IN) >= DRIVE_SECONDS + LATE_MS / 1000 + 30);
});

test('the tool says where it drives, what fuel it needs and when it stays in the car', () => {
  const d = defaultTools().get('drive_to')!.description;
  for (const s of ['over open land', 'needs coal, wood or solid-fuel in your bag', 'with enemies within 25 tiles it stays in the car', 'one long drive to the place itself instead of several legs', 'keeps off known nests by itself']) assert.ok(d.includes(s), s);
});
