# The first base on Vulcanus

What to send, where to build and in which order, until a base there makes metallurgic science packs by itself and
sends them home.

**Status:** proven on lab servers by script (game 2.1.28, default map settings), placed from the rows in
[vulcanus-first.json](../rig/data/bases/vulcanus-first.json). The tool
[base_layout](routines.md#base_layout) finds the places and builds a group a call. Not yet built by an agent that decides itself.

| Proven | With which research | With which items | Seeds |
|---|---|---|---|
| Landing to ten packs, then stage C running alone | our game's: no turbine, the six Vulcanus technologies still open | exactly trips 1 and 2 | 11 and 2024 |
| Landing to the first foundry in its shop, groups by calls of `base_layout` through a client, hand work by input from a script | our game's | exactly trip 1 | 555123 |
| Stages A to C, E and F | everything, with turbines | no limit | 4; the concrete works and the silo of E on one, the silo with parts put in by script |
| Stage G, the plastic block: every group, line and pole by the tools through a client, on a map where stage D's plastic stood too | everything but bonuses for drills, inserters and plastic | power, stage D and the end of the plastic belt set by script; all parts in the bag | surface seed 1249844128 |
| Stage D: groups, pole lines, belts and the acid pipe by the tools through a client, in the order below | as in our game, without bonuses for drills and inserters | stage C, its lava and the big power poles of the block set by script; all parts in the bag | surface seeds 3143066402 (the pipe tool was mended before the last call) and 31337 |

| Stage | What stands | Output, measured |
|---|---|---|
| A power | pumpjack on a geyser, one chemical plant, seven steam engines | 6.3 MW day and night from a geyser of 206 % |
| B first foundry | three assemblers beside the pumpjack, concrete works | the first foundry after 13 to 14 minutes, four after 18 |
| C first packs | four foundries, fed by hand | the first pack after 21 minutes, ten after 22 |
| C metal from lava | six foundries with efficiency modules, eight drills on calcite | alone after 43 to 44 minutes, a minute: 135 iron plates, 225 copper plates, 112 steel, 191 gears, 180 belts |
| D plastic and structures | twelve drills, two pumpjacks, two refineries, six chemical plants, one foundry, four steam engines | a minute, over 20 minutes: 37 plastic, 11 structures, 3 rocket fuel; without the rocket fuel 30 plastic |
| E way home | concrete works, rocket silo | a rocket from 41 of each part, 220 s after they are in; it carried 1000 packs to a platform |
| F science | two more foundries, six big mining drills, coal, acid | 22 packs a minute on all four seeds, with turbines; 1,524 packs in 70 minutes. The same with engines and modules on one seed, fed by script |
| G plastic block | per cell two refineries, five chemical plants, ten drills on coal; eight on calcite and the geysers for all | a minute, over 20 minutes: 60 plastic from one cell, 180 from three |

The minutes are the script's: it walks straight lines with a fifth added, mines and crafts at the game's speed, and moves
items in half a second, with the steel axe researched. An agent will need longer.
Through a client, by input, the first foundry stood after about 12 minutes (one seed, three engines, time lost to restarts of
the script taken out; it read where rocks and trees are from the server).

## What unlocks what

Nothing here is researched with packs. Each step opens the next by itself:

| Do this | Minute | It unlocks | Which a stage waits for |
|---|---|---|---|
| mine one big or huge rock | 1 to 2 | carbon, tungsten carbide | workshop |
| mine one calcite | 3 to 4 | steam from acid, water from steam | **all power but solar**: the chemical plant takes no recipe before |
| make one tungsten carbide | 10 | the foundry and all lava and casting recipes | the assembler for the first foundry |
| make one foundry | 14 | the big mining drill | |
| make one big mining drill, in a foundry with molten iron | 21 | tungsten plates | needs 10 electric engine units and 10 advanced circuits from trip 1 |
| make one tungsten plate | 21 | metallurgic science | first packs |

## What the land looks like

Distances from the landing point (0, 0), four seeds.

| Thing | Where | Note |
|---|---|---|
| Calcite, geysers, coal | one patch each, in different directions, their middles 90 to 185 tiles out, not in a demolisher's area | |
| Lava | none within 60 tiles, always a lake within about 60 tiles of the calcite | the base belongs there |
| Big and huge rocks | 143 to 211 within 100 tiles | 100 of them gave 600 tungsten ore, about 800 stone, 880 to 1150 iron ore, 630 to 720 copper ore |
| Ash trees | 53 to 117 within 60 tiles | 2 carbon each; trip 1 needs 105 trees |
| Tungsten ore in the ground | the middle of the patch 235 to 240 tiles out, always in a demolisher's area | only a big mining drill mines it |
| Demolisher areas | the nearest begins 115 tiles out | |
| Cliffs | many | cannot be blown up before metallurgic science |

## Choosing the places

| Anchor | Rule |
|---|---|
| Geyser | the rows of A and B fit: one geyser each on seeds 11 and 2024 (206 % and 336 %). 100 % gives 10 acid a second, enough for three engines |
| Block (stages C, D, F) | x -14 to 25, y -19 to 8 free of cliffs, lava and calcite, with the shortest way to lava and calcite together. Found on all four seeds, 11 to 38 tiles from the calcite and 18 to 33 from the lava |
| Everything | no tile in the area of a living demolisher, poles and belts included |

`base_layout` with `find` applies these rules to the charted map.

Rocks and chimneys in the way are mined first. **Belts and pipes do not run under lava**: an underground piece placed
across it stays unconnected, without a message.

## Stage A and B: power and workshop

x -10 to 9, y -22 to 8 from the middle of the geyser. P pumpjack, c chemical plant, E steam engine, A assembler, F foundry,
p pipe, s solar panel, # chest, i inserter, j fast inserter, o medium pole, O big pole.

```
 -22            EEEEEE EEE
 -21            EEEEEE EEE
 -20            EEEEEE EEE
 -19            EEEEEEoEEE
 -18           oEEEEEE EEE
 -17            EEEEEE EEE
 -16            EEEEEE EEE
 -15        AAA EEEEEE EEE
 -14        AAA EEEEEEoEEE
 -13        AAAoEEEEEE EEE
 -12         p  EEEEEE EEE
 -11         cccEEEEEE EEE
 -10         cccEEEEEE EEE
  -9         cccEEEEEE EEE
  -8           pEEEEEE EEE
  -7       #   pppppppppp
  -6      oi   ccc o
  -5  ccc AAA  ccci# sss
  -4  ccciAAA  ccc   sss
  -3  ccc AAA    p   sss
  -2    pppppppppp   sss
  -1     o    oPPPo  sss
   0  AAA AAA  PPP   sss
   1  AAApAAA  PPP OO
   2  AAApAAA      OO
   3     p
   4  FFFFFo
   5  FFFFF
   6  FFFFFi#
   7  FFFFF
   8  FFFFF
```

| Source | kg for 1 MW | |
|---|---|---|
| Steam engine | 26 as gears and plates (111 as engines), 0 once rocks give iron | 0.9 MW each and 29 of the 500 degree steam a second: the heat above 165 degrees is lost, a calcite gives 30 MJ (measured) |
| Steam turbine | 17 | 5.82 MW each (measured), a calcite gives 97 MJ. Not researched in our game |
| Solar panel | 83 | 0.24 MW in full sun (game data), nothing at night; two start the plant |
| Three efficiency modules in a foundry | 11 as circuits | not a source: they save 2 of its 2.5 MW (game data) |

**The geyser is the limit, not the engines:** one engine for every 30 % of yield. Stage C took 13 to 16 MW without modules
and 2.7 to 4.5 MW with three efficiency modules in each foundry (ten minutes on each of two seeds); that is why trip 2
brings their parts. Seven engines at full load burn 12 calcite a minute. The block of C and F made 22 packs a minute on seven
engines, which then ran at their limit (one seed, ore, coal and acid put in by script, 2.2 MW of load in place of the drills
outside): add an eighth and a ninth, for a geyser of 270 %, or a second pumpjack. The turbines stand in the file as the
group `power-turbines`, which replaces `power-engines`.

| Step | By hand | Then |
|---|---|---|
| 1 | 105 ash trees (210 carbon), 70 to 75 rocks (425 tungsten ore, about 700 iron ore and 550 stone), 150 calcite | carbon, carbide and steam unlocked |
| 2 | eight stone furnaces: five iron, two brick, one copper; solid fuel | iron for engines, pipes and poles |
| 3 | stage A, three engines, the workshop, the concrete works (group `concrete-by-hand`). The group `carbon` is only for coal | |
| 4 | ore, carbon and **one** lubricant barrel into their machines | 50 tungsten carbide |
| 5 | bricks and iron ore into the concrete assembler; change it to refined concrete | 20 for each foundry |
| 6 | 50 carbide, 50 steel, 30 circuits, 20 refined concrete into the assembler at -5, 1 | first foundry |
| 7 | take that assembler up, then the second barrel: it held 80 lubricant and the shop got none | |
| 8 | set the foundry at -8, 6; recipe foundry; **then** turn it south; two crafts | three more: a foundry adds 50 % to all it makes |
| 9 | take all four and 60 carbide to the block | |

Set a chest before the inserter that fills it: the inserter drops its first item on the ground, and the
script could not place the chest on it (not tried by a player).

A machine keeps only about three finished things before it stops, and takes only part of a big load by hand (86 of 200 ore).
That is why the carbide and the foundry shop have a chest behind them. A foundry without a fluid recipe cannot be turned.

Eight foundries: one craft in the assembler, five in the foundry shop. That is 600 ore from 100 to 104 rocks within 66 to 85
tiles. Six big mining drills take 160 more.

## Stage C and F: the block

x -14 to 24 from the middle of the iron foundry.

```
 -17                    =
 -16                    u
 -15                   pg     gp      =    =
 -14                   g       pFFFFF =    =
 -13       #            u      pFFFFF =    =
 -12     o j o          =       FFFFFj=    =
 -11      AAA           =       FFFFF =    =
 -10    #iAAAi#     #   =   #   FFFFF =    =
  -9    j AAA j     j   =   j     j  o==   =
  -8  FFFFF FFFFF FFFFF = FFFFF FFFFF  j o j
  -7  FFFFF FFFFF FFFFF = FFFFF FFFFF AAA ccc
  -6  FFFFFoFFFFFoFFFFF = FFFFFoFFFFFjAAAjccc
  -5  FFFFF FFFFF FFFFF = FFFFF FFFFF AAA ccc
  -4  FFFFF FFFFF FFFFFg= FFFFF FFFFF  pppp
  -3   pg   gpg   gp ppp=  p ppppp  jo  p
  -2              FFFFF = FFFFF     #
  -1             oFFFFFo= FFFFFo
   0            =jFFFFFi=iFFFFFj=
   1         OO = FFFFF   FFFFF =
   2         OO = FFFFF   FFFFF =
   3            =  pg     gp    =
   4            =  g            =
   5            =================
   6
   7               g
```

| Place | What |
|---|---|
| 0, 0 and 8, 0 | molten iron and molten copper from lava |
| -12, -6, 0 and 8 at y -6 | gears, iron plates, steel, copper plates; the assembler between makes belts |
| 14, -12 and 14, -6 | tungsten plates, science packs |
| 19, -6 and 23, -6 | tungsten carbide, carbon |
| 4, -18 | calcite comes in (from the north) |
| -1, 8 | lava comes in |
| -4, 6 | stone goes out, to an inserter that drops it into the lava. If it stands still, so do both lava foundries |
| 18, -16, 23, -16 and 20, -2 | tungsten ore, coal, acid |

| Line | Tiles on the four seeds |
|---|---|
| calcite to the block, lava, stone | 11 to 38, 18 to 33, 21 to 37 |
| calcite to the power plant | 112 to 175 |
| coal, acid (stage F) | 139 to 241, 51 to 226 |
| tungsten ore | 366 to 596 |

**First packs** (group `first-packs`, four foundries that stay where they are):

| Step | By hand |
|---|---|
| 1 | big poles from the power plant (3 and 5 on the two seeds), the lava pipe, 5 calcite into each of the two lava foundries |
| 2 | at -6, -6 the recipe big mining drill: 1 electric drill, 20 carbide, 10 electric engine units, 10 advanced circuits |
| 3 | the same foundry on tungsten plates, 40 ore; at 8, -6 the recipe metallurgic science, 21 carbide and the plates |
| 4 | take the stone out of both lava foundries: at about 45 they stop |

Then the block: change those two to iron and copper plates, calcite drills and belt first, 20 calcite by hand until it runs,
trip 2, stage C, then the block's own belts for all lines. 180 belts a minute make the longest line in four minutes.
A pipe that touches another joins it: on one seed the acid line ran beside the copper pipes and stopped the science.

## Stage D: coal, plastic, structures

For when there is no coal on Nauvis: plastic and low density structures from Vulcanus. It needs simple coal liquefaction and the
casting of structures, both open once Vulcanus is reached; no turbine, no cliff explosives, no tungsten in the ground.

| Group, in this order | Parts | Iron plates, steel | Circuits | A minute |
|---|---|---|---|---|
| `calcite-more` | 4 electric drills, 1 pole, 8 belts | 94, 2 | 12 | 80 calcite, with the mine of stage C 160 |
| `calcite-tap` | 1 fast inserter, 1 pole, 1 belt | 9, 2 | 3 | |
| `structures` | 1 foundry, 2 inserters, 1 pole, 24 pipe pieces, 2 belts, 1 chest | 74, 60 | 32 | 9 to 11 structures |
| `chem-power` | 1 chemical plant, 4 steam engines, 28 belts, 1 inserter, 4 poles, 20 pipe pieces | 240, 16 | 6 | 3.6 MW |
| `plastic` | 1 refinery, 4 chemical plants, 3 inserters, 3 poles, 25 pipe pieces, 2 belts | 161, 41 | 35 | 30 plastic |
| `rocket-fuel`, if wanted | 1 refinery, 1 chemical plant, 1 assembler, 3 inserters, 1 pole, 16 pipe pieces, 1 chest | 131, 32 | 28 | 3 rocket fuel, and up to 37 plastic |
| `coal-mine` | 8 electric drills, 2 poles, 13 belts | 184, 4 | 24 | 240 coal |
| `acid` at one geyser of 335 % or two poorer ones | 1 pumpjack, 1 pole each | 32, 7 | 5 | 6 acid for each percent of a geyser |
| `silo-feed`, last, beside the silo of stage E | 3 steel chests, 3 inserters, 1 pole | 11, 26 | 3 | passes structures, rocket fuel and processing units into the silo, one kind in each chest |

Together 150 circuits (75 kg), 20 stone bricks for the refineries, 50 tungsten carbide and 20 refined concrete for the foundry.
**Only the circuits come by ship**: everything else is made from the plates of the block, rocks and steam.

The lines of the lab took about 320 belts, 6 underground belts, 15 pipes, 32 pipe-to-ground and 11 big poles: 830 iron plates and 55 steel.
With the groups that is 1,800 iron plates and 230 steel.

| Raw goods a minute | Without `rocket-fuel` | With it |
|---|---|---|
| coal | 135 | 240 to 258: the mine gives 240, after the first 20 minutes plastic went from 37 to 34 |
| calcite, stage C included | 58 | 91 |
| acid, stage A included (stage D alone, calculated) | 2,200 (2,000) | 3,400 (2,900); with one geyser, measured over 20 minutes: 335 % gave 32 plastic, 9.6 structures, 3 rocket fuel; 279 % gave 26, 7.8 and 2.6 |
| molten iron and copper for structures | 480 and 1,500 | 590 and 1,830 |
| Power | about 2.5 MW | about 3.8 MW: its own 3.6 and a little from stage A |

**Coal travels, not plastic.** The refinery wants calcite and acid too. At the coal field the plastic would need the same long
belt, and calcite and acid would need long lines of their own. So one belt of coal goes to the block, where calcite passes already.

```
 -19 ..............SSS.SSS
 -18 ..............SSS.SSS
 -17 ..............SSS.SSS
 -16 .......>v<....SSS.SSS
 -15 ........v.....SSS.SSS
 -14 ......+wve++++++++++.
 -13 ....CCC.v.CCCPSSSPSSS
 -12 .BB.CCC.viCCC.SSS.SSS
 -11 .BB.CCCPv.CCC.SSS.SSS
 -10 .++++...v.+...SSS.SSS
  -9 .n......v.+...SSS.SSS
  -8 w.e+++w.ve++.........
  -7 ..OOOOO.v.OOOOO......
  -6 ..OOOOO.v.OOOOO......
  -5 ..OOOOOfvfOOOOO......
  -4 ..OOOOO.v.OOOOO......
  -3 .sOOOOOPv.OOOOO......
  -2 .++++.+wve+++++......
  -1 ...+CCC.v............
   0 ...+CCC.v............
   1 ...+CCC.v............
   2 ...+..+.v............
   3 ...+..+wve++++++.....
   4 ...++.+.v.CCC.AAA....
   5 ....CCC.v.CCCfAAAiC..
   6 ....CCCPv.CCC.AAA....
   7 ....CCC.v.....P......
   8 ...P..+.v............
   9 ....CCCiv............
  10 ..viCCC..............
  11 ..v.CCC..............
```

O big: refineries, C chemical plants and chests, S steam engines, A assembler, B big pole, P pole, i f inserters, + pipe, n e s w pipe-to-ground,
arrows belts. The middle (0, 0) is the plant that cracks heavy oil.

| Line | From, to | Tiles in the lab |
|---|---|---|
| acid | geyser 1, -2 to chemistry -6, -8; a second geyser ends beside a straight pipe or corner of the first line | 155 to 193 |
| coal | mine 13, 2 to chemistry 1, -16 | 180 |
| calcite | block 1, -12 to chemistry 5, -16 | 75 |
| plastic | chemistry -3, 12 to block -14, 8 | 80 |
| big poles | network to the mine, the geysers and the chemistry | 11 poles |

| Rule | Why |
|---|---|
| All groups of the chemistry first, then the belts, the acid pipe last | The route tools keep off the ground of groups only at places that `base_layout` knows already. Before that rule coal and acid ran right across it, and the acid got into the water pipes, which had to be flushed |
| The calcite leaves the block at y -12, to the west | Further up (1, -17) stands a radar in the base of our game |
| Coal and calcite each keep their side of one belt | Coal comes in from the west, calcite from the east. Either alone on the other side would stop the refinery |
| Nothing is left over | Simple liquefaction gives heavy oil only, which is cracked to light oil, then gas. Measured: plastic blocked for 5 minutes, rocket fuel went on at 3; both blocked, everything stood still full; both opened, both ran again at once |
| The foundry for structures stands at the block | Molten iron and copper of stage C are piped 20 tiles instead of a second pair of lava foundries with lava and stone lines |

What a rocket silo and one rocket take:

| Goods | Where from |
|---|---|
| 1000 steel, 100 pipes | the block |
| 1000 concrete | group `concrete` of stage E |
| 200 processing units, 200 electric engine units | the ship, 1,167 kg |
| 50 structures, 50 rocket fuel | stage D: 5 minutes, 17 minutes; carried from their chests to those of `silo-feed` |
| 50 processing units | the ship, 167 kg |

## Stage G: a plastic block of its own

60 plastic a minute for each cell, one to three cells, on free ground anywhere. It shares nothing with stage D but the power
network, and both can stand in one base. The first cell runs alone; the next one meets it in the south, where belts, pipe
and power join without a line. All lines enter and leave at the north end of the first cell, so they stay when the block grows.

| Group | Parts | Iron plates, steel | Circuits | A minute |
|---|---|---|---|---|
| `plastic-cell-1`, `-2`, `-3` | 2 refineries, 5 chemical plants, 1 substation, 55 belts, 41 pipe pieces, 8 inserters (3 long-handed, 2 fast); 17 x 18 tiles | 350, 65 | 57, and 5 advanced | 60 plastic each |
| `cell-coal-1`, `-2`, `-3` | 10 electric drills, 3 poles, 18 belts; 18 x 7 tiles | 233, 6 | 30 | 300 coal each |
| `cell-coal-big` instead of all three | 6 big drills, 2 poles, 18 belts; only when the bag has them | | | 900 coal (five minutes, set by script) |
| `cell-calcite` | 8 electric drills, 2 poles, 14 belts | 185, 4 | 24 | 240 calcite, enough for three cells |
| `cell-acid-1` to `-5` | 1 pumpjack, 1 pole | 32, 7 | 5 | 6 acid for each percent of the geyser |

A refinery takes 10 stone bricks too. All of it can be made on Vulcanus; the 5 advanced circuits are for the substation.
The first cell with its coal, calcite and two geysers: 830 iron plates, 90 steel, 121 circuits, without the lines.

| Raw goods a minute | One cell | Three cells |
|---|---|---|
| coal | 270 | 810: one belt, both sides full |
| calcite | 68 | 204 |
| acid | 2,600, a geyser of 435 % | 7,800, geysers of 1,300 % together |
| power | about 3 MW with its drills (calculated) | 8.2 MW |

Of the acid three quarters become steam and then the water of the crackers.

```
  0 ^.+++w.vv.e++++++
  1 ^OOOOO.vv.OOOOO.n
  2 ^OOOOO.vv.OOOOO..
  3 ^OOOOOfvvlOOOOO..
  4 ^OOOOOlvvlOOOOO..
  5 ^OOOOO.vviOOOOO..
  6 ^+++.+wvv....e+..
  7 ^+.CCC.vv........
  8 ^+wCCC.vveCCC....
  9 ^+.CCC.vv.CCC....
 10 ^+.+...vv.CCC+...
 11 ^CCCSS.vv...++..s
 12 ^CCCSS.vv.CCC...+
 13 ^CCC...vviCCC...+
 14 ^..+...vv.CCC...+
 15 ^..CCC.vv...+++++
 16 ^<fCCCivv.......+
 17 ^..CCC.vv.......+
```

O refineries, C chemical plants (from the top: water, heavy oil, light oil, steam, plastic), S substation, + pipe, n e s w pipe-to-ground,
arrows belts (coal, calcite beside it, plastic at the west edge), i f l inserters (l long-handed). The middle (0, 0) is the head of the coal belt.

| Line | From, to | Tiles in the lab |
|---|---|---|
| coal | first mine 17, 2 to cell 0, -1 | 94 |
| calcite | mine 13, 2 to cell 1, -1 | 240 |
| acid | first geyser 1, -2 to cell 9, -1; the others end beside its pipe | 98; 13, 41, 30, 5 |
| plastic | cell -7, -1 to where it is wanted | |

| Question | Measured |
|---|---|
| Time to build | a cell 100 to 125 s, a mine 60 to 70 s, a geyser 20 to 60 s |
| Too little power | the rate falls for all cells: 142 plastic when the network ran short |
| The brake | the refineries: both run all the time, the crackers too. The plastic plant works half the time, the steam plant a sixth |
| Too little acid | the last cells stand first: with 604 % for three cells the steam plants of the second and third ran dry |
| Plastic is not taken | after 10 minutes every machine stood still, full; nothing overflows. Taken again: full rate from the second minute on, by itself |

## Demolishers

| Question | Answer |
|---|---|
| Do they leave their area? | not by themselves: 70 minutes with all of them awake on one seed, 13 on another, nothing lost or damaged. Shot at from outside, one came out and destroyed all 40 turrets |
| What if one tile is inside? | on one seed the edge of the mine lay in the neighbour's area: it destroyed the whole mine, also the drills outside. Later a pole and a belt were enough |
| How long until it comes? | 15 s to 8 minutes after the first building, once over 8; it sleeps while no player is near |
| How does a player see the areas? | on the map, red with stripes |
| Other damage | no biters (only demolishers on four seeds); the planet's data names no eruption or meteor, and nothing was damaged in the same 70 minutes |

Small demolisher: 30,000 health, heals 2400 a second, half damage from bullets. Turrets side by side, bullet damage 5,
shooting speed 3:

| Turrets | Magazines each | Result |
|---|---|---|
| 25 | 20 firearm, 20 piercing | all lost, it healed at once |
| 64 | 10 piercing | all lost, it had 9,981 left at the lowest |
| 64 | 25 piercing | one killed, one survived with 1,075 |
| 100 | 15 piercing | killed, 2 of 2; 18 and 25 turrets lost |
| 100 | 8 piercing | killed, 2 of 2; 20 and 24 turrets lost |

Shooting speed 4 (233 damage a second for each turret on its head), 8 magazines each unless said, by script, a bait inside:

| Turrets | Killed | Turrets lost |
|---|---|---|
| 100 | 17 of 17 | 9 to 48 |
| 100 with 6 magazines; with 4 | 2 of 2; 0 of 1, it ran dry | 40, 50; all |
| 80 | 13 of 13 | 11 to 39 |
| 64 with 10 magazines | 5 of 5 | 19 to 32 |
| 30 | 0 of 6 | all |
| 100, 160, 220 with 12, against a **medium** one | 0 of 3, 0 of 3, 2 of 3 | nearly all |

**What draws it.** A building in its area, nothing else that is safe: it takes no notice of a person 20 tiles off while it
patrols, and a block outside the border was met only by chance, once after 750 s. It looks into the chunks of its area one after another,
by chance, and comes straight to a building it finds (2.2 tiles a second):

| Bait | Seconds until it sets out (15 to 18 tries each) |
|---|---|
| one chest | 26 to 490, mean 185 |
| ten chests in one chunk | 8 to 624, mean 230 |
| one chest in each of 4 chunks | 2 to 244, mean 100 |
| one chest in each of 10 chunks | 2 to 276, mean 40 |

It attacks from 32 to 35 tiles off, and once hit it shoots 64 tiles far, the nearest first. A body 45 to 85 tiles behind the
bait stayed whole in 35 of 36 fights. After the kill its cracks and ash go on for some seconds.

The tool `kill_demolisher` does all this ([routines.md](routines.md#kill_demolisher)). Its runs with a client, by keyboard
and mouse, 900 magazines in the bag:

| Place | Turrets | Building, s | It came after, s | Killed | Turrets lost | Magazines used | Body's health at the lowest |
|---|---|---|---|---|---|---|---|
| open, one bait | 99 | 92 | 456 | yes | 32 | 461 | 100 % |
| open, one bait; not come after 490 s, second call with 5 baits | 100 | 223 | 37 | yes | 17 | not counted | 100 % |
| open, 3 baits | 100 | 119 | 230 | yes | 22 | 393 | 35 %: it walked into the ash 2 s after the kill; since then the tool waits 15 s |
| open, 3 baits | 100 | 120 | 51 | yes | 32 | 477 | 100 % |
| little ground: strips of lava laid all along the border, 4 baits | 93 | 250 | 140 | yes | 39 | 505 | 100 % |
| open, through the agent's tool | 100 | 129 | 367 | yes | 17 | 365 | 100 % |
| open, through the agent's tool, 7 baits, machine overloaded (load 30 to 80); one order in the building, one in the baiting, killed in the third call | 99 | 66, 93, 51 | 636 | yes | 16 | not known: 37 turrets still stood when the time was over | 100 % |
| lava before the block, 4 baits, load 10 to 19; 208 s and 316 s in two calls, the bait went in at once in the second | 98 | 114 | 139 | yes | 13 | 352 | 100 %, though it stood beside the bait: no way led out. Since then the tool goes back in short legs |
| open, 4 baits, load 10 to 21; one call of 652 s, 70 s of them waiting for the demolisher to leave | 99 | 157 | 320 | yes | 16 | 373 | 100 % |
| small area of 12 chunks, 3 baits, load 25 to 60; the process ended after the building, another one looked at the turrets and went on (199 s and 289 s) | 99 | 193, 23 | 77 | yes | 35 | 452 | 100 % |
| through the agent's tool, area of 32 chunks, load 10 to 41, one call of 681 s | 88 of 100 | 178 | 285 | yes | 23 | 439 | 100 % |
| through the agent's tool, server and client started a moment ago, load 16 to 42; the first call gave up after 33 s because the first clicks came late, the second did the rest: 501 s | 100 | 147 | 116 | yes | 21 | 396 | 100 % |
| 30 turrets on purpose, 24 found a place | 24 | 160 | in the second call | no, it kept 76 % | 24 | all | 100 %, it walked off |

Building takes longer when the demolisher passes: the body steps back until it is gone.

The fight takes 4 seconds. 100 turrets and 800 piercing magazines are 5,200 iron plates, 1,800 copper plates, 1,000 gears and
400 steel: 23 minutes of the block. It leaves about 40 pieces of 5 to 16 tungsten ore each and nobody takes over its area. Every
area that the ore patch or a line touches needs its own fight.

**Without a drill in demolisher land** there is no loop, only a stock: all rocks outside the areas (about 770 to 830 within 300
tiles) hold about 4,600 to 5,000 tungsten ore (their number times the average of the game's data), after the foundries about 500 packs. A pack takes 7.6 ore (from the recipes).

## Cargo

The lists stand in the layout file (`cargo`); `base_layout` without a group shows them to an agent. At most 1,000 kg a rocket; four rockets in all. The hub has 59 slots, 900 magazines take 9 of them; trip 1 needs 13 more,
trip 2 8, trip 3 12.

| Trip | Rocket | Cargo | kg |
|---|---|---|---|
| 1 | 1 | 250 steel-plate, 130 electronic-circuit, 4 assembling-machine-2, 2 solar-panel, 2 lubricant-barrel, 10 electric-engine-unit, 10 advanced-circuit, 20 solid-fuel, 40 iron-plate, 40 iron-gear-wheel, 12 copper-plate | 977 |
| 2 | 1 | 40 electric-engine-unit, 160 advanced-circuit, 340 electronic-circuit, 2 assembling-machine-2, 2 lubricant-barrel, 1 bulk-inserter, 4 productivity-module-2 | 590 |
| 3 | 1 | 210 processing-unit, 120 electric-engine-unit | 1000 |
| 3 | 2 | 41 processing-unit, 80 electric-engine-unit, 41 low-density-structure, 41 rocket-fuel, 2 electric-furnace | 992 |

| Trip | Reaches | What was left at the end, seed 11 |
|---|---|---|
| 1 | A, B and the first ten packs | 27 steel, 19 circuits, no solid fuel, gears, engine units or advanced circuits |
| 2 | all of C, running alone; for D two foundries and the parts of the drills | 2 foundries, 40 electric engine units, 40 advanced circuits, 97 circuits, 6 efficiency modules |
| 3 | E: silo, landing pad and the parts of the first rocket | not flown, calculated |

Nothing ran out for good. Trip 1 leaves 17 to 27 steel: about four big poles (5 steel each) to spare.
Everything else comes from the ground: iron and copper ore from the rocks give plates, pipes, engines and poles; stone and
steam give the concrete, which would weigh 600 kg.

**What the hands do** (script, seeds 11 and 2024, to the tenth pack): 69 to 72 rocks, 105 trees, 150 calcite, 97 to 111
things built, 18 recipes set, 250 loads put in, 160 taken out, 1,800 to 2,300 tiles walked. Of 22 minutes 6 to 7 are mining,
4 walking, 3 hand crafting, 4 moving items.

## The way home

| Part | Send | Or make there |
|---|---|---|
| 1000 steel, 100 pipes | | the block, 9 minutes |
| 1000 concrete | | concrete works at the geyser, about 40 a minute (measured): 1000 stone, 100 iron ore from the rocks, water from steam |
| 200 processing units, 200 electric engine units | 1,167 kg | needs circuits and lubricant, not built here |
| Landing pad, not built here | 1,000 kg | 200 concrete, 25 steel, 10 processing units |
| 41 processing units, 41 low density structures, 41 rocket fuel | 752 kg for each rocket | structures and rocket fuel: stage D |

41 of each instead of 50 with four productivity-module-2 in the silo. One such rocket carries 1000 packs.
The concrete works of stage E fit beside the power plant on two of four seeds; elsewhere they need another place with steam.
The small ones of stage B stand among the engines and are fed by hand.

## Not verified

| Point | |
|---|---|
| An agent building this | it was done by script or by calls of `base_layout` typed by hand |
| Trip 3 | the amounts follow from the recipes; no run with exactly these items |
| Efficiency modules in our game | the lab had them researched; not read from the live game. Without them stage C needs 13 to 16 MW |
| Stage F with our research | the machines in the block ran on engines and modules; the mine, its lines and the fight ran only with everything researched and turbines, and the drills were not made from trip 2 |
| Stage D by an agent | one agent built all groups alone (24 Dec 2026), two of them one tile off, two lines short of their ends and the far groups without poles; `base_layout` now prevents or names each, checked by a replay in a unit test only. In the lab the calls were typed by a script; nobody took the parts out of the block's chests. Stage C was put there by script with lava from a script's pipe |
| `silo-feed` | checked by the unit test of the layout only; no silo was fed by it |
| Stage G by an agent | the calls were typed by a script; `cell-coal-big` was not built by the tool. Cells that do not meet, with lines between them, were not built either |
| A second geyser for stage D | its pipe found no way on one seed: the end lay between a steam engine and the first line |
| Other research for the fight | fought at bullet damage 5 with shooting speed 3 and 4 only; for the rest `kill_demolisher` reckons |
| The place where the cargo lands | the script starts with trip 1 in the bag at the landing point and fetches trip 2 there |
| Medium and big demolishers | medium ones with up to 220 turrets, by script, not sure; big ones not fought. The tool refuses both |
