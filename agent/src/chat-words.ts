// The lines the code itself types into game chat, in plain words for people watching: titles, never ids.
import { gpsTag } from '../../rig/src/chat-text.ts';

/** "science-line-1" -> "Science line": the charter name without its version number, as words. */
export function charterTitle(name: string): string {
  const w = name.replace(/-\d+$/, '').replace(/-/g, ' ').trim();
  return w ? w[0]!.toUpperCase() + w.slice(1) : name;
}

/** A title cut to about 60 characters. */
export const cutTitle = (s: string, n = 60): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length <= n ? t : t.slice(0, n - 3).trimEnd() + '...'; };

/** Text with each known id (goal or unit) replaced by its title and request, task or unit numbers (r48, t13) dropped. */
export function plainWords(text: string, known: Map<string, string> = new Map()): string {
  let t = text.replace(/\s+/g, ' ');
  for (const id of [...known.keys()].sort((a, b) => b.length - a.length)) t = t.split(id).join(cutTitle(known.get(id)!));
  return t.replace(/\b[rtbu]\d+\b/g, '').replace(/\s+([,;.)])/g, '$1').replace(/\(\s+/g, '(').replace(/\(\s*\)/g, '').replace(/ {2,}/g, ' ').trim();
}

export const stageDoneLine = (name: string, next: string): string => `Stage done: ${charterTitle(name)}. Next: ${charterTitle(next)}.`;
export const ALL_DONE_LINE = 'All planned work is done: I keep improving the base; tell me if you want something else.';
export const WAITING_RESPAWN_LINE = 'Still waiting to respawn.';
export const MODEL_DOWN_LINE = 'My AI is not answering, I keep the base fuelled and try again.';
export const MODEL_BACK_LINE = 'My AI answers again, back to work.';

const why110 = (why: string): string => cutTitle(why, 110);
export const stuckParkedLine = (titles: string, why: string): string => `I am stuck on ${cutTitle(titles)} (${why110(why)}); nothing else to do, so I wait and try again when something changes.`.slice(0, 250);
export const stuckAgainLine = (titles: string, why: string): string => `I am stuck on ${cutTitle(titles)} (${why110(why)}), looking again in a few minutes.`.slice(0, 250);
export const retiredLine = (titles: string, rounds: number): string => `I stopped retrying ${cutTitle(titles)} on my own after ${rounds} tries; tell me in chat what to do and I look again.`.slice(0, 250);

export const deathLine = (killedByBiters: boolean, at: { x: number; y: number }): string => `I was killed${killedByBiters ? ' by biters' : ''} at ${gpsTag(at)}; back in a moment.`;
export const claimLine = (center: { x: number; y: number }, w: number, h: number, purpose: string): string => `Working at ${gpsTag(center)} (${w}x${h} tiles): ${purpose}`;
