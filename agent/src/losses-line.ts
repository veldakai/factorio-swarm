// A broken line stops everything behind it: belts, undergrounds, splitters, pipes, pumps, poles, drills, pumpjacks and inserters that
// biters took are mended at once. As soon as the attack there is over (or its turrets hold) the nearest agent that is not fighting and
// not under an urgent order is called; its running tool ends, coded steps craft the parts, walk there and build, with no model call, and
// one line tells the model what was done. Its order goes on. What still stands broken after STANDS_MS is said once in the game chat.
import { stoppable, type StopHands } from '../../rig/src/cancel.ts';
import { richLine } from '../../rig/src/chat-text.ts';
import type { Pos } from '../../rig/src/senses.ts';
import type { Board, LossBook } from './board.ts';
import { dist, groups, hold, HOT_TILES, isHeldBack, isListed, lineRank, lossLines, ofLine, planOf, release, type Crew, type Loss, type Worker } from './losses.ts';
import { buildBack, type BuildBack } from './rebuild.ts';
import type { Hands } from './tools.ts';

/** The attack counts as over this long after the last loss, hit or biter seen near the place. */
export const CALL_QUIET_MS = 15_000;
/** With this many loaded turrets standing this near, hits and biters do not count: the turrets hold. */
export const TURRETS_HOLD = 3;
export const TURRET_TILES = 18;
/** The nearest agent is called first; when it takes no notice, after each such time the next nearest may go too. */
export const NEXT_AGENT_MS = 15_000;
/** Pauses after a call that mended nothing: the first, the second and so on. After the last one the place is left to the rebuild job. */
export const CALL_RESTS_MS = [15, 30, 60, 120, 300].map((s) => s * 1000);
/** Still broken after this long: a line in the game chat, once. */
export const STANDS_MS = 3 * 60_000;
/** Places one chat line names. */
const SAID_PLACES = 3;
/** A coded call: inside the loop's own limit for what runs before a model step (90 s). */
export const MEND_MS = 75_000;
const NEAR_TILES = 6;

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

/** Who may be called: not fighting, no urgent order, at no other broken line, and not building now. */
const fit = (book: Book, w: Worker): boolean => !w.fighting && !w.urgent && !book.absent(w.name) && !book.list.some((l) => !l.done && l.by === w.name && (l.call || l.running));

/** The broken line this agent mends now, reserved for it; undefined when it is somebody else's or nothing is due. */
export function callFor(book: Book, agent: string): Loss[] | undefined {
  const mine = book.list.filter((l) => l.by === agent && l.call && !l.done);
  if (mine.length) {
    const me = book.who?.find((w) => w.name === agent);
    if (mine.some((l) => l.running) || (me && !me.fighting && !me.urgent)) return mine;
    mine.forEach(release); // held up: the next one goes
    return undefined;
  }
  if (book.list.some((l) => !l.done && l.by === agent && l.running)) return undefined;
  const due = groups(book.list.filter((l) => open(book, l)))
    .filter((g) => g.every((l) => (l.callRest ?? 0) <= book.now && (l.calls ?? 0) <= CALL_RESTS_MS.length && (!l.by || l.by === agent || book.absent(l.by))))
    .sort((a, b) => Math.min(...a.map(lineRank)) - Math.min(...b.map(lineRank)) || b.length - a.length);
  const taken = new Set<string>(); // the nearest goes to the first place, the next place is for somebody else
  for (const g of due) {
    const from = readyAt(book, g);
    if (from === Infinity) continue;
    // an urgent order sends somebody to this very place: nobody else, unless it still stands broken after STANDS_MS
    if (book.now - from < STANDS_MS && book.who?.some((w) => w.urgent && g.some((l) => book.ordered?.(w.name, l)))) continue;
    const failed = (w: Worker) => Number(g.some((l) => l.callFailed?.includes(w.name)));
    const elsewhere = (w: Worker) => Number(w.attacks.some((a) => away(g, a) > HOT_TILES)); // called to an attack at another place
    const order = (book.who ?? []).filter((w) => fit(book, w) && !taken.has(w.name))
      .sort((a, b) => failed(a) - failed(b) || elsewhere(a) - elsewhere(b) || away(g, a) - away(g, b) || a.name.localeCompare(b.name));
    const turn = order.findIndex((w) => w.name === agent), since = book.now - Math.max(from, ...g.map((l) => l.callRest ?? 0));
    if (turn >= 0 && since >= turn * NEXT_AGENT_MS) {
      for (const l of book.list) if (l.by === agent) release(l); // a rebuild job of its own waits: anybody may take it
      for (const l of g) { hold(l, agent, book.now); l.call = true; }
      return g;
    }
    if (order[0]) taken.add(order[0].name);
  }
  return undefined;
}

/** What still stands broken STANDS_MS after it fell and was not said yet; nothing that is being built now. */
export const overdue = (book: Book): Loss[][] => groups(book.list.filter((l) => isListed(l) && ofLine(l)))
  .filter((g) => !g.some((l) => l.said || l.running) && book.now - Math.min(...g.map((l) => l.at)) >= STANDS_MS);

const PLAIN: Record<string, string> = { 'pipe-to-ground': 'underground pipe' };
/** The chat line, in plain words with the places. */
export function overdueLine(late: Loss[][]): string {
  const places = late.map((g) => ({ x: Math.round(g.reduce((s, l) => s + l.x, 0) / g.length), y: Math.round(g.reduce((s, l) => s + l.y, 0) / g.length) }));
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
  /** For the trace. */
  done?: (r: { what: string; ok: boolean; seconds: number; result: string }) => void;
};

export function lineMender(o: LineMenderOptions) {
  let called = false, late = false;
  const { board, agent, hands: h } = o;

  const mend = async (g: Loss[], signal: AbortSignal): Promise<Awaited<ReturnType<typeof buildBack>>> => {
    const centre = { x: g.reduce((s, l) => s + l.x, 0) / g.length, y: g.reduce((s, l) => s + l.y, 0) / g.length };
    const near = g.reduce((a, b) => (dist(b, centre) < dist(a, centre) ? b : a));
    const walk = async (): Promise<string | undefined> => {
      if (away(g, (await h.self()).position) <= NEAR_TILES * 2) return undefined;
      const w = await h.walkTo({ x: near.x, y: near.y }, NEAR_TILES, MEND_MS - 25_000);
      return w.ok ? undefined : `could not walk there: ${w.reason}`;
    };
    let picked = g;
    if (planOf(g).unknown.length) { // which way they faced shows only there: no ghost is seen where nobody is
      const why = await walk();
      if (why) return { ok: false, reason: why };
      await o.fresh?.();
      picked = await board.losses(agent, (book) => book.list.filter((l) => !l.done && l.by === agent && l.call));
      if (!picked.length) return { ok: true, rebuilt: 0, still_open: 0 };
    }
    return buildBack(board, agent, picked, h, { signal, ...(o.build ? { build: o.build } : {}),
      go: async (lacking, entries) => (Object.values(lacking).reduce((s, n) => s + n, 0) >= entries ? 'the parts are missing' : signal.aborted ? 'stopped' : walk()) });
  };

  return {
    /** Under the board's lock, after every read of the losses: is this agent called, is a chat line due? */
    judge(book: Book): void { called = !!callFor(book, agent); late = overdue(book).length > 0; },
    /** This agent is called: its running tool is to end. */
    called: (): boolean => called,
    /** Held up by something more important: the call is anybody's again. */
    async drop(): Promise<void> {
      if (!called) return;
      called = false;
      await board.losses(agent, (book) => { for (const l of book.list) if (l.by === agent && l.call && !l.running) release(l); }).catch(() => {});
    },
    /** Between two steps, the hands free: the chat line that is due, and the call. Returns the line for the model. */
    async step(signal?: AbortSignal): Promise<string | undefined> {
      if (late) {
        late = false;
        const now = await board.losses(agent, (book) => { const l = overdue(book).slice(0, SAID_PLACES); for (const g of l) for (const x of g) x.said = true; return l; }).catch(() => []);
        if (now.length) await o.say(overdueLine(now)).catch(() => {});
      }
      if (!called) return undefined;
      called = false;
      const g = await board.losses(agent, (book) => {
        const mine = callFor(book, agent);
        for (const l of mine ?? []) l.running = true;
        return mine;
      }).catch(() => undefined);
      if (!g?.length) return undefined;
      const from = Date.now(), what = lossLines(g).join('; ');
      const c = await stoppable((s) => mend(g, s), { hands: h as StopHands, limitMs: MEND_MS, ...(signal ? { signals: [signal] } : {}), ...(o.stop ? { watch: o.stop } : {}) });
      const r = c.value;
      const left = await board.losses(agent, (book) => {
        // the list may have been replaced by a newer read: the losses are known by name and place
        const here = book.list.filter((l) => !l.done && g.some((x) => x.name === l.name && dist(x, l) < 0.5));
        const better = here.length < g.length;
        for (const l of here) {
          if (l.by === agent) release(l);
          l.calls = better ? 1 : (l.calls ?? 0) + 1;
          l.callRest = book.now + CALL_RESTS_MS[Math.min(l.calls, CALL_RESTS_MS.length) - 1]!;
          if (!better && !l.callFailed?.includes(agent)) l.callFailed = [...l.callFailed ?? [], agent];
        }
        return here;
      }).catch(() => g);
      if (c.why === 'alarm') await o.defend?.();
      const why = c.why === 'alarm' ? 'biters came at you' : c.why === 'takeover' ? 'an urgent order came in' : c.why ? 'it took too long' : r ? (r.ok ? '' : r.reason) : String((c.error as Error | undefined)?.message ?? 'it did not work').slice(0, 200);
      o.done?.({ what, ok: !left.length, seconds: Math.round((Date.now() - from) / 1000), result: left.length ? why || 'part of it' : 'mended' });
      const head = `Biters had broken ${what}, and what hangs on it stood still.`;
      if (!left.length) return `${head} You were called as the nearest and have just mended it, without a call of yours. Your order or goal goes on where you left it.`;
      const x = Math.round(left.reduce((s, l) => s + l.x, 0) / left.length), y = Math.round(left.reduce((s, l) => s + l.y, 0) / left.length);
      const radius = Math.ceil(Math.max(...left.map((l) => dist(l, { x, y })))) + 1;
      const more = [...(r?.not_crafted as string[] | undefined ?? []).map((m) => `missing ${m}`), ...(r?.nearest_chests ? [`nearest: ${r.nearest_chests as string}`] : []), ...(r?.failed as string[] | undefined ?? []).slice(0, 2), ...(r?.unknown as string[] | undefined ?? []).slice(0, 2).map((m) => `which way it faced is not known: ${m}`)].join('; ');
      return `${head} You were called to mend it; still open: ${lossLines(left).join('; ')} (${[why, more].filter(Boolean).join('; ') || 'not all could be built'}). When you can, get what is missing and call rebuild_losses with x ${x}, y ${y}, radius ${radius}; it takes a minute. Then your order or goal goes on.`;
    },
  };
}
export type LineMender = ReturnType<typeof lineMender>;
