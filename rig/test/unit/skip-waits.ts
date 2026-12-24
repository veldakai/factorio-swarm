// Test helper: waits take no real time. setTimeout, setInterval and Date.now run on one virtual clock that jumps to the next timer as
// soon as nothing else is left to do, so order and durations stay as they were. Only for tests whose fakes answer without
// real I/O. Importing it is enough; each test file has its own process.
const real = { now: Date.now, immediate: setImmediate };
type Timer = { due: number; every?: number; held: boolean; run: () => void; ref(): Timer; unref(): Timer };
const timers = new Set<Timer>();
let ahead = 0, pumping = false;

function pump(): void {
  pumping = false;
  let next: Timer | undefined;
  for (const t of timers) if (!next || t.due < next.due) next = t;
  if (!next) return;
  ahead = Math.max(ahead, next.due - real.now());
  if (next.every === undefined) timers.delete(next);
  else next.due += next.every;
  arm();
  next.run();
}
function arm(): void {
  if (!pumping && [...timers].some((t) => t.held)) { pumping = true; real.immediate(pump); }
}

Date.now = () => real.now() + ahead;
function add(f: (...a: unknown[]) => void, ms: number, args: unknown[], repeat: boolean): Timer {
  const t: Timer = {
    due: Date.now() + Math.max(1, ms), ...(repeat ? { every: Math.max(1, ms) } : {}), held: true, run: () => f(...args),
    ref: () => { t.held = true; arm(); return t; }, unref: () => { t.held = false; return t; },
  };
  timers.add(t);
  arm();
  return t;
}
const clear = (t: Timer) => { timers.delete(t); };
globalThis.setTimeout = ((f: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => add(f, ms, args, false)) as unknown as typeof setTimeout;
globalThis.setInterval = ((f: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => add(f, ms, args, true)) as unknown as typeof setInterval;
globalThis.clearTimeout = clear as unknown as typeof clearTimeout;
globalThis.clearInterval = clear as unknown as typeof clearInterval;
