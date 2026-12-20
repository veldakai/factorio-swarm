// Unit tests: charter loading and errors, the check kinds, unknowns that name a look, roll-up, late, next().
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluate, loadCharter, next, TICKS_PER_HOUR, type Charter, type Goal } from '../../src/goals.ts';
import { Memory } from '../../../rig/src/memory.ts';

const clock = (tick: number) => ({ tick, wall: 0 });
const charterOf = (goals: Goal[]): Charter => ({ name: 'c', version: 1, text: 't', profile: {}, goals });
const task = (id: string, check: Goal['check'], extra: Partial<Goal> = {}): Goal => ({ id, title: id, kind: 'task', check, ...extra });
const inv = (m: Memory, items: Record<string, number>, tick: number) =>
  m.remember('inventory', 'me', Object.entries(items).map(([name, count]) => ({ name, count })), clock(tick));
const around = (m: Memory, names: string[], tick: number, key = 'k') => m.remember('around', key, { entities: names.map((name) => ({ name })) }, clock(tick));
const at = (m: Memory, name: string, status: string, tick: number, key = name) => m.remember('at', key, { name, status }, clock(tick));
const ev = (memory: Memory, tick: number, events: any[] = []) => ({ memory, events, tick });

function tmp(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-ch-'));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n + '.json'), t);
  return dir;
}
const doc = (goals: unknown, over: Record<string, unknown> = {}) => JSON.stringify({ name: 'x', version: 1, text: 't', profile: {}, goals, ...over });
const leaf = (id: string, check: unknown = { kind: 'event', name: 'e' }) => ({ id, title: id, kind: 'task', check });

test('loader: a good file loads, each error is one line', () => {
  const dir = tmp({
    x: doc([leaf('a')]),
    badjson: '{ nope',
    other: doc([leaf('a')]),
    dup: doc([leaf('a'), { id: 'm', title: 'm', kind: 'milestone', children: [leaf('a')] }], { name: 'dup' }),
    kind: doc([leaf('a', { kind: 'magic' })], { name: 'kind' }),
    word: doc([leaf('a', { kind: 'state', is: 'vibes' })], { name: 'word' }),
    empty: doc([{ id: 'a', title: 'a', kind: 'task' }], { name: 'empty' }),
    rate: doc([leaf('a', { kind: 'rate', item: 'iron-plate', perMinute: 0, windowMinutes: 5 })], { name: 'rate' }),
  });
  try {
    assert.equal(loadCharter('x', dir).goals[0].id, 'a');
    const err = (n: string, re: RegExp) => assert.throws(() => loadCharter(n, dir), (e: Error) => re.test(e.message) && !e.message.includes('\n'));
    err('missing', /no such file/);
    err('badjson', /not valid JSON/);
    err('other', /does not match the file name/);
    err('dup', /duplicate goal id "a"/);
    err('kind', /unknown check kind "magic"/);
    err('word', /unknown state word "vibes"/);
    err('empty', /neither a check nor children/);
    err('rate', /perMinute must be a number above 0/);
    err('Bad Name', /lowercase/);
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('state: inventory counts across stacks, unknown names the look', () => {
  const c = charterOf([task('a', { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 5 })]);
  const m = new Memory();
  let v = evaluate(c, ev(m, 100)).get('a')!;
  assert.deepEqual([v.status, v.look], ['unknown', 'look_inventory']);
  assert.match(v.reason, /never looked/);
  inv(m, { wood: 3 }, 100);
  assert.equal(evaluate(c, ev(m, 200)).get('a')!.status, 'not_done');
  m.remember('inventory', 'me', [{ name: 'wood', count: 3 }, { name: 'wood', count: 2 }], clock(100));
  assert.equal(evaluate(c, ev(m, 200)).get('a')!.status, 'done');
  v = evaluate(c, ev(m, 100 + 7201)).get('a')!;
  assert.deepEqual([v.status, v.look], ['unknown', 'look_inventory']);
  assert.match(v.reason, /ticks old/);
  m.remember('inventory', 'me', [{ name: 'wood', count: 5 }], clock(100));
  m.invalidate('inventory');
  assert.equal(evaluate(c, ev(m, 101)).get('a')!.status, 'unknown');
});

test('state: seen entities and machine status', () => {
  const seen = charterOf([task('a', { kind: 'state', is: 'seen_at_least', entity: 'stone-furnace', count: 2 })]);
  const m = new Memory();
  assert.equal(evaluate(seen, ev(m, 10)).get('a')!.look, 'look_around');
  around(m, ['stone-furnace', 'tree'], 10);
  assert.equal(evaluate(seen, ev(m, 20)).get('a')!.status, 'not_done');
  around(m, ['stone-furnace', 'stone-furnace'], 10, 'k2');
  assert.equal(evaluate(seen, ev(m, 20)).get('a')!.status, 'done');
  assert.equal(evaluate(seen, ev(m, 10 + 601)).get('a')!.status, 'done'); // placed things stay put: a look around holds for 10 game minutes
  const stale = evaluate(seen, ev(m, 10 + 36001)).get('a')!;
  assert.deepEqual([stale.status, stale.look], ['unknown', 'look_around']);

  const mach = charterOf([task('b', { kind: 'state', is: 'machine_status', entity: 'stone-furnace', status: 'working' })]);
  const m2 = new Memory();
  assert.equal(evaluate(mach, ev(m2, 10)).get('b')!.look, 'look_at');
  at(m2, 'stone-furnace', 'no_fuel', 10);
  at(m2, 'burner-mining-drill', 'working', 10);
  assert.equal(evaluate(mach, ev(m2, 20)).get('b')!.status, 'not_done');
  at(m2, 'stone-furnace', 'working', 15, 'other');
  assert.equal(evaluate(mach, ev(m2, 20)).get('b')!.status, 'done');
  const s2 = evaluate(mach, ev(m2, 15 + 7201)).get('b')!;
  assert.deepEqual([s2.status, s2.look], ['unknown', 'look_at']);
});

test('event: by name and optional field match; rate is unknown until the production window was looked at', () => {
  const c = charterOf([
    task('e1', { kind: 'event', name: 'built' }),
    task('e2', { kind: 'event', name: 'built', where: { entity: 'locomotive' } }),
    task('r', { kind: 'rate', item: 'iron-plate', perMinute: 30, windowMinutes: 10 }),
  ]);
  const m = new Memory();
  let r = evaluate(c, ev(m, 5));
  assert.equal(r.get('e1')!.status, 'not_done');
  const events = [{ tick: 3, name: 'built', data: { entity: 'stone-furnace' } }];
  r = evaluate(c, ev(m, 5, events));
  assert.equal(r.get('e1')!.status, 'done');
  assert.equal(r.get('e2')!.status, 'not_done');
  events.push({ tick: 4, name: 'built', data: { entity: 'locomotive' } });
  assert.equal(evaluate(c, ev(m, 5, events)).get('e2')!.status, 'done');
  assert.deepEqual([r.get('r')!.status, r.get('r')!.reason], ['unknown', 'production never looked at (frame 10m)']);
});

test('roll-up, own check on a milestone, late and next()', () => {
  const have = (item: string) => ({ kind: 'state', is: 'inventory_at_least', item, count: 1 }) as const;
  const c = charterOf([
    { id: 'm', title: 'm', kind: 'milestone', children: [task('a', have('wood')), task('b', have('coal'), { deadlineHours: 1 })] },
    { id: 'own', title: 'own', kind: 'milestone', check: { kind: 'event', name: 'win' }, children: [task('z', have('stone'))] },
  ]);
  const m = new Memory();
  let r = evaluate(c, ev(m, 0));
  assert.equal(r.get('m')!.status, 'unknown');
  assert.equal(next(c, r)!.id, 'a');
  inv(m, { wood: 1 }, 0);
  r = evaluate(c, ev(m, 10));
  assert.deepEqual([r.get('a')!.status, r.get('b')!.status, r.get('m')!.status], ['done', 'not_done', 'not_done']);
  assert.equal(next(c, r)!.id, 'b');
  r = evaluate(c, ev(m, TICKS_PER_HOUR + 1));
  assert.equal(r.get('b')!.status, 'late'); // unknown past the deadline counts as late
  assert.equal(r.get('b')!.look, 'look_inventory');
  inv(m, { wood: 1 }, TICKS_PER_HOUR);
  r = evaluate(c, ev(m, TICKS_PER_HOUR + 1));
  assert.equal(r.get('b')!.status, 'late');
  assert.equal(r.get('m')!.status, 'late');
  inv(m, { wood: 1, coal: 1 }, TICKS_PER_HOUR);
  r = evaluate(c, ev(m, TICKS_PER_HOUR + 1));
  assert.equal(r.get('m')!.status, 'done');
  assert.equal(r.get('own')!.status, 'not_done'); // its own check, not its child
  assert.equal(next(c, r)!.id, 'own');
  r = evaluate(c, ev(m, TICKS_PER_HOUR + 1, [{ tick: 1, name: 'win' }]));
  assert.equal(next(c, r), undefined);
});

test('burner-city loads and reaches done in a realistic order of facts', () => {
  const c = loadCharter('burner-city');
  assert.equal(c.name, 'burner-city');
  const m = new Memory();
  let r = evaluate(c, ev(m, 0));
  assert.equal(r.get('burner-city')!.status, 'unknown');
  assert.equal(next(c, r)!.id, 'furnace-placed');
  assert.equal(r.get('furnace-placed')!.look, 'look_around');

  // Materials in hand, nothing built yet.
  inv(m, { wood: 10, stone: 10, coal: 12 }, 100);
  around(m, ['tree'], 100);
  r = evaluate(c, ev(m, 110));
  assert.equal(r.get('furnace-placed')!.status, 'not_done');
  assert.equal(next(c, r)!.id, 'furnace-placed');

  // Furnace placed: the stone is spent, the inventory no longer holds it.
  inv(m, { wood: 10, coal: 12 }, 200);
  around(m, ['stone-furnace'], 200);
  r = evaluate(c, ev(m, 210));
  assert.equal(r.get('furnace-placed')!.status, 'done');
  assert.equal(next(c, r)!.id, 'drill-placed');

  // Drill placed and fuelled, working; the coal went down.
  inv(m, { coal: 6 }, 300);
  around(m, ['stone-furnace', 'burner-mining-drill', 'iron-ore'], 300);
  at(m, 'burner-mining-drill', 'working', 300);
  at(m, 'stone-furnace', 'no_fuel', 300);
  r = evaluate(c, ev(m, 310));
  assert.equal(r.get('drill-working')!.status, 'done');
  assert.equal(next(c, r)!.id, 'furnace-smelting');

  at(m, 'stone-furnace', 'working', 320, 'f2');
  r = evaluate(c, ev(m, 330));
  assert.equal(next(c, r)!.id, 'iron-plates');

  inv(m, { coal: 3, 'iron-plate': 20 }, 400);
  around(m, ['stone-furnace', 'burner-mining-drill'], 400);
  at(m, 'burner-mining-drill', 'working', 400);
  at(m, 'stone-furnace', 'working', 400, 'f2');
  r = evaluate(c, ev(m, 410));
  assert.equal(r.get('burner-city')!.status, 'done');
  assert.equal(next(c, r), undefined);
});

test('deadline: one tick before is not late, the boundary tick is', () => {
  const c = charterOf([task('a', { kind: 'event', name: 'never' }, { deadlineHours: 2 })]);
  const m = new Memory();
  const edge = 2 * TICKS_PER_HOUR;
  assert.equal(evaluate(c, ev(m, edge - 1)).get('a')!.status, 'not_done');
  assert.equal(evaluate(c, ev(m, edge)).get('a')!.status, 'late');
  assert.equal(evaluate(c, ev(m, edge, [{ tick: 1, name: 'never' }])).get('a')!.status, 'done');
});
