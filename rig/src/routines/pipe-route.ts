// Routine route_pipe (plain code, no model): lays a pipe from one tile to another and says what its ends joined. The path search, the
// look at the land and the building are route_belt's (belt-route.ts); a pipe differs in preferring pipe-to-ground pairs at their full
// reach and in keeping a tile off everything with a fluid box, since pipes join every neighbour. Pre: pipes and pipe-to-ground in the
// bag. Post (ok): every part stands, read back. The path is remembered by its ends, so the same call again finishes or repairs it.
import { Cancelled, STOP_WORDS, runningSignal, stopReason, type StopReason } from '../cancel.ts';
import { protos, tileOf } from '../build.ts';
import { CHARTED, query, type Pos } from '../senses.ts';
import { billOf, boxAround, buildParts, lacking, lookGround, routeBelt, said, showBox, standing, MARGINS, PIPE, PIPE_UNDER, type Built, type Route, type RouteHands } from './belt-route.ts';
import type { Problem } from './build-plan.ts';

export const ROUTE_PIPE = { name: 'route_pipe', version: 1 } as const;
export const PIPE_MAX_SECONDS = 240;
/** Longest run asked for, as tiles straight across and down. */
export const PIPE_MAX_RUN = 600;
/** Parts one buildPlan call takes: a part of pipe pairs spans far more land than the same number of belts, and must fit one map view. */
const PART = 24;

/** Iron plates one pipe and one pipe-to-ground cost, from the recipes (what the recipe tooltip shows). */
const IRON = `local function iron(n)
  local r = prototypes.recipe[n]
  if n == 'iron-plate' then return 1 end
  if not r then return 0 end
  local sum, out = 0, 1
  for _, p in ipairs(r.products) do if p.name == n then out = p.amount or 1 end end
  for _, i in ipairs(r.ingredients) do sum = sum + i.amount * iron(i.name) end
  return sum / out
end
return helpers.table_to_json({iron('pipe'), iron('pipe-to-ground')})`;

/** What the pipe on a tile joined: every fluid box beside it whose connection leads to that tile, and the fluid in the pipe. */
export const PIPE_END = `local P = game.get_player(A.player)
${CHARTED}local s, x, y = P.surface, A.x, A.y
local me = s.find_entities_filtered{area = {{x + 0.1, y + 0.1}, {x + 0.9, y + 0.9}}, type = {'pipe', 'pipe-to-ground'}}[1]
if not me or not shown(me) then return '{}' end
local out, own = {}, {}
for _, p in ipairs(A.own or {}) do own[p.x .. ',' .. p.y] = true end
for _, e in ipairs(s.find_entities_filtered{area = {{x - 0.9, y - 0.9}, {x + 1.9, y + 1.9}}}) do
  if e ~= me and shown(e) and e.type ~= 'character' and not own[math.floor(e.position.x) .. ',' .. math.floor(e.position.y)] and e.fluids_count > 0 then
    for i = 1, e.fluids_count do
      for _, c in ipairs(e.get_fluid_box_pipe_connections(i)) do
        if c.target == me then
          local f = e.get_fluid(i)
          out[#out + 1] = {name = e.name, position = e.position, fluidbox = i, flow = c.flow_direction, fluid = f and f.name or nil}
        end
      end
    end
  end
end
local f = me.get_fluid(1)
return helpers.table_to_json({joined = out, fluid = f and f.name or nil})`;

export type PipeJoin = { name: string; position: Pos; fluidbox: number; flow: string; fluid?: string };
export type PipeEnd = { joined: PipeJoin[]; fluid?: string };
export async function pipeEnd(h: Pick<RouteHands, 'bridge' | 'name'>, at: Pos, /** Tiles of the run itself, left out of joined. */ own: Pos[] = []): Promise<PipeEnd> {
  const t = tileOf(at), r = await query(h.bridge, PIPE_END, { player: h.name, x: t.x, y: t.y, own: own.map(tileOf) });
  return { joined: Array.isArray(r.joined) ? r.joined : [], ...(r.fluid ? { fluid: r.fluid } : {}) };
}

export type PipeOptions = { from: Pos; to: Pos; dryRun?: boolean; maxSeconds?: number; signal?: AbortSignal; now?: () => number };
type PipeSummary = {
  tiles?: number; turns?: number; pairs?: number; needs?: Record<string, number>; missing?: Record<string, number>;
  /** Iron plates for everything needed, and for what the bag lacks. */ iron_plates?: { all: number; missing: number };
  from_end?: PipeEnd; to_end?: PipeEnd;
  placed: Record<string, number>; already: number; cleared: Record<string, number>; failed: Problem[]; seconds: number;
};
export type PipeResult = ({ ok: true; interrupted?: StopReason; next?: string } & PipeSummary) | ({ ok: false; reason: string } & PipeSummary);

export async function layPipe(h: RouteHands, o: PipeOptions): Promise<PipeResult> {
  const now = o.now ?? Date.now, t0 = now(), deadline = t0 + (o.maxSeconds ?? PIPE_MAX_SECONDS) * 1000;
  const b: Built = { placed: {}, already: 0, turned: 0, failed: [], cleared: {}, stop: null };
  let route: Route | undefined, missing: Record<string, number> = {}, iron: { all: number; missing: number } | undefined;
  let ends: { from_end: PipeEnd; to_end: PipeEnd } | undefined;
  const summary = (): PipeSummary => ({
    ...(route ? { tiles: route.length, turns: route.turns, pairs: route.undergrounds, needs: route.bill } : {}),
    ...(Object.keys(missing).length ? { missing } : {}), ...(iron ? { iron_plates: iron } : {}), ...ends,
    placed: b.placed, already: b.already, cleared: b.cleared, failed: b.failed, seconds: Math.round((now() - t0) / 100) / 10,
  });
  const signal = o.signal ?? runningSignal();
  const stopped = (why: StopReason): PipeResult => ({
    ok: true, interrupted: why, ...summary(),
    next: `${why === 'chat' ? 'stopped for a chat line: answer it, then' : `stopped (${STOP_WORDS[why]}):`} call route_pipe again with the same ends, it continues`,
  });
  // A look or a click that ran into a stop is no failure of its own.
  const fail = (reason: string): PipeResult => (signal?.aborted ? stopped(stopReason(signal)!) : { ok: false, reason, ...summary() });
  try {
    const A = tileOf(o.from), B = tileOf(o.to);
    if (![A.x, A.y, B.x, B.y].every(Number.isFinite)) return fail('from and to need finite coordinates');
    if (Math.abs(A.x - B.x) + Math.abs(A.y - B.y) > PIPE_MAX_RUN) return fail(`the ends are more than ${PIPE_MAX_RUN} tiles apart: lay it in stretches`);
    const c = await h.closeGui();
    if (!c.ok) return fail(c.reason);
    const reach = (await protos(h.bridge, [PIPE_UNDER]))[PIPE_UNDER]?.pipeUnderground ?? 0;
    const key = `pipe:${A.x},${A.y}>${B.x},${B.y}`;
    const old = h.looks.memory.recall<Route>('route', key, { tick: 0, wall: 0 })?.value;
    let stands: boolean[] = [];
    if (old) { // the same run was begun before: go on with it, unless nothing of it is left
      const s = await showBox(h, boxAround(old.entities, 2));
      if (!s.ok) return fail(s.reason);
      stands = await standing(h, old.entities);
      if (stands.some(Boolean)) route = old;
    }
    if (!route) {
      let why = '';
      for (const grow of MARGINS) {
        const g = await lookGround(h, boxAround([A, B], grow), undefined, { ends: [A, B], reach });
        if (!g.ok) return fail(g.reason);
        const r = routeBelt(A, B, g.ground, { pipe: true, underground: reach ? reach - 1 : 0 });
        if (r.ok) { route = r; break; }
        why = r.reason.replace('a belt', 'a pipe').replace(': allow undergrounds', '');
        if (r.at) break; // an end that is taken stays taken
      }
      if (!route) return fail(why);
      stands = [];
    }
    const todo = billOf(route.entities.filter((_, i) => !stands[i]));
    missing = await lacking(h, todo);
    const [pipe, under] = await query(h.bridge, IRON, {}) as [number, number];
    const plates = (l: Record<string, number>) => Math.ceil((l[PIPE] ?? 0) * pipe + (l[PIPE_UNDER] ?? 0) * under);
    iron = { all: plates(todo), missing: plates(missing) };
    if (o.dryRun) return { ok: true, ...summary() };
    if (Object.keys(missing).length) return fail(`not started: the bag is short of ${said(missing)}`);
    h.looks.memory.remember('route', key, route, { tick: (await h.self()).tick, wall: now() });
    await buildParts(h, route.entities, { deadline, now, signal, into: b, size: PART });
    if (!b.stop) {
      // the ends are shown again (the walk may have left them off screen), then read
      const at: PipeEnd[] = [];
      for (const t of [A, B]) {
        const s = await showBox(h, boxAround([t], 16));
        if (!s.ok) return fail(`built, but the ends could not be looked at: ${s.reason}`);
        at.push(await pipeEnd(h, t, route.entities));
      }
      ends = { from_end: at[0], to_end: at[1] };
      return { ok: true, ...summary() };
    }
    if (b.stop.interrupted) return stopped(b.stop.interrupted);
    if (b.stop.why === 'failed') return fail(b.stop.reason);
    return { ok: true, next: `${b.stop.reason}: call route_pipe again with the same ends, it continues`, ...summary() };
  } catch (e) {
    await h.releaseAll().catch(() => {});
    await h.clearCursor().catch(() => {});
    if (e instanceof Cancelled) return stopped(stopReason(signal) ?? e.why);
    const m = e instanceof Error ? e.message : String(e);
    return fail(/no character|character is nil|nil value/i.test(m) ? 'no character' : `error: ${m}`);
  }
}
