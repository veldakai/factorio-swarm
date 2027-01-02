// A call that names a thing a little beside it ("wooden-chest at -18, 96" for one at -18.5, 96.5) finds that thing.
// The point is looked at first as given; only when nothing of that name stands there, the one of that name close by is taken.
// A chest named as another kind of chest ("wooden-chest" for the iron one that stands exactly there) is that chest.
import type { Entity } from '../../rig/src/senses.ts';
import type { Tool } from './tools.ts';

/** How far (tiles, from the point to the thing's box) a thing of the named kind is still the one meant. */
export const NEAR_TILES = 1.5;

/** The tools that take name plus x and y of one thing. */
const TOOLS = new Set(['look_at', 'open_entity', 'take_from', 'insert_into', 'put_in_slot', 'pick_from_slot']);
/** These change the thing itself, and what stands beside may be another of a row: never redirected, the failure names what is near. */
const NAME_ONLY = new Set(['rotate', 'pick_up_entity']);
/** Chests of all kinds are used alike. */
const CHEST = /-chest$/;
/** As close as this to its box, the point names the thing itself. */
const EXACT_TILES = 0.1;

/** What is worth naming when it stands where another thing was asked for: containers and machines. */
const MACHINES = new Set(['container', 'logistic-container', 'furnace', 'assembling-machine', 'mining-drill', 'boiler', 'generator', 'lab', 'inserter',
  'ammo-turret', 'electric-turret', 'offshore-pump', 'rocket-silo', 'electric-pole']);

type Point = { x: number; y: number };
type Seen = Pick<Entity, 'name' | 'type' | 'position'>;
const where = (p: Point) => `${p.x}, ${p.y}`;

/** How far round the asked point an empty look_at names what does stand there, and how many of them at most. */
export const EMPTY_TILES = 5;
export const EMPTY_LIST = 5;
/** Not what anybody aims at: people and robots pass by. */
const PASSING = new Set(['resource', 'character', 'construction-robot', 'logistic-robot']);

/** Given the things of the named kind within NEAR_TILES: the one meant, or why none is chosen. Null: none near. */
export function pickNear(name: string, asked: Point, near: Seen[]): { at: Point } | { reason: string } | null {
  if (near.length === 0) return null;
  if (near.length === 1) return { at: near[0].position };
  return { reason: `${near.length} ${name} near ${where(asked)}, none exactly there: at ${near.map((e) => where(e.position)).join('; ')}. Call again with one of these positions` };
}

/** A failure for want of the thing gets what stands within NEAR_TILES of the point, with positions. The call is left as it is. */
function namingNear(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      const asked = { x: i.x as number, y: i.y as number };
      if (r.ok || !/^(not found|nothing there)$/.test(String(r.reason)) || !Number.isFinite(asked.x) || !Number.isFinite(asked.y)) return r;
      const near = (await h.nearby(NEAR_TILES, { center: asked, limit: 8 }).catch(() => []))
        .filter((e) => e.type !== 'resource' && e.type !== 'character');
      return near.length ? { ...r, reason: `${r.reason}: near ${where(asked)} stands ${near.map((e) => `${e.name} at ${where(e.position)}`).join('; ')}` } : r;
    },
  };
}

/** A name the game does not have ("chest") makes the sense itself fail: say so, and what does stand there. */
async function unknownName(h: Parameters<Tool['run']>[0], name: string, asked: Point): Promise<{ ok: false; reason: string }> {
  const seen = await h.nearby(NEAR_TILES, { center: asked, limit: 8 }).catch(() => null);
  const there = seen?.filter((e) => e.type !== 'resource' && e.type !== 'character').map((e) => `${e.ghost ? `ghost of ${e.ghost}` : e.name} at ${where(e.position)}`);
  const stands = !there ? 'what stands there could not be read' : there.length ? `near ${where(asked)} stands ${there.join('; ')}` : `nothing stands near ${where(asked)}`;
  return { ok: false, reason: `there is no entity called "${name}": ${stands}. Call again with one of these names` };
}

/**
 * A look_at that found nothing says what does stand round the point, nearest first, so that the next call can name it. A read of what
 * was just looked at, no gesture; a look that already says more than "nothing there" is left alone.
 */
function namingAround(tool: Tool): Tool {
  return {
    ...tool,
    async run(h, i, ctx) {
      const r = await tool.run(h, i, ctx);
      const asked = { x: i.x as number, y: i.y as number };
      if (r.ok || r.reason !== 'nothing there' || !Number.isFinite(asked.x) || !Number.isFinite(asked.y)) return r;
      let seen: Entity[];
      // The default limit (200): robots and characters passing by must not crowd out a chest that stands there.
      try { seen = await h.nearby(EMPTY_TILES, { center: asked, resources: false }); } catch { return r; }
      const list = seen.filter((e) => !PASSING.has(e.type)).slice(0, EMPTY_LIST).map((e) => `${e.ghost ? `ghost of ${e.ghost}` : e.name} at ${where(e.position)}`);
      return { ...r, reason: list.length ? `nothing there: near ${where(asked)} stands ${list.join('; ')}` : `nothing there: nothing stands within ${EMPTY_TILES} tiles of ${where(asked)}` };
    },
  };
}

/** Wraps a tool of TOOLS or NAME_ONLY (others are returned as they are). A sense that fails changes nothing: the tool then says what is wrong. */
export function nearTarget(tool: Tool): Tool {
  if (NAME_ONLY.has(tool.name)) return namingNear(tool);
  if (!TOOLS.has(tool.name)) return tool;
  const named: Tool = {
    ...tool,
    async run(h, i, ctx) {
      const name = i.name as string | undefined;
      const asked = { x: i.x as number, y: i.y as number };
      if (name === undefined || !Number.isFinite(asked.x) || !Number.isFinite(asked.y)) return tool.run(h, i, ctx);
      if (!name.trim()) return unknownName(h, name, asked);
      const around = (radius: number, names?: string[]) => h.nearby(radius, { center: asked, names, limit: 8 }).catch(() => null);
      let unknown = false;
      const here = await h.nearby(EXACT_TILES, { center: asked, names: [name], limit: 8 }).catch((e: unknown) => { unknown = /Unknown entity name/.test(String((e as Error)?.message ?? e)); return null; });
      if (unknown) return unknownName(h, name, asked);
      if (here && here.length === 0) {
        const chest = CHEST.test(name) ? (await around(EXACT_TILES))?.find((e) => CHEST.test(e.name)) : undefined;
        if (chest) {
          const r = await tool.run(h, { ...i, name: chest.name, ...chest.position }, ctx);
          return { ...r, near: `${chest.name} stands there, not ${name}` };
        }
        const picked = pickNear(name, asked, (await around(NEAR_TILES, [name])) ?? []);
        if (picked && 'reason' in picked) return { ok: false, reason: picked.reason };
        if (picked) {
          const r = await tool.run(h, { ...i, ...picked.at }, ctx);
          return { ...r, near: `took ${name} at ${where(picked.at)} (you said ${where(asked)})` };
        }
      }
      const r = await tool.run(h, i, ctx);
      if (r.ok || !/^(not found|nothing there)$/.test(String(r.reason)) || !here || here.length) return r;
      const other = (await around(EXACT_TILES))?.find((e) => MACHINES.has(e.type) && e.name !== name);
      return other ? { ...r, reason: `${r.reason}: ${other.name} here, not ${name} (at ${where(other.position)})` } : r;
    },
  };
  return tool.name === 'look_at' ? namingAround(named) : named;
}
