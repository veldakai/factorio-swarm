// The stall rule: a space platform that stands at a stop with an unmet wait condition for too long is told once to its captain, the agent
// that last set its stops (board.ts ShipPlan.by). No reads of its own: it judges what platform_go and ship_status saw (board.shipSeen), and
// the board raises what is due from that memory at any agent's next step or ok call. No imports: board.ts imports this file.

/** Under this long at a stop is ordinary waiting; a stop that names a longer time is given that long. */
export const STALL_MS = 10 * 60_000;

type Stop = { planet: string; wait_seconds?: number; bound?: number; ends?: number; item?: string; count?: number; magazines?: number; requests?: boolean; fluid?: number; counts?: { item: string; sign: '=' | '≥'; count: number }[] };
/** What of a platform_go or ship_status result is judged (GoResult). */
export type Sighting = { ok: boolean; platform?: string; at?: string; started?: boolean; stops?: Stop[]; ledger?: string[]; hub_magazines?: number; fuel?: number; oxidizer?: number };
export type ShipStall = { at: string; since: number; seen: number; waitMs: number; paused: boolean; /** Which conditions, without how far they are. */ key: string; text: string; said?: string };

type Unmet = { key: string; text: string };

/** What the hub holds and asks for, from the ledger lines (ship-ledger.ts ledgerLines). */
function ledgerOf(ledger: string[]): { hub: Map<string, number>; requests: { item: string; min: number; from: string; aboard: number }[] } {
  const line = (head: string): string => ledger.find((l) => l.startsWith(head)) ?? '';
  const hub = new Map([...line('hub: ').replace(/^.*?\(cargo bays included\): /, '').matchAll(/(\d+) ([\w-]+)/g)].map((m) => [m[2], Number(m[1])]));
  const requests = [...line('requests: ').matchAll(/(\d+) ([\w-]+) from (any planet|[\w-]+) \((\d+) aboard\)/g)].map((m) => ({ min: Number(m[1]), item: m[2], from: m[3], aboard: Number(m[4]) }));
  return { hub, requests };
}

/** The conditions of the stop that do not hold, in the words of the hub window. Time alone is never unmet. */
export function unmet(stop: Stop, s: Sighting): Unmet[] {
  const { hub, requests } = ledgerOf(s.ledger ?? []), out: Unmet[] = [];
  const need = (kind: string, item: string, have: number, sign: '=' | '≥', count: number): void => {
    if (sign === '=' ? have !== count : have < count) out.push({ key: `${kind} ${item} ${sign} ${count}`, text: `${kind}: ${item} ${have} of ${count}` });
  };
  if (stop.requests) for (const r of requests) if (r.from === 'any planet' || r.from === stop.planet) need('all requests satisfied', r.item, r.aboard, '≥', r.min);
  if (stop.item && stop.count !== undefined) need('item count', stop.item, hub.get(stop.item) ?? 0, '≥', stop.count);
  for (const c of stop.counts ?? []) need('item count', c.item, hub.get(c.item) ?? 0, c.sign, c.count);
  if (stop.magazines !== undefined && s.hub_magazines !== undefined) need('item count', 'firearm-magazine', s.hub_magazines, '≥', stop.magazines);
  if (stop.fluid !== undefined) for (const [name, have] of [['thruster-fuel', s.fuel], ['thruster-oxidizer', s.oxidizer]] as const) if (have !== undefined) need('fluid in the tanks', name, Math.floor(have), '≥', stop.fluid);
  return out;
}

/** Takes in one look. A look without a ledger judges nothing; a call that ended ok without one may have changed the plan, so the record goes. */
export function observe(stalls: Record<string, ShipStall>, s: Sighting, now: number): void {
  if (!s.platform) return;
  if (!s.ledger && !s.ok) return;
  const stop = s.at === undefined ? undefined : s.stops?.find((p) => p.planet === s.at);
  const lacks = stop && s.ledger ? unmet(stop, s) : [];
  if (!lacks.length) { delete stalls[s.platform]; return; }
  const old = stalls[s.platform], same = old?.at === s.at ? old : undefined;
  stalls[s.platform] = {
    at: s.at!, since: same?.since ?? now, seen: now, waitMs: Math.max(stop!.wait_seconds ?? 0, stop!.bound ?? 0, stop!.ends ?? 0) * 1000, paused: s.started === false,
    key: lacks.map((l) => l.key).sort().join('; '), text: lacks.map((l) => l.text).join('; '), ...(same?.said ? { said: same.said } : {}),
  };
}

const due = (t: ShipStall, now: number): boolean => t.said !== t.key && now - t.since >= Math.max(STALL_MS, t.waitMs);
export const anyDue = (stalls: Record<string, ShipStall>, now: number): boolean => Object.values(stalls).some((t) => due(t, now));

const clock = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

/** The messages that are due, each marked as said. captain: who gets it; 'all' when nobody is known. */
export function raise(stalls: Record<string, ShipStall>, captain: (platform: string) => string | undefined, now: number): { to: string; text: string }[] {
  return Object.entries(stalls).filter(([, t]) => due(t, now)).map(([platform, t]) => {
    t.said = t.key;
    return {
      to: captain(platform) ?? 'all',
      text: `Ship ${platform} not seen to leave: over ${t.at} for ${Math.floor((now - t.since) / 60_000)} min${t.paused ? ', paused' : ''}, unmet at the last look (${clock(t.seen)} UTC): ${t.text}. Look with ship_status; if nobody can meet it, change the wait.`,
    };
  });
}
