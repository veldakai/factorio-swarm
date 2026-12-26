---
name: electric-start
version: 7
description: "Load after steam power and automation: electric mining drills, a first assembling machine, an inserter and science packs made by a machine."
applies: electric-start, builder
---
# Electric start

Goal: power runs, so mine, craft and research with it, not with burner drills alone.

## Order

1. Keep the lab fed. `look_technologies`, then `start_research` electric-mining-drill (25 red packs),
   then logistics (20). Red pack: 1 copper plate + 1 gear; craft in batches of 10.
2. A craft that says "not available yet" means research first (`start_research`, then wait): do not retry it. Craft before you walk: electric mining drill = 3 circuits + 5 gears + 10 plates; circuit = 1 iron
   plate + 3 cable (1 copper plate makes 2 cable). Two drills need 6 circuits.
3. `place` the drills on iron ore with a direction. A drill is 3x3 and drops ore on the tile just past
   its edge on the side it faces: belt centre 2 tiles from the drill centre. Not into a furnace: it would want coal by hand for ever. Not into a chest: the ore then waits
   for somebody to carry it. Turn a drill that faces a chest to a belt (`rotate`, or `lay_belt` from its drop tile).
4. Poles: a machine needs a pole within 2.5 tiles of its edge. `look_at` a drill: working, not no_power.
   A machine without power: `fix_power`; small poles at most 7.5 tiles apart in a straight line, so 6 over and 4 down, not 7 over and 3 down.
5. `lay_belt` from the drop tile to a furnace (1 plate + 1 gear make 2 belts); `rotate` the last one.
6. Assembling machine (needs automation): 9 plates, 5 gears, 3 circuits. Place near a pole,
   `set_recipe` iron-gear-wheel, `insert_into` plates, `look_at`: working. Later automation-science-pack.
7. Inserter (1 circuit, 1 gear, 1 plate): `place_inserter` beside the machine, dropping into a chest;
   a pole within 2.5 tiles. Read "power" (first), "pickup_from" and "drop_into" in the result. It works about 1 s in 10: `look_at` it now and then (one look working, none no_power, over 30 s).
8. Packs: set the assembling machine to automation-science-pack with plates (and gears) in it; the goal is the machine working for a minute (`look_at` it now and then), so keep it fed.
9. `take_from` the packs; `feed_lab` for the next research.

## Belts instead of carrying

- Boiler runs and you carry the parts: `build_coal_feed` (`dry_run` first says what to get). Do it early, not after more coal trips.
- `route_belt` takes ore or coal from a drill to where it is used; `build_smelter` turns an ore belt and a coal belt into plates.

## Numbers

| Thing | Value |
| --- | --- |
| Electric mining drill | 30 ore a minute, 90 kW; one engine (900 kW) runs 10 |
| Assembling machine 1 | a gear takes 1 s, a science pack 10 s; 75 kW |
| Boiler | burns what the plant draws (a lab 60 kW, an assembling machine 75 kW, a drill 90 kW; at most 27 coal a minute); upkeep fills it to last 10 minutes |

- Powered but idle: no recipe or no ingredients. Set the recipe first, then feed it.
- The same failure twice means change the plan, not the arguments.
- When power drops, look at the boiler first: dry means no power for everything. `refuel_round` fuels it first.
- Until the parts for `build_coal_feed` are there, a coal chest with a burner inserter beside the boiler saves trips.
