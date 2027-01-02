---
name: burner-power
version: 6
description: "Load after the burner base runs: steam power for one lab with setup_power, then research."
short: the burner base runs and you need power for research
applies: burner-city-3, builder
---
# Burner power

Goal: a lab with electricity, fed red science packs, so research runs.
A lab runs only on electricity: build power before `feed_lab`. Parts: lab 36 iron and 15 copper, steam engine 31 iron, boiler a furnace and 4 pipes.

## Main path

1. Craft first, queued before you walk (about 100 iron plates, 25 copper): offshore pump, boiler, steam
   engine, 4 or more small electric poles (one per 7 tiles to the lab), the lab. Carry coal (10 or more).
2. `look_shore` (no arguments) shows the nearest shore you can walk to, with the tiles to walk. Use it only
   to choose where the plant goes: put the lab within about 40 tiles of that shore, not on the far side of
   water. Never guess coordinates.
3. Place the lab where it stays, then call `setup_power` with the lab's name and position. It picks a shore
   near the lab that you can walk to, walks there, builds pump, boiler, engine and the pole line, fuels the
   boiler and checks the lab shows power. Do not hand-place the pump: a spot you cannot reach stays unfinished.
4. `missing ...` lists the parts still to get: get them, call it again. Coal is not needed to build: with none,
   the result says `powered: false` and where to put coal. The boiler burns coal: upkeep and `refuel_round` fuel it first.

## Research
`feed_lab` red packs (1 copper plate + 1 gear each), `look_technologies`, `start_research`. If
automation is already researched, pick the next one the screen offers; that is not blocked.

## More power
One boiler (27 coal a minute at full load) feeds 2 steam engines of 900 kW; one offshore pump is enough for 200 boilers.

## When it fails
`no layout fits`: walk 20 tiles along the shore, call `setup_power` again.
