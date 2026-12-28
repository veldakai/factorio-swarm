// The order of the coded duties (docs/routines.md, The coded duties): the one place that says which of them runs when. Power and boilers come first,
// whatever was spent; then fuel, then the own magazines; the others take turns, the one that waited longest first. Between two tasks and once a minute
// inside one they are asked in that order until one had work to do, so a notice about fuel or one long task holds none of them back. Under an order of the
// lead all but power and boilers together get ORDER_MS of work in WINDOW_MS. A look that finds nothing is not counted, it rests (look-rest.ts). In a
// vehicle only power and boilers go on. The book counts turns and seconds for the telemetry and tells errors.
// It lives in the process: a restart starts with nobody waiting and nothing spent.
import { Cancelled, CLEANUP_MS, SETTLE_MS, stoppable, type StopHands } from '../../rig/src/cancel.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { lookedAt, rested, REST_MS, type Rest } from './look-rest.ts';
import type { Tracer } from './trace.ts';
import type { Trips } from './trips.ts';
import type { Upkeep, UpkeepReport } from './upkeep.ts';
import { placeOf } from './stand-on.ts';

/** Inside a task the duties are asked at most this often; between tasks and in waits at every step. */
export const PASS_MS = 60_000;
/** Under an order the duties take at most ORDER_MS in WINDOW_MS, all together. The telemetry line covers WINDOW_MS too. */
export const WINDOW_MS = 10 * 60_000;
export const ORDER_MS = 2 * 60_000;
/** Of that the duties that take turns leave this much to fuel and arms. */
export const KEEP_MS = 10_000;
/** What a stopped duty may still need to end (stoppable): taken off its time beforehand. */
const STOP_MS = SETTLE_MS + 2 * CLEANUP_MS;
/** With less time than this left no duty is begun. */
export const LEAST_MS = 5000;
/** A duty that took this long had work to do, whatever it says; the next one waits for the next step. */
const WORKED_MS = 5000;
/** A turn with nothing to say that took this long was a look the model waited for: it rests. */
export const LOOK_MS = 1000;
/** The model is told where it stands when coded work moved the body farther than this. */
export const MOVED_TILES = 5;
/** One kind of error is told once in this time. */
export const ERROR_MS = 10 * 60_000;

export type Duty = { name: string; run: (signal?: AbortSignal) => Promise<UpkeepReport | undefined> };
type Count = { turns: number; worked: number; ms: number };

/** What outlives a change of surface, for which the duties are made anew. */
export class DutyBook {
  readonly now: () => number;
  private readonly o: { agent: string; tracer: Tracer; now?: () => number };
  private readonly had = new Map<string, number>(); // duty -> its last turn
  private readonly told = new Map<string, number>(); // kind of error -> when
  private spent: { from: number; to: number }[] = []; // under an order
  private counts = new Map<string, Count>();
  private since: number;
  private passed = -Infinity;
  private readonly looks = new Map<string, Rest>(); // duty -> its last look that found nothing
  private heldMs = 0; // time that no limit counts
  private holds = 0;
  private heldFrom = 0;

  constructor(o: { agent: string; tracer: Tracer; now?: () => number }) { this.o = o; this.now = o.now ?? Date.now; this.since = this.now(); }

  /** What a duty calls with an error it does not pass on. A stop is none. */
  failed(duty: string): (e: unknown) => void {
    return (e) => {
      if (e instanceof Cancelled) return;
      const text = (e instanceof Error ? e.message : String(e)).slice(0, 300), kind = `${duty}: ${text.replace(/-?\d+(\.\d+)?/g, '#')}`, now = this.now();
      if (now - (this.told.get(kind) ?? -Infinity) < ERROR_MS) return;
      this.told.set(kind, now);
      this.o.tracer.startSpan('duty_error', { attributes: { 'swarm.agent': this.o.agent, 'swarm.duty': duty, 'swarm.duty_error': text } }).end();
    };
  }

  /** For what has to come to its end (a flight): until the returned call the time limit of a turn stands still, and turn.ts lets no chat line or order end it. */
  hold(): () => void {
    if (!this.holds++) this.heldFrom = this.now();
    let open = true;
    return () => { if (!open) return; open = false; if (!--this.holds) this.heldMs += this.now() - this.heldFrom; };
  }
  held(): boolean { return this.holds > 0; }
  /** The clock of the time limit. */
  readonly limit = { now: (): number => this.now() - this.heldFor() };
  /** All the time something was held, up to now. */
  heldFor(): number { return this.heldMs + (this.holds ? this.now() - this.heldFrom : 0); }
  rested(name: string): boolean { return rested(this.looks.get(name), this.now(), REST_MS); }
  /** nothing: the turn took its time and found nothing; else what it found ends the rest. */
  looked(name: string, nothing: boolean): void { if (nothing) this.looks.set(name, lookedAt(this.looks.get(name), this.now(), false)); else this.looks.delete(name); }

  passDue(): boolean { return this.now() - this.passed >= PASS_MS; }
  pass(): void { this.passed = this.now(); }
  /** The longest waiting first; the given order among those that waited equally. */
  inTurn(duties: Duty[]): Duty[] { return [...duties].sort((a, b) => (this.had.get(a.name) ?? 0) - (this.had.get(b.name) ?? 0)); }
  /** How long a duty begun now may take under an order. */
  left(): number {
    const from = this.now() - WINDOW_MS;
    this.spent = this.spent.filter((x) => x.to > from);
    return ORDER_MS - STOP_MS - this.spent.reduce((n, x) => n + x.to - Math.max(x.from, from), 0);
  }
  /** One turn is over. spent: it goes off ORDER_MS. */
  count(name: string, from: number, worked: boolean, spent: boolean): void {
    const to = this.now(), c = this.counts.get(name) ?? { turns: 0, worked: 0, ms: 0 };
    this.had.set(name, to);
    this.counts.set(name, { turns: c.turns + 1, worked: c.worked + (worked ? 1 : 0), ms: c.ms + to - from });
    if (spent && to > from) this.spent.push({ from, to });
  }
  /** Once in WINDOW_MS: which duty ran how often and how long, and which did not get its turn. */
  tell(names: string[]): void {
    const now = this.now();
    if (now - this.since < WINDOW_MS) return;
    const missed = names.filter((n) => !this.counts.has(n)), sum = [...this.counts.values()].reduce((n, c) => n + c.ms, 0);
    const line = [...this.counts].map(([n, c]) => `${n} ${c.worked} of ${c.turns}, ${Math.round(c.ms / 1000)} s`);
    this.o.tracer.startSpan('duty_turns', { attributes: { 'swarm.agent': this.o.agent, 'swarm.duty_minutes': Math.round((now - this.since) / 60_000), 'swarm.duty_seconds': Math.round(sum / 1000),
      'swarm.duty_line': [...line, `no turn: ${missed.join(', ') || 'none'}`].join('; '), 'swarm.duty_missed': missed.join(', ') } }).end();
    this.counts = new Map();
    this.since = now;
  }
}

export type ChainOptions = {
  book: DutyBook;
  /** Before fuel: a standing fuel notice must not keep an agent bare. pressing: it has its turn at every step, without rest or limit (arming after a death). */
  first?: Duty & { pressing?: () => boolean };
  /** Its vital part (power, boilers) comes before everything and never counts. */
  fuel: Upkeep;
  /** After fuel at every pass. */
  arms?: Duty;
  /** These take turns. */
  turns: Duty[];
  /** An order of the lead is open for this agent. A failed read counts as one. */
  ordered: () => Promise<boolean>;
  /** The body is in a vehicle, which a walk would leave behind: only power and boilers are worth that. */
  seated?: () => Promise<boolean>;
  /** Power, boilers and fuel are left to others (the combat role). */
  noFuel?: () => Promise<boolean>;
  stop?: StopHands;
  /** Runs a turn as a recorded trip (trips.ts). A new order that ended it ends the step too. */
  trip?: Trips['run'];
};

/** One line for the model out of what several duties said. The fuel report keeps its marks: it is what "runs low" goes by. */
function merged(list: UpkeepReport[]): UpkeepReport | undefined {
  const said = list.length > 1 ? list.filter((r) => !r.quiet) : list;
  if (!said.length) return list[0];
  const main = said.find((r) => !('reminder' in r)) ?? said[0]!;
  return said.length === 1 ? main : { ...main, ran: said.some((r) => r.ran), ok: said.every((r) => r.ok), line: said.map((r) => r.line).join(' ') };
}

type Stand = { position: Pos; body_surface?: string; body_platform?: string; inventory: { name: string; count: number }[] };
/** What changed in the bag, item by item. */
function bagLine(was: Stand['inventory'], is: Stand['inventory']): string {
  const n = new Map<string, number>();
  for (const [list, sign] of [[was, -1], [is, 1]] as const) for (const i of list) n.set(i.name, (n.get(i.name) ?? 0) + sign * i.count);
  const diff = [...n].filter(([, d]) => d).sort(([, a], [, b]) => Math.abs(b) - Math.abs(a));
  return diff.length ? `${diff.slice(0, 8).map(([name, d]) => `${d > 0 ? '+' : ''}${d} ${name}`).join(', ')}${diff.length > 8 ? ` and ${diff.length - 8} more` : ''}` : 'nothing changed';
}
/** Runs coded work and, when it moved the body more than MOVED_TILES, adds where it stands now and what changed in the bag: also when the work said nothing, was stopped or failed. */
export async function tellMove(step: () => Promise<UpkeepReport | undefined>, stand: () => Promise<Stand>): Promise<UpkeepReport | undefined> {
  const was = await stand().catch(() => undefined); // no character: nothing to compare with
  let r: UpkeepReport | undefined, failed: { e: unknown } | undefined;
  try { r = await step(); } catch (e) { failed = { e }; }
  const is = was && await stand().catch(() => undefined);
  const tiles = was && is ? Math.hypot(is.position.x - was.position.x, is.position.y - was.position.y) : 0;
  if (!was || (is && tiles <= MOVED_TILES) || (!is && !r)) { if (failed) throw failed.e; return r; }
  const line = is ? `You stand ${placeOf(is.body_surface, is.position, is.body_platform)} now, ${Math.round(tiles)} tiles from where you were; in your bag: ${bagLine(was.inventory, is.inventory)}.` : 'Where you stand now could not be read.';
  if (failed) return { ran: true, ok: false, line: `Fuel upkeep failed: ${(failed.e instanceof Error ? failed.e.message : String(failed.e)).slice(0, 200)}. ${line}` };
  if (r && !r.quiet) return { ...r, line: `${r.line.replace(/([^.])$/, '$1.')} ${line}` };
  // no shortage, so a reminder (turn.ts)
  return { ran: true, ok: true, ...r, quiet: false, line: r ? `${r.line.replace(/\.?$/, '.')} ${line}` : `Coded work moved you. ${line}`, reminder: true } as UpkeepReport;
}

export function dutyChain(o: ChainOptions): Upkeep {
  const { book } = o, vital = o.fuel.vital, names = [...(vital ? [{ name: 'power' }] : []), ...(o.first ? [o.first] : []), { name: 'fuel' }, ...(o.arms ? [o.arms] : []), ...o.turns].map((d) => d.name);
  let did: string[] = [];
  return { ...o.fuel, /** What the last step looked at or walked to. */ did: () => did.join('; '), step: async (s) => {
    did = [];
    let halted = false; // by a new order
    const signal = s?.signal, boundary = s?.boundary !== false, ordered = await o.ordered().catch(() => true), said: UpkeepReport[] = [];
    const due = boundary || book.passDue();
    let worked = false;
    /** One turn. An error of the fuel round or of power goes on to the caller too (turn.ts). free: no limit, not counted. */
    const turn = async (d: Duty, keep = 0, free = false, pressing = false): Promise<void> => {
      const own = free || d.name === 'fuel'; // the looks in these rest one by one (upkeep.ts)
      const limited = ordered && !free && !pressing, left = limited ? book.left() - keep : Infinity;
      if (left < LEAST_MS || halted || signal?.aborted || (!own && !pressing && !book.rested(d.name))) return;
      const from = book.now();
      let r: UpkeepReport | undefined, cut = false, went = '';
      const run = async (x?: AbortSignal) => {
        if (!o.trip) return d.run(x);
        const t = await o.trip(d.name, (y) => d.run(y), x);
        halted ||= t.order;
        cut ||= t.order;
        went = t.went ?? '';
        if (t.left) said.push({ line: t.left, ran: false, ok: true, reminder: true } as UpkeepReport);
        return t.value;
      };
      try {
        if (!limited) r = await run(signal);
        else {
          const c = await stoppable((x) => run(x), { hands: o.stop ?? {}, limitMs: left, clock: book.limit, ...(signal ? { signals: [signal] } : {}) });
          cut ||= c.why !== undefined;
          if (c.error !== undefined && c.why !== 'timeout') throw c.error;
          r = c.value;
        }
      } catch (e) {
        cut = true;
        book.failed(d.name)(e);
        if (own) throw e;
      } finally {
        did.push(`${d.name} ${Math.round((book.now() - from) / 1000)} s${went ? `, ${went}` : ', looked only'}`);
        const took = book.now() - from, long = took >= WORKED_MS, silent = !r || !!r.quiet;
        worked ||= !!r?.ran || long;
        // off ORDER_MS goes work: what a turn did or tried, and a turn that was cut; not a look that found nothing
        const work = silent ? cut && long : r!.ran || long;
        if (!own && (work || (silent && !cut && !signal?.aborted && took >= LOOK_MS))) book.looked(d.name, !work);
        book.count(d.name, from, !!r?.ran || long, limited && work);
      }
      if (r) said.push(r);
    };
    try {
      const seated = await o.seated?.().catch((e: unknown) => { book.failed('vehicle')(e); return false; });
      const noFuel = !!await o.noFuel?.().catch(() => false);
      if (vital && !noFuel) await turn({ name: 'power', run: (x) => vital({ ...s, ...(x ? { signal: x } : {}) }) }, 0, true);
      if (seated) return merged(said);
      const busy = worked;
      const pressing = o.first?.pressing?.() ?? false;
      if (o.first && (due || pressing) && !busy) await turn(o.first, 0, false, pressing);
      if (!busy && !noFuel) await turn({ name: 'fuel', run: (x) => o.fuel.step({ ...s, ...(x ? { signal: x } : {}), ...(vital ? { vital: false } : {}) }) });
      if (due && !worked && !halted && !signal?.aborted) {
        book.pass();
        if (o.arms) await turn(o.arms);
        for (const d of book.inTurn(o.turns)) { if (worked) break; await turn(d, KEEP_MS); }
      }
      return merged(said);
    } finally { book.tell(names); }
  } };
}
