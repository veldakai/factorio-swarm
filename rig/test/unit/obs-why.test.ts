import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { doingNow, whereNow, whyNow } from '../../src/stream/feeds.ts';
import { Narrator } from '../../../obs/why-model.ts';
import { WHY_PAGE } from '../../../obs/why-page.ts';
import { fromBoard, fromTrace, gather, session } from '../../../obs/why-sources.ts';
import { card, causeSince, clean, digestText, due, fallback, MIN_GAP_MS, parseAnswer, PER_HOUR, QUIET, scrub, signature, STALE_MS, type AgentFacts } from '../../../obs/why.ts';

const now = 10_000_000;
const facts: AgentFacts = {
  agent: 'juno', place: 'Nauvis', lastAt: now - 1000, fighting: false, alive: true,
  order: { id: 'p3675', t: now - 60_000, text: 'ROBOTS: we own none. Build the battery plant at -113.5,141.5 for Ada Lovelace (order p3686), mail ada@example.com' },
  actions: [{ t: now - 30_000, tool: 'look_at', args: {}, ok: true }, { t: now - 20_000, tool: 'place', args: { item: 'chemical-plant', x: -113.5, reason: 'battery plant for the robots order' }, ok: true }],
  notes: [{ t: now - 40_000, kind: 'said', text: 'building at [gps=-113,141] now' }],
};

test('the digest holds order, actions and notes, and no name, address, place or id', () => {
  const d = digestText(facts, undefined, now);
  assert.match(d, /Build the battery plant/);
  assert.match(d, /place item=chemical-plant; reason=battery plant for the robots order/);
  assert.doesNotMatch(d, /look at|Ada|example\.com|113|p3686|gps/);
});

test('privacy filter: names, addresses, paths and given words', () => {
  assert.equal(scrub('ship Marco Goebel at [gps=1,2] mail a.b@c.io /Users/x/y zed', ['zed']), 'ship the ship at mail');
  assert.equal(clean('Loading Marco Goebel', 60), undefined);
  assert.equal(clean('Running platform_go now', 60), undefined);
  assert.equal(clean('Walking to -12.5, 40', 60), undefined);
  assert.equal(clean('word '.repeat(60), 60)!.length <= 60, true);
  assert.equal(parseAnswer('{"doing":"Building","why":"see p3686","changed":""}')!.why, '');
  assert.equal(parseAnswer('not json'), undefined);
  assert.equal(parseAnswer('{"doing":"Building","why":"","changed":"\\"\\""}')!.changed, '');
});

test('asked only on a change, 45 s apart, 60 an hour', () => {
  const sig = signature(facts);
  assert.equal(due({ calls: [], sig }, sig, now, now), false);
  assert.equal(due({ calls: [], sig: 'x' }, sig, now, now), true);
  assert.equal(due({ calls: [now - MIN_GAP_MS + 1], sig: 'x' }, sig, now, now), false);
  assert.equal(due({ calls: [now - MIN_GAP_MS], sig: 'x' }, sig, now, now), true);
  assert.equal(due({ calls: Array.from({ length: PER_HOUR }, (_, i) => now - 60_000 * 50 + i), sig: 'x' }, sig, now, now), false);
  assert.equal(causeSince(facts, now - 61_000), true);
  assert.equal(causeSince(facts, now - 50_000), false);
});

test('fallback from order and last reason', () => {
  const f = fallback(facts, now)!;
  assert.match(f.doing, /battery plant/i);
  assert.equal(f.why, 'Battery plant for the robots order');
});

test('age: a model line goes at 4 minutes, a silent agent says so, a change goes after 5', () => {
  const line = { doing: 'Old line', why: '', at: now - STALE_MS + 1, by: 'model' as const };
  assert.equal(card(facts, { line }, now).doing, 'Old line');
  assert.equal(card(facts, { line: { ...line, at: now - STALE_MS } }, now).by, 'code');
  assert.equal(card({ ...facts, lastAt: now - STALE_MS }, { line }, now).doing, QUIET);
  assert.equal(card(facts, { line, changed: { text: 'x', at: now - 5 * 60_000 } }, now).changed, '');
});

test('the board gives the newest open order; the trace gives actions with failure reasons', () => {
  const b = fromBoard([
    { kind: 'plan_posted', plan: 'p1', agent: 'human:lead', text: 'NOW kit: old', at: 1 },
    { kind: 'plan_posted', plan: 'p2', agent: 'human:lead', text: 'NOW kit: NOW kit: new', at: 2 },
    { kind: 'plan_posted', plan: 'p3', agent: 'human:lead', text: 'NOW kit: done', at: 3 },
    { kind: 'order_reported', plan: 'p3', agent: 'kit', status: 'done', text: 'ok', at: 4 },
  ]);
  assert.equal(b.orders.get('kit')!.text, 'new');
  const t = fromTrace([{ name: 'tool craft', endTimeUnixNano: '5000000', attributes: { 'swarm.tool.arguments': '{"recipe":"x"}', 'swarm.tool.ok': false, 'swarm.tool.reason': 'no plates' } }]);
  assert.deepEqual(t.actions, [{ t: 5, tool: 'craft', args: { recipe: 'x' }, ok: false, why: 'no plates' }]);
});

test('one long attack: the board says fighting while the trace is silent; the holder of the combat role is the fighter; the share is the session\'s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'why-'));
  try {
    const put = (f: string, v: unknown) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(v) + '\n'); };
    put('play/s/session.json', { startedAt: '2026-01-01', server: { name: 's' }, agents: [{ name: 'kit' }, { name: 'otto' }], opts: { maxShare: 98 } });
    for (const a of ['kit', 'otto']) put(`traces/1/${a}.jsonl`, { name: 'tool look_at', endTimeUnixNano: `${now - STALE_MS - 1000}000000`, attributes: {} });
    put('games/s/events.jsonl', { kind: 'plan_posted', plan: 'p1', agent: 'human:lead', text: 'NOW kit: coal for the plastic plants', at: 1 });
    put('games/s/board.json', { where: { kit: { alive: true, fightingAt: now - 1000 } }, combat: { by: 'kit' } });
    const s = session(dir)!;
    assert.equal(s.maxShare, 98);
    const [kit, otto] = gather(s, now, dir).map((f) => card(f, {}, now));
    assert.deepEqual([kit.role, kit.doing], ['fighter', 'Fighting off biters']);
    assert.notEqual(otto.role, 'fighter');
    assert.equal(otto.doing, QUIET);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('narrator: asks, writes now.json, falls back when the model fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'why-'));
  try {
    const put = (f: string, v: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), v); };
    put('play/s/session.json', JSON.stringify({ startedAt: '2026-01-01', server: { name: 's' }, agents: [{ name: 'juno' }] }));
    put('traces/1/juno.jsonl', JSON.stringify({ name: 'tool craft', endTimeUnixNano: `${now - 1000}000000`, attributes: { 'swarm.tool.arguments': '{"recipe":"battery","reason":"robots need them"}' } }) + '\n');
    const nowFile = path.join(dir, 'stream/now.json');
    let fail = true;
    const n = new Narrator({ runtime: dir, nowFile, now: () => now, ask: async () => { if (fail) throw new Error('timeout'); return { text: '{"doing":"Making batteries","why":"Robots need them","changed":""}', input: 1, output: 1 }; } });
    await n.tick();
    assert.equal(n.state().cards[0].by, 'code');
    assert.equal(doingNow('juno', now, nowFile), 'Crafting a battery');
    fail = false;
    const later = new Narrator({ runtime: dir, nowFile, now: () => now, ask: async () => ({ text: '{"doing":"Making batteries","why":"Robots need them","changed":""}', input: 1, output: 1 }) });
    await later.tick();
    assert.equal(doingNow('juno', now, nowFile), 'Making batteries');
    assert.equal(doingNow('juno', now + STALE_MS, nowFile), undefined);
    assert.deepEqual([whyNow('juno', now, nowFile), whyNow('juno', now + STALE_MS, nowFile)], ['Robots need them', '']);
    assert.match(whereNow('juno', now, nowFile), /^Nauvis · \w/);
    assert.equal(whereNow('juno', now + STALE_MS, nowFile), '');
    assert.equal(clean('-Fetching chests', 55), 'Fetching chests');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the page sets text only, never reloads, and clamps every text', () => {
  assert.doesNotMatch(WHY_PAGE, /innerHTML|location\.reload|http-equiv/);
  assert.match(WHY_PAGE, /textContent/);
  assert.match(WHY_PAGE, /overflow:hidden/);
  new Function(WHY_PAGE.split('<script>')[1].split('</script>')[0]); // the script parses
});
