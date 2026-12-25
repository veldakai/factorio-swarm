// Ctrl-C and kill: everything the evaluation started is closed before the process exits. Code that starts something
// (a slot, a throwaway server) registers its cleanup here; the first SIGINT, SIGTERM or SIGHUP runs them all, once, with a limit.
// Locks are released by their own exit handlers when the process exits.
type Cleanup = () => Promise<void> | void;
const cleanups = new Set<Cleanup>();
let installed = false;
let running: Promise<void> | undefined;

/** Runs every registered cleanup (each one's failure is ignored) within limitMs. */
export function runCleanups(limitMs = 45_000): Promise<void> {
  running ??= (async () => {
    const all = Promise.all([...cleanups].map(async (f) => { try { await f(); } catch { /* best effort */ } }));
    await Promise.race([all, new Promise((r) => setTimeout(r, limitMs))]);
  })();
  return running;
}

/** Registers a cleanup and returns the function that removes it (call it when the thing is closed normally). */
export function onShutdown(f: Cleanup): () => void {
  cleanups.add(f);
  if (!installed) {
    installed = true;
    for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
      process.on(sig, () => { void runCleanups().finally(() => process.exit(code)); });
    }
  }
  return () => { cleanups.delete(f); };
}
