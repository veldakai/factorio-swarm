// The game shows "NAME: text" for every chat line, so a line that starts with the speaker's own name shows it twice.
// stripSelfPrefix drops that one leading "OWNNAME: " (case-insensitive); a line that addresses someone else keeps its prefix.
// A place in a line said on another planet gets that planet's name, or the reader's click opens Nauvis.
import { parseGps, tagsOn } from '../../rig/src/chat-text.ts';

export function stripSelfPrefix(text: string, me: string): string {
  const m = /^\s*([^:\s][^:]{0,30}):\s+(?=\S)/.exec(text);
  return m && m[1]!.trim().toLowerCase() === me.toLowerCase() ? text.slice(m[0].length) : text;
}

type Speaker = { chat(text: string): Promise<unknown>; self?(): Promise<{ surface?: string }> };

/** The same hands with chat() stripped of the agent's own name and its places on the right planet: the one place where a line is typed. Everything else passes through. */
export function withoutSelfPrefix<T extends Speaker>(hands: T, me: string): T {
  const say = async (t: T, text: string): Promise<unknown> => {
    const line = stripSelfPrefix(text, me);
    if (!parseGps(line).some((p) => !p.surface)) return t.chat(line);
    const here = await t.self?.().then((s) => s.surface, () => undefined); // unread: the line goes as it is
    return t.chat(tagsOn(line, here));
  };
  return new Proxy(hands, { get(t, k, r) { return k === 'chat' ? (text: string) => say(t, text) : Reflect.get(t, k, r); } });
}
