// Routine build_layout (plain code, no model): builds a ready-made plan of docs/layouts group by group with build_plan. It first looks
// (a dry run of every group) at what stands, skips that, and stops at the first group that does not stand in full, so the same call
// goes on after a stop, a death or a restart. A group that lies in the construction square of a powered network with construction
// robots is drawn as ghosts with robot_build; only what that routine does not draw (undergrounds) and the other groups are built by
// hand, all of it before the first ghost, so that the robots' pipes never wall the body in. The plan comes from the repository,
// never from the game.
import { readdirSync, readFileSync } from 'node:fs';
import { buildPlan, planSeconds, MAX_ENTRIES, type PlanEntry, type PlanHands, type PlanResult, type Problem } from './build-plan.ts';
import { nearby, type Box, type Pos } from '../senses.ts';
import { cleanup, endingSoon } from '../cancel.ts';
import { robotBuild, type RobotBuildHands, type RobotBuildOptions, type RobotBuildResult } from './robot-build.ts';
import { itemOf, networksAt, readRobots, type RobotView } from '../robots.ts';
import type { Looks } from '../looks.ts';
import { dirOf, type Dir } from '../build.ts';
import type { Player } from '../player.ts';

export const BUILD_LAYOUT = { name: 'build_layout', version: 2 } as const;
export const DEFAULT_GROUPS = 6;
/** The largest area (tiles) whose ghosts one robot_build call draws: it has to fit on one map picture. */
const BATCH_SPAN = 50;
const LIST = 8;
/** robot_build draws no undergrounds and no rails. */
const BY_HAND = /(underground-belt|pipe-to-ground)$|rail/;
/** Built by hand also in a robot group: what robot_build does not draw, a splitter (it goes into a standing belt), and a boiler
 *  (measured: its 3 by 2 ghost came out the other way round, which robot_build does not mend). */
const byHandOnly = (name: string) => BY_HAND.test(name) || name.endsWith('splitter') || name === 'boiler';
const PRIMING = /priming pipe/i;
const WORKS = ['working', 'full_output'];
const RELAY_MS = 20_000;
/** One call starts no further group that would likely end after this. */
export const LAYOUT_SECONDS = 420;
const DIRS = ['north', 'east', 'south', 'west'];
const NAME = /^[a-z0-9-]+$/;
const DIR = new URL('../../../docs/layouts/', import.meta.url);

export type Group = { name: string; note?: string; entities: PlanEntry[] };
export type Layout = { name: string; surface: string; groups: Group[] };

/** Checks the form of a plan file and gives it as build_plan reads it (type: input/output becomes underground). Throws with the fault. */
export function parseLayout(data: unknown, name: string): Layout {
  const bad = (why: string): never => { throw new Error(`layout ${name}: ${why}`); };
  const d = data as { surface?: unknown; groups?: unknown };
  if (typeof d?.surface !== 'string' || !Array.isArray(d.groups) || !d.groups.length) bad('needs a surface and groups');
  const groups = (d.groups as Record<string, unknown>[]).map((g, k): Group => {
    const where = `group ${k + 1}`;
    if (typeof g?.name !== 'string' || !g.name || (g.note !== undefined && typeof g.note !== 'string')) bad(`${where} needs a name, and a note is text`);
    if (!Array.isArray(g.entities) || !g.entities.length || g.entities.length > MAX_ENTRIES) bad(`${where} needs 1 to ${MAX_ENTRIES} entities`);
    const entities = (g.entities as Record<string, unknown>[]).map((e, j): PlanEntry => {
      const at = `${where}, entry ${j + 1}`;
      const half = (v: unknown) => typeof v === 'number' && Number.isInteger(v * 2);
      if (typeof e?.name !== 'string' || !NAME.test(e.name)) bad(`${at}: not an entity name`);
      if (!half(e.x) || !half(e.y)) bad(`${at}: x and y must be whole or half tiles`);
      if (e.direction !== undefined && !DIRS.includes(e.direction as string)) bad(`${at}: unknown direction`);
      if (e.recipe !== undefined && (typeof e.recipe !== 'string' || !NAME.test(e.recipe))) bad(`${at}: not a recipe name`);
      const under = /underground-belt$/.test(e.name as string);
      if (under ? (e.type !== 'input' && e.type !== 'output') || !e.direction : e.type !== undefined) bad(`${at}: an underground belt, and only it, needs type input or output and a direction`);
      return { name: e.name as string, x: e.x as number, y: e.y as number, ...(e.direction ? { direction: e.direction as Dir } : {}),
        ...(e.recipe ? { recipe: e.recipe as string } : {}), ...(under ? { underground: e.type as 'input' | 'output' } : {}) };
    });
    return { name: g.name as string, ...(g.note ? { note: g.note as string } : {}), entities };
  });
  return { name, surface: d.surface as string, groups };
}

const loaded = new Map<string, Layout>();
export const layoutNames = (): string[] => readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
/** The plan of that name, read and checked once; null: there is none. */
export function loadLayout(name: string): Layout | null {
  if (!NAME.test(name) || !layoutNames().includes(name)) return null;
  let l = loaded.get(name);
  if (!l) loaded.set(name, l = parseLayout(JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8')), name));
  return l;
}
/** What a plan makes, in one line. */
export function layoutLine(l: Layout): string {
  const all = l.groups.flatMap((g) => g.entities);
  const makes = [...new Set(all.flatMap((e) => e.recipe ?? []))];
  return `${l.name}: on ${l.surface}, ${makes.length ? `runs ${makes.join(', ')}` : 'no recipes'} (${all.length} entities in ${l.groups.length} groups)`;
}

export type LayoutHands = PlanHands & Pick<Player, 'freeSlots'>;
export type LayoutOptions = {
  name: string; from?: string; groups?: number; dryRun?: boolean; signal?: AbortSignal;
  now?: () => number; build?: typeof buildPlan;
  /** The belts standing around a place (a read of what is on screen). */
  beltsAt?: (at: Pos) => Promise<{ name: string; position: Pos; direction: number }[]>;
  /** The robot networks (the look_robots read), the map having been looked at on the site. */
  robots?: (site: Box) => Promise<RobotView>;
  draw?: typeof robotBuild;
  /** Whether a teammate's claim lies on one of these, and whose: such a robot group gets no ghosts. */
  claimed?: (entities: PlanEntry[]) => Promise<{ owner?: string } | undefined>;
  /** As robot_build's: told of the ghosts before they are drawn. */
  drawing?: RobotBuildOptions['drawing'];
  /** Whether that machine of the plan works, as its hover panel says; undefined: could not be read. */
  working?: (e: PlanEntry) => Promise<boolean | undefined>;
};
export type GroupAt = { group: number; name: string; note?: string };
export type Part = { item: string; count: number; have: number };
export type LayoutResult = {
  ok: boolean; reason?: string; layouts?: string[];
  /** Group numbers, as "1-4, 7". drawn: ghosts for the robots, not all standing yet. */ standing?: string; open?: string; drawn?: string;
  /** Groups for the robots left alone for a teammate's claim. */ claimed?: { group: number; name: string; owner?: string }[];
  /** Priming groups that are not built because both refineries work. */ left_out?: string;
  /** Groups two looks could not read; nothing was done there. */ not_seen?: string;
  /** What drawn ghosts wait for, as robot_build says it. */ waits?: string[]; notes?: string[];
  /** Entities placed by this call, by name. */ placed?: Record<string, number>;
  at_group?: GroupAt; failed?: Problem[]; missing?: Record<string, number>;
  /** What the bag must hold for the open groups built by hand, for each item it is short of (bag_request item and count). */
  parts?: Part[];
  /** What the robot network lacks for the open groups the robots build. */
  network?: Part[];
  next?: GroupAt; interrupted?: string;
};

export function ranges(n: number[]): string {
  const out: string[] = [];
  for (let i = 0, j = 0; i < n.length; i = j + 1) {
    for (j = i; n[j + 1] === n[j]! + 1; j++);
    out.push(i === j ? `${n[i]}` : `${n[i]}-${n[j]}`);
  }
  return out.join(', ') || 'none';
}
const tally = (names: string[], into: Record<string, number> = {}) => { for (const n of names) into[n] = (into[n] ?? 0) + 1; return into; };
/** The two tiles a splitter covers. */
const tilesOf = (e: PlanEntry): Pos[] => (e.direction === 'east' || e.direction === 'west'
  ? [{ x: e.x, y: e.y - 0.5 }, { x: e.x, y: e.y + 0.5 }] : [{ x: e.x - 0.5, y: e.y }, { x: e.x + 0.5, y: e.y }]);

export async function buildLayout(h: LayoutHands, o: LayoutOptions): Promise<LayoutResult> {
  const layout = loadLayout(o.name);
  if (!layout) return { ok: false, reason: `there is no layout "${o.name}"`, layouts: layoutNames().map((n) => layoutLine(loadLayout(n)!)) };
  const { groups } = layout;
  const wanted = (o.from ?? '').trim().toLowerCase();
  let start = 0;
  if (wanted) {
    start = /^\d+$/.test(wanted) ? Number(wanted) - 1 : groups.findIndex((g) => g.name.toLowerCase() === wanted);
    if (!groups[start]) return { ok: false, reason: `no group "${o.from}": give 1 to ${groups.length} or a name (${groups.map((g) => g.name).join('; ')})` };
  }
  const build = o.build ?? buildPlan, now = o.now ?? Date.now, t0 = now();
  const beltsAt = o.beltsAt ?? ((at: Pos) => nearby(h.bridge, h.name, 1.2, { center: at, types: ['transport-belt'], limit: 10, resources: false }));
  const robots = o.robots ?? (async (site: Box) => {
    await h.looks.map(site, { refresh: true }); // the gesture the read goes with
    const v = await readRobots(h.bridge, h.name, 0);
    await h.closeMap();
    return v;
  });
  const draw = o.draw ?? robotBuild;
  const working = async (e: PlanEntry) => { try { return await (o.working ?? hovered)(e); } catch { return undefined; } };
  const hovered = (async (e: PlanEntry) => {
    const target = { name: e.name, position: { x: e.x, y: e.y } };
    const looks = h.looks as unknown as Pick<Looks, 'at' | 'atOnMap'>;
    let seen = await looks.at(target, { refresh: true });
    if (!seen.ok) seen = await looks.atOnMap(target);
    return seen.ok ? WORKS.includes(seen.value.status ?? '') : undefined;
  });
  const signal = o.signal ? { signal: o.signal } : {};
  const info = (k: number): GroupAt => ({ group: k + 1, name: groups[k]!.name, ...(groups[k]!.note ? { note: groups[k]!.note } : {}) });
  const standing = new Set<number>(), stands: Set<number>[] = [], placed: string[] = [];
  const unseen = new Set<number>(), leftOut = new Set<number>(), drawn = new Set<number>(), notes: string[] = [], waits: string[] = [];
  const all = groups.map((_, k) => k);
  const said = (set: Iterable<number>) => ranges([...set].sort((a, b) => a - b).map((k) => k + 1));
  let network: Part[] = [];
  const held = new Map<number, NonNullable<LayoutResult['claimed']>[number]>();
  const claimedNow = async (k: number) => {
    const c = await o.claimed?.(groups[k]!.entities);
    if (c) held.set(k, { group: k + 1, name: groups[k]!.name, ...(c.owner ? { owner: c.owner } : {}) });
    else held.delete(k);
    return !!c;
  };
  const result = (more: Partial<LayoutResult>): LayoutResult => {
    const open = all.filter((k) => !standing.has(k) && !leftOut.has(k)), ghosts = [...drawn].filter((k) => !standing.has(k));
    return { ok: true, standing: said(standing), open: said(open),
      ...(ghosts.length ? { drawn: said(ghosts) } : {}), ...(leftOut.size ? { left_out: said(leftOut) } : {}), ...(unseen.size ? { not_seen: said(unseen) } : {}),
      ...(waits.length ? { waits: waits.slice(0, LIST) } : {}), ...(network.length ? { network } : {}), ...(held.size ? { claimed: [...held.values()] } : {}), ...(notes.length ? { notes } : {}),
      ...(placed.length ? { placed: tally(placed) } : {}), ...(open.length ? { next: info(open.find((k) => k >= start) ?? open[0]!) } : {}), ...more };
  };
  /** The entries of a group that do not stand. */
  const missingOf = (k: number) => groups[k]!.entities.filter((_, i) => !stands[k]!.has(i));
  const short = (need: Record<string, number>, have: Map<string, number>): Part[] =>
    Object.entries(need).map(([item, count]) => ({ item, count, have: Math.max(0, have.get(item) ?? 0) })) /* a network counts below 0 for what robots have spoken for */.filter((p) => p.have < p.count);
  const counted = (list: { name: string; count: number }[]) => list.reduce((m, s) => m.set(s.name, (m.get(s.name) ?? 0) + s.count), new Map<string, number>());

  /** The robot networks as last looked at. */
  let view: RobotView | null = null;
  const isPower = (k: number) => groups[k]!.entities.some((e) => e.name === 'roboport');
  /** The robots build this group: every entry lies in the square of a powered roboport of a network with construction robots. */
  const reached = (k: number) => !isPower(k) && !!view && groups[k]!.entities.every((e) => networksAt(view!, e).some((n) => n.construction.all > 0));
  const lookRobots = async () => {
    const list = groups.flatMap((g) => g.entities);
    const site = { left_top: { x: Math.min(...list.map((e) => e.x)) - 2, y: Math.min(...list.map((e) => e.y)) - 2 },
      right_bottom: { x: Math.max(...list.map((e) => e.x)) + 2, y: Math.max(...list.map((e) => e.y)) + 2 } };
    try { view = await robots(site); } catch (e) {
      view = null;
      notes.push(`the robot network could not be read (${e instanceof Error ? e.message : String(e)}): built by hand`);
    }
  };
  const lackInNetwork = () => {
    const need: Record<string, number> = {}, stock = new Map<number, Map<string, number>>();
    for (const k of all.filter((k) => !standing.has(k) && !leftOut.has(k) && !unseen.has(k) && reached(k))) {
      for (const e of missingOf(k).filter((e) => !byHandOnly(e.name))) {
        for (const n of networksAt(view!, e)) stock.set(n.id, counted(n.items));
        tally([itemOf(e.name)], need);
      }
    }
    const have = new Map<string, number>();
    for (const m of stock.values()) for (const [item, n] of m) have.set(item, (have.get(item) ?? 0) + n);
    network = short(need, have);
  };

  try {
    const here = (await h.self() as { surface?: string }).surface;
    if (here && here !== layout.surface) return { ok: false, reason: `this layout is for ${layout.surface}, you are on ${here}` };
    // ----- what stands already: build_plan's own look, nothing touched -----
    for (const [k, g] of groups.entries()) {
      let why = '';
      for (let tried = 0; tried < 2; tried++) {
        try {
          const r = await build(h, { entities: g.entities, dryRun: true, ...signal });
          if (r.ok && r.interrupted) return { ok: false, reason: 'stopped while looking: call again', interrupted: r.interrupted };
          if (!r.ok && !r.reason.startsWith('not started')) { why = r.reason; continue; }
          stands[k] = new Set(r.already.map((a) => a.index));
          why = '';
          break;
        } catch (e) { why = e instanceof Error ? e.message : String(e); }
      }
      if (why) { unseen.add(k); stands[k] = new Set(); notes.push(`group ${k + 1} (${g.name}) was not seen: ${why}`); }
      else if (stands[k]!.size === g.entities.length) standing.add(k);
    }
    // The priming pipe is only there to start the loop: not built again once both refineries work.
    const priming = all.filter((k) => PRIMING.test(groups[k]!.name) && !standing.has(k));
    const refineries = groups.flatMap((g, k) => g.entities.map((e, i) => ({ e, k, i }))).filter((x) => x.e.name === 'oil-refinery');
    if (!wanted && priming.length && refineries.length && refineries.every((x) => stands[x.k]!.has(x.i))) {
      const states: (boolean | undefined)[] = [];
      for (const x of refineries) states.push(await working(x.e));
      if (states.every((w) => w === true)) for (const k of priming) leftOut.add(k);
      else if (states.includes(undefined)) notes.push('could not see whether the refineries work: the priming pipe counts as part of the plan');
    }

    const open = all.filter((k) => !standing.has(k) && !leftOut.has(k));
    if (open.length) await lookRobots();

    if (o.dryRun) {
      lackInNetwork();
      const need = tally(open.filter((k) => !unseen.has(k)).flatMap((k) => missingOf(k).filter((e) => !reached(k) || byHandOnly(e.name)).map((e) => e.name)));
      const bag = counted((await h.self()).inventory);
      await h.closeMap();
      if (open.some(isPower)) notes.push('the power group does not stand yet: once it does, its roboport may bring robots to the site; dry_run again then');
      return result({ parts: short(need, bag) });
    }

    const todo = open.filter((k) => k >= start && !unseen.has(k));
    const asked = o.groups && o.groups > 0 ? o.groups : 0;
    const late = (seconds: number) => (now() - t0) / 1000 + seconds > LAYOUT_SECONDS;
    const byRobots: number[] = [];
    let handled = 0, byHand = 0, failures: Problem[] = [], failedAt: number | undefined, reason = '';
    let looked = false;
    // ----- by hand: the power first, then everything the robots will not draw -----
    for (const k of [...todo.filter(isPower), ...todo.filter((k) => !isPower(k))]) {
      // the new roboport has brought its network by now: looked at again before the first other group
      if (!isPower(k) && !looked) { looked = true; if (placed.length && todo.some(isPower)) await lookRobots(); }
      const g = groups[k]!, robot = reached(k);
      if (asked && handled >= asked) break;
      if (!robot && !asked && byHand >= DEFAULT_GROUPS) continue;
      if (robot && await claimedNow(k)) continue;
      const hand = robot ? missingOf(k).filter((e) => byHandOnly(e.name)) : g.entities;
      if (handled && hand.length && late(planSeconds(hand))) { reason = 'time for one call is used up: call again'; break; }
      handled++;
      if (!robot) byHand++;
      const stop = (r: PlanResult): LayoutResult => result({
        ok: r.ok, reason: r.ok ? r.next?.replace(/call build_plan again with the same list.*$/, 'call build_layout again') : r.reason, at_group: info(k),
        ...(r.failed.length ? { failed: r.failed } : {}), ...(Object.keys(r.missing).length ? { missing: r.missing } : {}), ...(r.ok && r.interrupted ? { interrupted: r.interrupted } : {}),
      });
      let entries = hand;
      // A splitter that goes into a standing belt: the belt under it is taken up first and the splitter set at once.
      for (const [i, e] of g.entities.entries()) {
        if (!/splitter$/.test(e.name) || stands[k]!.has(i)) continue;
        const tiles = tilesOf(e);
        const under = (await beltsAt(e)).filter((b) => tiles.some((t) => Math.abs(t.x - b.position.x) < 0.1 && Math.abs(t.y - b.position.y) < 0.1));
        if (!under.length) continue;
        const refuse = (reason: string) => result({ ok: false, reason, at_group: info(k), failed: [{ index: i, name: e.name, position: { x: e.x, y: e.y }, reason }] });
        if (!(await h.self()).inventory.some((s) => s.name === e.name && s.count > 0)) return refuse(`no ${e.name} in the bag: the belt under it was not touched`);
        if (!(await h.freeSlots())) return refuse('your bag is full, no room for the belt under the splitter: it was not touched');
        const back: PlanEntry[] = [];
        let why = '', set = false, relaid = '';
        try {
          for (const b of under) {
            const m = await h.mine({ name: b.name, position: b.position });
            if (!m.ok) { why = `could not take up the belt under it: ${m.reason}`; break; }
            back.push({ name: b.name, x: b.position.x, y: b.position.y, direction: dirOf(b.direction)! });
          }
          if (!why) {
            const r = await build(h, { entities: [e], ...signal });
            placed.push(...r.placed.map((p) => p.name));
            set = !!(r.placed.length || r.already.length);
            if (!set) why = r.ok ? 'it was not placed (stopped)' : r.failed[0]?.reason ?? r.reason;
          }
        } finally {
          // Never leave the line cut: the belt goes back, also when the call is stopped or asked to end.
          if (!set && back.length) {
            const laid = await endingSoon(() => false, () => cleanup(() => build(h, { entities: back, signal: new AbortController().signal }), RELAY_MS));
            relaid = laid.placed.length === back.length ? '; the belt was laid again' : `; THE BELT IS CUT: lay ${back.map((b) => `${b.name} ${b.direction} at ${b.x}, ${b.y}`).join('; ')}`;
          }
        }
        if (!set) return refuse(`${why}${relaid}`);
        entries = entries.filter((x) => x !== e);
        stands[k]!.add(i);
      }
      if (entries.length) {
        const r = await build(h, { entities: entries, ...signal });
        placed.push(...r.placed.map((p) => p.name));
        // indexes as in the whole group
        const whole = { ...r, failed: r.failed.map((f) => ({ ...f, index: g.entities.indexOf(entries[f.index]!) })) } as PlanResult;
        const cut = r.ok ? r.interrupted : undefined;
        if (robot && !cut && !r.left && (!r.ok || r.failed.length)) { // the other groups are free of this trouble
          failures.push(...whole.failed); failedAt ??= k; reason ||= r.ok ? 'some entries were not built' : r.reason;
          continue;
        }
        if (!r.ok || r.failed.length || r.left || r.interrupted) return stop(whole);
        for (const e of entries) stands[k]!.add(g.entities.indexOf(e));
      }
      if (robot && stands[k]!.size < g.entities.length) byRobots.push(k);
      else standing.add(k);
    }

    // ----- ghosts for the robots, several groups in one robot_build call -----
    const spots = (k: number) => missingOf(k).filter((e) => !byHandOnly(e.name));
    const batches: number[][] = [];
    for (const k of byRobots) {
      const last = batches.at(-1), list = [...(last ?? []), k].flatMap(spots);
      const span = (v: number[]) => Math.max(...v) - Math.min(...v);
      if (last && list.length <= MAX_ENTRIES && span(list.map((e) => e.x)) <= BATCH_SPAN && span(list.map((e) => e.y)) <= BATCH_SPAN) last.push(k);
      else batches.push([k]);
    }
    lackInNetwork();
    let interrupted: LayoutResult['interrupted'];
    for (let b = 0; b < batches.length; b++) {
      const batch: number[] = [];
      for (const k of batches[b]!) if (!await claimedNow(k)) batch.push(k); // looked at right before the draw
      if (!batch.length) continue;
      const list = batch.flatMap(spots);
      if (late(15 + 1.5 * list.length)) { reason ||= 'time for one call is used up: call again'; break; }
      const r: RobotBuildResult = await draw(h as unknown as RobotBuildHands, {
        entities: list.map(({ name, x, y, direction, recipe }) => ({ name, x, y, ...(direction ? { direction } : {}), ...(recipe ? { recipe } : {}) })),
        watchSeconds: 0, ...(o.drawing ? { drawing: o.drawing } : {}),
      });
      if (r.interrupted) { interrupted = r.interrupted; reason = r.reason ?? 'stopped: call again'; }
      else if (!r.ok && !r.placed && batch.length > 1) { batches.splice(b + 1, 0, ...batch.map((k) => [k])); continue; } // one group of it is in trouble: each alone
      else if (!r.ok) {
        failedAt ??= batch[0];
        reason ||= r.reason ?? 'not drawn';
        notes.push(`group${batch.length > 1 ? 's' : ''} ${said(batch)}: ${r.problems?.[0] ?? r.reason}`);
      }
      waits.push(...(r.waits ?? []));
      const built = new Set((r.built ?? []).map((p) => `${p.name}@${p.x},${p.y}`));
      for (const k of batch) {
        if (spots(k).every((e) => built.has(`${e.name}@${e.x},${e.y}`)) && missingOf(k).length === spots(k).length) standing.add(k);
        else if (r.ok || r.placed) drawn.add(k);
      }
      if (interrupted) break;
    }
    const pending = [...drawn].some((k) => !standing.has(k));
    return result({
      ...(failedAt !== undefined || interrupted ? { ok: !!interrupted, at_group: failedAt === undefined ? undefined : info(failedAt) } : {}),
      ...(failures.length ? { failed: failures } : {}), ...(interrupted ? { interrupted } : {}),
      ...(reason || pending || held.size ? { reason: reason || (pending ? 'the robots are building the drawn groups: call again later to see what stands'
        : 'the claimed groups were not drawn: ask their owner on the board') } : {}),
    });
  } catch (e) {
    return result({ ok: false, reason: `error: ${e instanceof Error ? e.message : String(e)}` });
  }
}
