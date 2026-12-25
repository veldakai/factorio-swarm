// Test helper: prototypes of the parts of the ready base (rig/data/bases), as the client would give them: sizes, and which hold a fluid.
const SIZE: Record<string, [number, number]> = { 'oil-refinery': [5, 5], foundry: [5, 5], 'steam-engine': [3, 5], 'big-electric-pole': [2, 2], substation: [2, 2], 'chemical-plant': [3, 3], 'assembling-machine-2': [3, 3], 'electric-furnace': [3, 3] };
const FLUID = /pipe|plant|refinery|engine|foundry/;
export const protosOf = (names: string[]) => Object.fromEntries(names.map((n) => {
  const [w, h] = SIZE[n] ?? [1, 1];
  return [n, { name: n, item: n, supports_direction: true, tile_width: w, tile_height: h, max_underground: 5,
    box: { left_top: { x: -w / 2 + 0.1, y: -h / 2 + 0.1 }, right_bottom: { x: w / 2 - 0.1, y: h / 2 - 0.1 } }, fluidboxes: FLUID.test(n) ? [{ production: 'none', conns: [] }] : [] }];
}));
