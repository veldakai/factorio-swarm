// The platform_build tool: ghosts on a space platform from the ground, what is missing and the rockets it takes
// (rig/src/routines/platform-build.ts).
import { platformBuild, PLATFORM_BUILD, PLATFORM_SECONDS, type BuildHands, type Entry } from '../../rig/src/routines/platform-build.ts';
import type { Tool, ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';

export const platformTool = (watch: Tool['watch']): Tool => ({
  name: 'platform_build',
  description:
    'Look at and build on your space platform from the ground, in remote view: nobody has to be up there. Places ghosts (space-platform-foundation, asteroid-collector, crusher, assembling-machine-2, inserter, transport-belt, solar-panel, electric-furnace ...) ' +
    'at tiles relative to the hub, with direction and recipe; the platform hub builds them by itself from its own stock. dry_run true (or no entities) only looks: foundation, what stands, open ghosts, hub stock, what the plan needs and what does not fit. ' +
    'send lists what rockets still have to bring and how many launches each takes (launch_rocket, target the platform, cargo and count). The same plan again only does what is left. A collector goes on the edge of the foundation, direction towards space, its front row over empty space. ' +
    'Chests and other things that need gravity cannot stand there. The view is back to normal when the call ends.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'entities', 'dry_run'],
    properties: {
      platform: { type: 'string', description: 'Name of the platform; empty when there is one.' },
      entities: {
        type: 'array', description: 'The plan.',
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'x', 'y'],
          properties: {
            name: { type: 'string', description: 'Entity or tile name, e.g. crusher.' },
            x: { type: 'number', description: 'Tiles east of the hub middle: the middle of an entity; for foundation the west tile of the rectangle.' },
            y: { type: 'number', description: 'Tiles south of it (negative is north); for foundation the north tile.' },
            direction: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'The game direction, as the place tool takes it.' },
            recipe: { type: 'string', description: 'For a crusher or an assembling machine.' },
            w: { type: 'integer', description: 'Foundation only: width of the rectangle.' },
            h: { type: 'integer', description: 'Foundation only: height.' },
          },
        },
      },
      dry_run: { type: 'boolean', description: 'true: only look and report.' },
    },
  },
  routine: { name: PLATFORM_BUILD.name, version: PLATFORM_BUILD.version },
  effect: 'global', // it changes no layout on the ground
  watch,
  deadlineSeconds: () => PLATFORM_SECONDS,
  async run(h, i) {
    try {
      return await platformBuild(powerHands(h) as unknown as BuildHands, {
        platform: String(i.platform ?? '').trim() || undefined, entities: Array.isArray(i.entities) ? (i.entities as Entry[]) : [], dryRun: i.dry_run === true,
      }) as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'map']) h.looks.changed(k);
    }
  },
});
