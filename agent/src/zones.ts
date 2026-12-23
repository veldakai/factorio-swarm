// Zones: on a wide base each agent looks after its own area. This file holds the geometry (dividing the places we own among the agents) and
// the text of a zone, as the owner types it and as prompts show it. The board (board.ts) keeps the zones and says when they are computed.
import type { Pos, Rect } from './board.ts';

export type Zone = { agent: string; rect: Rect };
/** A part of the base with turrets; the weight grows with the attacks seen there. */
export type Place = Pos & { weight: number };

/** The base is wide, and is divided, when its places lie farther apart than this. */
export const WIDE_TILES = 250;
/** Turrets this near the first of a group are one place. */
export const GROUP_TILES = 40;
/** A side without a limit (JSON holds no Infinity). */
const OPEN = 1_000_000;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

/** The turrets in groups, each at its middle. One turret alone with no group near is no place: an outpost turret does not make a base wide. */
export function placesOfTurrets(turrets: Pos[], raids: (Pos & { n: number })[] = []): Place[] {
  const groups: { first: Pos; x: number; y: number; n: number }[] = [];
  for (const t of [...turrets].sort((a, b) => a.x - b.x || a.y - b.y)) {
    let g = groups.find((o) => dist(o.first, t) <= GROUP_TILES);
    if (!g) groups.push(g = { first: t, x: 0, y: 0, n: 0 });
    g.x += t.x; g.y += t.y; g.n++;
  }
  return groups.filter((g) => g.n > 1 || groups.some((o) => o !== g && dist(o.first, g.first) <= 2 * GROUP_TILES)).map((g) => {
    const at = { x: g.x / g.n, y: g.y / g.n };
    return { ...at, weight: 1 + Math.min(4, raids.reduce((n, r) => n + (dist(r, at) <= GROUP_TILES ? r.n : 0), 0)) };
  });
}

/** The longer side of the box round the places. */
export const widthOf = (places: Pos[]): number => (places.length
  ? Math.max(...(['x', 'y'] as const).map((k) => Math.max(...places.map((p) => p[k])) - Math.min(...places.map((p) => p[k])))) : 0);

/** Cuts the places in n parts of about the same weight, across the longer side and through a wide gap where there is one. The parts cover the whole map. */
function cut(places: Place[], n: number, rect: Rect): { rect: Rect; home: Pos }[] {
  const total = places.reduce((s, p) => s + p.weight, 0);
  const home = { x: Math.round(places.reduce((s, p) => s + p.x * p.weight, 0) / total), y: Math.round(places.reduce((s, p) => s + p.y * p.weight, 0) / total) };
  if (n < 2 || places.length < 2) return [{ rect, home }];
  const side = (k: 'x' | 'y') => Math.max(...places.map((p) => p[k])) - Math.min(...places.map((p) => p[k]));
  const k = side('x') >= side('y') ? 'x' : 'y', row = [...places].sort((a, b) => a[k] - b[k]);
  let best: { i: number; left: number; score: number } | undefined;
  for (const left of new Set([Math.floor(n / 2), Math.ceil(n / 2)])) {
    let weight = 0;
    for (let i = 1; i < row.length; i++) {
      weight += row[i - 1]!.weight;
      if (row.length >= n && (i < left || row.length - i < n - left)) continue; // a place for everyone
      const score = Math.abs(weight / total - left / n) - 0.5 * (row[i]![k] - row[i - 1]![k]) / Math.max(1, side(k));
      if (!best || score < best.score) best = { i, left, score };
    }
  }
  const { i, left } = best!, at = Math.round((row[i - 1]![k] + row[i]![k]) / 2);
  return [...cut(row.slice(0, i), left, { ...rect, [`${k}2`]: at }), ...cut(row.slice(i), n - left, { ...rect, [`${k}1`]: at })];
}

/** One area for each agent (fewer when there are fewer places), so that all agents together are nearest to the middles of theirs (agents: name and usual place). */
export function divide(places: Place[], agents: (Pos & { agent: string })[]): Zone[] {
  if (!places.length || !agents.length) return [];
  const parts = cut(places, agents.length, { x1: -OPEN, y1: -OPEN, x2: OPEN, y2: OPEN });
  const row = [...agents].sort((a, b) => (a.agent < b.agent ? -1 : 1)); // a tie does not depend on the order given
  // best way to give the parts so far to a set of agents (a bit each): the smallest total distance
  let best = new Map<number, { d: number; who: number[] }>([[0, { d: 0, who: [] }]]);
  for (const part of parts) {
    const next: typeof best = new Map();
    for (const [set, b] of best) for (const [i, a] of row.entries()) {
      if (set & (1 << i)) continue;
      const d = b.d + dist(part.home, a), had = next.get(set | (1 << i));
      if (!had || d < had.d) next.set(set | (1 << i), { d, who: [...b.who, i] });
    }
    best = next;
  }
  const { who } = [...best.values()].reduce((p, q) => (q.d < p.d ? q : p));
  return parts.map((part, i) => ({ agent: row[who[i]!]!.agent, rect: part.rect }));
}

/** "x -150..-40, y > 100"; "everywhere" without a limit. */
export function zoneText(r: Rect): string {
  const one = (k: string, a: number, b: number) => (a <= -OPEN ? (b >= OPEN ? '' : `${k} < ${b}`) : b >= OPEN ? `${k} > ${a}` : `${k} ${a}..${b}`);
  return [one('x', r.x1, r.x2), one('y', r.y1, r.y2)].filter(Boolean).join(', ') || 'everywhere';
}

/** Reads what zoneText writes, as an owner types it; undefined: not a zone. */
export function parseZone(text: string): Rect | undefined {
  const r: Rect = { x1: -OPEN, y1: -OPEN, x2: OPEN, y2: OPEN }, seen = new Set<string>();
  for (const part of text.trim().split(/\s*(?:,|\band\b)\s*/i)) {
    const m = /^([xy])\s*(?:(-?\d+)\s*\.\.\s*(-?\d+)|([<>])\s*(-?\d+))$/i.exec(part);
    if (!m || seen.has(m[1]!.toLowerCase())) return undefined;
    const k = m[1]!.toLowerCase() as 'x' | 'y';
    seen.add(k);
    const [a, b] = m[4] === '<' ? [-OPEN, Number(m[5])] : m[4] === '>' ? [Number(m[5]), OPEN] : [Number(m[2]), Number(m[3])];
    if (a >= b) return undefined;
    r[`${k}1`] = a; r[`${k}2`] = b;
  }
  return r;
}
