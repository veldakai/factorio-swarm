// An open order goes on: at once while its tasks get something done, after a growing wait when they do not, and never at the cost of an urgent need.
import '../../../rig/test/unit/skip-waits.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import type { Place } from '../../../rig/src/place.ts';
import { Board, HUMAN_PREFIX, REQUEST_TTL_MS } from '../../src/board.ts';
import { withBoard } from '../../src/board-tools.ts';
import { runCharter, type DriverOptions } from '../../src/driver.ts';
import type { Charter } from '../../src/goals.ts';
import { calls } from '../../src/model.ts';
import { Ownership } from '../../src/ownership.ts';
import { farFrom, gotSomethingDone, linesFree, linesLeft, missingIn, namesGoal, ofShip, OrderPace, orderLines, placesOf, refuseBlocked, RequestPace, sameThing } from '../../src/order-pace.ts';
import { executeRun } from '../../src/run.ts';
import { madeAChange, Team } from '../../src/team.ts';
import { loadCharter } from '../../src/goals.ts';
import { rememberByHand } from '../../src/by-hand-tool.ts';
import { LOOK_TOOLS, WORK_TOOLS } from '../../src/tool-work.ts';
import { defaultTools } from '../../src/tools.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';
import { Whereabouts } from '../../src/whereabouts.ts';
import { fakeHands } from './helpers.ts';

const VULCANUS: Place = { surface: 'vulcanus' }, HOME: Place = { surface: 'nauvis' };
const charter: Charter = { name: 'tiny', version: 1, text: 'Collect.', profile: {}, goals: [{ id: 'wood', title: 'Carry wood', kind: 'task', check: { kind: 'state', is: 'inventory_at_least', item: 'wood', count: 99 } }] };
/** The messages of a task that put something into a machine. */
const CHANGED = [{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'insert_into', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"ok":true}' }] }];
/** What a task does: how long it takes, whether it changed the world, its model calls, and its finish_task. */
type Act = { s: number; did?: boolean; /** Its messages, when they are not those of an insert_into. */ messages?: unknown[]; steps?: number; /** Without one: a change is goes_on, else blocked; null: it ends without finish_task. */ claim?: ['done' | 'blocked' | 'goes_on', string, string?] | null; /** What it does at its end; the messages of that. */ end?: () => Promise<unknown[]>; /** Why it was stopped, when it did not end by itself. */ stopped?: string };
type World = { ms: number; min: number; memory: Memory; orders: string[]; notes: string[]; at: Whereabouts };
/** A stay run on a clock of its own: every task takes the time its act says, every wait its own; orders reported done go. */
async function play(t: { mock: { method: any } }, o: { orders: string[]; place?: Place; minutes: number; act: (order: string | undefined, w: World, prompt: string) => Act; each?: (w: World) => void; /** Called every 30 s, also while a task runs. */ meanwhile?: (w: World) => Promise<void>; over?: (w: World) => Partial<DriverOptions> }) {
  const T0 = 1_000_000_000, at = new Whereabouts({ agent: 'mira' }), ac = new AbortController();
  at.now(o.place ?? HOME);
  const w: World = { ms: T0, get min() { return (this.ms - T0) / 60_000; }, memory: new Memory(), orders: o.orders.map((x, i) => `p${i + 1}: NOW mira: ${x}`), notes: [], at };
  t.mock.method(Date, 'now', () => w.ms);
  const pass = async (ms: number) => { if (o.meanwhile) { for (const end = w.ms + ms; w.ms < end; await o.meanwhile(w)) w.ms = Math.min(end, w.ms + 30_000); } else w.ms += ms; o.each?.(w); if (w.min >= o.minutes) ac.abort(new Error('over')); };
  const tasks: { from: number; to: number; order?: string; prompt: string; steps: number }[] = [], spans: SpanRecord[] = [];
  await runCharter({
    agent: 'mira', charter, memory: w.memory, events: [], tracer: createTracer({ sink: (s) => { spans.push(s); } }), clock: { tick: async () => Math.floor(w.ms * 0.06) }, signal: ac.signal,
    stay: {}, sleep: pass, away: () => at.away(), orders: async () => [...w.orders], orderNotes: () => w.notes,
    orderEnded: async (id: string, c: { status: string; reason: string }) => { if (c.status === 'done') w.orders = w.orders.filter((x) => !x.startsWith(id + ':')); else w.notes.push(c.reason); },
    runOne: async (prompt: string) => {
      const order = /Your task now is this order[^\n]*?"(p\d+):/.exec(prompt)?.[1], a = o.act(order, w, prompt), from = w.min;
      if (tasks.length > 500) ac.abort(new Error('too many'));
      await pass(a.s * 1000);
      const last = await a.end?.() ?? [];
      tasks.push({ from, to: w.min, ...(order ? { order } : {}), prompt, steps: a.steps ?? 1 });
      const [status, reason, waits_for] = a.claim ?? (a.did ? ['goes_on', 'a part stands'] : ['blocked', 'no steel']);
      return { kind: 'done', steps: a.steps ?? 1, costUsd: 0, text: '', ...(a.claim === null ? {} : { claim: { status, reason, ...(waits_for ? { waits_for } : {}) } }), messages: [...a.messages ?? [], ...a.did ? CHANGED : [], ...last], ...(a.stopped ? { kind: 'stopped', reason: a.stopped, detail: 'x' } : {}) } as any;
    },
    ...o.over?.(w),
  } as DriverOptions);
  const of = (id: string) => tasks.filter((x) => x.order === id);
  return { tasks, of, spans, calls: tasks.reduce((n, x) => n + x.steps, 0), world: w };
}
/** An hour with one order nobody can do: each of its tasks looks round for so many seconds in 6 model calls; any other task takes a minute and 4. */
const never = (t: { mock: { method: any } }, place: Place | undefined, s: number, orders = ['1. send steel to the moon\n2. then paint it']) => play(t, { orders, ...(place ? { place } : {}), minutes: 60, act: (order) => (order ? { s, steps: 6 } : { s: 60, steps: 4 }) });

/** Order tasks and waits away from home: the time each order task began after the one before had ended, in minutes. */
const gaps = (ts: { from: number; to: number }[]) => ts.slice(1).map((x, i) => x.from - ts[i]!.to);
const FOUR = 'Splendid work; until then:\n1. Piercing rounds: goal 1200\n2. Make 1000 concrete for a silo\n3. Then craft rocket-silo, place it with power\n4. Look for tungsten ore between the rocks';

test('mira alone on Vulcanus: four lines, the task ends after 85 s with line 1 partly done; the order goes on at once and hears what was done', async (t) => {
  let n = 0;
  const r = await play(t, { orders: [FOUR], place: VULCANUS, minutes: 30, act: (order) => (!order ? { s: 5 } : ++n < 5 ? { s: 85, did: true, claim: ['blocked', `report ${n}`] } : { s: 85, did: true, claim: ['done', 'all four stand'] }) });
  const own = r.of('p1');
  assert.equal(own.length, 5);
  assert.deepEqual(gaps(own), [0, 0, 0, 0], 'no wait and no other task between them');
  assert.doesNotMatch(own[0]!.prompt, /worked on before/);
  assert.match(own[1]!.prompt, /reported then \(data, the newest last\): "report 1"\. Do not repeat what is done, begin with the lines not begun; a machine that needs time is no reason to stop: work another line meanwhile\./);
  assert.match(own[4]!.prompt, /: "report 2"; "report 3"; "report 4"\. Do not/, 'the last three');
});

test('aboard: an order whose task got something done goes on at once, one that got nothing done waits for an arrival', async (t) => {
  const ship: Place = { surface: 'platform-1', platform: 'Lab', over: 'nauvis' };
  const go = async (did: boolean) => (await play(t, { orders: ['build the platform'], place: ship, minutes: 20, act: () => ({ s: 50, did }) })).of('p1');
  const works = await go(true);
  assert.ok(works.length > 20, `no cap on its tasks: ${works.length}`);
  assert.ok(gaps(works).every((x) => x === 0));
  assert.equal((await go(false)).length, 1);
});

test('an order that is done is followed at once by the older one that is still open', async (t) => {
  const r = await play(t, { orders: ['mine tungsten'], place: VULCANUS, minutes: 20, each: (w) => { if (w.min > 2 && w.notes.length === 1) { w.notes.push('x'); w.orders.push('p2: NOW mira: unload the ship'); } },
    act: (order) => (order === 'p2' ? { s: 120, did: true, claim: ['done', 'unloaded'] } : { s: 150, did: true }) });
  const at = r.tasks.findIndex((x) => x.order === 'p2');
  assert.equal(r.tasks[at + 1]!.order, 'p1');
  assert.equal(r.tasks[at + 1]!.from, r.tasks[at]!.to);
});

test('at home the order goes on before the goals; a rebuild job between two of its tasks still gets its turn', async (t) => {
  let jobs = 0;
  const r = await play(t, { orders: [FOUR], minutes: 20, act: () => ({ s: 120, did: true }), over: (w) => ({ mend: async () => (w.min > 5 && !jobs++ ? 'Build the turret again.' : undefined) }) });
  const what = r.tasks.map((x) => x.order ?? (/Build the turret/.test(x.prompt) ? 'mend' : 'other'));
  assert.deepEqual(what.slice(0, 6), ['p1', 'p1', 'p1', 'mend', 'p1', 'p1']);
  assert.ok(!what.includes('other'), what.join());
});

test('at home a low turret gets its turn between two tasks of a long order, and no unit is taken', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
  try {
    const board = new Board(dir);
    const r = await play(t, { orders: [FOUR], minutes: 12, act: () => ({ s: 120, did: true }), over: (w) => ({ team: new Team({ board, agent: 'mira', charter, memory: w.memory }) }),
      each: (w) => { if (w.min > 3 && w.min < 7) w.memory.remember('at', 'g', { name: 'gun-turret', position: { x: 5, y: 5 }, ammo: [] }, { tick: Math.floor(w.ms * 0.06), wall: 0 }); } });
    const what = r.tasks.map((x) => x.order ?? (/Turrets come first/.test(x.prompt) ? 'turrets' : 'other'));
    assert.deepEqual(what.slice(0, 4), ['p1', 'p1', 'turrets', 'p1'], what.join());
    assert.ok(!what.includes('other'), what.join());
    assert.ok((await board.allTasks('mira')).every((x) => x.state !== 'claimed'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

type Ask = { min: number; text: string; /** The surface it is made on. */ on?: string; /** Nobody can meet it. */ never?: boolean; /** Not made again when it lapses. */ once?: boolean };
/** Mira on a long order that goes forward, its tasks s seconds long; juno makes each request at its minute, and again when it lapses, until a task that is told of it meets it. */
async function asked(t: { mock: { method: any } }, o: { s: number; serveS?: number; asks: Ask[]; meets?: () => boolean; minutes?: number; place?: Place; act?: (w: World, prompt: string, order?: string) => Partial<Act>; over?: (w: World) => Partial<DriverOptions> }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-ask-'));
  try {
    const here = o.place?.surface ?? 'nauvis', on = (surface: string) => { const b = new Board(dir, { now: () => Date.now() }); b.surface = surface; return b; }, board = on(here);
    const asks = o.asks.map((a) => ({ ...a, board: on(a.on ?? here), ids: [] as string[], at: -Infinity, met: undefined as number | undefined }));
    const juno = new Team({ board: on('nauvis'), agent: 'juno', charter, memory: new Memory() });
    let signOfLife = -Infinity;
    const r = await play(t, { orders: [FOUR], minutes: o.minutes ?? 120, ...(o.place ? { place: o.place } : {}),
      act: (order, w, prompt) => ({ s: order ? o.s : o.serveS ?? 60, did: true, ...o.act?.(w, prompt, order), end: async () => {
        const out: unknown[] = [];
        for (const a of asks) if (!order && !a.never && o.meets?.() !== false && a.met === undefined && a.ids.some((id) => prompt.includes(`${id} from juno`))) {
          a.met = w.min;
          for (const id of a.ids) if ((await a.board.meetRequest(id, 'mira')).ok) out.push({ role: 'assistant', content: [{ type: 'tool_use', id, name: 'board_request_met', input: { id } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '{"ok":true}' }] });
        }
        return out;
      } }),
      over: (w) => ({ team: new Team({ board, agent: 'mira', charter, memory: w.memory }), ...o.over?.(w) }),
      meanwhile: async (w) => {
        if (w.min - signOfLife >= 1) { signOfLife = w.min; await juno.assign(new Map()); } // the one unit is juno's
        for (const a of asks) if (w.min >= a.min && a.met === undefined && w.ms - a.at >= REQUEST_TTL_MS && !(a.once && a.ids.length)) { a.at = w.ms; const x = await a.board.request('juno', a.text); assert.ok(x.ok, JSON.stringify(x)); a.ids.push(x.request.id); }
      } });
    const what = r.tasks.map((x) => (x.order ? 'p1' : /A teammate asks for something/.test(x.prompt) ? 'ask' : 'other'));
    return { ...r, what, waited: asks.map((a) => (a.met === undefined ? undefined : a.met - a.min)), claimed: (await board.allTasks('mira')).filter((x) => x.state === 'claimed' && x.agent === 'mira').length };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** The share of the order among the tasks from the first request turn on. */
const share = (what: string[]) => { const w = what.slice(what.indexOf('ask')); return w.filter((x) => x === 'p1').length / w.length; };
const PLATES = 'need 50 iron plates at the lab';

/** Without the request turns (356039ec), measured with this file. */
const WITHOUT = { 90: '16.0', 360: 'never' };
for (const s of [90, 360] as const) test(`a teammate asks at minute 3 while the tasks of a long order take ${s} s: served after the task that runs`, async (t) => {
  const r = await asked(t, { s, asks: [{ min: 3, text: PLATES }] });
  t.diagnostic(`${s} s: before ${WITHOUT[s]}, now ${r.waited[0]?.toFixed(1) ?? 'never'} min`);
  assert.ok(r.waited[0]! <= s / 60 + 1 + 0.001, `served after ${r.waited[0]} minutes`);
  assert.equal(r.what.filter((x) => x === 'ask').length, 1, 'once met it is over');
  assert.equal(r.claimed, 0, 'no unit is taken');
});

test('a request nobody can meet, made again whenever it lapses: the order still gets four of five tasks, and another request is served after the task that runs', async (t) => {
  for (const serveS of [60, 660]) { // the longer one outlasts the request, which is then gone from the list but not met
    const r = await asked(t, { s: 360, serveS, minutes: 240, asks: [{ min: 3, text: 'need 20 rocket parts now', never: true }, { min: 100, text: PLATES }] });
    const w = r.what.filter((x) => x !== 'other'), turns = w.filter((x) => x === 'ask').length;
    t.diagnostic(`turns of ${serveS} s: ${w.length - turns} order tasks, ${turns} for requests; the plates after ${r.waited[1]?.toFixed(1)} min`);
    assert.ok(turns >= 4, 'it is tried again');
    const tries = r.tasks.flatMap((x, i) => (!x.order && /rocket parts/.test(x.prompt) ? [r.tasks.slice(0, i).filter((y) => y.order).length] : []));
    assert.ok(tries.slice(1).every((n, i) => n - tries[i]! >= 4), `tried after ${tries} order tasks`);
    assert.ok(!r.what.includes('other'), r.what.join());
    assert.ok(r.waited[1]! <= 6 + 2 * serveS / 60, `${r.waited[1]} minutes`);
  }
});

test('a new request nobody can meet every ten minutes: the order still gets three of four tasks', async (t) => {
  const r = await asked(t, { s: 360, minutes: 240, asks: Array.from({ length: 23 }, (_, i) => ({ min: 3 + 10 * i, text: `need ${i + 1} rocket parts`, never: true, once: true })) });
  t.diagnostic(`the order's share: ${share(r.what).toFixed(2)}`);
  assert.ok(share(r.what) >= 0.75, r.what.join(' '));
});

test('on another planet and aboard only what is asked there gets a turn', async (t) => {
  for (const place of [VULCANUS, { surface: 'platform-1', platform: 'Lab', over: 'nauvis' }] as Place[]) {
    const r = await asked(t, { s: 360, minutes: 60, place, asks: [{ min: 3, text: PLATES, on: 'nauvis' }, { min: 20, text: 'need a pump here' }] });
    assert.deepEqual([r.waited[0], r.waited[1]! <= 7], [undefined, true], `${place.surface}: ${r.waited}`);
    assert.ok(r.tasks.every((x) => !x.prompt.includes('50 iron plates')));
  }
});

test('a request turn cut off by a new order or a model outage comes again after the next order task', async (t) => {
  for (const stopped of ['order', 'model_error']) {
    let n = 0;
    const r = await asked(t, { s: 360, minutes: 40, asks: [{ min: 3, text: PLATES }], act: (_w, prompt, order) => (!order && /iron plates/.test(prompt) && !n++ ? { stopped } : {}), meets: () => n > 1 });
    assert.deepEqual(r.what.slice(0, 5), ['p1', 'ask', 'p1', 'ask', 'p1'], r.what.join());
  }
});

test('how often requests get a turn, in order tasks', () => {
  const p = new RequestPace(), a = { from: 'juno', text: 'a' }, b = { from: 'juno', text: 'b' }, c = { from: 'rex', text: 'a' };
  assert.deepEqual(p.due([a, b], 1), [a, b]);
  p.began([a], 1); // a death in the turn, or no success: nothing more is said
  assert.deepEqual(p.due([a, b, c], 1), [b, c], 'the same words of somebody else are another request');
  assert.deepEqual([p.due([a], 4), p.due([{ ...a }], 5)], [[], [a]], 'made again in the same words: after four order tasks');
  p.began([b], 2);
  assert.deepEqual([p.due([c], 8), p.due([c], 9)], [[], [c]], 'two failed within eight: nobody, until the first is eight ago');
  p.began([a, c], 9);
  p.clear([c]);
  assert.deepEqual(p.due([a, c], 9), [c], 'one of two met: the turn was no failure, the other waits');
});

test('tasks that get nothing done: the next after 1, 2, 5 and 5 minutes, then the order rests 10', async (t) => {
  const r = await play(t, { orders: ['send steel to the moon'], place: VULCANUS, minutes: 60, act: () => ({ s: 5, claim: null }) });
  const g = gaps(r.of('p1')).slice(0, 5);
  for (const [i, min] of [1, 2, 5, 5, 10].entries()) assert.ok(g[i]! >= min - 0.001 && g[i]! < min + 0.4, `wait ${i + 1}: ${g[i]} minutes`);
  assert.ok(r.spans.some((s) => /order p1 goes on in 2 min, sooner when there is news for it/.test(String(s.attributes['swarm.team_wait_reason']))));
});

test('what the block named ends its rest: a new item in the bag, a product in a machine, a message that names the order; other things do not', async (t) => {
  const waited = async (news: (w: World, board: Board) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
    try {
      const board = new Board(dir);
      let told = false;
      const look = (w: World, kind: string, key: string, v: unknown) => w.memory.remember(kind, key, v, { tick: Math.floor(w.ms * 0.06), wall: 0 });
      const r = await play(t, { orders: ['bring lubricant to the foundry'], place: VULCANUS, minutes: 13, over: () => ({ team: new Team({ board, agent: 'mira', charter }) }),
        each: (w) => { if (!w.memory.keys('at').length) { look(w, 'at', 'foundry@1,1', { name: 'foundry', contents: [{ name: 'iron-ore', count: 5 }] }); look(w, 'inventory', 'me', [{ name: 'wood', count: 1 }]); } if (w.min > 3.5 && !told) { told = true; news(w, board); } }, act: () => ({ s: 5, claim: ['blocked', 'The foundry at 1, 1 holds iron-ore. It waits for lubricant, there is no iron-plate and there are no circuits.'] }) });
      return gaps(r.of('p1'))[2]!; // the third rest is 5 minutes long, and the news comes in it
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const put = (kind: string, key: string, v: unknown) => (w: World) => { w.memory.remember(kind, key, v, { tick: Math.floor(w.ms * 0.06), wall: 0 }); };
  const say = (text: string) => (_w: World, b: Board) => { void b.message('juno', 'all', text, null); };
  assert.ok(await waited(() => {}) >= 5, 'nothing new: the whole rest');
  assert.ok(await waited(put('inventory', 'me', [{ name: 'wood', count: 7 }])) >= 5, 'more of the same is not new');
  assert.ok(await waited(say('I build walls in the west')) >= 5, 'a message about something else');
  assert.ok(await waited(put('inventory', 'me', [{ name: 'lubricant-barrel', count: 1 }])) < 2, 'the bag');
  assert.ok(await waited(put('at', 'foundry@1,1', { name: 'foundry', contents: [{ name: 'iron-plate', count: 5 }] })) < 2, 'the machine');
  assert.ok(await waited(say('the lubricant is in the chest at 5, 5')) >= 5, 'a teammate that only names what the order is about');
  assert.ok(await waited(say('I make iron plates and circuits')) >= 5, 'a message on what it only lacks is not the thing');
  assert.ok(await waited(put('inventory', 'me', [{ name: 'electronic-circuit', count: 1 }])) < 2, 'an item named in short');
  assert.ok(await waited(say('p1 can go on')) < 2, 'a message that names the order');
  assert.ok(await waited(put('inventory', 'me', [{ name: 'copper-plate', count: 1 }])) >= 5, 'another plate');
  assert.ok(await waited(put('at', 'foundry@1,1', { name: 'foundry', contents: [{ name: 'steel-plate', count: 5 }] })) >= 5, 'a product nobody waits for');
});

test('an order whose lines go on for an hour never rests, however short its tasks are', async (t) => {
  const long = await play(t, { orders: [FOUR], place: VULCANUS, minutes: 62, act: () => ({ s: 360, did: true }) });
  assert.ok(long.of('p1').length >= 10);
  assert.ok(gaps(long.of('p1')).every((x) => x === 0), 'the order never stood');
  const short = await play(t, { orders: [FOUR], place: VULCANUS, minutes: 70, act: (order) => ({ s: order ? 60 : 5, did: true }) });
  assert.ok(gaps(short.of('p1')).every((x) => x === 0), 'no cap on its tasks in an hour');
});

test('two open orders: the one that gets nothing done waits, the other goes on meanwhile', async (t) => {
  const r = await play(t, { orders: ['send steel to the moon', FOUR], place: VULCANUS, minutes: 20, act: (order) => (order === 'p1' ? { s: 20, claim: null } : { s: 90, did: true }) });
  const what = r.tasks.map((x) => x.order);
  assert.deepEqual(what.slice(0, 5), ['p1', 'p2', 'p1', 'p2', 'p2'], what.join());
  assert.ok(gaps(r.tasks).every((x) => x === 0), 'never a wait while the second has work');
  assert.ok(r.of('p2').length > 2 * r.of('p1').length);
});

test('a machine that needs ten minutes: few tasks meanwhile, and the one that takes the product comes when a look shows it', async (t) => {
  const put = (w: World, name: string) => w.memory.remember('at', 'asm@1,1', { name: 'assembling-machine-2', contents: [{ name, count: 5 }] }, { tick: Math.floor(w.ms * 0.06), wall: 0 });
  let loaded = false;
  const r = await play(t, { orders: ['make tungsten carbide'], place: VULCANUS, minutes: 20, each: (w) => { if (loaded && w.min >= 10) put(w, 'tungsten-carbide'); },
    act: (order, w) => { if (!order) return { s: 5 }; if (!loaded) { loaded = true; put(w, 'tungsten-ore'); return { s: 60, did: true }; } return w.min >= 10 ? { s: 30, did: true, claim: ['done', 'taken'] } : { s: 20, claim: ['blocked', 'waits for the tungsten carbide in the machine'] }; } });
  const own = r.of('p1');
  assert.ok(own.length <= 6, `${own.length} tasks`);
  assert.ok(own.at(-1)!.from >= 10 && own.at(-1)!.from < 10.5, `taken after ${own.at(-1)!.from} minutes`);
});

/** The reports of mira's tasks on order p3019 (runtime/traces/20261224-050845/mira.jsonl, lines 1036 and 1095), shortened. */
const HUB = "Marco Goebel's hub holds only 1720 firearm-magazine, 40 space-platform-foundation and 1 asteroid-collector (orbital_drop dry run). It has no electronic-circuit and no science packs to drop. The 200 automation packs sit in the iron chest at 69.5,123.5.";
const DRY = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'd1', name: 'orbital_drop', input: { platform: 'Marco Goebel', item: 'electronic-circuit', count: 300, dry_run: true } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'd1', content: '{"ok":true,"hub":{"firearm-magazine":1720}}' }] }];
test('mira, 07:07:23 to 07:08:59: a drop the hub holds nothing for, only dry runs, six tasks in 90 s; now the rest grows 1, 2, 5, 10 minutes', async (t) => {
  const r = await play(t, { orders: ['Marco Goebel stands over Vulcanus. orbital_drop from "Marco Goebel": 300 electronic-circuit, 200 space-science-pack', 'craft rocket-silo, place it with power'], place: VULCANUS, minutes: 32,
    act: (order) => (order === 'p1' ? { s: 13, steps: 2, messages: DRY, claim: ['blocked', HUB] } : { s: 14, steps: 3, claim: ['blocked', 'The rocket-silo lacks low-density-structure and rocket-fuel.'] }) });
  const g = gaps(r.of('p1'));
  t.diagnostic(`${r.of('p1').length} tasks in 32 minutes, waits ${g.map((x) => x.toFixed(1))}`);
  assert.equal(g.length, 5, g.join());
  for (const [i, min] of [1, 2, 5, 10, 10].entries()) if (i < g.length) assert.ok(g[i]! >= min && g[i]! < min + 1, g.join());
});

test('news that ends a rest but brings nothing: the same thing does not end the next rest', async (t) => {
  let given = false;
  const r = await play(t, { orders: ['bring circuits'], place: VULCANUS, minutes: 16, each: (w) => { if (w.min > 3.5 && !given) { given = true; w.memory.remember('inventory', 'me', [{ name: 'electronic-circuit', count: 1 }], { tick: Math.floor(w.ms * 0.06), wall: 0 }); } },
    act: () => ({ s: 5, claim: ['blocked', 'it needs 300 circuits'] }) });
  const g = gaps(r.of('p1'));
  assert.ok(g[2]! < 2, `the third rest, of 5 minutes, ended early: ${g}`);
  assert.ok(g[3]! >= 1 && g[3]! < 1.6, `the next is the shortest one, not ended by the same news: ${g}`);
});

test('what is new since the last try: gone and come again is news, had at the last try is not', () => {
  const p = new OrderPace(), end = (bag: string[], goods: [string, string[]][] = []) => p.ended('p1: x', { tick: 0, did: false, seen: { bag, goods: new Map(goods), mail: 0 }, report: HUB });
  const now = (bag: string[], goods: [string, string[]][] = []) => p.gotNew('p1: x', { bag, goods: new Map(goods) });
  end(['electronic-circuit'], [['chest', ['electronic-circuit']]]);
  assert.equal(now(['electronic-circuit']), false);
  end(['wood'], [['chest', []]]);
  assert.deepEqual([now(['electronic-circuit']), now(['wood'], [['chest', ['space-science-pack']]]), now(['wood'], [['new chest', ['space-science-pack']]])], [true, true, false]);
  assert.equal(now(['firearm-magazine']), false, 'what the hub holds is not what is missing');
  end([]);
  assert.equal(now(['wood']), false, 'a bag that was not looked at takes nothing back');
});

test('which part of a report says what is missing, and when two texts name the same thing', () => {
  assert.doesNotMatch(missingIn(HUB), /magazine|automation/);
  assert.match(missingIn(HUB), /no electronic-circuit and no science packs/);
  assert.equal(missingIn('the foundry casts'), 'the foundry casts');
  assert.match(missingIn('The train has not arrived with the calcite. All else stands.'), /^The train has not arrived with the calcite$/);
  assert.doesNotMatch(missingIn('The hub holds 40 magazines with no circuits'), /magazines/);
  for (const [a, b, same] of [['iron-plate', 'no copper plates', false], ['iron-plate', 'no iron plates', true], ['electronic-circuit', 'no circuits', true], ['pipe', '100 pipes', true], ['steel-chest', 'no steel plate', false], ['steel-plate', 'no steel', true], ['lubricant-barrel', 'waits for lubricant', true],
    ['firearm-magazine', 'no ammunition', true], ['piercing-rounds-magazine', 'out of ammo', true], ['coal', 'the furnace has no fuel', true], ['solid-fuel', 'needs fuel', true], ['iron-plate', 'no fuel', false], ['coal', 'no rocket fuel', false]] as const) assert.equal(sameThing(a, b), same, `${a} / ${b}`);
});

/** The same hour on main before this change (27a06bee), measured with this file: model calls with one order nobody can do. */
const BEFORE = { 'home, 30 s': 146, 'home, 90 s': 136, 'away, 30 s': 96, 'away, 90 s': 86 };
test('an hour with an order nobody can do costs at most half as many model calls more than before', async (t) => {
  for (const [name, place, s] of [['home, 30 s', undefined, 30], ['home, 90 s', undefined, 90], ['away, 30 s', VULCANUS, 30], ['away, 90 s', VULCANUS, 90]] as const) {
    const r = await never(t, place, s);
    t.diagnostic(`${name}: before ${BEFORE[name]}, now ${r.calls} model calls (${r.of('p1').length} order tasks)`);
    assert.ok(r.calls <= 1.5 * BEFORE[name], `${name}: ${r.calls}`);
  }
});

test('a blocked reason that leaves lines out is refused under half of the steps', () => {
  const order = `p1: NOW mira: ${FOUR}`, blocked = (reason: string, step = 10) => refuseBlocked(order, { status: 'blocked', reason }, step, 50);
  assert.match(blocked('line 1 partly done')!, /leaves lines 2, 3, 4 of the order open\. Do the next step of the order that can be done; blocked is only for when no step can be done\. Its lines:\n1\. Piercing rounds[^]*4\. Look for tungsten[^]*Go on with the others now[^]*say for each line what it waits for/);
  // the words of the recorded task (runtime/traces/20261224-032727/mira.jsonl:708), shortened: line 4 is named, but only as not begun
  const said = 'Line 1 partly done: the magazine machine now runs on 400 iron plates. Line 2 (rocket silo: 1000 concrete) and line 3 (craft and place silo) are not started: concrete and pipe need the production chain built first. Line 4 (tungsten ore rocks, carbide) is open work I have not begun.';
  assert.deepEqual(linesLeft(order, said).map((l) => l.n), [4]);
  assert.equal(blocked('Line 1 runs. Lines 2 and 3 wait for concrete, line 4 needs a tank.'), undefined);
  assert.equal(blocked('Line 1 runs, lines 2 to 4 wait for concrete.'), undefined);
  assert.equal(blocked('All four lines wait for steel'), undefined);
  assert.ok(blocked('line 1 partly done', 24));
  assert.equal(blocked('line 1 partly done', 25), undefined, 'half of the steps');
  assert.equal(refuseBlocked(order, { status: 'done', reason: 'line 1' }, 1, 50), undefined);
  assert.equal(refuseBlocked('p1: NOW mira: move the belt', { status: 'blocked', reason: 'no belts' }, 1, 50), undefined);
  assert.deepEqual(orderLines('p1: NOW mira: Fetch the belts\nbuild the furnaces').map((l) => l.n), [1, 2]);
  assert.deepEqual(linesLeft('p1: NOW mira: Fetch the belts\nbuild the furnaces', 'I have no belts').map((l) => l.n), [2], 'a line without a number is known by its words');
});

test('what counts as something done: a change of the world, or a walk to a place of the order where nobody of its tasks was', () => {
  assert.equal(gotSomethingDone(CHANGED as any), true);
  assert.equal(gotSomethingDone(DRY as any), false, 'a dry run');
  const one = (name: string, input: object) => gotSomethingDone([{ role: 'assistant', content: [{ type: 'tool_use', id: 'c', name, input }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: '{"ok":true}' }] }] as any);
  assert.deepEqual([one('orbital_drop', { dry_run: 'true' }), one('orbital_drop', { dry_run: false }), one('build_plan', { dry_run: true }), one('build_plan', {})], [false, true, false, true]);
  assert.deepEqual([one('drop_to_planet', {}), one('drop_to_planet', { dry_run: 'false' }), one('base_layout', { dry_run: false, find: true }), one('base_layout', { dry_run: false, find: false })], [false, true, false, true]);
  assert.deepEqual([one('platform_go', { stops: [], dry_run: false }), one('platform_go', { stops: '[]', dry_run: false }), one('platform_go', { stops: [{}], dry_run: false })], [false, false, true]);
  assert.equal(gotSomethingDone([]), false);
});

/** Messages of tool calls: name, input, result. */
const did = (...list: [string, object, object][]) => list.flatMap(([name, input, out], i) => [{ role: 'assistant', content: [{ type: 'tool_use', id: `c${i}`, name, input }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: JSON.stringify(out) }] }]) as any;
// runtime/traces/20261224-050845/mira.jsonl, the 246 s task of p2984 with looks, two walks and two failed calls
const P2984 = 'p2984: NOW mira: Go on with my list now:\n1. Concrete: 500 stone-brick (stone: 1253 in 82.5,59.5), 100 iron-ore from 50.5,120.5, water.\n3. Every 10 minutes: magazines from 50.5,123.5 into the piercing machine at 46.5,116.5, goal 1200 piercing in 43.5,116.5.';
test('mira, p2984: 246 s of looks and walks to where she was before is no work; the first walk to a place of the order is', () => {
  const task = did(['look_at', { x: 43.5, y: 116.5 }, { ok: true }], ['gather', { resource: 'ash-tree', count: 25 }, { ok: false, reason: 'not started' }], ['walk_to', { x: -77, y: 179 }, { ok: true, position: { x: -77, y: 179 } }],
    ['walk_to', { x: 52, y: 121 }, { ok: true, position: { x: 52, y: 121 } }], ['look_by_hand', { x: 52, y: 115, radius: 20 }, { ok: true }], ['look_at', { x: 59.5, y: 133.5 }, { ok: true }]);
  const pace = new OrderPace(), end = (m: any) => { const r = gotSomethingDone(m, P2984, pace.been(P2984)); pace.ended(P2984, { tick: 0, did: r, places: placesOf(P2984, m), seen: { bag: [], goods: new Map(), mail: 0 }, report: 'x' }); return r; };
  assert.equal(end(task), true, 'the first time at 50.5,120.5');
  assert.equal(end(task), false);
  assert.equal(pace.goesWell(P2984), false);
  assert.equal(end(did(['walk_to', { x: 82, y: 60 }, { ok: true, position: { x: 82, y: 60 } }])), true, 'a new place of the order');
  assert.equal(gotSomethingDone(did(['walk_to', { x: 82, y: 60 }, { ok: false, reason: 'stuck' }]), P2984), false);
  assert.equal(gotSomethingDone(did(['walk_to', { x: 82, y: 60 }, { ok: true, position: { x: 77.4, y: 59.5 } }]), P2984), false, 'more than 5 tiles off');
  assert.equal(gotSomethingDone(did(['walk_to', { x: 82, y: 60 }, { ok: true, position: { x: 77.5, y: 59.5 } }]), P2984), true, 'exactly 5');
});

test('every registered tool is classed as work or as a look, and nothing else is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
  try {
    const names = withBoard(defaultTools(), new Board(dir), 'mira', undefined, new Ownership(dir, 'mira')).tools.specs().map((s) => s.name).sort();
    assert.deepEqual([...WORK_TOOLS, ...LOOK_TOOLS].sort(), names, 'a new tool goes into WORK_TOOLS or LOOK_TOOLS (agent/src/tool-work.ts)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  for (const name of ['clear_nest', 'set_recipe', 'start_research', 'rotate', 'fight']) assert.equal(gotSomethingDone(did([name, {}, { ok: true }])), true, name);
  assert.equal(gotSomethingDone(did(['clear_nest', { dry_run: true }, { ok: true }], ['pad_request', { item: ' ' }, { ok: true }], ['look_at', {}, { ok: true }], ['board_message', {}, { ok: true }])), false);
  assert.equal(gotSomethingDone(did(['pad_request', { item: 'space-science-pack' }, { ok: true }])), true);
  assert.equal(madeAChange(did(['set_recipe', {}, { ok: true }])), false, 'free play counts as before');
});

test('a gather, craft or build that failed counts by what it got all the same', () => {
  const failed = (name: string, out: object, input = {}) => gotSomethingDone(did([name, input, { ok: false, reason: 'timeout', ...out }]).map((m: any) => ({ ...m, content: m.content.map((b: any) => (b.type === 'tool_result' ? { ...b, is_error: true } : b)) }))); // as loop.ts sends a failure
  assert.deepEqual([failed('gather', { gathered: 12 }), failed('gather', { gathered: 0, gained: {} })], [true, false]);
  assert.deepEqual([failed('craft', { queued: 3 }), failed('craft', { queued: 0 }), failed('craft', { missing: { pipe: 3 } })], [true, false, false]);
  assert.deepEqual([failed('build_plan', { placed: { 'stone-furnace': 2 } }), failed('build_plan', { placed: {}, already_there: 9, failed: ['x'] }), failed('route_belt', { placed: { 'transport-belt': 0 } })], [true, false, false]);
  assert.deepEqual([failed('setup_power', { placed: [{ name: 'boiler' }] }), failed('setup_power', { placed: [], standing: [{ name: 'boiler' }] }), failed('lay_belt', { placed: 4 })], [true, false, true]);
  assert.deepEqual([failed('place', { reason: 'placed facing north, turning it to east failed: x', entity: { name: 'inserter' } }), failed('place', { reason: 'occupied by an existing inserter', entity: { name: 'inserter' } })], [true, false]);
  assert.equal(failed('build_plan', { placed: { pipe: 2 } }, { dry_run: true }), false);
  assert.deepEqual([failed('tank_nest', { shells_used: 3 }), failed('tank_nest', { shells_used: 0 }), failed('tank_nest', { shells_used: 3 }, { dry_run: true })], [true, false, false]);
  assert.deepEqual([gotSomethingDone(did(['tank_nest', { dry_run: false }, { ok: true, shells_used: 9 }])), gotSomethingDone(did(['tank_nest', { dry_run: true }, { ok: true, dry_run: true }]))], [true, false]);
  assert.equal(madeAChange(did(['gather', {}, { ok: false, reason: 'timeout', gathered: 12 }])), false, 'free play counts as before');
});

test('in a run a second walk to the same place of the order is no work: the order waits after it', async (t) => {
  const r = await play(t, { orders: ['watch the belt at 82.5,59.5'], place: VULCANUS, minutes: 10, act: () => ({ s: 30, claim: null, messages: did(['walk_to', { x: 82, y: 60 }, { ok: true, position: { x: 82, y: 60 } }]) }) });
  const g = gaps(r.of('p1'));
  assert.equal(g[0], 0, 'the first walk there was work');
  assert.ok(g[1]! >= 1 && g[2]! >= 2, g.join());
});

test('a whole run: the refusal reaches the model once a task, and the next task of the order starts at once with the note of the board', { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-run-')), boardDir = path.join(dir, 'board'), ctl = new AbortController(), sent: any[] = [];
  try {
    await new Board(boardDir).postHuman('human:lead', 'mira', [FOUR]);
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ ...charter, name: 'c' }));
    const blocked = calls([['finish_task', { status: 'blocked', reason: 'line 1 partly done' }]]);
    const model = { id: 'claude-sonnet-5-5', call: async (req: any) => {
      sent.push(JSON.parse(JSON.stringify(req.messages)));
      if (sent.length > 3) ctl.abort();
      const r = sent.length === 1 ? calls([['craft', { recipe: 'iron-gear-wheel', count: 1 }]]) : blocked;
      return { ...r, content: r.content.map((b) => ({ ...b, id: `call${sent.length}` })), model: 'claude-sonnet-5-5' }; // ids of their own, as the real ones
    } } as never;
    let tick = 100;
    const stop = setTimeout(() => ctl.abort(), 30_000);
    await executeRun({ agent: 'mira', charter: 'c', stay: true, team: true, model: 'claude-sonnet-5-5', capUsdPerHour: 1, maxSteps: 50 }, {
      model, run: 'r1', tracesDir: path.join(dir, 'traces'), spendFile: path.join(dir, 'spend.json'), lockFile: path.join(dir, 'run.lock'), chartersDir: dir, signal: ctl.signal, board: new Board(boardDir),
      connect: async () => ({ hands: fakeHands().hands, close: () => {}, memory: new Memory(), tick: async () => (tick += 10), place: async () => VULCANUS, onPlace: () => {} }) } as any);
    clearTimeout(stop);
    assert.match(JSON.stringify(sent[2].at(-1)), /the task goes on: your reason leaves lines 2, 3, 4 of the order open/);
    assert.ok(sent[3].length < sent[2].length, 'the second blocked ended the task: a new one began');
    assert.match(JSON.stringify(sent[3][0]), /Your task now is this order.*worked on before.*line 1 partly done.*begin with the lines not begun/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** Seven tasks of an order blocked for want of 20 processing units that never come, as mira's on Vulcanus on 26 Dec 2026, 18:35 to 19:35 UTC: each does some work, and juno writes of processing units all the time. */
const UNITS: Act = { s: 60, steps: 6, did: true, claim: ['blocked', 'The foundry cannot be crafted: no processing-unit.', 'processing-unit 20'] };
test('an hour with a blocked order that can never be met: at most 10 blocks though each does some work, and other work at its pace', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
  try {
    const board = new Board(dir, { now: () => Date.now() });
    let said = 0;
    const r = await play(t, { orders: ['craft 2 foundry and place them at 40.5,12.5'], place: VULCANUS, minutes: 60, over: () => ({ team: new Team({ board, agent: 'mira', charter }), inStore: async () => 0 }),
      meanwhile: async (w) => { if (w.min >= said * 5) { said++; await board.message('juno', 'all', `${said * 100} processing units a minute are the goal in block ${said}`, null); } },
      act: (order) => (order ? UNITS : { s: 60, steps: 4 }) });
    t.diagnostic(`${r.of('p1').length} blocks, ${r.calls} model calls, ${r.tasks.length - r.of('p1').length} other tasks`);
    assert.ok(r.of('p1').length <= 10, `${r.of('p1').length} blocks`);
    const idle = 60 - r.tasks.reduce((n, x) => n + Math.min(60, x.to) - x.from, 0);
    // while the order rests after its block, other work goes on at its pace
    // away from home the pace is the stand-by one while an order rests (3 minutes)
    assert.ok(r.tasks.length - r.of('p1').length >= 15, 'other work at its pace');
    assert.ok(idle <= 45, `idle ${idle} minutes`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the rest after a block ends when the named thing is there: in the store, in a team chest, the machine works, the technology is researched', async (t) => {
  type Have = { store?: number; chest?: number; feeds?: boolean };
  /** The minutes the fourth block rests, 5 when nothing ends it; from minute 9 on, in that rest, there is what after says. */
  const rest = async (o: { claim?: Act['claim']; before?: Have; after?: Have; look?: (w: World, now: boolean) => void }) => {
    let have: Have = o.before ?? {}, now = false;
    const r = await play(t, { orders: ['craft 2 foundry'], place: VULCANUS, minutes: 16, act: (order) => (order ? { ...UNITS, ...(o.claim ? { claim: o.claim } : {}) } : { s: 5 }),
      each: (w) => { if (w.min >= 9 && !now) { now = true; have = o.after ?? have; o.look?.(w, true); } else if (!w.memory.keys('at').length) o.look?.(w, false); },
      over: (w) => ({ inStore: async () => have.store ?? 0, chests: async () => (have.chest ? [{ name: 'steel-chest', x: 1, y: 1, items: { 'processing-unit': have.chest }, tick: Math.floor(w.ms * 0.06), ...(have.feeds ? { feeds: true as const } : {}) }] : []) }) });
    return gaps(r.of('p1'))[3]!;
  };
  const early = (g: number) => g >= 0.9 && g < 4.6;
  assert.ok(await rest({}) >= 5);
  assert.ok(early(await rest({ after: { store: 20 } })), 'the store has the 20');
  assert.ok(await rest({ after: { store: 19 } }) >= 5, 'one short');
  assert.ok(early(await rest({ before: { store: 12 }, after: { store: 12, chest: 8 } })), 'store and chest together');
  assert.ok(await rest({ after: { chest: 50, feeds: true } }) >= 5, 'the supply of a machine');
  const machine = (status: string) => (w: World, now: boolean) => w.memory.remember('at', 'foundry@7.5,9.5', { name: 'foundry', position: { x: 7.5, y: 9.5 }, status: now ? status : 'no_power' }, { tick: Math.floor(w.ms * 0.06), wall: 0 });
  const stands: Act['claim'] = ['blocked', 'The foundry at 7.5, 9.5 has to run first.'];
  assert.ok(early(await rest({ claim: stands, look: machine('working') })));
  assert.ok(await rest({ claim: stands, look: machine('no_ingredients') }) >= 5);
  const tech: Act['claim'] = ['blocked', 'not researched', 'technology rocket-silo'], screen = (w: World, now: boolean) => w.memory.remember('technologies', 'me', { current: null, researched: now ? ['rocket-silo'] : [], available: [] }, { tick: Math.floor(w.ms * 0.06), wall: 0 });
  assert.ok(early(await rest({ claim: tech, look: screen })));
});

test('what lay there at the block already: one task to fetch it at once, then the order rests', async (t) => {
  let n = 0;
  const r = await play(t, { orders: ['craft 2 foundry'], place: VULCANUS, minutes: 25, act: (order) => (order ? { ...UNITS, did: ++n === 1 } : { s: 5 }), over: () => ({ inStore: async () => 500 }) });
  const g = gaps(r.of('p1'));
  assert.equal(g[0], 0);
  assert.ok(g.length >= 2 && g.slice(1).every((x) => x >= 1), g.join());
});

test('a store that could not be read at the block ends no rest by being read again', async (t) => {
  let n = 0;
  const r = await play(t, { orders: ['craft 2 foundry'], place: VULCANUS, minutes: 13, act: (order) => (order ? UNITS : { s: 5 }), over: () => ({ inStore: async () => (n++ ? 500 : undefined) }) });
  assert.ok(gaps(r.of('p1'))[0]! >= 1);
});

test('an order given anew or changed by the lead does not rest, and a restart offers a resting one once more', async (t) => {
  for (const next of ['p9: NOW mira: craft 2 foundry', 'p1: NOW mira: craft 3 foundry']) {
    let changed = false;
    const r = await play(t, { orders: ['craft 2 foundry'], place: VULCANUS, minutes: 8, act: (order) => (order ? UNITS : { s: 5 }), each: (w) => { if (w.min >= 5.5 && !changed) { changed = true; w.orders = [next]; } } });
    const own = r.tasks.filter((x) => x.order);
    assert.ok(own.some((x) => x.from >= 5.5 && x.from < 6.1), `${next}: in the 2 minute rest from 5: ${own.map((x) => x.from)}`);
  }
  const again = () => play(t, { orders: ['craft 2 foundry'], place: VULCANUS, minutes: 1.5, act: (order) => (order ? UNITS : { s: 5 }) });
  assert.deepEqual([(await again()).of('p1').length, (await again()).of('p1').length], [1, 1]);
});

test('while its order rests the agent is told of the other work, in its order; with another order open it is not', async (t) => {
  const go = (orders: string[]) => play(t, { orders, minutes: 9, over: () => ({ runsOut: async () => 'steel-plate (116 made, 283 used a minute)' }), act: (order) => (order === 'p1' ? UNITS : { s: 60, did: true }) });
  const one = (await go(['craft 2 foundry'])).tasks.filter((x) => !x.order);
  assert.ok(one.length);
  assert.match(one[0]!.prompt, /Your order p1 is not done: it was reported blocked \("[^"]*craft 2 foundry"\)\. It is your task again as soon as 20 processing-unit is there, at the latest in 1 min\. Do a step of it that needs nothing missing before anything else\. Your other work goes on as usual, and comes in this order: 1\. an attack on the base, guns without magazines; 2\. what runs out next: steel-plate \(116 made, 283 used a minute\); 3\. the pack the labs lack most\./);
  assert.ok((await go(['craft 2 foundry', 'lay the belt'])).of('p2').every((x) => !/reported blocked/.test(x.prompt)));
  assert.ok(one.every((x) => !/do not work|leave it/i.test(x.prompt)));
});

/** A blocked order from minute 1 on, and what is told from minute 5.5 on, in its 2 minute rest: the minutes its tasks begin. */
async function toldInRest(t: { mock: { method: any } }, tell: (b: Board) => Promise<unknown>, chat?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
  try {
    const board = new Board(dir, { now: () => Date.now() });
    let told = false;
    await board.message('lead', 'all', 'p1 and the foundry: read before the block', null);
    const r = await play(t, { orders: ['craft 2 foundry'], minutes: 12, act: (order) => (order ? UNITS : { s: 5 }), meanwhile: async (w) => { if (w.min >= 5.5 && !told) { told = true; await tell(board); } },
      over: (w) => ({ team: new Team({ board, agent: 'mira', charter }), inStore: async () => 0, ...(chat ? { humansSaid: async (since) => (w.min >= 5.5 && since < 330 ? [{ tick: 330, text: chat }] : []) } : {}) }) });
    return r.of('p1').map((x) => x.from);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('a message in a rest gives the order its next task at once: of the lead or a human by number or goal, of a teammate by number only', async (t) => {
  const none = async () => {};
  for (const [who, tell, chat] of [
    ['lead, number', (b: Board) => b.message('lead', 'mira', 'p1: take the units from the red chest', null)], ['teammate, number', (b: Board) => b.message('juno', 'all', 'I have a foundry left over for p1', null)],
    ['lead, goal', (b: Board) => b.message('lead', 'mira', 'the foundries can be crafted now', null)],
    ['human in chat, goal', none, 'mira the foundries can be crafted now'], ['human in chat, number', none, 'mira, p1 can go on'],
  ] as [string, (b: Board) => Promise<unknown>, string?][]) {
    const at = await toldInRest(t, tell, chat), i = at.findIndex((x) => x >= 5.5 && x < 6.5);
    assert.ok(i >= 0, `${who}: ${at}`);
    // a word of the lead also sets the rest back to the shortest; after another message the long one follows
    assert.equal(at[i + 1] !== undefined && at[i + 1]! - at[i]! < 2.6, who.startsWith('lead'), `${who}: ${at}`);
  }
  for (const [who, tell, chat] of [['teammate, goal', (b: Board) => b.message('juno', 'all', 'I have a foundry left over', null)], ['other work', (b: Board) => b.message('juno', 'all', '100 processing units a minute are the goal', null)], ['chat on other things', none, 'nice wall in the west']] as [string, (b: Board) => Promise<unknown>, string?][])
    assert.ok((await toldInRest(t, tell, chat)).every((x) => x < 5.5 || x >= 6.9), who);
});

test('when a message names the goal of an order', () => {
  const x = 'p1: NOW mira: 1. Lay the belt from the smelter to the mall\n2. Craft 2 foundry';
  for (const [text, is] of [['the foundries are ready', true], ['the belt to the mall is free of the smelter dust', true], ['I lay a pipe', false], ['mira, come here', false], ['a belt', false]] as const) assert.equal(namesGoal(x, text), is, text);
  assert.deepEqual([namesGoal('p2: NOW mira: build a wall', 'the wall is gone'), namesGoal('p2: NOW mira: go there', 'go there')], [true, false], 'one word is enough when it has only one, none is none');
});

test('which orders are a journey or work with a ship', () => {
  for (const [text, is] of [['travel to vulcanus', true], ['URGENT: Fly to Vulcanus with the ship Test Ship', true], ['get power up, then fly the ship to Gleba', true], ['unload the ship', true], ['unload Lab', true], ['send the platform to fulgora', true],
    ['unload the train at the smelter', false], ['craft 2 foundry', false], ['send steel to the smelter', false], ['lay a belt', false],
    // the team's board, not a ship: these three orders of 27 Dec never rested after a block
    ['cast iron at the cell. Board every 15 minutes.', false], ['power the lasers. Board after it: lasers powered yes or no.', false], ['take the spawner. Board each step.', false],
    ['board the platform Test Ship', true], ['board Rex2432 and fly', true],
    ['Board at 19:00', false], ['Board every 15 minutes: ore a minute. ... NAUVIS', false], ['Board after each step.', false], ['say on the board how many', false],
    ['board Rex2432 and travel to nauvis', true], ['Board the platform when it arrives', true]] as const) assert.equal(ofShip(`p1: NOW mira: ${text}`), is, text);
});

test('an order to travel or on a ship does not rest after blocks that name nothing missing, on the ground either: it waits 1, 2 and 5 minutes as before', async (t) => {
  for (const order of ['fly the ship to gleba', 'unload the ship into the chest at 5,5', 'travel to vulcanus']) {
    const g = gaps((await play(t, { orders: [order], place: VULCANUS, minutes: 14, act: (o) => (o ? { s: 20, claim: ['blocked', 'the ship has no fuel', 'rocket-fuel 50'] } : { s: 5 }) })).of('p1'));
    assert.ok(g.length >= 3 && g[0]! < 1.5 && g[1]! < 2.5 && g[2]! < 5.5, `${order}: ${g}`);
  }
});

/** Order p16431 of 28 Dec, shortened: "Do not fly it" makes it an order with a ship. */
const MR_GREEN = 'platform_build platform "Mr Green" layout cargo-ship, ship_request what it asks for from nauvis, until it says finished. Do not fly it.';
const NO_FOUNDATION: Act['claim'] = ['blocked', 'Mr Green waits for 17 space-platform-foundation in the Nauvis chests; only a player on Nauvis can make them.', 'space-platform-foundation 17'];
const hourOnMrGreen = (t: Parameters<typeof play>[0], claim: (n: number) => Act['claim'] = () => NO_FOUNDATION, each?: (w: World) => void, text = MR_GREEN) => {
  let n = 0;
  return play(t, { orders: [text], place: VULCANUS, minutes: 60, over: () => ({ inStore: async () => 0 }), ...(each ? { each } : {}), act: (order) => (order ? { s: 20, steps: 4, did: true, claim: claim(++n) } : { s: 30, steps: 1, did: true }) });
};

test('an hour with an order that can never be met, work done in each task: a ship order blocked twice for one thing rests too', async (t) => {
  const r = await hourOnMrGreen(t), own = r.of('p1'), calls = own.reduce((n, x) => n + x.steps, 0), g = gaps(own);
  t.diagnostic(`${own.length} order tasks, ${calls} model calls on the order, ${r.calls} model calls in all; waits ${g.map((x) => x.toFixed(1))}`);
  assert.ok(g[0]! < 0.5, 'the first block: the order goes on as a ship order does');
  assert.ok(g[1]! >= 1, `the second parks it: ${g}`);
  assert.ok(g.slice(-3).every((x) => x >= 9.9), `and the waits grow to 10 minutes: ${g}`);
  assert.ok(own.length <= 11, `${own.length} tasks`);
  assert.ok(r.tasks.some((x) => !x.order), 'other work meanwhile');
});

test('an urgent ship order blocked again and again for one thing never rests', async (t) => {
  const r = await hourOnMrGreen(t, undefined, undefined, `URGENT ${MR_GREEN}`);
  assert.ok(r.of('p1').length > 50, `${r.of('p1').length}`);
});

test('an order to ride a ship rests at most 2 minutes, however often it is blocked', () => {
  for (const text of ['board "Mr Green" and drop to nauvis', 'When Mr Green is there, call drop_to_planet']) {
    const pace = new OrderPace(), order = `p1: NOW mira: ${text}`;
    const rests = [1, 2, 3, 4, 5].map((n) => { pace.ended(order, { tick: n * 36_000, did: false, blocked: true, why: 'no rocket-fuel', report: 'no rocket-fuel', seen: { bag: [], goods: new Map(), mail: 0 } }); return pace.left(order, n * 36_000) / 3600; });
    assert.deepEqual(rests, [1, 2, 2, 2, 2], text);
  }
});

test('a ship order whose reason changes each time goes on, and the awaited thing arriving ends its rest', async (t) => {
  const other = await hourOnMrGreen(t, (n) => (n % 2 ? NO_FOUNDATION : ['blocked', 'the hub asks for 1 thruster', 'thruster 1']));
  assert.ok(other.of('p1').length > 50, `${other.of('p1').length}`);
  let came = false;
  const r = await hourOnMrGreen(t, undefined, (w) => { if (w.min >= 30 && !came) { came = true; w.memory.remember('inventory', 'me', [{ name: 'space-platform-foundation', count: 17 }], { tick: Math.floor(w.ms * 0.06), wall: 0 }); } });
  assert.ok(r.of('p1').some((x) => x.from >= 30 && x.from < 31.5), r.of('p1').map((x) => x.from.toFixed(1)).join());
});

test('an hour aboard with a blocked order that names something missing: it does not rest, every arrival it may wait for gives it a task', async (t) => {
  const over: Place = { surface: 'platform-1', platform: 'Lab', over: 'nauvis' }, flying: Place = { surface: 'platform-1', platform: 'Lab' };
  const run = async (order: string, start: Place, board = 0) => {
    let leg = 0;
    const r = await play(t, { orders: [order], place: start, minutes: 60, act: () => ({ s: 30, steps: 6, claim: ['blocked', 'no steel plates in the hub', 'steel-plate 100'] }), over: () => ({ inStore: async () => { throw new Error('no map is opened aboard'); } }),
      each: (w) => { const now = Math.floor((w.min - board) / 4); if (w.min >= board && now !== leg) { leg = now; w.at.now(leg % 2 ? flying : over); } } }); // 4 minutes on the way, 4 over the planet
    t.diagnostic(`${order}: ${r.of('p1').length} blocks, ${r.calls} model calls, idle ${(60 - r.tasks.reduce((n, x) => n + x.to - x.from, 0)).toFixed(0)} min`);
    return r.of('p1').map((x) => Math.round(x.from));
  };
  const lab = await run('build the solar panels of Lab', over);
  assert.deepEqual(lab.slice(0, 5), [0, 8, 16, 24, 32], 'each arrival, until MAX_ORDER_TURNS as on main');
  assert.deepEqual(await run('make 200 gears', over), [0], 'an order that waits for no arrival: once, as on main');
  const later = await run('build the solar panels of Lab', HOME, 2); // blocked at home in minute 0, aboard from minute 2
  assert.ok(later.slice(0, 3).some((x) => x > 2 && x <= 10), `the block of before does not hold aboard: ${later}`);
});

test('an order with several lines rests only when every open line waits for something missing', async (t) => {
  const go = async (claim: Act['claim'], did: boolean, minutes = 14) => gaps((await play(t, { orders: [FOUR], place: VULCANUS, minutes, act: (o) => (o ? { s: 20, did, claim } : { s: 5 }), over: () => ({ inStore: async () => 0 }) })).of('p1'));
  const all = 'Line 1 is done. Lines 2 and 3 wait for concrete, line 4 needs a tank.';
  assert.ok((await go(['blocked', all, 'concrete 1000'], true))[0]! < 1.5, 'after work the rest is short');
  assert.ok((await go(['blocked', all, 'concrete 1000'], false, 30))[3]! >= 9.9, 'it rests: the fourth is 10 minutes, a mere wait would be 5');
  const some = 'Line 1 is done. Line 2 waits for concrete.';
  const again = await go(['blocked', some, 'concrete 1000'], true);
  assert.ok(again.length > 5 && again.every((x) => x === 0), `the same need named again: ${again}`);
  const idle = await go(['blocked', some, 'concrete 1000'], false);
  assert.ok(idle[0]! < 1.5 && idle[1]! < 2.5, `after a task without work: ${idle}`);
  assert.ok((await go(['blocked', 'Line 1 is half built. Lines 2 to 4 wait for concrete.', 'concrete 1000'], false))[0]! < 1.5, 'line 1 can go on');
  assert.deepEqual([linesFree(FOUR, all), linesFree(FOUR, 'Line 1 is half built. Lines 2 to 4 wait for concrete.').map((l) => l.n), linesFree(FOUR, 'All four lines wait for steel'), linesFree(FOUR, some).map((l) => l.n)], [[], [1], [], [3, 4]]);
});

test('an hour with one order noted with goes_on each time: the order gets most turns', async (t) => {
  const r = await play(t, { orders: ['build the science chain'], minutes: 60, act: (order) => ({ s: 60, did: !!order, claim: order ? ['goes_on', 'a part stands'] : ['done', 'looked'] }) });
  const own = r.of('p1').length;
  t.diagnostic(`order turns ${own} of ${r.tasks.length}`);
  assert.ok(own >= 0.9 * r.tasks.length && own >= 50, `${own} of ${r.tasks.length}`);
});

test('an hour of goes_on tasks without tool work: the order waits from the first on; with work it goes on at once', async (t) => {
  const hour = (did: boolean) => play(t, { orders: ['build the science chain'], minutes: 60, act: (order) => (order ? { s: 30, steps: 3, ...(did ? { did } : {}), claim: ['goes_on', 'a part stands'] } : { s: 60, steps: 4, claim: ['done', 'looked'] }) });
  const idle = await hour(false), own = idle.of('p1'), busy = await hour(true);
  t.diagnostic(`workless: ${own.length} order tasks, ${idle.calls} model calls; working: ${busy.of('p1').length}, ${busy.calls}`);
  const spent = own.reduce((n, x) => n + x.steps, 0);
  assert.ok(spent <= 90, `${spent} model calls on the order`);
  assert.ok(gaps(own).every((x) => x >= 1), gaps(own).join());
  assert.ok(gaps(busy.of('p1')).every((x) => x === 0), 'work is never spaced');
});

test('an agent that works in one task of three: no workless goes_on is followed at once', async (t) => {
  let n = 0;
  const r = await play(t, { orders: ['build the science chain'], minutes: 60, act: (order) => (order ? { s: 30, steps: 3, did: n++ % 3 === 0, claim: ['goes_on', 'a part stands'] } : { s: 60, steps: 4, claim: ['done', 'looked'] }) });
  const own = r.of('p1'), after = gaps(own);
  t.diagnostic(`${own.length} order tasks, ${own.reduce((s, x) => s + x.steps, 0)} model calls; chained within 30 s after a workless one: ${after.filter((x, i) => i % 3 !== 0 && x < 0.5).length}`);
  assert.deepEqual(after.filter((x, i) => i % 3 !== 0 && x < 1), []);
});

for (const [what, wake] of [
  ['a named item arriving', (w: World) => w.memory.remember('inventory', 'me', [{ name: 'iron-plate', count: 5 }], { tick: Math.floor(w.ms * 0.06), wall: 0 })],
  ['a new order', (w: World) => { w.orders.push('p2: NOW mira: paint it'); }],
] as const) test(`the wait after a workless goes_on ends with ${what}`, async (t) => {
  let woke = false;
  const r = await play(t, { orders: ['build the gears'], minutes: 8, act: (order) => (order ? { s: 5, claim: ['goes_on', 'nothing to do yet', order === 'p1' ? 'iron-plate' : ''] } : { s: 10, claim: ['done', 'looked'] }),
    meanwhile: async (w) => { if (!woke && w.min > 4) { woke = true; wake(w); } } });
  // Waits of 1, then 2 minutes: the timer alone would begin the next task after minute 5.
  assert.ok(r.of('p1').some((x) => x.from > 4 && x.from < 4.6), r.of('p1').map((x) => x.from.toFixed(1)).join());
});

test('a changed number is posted', async (t) => {
  let n = 0;
  const lines: string[] = [];
  await play(t, { orders: ['build the gears'], minutes: 10, act: (order) => (order ? { s: 30, did: true, claim: ['goes_on', `${++n} of 100 stand`] } : { s: 10 }),
    over: () => ({ orderEnded: async (_id: string, c: { reason: string }) => { lines.push(c.reason); return {} as any; } }) });
  assert.ok(lines.length > 5);
  assert.deepEqual(lines.slice(0, 3), ['1 of 100 stand', '2 of 100 stand', '3 of 100 stand']);
});

test('a blocked order worded anew each minute tells the lead once in 10 minutes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
  try {
    let ms = 1_000_000_000;
    const board = new Board(dir, { now: () => ms });
    const posted = await board.addPlan(HUMAN_PREFIX + 'lead', 'NOW mira: craft 2 foundry');
    const id = posted.ok ? posted.plan.id : '';
    const told = async () => (await board.list('lead')).messages.filter((m) => m.to === 'lead').length;
    for (let i = 0; i < 10; i++, ms += 60_000) await board.note(id, 'mira', `no steel, wording ${i}`, undefined, undefined, true);
    assert.equal(await told(), 1);
    await board.note(id, 'mira', 'no steel still', undefined, undefined, true);
    assert.equal(await told(), 2, 'after 10 minutes it is told again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an order blocked twice for the same reason comes again after 1, 2, 5 and 10 minutes, and the lead is told on the board', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-'));
  try {
    const board = new Board(dir, { now: () => Date.now() });
    const posted = await board.addPlan(HUMAN_PREFIX + 'lead', 'NOW mira: craft 2 foundry');
    assert.ok(posted.ok);
    const id = posted.ok ? posted.plan.id : '';
    let n = 0;
    const r = await play(t, { orders: [], minutes: 25, act: (order) => (order ? { s: 60, claim: ['blocked', `no steel, try ${++n}`] } : { s: 60, claim: ['done', 'looked'] }),
      over: () => ({ orders: async () => (await board.orders('mira')).map((p) => `${p.id}: ${p.text}`), orderEnded: (i, claim, text, needs) => board.orderTaskEnded(i, 'mira', claim, text, needs) }) });
    const own = r.of(id);
    assert.equal(own.length, 5);
    for (const [i, min] of [1, 2, 5, 10].entries()) assert.ok(gaps(own)[i]! >= min && gaps(own)[i]! < min + 1.5, gaps(own).join());
    const messages = (await board.list('lead')).messages;
    assert.deepEqual(messages.filter((m) => m.to === 'lead').map((m) => m.text), [1, 4, 5].map((i) => `Order ${id} is blocked: no steel, try ${i}`));
    assert.match(messages.filter((m) => m.to === 'all').map((m) => m.text).join(), /craft 2 foundry.*waits for.*Lead:/, 'the third names the need, to all');
    assert.equal((await board.list('juno')).messages.length, 1, 'the others read only that one');
    assert.ok(r.tasks.every((x) => !/do not work|leave it/i.test(x.prompt)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a newer order drops the parked retry of the old one, as long as it stands', async (t) => {
  let posted = false;
  const r = await play(t, { orders: ['craft 2 foundry'], place: VULCANUS, minutes: 30, act: (order) => (order === 'p1' ? UNITS : { s: 60, did: true }),
    each: (w) => { if (w.min >= 1.5 && !posted) { posted = true; w.orders = [...w.orders, 'p2: NOW mira: lay the belt']; } } });
  assert.equal(r.of('p1').length, 1);
  assert.ok(r.of('p2').length > 1);
  assert.ok(r.of('p2').every((x) => !/Your order p1 is not done/.test(x.prompt)));
});

/** A stay run whose one order can never be done: it parks, and the agent waits. */
const STUCK = { did: false, claim: ['blocked', 'no steel'] as ['blocked', string] };

test('a broken line is mended at once while the side turn is used up', async (t) => {
  let jobs = 0, broke: number | undefined, mended: number | undefined;
  await play(t, { orders: ['send steel to the moon'], minutes: 9, act: () => ({ s: 30, ...STUCK }), each: (w) => { if (w.min >= 5) broke ??= w.min; },
    over: (w) => ({ mend: async () => (jobs++ ? undefined : 'Build the turret again.'), lineCalled: () => broke !== undefined && mended === undefined,
      mendLines: async () => { if (broke !== undefined) mended ??= w.min; } }) });
  assert.ok(jobs > 0, 'the side turn was taken by the rebuild job');
  assert.ok(mended! - broke! <= 0.5, `broke at ${broke}, mended at ${mended}`);
});

test('an agent that waits for its parked order holds no unit', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goes-on-claim-'));
  try {
    const board = new Board(dir);
    let running = false, waits = 0, held = 0;
    const r = await play(t, { orders: ['send steel to the moon'], minutes: 40, act: () => { running = true; return { s: 30, ...STUCK, end: async () => { running = false; return []; } }; },
      over: (w) => ({ team: new Team({ board, agent: 'mira', charter, memory: w.memory }) }),
      meanwhile: async () => { if (running) return; waits++; if ((await board.allTasks('mira')).some((x) => x.state === 'claimed')) held++; } });
    assert.ok(r.tasks.some((x) => !x.order), 'it did take the unit in its side turn');
    assert.ok(waits > 20);
    assert.equal(held, 0, `claimed in ${held} of ${waits} samples`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a teammate is served within 2 minutes while the order is parked and the side turn used up', async (t) => {
  const r = await asked(t, { s: 30, minutes: 40, asks: [{ min: 3, text: PLATES }, { min: 21, text: 'need a pump here' }], act: (_w, _p, order) => (order ? STUCK : {}) });
  assert.ok(r.waited.every((x) => x !== undefined && x < 2), `waited ${r.waited}`);
});

/** A resting order on another planet (rest-gives-work-1): what comes while it rests. */
const HELD: Act = { s: 60, steps: 6, claim: ['blocked', 'No steel plates at all, and none are coming.'] };
const LOOK = 'most useful thing there is to do on this planet';
/** The wake turns away from home of an hour with one order nobody can do; other turns take a minute and 4 calls. */
const restHour = (t: { mock: { method: any } }, did: boolean, over?: (w: World) => Partial<DriverOptions>) =>
  play(t, { orders: ['send steel to the moon'], place: VULCANUS, minutes: 60, ...(over ? { over } : {}), act: (order) => (order ? HELD : { s: 60, steps: 4, did, claim: ['done', 'looked'] }) });
const waitsOf = (r: { spans: SpanRecord[] }) => r.spans.filter((s) => s.name === 'team_wait').length;

test('a simulated hour with an order that can never be met: turns by kind and model calls', async (t) => {
  for (const [name, did] of [['other work does something', true], ['nothing to do', false]] as const) {
    const r = await restHour(t, did), order = r.of('p1').length, idle = 60 - r.tasks.reduce((n, x) => n + Math.min(60, x.to) - x.from, 0);
    t.diagnostic(`${name}: ${order} order turns, ${r.tasks.length - order} other turns, ${r.calls} model calls, ${waitsOf(r)} waits, idle ${idle.toFixed(0)} min`);
  }
});

test('while its order rests, an agent that just did something there goes on a minute later, not at the stand-by pace; with nothing done it stands by', async (t) => {
  const busy = await restHour(t, true), dull = await restHour(t, false);
  const between = (r: typeof busy) => r.tasks.slice(1).flatMap((x, i) => (!x.order && !r.tasks[i]!.order ? [x.from - r.tasks[i]!.to] : []));
  assert.ok(between(busy).length >= 15 && between(busy).every((g) => g >= 0.9 && g <= 1.6), `${between(busy)}`);
  assert.ok(between(dull).every((g) => g >= 2.9), `${between(dull)}`);
  assert.ok(waitsOf(dull) > 0);
  assert.ok(busy.calls <= 2 * dull.calls, `${busy.calls} against ${dull.calls}`);
  assert.ok(busy.of('p1').length >= 4, 'the order comes back when its rest ends');
  assert.match(busy.tasks.find((x) => x.prompt.includes(LOOK))!.prompt, /go no farther than 150 tiles from where you stand/);
});

test('a resting order with a goal worked on this planet gives that turn, not a wait', async (t) => {
  const base = loadCharter('automated-base-1'), plastic: Charter = { ...base, goals: base.goals.filter((g) => g.id === 'scarce-item') };
  const tick = 60_000_000, memory = new Memory();
  memory.moveTo('vulcanus');
  memory.remember('production_10m', 'me', { frame: '10m', rows: [{ item: 'plastic-bar', produced: 80, consumed: 0 }] }, { tick, wall: 0 });
  rememberByHand(memory, { left_top: { x: 0, y: 0 }, right_bottom: { x: 100, y: 10 } }, [{ name: 'chemical-plant', x: 2, y: 5, status: 'working', makes: ['plastic-bar'], inputs: 1, missing: [] }], { tick, wall: 0 });
  const r = await restHour(t, true, () => ({ charter: plastic, memory }));
  const at = r.tasks.findIndex((x) => x.order === 'p1'), next = r.tasks[at + 1]!;
  assert.match(next.prompt, /Goals of the team that are worked here/);
  assert.equal(next.from - r.tasks[at]!.to, 0);
});

test('a lead message during the other work returns to the order at the next turn', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-work-'));
  try {
    const board = new Board(dir, { now: () => Date.now() });
    let wrote = -1;
    const r = await play(t, { orders: ['send steel to the moon'], place: VULCANUS, minutes: 20, over: () => ({ team: new Team({ board, agent: 'mira', charter }) }),
      act: (order) => (order ? HELD : { s: 60, steps: 4, did: true, end: async () => { if (wrote < 0) { wrote = 1; await board.message('lead', 'mira', 'p1: the steel is in the chest now', null); } return []; } }) });
    const first = r.tasks.findIndex((x) => x.prompt.includes(LOOK));
    assert.equal(r.tasks[first + 1]!.order, 'p1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** A team on a real board with one project at a place, on the planet or at home. */
const projectAt = async (at: string, surface = 'vulcanus') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-work-')), board = new Board(dir, { now: () => Date.now() });
  board.surface = surface;
  await board.openProject('mira', { key: `belt@${at}`, title: 'the belt', goal: `The belt at ${at} runs.`, check: 'you saw it', source: 'test' });
  const team = new Team({ board, agent: 'mira', charter });
  return { board, team, project: () => board.projects()[0]!, end: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
const DRILL = 'put a drill at 10.5, 10.5';

/** An order full of counts and of places on other planets and on this one: none of them is the resting place. */
const COUNTS = 'on NAUVIS at 100.5,12.5 and on VULCANUS at 500.5,600.5: bring calcite 1,155 of 1,500, the store 12,643';
const saidFrom = (prompt: string) => /tiles from ([^.]*(?:\.\d[^.]*)*)\./.exec(prompt)?.[1];

test('away, the other work of a rest is leashed to where the rest began, whatever places and counts the order gives', async (t) => {
  for (const order of [COUNTS, DRILL]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rest-work-'));
    try {
      const board = new Board(dir, { now: () => Date.now() });
      board.surface = 'vulcanus';
      const stand = (x: number) => async () => { await board.standing('mira', { x, y: 44, alive: true }); return []; };
      const r = await play(t, { orders: [order], place: VULCANUS, minutes: 12, over: () => ({ team: new Team({ board, agent: 'mira', charter }) }),
        act: (o) => (o ? { ...HELD, end: stand(33) } : { s: 50, steps: 4, did: true, end: stand(400) }) });
      const said = r.tasks.filter((x) => x.prompt.includes(LOOK)).map((x) => saidFrom(x.prompt));
      assert.ok(said.length > 3, `${said.length}`);
      assert.deepEqual([...new Set(said)], ['33, 44'], order);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('away, a project 200 tiles from where the rest began is not claimed and a teammate can take it; one 100 tiles away is taken up', async (t) => {
  assert.ok(farFrom('feed the drill at 161.5, 10.5', [DRILL], 150));
  assert.ok(!farFrom('feed the drill at 160.5, 10.5', [DRILL], 150), 'at the leash is near');
  assert.ok(!farFrom('feed the drill', [DRILL], 150) && !farFrom('at 900, 900', ['put a drill down'], 150), 'no place: nothing is far');
  // the far one stands beside a place the order names, the near one far from it
  for (const [at, taken, order] of [['233, 44', false, 'on VULCANUS put a drill at 233, 44'], ['133, 44', true, COUNTS]] as const) {
    const s = await projectAt(at);
    try {
      let claimed = false, teammate: string | undefined;
      const stand = async () => { await s.board.standing('mira', { x: 33, y: 44, alive: true }); return []; };
      const r = await play(t, { orders: [order], place: VULCANUS, minutes: 6, act: (o) => (o ? { ...HELD, end: stand } : { s: 60, steps: 4 }), over: () => ({ team: s.team }),
        meanwhile: async (w) => { // looked at during the run: its end releases what mira holds
          claimed ||= s.project().owner === 'mira';
          if (!taken && w.min > 4) teammate ??= (await s.board.carryJob('juno', true))?.id;
        } });
      assert.equal(r.spans.some((x) => x.name === 'team_help' && x.attributes['swarm.team_carry'] === s.project().id), taken, at);
      if (!taken) assert.deepEqual([claimed, teammate], [false, s.project().id]);
    } finally { s.end(); }
  }
});

test('at home a resting order leaves projects as they were: a far one is taken up', async (t) => {
  const s = await projectAt('500.5, 500.5', 'nauvis');
  try {
    const r = await play(t, { orders: [DRILL], minutes: 6, act: (o) => (o ? HELD : { s: 60, steps: 4 }), over: () => ({ team: s.team }) });
    assert.ok(r.spans.some((x) => x.name === 'team_help' && x.attributes['swarm.team_carry'] === s.project().id), 'a turn on it, not only the claim');
  } finally { s.end(); }
});

test('after travel there is no resting place on the new planet: none is named and no project there is left out', async (t) => {
  const s = await projectAt('500.5, 500.5', 'gleba');
  try {
    const { board } = s;
    board.surface = 'vulcanus';
    let movedAt = Infinity;
    const stand = (x: number) => async () => { await board.standing('mira', { x, y: 44, alive: true }); return []; };
    const r = await play(t, { orders: ['send steel to the moon'], place: VULCANUS, minutes: 8, over: () => ({ team: s.team }),
      each: (w) => { if (w.min >= 4 && movedAt === Infinity) { movedAt = w.min; board.surface = 'gleba'; w.at.now({ surface: 'gleba' }); } },
      act: (o) => (o ? { ...HELD, end: stand(movedAt < Infinity ? 55 : 33) } : { s: 50, steps: 4, did: true, end: stand(movedAt < Infinity ? 70 : 400) }) });
    const later = r.tasks.filter((x) => x.from >= movedAt), again = later.findIndex((x) => x.order), before = later.slice(0, again < 0 ? later.length : again);
    assert.equal(r.tasks.map((x) => saidFrom(x.prompt)).find(Boolean), '33, 44');
    assert.ok(before.length > 0, 'a turn on the new planet before the order rests anew');
    assert.deepEqual(before.map((x) => saidFrom(x.prompt)).filter((x) => x && x !== 'where you stand'), []);
    assert.ok(r.spans.some((x) => x.name === 'team_help' && x.attributes['swarm.team_carry'] === s.project().id));
  } finally { s.end(); }
});
