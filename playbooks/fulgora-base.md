---
name: fulgora-base
version: 10
description: "Load when you stand on Fulgora, or pack for it: the first base there step by step, up to electromagnetic science and the silo for the way home; lightning, power for the dark, cargo of three rockets."
applies: starter-base-60, builder
---
# The first base on Fulgora (2.1.28)
Layouts for `build_layout`: `fulgora-start`, `fulgora-scrap`, `fulgora-science`, all places fixed.
## Dangers
- Lightning: 82 s of each 180 s day; safe within 20 tiles of a lightning-rod. Never mine the ruin at -0.5, -0.5: it guards the landing.
- Rods give power only in a storm.
- Robots die outside rods: one network per isle, none over oil; goods between isles go by train or ship, not robot or car.
- Join roboports across gaps only if rods (30 tiles apart at most) cover the whole flight.
- Clearing an island: chests and machines, then roboports and power, rods last (lightning).
- Oil: cross just after a storm; unbuildable, no nests.
## Cargo
- Rocket 1: 20 accumulator, 2 big-mining-drill, 3 substation, 40 steel-plate, 60 copper-cable, 20 stone-brick, 12 processing-unit, 10 concrete, 60 electronic-circuit, 60 iron-plate, 20 iron-gear-wheel, 1 steel-chest.
- Rocket 2: 6 big-mining-drill, 1 foundry, 10 construction-robot, 14 logistic-robot.
- Rocket 3: 200 electric-engine-unit, 200 steel-plate.

All else comes from scrap; own mall (playbook mall) fed by the sort chests. **Each load**: `orbital_drop` each kind, count 0 (ship leaves within 15 minutes, or at 440 magazines). `take_from` pods within 15 tiles of 0, 0, later the cargo-landing-pad at -60, 62.
## A. The first hour, alone, with rocket 1
1. `drop_to_planet`; rocket 1, rod parts first: steel-plate, copper-cable, stone-brick.
2. `craft` lightning-rod 5. After a storm `walk_to` -57, 86 (the only way in).
3. `build_layout` fulgora-start, `from` "1", `groups` 1: the rods. Then `from` "2", `groups` 1: accumulators and substations.
4. `mine` fulgoran-ruin-vault at -75.75, 61.4 (opens recycling). `mine` all ruins of this isle: 330 steel, 330 gears, 780 scrap.
5. `craft` scrap-recycling, 100 a call, until you hold 40 concrete, 80 gears, 40 steel-plate. `craft` 2 recycler.
6. `craft` a second steel-chest, `place` both at -75.5, 51.5 and 52.5. `build_layout` fulgora-start, `from` "3", `groups` 2: drills and recyclers fill them, dark half the time.
7. First 60 advanced-circuit: `craft` 12 efficiency-module, `insert_into` 3 in each drill and recycler: never dark; 10 minutes: 550 gears, 100 steel, 150 concrete, 50 processing-unit, 70 advanced-circuit.
8. No iron-plate or electronic-circuit in scrap: `craft` 1 recycler, 1 steel-chest; `place` the recycler at -78, 57, direction east, the chest at -75.5, 56.5: it empties there. `insert_into` it 100 iron-gear-wheel four times (200 iron-plate), then 30 processing-unit (150 electronic-circuit); `take_from` the chest.
9. `craft` 7 substation, `build_layout` fulgora-start, `from` "5", `groups` 1 (power for roboport and stations). `craft` 1 roboport, 1 storage-chest, 1 cargo-landing-pad.
## B. Robots, with rocket 2
1. `build_layout` fulgora-scrap, `from` "1", `groups` 1: one roboport; `insert_into` it the robots. `place` storage-chest at -67.5, 45.5, put all parts in, the 6 drills too: robots build from there.
2. `craft` 26 fast-inserter, 16 passive-provider-chest. `from` "2", `groups` 2: landing pad and stations, 16 filters, four chest limits. **Before any belt runs** call again until group 3 stands and `settings` has no `not_set`.
3. What full chests do not take must reach a destroyer (Surplus) before the belt runs.
4. `craft` 89 fast-transport-belt, 5 recycler into the storage-chest, `pick_up_entity` the three steel-chests, `build_layout` `from` "", `groups` 0. Then `craft` 5 recycler, 81 accumulator and call again until nothing is open.
## Surplus: never a lock
- One kind nobody takes stops every scrap recycler: each needs use, capped reserve, destroyer.
- A recycler's drop tile must always have room (next recycler or an emptied chest): never a belt that can fill or lead back to the sort, it locks for good. `fulgora-scrap`'s return belt can: use chains.
- Destroyer (untried): 2 recyclers facing each other, one inserter from a requester-chest of one kind, beside a roboport. `wire` inserter to roboport, KIND > cap.
- Caps: iron-gear-wheel, concrete, steel-plate, processing-unit 2000; solid-fuel, battery, copper-cable, advanced-circuit, low-density-structure 1000; stone, ice 500. Never destroy holmium-ore, holmium-plate, supercapacitor, superconductor.
- Kinds that split (circuits, structures; concrete if a pair stalls): 3 recyclers in line, no inserter or belt between, into an active-provider-chest; destroyers take the parts. E.g. -210,87 -210,91 -210,95 facing south, chest -209.5,97.5.
- Storage chests: filter each to one kind, slot limit cap / stack size; keep 2 unfiltered.
- Check: `look_at` each scrap recycler twice, 30 s apart; waiting for space = give the full kind a destroyer, not hand emptying.
## C. Science
`build_layout` fulgora-science, `dry_run` true lists missing parts: `craft` them into the storage-chest (keep pipe-to-ground in bag). Then `from` each group's name, `groups` 1, until `settings` has no `not_set`. By hand:
- two more roboports, one by one.
- holmium: machines (foundry of rocket 2), then holmium: pipes; holmium-plate takes holmium-solution in a foundry or assembling-machine-2 or 3.
- Holmium-ore comes only from scrap: make holmium, solution and plates on that isle; move plates, not ore.
- Stop at 3000 electromagnetic-science-pack: `wire` the pack plant's output inserter to the roboport, pack < 3000 (untried). Then `ship_request` them from fulgora: 1000 a rocket.
- Every 10 min `look_production`: scrap used 0 = depleted drill; move it (big-mining-drill) first.
- accumulator makers; heavy oil and light oil (offshore-pump on the oil sea, no pumpjack); for refined concrete 160 iron-stick into the chest at -58.5, 88.5.
- `mall_cell` electromagnetic-plant at x -87.5, y 52.5, target 4: opened by 50 cast holmium-plate.
- electromagnetic plants, electrolyte pipes, science pack (opened by the first supercapacitor): `base_layout` fulgora-science-cell, group cell, find true near a roboport; place `at` with all chests within 25 tiles in x and y, else unfilled. `route_pipe` holmium-solution ends at `at`+(0,3), heavy-oil at `at`+(-7,0), never swapped. Request stone at +(-3,-4), accumulator +(2,-4), supercapacitor +(3,-4), packs +(4,-4).
- `look_recipe` before giving up.
## D. Power, then home
- `mall_cell` efficiency-module at x -87.5, y 59.5, target 80; `insert_into` 3 in every drill, recycler, electromagnetic plant, foundry.
- `craft` rocket-silo. Rocket 3: 200 electric-engine-unit, 200 steel-plate; base: 800 steel-plate, 1000 concrete, 200 processing-unit, 100 pipe.
- `build_layout` fulgora-science, `from` "way home: silo and rocket fuel".
- Done: 10 minutes hands-off, about 10 packs a minute.
