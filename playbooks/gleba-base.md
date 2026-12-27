---
name: gleba-base
version: 1
description: "Load when you stand on Gleba, or pack for it: the first base there step by step, from the landing to agricultural science made by machines and shipped home; what each rocket carries, what unlocks what, a cell for build_plan, what rots and how fast, pentapods, and what usually goes wrong."
applies: starter-base-60, builder
---
# The first base on Gleba (2.1.28)
**None of us has been there.** No mark = read in the files of the game, or reckoned from them. (guide) = players say so. (untried) = our own plan, all layouts and times are: look closely, tell the team what was different.
Things rot here: make little, use it at once, burn the rest.
## Cargo
| Rocket | Load | kg |
| --- | --- | --- |
| 1 | 445 iron-plate, 60 electronic-circuit, 50 steel-plate, 30 copper-plate, 1 big-mining-drill, 2 substation, 2 big-electric-pole, 8 gun-turret, 8 rocket-fuel | 1000 |
| 2 | 230 iron-plate, 80 electronic-circuit, 15 steel-plate, 30 copper-plate, 1 roboport, 6 logistic-robot, 4 requester-chest, 2 passive-provider-chest, 2 steel-chest, 18 fast-transport-belt, 4 gun-turret | 978 |
| 3 | 2 heating-tower, 1 artillery-turret, 4 artillery-shell, 100 iron-plate, 40 steel-plate | 1000 |
| 4, 5 | 400 steel-plate each | 1000 |
| 6 | 200 steel-plate, 200 electric-engine-unit | 1000 |
| 7 | 200 processing-unit, 100 iron-plate, 2 assembling-machine-2, 1 electric-furnace | 827 |
| 8, then one for each launch home | 50 processing-unit, 50 low-density-structure, 50 rocket-fuel | 917 |

- Rockets 1 and 2 fly together. Plates are lighter than what is made of them (steam-engine 100 kg, its plates 31): craft it there.
- Once you have mined a copper-stromatolite, Nauvis can make heating-tower too: order rocket 3 at once. A biochamber can be made on Gleba only. The silo weighs 10 t: craft it there. A cargo-landing-pad is a whole rocket: later.
- On the way: as for Fulgora in playbook ship-flight (800 magazines, spare thruster, second stop `nauvis`). No ship of ours is proven for Gleba: `platform_go` refuses the first flight without `go_anyway`, which the lead decides. The way is as long as to Vulcanus or Fulgora, with as many medium asteroids; the sun in orbit is two thirds of Nauvis.
- **Every load**: as soon as the ship is overhead, `orbital_drop` each kind, count 0, then `take_from` the pods near 0, 0.
## The land
- No iron, copper, coal or oil in the ground. Hills have stone and are good to build on; soil and nests lie in the wetland, landfill (50 stone) carries buildings there.
- On the map yumako soil is yellow, jellynut soil magenta. No tool names soils: walk, and `look_around` lists yumako-tree and jellystem.
- Near the landing the map maker always sets: stone about 55 tiles from 0, 0; yumako soil about 215 tiles off and jellynut soil about 215 tiles off **on nearly the opposite side**; a small nest about 145 tiles off, some 25 degrees beside the way to the jellynut; the first big nests about 285 tiles off, 130 to 165 tiles beyond the soils. Your compass: stone lies on the jellynut side.
- Build on the hill near the stone, within 20 tiles of water (`look_shore`), 150 tiles or more from any big nest (`look_threats`). Fruit keeps an hour, so it can come from far.
## What unlocks what
No packs. `look_technologies` shows these under by_action.
| Technology | The act | Gives |
| --- | --- | --- |
| agriculture | mine an iron-stromatolite | agricultural-tower, nutrients-from-spoilage |
| heating-tower | mine a copper-stromatolite | heating-tower, heat-pipe, heat-exchanger, steam-turbine |
| yumako | mine a yumako-tree | yumako-processing, copper-bacteria |
| jellynut | mine a jellystem | jellynut-processing, iron-bacteria |
| biochamber | make 10 nutrients | biochamber, pentapod-egg, nutrients-from-yumako-mash |
| artificial-soil | make 500 nutrients | soil for wetland-yumako and wetland-jellynut |
| bioflux | make 1 biochamber | bioflux, nutrients-from-bioflux |
| bacteria-cultivation | make 1 bioflux | iron and copper from bacteria |
| bioflux-processing | make 25 bioflux | rocket-fuel-from-jelly, bioplastic, biosulfur, biolubricant |
| agricultural-science-pack | make 100 bioflux, after the three above | the pack |
## Recipes
A biochamber works at speed 2 and gives half as much again for nothing: both are in the last column. It burns nutrients, 15 a minute, and needs no power.
| Recipe | In | Out | Seconds | One biochamber a minute |
| --- | --- | --- | --- | --- |
| nutrients-from-spoilage | 10 spoilage | 1 nutrients, half rotten | 2 | by hand |
| yumako-processing | 1 yumako | 2 yumako-mash, 2 % a yumako-seed | 1 | 360 |
| jellynut-processing | 1 jellynut | 4 jelly, 2 % a jellynut-seed | 1 | 720 |
| bioflux | 15 yumako-mash, 12 jelly | 4 bioflux | 6 | 120 |
| nutrients-from-yumako-mash | 4 yumako-mash | 6 nutrients | 4 | 270 |
| nutrients-from-bioflux | 5 bioflux | 40 nutrients | 2 | 3600 |
| pentapod-egg | 1 pentapod-egg, 30 nutrients, 60 water | 2 pentapod-egg | 15 | 12 more than it takes |
| agricultural-science-pack | 1 bioflux, 1 pentapod-egg | 1 pack | 4 | 45 |

By hand or on Gleba: biochamber = 1 pentapod-egg, 5 nutrients, 20 iron-plate, 5 electronic-circuit, 1 landfill. agricultural-tower = 10 steel-plate, 3 electronic-circuit, 20 spoilage, 1 landfill.
| Packs a minute | yumako | jellynut | bioflux | nutrients | Biochambers |
| --- | --- | --- | --- | --- | --- |
| 10 | 21 | 8 | 25 | 225 | 6, one of each kind |
| 60 | 102 | 41 | 122 | 980 | 4 cells of 6 |

One tree gives 50 fruits and is ripe after 5 minutes: 60 packs need 11 yumako-tree and 5 jellystem growing. One tower at each soil is enough (up to 48 places of 3 x 3 tiles).
## The first hour, alone (untried)
1. Minute 0 to 15. `drop_to_planet`, bring down rocket 1. `craft` offshore-pump, 2 boiler, 3 steam-engine. Boiler 1 with two engines at the water is the power (1.8 MW); `setup_power` puts in only coal, so `insert_into` it rocket-fuel, later jellynut: one tree runs it 4 minutes at full load. The drill onto stone, a steel-chest where it drops: 150 a minute. `craft` 10 landfill from 500.
2. `mine` an iron-stromatolite, a copper-stromatolite, 20 yumako-tree, 10 jellystem: 1000 yumako, 500 jellynut, enough for 45 minutes. `gather` does not know them; `walk_to` within 2 tiles of each before you `mine` it.
3. Minute 15 to 30. `craft` 50 jellynut-processing: 200 jelly are 200 spoilage after 4 minutes. `craft` 10 nutrients-from-spoilage: opens the biochamber.
4. **Eggs**: `craft` 30 piercing-rounds-magazine. Take 4 gun-turret to the small nest (gleba-spawner-small, 100 health, only wrigglers). Turrets 15 tiles off on dry ground, loaded; when no wriggler comes any more shoot the nest with `fight`. It drops 1 to 3 eggs: walk over them. `clear_nest` wants 80 magazines and was written for biters. Two eggs are enough: one builds the first biochamber, one breeds. **They hatch after 15 minutes**: straight home.
5. `craft` 10 more nutrients (half rotten, good for 2.5 minutes), at once 1 biochamber, `place` it as E of the cell, water to it. `set_recipe` nutrients-from-yumako-mash, the other 5 nutrients as fuel, 225 yumako-mash made by hand: 500 nutrients in 2 minutes, which open artificial-soil. Then `set_recipe` pentapod-egg, 100 nutrients and the second egg in: one egg more every 5 seconds. Build N, M, J, B, S with them.
6. Minute 30 to 45: the cell, with rocket 2. 100 bioflux open the pack.
7. Minute 45 to 60: ten minutes without your hands. Until the silo stands packs only rot: stop the eggs as below, let the rest run.
## The cell: 10 to 18 packs a minute (untried)
Dry flat ground, 23 x 13 tiles and the roboport. `build_plan` with these places, `dry_run` true first, then `route_belt` fast-transport-belt from -3.5, 0.5 to 13.5, 0.5, running east.
| biochamber | At | Recipe | Its work |
| --- | --- | --- | --- |
| N | -2.5, -2.5 | nutrients-from-bioflux | nutrients onto the south lane, first on the belt |
| M | 1.5, -2.5 | yumako-processing | mash straight into B, seeds into its steel-chest |
| B | 5.5, -2.5 | bioflux | into its passive-provider-chest: `limit_chest` 1 slot |
| J | 9.5, -2.5 | jellynut-processing | jelly straight into B, seeds into its steel-chest |
| E | 5.5, 3.5, direction south | pentapod-egg | eggs onto the north lane, one comes back; water at 4.5, 5.5 |
| S | 9.5, 3.5 | agricultural-science-pack | takes the eggs E leaves |

| fast-inserter carries | `set_filter` whitelist | At |
| --- | --- | --- |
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
| --- | --- |
| requester-chest, `chest_request` | 0.5, -5.5: 50 yumako; 8.5, -5.5: 20 jellynut; -2.5, -5.5: 20 bioflux; 8.5, 6.5: 20 bioflux |
| passive-provider-chest | 5.5, -5.5; 10.5, 6.5 |
| steel-chest | 2.5, -5.5; 10.5, -5.5 |
| substation | -4, 2; 13, -2 |
| roboport | 0, 9 |
| boiler, north | 16.5, 1 |
| steam-engine, north | 16.5, -2.5 |
| gun-turret, for eggs that hatch | 2, 4; 2, 6 |

- Water: from the pump to boiler 1, to the boiler of the cell, to E. Start: 20 nutrients by hand into each biochamber, one egg into E. Until towers run you put the fruit into the chests.
- More: the same cell again, one rocket and 6 eggs each. Four make 60 a minute.
## What rots
| Item | Minutes | Becomes |
| --- | --- | --- |
| iron-bacteria, copper-bacteria | 1 | ore (good) |
| yumako-mash / jelly / nutrients | 3 / 4 / 5 | spoilage |
| pentapod-egg | 15 | a big wriggler that attacks |
| yumako, jellynut, agricultural-science-pack | 60 | spoilage |
| bioflux | 120 | spoilage |

- **Every belt ends in fire.** Boiler and heating-tower burn spoilage, eggs, mash, jelly, fruit and seeds. **They do not burn nutrients and bioflux**: nutrients block the end for 5 minutes at most, then they are spoilage and burn. Never put bioflux on a belt that ends there: two hours. A recycler takes anything and gives a quarter back.
- A boiler burns only as fast as steam is used, a heating-tower always. So a heating-tower of rocket 3 takes the place of the cell's boiler and engine, at 16.5, 0.5; E then needs a pipe of its own.
- Every machine needs a way out for spoilage, or it stops. With a full product it throws none out either (guide).
- What is made is as fresh as the mean of what went in (guide). Eggs bred are always fresh.
- Eggs: never in a chest, never E running while S stands. One egg, one big wriggler: 400 health, dead by itself after 50 seconds. **To stop the eggs**: `pick_up_entity` the inserter at 6.5, 1.5, `take_from` E and S every egg but one, `insert_into` the boiler. Start again within 15 minutes, or burn the last one too and fetch a new one.
## Towers, when the cell runs
1. Put artillery at the soil first: 224 tiles, one shell kills a nest (500 health).
2. `craft` 2 agricultural-tower, each in the middle of its soil, 200 kW, seeds in by hand: 15 yumako-seed, 7 jellynut-seed out of the steel-chests. Out: an inserter to a provider chest, roboports about 50 tiles apart to the cell. A tree gives back 1.5 seeds in a biochamber: keep 20 of each, burn the rest.
3. Each soil needs its own wetland: artificial-yumako-soil goes only on wetland-yumako, artificial-jellynut-soil only on wetland-jellynut.
## Home
- Silo: 1000 steel-plate, 1000 concrete, 200 processing-unit, 200 electric-engine-unit, 100 pipe. Concrete there: 1000 stone, 100 iron-ore (three iron-stromatolite, their bacteria turn to ore), water; 13 minutes in one electric-furnace, 11 in two assembling-machine-2.
- `silo_auto` on, `ship_request` agricultural-science-pack from gleba, `smallest_load` 150: a rocket each 10 to 15 minutes, never wait for 1000. On Nauvis `pad_request`, and a way out for spoilage at each lab.
- A pack loses 1 % of its worth every 36 seconds. A flight of 140 s costs 4 %, a chest or ship that waits 20 minutes 33 %. Aim at 25 minutes from machine to lab. A ship that also serves other planets, or waits for magazines over Nauvis, is too slow: Gleba needs its own.
## Pentapods
| | Health small / medium | Laser | Bullets | Reach |
| --- | --- | --- | --- | --- |
| wriggler | 100 / 200 | half | full | bites |
| strafer | 800 / 1400 | half | -2, then 90 % | 25 / 28 tiles |
| stomper | 3500 / 8000 | **a fifth** | -2, then half | stamps, breaks buildings |
| nest (gleba-spawner) | 500 | full | -2, then 85 % | |

- Fire, explosions, electricity and poison hurt all three fully. Best: tesla-turret for stompers, rocket-turret for strafers (guide): tesla-weapons needs Fulgora's packs, rocket-turret Gleba's. Research tesla-weapons now.
- gun-turret reaches 18 tiles, laser-turret 24, a strafer 25: they shoot first. Keep repair-pack and spare turrets. Our 1,190 laser-turret are the wrong weapon here: 1.2 MW each while firing, for half or a fifth of the damage. Bring some only when heating-towers give the power.
- Spores are the pollution: 15 for each tree a tower takes, 4 a minute from the tower. Machines make none; trees taken by hand make none (guide). So the first hour is quiet if you stay off the big nests, and 12 gun-turret with 3 to 5 piercing-rounds-magazine each should do: 2 at E, 10 round cell and power (untried). At 60 packs about 50 spores a minute.
- Medium ones come from evolution 0.1. Since 2.1 they spread to free wetland (guide): clear nests in the cloud by artillery, landfill keeps them off.
## When it stands
| You see | It is | Do |
| --- | --- | --- |
| `look_at` biochamber: no fuel | nutrients ran out, all stops | N to nutrients-from-yumako-mash, 20 nutrients by hand into N, M, J, B |
| M or J full output | seeds have no way out | empty the steel-chest, look at its filter |
| a machine full of spoilage | its way out is missing, or the belt stands | `look_at` the belt end: fire, power, filter |
| the belt stands full of nutrients for over 5 minutes | the fire is out or stuck with an egg in the hand | the boiler needs load: heating-tower |
| E has no egg | S or the fire took the last | egg by hand; the filter at 6.5, 1.5 must hold pentapod-egg |
| enemies inside the base, none came from outside | eggs hatched | guns at E, stop the eggs |
| `look_production` 10m: packs fall, spoilage rises | too much fruit | halve the fruit requests |
| labs use many packs, research crawls | old packs | shorten the wait; no tool shows freshness, so note when each load left |
| `look_threats`: spores on a nest | an attack comes | artillery, or stop that tower: take its seeds out |
| no power | boiler 1 empty | jellynut in; 48 solar-panel (960 kg, half the sun of Nauvis) give 1 MW on average |
