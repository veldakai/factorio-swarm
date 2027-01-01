---
name: gleba-base
version: 15
description: "Load on Gleba or packing for it: first base step by step, base_layout cell, rot, pentapods, faults."
applies: starter-base-60, builder
---
# The first base on Gleba (2.1.28)
No mark = game files; (untried) our plan; (old) earlier campaign.
## Build first: cold start
Before the first chain: one assembling-machine-2 set to nutrients-from-spoilage; a requester-chest asking 400 spoilage and a fast-inserter in; a fast-inserter out to a passive-provider-chest. It restarts the farm after any stop.

Eggs, restart, fuel: gleba-eggs.
## Cargo
| Rocket | Load | kg |
|-|-|-|
| 1 | 495 iron-plate, 40 electronic-circuit, 50 steel-plate, 30 copper-plate, 1 big-mining-drill, 2 substation, 2 big-electric-pole, 8 gun-turret, 4 rocket-fuel | 1000 |
| 2 | 267 iron-plate, 80 electronic-circuit, 15 steel-plate, 15 copper-plate, 1 roboport, 6 logistic-robot, 4 requester-chest, 2 passive-provider-chest, 2 steel-chest, 18 fast-transport-belt, 4 gun-turret | 1000 |
| 3 | 2 heating-tower, 2 artillery-turret, 100 iron-plate, 40 steel-plate | 800 |
| 4, 5 | 10 artillery-shell each (last table) | 1000 |
| each launch home | 50 processing-unit, 50 low-density-structure, 50 rocket-fuel | 917 |

- Rockets 1, 2 together. Iron short: smelt stromatolite ore.
- Rockets 3-5: after copper-stromatolite. Silo, four more: 1000 steel-plate, 200 electric-engine-unit, 200 processing-unit, 100 iron-plate, 2 assembling-machine-2, 1 electric-furnace.
- **Loads**: `orbital_drop` each kind, count 0; `take_from` pods near 0, 0.
## The land
- No iron, copper, coal, oil. Hills: stone, buildable.
- Map: yumako yellow, jellynut magenta.
- From 0, 0: stone 55, yumako soil 215, jellynut 215 **nearly opposite**, stone side. Small nest 145, 25° off the jellynut way; big 285+.
- Build by stone, water ≤20 (`look_shore`), big nests 150+ (`look_threats`).
- cargo-landing-pad: at farm, dry, off soil.
- Alone here: report what lacks, not on the board.
## Unlocks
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
Biochamber: speed 2, 50 % extra output, burns 15 nutrients/min, no power.
| Recipe | In | Out | Seconds | One biochamber a minute |
|-|-|-|-|-|
| nutrients-from-spoilage | 10 spoilage | 1 nutrients, half rotten | 2 | by hand |
| yumako-processing | 1 yumako | 2 yumako-mash, 2 % a yumako-seed | 1 | 360 |
| jellynut-processing | 1 jellynut | 4 jelly, 2 % a jellynut-seed | 1 | 720 |
| bioflux | 15 yumako-mash, 12 jelly | 4 bioflux | 6 | 120 |
| nutrients-from-yumako-mash | 4 yumako-mash | 6 nutrients | 4 | 270 |
| nutrients-from-bioflux | 5 bioflux | 40 nutrients | 2 | 3600 |
| pentapod-egg | 1 pentapod-egg, 30 nutrients, 60 water | 2 pentapod-egg | 15 | 12 net |
| agricultural-science-pack | 1 bioflux, 1 pentapod-egg | 1 pack | 4 | 45 |

Hand: biochamber = 1 pentapod-egg, 5 nutrients, 20 iron-plate, 5 electronic-circuit, 1 landfill. tower = 10 steel-plate, 3 electronic-circuit, 20 spoilage, 1 landfill.
| Packs a minute | yumako | jellynut | bioflux | nutrients |
|-|-|-|-|-|
| 10 | 21 | 8 | 25 | 225 |
| 60 | 102 | 41 | 122 | 980 |

60 packs: 4 cells, 11 yumako-tree, 5 jellystem, a tower per soil.
## Smallest self-running loop
- Tower, biochamber (yumako-processing) 1 apart: fruit in, seed back, mash to a chest; an assembling-machine makes fuel from its spoilage. ~1.5 seeds a tree: process all.
## The first hour, alone (untried)
1. `drop_to_planet`, both rockets down. **First `gather` 10 stone by hand**. `craft` offshore-pump, 2 boiler, 3 steam-engine, 8 medium-electric-pole, 1 steel-chest. `place` pump, boiler 1 and two engines at the water, `insert_into` the boiler 4 rocket-fuel: 22 min of the drill, later jellynut. Drill onto stone, steel-chest where it drops, poles as below: 150/min.
2. `mine` an iron-stromatolite, a copper-stromatolite, 20 yumako-tree, 10 jellystem: fruit for 45 minutes. `gather` both, count = trees.
3. `craft` 75 jellynut-processing: 300 jelly, after 4 minutes 300 spoilage. `craft` 10 nutrients-from-spoilage: opens the biochamber. Keep 200 spoilage.
4. `craft` 80 firearm-magazine: 20 for the nest, 60 for the 12 gun-turret, 5 each. `craft` piercing-rounds-magazine, count 15: 30 better. `take_from` the steel-chest 500 stone, `craft` 10 landfill.
5. **Eggs**: 4 gun-turret, 10 magazines each at least (more from those for home), to the small nest (gleba-spawner-small, 100 health, wrigglers). `clear_nest` dry_run true gives the creep (8 after your death); `mine` turrets back. Walk over the 1 to 3 eggs, go home. You need two, one for E, one to breed. **Only one?** Shoot another small nest. None near: `craft`, `place` E with it, fetch the second, start with 10 new nutrients from the other 100 spoilage.
6. `base_layout` find true gives `at`. `craft` 10 nutrients-from-spoilage, at once 1 biochamber: it takes 5, the other 5 are the first fuel. `place` it as E at `at`+(5,3) facing south, water to it, run it by hand. Then `craft` 5 biochamber: N, M, J, B, S.
7. 100 bioflux open the pack; N makes the 500 nutrients.
8. Let science run while eggs breed, even if packs rot (old: capped, eggs aged to 58-73 % in 6 minutes).

**E by hand.** `take_from` E first; Fuel: `insert_into`. **"Put in": `put_in_slot`**, role input, with n: yumako-mash slot 1; pentapod-egg slot 1, nutrients slot 2 (`insert_into` fills the fuel slot). One nutrients burns 4 seconds. Slots hold 100: bigger batches jam.
| E runs | Put in | Fuel | Seconds | Take out |
|-|-|-|-|-|
| nutrients-from-yumako-mash | 40 yumako-mash | 5 nutrients | 20 | 90 nutrients |
| the same, 3 times more | 40 yumako-mash | 10 nutrients | 20 | 90 nutrients |
| pentapod-egg | 1 pentapod-egg, 30 nutrients | is in | 7.5 | 2 pentapod-egg |
| again | 2 pentapod-egg, 60 nutrients | is in | 15 | 5 pentapod-egg |
| again | 1 pentapod-egg, 30 nutrients | is in | 7.5 | 3 pentapod-egg |

- Per round `craft` 20 yumako-processing.
- Left: 7 eggs, 5 for biochambers, by `put_in_slot` one back into E (slot 1), one into S (slot 2); 210 nutrients, 25 for the biochambers, 20 to start each of the six, 30 into E. They rot in 5 min: no pause. **Rotted?** Row "no fuel" at the end, its 5 nutrients from 50 spoilage.

| Pole | Wire | Feeds | Where |
|-|-|-|-|
| medium-electric-pole, 8 | 9 | 7 x 7 | one beside both engines, one beside the drill, the rest in gaps |
| big-electric-pole, 2 | 32 | 4 x 4, only what touches it | the long way between them |
| substation, 2 | 18 | 18 x 18 | in the cell, joined to a big or medium one |

The shorter wire counts. One net: `look_at` drill and inserter.
## Build with base_layout
`base_layout` gleba-science-cell, group cell: find, dry run, build (untried). Again after 100 bioflux (S). At `at`+:
| Call | At |
|-|-|
| `chest_request` yumako 50; jellynut 20; bioflux 20 | (0,-6); (8,-6); (-3,-6), (8,6) |
| `route_pipe` fluid water | boiler 1's free end to (14,1); then (18,1) to E at (4,5) |
| `insert_into` rocket-fuel; magazines 10; logistic-robot 6 | (16,0.5); (1.5,3.5), (1.5,5.5); (-1.5,3.5) |
| `insert_into` nutrients 20 | (-3,-3), (1,-3), (5,-3), (9,-3), (9,3), (5,3) |
| `put_in_slot` pentapod-egg, input slot 1 | (5,3) |
| then `put_in_slot` nutrients 30, input slot 2 | (5,3) |

## The cell: 10 to 18 packs a minute (untried)
23 x 13 dry tiles. Places: `at` + (place - 0.5); belt -3.5, 0.5 to 13.5, 0.5.
| biochamber | At | Recipe |
|-|-|-|
| N | -2.5, -2.5 | nutrients-from-bioflux |
| M | 1.5, -2.5 | yumako-processing |
| B | 5.5, -2.5 | bioflux |
| J | 9.5, -2.5 | jellynut-processing |
| E | 5.5, 3.5, direction south | pentapod-egg |
| S | 9.5, 3.5 | agricultural-science-pack |

| fast-inserter carries | filter | At |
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
| requester-chest | 0.5, -5.5; 8.5, -5.5; -2.5, -5.5; 8.5, 6.5 |
| passive-provider-chest | 5.5, -5.5; 10.5, 6.5 |
| steel-chest | 2.5, -5.5; 10.5, -5.5 |
| substation | -4, 2; 13, -2 |
| roboport | -1, 4 |
| boiler, north | 16.5, 1 |
| steam-engine, north | 16.5, -2.5 |
| gun-turret | 2, 4; 2, 6 |

## What rots
| Item | Minutes | Becomes |
|-|-|-|
| iron-bacteria, copper-bacteria | 1 | ore (good) |
| yumako-mash / jelly / nutrients | 3 / 4 / 5 | spoilage |
| pentapod-egg | 15 | a big wriggler |
| yumako, jellynut, agricultural-science-pack | 60 | spoilage |
| bioflux | 120 | spoilage |

- **Belts end in fire**: boiler and heating-tower burn spoilage, eggs, mash, jelly, fruit, seeds. **They do not burn nutrients and bioflux**: they block the end 5 minutes. Feed both from a spoilage chest by inserter.
- A boiler burns only for used steam, a tower always: one at 16.5, 0.5, E piped apart.
## Towers, after the cell
1. Defend the soil first (see Lasting base).
2. `craft` 2 agricultural-tower, mid soil: 15 yumako-seed, 7 jellynut-seed. Inserter out to provider chest. Keep 200+ seeds in each tower's feed chest (old: 200 to 480 worked; 20 is too few); burn only the surplus.
3. `craft` artificial-jellynut-soil (2 jellynut-seed, 50 nutrients, 5 landfill → 10) for wetland.
## Home
- `silo_auto` on, `ship_request` agricultural-science-pack from gleba, `smallest_load` 150 to 500, never 1000; never then launch by hand or switch off. Nauvis: `pad_request`, spoilage way out at each lab.
- Packs lose 1 %/36 s: own ship. Fly only with a rocket ready at Gleba and 1050 packs standing; the ship waits there 2 to 4 minutes (`ship_wait`, old).
## Lasting base (old)
- Each biochamber: its own spoilage inserter, no condition (200 in the burnt slot stops it).
- Each fruit biochamber: its own nutrients assembler, direct insertion (robots have no priority).
- Gate a consumer where its source is full, not at a floor. No productivity modules on the
  limiting machine.
- Before leaving: 2000 magazines or local magazine making, every turret fed.
- Roboports are most of the load: accumulators for the night before more robots.
- tesla-turret: 1 MW idle (four blacked out a 3 MW base): power before turrets.
- artillery-turret: before its first shell `artillery_auto` on false (auto hits every nest
  within 224, all armies come). Only `artillery_aim` (560), one nest group, its turrets
  standing; no more shells in robots' reach than you mean to fire.
## Pentapods
| | Health small / medium | Bullets | Laser |
|-|-|-|-|
| wriggler | 100 / 200 | full | 50 % |
| strafer | 800 / 1400 | -2, then 90 % | 50 % |
| stomper | 3500 / 8000 | -2, then half | 20 % |
| nest (gleba-spawner) | 500 | -2, then 85 % | full |

- Electric, blast, fire, poison: full; rafts: fire 40, blast 85 %. No laser-turret, except over eggs. Strafers outrange gun-turret.
- Stompers: tesla- or rocket-turret, not gun-turret.
- Spores come from farms: only the towers the packs need.
- 12 gun-turret: 2 at E, 10 round cell (untried).
## When it stands
| You see | It is | Do |
|-|-|-|
| biochamber: no fuel | all burn nutrients | `craft` nutrients-from-spoilage (10 give 1), 5 to 10 a fuel slot: processing, bioflux, nutrients. Cell: N gets 40 mash and 5 nutrients. |
| tower: no_spot_seedable_by_inputs | wrong seed, no free soil | each seed on its own soil (or artificial), own tower |
| no fruit tree | nests guard (100 tiles) | artillery, by the rules |
| gleba-spawner rafts, 1500 health, 240 tiles | artillery-turret in gun ring | aimed shells only, auto off, defence at the gun |
| full output, spoilage | no drain | requester asks spoilage 2000, inserter into a boiler or heating-tower. No sink: inserters and steel-chests lead **out of roboport range** |
| a chest silts, its maker stops | spoilage | every chest: fast-inserter, `set_filter` spoilage, to a passive-provider-chest. Requesters: 20 to 30 |
| mash stops, then all | nutrients from mash | nutrients-from-bioflux, chest asks bioflux, nutrients |
| E has no egg | S or fire took the last | `put_in_slot` an egg, input slot 1; filter 6.5, 1.5: pentapod-egg |
| nutrients under 100 | **alarm**: eggs hatch, egg loop lost | feed E; lasers there |

- Outputs to a provider, never a requester. No `limit_chest` on perishables.
