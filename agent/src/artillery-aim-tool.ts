// The artillery_aim tool: shells by hand at a place on the map (rig/src/routines/artillery-aim.ts). Every gun that could answer is first
// judged as guardArtillery judges a gun that is given shells (artillery-cover.ts); there is no way past that.
import { artilleryAim, ARTILLERY_AIM, ARTILLERY_AIM_SECONDS, DEFAULT_SHOTS, MAX_SHOTS, type AimHands } from '../../rig/src/routines/artillery-aim.ts';
import type { Pos } from '../../rig/src/senses.ts';
import { artilleryCover, coverText, readAround, type ReadAround } from './artillery-cover.ts';
import { powerHands } from './hands-guard.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

type Hands = Parameters<Tool['run']>[0];

/** Why one of these guns is not to fire; undefined: all are protected. An unreadable cover refuses too. */
export async function unprotected(h: Hands, guns: Pos[], read: ReadAround = readAround): Promise<string | undefined> {
  try {
    for (const gun of guns) {
      const { turrets, nests } = await read(h, gun);
      const cover = artilleryCover(gun, turrets, nests);
      if (!cover.protected) return `no shot fired: ${coverText(gun, cover)}. Next: substation there first, then lasers, repair-pack in the robot network, then the same call again`;
    }
    return undefined;
  } catch (e) {
    return `no shot fired: the turrets round the artillery could not be read (${e instanceof Error ? e.message : String(e)})`;
  }
}

export const artilleryAimTool = (watch: Tool['watch']): Tool => ({
  name: 'artillery_aim',
  description:
    'Fire your artillery by hand at a place on the map, also beyond the range it shoots by itself; nobody walks there. It takes the artillery targeting remote (no recipe: it comes by its key), ' +
    `clicks the place once per shot (shots ${DEFAULT_SHOTS} unless given, at most ${MAX_SHOTS}) and says how many shells left the guns and what stands at the target afterwards. ` +
    'The target must be charted and a gun with shells must have it in manual range. Every gun that could answer must be protected by turrets, as for putting shells in.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'shots'],
    properties: {
      x: { type: 'number', description: 'World x of the target.' }, y: { type: 'number', description: 'World y of the target.' },
      shots: zeroWhenMissing({ type: 'integer', description: `Shells to fire, 1 to ${MAX_SHOTS}; 0: ${DEFAULT_SHOTS}.` } as const),
    },
  },
  routine: { name: ARTILLERY_AIM.name, version: ARTILLERY_AIM.version },
  effect: 'global',
  watch,
  nearOnly: true,
  deadlineSeconds: () => ARTILLERY_AIM_SECONDS + 10,
  async run(h, i): Promise<ToolResult> {
    const x = Number(i.x), y = Number(i.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'x and y are the place on the map: look_threats names the nests' };
    const hands = Object.assign(powerHands(h), { looks: h.looks }) as unknown as AimHands;
    try {
      return await artilleryAim(hands, { x, y, shots: Number(i.shots) || undefined }, (guns) => unprotected(h, guns)) as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'around', 'map', 'threats']) h.looks.changed(k);
    }
  },
});
