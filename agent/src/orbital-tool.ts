// The orbital_drop tool: items from a space platform's hub into its orbital drop slots, a cargo pod brings them to the planet
// (rig/src/routines/orbital-drop.ts).
import { orbitalDrop, DROP_SECONDS, ORBITAL_DROP, type DropHands, type DropResult } from '../../rig/src/routines/orbital-drop.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { closeDrop, recordDrop } from './drops.ts';

/** A count as a model may send it (number or text); all, empty, 0 or missing is all of it. Null when it is none of these. */
export function dropCount(v: unknown): number | null {
  if (v === undefined || v === null || /^(all)?$/i.test(String(v).trim())) return 0;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** What goes down of what a call moved: after "not done:" the items still in the drop slots stay there. A failed call without slot counts gives none. */
function leftSlots(r: DropResult): Record<string, number> {
  if (r.ok) return r.sent ?? {};
  if (!r.drop_slots) return {};
  const stay = r.reason?.startsWith('not done:') ? r.drop_slots : {};
  return Object.fromEntries(Object.entries(r.sent ?? {}).map(([item, n]) => [item, n - (stay[item] ?? 0)]));
}

export const orbitalTool = (watch: Tool['watch'], drop: typeof orbitalDrop = orbitalDrop): Tool => ({
  name: 'orbital_drop',
  description:
    'Send items from your space platform\'s hub down to the planet it orbits, from the ground (remote view): it moves whole stacks into the hub\'s orbital drop slots, a cargo pod brings them down in about 20 s. ' +
    'Use it to empty a full hub (a full hub takes no rocket) or, without a landing pad, to bring space-science-pack down. Says how much went down, the free hub slots and where it lands; empty the pod or landing pad there with take_from. dry_run true only looks: what the hub holds, free slots, drop slots, landing pad. A drop into pods stays an open step of yours until you took it; close gives one up.',
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'item', 'count', 'dry_run', 'close'],
    properties: {
      platform: { type: 'string', description: 'Empty when there is one.' },
      item: { type: 'string', description: 'e.g. metallic-asteroid-chunk; empty for a dry run.' },
      count: loose({ type: 'integer', description: '0: all of it. Rounded up to whole stacks.' }),
      dry_run: loose({ type: 'boolean', description: 'true: only look.' }),
      close: zeroWhenMissing({ type: 'string', description: 'Empty. Only to give up an open drop step: "PLANET: why", then nothing is moved.' } as const),
    },
  },
  routine: { name: ORBITAL_DROP.name, version: ORBITAL_DROP.version },
  effect: 'global', // it changes no layout on the ground
  watch,
  deadlineSeconds: () => DROP_SECONDS,
  async run(h, i) {
    const close = String(i.close ?? '').trim();
    if (close) {
      const [, planet, why] = /^([^\s:]+)\s*:\s*(\S.*)$/s.exec(close) ?? [];
      if (!planet || !why) return { ok: false, reason: 'nothing was moved or closed: leave close empty to drop; to close an open step write PLANET: why' };
      return closeDrop(h.looks.memory, planet) ? { ok: true, closed: planet, why } : { ok: false, reason: `no drop of yours is open on ${planet}` };
    }
    const count = dropCount(i.count);
    if (count === null) return { ok: false, reason: '"count" must be a whole number, 0 for all of it; nothing was moved' };
    try {
      const r = await drop(powerHands(h) as unknown as DropHands, {
        platform: String(i.platform ?? '').trim() || undefined, item: String(i.item ?? '').trim(), count, dryRun: String(i.dry_run) === 'true',
      });
      // The open step is the dropper's own: only on that planet, or from a platform, will it walk there and take it.
      const here = h.looks.memory?.surface;
      if (r.planet && !r.landing_pad && (here === r.planet || here?.startsWith('platform-'))) recordDrop(h.looks.memory, r.planet, r.pods_near ?? null, leftSlots(r));
      return r as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'map']) h.looks.changed(k);
    }
  },
});
