---
name: mall
version: 5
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
Per minute, one assembling machine 1 while it runs; a machine whose output is full draws nothing.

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
run slower until the machines before them are full. That is fine.

## Where each product stops
No tool limits a chest, and an inserter fills all 16 slots: a chest of magazines is 6400 iron plates, of
inserters 3200, of belts 2400, of pipes 1600. So products with iron get **no chest**. With no output inserter the
machine holds one stack and stops; take it with `take_from` and it fills again.

What feeds something is not taken by hand. Green science gets its belts and inserters by inserter only: machine to
machine, or onto a belt that ends at the green row. Never through a chest. A second machine of the product then holds
your building stock. For that belt: `build_assemblers` with `output: belt`, then `route_belt` from the free tile after
`output_end` (one tile on, the way it runs; `output_end` itself holds a belt). To feed a standing belt, end on the free
tile just before it, with `join` true and `end_direction` towards it.
A chest that something takes from (science, turrets, another machine) stays; remove a chest only when nothing does.

| Product | Stop | Iron plates held, at most |
| --- | --- | --- |
| transport belt | the machine (100) | 150 |
| inserter | the machine (50) | 200 |
| pipe | the machine (100) | 100 |
| firearm magazine | inserter onto the turret belt; before that belt, the machine (100) | 400, plus 16 a belt tile |
| electric mining drill | the machine (50) | 1150 |
| assembling machine 1 | the machine (50) | 1100 |
| gun turret | craft the first 12 by hand (480 plates); a machine would hold 2000 | 0 |
| iron gear wheel, circuit | inserter or belt straight to the next machine | a few |
| stone furnace, small pole | wooden chest (no iron: 4000 stone, 400 copper plates) | 0 |

Belts, inserters, pipes and magazines with a 50 tile turret belt hold about 1650 iron plates; full chests of them
held 13600. Keep the magazine machine fed first: turrets run empty.

`look_by_hand` says nothing takes the output away of a machine without an output inserter: that is intended.
`build_assemblers` builds each, `dry_run` first; three ingredients take a second belt with long-handed inserters.
It has no output "none": for a stock machine build with `output: chest`, then `pick_up_entity` the output inserter and the chest (a
repeat of the same call puts them back).
