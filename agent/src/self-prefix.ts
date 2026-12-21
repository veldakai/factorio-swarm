// The game shows "NAME: text" for every chat line, so a line that starts with the speaker's own name shows it twice.
// stripSelfPrefix drops that one leading "OWNNAME: " (case-insensitive); a line that addresses someone else keeps its prefix.

export function stripSelfPrefix(text: string, me: string): string {
  const m = /^\s*([^:\s][^:]{0,30}):\s+(?=\S)/.exec(text);
  return m && m[1]!.trim().toLowerCase() === me.toLowerCase() ? text.slice(m[0].length) : text;
}

/** The same hands with chat() stripped of the agent's own name: the one place where a line is typed. Everything else passes through. */
export function withoutSelfPrefix<T extends { chat(text: string): Promise<unknown> }>(hands: T, me: string): T {
  return new Proxy(hands, { get(t, k, r) { return k === 'chat' ? (text: string) => t.chat(stripSelfPrefix(text, me)) : Reflect.get(t, k, r); } });
}
