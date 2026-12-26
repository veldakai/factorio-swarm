// The board keeps one page per surface for everything that names a place: attacks, losses, claims, requests, stocks, turrets, fuel, zones.
// Nauvis is the page every board file had before (its fields stay where they were); the others are under "surfaces". An operation of
// an agent sees the page of the surface it is on, so nothing on another planet or a platform is near, called, claimed or asked for.
// Tasks, plans, messages and the research are the team's and shared; those written elsewhere than on Nauvis carry their surface.
// The list an agent reads has the tasks of its own surface only.
import { HOME } from '../../rig/src/place.ts';
import { release, type Loss } from './losses.ts';

/** The fields that hold places, or who has a job at one. */
export const PLACED = ['where', 'attacks', 'sentBack', 'damage', 'raids', 'zones', 'works', 'claims', 'losses', 'assault', 'strikes', 'hot', 'turrets', 'lasers', 'felled', 'fallen', 'turretJob', 'zoneTurretJobs', 'writtenOff', 'said', 'fuelClaims',
  'fuelFacts', 'removals', 'stocks', 'chests', 'boilerLooks', 'power', 'requests', 'shortage', 'outageTold', 'signMarks', 'carry', 'robots', 'techs', 'longWays', 'starved'] as const;

type Page = Record<string, unknown>;
export type Surfaces = { /** The pages of the surfaces other than Nauvis. */ surfaces?: Record<string, Page>; /** Agents that are not on Nauvis, and where. */ away?: Record<string, string> };
type Written = { at?: number; surface?: string };
type Shared = { seq: number; tasks?: ({ id: string } & Written)[]; messages: ({ id: number } & Written)[]; plans?: ({ id: string; by: string } & Written)[] };

const take = (s: Page): Page => {
  const page: Page = {};
  move(s, page, PLACED);
  return page;
};
/** Moves fields as they are: one nobody has read stays unread (board-file.ts). */
const move = (from: Page, to: Page, keys: readonly string[]) => {
  for (const k of keys) if (k in from) { Object.defineProperty(to, k, Object.getOwnPropertyDescriptor(from, k)!); delete from[k]; }
};

/** Puts the page of this surface into the state; the function it returns puts it away again and names the surface on what was written. */
export function openPage(state: object, surface: string): () => void {
  if (surface === HOME) return () => {};
  const s = state as Page & Surfaces & Shared, home = take(s), from = s.seq;
  Object.assign(s, { claims: [], requests: [] }, s.surfaces?.[surface]);
  return () => {
    for (const m of s.messages) if (m.id > from) m.surface = surface;
    for (const t of s.tasks ?? []) if (Number(t.id.slice(1)) > from) t.surface = surface;
    for (const p of s.plans ?? []) if (Number(p.id.slice(1)) > from && !p.by.startsWith('human:')) p.surface = surface;
    (s.surfaces ??= {})[surface] = take(s);
    move(home, s, Object.keys(home));
  };
}

/** A text from another surface than the reader's says so first. The coded readers know their lines by the beginning, so they pass it over. */
export const fromElsewhere = <T extends { text: string; surface?: string }>(m: T, here: string): T =>
  ((m.surface ?? HOME) === here ? m : { ...m, text: `On ${m.surface ?? HOME}: ${m.text}` });

/** The text says this surface by its name, as a word. */
export const namesSurface = (text: string, surface: string): boolean => ((text.toLowerCase().match(/[\w-]+/g) ?? []) as string[]).includes(surface.toLowerCase());

type Attacked = { by: string; helper?: string; late?: string[]; there?: string[]; unpicked?: boolean; answeredAt?: number };
type Leaving = { where?: Page; attacks?: Attacked[]; sentBack?: { agent: string }[]; claims: { id: string; owner: string }[]; losses?: Loss[]; turretJob?: string; zoneTurretJobs?: string[]; fuelClaims?: Record<string, { by: string }>; requests: { from: string; state: string }[] };

/** The agent has left this surface: it is nobody to call there, and what it held there is free for the others. */
export function leavePage(state: object, agent: string): void {
  const s = state as Leaving, not = (n: string) => n !== agent;
  delete s.where?.[agent];
  for (const a of s.attacks ?? []) {
    if (a.by === agent) { a.by = ''; a.unpicked = true; delete a.answeredAt; } // the next look there picks another
    if (a.helper === agent) delete a.helper;
    if (a.late) a.late = a.late.filter(not);
    if (a.there) a.there = a.there.filter(not);
  }
  s.sentBack = s.sentBack?.filter((e) => not(e.agent));
  s.claims = s.claims.filter((c) => not(c.owner));
  for (const l of s.losses ?? []) if (l.by === agent) release(l);
  if (s.turretJob === agent) delete s.turretJob;
  for (const [k, c] of Object.entries(s.fuelClaims ?? {})) if (c.by === agent) delete s.fuelClaims![k];
  if (s.zoneTurretJobs) s.zoneTurretJobs = s.zoneTurretJobs.filter(not);
  s.requests = s.requests.filter((r) => r.state !== 'open' || not(r.from));
}
