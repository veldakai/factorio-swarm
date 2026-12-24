// The lines the code itself types into game chat, in plain words for people watching: titles, never ids.
import { gpsTag } from '../../rig/src/chat-text.ts';

/** "science-line-1" -> "Science line": the charter name without its version number, as words. */
export function charterTitle(name: string): string {
  const w = name.replace(/-\d+$/, '').replace(/-/g, ' ').trim();
  return w ? w[0]!.toUpperCase() + w.slice(1) : name;
}

/** Text cut at a word boundary to at most n characters, never in the middle of a word and without dots. */
export function wordCut(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const c = t.slice(0, n + 1), sp = c.lastIndexOf(' ');
  return (sp > 0 ? c.slice(0, sp) : t.slice(0, n)).replace(/[\s,;:(-]+$/, '');
}


/** Text with each known id (goal or unit) replaced by its title and request, task or unit numbers (r48, t13) dropped. */
export function plainWords(text: string, known: Map<string, string> = new Map()): string {
  let t = text.replace(/\s+/g, ' ');
  // Whole hyphenated ids only (never inside a longer word or id); a one-word id reads as a word and stays. Other hyphenated names (entities, items) become words.
  for (const id of [...known.keys()].sort((a, b) => b.length - a.length)) {
    if (!id.includes('-')) continue;
    t = t.replace(new RegExp(`(?<![\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), () => known.get(id)!);
  }
  t = t.replace(/\b[a-z]+(?:-[a-z]+)+\b/g, (m) => known.has(m) ? m : m.replace(/-/g, ' '));
  return t.replace(/\b[rtbu]\d+\b/g, '').replace(/\s+([,;.)])/g, '$1').replace(/\(\s+/g, '(').replace(/\(\s*\)/g, '').replace(/ {2,}/g, ' ').trim();
}

export const stageDoneLine = (name: string, next: string): string => `Stage done: ${charterTitle(name)}. Next: ${charterTitle(next)}.`;
/** The base is past what this stage asks for. */
export const stageSkipLine = (next: string): string => `This base is past its first goals. Next: ${charterTitle(next)}.`;
/** The stage moves on with blocked goals left open: which one by title (and how many more). */
export const stageOpenLine = (name: string, next: string, titles: string[]): string => `Moving on to ${charterTitle(next)}. Still open from ${charterTitle(name)}: ${wordCut(titles[0] ?? 'some work', 100)}${titles.length > 1 ? ` and ${titles.length - 1} more` : ''}; I keep an eye on it.`;
export const ALL_DONE_LINE = 'All planned work is done: I keep improving the base; tell me if you want something else.';
export const WAITING_RESPAWN_LINE = 'Still waiting to respawn.';
export const MODEL_DOWN_LINE = 'My AI is not answering, I keep the base fuelled and try again.';
export const MODEL_SPENT_LINE = 'My AI has used up its allowance for this hour. I keep the base fuelled, and answer you when it is back.';
/** The plan has no room until a time that is known: the hour, and the day when it is not today. */
export function planSpentLine(untilMs: number, now: number = Date.now()): string {
  const d = new Date(untilMs), day = d.toDateString() === new Date(now).toDateString() ? '' : `on ${d.getDate()} ${d.toLocaleString('en', { month: 'long' })} `;
  return `My AI has used up its share for now and is back ${day}at ${d.toTimeString().slice(0, 5)}. I keep the base fuelled, and answer you then.`;
}
export const MODEL_BACK_LINE = 'My AI answers again, back to work.';

const MAX_LINE = 250;
/** The one stuck line: which goal by title (the first, "and N more" for others), its count when known, and when I look again. */
export function stuckLine(titles: string, why: string): string {
  const all = titles.split('; ').map((s) => s.trim()).filter(Boolean);
  const more = all.length > 1 ? ` and ${all.length - 1} more` : '';
  const reason = why.replace(/^I cannot confirm it:\s*/, '');
  const count = /\b(\d+ of \d+)\b/.exec(reason)?.[1];
  const named = !count && reason && !/^(its attempts ran out|nothing to do)$/i.test(reason.trim()) ? wordCut(reason, 70) : '';
  const detail = count ?? named;
  const tail = `${detail ? ` (${detail})` : ''}. I will look again in a few minutes; tell me if you see why.`;
  const fixed = `Stuck: "" does not hold`.length + more.length + tail.length;
  return `Stuck: "${wordCut(all[0] ?? 'the current work', Math.min(100, MAX_LINE - fixed))}"${more} does not hold${tail}`;
}

export const deathLine = (killedByBiters: boolean, at: { x: number; y: number; surface?: string }): string => `I was killed${killedByBiters ? ' by biters' : ''} at ${gpsTag(at)}; back in a moment.`;
export const claimLine = (center: { x: number; y: number }, w: number, h: number, purpose: string): string => `Working at ${gpsTag(center)} (${w}x${h} tiles): ${purpose}`;
