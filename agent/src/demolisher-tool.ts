// The kill_demolisher tool: a small demolisher of Vulcanus is drawn to a block of gun turrets beside its area (rig/src/routines/kill-demolisher.ts).
import { killDemolisher, KILL_DEMOLISHER, KILL_SECONDS, type KillHands } from '../../rig/src/routines/kill-demolisher.ts';
import { baseHands, type GuardedHands } from './hands-guard.ts';
import { DEADLINE_MARGIN_SECONDS, hasDied, type Tool, type ToolResult } from './tools.ts';

export const demolisherTool = (interrupted?: () => Promise<boolean>, kill: typeof killDemolisher = killDemolisher): Tool => ({
  name: 'kill_demolisher',
  description:
    'Free the area of a small demolisher on Vulcanus (striped red on the map), for example for tungsten ore: a block of gun turrets with piercing rounds beside the border of its area, a bait inside, the fight, everything picked up again. ' +
    'First with dry_run true: the size of the demolisher if it was seen, how many gun-turret and piercing-rounds-magazine it takes with the present research, what your bag lacks, and the place of the block. ' +
    'dry_run false: walks through the area until the demolisher is seen (it takes no notice of a person), builds and loads the block in about 2 minutes, puts the bait in and waits 50 tiles behind. It comes within 8 minutes, the fight takes 5 seconds, you may lose a third of the turrets. ' +
    'Medium and big ones are refused. When half the turrets are gone and it is still strong, you walk away: keep off then. A call takes up to 15 minutes; a chat line or a new order ends the building and the waiting, not the fight nor the picking up, and you then stand 50 tiles off: call again with the same x, y and it goes on with what stands, or picks up what a won fight left.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of a place in the striped land that you want free, e.g. the tungsten ore.' },
      y: { type: 'number', description: 'World y of it.' },
      dry_run: { type: 'boolean', description: 'true: only look and say what it takes.' },
    },
  },
  routine: { name: KILL_DEMOLISHER.name, version: KILL_DEMOLISHER.version },
  effect: 'global', // turrets go down beside the area and come back
  ownAlarm: true, // the fight sets off the alarm by itself
  watch: (h) => { const died = hasDied(h); return async () => ((await died?.()) ? 'died' : undefined); }, // chat is heeded by the routine, at its safe points
  deadlineSeconds: (i) => (i.dry_run === false ? KILL_SECONDS + DEADLINE_MARGIN_SECONDS : 60),
  async run(h, i, ctx) {
    const x = Number(i.x), y = Number(i.y), { claimOn } = h as Partial<GuardedHands>;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'x and y must be numbers' };
    try {
      return await kill(baseHands(h) as unknown as KillHands, {
        at: { x, y }, dryRun: i.dry_run !== false, ...(interrupted ? { chat: interrupted } : {}), ...(ctx?.signal ? { signal: ctx.signal } : {}), ...(ctx?.assault ?? {}),
        ...(claimOn ? { claimed: (b) => claimOn([{ x1: b.left_top.x, y1: b.left_top.y, x2: b.right_bottom.x, y2: b.right_bottom.y }]) } : {}),
      }) as unknown as ToolResult;
    } finally {
      if (i.dry_run === false) for (const k of ['inventory', 'around', 'at', 'map']) h.looks.changed(k);
    }
  },
});
