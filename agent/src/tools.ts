// The tools a model can call: the motor primitives and senses of the rig, described for the model.
// Add a tool by writing one Tool and registering it; the loop and the model code do not change.
import type { Player } from '../../rig/src/player.ts';

/** What tools may touch: the part of Player they use. The real Player satisfies it; tests pass a fake. */
export type Hands = Pick<Player, 'self' | 'nearby' | 'walkTo' | 'mine' | 'pickItem' | 'place' | 'craft' | 'chat' | 'openMap' | 'closeMap' | 'closeGui' | 'releaseAll'> & {
  /** Releases every key and mouse button held. The loop calls it when it abandons a primitive. Player gets it from its owner. */
  releaseAll?(): Promise<unknown>;
};

/** The primitives' result shape: {ok: true, ...} or {ok: false, reason, ...}. */
export type ToolResult = { ok: true; [k: string]: unknown } | { ok: false; reason: string; [k: string]: unknown };

type Prop = {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  items?: { type: 'string' };
};
export type Schema = { type: 'object'; properties: Record<string, Prop>; required: string[]; additionalProperties: false };

export type Tool = {
  name: string;
  /** For the model: what it does in the game, when to use it, what comes back. */
  description: string;
  input_schema: Schema;
  run(hands: Hands, input: Record<string, unknown>): Promise<ToolResult>;
};

/** Checks input against the schema subset we use. Returns a one-line problem, or null. */
export function validateInput(schema: Schema, input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'arguments must be an object';
  const o = input as Record<string, unknown>;
  for (const k of schema.required) if (!(k in o)) return `missing "${k}"`;
  for (const [k, v] of Object.entries(o)) {
    const p = schema.properties[k];
    if (!p) return `unknown argument "${k}"`;
    if (p.type === 'array') {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return `"${k}" must be a list of strings`;
      continue;
    }
    if (p.type === 'integer' ? !Number.isInteger(v) : typeof v !== p.type) return `"${k}" must be ${p.type === 'integer' ? 'an integer' : 'a ' + p.type}`;
    if (p.type === 'number' && !Number.isFinite(v)) return `"${k}" must be finite`;
    if (p.enum && !p.enum.includes(v as string)) return `"${k}" must be one of ${p.enum.join(', ')}`;
    if (typeof v === 'number' && ((p.minimum !== undefined && v < p.minimum) || (p.maximum !== undefined && v > p.maximum))) return `"${k}" is out of range`;
  }
  return null;
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  add(...tools: Tool[]): this {
    for (const t of tools) {
      if (this.tools.has(t.name)) throw new Error(`tool ${t.name} is already registered`);
      this.tools.set(t.name, t);
    }
    return this;
  }
  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }
  /** In registration order: a stable order keeps the model's cached prefix valid. */
  specs() {
    return [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as unknown as Record<string, unknown> }));
  }
}

const schema = (properties: Schema['properties'], required: string[] = Object.keys(properties)): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false });
const NONE = schema({});
const x = { type: 'number', description: 'World x coordinate in tiles (east is larger).' } as const;
const y = { type: 'number', description: 'World y coordinate in tiles (south is larger).' } as const;
const round = (n: number) => Math.round(n * 10) / 10;

/** Counts by name, most numerous first, at most `max` names; the rest are summed into other. */
function countBy<T>(list: T[], key: (t: T) => string, weight: (t: T) => number = () => 1, max = 20) {
  const m = new Map<string, number>();
  for (const t of list) m.set(key(t), (m.get(key(t)) ?? 0) + weight(t));
  const sorted = [...m].sort((a, b) => b[1] - a[1]);
  const counts = Object.fromEntries(sorted.slice(0, max));
  const other = sorted.slice(max).reduce((a, [, n]) => a + n, 0);
  return other ? { counts, other } : { counts };
}

// The sense returns at most this many entities; asking for more than we show tells the model how many were left out.
const NEARBY_FETCH = 200;

export const selfState: Tool = {
  name: 'self_state',
  description:
    'Look at yourself: position, what is in your inventory and hands, what you are selected on under the cursor, any open window, ' +
    'items being crafted, current research, health and your reach distances. Use it to check the result of any action. ' +
    'Returns one object; "opened" is "none" when no window is open, and "render_mode" is "game" in the normal view.',
  input_schema: NONE,
  async run(h) {
    const s = await h.self();
    // Inventory is summed by item name (largest first, 30 names at most); the crafting queue shows its first 10 entries.
    const inv = countBy(s.inventory, (i) => i.name, (i) => i.count, 30);
    return {
      ok: true, position: s.position, surface: s.surface, tick: s.tick, render_mode: s.render_mode, opened: s.opened, health: s.health,
      cursor: s.cursor, selected: s.selected, walking: s.walking.walking, mining: s.mining, reach: s.reach,
      inventory: inv.counts, ...(inv.other ? { inventory_other_items: inv.other } : {}),
      crafting: s.crafting.slice(0, 10), crafting_omitted: Math.max(0, s.crafting.length - 10), research: s.research,
    };
  },
};

export const nearbyEntities: Tool = {
  name: 'nearby_entities',
  description:
    'Look around: list entities (buildings, trees, rocks, ore tiles) near you that you have seen, nearest first. ' +
    'Use it to find what to mine, walk to or build next to, and to confirm something was built. Each entry has name, type, ' +
    'position, distance in tiles, and the amount for ore. Filter by name or type to keep the list short.',
  input_schema: schema({
    radius: { type: 'number', description: 'Search radius in tiles around you. Default 20.', minimum: 1, maximum: 64 },
    limit: { type: 'integer', description: 'Most entries to list, nearest first. Default 20. The reply also counts everything found by name.', minimum: 1, maximum: 50 },
    names: { type: 'array', items: { type: 'string' }, description: 'Only these entity names, for example ["iron-ore"].' },
    types: { type: 'array', items: { type: 'string' }, description: 'Only these entity types, for example ["tree"].' },
    resources: { type: 'boolean', description: 'Include ore tiles. Default true.' },
  }, []),
  async run(h, i) {
    const limit = (i.limit as number | undefined) ?? 20;
    const all = await h.nearby((i.radius as number | undefined) ?? 20, {
      limit: NEARBY_FETCH, names: i.names as string[] | undefined, types: i.types as string[] | undefined,
      resources: i.resources as boolean | undefined,
    });
    const list = all.slice(0, limit);
    return {
      ok: true, found: all.length, ...(all.length >= NEARBY_FETCH ? { found_is_a_minimum: true } : {}), shown: list.length, omitted: all.length - list.length,
      ...countBy(all, (e) => e.name), entities: list.map((e) => ({ name: e.name, type: e.type, position: { x: round(e.position.x), y: round(e.position.y) }, distance: round(e.dist), ...(e.amount !== undefined ? { amount: e.amount } : {}) })) };
  },
};

export const walkTo: Tool = {
  name: 'walk_to',
  description:
    'Walk to a world position by holding the movement keys, going around obstacles it can see. Takes a few seconds to a minute. ' +
    'Returns your final position. It fails with a reason such as "stuck", "no path" or "timeout"; then look around and pick another route or target.',
  input_schema: schema({ x, y, tolerance: { type: 'number', description: 'Stop when this close, in tiles. Default 0.5.', minimum: 0.3, maximum: 20 } }, ['x', 'y']),
  run: (h, i) => h.walkTo({ x: i.x as number, y: i.y as number }, i.tolerance as number | undefined),
};

export const mine: Tool = {
  name: 'mine',
  description:
    'Mine one thing by hand (a tree, rock, ore tile or building), walking into reach first. Give the name and position as listed by nearby_entities. ' +
    'Returns what was added to your inventory. Fails with "not found", "out of reach" or "timeout". Ore tiles stay after mining; trees and rocks vanish.',
  input_schema: schema({ name: { type: 'string', description: 'Entity name, for example "iron-ore" or "tree-01".' }, x, y }),
  run: (h, i) => h.mine({ name: i.name as string, position: { x: i.x as number, y: i.y as number } }),
};

export const pickItem: Tool = {
  name: 'pick_item',
  description:
    'Take a whole stack of an item from your inventory into your hand (opens the character screen and clicks the slot). ' +
    'Use it before placing by hand, or to check an item is really in your inventory. Fails with "not in inventory".',
  input_schema: schema({ item: { type: 'string', description: 'Item name, for example "stone-furnace".' } }),
  run: (h, i) => h.pickItem(i.item as string),
};

export const place: Tool = {
  name: 'place',
  description:
    'Build an item from your inventory at a world position: walks into reach, picks the item, closes windows and clicks the spot. ' +
    'Returns the new entity once it is visible there. Fails with "item cannot be placed", "not in inventory" or "not placed (blocked or out of reach)".',
  input_schema: schema({ item: { type: 'string', description: 'Item name, for example "burner-mining-drill".' }, x, y }),
  run: (h, i) => h.place(i.item as string, { x: i.x as number, y: i.y as number }),
};

export const craft: Tool = {
  name: 'craft',
  description:
    'Hand-craft an item from your inventory (opens the character screen, searches the recipe and clicks it). Crafting continues in the background; ' +
    'check self_state "crafting" and "inventory" to see when it is finished. Fails with "unknown recipe", "recipe not researched" or "missing ingredients".',
  input_schema: schema({ recipe: { type: 'string', description: 'Recipe name, for example "iron-gear-wheel".' }, count: { type: 'integer', description: 'How many. Default 1.', minimum: 1, maximum: 100 } }, ['recipe']),
  run: (h, i) => h.craft(i.recipe as string, i.count as number | undefined),
};

export const chat: Tool = {
  name: 'chat',
  description: 'Say something in the game chat, which every player on the server reads. Use it to answer a player or report progress, briefly.',
  input_schema: schema({ text: { type: 'string', description: 'The message.' } }),
  run: (h, i) => h.chat(i.text as string),
};

export const openMap: Tool = {
  name: 'open_map',
  description: 'Open the map view (the M key). Returns the render mode. Use it to look at the wider area; close it again before walking or building.',
  input_schema: NONE,
  run: (h) => h.openMap(),
};

export const closeMap: Tool = {
  name: 'close_map',
  description: 'Go back from the map view to the normal game view. Walking, mining and building need the normal view.',
  input_schema: NONE,
  run: (h) => h.closeMap(),
};

export const closeGui: Tool = {
  name: 'close_gui',
  description: 'Close whatever window is open (inventory, a machine). Fails with "gui still open" if it would not close.',
  input_schema: NONE,
  run: (h) => h.closeGui(),
};

/** The first tool set. Looks and machine tools get added here as they arrive. */
export function defaultTools(): ToolRegistry {
  return new ToolRegistry().add(selfState, nearbyEntities, walkTo, mine, pickItem, place, craft, chat, openMap, closeMap, closeGui);
}
