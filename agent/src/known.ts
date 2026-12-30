// What the agent has built and knows, as short lines for a task prompt. Read only from Memory: facts the agent's own looks
// wrote (hover panels, kind "at") and the placements it made (kind "placed"). Nothing is read from the game here.
import { beltFill } from './belt-fill.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import type { Clock, Memory } from '../../rig/src/memory.ts';
import type { Hovered, Pos } from '../../rig/src/senses.ts';

/** What the place tool remembers: the entity it put down, before any hover of it. */
export type Placed = { name: string; position: Pos; /** A tile of this long belt ("x,y to x,y"): all of them are one line. */ way?: string };
export const KNOWN_CAP = 12;
const SKIP_TYPES = new Set(['resource', 'tree', 'simple-entity', 'fish', 'cliff', 'character', 'item-entity']);
const SKIP_NAMES = /^crash-site/; // the wreck the game starts with is not something the agent built
const r1 = (n: number) => Math.round(n * 10) / 10;
const where = (p: Pos) => `${r1(p.x)}, ${r1(p.y)}`;
const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

export type Known = { name: string; position: Pos; looked: boolean; stale: boolean; ageTicks?: number; line: string };

function age(ticks: number): string {
  const s = Math.round(ticks / 60);
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
}
const count = (l?: { name: string; count: number }[]) => (l ?? []).reduce((s, i) => s + i.count, 0);

function describe(h: Hovered): string {
  const parts: string[] = [];
  if (h.mining_target) parts.push(`on ${h.mining_target.name}`);
  if (h.drop_target) parts.push(`output into ${h.drop_target.name} at ${where(h.drop_target.position)}`);
  else if (h.type === 'mining-drill') parts.push('output on the ground');
  if (h.fuel?.length) parts.push(`fuel ${h.fuel.map((i) => `${i.count} ${i.name}`).join(', ')}`);
  else if (h.type === 'mining-drill' || /furnace|boiler/.test(h.name)) parts.push('no fuel');
  // A belt's sum runs over several tiles: worded as such, as look_at says it.
  if (h.contents?.length) parts.push(/^(transport-belt|underground-belt|splitter)$/.test(h.type) ? beltFill(h.type, h.contents) : `holds ${h.contents.slice(0, 4).map((i) => `${i.count} ${i.name}`).join(', ')}`);
  if (h.status) parts.push(h.status);
  return parts.join('; ');
}

/** Every entity the agent knows of, once each: a hover fact wins over a placement at the same spot. Stale first, then nearest to `from`. */
export function knownThings(memory: Memory, now: Clock, from?: Pos, mine?: (name: string, position: Pos) => boolean): Known[] {
  const out: Known[] = [];
  for (const key of memory.keys('at')) {
    const f = memory.recall<Hovered>('at', key, now);
    if (!f || !f.value.name || !f.value.position || SKIP_TYPES.has(f.value.type) || SKIP_NAMES.test(f.value.name)) continue;
    const h = f.value;
    const base = `${h.name} at ${where(h.position)}`;
    const what = describe(h);
    out.push({ name: h.name, position: h.position, looked: true, stale: f.stale, ageTicks: f.ageTicks,
      line: `${base}${what ? `: ${what}` : ''}; looked ${age(f.ageTicks)} ago${f.stale ? ' (stale: look_at it again)' : ''}${mine && !mine(h.name, h.position) ? ' [not placed by you]' : ''}` });
  }
  const ways = new Map<string, Placed[]>();
  for (const key of memory.keys('placed')) {
    const f = memory.recall<Placed>('placed', key, now);
    if (f?.value.way) { ways.set(f.value.way, [...(ways.get(f.value.way) ?? []), f.value]); continue; }
    if (!f || out.some((k) => k.name === f.value.name && dist(k.position, f.value.position) < 1)) continue;
    out.push({ name: f.value.name, position: f.value.position, looked: false, stale: true, line: `${f.value.name} at ${where(f.value.position)}: you placed it, not looked at yet` });
  }
  for (const [way, parts] of ways) {
    const p = from ? parts.reduce((a, b) => (dist(b.position, from) < dist(a.position, from) ? b : a)) : parts[0]!;
    out.push({ name: p.name, position: p.position, looked: false, stale: false, line: `long belt ${way}: ${parts.length} parts of it stood when you laid or checked it with long_belt` });
  }
  const d = (k: Known) => (from ? dist(k.position, from) : 0);
  return out.sort((a, b) => Number(b.stale) - Number(a.stale) || d(a) - d(b));
}

/** The "what you have built and know" lines of a task prompt, capped. Empty when nothing is known. */
export function knownLines(memory: Memory, now: Clock, from?: Pos, cap = KNOWN_CAP, mine?: (name: string, position: Pos) => boolean): string[] {
  const all = knownThings(memory, now, from, mine);
  if (!all.length) return [];
  const lines = all.slice(0, cap).map((k) => `- ${k.line}${from ? ` (${Math.round(dist(k.position, from))} tiles away)` : ''}`);
  if (all.length > cap) lines.push(`- and ${all.length - cap} more`);
  return ['What you have built and know (from your own looks and placements; stale ones need a look_at before they count):', ...lines];
}

/** What a teammate said it built, from Memory (kind 'told', written by the team from the board): shown apart from the looks, and never read by a goal check. */
export function toldLines(memory: Memory, nowMs: number, cap = 8): string[] {
  const facts = memory.keys('told').map((k) => memory.recall<{ name: string; position: Pos; by: string; at?: number; unit: string }>('told', k, { tick: 0, wall: 0 })?.value).filter((v): v is NonNullable<typeof v> => !!v);
  if (!facts.length) return [];
  const groups = new Map<string, typeof facts>();
  for (const f of facts) groups.set(`${f.by}|${f.unit}|${f.at ?? ''}`, [...(groups.get(`${f.by}|${f.unit}|${f.at ?? ''}`) ?? []), f]);
  const lines = [...groups.values()].slice(0, cap).map((g) => {
    const f = g[0]!;
    return `- ${f.by} says (${f.unit}${f.at !== undefined ? `, ${age(Math.max(0, nowMs - f.at) / 1000 * 60)} ago` : ''}): ${g.map((x) => `${x.name} at ${where(x.position)}`).join('; ')}`;
  });
  return ['What teammates told you (their word, not your looks: walk there and look_at before it counts for your own checks):', ...lines];
}

/** What the agent knows, as one string: names, places and whether each was looked at (not ages). Equal strings mean the known list did not change. */
export function knownSignature(memory: Memory, now: Clock): string {
  return knownThings(memory, now).map((k) => `${k.name}@${where(k.position)}${k.looked ? '+' : '-'}`).sort().join('|');
}

/** Whether the point lies on this thing. Its size is the game data's for north; a belt or splitter turned east or west swaps it. */
function covers(name: string, thing: { position: Pos; direction?: number }, p: Pos): boolean {
  const [a = 1, b = 1] = loadGameData().tiers[name]?.size?.split('x').map(Number) ?? [];
  // Turned and not told which way: only the short side, so that a neighbour is never taken for it.
  const [w, h] = thing.direction === undefined ? [Math.min(a, b), Math.min(a, b)] : thing.direction % 8 === 4 ? [b, a] : [a, b];
  return Math.abs(thing.position.x - p.x) < w / 2 && Math.abs(thing.position.y - p.y) < h / 2;
}

/**
 * The agent took this entity back (pick up): it is no longer known, however it was remembered.
 * onIt: the point is any point on the thing (a look that found nothing there), not only its centre.
 */
export function forgetEntity(memory: Memory, name: string, position: Pos, onIt = false): void {
  const now = { tick: 0, wall: 0 };
  for (const kind of ['at', 'lab', 'placed', 'fed']) {
    for (const key of memory.keys(kind)) {
      const v = memory.recall<{ name?: string; position?: Pos; direction?: number }>(kind, key, now)?.value;
      if (v?.name === name && v.position && (dist(v.position, position) < 0.5 || (onIt && covers(name, { position: v.position, direction: v.direction }, position)))) memory.forget(kind, key);
    }
  }
}

/** The remembered ones of this entity whose look is stale: where look_at should go to settle a check that is unknown. */
export function staleOf(memory: Memory, now: Clock, entity: string, from?: Pos, cap = 8): string[] {
  const list = knownThings(memory, now, from).filter((k) => k.name === entity && k.stale);
  const lines = list.slice(0, cap).map((k) => `${k.name} at ${where(k.position)}${k.looked ? ` (last look ${age(k.ageTicks ?? 0)} old)` : ' (never looked at)'}`);
  if (list.length > cap) lines.push(`and ${list.length - cap} more`);
  return lines;
}

/** Names the agent has built or looked at, for checking a claim: Memory plus the entities of goals already done. */
export function knownNames(memory: Memory, now: Clock, extra: string[] = []): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of knownThings(memory, now)) m.set(k.name, (m.get(k.name) ?? 0) + 1);
  for (const n of extra) if (!m.has(n)) m.set(n, 1);
  return m;
}

/**
 * A blocked claim that says an entity does not exist, or that only one exists, while the agent's own Memory (or a latched goal) holds
 * it (or more of it). Returns the entity name, or undefined. Words are matched loosely: a false refusal costs one attempt, the list it
 * comes with is the answer to the claim.
 */
export function contradicted(reason: string, names: Map<string, number>): string | undefined {
  const text = reason.toLowerCase().replace(/[-_]/g, ' ');
  const qualifier = '(?:(?!more|spare|extra|free|empty|working|running|fuelled|fueled|powered|usable|fuel|left)\\w+\\s+)?';
  // The noun phrase must end at the entity: "no drill spots left on the patch" denies a place to build, not the drill.
  const notLeft = '(?=\\s*(?:[.,;:!?)]|$)|\\s+(?:placed|built|made|exists?|existing|yet|anywhere|here|there|nearby|around|at all|so|and|but|because|which|that|on|near|in the world|standing)\\b)';
  for (const [name, n] of names) {
    const full = name.replace(/-/g, ' ');
    const short = full.split(' ').pop()!;
    for (const alias of new Set([full, short])) {
      const word = `${alias.replace(/[.*+?^${}()|[\]\\\\]/g, '\\$&')}(?:e?s)?`;
      const none = new RegExp(
        `\\b(?:no|zero|0|not any|none of the|without any|never (?:built|placed|made))\\s+${qualifier}${word}\\b${notLeft}`
        + `|\\b${word}\\s+(?:does not|doesn't|do not|don't|did not|didn't|is not|isn't|are not|aren't)\\s+(?:exist|there|built|placed|standing)\\b`
        + `|\\b(?:have|has|built|placed|there is|there are)\\s+(?:not|no)\\s+${qualifier}${word}\\b${notLeft}`);
      if (none.test(text)) return name;
      if (n > 1 && new RegExp(`\\bonly\\s+(?:one|1|a single|a lone)\\s+(?:\\w+\\s+)?${word}\\b`).test(text)) return name;
    }
  }
  return undefined;
}
