// The duty puts first what the labs can work on, without a model: four agents on a real board file, labs that use packs, simulated minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { LOOK_MS, researchDuty, SAY_AGAIN_MS, SLOW_MS } from '../../src/research-duty.ts';
import { CHANGE_MS, enough, scarcest, lackLine, asksResearch, meant, namedIn, standIn, standsOn, wished, withResearchWish, WORK_MIN, type First, type Order, type Wish } from '../../src/research-order.ts';
import { ToolRegistry } from '../../src/tools.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const pack = (c: string) => c + '-science-pack';
const [RED, GREEN, BLUE, YELLOW, PURPLE, MIL] = ['automation', 'logistic', 'chemical', 'utility', 'production', 'military'].map(pack) as [string, string, string, string, string, string];
const tech = (name: string, units: number, packs: string[], seconds = 60): Tech => ({ name, units, seconds, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const inserter = tech('inserter-capacity-bonus-4', 250, [RED, GREEN, BLUE, PURPLE]), robots = tech('worker-robots-speed-4', 250, [RED, GREEN, BLUE, YELLOW]);
const laser = tech('laser-weapons-damage-3', 200, [RED, GREEN, BLUE, MIL]), plain = tech('braking-force-3', 250, [RED, GREEN, BLUE]);
const MIN = 60_000, STEP = 10_000, LABS = 29, AGENTS = ['mike', 'pax', 'kit', 'jo'];

type Game = { topics: Tech[]; queue: string[]; rates: (ms: number) => Record<string, number>; stock?: Record<string, number>; wishes?: string[]; /** When they were ordered. */ wishAt?: number; ordered?: string[]; endless?: string[]; /** Someone puts one first with the mouse; by: noted by start_research. */ hand?: { at: number; name: string; by?: 'order' | 'own' }; /** Somebody queues one at the end. */ joins?: { at: number; name: string }; minutes?: number; busy?: string[]; fail?: string; dark?: boolean; unseen?: boolean; /** No lab seen inside, the chests are. */ noLab?: boolean; /** What lies about does not reach the labs. */ apart?: boolean; restart?: number };
/** Plays the game with four agents; the labs use a pack of each kind for a unit as far as they are there. */
async function play(g: Game) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-')), T0 = 1_000_000_000, queue = [...g.queue], lying: Record<string, number> = { ...g.stock }, units: Record<string, number> = {}, done: string[] = [];
  const puts: { at: number; by: string; name: string; second?: string }[] = [], jobs: string[] = [], keeps: string[][] = [];
  let t = T0, idle = 0, acting = 0, most = 0;
  const of = (n: string) => g.topics.find((x) => x.name === n)!, current = () => (queue[0] ? { name: queue[0], progress: (units[queue[0]] ?? 0) / of(queue[0]).units } : null);
  const view = (): ResearchView => ({ current: current(), queue: [...queue], researched: [...done], by_action: [], available: g.topics.filter((x) => !done.includes(x.name)) });
  const agent = (name: string) => {
    const board = new Board(dir, { now: () => t });
    return researchDuty({ now: () => t, glance: async () => current(), view: async () => view(), goals: async () => [], labs: async () => LABS, packs: async () => Object.keys(g.rates(t - T0)), rates: async () => g.rates(t - T0),
      stock: async () => (g.unseen ? {} : { ...lying }), labsSeen: async () => !g.unseen && !g.noLab, claim: (ms) => board.claimResearch(name, ms), record: (f) => board.researchRecord(f), wishes: async () => ({ names: g.wishes ?? [], at: T0 + (g.wishAt ?? 0), ordered: [...(g.wishes ?? []), ...(g.ordered ?? [])] }), endless: (n) => !!g.endless?.includes(n), dark: async () => !!g.dark,
      maker: async (p) => (p === MIL ? 'assembling-machine-3 at 12, 40 makes it (item ingredient shortage)' : undefined),
      stuck: async (s) => { const due = await board.holdPack(name, s, SAY_AGAIN_MS); if (due) await board.message(name, 'all', s!.line); return due; },
      start: async (n, behind, keep) => {
        keeps.push(keep);
        if (g.busy?.includes(name)) return undefined;
        most = Math.max(most, ++acting); await new Promise((r) => setTimeout(r, 1)); acting--;
        if (done.includes(n)) return { ok: false, queue: [...queue], reason: 'already researched' };
        if (g.fail) return { ok: false, queue: [...queue], reason: g.fail };
        const rest = queue.filter((x) => x !== n && x !== behind);
        queue.splice(0, queue.length, n, ...(behind && queue.includes(behind) ? [behind] : []), ...rest);
        puts.push({ at: t - T0, by: name, name: n, ...(queue[1] ? { second: queue[1] } : {}) });
        return { ok: true, queue: [...queue] };
      } });
  };
  try {
    let team = AGENTS.map(agent);
    for (; t < T0 + (g.minutes ?? 60) * MIN; t += STEP) {
      if (t - T0 === g.restart) team = AGENTS.map(agent);
      if (g.joins?.name && t - T0 === g.joins.at) queue.push(g.joins.name);
      if (g.hand && t - T0 === g.hand.at) {
        queue.splice(0, queue.length, g.hand.name, ...queue.filter((x) => x !== g.hand!.name));
        const first: First = { name: g.hand.name, at: t, ...(g.hand.by ? { by: g.hand.by } : {}) };
        if (g.hand.by) await new Board(dir, { now: () => t }).researchRecord((r) => { r.first = first; });
      }
      for (const x of await Promise.all(team.map((d) => d.job()))) if (x) jobs.push(x);
      for (const [p, r] of Object.entries(g.rates(t - T0))) lying[p] = Math.min((lying[p] ?? 0) + (r * STEP) / MIN, 400);
      const head = queue[0]; if (!head) { idle += STEP; continue; }
      const needs = Object.keys(of(head).packs), full = (LABS * STEP) / 1000 / of(head).seconds, n = g.apart ? 0 : Math.min(full, ...needs.map((p) => lying[p] ?? 0));
      if (n < full / 2) idle += STEP;
      for (const p of needs) lying[p] = (lying[p] ?? 0) - n;
      units[head] = (units[head] ?? 0) + n;
      if (units[head]! >= of(head).units - 1e-6) { done.push(head); queue.shift(); }
    }
    const lines = (JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as { messages?: { text: string }[] }).messages?.map((m) => m.text) ?? [];
    return { puts, keeps, jobs, queue, done, units, idle, lines, most };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const made = (r: Record<string, number>) => () => ({ [RED]: 58, [GREEN]: 58, [BLUE]: 40, ...r });
const spaced = (p: { at: number }[]) => p.slice(1).every((x, i) => x.at - p[i]!.at >= CHANGE_MS);

test('the incident: production packs at 1 a minute, yellow ones in a chest: robots speed runs within 90 s, the other stands second, no model job', async (ctx) => {
  const g = await play({ topics: [inserter, robots, laser], queue: ['inserter-capacity-bonus-4', 'laser-weapons-damage-3'], rates: made({ [PURPLE]: 1, [YELLOW]: 20 }), stock: { [YELLOW]: 100 }, minutes: 9 });
  ctx.diagnostic(JSON.stringify(g.puts));
  assert.equal(g.puts[0]!.name, 'worker-robots-speed-4');
  assert.ok(g.puts[0]!.at <= SLOW_MS + 60_000, String(g.puts[0]!.at));
  assert.equal(g.puts[0]!.second, 'inserter-capacity-bonus-4');
  assert.deepEqual([g.puts.length, g.jobs.length, g.most], [1, 0, 1]);
});

test('the one that waits comes back when its packs last some minutes, not for a few; changes are 3 minutes apart; progress is kept', async (ctx) => {
  const g = await play({ topics: [{ ...laser, units: 5000 }, { ...plain, units: 9000 }], queue: ['laser-weapons-damage-3', 'braking-force-3'], rates: made({ [MIL]: 9 }), minutes: 120 });
  ctx.diagnostic(`changes ${g.puts.map((p) => `${p.name.slice(0, 5)} ${p.at / MIN}`).join(', ')}; idle ${g.idle / MIN} min`);
  const back = g.puts.findIndex((p) => p.name === 'laser-weapons-damage-3');
  assert.ok(back > 0 && g.puts[back]!.at - g.puts[back - 1]!.at >= 8 * MIN); // (29 - 9) a minute for 5 minutes are 100 packs: 11 minutes at 9 a minute
  assert.ok(g.puts.length <= 20 && spaced(g.puts), JSON.stringify(g.puts));
  assert.ok(g.units['laser-weapons-damage-3']! > 800, String(g.units['laser-weapons-damage-3'])); // of 1080 made
  assert.ok(g.idle < 20 * MIN, String(g.idle));
});

test('at one pack a minute it does not come back for single packs within the hour', async () => {
  const g = await play({ topics: [inserter, { ...plain, units: 9000 }], queue: ['inserter-capacity-bonus-4'], rates: made({ [PURPLE]: 1 }) });
  assert.deepEqual(g.puts.map((p) => p.name), ['braking-force-3']);
});

test('among those that can run the ordered one goes first; one without packs does not', async () => {
  const topics = [inserter, robots, plain, laser], queue = ['inserter-capacity-bonus-4', 'braking-force-3', 'worker-robots-speed-4', 'laser-weapons-damage-3'], rates = made({ [PURPLE]: 1, [YELLOW]: 40 });
  const first = async (wishes?: string[]) => (await play({ topics, queue, rates, minutes: 4, ...(wishes ? { wishes } : {}) })).puts[0]!.name;
  assert.equal(await first(), 'braking-force-3');
  assert.equal(await first(['worker-robots-speed-4']), 'worker-robots-speed-4');
  assert.equal(await first(['laser-weapons-damage-3', 'worker-robots-speed-4']), 'worker-robots-speed-4');
});

test('an order whose packs come goes ahead of what another agent put first, although the labs work', async () => {
  const g = await play({ topics: [robots, laser], queue: ['worker-robots-speed-4', 'laser-weapons-damage-3'], rates: made({ [YELLOW]: 40, [MIL]: 40 }), wishes: ['laser-weapons-damage-3'], minutes: 12 });
  assert.deepEqual(g.puts.map((p) => p.name), ['laser-weapons-damage-3']);
  // the same after a standstill
  const h = await play({ topics: [inserter, robots, laser], queue: ['inserter-capacity-bonus-4', 'worker-robots-speed-4', 'laser-weapons-damage-3'], rates: (ms) => made({ [YELLOW]: 40, [MIL]: ms > 5 * MIN ? 40 : 0 })(), wishes: ['laser-weapons-damage-3'], minutes: 10 });
  assert.deepEqual(h.puts.map((p) => p.name), ['worker-robots-speed-4', 'laser-weapons-damage-3']);
});

test('nothing can run: one line in 20 minutes that names the pack and the machine that makes it, no change', async () => {
  const g = await play({ topics: [laser, tech('b', 10, [RED, MIL])], queue: ['laser-weapons-damage-3', 'b'], rates: made({}) });
  assert.equal(g.puts.length, 0);
  assert.equal(g.jobs.length, 0);
  assert.ok(g.lines.length >= 2 && g.lines.length <= 3, String(g.lines.length));
  assert.match(g.lines[0]!, /laser-weapons-damage-3 stands and nothing queued can run: no military science packs made lately or in stock, make them; assembling-machine-3 at 12, 40 makes it \(item ingredient shortage\)/);
});

test('nothing can run although every pack trickles in: the line names the pack the standing one is shortest of', async () => {
  const g = await play({ topics: [laser, robots], queue: ['laser-weapons-damage-3', 'worker-robots-speed-4'], rates: () => ({ [RED]: 58, [GREEN]: 58, [BLUE]: 0.3, [YELLOW]: 0.3, [MIL]: 0.1 }), minutes: 10 });
  assert.equal(g.puts.length, 0);
  assert.equal(g.lines.length, 1);
  assert.match(g.lines[0]!, /too few military science packs are made, make more; assembling-machine-3 at 12, 40 makes it/);
});

test('a busy agent leaves it to another; without power nobody acts; a failing hand is tried every 3 minutes and the model gets the job', async () => {
  const base = { topics: [inserter, plain, laser], queue: ['inserter-capacity-bonus-4', 'laser-weapons-damage-3'], rates: made({ [PURPLE]: 0 }), minutes: 12 };
  const g = await play({ ...base, busy: AGENTS.slice(0, 3) });
  assert.deepEqual(g.puts.map((p) => p.by), ['jo']);
  assert.equal((await play({ ...base, dark: true })).puts.length, 0);
  const f = await play({ ...base, fail: 'research screen did not open' });
  assert.ok(f.jobs.length >= 2 && f.jobs.length <= 4, String(f.jobs.length));
  assert.match(f.jobs[0]!, /first: true/);
});

test('what waits and the 3 minutes survive a restart', async () => {
  const g = await play({ topics: [{ ...laser, units: 5000 }, { ...plain, units: 9000 }], queue: ['laser-weapons-damage-3', 'braking-force-3'], rates: made({ [MIL]: 9 }), minutes: 20, restart: 2 * MIN });
  assert.deepEqual(g.puts.map((p) => p.name).slice(0, 2), ['braking-force-3', 'laser-weapons-damage-3']);
  assert.ok(spaced(g.puts));
});

test('nobody has looked inside a lab: a technology without the scarce pack is tried', async () => {
  const g = await play({ topics: [inserter, plain], queue: ['inserter-capacity-bonus-4'], rates: () => ({ [RED]: 0, [GREEN]: 0, [BLUE]: 0, [PURPLE]: 0 }), stock: { [RED]: 300, [GREEN]: 300, [BLUE]: 300 }, noLab: true, minutes: 5 });
  assert.equal(g.puts[0]?.name, 'braking-force-3');
});

// 2026-12-25: 29 labs, red and green made at 0 (chests full), nobody had opened a lab, no production pack made.
const explosives = tech('stronger-explosives-3', 1000, [RED, GREEN, MIL, BLUE]), braking = tech('braking-force-3', 250, [RED, GREEN, BLUE, PURPLE]);
const speed: Tech = { ...tech('laser-shooting-speed-3', 200, [RED, GREEN, MIL, BLUE]), progress: 0.68 }, research5 = tech('research-speed-5', 500, [RED, GREEN, BLUE, PURPLE]);

test('the incident: nothing with production packs is put first when none lie anywhere and none are made', async () => {
  for (const first of [explosives, speed]) {
    const g = await play({ topics: [explosives, braking, speed, research5], queue: [first.name, ...[braking, explosives, speed, research5].map((t) => t.name).filter((n) => n !== first.name)],
      rates: () => ({ [RED]: 0, [GREEN]: 0, [BLUE]: 12, [MIL]: 0, [PURPLE]: 0 }), stock: { [RED]: 34000, [GREEN]: 26000, [BLUE]: 5100 }, unseen: true, minutes: 10 });
    assert.deepEqual(g.puts, []);
  }
});

test('no lab seen and no military pack anywhere: nothing that needs military is tried', () => {
  const all = tech('x', 200, [RED, GREEN, BLUE, PURPLE, MIL]);
  const pick = (stock: Record<string, number>) => standIn({ view: { available: [all, laser], queue: [all.name] }, current: all.name, supply: { made: {}, stock }, now: 0, labs: LABS, known: [RED, GREEN, BLUE, PURPLE, MIL], queueMax: 7 })?.name;
  assert.equal(pick({ [RED]: 300, [GREEN]: 300, [BLUE]: 300 }), undefined);
  assert.equal(pick({ [RED]: 300, [GREEN]: 300, [BLUE]: 300, [MIL]: 1 }), laser.name);
});

test('no lab seen, nothing can run: a line also when no pack or several are nowhere', async () => {
  const today = { rates: () => ({ [RED]: 0, [GREEN]: 0, [BLUE]: 0, [MIL]: 0, [PURPLE]: 0, [YELLOW]: 0 }), stock: { [RED]: 34000, [GREEN]: 26000, [BLUE]: 5100, [MIL]: 160 }, noLab: true, apart: true };
  const none = await play({ ...today, topics: [explosives], queue: [explosives.name] });
  assert.equal(none.puts.length, 0);
  assert.ok(none.lines.length >= 2 && none.lines.length <= 3, String(none.lines.length));
  assert.match(none.lines[0]!, /stronger-explosives-3 stands and nothing queued can run: too few military science packs are made, make more/);
  const both = tech('x', 200, [RED, GREEN, BLUE, PURPLE, YELLOW]);
  const several = await play({ ...today, topics: [both], queue: [both.name] });
  assert.ok(several.lines.length >= 2 && several.lines.length <= 3, String(several.lines.length));
  assert.match(several.lines[0]!, /x stands and nothing queued can run: no production or utility science packs made lately or in stock, make them/);
});

test('the pack named short is one the labs lack, not one whose chests were not seen', () => {
  const s = { made: { [RED]: 0, [GREEN]: 0, [BLUE]: 12, [MIL]: 0 }, stock: { [MIL]: 160 } };
  assert.equal(scarcest(explosives, s, { [RED]: 1, [GREEN]: 1, [BLUE]: 1, [MIL]: 0 }), MIL);
  // and with the chests seen, the full ones are not short
  assert.equal(scarcest(explosives, { made: s.made, stock: { [RED]: 34000, [GREEN]: 26000, [BLUE]: 5100, [MIL]: 160 } }), MIL);
});

test('among those that can run the one far done goes first, also behind another in the queue; one that cannot run does not', () => {
  const other = tech('braking-force-2', 250, [RED, GREEN]);
  const view = { available: [explosives, other, speed], queue: [explosives.name, other.name, speed.name] };
  const pick = (mil: number) => standIn({ view, current: explosives.name, supply: { made: {}, stock: { [RED]: 34000, [GREEN]: 26000, [BLUE]: 5100, [MIL]: mil } }, now: 0, labs: LABS, queueMax: 7 })?.name;
  assert.equal(pick(160), speed.name);
  assert.equal(pick(0), other.name);
});

test('enough: at the boundary of 5 minutes of work, and at three quarters made', () => {
  const t = tech('x', 100, [MIL]); // 10 labs of 60 s: 10 a minute
  const s = (m: number, lies: number) => ({ made: { [MIL]: m }, stock: { [MIL]: lies } });
  assert.equal(enough(t, s(0, 10 * WORK_MIN), 0, { labs: 10 }), true);
  assert.equal(enough(t, s(0, 10 * WORK_MIN - 1), 0, { labs: 10 }), false);
  assert.equal(enough(t, s(7.5, 0), 0, { labs: 10 }), true);
  assert.equal(enough(t, s(7.4, 0), 0, { labs: 10 }), false);
  // what lay about when it stood still does not count again
  assert.equal(enough(t, s(0, 80), MIN, { labs: 10, stood: { ...standsOn(t, s(0, 5), 0, 10), had: { [MIL]: 80 } } }), false);
});

test('a full queue: what stands in it goes first, nothing is taken out for another', () => {
  const queue = ['inserter-capacity-bonus-4', 'a', 'b', 'c', 'd', 'e', 'worker-robots-speed-4'];
  const best = standIn({ view: { available: [inserter, plain, robots], queue }, current: 'inserter-capacity-bonus-4', supply: { made: made({ [YELLOW]: 20 })(), stock: {} }, now: 0, labs: LABS, queueMax: 7 });
  assert.equal(best?.name, 'worker-robots-speed-4');
});

test('the note while the current one waits for packs too: the one that will run is named; under one pack a minute is lacking also with one lab', async () => {
  const view: ResearchView = { current: { name: laser.name, progress: 0 }, queue: [laser.name], researched: [], by_action: [], available: [laser, inserter, robots] };
  const tool = withResearchWish(new ToolRegistry().add({ name: 'start_research', run: async () => ({ ok: true, current: view.current, queue: [laser.name, inserter.name], packs: { [inserter.name]: Object.keys(inserter.packs) } }) } as never),
    { agent: 'pax', orders: async () => [], wishes: async () => ({ names: [], at: 0, ordered: [] }), note: async () => {}, view: () => view, supply: async () => ({ made: { [PURPLE]: 0.4, [MIL]: 0.4 }, stock: { [RED]: 40, [GREEN]: 40, [BLUE]: 40, [YELLOW]: 100 } }), labs: async () => 1, queueMax: 7 }).get('start_research')!;
  assert.equal((await tool.run({} as never, { names: [inserter.name], first: false }) as { note?: string }).note, 'inserter-capacity-bonus-4 lacks science packs now: production (0 seen in the last 30 minutes, 0.4 a minute made); when the labs stand still, worker-robots-speed-4 is put first by itself and runs meanwhile. It comes back to first place by itself when its packs suffice.');
});

const KNOWN = ['laser-weapons-damage-3', 'laser-weapons-damage-30', 'logistics', 'worker-robots-speed-4', 'braking-force-3'];
test('names in an order: by the game name, with spaces when known, a single word only after research; not what it denies or puts off', () => {
  const is = (text: string, want: string[]) => assert.deepEqual(namedIn(text, KNOWN), want, text);
  is('NOW mike: research Laser weapons damage 3 first, then worker-robots-speed-4.', ['laser-weapons-damage-3', 'worker-robots-speed-4']);
  is('do not research worker-robots-speed-4; build logistics at the north', []);
  is('research logistics', ['logistics']);
  is('NOW: pause worker-robots-speed-4', []);
  is('pause worker-robots-speed-4 and research laser-weapons-damage-3', ['laser-weapons-damage-3']);
  is('research laser-weapons-damage-3 instead of worker-robots-speed-4', ['laser-weapons-damage-3']);
  is('instead of worker robots speed 4 research laser weapons damage 3', ['laser-weapons-damage-3']);
  is('worker-robots-speed-4 can wait, research braking-force-3', ['braking-force-3']);
  is('put worker-robots-speed-4 on hold', []);
});

test('an order that only speaks of research makes no wish of what the agent chose; one that asks for it does', () => {
  const called = ['laser-weapons-damage-3'];
  for (const x of ['NOW pax: bring packs so that research runs', 'NOW: bring military packs to the labs, research stands still', 'NOW pax: build 4 labs at 3, 4', 'NOW pax: pause worker-robots-speed-4', 'NOW pax: research braking-force-3']) assert.deepEqual(meant(x, called, KNOWN), [], x);
  for (const x of ['NOW pax: laser damage research first', 'NOW pax: research the laser damage', 'NOW pax: research laser-weapons-damage-3']) assert.deepEqual(meant(x, called, KNOWN), called, x);
  assert.equal(asksResearch('bring packs so that research runs'), false);
});

test('a wish lives as long as its order: not when it is closed, researched, or a later one names another', () => {
  const o1: Order = { id: 'p1', at: 10, text: 'NOW pax: laser damage research first' }, o2: Order = { id: 'p2', at: 30, text: 'research worker-robots-speed-4' }, o3: Order = { id: 'p3', at: 40, text: 'bring iron-plate to the labs' };
  const w: Wish = { names: ['laser-weapons-damage-3'], by: 'pax', at: 20, order: 'p1' };
  assert.deepEqual(wished([o1], w, KNOWN), { names: ['laser-weapons-damage-3'], at: 10, ordered: ['laser-weapons-damage-3'] });
  assert.deepEqual(wished([], w, KNOWN), { names: [], at: 0, ordered: [] });
  assert.deepEqual(wished([o1], w, KNOWN, ['laser-weapons-damage-3']).names, []);
  const later = wished([o1, o2, o3], w, KNOWN); // iron-plate is no technology
  assert.deepEqual([later.names, later.at], [['worker-robots-speed-4'], 30]);
  assert.deepEqual([...later.ordered].sort(), ['laser-weapons-damage-3', 'worker-robots-speed-4']); // still never taken out of a full queue
  assert.deepEqual(wished([o1], { names: w.names, by: 'pax', at: 20 } as Wish, KNOWN).names, []); // a record of before
});

test('queued ones that can run go before one nobody queued, an endless one comes last; unrounded shares decide', () => {
  const mining = tech('mining-productivity-3', 1000, [RED, GREEN]), a = tech('a', 100, [RED, YELLOW]), b = tech('b', 100, [RED, PURPLE]);
  const pick = (available: Tech[], queue: string[], m: Record<string, number>) => standIn({ view: { available: [laser, ...available], queue: [laser.name, ...queue] }, current: laser.name, supply: { made: { [RED]: 60, [GREEN]: 60, [BLUE]: 60, ...m }, stock: {} }, now: 0, labs: LABS, queueMax: 7, endless: (n) => n === mining.name })?.name;
  assert.equal(pick([mining, robots], [robots.name], { [YELLOW]: 15 }), robots.name); // half of the labs against all of them
  assert.equal(pick([mining, plain], [], {}), plain.name);
  assert.equal(pick([mining, plain], [mining.name], {}), mining.name); // queued by somebody
  assert.equal(pick([mining], [], {}), mining.name);
  assert.equal(pick([a, b], ['a', 'b'], { [YELLOW]: 1, [PURPLE]: 3 }), 'b');
});

test('one nobody queued only fills in: a queued one goes ahead of it as soon as its packs are there', async () => {
  const g = await play({ topics: [laser, { ...inserter, units: 9000 }, { ...plain, units: 9000 }], queue: [laser.name, inserter.name], rates: (ms) => made({ [PURPLE]: ms > 8 * MIN ? 40 : 0 })(), minutes: 20 });
  assert.deepEqual(g.puts.map((p) => p.name), [plain.name, inserter.name]);
});

const mining = tech('mining-productivity-3', 90_000, [RED, GREEN]), fills = { endless: [mining.name], minutes: 60 };
test('an endless one the duty put in yields to a queued one that can run, also when its turn comes after the one that came back is done', async () => {
  // the laser waits, mining fills in; the laser comes back (10 minutes after the switch at the earliest) and finishes; mining is next, before the queued inserter whose packs are plentiful by then
  const late = (ms: number) => made({ [PURPLE]: ms > 13 * MIN ? 40 : 0, [MIL]: ms > 6 * MIN ? 40 : 0 })();
  const g = await play({ topics: [laser, { ...inserter, units: 9000 }, mining], queue: [laser.name, inserter.name], rates: late, ...fills });
  assert.deepEqual(g.puts.map((p) => p.name), [mining.name, laser.name, inserter.name]);
  assert.deepEqual([g.done, g.queue[0]], [[laser.name], inserter.name]);
  // the one that came back is done between two glances
  const short = await play({ topics: [{ ...laser, units: 8 }, { ...inserter, units: 9000 }, mining], queue: [laser.name, inserter.name], rates: late, ...fills });
  assert.deepEqual(short.puts.map((p) => p.name), [mining.name, laser.name, inserter.name]);
  // also after a restart
  assert.equal((await play({ topics: [laser, { ...inserter, units: 9000 }, mining], queue: [laser.name, inserter.name], rates: late, ...fills, restart: 18 * MIN })).queue[0], inserter.name);
});

test('an endless one the duty put in yields to what is queued later; put first by hand it stays', async () => {
  const topics = [{ ...laser, units: 9000 }, { ...robots, units: 9000 }, mining], rates = made({ [YELLOW]: 40 });
  const g = await play({ topics, queue: [laser.name], rates, ...fills });
  assert.deepEqual(g.puts.map((p) => p.name), [robots.name]); // the finite one fills in first
  const h = await play({ topics: [topics[0]!, mining, { ...plain, packs: { [RED]: 1, [YELLOW]: 1 }, units: 9000 }], queue: [laser.name], rates: (ms) => made({ [YELLOW]: ms > 5 * MIN ? 40 : 0 })(), ...fills, joins: { at: 10 * MIN, name: plain.name } });
  assert.deepEqual(h.puts.map((p) => p.name), [mining.name, plain.name]);
  assert.ok(h.puts[1]!.at <= 10 * MIN + LOOK_MS + CHANGE_MS + MIN, String(h.puts[1]!.at / MIN));
  // the mouse puts it before the laser, which can run
  const m = await play({ topics: [laser, mining, { ...inserter, units: 9000 }].map((t) => ({ ...t, units: 90_000 })), queue: [laser.name, inserter.name], rates: (ms) => made({ [MIL]: ms > 6 * MIN ? 40 : 0 })(), ...fills, hand: { at: 20 * MIN, name: mining.name } });
  assert.deepEqual([m.puts.map((p) => p.name), m.queue[0]], [[mining.name, laser.name], mining.name]);
});

test('a full queue of which nothing can run: what is ordered or waits is kept; all kept: nothing is put into it', async () => {
  const names = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'], stuck = names.map((n) => tech(n, 100, [RED, MIL]));
  const g = await play({ topics: [...stuck, plain], queue: names, rates: made({}), ordered: ['l7'], minutes: 3 });
  assert.equal(g.puts[0]!.name, plain.name);
  assert.ok(g.keeps[0]!.includes('l7') && g.keeps[0]!.includes('l1'), String(g.keeps[0]));
  assert.equal((await play({ topics: [...stuck, plain], queue: names, rates: made({}), ordered: names, minutes: 3 })).puts.length, 0);
});

test('what was put first by hand or for an order stays while its packs are there; at a standstill another runs and it comes back', async () => {
  const long = [{ ...robots, units: 9000 }, { ...laser, units: 9000 }, { ...plain, units: 9000 }], queue = [robots.name, laser.name], all = made({ [YELLOW]: 40, [MIL]: 40 });
  for (const by of [undefined, 'order'] as const) {
    const g = await play({ topics: long, queue, rates: all, wishes: [robots.name], hand: { at: 5 * MIN, name: laser.name, ...(by ? { by } : {}) }, minutes: 25 });
    assert.deepEqual([g.puts, g.queue[0]], [[], laser.name], String(by));
  }
  // an order given later, and the own choice of an agent, give way
  assert.equal((await play({ topics: long, queue, rates: all, wishes: [robots.name], wishAt: 9 * MIN, hand: { at: 5 * MIN, name: laser.name }, minutes: 25 })).puts[0]?.name, robots.name);
  assert.equal((await play({ topics: long, queue, rates: all, wishes: [robots.name], hand: { at: 5 * MIN, name: laser.name, by: 'own' }, minutes: 25 })).puts[0]?.name, robots.name);
  const h = await play({ topics: [long[1]!, long[2]!], queue: [plain.name], rates: (ms) => made({ [MIL]: ms > 12 * MIN ? 40 : 0 })(), hand: { at: 5 * MIN, name: laser.name }, minutes: 25 });
  assert.deepEqual(h.puts.map((p) => p.name), [plain.name, laser.name]);
});

test('the turn of a queued one came by itself: an older order still goes ahead once its packs are there', async () => {
  const g = await play({ topics: [plain, { ...robots, units: 9000 }, laser], queue: [plain.name, robots.name, laser.name], rates: (ms) => made({ [YELLOW]: 40, [MIL]: ms > 15 * MIN ? 40 : 0 })(), wishes: [laser.name], minutes: 25 });
  assert.deepEqual([g.done, g.puts.map((p) => p.name)], [[plain.name, laser.name].slice(0, g.done.length), [laser.name]]);
});

test('start_research: another agent stays behind the order; the holder of the order sets the wish; the note names the packs and what runs', async () => {
  const calls: Record<string, unknown>[] = [], notes: Wish[] = [], firsts: (First | undefined)[] = [];
  const tool = (orders: Order[], wishes: string[]) => withResearchWish(new ToolRegistry().add({ name: 'start_research', run: async (_h: unknown, i: Record<string, unknown>) => {
    calls.push(i); return { ok: true, current: { name: 'worker-robots-speed-4', progress: 0 }, queue: ['worker-robots-speed-4', 'laser-weapons-damage-3', 'inserter-capacity-bonus-4'], packs: Object.fromEntries(Object.entries({ 'inserter-capacity-bonus-4': [RED, PURPLE], 'laser-weapons-damage-3': [RED, MIL] }).filter(([n]) => (i.names as string[]).includes(n))) };
  } } as never), { agent: 'pax', orders: async () => orders, wishes: async () => ({ names: wishes, at: wishes.length ? 1 : 0, ordered: wishes }), note: async (f, w) => { firsts.push(f); if (w) notes.push(w); }, view: () => undefined, supply: async () => ({ made: { [RED]: 50, [PURPLE]: 1 }, stock: { [MIL]: 2 } }), labs: async () => LABS, queueMax: 7, now: () => 5 }).get('start_research')!;
  const a = await tool([], ['laser-weapons-damage-3']).run({} as never, { names: ['inserter-capacity-bonus-4'], first: true }) as Record<string, unknown>;
  assert.deepEqual(calls[0], { names: ['inserter-capacity-bonus-4'], first: true, after: ['laser-weapons-damage-3'], keep: ['laser-weapons-damage-3'] });
  assert.equal(a.note, 'laser-weapons-damage-3 stays ahead: a human ordered it. inserter-capacity-bonus-4 lacks science packs now: production (0 seen in the last 30 minutes, 1 a minute made); worker-robots-speed-4 runs meanwhile. It comes back to first place by itself when its packs suffice.');
  assert.equal('packs' in a, false);
  assert.equal(notes.length, 0);
  await tool([{ id: 'p1', at: 2, text: 'NOW pax: laser damage research first' }], []).run({} as never, { names: ['laser-weapons-damage-3'], first: true });
  assert.equal('after' in calls[1]!, false);
  assert.deepEqual(notes, [{ names: ['laser-weapons-damage-3'], by: 'pax', at: 5, order: 'p1' }]);
  await tool([{ id: 'p2', at: 2, text: 'NOW pax: bring packs so that research runs' }], []).run({} as never, { names: ['laser-weapons-damage-3'], first: true });
  assert.equal(notes.length, 1);
  assert.equal(lackLine('x', [RED], { made: { [RED]: 50 }, stock: {} }, { labs: LABS }), undefined);
  assert.equal(lackLine('x', [RED], { made: {}, stock: {} }, { labs: LABS }), 'x lacks science packs now: automation (0 seen in the last 30 minutes, 0 a minute made); nothing else is known to have its packs: the labs wait if no lab holds them. It comes back to first place by itself when its packs suffice.');
});

/** One agent that has just started: the current research needs `lacks`, a teammate's look stands in the record. */
async function restarted(o: { current: Tech; next: Tech; rates: Record<string, number>; creep: number; store?: Record<string, number> }) {
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'order-')));
  let t = 1_000_000_000, progress = 0.5;
  const topics = [o.current, o.next], queue = [o.current.name, o.next.name], puts: string[] = [];
  await board.researchRecord((r) => { r.topics = topics; r.queue = queue; r.seen = t; });
  const duty = researchDuty({ now: () => t, record: (f) => board.researchRecord(f), glance: async () => ({ name: queue[0]!, progress }), goals: async () => [], packs: async () => Object.keys(o.rates), rates: async () => o.rates, labs: async () => LABS,
    view: async () => ({ current: { name: queue[0]!, progress }, queue: [...queue], researched: [], by_action: [], available: topics }),
    ...(o.store ? { store: async () => o.store! } : {}),
    start: async (name) => { puts.push(name); return { ok: true, queue: [name, ...queue.filter((n) => n !== name)] }; } });
  await duty.job();
  t += SLOW_MS; progress += o.creep / o.current.units;
  await duty.job();
  return puts;
}

test('a new process: one lab of 29 still working is a standstill, sized by the teammate look in the record', async () => {
  const shells = tech('artillery-shell-range-1', 2000, [RED, pack('metallurgic')]), steel = tech('steel-plate-productivity', 1500, [RED, PURPLE]);
  assert.deepEqual(await restarted({ current: shells, next: steel, rates: { [RED]: 75, [PURPLE]: 11 }, creep: 0.5 }), [steel.name]);
});

test('packs in store, made nowhere on this planet and seen in no lab, can run while the current one lacks its pack', async () => {
  const mining = tech('mining-productivity-3', 2000, [RED, PURPLE]), laser7 = tech('laser-weapons-damage-7', 2000, [RED, YELLOW]);
  assert.deepEqual(await restarted({ current: mining, next: laser7, rates: { [RED]: 75, [PURPLE]: 10 }, creep: 0, store: { [PURPLE]: 0, [YELLOW]: 1686 } }), [laser7.name]);
});
