// The agents' side of rig/src/feed-chest.ts: the parameter that lets a foreign item into a chest that feeds a line on purpose, and the
// line that says which foreign item or which standing inserter holds up a machine that stands still.
import type { Bridge } from '../../rig/src/bridge.ts';
import { feedBack, heldUpLines, type Screen } from '../../rig/src/feed-chest.ts';
import type { Box, Hovered } from '../../rig/src/senses.ts';
import type { Hands, Tool } from './tools.ts';

const mixed = { type: 'boolean', description: 'false mostly. A chest that an inserter empties onto a line or into a machine takes no item that nothing there uses (it would block the feed); true: put it in all the same, for a mixed feed on purpose.' } as const;

/** insert_into with the parameter mixed. */
export const mixedFeed = (tool: Tool): Tool => ({
  ...tool,
  input_schema: { ...tool.input_schema, properties: { ...tool.input_schema.properties, mixed }, required: [...tool.input_schema.required, 'mixed'] },
  run(h, i, ctx) {
    const { mixed: asked, ...rest } = i;
    if (asked !== true || !/chest$/.test(String(i.name))) return tool.run(h, rest, ctx);
    const own: Hands = Object.create(h, {
      insertInto: { value: (e: any, item: string, count?: number, opts = {}) => h.insertInto(e, item, count, { ...opts, mixed: true }) },
    });
    return tool.run(own, rest, ctx);
  },
});

const WAITS = new Set(['no_fuel', 'no_ingredients', 'item_ingredient_shortage', 'missing_science_packs', 'no_ammo']);

/** What holds up the machine just hovered, when a foreign item stands on its feed or an inserter that feeds it stands. area: it was hovered on the map, which showed this. */
export async function heldUp(h: Hands, m: Hovered, area?: Box): Promise<string | undefined> {
  if (!WAITS.has(m.status ?? '')) return undefined;
  const eyes = (h.looks as unknown as { p?: { bridge?: Bridge; name?: string; window?: Screen } }).p;
  if (!eyes?.bridge || !eyes.name || !(area || eyes.window)) return undefined;
  try {
    const back = await feedBack(eyes.bridge, eyes.name, area ? { box: area } : { at: m.position, screen: eyes.window! });
    if (area) back.machines = back.machines.filter((x) => Math.hypot(x.x - m.position.x, x.y - m.position.y) < 0.5); // the box holds others too
    return heldUpLines(back, 3).join(' ') || undefined;
  } catch (e) { return `what feeds it could not be read: ${(e as Error).message.slice(0, 120)}`; }
}
