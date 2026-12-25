// The duty puts first what the labs can work on, without a model: four agents on a real board file, labs that use packs, simulated minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { researchDuty, SAY_AGAIN_MS, SLOW_MS } from '../../src/research-duty.ts';
import { aboutResearch, CHANGE_MS, enough, lackLine, namedIn, standIn, standsOn, withResearchWish, WORK_MIN, type Wish } from '../../src/research-order.ts';
import { ToolRegistry } from '../../src/tools.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const pack = (c: string) => c + '-science-pack';
const [RED, GREEN, BLUE, YELLOW, PURPLE, MIL] = ['automation', 'logistic', 'chemical', 'utility', 'production', 'military'].map(pack) as [string, string, string, string, string, string];
const tech = (name: string, units: number, packs: string[], seconds = 60): Tech => ({ name, units, seconds, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const inserter = tech('inserter-capacity-bonus-4', 250, [RED, GREEN, BLUE, PURPLE]), robots = tech('worker-robots-speed-4', 250, [RED, GREEN, BLUE, YELLOW]);
const laser = tech('laser-weapons-damage-3', 200, [RED, GREEN, BLUE, MIL]), plain = tech('braking-force-3', 250, [RED, GREEN, BLUE]);
const MIN = 60_000, STEP = 10_000, LABS = 29, AGENTS = ['mike', 'pax', 'kit', 'jo'];

type Game = { topics: Tech[]; queue: string[]; rates: (ms: number) => Record<string, number>; stock?: Record<string, number>; wishes?: string[]; minutes?: number; busy?: string[]; fail?: string; dark?: boolean; unseen?: boolean; restart?: number };
/** Plays the game with four agents; the labs use a pack of each kind for a unit as far as they are there. */
async function play(g: Game) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-')), T0 = 1_000_000_000, queue = [...g.queue], lying: Record<string, number> = { ...g.stock }, units: Record<string, number> = {}, done: string[] = [];
  const puts: { at: number; by: string; name: string; second?: string }[] = [], jobs: string[] = [];
  let t = T0, idle = 0, acting = 0, most = 0;
  const of = (n: string) => g.topics.find((x) => x.name === n)!, current = () => (queue[0] ? { name: queue[0], progress: (units[queue[0]] ?? 0) / of(queue[0]).units } : null);
  const view = (): ResearchView => ({ current: current(), queue: [...queue], researched: [...done], by_action: [], available: g.topics.filter((x) => !done.includes(x.name)) });
  const agent = (name: string) => {
    const board = new Board(dir, { now: () => t });
    return researchDuty({ now: () => t, glance: async () => current(), view: async () => view(), goals: async () => [], labs: async () => LABS, packs: async () => Object.keys(g.rates(t - T0)), rates: async () => g.rates(t - T0),
      stock: async () => (g.unseen ? {} : { ...lying }), labsSeen: async () => !g.unseen, claim: (ms) => board.claimResearch(name, ms), record: (f) => board.researchRecord(f), wishes: async () => g.wishes ?? [], dark: async () => !!g.dark,
      maker: async (p) => (p === MIL ? 'assembling-machine-3 at 12, 40 makes it (item ingredient shortage)' : undefined),
      stuck: async (s) => { const due = await board.holdPack(name, s, SAY_AGAIN_MS); if (due) await board.message(name, 'all', s!.line); return due; },
      start: async (n, behind) => {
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
      for (const x of await Promise.all(team.map((d) => d.job()))) if (x) jobs.push(x);
      for (const [p, r] of Object.entries(g.rates(t - T0))) lying[p] = Math.min((lying[p] ?? 0) + (r * STEP) / MIN, 400);
      const head = queue[0]; if (!head) { idle += STEP; continue; }
      const needs = Object.keys(of(head).packs), full = (LABS * STEP) / 1000 / of(head).seconds, n = Math.min(full, ...needs.map((p) => lying[p] ?? 0));
      if (n < full / 2) idle += STEP;
      for (const p of needs) lying[p] = (lying[p] ?? 0) - n;
      units[head] = (units[head] ?? 0) + n;
      if (units[head]! >= of(head).units - 1e-6) { done.push(head); queue.shift(); }
    }
    const lines = (JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')) as { messages?: { text: string }[] }).messages?.map((m) => m.text) ?? [];
    return { puts, jobs, queue, done, units, idle, lines, most };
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
  assert.match(g.lines[0]!, /no military science packs made lately or in stock, make them; assembling-machine-3 at 12, 40 makes it \(item ingredient shortage\)/);
});

test('nothing can run although every pack trickles in: the line names the pack most of them are short of', async () => {
  const g = await play({ topics: [laser, robots], queue: ['laser-weapons-damage-3', 'worker-robots-speed-4'], rates: () => ({ [RED]: 58, [GREEN]: 58, [BLUE]: 0.3, [YELLOW]: 0.3, [MIL]: 0.1 }), minutes: 10 });
  assert.equal(g.puts.length, 0);
  assert.equal(g.lines.length, 1);
  assert.match(g.lines[0]!, /too few chemical science packs are made, make more; no machine that makes chemical packs is known/);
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
  const g = await play({ topics: [inserter, plain], queue: ['inserter-capacity-bonus-4'], rates: () => ({ [RED]: 0, [GREEN]: 0, [BLUE]: 0, [PURPLE]: 0 }), stock: { [RED]: 300, [GREEN]: 300, [BLUE]: 300 }, unseen: true, minutes: 5 });
  assert.equal(g.puts[0]?.name, 'braking-force-3');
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
    { agent: 'pax', orders: async () => [], wishes: async () => [], note: async () => {}, view: () => view, supply: async () => ({ made: { [PURPLE]: 0.4, [MIL]: 0.4 }, stock: { [RED]: 40, [GREEN]: 40, [BLUE]: 40, [YELLOW]: 100 } }), labs: async () => 1, queueMax: 7 }).get('start_research')!;
  assert.equal((await tool.run({} as never, { names: [inserter.name], first: false }) as { note?: string }).note, 'inserter-capacity-bonus-4 lacks science packs now: production (0 seen, 0.4 a minute made); when the labs stand still, worker-robots-speed-4 is put first by itself and runs meanwhile. It comes back to first place by itself when its packs suffice.');
});

test('names in an order: by the game name, with spaces when known, not after "not", a single word only after research', () => {
  const known = ['laser-weapons-damage-3', 'laser-weapons-damage-30', 'logistics', 'worker-robots-speed-4'];
  assert.deepEqual(namedIn('NOW mike: research Laser weapons damage 3 first, then worker-robots-speed-4.', known), ['laser-weapons-damage-3', 'worker-robots-speed-4']);
  assert.deepEqual(namedIn('do not research worker-robots-speed-4; build logistics at the north', known), []);
  assert.deepEqual(namedIn('research logistics', known), ['logistics']);
  assert.equal(aboutResearch('NOW mike: laser damage research first', known), true);
  assert.equal(aboutResearch('NOW mike: build 4 labs at 3, 4', known), false);
});

test('start_research: another agent stays behind the order; the holder of the order sets the wish; the note names the packs and what runs', async () => {
  const calls: Record<string, unknown>[] = [], notes: Wish[] = [];
  const tool = (orders: string[], wishes: string[]) => withResearchWish(new ToolRegistry().add({ name: 'start_research', run: async (_h: unknown, i: Record<string, unknown>) => {
    calls.push(i); return { ok: true, current: { name: 'worker-robots-speed-4', progress: 0 }, queue: ['worker-robots-speed-4', 'laser-weapons-damage-3', 'inserter-capacity-bonus-4'], packs: { 'inserter-capacity-bonus-4': [RED, PURPLE], 'laser-weapons-damage-3': [RED, MIL] } };
  } } as never), { agent: 'pax', orders: async () => orders, wishes: async () => wishes, note: async (w) => { notes.push(w); }, view: () => undefined, supply: async () => ({ made: { [RED]: 50, [PURPLE]: 1 }, stock: { [MIL]: 2 } }), labs: async () => LABS, queueMax: 7, now: () => 5 }).get('start_research')!;
  const a = await tool([], ['laser-weapons-damage-3']).run({} as never, { names: ['inserter-capacity-bonus-4'], first: true }) as Record<string, unknown>;
  assert.deepEqual(calls[0], { names: ['inserter-capacity-bonus-4'], first: true, after: ['laser-weapons-damage-3'] });
  assert.equal(a.note, 'laser-weapons-damage-3 stays ahead: a human ordered it. inserter-capacity-bonus-4 lacks science packs now: production (0 seen, 1 a minute made); worker-robots-speed-4 runs meanwhile. It comes back to first place by itself when its packs suffice.');
  assert.equal('packs' in a, false);
  assert.equal(notes.length, 0);
  await tool(['NOW pax: laser damage research first'], []).run({} as never, { names: ['laser-weapons-damage-3'], first: true });
  assert.equal('after' in calls[1]!, false);
  assert.deepEqual([notes.length, notes[0]!.by, notes[0]!.at, notes[0]!.names.includes('laser-weapons-damage-3')], [1, 'pax', 5, true]);
  assert.equal(lackLine('x', [RED], { made: { [RED]: 50 }, stock: {} }, { labs: LABS }), undefined);
});
