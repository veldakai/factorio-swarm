# The Vulcanus ship

A space platform that flies Nauvis to Vulcanus and back with nobody on board, makes its own fuel and most of its
magazines, and repairs itself. **Status:** proven on a lab server (game 2.1.28, bullet damage 5, shooting speed 3, built and
scheduled by script): five round trips from empty tanks, no damage, nothing lost. Not yet built by an agent.

The rows are in [vulcanus-ship.json](../rig/data/platforms/vulcanus-ship.json), as `platform_build` takes them.

## Map

x -17 to 6, y -9 to 20, tiles from the hub's middle; north is ahead. H hub, T gun turret, C collector, X crusher, c chemical
plant, t tank, p pipe, V thruster, f furnace, A assembler, s solar panel, = belt, i inserter, j fast inserter, l long-handed inserter, . foundation that carries nothing.

```
  -9       TT  TT  TT TT  TT  TT
  -8       TT  TT  TT TT  TT  TT
  -7        j   j   j  j   j  j
  -6        ===================
  -5    CCC  ssssss...........=
  -4    CCCi=ssssss..HHHHHHHH.=
  -3    CCC =ssssss..HHHHHHHH.=
  -2        =ssssss..HHHHHHHH.=
  -1        =ssssss..HHHHHHHH.=
   0        =ssssss..HHHHHHHH.=
   1        =ssssss..HHHHHHHH.=
   2    CCC =ssssss..HHHHHHHHj=
   3    CCCi=ssssss..HHHHHHHHj=
   4    CCC =.................
   5        ==========i    l
   6         ii ii.ii.fff
   7         XX XX.XX.fff AAAsss
   8         XX XX.XXifffiAAAsss
   9         XX XX.XXifffiAAAsss
  10         l  l..l..fff    sss
  11           ppppp..fff    sss
  12         ccccccccc       sss
  13         ccccccccc
  14         ccccccccc
  15            p....p
  16         tttpVVVVpttt
  17         ttt VVVV ttt
  18         ttt VVVV ttt
  19             VVVV
  20             VVVV
```

| Part | How it works |
|---|---|
| Chunks | two collectors, one belt past three crushers; the inserter at its end throws the rest into space. The belt did not fill up in 100 minutes over Nauvis nor on the five trips |
| Fuel and oxidizer | crusher, chemical plant, one tank each. Water, fuel and oxidizer never share a pipe |
| Magazines | two furnaces and an assembler put them into the hub; two filtered fast inserters feed the belt past the six turrets |
| Power | 8 solar panels; the voltage dips now and then, nothing stands still |

## Building order

| Group in the file | Why in this order |
|---|---|
| `foundation` | each row touches what is there before it, and no row closes a ring around empty tiles |
| `filtered-inserters` | the hub builds a ghost within a second: without its filter the inserter beside the hub would put the whole stock on the belt. No inserter goes up before these ghosts have their filters |
| `machines-belts-pipes` | |
| `other-inserters` | last |

Build nothing, foundation included, south of the thruster. Send the spares last.

**No holes.** The game refuses the foundation tile that would close a ring around empty space, and says nothing: its
ghost stays open for ever, and so does everything that stands on it. Every empty tile must reach open space going
north, south, east or west. That is why 32 tiles carry nothing. Without them 16 to 25 floor ghosts stayed open.

## Parts

| Item | Count | kg | Rockets, one kind each |
|---|---|---|---|
| space-platform-foundation | 319 | 6380 | 7 |
| transport-belt | 47 | 470 | 1 |
| chemical-plant | 3 | 300 | 1 |
| crusher | 3 | 300 | 1 |
| inserter | 13 | 260 | 1 |
| asteroid-collector | 2 | 200 | 1 |
| thruster | 1 | 200 | 1 |
| fast-inserter | 8 | 160 | 1 |
| solar-panel | 8 | 160 | 1 |
| gun-turret | 6 | 120 | 1 |
| long-handed-inserter | 4 | 80 | 1 |
| pipe | 9 | 45 | 1 |
| electric-furnace | 2 | 40 | 1 |
| storage-tank | 2 | 40 | 1 |
| assembling-machine-2 | 1 | 20 | 1 |
| **Ship** | | **8775** | **21** |
| starter pack (lays 100 tiles, brings 10) | 1 | 1000 | 1 |
| firearm-magazine | 300 | 3000 | 3 |
| spares: 13 foundation, 20 repair-pack, 10 belts, 2 gun-turret, 2 fast-inserter, 2 inserter, 1 collector, 1 solar-panel | | 800 | 1 (repair-pack; the others fit beside their own kind) |

429 tiles in all: 100 laid by the starter pack, 10 it brings, 319 made. With the spares 332 foundation are made: 6640 steel.
Rockets: 26 with one kind each, 14 with mixed cargo.

## Mixed loads

At most 1,000 kg each, in the order in which the parts are needed. The sums are checked, the loads were not launched.

| Rocket | Cargo | kg |
|---|---|---|
| 1 | starter pack | 1000 |
| 2 to 7 | 50 space-platform-foundation each | 1000 each |
| 8 | 19 space-platform-foundation, 2 fast-inserter, 3 inserter, 47 transport-belt, 2 solar-panel | 990 |
| 9 | 6 solar-panel, 6 gun-turret, 2 asteroid-collector, 3 crusher, 9 pipe, 1 assembling-machine-2, 2 electric-furnace, 2 storage-tank, 1 chemical-plant | 985 |
| 10 | 2 chemical-plant, 1 thruster, 6 fast-inserter, 10 inserter, 4 long-handed-inserter, 20 firearm-magazine | 1000 |
| 11, 12 | 100 firearm-magazine each | 1000 each |
| 13 | 80 firearm-magazine, 20 repair-pack | 1000 |
| 14 | spares: 13 space-platform-foundation, 10 transport-belt, 2 gun-turret, 2 fast-inserter, 2 inserter, 1 asteroid-collector, 1 solar-panel | 600 |

Rocket 8 carries the inserters that need a filter: their ghosts must have the filters before it arrives.

## Technologies

Researched in the lab when the ship was built and flown; what these need comes with them.

| Technology | For |
|---|---|
| `rocket-silo` | rockets, starter pack, foundation |
| `space-science-pack` | needed for the next two |
| `space-platform-thruster` | thruster, fuel, oxidizer, ice melting |
| `planet-discovery-vulcanus` | the destination |
| `space-platform` (comes with these) | collector, crusher, crushing |
| `gun-turret`, `solar-energy` | turrets, solar panels; nothing else here brings them |
| `fast-inserter`, `automation-2`, `advanced-material-processing-2` | fast inserters, assembler, electric furnaces |
| `repair-pack`, `construction-robotics` | repair packs; robots are not used by the ship |
| `physical-projectile-damage-5`, `weapon-shooting-speed-3` | the turrets' strength in these trips. Less is not tested |

Long-handed inserters come with `automation`, chemical plants with `oil-processing`, tanks with `fluid-handling`.

## Before departure

| Where | What | Why |
|---|---|---|
| Hub | 900 magazines | with belt and turrets that is about 1070; a round trip took at most 744, at least 329 were left |
| Belt and turrets | full: about 110 on the belt, 10 in each turret | an earlier layout that left with an empty belt was lost on its first trip |
| Tanks | 20,000 fuel and 20,000 oxidizer, full is 25,000 | a round trip at full speed uses 20,500 of each. With less it flies slower and still arrived (5,000 oxidizer at the start: top speed 98 km/s, 206 s) |
| Hub | the spares | the hub repairs and rebuilds by itself, but only with what it holds |

The first departure came 58 and 67 minutes after the build in two runs, with 300 magazines sent up. Hold it back until the hub shows 900.

## Schedule

| Setting | Value |
|---|---|
| Stops | `nauvis`, then `vulcanus`; it goes round by itself |
| Wait at Nauvis | Item count: firearm-magazine > 900 (counts the hub only, not belt or turrets) |
| Wait at Vulcanus | Time passed: 10 s to 10 min |
| Mode | Automatic, not "Paused thrust". A new platform is paused |

| Note | |
|---|---|
| "Fluid count" does not see the tanks | with 25,000 in each tank the condition "thruster-fuel > 40,000" (two tanks a side) never came true |
| Magazines from rockets | they meet the condition before the tanks are full: check the tanks first, or add "Time passed" (this pair is not tested) |
| Paused for hours | the assembler goes on, about 13 magazines a minute, until the hub is full |

## Measured

Five round trips, only what the ship makes, 10 s over Vulcanus. A second run of five with the spares aboard, on another map, gave the same: no damage, at least 248 left in the hub. Magazines used include those from belt and turrets.

| Trip | Way | Seconds | Top km/s | Fuel, oxidizer each | Magazines used | Asteroids shot | Left in the hub |
|---|---|---|---|---|---|---|---|
| 1 | out | 116 | 140 | 8075 | 334 | 262 | 597 |
| 1 | back | 146 | 114 | 5905 | 378 | 299 | 204 |
| 2 | out | 105 | 158 | 11982 | 294 | 235 | 633 |
| 2 | back | 114 | 143 | 8529 | 384 | 304 | 247 |
| 3 | out | 105 | 158 | 11966 | 326 | 255 | 633 |
| 3 | back | 112 | 147 | 8875 | 388 | 298 | 215 |
| 4 | out | 105 | 158 | 11978 | 342 | 265 | 617 |
| 4 | back | 116 | 140 | 8160 | 360 | 291 | 210 |
| 5 | out | 105 | 158 | 12037 | 363 | 284 | 624 |
| 5 | back | 114 | 143 | 8496 | 368 | 293 | 157 |

| Also measured | Result |
|---|---|
| Damage and losses in these trips | none |
| Wait over Nauvis between trips | 48 to 57 minutes in two runs: the magazines take that long, the tanks are full by then |
| Ten minutes over Vulcanus, twice (tanks and magazines topped up by script) | no damage; 134 to 142 magazines used, 100 made |
| Chunks over Nauvis, two collectors | about 3.0 metallic, 1.5 carbonic, 1.1 oxide a minute |
| 25 flights in a row at full speed, spares in the hub (tanks and magazines topped up by script) | two hits, repaired with 4 repair packs, nothing lost |
| The same without spares, turrets as here | a turret lost on flight 22, the ship wrecked on flight 24. **The spares are not optional** |
| A turret, a collector, a belt and an inserter destroyed on purpose | all stood again, at full health, at the next look about two minutes of game time later |

What did not work: four front turrets instead of six (lost on the first way back); ordinary inserters at the turrets or
one at the hub (turrets ran dry at 150 km/s); an underground belt across empty space (it does not connect).

## Checks

| Check | Command |
|---|---|
| Overlaps, foundation, inserters, belts, pipes, parts | `node --test rig/test/unit/ship-layout.test.ts` |
| Five trips on a server of its own, 9 to 20 minutes | `FSWARM_LIVE=1 FSWARM_SHIP=1 node --test rig/test/live/ship-vulcanus.test.ts` |
