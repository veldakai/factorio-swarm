// Unit tests for the map report of swarm play: parsing, the line, the verdict thresholds, the --pick-map rule with a fake server,
// the options, the status line. No game: the live test (rig/test/live/play-map.test.ts) runs the real scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HARD_ENEMY, HARD_ORE, HARD_WATER, MAP_RADIUS, MAX_PICK_TRIES, betterMap, direction, mapLine, mapVerdict, parseMapArgs, parseMapReport, pickMap, verdictLine, scanServer, tryScan, pickMapRefusal, MAP_BUDGET_MS,
  type MapReport, type NotChecked,
} from '../../src/play-map.ts';
import { parsePlayStart, statusLines, type Session } from '../../src/play.ts';

const sp = (dist: number, dir = 'N') => ({ dist, dir });
const fine = (more: Partial<MapReport> = {}): MapReport => ({ radius: 320, water: sp(62, 'E'), coal: sp(35, 'NW'), iron: sp(48), copper: sp(71, 'S'), stone: sp(90, 'W'), trees: sp(12), ...more });

test('the compass point of an offset (y grows to the south)', () => {
  assert.equal(direction(10, 0), 'E'); assert.equal(direction(0, 10), 'S'); assert.equal(direction(-10, 0), 'W'); assert.equal(direction(0, -10), 'N');
  assert.equal(direction(7, -7), 'NE'); assert.equal(direction(-7, 7), 'SW'); assert.equal(direction(7, 7), 'SE'); assert.equal(direction(-7, -7), 'NW');
});

test('parsing: offsets become rounded distance and direction; a missing kind stays missing; bad answers throw', () => {
  const r = parseMapReport('{"water":[49,8],"coal":[-60.5,2.5],"enemy":[0,-310]}\n');
  assert.deepEqual(r.water, { dist: 50, dir: 'E' });
  assert.deepEqual(r.coal, { dist: 61, dir: 'W' });
  assert.deepEqual(r.enemy, { dist: 310, dir: 'N' });
  assert.equal(r.iron, undefined);
  assert.equal(r.radius, MAP_RADIUS);
  assert.throws(() => parseMapReport(''), /did not answer with JSON/); // a fresh server's first reply: the caller asks again
  assert.throws(() => parseMapReport('nonsense'), /JSON/);
  assert.throws(() => parseMapReport('[1]'), /object/);
  assert.throws(() => parseMapReport('{"water":"x"}'), /badly for water/);
});

test('the line: the shape the owner reads, and "not within R" when nothing was found', () => {
  assert.equal(mapLine(fine({ enemy: sp(310, 'NE') })), 'water 62 tiles E, coal 35 NW, iron 48 N, copper 71 S, stone 90 W, trees 12; nearest enemy base 310 NE');
  const none = mapLine({ radius: 320 });
  assert.match(none, /water not within 320 tiles/);
  assert.match(none, /coal not within 320, iron not within 320/);
  assert.match(none, /no enemy base within 320/);
});

test('verdict: every threshold is fine exactly at its value and hard one tile beyond', () => {
  assert.equal(mapVerdict(fine()).hard, false);
  assert.equal(mapVerdict(fine({ water: sp(HARD_WATER) })).hard, false);
  assert.equal(mapVerdict(fine({ water: sp(HARD_WATER + 1) })).hard, true);
  for (const k of ['coal', 'iron', 'copper', 'stone'] as const) {
    assert.equal(mapVerdict(fine({ [k]: sp(HARD_ORE) })).hard, false, k);
    assert.equal(mapVerdict(fine({ [k]: sp(HARD_ORE + 1) })).hard, true, k);
  }
  assert.equal(mapVerdict(fine({ enemy: sp(HARD_ENEMY) })).hard, false);
  assert.equal(mapVerdict(fine({ enemy: sp(HARD_ENEMY - 1) })).hard, true);
  assert.equal(mapVerdict(fine({ trees: undefined })).hard, false, 'no trees alone is not a hard map');
  assert.equal(mapVerdict(fine({ water: undefined })).hard, true, 'not found within the radius is too far');
  assert.equal(mapVerdict(fine({ iron: undefined })).hard, true);
});

test('verdict lines: the fine line, the hard line with reasons and the restart advice, no advice while picking', () => {
  assert.equal(verdictLine(mapVerdict(fine())), 'map looks fine for the burner and power stages');
  const v = mapVerdict(fine({ water: sp(400, 'S'), enemy: sp(90, 'E') }));
  assert.equal(verdictLine(v), 'hard map: water is 400 tiles from spawn (power will take long); enemies 90 tiles from spawn. Stop and start again for another seed, or use --seed N.');
  assert.equal(verdictLine(v, true), 'hard map: water is 400 tiles from spawn (power will take long); enemies 90 tiles from spawn.');
  assert.match(verdictLine(mapVerdict(fine({ water: undefined }))), /water is not within 320 tiles of spawn/);
});

test('better map: fewer problems first, then nearer water', () => {
  const one = fine({ water: sp(400) }); const two = fine({ water: sp(300), enemy: sp(50) });
  assert.equal(betterMap(one, two), true);
  assert.equal(betterMap(fine({ water: sp(200) }), fine({ water: sp(400) })), true);
  assert.equal(betterMap(fine({ water: undefined }), fine({ water: sp(400) })), false);
});

function fake(reports: MapReport[]) {
  const log: string[] = []; const lines: string[] = [];
  let seed = 100; let openSeed = 0; const bySeed = new Map<number, MapReport>(); let n = 0;
  const deps = {
    seeds: () => { seed += 1; bySeed.set(seed, reports[n++ % reports.length]); return seed; },
    open: async (s: number): Promise<MapReport | NotChecked> => { log.push('open ' + s); openSeed = s; return bySeed.get(s)!; },
    close: async () => { log.push('close ' + openSeed); },
    say: (l: string) => lines.push(l),
  };
  return { deps, log, lines };
}
const hard = (d: number, more: Partial<MapReport> = {}) => fine({ water: sp(d), ...more });

test('pick-map: keeps the first map that passes and stops there; failed tries are closed before the next', async () => {
  const f = fake([hard(400), hard(300), fine()]);
  const p = await pickMap(3, f.deps);
  assert.deepEqual(f.log, ['open 101', 'close 101', 'open 102', 'close 102', 'open 103']);
  assert.equal(p.seed, 103); assert.equal(p.why, 'first map that passes');
  assert.match(f.lines.join('\n'), /try 1 of 3, seed 101: water 400 tiles/);
});

test('pick-map: a first map that passes is kept without a second try', async () => {
  const f = fake([fine()]);
  const p = await pickMap(3, f.deps);
  assert.deepEqual(f.log, ['open 101']); assert.equal(p.why, 'first map');
});

test('pick-map: when none passes the best of the tries is made again; when the last is the best nothing is redone', async () => {
  const f = fake([hard(400), hard(200), hard(300)]);
  const p = await pickMap(3, f.deps);
  assert.deepEqual(f.log, ['open 101', 'close 101', 'open 102', 'close 102', 'open 103', 'close 103', 'open 102']);
  assert.equal(p.seed, 102); assert.equal(p.why, 'best of the tries');
  assert.match(f.lines.at(-1)!, /no map passed: kept the best of 3 .*seed 102/);
  const g = fake([hard(400), hard(300), hard(200)]);
  const q = await pickMap(3, g.deps);
  assert.equal(q.seed, 103); assert.deepEqual(g.log.at(-1), 'open 103');
  assert.equal(g.log.filter((l) => l.startsWith('open')).length, 3);
});

test('pick-map: the number of tries is capped at 6 and at least 1; the same seed is never tried twice', async () => {
  const f = fake([hard(400)]);
  await pickMap(50, f.deps);
  assert.equal(f.log.filter((l) => l.startsWith('open')).length, MAX_PICK_TRIES + 1); // six tries, then the best made again
  const g = fake([hard(400)]); let k = 0;
  g.deps.open = async (s) => { g.log.push('open ' + s); return hard(400); };
  g.deps.seeds = () => (k++ < 2 ? 7 : 8); // repeats 7 once
  await pickMap(2, g.deps);
  assert.deepEqual(g.log.filter((l) => l.startsWith('open')).slice(0, 2), ['open 7', 'open 8']);
});

test('options: --pick-map takes an optional count (default 3, 1 to 6), contradicts --seed, and is stored', () => {
  const o = (more: string[]) => parsePlayStart(['--owner', 'Alexa', ...more]);
  assert.equal(o([]).pickMap, undefined);
  assert.equal(o(['--pick-map']).pickMap, 3);
  assert.equal(o(['--pick-map', '5']).pickMap, 5);
  assert.equal(o(['--pick-map', '--dry-run']).pickMap, 3);
  assert.equal(o(['--pick-map', '--dry-run']).dryRun, true);
  assert.equal(o(['--pick-map', '6']).pickMap, 6);
  assert.throws(() => o(['--pick-map', '7']), /1 to 6/);
  assert.throws(() => o(['--pick-map', '0']), /1 to 6/);
  assert.throws(() => o(['--pick-map', '--seed', '5']), /contradicts --seed/);
  assert.throws(() => o(['--seed', '5', '--pick-map', '2']), /contradicts --seed/);
});

test('swarm play map options: seeds, name, errors', () => {
  assert.deepEqual(parseMapArgs(['--seed', '5']), { seeds: [5], name: 'pm' });
  assert.deepEqual(parseMapArgs(['--seeds', '1,2, 3', '--name', 'x1']), { seeds: [1, 2, 3], name: 'x1' });
  assert.throws(() => parseMapArgs([]), /usage/);
  assert.throws(() => parseMapArgs(['--seeds', '1,abc']), /whole number/);
  assert.throws(() => parseMapArgs(['--seed', '4294967296']), /whole number/);
  assert.throws(() => parseMapArgs(['--seeds', '1,2,3,4,5,6,7,8,9']), /at most 8/);
  assert.throws(() => parseMapArgs(['--seed', '1', '--name', 'bad name']), /--name/);
});

test('status shows the stored map lines; a session without a map shows none', () => {
  const base = { name: 'play', supervisor: process.pid, startedAt: new Date().toISOString(), owners: ['Alexa'], server: { name: 'play', port: 1, seed: 5, bind: { mode: 'local', address: '127.0.0.1' }, autoPause: true, startedByUs: true, created: true }, clients: [], agents: [], agentCap: 1, sessionCap: 3, model: 'm', charter: 'c', jev: false, team: false, paused: false, humans: [], protections: {}, capReached: false, notes: [] } as Session;
  const live = { grafana: false, goals: {}, spent: 0, alive: () => true };
  assert.equal(statusLines(base, live).some((l) => l.startsWith('map ')), false);
  const l = statusLines({ ...base, map: { line: 'water 62 tiles E', verdict: 'map looks fine for the burner and power stages', kept: 'first map' } }, live);
  assert.ok(l.some((x) => x === 'map       water 62 tiles E'));
  assert.ok(l.some((x) => x.includes('looks fine') && x.includes('(first map)')));
});

test('nothing of the report reaches the agents: no file under agent/ mentions play-map, the report or the session map', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../agent');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (/\.(ts|md|json)$/.test(e.name)) files.push(p); } };
  walk(root);
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /play-map|MapReport|hard map: water/, f);
});

const okJson = '{"water":[10,0],"coal":[10,0],"iron":[10,0],"copper":[10,0],"stone":[10,0]}';
const conn = (replies: (() => Promise<string>)[]) => { const calls = { lua: 0, closed: 0 }; return { calls, connect: async () => ({ lua: async () => replies[calls.lua++ >= replies.length ? replies.length - 1 : calls.lua - 1](), close: () => { calls.closed++; } }) }; };

test('scan: the budget is 20 s; a Lua that never answers is tried once and the scan ends near the budget', async () => {
  assert.equal(MAP_BUDGET_MS, 20_000);
  const c = conn([() => new Promise<string>(() => {})]);
  const t0 = Date.now();
  await assert.rejects(scanServer('x', MAP_RADIUS, 300, c.connect), /timed out/);
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(c.calls.lua, 1, 'no second attempt after a timeout'); assert.equal(c.calls.closed, 1);
});

test('scan: a reply that is not JSON is asked for once more, no third time', async () => {
  const c = conn([async () => '', async () => okJson]);
  assert.equal((await scanServer('x', MAP_RADIUS, 5000, c.connect)).report.water?.dist, 10); assert.equal(c.calls.lua, 2);
  const d = conn([async () => '', async () => 'nonsense']);
  await assert.rejects(scanServer('x', MAP_RADIUS, 5000, d.connect), /JSON/); assert.equal(d.calls.lua, 2);
  const e = conn([async () => { throw new Error('rcon dead'); }]);
  await assert.rejects(scanServer('x', MAP_RADIUS, 5000, e.connect), /rcon dead/); assert.equal(e.calls.lua, 1, 'an error is not retried');
});

test('scan: a connect that hangs is cut by the budget', async () => {
  const t0 = Date.now();
  await assert.rejects(scanServer('x', MAP_RADIUS, 200, () => new Promise<never>(() => {})), /timed out/);
  assert.ok(Date.now() - t0 < 2000);
});

test('start path: a failing scan becomes "not checked" with the reason and never throws', async () => {
  const got = await tryScan(async () => { throw new Error('rcon map scan timed out'); });
  assert.deepEqual(got, { notChecked: 'rcon map scan timed out' });
  assert.equal('notChecked' in (await tryScan(async () => ({ report: fine() }))), false);
});

test('existing server: --pick-map is refused with one line; a new server or no --pick-map is not', () => {
  assert.match(pickMapRefusal(3, true, 'play')!, /^--pick-map needs a new map, but server play exists/);
  assert.equal(pickMapRefusal(3, false, 'play'), undefined);
  assert.equal(pickMapRefusal(undefined, true, 'play'), undefined);
});

test('pick-map: a scan failure keeps that server, goes on and tries no further seeds', async () => {
  const f = fake([hard(400)]);
  f.deps.open = async (s) => { f.log.push('open ' + s); return await tryScan(async () => { throw new Error('boom'); }); };
  const p = await pickMap(3, f.deps);
  assert.deepEqual(f.log, ['open 101']); assert.equal(p.seed, 101); assert.equal(p.why, 'not checked'); assert.equal(p.notChecked, 'boom'); assert.equal(p.report, undefined);
  assert.match(f.lines.join('\n'), /not checked \(boom\).*kept, no further tries/);
  const g = fake([hard(400), hard(400)]);
  let n = 0; const real = g.deps.open;
  g.deps.open = async (s) => (n++ === 1 ? { notChecked: 'late failure' } : real(s));
  const q = await pickMap(3, g.deps); assert.equal(q.why, 'not checked'); assert.deepEqual(g.log, ['open 101', 'close 101']);
});
