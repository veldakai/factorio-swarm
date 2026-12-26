// Artillery is always protected (owner): a poked nest sends a huge attack wave at the gun. artilleryCover judges the turrets round a gun;
// guardArtillery refuses shells for a gun that is not covered and warns where one is built. Turrets come from the laser-strike site read,
// taken with the map open on the gun. The time of day is not read (it shows only in a pole's window): the text says "by day".
import { readStrikeSite } from '../../rig/src/routines/laser-strike.ts';
import type { Looks } from '../../rig/src/looks.ts';
import { knownTo, seenSoFar } from '../../rig/src/threats.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { recallNests } from './threats-tool.ts';
import type { Tool, ToolResult } from './tools.ts';

/** A turret this near to the gun defends it: a laser reaches 24 tiles, so one at 30 still meets biters before they are at the gun. */
export const GUARD_TILES = 30;
/** On a side with a known nest the wave comes from there: the owner's eight. */
export const NEST_SIDE_TURRETS = 8;
/** Every other side too: biters walk round, and nests nobody has seen may lie there. */
export const OTHER_SIDE_TURRETS = 4;
/** The range of an artillery turret without range research: a nest this near is shelled, so it sends its biters. */
export const GUN_RANGE = 224;
const GUN = 'artillery-turret', SHELL = 'artillery-shell';

export const SIDES = ['north', 'east', 'south', 'west'] as const;
export type Side = (typeof SIDES)[number];
export type Cover = { protected: boolean; counts: Record<Side, number>; nestSides: Side[]; missing: Partial<Record<Side, number>> };

/** By the longer axis from the gun; on a diagonal east or west. */
const sideOf = (gun: Pos, p: Pos): Side => {
  const dx = p.x - gun.x, dy = p.y - gun.y;
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'east' : 'west') : dy < 0 ? 'north' : 'south';
};
const near = (a: Pos, b: Pos, tiles: number): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= tiles;

/** turrets: only those that can fire now. dark: night at the very first shell. */
export function artilleryCover(gun: Pos, turrets: Pos[], nests: Pos[], dark = false): Cover {
  const counts: Record<Side, number> = { north: 0, east: 0, south: 0, west: 0 };
  for (const t of turrets) if (near(gun, t, GUARD_TILES)) counts[sideOf(gun, t)]++;
  const threat = new Set(nests.filter((n) => near(gun, n, GUN_RANGE)).map((n) => sideOf(gun, n)));
  const missing: Partial<Record<Side, number>> = {};
  for (const s of SIDES) {
    const lacks = (threat.has(s) ? NEST_SIDE_TURRETS : OTHER_SIDE_TURRETS) - counts[s];
    if (lacks > 0) missing[s] = lacks;
  }
  return { protected: !dark && !Object.keys(missing).length, counts, nestSides: SIDES.filter((s) => threat.has(s)), missing };
}

/** The numbers in words: what stands, where the nests are, what is lacking. */
export function coverText(gun: Pos, c: Cover): string {
  const lacks = SIDES.filter((s) => c.missing[s]).map((s) => `${c.missing[s]} more ${s}`).join(', ');
  return `the artillery at ${Math.round(gun.x)}, ${Math.round(gun.y)} is not protected: working turrets within ${GUARD_TILES} tiles ${SIDES.map((s) => `${s} ${c.counts[s]}`).join(', ')}; ` +
    `nests ${c.nestSides.length ? c.nestSides.join(' and ') : 'none known'}; needed ${lacks || 'daylight'}`;
}

type Hands = Parameters<Tool['run']>[0];
export type Around = { turrets: Pos[]; nests: Pos[] };
export type ReadAround = (h: Hands, gun: Pos) => Promise<Around>;

/** The map opened on the gun: the turrets that can fire, and every nest and worm known, by sight or from before. Throws when unreadable. */
export const readAround: ReadAround = async (h, gun) => {
  const looks = h.looks as unknown as Looks;
  const shown = await looks.map({ left_top: { x: gun.x - GUARD_TILES, y: gun.y - GUARD_TILES }, right_bottom: { x: gun.x + GUARD_TILES, y: gun.y + GUARD_TILES } }, { refresh: true, keepOpen: true });
  try {
    if (!shown.ok) throw new Error(shown.reason);
    const site = await readStrikeSite({ bridge: looks.p.bridge, name: looks.p.name }, gun);
    recallNests(looks);
    const told = ((await knownTo(looks.p.bridge)?.dangers()) ?? []).filter((n) => !n.died && n.worm !== undefined);
    return { turrets: [...site.lasers.filter((l) => l.on), ...site.turrets], nests: [...site.foes, ...told, ...seenSoFar(looks.p.bridge)] };
  } finally {
    await h.closeMap().catch(() => {});
  }
};

type Judged = { cover: Cover; gun: Pos } | { unread: string } | undefined;
/** The first of these guns that is not protected; undefined: all are. */
async function judge(h: Hands, guns: Pos[], read: ReadAround): Promise<Judged> {
  try {
    for (const gun of guns) {
      const { turrets, nests } = await read(h, gun);
      const cover = artilleryCover(gun, turrets, nests);
      if (!cover.protected) return { cover, gun };
    }
    return undefined;
  } catch (e) {
    return { unread: `the turrets round the artillery could not be read (${e instanceof Error ? e.message : String(e)}): look before any shell goes in, ${NEST_SIDE_TURRETS} turrets on each side with nests, ${OTHER_SIDE_TURRETS} on each other` };
  }
}

const NEXT = 'substation there first, then lasers, repair-pack in the robot network';

/** The guns a call is about: insert_into's first and further ones, the rows of robot_build, the place of place, the chest of chest_request. */
function gunsOf(name: string, i: Record<string, unknown>): Pos[] {
  const at = (x: unknown, y: unknown): Pos[] => (Number.isFinite(Number(x)) && Number.isFinite(Number(y)) ? [{ x: Number(x), y: Number(y) }] : []);
  if (name === 'insert_into') {
    if (i.name !== GUN || i.item !== SHELL) return [];
    return [...at(i.x, i.y), ...(Array.isArray(i.also) ? i.also : []).flatMap((s) => { const [x, y] = String(s).split(','); return at(x, y); })];
  }
  if (name === 'chest_request') return String(i.item).trim() === SHELL && Number(i.count) > 0 ? at(i.x, i.y) : [];
  if (name === 'place') return i.item === GUN ? at(i.x, i.y) : [];
  if (name !== 'robot_build') return [];
  let rows: unknown = i.entities;
  try { if (typeof rows === 'string') rows = JSON.parse(rows); } catch { return []; }
  return (Array.isArray(rows) ? rows : []).flatMap((r: { name?: unknown; x?: unknown; y?: unknown }) => (r?.name === GUN ? at(r.x, r.y) : []));
}

/**
 * insert_into refuses shells for a gun that is not protected; place, robot_build and chest_request only warn (a gun without shells does no
 * harm; which gun a chest feeds is not read, so the turrets round the chest are counted). A failed read warns and refuses nothing.
 */
export function guardArtillery(tool: Tool, read: ReadAround = readAround): Tool {
  if (!['insert_into', 'chest_request', 'place', 'robot_build'].includes(tool.name)) return tool;
  return {
    ...tool,
    async run(h, i, ctx): Promise<ToolResult> {
      const guns = gunsOf(tool.name, i);
      if (!guns.length) return tool.run(h, i, ctx);
      const found = await judge(h, guns, read);
      if (found && 'cover' in found && tool.name === 'insert_into') {
        return { ok: false, reason: `no shells put in: ${coverText(found.gun, found.cover)}. Next: ${NEXT}, then the same call again, by day` };
      }
      const r = await tool.run(h, i, ctx);
      const warning = !found ? (tool.name === 'insert_into' ? 'time of day not checked: the first shells go in by day' : undefined)
        : 'unread' in found ? found.unread : `${coverText(found.gun, found.cover)}. No shells before that: ${NEXT}`;
      return warning ? { ...r, artillery: warning } : r;
    },
  };
}
