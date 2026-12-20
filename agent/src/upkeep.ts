// Fuel upkeep, a routine rung between model steps: the driver keeps an estimate of the fuel of every burner machine the agent
// looked at (what the look showed, less the burning since) and, when one falls under a floor and coal can be had, runs the
// refuel round itself, taking coal from a remembered coal chest first when the bag is short. The model is told in one line.
// It is visible play (walk, open, insert, hover), never runs while a window is open, and is capped per game time and per run.
// Also: watch rounds (a look-only tour of the machines of a sustained working goal, so its window is sampled), plate collection from
// full furnaces, and supply(), the final sequence's version of the same supply. A failure is reported to the model, never thrown.
// State lives in this object: a new process starts with fresh caps.
import type { Memory } from '../../rig/src/memory.ts';
import { codedHands, offLimits, type GuardedHands } from './hands-guard.ts';
import { refuelRound, type RefuelHands } from '../../rig/src/routines/refuel.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import { estimateFuel, rememberedBurners, FURNACE_OUTPUTS, HALF_STACK, type Burn, type FuelEstimate, type Machine, type RefuelOptions, type RefuelResult } from '../../rig/src/routines/refuel.ts';

/** A round starts when a machine is estimated to have under this many seconds of fuel. */
export const FLOOR_SECONDS = 120;
/** A round visits the machines under this many seconds, so the walk is spent on a fuller fill. */
export const VISIT_SECONDS = 300;
/** Fuel items each machine should hold afterwards: at least 10 minutes of burning (a burner drill burns about 2.2 coal a minute). */
export const UPKEEP_TARGET = 25;
/** At most one upkeep round per this many game ticks (300 s). */
export const GAP_TICKS = 18000;
/** After an attempt that found no coal, or a round that was short of coal or could not reach a machine, the next may come after this many ticks (90 s), up to MAX_QUICK per run; else the gap above. */
export const QUICK_GAP_TICKS = 5400;
export const MAX_QUICK = 12;
/** A coal drill (the source of all fuel) is visited while it has under this many seconds, and triggers at twice the floor. */
export const FEEDER_VISIT_SECONDS = 900;
export const MAX_ROUNDS = 20;
/** A machine reported unreachable twice in a row is skipped for 10 game minutes. */
export const SKIP_TICKS = 36000;
/** Notes that coal is missing, per run. */
export const MAX_NOTES = 10;
export const MAX_SECONDS = 60;
/** Watch rounds: at most one per 40 s of game time, 30 per run. */
export const WATCH_GAP_TICKS = 2400;
export const MAX_WATCH = 30;
/** Wall seconds of the final supply (chest walk and round together). */
export const FINAL_SECONDS = 240;
const CHESTS = /chest$/;

type Result<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
/** What upkeep uses of the body: the same primitives and looks the model's tools use. */
export type UpkeepHands = {
  /** A window (inventory, machine, map) is open: the model is using it. */
  guiOpen(): Promise<boolean>;
  position(): Promise<Pos>;
  /** Coal in the bag as the inventory shows it. */
  carried(item: string): Promise<number | null>;
  walkTo(p: Pos, reach: number, timeoutMs?: number): Promise<Result>;
  /** The item the hand (cursor) holds, or null. Taking or inserting puts it back: that is "hand cleared". */
  cursor(): Promise<string | null>;
  takeFrom(e: Machine, item: string): Promise<Result<{ taken: Record<string, number> }>>;
  /** Hovers an entity again (a chest just taken from), so its fact is fresh and not stale. */
  look?(e: Machine): Promise<void>;
  /** The refuel round for these machines (reserve 0: the machines come first). */
  round(o: { machines: Machine[]; priority?: Machine[]; target: number; maxSeconds: number; signal?: AbortSignal; lookOnly?: boolean; collect?: RefuelOptions['collect'] }): Promise<RefuelResult>;
  /** The inventory or the hover facts changed under Memory's feet. */
  changed(kind: string): void;
};
/** Upkeep's hands over the Player and its looks. Only guarded hands (agent/src/hands-guard.ts) are accepted: every fuel, collect and take is checked. */
export function upkeepHandsOf(hIn: GuardedHands): UpkeepHands {
  const h = codedHands(hIn); // a coded routine cannot give a reason: in norm mode it only does additive acts on others' builds
  return {
    guiOpen: async () => (await h.self()).opened !== 'none',
    position: async () => (await h.self()).position,
    carried: async (item) => { const inv = await h.looks.inventory({ refresh: true }); return inv.ok ? inv.value.filter((i) => i.name === item).reduce((s, i) => s + i.count, 0) : null; },
    cursor: async () => (await h.self()).cursor?.name ?? null,
    walkTo: (p, reach, ms) => h.walkTo(p, reach, ms),
    takeFrom: async (e, item) => (offLimits(h, e.position) ? { ok: false as const, reason: 'off limits to you (refused before, or inside a human area): skipped' } : h.takeFrom(e, item)),
    round: (r) => refuelRound(h as unknown as RefuelHands, { reserve: 0, ...r, machines: r.machines.filter((m) => !offLimits(h, m.position)) }),
    look: async (e) => { await h.looks.at({ name: e.name, position: e.position }, { refresh: true }); },
    changed: (k) => h.looks.changed(k),
  };
}
export type UpkeepOptions = {
  memory: Memory;
  tick: () => Promise<number>;
  hands: UpkeepHands;
  burn: Burn;
  floorSeconds?: number;
  visitSeconds?: number;
  gapTicks?: number;
  maxRounds?: number;
  maxNotes?: number;
  target?: number;
  /** Wall seconds one step may use, walking to a chest and the round together. Default 60. */
  maxSeconds?: number;
  /** Wall seconds of the final supply. Default 240. */
  finalSeconds?: number;
  watchGapTicks?: number;
  maxWatch?: number;
  now?: () => number;
};
/** What a watch round should look at: the machines a sustained working goal names, from Memory. */
export type WatchSpec = { goal: string; entity: string; sustainMinutes: number; machines: Machine[] };
/** What one step did, for the span and the one line to the model. */
export type UpkeepReport = { line: string; ran: boolean; ok: boolean; /** The round was (also) a watch round: the driver samples the window now. */ watch?: boolean; detail?: unknown; /** Sources (chest positions) whose take was refused: the driver does not offer them again. */ refused?: Pos[] };
export type Upkeep = {
  /** boundary: the model is between tasks or at the first step of one. Mid-task a round waits unless a machine is estimated empty. Default true. */
  step(o?: { boundary?: boolean; signal?: AbortSignal; watch?: WatchSpec }): Promise<UpkeepReport | undefined>; rounds(): number; notes(): number; watches(): number;
  /** The final sequence's supply: coal from a remembered chest if the bag is short, then a round over every remembered burner machine (or a look-only tour with no coal). */
  supply(o?: { signal?: AbortSignal; skip?: Pos[] }): Promise<UpkeepReport>;
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);
const at = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const mins = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

export function makeUpkeep(o: UpkeepOptions): Upkeep {
  const floor = o.floorSeconds ?? FLOOR_SECONDS;
  const gap = o.gapTicks ?? GAP_TICKS;
  const maxRounds = o.maxRounds ?? MAX_ROUNDS;
  const maxNotes = o.maxNotes ?? MAX_NOTES;
  const target = o.target ?? UPKEEP_TARGET;
  const watchGap = o.watchGapTicks ?? WATCH_GAP_TICKS;
  const maxWatch = o.maxWatch ?? MAX_WATCH;
  const visit = o.visitSeconds ?? VISIT_SECONDS;
  const now_ = o.now ?? Date.now;
  let told = false; // the line that upkeep has stopped was sent
  let rounds = 0, notes = 0;
  let nextAt: number | undefined; // first tick the next attempt may start
  let quick = 0; // short retries used
  let quickDue = false; // the next attempt is a short retry: it counts against MAX_QUICK only, not against the rounds of the run
  // Machines a round could not reach: consecutive failures, and while skipped the tick of the mark. Two in a row skips it for 10 game minutes.
  const lost = new Map<string, { count: number; markedAt?: number }>();
  const keyOf = (e: { name: string; position: Pos }) => `${e.name}@${r1(e.position.x)},${r1(e.position.y)}`;
  const skipped = (e: FuelEstimate, tick: number) => {
    const l = lost.get(keyOf(e));
    if (!l || l.markedAt === undefined) return false;
    return tick - l.markedAt < SKIP_TICKS && e.ageSeconds * 60 > tick - l.markedAt; // a newer look at it lifts the skip
  };

  /** Remembered chests that hold coal as last looked at, or that a coal drill drops into and were never looked at; nearest first. */
  const coalChests = (now: { tick: number; wall: number }, from: Pos): { name: string; position: Pos }[] => {
    const found: { name: string; position: Pos }[] = [];
    const hovered: Hovered[] = o.memory.keys('at').map((k) => o.memory.recall<Hovered>('at', k, now)?.value).filter((v): v is Hovered => !!v?.position);
    for (const h of hovered) {
      if (!CHESTS.test(h.name)) continue;
      if ((h.contents ?? []).some((i) => i.name === 'coal' && i.count > 0)) found.push({ name: h.name, position: h.position });
    }
    for (const h of hovered) {
      const d = h.drop_target;
      if (h.mining_target?.name !== 'coal' || !d || !CHESTS.test(d.name) || found.some((f) => dist(f.position, d.position) < 0.5)) continue;
      if (hovered.some((c) => c.name === d.name && dist(c.position, d.position) < 0.5)) continue; // looked at, and it held no coal then
      found.push({ name: d.name, position: d.position });
    }
    return found.sort((a, b) => dist(a.position, from) - dist(b.position, from));
  };
  /** Burner drills that mine coal as last looked at: every machine's fuel comes from them, so they are never left to run dry. */
  const feeders = (now: { tick: number; wall: number }): Machine[] =>
    o.memory.keys('at').map((k) => o.memory.recall<Hovered>('at', k, now)?.value).filter((v): v is Hovered => !!v?.position && v.mining_target?.name === 'coal')
      .map((v) => ({ name: v.name, position: v.position }));
  const isFeeder = (list: Machine[], e: { name: string; position: Pos }) => list.some((f) => f.name === e.name && dist(f.position, e.position) < 0.5);
  const coalPatch = (now: { tick: number; wall: number }, from: Pos): Pos | undefined => {
    const list: Pos[] = [];
    for (const kind of ['map', 'around']) {
      for (const k of o.memory.keys(kind)) {
        const v = o.memory.recall<{ patches?: { resource: string; centroid: Pos }[]; resources?: { resource: string; centroid: Pos }[] }>(kind, k, now)?.value;
        for (const p of [...(v?.patches ?? []), ...(v?.resources ?? [])]) if (p.resource === 'coal' && p.centroid) list.push(p.centroid);
      }
    }
    return list.sort((a, b) => dist(a, from) - dist(b, from))[0];
  };

  /** Walks to the remembered coal chests, nearest first, and takes coal until the bag holds `need`. Returns what happened, for the line. */
  const takeCoal = async (now: { tick: number; wall: number }, need: number, left: () => number, signal?: AbortSignal, skip: Pos[] = []): Promise<{ carried: number; took: string[]; refused: Pos[] }> => {
    const took: string[] = [], refused: Pos[] = [];
    let carried = (await o.hands.carried('coal')) ?? 0;
    if (carried >= need) return { carried, took, refused };
    const me = await o.hands.position();
    for (const c of coalChests(now, me)) {
      if (skip.some((p) => dist(p, c.position) < 0.5)) { took.push(`skipped the ${c.name} at ${at(c.position)}: refused earlier in this run`); continue; }
      if (left() < 5000 || signal?.aborted) { took.push('out of time before the chest'); break; }
      const w = dist(me, c.position) > 6 ? await o.hands.walkTo(c.position, 3.5, Math.max(1000, left() - 3000)) : { ok: true as const };
      if (!w.ok) { took.push(`could not walk to the ${c.name} at ${at(c.position)} (${w.reason})`); continue; }
      const t = await o.hands.takeFrom({ name: c.name, position: c.position }, 'coal');
      o.hands.changed('inventory'); o.hands.changed('at');
      await o.hands.look?.({ name: c.name, position: c.position }).catch(() => {}); // the chest was just emptied: look at what is left, so the goals read a fresh fact
      if (t.ok) { took.push(`took ${t.taken.coal ?? 0} coal from the ${c.name} at ${at(c.position)}`); break; }
      if ((t as { refused?: boolean }).refused) refused.push(c.position);
      took.push(`could not take coal from the ${c.name} at ${at(c.position)} (${t.reason})`);
    }
    carried = (await o.hands.carried('coal')) ?? carried;
    return { carried, took, refused };
  };
  /** What a round took out of furnaces, for the line. */
  const collected = (r: RefuelResult): string[] => r.machines.filter((m) => m.took).map((m) => `took ${Object.entries(m.took!).map(([n, c]) => `${c} ${n}`).join(' and ')} from the ${m.name} at ${m.x}, ${m.y}`);
  const COLLECT = { items: FURNACE_OUTPUTS, above: HALF_STACK };
  const unreach = (r: RefuelResult) => (r.unreachable.length ? [`could not reach ${r.unreachable.map((u) => `${u.name} at ${u.x}, ${u.y}: ${u.reason}`).join(', ')}`] : []);

  // Watch rounds: tours that look at the machines of a sustained working goal, so the window has samples. State per goal.
  const watchState = new Map<string, { sinceReset: number; total: number }>();
  let lastWatch: number | undefined, watchRuns = 0;
  const watchDue = (w: WatchSpec | undefined, tick: number): Machine[] => {
    if (!w || !w.machines.length || watchRuns >= maxWatch) return [];
    if (lastWatch !== undefined && tick - lastWatch < watchGap) return [];
    const need = Math.ceil((w.sustainMinutes * 60) / (watchGap / 60)) + 1;
    const st = watchState.get(w.goal) ?? { sinceReset: 0, total: 0 };
    if (st.sinceReset >= need || st.total >= 3 * need) return [];
    return w.machines;
  };

  const step = async (s: { boundary?: boolean; signal?: AbortSignal; watch?: WatchSpec } = {}): Promise<UpkeepReport | undefined> => {
    if (rounds >= maxRounds && !told) {
      told = true;
      return { ran: false, ok: false, line: `Fuel upkeep has stopped: its limit of ${maxRounds} rounds for this run is reached. Refuelling is your job from now on (refuel_round).` };
    }
    const tick = await o.tick();
    const now = { tick, wall: 0 };
    const fuelOpen = rounds < maxRounds && (nextAt === undefined || tick >= nextAt);
    const all = fuelOpen || s.watch ? estimateFuel(o.memory, now, o.burn) : [];
    const reachable = all.filter((e) => !skipped(e, tick));
    const feed = fuelOpen ? feeders(now) : [];
    const low = fuelOpen ? reachable.filter((e) => e.seconds < (isFeeder(feed, e) ? 2 * floor : floor) || e.unknown) : [];
    const empty = all.some((e) => e.seconds <= 0 && !e.unknown);
    const fuelDue = low.length > 0 && !(s.boundary === false && !empty); // mid-way through a build: not now, not an attempt
    const watch = watchDue(s.watch, tick);
    if (!fuelDue && !watch.length) return undefined;
    if (await o.hands.guiOpen()) return undefined; // the model is using a window: not now, not an attempt
    const held = await o.hands.cursor();
    if (held && !(fuelDue && empty)) return undefined; // an item in the hand would be put back: only for a machine that is empty
    const cleared = held ? `hand cleared (it held ${held})` : '';
    const deadline = now_() + (o.maxSeconds ?? MAX_SECONDS) * 1000;
    const left = () => deadline - now_();
    // The ones that will be low soon go with them: the walk is the cost. The routine orders them as a short tour.
    const todo = fuelDue ? reachable.filter((e) => e.seconds < (isFeeder(feed, e) ? FEEDER_VISIT_SECONDS : visit) || e.unknown) : [];
    const names = (l: FuelEstimate[]) => l.map((e) => `${e.name} at ${at(e.position)} (${e.unknown ? `seen idle ${mins(e.ageSeconds)} ago, state unknown` : e.seconds < 1 ? 'no fuel' : `about ${mins(e.seconds)} left`})`).join('; ');
    const coalSeconds = (e: FuelEstimate) => o.burn.joules('coal') / e.watts;
    const need = Math.ceil(todo.reduce((s, e) => s + Math.max(0, target - e.seconds / coalSeconds(e)), 0));
    let carried = 0;
    let quickRetry = false;
    let took: string[] = [];
    if (fuelDue) {
      const wasQuick = quickDue; quickDue = false;
      quickRetry = wasQuick;
      nextAt = tick + gap; // a failure waits out the gap too, unless it is one of the short retries below
      ({ carried, took } = await takeCoal(now, need, left, s.signal));
    }
    if (watch.length) lastWatch = tick;
    const noCoal = fuelDue && carried <= 0;
    if (noCoal && !watch.length) {
      if (quick < MAX_QUICK) { quick++; quickDue = true; nextAt = tick + QUICK_GAP_TICKS; } // no coal yet: look again soon, not after a whole gap
      if (notes >= maxNotes) return undefined;
      notes++;
      const patch = coalPatch(now, await o.hands.position());
      return { ran: false, ok: false, line: `Fuel upkeep: ${names(low)} runs low, but you carry no coal and no remembered chest holds any${took.length ? ` (${took.join('; ')})` : ''}. Get coal now (gather coal${patch ? `; the nearest coal patch you know is around ${at(patch)}` : '; none is charted yet, look at the map'}) and it is refuelled soon after.` };
    }
    const fuelRun = fuelDue && !noCoal;
    if (fuelRun && !quickRetry) rounds++; // a short retry counts against MAX_QUICK only
    if (watch.length) watchRuns++;
    const machines: Machine[] = [...(fuelRun ? todo : []).map((e) => ({ name: e.name, position: e.position }))];
    for (const m of watch) if (!machines.some((x) => x.name === m.name && dist(x.position, m.position) < 0.5)) machines.push(m);
    const label = fuelRun && watch.length ? 'Fuel upkeep and watch round' : fuelRun ? 'Fuel upkeep' : 'Watch round';
    let r: RefuelResult;
    try {
      r = await o.hands.round({ machines, target, maxSeconds: Math.max(3, left() / 1000), collect: COLLECT, ...(fuelRun ? { priority: machines.filter((m) => isFeeder(feed, m)) } : { lookOnly: true }), ...(s.signal ? { signal: s.signal } : {}) });
    } catch (e) {
      o.hands.changed('inventory'); o.hands.changed('at');
      return { ran: true, ok: false, watch: watch.length > 0, line: `${label} failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}. Check ${fuelDue ? names(low) : 'the machines'} yourself.` };
    }
    const added = r.machines.reduce((s, m) => s + m.added, 0);
    const fuelled = r.machines.filter((m) => m.added > 0).length;
    // A machine reported unreachable twice in a row is skipped for 10 game minutes (or until a later look at it) and no longer brings a short retry.
    const newlyLost: string[] = [];
    let freshLoss = false;
    for (const m of r.machines) lost.delete(keyOf({ name: m.name, position: { x: m.x, y: m.y } }));
    for (const u of r.unreachable) {
      const k = keyOf({ name: u.name, position: { x: u.x, y: u.y } });
      const l = lost.get(k) ?? { count: 0 };
      l.count++;
      if (l.count === 2) { l.markedAt = tick; newlyLost.push(`cannot reach ${u.name} at ${at({ x: u.x, y: u.y })}: free a way or fuel it by hand`); }
      if (l.count < 2) freshLoss = true;
      lost.set(k, l);
    }
    // A round that was short of coal or could not reach a machine leaves machines low: try again after a short gap, not a whole one.
    if (fuelRun && (carried < need || freshLoss || !r.ok) && quick < MAX_QUICK) { quick++; quickDue = true; nextAt = tick + QUICK_GAP_TICKS; }
    const where = await o.hands.position().catch(() => undefined);
    if (watch.length) {
      const st = watchState.get(s.watch!.goal) ?? { sinceReset: 0, total: 0 };
      st.total++;
      st.sinceReset = r.ok && !r.unreachable.length && r.machines.length >= watch.length && r.machines.every((m) => m.status === 'working') ? st.sinceReset + 1 : 0; // a machine that is not working restarts the window
      watchState.set(s.watch!.goal, st);
    }
    const seen = new Map<string, number>();
    for (const m of r.machines) seen.set(m.status ?? 'unknown', (seen.get(m.status ?? 'unknown') ?? 0) + 1);
    const looked = `looked at ${r.machines.length} ${s.watch?.entity ?? 'machines'}: ${[...seen].map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}`;
    const bits = [...took, ...(cleared ? [cleared] : []), ...(fuelRun ? [`added ${added} coal to ${fuelled} machine${fuelled === 1 ? '' : 's'}`] : []), ...collected(r), ...unreach(r).filter(() => !newlyLost.length), ...newlyLost];
    const why = [...(fuelRun ? [`${names(low)} was low`] : noCoal ? [`${names(low)} runs low but you carry no coal`] : []), ...(watch.length ? [looked] : [])];
    const line = r.ok
      ? `${label} (done for you, it walked): ${[...why, ...bits].join('; ')}${fuelRun ? `; the bag now holds about ${r.left} coal` : ''}${where ? `; you stand at ${at(where)}` : ''}.`
      : `${label} failed: ${r.reason}${added ? ` (${bits.join('; ')})` : ''}. ${fuelDue ? `Low: ${names(low)}.` : ''}`;
    return { ran: true, ok: r.ok, ...(watch.length ? { watch: true } : {}), line, detail: { low: low.length, added, took, unreachable: r.unreachable.length, watched: watch.length } };
  };

  /** The final sequence's supply: every remembered burner machine, coal from a remembered chest first (as step does), then the round that hovers them all. */
  const supply = async (s: { signal?: AbortSignal; skip?: Pos[] } = {}): Promise<UpkeepReport> => {
    const tick = await o.tick();
    const now = { tick, wall: 0 };
    const machines = rememberedBurners(o.memory, now);
    if (!machines.length) return { ran: false, ok: false, line: 'no burner machine remembered' };
    const deadline = now_() + (o.finalSeconds ?? FINAL_SECONDS) * 1000;
    const left = () => deadline - now_();
    const est = estimateFuel(o.memory, now, o.burn);
    const need = Math.ceil(machines.reduce((s, m) => { const e = est.find((x) => x.name === m.name && dist(x.position, m.position) < 0.5); return s + (e ? Math.max(0, target - e.items) : target); }, 0));
    const { carried, took, refused } = await takeCoal(now, need, left, s.signal, s.skip);
    const feed = feeders(now);
    let r: RefuelResult;
    try {
      r = await o.hands.round({ machines, priority: machines.filter((m) => isFeeder(feed, m)), target, maxSeconds: Math.max(3, left() / 1000), collect: COLLECT, ...(carried > 0 ? {} : { lookOnly: true }), ...(s.signal ? { signal: s.signal } : {}) });
    } catch (e) {
      o.hands.changed('inventory'); o.hands.changed('at');
      return { ran: true, ok: false, line: `Final supply failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, detail: { took }, ...(refused.length ? { refused } : {}) };
    }
    const added = r.machines.reduce((s, m) => s + m.added, 0);
    const bits = [...took, ...(carried > 0 ? [`added ${added} coal to ${r.machines.filter((m) => m.added > 0).length} machines`] : ['carried no coal, so it only looked']), ...collected(r), ...unreach(r)];
    return { ran: true, ok: r.ok, line: `Final supply${r.ok ? '' : ` failed: ${r.reason}`}: ${bits.join('; ')}`, detail: { took, added, carried, machines: r.machines.length, unreachable: r.unreachable.length }, ...(refused.length ? { refused } : {}) };
  };
  return { step, supply, rounds: () => rounds, notes: () => notes, watches: () => watchRuns };
}
