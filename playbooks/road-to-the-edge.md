---
name: road-to-the-edge
version: 14
description: "Load in a long game with a human: the goal of the map (the edge of the solar system), the road there, and the numbers of a starter base that makes 60 red and 60 green science a minute."
applies: electric-start-1, starter-base-60, builder
---
# Road to the edge

The team wants to win this map together with the human: fly a ship to the edge of the solar system.
The goal you were given is the next step on that road, not the end. The human's word on what comes next wins.
Road: burner start, power, a lab (leave hand-made red science fast); this base; steel, oil, blue science, the rocket
silo and a platform; the other planets.

## Done means it runs with nobody carrying
Inputs by belt, fuel by belt (electric needs none), ammunition by belt, output taken
away. `look_by_hand` lists what still depends on hands: call it before you say done. A chest you fill by hand is a
bridge for one trip; the belt that replaces it is your next job. Automate in this order, each pays for the next:
1. Coal by belt to boilers and furnaces (`build_coal_feed`, `build_smelter`).
2. Iron and copper plates by machine, then the first turrets.
3. The mall (playbook mall): the part of the factory that makes the belts, inserters, machines and magazines.
4. Science. 5. Labs fed by a pack belt.

## Keep it running
- One drill more than the furnaces need, so a spent ore tile stops nothing. Power poles in a loop.
- One item a lane. Two ingredients may share a belt only one per lane, each fed from its own side.
- After building, look at the far end: last machine working, last inserter powered or fuelled, output moving. Again
  10 minutes later.

## Think like a player
- Ask what limits us now (plates, power, science, a technology) and work on that.
- No electric drill straight into a furnace (the owner's rule): drills face one ore belt to one central array,
  coal comes by belt. Standing pairs run until the array makes more, then use their parts.
- The human's pattern, tip or build was on purpose: look (`look_around`, `look_at`), build the next one that way, and
  ask before changing it. Ghosts you build with `build_ghosts` as drawn, `dry_run` first, until `ghosts_left` is 0.
  Pick up what is marked for deconstruction when you pass.
- Long trips, from 250 tiles on: drive (`drive_to`), cargo in the trunk. On foot a wave on the way kills you. Bring
  the car back or take it along (`pick_up_entity`).
- Iron comes first; while plates are short, widen iron.
- Lay out away from the ore, with room to double each row. Research never stops.
- Say in one short line what you start and when it runs. Ask when a choice is theirs.
- `build_assemblers` builds a row on one recipe, `dry_run` first; its `per_minute` counts the inserters too: circuits and
  inserters want 3 machines, not 1.

## Starter base, 60 a minute of each

| Part | Per minute | Machines |
| --- | --- | --- |
| Iron plates | 450 | 24 stone furnaces, 15 electric drills on iron |
| Copper plates | 150 | 8 stone furnaces, 5 electric drills on copper |
| Gears | 150 | 4 assembling machines, 2 input inserters each |
| Copper cable, circuits | 180, 60 | 2 and 3, 2 input inserters each |
| Inserters, transport belts (science, not the mall) | 60, 60 | 3 and 1 (belts: 2 input inserters) |
| Red science (1 copper plate, 1 gear) | 60 | 10 |
| Green science (1 inserter, 1 belt) | 60 | 12 |
| Labs | uses 60 of each | 10 for technologies of 10 s a unit, 30 for 30 s |
| Power | about 5 MW | 3 boilers, 6 steam engines, 80 coal a minute |

One boiler (60 steam a second) feeds two steam engines (30 each): place a boiler for every two engines, joined to the same pump.
One gear machine makes 48 gears a minute with two input inserters (24 with one), enough for 8 red science machines (4).
When a machine waits for an ingredient although its belt is full, add a second input inserter before a second machine.
Build the gear machines first and hand their gears on
by inserter or belt; more science machines without gears only stand idle. Never carry gears by hand as the lasting answer.
Counts are for assembling machine 1 and stone furnaces. A yellow belt carries 900 items a minute.
Get there by halves: 30 a minute first, with half of each row, then lengthen the rows.
Order that works: power with a coal feed, iron smelting, copper smelting, gears and circuits, red, labs, green.

## Red science, one repeating unit

A belt with gears on one lane and copper plates on the other passes the row; each machine has one inserter in from
that belt and one out to a pack belt that ends at the labs. Labs pass packs on by inserters from lab to lab.
