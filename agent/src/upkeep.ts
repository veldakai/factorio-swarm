// Fuel upkeep, a routine rung between model steps: the driver keeps an estimate of the fuel of every burner machine the agent
// looked at (what the look showed, less the burning since) and, when one falls under a floor and coal can be had, runs the
// refuel round itself, taking coal from a remembered coal chest first when the bag is short. The model is told in one line.
// It is visible play (walk, open, insert, hover), never runs while a window is open, and is capped per game time and per run.
// A failure is reported to the model, never thrown. State lives in this object: a new process starts with fresh caps.
import type { Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';
import { estimateFuel, type Burn, type FuelEstimate, type Machine, type RefuelResult } from '../../rig/src/routines/refuel.ts';

/** A round starts when a machine is estimated to have under this many seconds of fuel. */
export const FLOOR_SECONDS = 120;
/** A round visits the machines under this many seconds, so the walk is spent on a fuller fill. */
export const VISIT_SECONDS = 300;
/** Fuel items each machine should hold afterwards: at least 10 minutes of burning (a burner drill burns about 2.2 coal a minute). */
export const UPKEEP_TARGET = 25;
/** At most one upkeep round per this many game ticks (300 s). */
export const GAP_TICKS = 18000;
export const MAX_ROUNDS = 20;
/** Notes that coal is missing, per run. */
export const MAX_NOTES = 10;
const CHESTS = /chest$/;

type Result<T = object> = ({ ok: true } & T) | { ok: false; reason: string };
/** What upkeep uses of the body: the same primitives and looks the model's tools use. */
export type UpkeepHands = {
  /** A window (inventory, machine, map) is open: the model is using it. */
  guiOpen(): Promise<boolean>;
  position(): Promise<Pos>;
  /** Coal in the bag as the inventory shows it. */
  carried(item: string): Promise<number | null>;
  walkTo(p: Pos, reach: number): Promise<Result>;
  takeFrom(e: Machine, item: string): Promise<Result<{ taken: Record<string, number> }>>;
  /** The refuel round for these machines (reserve 0: the machines come first). */
  round(o: { machines: Machine[]; target: number }): Promise<RefuelResult>;
  /** The inventory or the hover facts changed under Memory's feet. */
  changed(kind: string): void;
};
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
};
/** What one step did, for the span and the one line to the model. */
export type UpkeepReport = { line: string; ran: boolean; ok: boolean; detail?: unknown };
export type Upkeep = {
  /** boundary: the model is between tasks or at the first step of one. Mid-task a round waits unless a machine is estimated empty. Default true. */
  step(o?: { boundary?: boolean }): Promise<UpkeepReport | undefined>; rounds(): number; notes(): number;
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
  const visit = o.visitSeconds ?? VISIT_SECONDS;
  let rounds = 0, notes = 0;
  let last: number | undefined; // tick of the last attempt (round or note)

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

  const step = async (s: { boundary?: boolean } = {}): Promise<UpkeepReport | undefined> => {
    if (rounds >= maxRounds && notes >= maxNotes) return undefined;
    const tick = await o.tick();
    if (last !== undefined && tick - last < gap) return undefined;
    const now = { tick, wall: 0 };
    const all = estimateFuel(o.memory, now, o.burn);
    const low = all.filter((e) => e.seconds < floor);
    if (!low.length) return undefined;
    if (s.boundary === false && !all.some((e) => e.seconds <= 0)) return undefined; // mid-way through a build: not now, not an attempt
    if (await o.hands.guiOpen()) return undefined; // the model is using a window: not now, not an attempt
    // The ones that will be low soon go with them: the walk is the cost. The routine orders them as a short tour.
    const todo = all.filter((e) => e.seconds < visit);
    const names = (l: FuelEstimate[]) => l.map((e) => `${e.name} at ${at(e.position)} (${e.seconds < 1 ? 'no fuel' : `about ${mins(e.seconds)} left`})`).join('; ');
    const coalSeconds = (e: FuelEstimate) => o.burn.joules('coal') / e.watts;
    const need = Math.ceil(todo.reduce((s, e) => s + Math.max(0, target - e.seconds / coalSeconds(e)), 0));
    let carried = (await o.hands.carried('coal')) ?? 0;
    const took: string[] = [];
    last = tick; // a failure waits out the gap too
    if (carried < need && rounds < maxRounds) {
      const me = await o.hands.position();
      for (const c of coalChests(now, me)) {
        const w = dist(me, c.position) > 6 ? await o.hands.walkTo(c.position, 3.5) : { ok: true as const };
        if (!w.ok) { took.push(`could not walk to the ${c.name} at ${at(c.position)} (${w.reason})`); continue; }
        const t = await o.hands.takeFrom({ name: c.name, position: c.position }, 'coal');
        o.hands.changed('inventory'); o.hands.changed('at');
        if (t.ok) { took.push(`took ${t.taken.coal ?? 0} coal from the ${c.name} at ${at(c.position)}`); break; }
        took.push(`could not take coal from the ${c.name} at ${at(c.position)} (${t.reason})`);
      }
      carried = (await o.hands.carried('coal')) ?? carried;
    }
    if (rounds >= maxRounds) return undefined;
    if (carried <= 0) {
      if (notes >= maxNotes) return undefined;
      notes++;
      const patch = coalPatch(now, await o.hands.position());
      return { ran: false, ok: false, line: `Fuel upkeep: ${names(low)} runs low, but you carry no coal and no remembered chest holds any${took.length ? ` (${took.join('; ')})` : ''}. Get coal now (gather coal${patch ? `; the nearest coal patch you know is around ${at(patch)}` : '; none is charted yet, look at the map'}) and it is refuelled soon after.` };
    }
    rounds++;
    let r: RefuelResult;
    try {
      r = await o.hands.round({ machines: todo.map((e) => ({ name: e.name, position: e.position })), target });
    } catch (e) {
      o.hands.changed('inventory'); o.hands.changed('at');
      return { ran: true, ok: false, line: `Fuel upkeep failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}. Check ${names(low)} yourself.` };
    }
    const added = r.machines.reduce((s, m) => s + m.added, 0);
    const fuelled = r.machines.filter((m) => m.added > 0).length;
    const where = await o.hands.position().catch(() => undefined);
    const bits = [...took, `added ${added} coal to ${fuelled} machine${fuelled === 1 ? '' : 's'}`, ...(r.unreachable.length ? [`could not reach ${r.unreachable.map((u) => `${u.name} at ${u.x}, ${u.y}: ${u.reason}`).join(', ')}`] : [])];
    const line = r.ok
      ? `Fuel upkeep (done for you, it walked): ${names(low)} was low; ${bits.join('; ')}; the bag now holds about ${r.left} coal${where ? `; you stand at ${at(where)}` : ''}.`
      : `Fuel upkeep failed: ${r.reason}${added ? ` (${bits.join('; ')})` : ''}. Low: ${names(low)}.`;
    return { ran: true, ok: r.ok, line, detail: { low: low.length, added, took, unreachable: r.unreachable.length } };
  };
  return { step, rounds: () => rounds, notes: () => notes };
}
