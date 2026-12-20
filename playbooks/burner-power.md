---
name: burner-power
version: 2
description: Load after the burner base runs: steam power for one lab with setup_power, then research.
applies: burner-city-3, builder
---
# Burner power

Goal: a lab with electricity, fed red science packs, so research runs.
## Main path

1. Craft first, queued before you walk (about 100 iron plates, 25 copper): offshore pump, boiler, steam
   engine, 4 or more small electric poles (one per 7 tiles to the lab), the lab. Carry 10 coal.
2. Place the lab where it stays, then `setup_power` with its name and position. It finds a shore (walks
   there when none is on screen), builds pump, boiler, engine and the pole line, fuels the boiler and
   checks the lab shows power. The lab may stand far from the water.
3. `missing ...` lists every item still to craft: craft exactly that, call it again; no hand placing.
4. The result lists what it built, with positions. The boiler burns coal: refuel it now and then.

## By hand (only when setup_power failed twice)

- `look_shore` at your position: pump spots with the facing the pump takes (it cannot be turned) and a
  tile to stand on. Walk there, `place` the pump on the spot. Never guess shore tiles.
- Boiler at the pump's output, engine at the boiler's steam side, in line, with `place` and a direction.
  An engine has two ways only: south counts as north, west as east.
- Poles within 7 tiles of each other, the last within 2 tiles of the lab.

## Research

`feed_lab` red packs (1 copper plate + 1 gear each), `look_technologies`, `start_research`. If
automation is already researched, pick the next one the screen offers; that is not blocked.

## When it fails

| Sign | Next move |
| --- | --- |
| missing ITEM, or no water in view (nothing placed yet) | craft the list, or `look_map` toward water and walk there; call setup_power again |
| Built: .. Remaining: .. (a part is placed) | never call setup_power again: finish by hand (By hand above) |
| lab says no power | hover each pole and the engine: add a pole at the gap |
| no layout fits | walk 20 tiles along the shore, call again |
