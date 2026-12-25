// A broken line stops everything behind it: belts, undergrounds, splitters, pipes, pumps, poles, drills, pumpjacks and inserters that
// biters took are mended at once. As soon as the attack there is over (or its turrets hold) the nearest agent that is not fighting and
// not under an urgent order is called; its running tool ends, coded steps craft the parts, walk there and build, with no model call, and
// one line tells the model what was done. Its order goes on. What still stands broken after STANDS_MS is said once in the game chat.
// Nobody is called out of a rocket launch or a platform job (UNCUT), and nobody builds where biters are: the call is given back.
import { stoppable, type StopHands } from '../../rig/src/cancel.ts';
import { richLine } from '../../rig/src/chat-text.ts';
import { shortfall } from '../../rig/src/craft-why.ts';
import { loadGameData } from '../../rig/src/gamedata.ts';
import { HOME } from '../../rig/src/place.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Board, LossBook } from './board.ts';
import { CHEST_TICKS, teamChests, type Chest } from './chests.ts';
import { cutLine } from './cut-line.ts';
import { goClear, TeamNests } from './losses-nests.ts';
import { byRobots, dist, groups, hold, HOT_TILES, isHeldBack, isListed, lineRank, lossLines, ofLine, planOf, release, type Crew, type Loss, type Worker } from './losses.ts';
import { buildBack, underAttack, type BuildBack } from './rebuild.ts';
import { ToolRegistry, type Hands, type Tool } from './tools.ts';
import { ROBOT_WAIT_MS, robotsHave } from './robots-wait.ts';
import { TURRETS_HOLD, TURRET_TILES } from './under-fire.ts';

/** The attack counts as over this long after the last loss, hit or biter seen near the place. */
export const CALL_QUIET_MS = 15_000;
/** With this many loaded turrets standing this near, hits and biters do not count: the turrets hold. */
export { TURRETS_HOLD, TURRET_TILES };
/** The nearest agent is called first; when it takes no notice, after each such time the next nearest may go too. */
export const NEXT_AGENT_MS = 15_000;
/** Pauses after a call that mended nothing: the first, the second and so on. After the last one the place is left to the rebuild job. */
export const CALL_RESTS_MS = [15, 30, 60, 120, 300].map((s) => s * 1000);
/** One agent is called out of its work this often in CALLS_MS; a line that stops machines now (lineRank under 0) is not counted out. */
export const CALLS_MAX = 3;
export const CALLS_MS = 10 * 60_000;
/** What an agent found out about a place counts this long; it looks again with every read of the losses. */
export const FIT_MS = 60_000;
/** A place nobody can mend is named to a model this often at most. */
export const LEFT_SAY_MS = 10 * 60_000;
/** Still broken after this long: a line in the game chat, once. */
export const STANDS_MS = 3 * 60_000;
/** Places one chat line names. */
const SAID_PLACES = 3;
/** A coded call: inside the loop's own limit for what runs before a model step (90 s). */
export const MEND_MS = 75_000;
const NEAR_TILES = 6;
/** Tools a call never cuts, and during which nobody is called: a half-done launch or platform costs more than a belt that waits. */
export const UNCUT = new Set(['launch_rocket', 'platform_build', 'orbital_drop', 'pad_request', 'ship_request', 'silo_auto', 'chest_request', 'mall_cell', 'platform_go', 'drive_to', 'kill_demolisher', 'laser_strike']);
/** After a dry run of launch_rocket that went well the real call is awaited this long. */
export const LAUNCH_NEXT_MS = 3 * 60_000;
/** Parts that cannot be crafted are fetched from a chest this near, or one that makes the way there at most ON_WAY_TILES longer. */
export const FETCH_TILES = 60;
export const ON_WAY_TILES = 15;
/** Chests tried for one kind of part: what a chest holds is known from an earlier look. */
const CHEST_TRIES = 2;

type Book = LossBook & Crew;
const open = (book: Book, l: Loss): boolean => isListed(l) && ofLine(l) && !isHeldBack(l, book.now);
const away = (g: Loss[], p: Pos): number => Math.min(...g.map((l) => dist(l, p)));

/** Since when somebody may go there; Infinity while the attack goes on. */
export function readyAt(book: Book, g: Loss[]): number {
  const near = (p: Pos, tiles: number) => away(g, p) <= tiles;
  const fell = Math.max(...g.map((l) => l.at), ...book.list.filter((l) => !l.done && near(l, TURRET_TILES)).map((l) => l.at));
  const holds = book.turrets.filter((t) => !t.dead && t.ammo > 0 && near(t, TURRET_TILES) && !book.list.some((l) => !l.done && dist(l, t) < 0.5)).length >= TURRETS_HOLD;
  const hit = holds ? 0 : Math.max(0, ...book.hot.filter((h) => near(h, HOT_TILES)).map((h) => h.at));
  const at = Math.max(fell, hit) + CALL_QUIET_MS;
  return at <= book.now ? at : Infinity;
}

/** Who may be called: not fighting, not at a tool of UNCUT, no urgent order, at no other broken line, and not building now. */
const fit = (book: Book, w: Worker): boolean => !w.fighting && !w.busy && !w.urgent && !book.absent(w.name) && !book.list.some((l) => !l.done && l.by === w.name && (l.call || l.running));

/** It found lately that it cannot mend this group now, or it was called often enough. */
const unfit = (book: Book, g: Loss[], name: string): boolean => g.some((l) => { const f = l.fits?.[name]; return !!f && book.now - f.at < FIT_MS && (f.no !== undefined || !!f.rested); });

/** The broken line this agent mends now, reserved for it; undefined when it is somebody else's or nothing is due. */
export function callFor(book: Book, agent: string): Loss[] | undefined {
  const mine = book.list.filter((l) => l.by === agent && l.call && !l.done);
  if (mine.length) {
    const me = book.who?.find((w) => w.name === agent);
    if (mine.some((l) => l.running) || (me && !me.fighting && !me.busy && !me.urgent && !unfit(book, mine, agent))) return mine;
    mine.forEach(release); // held up: the next one goes
    return undefined;
  }
  if (book.list.some((l) => !l.done && l.by === agent && l.running)) return undefined;
  const due = groups(book.list.filter((l) => open(book, l)))
    .filter((g) => g.every((l) => !byRobots(l, book.now) && (l.callRest ?? 0) <= book.now && (l.calls ?? 0) <= CALL_RESTS_MS.length && (!l.by || l.by === agent || book.absent(l.by))))
    .sort((a, b) => Math.min(...a.map(lineRank)) - Math.min(...b.map(lineRank)) || b.length - a.length);
  const taken = new Set<string>(); // the nearest goes to the first place, the next place is for somebody else
  for (const g of due) {
    const from = readyAt(book, g);
    if (from === Infinity) continue;
    // an urgent order sends somebody to this very place: nobody else, unless it still stands broken after STANDS_MS
    if (book.now - from < STANDS_MS && book.who?.some((w) => w.urgent && g.some((l) => book.ordered?.(w.name, l)))) continue;
    const failed = (w: Worker) => Number(g.some((l) => l.callFailed?.includes(w.name)));
    const elsewhere = (w: Worker) => Number(w.attacks.some((a) => away(g, a) > HOT_TILES)); // called to an attack at another place
    const order = (book.who ?? []).filter((w) => fit(book, w) && !taken.has(w.name) && !unfit(book, g, w.name))
      .sort((a, b) => failed(a) - failed(b) || elsewhere(a) - elsewhere(b) || away(g, a) - away(g, b) || a.name.localeCompare(b.name));
    const turn = order.findIndex((w) => w.name === agent), since = book.now - Math.max(from, ...g.map((l) => Math.max(l.callRest ?? 0, l.robots?.fell === l.at ? l.robots.until : 0)));
    if (turn >= 0 && since >= turn * NEXT_AGENT_MS) {
      for (const l of book.list) if (l.by === agent) release(l); // a rebuild job of its own waits: anybody may take it
      for (const l of g) { hold(l, agent, book.now); l.call = true; }
      return g;
    }
    if (order[0]) taken.add(order[0].name);
  }
  return undefined;
}

/**
 * Places no agent here can mend now, by what each found out (lineMender's survey): left to the rebuild job, and named once in
 * LEFT_SAY_MS. Marks what it names.
 */
export function leftToRebuild(book: Book): string[] {
  const here = (book.who ?? []).filter((w) => !book.absent(w.name)), lines: string[] = [];
  if (!here.length) return lines;
  for (const g of groups(book.list.filter((l) => open(book, l)))) {
    if (g.some((l) => l.running || byRobots(l, book.now) || (l.leftSaid !== undefined && book.now - l.leftSaid < LEFT_SAY_MS)) || readyAt(book, g) === Infinity) continue;
    const found = here.map((w) => g.map((l) => l.fits?.[w.name]).find((f) => f?.no !== undefined && book.now - f.at < FIT_MS));
    if (found.some((f) => !f)) continue;
    for (const l of g) l.leftSaid = book.now;
    const x = Math.round(g.reduce((s, l) => s + l.x, 0) / g.length), y = Math.round(g.reduce((s, l) => s + l.y, 0) / g.length);
    const why = (found.find((f) => f!.missing) ?? found[0])!.no!;
    lines.push(`A broken line at ${x}, ${y} (${lossLines(g).join('; ')}) is left to the rebuild job: no agent can mend it now (${why}). Nobody is called for it.`);
  }
  return lines;
}

/** What still stands broken STANDS_MS after it fell and was not said yet; nothing that is being built now. */
export const overdue = (book: Book): Loss[][] => groups(book.list.filter((l) => isListed(l) && ofLine(l)))
  .filter((g) => !g.some((l) => l.said || l.running) && book.now - Math.min(...g.map((l) => l.at)) >= STANDS_MS);

const PLAIN: Record<string, string> = { 'pipe-to-ground': 'underground pipe' };
/** The chat line, in plain words with the places. */
export function overdueLine(late: Loss[][], surface: string = HOME): string {
  const places = late.map((g) => ({ surface, x: Math.round(g.reduce((s, l) => s + l.x, 0) / g.length), y: Math.round(g.reduce((s, l) => s + l.y, 0) / g.length) }));
  const what = (g: Loss[]) => {
    const n = new Map<string, number>();
    for (const l of g) n.set(l.name, (n.get(l.name) ?? 0) + 1);
    return [...n].map(([name, c]) => `${c} ${PLAIN[name] ?? name.replace(/-/g, ' ')}${c > 1 ? 's' : ''}`).join(', ');
  };
  return richLine(`Broken by biters and still not mended after ${STANDS_MS / 60_000} minutes: ${late.map((g, i) => `${what(g)} at {${i + 1}}`).join('; ')}.`, { places });
}

export type LineMenderOptions = {
  board: Board; agent: string; hands: Hands;
  /** Reads the losses again: the places are on the screen now. */
  fresh?: () => Promise<void>;
  /** Says a line in the game chat. */
  say: (line: string) => Promise<unknown>;
  /** Biters near the agent, or an urgent order that came in: the call ends. */
  stop?: () => Promise<'alarm' | 'takeover' | undefined>;
  /** After an alarm: the fight. */
  defend?: () => Promise<unknown>;
  build?: BuildBack['build'];
  /** Why no coded walk goes to a place now (trips.ts barred, without opening the map). */
  barred?: (to: Pos) => Promise<string | undefined>;
  now?: () => number;
  /** For the trace. */
  done?: (r: { what: string; ok: boolean; seconds: number; result: string }) => void;
};

/** The nearest chest known to hold n of an item, within FETCH_TILES or on the way; no chest that feeds something. */
export function chestFor(chests: Chest[], item: string, n: number, me: Pos, to: Pos, tick: number): Chest | undefined {
  return chests.filter((c) => !c.feeds && tick - c.tick <= CHEST_TICKS && (c.items[item] ?? 0) >= n
    && (dist(me, c) <= FETCH_TILES || dist(me, c) + dist(c, to) - dist(me, to) <= ON_WAY_TILES)).sort((a, b) => dist(me, a) - dist(me, b))[0];
}

/** What keeps a bag and the chests from supplying these parts; undefined: they can. */
function lacks(g: Loss[], bag: Map<string, number>, chest: (item: string, n: number) => boolean): string | undefined {
  const need = new Map<string, number>();
  for (const l of g) need.set(l.name, (need.get(l.name) ?? 0) + 1);
  const short = (name: string) => need.get(name)! - (bag.get(name) ?? 0);
  const { recipes } = loadGameData();
  /** Whether these parts can all be had from the bag, carried or crafted by hand, sharing what it holds. */
  const made = (names: string[]) => !names.length || (names.every((n) => short(n) <= 0 || recipes[n])
    && !shortfall({ ...recipes, '#need': { name: '#need', categories: [], time: 0, results: [], ingredients: names.map((name) => ({ name, amount: need.get(name)! })) } }, '#need', 1, bag, new Set(['crafting'])).short.length);
  const all = [...need.keys()];
  if (made(all)) return undefined;
  const rest = all.filter((n) => short(n) <= 0 || !chest(n, short(n)));
  if (made(rest)) return undefined;
  const wanting = rest.filter((n) => short(n) > 0), alone = wanting.filter((n) => !made([n]));
  return (alone.length ? alone : wanting).map((n) => `${short(n)} ${n}`).join(', ');
}

export function lineMender(o: LineMenderOptions) {
  let called = false, late = false, calledAt: Pos | undefined;
  /** When this agent was called out, in the last CALLS_MS; a restart begins with none. */
  let calls: number[] = [];
  const left: string[] = [];
  const { board, agent, hands: h, now = Date.now } = o;
  let uncut = 0, launchUntil = -Infinity;
  const busy = (): boolean => uncut > 0 || now() < launchUntil;
  /** Held up by something more important: the call is anybody's again. */
  const drop = async (): Promise<void> => {
    if (!called) return;
    called = false;
    await board.losses(agent, (book) => { for (const l of book.list) if (l.by === agent && l.call && !l.running) release(l); }).catch(() => {});
  };
  const keep = (tool: Tool): Tool => (!UNCUT.has(tool.name) ? tool : { ...tool, run: async (hands, input, ctx) => {
    let on = true;
    const end = () => { if (on) { on = false; uncut--; } }; // a call that was given up may never return
    uncut++;
    ctx?.signal.addEventListener('abort', end, { once: true });
    void drop();
    if (tool.name === 'launch_rocket') launchUntil = -Infinity;
    try {
      const r = await tool.run(hands, input, ctx);
      if (tool.name === 'launch_rocket' && input.dry_run === true && r.ok) launchUntil = now() + LAUNCH_NEXT_MS;
      return r;
    } finally { end(); ctx?.signal.removeEventListener('abort', end); }
  } });

  /** What of the losses' place is under attack now, by what is on the screen and the alerts; the losses' own times are the call's business. */
  const attacked = async (g: Loss[]): Promise<string | undefined> => underAttack(await h.looks.combat(), g, Infinity)?.split('. ')[0];

  /** Takes from chests what could be neither carried nor crafted; what it got leaves the list. */
  const fetch = async (lacking: Record<string, number>, to: Pos, walk: (p: Pos, tiles: number) => Promise<{ ok: boolean }>, signal: AbortSignal): Promise<void> => {
    for (const item of Object.keys(lacking)) for (let i = 0; i < CHEST_TRIES && lacking[item] && !signal.aborted; i++) {
      const { tick, position } = await h.self();
      const c = chestFor(await teamChests(board, agent, h.looks.memory, tick), item, lacking[item], position, to, tick);
      if (!c || !(await walk(c, 4)).ok) break;
      const chest = { name: c.name, position: { x: c.x, y: c.y } }, r = await h.takeFrom(chest, item, { count: lacking[item] });
      const got = (r as { taken?: Record<string, number> }).taken?.[item] ?? 0;
      lacking[item] -= got;
      if (lacking[item]! <= 0) delete lacking[item];
      h.looks.changed('inventory');
      await h.looks.at(chest, { refresh: true }).catch(() => {}); // what is left in it, for the team
    }
  };

  /** st.hot: the place is under attack, nothing was built. st.walking: the watch looks out for that. */
  const mend = async (g: Loss[], signal: AbortSignal, st: { hot?: string; walking?: boolean }): Promise<Awaited<ReturnType<typeof buildBack>>> => {
    const centre = { x: g.reduce((s, l) => s + l.x, 0) / g.length, y: g.reduce((s, l) => s + l.y, 0) / g.length };
    const near = g.reduce((a, b) => (dist(b, centre) < dist(a, centre) ? b : a));
    const quiet = async (): Promise<string | undefined> => (st.hot = await attacked(g));
    const going = async (p: Pos, tiles: number) => {
      st.walking = true;
      try {
        // round the nests the team knows; the walk itself keeps clear of them only when it is long and has the time
        const why = await goClear(h, (await h.self()).position, p, new TeamNests(board.dir, board.surface).list(), signal);
        return why ? { ok: false as const, reason: why } : await h.walkTo({ x: p.x, y: p.y }, tiles, MEND_MS - 25_000);
      } finally { st.walking = false; }
    };
    if (await quiet()) return { ok: false, reason: st.hot! };
    const walk = async (): Promise<string | undefined> => {
      if (away(g, (await h.self()).position) <= NEAR_TILES * 2) return undefined;
      const w = await going(near, NEAR_TILES);
      return w.ok ? undefined : `could not walk there: ${w.reason}`;
    };
    let picked = g;
    if (planOf(g).unknown.length) { // which way they faced shows only there: no ghost is seen where nobody is
      const why = await walk();
      if (why) return { ok: false, reason: why };
      await o.fresh?.();
      picked = await board.losses(agent, (book) => book.list.filter((l) => !l.done && l.by === agent && l.call), { read: true });
      if (!picked.length) return { ok: true, rebuilt: 0, still_open: 0 };
    }
    return buildBack(board, agent, picked, h, { signal, ready: quiet, ...(o.build ? { build: o.build } : {}),
      go: async (lacking, entries) => {
        await fetch(lacking, near, going, signal);
        return Object.values(lacking).reduce((s, n) => s + n, 0) >= entries ? 'the parts are missing' : signal.aborted ? 'stopped' : walk();
      } });
  };

  return {
    /**
     * Before the call is judged: for every open line, whether this agent could mend it now by what is known without a walk (parts in
     * its bag, to craft from it, or in a chest of chestFor; the trip rules), and whether it was called often enough. Kept on the board.
     */
    async survey(): Promise<void> {
      const due = await board.losses(agent, (book) => groups(book.list.filter((l) => open(book, l))), { read: true });
      if (!due.length || busy()) return;
      const me = await h.self(), chests = await teamChests(board, agent, h.looks.memory, me.tick);
      const inventory = (me as { inventory?: { name: string; count: number }[] }).inventory;
      const bag = new Map<string, number>();
      for (const s of inventory ?? []) bag.set(s.name, (bag.get(s.name) ?? 0) + s.count);
      calls = calls.filter((t) => now() - t < CALLS_MS);
      const found: { g: Loss[]; no?: string; missing?: string; rested: boolean }[] = [];
      for (const g of due) {
        const centre = { x: g.reduce((s, l) => s + l.x, 0) / g.length, y: g.reduce((s, l) => s + l.y, 0) / g.length };
        const near = g.reduce((a, b) => (dist(b, centre) < dist(a, centre) ? b : a));
        const open: { item: string; c: Chest }[] = [];
        const missing = inventory && lacks(g, bag, (item, n) => { const c = chestFor(chests, item, n, me.position, near, me.tick); if (c) open.push({ item, c }); return !!c; });
        let no = missing ? `the parts are missing: ${missing}` : undefined;
        for (const p of away(g, me.position) <= NEAR_TILES * 2 ? [] : [...open.map((x) => x.c), near]) no ??= await o.barred?.(p);
        found.push({ g, ...(no ? { no } : {}), ...(missing ? { missing } : {}), rested: calls.length >= CALLS_MAX && Math.min(...g.map(lineRank)) >= 0 });
      }
      await board.losses(agent, (book) => {
        for (const f of found) for (const l of book.list) {
          if (l.done || !f.g.some((x) => x.name === l.name && dist(x, l) < 0.5)) continue;
          (l.fits ??= {})[agent] = { at: book.now, ...(f.no ? { no: f.no } : {}), ...(f.missing ? { missing: f.missing } : {}), ...(f.rested ? { rested: true } : {}) };
        }
      });
    },
    /** While called: the words for the tool that is cut. */
    calledFor: (): string | undefined => (called && calledAt && !busy() ? `a broken line at ${Math.round(calledAt.x)}, ${Math.round(calledAt.y)} calls you` : undefined),
    /** Under the board's lock, after every read of the losses: is this agent called, is a chat line due? */
    judge(book: Book): void {
      // what the robots have in their chests they build: for the first minutes nobody is called for it. Read without opening the map:
      // the game itself alerts the player on the screen when robots lack material or are missing
      const fresh = book.list.filter((l) => isListed(l) && l.robots?.fell !== l.at && book.now - l.at < ROBOT_WAIT_MS), have = fresh.length ? robotsHave(h.looks, fresh, book.now) : undefined;
      if (have) for (const l of fresh) l.robots = { fell: l.at, until: have.has(l) ? l.at + ROBOT_WAIT_MS : 0 };
      if (busy()) { called = false; for (const l of book.list) if (l.by === agent && l.call && !l.running) release(l); }
      else { const g = callFor(book, agent); called = !!g; calledAt = g?.[0]; left.push(...leftToRebuild(book)); }
      late = overdue(book).length > 0;
    },
    /** This agent is called: its running tool is to end. */
    called: (): boolean => called && !busy(),
    /** At a tool of UNCUT, or between the dry run and the launch: it is not called. The board hears it with the agent's position. */
    busy,
    /** The tools as the model gets them: those of UNCUT say when they run. */
    tools: (reg: ToolRegistry): ToolRegistry => new ToolRegistry().add(...reg.specs().map((s) => keep(reg.get(s.name)!))),
    drop,
    /** Between two steps, the hands free: the chat line that is due, and the call. Returns the line for the model. */
    async step(signal?: AbortSignal): Promise<string | undefined> {
      if (late) {
        late = false;
        const now = await board.losses(agent, (book) => { const l = overdue(book).slice(0, SAID_PLACES); for (const g of l) for (const x of g) x.said = true; return l; }).catch(() => []);
        if (now.length) await o.say(overdueLine(now, board.surface)).catch(() => {});
      }
      if (busy()) await drop();
      const told = left.splice(0);
      const say = (line?: string): string | undefined => [...told, ...(line ? [line] : [])].join(' ') || undefined;
      if (!called) return say();
      called = false;
      const g = await board.losses(agent, (book) => {
        const mine = callFor(book, agent);
        for (const l of mine ?? []) l.running = true;
        return mine;
      }).catch(() => undefined);
      if (!g?.length) return say();
      calls.push(now());
      const from = Date.now(), what = lossLines(g).join('; '), st: { hot?: string; walking?: boolean } = {};
      const watch = async (): Promise<'alarm' | 'takeover' | undefined> => {
        const why = await o.stop?.();
        const hot = !why && st.walking ? await attacked(g) : undefined;
        if (hot && st.walking) st.hot = hot;
        return why ?? (hot && st.walking ? 'alarm' : undefined);
      };
      const c = await stoppable((s) => mend(g, s, st), { hands: h as StopHands, limitMs: MEND_MS, ...(signal ? { signals: [signal] } : {}), watch });
      const r = c.value;
      const still = await board.losses(agent, (book) => {
        // the list may have been replaced by a newer read: the losses are known by name and place
        const here = book.list.filter((l) => !l.done && g.some((x) => x.name === l.name && dist(x, l) < 0.5));
        const better = here.length < g.length;
        for (const l of here) {
          if (l.by === agent) release(l);
          if (st.hot) { // nobody's failure: called again when it is quiet, the nearest first; the loss leaves the list after KEEP_MS
            l.callHot = (l.callHot ?? 0) + 1;
            l.callRest = book.now + CALL_RESTS_MS[Math.min(l.callHot, CALL_RESTS_MS.length) - 1]!;
            continue;
          }
          l.calls = better ? 1 : (l.calls ?? 0) + 1;
          l.callRest = book.now + CALL_RESTS_MS[Math.min(l.calls, CALL_RESTS_MS.length) - 1]!;
          if (!better && !l.callFailed?.includes(agent)) l.callFailed = [...l.callFailed ?? [], agent];
        }
        return here;
      }).catch(() => g);
      called = false; // a read during the call saw it running: the next tool is not cut for it
      if (c.why === 'alarm') await o.defend?.();
      const why = st.hot ? st.hot : c.why === 'alarm' ? 'biters came at you' : c.why === 'takeover' ? 'an urgent order came in' : c.why ? 'it took too long' : r ? (r.ok ? '' : r.reason) : String((c.error as Error | undefined)?.message ?? 'it did not work').slice(0, 200);
      o.done?.({ what, ok: !still.length, seconds: Math.round((Date.now() - from) / 1000), result: still.length ? why || 'part of it' : 'mended' });
      const cut = g.find((l) => l.cut)?.cut;
      const head = cut ? cutLine(cut, now()) : `Biters had broken ${what}, and what hangs on it stood still.`;
      if (!still.length) return say(`${head} You were called as the nearest and have just mended it, without a call of yours. Your order or goal goes on where you left it.`);
      if (st.hot) return say(`${head} You were called to mend it, but ${st.hot}. Nothing was built and the call was given back: the nearest free agent is called again when it is quiet there. Your order or goal goes on.`);
      const x = Math.round(still.reduce((s, l) => s + l.x, 0) / still.length), y = Math.round(still.reduce((s, l) => s + l.y, 0) / still.length);
      const radius = Math.ceil(Math.max(...still.map((l) => dist(l, { x, y })))) + 1;
      const more = [...(r?.not_crafted as string[] | undefined ?? []).map((m) => `missing ${m}`), ...(r?.nearest_chests ? [`nearest: ${r.nearest_chests as string}`] : []), ...(r?.failed as string[] | undefined ?? []).slice(0, 2), ...(r?.unknown as string[] | undefined ?? []).slice(0, 2).map((m) => `which way it faced is not known: ${m}`)].join('; ');
      return say(`${head} You were called to mend it; still open: ${lossLines(still).join('; ')} (${[why, more].filter(Boolean).join('; ') || 'not all could be built'}). When you can, get what is missing and call rebuild_losses with x ${x}, y ${y}, radius ${radius}; it takes a minute. Then your order or goal goes on.`);
    },
  };
}
export type LineMender = ReturnType<typeof lineMender>;
