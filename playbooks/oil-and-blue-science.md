---
name: oil-and-blue-science
version: 5
description: "Load before anything with oil: pumpjacks, refinery, cracking, plastic, sulfur, advanced (red) circuits, engines, chemical (blue) science. Numbers for 30 and 60 packs a minute and three layouts to paste with build_plan."
applies: starter-base-60, builder
---
# Oil to blue science

Build it right once: every input by belt or pipe, every output taken away. Numbers are from this game (2.1, no modules).

## Order

1. Pumpjacks on crude, refineries (recipe basic-oil-processing: **petroleum gas only**), power for both. This holds for Nauvis; on Fulgora heavy-oil comes from an offshore-pump.
2. Plastic, its output into a chest until red circuits stand.
3. Red circuits (with green circuits and cable), then steel and engines.
4. Sulfur (needs water too), last the blue pack and its labs.

## Machines

A1 = assembling machine 1, A2 = assembling machine 2. A pair is A1 / A2 for the same job.

| Per minute | 30 blue packs | 60 blue packs | One machine |
| --- | --- | --- | --- |
| blue pack (1 sulfur, 3 red circuit, 2 engine -> 2) | 12 / 8 | 24 / 16 | A1 2.5, A2 3.75 packs |
| red circuit (2 plastic, 4 cable, 2 green) | 45: 9 / 6 | 90: 18 / 12 | A1 5, A2 7.5 |
| engine (1 steel, 1 gear, 2 pipe) | 30: 10 / 7 | 60: 20 / 14 | A1 3, A2 4.5 |
| green circuit (1 iron, 3 cable) | 90: 2 / 1 | 180: 3 / 2 | A1 60, A2 90 |
| cable for both circuits | 450: 4 / 3 | 900: 8 / 5 | A1 120, A2 180 |
| gear; pipe (1 machine each at 30) | 30; 60: 1 + 1 | 60; 120: 2 + 2 | A1 60; A1 60 |
| plastic bar: chemical plants | 90: 2 | 180: 3 | 120 (72 in the layout below: its long-handed output inserter) |
| sulfur: chemical plants | 15: 1 | 30: 1 | 120 |
| steel plate: stone furnaces (electric) | 30: 8 (4) | 60: 16 (8) | 3.75 (7.5) |

| Raw, per minute | 30 blue | 60 blue |
| --- | --- | --- |
| iron plates / copper plates | 360 / 225 | 720 / 450 |
| coal for plastic | 45 | 90 |
| petroleum gas (plastic 900 + sulfur 225) | 1125 | 2250 |
| water for sulfur | 225 | 450 |
| refineries (each 20 crude/s in, 9 gas/s = 540/min out) | 3 | 5 |
| crude per second | 42 | 84 |

A pumpjack gives 10 crude/s on a 100% patch, in proportion below (50%: 5/s), loses 1 point of yield per 5 minutes of pumping and never
gives under 2/s or 20 % of its starting yield. Read the jacks again every 2 hours and size refineries on what they give now.
Count: crude per second needed / (yield% / 10). One offshore pump is plenty of water. 2 refineries feed
plastic for 90 a minute, not also sulfur: build the third for 30 blue.

## Fluids

- Refinery on basic oil, facing north: it has one port each. Crude goes in south (1 tile east of its middle, 3 south of its
  centre), gas comes out north (2 east, 3 north). Chemical plant facing north: fluid
  in on the north side (the two corner tiles), out on the south. Turning it (`direction` east, south, west) turns those sides
  clockwise with it. Lists below are facing north: keep them so.
- Lay one pipe line at a time with `route_pipe`, and join nothing else: two fluids must never touch. Water and gas
  lines keep a free tile between them.
- Cross paths and belts with pipe-to-ground pairs, so people can pass and lines do not touch.
- After joining, `look_at` **both ends**: the fluid named at the machine and at the source is the one you meant.

## Advanced oil (once `advanced-oil-processing` is researched)

- One refinery, 5 s: 100 crude + 50 water -> 25 heavy, 45 light, 55 petroleum gas. With all cracked that is 19.5 gas/s, basic gives 9.
- Each chemical plant cracks, 2 s: 40 heavy + 30 water -> 30 light; 30 light + 30 water -> 20 gas. For 8 refineries: 2 heavy and 7 light
  plants, one offshore pump for their water.
- One full output stops the whole refinery: give heavy, light and gas each a taker (tank, cracker) before `set_recipe`.
- Take lubricant (10 heavy -> 10) off the heavy line before the heavy crackers.
- Control cracking before the first refinery switches over (needs `circuit-network`). Put a tank (25,000) on heavy and one on light, and a
  powered pump between each tank and its crackers. `wire` each pump to its own tank: heavy pump `heavy-oil > 15000`, light pump `light-oil > 15000`.
  Lubricant and solid fuel tap before the pump: they get the first 15,000, only the surplus is cracked, the rest of the tank is headroom.
- Solid fuel from light oil (10 a piece), not from gas or heavy (20).
- Keep one pipeline within 320 x 320 tiles.

## Layouts

Paste with `build_plan`, `anchor_x` and `anchor_y` whole numbers (the north-west tile), `dry_run` true first.
North is up. Belts run east; feed them from the west. Lists need power from a pole line nearby.

### Plastic, 2 plants (about 145 bars a minute), 6 x 7 tiles

Gas into either end of the pipe row (y 0). Coal on the belt at y 5, plastic leaves east at y 6.
```json
[{"name":"pipe","x":0.5,"y":0.5},{"name":"pipe","x":1.5,"y":0.5},{"name":"pipe","x":2.5,"y":0.5},{"name":"pipe","x":3.5,"y":0.5},{"name":"pipe","x":4.5,"y":0.5},
 {"name":"pipe","x":5.5,"y":0.5},{"name":"chemical-plant","x":1.5,"y":2.5,"recipe":"plastic-bar"},{"name":"chemical-plant","x":4.5,"y":2.5,"recipe":"plastic-bar"},
 {"name":"inserter","x":0.5,"y":4.5,"carries":"north"},{"name":"long-handed-inserter","x":2.5,"y":4.5,"carries":"south"},
 {"name":"inserter","x":3.5,"y":4.5,"carries":"north"},{"name":"long-handed-inserter","x":5.5,"y":4.5,"carries":"south"},
 {"name":"small-electric-pole","x":1.5,"y":4.5},{"name":"small-electric-pole","x":4.5,"y":4.5},{"name":"transport-belt","x":0.5,"y":5.5,"direction":"east"},
 {"name":"transport-belt","x":1.5,"y":5.5,"direction":"east"},{"name":"transport-belt","x":2.5,"y":5.5,"direction":"east"},
 {"name":"transport-belt","x":3.5,"y":5.5,"direction":"east"},{"name":"transport-belt","x":2.5,"y":6.5,"direction":"east"},
 {"name":"transport-belt","x":3.5,"y":6.5,"direction":"east"},{"name":"transport-belt","x":4.5,"y":6.5,"direction":"east"},
 {"name":"transport-belt","x":5.5,"y":6.5,"direction":"east"}]
```

### Sulfur, 1 plant

Join **water to the left stub** (x 0.5) and **gas to the right stub** (x 2.5). The chest is the start; later take
it out and lay the belt to the blue pack there.

```json
[{"name":"pipe","x":0.5,"y":0.5},{"name":"pipe","x":2.5,"y":0.5},{"name":"chemical-plant","x":1.5,"y":2.5,"recipe":"sulfur"},
 {"name":"inserter","x":1.5,"y":4.5,"carries":"south"},{"name":"wooden-chest","x":1.5,"y":5.5},{"name":"small-electric-pole","x":2.5,"y":4.5}]
```

### Three-ingredient machine: engine, red circuit, blue pack

One machine, 3 tiles wide. Copy east with `anchor_x` + 3, + 6, ...; the belts join up. Change only `recipe`
(for A2 change the name). Far belt (y 0) is taken by the long-handed inserter, near belt (y 1) by the other;
output leaves on y 7.

| recipe | near belt (y 1), two lanes | far belt (y 0) | out (y 7) |
| --- | --- | --- | --- |
| engine-unit | steel plate + gear | pipe | engine |
| advanced-circuit | plastic + green circuit | cable | red circuit |
| chemical-science-pack | engine + red circuit | sulfur | blue pack, to the labs |

```json
[{"name":"transport-belt","x":0.5,"y":0.5,"direction":"east"},{"name":"transport-belt","x":1.5,"y":0.5,"direction":"east"},
 {"name":"transport-belt","x":2.5,"y":0.5,"direction":"east"},{"name":"transport-belt","x":0.5,"y":1.5,"direction":"east"},
 {"name":"transport-belt","x":1.5,"y":1.5,"direction":"east"},{"name":"transport-belt","x":2.5,"y":1.5,"direction":"east"},
 {"name":"inserter","x":0.5,"y":2.5,"carries":"south"},{"name":"small-electric-pole","x":1.5,"y":2.5},
 {"name":"long-handed-inserter","x":2.5,"y":2.5,"carries":"south"},{"name":"assembling-machine-1","x":1.5,"y":4.5,"recipe":"engine-unit"},
 {"name":"inserter","x":1.5,"y":6.5,"carries":"south"},{"name":"small-electric-pole","x":2.5,"y":6.5},{"name":"transport-belt","x":0.5,"y":7.5,"direction":"east"},
 {"name":"transport-belt","x":1.5,"y":7.5,"direction":"east"},{"name":"transport-belt","x":2.5,"y":7.5,"direction":"east"}]
```

## Rules

- One belt carries one or two items, one on each lane, and nothing else. Two items join from opposite sides
  (`route_belt` with `join` true into the side of the belt fills only the near lane).
- Output into a chest first; lay the belt when the machine that eats it stands.
- Place an inserter by what it takes from and what it puts into; check both after building.

## What runs dry first

| Sign (`gap_report`, `look_at` status) | Cause |
| --- | --- |
| chemical plant: fluid ingredient missing | refineries short, or the pipe is not joined; look at the pipe at both ends |
| refinery: no crude | pumpjacks fallen or unpowered: add jacks |
| refinery: output full | basic: nothing takes the gas, fine until plastic stands. Advanced: `look_at` the tanks and crackers, one full fluid stops all |
| plant or machine: item ingredient missing | follow that belt back: coal, plastic, steel first |
| blue pack machine waits | engines (steel) or red circuits (copper) are short, in that order: add their machines |

Modules researched: speed in the short machines (chemical plant and refinery 3 slots, AM2 2); plates and packs to the
next step by belt or logistic chest, never by hand (playbooks automation, robots).
