// The request groups of a platform's hub, ticked and unticked in its open window (platform_go, ship_request), and a small record on disk of what
// was left unfinished: groups this tool switched off for a moment and has not seen on again, since when a rocket's load has stood still, a ship it
// paused to change its plan, and a silo it has emptied for a stop that waits for requests.
// The record survives a stopped call and a restart of the agent, and any agent's next call mends what another left.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ancestry, centre, descendants, type Rect, type Tree } from '../layout.ts';
import { readJson, RUNTIME, writeJson } from '../paths.ts';
import type { Player } from '../player.ts';
import type { Shown } from './platform-go.ts';
import { query } from '../senses.ts';

type Hands = Pick<Player, 'bridge' | 'name' | 'click'>;
/** Whether each request group is ticked, in the order of the window; key names the ship in this game. */
export type Groups = { on: boolean[]; key: string; tick: number };
const GROUPS = `local P = game.get_player(A.player)
local e = P.opened_gui_type == defines.gui_type.entity and P.opened or nil
if not e or not e.valid or e.type ~= 'space-platform-hub' or e.force ~= P.force then return '{}' end
local groups = {}
for _, s in ipairs(e.get_logistic_sections().sections) do if s.is_manual then groups[#groups+1] = s.active end end
return helpers.table_to_json{on = groups, ship = e.surface.platform.index, tick = game.tick, map = tostring(game.surfaces[1].map_gen_settings.seed)}`;
/** null while no hub window is open. The map goes into the key as a hash only. */
export async function readGroups(h: Pick<Player, 'bridge' | 'name'>): Promise<Groups | null> {
  const r = await query(h.bridge, GROUPS, { player: h.name });
  if (r.ship === undefined) return null;
  return { on: Array.isArray(r.on) ? r.on : [], key: `${createHash('sha256').update(`ship ${r.map}`).digest('hex').slice(0, 12)}|${r.ship}`, tick: r.tick };
}
/** The boxes of the groups that are in sight, top to bottom. */
export function groupBoxes(t: Tree): Rect[] {
  const hub = t.widgets.find((w) => w.cls === 'SpacePlatformHubGui');
  return !hub ? [] : descendants(t, hub.i).filter((w) => w.cls === 'agui::CheckBox' && !!w.clip && w.clip.h >= w.rect.h / 2 && ancestry(t, w.i).includes('LogisticGuiSection')).map((w) => w.rect).sort((a, b) => a.y - b.y);
}

/** The ship is paused by a call that has not finished. on: that call wanted it on automatic. to: the planet it flew to. hold: that call was a hold, which touches only the
 *  stop where the ship stands: the rest of its plan is whole. was: the plan it had over a planet, from the stop where it stood on; ran: on automatic. */
export type Paused = { on: boolean; to?: string; hold?: true; was?: Shown[]; ran?: boolean };
/** emptied: a silo was emptied for this stay and loads again. */
type Records = Record<string, { off?: number[]; load?: { text: string; tick: number; since?: number }; paused?: Paused; emptied?: true }>;
/** Ticks a rocket's load has stood still, and since the plan waits for it in all. */
export type Load = { still: number; all: number };
/** FSWARM_SHIPS_FILE moves it (unit tests). */
const file = (): string => process.env.FSWARM_SHIPS_FILE ?? path.join(RUNTIME, 'ships.json');
const records = (): Records => readJson<Records>(file()) ?? {};
function put(key: string, part: Records[string]): void {
  const all = records(), next = { ...all[key], ...part };
  if (Object.values(next).every((x) => x === undefined)) { if (!all[key]) return; delete all[key]; } else all[key] = next;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  writeJson(file(), all);
}
export const recordOff = (key: string, off: number[] | undefined): void => put(key, { off });
export const recordPaused = (key: string, paused: Paused | undefined): void => put(key, { paused });
export const leftPaused = (key: string): Paused | undefined => records()[key]?.paused;
export const recordEmptied = (key: string, emptied: true | undefined): void => put(key, { emptied });
export const wasEmptied = (key: string): boolean => records()[key]?.emptied === true;
export const leftOff = (key: string): number[] => records()[key]?.off ?? [];
/** For how many ticks this load has stood still and has held the ship in all, as the calls saw it. anew: the count begins now. */
export function loadStill(key: string, text: string | null, tick: number, anew = false): Load {
  const was = records()[key]?.load, none = { still: 0, all: 0 };
  if (text === null) { if (was) put(key, { load: undefined }); return none; }
  if (anew || !was || was.tick > tick) { put(key, { load: { text, tick, since: tick } }); return none; }
  // Less in it than before, or not looked at for an hour: another rocket.
  const inside = (x: string): number => x.split(' ').reduce((n, r) => n + Number(r.split(':')[2] ?? 0), 0), same = was.text === text;
  const since = !same && (inside(text) < inside(was.text) || tick - was.tick > 216_000) ? tick : was.since ?? was.tick;
  if (!same) put(key, { load: { text, tick, since } });
  return { still: same ? tick - was.tick : 0, all: tick - since };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Clicks the boxes of these groups until they are all on or all off; false when that did not come, or the window does not show every box. No wait in it that a stopped call skips: a cleanup uses it. */
export async function switchGroups(h: Hands, tree: () => Promise<Tree | null>, which: number[], want: boolean): Promise<boolean> {
  const first = await readGroups(h);
  if (first && which.every((k) => first.on[k] === want)) return true;
  const t = await tree(), boxes = t ? groupBoxes(t) : [];
  if (!first || boxes.length !== first.on.length) return false;
  for (const k of which) if ((await readGroups(h))?.on[k] === !want) await h.click(centre(boxes[k]));
  for (const end = Date.now() + 1200; ;) {
    const now = await readGroups(h);
    if (now && which.every((k) => now.on[k] === want)) return true;
    if (Date.now() > end) return false;
    await sleep(60);
  }
}
/** With the hub window open: groups an earlier call switched off and did not get on again are ticked. What was done, in words, or ''. */
export async function mendGroups(h: Hands, tree: () => Promise<Tree | null>): Promise<string> {
  const g = await readGroups(h), left = g ? leftOff(g.key) : [];
  if (!g || !left.length) return '';
  const off = left.filter((k) => g.on[k] === false), names = off.map((k) => k + 1).join(' and ');
  if (off.length && !(await switchGroups(h, tree, off, true))) return `request group ${names} of the hub is off since a call of platform_go that was stopped, and could not be switched on: no rocket is loaded for it. Next: call again`;
  recordOff(g.key, undefined);
  return off.length ? `request group ${names} of the hub was still off from a call of platform_go that was stopped: it is on again` : '';
}
