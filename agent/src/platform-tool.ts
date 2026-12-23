// The platform_build tool: ghosts on a space platform from the ground, what is missing and the rockets it takes
// (rig/src/routines/platform-build.ts).
import { platformBuild, PLATFORM_BUILD, PLATFORM_SECONDS, type BuildHands, type Entry } from '../../rig/src/routines/platform-build.ts';
import type { Tool, ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';

export const platformTool = (watch: Tool['watch']): Tool => ({
  name: 'platform_build',
  description:
    'Look at or build on your space platform from the ground (remote view): ghosts of foundation and machines, which the hub builds from what rockets brought; ' +
    'says what is placed and what is still to be launched. dry_run true only looks. Layout and steps: playbook rocket-and-platform.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'entities', 'dry_run'],
    properties: {
      platform: { type: 'string', description: 'Empty when there is one.' },
      entities: {
        type: 'array', description: 'The plan; x, y in tiles from the hub middle (y south).',
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'x', 'y'],
          properties: {
            name: { type: 'string', description: 'e.g. crusher' },
            x: { type: 'number', description: 'Middle of an entity; west tile of a foundation rectangle.' },
            y: { type: 'number', description: 'Middle; north tile for foundation.' },
            direction: { type: 'string', enum: ['north', 'east', 'south', 'west'], description: 'Game direction.' },
            recipe: { type: 'string', description: 'Crusher, assembler.' },
            w: { type: 'integer', description: 'Foundation only.' },
            h: { type: 'integer', description: 'Foundation only.' },
          },
        },
      },
      dry_run: { type: 'boolean', description: 'true: only look.' },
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
