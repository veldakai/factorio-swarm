---
name: fulgora-base
version: 1
description: "Load when you stand on Fulgora, or pack for it: the first base there step by step with exact places and calls, up to electromagnetic science, the first electromagnetic plants and the silo for the way home; lightning, power for the dark, cargo of three rockets."
applies: starter-base-60, builder
---
# The first base on Fulgora (2.1.28)
Three tested layouts for `build_layout`: `fulgora-start`, `fulgora-scrap`, `fulgora-science`. All places are fixed; do not design your own. Facts, settings and numbers: `docs/layouts/fulgora-cargo.md`.
## Dangers
- Lightning strikes in 82 s of each 180 s day. Within 20 tiles of a lightning-rod nothing is hit. Never mine the ruin at -0.5, -0.5: it guards the landing.
- Rods give power only in a storm. Dark machines go on in the next storm: wait, do not rebuild.
- Oil can be walked on, not built on. No nests.
## Cargo
| Rocket | Load |
| --- | --- |
| 1 | 20 accumulator, 2 big-mining-drill, 3 substation, 40 steel-plate, 60 copper-cable, 20 stone-brick, 12 processing-unit, 10 concrete, 60 electronic-circuit, 60 iron-plate, 20 iron-gear-wheel, 1 steel-chest |
| 2 | 6 big-mining-drill, 1 foundry, 10 construction-robot, 14 logistic-robot |
| 3 | 200 electric-engine-unit, 200 steel-plate |

Everything else comes out of the scrap. Rods, recyclers and electromagnetic plants can only be made there.
## A. The first hour, alone, with rocket 1
1. `drop_to_planet`, then at once `orbital_drop` each kind of the load, count 0, the parts of the rods first: steel-plate, copper-cable, stone-brick. The ship leaves after 15 minutes at most. `take_from` the pods, all within 15 tiles of 0, 0; the ruin there keeps lightning off.
2. `craft` lightning-rod 5 (25 s). When a storm has just ended, `walk_to` -57, 86 (20 s, the only way in).
3. `build_layout` fulgora-start, `from` "1", `groups` 1: the rods (20 s). Then `from` "2", `groups` 1: accumulators and substations (30 s). From here you are safe.
4. `mine` fulgoran-ruin-vault at -75.75, 61.4 (10 s): opens recycling, gives 111 steel, 111 gears, 400 scrap. `mine` more ruins for steel and scrap.
5. `craft` scrap-recycling, 100 a call, 20 s each, until you hold 40 concrete, 80 gears, 40 steel-plate. `craft` recycler, 1 at a time (50 s).
6. `craft` a second steel-chest, `place` them at -75.5, 51.5 and -75.5, 52.5. `build_layout` fulgora-start, `from` "3", `groups` 2: two drills with two recyclers fill them. At first they stand dark half the time.
7. First 60 advanced-circuit: `craft` 12 efficiency-module with the 60 electronic-circuit of the cargo, `insert_into` 3 in each drill and recycler: never dark again. Then 10 minutes give about 550 gears, 100 steel, 150 concrete, 50 processing-unit, 70 advanced-circuit.
8. `craft` 7 substation (group 5 of fulgora-start), then 1 roboport, 1 storage-chest, 1 cargo-landing-pad; more recyclers next.
## B. Robots, with rocket 2
1. `build_layout` fulgora-scrap, `from` "1", `groups` 1: one roboport. `insert_into` it the robots. `place` storage-chest at -67.5, 45.5 and put all parts for the layouts into it: robots build from there. Without the landing pad cargo lies near 0, 0.
2. `from` "2", `groups` 2: landing pad and stations. **Before any belt runs**, `set_filter` on the 16 inserters, x -88.5 to -81.5 in this order:
   - y 43.5: holmium-ore, stone, processing-unit, steel-plate, electronic-circuit, copper-plate, iron-gear-wheel, advanced-circuit
   - y 45.5: ice, battery, low-density-structure, concrete, iron-plate, plastic-bar, solid-fuel, copper-cable
3. `limit_chest`: -86.5, 42.5 to 3 slots; -86.5, 46.5 to 2; -81.5, 42.5 to 2. The rest is recycled into green circuits, copper and plastic.
4. `pick_up_entity` both steel-chests, then `build_layout` with `from` "" and `groups` 0 again and again until nothing is open. Craft recyclers and accumulators first: more of them bring the rest.
## C. Science
`build_layout` fulgora-science, `from` a group's name, `groups` 1, then its `chest_request`s, each from close by:
| Group | Requests (requester-chest) |
| --- | --- |
| two more roboports | one after the other: each takes 100 MJ |
| holmium: machines, then holmium: pipes | -84.5, 80.5 ice 50; -76.5, 83.5 holmium-ore 60, stone 30. `limit_chest` -64.5, 84.5 to 2 |
| accumulator makers | -60.5, 41.5 and -64.5, 41.5: iron-plate 20, battery 50 each. `limit_chest` -60.5, 47.5 and -64.5, 47.5 to 1 |
| heavy oil and light oil | |
| refined concrete | -58.5, 88.5 concrete 100, steel-plate 10; put 160 iron-stick in by hand |
| electromagnetic plants, electrolyte pipes | -82.5, 72.5 stone 50; -72.5, 72.5 battery 20, electronic-circuit 80, holmium-plate 40; -66.5, 72.5 copper-plate 50, plastic-bar 50, holmium-plate 40 |
| science pack | -77.5, 72.5 accumulator 10 |

50 cast holmium-plate open the electromagnetic plant. Not made by hand: `mall_cell` electromagnetic-plant at x -87.5, y 52.5, target 4. The first supercapacitor opens the science pack. Packs lie in the chest at -75.5, 72.5.
## D. Power, then home
- `mall_cell` efficiency-module at x -87.5, y 59.5, target 80. `insert_into` 3 in each drill, recycler, electromagnetic plant and the foundry: 78. Load falls from about 10 to 3 MW, and the base no longer goes dark.
- `craft` rocket-silo with rocket 3, 1000 steel-plate, 1000 concrete, 200 processing-unit, 100 pipe. Group "way home: silo and rocket fuel", requests: -61.5, 74.5 processing-unit 50; -61.5, 75.5 low-density-structure 50; -61.5, 76.5 rocket-fuel 20; -65.5, 83.5 solid-fuel 100.
- Done when the packs grow for 10 minutes without your hands, about 10 a minute.
