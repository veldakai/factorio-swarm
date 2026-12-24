---
name: robots
version: 3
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
- Load it: insert_into roboport construction-robot (7 slots), repair-pack (7 slots). look_robots shows what is free.

## First use: construction and repair

1. One roboport in the middle of the base, over the turret lines; further ones along the lines, 50 apart.
2. A storage chest and passive provider chests inside its logistic square, holding what losses need: transport belts, inserters, poles, pipes, turrets, walls. The mall's machines put into provider chests by inserter, with the chest limited (limit_chest).
3. Robots rebuild what was destroyed (a ghost stands there) and build drawn ghosts from the stock. rebuild_losses and build_ghosts leave such places to them for 2 minutes: do other work and call again.
4. Turrets still need magazines by belt: robots do not load them.
5. Deconstruction and ghost planning are a human's tools; you still build what has no ghost.

## Then the mall by logistic chests

- Every mall machine puts its product into a passive provider chest, limited to a stack or two.
- A machine that needs parts gets a requester chest with an inserter from it into the machine: chest_request with the item and about two crafts' worth times 5.
- Storage chest: chest_request sets its filter, so returned things pile up in one place.
- Buffer chests only where a request must be met far from the source.
- Requester and buffer chests need the research logistic-system (automation, logistic, chemical and space science). Until a game has it, inserters and belts do that work.
- Your own needs: take_from a provider chest; personal requests are not set by any tool yet.
- Logistic robots cost power and are slow over distance: bulk goes by belt. Never feed smelting, ore, coal or plates for science by robots.

## Check

- look_robots: free robots in the network, chests' contents and requests, roboports without power.
- A request not met: no free logistic robot, chest outside the logistic square, or nothing in any provider or storage chest.
