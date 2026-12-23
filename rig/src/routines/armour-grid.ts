// The equipment grid of the worn armour: what goes in by default, where each piece fits, and the gestures. The armour's window
// opens with a right click on the armour slot (bottom left of the screen); a piece is taken from the bag shown there and clicked
// into the grid, centred on the cursor. The grid is read only while that window is open: it says what the window shows.
import * as senses from '../senses.ts';
import { MAIN_SIZE, SLOTS, type Player } from '../player.ts';
import { MOUSE } from '../keys.ts';
import { centre, characterSlot, readTree } from '../layout.ts';
import type { Pos } from '../senses.ts';

/** Worst to best. */
export const ARMOURS = ['light-armor', 'heavy-armor', 'modular-armor', 'power-armor', 'power-armor-mk2', 'mech-armor'];
export const rank = (armour: string | null | undefined): number => ARMOURS.indexOf(armour ?? '');

export const SHIELD = 'energy-shield-equipment', PANEL = 'solar-panel-equipment', BATTERY = 'battery-equipment', LEGS = 'exoskeleton-equipment';
/** Width and height in the grid (2.1.25). */
const SIZE: Record<string, [number, number]> = { [SHIELD]: [2, 2], [PANEL]: [1, 1], [BATTERY]: [1, 2], [LEGS]: [2, 4] };
export const EQUIPMENT = Object.keys(SIZE);
export type Want = [item: string, count: number][];
const SMALL: Want = [[SHIELD, 2], [PANEL, 7], [BATTERY, 1]];
const LARGE: Want = [[SHIELD, 4], [PANEL, 12], [BATTERY, 2], [LEGS, 1]];
/** What belongs in the grid of this armour, first things first; undefined for armour without a grid. */
export const defaultGrid = (armour: string | null): Want | undefined => (rank(armour) < rank('modular-armor') ? undefined : armour === 'modular-armor' ? SMALL : LARGE);

export type Piece = { name: string; x: number; y: number; w: number; h: number };
export type Grid = { armour: string; width: number; height: number; /** Hit points the shields hold when full. */ shield: number; has: Piece[] };
export const inGrid = (g: Grid, item: string): number => g.has.filter((p) => p.name === item).length;

/**
 * Where one more piece fits, or undefined. Wide pieces go in from the top left, narrow ones from the bottom right, so the default set
 * fits in whatever order it arrives.
 */
export function freeSpot(g: Grid, item: string): Piece | undefined {
  const [w, h] = SIZE[item]!;
  const free = (x: number, y: number) => x >= 0 && y >= 0 && x + w <= g.width && y + h <= g.height
    && !g.has.some((p) => x < p.x + p.w && p.x < x + w && y < p.y + p.h && p.y < y + h);
  if (w > 1) { for (let y = 0; y <= g.height - h; y++) for (let x = 0; x <= g.width - w; x++) if (free(x, y)) return { name: item, x, y, w, h }; }
  else for (let x = g.width - w; x >= 0; x--) for (let y = g.height - h; y >= 0; y--) if (free(x, y)) return { name: item, x, y, w, h };
  return undefined;
}

export type GridHands = {
  /** Opens the window of the worn armour. */
  open(): Promise<{ ok: boolean; reason?: string }>;
  /** What the open window shows; null when it is not open. */
  read(): Promise<Grid | null>;
  /** Takes the stack of the item from the bag shown in that window into the hand. */
  take(item: string): Promise<{ ok: boolean; reason?: string }>;
  /** Screen point of the middle of a piece at its place in the grid, or null. */
  spot(g: Grid, p: Piece): Promise<Pos | null>;
};

export const GRID = `local P = game.get_player(A.player)
local c, o = P.character, P.opened
if not c or P.opened_gui_type ~= defines.gui_type.item or not o or o.object_name ~= 'LuaEquipmentGrid' then return 'null' end
local s = c.get_inventory(defines.inventory.character_armor)[1]
if not s.valid_for_read or s.grid ~= o then return 'null' end
local has = {}
for i, piece in ipairs(o.equipment) do has[i] = {name = piece.name, x = piece.position.x, y = piece.position.y, w = piece.shape.width, h = piece.shape.height} end
return helpers.table_to_json{armour = s.name, width = o.width, height = o.height, shield = o.max_shield, has = has}`;

export async function readGrid(h: Pick<Player, 'bridge' | 'name'>): Promise<Grid | null> {
  const g = await senses.query(h.bridge, GRID, { player: h.name });
  return g && { ...g, has: Array.isArray(g.has) ? g.has : [] }; // an empty Lua table comes as {}
}

export function gridHandsOf(h: Player, slot: () => Promise<Pos | null>): GridHands {
  const read = () => readGrid(h);
  return {
    read,
    async open() {
      if (await read()) return { ok: true };
      const c = await h.closeGui();
      if (!c.ok) return c;
      const at = await slot();
      if (!at) return { ok: false, reason: 'the armour slot was not found on the screen' };
      await h.click(at, MOUSE.right);
      return (await h.until(read, (g) => !!g, 2000)).held ? { ok: true } : { ok: false, reason: 'the window of the armour did not open' };
    },
    async take(item) {
      const slots: [number, string, number][] = await senses.query(h.bridge, SLOTS, { player: h.name });
      const n = slots.find(([, name]) => name === item)?.[0], size = Number(await senses.query(h.bridge, MAIN_SIZE, { player: h.name }));
      const t = n === undefined ? null : await readTree(h.bridge, h.window.pxPerPt), at = t && characterSlot(t, size, n!)?.at;
      if (!at) return { ok: false, reason: `${item} was not found in the bag beside the grid` };
      await h.click(at);
      const r = await h.until(() => h.self(), (s) => !!s.cursor, 800);
      return r.value.cursor?.name === item ? { ok: true } : { ok: false, reason: `could not take ${item} into the hand` };
    },
    async spot(g, p) {
      const w = (await readTree(h.bridge, h.window.pxPerPt))?.widgets.find((x) => x.cls === 'EquipmentGridGuiHolder');
      if (!w?.clip) return null;
      const cw = w.rect.w / g.width, ch = w.rect.h / g.height;
      return centre({ x: w.rect.x + p.x * cw, y: w.rect.y + p.y * ch, w: p.w * cw, h: p.h * ch });
    },
  };
}
