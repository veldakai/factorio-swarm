// The base_layout tool: a ready base on the ground (rig/data/bases), group by group (rig/src/routines/base-layout.ts).
import { baseLayout, BASE_LAYOUT, BASE_SECONDS, type Part } from '../../rig/src/routines/base-layout.ts';
import { baseNames, readBase } from '../../rig/src/routines/base-plan.ts';
import { DEADLINE_MARGIN_SECONDS, type Tool, type ToolResult } from './tools.ts';
import { baseHands, sizeOf, type GuardedHands } from './hands-guard.ts';

const text = (v: unknown): string => String(v ?? '').trim();
/** The ground of a part as the guarded hands judge it when they place it, and all of what it covers. */
const groundOf = (p: Part) => {
  const r = sizeOf(p.name) / 2 + 0.5, { left_top: a, right_bottom: b } = p.box;
  return { x1: Math.min(p.position.x - r, a.x), y1: Math.min(p.position.y - r, a.y), x2: Math.max(p.position.x + r, b.x), y2: Math.max(p.position.y + r, b.y) };
};
export const baseTool = (watch: Tool['watch'], build: typeof baseLayout = baseLayout): Tool => ({
  name: 'base_layout',
  description:
    'Build a known, tested base from a ready layout, on its own planet only, group by group, in a few calls; you type no rows. group "" lists stages and groups: what for, the rule for their place, parts, what your bag lacks, which of two groups that replace each other to build, and the cargo of each trip. ' +
    'find true: up to 3 places for the group near x, y, from the charted map, best first, outside claims of others. Else it checks the group at x, y (cliffs, lava, ore, rocks, what stands, uncharted land, demolisher areas, claims of others); dry_run false also builds it: ' +
    'mines rocks and trees in the way, places what the bag has with recipes, directions and filters. The same call again goes on; missing names what you lack. ' +
    'lines are the ends of the belts and pipes to other groups, for route_belt and route_pipe. Order and hand work: playbook vulcanus-base.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['layout', 'stage', 'group', 'x', 'y', 'find', 'dry_run'], // required: the registry has no optional parameters left
    properties: {
      layout: { type: 'string', description: `Name of the base: ${baseNames().join(', ')}. Empty: the one base of the planet you stand on.` },
      stage: { type: 'string', description: 'Stage letter, e.g. A. Empty: all (list), or the one that has the group. With an empty group it checks that stage once a group of it has a place.' },
      group: { type: 'string', description: 'Group name as listed. Empty: the list; with a stage of which a group has a place: the check of that stage (what stands, power, lines, idle machines, what to do next).' },
      x: { type: 'number', description: 'World x of the anchor (find: of the point to search near). x 0 and y 0: the place this anchor has already; find: where you stand.' },
      y: { type: 'number', description: 'World y of it.' },
      find: { type: 'boolean', description: 'true: only propose places.' },
      dry_run: { type: 'boolean', description: 'true: only check, build nothing.' },
    },
  },
  routine: { name: BASE_LAYOUT.name, version: BASE_LAYOUT.version },
  effect: 'global', // each placement is judged by the guarded hands below
  watch,
  deadlineSeconds: () => BASE_SECONDS + DEADLINE_MARGIN_SECONDS,
  async run(h, i, ctx) {
    const layout = text(i.layout);
    let planet: string | undefined;
    if (!layout) {
      try { const s = await h.self(); planet = s.body_surface ?? s.surface; } catch (e) { return { ok: false, reason: `could not read which planet you stand on, name a layout: ${baseNames().join(', ')} (${(e as Error).message})` }; }
    }
    const base = readBase(layout, undefined, planet);
    if ('error' in base) return { ok: false, reason: base.error };
    const x = Number(i.x), y = Number(i.y), { claimOn, closed } = h as Partial<GuardedHands>; // a run without a board has none
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'x and y must be numbers (0 and 0: the place this anchor has already)' };
    try {
      return await build(baseHands(h), {
        base, stage: text(i.stage), group: text(i.group), ...(x || y ? { at: { x, y } } : {}), find: i.find === true, dryRun: i.dry_run !== false,
        ...(claimOn ? { claimed: (parts: Part[]) => claimOn(parts.map(groundOf)) } : {}),
        ...(closed ? { closed: async () => (await closed()).map((r) => ({ left_top: { x: r.x1, y: r.y1 }, right_bottom: { x: r.x2, y: r.y2 } })) } : {}), ...(ctx?.signal ? { signal: ctx.signal } : {}),
      }) as unknown as ToolResult;
    } finally {
      if (i.dry_run === false && i.find !== true && text(i.group)) { for (const k of ['inventory', 'around', 'at']) h.looks.changed(k); h.looks.memory?.invalidate('byhand'); }
    }
  },
});
