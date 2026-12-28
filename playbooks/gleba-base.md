---
name: gleba-base
version: 5
description: "Load when you stand on Gleba, or pack for it: the first base there step by step, from rocket loads and landing to agricultural science made by machines and shipped home; a cell for base_layout, what rots, pentapods, usual faults."
applies: starter-base-60, builder
---
# The first base on Gleba (2.1.28)
**None of us has been there.** No mark = from the game files. (guide) = players say so. (untried) = our own plan, as all layouts and times: tell the team what differs.
Make little, use it at once, burn the rest.
## Cargo
| Rocket | Load | kg |
|-|-|-|
| 1 | 495 iron-plate, 40 electronic-circuit, 50 steel-plate, 30 copper-plate, 1 big-mining-drill, 2 substation, 2 big-electric-pole, 8 gun-turret, 4 rocket-fuel | 1000 |
| 2 | 267 iron-plate, 80 electronic-circuit, 15 steel-plate, 15 copper-plate, 1 roboport, 6 logistic-robot, 4 requester-chest, 2 passive-provider-chest, 2 steel-chest, 18 fast-transport-belt, 4 gun-turret | 1000 |
| 3 | 2 heating-tower, 1 artillery-turret, 4 artillery-shell, 100 iron-plate, 40 steel-plate | 1000 |
| each launch home | 50 processing-unit, 50 low-density-structure, 50 rocket-fuel | 917 |

- Rockets 1 and 2 fly together. `craft` the rest there. Short of iron: smelt the 45 or so iron-ore of an iron-stromatolite.
- Rocket 3: once you have mined a copper-stromatolite. Then four for the silo: 1000 steel-plate, 200 electric-engine-unit, 200 processing-unit, 100 iron-plate, 2 assembling-machine-2, 1 electric-furnace.
- On the way: as Fulgora in playbook ship-flight (800 magazines, spare thruster, second stop `nauvis`). `platform_go` refuses the first flight without `go_anyway`: the lead decides.
- **Every load**: ship overhead, `orbital_drop` each kind, count 0, then `take_from` the pods near 0, 0.
## The land
- No iron, copper, coal or oil in the ground. Hills have stone and carry buildings; soil and nests lie in the wetland, which takes landfill first.
- Own mall: playbook mall.
- On the map yumako soil is yellow, jellynut soil magenta; `look_around` lists yumako-tree and jellystem.
- From 0, 0: stone about 55 tiles off, yumako soil 215, jellynut soil 215 **on nearly the opposite side**, on the side of the stone. A small nest 145 off, 25 degrees beside the way to the jellynut; big nests from 285.
- Build near the stone, within 20 tiles of water (`look_shore`), 150 or more from any big nest (`look_threats`).
## What unlocks what
No packs: `look_technologies` shows these under by_action.
| Technology | The act |
|-|-|
| agriculture | mine an iron-stromatolite |
| heating-tower | mine a copper-stromatolite |
| yumako | mine a yumako-tree |
| jellynut | mine a jellystem |
| biochamber | make 10 nutrients |
| artificial-soil | make 500 nutrients |
| bioflux | make 1 biochamber |
| bacteria-cultivation | make 1 bioflux |
| bioflux-processing | make 25 bioflux |
| agricultural-science-pack | make 100 bioflux, after the three above |
## Recipes
A biochamber works at speed 2 and gives half as much again for nothing: both are in the last column. It burns 15 nutrients a minute, no power.
| Recipe | In | Out | Seconds | One biochamber a minute |
|-|-|-|-|-|
| nutrients-from-spoilage | 10 spoilage | 1 nutrients, half rotten | 2 | by hand |
| yumako-processing | 1 yumako | 2 yumako-mash, 2 % a yumako-seed | 1 | 360 |
| jellynut-processing | 1 jellynut | 4 jelly, 2 % a jellynut-seed | 1 | 720 |
| bioflux | 15 yumako-mash, 12 jelly | 4 bioflux | 6 | 120 |
| nutrients-from-yumako-mash | 4 yumako-mash | 6 nutrients | 4 | 270 |
| nutrients-from-bioflux | 5 bioflux | 40 nutrients | 2 | 3600 |
| pentapod-egg | 1 pentapod-egg, 30 nutrients, 60 water | 2 pentapod-egg | 15 | 12 more than it takes |
| agricultural-science-pack | 1 bioflux, 1 pentapod-egg | 1 pack | 4 | 45 |

By hand: biochamber = 1 pentapod-egg, 5 nutrients, 20 iron-plate, 5 electronic-circuit, 1 landfill. agricultural-tower = 10 steel-plate, 3 electronic-circuit, 20 spoilage, 1 landfill.
| Packs a minute | yumako | jellynut | bioflux | nutrients |
|-|-|-|-|-|
| 10 | 21 | 8 | 25 | 225 |
| 60 | 102 | 41 | 122 | 980 |

A tree gives 50 fruits every 5 minutes: 60 packs need 4 cells, 11 yumako-tree and 5 jellystem, one tower at each soil.
## The first hour, alone (untried)
1. `drop_to_planet`, bring down both rockets. **First `gather` 10 stone by hand**: the 2 boilers need it. `craft` offshore-pump, 2 boiler, 3 steam-engine, 8 medium-electric-pole, 1 steel-chest. `place` pump, boiler 1 and two engines at the water (`setup_power` wants coal and wooden poles), `insert_into` the boiler 4 rocket-fuel: 22 minutes of the drill, later jellynut. Drill onto stone, steel-chest where it drops, poles as below: 150 a minute.
2. `mine` an iron-stromatolite, a copper-stromatolite, 20 yumako-tree, 10 jellystem: fruit for 45 minutes. `gather` both, count = trees.
3. `craft` 75 jellynut-processing: 300 jelly, after 4 minutes 300 spoilage. `craft` 10 nutrients-from-spoilage: opens the biochamber. Keep 200 spoilage.
4. `craft` 80 firearm-magazine: 20 for the nest, 60 for the 12 gun-turret, 5 each. `craft` piercing-rounds-magazine, count 15: 30 of the 60 become better. `take_from` the steel-chest 500 stone, `craft` 10 landfill.
5. **Eggs**: 4 gun-turret and 20 magazines to the small nest (gleba-spawner-small, 100 health, only wrigglers). Turrets 15 tiles off on dry ground, 4 magazines each, 4 in your gun; when no wriggler comes any more `fight` the nest (`clear_nest` is for biters). Walk over the 1 to 3 eggs. **They hatch after 15 minutes**: straight home. You need two, one for E, one to breed. **Only one?** Shoot another small nest. None near: `craft` and `place` E with the one before it hatches, fetch the second (big nests have stompers), then start the rounds with 10 new nutrients from the other 100 spoilage.
6. `base_layout` gleba-science-cell, find true: take a place `at`. `craft` 10 nutrients-from-spoilage, at once 1 biochamber: it takes 5, the other 5 are the first fuel. `place` it as E, at `at`+(5,3) facing south, water to it, run it by hand as below. Then `craft` 5 biochamber: N, M, J, B, S.
7. The cell. 100 bioflux open the pack; N makes the rest of the 500 nutrients.
8. Hands off for ten minutes. Then stop the eggs (What rots): without a silo packs rot.

**E by hand.** Nothing it makes goes back in by itself: `take_from` E, then put it in. Fuel: `insert_into`. **"Put in": `put_in_slot`**, role input, with n: yumako-mash slot 1; pentapod-egg slot 1, nutrients slot 2 (`insert_into` fills the fuel slot). One nutrients burns 4 seconds. A slot holds 100: bigger batches jam.
| E runs | Put in | Fuel | Seconds | Take out |
|-|-|-|-|-|
| nutrients-from-yumako-mash | 40 yumako-mash | 5 nutrients | 20 | 90 nutrients |
| the same, 3 times more | 40 yumako-mash | 10 nutrients | 20 | 90 nutrients |
| pentapod-egg | 1 pentapod-egg, 30 nutrients | is in | 7.5 | 2 pentapod-egg |
| again | 2 pentapod-egg, 60 nutrients | is in | 15 | 5 pentapod-egg |
| again | 1 pentapod-egg, 30 nutrients | is in | 7.5 | 3 pentapod-egg |

- `craft` 20 yumako-processing for each mash round while the last one runs.
- Left: 7 eggs, 5 for biochambers, by `put_in_slot` one back into E (slot 1), one into S (slot 2); 210 nutrients, 25 for the biochambers, 20 to start each of the five. They rot in 5 minutes: no pause. **Rotted?** Row "no fuel" at the end, its 5 nutrients from 50 spoilage.

| Pole | Wire | Feeds | Where |
|-|-|-|-|
| medium-electric-pole, 8 | 9 | 7 x 7 | one beside both engines, one beside the drill, the rest in gaps |
| big-electric-pole, 2 | 32 | 4 x 4, only what touches it | the long way between those two |
| substation, 2 | 18 | 18 x 18 | in the cell, joined to a big or medium one |

Between two kinds the shorter wire counts. Engines, drill and cell must be one net: `look_at` the drill and an inserter.
## Build the cell with base_layout
**Not yet tried in a game.** `base_layout` gleba-science-cell, group cell: find true, then `dry_run` true, then false. It places everything in the tables below, with the belt, recipes, directions and filters. Call it again after 100 bioflux: it sets the recipe of S. Then by hand, places from the anchor `at`:
| Step | Call | At |
|-|-|-|
| requests | `chest_request` requester-chest, radius 0: yumako 50 | (0,-6) |
| | jellynut 20 | (8,-6) |
| | bioflux 20 | (-3,-6); (8,6) |
| limit | `limit_chest` passive-provider-chest, slots "1" | (5,-6) |
| water | `look_at` E and the boiler: `route_pipe` fluid water from the pump to the pipe_tile each names for water | E about (6,5); boiler (14,1) |
| boiler | `insert_into` boiler rocket-fuel or spoilage until the belt feeds it | (16,0.5) |
| guns | `insert_into` gun-turret firearm-magazine, count 10 | (1.5,3.5); (1.5,5.5) |
| robots | `insert_into` roboport logistic-robot, count 6 | (-1.5,3.5) |
| fuel | `insert_into` biochamber nutrients, count 20 | (-3,-3); (1,-3); (5,-3); (9,-3); (9,3) |
| egg | `put_in_slot` biochamber pentapod-egg, input slot 1 | (5,3) |

## The cell: 10 to 18 packs a minute (untried)
Dry ground, 23 x 13 tiles. For reference. Places here and below are `at` + (place - 0.5 in x and in y); the belt runs from -3.5, 0.5 to 13.5, 0.5.
| biochamber | At | Recipe | Its work |
|-|-|-|-|
| N | -2.5, -2.5 | nutrients-from-bioflux | first on the belt, south lane |
| M | 1.5, -2.5 | yumako-processing | mash into B |
| B | 5.5, -2.5 | bioflux | `limit_chest` its provider chest to 1 slot |
| J | 9.5, -2.5 | jellynut-processing | jelly into B |
| E | 5.5, 3.5, direction south | pentapod-egg | eggs onto the north lane; water at its port (`look_at`) |
| S | 9.5, 3.5 | agricultural-science-pack | takes the eggs E leaves |

| fast-inserter carries | `set_filter` whitelist | At |
|-|-|-|
| north | nutrients | -2.5, -0.5; 1.5, -0.5; 4.5, -0.5; 9.5, -0.5 |
| south | nutrients, pentapod-egg | 6.5, 1.5; 8.5, 1.5 |
| south | spoilage | -1.5, -0.5; 6.5, -0.5 |
| north | spoilage | 5.5, 1.5; 10.5, 1.5 |
| north | yumako-seed, spoilage | 2.5, -4.5 |
| north | jellynut-seed, spoilage | 10.5, -4.5 |
| south | nutrients | -3.5, -0.5 |
| east | yumako-mash | 3.5, -2.5 |
| west | jelly | 7.5, -2.5 |
| north | bioflux | 5.5, -4.5; 8.5, 5.5 |
| south | bioflux | -2.5, -4.5 |
| north | pentapod-egg | 4.5, 1.5 |
| south | agricultural-science-pack | 10.5, 5.5 |
| south | yumako | 0.5, -4.5 |
| south | jellynut | 8.5, -4.5 |
| east | spoilage, pentapod-egg | 14.5, 0.5 |

| Other parts | At |
|-|-|
| requester-chest, `chest_request` | 0.5, -5.5: 50 yumako; 8.5, -5.5: 20 jellynut; -2.5, -5.5: 20 bioflux; 8.5, 6.5: 20 bioflux |
| passive-provider-chest | 5.5, -5.5; 10.5, 6.5 |
| steel-chest | 2.5, -5.5; 10.5, -5.5 |
| substation | -4, 2; 13, -2 |
| roboport | -1, 4 |
| boiler, north | 16.5, 1 |
| steam-engine, north | 16.5, -2.5 |
| gun-turret, for eggs that hatch | 2, 4; 2, 6 |

- Water: from the pump to boiler 1 too. Until towers run put the fruit into the chests.
- More: the same cell again, one rocket and 6 eggs each.
## What rots
| Item | Minutes | Becomes |
|-|-|-|
| iron-bacteria, copper-bacteria | 1 | ore (good) |
| yumako-mash / jelly / nutrients | 3 / 4 / 5 | spoilage |
| pentapod-egg | 15 | a big wriggler |
| yumako, jellynut, agricultural-science-pack | 60 | spoilage |
| bioflux | 120 | spoilage |

- **Every belt ends in fire.** Boiler and heating-tower burn spoilage, eggs, mash, jelly, fruit and seeds. **They do not burn nutrients and bioflux**: nutrients block the end for 5 minutes, then burn as spoilage; never put bioflux there.
- A boiler burns only as steam is used, a heating-tower always: put one in place of the cell's boiler and engine, at 16.5, 0.5; E then needs its own pipe.
- Eggs: never in a chest, never E running while S stands. One egg, one big wriggler: 400 health. It loses 8 a second, each bite gives that back: **dead after 50 seconds only if it bites nothing**, keep the guns at E loaded. **To stop the eggs**: `pick_up_entity` the inserter at 6.5, 1.5, `take_from` E and S every egg but one, `insert_into` the boiler. Start again within 15 minutes or burn the last one.
## Towers, when the cell runs
1. Artillery at the soil first: 224 tiles, one shell kills a nest (500 health).
2. `craft` 2 agricultural-tower, each in the middle of its soil, seeds in by hand: 15 yumako-seed, 7 jellynut-seed. Out: an inserter to a provider chest, roboports 50 tiles apart. Keep 20 seeds of each.
## Home
- Silo: its four rockets, 100 pipe, and 1000 concrete made there from 1000 stone, 100 iron-ore and water: 11 to 13 minutes.
- `silo_auto` on, `ship_request` agricultural-science-pack from gleba, `smallest_load` 150, never 1000. On Nauvis `pad_request`, and a way out for spoilage at each lab.
- A pack loses 1 % of its worth every 36 seconds. Aim at 25 minutes from machine to lab: Gleba needs a ship of its own.
## Pentapods
| | Health small / medium | Bullets |
|-|-|-|
| wriggler | 100 / 200 | full |
| strafer | 800 / 1400 | -2, then 90 % |
| stomper | 3500 / 8000 | -2, then half |
| nest (gleba-spawner) | 500 | -2, then 85 % |

- Best: tesla-turret for stompers, rocket-turret for strafers (guide): ask for the research. No laser-turret: half the damage or a fifth. gun-turret reaches 18 tiles, a strafer 25: they shoot first, keep repair-pack and spares.
- Spores are the pollution: 15 for each tree a tower takes, 4 a minute from the tower; machines and your hands make none (guide). First hour: 12 gun-turret, 2 at E, 10 round cell and power (untried).
## When it stands
| You see | It is | Do |
|-|-|-|
| biochamber: no fuel | nutrients ran out, all stops | N to nutrients-from-yumako-mash, 40 mash and 5 nutrients in as at E; from its output 20 into each of N, M, J, B |
| M or J full output | seeds have no way out | empty the steel-chest, look at its filter |
| a machine full of spoilage | no way out, or the belt stands | `look_at` the belt end |
| belt full of nutrients over 5 minutes | the fire is out | heating-tower for the boiler |
| E has no egg | S or the fire took the last | `put_in_slot` an egg, input slot 1; the filter at 6.5, 1.5 must hold pentapod-egg |
| `look_threats`: spores on a nest | an attack comes | artillery, or take the seeds out of that tower |
