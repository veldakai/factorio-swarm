// The "asked once" guard: a call that would do something its caller should know of first is answered instead, and the same call again
// within 2 minutes goes through. Kept by bridge, so by agent process.
export const ASKED_AGAIN_MS = 2 * 60_000;
const asked = new WeakMap<object, Map<string, number>>();

/** again: this was answered within the last 2 minutes. note(): it is answered now. */
export function askedAgain(via: object, key: string): { again: boolean; note: () => void } {
  const mine = asked.get(via) ?? new Map<string, number>();
  asked.set(via, mine);
  return { again: Date.now() - (mine.get(key) ?? -Infinity) <= ASKED_AGAIN_MS, note: () => { mine.set(key, Date.now()); } };
}
