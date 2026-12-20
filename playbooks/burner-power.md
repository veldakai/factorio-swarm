---
name: burner-power
version: 1
description: Load after the burner base runs: steam power for one lab (first draft, to be corrected by a trial).
applies: burner-city-3, builder
---
# Burner power

Goal: a lab with electricity, fed red science packs, so automation finishes.

## What a player does

1. `look_map` for water (a lake or the sea). Note the nearest shore and how far the lab is from it.
   If the shore is more than about 40 tiles from the base, carry the lab there instead of laying poles.
2. Craft, queued before you walk (you need about 100 iron plates and 25 copper in all):
   offshore pump, boiler, steam engine, 3 to 6 small electric poles, and the lab if not yet made.
   Pipes are inside the boiler and engine recipes; craft only needs the plates.
3. Bring 20 coal for the boiler and walk to the shore with everything.
4. `setup_power` with the lab as consumer: it puts the pump on the shore, the boiler beside it,
   the engine in line, the poles toward the lab and fuels the boiler. If it fails, read the reason
   in docs/routines.md and place the pieces by hand with `place` and a direction: pump on the
   shore, boiler at the pump's output, engine at the boiler's steam side, poles within 7 tiles of each other.
5. Place the lab within reach of the last pole. Hover the lab: it must not say no power.
6. Craft 10 automation science packs (1 copper plate + 1 gear each), `feed_lab`, then
   `start_research` automation. `wait_until` the research is done; look at the boiler now and
   then: a lab alone draws little, but the coal does run out.

## Checks

- Boiler holds coal and the engine shows working or no load, not no fuel.
- Lab shows working, not no power.

## When it fails

| Sign | Next move |
| --- | --- |
| no water in view | open the map, walk toward water, look again |
| missing ITEM | craft it; check the bag with `look_inventory` |
| lab says no power | a pole gap: hover each pole and the engine; add a pole |
| boiler no fuel | refuel it with coal |
