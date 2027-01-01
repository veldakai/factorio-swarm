---
name: science-line
version: 13
description: "Load after electric-start: a second engine, electric drills on a belt to furnaces, a red science line of two assembling machines and inserters, turrets with ammunition, then green science."
applies: science-line-1, builder
---
# Science line

Goal: packs made by machines, a research queue that never starves, turrets before the enemy comes.

## Order

1. Power first: a second steam engine on the boiler (8 gears + 5 plates + 10 pipes). Join a new boiler to the pump with pipes before it counts. Look at the engine: working.
2. Boiler feed, right after the second engine (11 to 15 coal a minute): `build_coal_feed`, `dry_run` first. If its parts are short, a chest with coal and a burner-inserter (1 plate + 1 gear) toward the boiler, `place_inserter` carries; "pickup_from" must name the chest, "drop_into" the boiler, 2 coal in if it reads no_fuel. That chest is a bridge for one trip: the coal belt is your next job.
3. Smelting: electric drills (3 circuits, 5 gears, 10 plates) on iron ore onto one belt, coal to the furnaces on a belt too: `build_smelter`. Never a drill straight into a furnace (the owner's rule: it wants coal by hand for ever).
4. Red line in a row: iron plate belt > inserter > [gear machine] > inserter > [pack machine] > pack belt > labs. Copper plates reach the pack machine by belt and inserter. `build_assemblers` does this; `dry_run` first. Each inserter carries toward the next thing: "pickup_from" and "drop_into" in the result must name both.
5. `set_recipe` iron-gear-wheel, then automation-science-pack (1 copper plate + 1 gear). A machine with no recipe or no ingredients is powered and idle: not a pole fault. A chest for plates, filled with `insert_into`, starts the line once; then lead the plate belts in.
6. One small pole covers things within 2.5 tiles of it: the two machines and all three inserters need one. An inserter outside the pole area reads no_power: add a pole, do not move the inserter.
7. Two labs: the second within pole reach, fed by the pack belt (inserters pass packs from lab to lab). `start_research`.
8. Research in this order (red packs only): gun-turret (10), logistic-science-pack (75), steel-processing (50), military (10). Never craft a thing before its technology: gun-turret, then craft turrets.
9. Turrets: 2 near the base, ammunition from a magazine machine (playbook defence). Until its belt arrives, `craft` 10 firearm-magazine per turret and `insert_into` with `count` 10 (magazines may sit in `ammo_slot`; your gun keeps at least 1).
10. Green: after logistic-science-pack, a third machine set to logistic-science-pack, fed inserters and transport belts by machines and belts, never through a chest (playbook mall). With 5 packs made, `start_research` military-2 (needs 20 red + 20 green in each lab).
11. A pack that rots (agricultural-science-pack): before it lands, put the research that takes it first in the queue (`start_research`, `remove`: [names] takes a stalled one out): labs holding it stand idle while a stalled research heads the queue.
12. Its lab feed: lab requester chests ask agricultural-science-pack and the landing pad asks it too. Packs in the cargo landing pad stay there for the robots: never take them into your bag (that feeds one lab and starves 28).
13. Never turn a belt straight into the side of an underground belt: only one lane enters there and the other stands. Put a plain belt that turns in front of it.

## Numbers

| Thing | Value |
| --- | --- |
| Assembling machine 1 | a gear 1 s, a red pack 10 s, a green pack 12 s |
| Gear machine with its inserters | 24 gears a minute with one input inserter, 48 with two |
| Power | engine 900 kW: 6 drills + 3 machines + 2 labs + inserters is about 1 MW |
| Lab | 2 labs finish a 30 s technology unit in 15 s, packs permitting |
| Labs needed | packs of one kind a minute x unit seconds / 60 / (1 + lab speed bonus): 30 a minute at 30 s with no bonus is 15 labs. Idle for a pack: make more of it; all working while packs pile up: add labs |

## Mistakes seen

- When a machine waits for an ingredient although its belt is full, add a second input inserter before a second machine.
- The pack machine with no copper plates stood idle for 20 minutes in a trial: look at both inputs after a minute.
- A drill that drops into a furnace shows waiting_for_space_in_destination when the furnace is full: that is normal, not a fault.
- A second boiler placed but not joined to the pump: it never gets water; the second engine idles.
- An inserter that carries the wrong way (it takes from the machine it should fill): call `rotate` with the way it should carry.
- After building, `look_by_hand` lists what still depends on hands. Done means that list is empty.
- "No iron plate": read ore/min and ore left before anything else. Foundries without molten iron and 0 ore mean the field; ore on the belt and melters waiting mean furnaces eat it first (give foundries priority) or calcite is 0.
- Labs waiting: `look_production` 10m, take every pack with made < used, and fix the one with the smallest stock first. A maker standing on a full or limited chest is not a brake.
- Before queueing, count the packs the next researches take; stop a pack chain no queued or later research takes.
- The same failure twice means change the plan, not the arguments.
