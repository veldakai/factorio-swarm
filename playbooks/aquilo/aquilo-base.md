---
name: aquilo-base
version: 4
description: "Load before packing for or working on Aquilo: kit list, heat rule, power core start order, ice, fuel, lithium, coolant, science, silo, black start."
short: before packing for Aquilo or working there
applies: starter-base-60, builder
---
# The first base on Aquilo (2.1.28)
(old) = an earlier campaign on 2.1.25, not yet run by us: check each number where you can.
Flight: ship-flight. Road after it: road-to-the-edge.
Anything that freezes needs heat beside it: build concrete, then the heat core, first.

## Before you go
- `platform_go` refuses a first flight to Aquilo (no ship of ours is measured): tell the lead.
- Ship: `platform_build` layout aquilo-ship (never flown by us), then its wires and turret targets (docs/layouts/aquilo-ship.md). Leave with fuel and oxidizer full, `rocket` 1800 or more, `firearm-magazine` 1500 or more, ice aboard. Stay under 10 minutes unless over 1600 rockets are left.
- `board_platform` keeps armour and guns only: the kit rides in the hub, down by `orbital_drop`.
- Aquilo gives ice, ammoniacal ocean, lithium brine, fluorine, crude oil. No iron, copper, stone,
  coal, processing-unit or low-density-structure. It cannot refuel or rearm a ship.

| Kit (old, merged, untried) | Count |
|-|-|
| concrete, refined-concrete, steel-plate | 530, 160, 100 |
| processing-unit, superconductor, holmium-plate | 150, 180, 50 |
| electronic-circuit, copper-cable | 20, 300 |
| heating-tower, heat-exchanger, steam-turbine, offshore-pump | 2, 2, 4, 1 |
| heat-pipe, pipe, pipe-to-ground | 240, 200, 24 |
| chemical-plant, recycler, roboport | 6, 4, 6 |
| construction-robot, logistic-robot | 100, 20 |
| solar-panel, accumulator | 54, 7 |
| substation (count untried) | 20 |
| storage-chest, requester-chest, passive-provider-chest | 10, 10, 4 |
| fast-inserter, long-handed-inserter | 22, 2 |
| bulk-inserter (ice overflow, untried) | 2 |
| ice, rocket-fuel, solid-fuel | 350, 360, 20 |

Also a few pumpjack, burner-inserter, stone-furnace, assembling-machine-2.

Silo, a second trip: rocket-silo parts 1000 steel-plate, 1000 concrete, 200 processing-unit, 200
electric-engine-unit, 100 pipe, plus 50 heat-pipe.

## Landing
- cargo-landing-pad, crafted on site (200 concrete, 25 steel-plate, 10 processing-unit).
- Snow takes buildings. Ice tiles melt under heated machines: concrete first. Ocean needs
  ice-platform first; landfill and foundation do not work there. Icebergs give ice,
  ice-platform and lithium. Nothing can be drilled.

## The heat rule
Anything that freezes needs a heat-pipe or heat source on a tile directly beside it (4 sides).
An underground pipe needs it at its two ends only.

| Heat draw (kW) | pipe 1, belt 10, underground 50, inserter 30, pumpjack 50, tank 100, chemical or cryogenic plant 100, pipe-to-ground 150, roboport 300, long-handed or bulk inserter 50, steam-turbine 50, assembling-machine 100, recycler 100, rocket-silo 300, pump 30, splitter 40, fast or express underground 100 or 150, gun or laser turret 50, electric furnace or drill 100, lab 100, oil-refinery 200, radar 300, beacon 400 |
|-|-|
| Never freezes | poles, chests, cargo-landing-pad, heating-tower, heat-pipe, heat-exchanger, solar-panel, accumulator, offshore-pump, burner-inserter, boiler, nuclear-reactor, lamp |

## Power core, in this order
Ratio: 1 heating-tower, 4 heat-exchanger, 7 steam-turbine, 41 water a second. The kit starts with half.
1. heating-tower, heat-exchanger, steam-turbine, a chemical-plant on ice-melting, heat-pipes, all on
   concrete.
2. 20 rocket-fuel into the tower: it heats tower, exchanger and 4 heat-pipe to 500 degrees, each
   further pipe takes 2 more. Keep the core compact, and 20 rocket-fuel in a chest for a restart.
3. 4 solar-panel run the melter. **The roboport stays unpowered until the turbine turns.**
4. Tower fed by inserter from a plain chest, not a storage-chest; hold it while the core is above
   600 degrees (`wire` has no temperature condition: watch it).
Robots here use 5 times the energy: short trips.
Then roboport, construction-robot, mark icebergs, storage-chest that feeds the melter.

## Water and ice
- offshore-pump on the ammonia ocean, ammoniacal-solution-separation, ice-melting.
- A full ice chest stops separation, then ammonia, then fuel: recycler on the overflow (ice over
  1200), fed by bulk-inserter.
- A full ammonia tank stops separation the same way: give it an outlet (solid-fuel-from-ammonia).
- The melter never runs dry: a requester-chest 400 ice, 5 solid-fuel, fed by burner-inserter.

## Fuel, early
- solid-fuel-from-ammonia (15 ammonia, 6 crude-oil), pumpjack on crude; robots carry it to towers,
  burner-inserters feed them (electric feed deadlocks when power drops).
- Do not join a long cold heat-pipe to a core with an empty tower.

## Lithium
- First `mine` a lithium-iceberg-big or lithium-iceberg-huge: only that researches
  lithium-processing.
- A stone-furnace smelts the first lithium-plate from iceberg lithium, which opens
  cryogenic-plant. Crafting one (assembling-machine-1 can, your hands cannot) opens
  cryogenic-science-pack.
- Brine outpost: pumpjack on lithium-brine, separation, chemical-plant on lithium (1
  holmium-plate, 50 lithium-brine, 50 ammonia give 5 lithium), own heating-tower. One
  plant makes 15 a minute. Keep 20 lithium for fluoroketone.
- A burner-inserter on a furnace output never refuels itself.

## Fluorine and fluoroketone
- pumpjack on the fluorine vent; build the plants there with their own tower, exchanger and
  turbine. Fluoroketone can be barrelled; fluorine and ammonia cannot.
- fluoroketone, in a cryogenic-plant: 50 fluorine, 50 ammonia, 1 solid-fuel, 1 lithium give 50 hot in 5 s;
  fluoroketone-cooling turns 10 hot into 10 cold in 2.5 s. Cool every hot output.
- **Coolant gate:** the fluoroketone plant takes input only while cold fluoroketone is under
  100, or hot and cold lines fill and all stall. A pack uses 6 cold and returns 3 hot.

## Science
cryogenic-science-pack, cryogenic-plant, 20 s: 3 ice, 1 lithium-plate, 6 cold fluoroketone give
1 pack and 3 hot. One plant without modules: 6 a minute; 8 slots, productivity allowed. The road
needs about 5500 packs, half that many in biolabs.

Later: quantum-processor (electromagnetic-plant: 1 processing-unit, 1 tungsten-carbide, 1
superconductor, 1 carbon-fiber, 2 lithium-plate, 10 cold fluoroketone). railgun-turret
(cryogenic-plant: 100 quantum-processor, 50 superconductor, 30 tungsten-plate, 20 carbon-fiber,
100 cold fluoroketone). A quantum-processor craft returns 5 hot fluoroketone.

## Silo and imports
- Silo on snow beside the base, a heat-pipe column; requester-chests 50 each of processing-unit,
  low-density-structure, rocket-fuel into it by fast-inserter. It sends full rockets only.
- Make rocket fuel here (every planet makes its own): ammonia-rocket-fuel in a chemical-plant (10
  solid-fuel, 500 ammonia, 50 water). Import it only as a stopgap for the first rockets.
- One rocket (1000 packs) takes 50 of each of those three: bring processing-unit and
  low-density-structure from Fulgora or Nauvis.
  Bring holmium-plate (0.2 a pack), superconductor, robots; tungsten from Vulcanus,
  carbon-fiber from Gleba. A rocket lifts 300 processing-unit, 200 low-density-structure, 1000
  holmium-plate, 500 carbon-fiber or 250 tungsten-plate.

## Black start
Dead grid: disconnect the link poles and roboports, let the solar-panels run the melter, then
reconnect. Dumping thousands of items into robots or plants at once can starve the melter.

## Check list, every visit
Tower and exchanger temperature; low power; ice chest (not full, not empty); fuel in every
tower; cold fluoroketone under 100; lithium left; burner-inserters fuelled; anything frozen.
