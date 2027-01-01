// A hook of the step loop that looks at the game runs only when it is due: after a set time, or when what it depends on changed.

/**
 * `run`, at most every `everyMs`; sooner, but not before `minMs`, when `key` differs from the last run's. In between it answers undefined:
 * what a run said was told then.
 */
export function whenDue<T>(o: { everyMs: number | ((key: unknown) => number); minMs?: number; run: () => Promise<T>; key?: () => Promise<unknown>; now?: () => number }): () => Promise<T | undefined> {
  const now = o.now ?? Date.now;
  let at = -Infinity, last: unknown;
  return async () => {
    const key = await o.key?.(), since = now() - at;
    if (since < (typeof o.everyMs === 'number' ? o.everyMs : o.everyMs(key)) && (key === last || since < (o.minMs ?? 0))) return undefined;
    at = now(); last = key;
    return o.run();
  };
}
