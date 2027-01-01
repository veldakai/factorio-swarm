---
name: smelting-array
version: 8
description: "The owner's standard smelting array: one module of 48 stone furnaces fed with ore and coal by belt, copied southwards. Load when plates are to be made in quantity."
applies: starter-base-60, builder
---
# Smelting array (shown by the owner)

One module turns a full yellow belt of ore (900 a minute; a red belt carries 1,800) into plates; nobody carries anything to it. Built once, checked, then copied.
When the owner drew it as ghosts, build exactly those with `build_ghosts`, one module at a time (give its area), the one nearest the coal first:
a finished module makes the plates for the next one.

## Its ore: a new mine

Hours left = ore under the drills (mean of `look_patch_richness` on a few of their tiles x tile count) / (electric drills x 30 + big drills x 75) / 60; mining productivity does not change the drain, speed modules raise it.
Other ores, drain a minute (electric; big): uranium 15; 37.5. Scrap 60; 150. Tungsten: big only, 15. Use the same hours rule on every mine.
Check once an hour and on any idle furnace. Under 6 h: start the next mine now (clear, power, belt or rail), say so on the board.
Under 2 h and no new ore: all ore goes to foundries (1 ore = 2.25 plates, in furnaces 1); cut the furnace feed (playbook nauvis-metal).
Keep 500 calcite on the planet whenever a foundry casts; request it before it is under 500.
Never remove or move a drill before its replacement mines onto the belt.

Big mining drills first, wherever you have them: one brings as much as five electric ones and uses up half the ore. They are made in a foundry
on Vulcanus and come by platform. Have them in the bag before the call; `big_drills_missing` says how many to fetch.

1. `build_mine` with `dry_run` true on the new patch (ore, a point on it, the side the ore leaves to); gather what `missing` names.
2. `build_mine`. Call it again until `wrong` names nothing but power.
3. `route_belt` from its `output` to the array.
4. Power: join the mine's poles to the network, then `build_mine` once more: `wrong` empty.
5. Turrets beside the mine.

## How it works

- Two rows of 24 stone furnaces run side by side, the furnaces of a row touching each other. Between them runs the plate belt; outside each row runs a feed belt.
- Every feed belt carries ore on one lane and coal on the other. An inserter takes from it into each furnace, a second one puts the plates on the middle belt.
- Ore comes on one belt (from the west in the table below). A splitter halves it, one half goes to each feed belt and joins it **from the side**: so it fills only the near lane.
  The feed belt starts one tile before that joint, otherwise the ore would turn the corner and fill both lanes.
- Coal comes on its own belt, across the feed belts (from the north in the table), and dives under each feed belt (underground belt). A burner inserter beside each dive
  lifts coal onto the far lane of the feed belt. The coal belt runs on south, to the next module.
- Copies go beside it, on the side away from the coal (south in the table), 11 tiles apart: the lower feed belt of one runs beside the upper feed belt of the next, and the coal belt dives under both at once.
  Each module has its own ore belt, and one ore on it.

## Which way it faces

The module can be turned as a whole: fed from the south with the plates leaving north, or any other way. Choose by the map:

- Ore comes in at one end, plates leave at the other: point the plate end to where plates are used and the ore end to the mine.
- Coal enters at the ore end, from either side. Keep free ground on the far side for copies, 11 tiles each.
- To turn it a quarter clockwise, a tile (x, y) of the table becomes (-y, x) and every direction turns too: east to south, south to west,
  west to north, north to east. The other two ways are two and three quarter turns.
- Where the owner drew ghosts, the owner has chosen: build them as drawn.

## The module in tiles

Drawn with ore from the west, coal from the north, plates to the east.


Rows from north to south; y = 0 is the plate belt. x = 0 is the coal belt; everything flows east.

| y | What | x |
| --- | --- | --- |
| -5 | feed belt, east | -3 to 51 |
| -4 | inserters from the feed belt into the furnaces (they carry south) | 4, 7, 8, 11, 12, 15, 16 and so on to 48; small poles at 2, 6, 10 to 50 |
| -4 | burner inserter: coal from the belt at y -3 up to the feed belt (carries north) | 0 |
| -2.5 | 24 stone furnaces (centres) | 4.5, 6.5, 8.5 to 50.5 |
| -1 | inserters from the furnaces down to the plate belt (carry south) | as at -4, with poles |
| 0 | plate belt, east | 4 to 50, and on to where plates are used |
| 1 | inserters from the lower furnaces up to the plate belt (carry north) | as at -4, no poles |
| 2.5 | 24 stone furnaces | as above |
| 4 | inserters from the lower feed belt (carry north), poles; at x = 0 the burner inserter for coal (carries south) | as at -4 |
| 5 | feed belt, east | -3 to 51 |

Coal belt at x = 0, south: belt to y -9, underground in at -8, out at -3, belt to 2, underground in at 3, out at 8 (which is the -3 of the next module).
Ore: belt at y = -1 from the west to x = -4, splitter at x = -3 over y -1 and 0; at x = -2 one half goes north to y = -4 and meets
the upper feed belt from the side, the other goes south from y 0 to 4 and meets the lower one.

Parts of one module: 48 stone furnaces, 96 inserters, 2 burner inserters, 39 small electric poles, about 180 transport belts, 4 underground belts, 1 splitter.
That is about 750 iron plates, 170 copper plates, 240 stone and 20 wood: let assembling machines make the inserters and belts, and use
the furnaces, inserters and belts of old smelting that is taken down.
Give each burner inserter 2 coal once; after that it feeds itself.

## Feeding and checking

- A full module eats 900 ore a minute: 30 electric drills (or 6 big ones) in two rows facing one ore belt. It works with fewer; add drills until the ore belt is full.
- Coal: 65 a minute for each module, 2 to 3 electric drills on coal; four modules want 9.
- After building: `look_at` the first and the last furnace of both rows (working), and the feed belt: ore on one lane, coal on the other.
  Ore on both lanes stops the coal: check that the feed belt starts a tile before the ore joins it.
- The plate belt leads on to where plates are used; until then it ends in a chest with an inserter.

## Nauvis ore out of reach: import
- Ship by weight, one rocket each: steel-plate 400 (= 2000 iron plates, best), iron-plate 1000, processing-unit 300 and
  low-density-structure 200 (rocket parts). Never gears for science: they cannot become plates, and recycling gives back
  a quarter.
- `ship_request` with `from` and a count in multiples of a rocket, `silo_auto` on there, `platform_go`; down by one
  standing `pad_request`. Steel goes straight to rails and furnaces: smelt none from imported iron.
- Later option (untested): an iron platform parked over Nauvis. Only chunks come there, so no guns; use
  metallic-asteroid-crushing (20 iron-ore a chunk; the advanced recipe gives 10). Two collectors caught 3 metallic chunks
  a minute, about 86 ore; throw carbonic and oxide chunks overboard.
