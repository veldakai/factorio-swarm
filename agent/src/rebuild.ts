// The rebuild_losses tool: builds the destroyed things of one place back in one build_plan, as the team knew them (losses.ts,
// details.ts), with no list typed by the model. It crafts what the bag lacks, marks what stands as done and names what stays open.
import { buildPlan, planSeconds, MAX_ENTRIES } from '../../rig/src/routines/build-plan.ts';
import type { Combat } from '../../rig/src/combat.ts';
import type { Board, LaserNote, LossBook } from './board.ts';
import { CHEST_TICKS, chestsWith, teamChests } from './chests.ts';
import { planHands } from './hands-guard.ts';
import { goClear, noClearing, sortGhosts, sortOut, TeamNests, type Marked } from './losses-nests.ts';
import { noteRefused } from './walk-nests.ts';
import { ghostsLeft, robotsLine } from './robots-wait.ts';
import { hold, isHeldBack, isListed, lostOfPlants, mustFace, noteRefusals, planOf, release, revive, unknownLine, type Entry, type Loss } from './losses.ts';
import { viewRect } from '../../rig/src/looks.ts';
import { readRobots } from '../../rig/src/robots.ts';
import { covered, dropGunGhosts, forLaser, lasersKnown, swapEntries, writeOffCovered } from './losses-lasers.ts';
import { LASER } from './carry.ts';
import type { Player } from '../../rig/src/player.ts';
import { notAsBefore, readStood, ROW_TILES, rowFacing, type StoodPlace } from '../../rig/src/as-it-stood.ts';
import { dirOf } from '../../rig/src/build.ts';
import { boilersOf, enginesOf, faultOf, readPlant, type Lost, type Plant } from '../../rig/src/plant.ts';
import type { Box } from '../../rig/src/senses.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';
import { fireNow, underAttack, type Fire } from './under-fire.ts';
export { ENEMY_TILES, HIT_MS, underAttack } from './under-fire.ts';

/** The longest the call waits for its own hand crafting. */
const CRAFT_WAIT_MS = 60_000;
/** Recipes that give two of the thing. */
const PAIRS = /^(transport-belt|underground-belt)$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** What the steam plant is made of: rebuilt, it is looked at whether water and steam come. */
const PLANT = new Set(['boiler', 'generator', 'offshore-pump']);
/** Water runs in at once, coal comes on the belt and the steam after it. */
export const PLANT_WAIT_MS = 25_000;
/** Tiles of the plant round the rebuilt parts that the map is opened over. */
const PLANT_MARGIN = 40;
/** Things that may have had a filter, a limit or a request, or stand mirrored: only their ghost knows it. */
const SETTINGS = /^(requester|buffer|storage)-chest$|^(chemical-plant|oil-refinery)$/;
const spotOf = (l: { name: string; x: number; y: number }) => `${l.name} at ${l.x}, ${l.y}`;
const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 120);

/**
 * The losses with what is seen of them now: the ghost that lies there knows all of it and goes before the note; what neither says is taken
 * from the row it stood in (rowFacing), but not for belts and pipes, whose way is worked out from the ends, nor for inserters: the next one
 * may go the other way.
 */
export function asGhosts(picked: Loss[], seen: StoodPlace[]): { picked: Loss[]; guessed: string[] } {
  const guessed: string[] = [];
  return { guessed, picked: picked.map((l, i) => {
    const s = seen[i], g = s?.ghost;
    if (g) return { ...l, direction: g.direction, ghost: true, ...(g.recipe ? { recipe: g.recipe } : {}), ...(g.underground ? { underground: g.underground } : {}) };
    if (l.direction !== undefined || !(s?.front || mustFace(l)) || /belt|splitter|^pipe|inserter/.test(l.name)) return l;
    const row = s && rowFacing(l, s.row, picked.filter((o) => o !== l && o.name === l.name), s.wide);
    if (!row) return s?.front ? { ...l, front: true } : l;
    guessed.push(`${spotOf(l)} faces ${dirOf(row.direction) ?? row.direction} like the one at ${row.like.x}, ${row.like.y}`);
    return { ...l, direction: row.direction, ...(s.front ? { front: true } : {}) };
  }) };
}

/** What is seen of these places: the screen when it shows them all (and the row of those whose way nobody knows), else the map, opened over them. */
async function sight(h: Hands, places: Loss[]): Promise<Box> {
  const need = (l: Loss) => (l.direction === undefined ? ROW_TILES : 2), p = planHands(h);
  const area: Box = { left_top: { x: Math.min(...places.map((l) => l.x - need(l))), y: Math.min(...places.map((l) => l.y - need(l))) }, right_bottom: { x: Math.max(...places.map((l) => l.x + need(l))), y: Math.max(...places.map((l) => l.y + need(l))) } };
  const v = await p.view();
  if (v.render_mode === 'game') {
    const r = viewRect(p as unknown as Player, v);
    if (r.left_top.x <= area.left_top.x && r.left_top.y <= area.left_top.y && r.right_bottom.x >= area.right_bottom.x && r.right_bottom.y >= area.right_bottom.y) return r;
  }
  const m = await h.looks.map(area, { refresh: true });
  if (!m.ok) throw new Error(m.reason);
  return m.value.rect;
}

/** What keeps the rebuilt boilers and engines from running, with the next step. Waits until steam comes, at most PLANT_WAIT_MS. */
async function plantRuns(h: Hands, built: Loss[], lost: () => Promise<Lost[]>, signal?: AbortSignal, ms = PLANT_WAIT_MS): Promise<{ not_running?: string[]; not_checked?: string }> {
  const parts = built.filter((l) => PLANT.has(l.kind));
  if (!parts.length) return {};
  try {
    const xs = parts.map((l) => l.x), ys = parts.map((l) => l.y), p = planHands(h);
    const area: Box = { left_top: { x: Math.min(...xs) - PLANT_MARGIN, y: Math.min(...ys) - PLANT_MARGIN }, right_bottom: { x: Math.max(...xs) + PLANT_MARGIN, y: Math.max(...ys) + PLANT_MARGIN } };
    const m = await h.looks.map(area, { refresh: true });
    if (!m.ok) return { not_checked: `whether the boilers and engines run: ${m.reason}` };
    const is = (o: { name: string; x: number; y: number }) => parts.some((l) => l.name === o.name && dist(l, o) < 0.5);
    const lacks = (q: Plant): string[] => {
      const engines = q.engines.filter(is), boilers = q.boilers.filter((b) => is(b) || engines.some((e) => boilersOf(e, q).includes(b)));
      const faults = boilers.flatMap((b) => { const f = faultOf(b, q); return f ? [`${f.why}: ${f.next}`] : []; });
      const cold = [...new Set([...engines, ...boilers.filter((b) => !faultOf(b, q)).flatMap((b) => enginesOf(b, q))])].filter((e) => !(e.steam > 0));
      return [...faults, ...cold.filter((e) => !boilersOf(e, q).some((b) => faultOf(b, q))).map((e) => (boilersOf(e, q).length ? `the ${spotOf(e)} has no steam yet, its boiler heats up` : `the ${spotOf(e)} has no boiler at either end`))];
    };
    const gone = await lost(), read = async (): Promise<Plant> => ({ ...await readPlant(p.bridge, p.name, m.value.rect), lost: gone });
    let left = lacks(await read());
    for (const end = Date.now() + ms; left.length && Date.now() < end && !signal?.aborted;) {
      await sleep(1000);
      left = lacks(await read());
    }
    return left.length ? { not_running: left.slice(0, 8) } : {};
  } catch (e) { return { not_checked: `whether the boilers and engines run: ${short(e)}` }; }
}

/** The drills of these entries with no character on their spot: only there does "no ore under it" speak of the ground. */
async function freeDrills(h: Hands, losses: Loss[]): Promise<Set<Loss>> {
  const free = new Set<Loss>();
  for (const l of losses) {
    if (l.kind !== 'mining-drill') continue;
    const radius = l.name === 'burner-mining-drill' ? 1 : l.name === 'big-mining-drill' ? 2.5 : 1.5;
    const there = await h.nearby(radius, { center: { x: l.x, y: l.y }, types: ['character'], resources: false, limit: 1 }).catch(() => undefined);
    if (there && !there.length) free.add(l);
  }
  return free;
}

const NONE = 'no open loss there';

/** Laser turrets to be had: the bag, the team's chests, the robot networks (the map's network window). */
async function lasersToBeHad(board: Board, agent: string, h: Hands): Promise<number> {
  const count = async (f: () => Promise<number>) => f().catch(() => 0);
  const bag = await count(async () => { const b = await h.looks.inventory({ refresh: true }); return b.ok ? b.value.filter((x) => x.name === LASER).reduce((s, x) => s + x.count, 0) : 0; });
  const chests = await count(async () => { const { tick } = await h.self(); return (await teamChests(board, agent, h.looks.memory, tick)).reduce((s, c) => s + (c.feeds || tick - c.tick > CHEST_TICKS ? 0 : c.items[LASER] ?? 0), 0); });
  const network = await count(async () => { const p = planHands(h); return (await readRobots(p.bridge, p.name)).networks.reduce((s, n) => s + n.items.filter((i) => i.name === LASER).reduce((a, i) => a + i.count, 0), 0); });
  return bag + chests + network;
}

/** The gun turrets of these losses that go up as lasers: their ghosts go first, and the plan is changed to match. */
async function lasersInPlace(board: Board, agent: string, h: Hands, guns: Loss[], lasers: LaserNote[], drop: typeof dropGunGhosts) {
  if (!guns.length) return undefined;
  const keys = new Set(guns.map((l) => `${l.x},${l.y}`));
  const have = await lasersToBeHad(board, agent, h);
  const poles = (await Promise.all(guns.slice(0, 12).map((l) => h.nearby(12, { center: { x: l.x, y: l.y }, types: ['electric-pole'], resources: false, limit: 20 }).catch(() => []))))
    .flat().map((e) => ({ name: e.name, x: e.position.x, y: e.position.y }));
  // dark: lasers are noted near and none of them has power
  const dark = (p: { x: number; y: number }) => { const near = lasers.filter((n) => !n.dead && dist(n, p) <= 20); return !!near.length && near.every((n) => !n.power); };
  let missing: string | undefined;
  return {
    missing: () => missing,
    swap: async (entries: Entry[]) => {
      const s = swapEntries(entries, keys, have, poles, dark);
      missing = s.missing;
      await drop(h, s.swapped);
      return s.entries;
    },
  };
}

/** The list can have dropped or closed what the game still shows as ghosts: then the place is not done. */
async function noneButGhosts(board: Board, agent: string, h: Hands, fire: Fire, at: { x: number; y: number }, radius: number, drop: typeof dropGunGhosts): Promise<string> {
  let seen = await h.nearby(radius, { center: at, types: ['entity-ghost'], resources: false, limit: 3000 }).catch(() => undefined);
  if (!seen) return `${NONE} on the list, but the ghosts there could not be looked at: NOT done, call again`;
  // a gun turret ghost that powered lasers cover is taken away, not built
  const spare = await board.losses(agent, (book) => seen!.filter((e) => e.ghost === 'gun-turret' && forLaser(book, { name: 'gun-turret', ...e.position } as Loss, h.looks.memory) && covered(book, e.position)));
  if (spare.length) { await drop(h, spare.map((e) => e.position)); seen = seen.filter((e) => !spare.includes(e)); }
  const all = seen.filter((e) => e.ghost), nests = new TeamNests(board.dir, board.surface).list();
  if (!all.length) return NONE;
  // what is left alone (losses-nests.ts) is no work to send anybody to
  const { go, off } = nests.length ? await board.losses(agent, (book) => sortGhosts(book, agent, all.map((e) => ({ name: e.ghost!, ...e.position })), nests, h.looks.memory)) : { go: undefined, off: [] };
  const ghosts = go ? all.filter((e) => go.some((g) => g.name === e.ghost && dist(g, e.position) < 0.1)) : all;
  if (!ghosts.length) return `${NONE}, and the ${off.length} ghosts there are left alone: ${off[0]!.leave.what}. Go on with other work`;
  // a place under fire is no work to send anybody to either
  const things = ghosts.map((e) => ({ name: e.ghost!, ...e.position })), hot = fire.hot(things);
  if (hot.length === things.length) return `${NONE} on the list, and ${fire.said(hot)}`;
  const open = ghosts.filter((_, k) => !hot.includes(things[k]!)), counts = new Map<string, number>();
  for (const g of open) counts.set(g.ghost!, (counts.get(g.ghost!) ?? 0) + 1);
  const near = open.reduce((a, b) => (dist(b.position, at) < dist(a.position, at) ? b : a)).position;
  const gunsToo = counts.has('gun-turret') && lasersKnown(h.looks.memory) ? ' Set no gun turret from a ghost unless an inserter feeds it: take those ghosts off (remove_ghosts, names "gun-turret") and put laser turrets with power there.' : '';
  return `NOT done: the loss list has nothing there, but ${open.length} ghosts still stand (${[...counts].map(([n, c]) => `${c} ${n}`).join(', ')}), so these things are still missing. ` +
    `Call build_ghosts with x ${near.x}, y ${near.y}, dry_run false, area "" until ghosts_left is 0. Do not report this job or order as done before that.${gunsToo}${hot.length ? ` For the others there: ${fire.said(hot)}.` : ''}`;
}

/** build: build_plan; tests pass their own. */
export function rebuildTool(board: Board, agent: string, build: typeof buildPlan = buildPlan, beatMs = 10_000, drop: typeof dropGunGhosts = dropGunGhosts): Tool {
  return {
    name: 'rebuild_losses',
    description:
      'Build back, in one go, what biters destroyed within radius tiles of x, y, as it stood: direction, recipe, underground ends. You list nothing: the team remembers it. ' +
      'A ghost that lies there gives filters and requests too. It crafts what your bag lacks, walks once, looks whether rebuilt boilers and engines get water and steam (not_running), marks what stands as done, and names what is missing and what it cannot know. Refused while the place is still under attack.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['x', 'y', 'radius'],
      properties: {
        x: { type: 'number', description: 'World x of the middle of the place.' }, y: { type: 'number', description: 'World y of it.' },
        radius: { type: 'number', description: 'Tiles around it.' },
      },
    },
    effect: { cells: (i) => { const x = Number(i.x), y = Number(i.y), r = Math.min(Number(i.radius), 32); return [{ x1: x - r, y1: y - r, x2: x + r, y2: y + r }]; } },
    deadlineSeconds: () => planSeconds(Array.from({ length: MAX_ENTRIES }, () => ({}))) + (CRAFT_WAIT_MS + PLANT_WAIT_MS) / 1000 + 45,
    async run(h, i, ctx): Promise<ToolResult> {
      const at = { x: Number(i.x), y: Number(i.y) }, radius = Number(i.radius);
      const combat = await h.looks.combat().catch(() => undefined);
      if (!combat) return { ok: false, reason: 'could not look for enemies: call again' };
      let left_alone: string | undefined, not_now: string | undefined;
      // read here: inside board.losses the board is locked
      const fire = await fireNow(h, { team: { board, agent }, combat });
      const nests = new TeamNests(board.dir, board.surface).list();
      const robots = await ghostsLeft(h, at, radius);
      /** How many of the losses asked for are left to the robots. */
      let byRobots = 0;
      /** Gun turrets that become lasers, and written-off places whose ghosts go. */
      let guns: Loss[] = [], off: Loss[] = [], lasers: LaserNote[] = [];
      const picked = await board.losses(agent, (book): Loss[] | string => {
        off = writeOffCovered(book, h.looks.memory).filter((l) => dist(l, at) <= radius);
        lasers = [...(book.lasers ?? [])];
        // asked for here: what was given up counts again
        const here = book.list.filter((l: Marked) => isListed(l) && (l.left || l.leave || !isHeldBack(l, book.now)) && dist(l, at) <= radius);
        // a teammate's reservation stands, unless a human's order sends this agent there and not the holder
        const held = here.filter((l) => l.by && l.by !== agent && !book.absent(l.by) && !(book.ordered?.(agent, l) && !book.ordered(l.by, l)));
        const asked = here.filter((l) => !held.includes(l));
        if (!asked.length) return held.length ? heldLine(held, book.now) : NONE;
        // what lies at a nest and the like is not built, said with the reason and the next step (losses-nests.ts)
        const { go, left } = sortOut(book, agent, asked, nests, combat.position, noClearing(h.looks.memory, combat.tick), lasersKnown(h.looks.memory));
        // the robots build these: not reserved, not walked to, listed until they stand
        // (not a gun turret that becomes a laser: the robots would set it up empty)
        const open = go.filter((l) => forLaser(book, l, h.looks.memory) || !robots.spots.some((s) => s.name === l.name && dist(s, l) < 0.5));
        byRobots = go.length - open.length;
        if (!open.length) return byRobots ? robotsLine(byRobots, robots.seconds) : left!;
        left_alone = left;
        // where one of the team was just killed nothing is built, whoever orders it and however often it is asked for
        const deadly = fire.deadly(open), mine = open.filter((l) => !deadly.includes(l));
        if (deadly.length) not_now = fire.said(deadly);
        if (!mine.length) return not_now!;
        const hot = underAttack(combat, mine, book.now);
        if (hot) return hot;
        for (const l of mine) { revive(l); hold(l, agent, book.now); l.running = true; }
        guns = mine.filter((l) => forLaser(book, l, h.looks.memory));
        return mine;
      });
      if (off.length && await drop(h, off)) await board.losses(agent, (book) => { for (const l of book.list) if (l.ghostOff && off.some((o) => dist(o, l) < 0.5)) delete l.ghostOff; });
      const written = off.length ? { written_off: `${off.length} gun turrets: powered laser turrets cover the place, nothing is built there` } : {};
      if (typeof picked === 'string') {
        if (off.length && picked === NONE) return { ok: true, rebuilt: 0, ...written };
        return { ok: false, reason: picked === NONE ? await noneButGhosts(board, agent, h, fire, at, radius, drop) : picked };
      }
      // a gun turret an inserter feeds stands as one (the inserter may be standing, not only remembered)
      const fed = await Promise.all(guns.map((l) => h.nearby(2.6, { center: { x: l.x, y: l.y }, types: ['inserter'], resources: false, limit: 1 }).then((r) => r.length > 0, () => false)));
      const laser = await lasersInPlace(board, agent, h, guns.filter((_, k) => !fed[k]), lasers, drop);
      // a second call that builds although no way keeps clear walks as it can
      const go = async () => (!nests.length || (picked as Marked[]).some((l) => l.leave?.why === 'way') ? undefined
        : goClear(h, combat.position, picked.reduce((a, b) => (dist(b, combat.position) < dist(a, combat.position) ? b : a)), nests, ctx?.signal));
      for (const l of picked as Marked[]) if (l.leave) noteRefused(h.looks.memory, l); // the walk there is allowed too (walk-nests.ts)
      const ready = async () => { const c = nests.length ? await h.looks.combat().catch(() => undefined) : undefined; return c && underAttack(c, picked, Infinity); };
      const built = await buildBack(board, agent, picked, h, { ...(ctx ? { signal: ctx.signal } : {}), build, beatMs, go, ready, ...(laser ? { swap: laser.swap } : {}) });
      return { ...built, ...written, ...(laser?.missing() ? { lasers_missing: laser.missing() } : {}), ...(left_alone ? { left_alone } : {}), ...(not_now ? { not_now } : {}),
        ...(byRobots ? { left_to_robots: robotsLine(byRobots, robots.seconds) } : {}), ...(robots.note ? { robots: robots.note } : {}) };
    },
  };
}

export type BuildBack = { signal?: AbortSignal; build?: typeof buildPlan; beatMs?: number;
  /** Called once the missing parts are in the crafting queue: the walk there. A reason ends the call. lacking: what could not be crafted; what is fetched on the way is taken off it. */
  go?: (lacking: Record<string, number>, entries: number) => Promise<string | undefined>;
  /** Asked right before building: a reason ends the call. */
  ready?: () => Promise<string | undefined>;
  /** Changes what is built in place of what was lost; entries added at the end stand for no loss. */
  swap?: (entries: Entry[]) => Promise<Entry[]> };

/** Builds these losses back and marks them. They are reserved by this agent, with `running` set. */
export async function buildBack(board: Board, agent: string, asked: Loss[], h: Hands, o: BuildBack = {}): Promise<ToolResult> {
      const { signal, build = buildPlan, beatMs = 10_000 } = o;
      let picked = asked;
      // the reservation lives as long as this call: renewed while it runs, ended when it returns, throws or is called off
      const own = (book: LossBook) => book.list.filter((l) => l.by === agent && picked.some((p) => p.name === l.name && dist(p, l) < 0.5));
      const beat = setInterval(() => void board.losses(agent, (book) => { for (const l of own(book)) l.byAt = book.now; }).catch(() => {}), beatMs);
      const end = () => { clearInterval(beat); return board.losses(agent, (book) => own(book).forEach(release)); };
      const off = () => void end().catch(() => {});
      signal?.addEventListener('abort', off, { once: true });
      if (signal?.aborted) off();
      try {
        return await rebuild();
      } finally {
        signal?.removeEventListener('abort', off);
        await end().catch(() => {}); // a busy board: it lapses by itself
      }
  async function rebuild(): Promise<ToolResult> {
      // a ghost that lies there knows how the thing stood, better than the note
      const stood = async () => { const p = planHands(h); return readStood(p.bridge, p.name, await sight(h, picked), picked.map((l) => ({ name: l.name, x: l.x, y: l.y, ...(l.recipe ? { recipe: l.recipe } : {}), row: l.direction === undefined }))); };
      let ghosts: StoodPlace[] = [], unread = '';
      try { ghosts = await stood(); } catch (e) { unread = short(e); }
      const facts = asGhosts(picked, ghosts), guessed = facts.guessed;
      picked = facts.picked;
      const plan = planOf(picked), entries = (o.swap ? await o.swap(plan.entries) : plan.entries).slice(0, MAX_ENTRIES);
      const unknown = plan.unknown.map(unknownLine);
      if (!entries.length) return { ok: false, reason: 'which way these faced is not known', unknown };

      // the usual way to get parts: craft what the bag lacks, then wait for it
      const need = new Map<string, number>();
      for (const e of entries) need.set(e.name, (need.get(e.name) ?? 0) + 1);
      const bag = await h.looks.inventory({ refresh: true });
      const whyNot: Record<string, string> = {}, lacking: Record<string, number> = {};
      let crafting = false;
      for (const [name, n] of need) {
        const short = n - (bag.ok ? bag.value.filter((x) => x.name === name).reduce((s, x) => s + x.count, 0) : 0);
        if (short <= 0) continue;
        const c = await h.craft(name, PAIRS.test(name) ? Math.ceil(short / 2) : short);
        if (c.ok) crafting = true; else { lacking[name] = short; whyNot[name] = (c as { why?: string }).why ?? c.reason; }
      }
      const halt = await o.go?.(lacking, entries.length);
      const not_crafted = Object.entries(lacking).map(([name, n]) => `${n} ${name}: ${whyNot[name]}`);
      const fetch = not_crafted.length ? await chestsFor(board, agent, h, lacking) : '';
      if (halt) return { ok: false, reason: halt, still_open: picked.length, ...(not_crafted.length ? { not_crafted } : {}), ...(fetch ? { nearest_chests: fetch } : {}) };
      for (const end = Date.now() + CRAFT_WAIT_MS; crafting && Date.now() < end && !signal?.aborted && (await h.self()).crafting.length;) await sleep(1000);
      const wait = await o.ready?.();
      if (wait) return { ok: false, reason: wait, still_open: picked.length };

      // somebody may step off the spot while the others are built: looked at before and after
      const before = await freeDrills(h, plan.of);
      const r = await build(planHands(h), { entities: entries, partial: true, noTurn: true, ...(signal ? { signal } : {}) });
      const stands = new Set([...r.placed, ...r.already, ...r.rotated].map((s) => s.index));
      const done = plan.of.filter((_, k) => stands.has(k));
      const refused = r.failed.flatMap((f) => (plan.of[f.index] ? [{ loss: plan.of[f.index]!, reason: f.reason }] : []));
      const after = await freeDrills(h, refused.filter((f) => f.reason.startsWith('no ore under it')).map((f) => f.loss));
      const closed = await board.losses(agent, (book) => {
        for (const l of book.list) if (done.some((d) => d.name === l.name && dist(d, l) < 0.5)) { l.done = true; release(l); }
        return noteRefusals(book, agent, refused.map((f) => ({ ...f, free: before.has(f.loss) && after.has(f.loss) })));
      });
      h.looks.changed('inventory'); h.looks.changed('around'); h.looks.changed('at');
      // what the ghost knew and what stands there now; whether the plant runs again
      const checked: { not_as_before?: string[]; not_checked?: string; not_running?: string[] } = done.length ? await plantRuns(h, done, () => board.losses(agent, (b) => lostOfPlants(b.list)), signal) : {};
      if (unread) checked.not_checked = `which ghosts lie there (built as the team noted it): ${unread}`;
      else if (done.length) {
        try {
          const now = await stood(), not = picked.flatMap((l, i) => {
            const g = ghosts[i]?.ghost, s = now[i]?.stands;
            return g && s && done.includes(l) ? [notAsBefore(g, s)].filter((n) => n.length).map((n) => `${spotOf(l)}: ${n.join(', ')}`) : [];
          });
          if (not.length) checked.not_as_before = not.slice(0, 8);
        } catch (e) { checked.not_checked = `recipes and filters: ${short(e)}`; }
      }
      const blind = unread ? [] : done.filter((l) => !l.ghost && SETTINGS.test(l.name)).map(spotOf);
      const sick = checked.not_running && done.find((l) => PLANT.has(l.kind));
      const no_recipe = done.filter((l) => l.kind === 'assembling-machine' && !l.recipe).map((l) => `${l.name} at ${l.x}, ${l.y}`);
      const failed = r.failed.slice(0, 8).map((f) => `${f.name} at ${f.position.x}, ${f.position.y}: ${f.reason}`);
      const left = picked.length - done.length - closed.length;
      const out = {
        rebuilt: done.length, still_open: left, ...(closed.length ? { closed: closed.slice(0, 8) } : {}), ...(Object.keys(r.missing).length ? { missing: r.missing } : {}), ...(not_crafted.length ? { not_crafted } : {}), ...(fetch ? { nearest_chests: fetch } : {}),
        ...(guessed.length ? { guessed: guessed.slice(0, 8) } : {}), ...checked, ...(blind.length ? { settings_not_known: `no ghost lay there, so a request, filter or mirroring is lost: ${blind.slice(0, 6).join('; ')}` } : {}),
        ...(sick ? { next: `call fix_power with name ${sick.name}, x ${sick.x}, y ${sick.y}` } : {}),
        ...(unknown.length ? { unknown: unknown.slice(0, 8) } : {}), ...(no_recipe.length ? { recipe_not_known: no_recipe } : {}), ...(failed.length ? { failed } : {}),
      };
      return done.length || (closed.length && !left) ? { ok: true, ...out } : { ok: false, reason: r.ok ? 'nothing was built' : r.reason, ...out };
  }
}

/** The nearest chests the team knows that hold what could not be crafted; "" when none is known. */
async function chestsFor(board: Board, agent: string, h: Hands, lacking: Record<string, number>): Promise<string> {
  try {
    const { tick, position } = await h.self(), chests = await teamChests(board, agent, h.looks.memory, tick);
    return Object.entries(lacking).map(([name, n]) => chestsWith(chests, name, position, tick, n).split('; ')[0]!).filter(Boolean).join('; ');
  } catch { return ''; }
}

/** Who holds what was asked for, for how long, and what to do. */
function heldLine(held: Loss[], now: number): string {
  const who = [...new Set(held.map((l) => l.by!))].map((n) => {
    const of = held.filter((l) => l.by === n);
    return `${n} has reserved ${of.length} for ${Math.round((now - Math.min(...of.map((l) => l.since ?? now))) / 1000)} s`;
  }).join(', ');
  return `every open loss there is reserved: ${who}. It ends when the holder leaves the place or does not work there for 60 s: do something else and call again in a minute, or ask the holder. A human's order for this place takes it over.`;
}
