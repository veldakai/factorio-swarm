---
name: uranium
version: 1
description: "Load before mining uranium-ore or building centrifuges: sulfuric-acid to the drills, uranium-processing, how much ore the road to the edge needs (little), Kovarex skipped."
short: before mining uranium or building centrifuges
applies: starter-base-60, builder
---
# Uranium

No technology on the way to `stellar-discovery-solar-system-edge` needs uranium. Build it only for what is
asked below, in game 2.1.28 numbers; nobody of us has built it yet.

| Use | Takes | Research |
|-|-|-|
| uranium-fuel-cell (reactor on a ship: 200 s each) | 10 iron-plate, 1 U-235, 19 U-238 give 10 | nuclear-power |
| uranium-rounds-magazine | 1 piercing-rounds-magazine, 1 U-238 | uranium-ammo (needs military-4, tank) |
| biolab (labs use half the packs) | 3 U-235, 10 biter-egg, more | biolab |

railgun-ammo takes none. atomic-bomb and captive-biter-spawner are not on the road.

## How much ore
- `uranium-processing`: 10 ore, 12 s, gives 1 U-238 (99.3 %) or 1 U-235 (0.7 %), so 14,000 ore give about
  1390 U-238 and 10 U-235.
- The edge ship of road-to-the-edge (30 fuel cells, 1300 rounds) takes 3 U-235 and about 1360 U-238:
  **about 14,000 ore** and as much acid. The 7 spare U-235 make 2 biolabs.
- Rounds also take 1300 piercing-rounds-magazine: about 8500 iron-plate and 1300 copper-plate.
- Fuel cells only: 3 U-235 need about 4,300 ore.
- **Skip kovarex-enrichment-process**: its 40 U-235 to start are about 57,000 ore.

## Machines
- Research uranium-mining (needs concrete); mining the first ore opens uranium-processing.
- 15 electric drills mine 225 ore a minute (big ones: 3), 5 centrifuges take it (1 takes 50 a minute):
  14,000 ore in an hour. 2 productivity-module in a centrifuge: about 7 % less ore, 10 % slower.
- A centrifuge: 100 concrete, 50 steel-plate, 100 advanced-circuit, 100 iron-gear-wheel; 350 kW.
- Acid: 1 a ore (wiki; the game data says `fluid_amount` 10 for 10 ore). One chemical plant makes 50 a second, far
  more than needed; for 14,000: 1400 sulfur, 280 iron-plate, 28,000 water.

## Build it
1. Acid: a chemical plant on `sulfuric-acid` near water, or beside the acid of processing-unit.
2. Drills with `build_plan`, side by side in a row facing one ore belt: they pass the acid on through their sides.
   `build_mine` lays no acid pipe.
3. `route_pipe` with fluid "sulfuric-acid" to the side of the end drill of each row; `look_at` it for the pipe tile.
4. Ore by `route_belt` to the centrifuges; `set_recipe` uranium-processing; inserters take both kinds into chests
   (`set_filter` one kind each).
5. Check: a drill that says it lacks fluid means the pipe, not the ore.
6. When the chests hold what is asked, stop: take up nothing, limit the chests with `limit_chest`.
