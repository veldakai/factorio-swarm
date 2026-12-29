---
name: fulgora-base
version: 9
description: "Load when you stand on Fulgora, or pack for it: the first base there step by step, up to electromagnetic science and the silo for the way home; lightning, power for the dark, cargo of three rockets."
applies: starter-base-60, builder
---
# The first base on Fulgora (2.1.28)
Three layouts for `build_layout`: `fulgora-start`, `fulgora-scrap`, `fulgora-science`. All places are fixed: design nothing.
## Dangers
- Lightning strikes in 82 s of each 180 s day. Within 20 tiles of a lightning-rod you are safe. Never mine the ruin at -0.5, -0.5: it guards the landing.
- Rods give power only in a storm. Dark machines go on in the next: wait.
- Clearing an island: chests and machines first, then roboports and power, rods last, else lightning wrecks it.
- Oil can be walked on, not built on. Cross it when a storm has just ended. No nests.
## Cargo
- Rocket 1: 20 accumulator, 2 big-mining-drill, 3 substation, 40 steel-plate, 60 copper-cable, 20 stone-brick, 12 processing-unit, 10 concrete, 60 electronic-circuit, 60 iron-plate, 20 iron-gear-wheel, 1 steel-chest.
- Rocket 2: 6 big-mining-drill, 1 foundry, 10 construction-robot, 14 logistic-robot.
- Rocket 3: 200 electric-engine-unit, 200 steel-plate.

All else comes out of scrap. Fulgora needs its own mall (playbook mall), fed from the sort chests. **Every load**: when the ship is overhead, `orbital_drop` each kind, count 0. The ship stays at most 15 minutes, leaves at 440 magazines. `take_from` the pods within 15 tiles of 0, 0, or the cargo-landing-pad at -60, 62 once it stands.
## A. The first hour, alone, with rocket 1
1. `drop_to_planet`, then bring down rocket 1, the parts of the rods first: steel-plate, copper-cable, stone-brick.
2. `craft` lightning-rod 5 (25 s). After a storm `walk_to` -57, 86 (20 s, the only way in).
3. `build_layout` fulgora-start, `from` "1", `groups` 1: the rods. Then `from` "2", `groups` 1: accumulators and substations.
4. `mine` fulgoran-ruin-vault at -75.75, 61.4 (10 s): opens recycling. `mine` all ruins of this isle: 330 steel, 330 gears, 780 scrap.
5. `craft` scrap-recycling, 100 a call, until you hold 40 concrete, 80 gears, 40 steel-plate. `craft` 2 recycler.
6. `craft` a second steel-chest, `place` them at -75.5, 51.5 and -75.5, 52.5. `build_layout` fulgora-start, `from` "3", `groups` 2: two drills and recyclers fill them, dark half the time.
7. First 60 advanced-circuit: `craft` 12 efficiency-module with the 60 electronic-circuit, `insert_into` 3 in each drill and recycler: no longer dark. Now 10 minutes give about 550 gears, 100 steel, 150 concrete, 50 processing-unit, 70 advanced-circuit.
8. Scrap gives no iron-plate and no electronic-circuit. `craft` 1 recycler, 1 steel-chest. `place` the recycler at -78, 57, direction east, the chest at -75.5, 56.5: it empties there. `insert_into` the recycler 100 iron-gear-wheel, four times: about 200 iron-plate. Then 30 processing-unit: 150 electronic-circuit. `take_from` the chest.
9. `craft` 7 substation. `build_layout` fulgora-start, `from` "5", `groups` 1: they power roboport and stations. `craft` 1 roboport, 1 storage-chest, 1 cargo-landing-pad.
## B. Robots, with rocket 2
1. `build_layout` fulgora-scrap, `from` "1", `groups` 1: one roboport. `insert_into` it the robots. `place` storage-chest at -67.5, 45.5: robots build from there: put all parts in, also the 6 drills.
2. `craft` 26 fast-inserter, 16 passive-provider-chest. `from` "2", `groups` 2: landing pad and stations. The tool also sets the 16 filters and four chest limits, and lays no belt before the filters are right. **Before any belt runs** call it again until group 3 stands and `settings` has no `not_set`.
3. What the full chests do not take becomes iron-plate, green circuits, copper, plastic.
4. `craft` 89 fast-transport-belt, 5 recycler. With these in the storage-chest `pick_up_entity` the three steel-chests, then `build_layout` with `from` "" and `groups` 0. Then `craft` 5 more recycler and 81 accumulator, and call it again until nothing is open.
## Surplus: never a lock
A recycler that cannot drop takes no new input. So its drop tile must always have room: the next recycler, or a chest robots empty. Never bare ground or a belt that can fill, above all none back to itself or the sort belt: it locks for good (processing-unit, low-density-structure, advanced-circuit even multiply).
- Chain: an inserter takes surplus off the sort belt's end into recycler 1; 2 and 3 stand directly behind, same facing, no inserter or belt between; last drop tile: active-provider-chest. E.g. recyclers -210,87 -210,91 -210,95 facing south, chest -209.5,97.5. Each destroys three quarters.
- Add chains until no scrap recycler waits for space.
- Locked: empty its output by hand once, fix its drop tile.
- `fulgora-scrap`'s surplus recyclers feed a return belt: they can lock. Use chains.
## C. Science
`build_layout` fulgora-science with `dry_run` true lists the missing parts. `craft` them from the sort chests into the storage-chest; keep pipe-to-ground in your bag, only you lay it. Then for each group `from` its name, `groups` 1. The tool sets requests and limits too: call it again while `settings` has `not_set`. By hand only:
- two more roboports: one after the other.
- holmium: machines (foundry of rocket 2), then holmium: pipes. holmium-plate takes holmium-solution: a foundry or an assembling-machine-2 or 3.
- accumulator makers.
- heavy oil and light oil (heavy-oil: offshore-pump on the oil sea, no pumpjack); refined concrete: put 160 iron-stick into the chest at -58.5, 88.5.
- `mall_cell` electromagnetic-plant at x -87.5, y 52.5, target 4: opened by 50 cast holmium-plate.
- electromagnetic plants, electrolyte pipes, science pack (opened by the first supercapacitor): `base_layout` fulgora-science-cell, group cell. Near a roboport, find true; take a place `at` with all chests within 25 tiles of it in x and y, else requests go unfilled. `route_pipe` holmium-solution to end at `at`+(0,3), heavy-oil at `at`+(-7,0), never swapped. Request stone at `at`+(-3,-4), accumulator +(2,-4), supercapacitor +(3,-4); packs: +(4,-4).
- Before giving a step up over a recipe, `look_recipe`.
## D. Power, then home
- `mall_cell` efficiency-module at x -87.5, y 59.5, target 80. `insert_into` 3 in each drill, recycler, electromagnetic plant and the foundry: 78. Never dark again.
- `craft` rocket-silo. From rocket 3: 200 electric-engine-unit, 200 steel-plate. From the base: 800 steel-plate, 1000 concrete, 200 processing-unit, 100 pipe.
- `build_layout` fulgora-science, `from` "way home: silo and rocket fuel": the silo and its requests.
- Done: 10 minutes without your hands, about 10 packs a minute.
