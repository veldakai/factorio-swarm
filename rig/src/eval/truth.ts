// Ground-truth checks over RCON: the only place truth Lua lives. Each returns {ok, actual} for one
// {truth, ...args} entry of a case's expect list; the runner polls it until `within` ticks have passed.
import { resolveHandle, resolvePos, luaPos, type Ctx } from './ctx.ts';
import { roleLua } from './fixtures.ts';

type Check = { truth: string; [k: string]: unknown };
export type Verdict = { ok: boolean; actual: unknown };
type Truth = (ctx: Ctx, c: Check) => Promise<Verdict>;

/** Compares a number with atLeast, atMost and equals (any that are given). Boundary values pass. */
export function amountOk(n: number, c: Record<string, unknown>): boolean {
  return (c.atLeast === undefined || n >= Number(c.atLeast)) && (c.atMost === undefined || n <= Number(c.atMost)) && (c.equals === undefined || n === Number(c.equals));
}

export const truthImpls: Record<string, Truth> = {
  async result_ok(ctx) {
    return { ok: ctx.result?.ok === true, actual: ctx.result ? (ctx.result.ok ? 'ok' : 'failed: ' + ctx.result.reason) : 'no result' };
  },
  async result_failed(ctx, c) {
    const r = ctx.result;
    return { ok: !!r && r.ok === false && (c.reason === undefined || r.reason === c.reason), actual: r ? (r.ok ? 'ok' : 'failed: ' + r.reason) : 'no result' };
  },
  /** Items of one kind in the player's inventory and hand. */
  async player_items(ctx, c) {
    const n = await ctx.lua(`local n = P.get_main_inventory().get_item_count('${c.item}')
      if P.cursor_stack.valid_for_read and P.cursor_stack.name == '${c.item}' then n = n + P.cursor_stack.count end
      return n`);
    return { ok: amountOk(n, c), actual: n };
  },
  async entity_inventory(ctx, c) {
    const h = resolveHandle(c.entity, ctx);
    const n = await ctx.lua(`
      local e = P.surface.find_entities_filtered{position = ${luaPos(h.position)}, radius = 0.3, name = '${h.name}'}[1]
      if not e then return nil end
      return ${roleLua(String(c.role))}.get_item_count('${c.item}')`);
    return n === null || n === undefined ? { ok: false, actual: 'entity gone' } : { ok: amountOk(n, c), actual: n };
  },
  /** How many entities of a name stand within a radius of a point (the agent built them, so there is no handle). */
  async entity_near(ctx, c) {
    const at = resolvePos(c.at, ctx);
    const n = await ctx.lua(`return P.surface.count_entities_filtered{position = ${luaPos(at)}, radius = ${Number(c.radius)}, name = '${c.entity}'}`);
    return { ok: amountOk(n, c), actual: n };
  },
  /** The same, summed over the item count of one inventory role of those entities. */
  async entity_near_inventory(ctx, c) {
    const at = resolvePos(c.at, ctx);
    const n = await ctx.lua(`local e = P.surface.find_entities_filtered{position = ${luaPos(at)}, radius = ${Number(c.radius)}, name = '${c.entity}'}
      local n = 0
      for _, e in ipairs(e) do n = n + ${roleLua(String(c.role))}.get_item_count('${c.item}') end
      return n`);
    return { ok: amountOk(n, c), actual: n };
  },
  async player_near(ctx, c) {
    const at = resolvePos(c.at, ctx);
    const d = await ctx.lua(`return math.sqrt((P.position.x - ${at.x}) ^ 2 + (P.position.y - ${at.y}) ^ 2)`);
    return { ok: d <= Number(c.radius), actual: Math.round(d * 100) / 100 };
  },
  async no_gui_open(ctx) {
    const g = await ctx.lua('return {P.opened_gui_type, P.opened ~= nil}');
    return { ok: g[0] === 0 && !g[1], actual: g };
  },
  /** The server's view of the character: no walking state a held key would leave behind (given a moment to settle). */
  async not_walking(ctx) {
    const w = await ctx.lua('return P.walking_state.walking');
    return { ok: w === false, actual: w };
  },
  /** Nothing the player's own input tracking says is down (the server cannot see held keys). */
  async no_input_held(ctx) {
    const p = ctx.p as unknown as { heldKeys?: Set<string>; heldButtons?: Set<number> } | undefined;
    const held = [...(p?.heldKeys ?? []), ...(p?.heldButtons ?? [])];
    return { ok: held.length === 0, actual: held };
  },
};
