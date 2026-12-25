import test from 'node:test';
import assert from 'node:assert/strict';
import { overlayPage } from '../../src/stream/overlay.ts';
import { DEFAULT_LAYOUT, SCENE_OVERLAYS, feedsOf, parseLayout, stepFocus, tilesFor, type Canvas, type Feed, type Rect, type Tile, displayLabel } from '../../src/stream/layout.ts';

const CANVASES: Canvas[] = [{ w: 1920, h: 1080 }, { w: 1280, h: 720 }];
const feeds = (owner: boolean, n: number): Feed[] => [...(owner ? [{ name: 'owner', kind: 'owner' as const, label: 'You' }] : []), ...['mira', 'kit', 'juno', 'otto'].slice(0, n).map((name) => ({ name, kind: 'agent' as const, label: name }))];
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const drawn = (t: Tile[]) => t.filter((x): x is { feed: string; rect: Rect } => x.rect !== null);
const area = (r: Rect) => r.w * r.h;

for (const c of CANVASES) for (const owner of [true, false]) for (let n = 0; n <= 4; n++) {
  if (!owner && n === 0) continue;
  for (const scene of ['Overview', 'Grid']) {
    test(`${scene} ${c.w}x${c.h} owner=${owner} agents=${n}: every feed once (Grid: without the owner), inside the canvas, 16:9, no overlap`, () => {
      const f = feeds(owner, n);
      const tiles = drawn(tilesFor(scene, f, c, { focus: 'owner', strip: true }));
      assert.deepEqual(tiles.map((t) => t.feed), f.filter((x) => scene !== 'Grid' || n === 0 || x.kind !== 'owner').map((x) => x.name));
      for (const { rect: r } of tiles) {
        assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= c.w && r.y + r.h <= c.h, JSON.stringify(r));
        assert.ok(Math.abs(r.w / r.h - 16 / 9) < 0.03, JSON.stringify(r));
      }
      for (let i = 0; i < tiles.length; i++) for (let j = i + 1; j < tiles.length; j++) assert.ok(!overlap(tiles[i].rect, tiles[j].rect), `${tiles[i].feed} overlaps ${tiles[j].feed}`);
    });
  }
  test(`Overview ${c.w}x${c.h} owner=${owner} agents=${n}: the owner is the largest tile; agents are equal; without an owner they are even`, () => {
    const f = feeds(owner, n);
    const t = drawn(tilesFor('Overview', f, c, { focus: 'owner', strip: true }));
    const agentTiles = t.filter((x) => x.feed !== 'owner');
    if (owner && agentTiles.length) assert.ok(area(t[0].rect) > area(agentTiles[0].rect) * 2, 'owner much larger');
    for (const a of agentTiles) assert.deepEqual([a.rect.w, a.rect.h], [agentTiles[0].rect.w, agentTiles[0].rect.h]);
    if (owner && agentTiles.length) assert.ok(agentTiles.every((a) => a.rect.x === agentTiles[0].rect.x), 'a column');
  });
  test(`Focus ${c.w}x${c.h} owner=${owner} agents=${n}: focus fills the canvas, the strip sits on top of it along the bottom, strip off hides it`, () => {
    const f = feeds(owner, n);
    const want = f[f.length - 1].name;
    const on = tilesFor('Focus', f, c, { focus: want, strip: true });
    const main = on.find((x) => x.feed === want)!.rect!;
    assert.deepEqual([main.w, main.h], [c.w, c.h]);
    const small = drawn(on).filter((x) => x.feed !== want);
    assert.equal(small.length, f.length - 1);
    for (const s of small) assert.ok(s.rect.y > c.h * 0.7 && s.rect.x + s.rect.w <= c.w);
    for (let i = 0; i < small.length; i++) for (let j = i + 1; j < small.length; j++) assert.ok(!overlap(small[i].rect, small[j].rect));
    assert.equal(drawn(tilesFor('Focus', f, c, { focus: want, strip: false })).length, 1);
  });
}

test('exact rectangles: owner and two agents at 1920x1080, three equal agent tiles at 1280x720', () => {
  const f = feeds(true, 2);
  assert.deepEqual(tilesFor('Overview', f, { w: 1920, h: 1080 }, { focus: 'owner', strip: true }), [
    { feed: 'owner', rect: { x: 13, y: 151, w: 1382, h: 777 } },
    { feed: 'mira', rect: { x: 1408, y: 253, w: 499, h: 280 } },
    { feed: 'kit', rect: { x: 1408, y: 546, w: 499, h: 280 } },
  ]);
  assert.deepEqual(tilesFor('Grid', feeds(true, 3), { w: 1280, h: 720 }, { focus: 'owner', strip: true }).map((t) => t.rect), [
    null, // the owner: not drawn in Grid, but still a feed, so his game keeps its sound
    { x: 19, y: 9, w: 616, h: 346 }, { x: 644, y: 9, w: 616, h: 346 }, { x: 332, y: 364, w: 616, h: 346 },
  ]);
});

test('a page: the strip below the owner in Overview, no overlap with the games; not in Grid, Focus or the way of next and prev', () => {
  const page: Feed = { name: 'why', kind: 'browser', label: '', url: 'http://127.0.0.1:3032/why', w: 1430, h: 237 };
  for (const c of CANVASES) for (let n = 1; n <= 4; n++) {
    const f = [...feeds(true, n), page];
    const t = drawn(tilesFor('Overview', f, c, { focus: 'owner', strip: true }));
    assert.equal(t.length, n + 2);
    const o = t[0].rect, p = t[t.length - 1].rect;
    assert.ok(p.y > o.y + o.h && p.y + p.h < c.h && p.x === o.x && p.w === o.w && p.h > c.h * 0.15, JSON.stringify([o, p]));
    for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) assert.ok(!overlap(t[i].rect, t[j].rect), t[i].feed + ' overlaps ' + t[j].feed);
    assert.deepEqual(drawn(tilesFor('Grid', f, c, { focus: 'owner', strip: true })).map((x) => x.feed), f.slice(1, -1).map((x) => x.name));
    assert.ok(!drawn(tilesFor('Focus', f, c, { focus: 'owner', strip: true })).some((x) => x.feed === 'why'));
    assert.equal(stepFocus(f, f[n].name, 1), 'owner');
  }
  assert.deepEqual(tilesFor('Overview', [...feeds(true, 4), page], CANVASES[0], { focus: 'owner', strip: true }).at(-1)!.rect, { x: 13, y: 830, w: 1430, h: 237 });
});

test('four agents and an owner: the column fits the canvas height at both sizes', () => {
  for (const c of CANVASES) {
    const t = drawn(tilesFor('Overview', feeds(true, 4), c, { focus: 'owner', strip: true })).slice(1);
    assert.ok(t[0].rect.y >= 0 && t[3].rect.y + t[3].rect.h <= c.h);
  }
});

test('Board: only the focused feed is drawn, as an inset at the bottom right; an unknown focus falls back to the first feed', () => {
  const f = feeds(true, 2);
  const c = { w: 1920, h: 1080 };
  const t = tilesFor('Board', f, c, { focus: 'kit', strip: true });
  assert.deepEqual(drawn(t).map((x) => x.feed), ['kit']);
  const r = drawn(t)[0].rect;
  assert.ok(r.x + r.w < c.w && r.y + r.h < c.h && r.x > c.w / 2 && r.y > c.h / 2);
  assert.deepEqual(drawn(tilesFor('Board', f, c, { focus: 'gone', strip: true })).map((x) => x.feed), ['owner']);
  assert.deepEqual(tilesFor('Board', [], c, { focus: 'x', strip: true }), []);
});

test('feedsOf: owner first; session agents then added names; hidden ones dropped; at most four agents', () => {
  const l = { ...DEFAULT_LAYOUT, agents: { follow: 'play', names: ['zed', 'mira'], hidden: ['kit'] } };
  assert.deepEqual(feedsOf(l, ['mira', 'kit', 'juno']).map((f) => f.name), ['owner', 'mira', 'juno', 'zed']);
  assert.deepEqual(feedsOf({ ...l, owner: { enabled: false, label: 'x' } }, ['mira']).map((f) => f.name), ['mira', 'zed']);
  assert.deepEqual(feedsOf({ ...l, agents: { follow: null, names: ['zed'], hidden: [] } }, ['mira']).map((f) => f.name), ['owner', 'zed']);
  assert.equal(feedsOf(l, ['a', 'b', 'c', 'd', 'e', 'f']).filter((f) => f.kind === 'agent').length, 4);
});

test('stepFocus wraps both ways and starts from the owner when the current one is gone', () => {
  const f = feeds(true, 2);
  assert.equal(stepFocus(f, 'owner', 1), 'mira');
  assert.equal(stepFocus(f, 'kit', 1), 'owner');
  assert.equal(stepFocus(f, 'owner', -1), 'kit');
  assert.equal(stepFocus(f, 'gone', 1), 'owner');
  assert.equal(stepFocus(f, 'gone', -1), 'kit');
  assert.equal(stepFocus([], 'owner', 1), undefined);
});

test('parseLayout: the committed default is valid; bad input says what is wrong', () => {
  assert.deepEqual(parseLayout(JSON.stringify(DEFAULT_LAYOUT)), DEFAULT_LAYOUT);
  assert.deepEqual(parseLayout('{}'), DEFAULT_LAYOUT);
  assert.throws(() => parseLayout('nope'), /not valid JSON/);
  assert.throws(() => parseLayout('{"focus":"Bad Name"}'), /focus/);
  assert.throws(() => parseLayout('{"agents":{"names":["ok","not ok"]}}'), /agents.names/);
  assert.throws(() => parseLayout('{"board":{"url":"https://example.com/x"}}'), /board.url/);
  assert.throws(() => parseLayout('{"strip":"yes"}'), /strip/);
  assert.throws(() => parseLayout('{"scenes":["Nope"]}'), /scenes/);
  assert.deepEqual(parseLayout('{"agents":{"names":["a","a"]}}').agents.names, ['a']);
});

test('labels: human- and computer- prefixes, owner name from the session, settable and empty allowed, a page keeps its label', () => {
  const l = DEFAULT_LAYOUT;
  assert.equal(displayLabel(l, { name: 'owner', kind: 'owner', label: 'You' }, 'wellczech'), 'human-wellczech');
  assert.equal(displayLabel(l, { name: 'owner', kind: 'owner', label: 'You' }), 'human-You', 'no session: the layout label');
  assert.equal(displayLabel(l, { name: 'mira', kind: 'agent', label: 'mira' }), 'computer-mira');
  assert.equal(displayLabel(l, { name: 'dash', kind: 'browser', label: 'Live' }), 'Live');
  const c = parseLayout(JSON.stringify({ labelPrefix: { human: 'owner', computer: '' } }));
  assert.equal(displayLabel(c, { name: 'mira', kind: 'agent', label: 'mira' }), 'mira');
  assert.equal(displayLabel(c, { name: 'owner', kind: 'owner', label: 'You' }, 'w'), 'owner-w');
  assert.deepEqual(parseLayout('{}').labelPrefix, { human: 'human', computer: 'computer' });
  assert.throws(() => parseLayout(JSON.stringify({ labelPrefix: { human: 'x'.repeat(30) } })), /labelPrefix/);
  assert.throws(() => parseLayout('{"labelPrefix":{"human":5}}'), /labelPrefix.human/);
});

test('labelScale and labelOpacity: defaults, clamping, bad values fall back with a note, boundaries', () => {
  const d = parseLayout('{}');
  assert.equal(d.labelScale, 0.75); assert.equal(d.labelOpacity, 0.8);
  const n: string[] = [];
  const c = parseLayout('{"labelScale":9,"labelOpacity":0.1}', n);
  assert.equal(c.labelScale, 1.5); assert.equal(c.labelOpacity, 0.3); assert.deepEqual(n, []);
  assert.equal(parseLayout('{"labelScale":0.4,"labelOpacity":1}').labelScale, 0.4, 'exactly at the lower bound');
  assert.equal(parseLayout('{"labelScale":0.1}').labelScale, 0.4);
  const b = parseLayout('{"labelScale":"big","labelOpacity":null}', n);
  assert.equal(b.labelScale, 0.75); assert.equal(b.labelOpacity, 0.8);
  assert.equal(n.length, 2); assert.match(n[0], /labelScale/); assert.match(n[1], /labelOpacity/);
});

test('overlay page: label font and opacity use the state values, with a floor on the font size', () => {
  const p = overlayPage();
  assert.match(p, /o\.labelScale/); assert.match(p, /o\.labelOpacity/);
  assert.match(p, /Math\.max\(LABEL_MIN_PX,/); assert.match(p, /const LABEL_MIN_PX=10;/);
  assert.match(p, /class="lab" style="opacity:/);
  assert.match(p, /\.info\.big\{top:0;bottom:auto;max-width:40%/, 'the large card is at the top left: the strip and the quick bar are at the bottom');
});

// Chromium, which draws OBS's browser sources, opens at most six HTTP/1.1 connections to one address for all its pages together. Every overlay page holds one
// for good (/events) and asks /state when that stream breaks. With six pages no connection is left for that, or for the cards, and requests wait for ever.
test('at most five scenes have an overlay page of their own', () => {
  assert.ok(Object.keys(SCENE_OVERLAYS).length <= 5, 'a sixth needs one connection shared by several pages');
});
