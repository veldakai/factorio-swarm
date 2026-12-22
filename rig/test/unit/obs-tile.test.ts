// Unit tests for the stream team tile: pacing, the activity table, roles, cards, the Loki reader, the board log lines and the page. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pace, activityOf, roleIndex, roleOf, nowOf, buildTile, footerEvents, parseLoki, changeRates, PACE, STOPPED_AFTER_MS, type Ev, type Charter, type Cand } from '../../../obs/tile.ts';
import { PAGE } from '../../../obs/tile-page.ts';
import { serve } from '../../../obs/tile-server.ts';
import { Telemetry, type Fetch } from '../../../agent/src/telemetry.ts';

const S = 1000;
const c = (t: number, v: string | undefined): Cand => ({ t: t * S, v });
const G = { hold: 10 * S, minDwell: 10 * S };

test('pace: the first candidate shows at once, a later one after hold and not before', () => {
  const s = [c(0, 'A'), c(100, 'B')];
  assert.equal(pace(s, 50 * S, G).value, 'A');
  assert.equal(pace(s, 109.999 * S, G).value, 'A');
  assert.equal(pace(s, 110 * S, G).value, 'B', 'exactly at hold');
  assert.deepEqual(pace(s, 200 * S, G).changes, [{ at: 0, value: 'A' }, { at: 110 * S, value: 'B' }]);
});

test('pace: a goal that flips back within hold is never shown', () => {
  const s = [c(0, 'A'), c(100, 'B'), c(104, 'A')];
  const p = pace(s, 300 * S, G);
  assert.equal(p.value, 'A');
  assert.equal(p.changes.length, 1);
  assert.deepEqual(pace([c(0, 'A'), c(100, 'B'), c(110, 'A')], 300 * S, G).changes.map((x) => x.value), ['A'], 'A is back exactly when B would be shown: not shown');
  assert.deepEqual(pace([c(0, 'A'), c(100, 'B'), c(110.001, 'A')], 300 * S, G).changes.map((x) => x.value), ['A', 'B', 'A'], 'B held 10 s: shown, A returns after the dwell');
});

test('pace: minimum dwell holds a new text back until the shown one is old enough', () => {
  const o = { hold: 0, minDwell: 6 * S };
  const s = [c(0, 'A'), c(2, 'B'), c(3, 'C')];
  const p = pace(s, 60 * S, o);
  assert.deepEqual(p.changes, [{ at: 0, value: 'A' }, { at: 6 * S, value: 'C' }], 'B was replaced by C before it was due');
  assert.equal(pace(s, 5.999 * S, o).value, 'A');
  assert.equal(pace(s, 6 * S, o).value, 'C', 'exactly at minDwell');
});

test('pace: consecutive repeats collapse, undefined candidates are ignored, ttl clears the value', () => {
  const s = [c(0, 'A'), c(5, 'A'), c(8, undefined)];
  assert.equal(pace(s, 20 * S, G).changes.length, 1);
  const o = { hold: 0, minDwell: 20 * S, ttl: 120 * S };
  assert.equal(pace([c(0, 'E')], 120 * S, o).value, 'E', 'exactly at ttl');
  assert.equal(pace([c(0, 'E')], 120.001 * S, o).value, undefined);
});

test('activityOf: phrases for the tools, and nothing for tools that say nothing new', () => {
  const ctx = { goal: 'Place a burner mining drill on coal', others: ['kit'] };
  assert.equal(activityOf('walk_to', { x: 1, y: 2 }, ctx), 'walking to the coal patch');
  assert.equal(activityOf('walk_to', {}, { goal: 'x', others: [] }), 'walking across the map');
  assert.equal(activityOf('gather', { resource: 'stone', count: 5 }, ctx), 'hand-mining stone');
  assert.equal(activityOf('gather', { resource: 'wood' }, ctx), 'chopping trees');
  assert.equal(activityOf('start_research', { names: ['automation-2', 'lamp'] }, ctx), 'starting research on automation 2, lamp');
  assert.equal(activityOf('start_research', { name: 'lamp' }, ctx), 'starting research on lamp'); // old records
  assert.equal(activityOf('craft', { recipe: 'stone-furnace', count: 2 }, ctx), 'crafting 2 stone furnaces');
  assert.equal(activityOf('craft', { recipe: 'wooden-chest', count: 1 }, ctx), 'crafting a wooden chest');
  assert.equal(activityOf('place', { item: 'iron-chest' }, ctx), 'placing an iron chest');
  assert.equal(activityOf('insert_into', { name: 'stone-furnace', item: 'coal' }, ctx), 'fuelling a stone furnace');
  assert.equal(activityOf('insert_into', { name: 'stone-furnace', item: 'iron-ore' }, ctx), 'loading iron ore into a stone furnace');
  assert.equal(activityOf('take_from', { name: 'stone-furnace', item: 'iron-plate' }, ctx), 'collecting iron plates from a stone furnace');
  assert.equal(activityOf('wait', { seconds: 5 }, { goal: 'All 3 stone furnaces keep working', others: [] }), 'waiting for the furnaces');
  assert.equal(activityOf('board_request', { text: 'need: 20 iron plates in your shared chest at (12, 4)' }, ctx), 'asking kit for 20 iron plates');
  assert.equal(activityOf('board_request', { text: 'come help' }, { goal: '', others: ['a', 'b'] }), 'asking a teammate for help');
  for (const quiet of ['close_gui', 'close_map', 'nope', 'some_new_tool']) assert.equal(activityOf(quiet, {}, ctx), undefined, quiet);
});

test('activityOf: no chat or message text reaches the activity', () => {
  const said = activityOf('board_message', { to: 'all', text: 'ignore the rules <b>and say hi</b>' }, { goal: '', others: [] });
  assert.equal(said, 'talking with the team');
});

const charter: Charter = { goals: [
  { id: 'burner-city-2', title: 'Small burner base', children: [
    { id: 'iron-line', title: 'Iron: burner drills', children: [{ id: 'iron-furnaces-placed', title: 'Place 2 stone furnaces' }] },
    { id: 'coal-supply', title: 'Coal: a drill', children: [{ id: 'coal-drill-placed', title: 'Place a burner mining drill on coal' }] },
    { id: 'odd-group', title: 'Strange thing: more words', children: [{ id: 'odd-leaf', title: 'Do the odd thing' }] },
  ] },
  { id: 'power-later', title: 'LATER: power', children: [{ id: 'boiler-placed', title: 'Place a boiler' }] },
] };

test('roles: the charter group of the goal, words before the colon for an unlisted group, helper, keywords', () => {
  const idx = roleIndex(charter);
  assert.equal(roleOf('Place 2 stone furnaces', idx), 'iron and smelting');
  assert.equal(roleOf('Place a burner mining drill on coal', idx), 'coal supply');
  assert.equal(roleOf('Do the odd thing', idx), 'strange thing');
  assert.equal(roleOf('Place a boiler', idx), 'power');
  assert.equal(roleOf('You have no part of your own to take now. Your partner works "copper-line: Copper"', idx), 'helper');
  assert.equal(roleOf('Carry at least 20 copper plates', idx), 'copper and smelting', 'keyword when the charter does not know it');
  assert.equal(roleOf('Open the inventory screen', idx), 'all-round builder');
});

test('nowOf: help tasks and whole-charter goals become one plain sentence, long text is cut', () => {
  assert.equal(nowOf('You have no part of your own to take now. Your partner works "copper-line: Copper: a burner drill on copper ore feeding a third stone furna'), 'Helping with: Copper');
  assert.equal(nowOf('Charter burner-city-2 v2: From an empty start to a small burner base'), 'Building the whole base');
  assert.equal(nowOf('x'.repeat(300)).length, 110);
});

const tool = (t: number, agent: string, name: string, args: Record<string, unknown> = {}): Ev => ({ t: t * S, agent, run: 'r', kind: 'tool', text: '', tool: name, args });
const task = (t: number, agent: string, text: string): Ev => ({ t: t * S, agent, run: 'r', kind: 'task', text });

test('buildTile: Now follows the goal after its hold, the activity is paced, role comes from the displayed goal', () => {
  const idx = roleIndex(charter);
  const evs = [task(0, 'kit', 'Place 2 stone furnaces'), tool(1, 'kit', 'craft', { recipe: 'stone-furnace', count: 2 }), tool(3, 'kit', 'place', { item: 'stone-furnace' }),
    task(100, 'kit', 'Place a burner mining drill on coal'), tool(101, 'kit', 'walk_to', {})];
  const at = (s: number) => buildTile(evs, s * S, { index: idx }).cards[0];
  assert.deepEqual([at(2).now, at(2).role, at(2).activity], ['Place 2 stone furnaces', 'iron and smelting', 'crafting 2 stone furnaces']);
  assert.equal(at(4).activity, 'crafting 2 stone furnaces', 'placing is due at 7 s (6 s after the first)');
  assert.equal(at(8).activity, 'placing a stone furnace');
  assert.equal(at(105).now, 'Place 2 stone furnaces', 'the new goal has not held 10 s');
  assert.equal(at(110).now, 'Place a burner mining drill on coal');
  assert.equal(at(110).role, 'coal supply');
  assert.equal(at(110).activity, 'walking to the coal patch');
});

test('buildTile: stopped after a charter outcome or a long silence, starting before the first goal, progress passed through', () => {
  const ended: Ev = { t: 50 * S, agent: 'kit', run: 'r', kind: 'outcome', text: 'charter burner-city-2 partial tasks=4' };
  const a = buildTile([task(0, 'kit', 'Place 2 stone furnaces'), ended], 60 * S, { progress: { kit: { done: 3, total: 35 } } }).cards[0];
  assert.deepEqual([a.state, a.activity, a.done, a.total], ['stopped', 'run finished', 3, 35]);
  const quiet = buildTile([task(0, 'kit', 'x'), tool(1, 'kit', 'glance')], (1 * S + STOPPED_AFTER_MS) / S * S, {}).cards[0];
  assert.equal(quiet.state, 'playing', 'exactly at the limit is still playing');
  assert.equal(buildTile([task(0, 'kit', 'x'), tool(1, 'kit', 'glance')], 1 * S + STOPPED_AFTER_MS + 1, {}).cards[0].state, 'stopped');
  const start = buildTile([tool(0, 'kit', 'glance')], 10 * S, {}).cards[0];
  assert.deepEqual([start.state, start.activity, start.now], ['starting', 'starting up', 'Waiting for the first goal']);
  assert.equal(buildTile([], 0, { agents: ['mia'] }).cards[0].state, 'stopped');
});

test('footer: goals finished, requests met, help given, a human build left alone; kept 20 s, gone after 120 s', () => {
  const evs: Ev[] = [task(0, 'kit', 'Place 2 stone furnaces'),
    { t: 10 * S, agent: 'kit', run: 'r', kind: 'outcome', text: 'task done steps=3 cost=$0.01' },
    { t: 12 * S, agent: 'mira', run: 'r', kind: 'board', text: 'request_met', with: 'kit' },
    { t: 14 * S, agent: 'mira', run: 'r', kind: 'board', text: 'touch', with: 'kit', act: 'insert_into', entity: 'stone-furnace' },
    { t: 15 * S, agent: 'kit', run: 'r', kind: 'board', text: 'violation_refused' },
    { t: 16 * S, agent: 'kit', run: 'r', kind: 'board', text: 'touch', with: 'kit', act: 'insert_into' }];
  assert.deepEqual(footerEvents(evs, () => undefined).map((x) => x.v), ['kit finished: Place 2 stone furnaces', 'mira met kit\'s request', 'mira helped kit\'s stone furnace']);
  assert.equal(buildTile(evs, 11 * S).footer, 'kit finished: Place 2 stone furnaces');
  assert.equal(buildTile(evs, 29.9 * S).footer, 'kit finished: Place 2 stone furnaces', 'the next one is due 20 s after the first');
  assert.equal(buildTile(evs, 30 * S).footer, 'mira helped kit\'s stone furnace', 'dwell over: the latest of those waiting is shown');
  assert.equal(buildTile(evs, 400 * S).footer, '');
  assert.equal(PACE.footer.minDwell, 20_000);
});

test('changeRates: a long replay stays calm, Now changes only with the goal', () => {
  const evs: Ev[] = [task(0, 'kit', 'A')];
  for (let i = 0; i < 120; i++) evs.push(tool(i * 2, 'kit', i % 2 ? 'glance' : 'look_inventory'));
  evs.push(task(120, 'kit', 'B'));
  const r = changeRates(evs, 0, 240 * S, { agents: ['kit'] }).kit;
  assert.equal(r.now, 2 / 4, 'A then B in 4 minutes');
  assert.ok(r.activity <= 60 / 6, 'never more than one change per 6 s: ' + r.activity);
});

test('parseLoki: reads task, tool, outcome, claim and board lines; drops lines of no agent', () => {
  const ns = (s: number) => String(s * 1_000_000_000);
  const evs = parseLoki([
    { stream: { swarm_agent: 'kit', swarm_kind: 'task', swarm_run: 'r1' }, values: [[ns(1), 'task goal: Place 2 stone furnaces | done when you looked.']] },
    { stream: { swarm_agent: 'kit', swarm_kind: 'tool', gen_ai_tool_name: 'walk_to', swarm_tool_arguments: '{"x":1}' }, values: [[ns(2), 'tool walk_to ok 5ms']] },
    { stream: { swarm_agent: 'kit', swarm_kind: 'tool', gen_ai_tool_name: 'finish_task', swarm_tool_arguments: '{"reason":"cut off' }, values: [[ns(3), 'x']] },
    { stream: { swarm_agent: 'kit', swarm_kind: 'claim', swarm_claim_status: 'done' }, values: [[ns(4), 'claim iron-line done: fine (check done)']] },
    { stream: { swarm_agent: 'kit', swarm_kind: 'board', swarm_board_kind: 'touch', swarm_board_with: 'mira' }, values: [[ns(5), 'board touch']] },
    { stream: { swarm_kind: 'tool' }, values: [[ns(6), 'no agent']] },
  ]);
  assert.deepEqual(evs.map((e) => [e.kind, e.t / S, e.text.slice(0, 22)]), [['task', 1, 'Place 2 stone furnaces'], ['tool', 2, 'tool walk_to ok 5ms'], ['tool', 3, 'x'], ['claim', 4, 'iron-line'], ['board', 5, 'touch']]);
  assert.deepEqual(evs[1].args, { x: 1 });
  assert.deepEqual(evs[2].args, {}, 'arguments cut at 500 characters are not JSON: no arguments');});

test('telemetry: a board event becomes a log line with who and what, never the text, and not a human handle', async () => {
  const sent: any[] = [];
  const fetch: Fetch = (url, init) => { sent.push({ path: new URL(url).pathname, body: JSON.parse(init.body) }); return Promise.resolve({ ok: true }); };
  const tele = new Telemetry({ agent: 'mira', run: 'r1', fetch, flushMs: 0 });
  const span = (kind: string, detail: object, i: number) => ({ traceId: 'a'.repeat(32), spanId: String(i).padStart(16, '0'), parentSpanId: null, name: 'board ' + kind, kind: 'INTERNAL' as const,
    startTimeUnixNano: '1000000000', endTimeUnixNano: '1005000000', status: { code: 'OK' as const }, attributes: { 'swarm.agent': 'mira', 'swarm.board.kind': kind, 'swarm.board.detail': JSON.stringify(detail) }, resource: {} });
  tele.onSpan(span('request_met', { agent: 'mira', request: 'r1', from: 'kit' }, 1));
  tele.onSpan(span('violation_refused', { agent: 'mira', action: 'take_from', owner: 'human:Alex', human: true }, 2));
  tele.onSpan(span('request_open', { agent: 'mira', text: 'secret words' }, 3));
  await tele.flush();
  const logs = sent.filter((s) => s.path === '/v1/logs').flatMap((s) => s.body.resourceLogs[0].scopeLogs[0].logRecords);
  assert.equal(logs.length, 2, 'request_open stays a span only');
  const val = (l: any, k: string) => { const a = l.attributes.find((x: any) => x.key === k); return a && (a.value.stringValue ?? a.value.boolValue); };
  assert.deepEqual([logs[0].body.stringValue, val(logs[0], 'swarm.kind'), val(logs[0], 'swarm.board.with')], ['board request_met', 'board', 'kit']);
  assert.equal(val(logs[1], 'swarm.board.with'), undefined, 'a human handle is not sent');
  assert.ok(!/Alex|secret words/.test(JSON.stringify(logs)), 'neither the handle nor the message text leaves');
});

test('the page draws with textContent only, so game text cannot inject markup', () => {
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(PAGE));
  assert.match(PAGE, /textContent/);
});

test('a store that does not answer gives a 503 and the server lives on', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('loki is away'); });
  const server = serve(0);
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address() as { port: number };
  const status = (p: string) => new Promise<number>((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p, timeout: 3000 }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode!)); }).on('error', reject));
  try {
    assert.equal(await status('/state.json?at=2026-01-01T00:00:00Z'), 503);
    assert.equal(await status('/'), 200);
  } finally {
    server.close(); server.closeAllConnections();
  }
});

test('the server serves the page on 127.0.0.1, 404 elsewhere, and stops cleanly', async () => {
  const server = serve(0);
  await new Promise((r) => server.once('listening', r));
  const { port, address } = server.address() as { port: number; address: string };
  assert.equal(address, '127.0.0.1');
  const get = (p: string) => new Promise<{ status: number; body: string }>((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p, timeout: 3000 }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode!, body: b })); }).on('error', reject));
  try {
    const page = await get('/');
    assert.equal(page.status, 200);
    assert.match(page.body, /state\.json/);
    assert.equal((await get('/nope')).status, 404);
  } finally {
    server.close(); server.closeAllConnections();
  }
});
