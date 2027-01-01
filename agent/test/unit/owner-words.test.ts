// Unit: what the owner says to nobody by name, with a team and a real board on disk and a fake model: one model call for the team (two for a
// long line), one taker, one answer, a rule for all in the owner's words, nothing twice, also over a restart. Texts as typed in a game (names invented).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ears, PARTS_CHARS, PING_WAIT_MS } from '../../src/ears.ts';
import { ANSWER_DUE_MS, ASK_MS, fullStop, isStop, MAX_RULE_CHARS, MAX_RULES, OwnerWords, releases, REPEAT_TICKS, saysAgain } from '../../src/owner-words.ts';
import { ABSENT_MS, Board } from '../../src/board.ts';
import { Rulebook } from '../../src/rulebook.ts';
import { cliReflexes, claudeFor } from '../../src/billing.ts';
import { executeRun } from '../../src/run.ts';
import { ScriptedModel, calls, say } from '../../src/model.ts';
import { fakeHands } from './helpers.ts';
import type { ReflexProvider, ReflexReply, ReflexRequest } from '../../src/reflex.ts';
import type { ConsoleLine, Ping } from '../../../rig/src/senses.ts';

const CLEAN = "[gps=25.3,158.0] There's mixed belt, clean it";
const SUBS = "let's start using substations for power";
const MALL = "please, fill in this ghost manually [gps=-89.7,170.2] this represents the way how bot-based mall should be built. Analyze it properly and all the settings and extrapolet and bastract to other mall items. Notice mainly I use buffer chest with max request size - that keeps whole factory clean as any re-cycled/unsued/deconstrcuted items are returned to the point of it's manufacturing, which also helps not crafting too many items. Note this rule for the bot-based mall.";

type Say = { kind?: string; to?: string; conf?: number; cut?: boolean; task?: string; rule?: string; short?: string; ms?: number };
const reply = (o: object, stop = 'end_turn'): ReflexReply => ({ text: JSON.stringify(o), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: 'claude-haiku-5-5', stopReason: stop as ReflexReply['stopReason'] });
/** A fake model: answers by a piece of the line, in turn; the last answer stays. Counts its calls by reflex. */
function fake(spec: Record<string, Say[]>): ReflexProvider & { calls: string[] } {
  const calls: string[] = [], turn: Record<string, number> = {};
  return { id: 'claude-haiku-5-5', calls, async complete(r: ReflexRequest) {
    calls.push(r.def!.name);
    const line = String(r.input!.line), key = Object.keys(spec).find((k) => line.includes(k)), at = `${r.def!.name}|${key}`, list = spec[key!] ?? [{ kind: 'chatter', to: 'nobody' }];
    const s = r.def!.name === 'chat-line' ? list[Math.min(turn[at] = (turn[at] ?? -1) + 1, list.length - 1)]! : list[0]!;
    if (s.ms) await new Promise((ok) => setTimeout(ok, s.ms));
    if (r.def!.name === 'owner-parts') return reply({ task: s.task ?? 'yes', rule: s.rule ?? 'no', short: s.short ?? 'Do it', confidence: 0.4 });
    if (r.def!.name === 'interpret-rule') return reply({ rule: 'Do it.', scope: 'phase', scope_value: '', confidence: 0.9 });
    return s.cut ? reply({}, 'max_tokens') : reply({ kind: s.kind, addressed_to: s.to ?? 'everyone', confidence: s.conf ?? 0.9 });
  } };
}
const pingsIn = (t: string): Ping[] => [...t.matchAll(/\[gps=([-\d.]+),([-\d.]+)(?:,(\w+))?\]/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), ...(m[3] ? { surface: m[3] } : {}) }) as Ping);
const line = (tick: number, text: string, from = 'hana'): ConsoleLine => ({ tick, kind: 'chat', from, text, pings: pingsIn(text) });

function game(t: { after: (f: () => void) => void }, provider: ReflexProvider, strong?: ReflexProvider) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-words-')), clock = { t: 1_000_000 }, lines: ConsoleLine[] = [], said: string[] = [], books: Record<string, Rulebook> = {};
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const names = ['juno', 'kit', 'otto'];
  let mute: string | undefined;
  /** A new process of this agent: its own view of the board, its rulebook from the disk. */
  const start = (me: string) => {
    const board = new Board(dir, { now: () => clock.t }), book = books[me] = new Rulebook(path.join(dir, `${me}.json`));
    const ears = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async (x) => { if (mute === me) return { ok: false }; said.push(`${me}: ${x}`); return { ok: true }; }, book, me, owners: ['hana'], agentNames: names, isAgent: (n) => names.includes(n),
      ask: { provider }, ...(strong ? { strong } : {}), words: new OwnerWords({ board, me, team: names }), nowMs: () => clock.t, minGapMs: 0 });
    return { ears, board, book };
  };
  return { dir, clock, lines, said, books, start, mute: (n?: string) => { mute = n; }, stand: async (b: Board, me: string, x: number, y: number) => { await b.standing(me, { x, y } as Parameters<Board['standing']>[1]); } };
}
const orders = (b: Board) => b.read().filter((p) => p.closedAt === undefined).map((p) => p.text);

test('a doubtful order to nobody, heard by two at the same moment: one model call, the nearest takes it, one answer, one word when it is done', async (t) => {
  const model = fake({ 'clean it': [{ kind: 'instruction', conf: 0.5, ms: 150 }] });
  const g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
  await g.stand(kit.board, 'kit', 400, 400); await g.stand(juno.board, 'juno', 30, 150);
  g.lines.push(line(100, CLEAN));
  const [k, j] = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.deepEqual(model.calls, ['chat-line']);
  assert.deepEqual(orders(kit.board), [`NOW juno: ${CLEAN}`]);
  assert.equal(k, undefined);
  assert.match(j!, /your next job/);
  assert.deepEqual(g.said, [`juno: On it, hana: ${CLEAN}`]);
  assert.match(await kit.board.summary('kit'), /NOW juno: .*clean it/); // the others see whose it is
  // carried out: said once, by the one who did it
  const plan = juno.board.read()[0]!.id;
  g.clock.t += 200_000;
  await juno.board.report(plan, 'juno', 'done', 'the belt carries only iron plates again');
  for (const a of [kit, juno, juno]) await a.ears.poll();
  assert.deepEqual(g.said.slice(1), ['juno: Done, hana: the belt carries only iron plates again']);
  assert.equal(model.calls.length, 1);
});

test('the model said itself that the order is done: no second line', async (t) => {
  const g = game(t, fake({ 'clean it': [{ kind: 'instruction' }] })), kit = g.start('kit');
  g.lines.push(line(100, CLEAN));
  await kit.ears.poll();
  g.clock.t += 60_000;
  kit.ears.handled(true);
  await kit.board.report(kit.board.read()[0]!.id, 'kit', 'done', 'clean');
  await kit.ears.poll();
  assert.equal(g.said.length, 1);
});

test('a doubtful wish (design 0.65) becomes a rule for all in the owner\'s words, one answer, one model call; it stands after a restart and for an agent that comes later', async (t) => {
  const model = fake({ substations: [{ kind: 'design', conf: 0.65 }] });
  const g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
  g.lines.push(line(100, SUBS));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.equal(model.calls.length, 1);
  assert.equal(g.said.length, 1);
  assert.match(g.said[0]!, /: Noted, hana, a rule for all of us: let's start using substations for power$/);
  assert.deepEqual(orders(kit.board), []);
  const otto = g.start('otto'), again = g.start('kit');
  otto.book.setHeardUntil(500); // the line is no longer on its console
  await otto.ears.poll(); await again.ears.poll(); await again.ears.poll();
  for (const n of ['kit', 'juno', 'otto']) assert.equal(g.books[n]!.section().split(SUBS).length - 1, 1, n);
  assert.equal(g.said.length, 1);
  assert.equal(model.calls.length, 1);
  // the same wish taken for an order is still a rule, and no job
  const g2 = game(t, fake({ substations: [{ kind: 'instruction' }] })), a = g2.start('kit');
  g2.lines.push(line(100, SUBS));
  await a.ears.poll();
  assert.deepEqual([orders(a.board).length, a.book.all().length], [0, 1]);
});

test('the long message: first answer cut, then doubtful; its work goes to one agent, its rule to all, whole; three model calls for three agents', async (t) => {
  assert.ok(MALL.length > PARTS_CHARS);
  const model = fake({ 'bot-based mall': [{ cut: true }, { kind: 'pattern', conf: 0.6 }], }), parts = fake({ 'bot-based mall': [{ kind: 'pattern', conf: 0.6, task: 'yes', rule: 'yes', short: 'Fill in the mall ghost [gps=-89.7,170.2] and build the mall that way' }] });
  const primary: ReflexProvider = { id: model.id, complete: (r, s) => (r.def!.name === 'owner-parts' ? parts : model).complete(r, s) };
  const g = game(t, primary), all = ['kit', 'juno', 'otto'].map((n) => g.start(n));
  for (const [i, n] of ['kit', 'juno', 'otto'].entries()) await g.stand(all[i]!.board, n, i === 2 ? -90 : 300, 170);
  g.lines.push(line(100, MALL));
  await Promise.all(all.map((a) => a.ears.poll()));
  assert.deepEqual([...model.calls, ...parts.calls], ['chat-line', 'chat-line', 'owner-parts']);
  assert.deepEqual(orders(all[0]!.board), [`NOW otto: ${MALL}`]);
  assert.deepEqual(g.said, ['otto: On it, hana: Fill in the mall ghost [gps=-89.7,170.2] and build the mall that way. The rule is noted for all of us']);
  for (const a of all) assert.ok(a.book.section().includes(MALL)); // every condition, nothing cut
});

test('1,000 characters: the rule and the order hold all of it; without any answer of the model on its parts it is work and rule', async (t) => {
  const long = `Note this rule for all walls: ${'two tiles thick, a gate every thirty tiles, '.repeat(30)}`.slice(0, 990) + ' last word';
  const model = fake({ 'all walls': [{ kind: 'pattern' }] });
  const primary: ReflexProvider = { id: model.id, complete: (r, s) => (r.def!.name === 'owner-parts' ? Promise.resolve(reply({}, 'max_tokens')) : model.complete(r, s)) };
  const g = game(t, primary), kit = g.start('kit');
  g.lines.push(line(100, long));
  await kit.ears.poll();
  assert.ok(kit.book.section().includes(long));
  assert.deepEqual(orders(kit.board), [`NOW kit: ${long}`]);
  assert.equal(g.said.length, 1);
  assert.ok(g.said[0]!.length <= 205);
});

test('no answer from the first model: the stronger one is asked once; doubtful chatter is asked again, doubtful work is not; a guest as before', async (t) => {
  const weak = fake({ 'clean it': [{ cut: true }], hmm: [{ kind: 'chatter', to: 'nobody', conf: 0.5 }] }), strong = fake({ 'clean it': [{ kind: 'instruction', conf: 0.4 }], hmm: [{ kind: 'question', conf: 0.9 }] });
  const g = game(t, weak, strong), kit = g.start('kit');
  g.lines.push(line(100, CLEAN));
  await kit.ears.poll();
  assert.deepEqual([weak.calls.length, strong.calls.length, orders(kit.board).length], [1, 1, 1]);
  g.lines.push(line(200, 'hmm the lab is dark'));
  assert.match((await kit.ears.poll())!, /is a question; you alone answer it/);
  assert.deepEqual([weak.calls.length, strong.calls.length], [2, 2]);
  g.lines.push(line(300, 'clean it please', 'guest'));
  kit.ears.handled(true);
  assert.match((await kit.ears.poll())!, /guest \(not an owner\).*could not tell what this is/);
  assert.deepEqual([weak.calls.length, strong.calls.length, orders(kit.board).length, kit.book.all().length], [3, 2, 1, 0]);
});

test('both models give nothing: one agent reads the line and owes an answer; the other is not offered it', async (t) => {
  const g = game(t, fake({ 'clean it': [{ cut: true }] })), kit = g.start('kit'), juno = g.start('juno');
  await g.stand(kit.board, 'kit', 20, 158); await g.stand(juno.board, 'juno', 300, 158);
  g.lines.push(line(100, CLEAN));
  const [k, j] = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.match(k!, /that is work for you now/);
  assert.equal(j, undefined);
  kit.ears.handled(false);
  assert.match(kit.ears.owedText()!, /answer in one short line now/);
});

test('repeated or quoted, by the owner or after a restart: not carried out twice, one short answer for each time; later than REPEAT_TICKS it is new', async (t) => {
  assert.ok(saysAgain('As I said: "' + CLEAN + '"', CLEAN) && saysAgain(CLEAN.toUpperCase() + '!', CLEAN) && !saysAgain('clean it', CLEAN));
  const model = fake({ 'clean it': [{ kind: 'instruction' }] }), g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
  await juno.board.standing('juno', { x: 0, y: 0 } as Parameters<Board['standing']>[1]);
  g.lines.push(line(100, CLEAN));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  g.lines.push(line(400, `I said "${CLEAN}"`));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  const back = [g.start('kit'), g.start('juno')];
  for (const a of back) await a.ears.poll();
  assert.equal(orders(kit.board).length, 1);
  assert.equal(model.calls.length, 1);
  assert.equal(g.said.length, 2);
  assert.match(g.said[1]!, /on that already, hana\.$/);
  g.lines.push(line(100 + REPEAT_TICKS, CLEAN));
  await back[0]!.ears.poll();
  assert.equal(orders(kit.board).length, 1); // exactly at the limit: the same wish
  g.lines.push(line(101 + REPEAT_TICKS + 60, CLEAN));
  await back[0]!.ears.poll();
  assert.equal(orders(kit.board).length, 2);
});

test('the taker is silent or cannot type: at ANSWER_DUE_MS, not before, a teammate answers for it', async (t) => {
  const g = game(t, fake({ 'clean it': [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
  await g.stand(kit.board, 'kit', 20, 158); await g.stand(juno.board, 'juno', 300, 158);
  g.mute('kit');
  g.lines.push(line(100, CLEAN));
  await juno.ears.poll(); await kit.ears.poll();
  g.clock.t += ANSWER_DUE_MS - 1;
  await juno.ears.poll();
  assert.deepEqual(g.said, []);
  g.clock.t += 1;
  await juno.ears.poll(); g.mute(); await kit.ears.poll();
  assert.deepEqual(g.said, [`juno: kit does it, hana: ${CLEAN}`]);
});

test('the agent that asked the model is gone: at ASK_MS another asks, and the line is not lost', async (t) => {
  const never: ReflexProvider = { id: 'x', complete: () => new Promise(() => {}) }, model = fake({ 'clean it': [{ kind: 'instruction' }] });
  let gone = true;
  const g = game(t, { id: 'x', complete: (r, s) => (gone ? never : model).complete(r, s) }), kit = g.start('kit');
  g.lines.push(line(100, CLEAN));
  void kit.ears.poll();
  await new Promise((r) => setTimeout(r, 100));
  gone = false;
  const juno = g.start('juno');
  juno.book.setHeardUntil(100); // it no longer hears the line itself: the board tells it
  g.clock.t += ASK_MS - 1;
  await juno.ears.poll();
  assert.equal(orders(juno.board).length, 0);
  g.clock.t += 1;
  await juno.ears.poll();
  assert.deepEqual(orders(juno.board), [`NOW juno: ${CLEAN}`]);
});

test('a question to nobody has one answerer; when it stays silent another takes it, once', async (t) => {
  const g = game(t, fake({ 'where is': [{ kind: 'question' }] })), kit = g.start('kit'), juno = g.start('juno');
  g.lines.push(line(100, 'where is the coal chest?'));
  const got = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.equal(got.filter(Boolean).length, 1);
  const [has, other] = got[0] ? [kit, juno] : [juno, kit];
  g.clock.t += ANSWER_DUE_MS;
  assert.match((await other!.ears.poll())!, /you alone answer it/);
  assert.equal((await has!.ears.poll()), undefined);
  other!.ears.handled(true);
  await new Promise((r) => setTimeout(r, 50));
  g.clock.t += ANSWER_DUE_MS;
  assert.equal(await has!.ears.poll(), undefined);
});

test('two pings without words, then "mira, last two pings are for you": no model call for the pings, their places go with the line, nobody else follows them', async (t) => {
  const model = fake({ 'last two pings': [{ kind: 'instruction', to: 'me' }] }), g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
  g.lines.push(line(100, '[gps=-2.6,-12.6,vulcanus]'), line(150, '[gps=6.8,15.0,vulcanus]'));
  assert.deepEqual(await Promise.all([kit.ears.poll(), juno.ears.poll()]), [undefined, undefined]);
  g.clock.t += 10_000;
  g.lines.push(line(700, 'kit, last two pings are for you'));
  const note = (await kit.ears.poll())!;
  assert.match(note, /TOP PRIORITY/);
  assert.match(note, /place named: \(-2\.6, -12\.6 on vulcanus\), \(6\.8, 15 on vulcanus\)/);
  await juno.ears.poll();
  g.clock.t += PING_WAIT_MS;
  assert.equal(await juno.ears.poll(), undefined);
  assert.deepEqual(model.calls, ['chat-line', 'interpret-rule']);
  // a ping nobody explains: after the wait one agent looks
  const g2 = game(t, fake({})), a = g2.start('kit'), b = g2.start('juno');
  g2.lines.push(line(100, '[gps=5,6]'));
  await Promise.all([a.ears.poll(), b.ears.poll()]);
  g2.clock.t += PING_WAIT_MS;
  assert.equal((await Promise.all([a.ears.poll(), b.ears.poll()])).filter((n) => /ping on the map without words/.test(n ?? '')).length, 1);
});

test('a taker that has an order already gets the new one as urgent; a free teammate goes before it', async (t) => {
  const g = game(t, fake({ 'clean it': [{ kind: 'instruction' }], 'fix the pump': [{ kind: 'instruction' }], 'more iron': [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
  await g.stand(kit.board, 'kit', 20, 158); await g.stand(juno.board, 'juno', 300, 158);
  g.lines.push(line(100, CLEAN), line(200, 'fix the pump'), line(300, 'more iron plates'));
  await kit.ears.poll();
  assert.deepEqual(orders(kit.board), [`NOW kit: ${CLEAN}`, 'NOW juno: fix the pump', 'NOW juno: URGENT more iron plates']);
});

test('"everyone, always ..." is one rule for all with one answer; "everyone, stop" is done by each, answered by one, and no order for one', async (t) => {
  const model = fake({ 'always keep coal': [{ kind: 'pattern' }], stop: [{ kind: 'instruction' }] }), g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
  g.lines.push(line(100, 'everyone, always keep coal in the furnaces'));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.equal(g.said.length, 1);
  assert.match(g.said[0]!, /Noted, hana, a rule for all of us/);
  g.lines.push(line(200, 'everyone, stop building at the lake'));
  const got = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  for (const n of got) assert.match(n!, /TOP PRIORITY/);
  assert.equal(g.said.length, 2);
  for (const n of ['kit', 'juno']) assert.equal(g.books[n]!.all().length, 2, n);
  assert.deepEqual(orders(kit.board), []);
  g.lines.push(line(300, 'everyone, stop building at the lake!'));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.match(g.said[2]!, /: Understood, hana: everyone, stop building at the lake!$/); // a stop is never "noted already"
  assert.equal(g.said.length, 3);
  assert.equal(model.calls.length, 3);
});

test('"everyone, stop building at the lake" said twice: both agents hear it twice, one answer each time, one rule kept', async (t) => {
  for (const text of ['everyone, stop building at the lake', 'please all, please stop building at the lake', 'both of you please hold on with the lake']) {
    const g = game(t, fake({ lake: [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
    for (const [i, tick] of [100, 1100].entries()) {
      g.lines.push(line(tick, text));
      for (const n of await Promise.all([kit.ears.poll(), juno.ears.poll()])) assert.match(n!, /TOP PRIORITY: it is for each of you/, text);
      for (const a of [kit, juno]) a.ears.handled(false);
      assert.equal(g.said.length, i + 1, text);
      assert.match(g.said[i]!, /: Understood, hana: /, text);
    }
    assert.deepEqual(kit.board.read(), []);
    for (const n of ['kit', 'juno']) assert.equal(g.books[n]!.active().length, 1, n);
  }
});

test('"stop" twice, 3 minutes apart: both agents hear it each time, no order for one, one answer each time, one rule kept; also when the model gives nothing', async (t) => {
  for (const spec of [{ kind: 'instruction' }, { cut: true }] as Say[]) {
    const g = game(t, fake({ stop: [spec] })), kit = g.start('kit'), juno = g.start('juno');
    for (const [i, tick] of [100, 100 + 3 * 3600].entries()) {
      g.lines.push(line(tick, 'stop'));
      const got = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
      for (const n of got) assert.match(n!, /: stop\. TOP PRIORITY: stop what you are doing now and wait/);
      for (const a of [kit, juno]) a.ears.handled(false);
      assert.equal(g.said.length, i + 1);
      assert.match(g.said[i]!, /: Understood, hana: stop$/);
      g.clock.t += 180_000;
    }
    await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    assert.equal(g.said.length, 2);
    assert.deepEqual(kit.board.read(), []);
    for (const n of ['kit', 'juno']) assert.equal(g.books[n]!.active().length, 1, n);
  }
});

test('stop, go on, stop, go on within 10 minutes: three agents hear all four, whatever the model says; one answer each time, no order, no stop left', async (t) => {
  for (const back of ['go on', 'ok, you can go on now', 'everyone, continue']) {
    const model = fake({ [back]: [{ kind: 'chatter', to: 'nobody' }], lake: [{ kind: 'instruction' }], stop: [{ kind: 'pattern' }] }), g = game(t, model), names = ['kit', 'juno', 'otto'], all = names.map((n) => g.start(n));
    g.lines.push(line(50, 'stop building at the lake'));
    for (const a of all) { await a.ears.poll(); a.ears.handled(false); a.book.add({ words: 'stop', speaker: 'pax', tick: 60, kind: 'instruction', rule: 'stop', scope: { kind: 'phase', value: '' } }); }
    for (const [i, text] of ['stop', back, 'stop', back].entries()) {
      g.lines.push(line(1000 + i * 3000, text));
      const got = await Promise.all(all.map((a) => a.ears.poll()));
      for (const n of got) assert.match(n!, i % 2 ? /the stop is over.*Go on with your goal/ : /: stop\. TOP PRIORITY: stop what you are doing now and wait/, `${text} ${i}`);
      for (const a of all) { a.ears.handled(false); assert.equal(a.ears.stopped(), i % 2 === 0); }
      assert.equal(g.said.length, i + 2);
      assert.match(g.said.at(-1)!, i % 2 ? /^\w+: Going on, hana\.$/ : /: Understood, hana: stop$/);
      g.clock.t += 50_000;
    }
    await Promise.all(all.map((a) => a.ears.poll()));
    assert.equal(g.said.length, 5);
    assert.deepEqual(all[0]!.board.read(), []);
    for (const n of names) {
      assert.deepEqual(g.books[n]!.active().map((r) => `${r.speaker}: ${r.words}`), ['hana: stop building at the lake', 'pax: stop'], n); // what is no full stop of hers stays
      assert.ok(!g.books[n]!.all().some((r) => r.words === back), n);
    }
    const late = g.start('kit'); // a new process
    await late.ears.poll();
    assert.equal(late.ears.stopped(), false);
  }
});

test('a stop that reaches an agent only after its release makes no rule; a release that comes late leaves a newer stop', async (t) => {
  const g = game(t, fake({})), kit = g.start('kit'), juno = g.start('juno'), otto = g.start('otto');
  g.lines.push(line(100, 'stop'), line(1000, 'go on'));
  await kit.ears.poll();
  g.lines.reverse();
  await juno.ears.poll();
  assert.equal(juno.ears.stopped(), false);
  g.lines.splice(0, 9, line(100, 'stop'), line(2000, 'stop'), line(1000, 'go on'));
  await otto.ears.poll();
  assert.deepEqual(otto.book.active().map((r) => r.tick), [2000]);
});

test('"kit, go on" releases kit alone; without a stop "go on" is sorted by the model as any line; an agent alone is released too', async (t) => {
  const model = fake({ 'go on': [{ kind: 'instruction' }] }), g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
  g.lines.push(line(100, 'go on'));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.deepEqual([model.calls, orders(kit.board).length], [['chat-line'], 1]);
  g.lines.push(line(1000, 'stop'), line(2000, 'kit, go on'));
  await Promise.all([kit.ears.poll(), juno.ears.poll()]);
  assert.deepEqual([kit.ears.stopped(), juno.ears.stopped(), model.calls.length], [false, true, 1]);
  const lines = [line(100, 'stop'), line(1000, 'go on')], said: string[] = [], book = new Rulebook();
  const alone = new Ears({ heard: async (s) => lines.filter((l) => l.tick > s), say: async (x) => { said.push(x); return { ok: true }; }, book, me: 'kit', owners: ['hana'], ask: { provider: fake({ stop: [{ kind: 'instruction', to: 'me' }] }) }, minGapMs: 0 });
  assert.match((await alone.poll())!, /the stop is over/);
  assert.deepEqual([book.active().length, said.at(-1)], [0, 'Going on, hana.']);
});

/** Three agents, the owner's stop heard by each. */
async function stopped(t: Parameters<typeof game>[0], spec: Record<string, Say[]> = {}, text = 'stop') {
  const model = fake(spec), g = game(t, model), names = ['kit', 'juno', 'otto'], all = names.map((n) => g.start(n));
  g.lines.push(line(1000, text));
  const poll = async () => { const got = await Promise.all(all.map((a) => a.ears.poll())); for (const a of all) a.ears.handled(false); return got; };
  await poll();
  return { g, model, all, poll, held: () => all.map((a) => a.ears.stopped()) };
}
const ALL = [true, true, true], NONE = [false, false, false];

test('while a stop holds every plain way to say go on releases all three, whatever the model would say: no model call, no order, one answer', async (t) => {
  for (const back of ['go on building', 'you can start again', 'ok go', 'start again', 'keep going', 'back to work', 'can you all continue please?', 'stop waiting', "you're free to go"]) {
    const s = await stopped(t, { [back]: [{ kind: 'instruction' }] });
    assert.deepEqual(s.held(), ALL, back);
    s.g.lines.push(line(2000, back));
    for (const n of await s.poll()) assert.match(n!, /the stop is over/, back);
    assert.deepEqual([s.held(), s.model.calls, orders(s.all[0]!.board), s.g.said.length], [NONE, [], [], 2], back);
  }
});

test('"go on building the wall": all three are released, the wall is one agent\'s order as usual, one answer; also when it was said before the stop', async (t) => {
  for (const [text, kind, had] of [['go on building the wall', 'instruction', 1], ['the pump is fixed, go on', 'chatter', 0]] as const) {
    const s = await stopped(t, { [text]: [{ kind }] });
    s.g.lines.push(line(2000, text));
    const got = await s.poll();
    for (const n of got) assert.match(n!, /stop.* is over/, text);
    assert.deepEqual([s.held(), s.model.calls.length, orders(s.all[0]!.board).length, s.g.said.length], [NONE, 1, had, 2], text);
    assert.equal(got.filter((n) => /your next job/.test(n!)).length, had);
    assert.match(s.g.said[1]!, had ? /: Going on, hana\. On it: go on building the wall$/ : /: Going on, hana\.$/);
    s.g.lines.push(line(3000, 'stop'), line(4000, text));
    await s.poll();
    assert.deepEqual(s.held(), NONE, 'the same words again after another stop');
  }
});

test('a doubtful release: the answer of the model decides, for all three alike; no answer of it leaves the stop; "not yet" and orders that say no go on release nobody', async (t) => {
  for (const [say, want] of [[{ kind: 'instruction', conf: 0.5 }, NONE], [{ kind: 'chatter', to: 'nobody' }, ALL], [{ cut: true }, ALL]] as [Say, boolean[]][]) {
    const s = await stopped(t, { smelters: [say] });
    s.g.lines.push(line(2000, 'start the smelters again'));
    await s.poll();
    assert.deepEqual(s.held(), want, JSON.stringify(say));
  }
  for (const text of ["don't go on yet", 'go on when I say so', 'if the pump works, go on', 'continue in 5 minutes', 'fix the pump', 'go on?']) {
    const s = await stopped(t, { [text]: [{ kind: 'instruction' }] });
    s.g.lines.push(line(2000, text));
    await s.poll();
    assert.deepEqual(s.held(), ALL, text);
  }
});

test('an older save is loaded: a stop holds although a release with a later tick is on the board, and a release ends a stop with a later tick', async (t) => {
  const s = await stopped(t), back = (tick: number, ...lines: ConsoleLine[]) => { for (const a of s.all) a.book.rewindHeard(tick); s.g.lines.splice(0, 99, ...lines); };
  s.g.lines.push(line(50_000, 'go on'));
  await s.poll();
  back(3000, line(4000, 'stop'));
  for (const n of await s.poll()) assert.match(n!, /TOP PRIORITY: stop what you are doing/);
  assert.deepEqual(s.held(), ALL);
  await s.poll();
  assert.deepEqual(s.held(), ALL);
  back(1000, line(2000, 'go on'));
  await s.poll();
  assert.deepEqual(s.held(), NONE);
});

test('"kit, stop" stops kit whatever the model says, and "kit, go on" ends that at once; "go on" to all ends it too, whoever hears it first', async (t) => {
  for (const back of ['kit, go on', 'kit, you can start again', 'go on', 'kit, go on building the wall']) {
    const s = await stopped(t, { stop: [{ kind: 'chatter' }], wall: [{ kind: 'instruction', to: 'me' }] }, 'kit, stop'), [kit, juno] = s.all;
    assert.deepEqual([s.held(), s.model.calls.length], [[true, false, false], 0], back);
    s.g.lines.push(line(2000, back));
    if (back === 'go on') await juno!.ears.poll();
    assert.match((await kit!.ears.poll())!, /stop.* is over/, back);
    assert.deepEqual(s.held(), NONE, back);
  }
});

test('an agent that is away during the release takes it from the board when it is back, says nothing, and is told once', async (t) => {
  const s = await stopped(t), [kit, juno] = s.all;
  s.g.lines.push(line(2000, 'go on'));
  await kit!.ears.poll(); await juno!.ears.poll();
  const said = s.g.said.length;
  s.g.books.otto!.setHeardUntil(9000); // the line is no longer on its console
  const otto = s.g.start('otto');
  assert.equal(otto.ears.stopped(), true);
  assert.match((await otto.ears.poll())!, /go on.*the stop is over/);
  otto.ears.handled(false);
  assert.deepEqual([otto.ears.stopped(), await otto.ears.poll(), s.g.said.length], [false, undefined, said]);
});

test('a stop that stands for 10 minutes: one agent reminds the owner once, not before, also over a restart; a chat that fails is said by the next; none after a release', async (t) => {
  const s = await stopped(t), said = s.g.said.length;
  s.g.clock.t += 10 * 60_000 - 1;
  await s.poll();
  assert.equal(s.g.said.length, said);
  assert.equal(await s.all[1]!.ears.waiting(), false);
  s.g.clock.t += 1;
  assert.equal(await s.all[1]!.ears.waiting(), true); // it does not sleep through it
  s.g.mute('kit');
  await s.all[0]!.ears.poll();
  assert.equal(s.g.said.length, said);
  s.g.mute();
  await s.poll(); await s.poll(); await s.g.start('kit').ears.poll();
  assert.deepEqual(s.g.said.slice(said).map((x) => x.replace(/^\w+: /, '')), ['We all still wait since you said stop, hana. Say "go on" and everybody goes on.']);
  assert.deepEqual(s.held(), ALL);
  const r = await stopped(t);
  r.g.lines.push(line(2000, 'go on'));
  await r.poll();
  r.g.clock.t += 20 * 60_000;
  await r.poll();
  assert.equal(r.g.said.length, 2);
});

test('"kit, wait" and "hold on, kit": at 10 minutes, not before, kit alone says once that it waits, also over restarts; none after a release; a chat that fails is said later', async (t) => {
  const mine = 'kit: I still wait since you told me to, hana. Say "go on" and I go on.';
  for (const text of ['kit, wait', 'hold on, kit']) {
    const g = game(t, fake({})), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, text));
    await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    kit.ears.handled(false);
    assert.deepEqual([kit.ears.stopped(), juno.ears.stopped()], [true, false], text);
    const said = g.said.length;
    g.clock.t += 10 * 60_000 - 1;
    const again = g.start('kit'); // a restart in between does not start the time anew
    await again.ears.poll(); await juno.ears.poll();
    assert.deepEqual([g.said.length, await again.ears.waiting()], [said, false], text);
    g.clock.t += 1;
    assert.equal(await again.ears.waiting(), true, 'it does not sleep through it');
    g.mute('kit');
    await again.ears.poll();
    assert.deepEqual([g.said.length, await again.ears.waiting()], [said, false], 'not typed, and no busy loop');
    g.mute();
    await juno.ears.poll(); await again.ears.poll(); await again.ears.poll();
    assert.deepEqual(g.said.slice(said), [mine], text);
    g.clock.t += 20 * 60_000;
    const later = g.start('kit');
    await later.ears.poll();
    assert.deepEqual([g.said.length, later.ears.stopped(), await later.ears.waiting()], [said + 1, true, false], 'none again after a restart');
  }
  const r = game(t, fake({})), kit = r.start('kit');
  r.lines.push(line(100, 'kit, wait')); await kit.ears.poll();
  r.clock.t += 20 * 60_000;
  r.lines.push(line(2000, 'kit, go on')); await kit.ears.poll(); await kit.ears.poll();
  assert.deepEqual([kit.ears.stopped(), r.said.length, r.said.includes(mine)], [false, 2, false], 'released in the same poll');
  const both = await stopped(t, {}, 'kit, wait'), n = both.g.said.length; // and then all: one reminder, not two
  both.g.lines.push(line(2000, 'stop')); await both.poll();
  both.g.clock.t += 10 * 60_000;
  await both.poll(); await both.poll();
  assert.deepEqual(both.g.said.slice(n + 1).map((x) => x.replace(/^\w+: /, '')), ['We all still wait since you said stop, hana. Say "go on" and everybody goes on.']);
});

test('"move on", "unstop" and "everyone go back to your stuff" release a full stop; without one they are sorted as any line', async (t) => {
  for (const back of ['move on', 'unstop', 'everyone go back to your stuff']) {
    const s = await stopped(t, { [back]: [{ kind: 'chatter' }] });
    assert.deepEqual(s.held(), ALL, back);
    s.g.lines.push(line(2000, back));
    await s.poll();
    assert.deepEqual([s.held(), s.model.calls, s.g.said.length], [NONE, [], 2], back);
    s.g.lines.push(line(3000, back));
    await s.poll();
    assert.deepEqual([s.model.calls[0], s.g.said.length], ['chat-line', 2], back);
  }
  const s = await stopped(t);
  s.g.lines.push(line(2000, "don't move on yet"));
  await s.poll();
  assert.deepEqual(s.held(), ALL);
});

test('"wait, get out of there" reaches every agent; "wait, get me 50 belts" is one agent\'s work', async (t) => {
  for (const [text, each] of [['wait, get out of there', true], ['hold on, move away from the nest', true], ['wait, get back!', true], ['wait, get me 50 belts', false], ['wait, get back the belts', false]] as const) {
    const g = game(t, fake({ [text]: [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, text));
    const got = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    assert.deepEqual([got.filter((n) => /TOP PRIORITY/.test(n ?? '')).length, orders(kit.board).length, g.said.length], each ? [2, 0, 1] : [0, 1, 1], text);
  }
});

test('what only releases', () => {
  for (const x of ['go on', 'Continue!', 'resume work', 'carry on', 'ok, you can go on now', 'everyone, go on', 'go on, all of you', 'please continue with your work', 'I said "go on"']) assert.ok(releases(x), x);
  for (const x of ['continue the wall', "don't go on", 'go on?', 'do not continue', 'go on with the belts at the lake', 'stop', 'work', 'carry on without me, bring coal', 'kit, go on', '']) assert.ok(!releases(x), x);
});

test('"stop building at the lake" is for each agent in the owner\'s words, and no halt of all work; said again it reaches both again, in quotes too', async (t) => {
  const g = game(t, fake({ 'at the lake': [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
  for (const [i, text] of ['stop building at the lake', 'stop building at the lake', 'I said "stop building at the lake"'].entries()) {
    g.lines.push(line(100 + i * 1000, text));
    for (const n of await Promise.all([kit.ears.poll(), juno.ears.poll()])) {
      assert.match(n!, /stop building at the lake.*TOP PRIORITY.*no more than they name.*go on with your other work/);
      assert.doesNotMatch(n!, /stop what you are doing/);
    }
    assert.equal(g.said.length, i + 1);
  }
  assert.deepEqual(kit.board.read(), []);
});

test('what counts as a stop: how the line starts; a bare one is a full stop', () => {
  for (const x of ['stop', 'Wait!', 'please halt', 'freeze', 'pause the smelters', 'hold on, not there', '[gps=1,2] stop building here', 'everyone, stop', 'STOP now!', 'everyone, stop building at the lake', 'please everyone, please stop digging', 'all of you wait at the lake']) assert.ok(isStop(x), x);
  for (const x of ['the belt will stop', 'stopped belts everywhere', 'waiting for iron', 'bring the pump to a halt', 'non-stop trains please', 'everyone, the belt will stop', 'all belts stop here']) assert.ok(!isStop(x), x);
  for (const x of ['stop', 'stop!!', 'everyone, stop', 'everyone, please stop', 'please stop now', 'hold on']) assert.ok(fullStop(x), x);
  for (const x of ['stop building at the lake', 'wait for me at the lake', 'pause the smelters']) assert.ok(!fullStop(x), x);
});

test('"wait, the pump is broken, fix it" is work for one agent; any other wait or stop is for each', async (t) => {
  for (const text of ['wait, the pump is broken, fix it', 'hold on, bring me 50 belts']) {
    assert.ok(!isStop(text), text);
    const g = game(t, fake({ [text]: [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, text));
    const got = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    assert.deepEqual([orders(kit.board).length, g.said.length, got.filter((n) => /your next job/.test(n ?? '')).length, got.filter(Boolean).length], [1, 1, 1, 1], text);
    assert.match(g.said[0]!, /: On it, hana: /, text);
  }
  for (const text of ['wait', 'hold on, not there', 'hold on, let me check it', "wait, don't build there", 'stop, fix the pump', 'everyone, wait, fix the pump first', 'wait, fix it, both of you']) {
    const g = game(t, fake({ [text]: [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, text));
    for (const n of await Promise.all([kit.ears.poll(), juno.ears.poll()])) assert.match(n!, /TOP PRIORITY/, text);
    assert.deepEqual([orders(kit.board).length, g.said.length], [0, 1], text);
  }
});

test('a stop that is a rule reaches every agent as a rule, with no order for one', async (t) => {
  const g = game(t, fake({ burner: [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
  g.lines.push(line(100, 'stop using burner inserters from now on'));
  for (const n of await Promise.all([kit.ears.poll(), juno.ears.poll()])) assert.match(n!, /is a rule for the whole team/);
  assert.deepEqual([kit.board.read().length, g.said.length], [0, 1]);
});

test('a name used in passing, or inside another word, goes through the shared record: one sort, one order, one answer; a line put to an agent has no record', async (t) => {
  for (const text of ['the wall kit built is broken, someone fix it', 'clean up the kitchen']) {
    const model = fake({ [text]: [{ kind: 'instruction' }] }), g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, text));
    await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    assert.deepEqual([model.calls, orders(kit.board).length, g.said.length], [['chat-line'], 1, 1], text);
  }
  for (const text of ['kit, fix the wall', 'fix the wall, kit', 'hey kit fix the wall']) {
    const model = fake({ wall: [{ kind: 'instruction', to: 'me' }] }), g = game(t, model), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, text));
    const [k, j] = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    assert.match(k!, /TOP PRIORITY/, text);
    assert.equal(j, undefined, text);
    assert.deepEqual([model.calls, orders(kit.board).length, g.said.length], [['chat-line', 'interpret-rule'], 0, 1], text);
  }
});

test('MAX_RULES rules stand; one more and the oldest leaves the board and every rulebook, said once, also for an agent that was away and after a restart', async (t) => {
  const g = game(t, fake({ 'rule number': [{ kind: 'pattern' }] })), kit = g.start('kit'), juno = g.start('juno'), otto = g.start('otto');
  const rule = (n: number) => `rule number ${n}.`, onBoard = (b: Board) => b.wordsNow().filter((w) => w.sorted?.rule).length;
  for (let n = 1; n <= MAX_RULES; n++) g.lines.push(line(n * 100, rule(n)));
  for (const a of [kit, juno, otto]) await a.ears.poll();
  assert.equal(onBoard(kit.board), MAX_RULES);
  for (const n of ['kit', 'juno', 'otto']) assert.equal(g.books[n]!.active().length, MAX_RULES, n);
  assert.equal(g.said.length, MAX_RULES);
  // new processes, and otto away: the limit is on the board, so it holds over a restart
  const kit2 = g.start('kit'), juno2 = g.start('juno');
  g.books.kit!.add({ words: 'kit, keep coal', speaker: 'hana', tick: 5, kind: 'pattern', rule: 'keep coal', scope: { kind: 'permanent', value: '' } });
  g.lines.push(line(9000, rule(31)));
  await Promise.all([kit2.ears.poll(), juno2.ears.poll()]);
  for (const a of [kit2, juno2]) await a.ears.poll();
  assert.equal(onBoard(kit.board), MAX_RULES);
  assert.deepEqual(g.said.slice(MAX_RULES).filter((x) => /no longer holds/.test(x)).map((x) => x.replace(/^\w+: /, '')), ['The list of rules is full, hana. The oldest one no longer holds: rule number 1.']);
  assert.equal(g.said.length, MAX_RULES + 2);
  const back = [g.start('kit'), g.start('juno'), g.start('otto')];
  for (const a of back) { await a.ears.poll(); await a.ears.poll(); }
  for (const [i, n] of ['kit', 'juno', 'otto'].entries()) {
    const has = back[i]!.book.section();
    assert.ok(!has.includes(rule(1)) && has.includes(rule(2)) && has.includes(rule(31)), n);
    assert.equal(back[i]!.book.active().length, MAX_RULES + (n === 'kit' ? 1 : 0), n); // a rule for one agent is not counted and stays
  }
  assert.equal(g.said.length, MAX_RULES + 2);
});

test('MAX_RULE_CHARS characters of rules stand; one more character and the oldest leaves; a line that could not be typed is said by the next', async (t) => {
  const g = game(t, fake({ always: [{ kind: 'pattern', task: 'no', rule: 'yes' }], x: [{ kind: 'pattern' }] })), kit = g.start('kit'), juno = g.start('juno');
  const text = (n: number, len: number) => `always ${n} `.padEnd(len, 'x');
  for (let n = 0; n < 12; n++) g.lines.push(line(100 + n * 100, text(n, n === 11 ? MAX_RULE_CHARS - 11 * 1000 - 20 : 1000)));
  await kit.ears.poll();
  g.lines.push(line(5000, text(12, 20)));
  await kit.ears.poll();
  assert.equal(kit.book.active().length, 13); // exactly MAX_RULE_CHARS
  assert.equal(kit.book.active().reduce((s, r) => s + r.words.length, 0), MAX_RULE_CHARS);
  g.mute('kit');
  g.lines.push(line(6000, 'x'));
  await kit.ears.poll();
  assert.equal(kit.book.active().length, 13);
  assert.ok(!kit.book.section().includes(text(0, 1000)));
  g.mute();
  const before = g.said.length;
  await juno.ears.poll();
  assert.equal(g.said.slice(before).filter((x) => /^juno: The list of rules is full/.test(x)).length, 1);
});

test('a teammate waiting in a long routine is woken when the answer of another is due, at ANSWER_DUE_MS and not before; a chat that fails wakes it no more than once in that time', async (t) => {
  const g = game(t, fake({ 'clean it': [{ kind: 'instruction' }], 'where is': [{ kind: 'question' }] })), kit = g.start('kit'), juno = g.start('juno');
  await g.stand(kit.board, 'kit', 20, 158); await g.stand(juno.board, 'juno', 300, 158);
  g.mute('kit');
  g.lines.push(line(100, CLEAN));
  await kit.ears.poll(); await juno.ears.poll();
  g.clock.t += ANSWER_DUE_MS - 1;
  assert.equal(await juno.ears.waiting(), false);
  g.clock.t += 1;
  assert.equal(await juno.ears.waiting(), true);
  g.mute('juno');
  await juno.ears.poll(); // cannot type it either
  assert.equal(await juno.ears.waiting(), false);
  g.clock.t += ANSWER_DUE_MS;
  assert.equal(await juno.ears.waiting(), true);
  g.mute();
  await juno.ears.poll();
  assert.deepEqual(g.said, [`juno: kit does it, hana: ${CLEAN}`]);
  g.clock.t += ANSWER_DUE_MS;
  assert.equal(await juno.ears.waiting(), false); // answered: nothing is due
  // a question too
  g.lines.push(line(900, 'where is the coal chest?'));
  kit.ears.handled(true); // its order was read
  const asked = [await kit.ears.poll(), await juno.ears.poll()].map((n) => /you alone answer it/.test(n ?? '')), other = asked[0] ? juno : kit;
  assert.equal(asked.filter(Boolean).length, 1);
  g.clock.t += ANSWER_DUE_MS;
  assert.equal(await other.ears.waiting(), true);
  assert.match((await other.ears.poll())!, /you alone answer it/);
});

test('chatter does not drop a waiting ping, to nobody or to an agent by name; words about it do', async (t) => {
  for (const [text, looks] of [['thanks', 1], ['juno, thanks', 1], ['kit, thank you!', 1], ['kit, that one is for you', 0], ['juno, that one is for you', 0]] as [string, number][]) {
    const say: Say[] = [{ kind: 'instruction', to: 'me' }], g = game(t, fake({ 'for you': say })), kit = g.start('kit'), juno = g.start('juno');
    g.lines.push(line(100, '[gps=5,6]'));
    await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    g.clock.t += 5_000;
    g.lines.push(line(400, text));
    await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    g.clock.t += PING_WAIT_MS - 5_000;
    const got = await Promise.all([kit.ears.poll(), juno.ears.poll()]);
    assert.equal(got.filter((n) => /ping on the map without words/.test(n ?? '')).length, looks, text);
  }
});

test('the taker of an open order is silent for ABSENT_MS: the best placed agent present gets it, once; the old order is closed', async (t) => {
  const g = game(t, fake({ 'clean it': [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno'), otto = g.start('otto'), t0 = g.clock.t;
  await g.stand(kit.board, 'kit', 20, 158); await g.stand(juno.board, 'juno', 900, 158); await g.stand(otto.board, 'otto', 60, 158);
  g.lines.push(line(100, CLEAN));
  for (const a of [kit, juno, otto]) await a.ears.poll();
  assert.deepEqual(orders(kit.board), [`NOW kit: ${CLEAN}`]);
  g.clock.t = t0 + ABSENT_MS - 1;
  await g.stand(juno.board, 'juno', 900, 158); await g.stand(otto.board, 'otto', 60, 158);
  await Promise.all([juno.ears.poll(), otto.ears.poll()]);
  assert.deepEqual(orders(kit.board), [`NOW kit: ${CLEAN}`]); // one ms before: still its own
  g.clock.t += 1;
  await Promise.all([juno.ears.poll(), otto.ears.poll()]);
  assert.deepEqual(orders(kit.board), [`NOW otto: ${CLEAN}`]);
  const [old, now] = kit.board.read();
  assert.equal(kit.board.read().length, 2);
  assert.ok(old!.closedAt !== undefined && now!.closedAt === undefined);
  assert.deepEqual([(await kit.board.orders('kit')).length, (await kit.board.orders('otto')).length], [0, 1]);
  // once: not a third order when the second taker is silent too, also after a restart
  g.clock.t += ABSENT_MS;
  await g.stand(juno.board, 'juno', 900, 158);
  await juno.ears.poll(); await g.start('juno').ears.poll();
  assert.deepEqual(orders(kit.board), [`NOW otto: ${CLEAN}`]);
  // the new taker says the end
  await otto.board.report(now!.id, 'otto', 'done', 'only iron plates now');
  for (const a of [kit, otto, juno]) await a.ears.poll();
  assert.deepEqual(g.said.slice(1), ['otto: Done, hana: only iron plates now']);
});

test('a taker that is seen, however long its order takes, keeps it', async (t) => {
  const g = game(t, fake({ 'clean it': [{ kind: 'instruction' }] })), kit = g.start('kit'), juno = g.start('juno');
  await g.stand(kit.board, 'kit', 20, 158); await g.stand(juno.board, 'juno', 900, 158);
  g.lines.push(line(100, CLEAN));
  await kit.ears.poll(); await juno.ears.poll();
  for (let i = 0; i < 4; i++) { g.clock.t += ABSENT_MS - 1; await juno.ears.poll(); await g.stand(kit.board, 'kit', 21 + i, 158); }
  assert.deepEqual(orders(kit.board), [`NOW kit: ${CLEAN}`]);
});

test('through swarm agent run: two runs of a team share one record; the stronger model comes from the run, one order, one answer, the rule in both prompts, also in the next run', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const said: string[] = [], lines = [line(100, CLEAN), line(200, SUBS)];
  const weak = fake({ 'clean it': [{ cut: true }], substations: [{ kind: 'design', conf: 0.65 }] }), strong = fake({ 'clean it': [{ kind: 'instruction', conf: 0.5 }] });
  const board = (): Board => new Board(path.join(dir, 'board'));
  const run = async (agent: string, id: string, model: ScriptedModel) => {
    const at = path.join(dir, 'agents', agent), base = fakeHands({ chat: async (x: string) => { said.push(`${agent}: ${x}`); return { ok: true }; } });
    await executeRun({ agent, goal: 'g', model: 'claude-haiku-5-5', capUsdPerHour: 1, maxSteps: 4, owners: ['hana'], team: true }, {
      model, run: id, agentDir: at, reflexProvider: weak, strongReflexes: strong, board: board(), agentNames: ['juno', 'kit'],
      tracesDir: path.join(dir, 'traces'), spendFile: path.join(at, 'spend.json'), lockFile: path.join(at, 'run.lock'),
      connect: async () => ({ hands: base.hands, close: () => {}, heard: async (s: number) => lines.filter((l) => l.tick > s) }),
    });
    return model;
  };
  const model = () => new ScriptedModel([calls([['look_at', {}]]), say('done')]);
  const both = await Promise.all([run('kit', 'r1', model()), run('juno', 'r2', model())]);
  assert.deepEqual([weak.calls.length, strong.calls.length], [2, 1]);
  const now = board().read().filter((p) => p.text.includes(CLEAN));
  assert.equal(now.length, 1);
  const taker = /^NOW (\w+): /.exec(now[0]!.text)![1]!;
  assert.deepEqual([said.filter((x) => x.includes('On it, hana')), said.filter((x) => x.includes('Noted, hana'))].map((x) => x.length), [1, 1]);
  assert.equal(said.length, 2);
  assert.ok(said.includes(`${taker}: On it, hana: ${CLEAN}`));
  const prompts = both.map((m) => JSON.stringify(m.requests));
  assert.equal(prompts.filter((p) => p.includes('your next job')).length, 1); // the other is not sent to the same work
  for (const p of prompts) assert.match(p, /is a rule for the whole team/);
  // the order is done; the next run of each agent says so once, hears nothing twice and has the rule at the head of its first message
  await board().report(now[0]!.id, taker, 'done', 'only iron plates on the belt');
  const next = [await run('kit', 'r3', model()), await run('juno', 'r4', model())];
  for (const m of next) assert.ok((m.requests[0]!.messages[0]!.content as string).includes(SUBS));
  assert.deepEqual(said.slice(2), [`${taker}: Done, hana: only iron plates on the belt`]);
  assert.deepEqual([weak.calls.length, strong.calls.length, board().read().filter((p) => p.text.includes(CLEAN)).length], [2, 1, 1]);
});

test('billing: a reflex has room for the thinking Haiku does anyway, and the stronger model is there for the owner\'s lines', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-bill-')), out = path.join(dir, 'env');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const login = { env: { PATH: process.env.PATH! }, command: ['/bin/sh', '-c', `echo "$CLAUDE_CODE_MAX_OUTPUT_TOKENS" > "${out}"`], prepare: async () => {} };
  await assert.rejects(async () => cliReflexes({ login }).complete({ system: 's', user: 'u', schema: {} }, AbortSignal.timeout(5000)));
  assert.ok(Number(fs.readFileSync(out, 'utf8')) >= 2000);
  const c = claudeFor({ agent: 'kit', billing: 'subscription', maxShare: 1, model: 'claude-haiku-5-5', runtime: dir, login, limit: { hold: () => undefined, note: () => {}, paceMs: () => 0, answered: () => {} } as never });
  assert.notEqual(c.strongReflexes!.id, c.reflexes.id);
  c.close();
});
