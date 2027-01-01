---
name: vulcanus-base
version: 14
description: "Load when you stand on Vulcanus, or pack for it: the order of the first base there with base_layout, what is done by hand, plastic (a small group or a block of 60 to 180 a minute), structures and rocket fuel from Vulcanus coal, where not to build (demolishers, lava), and where the cargo lists are."
applies: starter-base-60, builder
---
# The first base on Vulcanus (2.1.28)
`base_layout` builds a base that was tested by script; do not design your own first. With `group` "" it lists, on any planet, the `cargo` of each trip, the stages, their groups, parts and what the bag lacks. Pack exactly that `cargo`: trip 1 carries you to the first ten packs. It builds only on Vulcanus.
## One group
1. `find` true near where you want it: up to three places, outside the claims of others, with the reason. Take one where all groups of that anchor fit; a note says where to search on.
2. `board_claim_area` round the place before you build, so that no teammate builds there: tiles from the anchor, x -12 to 12, y -23 to 9 at the geyser (stages A and B), x -17 to 26, y -20 to 10 at the block, x -2 to 8, y -2 to 7 at a mine, x -6 to 16, y -19 to 12 at the chemistry, x -8 to 10, y -3 to 19 at a cell of stage G. A claim ends after 5 minutes without work in it: claim again when you come back from gathering.
3. The same group at that place, `dry_run` true: what is in the way, what is missing.
4. `dry_run` false: it builds what the bag has parts for. Do what `next` says, then the same call again; x 0, y 0 is the place it has, also after a restart in the middle of a call.
5. Do the hand work that `next` names. Lay its `lines` with `route_belt` and `route_pipe`, the ends exactly as given. Carry a big pole for every 25 tiles: with them it joins a group to the network. `stage` with `group` "" checks the whole stage: do its `next` until it is finished. Vulcanus needs its own mall (playbook mall), fed from the block's chests.
## Hand work: rocks, ash trees, calcite
- `gather` collects them in bulk: resource "calcite", "rock" (volcanic rocks: tungsten ore, iron and copper ore, stone) or "ash-tree" (2 carbon each). Call it again until the bag has the carbon and ore of the table below.
- It finds rocks and ash trees on the screen and on the charted map. When it finds none: walk on 100 tiles over free land, which charts more, then `gather` again there.
- Never `mine` an ashland-lichen-tree-flaming: it leaves a fire that spreads and kills. `gather` leaves them out. When something burns near you, walk away from it first. Gather before you build, `gather` keeps out of the demolisher areas by itself (10 tiles off); rocks inside the place of a group are mined by `base_layout` itself.
## What unlocks what
No packs are needed; each act opens the next. Big or huge rock mined: carbon, tungsten carbide. Calcite mined: steam from acid, so **mine one calcite before `power`**. One tungsten carbide made: the foundry and all lava and casting recipes. One foundry: the big mining drill. One big drill, made in a foundry: tungsten plates. One tungsten plate: metallurgic science.
## Order
| Stage | Groups at one anchor | By hand before and between |
| --- | --- | --- |
| before A | | for one foundry 25 ash trees (50 carbon), 20 rocks (100 tungsten ore, iron and copper ore, stone), 60 calcite; for all four 105 trees, 70 rocks, 150 calcite. Then stone furnaces on solid fuel: iron, copper, bricks |
| A power | `power` at a geyser, then `power-engines` (steam engines: turbines are not researched; `choice` in the list says which) | craft the parts; 50 calcite into the chest. Three engines start the workshop, seven carry stage C |
| B foundries | `workshop`, `concrete-by-hand`, `foundry-shop`, same geyser | ore, carbon and one lubricant barrel in; after the first carbide call `workshop` again: it sets the recipe foundry. Bricks and iron ore make concrete, then refined concrete. The first foundry goes into the shop and makes the others |
| C first packs | `first-packs` at the block | 5 calcite into each lava foundry, take their stone out; one big drill, then plates, then packs |
| C metal | `calcite-mine` on calcite; `iron`, then `copper`; trip 2 | 20 calcite until its belt runs; three efficiency modules in each foundry |
| D plastic, structures | see below, `silo-feed` last | 150 circuits from the ship or Nauvis; the rest from the block |
| E way home | as listed | a rocket silo, trip 3 |
| F science | as listed | needs tungsten ore from demolisher land |
| G plastic block | see below | power to spare; nothing of stage D |

- Take up the assembler that made the first foundry before the second barrel goes in: it swallows the lubricant of the shop.
- Three lines keep C alive: calcite in, lava in, **stone out into the lava**. When the stone stands still, both lava foundries stop.
- A machine takes only part of a big load (86 of 200 ore): load in parts. One with full output is no lack: take plates and stone out and craft what is missing. Until the block's belts run, a fast-inserter and a chest at the output of each foundry do it. Modules made: speed into the short machine (foundry 4 slots); robots: requester chests end the carrying (playbooks automation, robots).
- Science that runs alone, per 60 packs a minute, no modules: 15 big drills on tungsten, 240 coal a minute, 60 acid a second, 2 pack and 3 plate foundries, 2 assembling-machine-3 on carbide, 2 chemical plants on carbon, 2 copper and 1 iron lava foundries. 1 lava foundry feeds 3.75 casting ones, 1 calcite makes 56 plates: 500 calcite in the chest at power. Once turbines can be made, `power-turbines` replaces `power-engines` (3 times the power from the same acid). Ship at 1000 packs.
## Stage D: 30 plastic and 9 structures a minute, when stage C runs by itself
Parts come out of the block's chests; circuits, carbide and refined concrete are scarce. Go on only when the last column is true. For the place of step 2 call `find` true for `chem-power` with x, y on the west side of the block, near it; its three groups stand before any line. Lay each belt with `undergrounds` true, and `join` and `end_direction` as its line says. The route tools keep off the ground of groups at places you have used; when there is no other way, the first answer names the group and nothing is built: the same call again lays it there.
| | Group | Take along | Look at, before you go on |
| --- | --- | --- | --- |
| 1 | `calcite-more` at the mine of stage C; `calcite-tap`, `structures` at the block | 4 electric drills, 1 foundry, 17 pipes, 6 pipe-to-ground, 2 inserters, 1 fast, 11 belts, 3 poles, 1 steel chest | molten iron and copper in the foundry; 5 plastic by hand make one structure |
| 2 | `chem-power`, `plastic`, for rockets `rocket-fuel`: one place, towards the coal | 2 refineries, 6 chemical plants, 4 steam engines, 1 assembler, 49 pipes, 12 pipe-to-ground, 30 belts, 4 inserters, 3 fast, 7 poles, 1 steel chest | all three are finished |
| 3 | the lines for calcite and plastic | 150 belts, 4 underground | calcite on the east side of the chemistry's belt |
| 4 | `coal-mine`, then the line for coal | 8 electric drills, 2 poles, 200 belts, 10 underground | `route_belt` warns that this belt carries calcite: here that is meant, the same call again. Coal lies on the west side: never swap the two |
| 5 | `acid` at a geyser, then its pipe. One of 335 % is enough, 279 % gave 26 plastic; for more a second one (x, y of another place), its pipe to beside a straight pipe or corner of the first | 1 pumpjack, 1 pole, 20 pipes, 40 pipe-to-ground | acid in the first plant, then steam, then both refineries work |
| 6 | `silo-feed` at the silo of stage E | 3 steel chests, 3 inserters, 1 pole | one kind in each chest; carry structures (chest at the foundry) and rocket fuel (chest east of its assembler) there |
- Power lost: stop building and mend it first (`fix_power`). Acid or another fluid in a wrong pipe: `mine` that pipe and everything it filled, then build them again; it does not leave by itself.
## Stage G: a plastic block, 60 a minute for each of up to three cells
A place of its own: leave the plastic of stage D as it is. All parts can be made on Vulcanus, but the substation's 5 advanced circuits need plastic first (stage D or the ship). Every line comes in or leaves at the north end of the first cell.
1. First cell: `find` for `plastic-cell-1` on free ground between coal and geysers; take a place where the next two "fit beside it too". Then `cell-coal-1`, `cell-calcite`, `cell-acid-1`, and the `lines`: coal, calcite (`undergrounds` true: it crosses the coal line, refused without), acid, plastic. In all 2 refineries, 5 chemical plants, 1 substation, 18 electric drills, 1 pumpjack for each geyser.
2. Acid runs short first: 435 % of geysers for each cell. Add `cell-acid-2` to 5, each pipe to beside a pipe of the first line. A pumpjack of the base that stands full has acid to spare: lead a pipe from its line instead.
3. More: `cell-coal-2` and more acid, then `plastic-cell-2`; `find` with x 0, y 0 names the place that meets the one before, there no line is to lay. The third the same way. 3 MW for each cell: no spare power, build that first.
## The land
- Nothing goes under lava: an underground belt or pipe across it stays unconnected, without a message. The route tools go round.
- A pipe that touches another joins it: keep lava, acid and molten metal a tile apart. Cliffs cannot be blown up yet. Rocks and chimneys are mined, and big rocks give tungsten ore: take them.
## Demolishers
- Never build in the area of a living demolisher, not one pole or belt tile: it comes within minutes and destroys the whole group, also what stands outside. `look_map` names the areas in its picture (demolisher_areas). All build tools refuse a place in one and name the nearest free ground; `route_belt` and `route_pipe` go round.
- `walk_to` may cross an area and keeps 25 tiles off the demolisher itself. Refused because one is near: wait a minute, it moves on.
- They stay in their area while nobody shoots at them; no shots with a few turrets, one heals 2400 a second. You want its land free (tungsten ore in the ground, a line that has to cross): `kill_demolisher` with x, y there and dry_run true says the size, the turrets and rounds and what your bag lacks. With 100 gun turrets and 800 piercing magazines, after damage 5 and shooting speed 4, dry_run false does it all.
- Stopped by an order or a chat line, or its time over: you stand about 50 tiles off the block. When the result says a bait lies in the area, go no nearer, and come back to it soon: the same call goes on. Turrets left after a kill are picked up by the same call too.
- It fights small ones only (never a medium or big one; lasers and fire do nothing to any), one area for each call. Do nothing else beside that area meanwhile, keep teammates 100 tiles off, repair and make the lost turrets (up to a third) again before the next one. No biters live here: turrets are for this fight only.
