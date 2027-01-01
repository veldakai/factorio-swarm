// The ledger of a space platform: everything about its ammunition, turrets, hub, tanks, reactor and requests in a few lines, and the
// departure gates that platform_go judges beside magazines and fluids. The facts come from platform_go's look (the panel of every
// turret, tank, thruster and reactor, the open hub window, the landing pad below); nothing here clicks or changes anything.
import { query } from '../senses.ts';
import { SLOTS_LUA, type Slot } from './request-window.ts';
import type { Player } from '../player.ts';

export type Weapon = { name: string; x: number; y: number; ammo: Record<string, number> };
export type Reactor = { name: string; x: number; y: number; temperature: number; fuel: Record<string, number>; burnt: Record<string, number> };
/** One gate of a departure. short: why it refuses, absent when it holds. */
export type Gate = { label: string; have: number; need: number; short?: string; /** Of an ammunition gate: what is missing, and the bare turrets in words. */ item?: string; turrets?: string };

export const ROCKETS = ['rocket', 'explosive-rocket', 'atomic-bomb'];
export const RAILGUN_AMMO = ['railgun-ammo'];
const AMMO = /(-magazine|-ammo|^rocket|^explosive-rocket|^atomic-bomb)$/;
const GUN = 'gun-turret';
const TURRET_AMMO: Record<string, string> = { [GUN]: 'firearm-magazine', 'rocket-turret': 'rocket', 'railgun-turret': 'railgun-ammo' };
export const NO_SLOT = 'the hub has 0 free slots, 1 needed: a full hub stops the crushers and the thrusters starve';

const total = (c: Record<string, number>, names?: string[]): number => (names ?? Object.keys(c)).reduce((n, k) => n + (c[k] ?? 0), 0);
const at = (p: { x: number; y: number }): string => `${Math.round(p.x * 10) / 10}, ${Math.round(p.y * 10) / 10}`;
const items = (c: Record<string, number>): string => Object.entries(c).filter(([, n]) => n > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${Math.floor(n)} ${k}`).join(', ') || 'none';
const kinds = (w: Weapon[]): [string, Weapon[]][] => [...new Set(w.map((x) => x.name))].sort().map((n) => [n, w.filter((x) => x.name === n)]);

export type GateInput = {
  weapons?: Weapon[]; /** Free slots of the hub; unknown: not judged. */ free?: number;
  /** What the hub holds of rockets and railgun rounds. */ rockets?: number; railgun_ammo?: number;
};
export type Mins = { rockets?: number; railgun?: number };
/** The gates beside magazines and fluids: every turret of every kind loaded (gun turrets with at least gunLeast), the minimums the
 *  call gave, and a free hub slot. */
export function ammoGates(r: GateInput, min: Mins, gunLeast = 1): Gate[] {
  const out: Gate[] = [];
  for (const [name, all] of kinds(r.weapons ?? [])) {
    const least = name === GUN ? gunLeast : 1, bare = all.filter((t) => total(t.ammo) < least), have = all.length - bare.length;
    out.push({ label: `${name} loaded`, have, need: all.length, item: TURRET_AMMO[name], turrets: `${name} at ${bare.map(at).join('; ')}`,
      ...(bare.length ? { short: `${name}: ${have} of ${all.length} loaded, all ${all.length} needed (empty or short at ${bare.map(at).join('; ')})` } : {}) });
  }
  for (const [label, have, need, param] of [['rockets', r.rockets ?? 0, min.rockets, 'min_rockets'], ['railgun-ammo', r.railgun_ammo ?? 0, min.railgun, 'min_railgun_ammo']] as const) {
    if (!need) continue;
    out.push({ label: `${label} in the hub`, have, need, item: label === 'rockets' ? 'rocket' : label, ...(have < need ? { short: `the hub has ${have} ${label}, ${need} needed (${param})` } : {}) });
  }
  if (r.free !== undefined) out.push({ label: 'free hub slots', have: r.free, need: 1, ...(r.free < 1 ? { short: NO_SLOT } : {}) });
  return out;
}

export type LedgerData = {
  size: number; free: number; hub: Record<string, number>; weapons: Weapon[];
  fluids: Record<string, number>; thrusters: { x: number; y: number; fuel: number; oxidizer: number }[]; reactors: Reactor[];
  requests: Slot[]; /** The planet it stands over; null: under way. */ over: string | null;
  /** What the landing pad below asks for and the hub holds. */ atRisk: { item: string; count: number }[];
  gates: Gate[]; /** What the gates do not say: nothing holds it here, say. */ gateNote?: string;
};
/** One line a group. */
export function ledgerLines(d: LedgerData): string[] {
  const turrets = kinds(d.weapons).map(([name, all]) => `${name} ${all.length}: ${all.map((t) => `${at(t)} ${total(t.ammo) ? items(t.ammo) : 'EMPTY'}`).join(' | ')}`);
  const ammo: Record<string, number> = {};
  for (const source of [d.hub, ...d.weapons.map((t) => t.ammo)]) for (const [k, n] of Object.entries(source)) if (AMMO.test(k)) ammo[k] = (ammo[k] ?? 0) + n;
  const asked = d.requests.filter((r) => r.min > 0).map((r) => `${r.min} ${r.name} from ${r.from ?? 'any planet'} (${d.hub[r.name] ?? 0} aboard)`).join(', ');
  return [
    `hub: ${d.size - d.free} of ${d.size} slots used, ${d.free} free (cargo bays included): ${items(d.hub)}`,
    `turrets: ${turrets.join('; ') || 'none'}`,
    `ammunition in hub and turrets together (belts not counted): ${items(ammo)}`,
    `fluids in tanks and thrusters: ${items(d.fluids)}. Thrusters: ${d.thrusters.map((t) => `${at(t)} fuel ${t.fuel}, oxidizer ${t.oxidizer}`).join(' | ') || 'none'}`,
    `spares in hub: ${d.hub['repair-pack'] ?? 0} repair-pack, ${d.hub['space-platform-foundation'] ?? 0} space-platform-foundation`,
    `reactor: ${d.reactors.map((r) => `${at(r)} ${Math.round(r.temperature)} C, fuel ${items(r.fuel)}, burnt ${items(r.burnt)}`).join(' | ') || 'none'}`,
    `requests: ${asked || 'none'}`,
    d.over === null ? 'at risk: under way, no landing pad below' : `at risk (the landing pad on ${d.over} asks for it and takes it): ${d.atRisk.map((x) => `${x.count} ${x.item}`).join(', ') || 'nothing'}`,
    `gates have/need: ${d.gates.map((g) => `${g.label} ${g.have}/${g.need}${g.short ? ' SHORT' : ''}`).join('; ')}${d.gateNote ? `. ${d.gateNote}` : ''}`,
  ];
}

/** The items the landing pads on the planet under the viewed platform request. */
const PAD_ASKS = SLOTS_LUA + `local P = game.get_player(A.player)
local q = P.surface.platform
if not q or q.force ~= P.force or not q.space_location then return '{}' end
local w, seen, o = game.planets[q.space_location.name], {}, {}
for _, z in ipairs(w and w.surface and w.surface.find_entities_filtered{name = 'cargo-landing-pad', force = P.force} or {}) do
  for _, s in ipairs(z.get_logistic_sections().sections) do if s.active then for _, x in ipairs(slots(s)) do
    if x.min > 0 and not seen[x.name] then seen[x.name] = true o[#o+1] = x.name end
  end end end
end
return helpers.table_to_json{planet = q.space_location.name, items = #o > 0 and o or nil}`;
export async function readPadAsks(h: Pick<Player, 'bridge' | 'name'>): Promise<{ planet: string; items: string[] } | null> {
  const r = await query(h.bridge, PAD_ASKS, { player: h.name });
  return r.planet ? { planet: r.planet, items: Array.isArray(r.items) ? r.items : [] } : null;
}
