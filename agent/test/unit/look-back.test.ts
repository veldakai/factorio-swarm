// Unit tests: the look-back facts (agent/src/look-back.ts) from small made-up records, its reader on a small made-up runtime, and the command.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_LINES, agentLines, emptyRecords, facts, takeEvent, takeGone, takeNests, takeResult, takeSpan, teamLines, type Records } from '../../src/look-back.ts';
import { lookBack, parseAt, readRecords } from '../../src/look-back-read.ts';

const MIN = 60_000, HOUR = 60 * MIN, AT = Date.UTC(2099, 0, 2, 12);
/** min: minutes before AT. */
const t = (min: number) => AT - min * MIN;
const nano = (ms: number) => `${Math.round(ms)}000000`;
type Attrs = Record<string, string | number | boolean>;
const span = (name: string, end: number, seconds: number, attributes: Attrs = {}) => ({ name, startTimeUnixNano: nano(end - seconds * 1000), endTimeUnixNano: nano(end), attributes });
const tool = (name: string, end: number, args: object = {}, more: Attrs = {}, seconds = 30) => span(`tool ${name}`, end, seconds, { 'swarm.tool.arguments': JSON.stringify(args), 'swarm.tool.ok': true, ...more });
const failed = (reason: string): Attrs => ({ 'swarm.tool.ok': false, 'swarm.tool.reason': reason });
const answer = (r: Records, agent: string, at: number, x: number, y: number) => takeEvent(r, { kind: 'attack_answer', agent, x, y, at });
const order = (r: Records, id: string, text: string, at: number) => takeEvent(r, { kind: 'plan_posted', agent: 'human:lead', plan: id, text, at });
const production = (perMinute: object, frame = '10m', age = 0) => JSON.stringify({ ok: true, frame, produced_per_minute: perMinute, age_ticks: age });
const threats = (nests: string[], age = 0) => JSON.stringify({ ok: true, lines: [...nests, '9 more nest groups farther off.'], age_ticks: age });
const EAST = 'Nest at 164, -35, north-east, 102 tiles from your machines: 6 spawners, 15 worms; pollution is on it.';
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

test('an empty hour: everything is said to be unknown or none, no number is made up', () => {
  const f = facts(emptyRecords(), ['ada'], AT), text = agentLines(f).join('\n');
  assert.equal(f.hour[0]!.noRecord, 60);
  assert.deepEqual([f.repeats, f.misuse], [[], []]);
  assert.match(text, /- no order in this hour\n- its number: unknown/);
  assert.match(text, /REPEATS[^\n]*\n- none/);
  assert.match(text, /no records, so the counts are too low: ada 06:00 to 12:00/);
  assert.ok(teamLines(f).length <= MAX_LINES);
});

test('minutes: thinking belongs to the call it led to, 5 minutes at most, and each kind of work has its own sum', () => {
  const r = emptyRecords(), put = (s: ReturnType<typeof span>) => takeSpan(r, 'ada', s);
  put(tool('look_around', t(50)));
  put(tool('place', t(47), { item: 'pipe', x: 1, y: 1 }));
  put(tool('place', t(45), { item: 'car', x: 1, y: 1 })); // part of a drive
  put(tool('laser_strike', t(41), { x: 1, y: 1 }));
  put(tool('laser_strike', t(40), { x: 1, y: 1, dry_run: true }));
  put(tool('insert_into', t(38), { item: 'coal', name: 'boiler', x: 1, y: 1 }));
  put(span('coded_trip', t(35), 0, { 'swarm.trip': 'fuel', 'swarm.trip_target': 'boiler at 4, 5', 'swarm.trip_seconds': 60 }));
  put(tool('chat', t(34)));
  put(tool('look_at', t(4))); // 30 minutes after the last call: 5 count, 25 are no record
  put(tool('look_at', t(2), {}, { 'swarm.tool.ok': false, 'swarm.tool.interrupted': true }));
  put(span('death', t(1), 0, { 'swarm.death_x': 1, 'swarm.death_y': 2 }));
  const h = facts(r, ['ada'], AT).hour[0]!, m = h.minutes;
  for (const [k, want] of Object.entries({ build: 3, move: 2, nest: 4, look: 0.5 + 1 + 5 + 2, carry: 2, keep: 3, other: 1 })) near(m[k as 'build'], want);
  near(h.noRecord, 60 - 23.5);
  assert.deepEqual([h.cut, h.deaths], [1, 1]);
});

test('the way to an attack and the work of a rebuild job are keeping alive; a fight under a strike order removes a cause', () => {
  const r = emptyRecords();
  answer(r, 'ada', t(50), 100, 100);
  takeSpan(r, 'ada', tool('walk_to', t(45), { x: 110, y: 100 }, {}, 60)); // exactly 5 minutes after it
  takeSpan(r, 'ada', tool('walk_to', t(44), { x: 110, y: 100 }, {}, 60)); // later: only a walk
  takeSpan(r, 'ada', tool('fight', t(30), { x: 1, y: 1 }, {}, 60));
  takeSpan(r, 'ada', tool('place', t(20), { item: 'pipe', x: 1, y: 1 }, {}, 60));
  takeSpan(r, 'ada', span('task', t(29), 15 * 60, { 'swarm.goal': 'Combat role: clear the nest.' }));
  takeSpan(r, 'ada', span('task', t(19), 9 * 60, { 'swarm.goal': 'Rebuild first: 3 things round 1, 1.' }));
  const m = facts(r, ['ada'], AT).hour[0]!.minutes;
  assert.deepEqual([m.keep, m.move, m.nest, m.build].map((x) => Math.round(x)), [1 + 5, 1, 5, 0]);
});

test('repeats: two agents at one place are one repeat of the team, with its cost, its hours, and its deaths', () => {
  const r = emptyRecords();
  for (const [agent, min] of [['ada', 300], ['ada', 290], ['ada', 279], ['bo', 279], ['bo', 10]] as const) takeSpan(r, agent, tool('rebuild_losses', t(min), { x: 105, y: -55 }, {}, 120));
  takeSpan(r, 'bo', tool('rebuild_losses', t(5), { x: 125, y: -50 }, {}, 120)); // the neighbouring cell
  takeSpan(r, 'bo', span('death', t(4), 0, { 'swarm.death_x': 110, 'swarm.death_y': -50 }));
  const g = facts(r, ['ada'], AT).repeats[0]!;
  assert.deepEqual([g.kind, g.at, g.what, g.deaths, g.attacks, g.nests], ['keep', { x: 105, y: -55 }, 'rebuild_losses', 1, 0, undefined]);
  // ada 300 and 290 are one time (10 minutes apart), 279 is the next; bo 279, then 10 and 5 together
  assert.deepEqual([g.n, g.byAgent, g.perHour], [4, [['ada', 2], ['bo', 2]], [0, 3, 0, 0, 0, 1]]);
  near(g.minutes, 2 + 5 + 5 + 2 + 5 + 5);
});

test('repeats are sorted by minutes, then deaths, and carry no alarm; the sheet shows the six largest', () => {
  const r = emptyRecords();
  for (let i = 0; i < 8; i++) for (const min of [200, 100]) takeSpan(r, `a${i}`, tool('place', t(min), { item: 'pipe', x: i * 200, y: 0 }, {}, 60 + 60 * (i % 7)));
  takeSpan(r, 'a7', span('death', t(50), 0, { 'swarm.death_x': 1400, 'swarm.death_y': 0 }));
  const f = facts(r, ['a0'], AT);
  assert.deepEqual(f.repeats.map((g) => g.at!.x), [1200, 1000, 800, 600, 400, 200, 1400, 0]);
  const text = agentLines(f).join('\n');
  assert.ok(text.includes('6. building new at 200,0') && !text.includes('7. '));
  assert.doesNotMatch(text, /flag|alarm:|warning/i);
});

test('a wrong argument is one counted line; the same failure of the game is a repeat with its cost', () => {
  const r = emptyRecords();
  for (const min of [200, 100, 50]) {
    takeSpan(r, 'ada', tool('look_by_hand', t(min), {}, failed('bad arguments: unknown argument "layout"')));
    takeSpan(r, 'ada', tool('drive_to', t(min - 2), {}, failed(`no car: it stands at ${min}, 7`)));
  }
  takeSpan(r, 'bo', tool('platform_go', t(30), {}, failed('name one platform: One, Two')));
  const f = facts(r, ['ada'], AT);
  assert.deepEqual(f.misuse, [['ada', 3], ['bo', 1]]);
  assert.deepEqual(f.repeats.map((g) => [g.kind, g.n, g.what, Math.round(g.minutes)]), [[undefined, 3, 'drive_to: no car: it stands at 50, 7', 6]]);
  assert.match(agentLines(f).join('\n'), /refused for a wrong argument, not counted above: 4 by the team, 3 by ada/);
});

test('attacks: the nearest nests an agent saw, with distance, direction and age; unknown when none is known', () => {
  const r = emptyRecords();
  for (const min of [40, 10]) answer(r, 'ada', t(min), 104, -55);
  const nests = () => facts(r, ['ada'], AT).repeats[0]!.nests;
  assert.deepEqual(nests(), []);
  assert.match(agentLines(facts(r, ['ada'], AT)).join('\n'), /attacks answered 2 times; nearest nests the agents know: unknown/);
  takeResult(r, 'bo', t(20), threats([EAST, 'Nest at 104, -60, north, 5 tiles from your machines: 0 spawners, 9 worms; pollution is on it.'], 3600)); // looked at a minute before
  assert.deepEqual(nests(), [{ x: 164, y: -35, spawners: 6, worms: 15, tiles: 63, direction: 'east', ageMin: 21, by: 'bo' }]); // worms alone send nobody
  takeResult(r, 'ada', t(15), threats(['Nest at 104, 200, south, 90 tiles from your machines: 1 spawner, 2 worms; no pollution near it.'])); // does not list the other: that says nothing about it
  assert.deepEqual(nests()!.map((n) => [n.x, n.tiles, n.direction]), [[164, 63, 'east'], [104, 255, 'south']]);
  takeGone(r, 'nauvis', Array.from({ length: 10 }, (_, i) => ({ x: 160 + i, y: -35, t: t(12) })));
  assert.equal(nests()!.length, 2, 'under half of its 21 buildings seen gone');
  takeGone(r, 'nauvis', [{ x: 150, y: -35, t: t(12) }]);
  assert.deepEqual(nests()!.map((n) => n.x), [104]);
  assert.equal(facts(r, ['ada'], t(13)).repeats.length, 0); // before that look only one attack
});

test('a nest of another surface is not named, and the memory of the team replaces the looks', () => {
  const r = emptyRecords();
  for (const min of [40, 10]) answer(r, 'ada', t(min), 0, 0);
  takeEvent(r, { kind: 'touch', agent: 'bo', surface: 'vulcanus', at: t(60) });
  takeResult(r, 'bo', t(20), threats([EAST]));
  assert.deepEqual(facts(r, ['ada'], AT).repeats[0]!.nests, []);
  takeNests(r, 'nauvis', AT, [{ x: 0, y: -90, spawners: 1, worms: 0, seen: t(180) }, { x: -100, y: 0, spawners: 2, worms: 1, seen: -Infinity }]);
  const text = agentLines(facts(r, ['ada'], AT)).join('\n');
  assert.match(text, /0,-90, 90 tiles north, 1 spawner, 0 worms, seen 3 hours ago; -100,0, 100 tiles west, 2 spawners, 1 worm, seen at an unknown time/);
});

test('the number of an order: an item with a rate, from the agent\'s own looks in the same window', () => {
  const r = emptyRecords();
  order(r, 'p1', 'NOW ada: ada, make 40 chemical science a minute at 3, 4.', t(100));
  order(r, 'p2', 'bo: not yours', t(90));
  const number = () => facts(r, ['ada'], AT).hour[0]!.number;
  takeResult(r, 'bo', t(30), production({ 'chemical-science-pack': 99 }));
  assert.equal(number(), undefined, 'what a teammate saw is not its own look');
  takeResult(r, 'ada', t(70), production({ 'chemical-science-pack': 12 }));
  takeResult(r, 'ada', t(65), production({ 'chemical-science-pack': 50 }, '1m'));
  assert.deepEqual(number(), { order: 'p1', what: 'chemical-science-pack made per minute (window 1m)', then: '50 (10:55)' });
  takeResult(r, 'ada', t(5), production({ 'chemical-science-pack': 31.5 }));
  takeResult(r, 'ada', t(4), production({ coal: 1 })); // cut from the list: not zero
  assert.deepEqual(number(), { order: 'p1', what: 'chemical-science-pack made per minute (window 10m)', then: '12 (10:50)', now: '31.5 (11:55)' });
  const text = agentLines(facts(r, ['ada'], AT)).join('\n');
  assert.match(text, /order p1, given 02\. 10:20, still stands, 0 min of finished work in this hour: make 40 chemical science/);
  assert.doesNotMatch(text, /p2/);
});

test('the number of an order: a nest, then and gone; an order without a number stays unknown', () => {
  const r = emptyRecords();
  order(r, 'p1', 'ada: clear the nest at 160,-40 with lasers', t(100));
  takeResult(r, 'ada', t(80), threats([EAST]));
  assert.deepEqual(facts(r, ['ada'], AT).hour[0]!.number, { order: 'p1', what: 'nest near 160,-40', then: '6 spawners, 15 worms (10:40)' });
  takeGone(r, 'nauvis', Array.from({ length: 21 }, () => ({ x: 164, y: -35, t: t(10) })));
  assert.equal(facts(r, ['ada'], AT).hour[0]!.number!.now, 'gone (11:50)');
  const s = emptyRecords();
  order(s, 'p1', 'ada: put the lamps in a row', t(100));
  takeResult(s, 'ada', t(10), production({ coal: 5 }));
  assert.equal(facts(s, ['ada'], AT).hour[0]!.number, undefined);
});

test('orders: the time worked on them, and how they ended; one that was over before the hour is left out', () => {
  const r = emptyRecords();
  order(r, 'p1', 'ada: old', t(200)); order(r, 'p2', 'ada: done now', t(50)); order(r, 'p3', 'ada: withdrawn', t(40));
  takeEvent(r, { kind: 'order_reported', agent: 'ada', plan: 'p1', status: 'done', at: t(150) });
  takeEvent(r, { kind: 'order_reported', agent: 'ada', plan: 'p2', status: 'done', at: t(20) });
  takeEvent(r, { kind: 'plan_removed', agent: 'human:lead', plan: 'p3', at: t(30) });
  for (const [id, end, min] of [['p2', 20, 25], ['p3', 28, 5]] as const) takeSpan(r, 'ada', span('task', t(end), min * 60, { 'swarm.goal': `Order from the owner's side: "${id}: x"` }));
  const h = facts(r, ['ada'], AT).hour[0]!;
  assert.deepEqual(h.orders.map((o) => [o.id, Math.round(o.minutes), o.end?.how]), [['p2', 25, 'reported done'], ['p3', 5, 'withdrawn or closed']]);
  assert.equal(h.given, 2);
});

test('a hole in the records is named, one of exactly 10 minutes is not', () => {
  const r = emptyRecords();
  for (let min = 360; min >= 0; min -= 10) if (min > 200 || min <= 100) takeSpan(r, 'ada', tool('look_at', t(min), {}, {}, 0));
  const f = facts(r, ['ada'], AT);
  assert.deepEqual(f.holes, [{ agent: 'ada', from: t(210), to: t(100) }]);
  assert.match(agentLines(f).join('\n'), /counts are too low: ada 08:30 to 10:20/);
});

test('nothing later than the asked time is used', () => {
  const r = emptyRecords();
  for (const min of [30, 10]) { answer(r, 'ada', t(min), 104, -55); takeSpan(r, 'ada', tool('fight', t(min), { x: 104, y: -55 })); }
  const before = facts(r, ['ada'], AT);
  answer(r, 'ada', t(-1), 104, -55);
  takeSpan(r, 'ada', tool('fight', t(-1), { x: 104, y: -55 }));
  takeSpan(r, 'ada', span('death', t(-1), 0, { 'swarm.death_x': 104, 'swarm.death_y': -55 }));
  takeSpan(r, 'ada', span('task', t(-1), 3000, { 'swarm.goal': 'Combat role: nest' }));
  takeResult(r, 'ada', t(-1), threats([EAST]));
  order(r, 'p9', 'ada: later', t(-1));
  assert.deepEqual(facts(r, ['ada'], AT), before);
});

test('the sheets stay within their lines when everything is full', () => {
  const r = emptyRecords(), agents = ['a', 'b', 'c', 'd', 'e', 'f'];
  takeResult(r, 'a', t(300), threats([EAST, EAST.replace('164', '300')]));
  for (const a of agents) for (let i = 0; i < 14; i++) for (const min of [200, 100, 20]) { answer(r, a, t(min), i * 200, 0); order(r, `p${a}${i}`, `${a}: ${'long '.repeat(99)}`, t(min)); takeSpan(r, a, tool('fight', t(min), { x: i * 200, y: 0 })); }
  const f = facts(r, agents, AT);
  assert.ok(agentLines(f).length <= MAX_LINES);
  assert.ok(teamLines(f).length <= MAX_LINES);
  assert.match(teamLines(f).at(-1)!, /no records|wrong argument/, 'the end of the sheet is not cut off');
});

test('--at: a time of the day is the last one before now; no zone, no such time and the future are refused', () => {
  assert.equal(parseAt(undefined, AT), AT);
  assert.equal(parseAt('11:30', AT), t(30));
  assert.equal(parseAt('12:00', AT), AT);
  assert.equal(parseAt('12:01', AT), AT + MIN - 24 * HOUR);
  assert.equal(parseAt('2099-01-02T05:00Z', AT), t(7 * 60));
  for (const bad of ['25:00', 'noon', '2099-01-02T05:00', '2099-01-02T12:01Z']) assert.throws(() => parseAt(bad, AT), /--at/);
});

/** A runtime with one game and three runs: an old one, a long one with the wanted time at its end, and one of an agent of another game. */
function runtime(ctx: { after(f: () => void): void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'look-back-'));
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (f: string, lines: (object | string)[], at = AT) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'); fs.utimesSync(p, at / 1000, at / 1000); };
  const model = (at: number, id: string, content: string) => ({ traceId: 'x', at: new Date(at).toISOString(), request: { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }] }, response: {} });
  put('games/g/events.jsonl', [
    { kind: 'plan_posted', agent: 'human:lead', plan: 'p1', text: 'ada: raise coal to 100 a minute', at: t(120) },
    { kind: 'touch', agent: 'bo', x: 1, y: 1, at: t(110) },
    ...[50, 20].map((min) => ({ kind: 'attack_answer', agent: 'ada', x: 104, y: -55, at: t(min) })),
    { kind: 'message', agent: 'bo', to: 'all', text: 'hello', tick: 100_000, at: t(10) }, '{"kind":"attack_ans']);
  put('games/g/nests.json', [{ tick: 100_000, nests: [...[160, 168].map((x) => ({ x, y: -35, last: 100_000 - 3600 })), { x: 164, y: -30, worm: true, last: 96_400 }], gone: [], goneAt: { '40,-55': 90_000 } }]);
  put('games/old/events.jsonl', [{ kind: 'message', agent: 'zed', at: t(9000) }], t(9000));
  const pad = 'x'.repeat(2000);
  put('traces/20990101-200000/ada.jsonl', Array.from({ length: 900 }, (_, i) => tool('look_at', t(900 - i) - 1, { x: 104, y: -55, pad }, {}, 10)));
  put('traces/20990102-110000/bo.jsonl', ['not json', tool('fight', t(15), { x: 100, y: -50 }), '{"name":"tool fight","endTime']);
  put('traces/20990102-110000/zed.jsonl', [tool('fight', t(15), { x: 100, y: -50 })]);
  put('traces/20990102-110000/ada.model.jsonl', [model(t(90), 'u1', production({ coal: 60 })), model(t(5), 'u2', production({ coal: 80 })), model(t(4), 'u2', production({ coal: 1 }))]);
  put('traces/20990102-110000/bo.model.jsonl', [model(t(200), 'u3', threats([EAST]))]);
  return dir;
}
const tree = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs]);

test('reader: only the wanted hours of the files, the agents of the game, broken lines passed over, nothing written', async (ctx) => {
  const dir = runtime(ctx), before = tree(dir);
  const o = { gameDir: path.join(dir, 'games/g'), tracesDir: path.join(dir, 'traces'), at: AT, now: AT, agents: ['ada'] };
  const { records, stats } = await readRecords(o);
  assert.deepEqual([...records.calls.keys()].sort(), ['ada', 'bo']);
  assert.equal(records.calls.get('ada')!.length, 369, 'six hours and the ten minutes before them');
  assert.ok(stats.bytes < 1_600_000, `${stats.bytes} bytes read of the 2 MB`);
  const lines = await lookBack({ agent: 'ada', runtime: dir, now: AT }), text = lines.join('\n');
  assert.match(text, /its number: coal made per minute \(window 10m\) \(order p1\): then 60 \(10:30\), now 80 \(11:55\)/);
  assert.match(text, /1\. keeping alive at 104,-55 .*3 times \(ada 2, bo 1\)/);
  assert.match(text, /nests the agents know: 164,-33, 64 tiles east, 2 spawners, 1 worm, seen 11 min ago$/m);
  assert.deepEqual(tree(dir), before);
});

test('reader: an older hour takes the nests from the looks recorded until then, not from the memory of now', async (ctx) => {
  const text = (await lookBack({ team: true, at: '11:45', runtime: runtime(ctx), now: AT })).join('\n');
  assert.match(text, /nests the agents know: 164,-35, 63 tiles east, 6 spawners, 15 worms, seen 3 hours ago by bo/);
});

test('reader: a file that cannot be read is named', async (ctx) => {
  const dir = runtime(ctx);
  fs.writeFileSync(path.join(dir, 'games/g/nests.json'), '{"nests":[');
  assert.equal((await lookBack({ agent: 'ada', runtime: dir, now: AT })).at(-1), '- could not be read: nests.json');
});

test('reader: a game that is not there is an error, also an empty runtime', async (ctx) => {
  const dir = runtime(ctx);
  await assert.rejects(lookBack({ agent: 'ada', name: 'none', runtime: dir, now: AT }), /no board log of a game none/);
  fs.rmSync(path.join(dir, 'games'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'games'));
  await assert.rejects(lookBack({ agent: 'ada', runtime: dir, now: AT }), /no game with a board log/);
});

test('swarm look-back: its usage, and its line in the help', () => {
  const swarm = (...args: string[]) => spawnSync('node', [path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../rig/src/cli.ts'), ...args], { encoding: 'utf8', timeout: 20_000 });
  for (const args of [[], ['ada', 'bo'], ['ada', '--team'], ['ada', '--from', '1']]) {
    const r = swarm('look-back', ...args);
    assert.deepEqual([r.status, /usage: swarm look-back AGENT/.test(r.stderr)], [1, true], args.join(' '));
  }
  assert.match(swarm('help').stdout, /swarm look-back AGENT \[--at TIME\]/);
});
