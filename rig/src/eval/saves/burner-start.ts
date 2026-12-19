// Builder of the milestone save "burner-start": a fresh map with the ground within 160 tiles of spawn already generated, so an
// episode does not wait for map generation and every run sees the same ground. Nothing is placed and nothing is charted
// (a headless server with no player never processes chart requests: measured 2.1.25). The character is not in a save:
// the kit below is what a case gives with `give` fixtures. Changing this file makes the save stale (its hash is in
// eval/saves/manifest.json).
export const parent = 'fresh';
export const kit = { 'burner-mining-drill': 1, 'stone-furnace': 1, 'iron-plate': 8, wood: 1 };
export const RADIUS = 160;

/** `lua` runs server-side Lua and returns its value. Returns the names of the truth checks that failed (none: the save is good). */
export async function build(lua: (code: string) => Promise<any>): Promise<string[]> {
  await lua(`
    local s = game.surfaces[1]
    local sp = game.forces.player.get_spawn_position(s)
    s.request_to_generate_chunks(sp, 6)
    s.force_generate_chunk_requests()
    return true`);
  const t = await lua(`
    local s = game.surfaces[1]
    local sp = game.forces.player.get_spawn_position(s)
    local function generated(dx, dy) return s.is_chunk_generated({math.floor((sp.x + dx) / 32), math.floor((sp.y + dy) / 32)}) end
    return {generated_spawn = generated(0, 0), generated_edge = generated(${RADIUS - 40}, 0) and generated(-${RADIUS - 40}, 0) and generated(0, ${RADIUS - 40}) and generated(0, -${RADIUS - 40}),
      iron = s.count_entities_filtered{name = 'iron-ore', position = sp, radius = ${RADIUS}} > 0, early = game.tick < 20000, no_players = #game.players == 0}`);
  return Object.entries(t as Record<string, boolean>).filter(([, ok]) => !ok).map(([k]) => k);
}
