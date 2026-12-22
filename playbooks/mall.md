---
name: mall
version: 2
description: Load when the first plates come by machine, or before crafting belts, inserters, poles, machines, drills, turrets or magazines by hand.
applies: starter-base-60, builder
---
# Mall

The mall is the part of the factory that makes what the factory is built from: belts, inserters, poles, assembling
machines, drills, turrets, magazines, pipes, furnaces. It ends hand-crafting. Later, construction bots draw from it.

## Rules
- Build it early: right after the first plates by machine, before widening science.
- Give it a supply of its own, so its bottlenecks and size are apart from science: first a splitter off the array's
  plate belts (research `logistics`; it gives the mall at most half), later a module or lane of its own.
- Its own gear, cable and circuit machines. Never fed from science's machines, never carried by hand.
- Every product needs a stop, or it drains the iron. No tool limits a chest, so choose by product (below).
- Take from the mall first. Craft by hand only what the mall does not make yet, and what builds the mall.
- Say in chat and on the board where the mall stands and what it makes.

## Build in this order
Per minute, one assembling machine 1 while it runs; a full chest draws nothing.

| Order | Product | Makes | Iron plates (all steps) | Copper plates |
| --- | --- | --- | --- | --- |
| 1 | iron gear wheel (feeds the rest) | 60 | 120 | 0 |
| 2 | transport belt | 120 | 180 | 0 |
| 3 | circuits (needs 1.5 cable machines) | 60 | 60 | 90 |
| 4 | inserter | 60 | 240 | 90 |
| 5 | firearm magazine | 30 | 120 | 0 |
| 6 | electric mining drill | 15 | 345 | 68 |
| 7 | assembling machine 1 | 60 | 1320 | 270 |
| 8 | pipe; small pole (wood is chopped by hand) | 60; 120 | 60; 0 | 0; 60 |
| 9 | stone furnace (stone by belt); gun turret | 60; 3.75 | 0; 150 | 0; 38 |

Rows 1 and 2 together already ask 300 iron plates a minute, more than the 225 a splitter can give. Machines then
run slower until the chests before them are full. That is fine.

## Where each product stops
A wooden chest has 16 slots. An output inserter fills it, then the machine stops. Iron plates a full chest holds:

| Product | Items | Iron plates | Stop |
| --- | --- | --- | --- |
| pipe | 1600 | 1600 | wooden chest |
| transport belt | 1600 | 2400 | wooden chest |
| inserter | 800 | 3200 | wooden chest |
| firearm magazine | 1600 | 6400 | wooden chest, or the turret belt |
| iron gear wheel, circuit | 1600, 3200 | 3200, 3200 | no chest: inserter or belt straight to the next machine |
| stone furnace, small pole | 800, 800 | 0 (4000 stone; 400 copper) | wooden chest |
| assembling machine 1 | 800 | 17600 | no chest |
| electric mining drill | 800 | 18400 | no chest |
| gun turret | 800 | 32000 | no chest |

No chest: put no output inserter. The product stays in the machine, which stops by itself; take it from the machine.
`look_by_hand` then says nothing takes its output away: that is intended.
`build_assemblers` builds each, `dry_run` first; three ingredients take a second belt with long-handed inserters.
