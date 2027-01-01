// The area_status tool: the map opened and panned to a production area, what stands still there and why (rig/src/area-status.ts),
// remembered for half a minute.
import { readAreaStatus, MAX_SIDE, type AreaStatus } from '../../rig/src/area-status.ts';
import type { Looks } from '../../rig/src/looks.ts';
import { clipBox } from '../../rig/src/shore.ts';
import { tick, type Box } from '../../rig/src/senses.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

/** How long an answer is given again without opening the map (game ticks: 30 s, a status moves fast). */
export const REMEMBER_TICKS = 1800;

type Kept = AreaStatus & { box: Box; partial: boolean };

function out(v: Kept, age: number, remembered: boolean): ToolResult {
  const { left_top: a, right_bottom: z } = v.box;
  return {
    ok: true, planet: v.planet, seen_area: { x1: Math.round(a.x), y1: Math.round(a.y), x2: Math.round(z.x), y2: Math.round(z.y) },
    machines: Object.fromEntries(v.kinds.map((k) => [k.name, {
      working: k.working, stand_still: k.still, ...(k.low_power ? { of_working_on_low_power: k.low_power } : {}),
      ...(k.still ? { why: Object.fromEntries(Object.entries(k.why).map(([s, r]) => [s, { count: r.n, at: r.at.map((p) => `${p.x}, ${p.y}`) }])) } : {}),
    }])),
    ...(v.kinds.length ? {} : { note: v.hidden ? 'no machine of yours shows live here' : `no machine of yours in ${v.uncharted ? 'the charted part of ' : ''}this area` }),
    ...(v.hidden ? { not_in_sight: `${v.hidden} machines are on the map but no radar or character sees them: their status is not shown` } : {}),
    ...(v.uncharted ? { not_charted: `part of this area is not charted (chunks: ${v.uncharted}): what stands there is not shown` } : {}),
    ...(v.partial ? { warning: 'the map did not show the whole area: only seen_area was read' } : {}),
    age_ticks: age, remembered,
  };
}

export const areaStatusTool = (read: typeof readAreaStatus = readAreaStatus): Tool => ({
  name: 'area_status',
  description:
    'Open the map over a production area of the planet you are on and read, as its icons show, for each kind of machine (assemblers, furnaces, foundries, recyclers, biochambers, ' +
    'electromagnetic, cryogenic and chemical plants, refineries, mining drills, labs, inserters) how many work and how many stand still, and why: no ingredients, output full, ' +
    `no power, no recipe, frozen, no fuel, missing resource, waiting for space, with up to five positions each. At most ${MAX_SIDE} by ${MAX_SIDE} tiles. ` +
    'Use it to find the dead part of a block before opening or hovering machines one by one. Machines out of sight are only counted.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2', 'refresh'],
    properties: {
      x1: { type: 'number', description: 'West edge, world tiles.' }, y1: { type: 'number', description: 'North edge, world tiles.' },
      x2: { type: 'number', description: 'East edge, world tiles.' }, y2: { type: 'number', description: 'South edge, world tiles.' },
      refresh: zeroWhenMissing({ type: 'boolean', description: 'true: look again, not the remembered answer.' }),
    },
  },
  effect: 'read',
  async run(h, i): Promise<ToolResult> {
    const n = i as Record<string, number>;
    const box: Box = { left_top: { x: Math.min(n.x1!, n.x2!), y: Math.min(n.y1!, n.y2!) }, right_bottom: { x: Math.max(n.x1!, n.x2!), y: Math.max(n.y1!, n.y2!) } };
    const w = box.right_bottom.x - box.left_top.x, t = box.right_bottom.y - box.left_top.y;
    if (!(w > 0 && t > 0)) return { ok: false, reason: 'the area is empty: give two opposite corners' };
    if (w > MAX_SIDE || t > MAX_SIDE) return { ok: false, reason: `the area is ${Math.round(w)} by ${Math.round(t)} tiles: at most ${MAX_SIDE} by ${MAX_SIDE}, ask for it in parts` };
    const looks = h.looks as unknown as Looks; // the sense needs the bridge; it only reads
    const key = [box.left_top.x, box.left_top.y, box.right_bottom.x, box.right_bottom.y].join(',');
    try {
      const now = { tick: await tick(looks.p.bridge), wall: Date.now() };
      const old = looks.memory.recall<Kept>('area_status', key, now);
      if (i.refresh !== true && old && !old.invalid && old.ageTicks <= REMEMBER_TICKS) return out(old.value, old.ageTicks, true);
      const shown = await looks.map(box, { refresh: true, keepOpen: true });
      if (!shown.ok) return shown;
      const part = clipBox(box, shown.value.rect); // read only what the map showed
      if (!part) return { ok: false, reason: 'the map did not come to the area' };
      const partial = part.left_top.x !== box.left_top.x || part.left_top.y !== box.left_top.y || part.right_bottom.x !== box.right_bottom.x || part.right_bottom.y !== box.right_bottom.y;
      const v: Kept = { ...await read(looks.p.bridge, looks.p.name, part), box: part, partial };
      looks.memory.remember('area_status', key, v, now);
      return out(v, 0, false);
    } catch (e) {
      return { ok: false, reason: `could not read the area: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      await h.closeMap().catch(() => {});
    }
  },
});
