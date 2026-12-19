// What a case run carries between its setup, call and checks: the operator's Lua channel, the anchor,
// named handles, and the result of the call. Positions in case files are relative to the anchor.
import type { Player } from '../player.ts';

export type Pos = { x: number; y: number };
export type Handle = { name: string; position: Pos };
export type Ctx = {
  player: string;
  /** Server-side Lua with `P` = the player; the snippet returns one value, sent back as JSON. Operator only. */
  lua: (code: string) => Promise<any>;
  anchor: Pos;
  handles: Map<string, Handle>;
  /** What the primitive returned (undefined before the call). */
  result?: { ok: boolean; reason?: string; [k: string]: unknown };
  /** The player object, for what only the client side knows (held keys). Absent in unit tests. */
  p?: Player;
};

/** [dx, dy] from the anchor, or "@handle": a position. */
export function resolvePos(spec: unknown, ctx: Ctx): Pos {
  if (Array.isArray(spec)) return { x: ctx.anchor.x + Number(spec[0]), y: ctx.anchor.y + Number(spec[1]) };
  if (typeof spec === 'string') {
    if (spec === '@anchor') return ctx.anchor;
    const h = ctx.handles.get(spec);
    if (h) return h.position;
  }
  throw new Error('cannot resolve position ' + JSON.stringify(spec));
}

export function resolveHandle(spec: unknown, ctx: Ctx): Handle {
  const h = typeof spec === 'string' ? ctx.handles.get(spec) : undefined;
  if (!h) throw new Error('unknown handle ' + JSON.stringify(spec));
  return h;
}

/** Lua table literal for a position. */
export const luaPos = (p: Pos): string => `{${p.x}, ${p.y}}`;
