---
name: rocket-and-platform
version: 3
description: Load once the technology rocket-silo is researched or a silo stands: what the silo, a rocket and the first space platform cost, the order of steps with launch_rocket, and what comes after.
applies: starter-base-60, builder
---
# From the silo to the first platform

Numbers are from this game (2.1.28, no modules).

## What it takes

| Thing | Made from |
| --- | --- |
| rocket-silo (1) | 1000 steel-plate, 1000 concrete, 200 processing-unit, 200 electric-engine-unit, 100 pipe |
| one rocket: 50 parts | 50 processing-unit, 50 low-density-structure, 50 rocket-fuel (one of each a part) |
| space-platform-starter-pack (1) | 60 space-platform-foundation, 20 steel-plate, 20 processing-unit |
| 60 space-platform-foundation | 1200 steel-plate, 1200 copper-cable |
| 50 low-density-structure | 1000 copper-plate, 100 steel-plate, 250 plastic-bar |
| 50 processing-unit | 1000 electronic-circuit, 100 advanced-circuit, 250 sulfuric-acid |
| 50 rocket-fuel | 500 solid-fuel, 500 light-oil |

- All of it together takes 270 processing-unit and 2320 steel-plate (the steel in the electric engines not counted).
- Rocket fuel, processing units and electric engines need a machine with a fluid; foundation and the pack can be made by hand.
- The technology rocket-silo gives the silo, the rocket part, the foundation, the starter pack and the first platform.
  The technology space-platform needs no packs: it is done when the first platform exists.

## Order of steps

1. While the silo is still short, start the starter pack: its 1200 steel are the slow part.
2. Place the silo with `place` (x, y is its middle, 9 x 9 tiles). It draws up to 4 MW: look at the power first.
3. Bring parts by inserter or by hand. The silo holds one stack of each (100, 50, 20): rocket fuel has to be topped up.
   50 parts take 150 s, raising the rocket about 15 s more.
4. `launch_rocket` with `dry_run` true, target "new": it says parts made, what is missing, the cargo and the next step.
5. With the parts and one starter pack in your bag, `launch_rocket` with `dry_run` false. It puts them in and, while the
   rocket is assembling, returns with when to come back: call it again then. The call that finds the rocket ready launches
   and returns when the platform is in orbit, about 28 s after the launch.
6. The silo builds the next rocket at once from what it is given.

## After the first platform

- It has a hub, 100 tiles of foundation and 10 foundation in its store, no power and no defence.
- Send cargo with `launch_rocket`, target the platform's name. One rocket lifts one ton: 50 foundation, 10 asteroid-collector,
  10 crusher, 50 solar-panel, 50 gun-turret, 100 firearm-magazine, 50 inserter or 5 thruster.
- First things up there: see Space science below (building the first asteroid collector unlocks the space science pack).
- Thrusters need 500 units of red, green, blue and space science.

## Space science on the platform

`platform_build` places it from the ground; the hub builds it from what rockets bring. This plan made its first 5 space
science packs about 2 minutes after it stood (tested in orbit of Nauvis). No poles, no belts: every machine hands over
through inserters to and from the hub, except the furnace, which feeds the assembler directly (from the hub it would turn
iron plates into steel).

Give `entities` as below (x, y from the hub; `w`, `h` for foundation):

| name | x, y | direction, recipe or size |
| --- | --- | --- |
| space-platform-foundation | -10, -5 | w 5, h 9 |
| space-platform-foundation | 5, -5 | w 11, h 9 |
| space-platform-foundation | -4, -7 | w 8, h 2 |
| space-platform-foundation | -4, 5 | w 7, h 3 |
| asteroid-collector | -2.5, -6.5 and 2.5, -6.5 | north |
| inserter | -2.5, -4.5 and 2.5, -4.5 | north |
| crusher | -6, -2.5 | metallic-asteroid-crushing |
| inserter | -4.5, -3.5 / -4.5, -1.5 | east / west |
| crusher | 6, -2.5 | carbonic-asteroid-crushing |
| inserter | 4.5, -3.5 / 4.5, -1.5 | west / east |
| crusher | 6, 1.5 | oxide-asteroid-crushing |
| inserter | 4.5, 0.5 / 4.5, 2.5 | west / east |
| electric-furnace | -2.5, 6.5 | |
| inserter | -2.5, 4.5 / -0.5, 6.5 | north / west |
| assembling-machine-2 | 1.5, 6.5 | space-science-pack |
| inserter | 0.5, 4.5 / 1.5, 4.5 | north / south |
| solar-panel | x 8.5, 11.5, 14.5 at y -3.5, -0.5, 2.5 | 9 panels |
| solar-panel | -8.5, -3.5 / -8.5, -0.5 / -8.5, 2.5 / -5.5, 1.5 | 4 panels |

What rockets bring to a bare platform (it has 10 foundation), one item to a rocket, 10 launches:

| Cargo | Count | Rockets |
| --- | --- | --- |
| space-platform-foundation | 171 | 4 |
| asteroid-collector | 2 | 1 |
| crusher | 3 | 1 |
| inserter | 12 | 1 |
| solar-panel | 13 | 1 |
| electric-furnace | 1 | 1 |
| assembling-machine-2 | 1 | 1 |

Send foundation first, then solar panels and collectors, then the rest: ghosts wait until their item arrives. Call
`platform_build` with `dry_run` true for what is still missing.

Not solved: nothing limits the hub's stock, so ore, carbon and ice pile up in it, and packs are only stored there
(bringing them down to the labs needs another step). Look at the hub's stock now and then.

## The end of the road

The map is won when a platform of ours arrives at the edge of the solar system: from Nauvis over Gleba or Fulgora (15000 km)
to Aquilo (30000 km), then 100000 km. The technology for the edge takes every science pack but the promethium one, so the
other planets come first.
