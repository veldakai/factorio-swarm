---
name: burner-city
version: 14
description: "Load for the burner phase: from an empty start to a small self-fuelling burner base and first research."
applies: burner-city, builder
---
# Burner city

Goal of this phase: drills and stone furnaces that turn ore into plates while you do
something else, fed with coal you planned for, and the first technologies started.

## Numbers to plan with (Factorio 2.1)

| Thing | Value |
| --- | --- |
| Burner mining drill | 15 ore a minute; burns 1 coal every 27 s (2.2 a minute); 2x2, output 1.3 tiles north |
| Stone furnace | up to 19 plates a minute; burns 1 coal every 44 s (1.4 a minute); output slot holds 100 |
| Fuel slot | one stack: 50 coal lasts a drill 22 min, a furnace 37 min. Wood burns half as long |
| Hand mining (gather) | about 28 ore or coal a minute; wood about 160 a minute |
| Recipes | furnace 5 stone; drill 3 gears + furnace + 3 plates (9 iron, 5 stone); gear 2 iron; wooden chest 2 wood |
| Coal budget | one coal drill (net 12 a minute) feeds about three drill-and-furnace pairs |

## First minute: look once, remember

1. `glance`, then `look_inventory` once. Trust remembered looks until you change things.
2. `look_map` about 200 tiles around you; note each iron, coal, stone, copper patch centre.
3. Walk to the patches once and build on them: the ore is where it is, the map is fixed.
   Every walk between sites costs 10 to 20 s and a model call, so do each trip with a purpose.
4. Your task text lists what you have built with positions, and what to look at. Use it: never
   rebuild a machine on that list, and do not say a machine is missing that it names.

## Bootstrap order and why

1. Wood (`gather` wood, 20 to 40): early fuel and wooden chests. Trees are fast.
   If `gather` wood fails twice (it says "no trees in view"), stop looking for trees: the start has none.
   Mine coal by hand for fuel, and craft an **iron chest** (8 iron plates) instead of a wooden chest;
   a drill drops into either. The chest goals accept either kind.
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

## Fuel economics

- Fuel with `refuel_round` (target 20, reserve 10, machines []): it visits every drill and
  furnace you placed or looked at, fills each to 20, hovers each, and says what it could not
  reach. Twenty coal keeps a drill going 9 minutes and a furnace 14. It also makes the
  facts fresh, so fuel and working goals can be checked after it. Do not fuel one by one.
- Carry a coal reserve: at least 30 in the bag. `refuel_round` never spends the last 10.
  Under 30, the next job is coal, before anything else.
- Fuel upkeep is done for you: between your steps the game code estimates each machine's fuel
  from your last look and, when one has under 2 minutes left, runs a refuel round itself (at most one per 5 minutes, filling to 25) (taking
  coal from your coal chest first if your bag is short) and tells you in one line. It walks, so
  read that line for where you stand now. When it says there is no coal anywhere, get coal first.
  It does not replace the refuel round before you finish.
- Self-feeding coal pairs are the coal supply, not your hands. A pair makes about 25 coal a minute and each drill stores 50:
  `take_from` one drill of a pair and leave the other, it starts the first again. One pair per 4 to 5 burner machines, a second
  one before the boiler runs. When a trip finds too little, build the next pair beside the last one (2 tiles further), do not mine.
- Fuel every burner machine to 20 the moment you place it. A drill left on 2 coal ran dry and
  restarted a work window for 8 minutes.
- "nothing moved (full, ...)" means it is full: never repeat that call, go to the next machine.
- A working window counts the machines it names. Do not feed a spare furnace to get around it:
  fix the machine that stopped. The game code also looks at those machines for you between your
  steps and empties a furnace whose output is above 50.
- Wood is fine for the first machines; switch to coal as soon as the coal drill runs.
- Before you say you are done, run `refuel_round` once more, so every machine holds fuel
  for at least 10 minutes.

## While machines work: never idle

Do not stand still. When nothing else is ready, `wait_until` what you need: items (for example 20
iron-plate in `stone-furnace@12,4`, or coal in your inventory), a machine status, a research, with a
`max_seconds`. Seconds alone is the last resort. The game code then fills the time for you
(fuel round when due, watch round, plates out of full furnaces, hand-mining what your goals lack
when a patch is near, queued crafts, walking toward your machines), looks at the condition between
its steps and ends the wait the moment it holds. The result says in two lines what was done
and what you stand next to. Close windows and put the item in your hand away first, or it stays still.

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
- A lab only runs on electricity: it needs steam power (offshore pump, boiler, steam
  engine, poles) before `feed_lab` helps. Plan iron for it: lab 36 iron and 15 copper,
  steam engine 31 iron, boiler a furnace and 4 pipes.
- `start_research` as soon as a lab has power and packs; then `feed_lab` and go on working.

## Done

- Compare what you see with every target in the task after each major step.
- When all targets hold, stop at once: check fuel (above) and reply with what you did and
  what proves it. Do not keep gathering after the goal is met.

## When a tool fails

| Reason | Next move |
| --- | --- |
| nothing moved (full, ...) | It is full or does not take that item. Move on |
| not in inventory, missing ingredients | `look_inventory` with refresh; gather or craft what is missing |
| not selectable | A window is open or something covers it: `close_gui`, then try once more, else another tile |
| out of reach | The tool walks there or uses the map by itself. If it still says so: `walk_to` within 2 tiles, then once more |
| not placed (blocked or out of reach) | `look_around`; shift 1 or 2 tiles, or clear the tree or rock |
| opened a different entity | You clicked a neighbour; use the exact position from `look_around` |
| mining keeps failing, stuck, no path | Go somewhere else on the patch, or another route |
| gather ran out of time with part of the amount | Not a failure: it is ok and returns `gathered`, `missing` and `next`; call `gather` again for the rest |

The same failure twice in a row means change the plan, not the arguments.

## Cost

- One `gather` of 50 beats 50 `mine` calls. Use `mine` only for one tree or rock in the way.
- Queue crafts in one call with a count. Batch every visit: collect, fuel, place, then leave.
- Do not look again at what you looked at a minute ago and have not changed.
