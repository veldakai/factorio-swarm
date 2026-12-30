// The rail_bridge tool: a straight east-west elevated rail line between two shores (rig/src/routines/rail-bridge.ts).
import { railBridge, RAIL_BRIDGE, type RailHands } from '../../rig/src/routines/rail-bridge.ts';
import { CLICK_STEP, lineBox, lineOf } from '../../rig/src/rail-line.ts';
import { powerHands } from './hands-guard.ts';
import type { Tool, ToolResult } from './tools.ts';

const lineFor = (i: Record<string, unknown>) => lineOf({ x: Number(i.x), y: Number(i.y) }, { x: Number(i.to_x), y: Number(i.to_y) });

export const railTool = (watch: Tool['watch'], build: typeof railBridge = railBridge): Tool => ({
  name: 'rail_bridge',
  description:
    'Build one straight east-west elevated rail line across shallow oil between two shores, or finish one: a rail-ramp at each end and elevated rail between. ' +
    'x, y and to_x, to_y are the two ramp centres (x even, y odd, same y); a ramp is 16 long, its outer end must be on land. No north-south, curves or deep oil. ' +
    'The bag needs rail, 2 rail-ramp and rail-support: dry_run true says how many and whether both ends are on land.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'to_x', 'to_y', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'One ramp centre x.' }, y: { type: 'number', description: 'One ramp centre y.' },
      to_x: { type: 'number', description: 'Other ramp centre x.' }, to_y: { type: 'number', description: 'Other ramp centre y.' },
      dry_run: { type: 'boolean', description: 'true: only look.' },
    },
  },
  routine: { name: RAIL_BRIDGE.name, version: RAIL_BRIDGE.version },
  effect: { cells: (i) => { const l = lineFor(i); return l.ok ? [lineBox(l.line)] : []; } },
  watch,
  deadlineSeconds: (i) => { const l = lineFor(i); return 180 + (l.ok ? Math.ceil((l.line.east - l.line.west) / CLICK_STEP) * 60 : 0); },
  async run(h, i) {
    const l = lineFor(i);
    if (!l.ok) return { ok: false, reason: l.reason };
    try {
      return await build(powerHands(h) as unknown as RailHands, l.line, { dryRun: String(i.dry_run) === 'true' }) as unknown as ToolResult;
    } finally {
      for (const k of ['inventory', 'at', 'map']) h.looks.changed(k);
    }
  },
});
