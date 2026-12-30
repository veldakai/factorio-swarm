// rail_bridge: one straight east-west elevated rail line across shallow oil between two shores, by keyboard and mouse. Both ramps,
// then pairs of clicks with rail in hand (on the elevated end, then ahead) from the east ramp westward; every step is read back.
// A pair that builds nothing is answered once by a pair from the west ramp eastward.
import { canPlace } from '../build.ts';
import { cleanup } from '../cancel.ts';
import { inGuiBand, type Player, type Result } from '../player.ts';
import { CLICK_MAX, clickPair, DRAWN_UP, groundRefusal, highEnd, lineBox, lineState, needed, rampCentre, rampFacing, westPair, type Line, type LineState, type Need, type Side } from '../rail-line.ts';
import { readRails, readRailSite } from '../rails.ts';
import type { Pos } from '../senses.ts';

export const RAIL_BRIDGE = { name: 'rail_bridge', version: 1 };
/** How long a click may take to show, and the pause between the two clicks. */
const SHOWS_MS = 3000, AIM_MS = 400, BETWEEN_MS = 600, ZOOM_NOTCHES = 4;
/** Added to any result when the cleanup could not empty the hand: the next click would lay rail. */
const STILL_HELD = 'rail is still in your hand: clear it before any click';

export type RailHands = Pick<Player, 'bridge' | 'name' | 'view' | 'self' | 'toScreen' | 'onScreen' | 'guiRects' | 'walkTo' | 'place' | 'pickItem' | 'clearCursor' | 'closeGui' | 'click' | 'moveMouse' | 'until' | 'wheel'>;
export type RailSenses = { rails: typeof readRails; site: typeof readRailSite; canPlace: typeof canPlace; pause: (ms: number) => Promise<unknown> };
const REAL: RailSenses = { rails: readRails, site: readRailSite, canPlace, pause: (ms) => new Promise((r) => setTimeout(r, ms)) };

export type BridgeReport = { need: Need; have?: Need; /** Ramp ground ends that can stand (or already do). */ ground?: Record<Side, boolean>; connected: boolean; /** Elevated tiles still missing. */ left: number; clicks?: number };
export type BridgeResult = Result<BridgeReport & { dry_run?: true }>;

const dist = (a: Pos, b: Pos) => Math.hypot(a.x - b.x, a.y - b.y);

export async function railBridge(h: RailHands, l: Line, o: { dryRun?: boolean } = {}, s: RailSenses = REAL): Promise<BridgeResult> {
  let report: BridgeReport = { need: needed(l, { eastRamp: false, westRamp: false, tip: highEnd(l, 'east'), connected: false }), connected: false, left: highEnd(l, 'east') - highEnd(l, 'west') };
  let zoomed = 0, clicks = 0;
  const fail = (reason: string) => ({ ok: false as const, reason, ...report, clicks });
  const state = async (): Promise<LineState & { uncharted: boolean }> => {
    const r = await s.rails(h.bridge, h.name, lineBox(l));
    const st = lineState(l, r.rails);
    report = { ...report, need: needed(l, st), connected: st.connected, left: (st.eastRamp ? st.tip : highEnd(l, 'east')) - highEnd(l, 'west') };
    return { ...st, uncharted: r.uncharted };
  };
  /** Walks near a spot beside the line; a walk that fails is judged by what can be clicked from where it ended. */
  const near = async (x: number) => { await h.walkTo({ x, y: l.y + 5 }, 1.5, 45_000); };

  /** The ramp of one side, placed from the land beside its ground end. */
  const ramp = async (side: Side): Promise<string | undefined> => {
    const at = rampCentre(l, side);
    await near(side === 'west' ? at.x - 5 : at.x + 3);
    const r = await h.place('rail-ramp', at, { direction: rampFacing(side) });
    const now = await state();
    if (side === 'west' ? now.westRamp : now.eastRamp) return undefined;
    return `the ${side} ramp at ${at.x}, ${at.y} was not built: ${r.ok ? 'the click put no ramp there' : r.reason}`;
  };

  /** Both clicks of one step are on screen, clear of the panels and near enough; zooms out for it when they are not. */
  const clickable = async (from: Pos, to: Pos): Promise<string | undefined> => {
    for (;;) {
      const [v, me] = await Promise.all([h.view(), h.self()]);
      if (v.render_mode !== 'game') return 'not in game view';
      const far = Math.max(dist(me.position, from), dist(me.position, to));
      if (far > CLICK_MAX + 2) return `you cannot get near enough: the line's end is ${Math.round(far)} tiles away (walking there failed)`;
      const gui = await h.guiRects(me.scale);
      if ([from, to].every((p) => { const q = h.toScreen(p, v); return h.onScreen(q) && !inGuiBand(q, gui); })) return undefined;
      if (zoomed >= ZOOM_NOTCHES) return 'the two clicks do not fit on the screen';
      await h.wheel(-1);
      zoomed++;
      await s.pause(400);
    }
  };

  /** Rail in hand, a click at `from` and one at `to`: why it could not be done, else undefined. */
  const twoClicks = async (from: Pos, to: Pos): Promise<string | undefined> => {
    await near(Math.round((from.x + to.x) / 2));
    let c = await h.clearCursor();
    if (!c.ok) return c.reason;
    const pick = await h.pickItem('rail');
    if (!pick.ok) return `no rail in the hand: ${pick.reason}`;
    c = await h.closeGui();
    if (!c.ok) return c.reason;
    const why = await clickable(from, to);
    if (why) return why;
    // The game picks what is under the mouse some ticks after it moved: each click waits for that.
    for (const p of [from, to]) {
      const at = h.toScreen(p, await h.view());
      await h.moveMouse(at);
      await s.pause(AIM_MS);
      await h.click(at);
      await s.pause(BETWEEN_MS);
    }
    clicks++;
    return undefined;
  };

  const build = async (): Promise<BridgeResult> => {
    const [first, site] = [await state(), await s.site(h.bridge, h.name, lineBox(l))];
    if (first.uncharted) return fail('part of the line is not charted: go there or look at it on the map first');
    report = { ...report, have: site.have };
    if (first.connected) return { ok: true, ...report };
    if (site.deep.length) return fail(`deep oil on the line (first at x ${site.deep[0]!.x}): rail is only built across shallow oil`);
    const ground = { west: first.westRamp, east: first.eastRamp };
    let groundWhy: string | undefined;
    for (const side of ['east', 'west'] as const) {
      if (ground[side]) continue;
      const wet = groundRefusal(l, side, site.oil);
      const [c] = wet ? [undefined] : await s.canPlace(h.bridge, h.name, [{ name: 'rail-ramp', position: rampCentre(l, side), direction: rampFacing(side) }]);
      ground[side] = !!c?.ok;
      if (!ground[side]) groundWhy ??= wet ?? `the ${side} ramp cannot go at ${rampCentre(l, side).x}, ${l.y}: ${c?.blockedBy ?? 'the game refuses it there (its ground end must be wholly on land)'}`;
    }
    report = { ...report, ground };
    const lacks = (Object.entries(report.need) as [keyof Need, number][]).filter(([n, c]) => site.have[n] < c).map(([n, c]) => `${c - site.have[n]} ${n}`);
    if (groundWhy) return fail(groundWhy);
    if (o.dryRun) return { ok: true, dry_run: true, ...report, ...(lacks.length ? { bag_lacks: lacks.join(', ') } : {}) };
    if (lacks.length) return fail(`the bag lacks ${lacks.join(', ')}`);

    // Both ramps first: elevated rail built up to an empty spot gets a support at its end, which then stands where the ramp must go.
    for (const side of ['east', 'west'] as const) {
      if (side === 'west' ? first.westRamp : first.eastRamp) continue;
      const why = await ramp(side);
      if (why) return fail(why);
    }
    const west = highEnd(l, 'west');
    let fromWest = false;
    for (;;) {
      const now = await state();
      if (now.tip <= west) break;
      const { from, to } = clickPair(l, now.tip);
      const why = await twoClicks(from, to);
      if (why) return fail(why);
      const after = await h.until(state, (x) => x.tip < now.tip, SHOWS_MS, 200);
      if (after.held) continue;
      // Where no support can stand within reach of the west ramp (cliffs under the line), the same clicks made from that ramp
      // build the last stretch with its support, and the next pair from the east joins the two. Tried once.
      if (!fromWest) {
        fromWest = true;
        const back = await twoClicks(...westPair(l, now.tip));
        if (back) return fail(back);
        continue;
      }
      return fail(`the click at ${to.x}, ${l.y - DRAWN_UP} built nothing past x ${now.tip}: look for something on the line, and whether rail and rail-support are in the bag`);
    }
    const done = await state();
    return done.connected ? { ok: true, ...report, clicks } : fail(`the line is not one: ${report.left} elevated tiles are missing`);
  };

  let out: BridgeResult;
  try {
    out = await build();
  } catch (e) {
    out = fail((e as Error).message); // a Cancelled already begins with stopped:
  }
  // The rail planner stays on while rail is held: the next click of any other tool would build. Each step runs even if the one
  // before it failed: an open window, then the hand, then the zoom.
  let empty = false;
  await cleanup(async () => {
    await h.closeGui().catch(() => {});
    empty = await h.clearCursor().then((c) => c.ok, () => false);
    if (zoomed) await h.wheel(zoomed);
  }, 5000).catch(() => {});
  if (empty) return out;
  return out.ok ? fail(STILL_HELD) : { ...out, reason: `${out.reason}; ${STILL_HELD}` };
}
