// The artillery_auto tool: the box 'Auto targeting' of one artillery turret (rig/src/routines/artillery-auto.ts).
import { ARTILLERY_AUTO, ARTILLERY_AUTO_SECONDS, artilleryAuto, type GunAutoHands } from '../../rig/src/routines/artillery-auto.ts';
import { platformView, type ViewHands } from '../../rig/src/routines/platform-view.ts';
import type { Looks } from '../../rig/src/looks.ts';
import { knownTo, MAX_NESTS, readThreats } from '../../rig/src/threats.ts';
import { powerHands } from './hands-guard.ts';
import { onOff } from './ship-request-tool.ts';
import { recallNests } from './threats-tool.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

/** The map looked over the whole range round the gun, in one piece or, where that does not fit or the list is full, in 4 or 16:
 *  the nests and worms it shows, and the team's and remembered ones under fog. Throws, naming the part, when one is not read. */
export async function nestsInRange(h: Parameters<Tool['run']>[0], gun: { x: number; y: number }, range: number): Promise<{ x: number; y: number }[]> {
  const looks = h.looks as unknown as Looks;
  recallNests(looks);
  const told = ((await knownTo(looks.p.bridge)?.dangers().catch(() => [])) ?? []).filter((n) => !n.died);
  let unread = '';
  parts: for (const n of [1, 2, 4]) {
    const side = (2 * range) / n, found: { x: number; y: number }[] = [];
    for (let i = 0; i < n * n; i++) {
      const left_top = { x: Math.floor(gun.x - range + (i % n) * side), y: Math.floor(gun.y - range + Math.floor(i / n) * side) };
      const right_bottom = { x: Math.ceil(left_top.x + side) + 1, y: Math.ceil(left_top.y + side) + 1 };
      const part = `the part from ${left_top.x}, ${left_top.y} to ${right_bottom.x}, ${right_bottom.y} was not read`;
      const shown = await looks.map({ left_top, right_bottom }, { refresh: true, keepOpen: true });
      if (!shown.ok) {
        unread = `${part}: ${shown.reason}`;
        if (/fit/.test(shown.reason)) continue parts;
        break parts;
      }
      const { nests } = await readThreats(looks.p.bridge, looks.p.name, shown.value.rect, told);
      if (nests.length >= MAX_NESTS) {
        unread = `${part}: more than ${MAX_NESTS} nests and worms on it`;
        continue parts;
      }
      found.push(...nests.map(({ x, y }) => ({ x, y })));
    }
    return found;
  }
  throw new Error(unread);
}

export const artilleryAutoTool = (run: typeof artilleryAuto = artilleryAuto): Tool => ({
  name: 'artillery_auto',
  description:
    'Switch "Auto targeting" of one artillery turret on your own planet, in its window: in reach by hand, else from the map; it never walks. Off: the gun fires only by artillery_aim. On: it fires by itself at every nest in its own range, and the answer of all those nests comes to the gun. A new gun starts with it on: switch a far or decoy gun off before loading it. The answer names the gun, its shells, its automatic range and the nests known inside it; dry_run true changes nothing and only says that: call with dry_run true before on: true.',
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
      const nests = async (gun: { x: number; y: number }, planet: string, range: number) => {
        const res = { ok: false }, view = platformView(hands as unknown as ViewHands, res, { alertTiles: 25, watched: new WeakMap() });
        try {
          await view.openSurface(planet, true);
          return await nestsInRange(h, gun, range);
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
