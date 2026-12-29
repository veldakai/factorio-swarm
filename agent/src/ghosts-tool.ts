// build_ghosts: builds what a player has planned as ghosts (the see-through blue entities), exactly as drawn. Before construction robots
// exist this is how one player lays something out and another builds it.
import type { Bridge } from '../../rig/src/bridge.ts';
import { facingName, guardedPlaces } from '../../rig/src/build.ts';
import { MAX_ENTRIES, type PlanEntry } from '../../rig/src/routines/build-plan.ts';
import { shownEntry } from './inserter-plan.ts';
import type { Clock, Memory } from '../../rig/src/memory.ts';
import { richLine } from '../../rig/src/chat-text.ts';
import { bookOf, ghostKey, orderPlaces, tilesTo, LASTING, NAMED_TILES, type Failure } from './unbuildable.ts';
import { noteRefused } from './walk-nests.ts';
import { ASKED_TILES, askedAgain, clearRun, goClear, nestInWay, nestTeam, noteOff, offKeys, offLine, sortPlaces, TeamNests, wasTold, type Off } from './losses-nests.ts';
import type { Loss } from './losses.ts';
import { underAttack } from './rebuild.ts';
import { leftToRobots, robotsLine } from './robots-wait.ts';
import { fromSafeSide } from './safe-side.ts';
import { fireNow, knownFire, type Kept } from './under-fire.ts';
import { stopReason } from '../../rig/src/cancel.ts';
import { spotKey } from '../../rig/src/robots.ts';
import type { Tool, ToolResult } from './tools.ts';

/** How far from the named place ghosts are looked for, in tiles. A long belt is followed over several calls. */
export const GHOST_RADIUS = 100;
/** Ghosts this near one that no way leads to are not reached either. */
const WAY_GROUP = 16;
export type Ghost = { name: string; x: number; y: number; direction: number; underground?: 'input' | 'output' };

/** Ghosts seen and not built yet stay on the agent's mind: a plan somebody drew is an open job until it stands. */
const KIND = 'ghosts';
export function rememberGhosts(memory: Memory, count: number, at: { x: number; y: number }, now: Clock, keys: string[] = []): void {
  if (count) memory.remember(KIND, 'me', { count, at, keys }, now); else memory.forget(KIND, 'me');
}
/** The line for the prompt while such a plan waits; undefined without one. */
export function ghostsLine(memory: Memory, tick: number): string | undefined {
  const fact = memory.recall<{ count: number; at: { x: number; y: number }; keys?: string[] }>(KIND, 'me', { tick, wall: 0 }), g = fact?.value;
  // ghosts the team leaves unbuilt are nobody's open job
  const off = offKeys(memory, tick);
  // nor are those whose place is under fire: the plan is named by a place that is not, or not at all
  const fire = knownFire(memory, tick), where = (k: string) => { const [x, y] = k.slice(k.indexOf('@') + 1).split(',').map(Number); return { x: x!, y: y! }; };
  const calm = g?.keys?.filter((k) => !off.has(k) && !bookOf(memory)?.left(k, tick) && !bookOf(memory)?.removedSince(k, fact!.tick) && !fire(where(k))) ?? [];
  const firstGone = !!g?.keys?.length && !!bookOf(memory)?.removedSince(g.keys[0]!, fact!.tick);
  const at = g && (!fire(g.at) && !firstGone ? g.at : calm.length ? where(calm[0]!) : undefined);
  const open = g ? g.count - (g.keys?.length ?? 0) + calm.length : 0;
  return at && open > 0 ? `Open job, before your goal: a player drew a plan of ghosts near ${at.x}, ${at.y} (${open} seen) and waits for it. Make or fetch the parts, all at once, and call build_ghosts there until ghosts_left is 0; if your teammate is on it, bring parts or go on with your goal.` : undefined;
}

/** The ghosts in building order: from the one nearest to `from`, always on to the nearest one left, so a belt is walked along once. */
export function inOrder(ghosts: Ghost[], from: { x: number; y: number }): Ghost[] {
  const left = [...ghosts], out: Ghost[] = [];
  let at = from;
  while (left.length) {
    let k = 0;
    for (let i = 1; i < left.length; i++) if (Math.hypot(left[i]!.x - at.x, left[i]!.y - at.y) < Math.hypot(left[k]!.x - at.x, left[k]!.y - at.y)) k = i;
    at = left[k]!; out.push(left.splice(k, 1)[0]!);
  }
  return out;
}

/** From this many drawn furnaces on, the drawing is the team's smelting array and no furnace goes anywhere else. */
export const DRAWN_ARRAY = 8;
/** How far round the player a drawn array is looked for, in tiles: drawings are on the map, a player sees them from anywhere. */
const ARRAY_RADIUS = 300;
type SeesGhosts = { nearby(radius: number, o: { types: string[]; resources: false; limit: number }): Promise<{ ghost?: string; position: { x: number; y: number } }[]>; self(): Promise<{ tick: number }>; looks: { memory: Memory } };
/** Why these furnaces are not built: a player drew a smelting array that still waits, and they are not on its ghosts. Undefined: go on. */
export async function offTheDrawing(h: SeesGhosts, furnaces: { x: number; y: number }[] | 'elsewhere'): Promise<string | undefined> {
  if (furnaces !== 'elsewhere' && !furnaces.length) return undefined;
  const ghosts = (await h.nearby(ARRAY_RADIUS, { types: ['entity-ghost'], resources: false, limit: 5000 })).filter((e) => e.ghost);
  const drawn = ghosts.filter((g) => /furnace$/.test(g.ghost!));
  if (drawn.length < DRAWN_ARRAY) return undefined;
  if (furnaces !== 'elsewhere' && furnaces.every((f) => drawn.some((g) => Math.abs(g.position.x - f.x) <= 1 && Math.abs(g.position.y - f.y) <= 1))) return undefined;
  const first = drawn.reduce((a, b) => (b.position.y < a.position.y || (b.position.y === a.position.y && b.position.x < a.position.x) ? b : a)).position;
  rememberGhosts(h.looks.memory, ghosts.length, first, { tick: (await h.self()).tick, wall: Date.now() });
  return `not built: a player drew the smelting array as ghosts at ${first.x}, ${first.y} (${drawn.length} furnaces still wait) and wants all smelting there, nowhere else. Carry your furnaces, inserters and belts there and call build_ghosts (its area: the module the board names); lead ore and coal there by belt. Take down what you began here`;
}

export const planOf = (g: Ghost): PlanEntry => ({ name: g.name, x: g.x, y: g.y, direction: facingName(Math.round(g.direction / 2) * 2 % 16), ...(g.underground ? { underground: g.underground } : {}) }) as PlanEntry;

/** The one chat line when the team gives drawn things up: what and where a player needs to put it right. */
export function leftLine(given: Failure[]): string {
  const first = given[0]!, why = /^no ore/.test(first.reason) ? 'there is no ore under it' : /^water/.test(first.reason) ? 'water is in the way' : 'a cliff is in the way';
  return richLine(`Leaving the drawn ${first.name.replace(/-/g, ' ')} at {1} unbuilt for an hour: ${why}.${given.length > 1 ? ` The same goes for ${given.length - 1} more beside it.` : ''}`, { places: [first.at] });
}

/** The same, first walking behind the turret block at the place (safe-side.ts), but never to a place under fire. */
export function buildGhostsBehind(plan: Tool): Tool {
  const tool = buildGhostsTool(plan), behind = fromSafeSide(tool);
  return {
    ...tool,
    async run(h, i, ctx) {
      const place = { name: 'ghost', x: Number(i.x), y: Number(i.y) };
      const calm = i.dry_run === true || !(await fireNow(h).then((f) => f.hot([place]).length, () => 1)); // not read: the tool says so itself
      return (calm ? behind : tool).run(h, i, ctx);
    },
  };
}

/** The ghosts a running call has yet to build, by the memory of its hands: the watch ends the call when their place comes under fire. */
type Building = { look(): Promise<string | undefined>; said?: string };
const building = new WeakMap<Memory, Building>();

/** The tool, on top of build_plan, which walks, clears, builds and checks each piece. */
export function buildGhostsTool(plan: Tool): Tool {
  return {
    ...plan,
    watch: (h) => {
      const own = plan.watch?.(h);
      return async () => {
        const why = await own?.(), now = why ? undefined : building.get(h.looks.memory);
        if (!now || now.said) return why;
        return (now.said = await now.look()) ? 'alarm' : undefined;
      };
    },
    name: 'build_ghosts',
    description:
      'Build what a player planned as ghosts (see-through entities; look_around lists them under ghosts), exactly as drawn: belts, inserters, poles, machines. Use it when somebody asks to finish or build the ghosts at a place. ' +
      `Give a place on or near them: it takes the ghosts within ${GHOST_RADIUS} tiles, nearest to you first, up to ${MAX_ENTRIES} a call, walks along and builds as many as your bag holds. Call it again until ghosts_left is 0. ` +
      'For a big plan of several equal parts give the area of one part ("x1, y1, x2, y2"): needs, short_of and ghosts_left then count that part only, and one part stands and works before the next is begun. ' +
      'A ghost the team left unbuilt is skipped for an hour; one at a nest, or where one of the team was killed or things were just lost, is left alone and the others are built: left_alone says how many, where and why. The call again with just that place builds them too. ' +
      'Ghosts with enemies or hits near them now, or where one of the team was killed in the last 10 minutes, wait whatever you call: not_now says why, where to stand and when to call again. ' +
      'dry_run true only counts: ghosts by name, needs and what your bag is short of, so craft or fetch that first (a transport belt: craft 2 from 1 gear and 1 plate). Returns placed, short_of, ghosts_left, failed.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['x', 'y', 'dry_run', 'area'],
      properties: { x: { type: 'number', description: 'World x of a place on or near the ghosts.' }, y: { type: 'number', description: 'World y of it.' }, dry_run: { type: 'boolean', description: 'true: only count and say what is missing.' },
        area: { type: 'string', description: 'One part of a big plan as "x1, y1, x2, y2" (west, north, east, south edge), for example "-79, 91, -21, 108"; "" for all of it.' } },
    } as Tool['input_schema'],
    effect: { cells: (i) => [{ x1: Number(i.x) - 1, y1: Number(i.y) - 1, x2: Number(i.x) + 1, y2: Number(i.y) + 1 }] }, // the guarded hands judge every piece again
    deadlineSeconds: () => 260,
    async run(h, i, ctx): Promise<ToolResult> {
      const four = String(i.area ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number);
      if (four && four.length !== 4) return { ok: false, reason: 'area takes four numbers: "x1, y1, x2, y2", or "" for all ghosts there' };
      const area = four && { x1: four[0]!, y1: four[1]!, x2: four[2]!, y2: four[3]! };
      const inArea = (p: { x: number; y: number }) => !area || (p.x >= Math.min(area.x1, area.x2) && p.x <= Math.max(area.x1, area.x2) && p.y >= Math.min(area.y1, area.y2) && p.y <= Math.max(area.y1, area.y2));
      let whole: Ghost[] = [];
      const memory = h.looks.memory, book = bookOf(memory), tick = (await h.self()).tick;
      const places = book ? await orderPlaces(memory) : [];
      const named = (g: Ghost) => places.some((p) => tilesTo(p, g) <= NAMED_TILES);
      // a resting ghost that is due for its one try more is not left out
      const leftWhy = (g: Ghost) => { const k = ghostKey(g.name, g), why = book?.left(k, tick); return why && !book!.due(k, tick, named(g)) ? why : undefined; };
      /** Those that wait because their place is under fire (under-fire.ts). */
      let hot: Ghost[] = [], hotSaid = '';
      /** What this call has read of the board: the watch looks twice a second, and each read writes the board. */
      const kept: Kept = {};
      const notHot = async (list: Ghost[]): Promise<Ghost[]> => {
        const fire = list.length ? await fireNow(h, { kept }) : undefined;
        hot = fire?.hot(list) ?? [];
        hotSaid = hot.length ? fire!.said(hot) : '';
        const waits = new Set(hot);
        return i.dry_run === true ? list : list.filter((g) => !waits.has(g));
      };
      let leftOut: Ghost[] = [], guarded: Ghost[] = [], guardedSaid = '';
      /** What the construction robots build on their own (robots-wait.ts). */
      let byRobots = 0, robotSeconds = 0, robotNote: string | undefined;
      const eyes = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string } }).p;
      /** Those outside the areas of living demolishers; the others are not built. */
      const outside = async (list: Ghost[]): Promise<Ghost[]> => {
        const why = eyes?.bridge && eyes.name ? await guardedPlaces(eyes.bridge, eyes.name, list.map((g) => ({ name: g.name, position: g }))) : [], n = why.findIndex(Boolean);
        guarded = list.filter((_, k) => why[k]);
        if (n >= 0) guardedSaid = `${guarded.length} not built, first the ${list[n]!.name} at ${list[n]!.x}, ${list[n]!.y}: it lies in ${why[n]}`;
        return list.filter((_, k) => !why[k]);
      };
      // what lies at a nest, where one of the team was killed or where things just fell is not built (losses-nests.ts); near: built, but only once the place was looked at
      const team = nestTeam(memory), known = team && new TeamNests(team.board.dir, team.board.surface), nests = known?.list() ?? [], deaths = known?.deaths() ?? [];
      const asked = { x: Number(i.x), y: Number(i.y) };
      let off: Off<Ghost>[] = [], near: Ghost[] = [], warned: Off<Ghost>[] = [], offSaid: string | undefined;
      const noWay = new Map<string, Off<Ghost>>(), again2 = new Set<string>(), id = (g: Ghost) => ghostKey(g.name, g);
      const sort = async (list: Ghost[]): Promise<Ghost[]> => {
        if (!team || !list.length) return list;
        const s = await team.board.losses(team.agent, (b) => sortPlaces(b, team.agent, list, nests, deaths, memory));
        // the second call builds where a machine of ours works, and at just the place it names
        for (const o of s.off) if (i.dry_run !== true && ((o.leave.needed && wasTold(memory, tick, o)) || askedAgain(memory, tick, o, asked))) again2.add(id(o.g));
        const go = (g: Ghost) => !noWay.has(id(g)) && (s.go.includes(g) || again2.has(id(g)));
        off = [...s.off.filter((o) => !again2.has(id(o.g))), ...list.flatMap((g) => noWay.get(id(g)) ?? [])];
        near = [...s.near, ...s.off.flatMap((o) => (again2.has(id(o.g)) ? [o.g] : []))];
        warned = [...s.ordered, ...s.off.filter((o) => again2.has(id(o.g)))];
        noteOff(memory, tick, list.map(id), off.map((o) => id(o.g)));
        return list.filter(go);
      };
      const notRobots = async (list: Ghost[]): Promise<Ghost[]> => {
        const r = await leftToRobots(h, list);
        const mine = list.filter((g) => !r.left.has(spotKey(g)));
        byRobots = list.length - mine.length; robotSeconds = r.seconds; robotNote = r.note;
        return mine;
      };
      const read = async (): Promise<Ghost[]> => { whole = await all(); const here = await outside(whole.filter(inArea)); leftOut = here.filter(leftWhy); return sort(await notHot(await notRobots(here.filter((g) => !leftWhy(g))))); };
      const leftSaid = () => ({ ...(hot.length ? { not_now: hotSaid } : {}), ...(leftOut.length ? { left_unbuilt: leftOut.slice(0, 5).map((g) => `${g.name} at ${g.x}, ${g.y}: ${leftWhy(g)}`) } : {}),
        ...(guarded.length ? { in_demolisher_area: guardedSaid } : {}),
        ...(byRobots ? { left_to_robots: robotsLine(byRobots, robotSeconds) } : {}), ...(robotNote ? { robots: robotNote } : {}),
        ...(off.length ? { left_alone: offSaid ??= offLine(memory, tick, off, i.dry_run === true) } : {}) });
      const all = async (): Promise<Ghost[]> => (await h.nearby(GHOST_RADIUS, { center: area ? { x: (area.x1 + area.x2) / 2, y: (area.y1 + area.y2) / 2 } : { x: i.x as number, y: i.y as number }, types: ['entity-ghost'], resources: false, limit: 3000 }))
        .filter((e) => e.ghost).map((e) => ({ name: e.ghost!, x: e.position.x, y: e.position.y, direction: e.direction, ...(e.underground ? { underground: e.underground } : {}) }));
      let ghosts: Ghost[];
      try { ghosts = await read(); } catch (e) {
        if (ctx?.signal?.aborted) throw e;
        return { ok: false, reason: `could not look for ghosts and enemies there: call again (${(e as Error).message.slice(0, 80)})` };
      }
      const c = area ? { x: (area.x1 + area.x2) / 2, y: (area.y1 + area.y2) / 2 } : { x: i.x as number, y: i.y as number };
      // well inside what was read, so a ghost missing there is gone
      await book?.gone((p) => Math.hypot(p.x - c.x, p.y - c.y) <= GHOST_RADIUS - 5, new Set(whole.map((g) => ghostKey(g.name, g)))).catch(() => {});
      const note = async (list: Ghost[]) => rememberGhosts(h.looks.memory, list.length, list[0] ?? { x: 0, y: 0 }, { tick: (await h.self()).tick, wall: Date.now() }, list.map((g) => ghostKey(g.name, g)));
      await note(whole);
      if (!ghosts.length && hot.length) return { ok: false, reason: hotSaid, ...(byRobots ? { left_to_robots: robotsLine(byRobots, robotSeconds) } : {}) } as ToolResult;
      if (!ghosts.length && byRobots) return { ok: false, reason: robotsLine(byRobots, robotSeconds), ...leftSaid() } as ToolResult;
      if (!ghosts.length && guarded.length) return { ok: false, reason: guardedSaid } as ToolResult;
      if (!ghosts.length && off.length) return { ok: false, reason: offSaid ??= offLine(memory, tick, off, i.dry_run === true) } as ToolResult;
      if (!ghosts.length && leftOut.length) return { ok: false, reason: 'only drawn things the team leaves unbuilt for now are there: do not try them or write about them, go on with your goal', ...leftSaid() } as ToolResult;
      if (!ghosts.length) return { ok: false, reason: area ? 'no ghosts in that area: this part stands, or the area is another one' : `no ghosts within ${GHOST_RADIUS} tiles of ${i.x}, ${i.y}: they are built already, or the place is another one` };
      const needs: Record<string, number> = {}, short: Record<string, number> = {};
      for (const g of ghosts) needs[g.name] = (needs[g.name] ?? 0) + 1;
      const bag: Record<string, number> = {};
      for (const it of (await h.looks.inventory({ refresh: true })).value as { name: string; count: number }[]) bag[it.name] = (bag[it.name] ?? 0) + it.count;
      for (const [n, c] of Object.entries(needs)) if ((bag[n] ?? 0) < c) short[n] = c - (bag[n] ?? 0);
      const shortOf = Object.keys(short).length ? { short_of: short } : {};
      if (i.dry_run === true) return { ok: true, dry_run: true, ghosts: ghosts.length, needs, ...shortOf, ...leftSaid() } as ToolResult;
      const have = { ...bag };
      const from = (await h.self()).position;
      let now = inOrder(ghosts, from).filter((g) => (have[g.name] ?? 0) > 0 && (have[g.name]!--, true)).slice(0, MAX_ENTRIES);
      // the try more is taken before building, so of agents calling at once only one has it
      const again = now.filter((g) => book?.left(ghostKey(g.name, g), tick));
      if (again.length) {
        const mine = await book!.retry(again.map((g) => ({ key: ghostKey(g.name, g), named: named(g) })), tick).catch(() => new Set<string>());
        now = now.filter((g) => !again.includes(g) || mine.has(ghostKey(g.name, g)));
        if (!now.length) return { ok: false, reason: 'a teammate is trying what rests there: go on with your goal' } as ToolResult;
      }
      if (!now.length) return { ok: false, reason: 'your bag holds none of what the ghosts need: craft or fetch it first', ghosts: ghosts.length, ...shortOf } as ToolResult;
      const accepted = (g: Ghost) => warned.some((o) => id(o.g) === id(g));
      if (team) {
        // no way that keeps clear of the nests: the ghosts round there are left; what lies behind a nest from the one before waits for the next call
        for (let g = now[0]; g && !accepted(g); g = now[0]) {
          const n = nestInWay(from, g, nests);
          if (!n) break;
          const away = now.filter((o) => Math.hypot(o.x - g!.x, o.y - g!.y) <= WAY_GROUP && !accepted(o));
          const others = away.map((o): Off<Ghost> => ({ g: o, leave: { why: 'way', x: n.x, y: n.y, what: `no way there from ${Math.round(from.x)}, ${Math.round(from.y)} keeps clear of the nest at ${Math.round(n.x)}, ${Math.round(n.y)}` } }));
          for (const o of others) if (askedAgain(memory, tick, o, asked)) { warned.push(o); again2.add(id(o.g)); } else noWay.set(id(o.g), o);
          now = now.filter((o) => !noWay.has(id(o)));
        }
        if (noWay.size) { off = [...off, ...noWay.values()]; noteOff(memory, tick, [...noWay.keys()], [...noWay.keys()]); }
        if (!now.length) return { ok: false, reason: offSaid ??= offLine(memory, tick, off) } as ToolResult;
        now = clearRun(now, nests);
        const why = nestInWay(from, now[0]!, nests) ? undefined : await goClear(h, from, now[0]!, nests, ctx?.signal);
        if (why) return { ok: false, reason: why, ghosts: ghosts.length, ...shortOf, ...leftSaid() } as ToolResult;
        // looked at again from near by: what has come under fire since waits too
        const fire = nests.length ? await fireNow(h, { kept }) : undefined, come = fire?.hot(now) ?? [];
        if (come.length === now.length) return { ok: false, reason: fire!.said(come), ...shortOf } as ToolResult;
        now = now.filter((g) => !come.includes(g));
        const crowd = near.length ? underAttack(await h.looks.combat(), now.filter((g) => near.some((o) => id(o) === id(g))).map((g) => ({ ...g, kind: g.name, tick: 0, at: 0 }) as Loss), Infinity) : undefined;
        if (crowd) return { ok: false, reason: crowd, ghosts: ghosts.length, ...shortOf, ...leftSaid() } as ToolResult;
      }
      const risk = warned.find((o) => now.some((g) => id(g) === id(o.g)))?.leave;
      const warning = risk ? { warning: `${risk.why === 'nest' ? 'in reach of a nest' : 'a dangerous place'}: ${risk.what}. Built because ${warned.some((o) => again2.has(id(o.g))) ? 'you called again' : 'an order names the place'}: go no farther out, and leave when biters come` } : {};
      for (const g of now) if (accepted(g)) noteRefused(memory, g); // the walk there is allowed too (walk-nests.ts)
      const job: Building = { look: async () => {
        const f = await fireNow(h, { kept });
        if (!f.hot(now).length) return undefined;
        const still = new Set((await all()).map(id)), waits = f.hot(now.filter((g) => still.has(id(g)))); // a hit at what stands by now ends nothing
        return waits.length ? f.said(waits) : undefined;
      } };
      building.set(memory, job);
      let r: ToolResult;
      try {
        r = await plan.run(h, { entities: now.map((g) => shownEntry(planOf(g))), anchor_x: 0, anchor_y: 0, dry_run: false, partial: true, join: true, ...(i.reason ? { reason: i.reason } : {}) }, ctx);
      } finally { building.delete(memory); }
      // self-defence may have been first with its alarm
      const cut = job.said ?? (stopReason(ctx?.signal) === 'alarm' ? await job.look().catch(() => undefined) : undefined);
      // build_plan's answer gives each place as text, "x, y"
      const failed = ((r as { failed?: { name: string; at: string; reason: string }[] }).failed ?? []).map((f): Failure => { const [x, y] = f.at.split(',').map(Number); return { name: f.name, at: { x: x!, y: y! }, reason: f.reason }; });
      const given = await book?.failed(failed, (await h.self().catch(() => ({ tick }))).tick).catch(() => []) ?? []; // the tick of the failure, not of the start
      if (given.length) await h.chat(leftLine(given)).catch(() => {});
      if (cut) {
        const { next: _, reason: __, ...done } = r as ToolResult & { next?: string };
        return { ...done, ok: true, interrupted: 'alarm', not_now: cut } as ToolResult; // ok, as for every call that was stopped: nobody is told to go on with it at once
      }
      // what was just refused for good, or rests, is nothing to call again for
      const refused = new Set(failed.filter((f) => LASTING.test(f.reason)).map((f) => ghostKey(f.name, f.at)));
      const rest = (await read().catch(() => ghosts)).filter((g) => !refused.has(ghostKey(g.name, g)) && !book?.left(ghostKey(g.name, g), tick)), left = rest.length;
      // the same call would ask for the dangerous ones too: the others are asked for by a place of their own
      const atOff = (p: { x: number; y: number }) => off.some((o) => Math.hypot(o.g.x - p.x, o.g.y - p.y) <= ASKED_TILES), clear = atOff(asked) ? rest.find((g) => !atOff(g)) : undefined;
      const where = clear ? ` with x ${clear.x}, y ${clear.y}` : '';
      await note(whole).catch(() => {});
      return { ...r, ...warning, ...shortOf, ...leftSaid(), ghosts_left: left, ...(left ? { next: Object.keys(short).length ? `get what short_of names${(r as { turrets?: string }).turrets ? ' and magazines for the turrets (see turrets)' : ''}, then call build_ghosts again${where}` : (r as { turrets?: string }).turrets ? `see turrets: get magazines, then call build_ghosts again${where}` : `call build_ghosts again${where} at once` } : {}) } as ToolResult;
    },
  };
}
