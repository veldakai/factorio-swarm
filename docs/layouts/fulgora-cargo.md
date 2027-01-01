# Fulgora: place, dangers, cargo and measurements

The first base on Fulgora of the running game (seed 3315576535 there), read on a lab copy of the save
of 26 Dec 2026, 18:43 (game 2.1.28). **Status:** tested in a lab; nobody has landed
in the running game yet. The steps are in `playbooks/fulgora/fulgora-base.md`, the layouts are `fulgora-start.json`,
`fulgora-scrap.json` and `fulgora-science.json`.

## Place

| What | Where | Facts |
|---|---|---|
| Landing isle | x -20 to 36, y -64 to 34 | You and all cargo without a landing pad land within about 15 tiles of 0, 0. Free, flat, 11 rocks. The ruin at -0.5, -0.5 draws the lightning: **never mine it**, it guards the landing |
| Scrap isle, the base | x -98 to -51, y 36 to 90 | 13.5 million scrap round -76, 61; about 47 x 54 tiles, 58 ruins on it |
| Way | from 0, 0 to -57, 86 | 100 tiles over shallow and deep oil, on foot. Cliffs close the scrap isle all round; the way in is the south shore, x -75 to -60 |
| The vault, the large ruin | -76, 61 | Mining it (10 s) opens recycler and scrap recycling. It lies on the scrap |

Oil can be walked on (slow), never built on, and landfill does not hold there: no pole, pipe or belt joins the two
isles. Robots fly across. No nests, no water: water comes from ice, heavy-oil from an offshore-pump at the shore.
A rocket-silo fits on both isles (it weighs 10 t, so it is made there).

## Dangers

| Danger | Measured |
|---|---|
| Lightning | Every night, 82 s of each 180 s day. A strike does 100 damage; a character left without a rod near it was dead after five nights. It breaks chests, belts, poles and machines too |
| What protects | A lightning-rod: nothing was struck within 21 tiles of one. The five rods below guard the whole scrap isle and the pump |
| The walk | Cross the oil with full health and without a stop: 19 s with `walk_to`. Then stay within 20 tiles of a rod |
| Power at night only | Rods give power only while it storms. Without accumulators all stands still for 98 s of each day: 20 accumulators for each MW |

Five rods: **-88.5, 49.5; -62.5, 49.5; -88.5, 75.5; -62.5, 75.5; -74.5, 88.5**. Without the fifth the pump at
the south shore was destroyed.

## Trip 1: one rocket, 947 kg

| Item | Count | kg | For |
|---|---|---|---|
| accumulator | 20 | 400 | with the rods: 2 drills and 2 recyclers: dark about half the time without modules, never after the first night with 12 efficiency modules |
| big-mining-drill | 2 | 100 | made on Vulcanus only |
| substation | 3 | 60 | |
| steel-plate | 56 | 140 | seven rods, 8 each |
| copper-cable | 84 | 21 | 12 each |
| stone-brick | 28 | 56 | 4 each |
| processing-unit | 12 | 40 | 2 recyclers, 6 each |
| electronic-circuit | 60 | 30 | the first 12 efficiency modules, 5 each |
| iron-plate | 60 | 60 | belts, inserters |
| iron-gear-wheel | 20 | 20 | |
| steel-chest | 1 | 20 | |

Rods and recyclers can be crafted on Fulgora only: send the parts. Accumulators can be sent ready.

The rest lies there: the ruins of the scrap isle give about 330 steel-plate, 330 gears and 780 scrap. 780 scrap
recycled by hand (`craft` scrap-recycling, 156 s) gave 161 gears, 42 concrete, 32 steel, 16 processing units, 35 batteries,
15 holmium ore: enough for two recyclers (each 20 steel, 40 gears, 6 processing units, 20 concrete).

## Trips 2 and 3

| Trip | Load | kg | For |
|---|---|---|---|
| 2 | 6 big-mining-drill, 1 foundry, 10 construction-robot, 14 logistic-robot | 980 | robots build the rest; drills and foundry come from Vulcanus |
| 3 | 200 electric-engine-unit, 200 steel-plate | 1000 | the silo; its other parts come out of the scrap |

All else is made there: roboports, chests, belts, inserters, chemical plants, accumulators, substations, modules.
The parts of all three layouts take, reckoned, 960 steel, 1,220 gears, 280 processing units, 210 red circuits, 600
batteries, 600 holmium plates and about half an hour of hand crafting; the silo 1,000 steel, 1,000 concrete and 200
processing units more. Two recyclers alone would need about an hour for the processing units (table below), so make more
recyclers first: each takes 20 steel, 40 gears, 6 processing units, 20 concrete.

## Iron plates and green circuits before the scrap line runs (reckoned from the recipes)

Scrap gives neither. A recycler gives half an iron plate for a gear, and five green circuits and half a red one for a
processing unit.

| For | Iron plates | Green circuits |
|---|---|---|
| 27 fast inserters, with the inserter in each | 81 | 81 |
| 62 fast belts | 31 | |
| 2 passive, 13 active provider, 15 requester, 7 storage chests | | 111 |
| 81 accumulators | 162 | |
| **Needed** | **274** | **192** |
| Sent and left over | 60 | 0 (the 60 go into the first 12 modules) |
| Made in the spare recycler | 250 on average, from 500 gears | 200, from 40 processing units |
| **Spare** | **36** | **8** |

Once robots run, the group `plates and circuits` of `fulgora-scrap` supplies iron plates, circuits, copper and plastic
(**not tested**). The sort chests give no iron plates or green circuits: scrap does not drop them and `fulgora-scrap` has no return
belt. About 300 plates and 170 green circuits for the science block come from the spare
recycler, fed by hand. It stands at -78, 57, a place of `fulgora-scrap`, so nothing has to be moved but its chest at
-75.5, 56.5, where the mine belt comes. **Not tested in the game.**

## Surplus: the destroyers of `fulgora-scrap`

The sort belt ends in no return belt. Each of the 12 things has a station, copper plates from the supply a destroyer too; all but holmium-ore go into an active provider,
so robots carry them to the 6 storage chests. Above its cap a kind is destroyed by two
recyclers pouring into each other, fed by one inserter from a requester chest.

| Step, per destroyer | Call |
|---|---|
| 1. wire first | `wire` the inserter to the roboport (or to a wired neighbour), KIND > cap |
| 2. then ask | `chest_request` 100 of KIND into its requester chest |

An inserter that is not wired takes everything: never request first. Caps: in the group notes of the file.

| Lab, a copy of the live save, game 2.1.28 (`rig/lab/fulgora-surplus.ts`) | Result |
|---|---|
| Wire to a roboport with `wire` | accepted; the inserter's signal equalled the network's count in every sample; reach 9 |
| Cap above the stock | the inserter is disabled and takes nothing |
| Cap 150 under the stock | it runs, and stops when the count passes under the cap (67127 < 67128) |
| iron-gear-wheel pair, 10.3 game min | 5319 crafts, no 20 s sample without one |
| concrete pair, 10.3 game min | 5285 crafts, no 20 s sample without one; one recycler now and then waits, then goes on |

Two more rods and four substations serve the north row. **Not tested:** the other ten kinds in a pair, the supply recyclers, a wire from inserter to inserter, the ground of the north row
(y 28..36), and the whole layout built with `build_layout`.

## The base, measured

| Run (lab, game 2.1.28) | Result |
|---|---|
| Built by the tools with a real client, 107 accumulators, 78 efficiency modules, 12 minutes over four nights | 9.6 packs a minute, 900 scrap a minute, never dark, lowest charge 202 of 535 MJ, nothing lost |
| Built by script, 119 accumulators, 78 efficiency modules, 10 minutes from empty accumulators | 12.7 packs a minute; never dark after the first night |
| The same without modules, 198 accumulators | 11.4 packs a minute, load about 10 MW, dark for a part of each day |
| Start layout, 2 drills and 2 recyclers from empty accumulators, 12 minutes, by script | 375 gears, 73 steel, 110 concrete, 48 red circuits, 35 processing units; dark about half the time |
| The same with 12 efficiency modules, 10.6 minutes | 551 gears, 104 steel, 150 concrete, 71 red circuits, 50 processing units; dark only before the first storm |
| All sort chests full | goes on: the surplus is recycled to nothing |
| Rocket from local parts | ready 23 minutes after the silo stood, science going on |

Holmium ore (1 % of the scrap) sets the pace, and it comes by chance. In the run with the tools the walk, the rods,
first power, the vault, the first recycler and the settings were done by tool calls. The second recycler, seven
substations, what trips 2 and 3 bring, the parts of the two robot layouts and the 78 modules were given by script.
Afterwards six accumulators and some pipes were moved to make room for the mall cells and the way through; the
base ran on with 101. **Not measured:** the time an agent needs to craft those
parts from two recyclers, the landing and the orbital drop over Fulgora,
and the ride home.

## Technologies

| Technology | The act that opens it |
|---|---|
| recycling | mine the vault |
| holmium-processing | the first holmium ore out of scrap |
| electromagnetic-plant | 50 holmium plates cast |
| electromagnetic-science-pack | the first supercapacitor |

## What `build_layout` does not do

It sets the `filter`, `requests` and `slots` of the rows, but puts nothing into chests or machines: robots, iron
sticks and efficiency modules go in as the playbook says. A group with a roboport is always built before all others, so the start is
its own file without one. The tiles x -89 to -86, y 51 to 64 stay free for two mall cells (electromagnetic plants,
efficiency modules), and x -63.5 at the pipe rows is the only way on foot between north and south.
