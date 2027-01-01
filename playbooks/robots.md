---
name: robots
version: 11
description: Load once construction or logistic robotics is researched, and before building anything with roboports or robots. Parts, where roboports go, construction and repair first, then the mall by logistic chests.
applies: starter-base-60, builder
---
# Robots

Researched robots are used at once: the first roboport goes up as soon as its parts can be made.

## Parts

| Item | Made of | Needs |
| --- | --- | --- |
| battery | 1 iron plate, 1 copper plate, 20 sulfuric acid | chemical plant |
| electric engine unit | 1 engine, 2 green circuit, 15 lubricant | assembling machine 2 (lubricant: heavy oil in a chemical plant) |
| flying robot frame | 1 electric engine, 2 battery, 1 steel, 3 green circuit | |
| construction robot | 1 frame, 2 green circuit | |
| logistic robot | 1 frame, 2 red circuit | |
| roboport | 45 steel, 45 gear, 45 red circuit | |
| logistic chest | 1 steel chest, 3 green circuit, 1 red circuit | |
| repair pack | 2 green circuit, 2 gear | |

First set: 1 roboport, 10 construction robots, 2 passive provider chests, 1 storage chest, 20 repair packs.

## Roboports

- One roboport builds in a square of 110 x 110 tiles and carries for logistic chests in 50 x 50.
- Ports join into one network when their logistic squares touch: centres at most 50 apart. For construction only that is still the rule, for a port off the network has no robots of yours and no storage.
- It draws 50 kW at rest and up to 5 MW while robots charge: check the power before the second one.
- Robots wait in line to charge (4 slots a roboport): then add roboports along the way or shorten trips, not robots. Keep trips under 100 tiles.
- Before a roboport first works or anything is marked for removal, set 2 storage chests without a filter in its network.
- Load it: insert_into roboport construction-robot (7 slots), repair-pack (7 slots). look_robots shows what is free.

Settings, requests, filters, recipes and ghosts are done from where you stand: call the tool, do not walk there. Walk only to carry items, or to build where no robots reach.

## First use: construction and repair

1. One roboport in the middle of the base, over the turret lines; further ones along the lines, 50 apart.
2. A storage chest and passive provider chests inside its logistic square, holding what losses need: transport belts, inserters, poles, pipes, turrets, walls. The mall's machines put into provider chests by inserter, with the chest limited (limit_chest).
3. Robots rebuild what was destroyed (a ghost stands there) and build drawn ghosts from the stock. rebuild_losses and build_ghosts leave such places to them for 2 minutes: do other work and call again.
4. Defend with laser-turrets: they need power only. Take gun turrets down with `robot_remove` once the lasers there have power; their rounds go to military science.
5. New things in danger or far away, inside a roboport's square: `robot_build` draws them on the map and robots build them; you never walk there. It says which item to bring into which chest. Near your feet and safe: `build_plan`.
6. `laser_strike`: robots place a block of lasers beside a nest and take it back later (playbook defence). `remove_ghosts` takes ghosts off the map; other things of ours go by `robot_remove`: free storage must hold what comes back.

## Then the mall by logistic chests: the owner's cell

One mall per planet and per separate robot network: no cell here makes the part, build one here (playbook mall).

`mall_cell` builds it, inside one roboport's 50 x 50; one makes too few: `cells` 3 (`target`: their stock together), for small numbers (limit below). A recipe with one fluid (concrete) too: then lay the pipe with `route_pipe` to the `pipe_tile` it names. By hand copy it exactly, from the middle of the machine:

| Part | At | Setting |
| --- | --- | --- |
| assembling machine | 0, 0 | recipe of the item |
| requester chest | -1, +3 | only plates, cable, gears, green circuits, pipes, stone, plastic: a minute of work, at least five crafts; with a dearer part: one craft plus a tenth (laser turret: 22 steel, 13 battery, 22 circuit); "request from buffer chests" on |
| inserter chest to machine | -1, +2 | red wire to the buffer chest; works only while item < target (50, or one stack) |
| buffer chest | +1, +3 | requests its own item, a full chest of it (48 stacks); contents readable on the wire |
| inserter machine to buffer chest | +1, +2 | none |

A cell built by hand, or a fluid cell (mall_cell does not build those): `wire` from the inserter chest to machine to the buffer chest, `item` the product, `count` the target.

Why it is so:
- The inserter's condition is what limits production, not the chest: never limit_chest on such a buffer chest, never lower its request.
- The full request pulls every loose, dismantled or left-over piece back to where it is made: the base stays clean, and what came back is not made again.
- Requesters with the tick "request from buffer chests" take from there, so a cell's product is the ingredient of the next cell. mall_cell and chest_request set it; for chests that stand without it: chest_request with radius 32, once per area.

- Power: one substation in the middle of a group of cells (18 x 18 supplied), no small poles between them.
- Order of items (owner): laser turret, substation, roboport and robots, modules, then belts, inserters and assembling machines.
- An item drawn as ghosts by a human is built as drawn: build_ghosts keeps all settings.
- Raw supplies come in by belt: inserter into a passive provider chest at the edge of the area, limited to 4 slots.
- Storage chest: chest_request sets its filter; one without a filter takes what has no cell yet.
- Requester and buffer chests need the research logistic-system (space science; our team has it). Until a game has it, inserters and belts do that work.
- Your own needs: robots keep building parts in your bag by themselves; `bag_request` asks for more or others. No walk to chests.
- Cells are for small numbers. A 5th machine of one recipe, or over 450 items a minute carried (ingredients plus product; not for built goods, which mostly stand full): build belt-fed rows (`build_assemblers`, 12 machines at most each), cable made beside them, productivity modules inside. Never feed smelting, ore, coal or plates for science by robots.
- Modules: speed into the bottleneck, unless its recipe takes productivity: then productivity, and more machines or a beacon with speed.

## Check

- On Aquilo robots use 5 times the energy: heat every roboport, keep trips under 40 tiles.

- look_robots: few_robots names what the cell of construction-robot lacks: mend that first. Free robots in the network, chests' contents and requests, roboports without power.
- Robots fill only requester and buffer chests and empty only provider, storage and buffer chests. A machine fed by robots takes from a requester chest; its product goes into a provider chest. `rebuild_losses` refuses for lack of parts: `bag_request` them or walk into a roboport's square first, never call it again unchanged.
- A request not met: no free logistic robot, chest outside the logistic square, or nothing in any provider or storage chest.
