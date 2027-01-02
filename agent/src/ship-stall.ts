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

// The captain's remembered wait: the ship she last sent or waited for. The driver reads the list of platforms now and then (ship-watch.ts) and
// she is told when what it shows changes: arrived, left (its stop condition is met), or it does not move.
export type ShipWatch = { to: string; at: string; stuck: string; /** When it should arrive (flying) or when the start is to be tried again (a rocket held it). */ due?: number };
/** From the start of a rocket until its cargo is in the hub (platform-go.ts). */
export const ROCKET_MS = 40_000;
export type Seen = { platform: string; state: string; at?: string | null; km_to_go?: number; speed_km_s?: number };
const STUCK = ['no_schedule', 'no_path', 'paused'];
const watchOf = (to: string, s: Seen, now: number): ShipWatch => {
  const at = s.at ?? '', stuck = STUCK.includes(s.state) ? s.state : '';
  const due = !at && s.km_to_go && s.speed_km_s && s.speed_km_s >= 1 ? now + Math.ceil(s.km_to_go / s.speed_km_s) * 1000
    : at && stuck === 'no_schedule' ? now + ROCKET_MS : undefined;
  return { to, at, stuck, ...(due ? { due } : {}) };
};

/** A look by an agent: sets the baseline, so what the agent saw itself is not told again. captain: starts the wait. */
export function watch(watches: Record<string, ShipWatch>, s: Seen, now: number, captain?: string): void {
  const to = captain ?? watches[s.platform]?.to;
  if (to) watches[s.platform] = watchOf(to, s, now);
}

/** The driver's check: the message when the ship has changed since the baseline, which moves on; undefined when it has not. */
export function moved(watches: Record<string, ShipWatch>, s: Seen, now: number): { to: string; text: string } | undefined {
  const old = watches[s.platform];
  if (!old) return undefined;
  const next = watchOf(old.to, s, now), name = s.platform;
  const again = next.at === old.at && next.stuck === 'no_schedule' && old.stuck === 'no_schedule' && old.due !== undefined && now >= old.due;
  if (next.at === old.at && next.stuck === old.stuck && !again) return undefined; // the baseline and its time stay
  watches[name] = again ? { ...next, due: undefined } : next;
  const text = again ? `Ship ${name} still stands over ${next.at} and its plan does not run: the rocket should be in now. platform_go with the same stops and start true.`
    : next.stuck ? `Ship ${name} does not move${next.at ? `: over ${next.at}` : ''} (${next.stuck.replace('_', ' ')}). Look with ship_status.`
    : next.at && next.at !== old.at ? `Ship ${name} has arrived over ${next.at}.`
    : !next.at && old.at ? `Ship ${name} has left ${old.at}: what its stop there waited for is met.`
    : undefined;
  return text ? { to: next.to, text } : undefined;
}
