# The ships to Vulcanus

Space platforms that fly Nauvis to Vulcanus and back with nobody on board, make their own fuel and most of their
magazines, and repair themselves. There are two: `vulcanus-ship`, described first, and the smaller
[`cargo-ship`](#the-small-ship-cargo-ship), whose section says when to take which.

**Status:** proven on a lab server (game 2.1.28, bullet damage 5, shooting speed 3). The hub built all of it from ghosts,
also when `platform_build` placed them through a real client (stock put into the hub by script). It flew five round trips
from empty tanks with nothing lost.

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

`platform_build` lays the guns with what they need first, then what makes magazines, then the rest ([why](#built-over-vulcanus)).
Within each of these:

| Group in the file | Why in this order |
|---|---|
| `foundation` | each row touches what is there before it, and no row closes a ring around empty tiles |
| `filtered-inserters` | the hub builds a ghost within a second: without its filter the inserter beside the hub would put the whole stock on the belt. No inserter goes up before these ghosts have their filters |
| `machines-belts-pipes` | |
| `other-inserters` | last |

`platform_build` with `layout` "vulcanus-ship" does all of this, see [Layouts](routines.md#layouts).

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
| spares: 1 thruster, 1 storage-tank, 2 pipe, 13 foundation, 20 repair-pack, 10 belts, 2 gun-turret, 2 fast-inserter, 2 inserter, 1 collector, 1 solar-panel | | 1030 | 1 (repair-pack; the others fit beside their own kind) |

429 tiles in all: 100 laid by the starter pack, 10 it brings, 319 made. With the spares 332 foundation are made: 6640 steel.
Rockets: 26 with one kind each, 14 with mixed cargo.

## Mixed loads

At most 1,000 kg each, in the order in which the parts are needed, as `platform_build` counts them for a new platform over Nauvis. The sums are checked, the loads were not launched.

| Rocket | Cargo | kg |
|---|---|---|
| 1 | starter pack | 1000 |
| 2 | 50 space-platform-foundation | 1000 |
| 3, the guns work | 7 space-platform-foundation, 6 gun-turret, 8 fast-inserter, 28 transport-belt, 1 solar-panel, 28 firearm-magazine | 1000 |
| 4 to 7 | 50 space-platform-foundation each | 1000 each |
| 8 | 22 space-platform-foundation, 1 assembling-machine-2, 9 inserter, 2 electric-furnace, 1 long-handed-inserter, 1 crusher, 19 transport-belt, 2 pipe | 1000 |
| 9, magazines are made | 2 asteroid-collector, 7 solar-panel, 33 space-platform-foundation | 1000 |
| 10 | 7 space-platform-foundation, 1 thruster, 3 chemical-plant, 2 crusher, 2 storage-tank, 8 pipe, 4 inserter | 1000 |
| 11, with spares | 3 long-handed-inserter, 1 thruster, 1 asteroid-collector, 1 storage-tank, 13 space-platform-foundation, 2 gun-turret, 2 fast-inserter, 2 inserter, 1 solar-panel, 20 repair-pack, 2 transport-belt | 1000 |
| 12 | 8 transport-belt, 1 pipe, 91 firearm-magazine | 995 |
| 13, 14 | 100 and 81 firearm-magazine | 1000, 810 |

Rocket 3 carries the inserters that need a filter: their ghosts must have the filters before it arrives.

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
| Hub | 900 magazines | with belt and turrets that is about 1070; a round trip took at most 753, at least 185 were left in the hub |
| Belt and turrets | full: about 110 on the belt, 10 in each turret | an earlier layout that left with an empty belt was lost on its first trip |
| Tanks | 22,000 fuel and 22,000 oxidizer (cargo-ship 13,000), full is 25,000 | a round trip at full speed uses up to 21,600 of each; [cargo-ship with less](#how-soon-it-leaves-again) flies a little slower and uses far less. With less it flies slower; the earlier, lighter floor still arrived (5,000 oxidizer at the start: top speed 98 km/s, 206 s). `platform_go` holds the ship until both are there, see [Fuel](#fuel-how-long-it-takes-and-how-little-is-too-little) |
| Hub | the spares, above all thruster, foundation, pipe and tank; `platform_go` names those that are missing | the hub repairs and rebuilds by itself, but only with what it holds. A ship that lost its only thruster and has no spare is stranded, no rocket reaches it |
| Planet | Nauvis and Vulcanus, cargo-ship also [Fulgora](#to-fulgora) and [Gleba](#gleba) | not flown elsewhere in the lab. A vulcanus-ship sent to Fulgora lost its thruster; `platform_go` refuses such a first flight unless `go_anyway` is true with `min_magazines` 1. For an agent `go_anyway` works only with an order saying "This once: go_anyway"; orders from humans in chat and from the lead count |

The first departure came 66 minutes after the build, with 300 magazines sent up (61 minutes in a run of the earlier floor). `platform_go` holds it back until the hub has 900.

## Schedule

| Setting | Value |
|---|---|
| Stops | `nauvis`, then `vulcanus`; it goes round by itself |
| Wait at Nauvis | Until the facts are there: firearm-magazine ≥ 900 in the hub (cargo-ship 800, for cargo 841; belt and turrets do not count), 22,000 of each fluid (cargo-ship 13,000), the cargo unloaded, 120 s for the landing pad's goods. At the latest after 40 min (vulcanus-ship 76) with the magazines and 12,000 of each fluid. `platform_go` wires the tanks to the hub and sets it, see [Wired tanks](routines.md#wired-tanks). Without circuit-network: magazines, and time passed, 63 min (cargo-ship 33) |
| Wait at Vulcanus | Item count: firearm-magazine ≥ 400 and, tanks wired, 6,000 of each fluid, set by `platform_go`, and the cargo: item count of it, at the latest 20 min (without the rest of the cargo), or time passed, 10 min when the call names nothing. cargo-ship arrives with about 510 to 590 in the hub and uses about 8 a minute there. A stop for cargo lets it go when 440 are left, 9 to 18 minutes after it came, loaded or not: iron-plate from Vulcanus keeps it there longer. Under 400 it cannot leave until more come up. So a plan with a stop for cargo leaves Nauvis with at least 810 (290 for the way out, 400 home, 40 spare, 80 for 10 minutes there; never asked above 900), also under a lower `min_magazines`; a look says when the plan in force is older |
| Mode | Automatic, not "Paused thrust". A new platform is paused |

| Note | |
|---|---|
| No condition sees the tanks without a wire | the window offers a platform no fluid count. Set by script it does not count tanks: with 25,000 in each tank the condition "thruster-fuel > 40,000" (two tanks a side) never came true. With a red wire from each tank to the hub the circuit condition sees them (flown with cargo-ship only) |
| Magazines from rockets | they meet the item count before the tanks are full; the time is what guards the fuel then |
| "Time passed" starts with the plan or the switch to automatic | a ship that stood paused over Nauvis for hours would wait the whole time again. So `platform_go`, called over Nauvis, puts a stop by the clock last: once checked, the ship leaves at once |
| Paused for hours | the assembler goes on, about 13 magazines a minute, until the hub is full |

## The captain does not wait

| What | How |
| --- | --- |
| The wait is remembered | by `platform_go` with a start, and by `wait_until` on a platform |
| Who looks | code reads the list of platforms every 30 s while she waits, no model call |
| She is told (board, from `ship-watch`) | arrived, left (its stop condition is met), does not move, a rocket that held it should be in |
| `wait_until` platform | with other work or an open order it answers at once with the flight time; with nothing else it waits |

## A stalled ship

A ship that stays at a stop with an unmet condition for 10 minutes (or the longest time the stop itself names, if longer) is told once to its
captain, the agent that last set its stops, by a board message from `ship-watch`:

> Ship Pelican not seen to leave: over nauvis for 12 min, unmet at the last look (14:03 UTC): all requests satisfied: low-density-structure 0 of 200. Look with ship_status; if nobody can meet it, change the wait.

It repeats only when other conditions are unmet. Nothing looks at ships by itself: the rule judges what `platform_go` and
`ship_status` saw, and any agent's next step or successful call raises what is due. So the time counts from the first such look,
a ship nobody looked at is not reported, and one that left unseen still is: hence "not seen to leave". Code: [ship-stall.ts](../agent/src/ship-stall.ts).

## Measured

Five round trips of the ship as it is above (429 tiles, built by the hub from ghosts, spares aboard, 126 t with an empty hub),
10 s over Vulcanus, supplied only by what it makes after the 300 magazines sent up. Magazines used include those from belt and turrets.

| Trip | Way | Seconds | Top km/s | Fuel, oxidizer each | Magazines used | Asteroids shot | Left in the hub |
|---|---|---|---|---|---|---|---|
| 1 | out | 107 | 155 | 12262 | 350 | 278 | 638 |
| 1 | back | 117 | 139 | 8556 | 387 | 309 | 185 |
| 2 | out | 107 | 155 | 12223 | 328 | 259 | 639 |
| 2 | back | 115 | 143 | 8962 | 311 | 242 | 265 |
| 3 | out | 107 | 155 | 12291 | 276 | 222 | 657 |
| 3 | back | 114 | 144 | 9112 | 368 | 286 | 290 |
| 4 | out | 107 | 155 | 12298 | 307 | 235 | 645 |
| 4 | back | 113 | 145 | 9302 | 342 | 271 | 289 |
| 5 | out | 107 | 155 | 12260 | 350 | 276 | 609 |
| 5 | back | 116 | 140 | 8730 | 359 | 284 | 191 |

| Also measured | Result |
|---|---|
| Damage and losses in these trips | none |
| Damage in five trips of the earlier floor (397 tiles) | 154 on the fifth way out, nothing lost: a hit now and then is normal |
| Wait over Nauvis between trips | 46 to 62 minutes: the magazines take that long |
| Earlier floor: ten minutes over Vulcanus, twice (tanks and magazines topped up by script) | no damage; 134 to 142 magazines used, 100 made |
| Chunks over Nauvis, two collectors | about 3.0 metallic, 1.5 carbonic, 1.1 oxide a minute |
| Earlier floor: 25 flights in a row at full speed, spares in the hub (tanks and magazines topped up by script) | two hits, repaired with 4 repair packs, nothing lost |
| The same without spares, turrets as here | a turret lost on flight 22, the ship wrecked on flight 24. **The spares are not optional** |
| Earlier floor: a turret, a collector, a belt and an inserter destroyed on purpose | all stood again, at full health, at the next look about two minutes of game time later |

What did not work: four front turrets instead of six (lost on the first way back); ordinary inserters at the turrets or
one at the hub (turrets ran dry at 150 km/s); an underground belt across empty space (it does not connect).

## The small ship: cargo-ship

[cargo-ship.json](../rig/data/platforms/cargo-ship.json), the smallest ship found that flies there and back by itself: own fuel, own
magazines, 1000 coal or packs in the hub. **Status:** flown on a lab server, three round trips from empty tanks without a loss, but it needs its spares (below).
Not yet built by an agent, and not yet placed by `platform_build` through a real client.

| | vulcanus-ship | cargo-ship |
|---|---|---|
| Tiles | 429 | 272 |
| Rockets after the starter pack | 13 | 5, and a sixth with the last pipes and the spares |
| Magazines in the hub before departure | 900 | 800 |
| Wait over Nauvis between trips | 46 to 62 min | 72 to 79 min from chunks alone; 4 to 23 min with iron-plate from Vulcanus and wired tanks |
| First departure after the build | 66 min, 300 magazines sent up | 113 min, none sent up |
| Take it when | rockets are cheap, trips shall follow each other | the first ship, rockets are dear |

x -8 to 7, y -7 to 16, letters as above. The turrets take their magazines straight from the hub, the tanks stand
between plant and thruster without a pipe.

```
  -7      TTTTTTTT
  -6      TTTTTTTT
  -5   TT.j.j.j.j..TT
  -4   TTjHHHHHHHHjTT
  -3   sssHHHHHHHHsss
  -2   sssHHHHHHHHsss
  -1   sssHHHHHHHHsss
   0   sssHHHHHHHH.
   1   sssHHHHHHHHiAAA
   2   sssHHHHHHHHiAAA
   3  CCC.HHHHHHHH.AAA
   4  CCCi========i
   5  CCC.ii.ii.ii   l
   6     XXXXXXXXX fff
   7     XXXXXXXXXifff
   8      ippipppi.fff
   9     cccccc.ccc
  10     cccccc.ccc
  11     cccccc.ccc
  12     tttVVVVttt
  13     tttVVVVttt
  14     tttVVVVttt
  15        VVVV
  16        VVVV
```

| Load | Cargo | kg |
|---|---|---|
| 1, the guns work | 20 space-platform-foundation, 6 gun-turret, 6 fast-inserter, 1 solar-panel, 34 firearm-magazine | 1000 |
| 2 | 50 space-platform-foundation | 1000 |
| 3 | 26 space-platform-foundation, 1 assembling-machine-2, 7 inserter, 1 long-handed-inserter, 1 electric-furnace, 1 crusher, 8 transport-belt, 1 asteroid-collector | 1000 |
| 4, magazines are made | 2 solar-panel, 48 space-platform-foundation | 1000 |
| 5 | 18 space-platform-foundation, 1 thruster, 3 chemical-plant, 1 crusher, 2 storage-tank | 1000 |
| 6, the last pipes and the spares | 1 crusher, 7 pipe, 9 inserter, 1 thruster, 1 storage-tank, 5 space-platform-foundation, 6 gun-turret, 3 fast-inserter, 1 solar-panel, 10 repair-pack | 935 |

The magazines are made on board, 7.6 a minute from chunks alone (all flights below); they decide the first departure. The 34 of
load 1 are for the turrets, 8 more fit into load 6 at no cost. Each further rocket of 100 saves about 13 minutes: with
four of them the ship leaves after about 60 minutes instead of 113. More does not help, then the fuel decides: `platform_go` lets it start with 13,000 of fuel and of oxidizer, not with less.

More magazines, from plates: the inserter at 4.5, 1.5 carries iron-plate from the hub into the assembler. A ship built before it
gets it with the same `platform_build` layout call, one inserter.

| Cargo of one rocket | Magazines on board | |
|---|---|---|
| 1000 iron-plate | 250 | the better cargo; ready after about 20 minutes |
| 100 firearm-magazine | 100 | only for guns that are empty now |

| Measured on a lab server, 2.1.28 | |
|---|---|
| Plates from the hub | 49 a minute, about 12 magazines |
| Magazines with chunks and plates | 18 a minute |
| Plates that stay in the hub | none: it takes all of them. Plates for something else do not go into this hub, or `remove` the inserter first |
| The furnace | works on meanwhile, and alone once the plates are gone |

The flights below were made without this inserter.

Three round trips from empty tanks, 1000 coal aboard, 10 s over Vulcanus (bullet damage 5, shooting speed 3):

| Trip | Way | Seconds | Top km/s | Fuel, oxidizer each | Magazines used | Asteroids shot | Left in the hub | Damage |
|---|---|---|---|---|---|---|---|---|
| 1 | out | 95 | 173 | 10946 | 294 | 233 | 517 | 0 |
| 1 | back | 101 | 160 | 8134 | 329 | 264 | 170 | 0 |
| 2 | out | 95 | 173 | 10919 | 223 | 175 | 587 | 0 |
| 2 | back | 100 | 162 | 8254 | 320 | 253 | 253 | 0 |
| 3 | out | 95 | 173 | 10926 | 239 | 185 | 571 | 0 |
| 3 | back | 100 | 162 | 8229 | 400 | 318 | 163 | 203 |

At all three departures from Nauvis, after 113, 79 and 72 minutes, tanks and thruster were full: 26,000 of each. It came back
with 11,600 to 12,300.

Nothing was lost in these three. It is not safe from hits: over 54 flights with six turrets and three panels it lost 4
turrets, all on the way out, and came home every time because the hub rebuilt them.

| Flights in a row, tanks and magazines filled up by script over Nauvis | Lost |
|---|---|
| 20, third panel beside the fuel plant instead of beside the hub | nothing |
| 21, the ship as it is | 4 turrets on 3 of 11 ways out, damage 3325 |
| 10 legs with ten minutes over Vulcanus, 850 magazines at the start | nothing; 90 to 232 magazines left at home |

So: never without the sixth load, look at `platform_go` after each trip, bring up turrets and fast inserters that were used,
and leave Vulcanus within ten minutes (up to 228 magazines are shot there in that time).

| Smaller still, and not good enough | Result |
|---|---|
| 4 turrets, 3 panels | a turret and a panel lost on the first trips; wrecked on flight 9 of a row at full speed |
| 5 turrets, 3 panels | one panel lost in 20 flights |
| 6 turrets, 2 panels (5 rockets with a spare thruster) | nothing in 20 flights in a row, but three turrets lost on the way out of trip 3 from empty tanks; it came home |
| Chunks through the hub, an inserter that throws out the rest | that inserter takes every chunk, the crushers get none |

### How soon it leaves again

Five round trips on a lab server from a copy of a real game (94 t; 30 logistic robots added to the silo's roboport), game speed 8: 2000 plastic-bar and
1000 iron-plate up from Vulcanus by `ship_request` and `silo_auto`, the plastic down by the pad's standing request (set as by `pad_request`), tanks wired, 13,000 of each fluid and 800
magazines to leave Nauvis. Nobody acted on the ship after the start.

| Trip | Out, s | Over Vulcanus, s | Back, s | Over Nauvis, s | Round, min | Fuel used out, back | Fuel left at Nauvis | Magazines used out, over Vulcanus, back | Least in the hub | Damage |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 104 | 1003 | 107 | 222 | 24 | 7612, 7117 | 9827 | 297, 302, 259 | 738 | 200 |
| 2 | 116 | 2200 | 100 | 209 | 44 | 6276, 8439 | 11686 | 321, 562, 333 | 740 | 0 |
| 3 | 110 | 473 | 125 | 1377 | 35 | 6792, 5688 | 6630 | 269, 126, 322 | 1269 | 0 |
| 4 | 111 | 473 | 118 | 566 | 21 | 6682, 6132 | 7465 | 221, 147, 342 | 1285 | 0 |
| 5 | 113 | 473 | 114 | 417 | 19 | 6512, 6446 | 8456 | 253, 123, 344 | 1208 | 100 |

Nothing was lost. Mean 28 minutes. By the clock, with 3300 s over Nauvis, trips 3 to 5 would have taken about 67 (reckoned; 65 to 70 in the real game).

| What it shows | |
|---|---|
| Trips 1 and 2 waited for plastic | the base on Vulcanus made 76 a minute, 2000 in 26 minutes; in trip 2 its chest was empty. From trip 3 on a script kept that chest and the one with iron-plate full, in all trips the parts for the rockets |
| The brake over Nauvis | fuel: 300 to 1,000 a minute, it depends on the asteroids. Oxidizer never fell under 19,000 |
| Magazines | not the brake once iron-plate comes with every trip: 16 to 29 a minute over Nauvis, 36 to 45 over Vulcanus. Without it 7.6 a minute |
| Never set | "all requests satisfied" over Nauvis: with a request for iron-plate from any planet it held the ship 37 minutes |

A leg uses less the less is on board, because a thruster with half full tanks burns less; it takes a few seconds longer:

| Fuel at the start of a leg | Used | Seconds |
|---|---|---|
| 25,300 | 10,700 | 95 |
| 21,300 to 22,500 | 9,200 to 9,900 | 96 to 98 |
| 17,100 | 7,600 | 105 |
| 12,500 to 13,600 | 6,000 to 6,800 | 110 to 120 |
| 10,000 to 10,400 | 5,100 to 5,400 | 131 to 140 |

So a round uses 12,500 to 14,700 and makes 5,500 to 8,000 of it on the way and over Vulcanus.

## Built over Vulcanus

Build over Nauvis when there is the choice: nothing is shot at there. Over Vulcanus asteroids come all the time. `platform_build` therefore
brings the guns first, then what makes magazines, then the rest, and counts the next load anew from what is missing.

cargo-ship, built from ghosts on a lab server without a client, one rocket every 8 minutes of game time, put into the hub by script (bullet
damage 5, shooting speed 3; one run each):

| | Foundation first, guns in loads 6 to 8 | Guns first |
|---|---|---|
| Over Vulcanus: tiles lost | 147 | 9 |
| Over Vulcanus: machines lost | 2 turrets | 3 turrets, 1 solar panel, 1 assembler |
| Over Vulcanus: rockets until ship and spares are up | 9 | 8 |
| Over Nauvis: lost, rockets | not measured | nothing, 6 |

| Measured over Vulcanus | |
|---|---|
| Magazines used | 34 in the first 8 minutes, all there were; with up to 100 sent up each time 75 to 132 in 8 minutes |
| Made on board from the third load on | 34 to 60 in 8 minutes |
| So the turrets | are empty for part of the time until the ship leaves. 20 magazines go up with each load. More of them lose fewer tiles, but cost rockets: with the guns first and nothing made on board yet, 20, 40 and 60 a load lost 66, 53 and 28 tiles in the first ten loads, and only with 20 did the ship stand by then |

vulcanus-ship is not one to build there: its guns hang on a belt round the ship and need two loads. In the same test (guns first, 12 rockets) it lost 81
tiles, 9 turrets, 6 belts and an inserter, and shot little before the ninth load; its old order was not measured.

## Fuel: how long it takes, and how little is too little

Measured on lab servers with nobody on board, both ships as above. A paused ship fills its tanks; one on automatic with
almost nothing burns what it makes and does not get away.

| Filling from empty tanks | cargo-ship | vulcanus-ship |
|---|---|---|
| 22,000 of both over Nauvis, three runs each | 39 to 49 min | 45 to 62 min |
| Rate used for waits and answers (`per_minute` in the layout file) | 400 a minute | 350 a minute |
| Later runs with 300 magazines sent up, cargo-ship | 57 to 64 min, six runs | |
| Magazines meanwhile, the same | 7 a minute | 10 a minute |

Over Vulcanus filling from empty is slow and uncertain, and the ship shoots more magazines than it makes:

| Over Vulcanus from empty tanks, ship complete | cargo-ship, 18 runs | vulcanus-ship, 3 runs |
|---|---|---|
| 5,000 of both | 22 to 94 min, half of the runs over 45, one not at all in 150; oxidizer after 5 to 30 min, fuel last | 16, 16 and 22 min |
| 12,000 of both | not within 45 to 90 min in most runs | 41 to 55 min |
| Rate used for answers (`per_minute`) | 110 a minute | 300 a minute |
| Magazines, net | about 8 a minute used; 300 are gone after 30 to 45 min | about 5 a minute used |
| Without magazines | turrets, panels and machines break after about 50 to 70 min | not tried |

| Question | Answer |
|---|---|
| What limits it | water: 0.45 to 1 oxide chunk a minute, each about 700 of fluid in all, and the oxidizer plant takes most of the water |
| Does carbon from the hub help | hardly. With carbon supplied without end by script, both reached 5,000 after 14 and 38 min; with iron-ore too after 29 and 85. A real feed from the hub was not built |
| To bring per trip | carbon 0, iron-ore 0; magazines 400 for the way home and 8 for each minute of waiting there, so 700 to 1,100 |
| Better | leave Nauvis with 13,000 of each: 8,000 to 10,000 are left over Vulcanus, enough for the way home, and it need not wait there |
| Is one way out and 10 percent (13,200) enough from Nauvis, as the ship makes fuel over Vulcanus | yes for cargo-ship, flown: it uses less with less on board, arrives with 8,000 to 10,000 and gains 1,500 to 5,000 while it loads. The 10,950 of the trips above are those of full tanks |

| Leaves with, of each | Way | Result |
|---|---|---|
| 5,000 to 9,000 | Vulcanus to Nauvis, 12 flights, both ships | all arrived, 132 to 246 s, nothing lost, 256 to 396 magazines |
| 5,000 fuel, 18,500 to 24,400 oxidizer, after 48, 94 and 94 min over Vulcanus with 700 magazines at the start | the same, cargo-ship, 3 flights | left with 335, 83 and 76 magazines: the first arrived whole with none left, the other two broken (7 and 8 turrets lost) and out of power |
| 2,000 to 4,000 | the same, cargo-ship, 6 flights | 2 arrived; 4 hung over Vulcanus for 16 to 36 min, until the run ended |
| 674 | Nauvis to Vulcanus, cargo-ship, once | arrived after 631 s instead of 95 |
| 0 | the same | still over Nauvis after 22 min |

| `platform_go` lets a ship leave | with, of each fluid | Why |
|---|---|---|
| Nauvis, a ready layout | `depart_fluid` of its file: 22,000, cargo-ship 13,000. At its latest time by the plan 12,000 | the way out and back; 12,000 are one leg and about the 6,000 it leaves Vulcanus with. From 10,000 it arrives with 4,600: at the rates above the rest takes 13 minutes, and 500 magazines are under 400 after 12.5, so it could never leave (reckoned, not flown) |
| Nauvis, any other ship | 12,000 | the most one way out took |
| Vulcanus, a ready layout | 6,000, and 400 magazines in the hub, 10 in each turret | it makes its own there, and below that it may hang there: a leg used up to 5,400. Not the 9,000 of a fast way back: over Vulcanus the tanks fill ever slower, and the turrets shoot up to 23 magazines a minute |
| Fulgora or Gleba, cargo-ship | anything | nothing can be sent up there, waiting only uses up magazines: see [To Fulgora](#to-fulgora) and [Gleba](#gleba) |
| Any other planet, or a ship that is no ready layout | anything, with a warning | nobody has seen it make fuel there: held, it could be locked in |

## Tuned waits

Agents cannot take a stop under `platform_go`'s magazines or fluids with `ship_wait` without an order that grants it
this once: see [ship_wait](routines.md#ship_wait). Unit tested only.

## To Fulgora

We have no silo on Fulgora, so its layout file names it under `no_supply`, and `platform_go` never holds the ship there:

| `platform_go` | Rule |
|---|---|
| Leaves Nauvis for Fulgora and back | with 600 magazines and 13,000 of each fluid, the start of the measured trips. With 600 and iron-plate in the hub it arrives with 423 to 459 and turns round at once or within minutes, so little or nothing goes down: `min_magazines` 800 gives it time to unload |
| The stop over Fulgora ends | after 900 s, or at 440 magazines or fewer, or with its cargo on board, whichever comes first. A longer `wait_seconds` or `hold` is cut to 900 |
| Start for home, `nauvis` as the first stop | at once, without `go_anyway`, whatever it has on board; only goods the pad below still asks for hold it, and not at 440 or fewer |
| A single stop over Fulgora | refused: it would stay until its guns are empty |
| A round that goes to Vulcanus too | leaves Nauvis with 800, as for Vulcanus |

Flown once with a client, the plan set by `platform_go` with `wait_seconds` 3600: left with 617 and no iron-plate, came with 364, turned round within 3 s
by itself, 78 left at home, nothing lost. So 600 without plates is the least there is.

**Measured:** cargo-ship is safe there and back when it leaves Fulgora with 400 magazines. Flown on a copy of a real save (game 2.1.28, the ship as our team
built it: 317 tiles, 8 solar panels, 103 t; bullet damage 6, shooting speed 5), on a server without a client. vulcanus-ship is not measured there.

Seven round trips in a row, each from the same start: 13,000 of each fluid, in the hub 600 magazines, 1000 iron-plate, 50 repair packs, a spare thruster,
20 foundation; 10 minutes over Fulgora.

| | Out | Over Fulgora, 600 s | Back |
|---|---|---|---|
| Seconds | 115 to 121 | 600 | 115 to 164 |
| Magazines used | 214 to 241 | 125 to 185 | 227 to 309 |
| Magazines made | 60 to 78 | 229 to 272, mostly from the plates | 14 to 23 |
| Left in the hub at the end | 423 to 459 | 481 to 593 | 243 to 357 |
| Fuel, oxidizer used, each | 6,400 to 6,840 | 0 | 4,700 to 7,100 |
| Damage, all seven | 0 | 215: thruster 100, tanks 115 | 0 |
| Lost | nothing | nothing | nothing |

| Longer over Fulgora | |
|---|---|
| Iron plates in the hub | gone after 8 minutes, the hub is at its highest then (508) |
| After that | about 8 magazines a minute more used than made; under 400 after 22 minutes, 129 after 58 |
| Left with just 400, no plates on board, five trips | 116 to 181 were left at home, no damage |
| One hour, left with 136 | the hub ran empty on the way home: 15 parts and 84 tiles lost |
| Fuel over Fulgora | 50 to 600 a minute, about 300 in the mean: 6,000 for the way home were always there |

| Against Vulcanus | |
|---|---|
| Asteroids | the same metallic ones; more carbonic and oxide ones, about a tenth more in all on the way, a quarter over the planet |
| Sun in space | 120 percent; Nauvis 300, Vulcanus 600. The ship's machines were short of power in up to half of the looks, the guns stayed loaded (never under 9) |
| Where it is hit | from behind, while it stands: the turrets are ahead, the thruster and tanks at the stern are 18 to 20 tiles from them. One hit takes 100 of the thruster's 300 |

| Three round trips with only the 3 solar panels of the layout file | nothing lost, no damage, turrets never under 8 |
|---|---|
| Magazines made in 10 minutes over Fulgora | 121 to 137 instead of 229 to 272 |
| Left in the hub, leaving Fulgora and at home | 354 to 409, 97 to 212. Better start with 800 |

The earlier vulcanus-ship has its thruster still further from its guns, 26 tiles, out of their reach of 18, and had no spare on board. That fits
its loss; what it met is not recorded.

### Gleba

cargo-ship is proven for Gleba. We have no silo there, so the rules of the table above hold for Gleba too.

**Measured** on the 272-tile cargo-ship of the layout file, on a lab copy, 29 December 2026:

| | cargo-ship, 272 tiles |
|---|---|
| Magazines used, out and back | 104 to 171, 172 to 186 |
| Magazines used in 300 s over Gleba | 36 to 58 |
| Damage | one thruster once, repaired with one repair pack |
| Tanks over repeated trips | they drain: 26,000 to about 3,600 in four trips with 300 s at Nauvis. Fill both to 13,000 before each start |

Earlier, on the 317-tile ship as our team built it (four round trips from the same start, 10 minutes there): nothing lost, one hit of 100 on a tank;
196 to 252 magazines out, 214 to 291 back, 427 to 473 in the hub on arrival.

## Checks

| Check | Command |
|---|---|
| Overlaps, foundation, inserters, belts, pipes, parts | `node --test rig/test/unit/ship-layout.test.ts` |
| Build over a planet, a rocket every 8 minutes, and what is lost: 2 to 5 minutes | `FSWARM_LIVE=1 FSWARM_SHIP=cargo-ship FSWARM_BUILD_OVER=vulcanus node --test rig/test/live/ship-vulcanus.test.ts` |
| Build from ghosts and round trips on a server of its own, 8 to 20 minutes; `FSWARM_SHIP` is the layout, `vulcanus-ship` (five trips) or `cargo-ship` (three) | `FSWARM_LIVE=1 FSWARM_SHIP=cargo-ship node --test rig/test/live/ship-vulcanus.test.ts` |
