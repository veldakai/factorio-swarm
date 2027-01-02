---
name: robots
version: 13
description: Load once construction or logistic robotics is researched, and before building anything with roboports or robots. Parts, where roboports go, construction and repair first, then the mall by logistic chests.
short: before building with roboports or robots
applies: starter-base-60, builder
---
# Robots

First set: 1 roboport, 10 construction robots, 2 passive provider chests, 1 storage chest, 20 repair packs. One roboport goes in the middle of the base, over the turret lines; further ones along the lines, 50 apart.

## First use: construction and repair

1. Before a roboport first works or anything is marked for removal, set 2 storage chests without a filter in its network. Load it: insert_into roboport construction-robot (7 slots), repair-pack (7 slots). look_robots shows what is free.
2. A storage chest and passive provider chests inside its logistic square, holding what losses need: transport belts, inserters, poles, pipes, turrets, walls. The mall's machines put into provider chests by inserter, with the chest limited (limit_chest).
3. Robots rebuild ghosts from stock: `rebuild_losses` and `build_ghosts` may leave places to them; do other work.
4. Defend with laser-turrets: they need power only (playbook defence).

Settings, requests, filters, recipes and ghosts are done from where you stand: call the tool, do not walk there. Walk only to carry items, or to build where no robots reach.

## Roboports

- One roboport builds in a square of 110 x 110 tiles and carries for logistic chests in 50 x 50.
- Ports join into one network when their logistic squares touch: centres at most 50 apart. For construction only that is still the rule, for a port off the network has no robots of yours and no storage.
- It draws 50 kW at rest and about 2 MW while robots charge, up to 5 MW while its buffer fills: check the power before the next one.
- Robots wait in line to charge (4 slots a roboport): then add roboports along the way or shorten trips, not robots. Keep trips under 100 tiles.
- Research `worker-robots-storage` 1 before further robot speed levels: a robot then carries 2, not 1.

## Robots build and remove

- Far or dangerous: `robot_build`, `dry_run` first; each call one screen of ground, every entry within 55 tiles of a working roboport, not on water. It says which item to bring into which chest. Near your feet and safe: `build_plan`.
- `laser_strike`: robots place a block of lasers beside a nest and take it back later (playbook defence).
- `remove_ghosts` takes ghosts off the map; other things of ours go by `robot_remove`: free storage must hold what comes back.

## The mall cell (the owner's)

One mall per planet and per separate robot network: no cell here makes the part, build one here (playbook mall).
Machine; requester and buffer chest on one side, one inserter each.

`mall_cell` builds it, inside one roboport's 50 x 50; one makes too few: `cells` 3 (`target`: their stock together), for small numbers (limit below). A recipe with one fluid (concrete) too: then lay the pipe with `route_pipe` to the `pipe_tile` it names.

- `chest_request` works only on a chest that stands: build it (or wait for the ghost) and take its place from `look_around`.
- A cell built by hand: `wire` from the inserter chest-to-machine to the buffer chest, `item` the product, `count` the target.
- Never `limit_chest` a cell's buffer chest or lower its request: the inserter's condition limits production. Requesters lacking 'request from buffer chests': `chest_request` radius 32.
- Power: one substation in the middle of a group of cells (18 x 18 supplied), no small poles between them.
- Order of items (owner): laser turret, substation, roboport and robots, modules, then belts, inserters and assembling machines.
- An item drawn as ghosts by a human is built as drawn: build_ghosts keeps all settings.
- Raw supplies come in by belt: inserter into a passive provider chest at the edge of the area, limited to 4 slots.
- Storage chest: chest_request sets its filter; one without a filter takes what has no cell yet.
- Requester and buffer chests need `logistic-system`; until then inserters and belts.
- Your own needs: robots keep building parts in your bag by themselves; `bag_request` asks for more or others. No walk to chests.
- Cells are for small numbers. A 5th machine of one recipe, or over 450 items a minute carried (ingredients plus product; not for built goods, which mostly stand full): build belt-fed rows (`build_assemblers`, 12 machines at most each), cable made beside them, productivity modules inside. Never feed smelting, ore, coal or plates for science by robots.

## When it does not work

- On Aquilo robots use 5 times the energy: heat every roboport, keep trips under 40 tiles.
- look_robots: few_robots names what the cell of construction-robot lacks: mend that first. Free robots in the network, roboports without power; `full` true: chests' contents and requests.
- Robots fill only requester and buffer chests and empty only provider, storage and buffer chests. A machine fed by robots takes from a requester chest; its product goes into a provider chest. `rebuild_losses` refuses for lack of parts: `bag_request` them or walk into a roboport's square first, never call it again unchanged.
- A request not met: no free logistic robot, chest outside the logistic square, or nothing in any provider or storage chest.
