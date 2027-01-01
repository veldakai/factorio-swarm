// The artillery_auto tool: the box 'Auto targeting' of one artillery turret (rig/src/routines/artillery-auto.ts).
import { ARTILLERY_AUTO, ARTILLERY_AUTO_SECONDS, artilleryAuto, type GunAutoHands } from '../../rig/src/routines/artillery-auto.ts';
import { platformView, type ViewHands } from '../../rig/src/routines/platform-view.ts';
import { readAround, type ReadAround } from './artillery-cover.ts';
import { powerHands } from './hands-guard.ts';
import { onOff } from './ship-request-tool.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

export const artilleryAutoTool = (run: typeof artilleryAuto = artilleryAuto, around: ReadAround = readAround): Tool => ({
  name: 'artillery_auto',
  description:
    'Switch "Auto targeting" of one artillery turret on your own planet, in its window: in reach by hand, else from the map; it never walks. Off: the gun fires only by artillery_aim. On: it fires by itself at every nest in its own range, and the answer of all those nests comes to the gun. A new gun starts with it on: switch a far or decoy gun off before loading it. The answer names the gun, its shells, its automatic range and the nests known inside it; dry_run true changes nothing and only says that.',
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
      // The map may open on a ship or another planet: put it on the gun's before the nests round it are read.
      const nests = async (gun: { x: number; y: number }, planet: string) => {
        const res = { ok: false }, view = platformView(hands as unknown as ViewHands, res, { alertTiles: 25, watched: new WeakMap() });
        try {
          await view.openSurface(planet, true);
          return (await around(h, gun)).nests;
        } finally {
          await hands.closeMap().catch(() => {});
        }
      };
      return await run(hands, { at: { x: Number(i.x), y: Number(i.y) }, on: dry ? undefined : on as boolean, nests }) as unknown as ToolResult;
    } finally {
      for (const k of ['map', 'at', 'around']) h.looks.changed(k);
    }
  },
});
