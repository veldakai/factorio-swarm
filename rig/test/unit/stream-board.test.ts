// Unit: the Board scene: what the page is told (obs/board.ts), the page itself, its place in the OBS scenes and the check for a blank page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { boardView, lastEvents, orderText, researchNow, sayer, shipNews } from '../../../obs/board.ts';
import { serve } from '../../../obs/tile-server.ts';
import { boardPage, TILE_SERVER } from '../../src/stream/board-page.ts';
import { startControl } from '../../src/stream/control.ts';
import { DEFAULT_LAYOUT, feedsOf, parseLayout, tilesFor } from '../../src/stream/layout.ts';
import { desiredState, type Env } from '../../src/stream/plan.ts';
import { isFlat, type Image } from '../../src/stream/png.ts';

const now = 1_800_000_000_000, min = 60_000;
const say = sayer(['someplayer'], ['TheAdaShip']);

test('texts for viewers: no person, ship name, place in numbers or id; item names in words', () => {
  assert.equal(say('TheAdaShip waits at [gps=1,2] for firearm-magazine', 100), 'The ship waits at for firearm magazine');
  assert.doesNotMatch(say('someplayer wants walls', 100) ?? '', /someplayer/i);
  assert.equal(say('call platform_go now', 100), undefined);
  assert.equal(say(undefined, 100), undefined);
});

test('events: newest first, one line for an attack that goes on, routine notes and strangers left out, none older than an hour', () => {
  const ev = [
    { kind: 'message', agent: 'kit', text: 'old', at: now - 61 * min },
    { kind: 'order_reported', agent: 'juno', status: 'failed', text: 'No iron left', at: now - 5 * min },
    { kind: 'attack_answer', agent: 'kit', at: now - 4 * min }, { kind: 'attack_answer', agent: 'kit', at: now - 3 * min },
    { kind: 'message', agent: 'kit', text: 'Took 13 ghosts off the map', at: now - 2 * min },
    { kind: 'message', agent: 'human:lead', text: 'hello', at: now - 2 * min },
    { kind: 'message', agent: 'juno', text: 'juno: the wall stands', at: now - min },
  ];
  assert.deepEqual(lastEvents(ev, ['kit', 'juno'], say, now).map((e) => [e.agent, e.text]), [['juno', 'The wall stands'], ['kit', 'Goes to answer a biter attack'], ['juno', 'Order not done: No iron left']]);
  assert.equal(lastEvents(ev, ['kit', 'juno'], say, now, 1).length, 1);
});

test('the ship: the newest line about it that may be shown', () => {
  const ev = [{ kind: 'message', agent: 'juno', text: 'TheAdaShip needs iron', at: now - 9 * min }, { kind: 'order_noted', agent: 'juno', text: 'TheAdaShip: see platform_go', at: now - min }, { kind: 'message', agent: 'kit', text: 'walls stand', at: now }];
  assert.deepEqual(shipNews(ev, ['juno', 'kit'], ['TheAdaShip'], say, now), { t: now - 9 * min, agent: 'juno', text: 'The ship needs iron' });
  assert.equal(shipNews(ev, ['kit'], ['TheAdaShip'], say, now), undefined);
});

test('an order: sentences with a place in numbers are left out whole; nothing left gives the short phrase', () => {
  assert.equal(orderText('NOW juno, well done. Put 8 between 1,2 and 3,4. Then load them all.', 'juno', say), 'Well done. Then load them all.');
  assert.equal(orderText('build the wall at 12, 40', 'juno', say), orderText('build the wall at 12, 40', 'kit', say));
  assert.doesNotMatch(orderText('build the wall at 12, 40', 'juno', say), /\d/);
  assert.notEqual(orderText('build the wall at 12, 40', 'juno', say), '');
});

test('research: the first of the queue with the packs it lacks; the hold on the board counts first; an old standstill does not', () => {
  const r = { queue: ['braking-force-3', 'logistics-3'], topics: [{ name: 'braking-force-3', packs: { 'automation-science-pack': 1, 'production-science-pack': 1 } }], stood: { 'braking-force-3': { at: now - 59 * min, had: { 'production-science-pack': 0 } } } };
  assert.deepEqual(researchNow(r, {}, now), { name: 'braking force 3', needs: ['automation', 'production'], lacks: ['production'], next: ['logistics 3'] });
  assert.deepEqual(researchNow(r, { packHold: { pack: 'chemical-science-pack', at: now - min } }, now)!.lacks, ['chemical']);
  assert.deepEqual(researchNow(r, {}, now + 2 * min)!.lacks, []);
  assert.equal(researchNow(undefined, undefined, now), undefined);
});

function runtime(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-')), put = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v)); };
  put('play/s/session.json', { startedAt: new Date(now - 3600_000).toISOString(), server: { name: 's' }, agents: [{ name: 'juno' }], owners: ['someplayer'] });
  put('traces/20260101-000000/juno.jsonl', JSON.stringify({ name: 'tool place', endTimeUnixNano: String(now - 1000) + '000000', attributes: { 'swarm.tool.arguments': '{"item":"lab"}', 'swarm.tool.ok': true } }));
  put('games/s/board.json', { where: { juno: { alive: true } } });
  put('games/s/events.jsonl', JSON.stringify({ kind: 'plan_posted', agent: 'human:lead', plan: 'p1', text: 'NOW juno: Then juno, build the labs for someplayer', at: now - min }) + '\n');
  put('stream/now.json', { agents: { juno: { doing: 'Building labs', why: 'Science is short', at: now - min } } });
  return dir;
}

test('the board of a session: words of the why strip while fresh, the open order without a human name; no session is said, not thrown', () => {
  const dir = runtime();
  try {
    const v = boardView(now, dir);
    assert.equal(v.session, true);
    assert.deepEqual([v.agents[0].doing, v.agents[0].why, v.agents[0].order], ['Building labs', 'Science is short', 'Build the labs for']);
    assert.doesNotMatch(JSON.stringify(v), /someplayer/);
    assert.notEqual(boardView(now + 4 * min, dir).agents[0].doing, 'Building labs', 'a line of 4 minutes ago is not shown as now');
    assert.deepEqual(boardView(now, path.join(dir, 'none')), { at: now, session: false, agents: [], events: [] });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a ship name once seen in a trace stays known when the trace is empty: replaced in every text, its lines still found; not in another game', () => {
  const dir = runtime(), other = runtime();
  const trace = 'traces/20260101-000000/juno.jsonl', event = JSON.stringify({ kind: 'message', agent: 'juno', text: 'Zephyrine needs iron', at: now - min }) + '\n';
  try {
    for (const d of [dir, other]) fs.appendFileSync(path.join(d, 'games/s/events.jsonl'), event);
    fs.writeFileSync(path.join(dir, trace), JSON.stringify({ name: 'tool platform_go', endTimeUnixNano: String(now - 1000) + '000000', attributes: { 'swarm.tool.arguments': '{"platform":"Zephyrine"}', 'swarm.tool.ok': true } }));
    assert.equal(boardView(now, dir).ship?.text, 'The ship needs iron');
    fs.writeFileSync(path.join(dir, trace), '');
    const v = boardView(now, dir);
    assert.equal(v.ship?.text, 'The ship needs iron');
    assert.equal(v.events[0].text, 'The ship needs iron');
    assert.doesNotMatch(JSON.stringify(v), /Zephyrine/);
    fs.copyFileSync(path.join(other, trace), path.join(dir, trace)); // at work again, on something else
    fs.writeFileSync(path.join(dir, 'stream/now.json'), JSON.stringify({ agents: { juno: { doing: 'Loading Zephyrine', why: 'Zephyrine needs iron', at: now - min } } }));
    const a = boardView(now, dir).agents[0];
    assert.deepEqual([a.doing, a.why], ['Loading the ship', 'The ship needs iron']);
    assert.equal(boardView(now, other).ship, undefined, 'another game knows nothing of it');
  } finally { for (const d of [dir, other]) fs.rmSync(d, { recursive: true, force: true }); }
});

/** Runs the page's script with just enough of a document; answers: what /board.json gives at each poll. */
async function run(answers: (object | undefined)[]) {
  const all = new Map<string, any>(), node = (): any => ({ style: {}, hidden: false, className: '', textContent: '', kids: [] as any[], append(...x: any[]) { this.kids.push(...x); }, replaceChildren() { this.kids = []; } });
  const page = boardPage('http://127.0.0.1:1');
  for (const m of page.matchAll(/<\w+ [^>]*?id="(\w+)"([^>]*)>/g)) all.set(m[1], { ...node(), hidden: / hidden/.test(m[2]) });
  let clock = 1_000_000, next: (() => void) | undefined;
  const asked: string[] = [];
  const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  vm.runInNewContext(/<script>([\s\S]*)<\/script>/.exec(page)![1], {
    document: { getElementById: (i: string) => all.get(i), createElement: node }, innerWidth: 1920, addEventListener: () => {}, AbortSignal: { timeout: () => undefined }, setTimeout: (f: () => void) => { next = f; }, JSON, Math, Error,
    Date: class extends Date { static now() { return clock; } }, fetch: async (u: string) => { asked.push(u); const a = answers.shift(); if (!a) throw new Error('refused'); return { ok: true, text: async () => JSON.stringify(a) }; },
  });
  await settle();
  return { all, asked, step: async (ms: number) => { clock += ms; next!(); await settle(); } };
}

test('the page: says that it waits while its data source is silent, fills by itself, keeps the board when the source goes', async () => {
  const v = { at: now, session: true, agents: [{ agent: 'juno', place: 'Nauvis', role: 'science', doing: 'Building labs', why: 'x', order: '', state: '' }], events: [{ t: now, agent: 'juno', text: 'hi' }] };
  const p = await run([undefined, v, undefined, undefined, { at: now, session: false, agents: [], events: [] }]);
  assert.equal(p.asked[0], 'http://127.0.0.1:1/board.json');
  assert.equal(p.all.get('wait').hidden, false); assert.match(p.all.get('news').textContent, /no news yet/);
  await p.step(3000);
  assert.equal(p.all.get('main').hidden, false); assert.equal(p.all.get('wait').hidden, true);
  assert.equal(p.all.get('agents').kids.length, 1); assert.equal(p.all.get('news').textContent, 'live');
  await p.step(20_000); assert.equal(p.all.get('news').textContent, 'live');
  await p.step(1); assert.match(p.all.get('news').textContent, /no news since/); assert.equal(p.all.get('main').hidden, false);
  await p.step(3000); assert.equal(p.all.get('wait').hidden, false); assert.match(p.all.get('w1').textContent, /not playing/);
});

test('the page: words and a dark ground stand in it before any script or answer; nothing is set as HTML', () => {
  const body = boardPage().split('<script>');
  assert.match(body[0], /The board is on its way/); assert.match(body[0], /background:#0e1116!important/);
  assert.doesNotMatch(body[1], /innerHTML/);
});

test('served by the control server, asking the tile server; that one lets only pages of this machine read', async () => {
  const c = await startControl({ onState: () => () => {}, state: () => ({}), run: async () => ({ ok: true, message: '' }) } as any, 0);
  const t = serve(0);
  await new Promise((r) => t.once('listening', r));
  try {
    const page = await (await fetch(`http://127.0.0.1:${c.port}/board?v=x`)).text();
    assert.ok(page.includes(JSON.stringify(TILE_SERVER)));
    const port = (t.address() as { port: number }).port, get = (origin: string) => fetch(`http://127.0.0.1:${port}/board.json`, { headers: { origin } }).then((r) => [r.status, r.headers.get('access-control-allow-origin')]);
    assert.deepEqual(await get('http://127.0.0.1:4470'), [200, 'http://127.0.0.1:4470']);
    assert.deepEqual(await get('https://example.com'), [200, null]);
    assert.deepEqual(await get('http://127.0.0.1.example.com'), [200, null]);
    assert.match(await (await fetch(`http://127.0.0.1:${port}/board`)).text(), /SERVER=""/);
  } finally { await c.close(); t.close(); t.closeAllConnections(); }
});

test('in OBS: full size at the bottom of Board, running just outside the canvas in every other scene; its address changes with the server', () => {
  const env = (o: object = {}, rev?: string): Env => { const layout = { ...DEFAULT_LAYOUT, ...o }; return { layout, feeds: feedsOf(layout, ['mira']), canvas: { w: 1920, h: 1080 }, windows: { owner: 11, mira: 12 }, control: 'http://127.0.0.1:4470', titleCrop: 0, ...(rev ? { rev } : {}) }; };
  const d = desiredState(env({}, 'k3x'));
  assert.equal(d.inputs.find((i) => i.name === 'swarm-board')!.settings.url, 'http://127.0.0.1:4470/board?v=k3x');
  for (const s of d.scenes) {
    const mine = s.items.filter((x) => x.source === 'swarm-board');
    assert.equal(mine.length, 1, s.name);
    if (s.name === 'Board') assert.equal(s.items[0].source, 'swarm-board');
    assert.deepEqual(mine[0].rect, s.name === 'Board' ? { x: 0, y: 0, w: 1920, h: 1080 } : { x: 1920, y: 0, w: 16, h: 9 }, s.name);
  }
  const url = 'http://127.0.0.1:3030/d/swarm-live?kiosk';
  assert.equal(desiredState(env({ board: { url } }, 'k3x')).inputs.find((i) => i.name === 'swarm-board')!.settings.url, url, 'a page of the owner keeps its address');
  assert.ok(!JSON.stringify(desiredState(env({ scenes: ['Grid'] }))).includes('swarm-board'));
  assert.equal(parseLayout('{"board":{"url":""}}').board.url, '');
});

test('the inset of the focused game covers no box of the page', () => {
  const r = tilesFor('Board', feedsOf(DEFAULT_LAYOUT, ['mira']), { w: 1920, h: 1080 }, { focus: 'mira', strip: true }).find((t) => t.rect)!.rect!;
  const boxes = [...boardPage().matchAll(/left:(\d+)px;top:(\d+)px;width:(\d+)px;height:(\d+)px/g)].map((m) => m.slice(1).map(Number));
  assert.equal(boxes.length, 3);
  for (const [x, y, w, h] of boxes) assert.ok(x + w <= r.x || y + h <= r.y, `${x},${y}`);
});

test('a blank picture: transparent, white and nearly one colour are; a page with some text is not', () => {
  const img = (f: (i: number) => number[], channels: 3 | 4 = 4): Image => ({ w: 100, h: 50, channels, data: Uint8Array.from(Array.from({ length: 5000 }, (_, i) => f(i)).flat()) });
  assert.equal(isFlat(img(() => [0, 0, 0, 0])), true);
  assert.equal(isFlat(img(() => [255, 255, 255], 3)), true);
  assert.equal(isFlat(img((i) => (i < 9 ? [255, 255, 255, 255] : [14, 17, 22, 255]))), true);
  assert.equal(isFlat(img((i) => (i < 10 ? [255, 255, 255, 255] : [14, 17, 22, 255]))), false);
});
