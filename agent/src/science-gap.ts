// Science gap: are the labs on target, which pack is the brake, what is behind it, what runs out next, what lies still. Facts for the hourly
// team review, from what the agents themselves saw and nothing else. Pure: looks in, facts out. It reads no file and no clock (the time is a
// parameter); science-gap-read.ts feeds it from the files. Every fact keeps the time and the planet of its look; one without a look, or whose
// looks contradict each other, is unknown. What is reckoned uses only looks of the last minutes and says "calculated, not seen".
import type { GameData } from '../../rig/src/gamedata.ts';

export type Data = Pick<GameData, 'recipes' | 'labs'>;
type Amounts = Record<string, number>;
type Look = { t: number; by: string; planet: string };
/** One look at the production window. floor: what is not listed flows less than this (the answer to an agent is cut), 0 when everything is listed. */
type Flow = Look & { frame: string; made: Amounts; used: Amounts; floor: number };
/** One look at a lab, a machine or a chest; only the fields that look showed. */
type Sight = Look & {
  name: string; x: number; y: number; type?: string; status?: string; items?: Amounts; /** Taken from or put into, and what is left was not shown. */ changed?: boolean;
  makes?: string[]; /** Parts whose way to the machine is broken for certain. */ broken?: string[]; /** Ingredients the look itself named as missing. */ lacks?: string[]; modules?: string[];
};
/** One look at several labs: how many, their states, what they wait for and the feed that stands. */
type LabLook = Look & { n: number; states: Amounts; waits: string[]; feed?: string; /** So many labs wait for them, when the look said it. */ waiting?: number };
type Net = Look & { id: string; items: Amounts; /** Everything it holds is listed. */ all: boolean };
type Ship = { t: number; by: string; name: string; over?: string; items: Amounts; /** Only what was sent up, not all it holds. */ sent?: boolean };
type Tech = { units: number; seconds: number; packs: Amounts };
type Screen = { t: number; by: string; current?: string; progress?: number; queue?: string[]; techs?: Record<string, Tech>; };
export type Unused = { planet: string; item: string; left?: number; why?: string };

export type GapRecords = {
  flows: Flow[]; sights: Map<string, Sight[]>; labs: LabLook[]; nets: Net[]; ships: Ship[]; screens: Screen[];
  /** What the team decided to use and did not finish (tech-use.ts); undefined: not known for this time. */ unused?: Unused[];
};
export const emptyGap = (): GapRecords => ({ flows: [], sights: new Map(), labs: [], nets: [], ships: [], screens: [] });

const MIN = 60_000, HOUR = 60 * MIN;
/** A production look of this age still says what flows now; older ones are printed as last seen, and nothing is reckoned from them. */
export const FLOW_NOW = 10 * MIN;
/** The technology that runs changes from one minute to the next: an older look at it does not say what runs now. */
export const RUN_NOW = 5 * MIN;
/** A lab changes its state quickly: an older look at one does not say what holds it now. */
export const LAB_NOW = 10 * MIN;
/** Robots carry all the time: an older list of what they hold is printed as last seen. */
export const NET_NOW = 15 * MIN;
/** The same for what was seen in a chest. */
export const COUNTED = HOUR;
/** Uses of the labs are printed this long. */
const USE_SHOWN = HOUR;
/** A chest with so many packs is worth a new look. */
const OLD_MATTERS = 300;
/** What stands stays; what lies in a chest is printed with its age, and after this it is unknown. */
export const STAND = 24 * HOUR;
/** A machine seen longer ago than this says nothing about what it lacks. */
export const MACHINE_NOW = 3 * HOUR;
export const HISTORY_HOURS = 6;
/** Steps of the target, packs a minute (runtime/design/look-back-1.md, 2a). */
export const STEPS = [20, 40, 82];
export const MAX_LINES = 40;
const FRAME: Amounts = { '1m': MIN, '10m': 10 * MIN, '1h': HOUR };
/** Lab speed of research-speed-1 to 6 and the speed a module takes or gives (game 2.1.28). */
const RESEARCH_SPEED = [0.2, 0.3, 0.4, 0.5, 0.5, 0.6];
const MODULE_SPEED: Amounts = { 'productivity-module': -0.05, 'productivity-module-2': -0.1, 'productivity-module-3': -0.15, 'speed-module': 0.2, 'speed-module-2': 0.3, 'speed-module-3': 0.5 };
const PACK = /-science-pack$/, LAB = /^(bio)?lab$/, CHEST = /container$/;

// ----- folding the looks in -----

const obj = (x: unknown): Record<string, any> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, any> : {});
const list = (x: unknown): any[] => (Array.isArray(x) ? x : []);
/** [{name, count}] or {name: count} as amounts. */
function amounts(x: unknown): Amounts {
  const out: Amounts = {};
  if (Array.isArray(x)) for (const i of x) { const n = i?.name ?? i?.item; if (typeof n === 'string' && Number.isFinite(i.count)) out[n] = (out[n] ?? 0) + i.count; }
  else for (const [k, n] of Object.entries(obj(x))) if (Number.isFinite(n)) out[k] = n;
  return out;
}
const round = (v: number): string => (v >= 10 || Number.isInteger(v) ? Math.round(v).toLocaleString('en-US') : String(Math.round(v * 10) / 10));

function sight(r: GapRecords, s: Sight): void {
  if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) return;
  const k = `${s.planet} ${s.x},${s.y}`, l = r.sights.get(k);
  if (l) l.push(s); else r.sights.set(k, [s]);
}

/** An entity as a hover or an opened window shows it. */
function takeEntity(r: GapRecords, look: Look, v: Record<string, any>): void {
  const p = obj(v.position), name = String(v.name ?? ''), type = v.type === undefined ? undefined : String(v.type);
  if (!LAB.test(name) && !CHEST.test(type ?? '') && !/^(assembling-machine|furnace)$/.test(type ?? '')) return;
  const inside = v.inventories ? Object.values(obj(v.inventories)).flatMap((i: any) => list(i?.items)) : v.contents;
  const mods = list(obj(v.modules).items).flatMap((m: any) => Array<string>(Number(m.count) || 0).fill(String(m.name)));
  // "2 slots, 0 empty; in them: 2 productivity-module" is how an agent reads it
  const said = [...String(v.module_slots ?? '').split('in them:')[1]?.matchAll(/(\d+) ([a-z0-9-]+)/g) ?? []].flatMap((m) => Array<string>(Number(m[1])).fill(m[2]!));
  const known = v.modules !== undefined || v.module_slots !== undefined;
  sight(r, { ...look, name, x: p.x, y: p.y, ...(type ? { type } : {}), ...(v.status ? { status: String(v.status) } : {}),
    // a window or a chest that shows nothing is empty; a hovered machine or lab without contents was not told
    ...(inside !== undefined || v.inventories || CHEST.test(type ?? '') ? { items: amounts(inside) } : {}), ...(typeof v.recipe === 'string' ? { makes: [v.recipe] } : {}), ...(known ? { modules: mods.length ? mods : said } : {}) });
  if (LAB.test(name) && v.status) r.labs.push({ ...look, n: 1, states: { [String(v.status)]: 1 }, ...waitsFor(String(v.held_up ?? '')) });
}
/** "waits for A, B; the inserter ... stands: ..." */
function waitsFor(text: string): { waits: string[]; feed?: string } {
  const m = /\bwaits? for ((?:[a-z]+-science-pack(?:, )?)+)(?:; (.*))?/.exec(text);
  return { waits: m ? m[1]!.split(', ').filter(Boolean) : [], ...(m?.[2] ? { feed: m[2] } : {}) };
}

/** The rows of look_by_hand: groups of labs ("20 lab at ..., 18 standing now (...). ..."; the list can be cut) and who waits for what ("29 labs (...) wait for ...").
 *  A lab is in one group, but once for each feed that stands in the rows that wait: so the longest of those counts, not their sum. */
function takeRows(r: GapRecords, look: Look, rows: string[]): void {
  const states: Amounts = {}, wait = rows.filter((x) => /^(\d+|the) (?:bio)?labs? .*waits? for /.test(x)).map((x) => ({ ...waitsFor(x), n: Number(/^\d+/.exec(x)?.[0] ?? 1) })).filter((w) => w.waits.length), waiting = Math.max(0, ...wait.map((w) => w.n));
  let listed = 0, stand = 0;
  for (const x of rows) {
    const g = /^(\d+) (?:bio)?lab at /.exec(x), s = /, (\d+) standing now \(([^)]*)\)/.exec(x);
    if (g) listed += Number(g[1]);
    if (g && s) { states[s[2]!] = (states[s[2]!] ?? 0) + Number(s[1]); stand += Number(s[1]); }
  }
  if (!stand && !waiting) return; // rows without "standing now" do not say what the labs do
  // more wait than are listed: their groups were cut from the list, or no group was told
  if (waiting > listed || !stand) { states.missing_science_packs = (states.missing_science_packs ?? 0) + waiting - stand; stand = waiting; }
  const n = Math.max(listed, stand), rest = n - stand;
  r.labs.push({ ...look, n, states: { ...states, ...(rest ? { 'working or on low power': rest } : {}) }, waits: [...new Set(wait.flatMap((w) => w.waits))], ...(wait[0]?.feed ? { feed: wait[0].feed } : {}), waiting });
}

/** The rows of mall_cell, also of a refusal: every cell of the item that stands, "MACHINE at X, Y: up to N a minute, STATE". Cells only drawn, or planned by a dry run, are no machines yet. */
function takeCells(r: GapRecords, look: Look, args: Record<string, any>, v: Record<string, any>): void {
  const makes = String(obj(v.cell).recipe ?? args.item ?? '').trim();
  if (!makes) return;
  for (const row of list(v.cells).map(String)) {
    const m = /^([a-z0-9-]+) at (-?[\d.]+), (-?[\d.]+): up to [\d.]+ a minute, (.*)$/s.exec(row), state = m?.[4] ?? '';
    if (!m || state.startsWith('drawn and not built yet')) continue;
    const none = /^has no material: the network holds no ([^;]+)/.exec(state)?.[1]?.split(', ');
    const status = none ? 'item_ingredient_shortage' : state.startsWith('at work') ? 'working' : state.startsWith('waits for robots') ? 'waiting_for_robots' : state.startsWith('has reached its target') ? 'target_reached'
      : /^(?:is not finished|has no power)/.test(state) ? 'no_power' : state.startsWith('has too little power') ? 'low_power' : /^has no \S+:/.test(state) ? 'fluid_ingredient_shortage' : 'state_unknown';
    sight(r, { ...look, name: m[1]!, x: Number(m[2]), y: Number(m[3]), type: 'assembling-machine', status, makes: [makes], ...(none ? { lacks: none } : {}) });
  }
}

/** What a tool answered to an agent. t: when the look was made; a remembered look is as old as it says. */
export function takeAnswer(r: GapRecords, look: Look, tool: string, args: Record<string, any>, v: Record<string, any>): void {
  const at: Look = { ...look, t: look.t - (Number(v.age_ticks) || 0) / 60 * 1000 };
  const type = chestType(String(args.name ?? '')), chest = (left: unknown) => sight(r, { ...at, name: String(args.name ?? ''), x: Number(args.x), y: Number(args.y), ...(type ? { type } : {}), ...(left === undefined ? { changed: true } : { items: amounts(left) }) });
  if (tool === 'start_research' && Array.isArray(v.queue)) r.screens.push({ t: at.t, by: at.by, queue: v.queue.map(String), ...(v.current?.name ? { current: String(v.current.name), progress: Number(v.current.progress) } : {}) });
  if (tool === 'mall_cell') takeCells(r, at, args, v);
  const ship = () => r.ships.push({ t: at.t, by: at.by, name: String(v.platform), ...(v.planet ? { over: String(v.planet) } : {}), items: amounts(v.hub) });
  // What orbital_drop saw in the hub is true also when the drop itself was not done.
  if (tool === 'orbital_drop' && v.hub) ship();
  if (v.ok !== true) return;
  if (tool === 'look_production') {
    const made = amounts(v.produced_per_minute), used = amounts(v.consumed_per_minute), all = [...new Set([...Object.keys(made), ...Object.keys(used)])];
    r.flows.push({ ...at, frame: String(v.frame ?? ''), made, used, floor: v.items_omitted ? Math.min(...all.map((i) => (made[i] ?? 0) + (used[i] ?? 0))) : 0 });
  } else if (tool === 'look_research') takeFact(r, at, 'research', v.research);
  else if (tool === 'look_technologies') takeFact(r, at, 'technologies', v);
  else if (tool === 'look_at') takeEntity(r, at, v);
  else if (tool === 'open_entity') takeEntity(r, at, obj(v.opened));
  else if (tool === 'look_around') { for (const e of list(v.entities)) if (LAB.test(String(e?.name))) sight(r, { ...at, name: e.name, x: e.position?.x, y: e.position?.y, type: 'lab' }); }
  else if (tool === 'look_by_hand') takeRows(r, at, list(v.rows).map(String));
  else if (tool === 'look_robots') { for (const n of list(v.networks)) r.nets.push({ ...at, id: String(n.id), items: noLess(amounts(obj(n.items)), 'more_kinds'), all: !obj(n.items).more_kinds }); }
  else if (tool === 'bag_request') { const l = list(v.requests).filter((q) => Number.isFinite(q.in_network)); if (l.length) r.nets.push({ ...at, id: 'bag', items: noLess(Object.fromEntries(l.map((q) => [q.item, q.in_network]))), all: false }); }
  else if (tool === 'ship_request' && v.hub) ship();
  else if (tool === 'launch_rocket' && v.launched === true) r.ships.push({ t: at.t, by: at.by, name: String(obj(v.platform).name ?? args.target), ...(obj(v.platform).location ? { over: String(v.platform.location) } : {}), items: amounts(v.on_board), sent: true });
  else if (tool === 'take_from' || tool === 'insert_into') chest(obj(v.now_in_it).contents);
  else if (tool === 'feed_lab') takeEntity(r, at, { name: 'lab', type: 'lab', position: { x: Number(args.x), y: Number(args.y) }, status: obj(v.lab).status, contents: Object.entries(amounts(obj(v.lab).packs)).map(([name, count]) => ({ name, count })) });
}
const noLess = (a: Amounts, ...without: string[]): Amounts => Object.fromEntries(Object.entries(a).filter(([k]) => !without.includes(k)).map(([k, n]) => [k, Math.max(0, n)]));

/** One fact of an agent's memory file: the same looks, and those its code made without the model. */
export function takeFact(r: GapRecords, look: Look, kind: string, value: unknown): void {
  const v = obj(value), p = obj(v.position);
  if (/^production_/.test(kind)) {
    const rows = list(v.rows), pick = (f: string) => Object.fromEntries(rows.map((x) => [String(x.item), Number(x[f]) || 0]));
    r.flows.push({ ...look, frame: String(v.frame ?? ''), made: pick('produced'), used: pick('consumed'), floor: 0 });
  } else if (kind === 'research') r.screens.push({ t: look.t, by: look.by, ...(v.name ? { current: String(v.name), progress: Number(v.progress) } : {}) });
  else if (kind === 'technologies') {
    const techs = Object.fromEntries(list(v.available).filter((t) => t?.name && t.packs).map((t): [string, Tech] => [t.name, { units: Number(t.units), seconds: Number(t.seconds), packs: amounts(t.packs) }]));
    r.screens.push({ t: look.t, by: look.by, queue: list(v.queue).map(String), techs, ...(v.current?.name ? { current: String(v.current.name), progress: Number(v.current.progress) } : {}) });
  } else if (kind === 'at' || kind === 'lab') takeEntity(r, look, v);
  else if (kind === 'byhand' && v.name) {
    const missing = list(v.missing).map(String), broken = missing.filter((m) => !/^[^:]*: unknown/.test(m));
    sight(r, { ...look, name: String(v.name), x: p.x, y: p.y, type: LAB.test(v.name) ? 'lab' : 'machine', ...(v.status ? { status: String(v.status) } : {}), ...(list(v.makes).length ? { makes: v.makes.map(String) } : {}), broken });
    if (LAB.test(v.name) && v.status) {
      const same = r.labs.find((l) => l.by === look.by && l.t === look.t && l.planet === look.planet);
      if (same) { same.n++; same.states[v.status] = (same.states[v.status] ?? 0) + 1; } else r.labs.push({ ...look, n: 1, states: { [v.status]: 1 }, waits: [] });
    }
  }
}

const chestType = (name: string): string | undefined => (/^(requester|buffer|storage|passive-provider|active-provider)-chest$/.test(name) ? 'logistic-container' : /^(wooden|iron|steel)-chest$/.test(name) ? 'container' : undefined);
/** What a chest held, as the board remembers it. */
export const takeChest = (r: GapRecords, look: Look, c: { name: string; x: number; y: number; items: unknown }): void =>
  sight(r, { ...look, name: c.name, x: c.x, y: c.y, type: chestType(c.name) ?? 'container', items: amounts(c.items) });

// ----- the facts -----

export type Rate = { v: number; frame: string; t: number; by: string };
export type Stock = { n: number; /** Of these, seen lately enough to reckon with (NET_NOW, COUNTED), the oldest of them at since. */ counted: number; since: number; /** The oldest and the newest look it is made of. */ from: number; to: number; /** Chests; 0 for a list of the robot network. */ places: number;
  /** Left out of a cut list: n is only the most there can be. */ atMost?: boolean };
export type Pack = { pack: string; planets: { planet: string; made?: Rate; used?: Rate; plain?: Stock; robots?: Stock }[];
  /** On the planet of the labs, packs a minute the coming hour brings there at least: made, and the store that was seen. */ can?: number; /** No store was seen lately: it counts as nothing. */ dark?: boolean };
/** A store that is used faster than filled; minutes from now, reckoned with the use since the look; 0: it should be used up. */
export type End = { item: string; planet: string; minutes: number; n: number; t: number; net: number; robots: boolean };
export type Machines = { item: string; planet: string; depth: number; n: number; from: number; to: number; states: Amounts; lacks: string[]; broken: string[]; made?: Rate };
export type GapFacts = {
  at: number; planet?: string; labs?: { n: number; t: number; by: string; speed?: number; level?: number; modules: string }; /** What runs now; calculated: from the packs that were used. */ current?: { name: string; t: number; tech?: Tech; calculated?: boolean }; /** Why that is unknown, though something was seen. */ notCurrent?: string;
  full: { tech: string; seconds: number; perMinute: number }[]; queue: { tech: string; can?: number; by?: string; dark?: boolean }[]; queueAt?: number;
  use: Rate[]; past?: { v: number; minutes: number }; target: number; states: LabLook[]; packs: Pack[];
  /** Only what most labs were seen to wait for. A pack that is reckoned to be the least is not named: on recorded play it was the wrong one. */ brake?: { pack: string; why: string }; /** Why there is no brake. */ unclear?: string; behind: Machines[]; ends: End[];
  ships: Ship[]; unused?: Unused[]; missing: string[];
};

const newest = <T extends { t: number }>(l: T[]): T | undefined => l.reduce<T | undefined>((a, b) => (!a || b.t >= a.t ? b : a), undefined);
const smallest = (l: number[]): number | undefined => (l.length ? Math.min(...l) : undefined);

/** What a look says of an item: a cut list says nothing of an item left out, unless that is next to nothing. */
const flowOf = (f: Flow, side: 'made' | 'used', item: string): number | undefined => f[side][item] ?? (item in f.made || item in f.used || f.floor < 1 ? 0 : undefined);
/** The look that says what flows now: the last minute, seen in the last 5, else the newest. Ten minutes can hold two technologies. */
const nowOf = <T extends { t: number; frame: string }>(l: T[], at: number): T | undefined => newest(l.filter((x) => x.frame === '1m' && at - x.t <= RUN_NOW)) ?? newest(l.filter((x) => x.frame !== '1h'));
/** What flows now, else the last hour's mean. A newer cut list that leaves the item out though it lists less makes it unknown. */
function rateOf(flows: Flow[], side: 'made' | 'used', item: string, at: number): Rate | undefined {
  const near = flows.filter((f) => f.frame !== '1h'), all = flows.flatMap((f): Rate[] => { const v = flowOf(f, side, item); return v === undefined ? [] : [{ v, frame: f.frame, t: f.t, by: f.by }]; }), r = nowOf(all, at);
  return r ? near.some((f) => f.t > r.t && f.floor < r.v && flowOf(f, side, item) === undefined) ? undefined : r : newest(all);
}
/** Packs a minute the labs used: every technology takes each of its packs once a unit, so the pack used most counts. */
function useOf(f: Flow, packs: string[]): number | undefined {
  const l = packs.map((p) => flowOf(f, 'used', p));
  return l.some((v) => v) ? Math.max(...l.map((v) => v ?? 0)) : l.includes(undefined) || !l.length ? undefined : 0;
}

/** The newest look that showed what is inside; nothing once somebody took from it unseen. */
const inside = (l: Sight[]): Sight | undefined => { const c = newest(l.filter((s) => s.items || s.changed)); return c?.items ? c : undefined; };
function stockOf(r: { nets: Net[]; chests: Sight[][] }, planet: string, item: string, robots: boolean, at: number): Stock | undefined {
  const here = r.chests.filter((l) => l[0]!.planet === planet), found = here.flatMap((l) => {
    const type = l.find((s) => s.type)!.type!, s = inside(l);
    return (type === 'logistic-container') === robots && s && s.items![item] ? [{ n: s.items![item]!, t: s.t }] : [];
  });
  if (robots) { // the network's own list holds the same chests, and more; the newest one tells which networks there are
    const lists = r.nets.filter((n) => n.planet === planet && n.id !== 'bag'), t = newest(lists)?.t, bag = newest(r.nets.filter((n) => n.planet === planet && n.id === 'bag' && item in n.items && at - n.t <= NET_NOW));
    const last = t !== undefined && (at - t <= NET_NOW || (!bag && !found.some((f) => f.t > t))) ? lists.filter((n) => n.t === t) : bag ? [bag] : [];
    if (last.length) {
      const listed = last.reduce((s, n) => s + (n.items[item] ?? 0), 0), rest = last.reduce((s, n) => s + (item in n.items || n.all ? 0 : Math.min(...Object.values(n.items), Infinity)), 0), from = last[0]!.t, lately = at - from <= NET_NOW;
      if (!Number.isFinite(rest)) return undefined;
      return { n: listed + rest, counted: lately ? listed : 0, since: lately ? from : Infinity, from, to: from, places: 0, ...(rest ? { atMost: true } : {}) };
    }
  }
  const lately = found.filter((f) => at - f.t <= COUNTED);
  return found.length ? { n: found.reduce((s, f) => s + f.n, 0), counted: lately.reduce((s, f) => s + f.n, 0), since: Math.min(...lately.map((f) => f.t)), from: Math.min(...found.map((f) => f.t)), to: Math.max(...found.map((f) => f.t)), places: found.length } : undefined;
}

/** Whether the packs of a technology are what the labs used in a look. Each unit takes one of each pack, so they flow alike; a pack that does not, or
 *  another one that flows too, means another technology ran, at least for a part of the time. undefined: nothing was used, so the look does not tell. */
function fits(f: Flow, tech: Tech, all: string[]): boolean | undefined {
  const used = (p: string) => flowOf(f, 'used', p), top = Math.max(0, ...all.map((p) => used(p) ?? 0));
  if (top < 0.5) return undefined;
  const low = top >= 10 ? top / 2 : 0.5; // a few packs a minute do not come evenly
  return Object.keys(tech.packs).every((p) => (used(p) ?? f.floor) >= low) && all.every((p) => tech.packs[p] || (used(p) ?? 0) <= Math.max(0.5, top / 50));
}

/** The records as they were at a time. */
function until(r: GapRecords, at: number): GapRecords {
  const ok = (x: { t: number }) => x.t <= at && x.t > at - STAND;
  return { flows: r.flows.filter(ok), labs: r.labs.filter(ok), nets: r.nets.filter(ok), ships: r.ships.filter(ok), screens: r.screens.filter(ok), sights: new Map([...r.sights].map(([k, l]): [string, Sight[]] => [k, l.filter(ok)]).filter(([, l]) => l.length)), ...(r.unused ? { unused: r.unused } : {}) };
}

/** What makes an item on a planet, and what those that stand lack: from a hover for certain (its contents against the recipe), from the map only where a feed is broken. */
function machinesOf(r: GapRecords, planet: string, item: string, depth: number, at: number, data: Data): Machines | undefined {
  const makes = (s: Sight) => s.makes?.some((m) => m === item || data.recipes[m]?.results.some((p) => p.name === item));
  const l = [...r.sights.values()].filter((l) => l[0]!.planet === planet).flatMap((l) => { const s = newest(l.filter((s) => s.status && at - s.t <= MACHINE_NOW)), m = newest(l.filter((s) => s.makes)); return s && m && makes(m) ? [{ l, s, m }] : []; });
  if (!l.length) return undefined;
  const states: Amounts = {}, lacks = new Set<string>(), broken = new Set<string>();
  for (const { l: all, s, m } of l) {
    states[s.status!] = (states[s.status!] ?? 0) + 1;
    if (!/shortage|no_ingredients/.test(s.status!)) continue;
    for (const i of s.lacks ?? []) lacks.add(i);
    const recipe = data.recipes[m.makes!.find((x) => data.recipes[x])!];
    if (s.items) for (const i of recipe?.ingredients ?? []) if (!i.fluid && (s.items[i.name] ?? 0) < i.amount) lacks.add(i.name);
    if (!s.items) for (const b of newest(all.filter((x) => x.broken))?.broken ?? []) broken.add(b.split(':')[0]!);
  }
  const ts = l.map((x) => x.s.t), made = rateOf(r.flows.filter((f) => f.planet === planet), 'made', item, at);
  return { item, planet, depth, n: l.length, from: Math.min(...ts), to: Math.max(...ts), states, lacks: [...lacks], broken: [...broken].filter((b) => !lacks.has(b)), ...(made ? { made } : {}) };
}

export function gapFacts(records: GapRecords, at: number, data: Data, o: { target?: number } = {}): GapFacts {
  const past = until(records, at), r = { ...past, chests: [...past.sights.values()].filter((l) => CHEST.test(l.find((s) => s.type)?.type ?? '')) }, ago = (t: number) => at - t;
  // the labs: what stands, and where
  const labs = [...r.sights.values()].filter((l) => LAB.test(l[0]!.name)), planets = [...new Set([...labs.map((l) => l[0]!.planet), ...r.labs.map((l) => l.planet)])];
  const count = (p: string) => Math.max(labs.filter((l) => l[0]!.planet === p).length, ...r.labs.filter((l) => l.planet === p).map((l) => l.n));
  const allPacks = [...new Set([...r.flows.flatMap((f) => [...Object.keys(f.made), ...Object.keys(f.used)]).filter((i) => PACK.test(i)), ...r.screens.flatMap((s) => Object.values(s.techs ?? {}).flatMap((x) => Object.keys(x.packs)))])];
  const planet = planets.sort((a, b) => count(b) - count(a))[0] ?? newest(r.flows.filter((f) => useOf(f, allPacks)))?.planet;
  const flows = r.flows.filter((f) => f.planet === planet), screens = r.screens, screen = newest(screens.filter((s) => s.queue));
  const running = newest(screens.filter((s) => s.current || s.queue)), techs: Record<string, Tech> = Object.assign({}, ...screens.filter((s) => s.techs).sort((a, b) => a.t - b.t).map((s) => s.techs));
  const open = newest(screens.filter((s) => s.techs && Object.keys(s.techs).length)), level = smallest(Object.keys(open?.techs ?? {}).flatMap((n) => { const m = /^research-speed-(\d)$/.exec(n); return m ? [Number(m[1]) - 1] : []; }));
  let known: GapFacts['labs'];
  if (planet && planets.length) {
    const here = labs.filter((l) => l[0]!.planet === planet), last = newest([...here.flat(), ...r.labs.filter((l) => l.planet === planet)])!, mods = here.flatMap((l) => newest(l.filter((s) => s.modules))?.modules ? [newest(l.filter((s) => s.modules))!.modules!] : []);
    const base = data.labs[here[0]?.[0]!.name ?? 'lab']?.speed ?? 1, slow = mods.length ? mods.flat().reduce((s, m) => s + (MODULE_SPEED[m] ?? 0), 0) / mods.length : 0;
    known = { n: count(planet), t: last.t, by: last.by, modules: mods.length ? `modules as seen in ${mods.length} of them` : 'modules not seen', ...(level === undefined ? {} : { level, speed: base * (1 + RESEARCH_SPEED.slice(0, level).reduce((a, b) => a + b, 0) + slow) }) };
  }
  const queue = screen?.queue ?? [], wanted = [...new Set([...(running?.current ? [running.current] : []), ...queue])];
  const full = known?.speed ? wanted.filter((n) => techs[n]).map((n) => ({ tech: n, seconds: techs[n]!.seconds, perMinute: known!.n * known!.speed! * 60 / techs[n]!.seconds })) : [];
  // what runs now: the last look at it, unless the packs used since belong to another technology or it must be finished
  const near = flows.filter((f) => f.frame !== '1h' && ago(f.t) <= FLOW_NOW).sort((a, b) => b.t - a.t), seen = running?.current, what = seen ? techs[seen] : undefined;
  let current = seen && ago(running!.t) <= RUN_NOW ? seen : undefined, notCurrent = seen && !current ? `${seen} was last seen ${ageOf(at, running!.t)}, too long ago to say what runs now` : undefined, guessed: Flow | undefined;
  const against = what && near.find((f) => f.t > running!.t && fits(f, what, allPacks) === false);
  if (against) {
    current = undefined;
    notCurrent = `${seen} was seen ${ageOf(at, running!.t)}, but ${ageOf(at, against.t)} the labs used the packs of another technology`;
    const told = near.find((f) => fits(f, what, allPacks) !== undefined)!, open = queue.filter((n) => !techs[n] || fits(told, techs[n]!, allPacks));
    if (told.frame === '1m' && ago(told.t) <= RUN_NOW && screen && ago(screen.t) <= RUN_NOW && open.length === 1 && techs[open[0]!]) { current = open[0]; guessed = told; }
  } else if (current && running!.progress !== undefined) {
    // how much of it a minute brings at the fastest: by its own progress, by the packs used since, else by what the labs can do
    const p = running!.progress, of = (n: number) => (what?.units ? n / what.units : 0), steps = screens.filter((s) => s.current === seen && s.progress !== undefined && s.progress < p && running!.t - s.t <= 15 * MIN && running!.t - s.t >= MIN / 12).map((s) => (p - s.progress!) / ((running!.t - s.t) / MIN));
    const fast = Math.max(0, ...steps, ...near.filter((f) => f.t > running!.t).map((f) => of(useOf(f, allPacks) ?? 0))) || of(full.find((f) => f.tech === seen)?.perMinute ?? 0);
    if (fast && ago(running!.t) / MIN >= (1 - p) / fast) { current = undefined; notCurrent = `${seen} was seen ${ageOf(at, running!.t)} at ${Math.floor(p * 100)} % and can be finished by now, calculated, not seen`; }
  }
  // use now, in the last hour, and over the last hours
  const uses = flows.flatMap((f): Rate[] => { const v = useOf(f, allPacks); return v === undefined ? [] : [{ v, frame: f.frame, t: f.t, by: f.by }]; });
  const use = ['1m', '10m', '1h'].flatMap((frame) => newest(uses.filter((u) => u.frame === frame && ago(u.t) <= (frame === '1h' ? 2 * HOUR : USE_SHOWN))) ?? []).sort((a, b) => b.t - a.t);
  let edge = at, sum = 0, minutes = 0;
  for (const u of [...uses].sort((a, b) => b.t - a.t || FRAME[b.frame]! - FRAME[a.frame]!)) { // windows that do not overlap, the newest first
    if (!FRAME[u.frame] || u.t > edge || u.t - FRAME[u.frame]! < at - HISTORY_HOURS * HOUR) continue;
    // a longer window that ends a little earlier says more than this one
    if (uses.some((w) => w !== u && w.t <= u.t && u.t - FRAME[u.frame]! < w.t && FRAME[w.frame]! > FRAME[u.frame]! && w.t - FRAME[w.frame]! >= at - HISTORY_HOURS * HOUR)) continue;
    sum += u.v * FRAME[u.frame]! / MIN; minutes += FRAME[u.frame]! / MIN; edge = u.t - FRAME[u.frame]!;
  }
  const hour = use.find((u) => u.frame === '1h'), target = o.target ?? STEPS.find((s) => (hour?.v ?? 0) < s) ?? STEPS.at(-1)!;
  // the packs
  const need = [...new Set(wanted.flatMap((n) => Object.keys(techs[n]?.packs ?? {})))], places = [...new Set([...(planet ? [planet] : []), ...r.flows.map((f) => f.planet), ...[...r.sights.values()].map((l) => l[0]!.planet)])];
  // what the last look at the use says about now: nothing, when the technology changed since
  const latest = nowOf(near, at), v = latest && useOf(latest, allPacks), told = !!latest && !!current && !!techs[current] && fits(latest, techs[current]!, allPacks) !== false;
  // what a planet uses of an item more than it makes, by the newest look; packs of a technology that ended before the last look at the research do not count
  const netOf = (p: string, item: string): number | undefined => {
    const l = r.flows.filter((f) => f.planet === p), made = rateOf(l, 'made', item, at), used = rateOf(l, 'used', item, at);
    if (!made || !used || ago(Math.min(made.t, used.t)) > FLOW_NOW || made.frame === '1h' || used.frame === '1h') return undefined;
    return current && techs[current] && !guessed && running!.t > used.t && !techs[current]!.packs[item] ? -made.v : used.v - made.v;
  };
  /** What is left of it at this time, with the use since the look; only of what was seen lately. */
  const left = (stock: (Stock | undefined)[], net: number) => { const l = stock.filter((x): x is Stock => !!x?.counted), t = Math.min(...l.map((x) => x.since)), n = l.reduce((a, x) => a + x.counted, 0); return { n, t, now: l.length ? Math.max(0, n - Math.max(0, net) * ago(t) / MIN) : 0 }; };
  const ends: End[] = [];
  const packs = [...new Set([...need, ...allPacks])].map((pack): Pack => {
    const by = places.map((p) => {
      const f = r.flows.filter((f) => f.planet === p), made = rateOf(f, 'made', pack, at), used = rateOf(f, 'used', pack, at), plain = stockOf(r, p, pack, false, at), robots = stockOf(r, p, pack, true, at);
      return { planet: p, ...(made ? { made } : {}), ...(used ? { used } : {}), ...(plain ? { plain } : {}), ...(robots ? { robots } : {}) };
    });
    const home = by.find((p) => p.planet === planet), net = planet ? netOf(planet, pack) : undefined, out: Pack = { pack, planets: by.filter((p) => p.planet === planet || p.made?.v || p.used?.v || p.plain?.n || (p.robots?.n && !p.robots.atMost)) };
    if (net === undefined || !home?.made) return out;
    // no forecast from a part of the store: what was seen too long ago may still be there
    const stock = left([home.plain, home.robots], net), old = [home.plain, home.robots].reduce((a, x) => a + (x && !x.atMost ? x.n - x.counted : 0), 0);
    if (net >= 1 && stock.n && old < OLD_MATTERS) ends.push({ item: pack, planet: planet!, minutes: stock.now / net, n: stock.n, t: stock.t, net, robots: !!home.robots?.counted });
    return { ...out, can: home.made.v + stock.now / 60, ...(stock.n ? {} : { dark: true }) };
  });
  // the brake: only what the labs were seen to wait for
  const fullNow = full.find((f) => f.tech === current)?.perMinute;
  const runs = current ? techs[current] : what, stand = (l: LabLook) => l.n - Object.entries(l.states).reduce((s, [k, n]) => s + (/work|low_power/.test(k) ? n : 0), 0);
  // most labs of the planet, not of one corner; and nothing seen since says that they run again or research something else
  const waits = newest(r.labs.filter((l) => l.planet === planet && ago(l.t) <= LAB_NOW && l.waits.length && (l.waiting ?? l.n) * 2 >= known!.n && stand(l) * 2 >= known!.n));
  const over = waits && (r.labs.some((l) => l.planet === planet && l.t > waits.t && l.n * 2 >= known!.n && stand(l) * 2 < known!.n) || near.some((f) => f.t - FRAME[f.frame]! >= waits.t && waits.waits.some((p) => (flowOf(f, 'used', p) ?? 0) > (fullNow ?? 0) / 4)) ||
    (!!runs && (guessed?.t ?? running!.t) > waits.t && waits.waits.some((p) => !runs.packs[p])) || (!!against && against.t > waits.t && !guessed));
  const lacking = waits && !over ? waits.waits : [];
  let brake: GapFacts['brake'], unclear: string | undefined;
  if (told && fullNow && v !== undefined && v >= 0.9 * fullNow) unclear = 'none: the labs are full';
  else if (waits && !over) {
    const why = `${waits.n} labs looked at ${ageOf(at, waits.t)} by ${waits.by} waited for ${waits.waits.map(short).join(', ')}${waits.feed ? `; ${waits.feed}` : ''}`;
    if (waits.waits.length === 1) brake = { pack: waits.waits[0]!, why }; else unclear = `unknown which pack is the first: ${why}`;
  } else unclear = `unknown: ${over ? 'since the last look at the labs the use of packs or the technology changed' : `no agent saw in the last ${mins(LAB_NOW)} what most of the labs wait for`}${current ? '' : ', and what runs now is unknown'}`;
  // what is behind it, followed back while a machine was seen to lack something
  const behind: Machines[] = [];
  const follow = (p: string, item: string, depth: number): void => {
    if (depth > 3 || behind.some((b) => b.planet === p && b.item === item)) return;
    const m = machinesOf(r, p, item, depth, at, data), made = rateOf(r.flows.filter((f) => f.planet === p), 'made', item, at);
    if (!m && (depth || made?.v)) behind.push({ item, planet: p, depth, n: 0, from: 0, to: 0, states: {}, lacks: [], broken: [], ...(made ? { made } : {}) });
    if (m) { behind.push(m); for (const i of m.lacks) follow(p, i, depth + 1); }
  };
  for (const pack of lacking) for (const p of places) follow(p, pack, 0);
  // what runs out next: beside the packs also goods the robots hold in numbers that are used faster than made, over an hour (belts swing for minutes)
  for (const p of places) {
    const f = newest(r.flows.filter((f) => f.planet === p && f.frame === '1h' && ago(f.t) <= FLOW_NOW));
    for (const [item, used] of Object.entries(f?.used ?? {})) {
      const net = used - (flowOf(f!, 'made', item) ?? 0), s = PACK.test(item) ? undefined : stockOf(r, p, item, true, at);
      if (s && s.places === 0 && s.counted >= 500 && net >= 1) { const l = left([s], net); ends.push({ item, planet: p, minutes: l.now / net, n: l.n, t: l.t, net, robots: true }); }
    }
  }
  const lines = queue.map((n) => { // what the coming hour can bring for each technology
    const l = packs.filter((p) => techs[n]?.packs[p.pack]);
    if (!l.length || l.length < Object.keys(techs[n]!.packs).length || l.some((x) => x.can === undefined)) return { tech: n };
    const low = [...l].sort((a, b) => a.can! - b.can!)[0]!;
    return { tech: n, can: low.can!, by: low.pack, ...(low.dark ? { dark: true } : {}) };
  });
  const names = [...new Set(r.ships.map((s) => s.name))], ships = names.flatMap((n) => { const l = r.ships.filter((s) => s.name === n), hub = newest(l.filter((s) => !s.sent)), sent = l.filter((s) => s.sent && s.t > (hub?.t ?? 0) && Object.keys(s.items).some((i) => PACK.test(i))); return [...(hub ? [hub] : []), ...sent]; }).sort((a, b) => b.t - a.t);
  const facts: GapFacts = { at, ...(planet ? { planet } : {}), ...(known ? { labs: known } : {}), ...(current ? { current: { name: current, t: guessed?.t ?? running!.t, ...(techs[current] ? { tech: techs[current] } : {}), ...(guessed ? { calculated: true } : {}) } } : {}), ...(notCurrent && !current ? { notCurrent } : {}), full, queue: lines, ...(screen ? { queueAt: screen.t } : {}),
    use, ...(minutes ? { past: { v: sum / minutes, minutes } } : {}), target, states: r.labs.filter((l) => l.planet === planet && ago(l.t) <= HISTORY_HOURS * HOUR).sort((a, b) => b.t - a.t), packs: packs.filter((p) => need.includes(p.pack)), ...(brake ? { brake } : {}), ...(unclear ? { unclear } : {}), behind,
    ends: ends.filter((e) => e.minutes <= 10 * 60).sort((a, b) => Number(PACK.test(b.item)) - Number(PACK.test(a.item)) || a.minutes - b.minutes), ships, ...(r.unused ? { unused: r.unused } : {}), missing: [] };
  facts.missing = missingLooks(facts, r, labs);
  return facts;
}

/** The looks a sure answer lacks, the most useful first: tool and place. */
function missingLooks(f: GapFacts, r: GapRecords, labs: Sight[][]): string[] {
  const out: string[] = [], old = (t: number | undefined, max: number) => t === undefined || f.at - t > max, here = f.planet ?? 'the planet with the labs';
  const spot = labs.find((l) => l[0]!.planet === f.planet)?.[0], known = (p: string) => `on ${p}`;
  if (!f.brake && !f.unclear?.startsWith('none') && !f.unclear?.startsWith('unknown which')) out.push(`look_by_hand round the labs${spot ? ` at ${spot.x},${spot.y}` : ''} ${known(here)}, radius 40: which labs stand and which pack they wait for`);
  if (!f.current) out.push('look_technologies: what runs now, the queue and its packs');
  if (old(newest(r.flows.filter((x) => x.planet === f.planet && x.frame !== '1h'))?.t, FLOW_NOW)) out.push(`look_production 10m ${known(here)}: use of the labs, made and used packs`);
  const home = (p: Pack) => p.planets.find((x) => x.planet === f.planet), unseen = f.packs.filter((p) => !home(p)?.robots?.counted && !home(p)?.plain?.counted).map((p) => short(p.pack)), gone = f.ends.filter((e) => !e.minutes), over = gone.filter((e) => e.robots);
  for (const e of gone.filter((e) => !e.robots)) {
    const c = [...r.sights.values()].filter((l) => l[0]!.planet === e.planet && CHEST.test(l.find((s) => s.type)?.type ?? '')).map(inside).filter((s): s is Sight => !!s?.items?.[e.item]).sort((a, b) => b.items![e.item]! - a.items![e.item]!)[0];
    if (c) out.push(`look_at the ${c.name} at ${c.x},${c.y} ${known(e.planet)}: whether ${short(e.item)} is used up`);
  }
  if (over.length || old(newest(r.nets.filter((n) => n.planet === f.planet && n.id !== 'bag'))?.t, NET_NOW))
    out.push(`look_robots ${known(over[0]?.planet ?? here)}: ${over.length ? `whether ${over.map((e) => short(e.item)).join(', ')} is used up` : unseen.length ? `the store of ${unseen.join(', ')}, which nobody saw lately` : 'what the robots can bring to the labs'}`);
  if (f.brake) {
    const p = f.brake.pack, top = f.behind.filter((b) => !b.depth);
    for (const m of top) if (!m.n || f.at - m.to > HOUR || (Object.keys(m.states).some((s) => /shortage/.test(s)) && !m.lacks.length)) {
      const s = [...r.sights.values()].find((l) => l[0]!.planet === m.planet && l.some((x) => x.makes?.includes(p)))?.[0];
      out.push(s ? `look_at the ${s.name} at ${s.x},${s.y} ${known(m.planet)}: what the machines of ${short(p)} packs lack` : `look_around at the machines of ${short(p)} packs ${known(m.planet)}`);
    }
    if (!top.length) out.push(`look_production 10m on the planet that makes ${short(p)} packs: none was seen to make them`);
  }
  if (f.current && old(f.queueAt, HOUR)) out.push('look_technologies: the queue and its packs');
  const chests = [...r.sights.values()].filter((l) => l[0]!.planet === f.planet).flatMap((l) => { const s = inside(l), n = f.packs.reduce((a, p) => a + (s?.items?.[p.pack] ?? 0), 0); return s && n >= OLD_MATTERS && f.at - s.t > COUNTED ? [{ s, n }] : []; }).sort((a, b) => b.n - a.n);
  if (chests[0]) out.push(`look_at the ${chests[0].s.name} at ${chests[0].s.x},${chests[0].s.y} ${known(here)}: ${round(chests[0].n)} packs ${ageOf(f.at, chests[0].s.t)}`);
  const ship = f.ships.find((s) => !s.sent);
  if (ship ? f.at - ship.t > HOUR : f.ships.length) out.push(`ship_request of ${f.ships[0]!.name} with an empty item: what its hub holds`);
  return out.slice(0, 5);
}

// ----- as text -----

const short = (p: string): string => p.replace(PACK, '');
const hm = (t: number): string => new Date(t).toISOString().slice(11, 16);
const mins = (ms: number): string => { const m = Math.max(0, Math.round(ms / MIN)); return m < 120 ? `${m} min` : `${Math.round(m / 60)} h`; };
const ageOf = (at: number, t: number): string => `${mins(at - t)} ago`;
const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 3).trimEnd()}...`);

function packLine(f: GapFacts, p: Pack): string {
  const where = p.planets.map((x) => {
    const both = x.made && x.used && x.made.t === x.used.t && x.made.frame === x.used.frame, rate = (r?: Rate) => (r ? `${round(r.v)}${both ? '' : ` (${r.frame}, ${ageOf(f.at, r.t)})`}` : 'unknown');
    const flow = x.planet !== f.planet && !x.made && !x.used ? 'flow unknown' : `made ${rate(x.made)}${x.planet === f.planet || x.used?.v ? `, used ${rate(x.used)}` : ''}${both ? ` (${x.made!.frame}, ${ageOf(f.at, x.made!.t)})` : ''}`;
    const stock = (s: Stock | undefined, what: string) => (s ? `, ${s.atMost ? 'at most ' : ''}${round(s.n)} ${what} (${s.atMost ? 'left out of the list ' : ''}${s.counted || s.atMost || !s.n || Number.isFinite(s.since) ? 'seen' : 'last seen'} ${s.to - s.from > 10 * MIN ? `${mins(f.at - s.to)} to ${mins(f.at - s.from)}` : mins(f.at - s.from)} ago)` : '');
    return `${x.planet} ${flow}${x.planet === f.planet && !x.plain && !x.robots ? ', store unknown' : ''}${stock(x.plain, 'in plain chests')}${stock(x.robots, 'with the robots')}`;
  });
  return `- ${short(p.pack)}: ${where.join('; ')}`;
}

function machineLine(f: GapFacts, m: Machines): string {
  const made = m.made ? `made ${round(m.made.v)} (${m.made.frame}, ${ageOf(f.at, m.made.t)})` : 'made unknown', states = Object.entries(m.states).map(([s, n]) => `${n} ${s.replace(/_/g, ' ')}`).join(', ');
  const all = m.n > 0 && Object.keys(m.states).every((s) => s === 'working');
  return `- ${'  '.repeat(m.depth)}${m.item} on ${m.planet}: ${made}; ` + (m.n ? `${m.n} machine${m.n > 1 ? 's' : ''} seen ${m.to - m.from > 10 * MIN ? `${mins(f.at - m.to)} to ${mins(f.at - m.from)}` : mins(f.at - m.to)} ago: ${states}` + (all ? '; none waits, so more needs more or faster machines' : m.lacks.length ? `; lack ${m.lacks.join(', ')}` : '; what they lack is unknown') +
    (m.broken.length ? `; no way by itself for ${m.broken.join(', ')}` : '') : `no machine seen in the last ${MACHINE_NOW / HOUR} h`);
}

/** The sheet, at most MAX_LINES lines. */
export function gapLines(f: GapFacts): string[] {
  const now = f.use[0], hour = f.use.find((u) => u.frame === '1h'), judged = hour ?? f.use.find((u) => u.frame === '10m') ?? now, fullNow = f.full.find((x) => x.tech === f.current?.name)?.perMinute;
  const said = (u: Rate) => `${u.v ? round(u.v) : '0 (the labs stood still)'} over ${u.frame} (${u.by}, ${ageOf(f.at, u.t)})`;
  const labs = [f.labs ? `- stand: ${f.labs.n} on ${f.planet} (last seen ${ageOf(f.at, f.labs.t)} by ${f.labs.by}); speed ${f.labs.speed === undefined ? 'unknown' : `${Math.round(f.labs.speed * 100) / 100} each, calculated, not seen (research-speed-${f.labs.level}, ${f.labs.modules})`}` : '- stand: unknown'];
  const groups = new Map<number, string[]>();
  for (const x of f.full) groups.set(x.seconds, [...(groups.get(x.seconds) ?? []), x.tech]);
  labs.push(`- running: ${f.current ? `${f.current.name} (${f.current.calculated ? `calculated from the packs used ${ageOf(f.at, f.current.t)}, not seen` : `seen ${ageOf(f.at, f.current.t)}`})` : `unknown${f.notCurrent ? `: ${f.notCurrent}` : ''}`}; full use a minute, calculated, not seen: ` + ([...groups].map(([s, names]) => `${round(f.full.find((x) => x.seconds === s)!.perMinute)} for ${s} s (${cut(names.join(', '), 90)})`).join('; ') || 'unknown'));
  labs.push(`- use a minute: ${f.use.map(said).join('; ') || 'unknown'}`, `- last ${HISTORY_HOURS} hours: ${f.past ? `${round(f.past.v)} a minute in the ${Math.round(f.past.minutes)} minutes the looks cover, calculated` : 'unknown'}`);
  labs.push(`- target ${f.target} a minute, held for an hour: ${!judged ? 'unknown' : judged.v >= f.target ? `reached over ${judged.frame}` : `missed by ${round(f.target - judged.v)} over ${judged.frame}`}` + (judged && fullNow ? `; lab time lost if ${f.current!.name} ran all of it: ${Math.max(0, Math.round((1 - judged.v / fullNow) * 100))} %, calculated, not seen` : ''));
  const looks: LabLook[] = []; // looks close together are one line, the one with most labs; one look is told twice, by the memory and by the answer, and only that one says who waits for what
  for (const l of f.states) { const same = looks.find((x) => Math.abs(x.t - l.t) < 5 * MIN); if (!same) looks.push(l); else if (l.n > same.n) looks[looks.indexOf(same)] = { ...l, waits: l.waits.length || l.by !== same.by || Math.abs(same.t - l.t) > MIN / 6 ? l.waits : same.waits }; }
  labs.push(`- lost to what: ${looks.slice(0, 3).map((l) => `${hm(l.t)} ${l.by} saw ${Object.entries(l.states).filter(([, n]) => n).map(([s, n]) => `${n} ${s.replace(/_/g, ' ')}`).join(', ')}${l.waits.length ? ` (${l.waits.map(short).join(', ')})` : ''}`).join('; ') || `unknown, no agent looked at a lab in ${HISTORY_HOURS} hours`}`);
  const brake = [f.brake ? `- ${f.brake.pack}: ${cut(f.brake.why, 260)}` : `- ${f.unclear ?? 'unknown'}`];
  const away = [...f.packs].sort((a, b) => Number(b.pack === f.brake?.pack) - Number(a.pack === f.brake?.pack)).flatMap((p) => p.planets.filter((x) => x.planet !== f.planet).flatMap((x) => { const n = (x.plain?.n ?? 0) + (x.robots && !x.robots.atMost ? x.robots.n : 0); return n ? [`${round(n)} ${short(p.pack)} on ${x.planet} (seen ${ageOf(f.at, Math.min(x.plain?.from ?? Infinity, x.robots?.from ?? Infinity))})`] : []; }));
  const hub = (s: Ship) => { const l = Object.entries(s.items).sort((a, b) => Number(PACK.test(b[0])) - Number(PACK.test(a[0])) || b[1] - a[1]); return `- ${s.name}${s.over ? ` over ${s.over}` : ''}, ${ageOf(f.at, s.t)}: ${s.sent ? 'sent up ' : ''}${l.slice(0, 5).map(([i, n]) => `${round(n)} ${i}`).join(', ') || 'empty'}${s.sent ? '; where they are now is unknown' : l.some(([i]) => PACK.test(i)) ? '' : '; no packs'}`; };
  const queue = f.queue.slice(0, 5).map((q) => {
    const top = f.full.find((x) => x.tech === q.tech)?.perMinute ?? Infinity;
    return `${q.tech} ${q.can === undefined ? 'unknown' : q.can >= top ? `${round(top)} (all the labs can)` : `${round(q.can)} (${short(q.by!)}${q.dark ? ', store unknown' : ''})`}`;
  }).join('; ');
  const sections: [string, string[], number][] = [
    ['LABS', labs, 6], ['PACKS of the running technology and the queue, a minute', f.packs.map((p) => packLine(f, p)), 8], ['BRAKE', [...brake, ...f.behind.map((m) => machineLine(f, m))], 6],
    ['RUNS OUT NEXT, from the store that was seen; calculated, not seen', f.ends.map((e) => `- ${e.item} on ${e.planet}: ${e.minutes ? `in ${mins(e.minutes * MIN)}` : 'what was seen should be used up by now, a look is needed'} (${round(e.n)} seen ${ageOf(f.at, e.t)}, ${round(e.net)} a minute more used than made)`), 5],
    ['LIES ELSEWHERE', [...(away.length ? [`- ${cut(away.join('; '), 260)}`] : []), ...f.ships.map(hub)], 3],
    [`QUEUE${f.queueAt === undefined ? '' : ` (seen ${ageOf(f.at, f.queueAt)})`}: units a minute the next hour allows at least, and the pack that is least; calculated, not seen, an unknown store counts as nothing`, [`- ${queue || 'unknown'}`], 1],
    ['RESEARCHED, NOT USED', f.unused ? f.unused.length ? [`- ${cut(f.unused.map((u) => `${u.item} on ${u.planet}${u.left ? `, ${u.left} old ones left` : ''}${u.why ? `: ${cut(u.why, 90)}` : ''}`).join('; '), 330)}`] : ['- nothing open'] : ['- unknown'], 1],
    ['LOOKS MISSING for a sure answer', f.missing.map((m) => `- ${m}`), 5],
  ];
  const out = [`SCIENCE GAP, ${new Date(f.at).toISOString().slice(8, 10)}. ${hm(f.at)} UTC, only from what the agents saw`, ...sections.flatMap(([title, l, max]) => [title, ...(l.length ? l.slice(0, max) : ['- none seen'])])];
  // too long: the middle parts give way, never the last one
  for (const [title, , max] of [sections[1]!, sections[2]!]) while (out.length > MAX_LINES) { const i = out.indexOf(title), n = out.slice(i + 1).findIndex((x) => !x.startsWith('-')); if (n <= Math.ceil(max / 2)) break; out.splice(i + n, 1); }
  return out.slice(0, MAX_LINES);
}

/** Science in one line, for an agent that looks back: what the labs did when most of them were last seen, and the kind of pack they use least. Undefined: nothing of it was seen. */
export function scienceLine(f: GapFacts): string | undefined {
  const all = Math.max(f.labs?.n ?? 0, ...f.states.map((l) => l.n)), lately = f.states.filter((l) => f.at - l.t <= 2 * HOUR), l = newest(lately.filter((x) => x.n * 2 >= all)) ?? newest(lately);
  const stand = l && Object.entries(l.states).filter(([s, n]) => n && !/working|low_power|low power/.test(s)), lab = l && `; ${hm(l.t)} UTC ${l.by} saw ${l.n} of them, ${l.n - stand!.reduce((s, [, n]) => s + n, 0)} working${stand!.length ? `, ${stand!.map(([s, n]) => `${n} ${s.replace(/_/g, ' ')}`).join(', ')}` : ''}${l.waits.length ? ` (${l.waits.map(short).join(', ')})` : ''}`;
  const need = f.current?.tech?.packs, used = f.packs.flatMap((p) => { const h = p.planets.find((x) => x.planet === f.planet); return h?.used && (need ? need[p.pack] : h.used.v >= 0.5) ? [{ p: p.pack, u: h.used, m: h.made }] : []; }).sort((a, b) => a.u.v - b.u.v || (a.m?.v ?? 0) - (b.m?.v ?? 0))[0];
  if (!all && !used) return undefined;
  return `Science: ${all || 'unknown how many'} labs${f.planet ? ` on ${f.planet}` : ''}${lab ?? '; nobody saw lately what they do'}. ${used ? `Pack they use least: ${short(used.p)}, ${round(used.u.v)} a minute used${used.m ? `, ${round(used.m.v)} made` : ''} (${used.u.frame}, ${ageOf(f.at, used.u.t)}).` : 'Packs used: unknown.'}`;
}
