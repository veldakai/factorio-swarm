---
name: mall
version: 1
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
- Each product goes into a chest capped at a few stacks, so the machine stops by itself. The cap is the red X in the
  chest; no tool sets it yet, so ask the human once.
- Take from the mall first. Craft by hand only what the mall does not make yet, and what builds the mall.
- Say in chat and on the board where the mall stands and what it makes.

## Build in this order
Per minute, one assembling machine 1 while it runs; a full chest draws nothing.

| Order | Product | Makes | Iron plates (all steps) | Copper plates |
| --- | --- | --- | --- | --- |
| 1 | iron gear wheel (feeds the rest) | 60 | 120 | 0 |
| 2 | transport belt | 120 | 180 | 0 |
| 3 | circuits (needs 1.5 cable machines) | 60 | 60 | 90 |
| 4 | inserter | 60 | 300 | 90 |
| 5 | firearm magazine | 30 | 120 | 0 |
| 6 | electric mining drill | 15 | 345 | 68 |
| 7 | assembling machine 1 | 60 | 1320 | 270 |
| 8 | pipe; small pole (wood is chopped by hand) | 60; 120 | 60; 0 | 0; 30 |
| 9 | stone furnace (stone by belt); gun turret | 60; 3.75 | 0; 150 | 0; 38 |

Machines from row 4 on ask more than a splitter gives: they just fill their chests slower. That is fine.
`build_assemblers` builds each, `dry_run` first; three ingredients take a second belt with long-handed inserters.
