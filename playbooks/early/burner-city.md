---
name: burner-city
version: 15
description: "Load for the burner phase: from an empty start to a small self-fuelling burner base and first research."
short: starting from nothing with burner machines
applies: burner-city, builder
---
# Burner city

Goal of this phase: drills and stone furnaces that turn ore into plates while you do
something else, fed with coal you planned for, and the first technologies started.
Order: wood, stone, a little coal, a self-feeding coal pair, then drills into furnaces on iron, copper and stone.

## First minute: look once, remember

1. `glance`, then `look_inventory` once. Trust remembered looks until you change things.
2. `look_map` about 200 tiles around you; note each iron, coal, stone, copper patch centre.
3. Walk to the patches once and build on them: the ore is where it is, the map is fixed.
   Every walk between sites costs 10 to 20 s and a model call, so do each trip with a purpose.
4. Your task text lists what you have built with positions, and what to look at. Use it: never
   rebuild a machine on that list, and do not say a machine is missing that it names.

## Bootstrap order and why

1. Wood (`gather` wood, 20 to 40): early fuel and wooden chests. Trees are fast.
   If `gather` wood fails twice, burn hand-mined coal and use an iron chest (8 iron plates).
2. Stone (`gather` stone, 25 to 50): furnaces for smelting and for drills. Later from drills around a chest (Patterns), not by hand:
   look for a chest among stone drills (yours, a teammate's or the human's) and `take_from` it before you ever `gather` stone again.
3. Coal by hand once (`gather` coal, 15): only to start the first machines. After that coal comes from drills.
4. Iron ore by hand only until the first drill exists (about 10 to 20 ore, smelted in a furnace).
5. First on coal: a self-feeding pair of drills (Patterns). It never runs dry, and you take your coal from it.
   A single drill into a chest needs coal carried to it: turn it into a pair as soon as you have the second drill.
6. Then drills on iron, each into its own furnace: 14 pairs before steam power (about 200 plates a minute; a pair costs only 9 iron and 10 stone). Spend the first
   plates on the next pair, not on parts for later; a small burner city makes every later step slow. Second coal pair at about four, a third at ten.
7. Copper and stone drills into furnaces once iron flows (4 pairs on copper for circuits, stone for bricks).

Stop hand-mining iron once a drill runs on it (half your speed, but it never stops).
Leave the burner phase as soon as steam stands: electric drills replace burner drills (playbook electric-start); a burner drill pollutes 12 a minute for 15 ore.

## Numbers to plan with (Factorio 2.1)

| Thing | Value |
| --- | --- |
| Burner mining drill | 15 ore a minute; burns 1 coal every 27 s (2.2 a minute); 2x2, output 1.3 tiles north |
| Stone furnace | up to 19 plates a minute; burns 1 coal every 44 s (1.4 a minute); output slot holds 100 |
| Fuel slot | one stack: 50 coal lasts a drill 22 min, a furnace 37 min. Wood burns half as long |
| Hand mining (gather) | about 28 ore or coal a minute; wood about 160 a minute |
| Recipes | furnace 5 stone; drill 3 gears + furnace + 3 plates (9 iron, 5 stone); gear 2 iron; wooden chest 2 wood |
| Coal budget | one coal drill (net 12 a minute) feeds about three drill-and-furnace pairs |

## Patterns (place takes a direction: the side a drill drops on; north when left out)

| Pattern | Where to put it |
| --- | --- |
| Drill into furnace | Furnace centre = drill centre moved 2 tiles north (same x, y - 2) |
| Drill into chest | Chest on the tile just north of the drill's west column (x - 0.5, y - 1.5 from the drill centre) |
| Stone: four drills around one chest | Chest at (x, y) in the middle of the stone; drills at (x - 0.5, y - 1.5) facing south, (x + 1.5, y - 0.5) facing west, (x + 0.5, y + 1.5) facing north, (x - 1.5, y + 0.5) facing east. About 60 stone a minute into one chest, taken when you need furnaces. Shown by the owner |
| Self-feeding coal pair | Two drills on coal facing each other: centre (x, y) facing east and centre (x + 2, y) facing west. Each drops its coal into the other: put 2 coal in each once, never again. `take_from` a drill when you need coal and leave it 5 |

- The drill's whole 2x2 must sit on ore. Use the position `place` returns, not the one you asked for.
- After placing, `look_at` the drill a moment later: status working, and the furnace or
  chest gains ore. "Output full" or nothing arriving means the target is misplaced.
- Give each pair its own column; pairs side by side, 1 tile apart (see build-standards).

## Fuel

- Fuel with `refuel_round` (target 20, reserve 10, machines []), never one by one.
- Carry a coal reserve: at least 30 in the bag. `refuel_round` never spends the last 10.
  Under 30, the next job is coal, before anything else.
- Coal comes from drill pairs: `take_from` one drill of a pair and leave it 5. One pair feeds about 12 burner machines; build a second before the boiler runs.
- Fuel every burner machine when you place it.
- Wood is fine for the first machines; switch to coal as soon as the coal drill runs.
- Before you say you are done, run `refuel_round` once more, so every machine holds fuel
  for at least 10 minutes.

## While machines work

`wait_until` what you need (items, status, research), never seconds alone; close windows first.

Between waits, pick the first that applies:

1. A machine is out of fuel, or its output is full (collect plates every 5 minutes).
2. Queue crafts for the next machines before you walk, not after you arrive (`craft` runs in the background while you walk).
3. Place the next drill or furnace you already have.
4. `gather` what the next recipe lacks, sized to the wait: 30 s is about 15 items.
5. Fill the coal reserve; fetch the coal chest.
6. Prepare the next goal: stone for more furnaces, copper for circuits.

## First research

- `look_technologies` once. Its `by_action` list says what unlocks early technologies by
  doing (for example smelting 50 iron plates, 10 copper plates, crafting a lab).
- `start_research` as soon as a lab has power and packs; then `feed_lab` and go on working.

## Done

When every target in the task holds, check fuel, stop, say what proves it.

## A refusal that does not say what to do

- `not selectable`: a window is open or something covers it: `close_gui`, try once more, else another tile.
- Batch: one `gather` of 50, crafts queued with a count, one visit does collect, fuel and place.
