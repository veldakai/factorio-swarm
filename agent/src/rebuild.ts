// The rebuild_losses tool: builds the destroyed things of one place back in one build_plan, as the team knew them (losses.ts,
// details.ts), with no list typed by the model. It crafts what the bag lacks, marks what stands as done and names what stays open.
import { buildPlan, planSeconds, MAX_ENTRIES } from '../../rig/src/routines/build-plan.ts';
import type { Combat } from '../../rig/src/combat.ts';
import type { Board, LossBook } from './board.ts';
import { chestsWith, teamChests } from './chests.ts';
import { planHands } from './hands-guard.ts';
import { goClear, noClearing, sortGhosts, sortOut, TeamNests, type Marked } from './losses-nests.ts';
import { noteRefused } from './walk-nests.ts';
import { ghostsLeft, robotsLine } from './robots-wait.ts';
import { hold, isHeldBack, isListed, noteRefusals, planOf, release, revive, unknownLine, type Loss } from './losses.ts';
import type { Hands, Tool, ToolResult } from './tools.ts';

/** The longest the call waits for its own hand crafting. */
const CRAFT_WAIT_MS = 60_000;
/** Recipes that give two of the thing. */
const PAIRS = /^(transport-belt|underground-belt)$/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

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

/** An enemy this near a lost thing, or a hit there this recent, and the place is still under attack. */
export const ENEMY_TILES = 30;
export const HIT_MS = 8_000;

/** Why nothing is built there yet: what is seen and where, and the longest to wait. undefined: build. */
export function underAttack(c: Combat, losses: Loss[], now: number): string | undefined {
  const there = (p: { x: number; y: number }) => losses.some((l) => dist(l, p) <= ENEMY_TILES);
  const at = (p: { x: number; y: number }) => `${Math.round(p.x)}, ${Math.round(p.y)}`;
  const foes = c.enemies.filter((e) => there(e.nearest));
  if (foes.length) return `the place is still under attack: ${foes.map((e) => `${e.count} ${e.name} at ${at(e.nearest)}`).join(', ')}. Fight them (fight tool), or call again in at most 30 s`;
  const hits = [
    ...c.alerts.filter((a) => a.type !== 'turret_fire' && there(a)).map((a) => ({ name: a.name, x: a.x, y: a.y, ago: (c.tick - a.tick) * 1000 / 60 })),
    ...losses.map((l) => ({ name: l.name, x: l.x, y: l.y, ago: now - l.at })),
  ].filter((h) => h.ago < HIT_MS).sort((a, b) => a.ago - b.ago);
  const h = hits[0];
  return h && `the place is still under attack: ${h.name} at ${at(h)} was hit ${Math.round(h.ago / 1000)} s ago. Wait at most ${Math.ceil((HIT_MS - h.ago) / 1000)} s, then call again`;
}

const NONE = 'no open loss there';

/** The list can have dropped or closed what the game still shows as ghosts: then the place is not done. */
async function noneButGhosts(board: Board, agent: string, h: Hands, at: { x: number; y: number }, radius: number): Promise<string> {
  const seen = await h.nearby(radius, { center: at, types: ['entity-ghost'], resources: false, limit: 3000 }).catch(() => undefined);
  if (!seen) return `${NONE} on the list, but the ghosts there could not be looked at: NOT done, call again`;
  const all = seen.filter((e) => e.ghost), nests = new TeamNests(board.dir, board.surface).list();
  if (!all.length) return NONE;
  // what is left alone (losses-nests.ts) is no work to send anybody to
  const { go, off } = nests.length ? await board.losses(agent, (book) => sortGhosts(book, agent, all.map((e) => ({ name: e.ghost!, ...e.position })), nests, h.looks.memory)) : { go: undefined, off: [] };
  const ghosts = go ? all.filter((e) => go.some((g) => g.name === e.ghost && dist(g, e.position) < 0.1)) : all;
  if (!ghosts.length) return `${NONE}, and the ${off.length} ghosts there are left alone: ${off[0]!.leave.what}. Go on with other work`;
  const counts = new Map<string, number>();
  for (const g of ghosts) counts.set(g.ghost!, (counts.get(g.ghost!) ?? 0) + 1);
  const near = ghosts.reduce((a, b) => (dist(b.position, at) < dist(a.position, at) ? b : a)).position;
  return `NOT done: the loss list has nothing there, but ${ghosts.length} ghosts still stand (${[...counts].map(([n, c]) => `${c} ${n}`).join(', ')}), so these things are still missing. ` +
    `Call build_ghosts with x ${near.x}, y ${near.y}, dry_run false, area "" until ghosts_left is 0. Do not report this job or order as done before that.`;
}

/** build: build_plan; tests pass their own. */
export function rebuildTool(board: Board, agent: string, build: typeof buildPlan = buildPlan, beatMs = 10_000): Tool {
  return {
    name: 'rebuild_losses',
    description:
      'Build back, in one go, what biters destroyed within radius tiles of x, y, as it stood: direction, recipe, underground ends. You list nothing: the team remembers it. ' +
      'It crafts what your bag lacks, walks once, marks what stands as done, and names what is missing and what it cannot know. Refused while the place is still under attack.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['x', 'y', 'radius'],
      properties: {
        x: { type: 'number', description: 'World x of the middle of the place.' }, y: { type: 'number', description: 'World y of it.' },
        radius: { type: 'number', description: 'Tiles around it.' },
      },
    },
    effect: { cells: (i) => { const x = Number(i.x), y = Number(i.y), r = Math.min(Number(i.radius), 32); return [{ x1: x - r, y1: y - r, x2: x + r, y2: y + r }]; } },
    deadlineSeconds: () => planSeconds(Array.from({ length: MAX_ENTRIES }, () => ({}))) + CRAFT_WAIT_MS / 1000 + 30,
    async run(h, i, ctx): Promise<ToolResult> {
      const at = { x: Number(i.x), y: Number(i.y) }, radius = Number(i.radius);
      const combat = await h.looks.combat().catch(() => undefined);
      if (!combat) return { ok: false, reason: 'could not look for enemies: call again' };
      let left_alone: string | undefined;
      const nests = new TeamNests(board.dir, board.surface).list();
      const robots = await ghostsLeft(h, at, radius);
      /** How many of the losses asked for are left to the robots. */
      let byRobots = 0;
      const picked = await board.losses(agent, (book): Loss[] | string => {
        // asked for here: what was given up counts again
        const here = book.list.filter((l: Marked) => isListed(l) && (l.left || l.leave || !isHeldBack(l, book.now)) && dist(l, at) <= radius);
        // a teammate's reservation stands, unless a human's order sends this agent there and not the holder
        const held = here.filter((l) => l.by && l.by !== agent && !book.absent(l.by) && !(book.ordered?.(agent, l) && !book.ordered(l.by, l)));
        const asked = here.filter((l) => !held.includes(l));
        if (!asked.length) return held.length ? heldLine(held, book.now) : NONE;
        // what lies at a nest and the like is not built, said with the reason and the next step (losses-nests.ts)
        const { go, left } = sortOut(book, agent, asked, nests, combat.position, noClearing(h.looks.memory, combat.tick));
        // the robots build these: not reserved, not walked to, listed until they stand
        const mine = go.filter((l) => !robots.spots.some((s) => s.name === l.name && dist(s, l) < 0.5));
        byRobots = go.length - mine.length;
        if (!mine.length) return byRobots ? robotsLine(byRobots, robots.seconds) : left!;
        left_alone = left;
        const hot = underAttack(combat, mine, book.now);
        if (hot) return hot;
        for (const l of mine) { revive(l); hold(l, agent, book.now); l.running = true; }
        return mine;
      });
      if (typeof picked === 'string') return { ok: false, reason: picked === NONE ? await noneButGhosts(board, agent, h, at, radius) : picked };
      // a second call that builds although no way keeps clear walks as it can
      const go = async () => (!nests.length || (picked as Marked[]).some((l) => l.leave?.why === 'way') ? undefined
        : goClear(h, combat.position, picked.reduce((a, b) => (dist(b, combat.position) < dist(a, combat.position) ? b : a)), nests, ctx?.signal));
      for (const l of picked as Marked[]) if (l.leave) noteRefused(h.looks.memory, l); // the walk there is allowed too (walk-nests.ts)
      const ready = async () => { const c = nests.length ? await h.looks.combat().catch(() => undefined) : undefined; return c && underAttack(c, picked, Infinity); };
      return { ...(await buildBack(board, agent, picked, h, { ...(ctx ? { signal: ctx.signal } : {}), build, beatMs, go, ready })), ...(left_alone ? { left_alone } : {}),
        ...(byRobots ? { left_to_robots: robotsLine(byRobots, robots.seconds) } : {}), ...(robots.note ? { robots: robots.note } : {}) };
    },
  };
}

export type BuildBack = { signal?: AbortSignal; build?: typeof buildPlan; beatMs?: number;
  /** Called once the missing parts are in the crafting queue: the walk there. A reason ends the call. lacking: what could not be crafted; what is fetched on the way is taken off it. */
  go?: (lacking: Record<string, number>, entries: number) => Promise<string | undefined>;
  /** Asked right before building: a reason ends the call. */
  ready?: () => Promise<string | undefined> };

/** Builds these losses back and marks them. They are reserved by this agent, with `running` set. */
export async function buildBack(board: Board, agent: string, picked: Loss[], h: Hands, o: BuildBack = {}): Promise<ToolResult> {
      const { signal, build = buildPlan, beatMs = 10_000 } = o;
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
      const plan = planOf(picked), entries = plan.entries.slice(0, MAX_ENTRIES);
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
      const no_recipe = done.filter((l) => l.kind === 'assembling-machine' && !l.recipe).map((l) => `${l.name} at ${l.x}, ${l.y}`);
      const failed = r.failed.slice(0, 8).map((f) => `${f.name} at ${f.position.x}, ${f.position.y}: ${f.reason}`);
      const left = picked.length - done.length - closed.length;
      const out = {
        rebuilt: done.length, still_open: left, ...(closed.length ? { closed: closed.slice(0, 8) } : {}), ...(Object.keys(r.missing).length ? { missing: r.missing } : {}), ...(not_crafted.length ? { not_crafted } : {}), ...(fetch ? { nearest_chests: fetch } : {}),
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
