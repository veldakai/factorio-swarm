// The turret_targets tool: the target priority list of turrets and the box to ignore unlisted targets (rig/src/routines/turret-targets.ts).
import { TURRET_TARGETS, TURRET_TARGETS_SECONDS, turretTargets, type TargetHands } from '../../rig/src/routines/turret-targets.ts';
import { GROUND_TOOL_SETTLE_MS } from '../../rig/src/routines/ground-view.ts';
import { powerHands } from './hands-guard.ts';
import { zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

/** "x,y" is one place; anything else is a kind of turret. */
export function turretOf(v: unknown): string | { x: number; y: number } {
  const s = String(v ?? '').trim(), m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(s);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : s;
}

export const turretTargetsTool = (run: typeof turretTargets = turretTargets): Tool => ({
  name: 'turret_targets',
  description:
    'Set the target priority list of turrets and the box "ignore unlisted targets", in their windows; only what differs is clicked. Use it after placing turrets and before a ship\'s first flight: a turret built from a ghost has no list, and dry_run true only reads, naming the empty lists. On ships: gun-turret lists the small and medium asteroids, rocket-turret the big, railgun-turret the huge, each with ignore on. Asteroids are {small,medium,big,huge}-{metallic,carbonic,oxide,promethium}-asteroid. With platform: every turret of that kind on it (or one at x,y), at a stop only (reading is allowed in flight). Without platform: one turret at x,y on your planet. Returns was and now (list and box) per turret; ok false comes with a reason.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'turret', 'targets', 'ignore_unprioritised', 'dry_run'],
    properties: {
      platform: zeroWhenMissing({ type: 'string', description: 'Platform name; "" for your own planet.' } as const),
      turret: { type: 'string', description: 'Kind, such as rocket-turret, or "x,y".' },
      targets: { type: 'array', items: { type: 'string' }, description: 'Entity names in order of priority, at most 10; [] clears.' },
      ignore_unprioritised: { type: 'boolean', description: 'true: it shoots only what is listed.' },
      dry_run: zeroWhenMissing({ type: 'boolean', description: 'true changes nothing.' } as const),
    },
  },
  routine: { name: TURRET_TARGETS.name, version: TURRET_TARGETS.version },
  effect: 'global', // windows only: no layout changes
  deadlineSeconds: () => TURRET_TARGETS_SECONDS,
  settleMs: GROUND_TOOL_SETTLE_MS,
  async run(h, i): Promise<ToolResult> {
    const dry = String(i.dry_run) === 'true';
    const platform = String(i.platform ?? '').trim();
    const turret = turretOf(i.turret);
    if (turret === '') return { ok: false, reason: 'name the turrets: a kind such as rocket-turret, or "x,y"' };
    const ignore = String(i.ignore_unprioritised);
    if (!dry && (!Array.isArray(i.targets) || !['true', 'false'].includes(ignore))) return { ok: false, reason: 'targets is a list of names and ignore_unprioritised true or false; nothing was changed' };
    try {
      const hands = Object.assign(powerHands(h), { looks: h.looks }) as unknown as TargetHands;
      return await run(hands, { ...(platform ? { platform } : {}), turret, dryRun: dry,
        want: { targets: Array.isArray(i.targets) ? i.targets.map((x) => String(x).trim()) : [], ignore_unprioritised: ignore === 'true' } }) as unknown as ToolResult;
    } finally {
      for (const k of ['map', 'at', 'around']) h.looks.changed(k);
    }
  },
});
