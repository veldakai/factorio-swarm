---
name: smelting-array
version: 1
description: The owner's standard smelting array: one module of 40 stone furnaces fed with ore and coal by belt, copied southwards. Load when plates are to be made in quantity.
applies: starter-base-60, builder
---
# Smelting array (shown by the owner)

One module turns up to 750 ore a minute into plates; nobody carries anything to it. Built once, checked, then copied.
When the owner drew it as ghosts, build exactly those with `build_ghosts`.

## How it works

- Two rows of 20 stone furnaces run west to east, touching each other. Between them runs the plate belt; outside each row runs a feed belt.
- Every feed belt carries ore on one lane and coal on the other. An inserter takes from it into each furnace, a second one puts the plates on the middle belt.
- Ore comes from the west on one belt. A splitter halves it, one half goes to each feed belt and joins it **from the side**: so it fills only the near lane.
  The feed belt starts one tile before that joint, otherwise the ore would turn the corner and fill both lanes.
- Coal comes from the north on its own belt and dives under each feed belt (underground belt). A burner inserter beside each dive
  lifts coal onto the far lane of the feed belt. The coal belt runs on south, to the next module.
- Copy the module to the south: the coal belt of the next one starts where this one's ends, its ore comes from the west again. One module per ore.

## The module in tiles

Rows from north to south; y = 0 is the plate belt. x = 0 is the coal belt; everything flows east.

| y | What | x |
| --- | --- | --- |
| -5 | feed belt, east | -3 to 42 |
| -4 | inserters from the feed belt into the furnaces (they pick up from the north) | 4, 7, 8, 11, 12, 15, 16 and so on to 40; small poles at 2, 6, 10 to 42 |
| -4 | burner inserter: coal from the belt at y -3 up to the feed belt (picks up from the south) | 0 |
| -2.5 | 20 stone furnaces (centres) | 4.5, 6.5, 8.5 to 42.5 |
| -1 | inserters from the furnaces down to the plate belt (pick up from the north) | as at -4, with poles |
| 0 | plate belt, east | 4 to 42 |
| 1 | inserters from the lower furnaces up to the plate belt (pick up from the south) | as at -4, no poles |
| 2.5 | 20 stone furnaces | as above |
| 4 | inserters from the lower feed belt (pick up from the south), poles; at x = 0 the burner inserter for coal (picks up from the north) | as at -4 |
| 5 | feed belt, east | -3 to 42 |

Coal belt at x = 0, south: belt to y -8, underground in at -7, out at -3, belt to 2, underground in at 3, out at 7, belt on to the south.
Ore: belt at y = -1 from the west to x = -4, splitter at x = -3 over y -1 and 0; at x = -2 one half goes north to y = -4 and meets
the upper feed belt from the side, the other goes south from y 0 to 4 and meets the lower one.

Parts: 40 stone furnaces, 80 inserters, 2 burner inserters, 33 small electric poles, about 170 transport belts, 4 underground belts, 1 splitter.
That is about 650 iron plates, 130 copper plates and 200 stone: let assembling machines make the inserters and belts.
Give each burner inserter 2 coal once; after that it feeds itself.

## Feeding and checking

- A full module eats 750 ore a minute: 25 electric drills in two rows facing one ore belt. It works with fewer; add drills until the ore belt is full.
- Coal: 54 a minute for 40 furnaces, 2 electric drills on coal.
- After building: `look_at` the first and the last furnace of both rows (working), and the feed belt: ore on one lane, coal on the other.
  Ore on both lanes stops the coal: check that the feed belt starts a tile before the ore joins it.
- The plate belt leads on to where plates are used; until then it ends in a chest with an inserter.
