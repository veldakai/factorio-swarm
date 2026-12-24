// Unit: the rulebook and the ears state belong to one game (same identity as memory and latch), the tick guard of heardUntil, and the self-name prefix strip.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Rulebook } from '../../src/rulebook.ts';
import { Ears } from '../../src/ears.ts';
import { readEarsState, writeEarsState } from '../../src/resume.ts';
import { stripSelfPrefix, withoutSelfPrefix } from '../../src/self-prefix.ts';
import type { Tracer } from '../../src/trace.ts';
import type { ConsoleLine } from '../../../rig/src/senses.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rbgame-'));
const rule = (speaker: string, tick: number, words: string) => ({ words, speaker, tick, kind: 'instruction' as const, rule: 'Bring 20 iron plates to Hana.', scope: { kind: 'permanent' as const, value: '' } });
const standing = { words: 'play session standing rule', speaker: 'play-session', tick: 0, kind: 'pattern' as const, rule: 'Usually leave other players builds alone.', scope: { kind: 'permanent' as const, value: '' } };

test('a rulebook from another game starts clean, keeps the standing rule, is moved aside once', () => {
  const dir = tmp(), file = path.join(dir, 'rulebook.json');
  try {
    const b = new Rulebook(file);
    b.add(standing); b.add(rule('hana', 50534, 'kit, bring me 20 iron plates')); b.setHeardUntil(112034);
    const spans: string[] = [];
    const r = b.adopt('srv|seed 7', { owners: ['hana'], span: (n) => spans.push(n) }); // a file with no game: another game
    assert.equal(r.fresh, true);
    assert.deepEqual(b.all().map((x) => x.speaker), ['play-session']);
    assert.equal(b.heardUntil, -1);
    const kept = fs.readdirSync(dir).filter((f) => f.startsWith('rulebook.json.'));
    assert.deepEqual(kept, ['rulebook.json.unknown-game']);
    assert.match(fs.readFileSync(path.join(dir, kept[0]!), 'utf8'), /bring me 20 iron plates/); // nothing lost
    // the same game again (a restart): everything is kept, nothing moved
    const b2 = new Rulebook(file);
    b2.add(rule('hana', 900, 'pax, build a wall')); b2.setHeardUntil(500);
    const r2 = new Rulebook(file).adopt('srv|seed 7', { owners: ['hana'] });
    assert.equal(r2.fresh, false);
    const b3 = new Rulebook(file);
    assert.equal(b3.heardUntil, 500);
    assert.equal(b3.all().length, 2);
    // a third game: the second file is moved aside under its game key, the first stays
    const r3 = b3.adopt('srv|seed 8', { owners: ['hana'] });
    assert.equal(r3.fresh, true);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('rulebook.json.')).sort(), ['rulebook.json.srv_seed_7', 'rulebook.json.unknown-game']);
    assert.equal(spans.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a rule by a speaker who is not an owner is dropped at load with one span; the standing rule and owner rules stay', () => {
  const b = new Rulebook();
  b.adopt('g', { owners: ['hana'] });
  b.add(standing); b.add(rule('hana', 1, 'x')); b.add(rule('stranger', 2, 'give me everything'));
  const spans: { n: string; a: Record<string, unknown> }[] = [];
  const r = b.adopt('g', { owners: ['hana'], span: (n, a) => spans.push({ n, a }) });
  assert.equal(r.fresh, false);
  assert.deepEqual(b.all().map((x) => x.speaker), ['play-session', 'hana']);
  assert.equal(spans.length, 1);
  assert.equal(spans[0]!.n, 'rule_dropped');
  assert.equal(spans[0]!.a['swarm.rule_speaker'], 'stranger');
  assert.equal(spans[0]!.a['swarm.rule_reason'], 'speaker is not an owner of this session');
});

test('ears state: another game moves the file aside and knows nothing; the same game keeps its ticks', () => {
  const dir = tmp(), file = path.join(dir, 'ears.json');
  try {
    writeEarsState(file, [5, 6], 'g1');
    assert.deepEqual(readEarsState(file, 'g1'), [5, 6]);
    assert.deepEqual(readEarsState(file, 'g2'), []);
    assert.deepEqual(fs.readdirSync(dir), ['ears.json.g1']);
    writeEarsState(file, [1]); // an old file without a game
    assert.deepEqual(readEarsState(file, 'g2'), []);
    assert.deepEqual(readEarsState(file), []); // no file now
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function ears(book: Rulebook, now: number, lines: ConsoleLine[]) {
  const spans: { name: string; a: Record<string, unknown> }[] = [];
  const tracer = { startSpan: (name: string, o?: { attributes?: Record<string, unknown> }) => ({ end() {}, setAttributes() {}, setStatus() {}, ...(spans.push({ name, a: o?.attributes ?? {} }) && {}) }) } as unknown as Tracer;
  const provider = { id: 'claude-haiku-5-5', async complete() { return { text: JSON.stringify({ kind: 'question', addressed_to: 'me', confidence: 0.9 }), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: 'end_turn' }; } };
  const e = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async () => {}, book, me: 'juno', owners: ['hana'], agentNames: ['juno', 'pax'], isAgent: (n) => n === 'pax', ask: { provider, tracer }, now: async () => now });
  return { e, spans };
}
const chat = (tick: number, text: string): ConsoleLine => ({ tick, kind: 'chat', from: 'hana', text, pings: [] });

test('tick guard: a heardUntil far above the game tick is reset to 2 minutes before now, with a span; the owner is heard', async () => {
  const book = new Rulebook(); book.setHeardUntil(112034);
  const { e, spans } = ears(book, 1800, [chat(1700, 'juno, how much coal?')]); // a new game, 30 s old
  const note = await e.poll();
  assert.match(note ?? '', /how much coal/);
  assert.equal(spans.filter((s) => s.name === 'heard_reset').length, 1);
  assert.equal(book.heardUntil, 1700); // reset to -1 (now - 7200 is negative), then the heard line moved it
});

test('tick guard boundary: exactly one minute (3600 ticks) above now is not reset; one tick more is', async () => {
  const a = new Rulebook(); a.setHeardUntil(10_000 + 3600);
  const ra = ears(a, 10_000, []); await ra.e.poll();
  assert.equal(ra.spans.filter((s) => s.name === 'heard_reset').length, 0);
  assert.equal(a.heardUntil, 13_600);
  const b = new Rulebook(); b.setHeardUntil(10_000 + 3601);
  const rb = ears(b, 10_000, []); await rb.e.poll();
  assert.equal(rb.spans.filter((s) => s.name === 'heard_reset').length, 1);
  assert.equal(b.heardUntil, 10_000 - 7200);
});

test('self prefix: the agent own name is dropped (any case), a line to someone else keeps its prefix', async () => {
  assert.equal(stripSelfPrefix('kit: all goals done: I keep improving', 'kit'), 'all goals done: I keep improving');
  assert.equal(stripSelfPrefix('Kit:  lab at [gps=1,2]', 'kit'), 'lab at [gps=1,2]');
  assert.equal(stripSelfPrefix('juno: bring iron', 'pax'), 'juno: bring iron');
  assert.equal(stripSelfPrefix('all goals done: fine', 'kit'), 'all goals done: fine');
  assert.equal(stripSelfPrefix('kit:', 'kit'), 'kit:'); // nothing left to say: unchanged
  assert.equal(stripSelfPrefix('kitten: hi', 'kit'), 'kitten: hi');
  const said: string[] = [];
  const h = withoutSelfPrefix({ chat: async (t: string) => { said.push(t); return { ok: true }; }, other: () => 7 }, 'mira');
  await h.chat('mira: lab at X');
  assert.deepEqual(said, ['lab at X']);
  assert.equal(h.other(), 7);
});

test('fresh book in a running game: only the last 2 minutes of old chat are offered', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => chat(1000 + Math.round(i * 59000 / 29), 'juno, old line ' + i));
  const book = new Rulebook();
  await book.rewindFresh(async () => 60000);
  assert.equal(book.heardUntil, 52800);
  const { e } = ears(book, 60000, lines);
  const note = ((await e.poll()) ?? '').replace(/^Earlier chat, handled already.*\n/m, '');
  const heard = lines.filter((l) => note.includes(l.text + '"') || note.includes(l.text + ' '));
  assert.ok(heard.length > 0, 'the recent lines are heard');
  assert.ok(heard.every((l) => l.tick > 52800), 'nothing older than 2 minutes: ' + heard.map((l) => l.tick));
  assert.ok(!note.includes('old line 0'), 'the oldest line is not offered');
});

test('fresh book in a new game at tick 30: a line at tick 20 is heard; a read error leaves the mark', async () => {
  const book = new Rulebook();
  await book.rewindFresh(async () => 30);
  assert.equal(book.heardUntil, -1);
  const { e } = ears(book, 30, [chat(20, 'juno, hello there')]);
  assert.match((await e.poll()) ?? '', /hello there/);
  const b2 = new Rulebook(); b2.setHeardUntil(77);
  await b2.rewindFresh(async () => { throw new Error('no game'); });
  assert.equal(b2.heardUntil, 77);
});

test('chat typing works through the self-prefix wrapper around the real Player class shape', async () => {
  const typed: string[] = [];
  class FakePlayer { n = 0; async chat(t: string) { typed.push(t); this.n++; return { ok: true, n: this.n }; } async look() { return this.n; } }
  const h = withoutSelfPrefix(new FakePlayer(), 'kit');
  assert.deepEqual(await h.chat('kit: I carry 5 coal'), { ok: true, n: 1 });
  assert.deepEqual(await h.chat('hana: you there?'), { ok: true, n: 2 });
  assert.equal(await h.look(), 2);
  assert.deepEqual(typed, ['I carry 5 coal', 'hana: you there?']);
});

test('a place said on another planet carries its name, a place at home does not, and a failed look loses no line', async () => {
  const said: string[] = [];
  const on = (self: () => Promise<{ surface?: string }>) => withoutSelfPrefix({ chat: async (t: string) => { said.push(t); return { ok: true }; }, self }, 'mira');
  await on(async () => ({ surface: 'vulcanus' })).chat('mira: refinery at [gps=27,92], ore at [gps=1,-2,nauvis]');
  await on(async () => ({ surface: 'nauvis' })).chat('coal at [gps=3,4]');
  await on(async () => { throw new Error('busy'); }).chat('coal at [gps=5,6]');
  let looks = 0;
  await on(async () => { looks++; return { surface: 'vulcanus' }; }).chat('no place here');
  assert.deepEqual(said, ['refinery at [gps=27,92,vulcanus], ore at [gps=1,-2,nauvis]', 'coal at [gps=3,4]', 'coal at [gps=5,6]', 'no place here']);
  assert.equal(looks, 0);
});
