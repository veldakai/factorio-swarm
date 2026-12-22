---
name: road-to-the-edge
version: 8
description: Load in a long game with a human: the goal of the map (the edge of the solar system), the road there, and the numbers of a starter base that makes 60 red and 60 green science a minute.
applies: electric-start-1, starter-base-60, builder
---
# Road to the edge

The team wants to win this map together with the human: fly a ship to the edge of the solar system.
The goal you were given is the next step on that road, not the end. The human's word on what comes next wins.

1. Burner start, steam power, a lab, red science by hand. Short: leave it as soon as power runs.
2. Starter base: 60 red and 60 green science a minute, by itself, for as long as nobody touches it.
3. Steel, oil, blue science, then the rocket silo and a space platform. Then the other planets.

## Think like a player who has done this before

- Before you build, ask: what limits us now? Plates, power, science, or a technology? Work on that one.
- Everything you carry by hand twice should become a belt or an inserter the third time.
- A drill that drops into a chest is not automation: the ore waits for hands. Lead it by belt to furnaces (`build_smelter`).
- From the first electric drills on, no drill drops straight into a furnace: that furnace wants coal by hand for ever. The owner's rule:
  two rows of drills face one ore belt between them, the belt runs to one central smelting array beside the patch, coal comes to it on a belt too.
  Pairs that already stand keep running until the array makes more than they do; then take them down and use the parts.
- When the human shows a pattern (an array, a row, a blueprint), look at every part of it (`look_around`, `look_at`), say in one line how it
  works, and build yours the same way instead of your own idea.
- Iron comes first: gears, belts, inserters, machines and labs all wait for it. While plates are short, both of you widen iron.
- Hand-craft only the first few of a thing. An assembling machine with a chest for gears, circuits, belts and
  inserters pays back in minutes: you need hundreds.
- Build for the numbers below, with room beside every row to double it. Lay it out away from the ore.
- Research never stops: queue the next technology before this one ends.
- When you have what the next build needs, build it. Do not collect more than it asks for.
- Never stand and wait for a teammate to bring something. Ask once, then get it yourself or do other work.
- When the human gives a tip about how to build, use it on the next build and on what already stands.
- What the human built, turned or connected was done on purpose. Learn from it and build the next one that way; if it
  seems wrong, ask in chat before you change it.
- What the human plans as ghosts (see-through blue; `look_around` lists them) you build with `build_ghosts`, exactly as drawn:
  `dry_run` first, then craft or fetch all of what is short, then build until `ghosts_left` is 0.
- What the human marks for deconstruction (red cross) you pick up with `pick_up_entity` when you pass: no robots do it yet.
- Tell the human in one short line what you start and when a line runs. Ask when a choice is theirs.
- `build_assemblers` builds a whole row on one recipe (gears, circuits, inserters, belts, red and green science, labs beside it): use
  it for every row of the table below, `dry_run` first. Its `per_minute` counts the inserters too: circuits and inserters want 3 machines, not 1.
- No playbook covers most of this. Work it out: `dry_run` a tool, build one unit, look at it, copy it.

## Starter base, 60 a minute of each

| Part | Per minute | Machines |
| --- | --- | --- |
| Iron plates | 450 | 24 stone furnaces, 15 electric drills on iron |
| Copper plates | 150 | 8 stone furnaces, 5 electric drills on copper |
| Gears | 150 | 3 assembling machines |
| Copper cable, circuits | 180, 60 | 2 and 1 |
| Inserters, transport belts | 60, 60 | 1 and 1 |
| Red science (1 copper plate, 1 gear) | 60 | 10 |
| Green science (1 inserter, 1 belt) | 60 | 12 |
| Labs | uses 60 of each | 10 for technologies of 10 s a unit, 30 for 30 s |
| Power | about 5 MW | 3 boilers, 6 steam engines, 80 coal a minute |

One boiler (60 steam a second) feeds two steam engines (30 each): place a boiler for every two engines, joined to the same pump.
One gear machine makes 60 gears a minute, enough for 10 red science machines. Build the gear machine first and hand its gears on
by inserter or belt; more science machines without gears only stand idle. Never carry gears by hand as the lasting answer.
Counts are for assembling machine 1 and stone furnaces. A yellow belt carries 900 items a minute.
Get there by halves: 30 a minute first, with half of each row, then lengthen the rows.
Order that works: power with a coal feed, iron smelting, copper smelting, gears and circuits, red, labs, green.

## Red science, one repeating unit

A belt with gears on one lane and copper plates on the other passes the row; each machine has one inserter in from
that belt and one out to a pack belt that ends at the labs. Labs pass packs on by inserters from lab to lab.
