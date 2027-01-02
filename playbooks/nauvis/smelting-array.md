---
name: smelting-array
version: 9
description: "The owner's standard smelting array: one module of 48 stone furnaces fed with ore and coal by belt, copied southwards. Load when plates are to be made in quantity."
short: plates are to be made in quantity
applies: starter-base-60, builder
---
# Smelting array (shown by the owner)

One module turns a full yellow belt of ore (900 a minute; a red belt carries 1,800, for 96 stone furnaces) into plates; nobody carries anything to it. Built once, checked, then copied.
For less than a full belt use `build_smelter` (4 to 24 furnaces, fed and emptied by itself). Foundry casting: playbook nauvis-metal.
When the owner drew it as ghosts, build exactly those with `build_ghosts`, one module at a time (give its area), the one nearest the coal first:
a finished module makes the plates for the next one.

## Build order and facing

- Ore comes on one belt; a splitter halves it and each half joins a feed belt **from the side**, filling only the near lane. The feed belt starts one tile before that joint, otherwise the ore fills both lanes.
- Coal crosses on its own belt and dives under each feed belt; a burner inserter beside the dive feeds the far lane. Copies go 11 tiles apart, on the side away from the coal, one ore belt and one ore each.
- Plate end toward the users, ore end toward the mine. Quarter turn clockwise: (x, y) to (-y, x), directions turn with it. Owner's ghosts: build as drawn.
- Steel furnaces work twice as fast on the same coal a second: half the coal a plate, 24 take a yellow belt. Swap with `upgrade`.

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

Parts: 48 stone furnaces, 96 inserters, 2 burner inserters, 39 small poles, about 180 belts, 4 underground belts, 1 splitter.
That is about 750 iron plates, 170 copper plates, 240 stone and 20 wood: let assembling machines make the inserters and belts, and use
the furnaces, inserters and belts of old smelting that is taken down.
Give each burner inserter 2 coal once; after that it feeds itself.

## Feeding and checking

- A full module eats 900 ore a minute: 30 electric drills (or 6 big ones) in two rows facing one ore belt. It works with fewer; add drills until the ore belt is full.
- Coal: 65 a minute for each module, 2 to 3 electric drills on coal; four modules want 9.
- After building: `look_at` the first and the last furnace of both rows (working), and the feed belt: ore on one lane, coal on the other.
  Ore on both lanes stops the coal: check that the feed belt starts a tile before the ore joins it.
- The plate belt leads on to where plates are used; until then it ends in a chest with an inserter.

## Its ore: a new mine

Hours left = ore under the drills (mean of `look_patch_richness` on a few of their tiles x tile count) / (electric drills x 30 + big drills x 75) / 60; mining productivity does not change the drain, speed modules raise it.
Other ores, drain a minute (electric; big): uranium 15; 37.5. Scrap 60; 150. Tungsten: big only, 15. Use the same hours rule on every mine.
Check once an hour and on any idle furnace. Under 6 h: start the next mine now (clear, power, belt or rail), say so on the board.
Under 2 h and no new ore: all ore goes to foundries (1 ore = 2.25 plates, in furnaces 1); cut the furnace feed (playbook nauvis-metal).
Keep 500 calcite on the planet whenever a foundry casts; request it before it is under 500.
Never remove or move a drill before its replacement mines onto the belt.

Big drills first: bring them in the bag (`big_drills_missing` says how many).

1. `build_mine` with `dry_run` true on the new patch (ore, a point on it, the side the ore leaves to); gather what `missing` names.
2. `build_mine`. Call it again until `wrong` names nothing but power.
3. `route_belt` from its `output` to the array.
4. Power: join the mine's poles to the network, then `build_mine` once more: `wrong` empty.
5. Laser turrets with power beside the mine (before laser-turret: gun turrets).

No iron plate: read ore a minute and ore left before anything else. Foundries without molten iron and 0 ore mean the field; ore on the belt and melters waiting mean furnaces eat it first (give foundries priority) or calcite is 0.

## Nauvis ore out of reach: import
- Ship by weight, one rocket each: steel-plate 400 (= 2000 iron plates, best), iron-plate 1000, processing-unit 300 and
  low-density-structure 200 (rocket parts). Never gears for science: they cannot become plates, and recycling gives back
  a quarter.
- `ship_request` with `from` and a count in multiples of a rocket, `silo_auto` on there, `platform_go`; down by one
  standing `pad_request`. Steel goes straight to rails and furnaces: smelt none from imported iron.
