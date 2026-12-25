// Stopping a running call (a tool, a routine, a hook). One AbortSignal per call, with a reason, known to everything the call started:
// the Player asks here before every input whether the call it runs in may still send. So a routine that ignores its signal still
// cannot press a key after it was stopped, and a stopped call cannot disturb the one that runs after it.
import { AsyncLocalStorage } from 'node:async_hooks';

/** Why a call is stopped. alarm and takeover are for the body (docs/agent-loop.md, Intents): nothing raises them yet. */
export type StopReason = 'chat' | 'died' | 'alarm' | 'takeover' | 'timeout' | 'shutdown';
export const STOP_WORDS: Record<StopReason, string> = {
  chat: 'a chat line is waiting', died: 'you died or your body was replaced', alarm: 'something needs you at once', takeover: 'something more important came up',
  timeout: 'the time for this call ran out', shutdown: 'the run is stopping',
};

/** Thrown by every input call of a stopped call, and the reason its signal is aborted with. */
export class Cancelled extends Error {
  readonly why: StopReason;
  /** What a model reads: STOP_WORDS, or what the one that stopped the call said. */
  readonly words: string;
  constructor(why: StopReason, words: string = STOP_WORDS[why]) {
    super(why === 'shutdown' ? 'halted: the run is stopping' : `stopped: ${words}`);
    this.words = words;
    this.name = 'Cancelled';
    this.why = why;
  }
}
const cancelledOf = (s: AbortSignal): Cancelled => (s.reason instanceof Cancelled ? s.reason : new Cancelled('takeover')); // an abort without one of our reasons
/** Why this signal is aborted; undefined while it is not. */
export const stopReason = (s?: AbortSignal): StopReason | undefined => (s?.aborted ? cancelledOf(s).why : undefined);

/** The call the code runs in, carried along every await. closed: the call was given up, not even its cleanup may send. */
type Scope = { signal: AbortSignal; parent?: Scope; closed: boolean };
const scopes = new AsyncLocalStorage<Scope>();
/** Set while a cleanup runs: the only input a stopped call or a halted Player still sends, until the given time. */
const cleaning = new AsyncLocalStorage<{ until: number }>();

/** The signal of the call this code runs in: what a routine uses when its caller gave none. */
export const runningSignal = (): AbortSignal | undefined => scopes.getStore()?.signal;
/** Whether the call this code runs in was given up: whatever it held was let go by the cleanup and may belong to the next call. */
export function givenUp(): boolean {
  for (let s = scopes.getStore(); s; s = s.parent) if (s.closed) return true;
  return false;
}
export const inCleanup = (): boolean => cleaning.getStore() !== undefined;
/** Runs a cleanup: its input passes although the call is stopped, for at most ms. */
export const cleanup = <T>(fn: () => Promise<T>, ms = Infinity): Promise<T> => cleaning.run({ until: Math.min(cleaning.getStore()?.until ?? Infinity, Date.now() + ms) }, fn);

/** Why no input may be sent right now, or undefined. own: the Player's stop signal (the process is stopping). */
export function inputStop(own?: AbortSignal): Cancelled | undefined {
  const s = scopes.getStore();
  if (s && givenUp()) return cancelledOf(s.signal);
  const c = cleaning.getStore();
  if (c) return Date.now() > c.until ? new Cancelled('timeout') : undefined;
  if (own?.aborted) return cancelledOf(own);
  return s?.signal.aborted ? cancelledOf(s.signal) : undefined;
}

/** A wish, not a stop: the code that runs in fn may ask endWanted() and end at its next safe point (a build between two entries). Input still passes. */
const soon = new AsyncLocalStorage<() => boolean | EndWish>();
/** What the call is asked to end for: an order (new, changed or withdrawn), or an urgent one. */
export type EndWish = 'order' | 'urgent';
export const endingSoon = <T>(wanted: () => boolean | EndWish, fn: () => T): T => soon.run(wanted, fn);
export const endWish = (): EndWish | undefined => { const w = soon.getStore()?.(); return w === true ? 'order' : w || undefined; };
export const endWanted = (): boolean => endWish() !== undefined;

/** Waits ms, or until the signal is aborted. */
export function rest(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal?.aborted) return done();
    const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', end); done(); };
    const timer = setTimeout(end, Math.max(0, ms));
    signal?.addEventListener('abort', end, { once: true });
  });
}

/** How long a stopped call may take to come to its safe point and report, and how long the cleanup after it may send input. */
export const SETTLE_MS = 2000;
export const CLEANUP_MS = 2000;
const WATCH_EVERY_MS = 500;

/** What the cleanup needs of the hands; the real Player has all of it, a test fake may have less. */
export type StopHands = { releaseAll?: () => Promise<void>; neutral?: (ms: number) => Promise<{ ok: boolean; open: string[] }>; stopSignal?: AbortSignal };
/** A clock that may leave out the time the process was paused (activeClock in agent/src/loop.ts). */
export type StopClock = { now(): number };
export type StopOptions = {
  hands: StopHands;
  /** The call is stopped with reason timeout after this long. */
  limitMs: number;
  /** The clock the limit is counted on; the default is the wall clock. */
  clock?: StopClock;
  /** Any of these stops the call too, with its own reason. The stop signal of the hands is always one of them. */
  signals?: AbortSignal[];
  /** Asked at the start and every half second while the call runs: a reason stops the call. A throw counts as none. */
  watch?: () => Promise<StopReason | { why: StopReason; words: string } | undefined>;
  settleMs?: number;
};
/** why: set when the call was stopped. settled: it came to an end by itself (value or error is set); if not it was given up and can send nothing any more. */
export type Stopped<T> = { value?: T; error?: unknown; why?: StopReason; /** With why: its words. */ words?: string; settled: boolean; /** What the cleanup could not close. */ open?: string[] };

/**
 * Runs one call that can be stopped. After a stop: keys and buttons are released at once, the call gets settleMs to come to a safe
 * point and say what it did, then windows are closed and the hand is emptied (at most CLEANUP_MS). When this returns, nothing the
 * call started can send input.
 */
export async function stoppable<T>(work: (signal: AbortSignal) => Promise<T>, o: StopOptions): Promise<Stopped<T>> {
  const own = new AbortController();
  const parent = scopes.getStore();
  const signal = AbortSignal.any([own.signal, ...(o.signals ?? []), ...(o.hands.stopSignal ? [o.hands.stopSignal] : []), ...(parent ? [parent.signal] : [])]);
  if (signal.aborted) return { why: stopReason(signal), words: cancelledOf(signal).words, settled: true }; // never started
  const scope: Scope = { signal, ...(parent ? { parent } : {}), closed: false };
  const over = new AbortController(); // ends the waits below with the call
  const clock = o.clock ?? Date, until = clock.now() + o.limitMs;
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => { timer = setTimeout(() => { if (clock.now() < until) arm(); else own.abort(new Cancelled('timeout')); }, Math.max(0, until - clock.now())); }; // a timer that ran through a pause is early
  arm();
  if (o.watch) void watching(o.watch, own, signal, over.signal);
  type Out = { value?: T; error?: unknown };
  const run: Promise<Out> = scopes.run(scope, async () => work(signal)).then((value) => ({ value }), (error: unknown) => ({ error }));
  const stop = new Promise<undefined>((r) => signal.addEventListener('abort', () => r(undefined), { once: true }));
  let out = await Promise.race([run, stop]);
  clearTimeout(timer!);
  over.abort();
  if (!signal.aborted) return { ...out, settled: true };
  const released = quiet(o.hands.releaseAll?.()); // first of all: a walking character stands still
  if (!out) out = await bounded(run, o.settleMs ?? SETTLE_MS);
  scope.closed = true;
  await bounded(released, CLEANUP_MS);
  const n = o.hands.neutral ? await bounded(quiet(o.hands.neutral(CLEANUP_MS)), CLEANUP_MS + 200) : undefined;
  return { ...out, why: stopReason(signal), words: cancelledOf(signal).words, settled: out !== undefined, ...(n && !n.ok ? { open: n.open } : {}) };
}

async function watching(ask: NonNullable<StopOptions['watch']>, own: AbortController, signal: AbortSignal, over: AbortSignal): Promise<void> {
  const ended = AbortSignal.any([signal, over]);
  while (!ended.aborted) {
    let why: Awaited<ReturnType<typeof ask>>;
    try { why = await ask(); } catch { /* a failed read is no reason to stop */ }
    if (why && !ended.aborted) own.abort(typeof why === 'string' ? new Cancelled(why) : new Cancelled(why.why, why.words));
    await rest(WATCH_EVERY_MS, ended);
  }
}
const quiet = async <T>(p?: Promise<T>): Promise<T | undefined> => { try { return await p; } catch { return undefined; } };
async function bounded<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  const over = new AbortController();
  try { return await Promise.race([p, rest(ms, over.signal).then(() => undefined)]); } finally { over.abort(); }
}
