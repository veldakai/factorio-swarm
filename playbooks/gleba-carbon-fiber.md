---
name: gleba-carbon-fiber
version: 1
description: "Load on Gleba when carbon-fiber is needed (rocket turrets, railgun turrets, quantum processors): the robot-fed cell build_layout gleba-carbon-fiber, its inputs, rates and the check that it runs alone."
applies: starter-base-60, builder
---
# The carbon-fiber cell (2.1.28)

Nobody has built or run it (untried). Read with gleba-base.

## When
After the technology carbon-fiber (500 units, with agricultural packs), before the first rocket-turret.

| For the road to the edge | carbon-fiber |
|-|-|
| rocket-turret | 20 |
| railgun-turret | 20 |
| quantum-processor (railgun-turret takes 100) | 1 |

A ship with 6 rocket-turret takes 120, 2 railgun-turret take 240 with their quantum processors. One rocket lifts 500 and that is the chest's cap. stack-inserter (2) and foundation (4) are not on the road.

## The cell
4 biochamber, 18 x 9 dry tiles, **nothing on farm soil**:

| biochamber | Gets | Gives, at most a minute |
|-|-|-|
| burnt-spoilage | 60 spoilage by robots | 15 carbon, by inserter to the middle |
| yumako-processing | 50 yumako by robots | 150 yumako-mash, by inserter to the middle |
| carbon-fiber | carbon and mash by inserter | 22 carbon-fiber |
| nutrients-from-bioflux | 5 bioflux by robots | nutrients for all four |

- The network needs: **spoilage** (the scarce one, 60 a minute), yumako (5 plots), bioflux, and a powered roboport over the cell. The substation joins the grid.
- A fast inserter moves about 140 mash a minute, so count on 20 carbon-fiber a minute.
- All rot goes to provider chests; the burnt-spoilage biochamber requests it back. More than it eats: the base's spoilage sink (gleba-base, "full output, spoilage").
- yumako-seed goes to a provider chest: never limit it, a full one stops the fruit.

## Build
1. `build_layout` gleba-carbon-fiber with `dry_run` true. Its place (x -35..-17, y -83..-74) is checked on no map: if it names ground it cannot build on, or farm soil lies there, report it; do not build elsewhere by hand.
2. `bag_request` the parts, then the same call until open is none and settings.open is 0.
3. The first nutrients: the cold-start assembler (gleba-base, "Build first"), or `insert_into` 10 in each biochamber.

## Done: it runs alone for 10 minutes
`look_at` the carbon-fiber provider chest, wait 10 minutes (`wait_until`), look again. Done only if:
- it grew by 150 or more (or stands at its cap of 500), and nothing was carried or inserted by hand;
- no biochamber says no fuel, and no requester chest holds spoilage (the burnt-spoilage one may);
- if not: the empty slot names the missing input. Most often spoilage: report the stock.
