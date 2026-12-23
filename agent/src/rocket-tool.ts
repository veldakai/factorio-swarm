// The launch_rocket tool: the silo's state, cargo, the launch and the platform it makes (rig/src/routines/launch-rocket.ts).
import { launchRocket, LAUNCH, LAUNCH_SECONDS, NEW_PLATFORM, STARTER_PACK, type Cargo, type LaunchHands } from '../../rig/src/routines/launch-rocket.ts';
import { powerHands } from './hands-guard.ts';
import { loose, type Tool, type ToolResult } from './tools.ts';

const FORM = '[{"item": "speed-module", "count": 4}, {"item": "pipe", "count": 100}]';
const unjson = (v: unknown): unknown => {
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v;
  try { return JSON.parse(v); } catch { return v; }
};
/** The cargo as the routine takes it, from a list of {item, count} (also as JSON text) or one item's name with the count beside it. */
export function cargoList(cargo: unknown, count?: unknown): { cargo: Cargo[] } | { error: string } {
  const given = unjson(cargo ?? '');
  if (typeof given === 'string' && !/^\s*[[{]/.test(given)) return { cargo: given.trim() ? [{ item: given.trim(), count: Math.max(0, Number(count) || 0) }] : [] };
  const out: Cargo[] = [];
  for (const [k, v] of (Array.isArray(given) ? given : [given]).entries()) {
    const row = unjson(v) as { item?: unknown; count?: unknown } | null;
    // A row without a count is refused, not read as 0 (all that fits): a count under another name would load everything.
    const n = String(row?.count ?? '').trim() ? Number(row!.count) : NaN;
    if (typeof row?.item !== 'string' || !row.item.trim() || !Number.isInteger(n) || n < 0) return { error: `cargo row ${k + 1} is wrong, nothing was loaded: cargo is a list like ${FORM}, count 0 for as many as fit` };
    out.push({ item: row.item.trim(), count: n });
  }
  return { cargo: out };
}

/** The tool; watch stops it for a chat line or a death. */
export const rocketTool = (watch: NonNullable<Tool['watch']>): Tool => ({
  name: 'launch_rocket',
  description:
    'Launch a rocket from a standing rocket-silo. Walks to it, opens it and says its state: rocket parts made of parts needed, what is missing, whether the rocket is ready, its cargo, and your space platforms. ' +
    'First call it with dry_run true: it changes nothing and says the next step. With dry_run false it puts in the processing-unit, low-density-structure and rocket-fuel your bag holds (one of each a part), loads the cargo and launches the rocket if it is ready. ' +
    `target "${NEW_PLATFORM}": a new space platform; the cargo is one ${STARTER_PACK} from your bag, by itself. target a platform's name (as dry_run lists it): the cargo goes to that platform, several kinds in one rocket if you like; one rocket lifts one ton, and dry_run says the weight of your list. ` +
    'It never waits for the assembly: it returns "assembling, come back in about N s", and the next call with the same inputs goes on (it launches when ready). ' +
    'Else it returns once the platform exists or the rocket has left. When something is missing it launches nothing and says what to bring (or to wait, when inserters feed the silo).',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'target', 'cargo', 'count', 'dry_run'],
    properties: {
      x: { type: 'number', description: 'World x of the silo.' }, y: { type: 'number', description: 'World y of it.' },
      target: { type: 'string', description: `"${NEW_PLATFORM}" for a new space platform, else the name of a platform in orbit here.` },
      cargo: loose({
        type: 'array', description: `What the rocket shall hold for a platform by name, loaded from your bag, e.g. ${FORM}. Empty for a new platform or to send what is in the rocket. One item's name with count beside it works too.`,
        items: {
          type: 'object', additionalProperties: false, required: ['item', 'count'],
          properties: { item: { type: 'string', description: 'Item name.' }, count: { type: 'integer', description: 'How many in all, what is in the rocket already counted; 0 for as many as fit.' } },
        },
      }),
      count: { type: 'integer', description: 'With cargo as one name: how many in all, 0 for as many as fit. With a list: 0.' },
      dry_run: { type: 'boolean', description: 'true: only look and report.' },
    },
  },
  routine: { name: LAUNCH.name, version: LAUNCH.version },
  effect: 'global', // it changes no layout; what goes into the silo passes the guard's insert_into
  watch,
  deadlineSeconds: () => LAUNCH_SECONDS,
  async run(h, i) {
    const read = cargoList(i.cargo, i.count);
    if ('error' in read) return { ok: false, reason: read.error };
    try {
      return await launchRocket(powerHands(h) as unknown as LaunchHands, {
        at: { x: Number(i.x), y: Number(i.y) }, target: String(i.target).trim() || NEW_PLATFORM, dryRun: i.dry_run === true,
        cargo: read.cargo,
      }) as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'inventory', 'map']) h.looks.changed(k);
      h.looks.memory?.invalidate('byhand');
    }
  },
});
