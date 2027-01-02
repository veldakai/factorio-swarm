---
name: nauvis-metal
version: 1
description: "Load when Nauvis ore runs short or more iron or copper plate is wanted there: ore through foundries with calcite, ratios per 1000 plate a minute, calcite by ship, big drills on the patch."
short: Nauvis ore runs short or more plates are wanted there
applies: starter-base-60, builder
---
# Nauvis metal through foundries

1 ore gives 2.25 plates in foundries (2.76 with 4 productivity-module in each), 1 in a furnace.
No recipe here was measured by us; the numbers are the game's (2.1.28) and arithmetic.

| Recipe (foundry) | In | Out before bonus |
|-|-|-|
| iron-ore-melting / copper-ore-melting | 50 ore, 1 calcite, 32 s | 500 molten-iron / molten-copper |
| casting-iron / casting-copper | 20 molten, 3.2 s | 2 plates |
| casting-steel | 30 molten-iron, 3.2 s | 1 steel-plate |

A foundry: speed 4, +50 % productivity built in, 4 module slots, 2.5 MW. Molten metal goes by pipe only.

| For 1000 plate a minute | ore/min | calcite/min | machines | power |
|-|-|-|-|-|
| foundries, no modules | 445 | 9 | 2 melting, 5 casting | 18 MW |
| foundries, 4 productivity-module each | 365 | 7.3 | 2 melting, 6 casting (5 give 996) | 52 MW |
| electric furnaces, no modules | 1000 | 0 | 27 | 5 MW |
| stone furnaces | 1000 | 0 | 54 | coal: 146/min |

## When it pays
- Whenever a patch is short or the next one is far: it more than halves the ore used.
- It needs foundries (made only on Vulcanus, then shipped), calcite and power. Short of power: no modules first.
- A rich patch, cheap power and no calcite supply: electric furnaces are enough.
- Never let furnaces upstream take the ore the melting foundries wait for.

## Calcite
- Mined only on Vulcanus (or from oxide asteroids by `advanced-oxide-asteroid-crushing`). It comes by platform,
  500 a rocket (2 kg each): 55 minutes of 1000 plate without modules.
- Keep 500 on Nauvis: `pad_request` on the landing pad, `ship_request` and `platform_go` for the ship. Read it with
  `ship_status`.

## Build it
1. Foundries by belt: ore in one side, calcite on a second lane; `set_recipe` on each.
2. Molten from melting to casting by `route_pipe` with fluid "molten-iron" (or "molten-copper"), one pipe for each metal.
3. `insert_into` productivity-module (4 per foundry) once power carries it.
4. Look at the far end: last casting foundry working, plates on the belt.

## The patch: big drills
- Owner's rule: big-mining-drill first (13x13 mining area, 150 ore/min, takes only 50 % from the ground). `build_mine`;
  about 3 big drills feed 1000 plate a minute with modules (13 electric).
- Check the 13x13 for a second ore. Never take up a drill before its replacement mines.

## Ore-hours
Hours left = ore under the drills / (electric x 30 + big x 75) / 60; `build_mine` with `dry_run` true gives it for a
new mine, `look_patch_richness` reads a tile. Under 6 h: open the next patch now.
At 1000 iron plate a minute through modules, big drills drain about 11,000 ore an hour: 6 h is about 66,000.
