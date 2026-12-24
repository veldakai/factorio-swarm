---
name: vulcanus-base
version: 5
description: Load when you stand on Vulcanus, or pack for it: the order of the first base there with base_layout, what is done by hand, where not to build (demolishers, lava), and where the cargo lists are.
applies: starter-base-60, builder
---
# The first base on Vulcanus (2.1.28)
`base_layout` builds a base that was tested by script; do not design your own first. With `group` "" it lists, on any planet, the `cargo` of each trip, the stages, their groups, parts and what the bag lacks. Pack exactly that `cargo`: trip 1 carries you to the first ten packs. It builds only on Vulcanus.

## One group
1. `find` true near where you want it: up to three places, outside the claims of others, with the reason. Take one where all groups of that anchor fit; a note says where to search on.
2. `board_claim_area` round the place before you build, so that no teammate builds there: tiles from the anchor, x -12 to 12, y -23 to 9 at the geyser (stages A and B), x -17 to 26, y -20 to 10 at the block, x -2 to 8, y -2 to 7 at a mine. A claim ends after 5 minutes without work in it: claim again when you come back from gathering.
3. The same group at that place, `dry_run` true: what is in the way, what is missing.
4. `dry_run` false: it builds what the bag has parts for. Do what `next` says, then the same call again; x 0, y 0 is the place it has, also after a restart in the middle of a call.
5. Do the hand work that `next` names. Join its `lines` with `route_belt` and `route_pipe`.

## Hand work: rocks, ash trees, calcite
- `gather` collects them in bulk: resource "calcite", "rock" (volcanic rocks: tungsten ore, iron and copper ore, stone) or "ash-tree" (2 carbon each). Call it again until the bag has the carbon and ore of the table below.
- It finds rocks and ash trees on the screen and on the charted map. When it finds none: walk on 100 tiles over free land, which charts more, then `gather` again there.
- Never `mine` an ashland-lichen-tree-flaming: it leaves a fire that spreads and kills. `gather` leaves them out. When something burns near you, walk away from it first.
- Gather before you build, `gather` keeps out of the demolisher areas by itself (10 tiles off); rocks inside the place of a group are mined by `base_layout` itself.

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
| D science | as listed | needs tungsten ore from demolisher land |
| E way home | as listed | a rocket silo, trip 3 |

- A machine takes only part of a big load (86 of 200 ore): load in parts.
- Take up the assembler that made the first foundry before the second barrel goes in: it swallows the lubricant of the shop.
- Three lines keep C alive: calcite in, lava in, **stone out into the lava**. When the stone stands still, both lava foundries stop.
- A machine with full output is no lack: take plates and stone out and craft what is missing. Until the block's belts run, a fast-inserter and a chest at the output of each foundry do it.

## The land
- Nothing goes under lava: an underground belt or pipe across it stays unconnected, without a message. The route tools go round.
- A pipe that touches another joins it: keep lava, acid and molten metal a tile apart.
- Cliffs cannot be blown up yet. Rocks and chimneys are mined, and big rocks give tungsten ore: take them.

## Demolishers
- Never build in the area of a living demolisher, not one pole or belt tile: it comes within minutes and destroys the whole group, also what stands outside. `look_map` names the areas in its picture (demolisher_areas). All build tools refuse a place in one and name the nearest free ground; `route_belt` and `route_pipe` go round.
- `walk_to` may cross an area and keeps 25 tiles off the demolisher itself. Refused because one is near: wait a minute, it moves on.
- They stay in their area while nobody shoots at them. Do not shoot at one with a few turrets: it heals 2400 a second. One small demolisher took 100 turrets side by side with 8 piercing magazines each, and bullet damage 5.
- No biters live here; turrets are for that fight only.
