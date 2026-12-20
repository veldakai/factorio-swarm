// Ground truth of the default map's enemies for one milestone episode, read over RCON by the runner (never by the agent):
// did the character die, was it hurt, how many enemy units came within 50 tiles. Sampled with the truth polls, so a
// fight shorter than the sampling gap can be missed; the numbers are lower bounds.

/** The Lua of one sample; P is the slot's player. */
export const THREAT_LUA = `
local c = P.character
if not (c and c.valid) then return {alive = false} end
local near = P.surface.find_entities_filtered{position = c.position, radius = 50, force = 'enemy', type = 'unit'}
return {alive = true, unit = c.unit_number, health = c.health, max = c.max_health, near = #near}`;

export type ThreatSample = { alive: boolean; unit?: number; health?: number; max?: number; near?: number };
export type Threat = { deaths: number; attacked: boolean; minHealthPct: number; maxNear50: number; samples: number };

/** Folds the samples of one episode. A death is a sample with no character, or a new character body after the first
 *  (a respawn is a new unit number); consecutive dead samples count once. Attacked: health below max in any sample. */
export function foldThreat(samples: (ThreatSample | null | undefined)[]): Threat {
  let deaths = 0, attacked = false, minPct = 100, maxNear = 0, n = 0, lastUnit: number | undefined, wasDead = false;
  for (const s of samples) {
    if (!s) continue;
    n++;
    if (!s.alive) { if (!wasDead) deaths++; wasDead = true; continue; }
    if (wasDead) { wasDead = false; lastUnit = s.unit; continue; } // the respawn after a counted death
    if (lastUnit !== undefined && s.unit !== undefined && s.unit !== lastUnit) deaths++;
    lastUnit = s.unit ?? lastUnit;
    if (typeof s.health === 'number' && typeof s.max === 'number' && s.max > 0) {
      const pct = (s.health / s.max) * 100;
      if (pct < 100) attacked = true;
      minPct = Math.min(minPct, pct);
    }
    maxNear = Math.max(maxNear, Number(s.near) || 0);
  }
  if (deaths > 0) attacked = true;
  return { deaths, attacked, minHealthPct: Math.round(minPct), maxNear50: maxNear, samples: n };
}
