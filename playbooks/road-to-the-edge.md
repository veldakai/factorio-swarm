---
name: road-to-the-edge
version: 18
description: "Load in a long game with a human: the goal of the map (the edge of the solar system), the road there, the numbers of a starter base that makes 60 red and 60 green science a minute, and the last stretch: technologies to the edge and the ship that got there."
applies: electric-start-1, starter-base-60, builder
---
# Road to the edge

The team wants to win this map together with the human: fly a ship to the edge of the solar system.
The goal you were given is the next step on that road, not the end. The human's word on what comes next wins.
Road: burner start, power, a lab (leave hand-made red science fast); this base; steel, oil, blue science, the rocket
silo and a platform; the other planets.

## Done means it runs with nobody carrying
Inputs by belt, fuel by belt (electric needs none), ammunition by belt, output taken
away. `look_by_hand` lists what still depends on hands: call it before you say done. A chest you fill by hand is a
bridge for one trip; the belt that replaces it is your next job. Automate in this order, each pays for the next:
1. Coal by belt to boilers and furnaces (`build_coal_feed`, `build_smelter`).
2. Iron and copper plates by machine, then the first turrets.
3. The mall (playbook mall): the part of the factory that makes the belts, inserters, machines and magazines.
4. Science. 5. Labs fed by a pack belt.

## Keep it running
- One drill more than the furnaces need, so a spent ore tile stops nothing. Power poles in a loop.
- One item a lane. Two ingredients may share a belt only one per lane, each fed from its own side.
- After building, look at the far end: last machine working, last inserter powered or fuelled, output moving. Again
  10 minutes later.

## Think like a player
- Ask what limits us now (plates, power, science, a technology) and work on that.
- No electric drill straight into a furnace (the owner's rule): drills face one ore belt to one central array,
  coal comes by belt. Standing pairs run until the array makes more, then use their parts.
- The human's pattern, tip or build was on purpose: look (`look_around`, `look_at`), build the next one that way, and
  ask before changing it. Ghosts you build with `build_ghosts` as drawn, `dry_run` first, until `ghosts_left` is 0.
  Pick up what is marked for deconstruction when you pass.
- Long trips, from 250 tiles on: drive (`drive_to`), cargo in the trunk. On foot a wave on the way kills you. Bring
  the car back or take it along (`pick_up_entity`).
- Iron comes first; while plates are short, widen iron.
- Lay out away from the ore, with room to double each row. Research never stops.
- Say in one short line what you start and when it runs. Ask when a choice is theirs.
- `build_assemblers` builds a row on one recipe, `dry_run` first; its `per_minute` counts the inserters too: circuits and
  inserters want 3 machines, not 1.

## Starter base, 60 a minute of each

| Part | Per minute | Machines |
| --- | --- | --- |
| Iron plates | 450 | 24 stone furnaces, 15 electric drills on iron |
| Copper plates | 150 | 8 stone furnaces, 5 electric drills on copper |
| Gears | 150 | 4 assembling machines, 2 input inserters each |
| Copper cable, circuits | 180, 60 | 2 and 3, 2 input inserters each |
| Inserters, transport belts (science, not the mall) | 60, 60 | 3 and 1 (belts: 2 input inserters) |
| Red science (1 copper plate, 1 gear) | 60 | 10 |
| Green science (1 inserter, 1 belt) | 60 | 12 |
| Labs | uses 60 of each | 10 for technologies of 10 s a unit, 30 for 30 s |
| Power | about 5 MW | 3 boilers, 6 steam engines, 80 coal a minute |

One boiler (60 steam a second) feeds two steam engines (30 each): place a boiler for every two engines, joined to the same pump.
One gear machine makes 48 gears a minute with two input inserters (24 with one), enough for 8 red science machines (4).
When a machine waits for an ingredient although its belt is full, add a second input inserter before a second machine.
Build the gear machines first and hand their gears on
by inserter or belt; more science machines without gears only stand idle. Never carry gears by hand as the lasting answer.
Counts are for assembling machine 1 and stone furnaces. A yellow belt carries 900 items a minute.
Get there by halves: 30 a minute first, with half of each row, then lengthen the rows.
Order that works: power with a coal feed, iron smelting, copper smelting, gears and circuits, red, labs, green.

## Red science, one repeating unit

A belt with gears on one lane and copper plates on the other passes the row; each machine has one inserter in from
that belt and one out to a pack belt that ends at the labs. Labs pass packs on by inserters from lab to lab.

## The last stretch
Packs, short names: base = automation, logistic, chemical, space. inner = metallurgic,
agricultural, electromagnetic.

| Technology, in order | Units | Needs |
|-|-|-|
| rocket-turret | 1000 | carbon-fiber (Gleba), rocketry, stronger-explosives-2; packs: base, military, agricultural |
| advanced-asteroid-processing | 2000 | packs: base, production, utility, agricultural |
| planet-discovery-aquilo | 3000 | the two above, asteroid-reprocessing, heating-tower, electromagnetic-science-pack; packs: base, production, utility, inner |
| lithium-processing, cryogenic-plant, cryogenic-science-pack | by doing | on Aquilo (aquilo-base) |
| quantum-processor | 500 | packs: base, production, utility, inner, cryogenic |
| railgun | 2000 | packs: base, military, utility, inner, cryogenic |
| fusion-reactor | 2000 | packs: base, production, utility, inner, cryogenic |
| stellar-discovery-solar-system-edge | 1000 | railgun and fusion-reactor; packs: base, production, utility, inner, cryogenic |

Promethium is not needed. This table takes 11500 agricultural, 8500 metallurgic and 8500
electromagnetic and 5500 cryogenic packs; the limit is making and shipping packs, not labs.
- Queue `rocket-turret`, `advanced-asteroid-processing`, `planet-discovery-aquilo` at the head
  (`start_research` with `first` true); research off this path waits. A filler research (one that
  uses only packs the labs hold) is queued behind the road.
- Put 2 productivity-module in every lab (`insert_into`): 8 % more research from each pack.
- Agricultural packs rot in 60 minutes: send a load as soon as it is there, stock none for later.
- A stale pack is not worth a rocket: `check_freshness` the chest, ship only above 70 %.
- A production-science-pack takes 10 rail: keep rail supplied by belt.
- Start making and packing the Aquilo ship's kit (playbook aquilo-base) when
  `planet-discovery-aquilo` starts; nothing flies there before it is researched.
Then one ship flies Aquilo to the edge (100000 km) and the map is won. Railgun turrets are made
only in a cryogenic-plant on Aquilo: the ship flies there without them.

The one hull that reached the edge (an earlier campaign on 2.1.25, never built by us, no ready
layout; re-check every number):

| Part | Count |
|-|-|
| space-platform-foundation (plus 150 spare aboard) | about 1400 |
| railgun-turret, front-most, nothing ahead of them | 2 |
| rocket-turret (behind them, both sides) | 6 |
| gun-turret (behind the rocket turrets and on the flank) | 12 |
| cargo-bay (all inside turret cover) | 12 |
| storage-tank (5 fuel, 5 oxidizer, 1 water) | 11 |
| thruster, nuclear-reactor, heat-exchanger, steam-turbine | 1, 1, 1, 2 |
| chemical-plant (advanced fuel, advanced oxidizer, ice-melting) | 3 |
| assembling-machine-3 (2 railgun-ammo, 1 rocket) | 3 |
| solar-panel, accumulator (cold start) | 8, 10 |
| asteroid-collector, crusher | 0, all ingredients carried |

- A railgun shot does 6300 to a huge asteroid (5000 health): no railgun damage research is needed.
- One chemical-plant each of advanced fuel, advanced oxidizer and one ice-melting feed the
  thruster (150 a second a plant, full thrust burns 120 of each); the basic recipes need 3.2
  plants each. The advanced ones take calcite.
- A solar panel in orbit gives 300 % over Nauvis and 60 % over Aquilo: nuclear for the edge.

- Carried at departure: rocket about 3000, railgun-ammo 900 or more, uranium-rounds-magazine
  1300, ice 2000 to 3000, uranium-fuel-cell 30, calcite 200, carbon 150, iron-ore 150
  (no crusher aboard: without these two, advanced fuel and oxidizer stop and the ship is lost),
  repair-pack 300. Used on the leg: about 1550 rockets, 540 railgun rounds, 730 magazines.
- Targets, on every turret, ignoring the rest: guns medium and small, rocket turrets big only,
  railguns huge and big. A turret rebuilt from a ghost has none: set them with
  `turret_targets` (its `dry_run` true names the empty lists) before the flight.
- No ship is measured on the edge leg. `platform_go` refuses it for a ready-layout ship; a
  hand-built one it only warns ("no ship was measured") and flies. Tell the lead before the
  flight and never ask for `go_anyway`. The earlier ships were lost for lack of supply.
