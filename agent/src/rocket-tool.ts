// The launch_rocket tool: the silo's state, cargo, the launch and the platform it makes (rig/src/routines/launch-rocket.ts).
import { launchRocket, LAUNCH, LAUNCH_SECONDS, NEW_PLATFORM, STARTER_PACK, type LaunchHands } from '../../rig/src/routines/launch-rocket.ts';
import { powerHands } from './hands-guard.ts';
import type { Tool, ToolResult } from './tools.ts';

/** The tool; watch stops it for a chat line or a death. */
export const rocketTool = (watch: NonNullable<Tool['watch']>): Tool => ({
  name: 'launch_rocket',
  description:
    'Launch a rocket from a standing rocket-silo. Walks to it, opens it and says its state: rocket parts made of parts needed, what is missing, whether the rocket is ready, its cargo, and your space platforms. ' +
    'First call it with dry_run true: it changes nothing and says the next step. With dry_run false it puts in the processing-unit, low-density-structure and rocket-fuel your bag holds (one of each a part), loads the cargo and launches the rocket if it is ready. ' +
    `target "${NEW_PLATFORM}": a new space platform; the cargo is one ${STARTER_PACK} from your bag, by itself. target a platform's name (as dry_run lists it): the cargo goes to that platform; one rocket lifts one ton. ` +
    'It never waits for the assembly: it returns "assembling, come back in about N s", and the next call with the same inputs goes on (it launches when ready). ' +
    'Else it returns once the platform exists or the rocket has left. When something is missing it launches nothing and says what to bring (or to wait, when inserters feed the silo).',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'target', 'cargo', 'count', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the silo.' }, y: { type: 'number', description: 'World y of it.' },
      target: { type: 'string', description: `"${NEW_PLATFORM}" for a new space platform, else the name of a platform in orbit here.` },
      cargo: { type: 'string', description: 'Item to load from your bag for a platform by name; empty for a new platform or to send what is in the rocket.' },
      count: { type: 'integer', description: 'How many of the cargo in all; 0 for as many as fit.' },
      dry_run: { type: 'boolean', description: 'true: only look and report.' },
    },
  },
  routine: { name: LAUNCH.name, version: LAUNCH.version },
  effect: 'global', // it changes no layout; what goes into the silo passes the guard's insert_into
  watch,
  deadlineSeconds: () => LAUNCH_SECONDS,
  async run(h, i) {
    const cargo = String(i.cargo ?? '').trim();
    try {
      return await launchRocket(powerHands(h) as unknown as LaunchHands, {
        at: { x: Number(i.x), y: Number(i.y) }, target: String(i.target).trim() || NEW_PLATFORM, dryRun: i.dry_run === true,
        ...(cargo ? { cargo: { item: cargo, count: Math.max(0, Number(i.count) || 0) } } : {}),
      }) as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'inventory', 'map']) h.looks.changed(k);
      h.looks.memory?.invalidate('byhand');
    }
  },
});
