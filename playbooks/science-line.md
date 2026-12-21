---
name: science-line
version: 2
description: Load after electric-start: a second engine, electric drills feeding furnaces, a red science line of two assembling machines and inserters, turrets with ammunition, then green science.
applies: science-line-1, builder
---
# Science line

Goal: packs made by machines, a research queue that never starves, turrets before the enemy comes.

## Order

1. Power first: a second steam engine on the boiler (8 gears + 5 plates + 10 pipes). Join a new boiler to the pump with pipes before it counts. Look at the engine: working.
2. Smelting: electric drills (3 circuits, 5 gears, 10 plates) on iron ore, each facing a stone furnace on its drop tile ("drops_at" in the place result), a pole within 2.5 tiles of each drill. Furnaces need coal by hand: use `refuel_round`.
3. Red line, in a row: [plate chest] > inserter > [gear machine] > inserter > [pack machine] > inserter > [chest]. Each inserter sits in the one-tile gap between two things and carries toward the next (`place_inserter` x, y, carries): read "pickup_from" and "drop_into" in its result, both must name the machines.
4. `set_recipe` iron-gear-wheel on the first machine, automation-science-pack on the second (1 copper plate + 1 gear). The pack machine needs copper plates put in with `insert_into`; the gear machine needs iron plates. A machine with no recipe set or no ingredients is powered and idle: not a pole fault.
5. One small pole covers things within 2.5 tiles of it: the two machines and all three inserters need one. An inserter outside the pole area reads no_power: add a pole, do not move the inserter.
6. Two labs: the second within pole reach. `take_from` the packs chest, `feed_lab` both, `start_research`.
7. Research in this order (red packs only): gun-turret (10), logistic-science-pack (75), steel-processing (50), military (10). Never craft a thing before its technology: gun-turret, then craft turrets.
8. Turrets: 2 near the base, 10 firearm-magazine each (4 iron plates per magazine, `insert_into`). No magazines reads no_ammo.
9. Green: after logistic-science-pack, a third machine set to logistic-science-pack, fed inserters and transport belts (craft them; both need the plates). Put 5 packs in a chest, then `start_research` military-2 (needs 20 red + 20 green in each lab).

## Numbers

| Thing | Value |
| --- | --- |
| Assembling machine 1 | a gear 1 s, a red pack 10 s, a green pack 12 s |
| Power | engine 900 kW: 6 drills + 3 machines + 2 labs + inserters is about 1 MW |
| Lab | 2 labs finish a 30 s technology unit in 15 s, packs permitting |

## Mistakes seen

- The pack machine with no copper plates: in the trial it stood idle for 20 minutes. Put 50 copper plates in at once, look again in a minute.
- A drill that drops into a furnace shows waiting_for_space_in_destination when the furnace is full: that is normal, not a fault.
- A second boiler placed but not joined to the pump: it never gets water; the second engine idles.
- An inserter that carries the wrong way (it takes from the machine it should fill): rotate by placing again.
- Turrets with no magazines look like defence and are not.
- The same failure twice means change the plan, not the arguments.
