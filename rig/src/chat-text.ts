// Places in chat, the way players write them: Factorio rich text. [gps=x,y] (or [gps=x,y,surface]) shows as a map
// marker you can click; [item=NAME] and [entity=NAME] show icons. Pure text functions, no game access: speaking
// (positions given as data or typed plainly become tags) and hearing (tags in a line become positions).
import { HOME } from './place.ts';

export type Place = { x: number; y: number; surface?: string };

const NUM = '-?\\d+(?:\\.\\d+)?';
const GPS = new RegExp(`\\[gps=(${NUM}),(${NUM})(?:,([^\\]]+))?\\]`, 'g');
const SURFACE = /^[A-Za-z0-9_-][A-Za-z0-9_ -]{0,40}$/;
const NAME = /^[a-z0-9][a-z0-9-]{0,60}$/;

/** The tag for a place: rounded integers; the surface only when it or the speaker's is not Nauvis (a reader at home takes a bare tag for one there). */
export function gpsTag(p: Place, here?: string): string {
  const on = p.surface && SURFACE.test(p.surface) ? p.surface : here;
  const s = on && (on !== HOME || (here ?? HOME) !== HOME) ? `,${on}` : '';
  return `[gps=${Math.round(p.x)},${Math.round(p.y)}${s}]`;
}

/** The line with the speaker's surface in every tag that names none: a bare tag opens on Nauvis, whoever sent it and from where. */
export const tagsOn = (text: string, here?: string): string =>
  (!here || here === HOME || !SURFACE.test(here) ? text : text.replace(GPS, (all: string, a: string, b: string, on?: string) => (on ? all : `[gps=${a},${b},${here}]`)));

/** The positions named by [gps=...] tags in a line, in order. A malformed tag (no numbers, one number) is not one. */
export function parseGps(text: string): Place[] {
  return [...text.matchAll(GPS)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), ...(m[3] && SURFACE.test(m[3].trim()) ? { surface: m[3].trim() } : {}) }));
}

/** The text with its tags removed from the way: for matching on words only. */
export const withoutTags = (text: string): string => text.replace(/\[[a-z-]+=[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();

const PAIR = `(${NUM})(\\s*,\\s*)(${NUM})`;
const WORDED = new RegExp(`\\b(at|near|to|from)(\\s+)(\\(?)${PAIR}(\\)?)`, 'gi');
const PARENS = new RegExp(`\\(${PAIR}\\)`, 'g');
// 5,000 and 12,345 are numbers with a thousands separator, not places.
const thousands = (a: string, sep: string, b: string) => /^\d{1,3}$/.test(a) && sep === ',' && /^\d{3}$/.test(b);

/**
 * Plain pairs a model typed become tags, but only when the pair is clearly a place: after at, near, to or from
 * (with a negative second number, no space after the comma, or the end of the clause: "to 3, 5 items" stays),
 * or in parentheses. Text already inside [...] is left alone, and so are counts such as "5,000".
 */
export function tagPlaces(text: string, here?: string): string {
  const tag = (a: string, b: string) => gpsTag({ x: Number(a), y: Number(b) }, here);
  return text.split(/(\[[^\]]*\])/).map((seg, i) => i % 2 ? seg : seg
    .replace(WORDED, (all: string, w: string, sp: string, open: string, a: string, sep: string, b: string, close: string, off: number, whole: string) => {
      if ((open === '(') !== (close === ')') || thousands(a, sep, b)) return all;
      const endOfClause = /^\s*(?:$|[.,;:!?)])/.test(whole.slice(off + all.length));
      if (!open && /\s/.test(sep) && !b.startsWith('-') && !endOfClause) return all;
      return `${w}${sp}${tag(a, b)}`;
    })
    .replace(PARENS, (all: string, a: string, sep: string, b: string) => (thousands(a, sep, b) ? all : tag(a, b)))).join('');
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/** One place from what a model may send: {x,y}, {position:{x,y}}, [x,y], "x,y" or "[gps=x,y]"; extra keys such as label are ignored. */
function readPlace(v: unknown): Place | undefined {
  if (typeof v === 'string') { const g = parseGps(v)[0]; if (g) return g; const m = v.match(new RegExp(`^\\s*\\(?(${NUM})\\s*[, ]\\s*(${NUM})\\)?\\s*$`)); return m ? { x: Number(m[1]), y: Number(m[2]) } : undefined; }
  if (Array.isArray(v)) { const x = num(v[0]); const y = num(v[1]); return v.length === 2 && x !== undefined && y !== undefined ? { x, y } : undefined; }
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const x = num(o.x); const y = num(o.y);
  if (x === undefined || y === undefined) return o.position && typeof o.position === 'object' ? readPlace(o.position) : undefined;
  return { x, y, ...(typeof o.surface === 'string' && SURFACE.test(o.surface) ? { surface: o.surface } : {}) };
}

export const PLACES_EXAMPLE = '"places": [{"x": -14, "y": 60}]';

/**
 * The places of a chat call, whatever shape the model used: a list of {x,y} (label and surface allowed), a list of [x,y], "x,y"
 * or "[gps=x,y]" strings, or one place instead of a list. A shape that cannot be read gives an error with one example.
 */
export function readPlaces(v: unknown): { places: Place[] } | { error: string } {
  if (v === undefined || v === null || (Array.isArray(v) && v.length === 0)) return { places: [] };
  const single = readPlace(v); // also a flat [x, y]
  const items = single ? [single] : Array.isArray(v) ? v.map(readPlace) : [undefined];
  if (items.some((p) => !p)) return { error: `places not understood. Give a list of objects with x and y in world tiles, for example ${PLACES_EXAMPLE}` };
  return { places: items as Place[] };
}

/** What a chat line may carry besides its words. */
export type Rich = {
  /** Places by number: "{1}" in the text is the first. Places the text does not mention follow it. */
  places?: Place[];
  /** The surface the speaker is on: places on it get no surface name. */
  here?: string;
  /** Names the speaker holds or has seen (items and entities): only these become icons. */
  known?: ReadonlySet<string>;
};

/**
 * The final chat line: {1} placeholders filled, {item:NAME} and {entity:NAME} turned into icon tags when NAME is known
 * (else the plain name), and plain "at 12,-4" typed places tagged. Never throws; bad data stays plain text.
 */
export function richLine(text: string, o: Rich = {}): string {
  const places = (o.places ?? []).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  const used = new Set<number>();
  let out = String(text).replace(/\{(\d{1,2})\}/g, (_m, n: string) => { const p = places[Number(n) - 1]; if (!p) return ''; used.add(Number(n) - 1); return gpsTag(p, o.here); });
  out = out.replace(/\{(item|entity):([^}]{1,61})\}/g, (_m, kind: string, name: string) => (NAME.test(name) && o.known?.has(name) ? `[${kind}=${name}]` : name.replace(/-/g, ' ')));
  out = tagPlaces(out, o.here).replace(/\s+/g, ' ').trim();
  const rest = places.filter((_p, i) => !used.has(i)).map((p) => gpsTag(p, o.here));
  return rest.length ? `${out} ${rest.join(' ')}`.trim() : out;
}

/** Cuts a line to at most max characters without cutting through a tag (a half tag shows as broken text). */
export function clipChat(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const open = cut.lastIndexOf('[');
  if (open > cut.lastIndexOf(']')) cut = cut.slice(0, open);
  return cut.trimEnd();
}
