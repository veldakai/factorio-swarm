// A seeded simulation of the charter driver: a random charter, one or two agents on one real board, a scripted model with varied results and a world that
// drifts. Time is simulated: a wait and a model turn take game time, the clock moves when every agent waits. It records what a test checks.
import { memDir } from './mem-disk.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../../../rig/src/memory.ts';
import { Board } from '../../src/board.ts';
import { BUDGET_WAIT_MS, runCharter, type CharterResult } from '../../src/driver.ts';
import type { Charter, Goal } from '../../src/goals.ts';
import { Team, unitsOf, unitText } from '../../src/team.ts';
import { createTracer, type SpanRecord } from '../../src/trace.ts';

export type Rng = () => number;
/** A small seeded generator: the same text gives the same numbers. */
export function rngOf(seed: string): Rng {
  let a = 0;
  for (const c of seed) a = Math.imul(a ^ c.charCodeAt(0), 2654435761) >>> 0;
  a ||= 1;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

const DRILL = 'burner-mining-drill', ITEMS = ['wood', 'stone', 'iron-plate'];
const CHECKS: ((r: Rng) => { check: Goal['check']; sustainMinutes?: number })[] = [
  (r) => ({ check: { kind: 'state', is: 'inventory_at_least', item: pick(r, ITEMS), count: 2 } }),
  (r) => ({ check: { kind: 'state', is: 'seen_at_least', entity: pick(r, ['stone-furnace', 'offshore-pump', 'lab']), count: 1 } }),
  () => ({ check: { kind: 'state', is: 'output_into', entity: DRILL, into: ['stone-furnace'], count: 1 } }),
  () => ({ check: { kind: 'state', is: 'on_resource', entity: DRILL, resource: 'iron-ore', count: 1 } }),
  () => ({ check: { kind: 'state', is: 'has_fuel', entity: DRILL, count: 1, min: 2 } }),
  () => ({ check: { kind: 'state', is: 'has_fuel', entity: DRILL, count: 1 }, sustainMinutes: 2 }),
  () => ({ check: { kind: 'state', is: 'holds_item', entity: 'wooden-chest', item: 'coal', min: 5, count: 1 } }),
  () => ({ check: { kind: 'state', is: 'working_count', entity: DRILL, count: 1 }, sustainMinutes: 2 }),
  (r) => ({ check: { kind: 'state', is: 'research', tech: 'automation', state: pick(r, ['started', 'done']) } as Goal['check'] }),
  () => ({ check: { kind: 'state', is: 'machine_status', entity: 'lab', status: 'working' } }),
  () => ({ check: { kind: 'rate', item: 'iron-plate', perMinute: 10, windowMinutes: 1 } }),
];
/** Up to four parts of up to three goals, one goal in five marked later; half of the charters have a next stage. */
export function randomCharter(r: Rng): Charter {
  const parts = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, p): Goal => ({ id: `p${p}`, title: `Part ${p}`, kind: 'milestone',
    children: Array.from({ length: 1 + Math.floor(r() * 3) }, (_, i): Goal => ({ id: `g${p}-${i}`, title: `Goal ${p}.${i}`, kind: 'task', ...pick(r, CHECKS)(r), ...(r() < 0.2 ? { later: 'not yet' } : {}) })) }));
  return { name: 'sim-one', version: 1, text: 'Simulated.', profile: {}, goals: r() < 0.5 ? [{ id: 'root', title: 'Root', kind: 'milestone', children: parts }] : parts, ...(r() < 0.5 ? { next: 'sim-two' } : {}) };
}
export const leavesOf = (gs: Goal[]): Goal[] => gs.flatMap((g) => (g.children ? leavesOf(g.children) : [g]));

export type SimOptions = {
  seed: string; names: string[]; minutes: number; team: boolean; stay: boolean;
  charter?: Charter;
  /** Nothing holds, nothing the model does has an effect, and nobody writes. */
  hopeless?: boolean;
};
export type SimTurn = { atS: number; endS: number; prompt: string; goal?: string; /** Why the task was stopped. */ stop?: string };
/** A wait of the driver: one sleep. idle: no goal it could take was untried or unclaimed. */
export type SimAgent = {
  name: string; turns: SimTurn[]; out?: CharterResult; endS: number; spans: SpanRecord[]; said: string[];
  /** Seconds from a chat line, or from the end of the turn it came in, to the next turn. */
  chatS: number[];
  /** Waits while a goal nobody ever tried was open for this agent, or a unit it may take stood open on the board. */
  idleWithWork: string[];
};
export type SimResult = { charter: Charter; agents: SimAgent[]; /** What the clock saw: too many reads of it without time passing. */ spin?: string };

// Removed when the process ends, not after each run: what a killed run had in flight may still write.
const ROOT = memDir('driver-sim-');
process.once('exit', () => fs.rmSync(ROOT, { recursive: true, force: true }));
let runs = 0;

/** No loop of the driver reads the clock this often while no time passes. */
const SPIN_READS = 1500;

export async function simulate(t: { mock: { method: any } }, o: SimOptions): Promise<SimResult> {
  const r = rngOf(o.seed), charter = o.charter ?? randomCharter(r), leaves = leavesOf(charter.goals), units = unitsOf(charter);
  const dir = path.join(ROOT, String(++runs)), start = 1_800_000_000_000, ac = new AbortController();
  let ms = 0, reads = 0, live = o.names.length, order = 0, spin: string | undefined, waiting: { at: number; n: number; wake: () => void }[] = [];
  const clock = t.mock.method(Date, 'now', () => start + ms), tickNow = () => 100_000 + Math.round((ms * 60) / 1000);
  const board = new Board(dir);
  const wakeAll = () => { const all = waiting; waiting = []; for (const w of all) w.wake(); };
  const advance = () => {
    if (!waiting.length || waiting.length < live) return;
    waiting.sort((a, b) => a.at - b.at || a.n - b.n);
    const next = waiting.shift()!;
    if (next.at > ms) { ms = next.at; reads = 0; }
    if (ms >= o.minutes * 60_000 && !ac.signal.aborted) { ac.abort(new Error('time is up')); wakeAll(); }
    next.wake();
  };
  const pass = (d: number) => new Promise<void>((wake) => { waiting.push({ at: ms + Math.max(d, 1), n: order++, wake }); if (ac.signal.aborted) wakeAll(); else advance(); });

  const truth = new Set(o.hopeless ? [] : leaves.filter(() => r() < 0.3).map((g) => g.id)); // what holds in the world
  const chance = new Map(leaves.map((g) => [g.id, o.hopeless || r() < 0.25 ? 0 : 0.5])); // a quarter of the goals cannot be done
  const tried = new Set<string>(), openSince = new Map<string, number>();
  const agents = o.names.map((name): SimAgent => ({ name, turns: [], endS: 0, spans: [], said: [], chatS: [], idleWithWork: [] }));

  await Promise.all(agents.map(async (a) => {
    const memory = new Memory(), rnd = rngOf(o.seed + a.name), bag: Record<string, number> = {}, done = new Set<string>();
    let chatAt: number | undefined, down = false;
    const look = (g: Goal): void => {
      const c = g.check!, holds = truth.has(g.id), now = { tick: tickNow(), wall: Date.now() }, x = 5 + leaves.indexOf(g) * 6, position = { x, y: 5 };
      if (c.kind === 'rate') {
        const rows = [{ item: c.item, produced: holds ? 12 : 3 }], had = memory.recall<{ tick: number }[]>('production_1m', 'history', { tick: 0, wall: 0 })?.value ?? [];
        memory.remember('production_1m', 'me', { rows }, now); memory.remember('production_1m', 'history', [...had, { tick: now.tick, rows }].slice(-60), now);
      } else if (c.kind !== 'state') return;
      else if (c.is === 'inventory_at_least') memory.remember('inventory', 'me', Object.entries(bag).filter(([, n]) => n > 0).map(([item, count]) => ({ name: item, count })), now);
      else if (c.is === 'research') memory.remember('technologies', 'me', { current: holds && c.state === 'started' ? { name: c.tech } : null, queue: [], researched: holds && c.state === 'done' ? [c.tech] : [], available: [] }, now);
      else if (c.is === 'seen_at_least') memory.remember('around', `me${x}`, { rect: { left_top: { x: x - 2.5, y: 0 }, right_bottom: { x: x + 2.5, y: 10 } }, entities: holds ? [{ name: [c.entity].flat()[0]!, position }] : [] }, now);
      else if (c.is === 'holds_item') memory.remember('at', g.id, { name: 'wooden-chest', type: 'container', position, contents: holds ? [{ name: 'coal', count: 20 }] : [] }, now);
      else if (c.is === 'machine_status') memory.remember('at', g.id, { name: 'lab', type: 'lab', position, status: holds ? 'working' : 'no_power' }, now);
      else memory.remember('at', g.id, { name: DRILL, type: 'mining-drill', position, status: holds ? 'working' : 'no_fuel', fuel: holds ? [{ name: 'coal', count: 5 }] : [], ...(holds ? { drop_target: { name: 'stone-furnace', position }, mining_target: { name: 'iron-ore' } } : {}) }, now);
    };
    const act = (g: Goal): void => {
      if (rnd() >= chance.get(g.id)!) return;
      if (g.check?.kind === 'state' && g.check.is === 'inventory_at_least') bag[g.check.item] = 3; else truth.add(g.id);
    };
    /** What this agent could take while it stands: solo a goal never tried, in a team a unit open on the board for longer than one wait. */
    const workLeft = async (): Promise<void> => {
      if (down) return;
      if (!o.team) { for (const g of leaves) if (!g.later && !tried.has(g.id) && !done.has(g.id)) a.idleWithWork.push(`${Math.round(ms / 1000)} s: ${g.id}`); return; }
      const tasks = await board.allTasks(a.name), of = (u: typeof units[number]) => tasks.find((x) => x.goal === unitText(u));
      const built = units.filter((u) => u.mode === 'build').every((u) => ['done', 'failed'].includes(of(u)?.state ?? ''));
      for (const u of units) {
        const free = of(u)?.state === 'open' && (u.mode === 'build' || built), key = `${a.name} ${u.id}`;
        if (!free) openSince.delete(key); else if (ms - (openSince.get(key) ?? openSince.set(key, ms).get(key)!) > 35_000) a.idleWithWork.push(`${Math.round(ms / 1000)} s: ${u.id}`);
      }
    };
    const chat = async () => { if (!o.hopeless && chatAt === undefined && rnd() < 0.004) chatAt = ms; return chatAt !== undefined; };
    a.out = await runCharter({
      agent: a.name, charter, memory, events: [], tracer: createTracer({ sink: (s) => a.spans.push(s) }), signal: ac.signal,
      clock: { tick: async () => { if (++reads > SPIN_READS && !ac.signal.aborted) { spin = `${a.name} at ${Math.round(ms / 1000)} s`; ac.abort(new Error('spin')); wakeAll(); } return tickNow(); } },
      sleep: async (d) => { if (o.stay) await workLeft(); await pass(d); },
      onLatch: (s) => { for (const [id, e] of Object.entries(s.goals)) if (e.done) done.add(id); },
      ...(o.team ? { team: new Team({ board, agent: a.name, charter, memory }) } : {}),
      ...(o.stay ? { stay: { chatWaiting: chat, chatUrgent: async () => false, settle: async () => {}, say: async (l: string) => { a.said.push(l); } } } : {}),
      upkeep: {
        step: async (s: { watch?: unknown } = {}) => {
          const x = o.hopeless ? 1 : rnd();
          if (x < 0.02) return { line: 'fuel low at a drill', ran: true, ok: true };
          if (!s.watch || x > 0.2) return undefined;
          for (const g of leaves) if (g.check?.kind === 'state' && 'entity' in g.check && g.check.entity === DRILL) look(g);
          return { line: 'watched', ran: true, ok: true, watch: true };
        },
        supply: async () => { for (const g of leaves) if (g.check?.kind === 'state' && g.check.is === 'has_fuel') { if (!o.hopeless && rnd() < 0.4) truth.add(g.id); look(g); } return { line: '', ran: true, ok: true }; },
        rounds: () => 0, notes: () => 0, watches: () => 0,
      },
      runOne: async (prompt, _t, hooks) => {
        const goal = leaves.find((g) => g.title === /Your goal now: (.*)/.exec(prompt)?.[1]), turn: SimTurn = { atS: ms / 1000, endS: 0, prompt, ...(goal ? { goal: goal.id } : {}) };
        const steps = 1 + Math.floor(rnd() * 4), base = { steps, costUsd: 0.01, messages: [] as any[] };
        const end = (x: Record<string, unknown>): any => { turn.endS = ms / 1000; if (x.kind === 'stopped') turn.stop = String(x.reason); down = ['model_down', 'budget', 'refusal'].includes(String(x.reason)); return { ...base, ...x }; };
        // A spent budget stops the task before the chat is read and before a call: a waiting line stays, and nothing can answer one until the wait is over.
        if (o.stay && rnd() < 0.01) { const out = end({ kind: 'stopped', reason: 'budget', detail: 'spend cap', steps: 0, costUsd: 0 }); a.turns.push({ atS: turn.atS, endS: turn.endS + BUDGET_WAIT_MS / 1000, prompt, stop: 'budget' }); return out; }
        if (chatAt !== undefined) { a.chatS.push(Math.round(turn.atS - Math.max(chatAt / 1000, a.turns.at(-1)?.endS ?? 0))); chatAt = undefined; }
        for (const g of leaves) if (g === goal || prompt.includes(`- ${g.title} `)) tried.add(g.id);
        for (const g of leaves) if (rnd() < 0.12) truth.delete(g.id); // the world drifts
        if (!o.hopeless && rnd() < 0.2) bag[pick(rnd, ITEMS)] = rnd() < 0.5 ? 0 : 1;
        a.turns.push(turn);
        if (rnd() < 0.01) return end({ kind: 'stopped', reason: 'model_down', detail: 'no answer' });
        if (o.stay && rnd() < 0.01) return end({ kind: 'stopped', reason: 'refusal', detail: 'no category' });
        for (let i = 0; i < steps && !ac.signal.aborted; i++) {
          await hooks.beforeStep?.();
          await pass(5000 + Math.floor(rnd() * 20_000));
          const g = goal && rnd() < 0.7 ? goal : pick(rnd, leaves);
          act(g); look(g);
          if (await hooks.afterTool(rnd() < 0.85 ? 'look_at' : 'craft') === 'stop') return end({ kind: 'done', steps: i + 1, text: 'stopped' });
        }
        if (!o.hopeless && rnd() < 0.5) base.messages = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'c', name: 'craft', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: '{"ok":true}' }] }];
        const x = rnd();
        if (x < 0.05) return end({ kind: 'stopped', reason: 'max_steps', detail: 'cap' });
        if (x < 0.08 && o.stay) return end({ kind: 'stopped', reason: pick(rnd, ['task_limit', 'tool_timeout']), detail: 'slow' });
        if (x < 0.45) return end({ kind: 'done', text: 'x', claim: { status: 'done', reason: 'I think it is done' } });
        if (x < 0.65) return end({ kind: 'done', text: 'x', claim: { status: 'blocked', reason: 'something is in the way' } });
        return end({ kind: 'done', text: 'looked around a bit' });
      },
    });
    a.endS = ms / 1000;
    live--; advance();
  }));
  clock.mock.restore();
  return { charter, agents, ...(spin ? { spin } : {}) };
}
