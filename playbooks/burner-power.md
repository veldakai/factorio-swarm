---
name: burner-power
version: 5
description: "Load after the burner base runs: steam power for one lab with setup_power, then research."
applies: burner-city-3, builder
---
# Burner power

Goal: a lab with electricity, fed red science packs, so research runs.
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

## Partial result
After any stop, call `setup_power` again with the same lab: it keeps what stands and builds the rest.
If it names a piece that does not join the pump, pick that piece up (`pick_up_entity`), then call again.

## Research
`feed_lab` red packs (1 copper plate + 1 gear each), `look_technologies`, `start_research`. If
automation is already researched, pick the next one the screen offers; that is not blocked.
## When it fails
| Sign | Next move |
| --- | --- |
| missing ITEM | craft the list, call setup_power again |
| no water charted within N tiles: walk DIRECTION | walk that way (uncharted land is there), `look_shore` again, or ask a teammate |
| water charted, no shore can be walked to | another lake: walk on, `look_shore` again |
| Standing: .. Remaining: .. (a part is placed) | call setup_power again: it continues |
| the boiler at X,Y does not join the pump | pick it up, call setup_power again |
| a machine without power | `fix_power` with its name and position. Small poles at most 7.5 tiles apart in a straight line: 6 over and 4 down, not 7 over and 3 down |
| no layout fits | walk 20 tiles along the shore, call setup_power again |
