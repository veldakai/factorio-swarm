---
name: burner-power
version: 3
description: Load after the burner base runs: steam power for one lab with setup_power, then research.
applies: burner-city-3, builder
---
# Burner power

Goal: a lab with electricity, fed red science packs, so research runs.
## Main path

1. Craft first, queued before you walk (about 100 iron plates, 25 copper): offshore pump, boiler, steam
   engine, 4 or more small electric poles (one per 7 tiles to the lab), the lab. Carry 10 coal.
2. `look_shore` (no arguments) shows the nearest shore you can walk to, with the tiles to walk. Use it only
   to choose where the plant goes: put the lab within about 40 tiles of that shore, not on the far side of
   water. Never guess coordinates.
3. Place the lab where it stays, then call `setup_power` with the lab's name and position. It picks a shore
   near the lab that you can walk to, walks there, builds pump, boiler, engine and the pole line, fuels the
   boiler and checks the lab shows power. Do not hand-place the pump: a spot you cannot reach stays unfinished.
4. `missing ...` lists every item still to craft: craft exactly that, call it again. The boiler burns coal:
   refuel it now and then.

## By hand (only when setup_power built part of it and stopped)
- Place what Remaining lists with `place` and a direction: boiler at the pump's output, engine at the boiler's
  steam side, in line (an engine has two ways only: south counts as north, west as east). Poles within 7 tiles
  of each other, the last within 2 tiles of the lab.

## Research
`feed_lab` red packs (1 copper plate + 1 gear each), `look_technologies`, `start_research`. If
automation is already researched, pick the next one the screen offers; that is not blocked.
## When it fails
| Sign | Next move |
| --- | --- |
| missing ITEM | craft the list, call setup_power again |
| no water charted within N tiles: walk DIRECTION | walk that way (uncharted land is there), `look_shore` again, or ask a teammate |
| water charted, no shore can be walked to | another lake: walk on, `look_shore` again |
| Built: .. Remaining: .. (a part is placed) | never call setup_power again: finish by hand (above) |
| lab says no power, or no layout fits | hover each pole and the engine: add a pole at the gap; or walk 20 tiles along the shore and call again |
