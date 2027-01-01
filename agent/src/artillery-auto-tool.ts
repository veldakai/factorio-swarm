// The artillery_auto tool: the box 'Auto targeting' of one artillery turret (rig/src/routines/artillery-auto.ts).
import { ARTILLERY_AUTO, ARTILLERY_AUTO_SECONDS, artilleryAuto, type GunAutoHands } from '../../rig/src/routines/artillery-auto.ts';
import { powerHands } from './hands-guard.ts';
import { onOff } from './ship-request-tool.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

export const artilleryAutoTool = (run: typeof artilleryAuto = artilleryAuto): Tool => ({
  name: 'artillery_auto',
  description:
    'Switch "Auto targeting" of one artillery turret, in its window, from where you stand. Off: the gun fires only by artillery_aim. On: it fires by itself at every nest in its own range, and the answer of all those nests comes to the gun. dry_run true only says how it stands.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'on', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'x of the gun.' }, y: { type: 'number', description: 'y of the gun.' },
      on: { type: 'boolean', description: 'true: it fires by itself; false: only by hand.' },
      dry_run: zeroWhenMissing({ type: 'boolean', description: 'true changes nothing.' } as const),
    },
  },
  routine: { name: ARTILLERY_AUTO.name, version: ARTILLERY_AUTO.version },
  effect: { at: 'xy' },
  deadlineSeconds: () => ARTILLERY_AUTO_SECONDS,
  async run(h, i): Promise<ToolResult> {
    const dry = String(i.dry_run) === 'true', on = onOff(i.on);
    if (!dry && typeof on !== 'boolean') return { ok: false, reason: '"on" is true or false; nothing was changed' };
    try {
      const hands = Object.assign(powerHands(h), { looks: h.looks }) as unknown as GunAutoHands;
      return await run(hands, { at: { x: Number(i.x), y: Number(i.y) }, on: dry ? undefined : on as boolean }) as unknown as ToolResult;
    } finally {
      for (const k of ['map', 'at', 'around']) h.looks.changed(k);
    }
  },
});
