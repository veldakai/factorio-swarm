---
name: gleba-base
version: 18
description: "Load on Gleba or packing for it: cargo, first base step by step, the science cell, rot, pentapods, faults."
short: on Gleba or packing for it
applies: starter-base-60, builder
---
# The first base on Gleba (2.1.28)
- Nutrients run everything and rot in 5 minutes. Before the first chain, and after any stop: one assembling-machine-2 on nutrients-from-spoilage, a requester-chest asking 400 spoilage with a fast-inserter in, a fast-inserter out to a passive-provider-chest.
- Give every machine a way out for spoilage. Eggs, restart and fuel: gleba-eggs. Soil: gleba-ground.

## Cargo
| Rocket | Load | kg |
|-|-|-|
| 1 | 495 iron-plate, 40 electronic-circuit, 50 steel-plate, 30 copper-plate, 1 big-mining-drill, 2 substation, 2 big-electric-pole, 8 gun-turret, 4 rocket-fuel | 1000 |
| 2 | 267 iron-plate, 80 electronic-circuit, 15 steel-plate, 15 copper-plate, 1 roboport, 6 logistic-robot, 4 requester-chest, 2 passive-provider-chest, 2 steel-chest, 18 fast-transport-belt, 4 gun-turret | 1000 |
| 3 | 2 heating-tower, 2 artillery-turret, 100 iron-plate, 40 steel-plate | 800 |
| pad | 1 cargo-landing-pad | 1000 |
| 4, 5 | 10 artillery-shell each | 1000 |
| each launch home | 50 processing-unit, 50 low-density-structure | 417 |

- Rockets 1, 2 and the pad together. Iron short: smelt stromatolite ore. Shells: see "Lasting base". Rocket fuel for home is made here from jelly.
- Landfill is not cargo (20 a rocket): make it from stone here.
- Rockets 3-5: after copper-stromatolite. Silo, four more: 1000 steel-plate, 200 electric-engine-unit, 200 processing-unit, 100 iron-plate, 2 assembling-machine-2, 1 electric-furnace.
- **Loads**: `orbital_drop` each kind, count 0; `take_from` pods near 0, 0.

## The land
- No iron, copper, coal, oil. Hills: stone, buildable.
- Map: yumako yellow, jellynut magenta.
- Build by stone, water ≤20 (`look_shore`), big nests 150+ (`look_threats`).
- cargo-landing-pad: at farm, dry, off soil.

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

Hand: biochamber = 1 pentapod-egg, 5 nutrients, 20 iron-plate, 5 electronic-circuit, 1 landfill. agricultural-tower = 10 steel-plate, 3 electronic-circuit, 20 spoilage, 1 landfill; heating-tower = 2 boiler, 5 heat-pipe, 20 concrete.
| Packs a minute | yumako | jellynut | bioflux | nutrients |
|-|-|-|-|-|
| 10 | 21 | 8 | 25 | 225 |
| 60 | 102 | 41 | 122 | 980 |

60 packs: 4 cells, 11 yumako-tree, 5 jellystem, a tower per soil.

A fruit biochamber keeps its recipe: only it makes seeds (`yumako-processing` also runs in an assembling machine, about 1 seed a tree instead of 1.5).

## Smallest self-running loop
- Tower, biochamber (yumako-processing) 1 apart: fruit in, seed back, mash to a chest; an assembling-machine makes fuel from its spoilage. ~1.5 seeds a tree: process all.

## The first hour, alone
1. `drop_to_planet`, both rockets down. **First `gather` 10 stone by hand**. `craft` offshore-pump, 2 boiler, 3 steam-engine, 8 medium-electric-pole, 1 steel-chest. Power: `place` pump, boiler and two engines at the water, `insert_into` the boiler 4 rocket-fuel (about 22 min of the drill). Drill on stone into the steel-chest, medium poles at the engines and the drill.
2. `mine` an iron-stromatolite, a copper-stromatolite, 20 yumako-tree, 10 jellystem: fruit for 45 minutes. `gather` both, count = trees.
3. `craft` 75 jellynut-processing: 300 jelly, after 4 minutes 300 spoilage. `craft` 10 nutrients-from-spoilage: opens the biochamber. Keep 200 spoilage.
4. `craft` 80 firearm-magazine: 20 for the nest, 60 for the 12 gun-turret, 5 each. Better: `craft` piercing-rounds-magazine, count 15. `take_from` the steel-chest 500 stone, `craft` 10 landfill.
5. **Eggs**: fetch two, one for E, one to breed (gleba-eggs "sources"). **Only one?** Shoot another small nest. None near: `craft`, `place` E with it, fetch the second, start with 10 new nutrients from the other 100 spoilage.
6. `base_layout` find true gives `at`. `craft` 10 nutrients-from-spoilage, at once 1 biochamber: it takes 5, the other 5 are the first fuel. `place` it as E at `at`+(5,3) facing south, water to it, run it by hand. Then `craft` 5 biochamber: N, M, J, B, S.
7. 100 bioflux open the pack; N makes the 500 nutrients.
8. Until a heating-tower stands, never hold or stop science, even if packs rot. Then: the seed hold, surplus eggs into the tower (gleba-eggs).

**E by hand.** `take_from` E first; Fuel: `insert_into`. **"Put in": `put_in_slot`**, role input, with n: yumako-mash slot 1; pentapod-egg slot 1, nutrients slot 2 (`insert_into` fills the fuel slot). One nutrients burns 4 seconds. Slots hold 100: bigger batches jam.
| E runs | Put in | Fuel | Seconds | Take out |
|-|-|-|-|-|
| nutrients-from-yumako-mash | 40 yumako-mash | 5 nutrients | 20 | 90 nutrients |
| the same, 3 times more | 40 yumako-mash | 10 nutrients | 20 | 90 nutrients |
| pentapod-egg | 1 pentapod-egg, 30 nutrients | is in | 7.5 | 2 pentapod-egg |
| again | 2 pentapod-egg, 60 nutrients | is in | 15 | 5 pentapod-egg |
| again | 1 pentapod-egg, 30 nutrients | is in | 7.5 | 3 pentapod-egg |

- Per round `craft` 20 yumako-processing.
- Left: 7 eggs and 210 nutrients. Of the eggs 5 go into biochambers, then by `put_in_slot` one back into E (slot 1), one into S (slot 2). Nutrients: 25 fuel for the biochambers, 20 to start each of the six, 30 into E. No pause: eggs rot, nutrients last 5 min. **Rotted?** Row "no fuel" at the end, its 5 nutrients from 50 spoilage.

## The cell: base_layout, 10 to 18 packs a minute
`base_layout` gleba-science-cell, group cell: find, dry run, build; the same call again after 100 bioflux (S). It places the cell on 23 x 13 dry tiles. S at `at`+(9,3), N at `at`+(-3,-3). Power: 2 big-electric-pole join the starter grid to a cell substation; `look_at` drill and inserter. By hand, at `at`+:
| Call | At |
|-|-|
| `chest_request` yumako 50; jellynut 20; bioflux 20 | (0,-6); (8,-6); (-3,-6), (8,6) |
| `route_pipe` fluid water | boiler 1's free end to (14,1); then (18,1) to E at (4,5) |
| `insert_into` rocket-fuel; magazines 10; logistic-robot 6 | (16,0.5); (1.5,3.5), (1.5,5.5); (-1.5,3.5) |
| `insert_into` nutrients 20 | (-3,-3), (1,-3), (5,-3), (9,-3), (9,3), (5,3) |
| `put_in_slot` pentapod-egg, input slot 1 | (5,3) |
| then `put_in_slot` nutrients 30, input slot 2 | (5,3) |

## Towers, after the cell
1. Defend the soil first (see "Lasting base").
2. `craft` 2 agricultural-tower, mid soil: 15 yumako-seed, 7 jellynut-seed. Inserter out to provider chest. Keep 200+ seeds in each tower's feed chest; burn only the surplus.
3. `craft` artificial-jellynut-soil (2 jellynut-seed, 50 nutrients, 5 landfill → 10) for wetland.
- Each harvest adds 15 spores: build only the towers the packs need, and `wire` each tower's output inserter to its chest, ITEM < 100: a full tower stops.
- `carbon-fiber` (for the edge): playbook gleba-carbon-fiber.

## Lasting base
- **Belts end in fire**: boiler and heating-tower burn spoilage, eggs, mash, jelly, fruit, seeds. **They do not burn nutrients and bioflux**: they block the end 5 minutes. Feed both from a spoilage chest by inserter.
- A boiler burns only when steam is used, a heating-tower always: keep one tower as the sink. Standing boiler fuel: gleba-eggs "Power and spoilage".
- Rocket fuel: biochamber on rocket-fuel-from-jelly (30 jelly, 2 bioflux, 30 water give 1); done only when it arrives in a provider chest.
- Each biochamber: its own spoilage inserter, no condition (200 in the burnt slot stops it).
- Each fruit biochamber: its own nutrients assembler, direct insertion (robots have no priority).
- `set_spoil_priority` on inserters: "fresh" into S and labs, "spoiled" into a tower or taking spoilage out.
- Before leaving: 2000 magazines or local magazine making, every turret fed.
- artillery-turret, before its first shell: `artillery_auto` on false (auto hits every nest within 224, all armies come), defence at every building group, biochamber parts in the bag. Only `artillery_aim` (560), one nest group, its turrets standing; no more shells in robots' reach than you mean to fire.

## Home
- `silo_auto` on, `ship_request` agricultural-science-pack from gleba, `smallest_load` 150 to 500, never 1000; never then launch by hand or switch off. Nauvis: `pad_request`, spoilage way out at each lab.
- Packs lose 1 %/36 s: own ship, source chest `check_freshness` above 70 %. Fly only with a rocket ready and packs for one load; each waiting minute costs 1.7 %. The ship waits there 2 to 4 minutes (`ship_wait`).

## Pentapods
| | Health small / medium | Bullets | Laser |
|-|-|-|-|
| wriggler | 100 / 200 | full | 50 % |
| strafer | 800 / 1400 | -2, then 90 % | 50 % |
| stomper | 3500 / 8000 | -2, then half | 20 % |
| nest (gleba-spawner) | 500 | -2, then 85 % | full |

- Electric, blast, fire, poison: full; rafts: fire 40, blast 85 %. Lasers do little (20 to 50 %): only over egg cells, against hatched wrigglers.
- Stompers: tesla- or rocket-turret, not gun-turret.

## What rots
| Item | Minutes | Becomes |
|-|-|-|
| iron-bacteria, copper-bacteria | 1 | ore (good) |
| yumako-mash / jelly / nutrients | 3 / 4 / 5 | spoilage |
| pentapod-egg | 15 | a big wriggler |
| yumako, jellynut, agricultural-science-pack | 60 | spoilage |
| bioflux | 120 | spoilage |


## When it stands
| You see | It is | Do |
|-|-|-|
| biochamber: no fuel | all burn nutrients | `craft` nutrients-from-spoilage (10 give 1), 5 to 10 a fuel slot: processing, bioflux, nutrients. Cell: N gets 40 mash and 5 nutrients. |
| tower: no_spot_seedable_by_inputs | wrong seed, no free soil | `look_soil`; each seed on its own soil (or artificial), own tower |
| no fruit tree | nests guard (100 tiles) | artillery, by the rules |
| gleba-spawner rafts, 1500 health, 240 tiles | artillery-turret in gun ring | aimed shells only, auto off, defence at the gun |
| full output, spoilage | no drain | requester asks spoilage 2000, inserter into a boiler or heating-tower. No sink: inserters and steel-chests lead **out of roboport range** |
| a chest silts, its maker stops | spoilage | every chest: fast-inserter, `set_filter` spoilage, to a passive-provider-chest. Requesters: 20 to 30 |
| mash stops, then all | nutrients from mash | nutrients-from-bioflux, chest asks bioflux, nutrients |
| E has no egg | S or fire took the last | `put_in_slot` an egg, input slot 1; none left: gleba-eggs "sources"; inserter at `at`+(6,1) filter pentapod-egg |
| nutrients under 100 | **alarm**: eggs hatch, egg loop lost | feed E now: eggs hatch in a stopped chamber; lasers there |

- Outputs to a provider, never a requester. No `limit_chest` on perishables.
