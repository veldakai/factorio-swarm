// The words the game shows for a recipe, where they differ from its internal name with spaces for hyphens (English locale, 2.1.28).
// The game's searches (crafting list, recipe picker) look in the shown words: "long handed inserter" finds nothing there.
export const SHOWN_NAMES: Record<string, string> = {
  'long-handed-inserter': 'long-handed inserter', 'stone-wall': 'wall', 'small-lamp': 'lamp', 'capture-robot-rocket': 'capture bot rocket',
  'battery-equipment': 'personal battery', 'battery-mk2-equipment': 'personal battery mk2', 'battery-mk3-equipment': 'personal battery mk3',
  'discharge-defense-equipment': 'discharge defense', 'energy-shield-equipment': 'energy shield', 'energy-shield-mk2-equipment': 'energy shield mk2',
  'exoskeleton-equipment': 'exoskeleton', 'fission-reactor-equipment': 'portable fission reactor', 'fusion-reactor-equipment': 'portable fusion reactor',
  'night-vision-equipment': 'nightvision', 'personal-laser-defense-equipment': 'personal laser defense', 'personal-roboport-equipment': 'personal roboport',
  'personal-roboport-mk2-equipment': 'personal roboport mk2', 'solar-panel-equipment': 'portable solar panel',
  teslagun: 'tesla gun', 'fluoroketone-cooling': 'cooling hot fluoroketone',
  'uranium-235': 'uranium-235', 'uranium-238': 'uranium-238', // these keep their hyphen
};
/** What to type into a recipe search for this recipe. */
export const shownName = (recipe: string): string => SHOWN_NAMES[recipe] ?? recipe.replace(/-/g, ' ');
/** The same for a query: words(n) in Lua, from the argument A.shown. */
export const WORDS_LUA = "local function words(n) return A.shown[n] or (n:gsub('-', ' ')) end\n";

/** The same for the technology screen: technologies whose shown name differs (from the game's English locale files, 2.1.25). */
export const TECH_SHOWN_NAMES: Record<string, string> = {
  'artillery-shell-speed-1': 'artillery shell shooting speed', 'battery-equipment': 'personal battery', 'battery-mk2-equipment': 'personal battery mk2',
  'battery-mk3-equipment': 'personal battery mk3', 'discharge-defense-equipment': 'discharge defense', 'fission-reactor-equipment': 'portable fission reactor',
  'fusion-reactor-equipment': 'portable fusion reactor', 'land-mine': 'land mines', 'night-vision-equipment': 'nightvision equipment',
  'personal-laser-defense-equipment': 'personal laser defense', 'personal-roboport-equipment': 'personal roboport', 'personal-roboport-mk2-equipment': 'personal roboport mk2',
  'research-speed-1': 'lab research speed', 'research-speed-2': 'lab research speed', 'research-speed-3': 'lab research speed',
  'research-speed-4': 'lab research speed', 'research-speed-5': 'lab research speed', 'research-speed-6': 'lab research speed',
  'solar-panel-equipment': 'portable solar panel', 'worker-robots-speed-1': 'worker robot speed', 'worker-robots-speed-2': 'worker robot speed',
  'worker-robots-speed-3': 'worker robot speed', 'worker-robots-speed-4': 'worker robot speed', 'worker-robots-speed-5': 'worker robot speed',
  'worker-robots-speed-6': 'worker robot speed', 'worker-robots-speed-7': 'worker robot speed', 'worker-robots-storage-1': 'worker robot cargo size',
  'worker-robots-storage-2': 'worker robot cargo size', 'worker-robots-storage-3': 'worker robot cargo size',
};
