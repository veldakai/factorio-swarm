---
name: fulgora-base
version: 13
description: "Load on Fulgora or packing for it: first base to science and silo, lightning, cargo."
short: on Fulgora or packing for it
applies: starter-base-60, builder
---
# The first base on Fulgora (2.1.28)
`build_layout` fulgora-start, -scrap, -science fit one map only (seed 3315576535). `dry_run` true first; go to the first section not standing.
## Dangers
- Lightning: 82 s of each 180 s day; safe within 15 tiles of a lightning-rod. Never mine the guard ruin at -0.5, -0.5.
- Before walking to an alert: a rod within 15 tiles of the way and the goal, else wait out the storm.
- Rods power only in storms. Robots die outside rods: one network per isle, none over oil; between isles: train (`rail_bridge`) or ship.
- Join roboports across gaps only if rods (at most 30 tiles apart) cover the flight.
- Clearing an island: rods last.
- Oil: cross after a storm; only rail supports stand on it.
## Cargo
- Rocket 1: 20 accumulator, 2 big-mining-drill, 3 substation, 56 steel-plate, 84 copper-cable, 28 stone-brick, 12 processing-unit, 60 electronic-circuit, 60 iron-plate, 20 iron-gear-wheel, 1 steel-chest.
- Rocket 2: 6 big-mining-drill, 1 foundry, 10 construction-robot, 14 logistic-robot.
- Rocket 3: 200 electric-engine-unit, 200 steel-plate.

All else comes from scrap (mall: playbook mall). **Each load**: `orbital_drop` each kind, count 0; `take_from` pods within 15 tiles of 0, 0, later the cargo-landing-pad at -60, 62.
## A. The first hour, alone, with rocket 1
1. `drop_to_planet`; rocket 1, rod parts: steel-plate, copper-cable, stone-brick.
2. `craft` lightning-rod 7 (2 are for B). After a storm `walk_to` -57, 86.
3. `build_layout` fulgora-start, `from` "1", `groups` 1: the rods. Then `from` "2", `groups` 1: accumulators and substations.
4. `mine` fulgoran-ruin-vault at -75.75, 61.4 (opens recycling); `mine` all ruins of this isle: 330 steel, 330 gears, 780 scrap.
5. `craft` scrap-recycling, 100 a call, until you hold 40 concrete, 80 gears, 40 steel-plate. `craft` 2 recycler.
6. `craft` a second steel-chest, `place` both at -75.5, 51.5 and 52.5. `build_layout` fulgora-start, `from` "3", `groups` 2: drills fill them, half dark.
7. At 60 advanced-circuit: `craft` 12 efficiency-module, `insert_into` 3 in each drill and recycler: never dark.
8. Scrap holds no plates or green circuits: `craft` 1 recycler, 1 steel-chest; `place` the recycler at -78, 57, direction east, the chest at -75.5, 56.5: it empties there. `insert_into` it 100 iron-gear-wheel five times (250 iron-plate), then 40 processing-unit (200 electronic-circuit); `take_from` the chest.
9. `craft` 7 substation, `build_layout` fulgora-start, `from` "5", `groups` 1 (roboport and station power). `craft` 4 substation, 1 roboport, 7 storage-chest, 1 cargo-landing-pad.
## B. Robots, with rocket 2
1. `build_layout` fulgora-scrap, `from` "1", `groups` 1: one roboport; `insert_into` it the robots. `place` storage-chest at -67.5, 45.5, put all parts in, the 6 drills and 2 rods too: robots build from there.
2. `craft` 27 fast-inserter, 2 passive-provider-chest, 13 active-provider-chest, 15 requester-chest, 4 recycler. `from` "2", `groups` 4: landing pad, stations with 12 filters, two destroyers, 6 storage chests. **Before any belt runs** call again until group 5 stands and `settings` has no `not_set`.
3. Wire and request the gear and concrete destroyers (Surplus).
4. `craft` 62 fast-transport-belt, 5 recycler, `insert_into` the storage-chest; `pick_up_entity` the three steel-chests.
5. `build_layout` fulgora-scrap, `from` "", `groups` 0.
6. `craft` 23 recycler, 81 accumulator; call 5 again until nothing is open.
7. Wire the other ten destroyers, then `plates and circuits` (Surplus).
## Surplus: never a lock
- One untaken kind stops all scrap recyclers: each needs a destroyer.
- A full or returning sort belt locks for good.
- Destroyer: 2 facing recyclers, one inserter from a requester-chest. **Wire before request**: `wire` inserter to the roboport or a wired neighbour, set KIND > cap, only then request one stack. Unwired destroys all.
- Caps: concrete, steel-plate 2000; electronic-circuit, iron-plate, copper-plate, plastic-bar, solid-fuel, battery, copper-cable 1000; iron-gear-wheel 400; advanced-circuit 300; processing-unit 200; low-density-structure 50; stone, ice 500. Never destroy holmium-ore, holmium-plate, supercapacitor, superconductor.
- Active providers only for capped items: destroyer, or a feed wire (electronic-circuit < 500, plastic-bar < 200).
- `look_at` scrap recyclers twice, 30 s apart: waiting for space = destroyer for the full kind.
- Holmium starves though recyclers run: more recyclers; check ore in sort lanes.
## C. Science
`plates and circuits` feeds this block: `look_at` its three recyclers before you start.

`build_layout` fulgora-science, `dry_run` true lists missing parts: `craft` them into the storage-chest (pipe-to-ground stays in bag). Then `from` each group's name, `groups` 1, until `settings` has no `not_set`. By hand:
- two more roboports, singly.
- holmium: machines (foundry of rocket 2), then holmium: pipes.
- Make holmium solution and plates on the scrap isle; move plates, not ore.
- Stop at 8500 electromagnetic-science-pack: `wire` the pack plant's output inserter, `logistic` true, pack < 8500. Then `ship_request` them from fulgora: 1000 a rocket.
- Every 10 min `look_production`; scrap used 0: `look_at` recyclers and drills.
- Build groups accumulator makers, heavy oil and light oil (offshore-pump, not pumpjack), refined concrete (160 iron-stick by hand into the chest at -58.5, 88.5). More accumulators: in electromagnetic plants.
- `mall_cell` electromagnetic-plant at x -87.5, y 52.5, target 4 (needs 50 cast holmium-plate).
- electromagnetic plants, electrolyte pipes, science pack (after the first supercapacitor): `base_layout` fulgora-science-cell, group cell, find true near a roboport; all chests within 25 tiles of a roboport in x and y. `route_pipe` holmium-solution ends at `at`+(0,3), heavy-oil at `at`+(-7,0), never swapped. Request stone at +(-3,-4), accumulator +(2,-4), supercapacitor +(3,-4), packs come out at +(4,-4).
## D. Power, then home
- `mall_cell` efficiency-module at x -87.5, y 59.5, target 80; `insert_into` 3 in every drill, recycler, electromagnetic plant, foundry.
- Once accumulators hold the night: productivity modules in electromagnetic plants, foundry, chemical plants, silo (not accumulator or module recipes).
- `craft` rocket-silo. Rocket 3: 200 electric-engine-unit, 200 steel-plate; base: 800 steel-plate, 1000 concrete, 200 processing-unit, 100 pipe.
- `build_layout` fulgora-science, `from` "way home: silo and rocket fuel".
- Done: 10 hands-off minutes at 10 packs a minute. Then scale.
## Scale and after
- One recycler takes 150 scrap a minute, 1.5 holmium-ore: plan 0.6 recyclers per pack a minute (10 a minute is 14 h to 8500).
- Scrap runs out: move drills, then the big island by `rail_bridge`.
- 20 accumulators per MW; charge 0 before a storm: more accumulators, not rods.
