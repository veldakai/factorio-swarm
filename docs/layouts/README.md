# Layouts
A layout is a JSON file: `surface` and `groups`, each with a `name`, sometimes a `note`, and `entities` in build
order (at most 60 a group). `build_layout` builds the rows and sets what they carry. One row is one entity:

| Field | On | Meaning |
|---|---|---|
| `name`, `x`, `y` | every row | entity and its centre |
| `direction` | what turns | the entity direction; an inserter: the side it picks from |
| `recipe` | machines | |
| `type` | underground belts | `input` or `output` |
| `filter` | inserters | one item name: the inserter takes only this |
| `slots` | chests | open slots, the red X after them |
| `modules` | machines | module names with counts: `{"productivity-module": 2}` |
| `requests` | requester and buffer chests | item names with counts: `{"ice": 50}` |

`rig/src/layout-check.ts` checks every layout file and ship offline (names, overlap, ship foundation, recipes, underground
pairs, power from the file's own poles, lightning rods on Fulgora, hub slots, `parts`); `rig/test/unit/layout-check.test.ts`
holds the known faults, a list that only shrinks. A dry run of `build_layout` names the first findings in `notes`.

A file may give settings once for all its rows instead: `modules` by machine name, `chest_requests` (`x`, `y`,
`request`) and `chest_limits` (`x`, `y`, `slots`) by place. A field in the row wins. As a text, `chest_requests`
is only a remark. `area`, `conventions` and `parts` are for the reader.

The plan wins over what somebody set later: another filter, limit or count is set back at the next call. Requests for other
items stay, and so do module slots that are full with other modules. No group is begun while a filter of an earlier
group is not known to be right.

## Science, 30 packs a minute
Checker-clean; **none has been built in a game**. Each is at the origin: site it with `build_layout`'s `offset_x`, `offset_y`.
All machines with productivity modules where the recipe allows. Rates and belt edges: each group's `note` and `needs_a_minute`.

| File | Tiles | Machines | Needs from outside | Not in the block |
|---|---|---|---|---|
| `production-science-nauvis.json` | 31x28 | 10 assembling-machine-3 | belts from the west: iron-plate 56, stone 129, steel-plate 129 a minute; requester chests: steel-plate 86, advanced-circuit 86, stone-brick 86, electronic-circuit 43 | those last four |
| `utility-science-nauvis.json` | 32x22 | 18 assembling-machine-3 | belts from the west: copper-plate 446, plastic-bar 112, steel-plate 45; lubricant pipe 96; requester chests: iron-plate 21, electronic-circuit 35, steel-plate 13, battery 15, processing-unit 17 | battery, processing-unit |
| `metallurgic-science-vulcanus.json` | 42x18 | 5 foundries, 1 assembling-machine-3, 1 chemical plant | tungsten-ore 180 (belt from the west and from the east), coal 83, acid 1300 and lava 4600 (pipes, west); calcite 9 (requester chests) | mines; the stone (about 230 a minute) leaves by a belt at the south edge: lead it into lava |

Counts come from these recipes in `runtime/factorio.app/Contents/data`. Assembling-machine-3 has speed 1.25 and 4 module
slots, a foundry speed 4, 4 slots and 50 % productivity (`space-age/prototypes/entity/entities.lua:1235`); a
productivity-module gives +4 % and -5 % speed (`base/prototypes/item.lua:2687`).

| Block | Machines (recipe, `recipe.lua` line in `base/prototypes/` or, marked SA, `space-age/prototypes/`) |
|---|---|
| production | 4 pack (2001), 2 rail (1369, no productivity; 2 for the inserters), 1 iron-stick (732), 1 electric-furnace (2271), 2 productivity-module (`recipe.lua:64`) |
| utility | 4 pack (2020), 6 low-density-structure (2437), 3 flying-robot-frame (2337), 2 electric-engine-unit (2322), 1 engine-unit (1125), 1 gear (765), 1 pipe (865) |
| metallurgic | 1 pack (SA 777), 2 tungsten-plate (SA 1681), 1 molten-copper and 1 molten-iron from lava (SA 1418, 1396), 1 tungsten-carbide (SA 1354), 1 carbon (SA 1329) |

Unverified in the game: the builds themselves, inserter throughput (counted as 2.4 a second fast and 1.2 long-handed, no stack
bonus; the rail machines' output is the tightest at 2.15), which foundry output the molten metal leaves by (the pipes touch both
ports), stone from lava with productivity, and that assembling-machine-3 can be had.

`liquefaction-nauvis.json`: coal liquefaction on Nauvis at x -212..-178, y 68..94, every entity
in build order (groups of at most 18), with its water, coal and priming lines. Built and run
on a lab copy of the live save (game 2.1.28). Agents build it with the tool `build_layout`
(docs/routines.md): built by it in a lab copy, not yet in a play session.
Measured over 5.6 game minutes: plastic bar 56 a minute, sulfur 53 a minute, coal about 276
a minute (refineries 239, plastic 28, boiler about 9). Power about 1.9 MW, computed from
machine ratings, not measured. No refinery or chemical plant reported a full output, and the
loop restarted after a coal cut. First heavy oil comes through a temporary pipe from the old
refineries: keep it until both new ones work (the group's note).

`refinery-nauvis.json`: a second oil refinery block on Nauvis at x -240..-183, y 168..198,
with its crude, water and coal-feeder lines. 3 refineries, 1 heavy and 3 light cracking
plants, 6 plastic plants, 1 sulfur plant, no modules. Built on a lab copy of the live save
(game 2.1.28) by script, not by a player or `build_layout`.

| Measured over 5.8 game minutes | a minute |
|---|---|
| crude oil used | 3600 (refineries at full speed) |
| plastic bar | 284 |
| sulfur | 45 |
| coal used | 142 |
| petroleum made | about 3500, all used by the plants |

- Crude on the copy came from an infinity pipe. The new wells make about 860 a second x
  0.1 = 86, the old ones 25: about 111 for 140 of demand (old 80, this block 60).
- The plants can take 150 petroleum a second and 58 are made, so they often wait for it.
  Nothing reported a full output. More users join at the pipe end -199.5,178.5.
- Coal: requester chests (set each to 50 coal by hand), fed by one inserter from the coal
  belt at -115.5,93.5. Held over the run; live coal output was below use before this.
- Power about 4 MW, computed from machine ratings, not measured.
- Water comes from the pipe at -150.5,138.5 (segment stays under 320 tiles). Crude joins the
  wells' pipeline at -280.5,163.5: no pump for this branch, the new field's line needs one.
- Product chests are not emptied by the block: full chests stop the plants.
- Not tested: walking between the pipe rows while building.

`red-circuits-belt-nauvis.json`: 200 advanced circuits a minute on belts, at x -182..-130,
y 187..214, with its copper line (from y 157) and plastic line (from x -234). 28 circuit machines round
7 cable machines, all assembling machine 2 with 2 productivity modules, no beacons.

One unit (6 tiles wide, 7 of them side by side; the tile rows are y 197 to 213):

```
197  < < < < < <   advanced circuits, to the chests at the south-east
198  < < < < < <   shared belt: electronic circuits on one lane, plastic bars on the other
199  l f . l f .   l long-handed inserter to the outer belt, f fast inserter from the shared belt
200  A A A B B B
201  A A A B B B   A B C D advanced circuit machines
202  A A A B B B
203  . f . f . .   cable goes over by inserter
204  u K K K f u   u underground belt with copper plate: comes up beside each cable machine
205  . K K K s s   K copper cable machine
206  . K K K s s   s substation, in every third unit
207  . f . f . .
208  C C C D D D
209  C C C D D D
210  C C C D D D
211  l f . l f .
212  > > > > > >   the shared belt, come round the west end
213  > > > > > >   advanced circuits, come round the west end
```

How the inputs arrive, and what the block takes at 200 a minute with all modules:

| Input | a minute | From | Enough today? |
|---|---|---|---|
| copper plate | 343 | by belt from the two foundries at -173.5 and -167.5, y 163.5, which stood on full output; 3 requester chests top up | only while calcite comes: 1 calcite gives about 112 plates, so about 3 a minute for the block. The copy held 55 calcite and used 9 a minute |
| plastic bar | 370 | by belt from the full chests of the refinery block; 2 requester chests top up | yes: 5 of its 6 plants stood on full output |
| electronic circuit | 370 (made from 370 iron plate and 555 copper plate) | 4 requester chests, filled by robots | no: about 240 a minute short |

No electronic circuits are to spare anywhere: about 430 a minute are made and 520 to 630 used, and the
circuit machines mostly wait for iron plate (network stock 0). The place for a belt is kept free: x -168..-162,
y 190..196; it goes north into the shared belt at -163.5,189.5 and fills the right lane.

Measured on a lab copy of the live save (game 2.1.28), 5 game minutes each, after 5 or more minutes
of running in. Built by script; modules put in by script; the lab emptied the output chests. The first run
was made without the 3 copper requester chests, which were added after it.

| Run | Advanced circuits a minute | What waits |
|---|---|---|
| no modules, old cells on, electronic circuits from stock | 210 | nothing. The stock of electronic circuits fell by 515 a minute |
| modules, old cells off, 237 electronic circuits a minute added by the lab | 204, all 28 machines working | nothing; cable machines 60 percent busy |
| modules, old cells off, electronic circuits as made, calcite added by the lab | 110 | 14 of 28 machines, for electronic circuits. Other users got about 300 a minute, as before, but the stock is 0 |
| the same, calcite used up | 104 | 14 of 28 machines, for copper plate; the network's copper plate is 0 too |

- Turn the old single cells off when the block starts: with both on the stock of electronic circuits is gone
  in minutes. At the same output the block takes 7 percent fewer of each input than cells without productivity modules.
- For the full 200: about 240 more electronic circuits a minute, which take 240 iron plate and 360 copper plate.
  Until then build 3 or 4 units (29 a minute each): about 110 a minute is what the base can feed beside its other users.
- Full output chests stop the block (limit 2 slots each, 1200 together), so it makes no more than is used.
- Power about 9 MW with modules, computed from machine ratings and the share of machines working, inserters
  left out. The grid carried it (124 to 134 MW in all, full satisfaction).

Why not few machines with beacons (calculated, 200 a minute):

| | 28 + 7 assembling machine 2, 2 productivity modules each | 7 + 3 assembling machine 3, 4 productivity modules each, 4 beacons at each |
|---|---|---|
| Productivity | 8 percent | 16 percent |
| Inputs a minute: circuits, plastic, copper | 370, 370, 343 | 345, 345, 297 |
| Speed modules | 0 | 40 in the machines' recipe and at least 16 in beacons; 50 in store, hardly any made |
| Productivity modules (5 a minute made, 0 in store) | 70: 14 minutes | 40: 8 minutes |
| Without modules in the machines | 210 a minute | 87 a minute, and no machine 3 can be made without speed modules |
| Power | about 9 MW | about 21 MW |

Better later: assembling machine 3 with 4 productivity modules on the same places gives about 325 a minute
or, for 200, needs 5 units; no change to belts or inserters.

| Part | Needed | In the network on the copy of 18:22 |
|---|---|---|
| assembling machine 2 | 35 | 34 |
| fast inserter | 85 | 5 |
| long-handed inserter | 28 | 3 |
| fast belt, fast underground belt | 390, 20 | 5263, 40 |
| substation | 8 | 87 |
| requester chest, passive provider chest | 9, 3 | 35, 68 |
| productivity module | 70 | 0 |

Built once with `build_layout` on the copy (the missing assemblers, inserters and the 20 undergrounds given by the lab): all 574
entities stood with the right direction and recipe after 3 calls, about 7 minutes; 20 undergrounds by
hand, the rest by robots. Not yet built in a play session.

- With all 99 roboports of the base in its list robots build it but for the 20 undergrounds (the tool read only 60 of them until 26 Dec 2026).
- Its 9 requests, 3 chest limits and 70 modules stand in `chest_requests`, `chest_limits` and `modules`:
  `build_layout` sets them (modules out of your bag). That was not yet run on this block.
- The numbers above come from the script-built block. The one built by the tool was not run.

`fulgora-start.json`, `fulgora-scrap.json`, `fulgora-science.json`: the first base on Fulgora at
x -98..-51, y 36..90, in this order: rods, first power and two drills by hand; sorting of the scrap by
robots; holmium, electromagnetic science (about 10 a minute) and the silo. Built with `build_layout` in a
lab copy, not yet in a play session. Steps: `playbooks/fulgora/fulgora-base.md`. Place, cargo, measurements:
`fulgora-cargo.md`.

`foundry-iron-nauvis.json`: 2 melting foundries, 2 for steel and 4 for iron plates at x -170..-146,
y 76..101 on Nauvis, on the ore line of the old furnaces at y 97..107. The ore belt runs past the
block and back into its old belt: the foundries take what they need, the furnaces get the rest.
Plates go by a dead belt line into the furnace plate belt at y 102.5, steel into two
passive-provider-chests. Built in the lab by `build_layout` (6 calls, 5 minutes) on a copy of the
live save (game 2.1.28); the script then turned the two north foundries from iron to steel and set
their chests. Not built in a play session.

Measured on that copy, no modules, agents not playing:

| A minute | before (5 min) | with the block (10 min) |
|---|---|---|
| steel made | 324, of it 104 by the old foundry | 424: block 240, old foundry 72, electric furnaces 112 |
| steel from the 48 stone furnaces | 105 | 0, they stand full |
| iron plates made | 1763 | 1834: block 862, furnaces 972 |
| iron ore used | 1903 | 1772, the block 713 |
| electronic circuits made | 312 | 620 |
| calcite, the block | 0 | 14 |
| power of the whole base | 119 MW | 150 MW, part of it day and night |

In this save the 24 furnaces at y 116 were out of fuel (75 plates a minute before, 0 after; about 500
in a save an hour older): the belt at y 118.5 carried only ore. The base used 208 steel a minute and
the stock in the robot network grew from 8077 to 10248 in the 10 minutes. The script had put into the
lab what the network lacked: 9 foundries, inserters and 600 calcite. `build_layout` has not built
the two steel inserters and chests of the present file; the script placed them.

An earlier form with 7 foundries for iron plates and none for steel, on an older copy: iron plates
1905 to 2660, block 1434 from 660 ore. A shell machine stands on its ground now.

- Order. `build_layout` does only step 3:
  1. Take up the fast-transport-belt at -78.5,113.5.
  2. Have in the bag what is laid by hand: 2 pipe-to-ground, 8 fast-underground-belt, 10 fast-transport-belt,
     and 25 fast-transport-belt for step 4.
  3. `build_layout`, all groups from "power" on. It also asks for 100 calcite in the chests at -164.5,83.5
     and -164.5,98.5 (that was not yet run on this block). Check that the two foundries at
     y 79.5 cast steel and the other four iron.
  4. `upgrade` the belts at x -68.9..-44.1, y 102.5 to fast-transport-belt.
  5. Wait until both chests hold calcite.
  6. Last: turn the belt at -169.5,101.5 from east to north. Nothing old is cut before that; turning
     it east again undoes it.
- **Group 1 needs no new foundry**, and is only for a base whose steel lies in the robots' store while
  its steel belt is short. The old foundry at -146.5,108.5 made 104 steel a minute, then stood behind
  4800. The group brings steel to the steel belt (`build_layout` asks for 300 steel-plate in both chests; check
  that both inserters have power: their substations, from -150,93 to -73,135, are in the "power" group); after 25 minutes the stone furnaces had fallen from
  105 to 28 a minute. That frees about 5 plates for each steel.
- 1000 calcite last the block 70 minutes: about 850 an hour. Without calcite it stops and the ore
  goes on to the furnaces.
- The furnaces at y 99..105 (40) still make 185 plates from what is left: take them up last.

What one foundry is worth, computed from the recipes (its own 50 %; steel 10 % more from research).
A melting foundry makes 5625 molten metal a minute from 375 ore and 7.5 calcite.

| One foundry makes | a minute | molten metal | stands for plates | the base uses |
|---|---|---|---|---|
| steel | 120 | 2250 iron | 545 iron | 179 to 211 |
| gears | 360 | 2400 iron | 720 iron | 54 to 147 |
| copper cable | 720 | 1200 copper | 360 copper | 1290 to 2750 |
| iron plates | 225 | 1500 iron | 225 iron | all |

Copper: no second block needed now. Up to two of the four casting foundries at y 163.5 stand still
behind 9600 plates in their chests: they lack a way out, not ore. A place, checked only for free
ground on the map of 18:53, 26 December: melting foundry -155.5,68.5 (north), casting foundries
-165.5, -160.5 and -155.5 at y 62.5 (north), pipes y 65.5 from x -166.5 to -153.5, ore by inserters
at -156.5 and -155.5, y 71.5 from the copper ore belt y 72.5, plates on a belt at y 58.5,
substations -160,57 and -159,71.

`gleba-carbon-fiber.json`: 4 biochambers fed by robots for carbon-fiber on Gleba (`playbooks/gleba/gleba-carbon-fiber.md`). Not built in
any game, and its place is checked on no map: agents site it with `build_layout`'s `offset_x`, `offset_y`.
