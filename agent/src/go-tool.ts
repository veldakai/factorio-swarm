// The platform_go tool: a space platform's flight plan, the check before a departure, start and pause, from the ground
// (rig/src/routines/platform-go.ts).
import { platformGo, DEFAULT_WAIT, GO_SECONDS, HUB_MAGAZINES, LOAD_WAIT, PLATFORM_GO, type GoHands, type Stop } from '../../rig/src/routines/platform-go.ts';
import { readPlatforms, type Platform } from '../../rig/src/routines/launch-rocket.ts';
import { loose, zeroWhenMissing, type Tool, type ToolResult } from './tools.ts';
import { powerHands } from './hands-guard.ts';
import { markShip, readLaunches } from './launch-record.ts';
import { nestTeam } from './losses-nests.ts';
import type { Board } from './board.ts';
import type { Sighting } from './ship-stall.ts';

/** The team's one line on a schedule that replace_schedule wrote over. What went comes first: the board cuts a long line. */
const replacedLine = (who: string, ship: string, t: { stops: string[]; lost: string[] }, ok: boolean): string =>
  `${who} replaced the schedule of ${ship}: ${t.lost.map((l) => l.replace('would be ', '').replace('would become', 'now')).join('; ')}. New stops: ${t.stops.join(', ')}${ok ? '' : '. The call did not end ok, look with dry_run'}`;
const FORM = '{"planet": "vulcanus", "item": "plastic-bar", "count": 2000}';
const unjson = (v: unknown): unknown => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
};
const given = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== '';
const NAMES = /\b(go_anyway|go anyway)\b/i, GRANTS = /^(this once:|use\b|you may use\b)/i, HOLDS_BACK = /\b(never|not|no|nor|without|stop|false|if)\b|n['’]t\b|\?$/i;
/** An order grants the override only by a sentence that begins "This once:", "Use" or "You may use", names it, and neither denies nor conditions it. The "NOW name:" before an order is not part of its first sentence. */
export function asksGoAnyway(order: string): boolean {
  const sentences = order.replace(/^NOW(?: +[\w-]+)? *:/, '').match(/[^.;!?\n]+[.;!?]*/g) ?? [];
  return sentences.map((s) => s.trim()).some((s) => GRANTS.test(s) && NAMES.test(s) && !HOLDS_BACK.test(s));
}
const NOT_ORDERED = 'go_anyway is refused, nothing was changed: the override needs an open order with a sentence "This once: go_anyway ..." from the lead or a human, and none of yours has one. Next: wait until the ship holds what platform_go without go_anyway names, or ask the lead on the board.';
/** Whether an open order of this agent asks for it. Without a team board, or with one that cannot be read, there is no such order. */
export async function ordered(h: Parameters<Tool['run']>[0]): Promise<boolean> {
  const team = h.looks.memory && nestTeam(h.looks.memory);
  if (!team) return false;
  try { return (await (team.board as unknown as Board).orders(team.agent)).some((p) => asksGoAnyway(p.text)); } catch { return false; }
}
/** The stops as objects (a small model may send each, or the list, as JSON text), or the one line that says what is wrong. */
export function stopRows(v: unknown): { stops: Stop[] } | { error: string } {
  const list = given(v) ? unjson(v) : [];
  const error = (n: number) => ({ error: `stop ${n} is wrong, nothing was changed: each stop is an object like ${FORM}; item and count together wait until the hub holds so many; until is requests_satisfied or empty` });
  if (!Array.isArray(list)) return { error: `"stops" must be a list of stops like ${FORM}; nothing was changed` };
  const stops: Stop[] = [];
  for (const [k, raw] of list.entries()) {
    const e = unjson(raw) as Record<string, unknown>;
    if (typeof e !== 'object' || e === null || Array.isArray(e) || typeof e.planet !== 'string') return error(k + 1);
    const num = (n: unknown): number | undefined => (given(n) && Number(n) !== 0 ? Number(n) : undefined); // 0 is not given
    const wait_seconds = num(e.wait_seconds), item = given(e.item) ? String(e.item).trim() : undefined, count = item ? num(e.count) : undefined;
    if ([wait_seconds, count].some((n) => Number.isNaN(n)) || (given(e.until) && e.until !== 'requests_satisfied')) return error(k + 1);
    stops.push({ planet: e.planet, ...(wait_seconds !== undefined ? { wait_seconds } : {}), ...(item ? { item, count } : {}), ...(given(e.until) ? { requests: true } : {}) });
  }
  return { stops };
}

/** After a start that is seen to have left: the agent works meanwhile instead of looking or waiting. The time is a rough one, at the speed now. */
export function onItsWay(platform: string, r: { state?: string; km_to_go?: number; speed_km_s?: number; next?: string }): string | undefined {
  if (r.state !== 'on_the_path') return r.next;
  const eta = r.km_to_go && r.speed_km_s && r.speed_km_s >= 1 ? ` (${r.km_to_go} km to go, about ${Math.ceil(r.km_to_go / r.speed_km_s)} s at the speed now)` : '';
  const text = `it has left${eta}: do other work now; \`wait_until\` platform only if none; look later with ship_status ${platform}`;
  const old = 'call platform_go with dry_run true to see where it is';
  return r.next?.includes(old) ? r.next.replace(old, text) : [text, r.next].filter(Boolean).join('. ');
}

/** The captain's remembered wait (ship-watch.ts). start: this call set or started the plan; else only the baseline of a standing wait moves. */
async function noteWait(h: Parameters<Tool['run']>[0], r: { platform?: string; state?: string; at?: string; km_to_go?: number; speed_km_s?: number }, start: boolean): Promise<void> {
  const team = h.looks.memory && nestTeam(h.looks.memory), board = team?.board as Partial<Board> | undefined;
  if (!team || !board?.shipWatched || !r.platform || !r.state) return;
  await board.shipWatched({ platform: r.platform, state: r.state, at: r.at, km_to_go: r.km_to_go, speed_km_s: r.speed_km_s }, start ? team.agent : undefined);
}

/** Keeps what this look saw of the ship for the stall rule (ship-stall.ts); captain: this call set its stops. Returns what could not be kept. */
async function sawShip(h: Parameters<Tool['run']>[0], r: Sighting, setStops = false): Promise<string | undefined> {
  const team = h.looks.memory && nestTeam(h.looks.memory), board = team?.board as Partial<Board> | undefined;
  if (!team || !board?.shipSeen) return undefined;
  try { await board.shipSeen(r, setStops ? team.agent : undefined); return undefined; }
  catch (e) { return `this look was not kept for the stalled-ship message (${(e as Error).message})`; }
}

export const goTool = (watch: Tool['watch'], go: typeof platformGo = platformGo): Tool => ({
  name: 'platform_go',
  description: `Set your space platform's flight plan from the ground, and send it off or pause it. To only look: dry_run true (or no stops with start false; or ship_status). Stops are flown in order and repeat; new stops replace the plan, and dropping a planet or stop (or overwriting waits tuned with ship_wait) needs replace_schedule true. No stops with start true: unpause. It will not depart unready (an empty turret, no free hub slot, short magazines or fluids), nor to a planet the ship's layout never flew to. hold true keeps it longer where it is. It never sends the ship off: it only adds to the wait. Over nauvis new stops drop a load the hub no longer requests and the call does not name, unless hold added it or ship_wait tuned the ship. A round trip also waits over nauvis for magazines and fuel, over vulcanus for magazines and fuel home. Returns position, speed, plan, fuel, magazines, damage and what is missing. Flight rules: playbook ship-flight.`,
  input_schema: {
    type: 'object', additionalProperties: false, required: ['platform', 'stops', 'start', 'min_magazines', 'min_rockets', 'min_railgun_ammo', 'go_anyway', 'turn_round', 'hold', 'dry_run', 'replace_schedule'],
    properties: {
      platform: { type: 'string', description: 'Empty when there is one.' },
      stops: loose({
        type: 'array', description: 'In order; the first is flown to first.',
        items: {
          type: 'object', additionalProperties: false, required: ['planet'],
          properties: {
            planet: { type: 'string', description: 'e.g. nauvis, vulcanus.' },
            wait_seconds: { type: 'integer', description: `Stay so long; over nauvis with wired tanks, and over vulcanus beside item or until, only the latest: then it leaves without the rest once magazines and fuel are there (vulcanus at least 1200, sooner when only 440 magazines are left). The stop names nothing to wait for: ${LOAD_WAIT} where rockets load a ready ship (vulcanus), else ${DEFAULT_WAIT}.` },
            item: { type: 'string', description: 'Also wait until the hub holds count of it: the way to wait for cargo.' },
            count: { type: 'integer', description: 'For item.' },
            until: { type: 'string', enum: ['', 'requests_satisfied'], description: 'Also wait until the hub has all it requests.' },
          },
        },
      }),
      start: loose({ type: 'boolean', description: 'true: fly by the plan. false: paused.' }),
      min_magazines: loose({ type: 'integer', description: `Magazines the hub must hold to depart. 0: what its layout needs, else ${HUB_MAGAZINES}; fewer only with go_anyway.` }),
      min_rockets: zeroWhenMissing(loose({ type: 'integer', description: 'Rockets the hub must hold to depart. 0: not judged, but no turret may be empty.' })),
      min_railgun_ammo: zeroWhenMissing(loose({ type: 'integer', description: 'The same for railgun-ammo. 0: not judged.' })),
      go_anyway: loose({ type: 'boolean', description: 'Works only when an open order from the lead or a human grants it in a sentence such as "This once: go_anyway true". true: lifts the landing-pad hold (once stuck), a silo load, the stop\'s wait and a low min_magazines. Not an unproven planet, nor (except straight home to nauvis) hurt, missing or ghost vital parts or short fluids: only min_magazines 1 with it flies then, and the ship may be lost. It does not turn a ship between planets.' }),
      turn_round: zeroWhenMissing(loose({ type: 'boolean', description: 'true: a ship between planets flies back to the first stop named. It pauses for about 8 s, the way so far is lost, a whole crossing costs about 400 magazines. Only if its magazines last for the way back or that way is at most half of the way on.' })),
      hold: zeroWhenMissing(loose({ type: 'boolean', description: 'true: never sends it off, only adds to what it waits for where it is now: stops is that one planet with the new wait, min_magazines counts too. The whole wait of that stop starts anew, over nauvis the long one, and what you add stays for later trips until new stops set that stop anew (a load added over nauvis is not dropped for want of a request). The rest of the plan stays, start is not used.' })),
      dry_run: loose({ type: 'boolean', description: 'true: only look.' }),
      replace_schedule: zeroWhenMissing(loose({ type: 'boolean', description: 'true: write the stops although they take planets or stops out of the standing plan, or although ship_wait tuned its waits since they were last written.' })),
    },
  },
  routine: { name: PLATFORM_GO.name, version: PLATFORM_GO.version },
  effect: 'global', // it changes no layout on the ground
  watch,
  deadlineSeconds: () => GO_SECONDS,
  async run(h, i) {
    const read = stopRows(i.stops);
    if ('error' in read) return { ok: false, reason: read.error };
    const min = given(i.min_magazines) && Number(i.min_magazines) !== 0 ? Number(i.min_magazines) : undefined; // 0 is what a model sends for a field it does not use
    if (min !== undefined && !(Number.isInteger(min) && min >= 0)) return { ok: false, reason: '"min_magazines" must be a whole number; nothing was changed' };
    const mins: { minRockets?: number; minRailgunAmmo?: number } = {};
    for (const [field, key] of [['min_rockets', 'minRockets'], ['min_railgun_ammo', 'minRailgunAmmo']] as const) {
      const n = given(i[field]) ? Number(i[field]) : 0;
      if (!(Number.isInteger(n) && n >= 0)) return { ok: false, reason: `"${field}" must be a whole number; nothing was changed` };
      if (n) mins[key] = n;
    }
    if (String(i.go_anyway) === 'true' && !(await ordered(h))) return { ok: false, reason: NOT_ORDERED };
    try {
      const launched = String(i.start) === 'true' ? readLaunches(h) : [];
      const board = (h.looks.memory && nestTeam(h.looks.memory))?.board as Partial<Board> | undefined;
      const r = await go(powerHands(h) as unknown as GoHands, {
        ...(board?.tunedShip ? { tuned: (p: string) => board.tunedShip!(p) } : {}),
        platform: String(i.platform ?? '').trim() || undefined, stops: read.stops, start: String(i.start) === 'true', dryRun: String(i.dry_run) === 'true', ...(min === undefined ? {} : { minMagazines: min }), ...mins, ...(String(i.go_anyway) === 'true' ? { goAnyway: true } : {}), ...(String(i.turn_round) === 'true' ? { turnRound: true } : {}), ...(String(i.hold) === 'true' ? { hold: true } : {}), ...(String(i.replace_schedule) === 'true' ? { replaceSchedule: true } : {}), ...(launched.length ? { launched } : {}),
      });
      // A start whose cargo was looked for is done with all that was launched; a ship seen elsewhere with what was launched here.
      const started = r.ok && r.cargo_checked;
      delete r.cargo_checked;
      const wrote = r.schedule_written;
      delete r.schedule_written;
      if (board?.untuneShip && wrote && r.platform) {
        try { await board.untuneShip(r.platform); }
        catch (e) { r.note = [r.note, `the mark of the ship_wait change could not be cleared (${(e as Error).message}): call again with replace_schedule true when stops are refused`].filter(Boolean).join('. '); }
      }
      const setStops = read.stops.length > 0 && String(i.dry_run) !== 'true' && String(i.hold) !== 'true' && (r.ok || /The plan is set/.test(r.reason ?? ''));
      const acted = r as typeof r & { seen_ledger?: string[] }, seenLedger = acted.seen_ledger;
      delete acted.seen_ledger;
      const unkept = await sawShip(h, { ...r, ledger: r.ledger ?? seenLedger }, setStops);
      await noteWait(h, r, String(i.dry_run) !== 'true' && r.ok).catch((e) => { r.note = [r.note, `this ship is not watched for you (${(e as Error).message})`].filter(Boolean).join('. '); });
      if (unkept) r.note = [r.note, unkept].filter(Boolean).join('. ');
      const taken = r.replaced;
      delete r.replaced;
      const team = h.looks.memory && nestTeam(h.looks.memory);
      if (taken && team) {
        try { await (team.board as unknown as Board).message(team.agent, 'all', replacedLine(team.agent, r.platform ?? 'the ship', taken, r.ok)); }
        catch (e) { r.note = [r.note, `the board line about the replaced schedule was not posted (${(e as Error).message}): tell the team yourself`].filter(Boolean).join('. '); }
      }
      if (r.platform && (started || r.state)) {
        try { markShip(h, r.platform, started ? undefined : r.at); }
        catch (e) { r.note = [r.note, `the launches for this ship could not be marked (${(e as Error).message})`].filter(Boolean).join('. '); }
      }
      if (r.ok && r.platform && String(i.start) === 'true' && String(i.dry_run) !== 'true') r.next = onItsWay(r.platform, r);
      return r as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'map']) h.looks.changed(k);
    }
  },
});

/** What holds a ship, by the state the list of platforms shows. */
const HOLDS: Record<string, string> = {
  paused: 'paused (platform_go with start true lets it go)', waiting_for_departure: 'waits to depart',
  on_the_path: 'on its way', no_schedule: 'has no stops', no_path: 'no path to its next stop',
  waiting_for_starter_pack: 'waits for its starter pack', starter_pack_requested: 'waits for its starter pack', starter_pack_on_the_way: 'its starter pack is on the way',
};
const shipLine = (p: Platform): string => (p.state === 'waiting_at_station' && p.location
  ? `${p.name} waits at ${p.location}, see ship_status ${p.name} for what is unmet`
  : `${p.name} ${p.location ? `at ${p.location}` : 'travelling'}: ${HOLDS[p.state] ?? p.state.replaceAll('_', ' ')}`);

export const shipStatusTool = (watch: Tool['watch'], go: typeof platformGo = platformGo, platforms: typeof readPlatforms = readPlatforms): Tool => ({
  name: 'ship_status',
  description: 'The whole state of your space platform before a flight, from the ground: hub contents and free slots, every turret with its ammunition, fluids, reactor, spares, requests, what the landing pad below would take, and the departure gates as have/need. With several ships and an empty platform: one line each, where it is and what holds it. Changes nothing.',
  input_schema: { type: 'object', additionalProperties: false, required: ['platform'], properties: { platform: { type: 'string', description: 'Empty when there is one, or for the list of all.' } } },
  routine: { name: 'ship_status', version: 1 },
  effect: 'global',
  deadlineSeconds: () => GO_SECONDS,
  watch,
  async run(h, i) {
    try {
      const hands = powerHands(h) as unknown as GoHands, platform = String(i.platform ?? '').trim() || undefined;
      const r = await go(hands, { platform, ledgerOnly: true });
      if (!platform && r.reason?.startsWith('name one platform')) {
        // The list of surfaces beside the remote view names the platforms: looked at, then read.
        const m = await hands.openMap();
        if (!m.ok) return { ok: false, reason: `could not look at the list of platforms: ${m.reason}. Next: close_gui, then call again` };
        try {
          const ships = (await platforms(hands)).list.filter((p) => p.hub).map(shipLine);
          return { ok: true, ships, next: 'call ship_status with platform set to a name for its numbers' } as unknown as ToolResult;
        } catch (e) {
          return { ok: false, reason: `the list of platforms could not be read: ${(e as Error).message}` };
        } finally {
          await hands.closeMap();
        }
      }
      await noteWait(h, r, false).catch(() => undefined);
      const unkept = await sawShip(h, r), warning = [r.warning, unkept].filter(Boolean).join('. ');
      return { ok: r.ok, platform: r.platform, line: r.line, ledger: r.ledger, ...(r.reason ? { reason: r.reason } : {}), ...(warning ? { warning } : {}), ...(r.next ? { next: r.next } : {}), ...(r.interrupted ? { interrupted: r.interrupted } : {}) } as unknown as ToolResult;
    } finally {
      for (const k of ['at', 'map']) h.looks.changed(k);
    }
  },
});
