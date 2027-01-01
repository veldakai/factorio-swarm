---
name: mall
version: 12
description: Load when the first plates come by machine, or before crafting belts, inserters, poles, machines, drills, turrets or magazines by hand, and on any planet when a part is missing.
applies: starter-base-60, builder
---
# Mall

The mall is the part of the factory that makes what the factory is built from: belts, inserters, poles, assembling
machines, drills, turrets, magazines, pipes, furnaces. It ends hand-crafting. Later, construction bots draw from it.

## One mall per planet and per robot network
Items do not cross space or water by themselves. A part is missing and no cell on your network makes it: build the
cell there (`mall_cell`, in a roboport's square; playbook robots) from what the planet gives, and say in chat where
it stands. Craft by hand only the first few that build the cell. "No mall in reach" means: start one.

## Rules
- Build it early: right after the first plates by machine, before widening science.
- Give it a supply of its own, so its bottlenecks and size are apart from science: first a splitter off the array's
  plate belts (research `logistics`; it gives the mall at most half), later a module or lane of its own.
- Its own gear, cable and circuit machines. Never fed from science's machines, never carried by hand.
- Every product needs a stop, or it drains the iron: a full machine, or a chest limited with `limit_chest` (below).
- Check both lanes of the plate belt before calling plates short: an inserter puts on the far lane only.
- Take from the mall first. Craft by hand only what the mall does not make yet, and what builds the mall.
- Say in chat and on the board where the mall stands and what it makes.
- Before you report a material missing: read the planet's robot store (`look_robots`) and the chests nearby.

## Build in this order
Per minute, one assembling machine 1 with its inserters. A basic inserter moves about 50 items a minute, so it, not the
machine, is the limit. Plates are for the faster column; a machine whose output is full draws nothing.

| Order | Product | 1 input inserter | 2 input inserters | Iron plates (all steps) | Copper plates |
| --- | --- | --- | --- | --- | --- |
| 1 | iron gear wheel (feeds the rest) | 24 | 48 | 96 | 0 |
| 2 | transport belt | 48 | 96 | 144 | 0 |
| 3 | circuits (1 cable machine, 96 cable, feeds 4) | 12 | 24 | 24 | 36 |
| 4 | inserter | 24 | - | 96 | 36 |
| 5 | firearm magazine | 12 | 24 | 96 | 0 |
| 6 | electric mining drill | 6 | - | 138 | 27 |
| 7 | assembling machine 1 | 6 | - | 132 | 27 |
| 8 | pipe; small pole (wood is chopped by hand) | 48; 32 | 60; 64 | 60; 0 | 0; 32 |
| 9 | stone furnace (stone by belt); gun turret | 9.6; 2.4 | 19.2; - | 0; 96 | 0; 24 |

`-`: three ingredients take one basic and one long-handed inserter, no second.
When a machine waits for an ingredient although its belt is full, add a second input inserter before a second machine.
`build_assemblers` places it, and a second output inserter where needed; after `place_inserter` by hand, add them yourself.
Rows 1 and 2 together already ask 240 iron plates a minute, more than the 225 a splitter can give. Machines then
run slower until the machines before them are full. That is fine.

## Where each product stops
A chest without a limit fills all 16 slots: 6400 iron plates of magazines, 3200 of inserters, 2400 of belts, 1600 of
pipes. Set `limit_chest` on every output chest: the slots that what is taken in 30 minutes fills, at least 1. With no
output inserter the machine holds one stack and stops; take it with `take_from` and it fills again.

Where robots carry the product (output inserter into a passive provider chest, inside a roboport's 50 x 50), stop it by the network's
stock: `wire` with `logistic` true, both ends the output inserter, `item` the product, `comparator` `<`, `count` N. N is what is taken
in 30 minutes, at least one stack. The count is that network only, not bags or belts. A `mall_cell` has its own wired stop: leave it.

What feeds something is not taken by hand. Green science gets its belts and inserters by inserter only: machine to
machine, or onto a belt that ends at the green row. Never through a chest. A second machine of the product then holds
your building stock. For that belt: `build_assemblers` with `output: belt`, then `route_belt` from the free tile after
`output_end` (one tile on, the way it runs; `output_end` itself holds a belt). To feed a standing belt, end on the free
tile just before it, with `join` true and `end_direction` towards it.
A chest that something takes from (science, turrets, another machine) stays; remove a chest only when nothing does.

| Product | Stop | Iron plates held, at most (a slot) |
| --- | --- | --- |
| transport belt | the machine (100), or chest limited to 1 to 4 slots | 150 |
| inserter | the machine (50), or chest limited to 1 or 2 slots | 200 |
| pipe | the machine (100), or chest limited to 1 slot | 100 |
| firearm magazine | the machine (100); before `laser-turret`, an inserter onto the gun turrets' belt | 400, plus 16 a belt tile |
| electric mining drill | the machine (50) | 1150 |
| assembling machine 1 | the machine (50) | 1100 |
| gun turret | craft the first 12 by hand (480 plates); a machine would hold 2000 | 0 |
| iron gear wheel, circuit | inserter or belt straight to the next machine | a few |
| stone furnace, small pole | wooden chest (no iron: 4000 stone, 400 copper plates) | 0 |

Belts, inserters, pipes and magazines with a 50 tile turret belt hold about 1650 iron plates; full chests of them
held 13600. Before `laser-turret` keep the magazine machine fed first: gun turrets run empty.

`look_by_hand` says nothing takes the output away of a machine without an output inserter: that is intended.
`build_assemblers` builds each, `dry_run` first; three ingredients take a second belt with long-handed inserters.
With `output: chest`, call `limit_chest` on each chest right after building.
Once logistic robots work, the mall changes to provider and requester chests: playbook robots.
