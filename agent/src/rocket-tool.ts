// The launch_rocket tool: the silo's state, cargo, the launch and the platform it makes (rig/src/routines/launch-rocket.ts).
import { launchRocket, LAUNCH, LAUNCH_SECONDS, MAX_WAIT_SECONDS, NEW_PLATFORM, STARTER_PACK, type Cargo, type LaunchHands } from '../../rig/src/routines/launch-rocket.ts';
import * as senses from '../../rig/src/senses.ts';
import { noteLaunch } from './launch-record.ts';
import { powerHands } from './hands-guard.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';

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

const waitOf = (v: unknown): number => Math.min(Math.max(Number(v) || 0, 0), MAX_WAIT_SECONDS);

/** The tool; watch stops it for a chat line or a death. */
export const rocketTool = (watch: NonNullable<Tool['watch']>, launch: typeof launchRocket = launchRocket): Tool => ({
  name: 'launch_rocket',
  description:
    'Launch a rocket from a standing rocket-silo. Opens it (dry_run from where you stand, on the map; else it walks there) and says first whether a finished rocket stands there and what is in it ("ready: launch now"), then the parts made for the next one, what is missing, and your space platforms. ' +
    'First call it with dry_run true: it changes nothing and says the next step. With dry_run false it puts in the processing-unit, low-density-structure and rocket-fuel your bag holds (one of each a part), loads the cargo and launches the rocket if it is ready. ' +
    `target "${NEW_PLATFORM}": a new space platform; the cargo is one ${STARTER_PACK} from your bag, by itself. target a platform's name (as dry_run lists it): the cargo goes to that platform, several kinds in one rocket if you like; one rocket lifts one ton, and dry_run says the weight of your list. ` +
    `A rocket still in work: with wait_seconds you stand by at the silo, it is launched the moment it is up, and an attack, a chat line or a new order ends the wait; when it takes longer than that, or with 0, it returns "assembling, come back in about N minutes" (from the pace of the last minutes) and which part it waits for: that is no failure, do other work and call again with the same inputs, it goes on. ` +
    'Else it returns once the platform exists or the rocket has left. When something is missing it launches nothing and says what to bring (or to wait, when inserters feed the silo).',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['x', 'y', 'target', 'cargo', 'count', 'dry_run', 'wait_seconds'], // required: the budget of optional parameters is spent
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
      wait_seconds: zeroWhenMissing({ type: 'integer', description: `How long to stand by at the silo for a rocket that is not finished, up to ${MAX_WAIT_SECONDS}; 0: not at all.` }),
    },
  },
  routine: { name: LAUNCH.name, version: LAUNCH.version },
  effect: 'global', // it changes no layout; what goes into the silo passes the guard's insert_into
  watch,
  deadlineSeconds: (i) => LAUNCH_SECONDS + waitOf(i.wait_seconds),
  async run(h, i) {
    const read = cargoList(i.cargo, i.count);
    if ('error' in read) return { ok: false, reason: read.error };
    try {
      const hands = Object.assign(powerHands(h), { looks: h.looks }) as unknown as LaunchHands, target = String(i.target).trim() || NEW_PLATFORM;
      const r = await launch(hands, {
        at: { x: Number(i.x), y: Number(i.y) }, target, dryRun: i.dry_run === true,
        cargo: read.cargo, waitSeconds: waitOf(i.wait_seconds),
      });
      if (r.launched && target !== NEW_PLATFORM && r.on_board) {
        // The rocket is gone whatever the note does: a failure is said, not thrown.
        try { noteLaunch(h, { tick: await senses.tick(hands.bridge), platform: target, over: r.platform?.location ?? r.platforms?.find((p) => p.name === target)?.location ?? '', items: r.on_board }); }
        catch (e) { r.note = [r.note, `this launch could not be noted for platform_go (${(e as Error).message})`].filter(Boolean).join('. '); }
      }
      return r as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'inventory', 'map']) h.looks.changed(k);
      h.looks.memory?.invalidate('byhand');
    }
  },
});
