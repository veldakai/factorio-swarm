---
name: build-standards
version: 10
description: "Load whenever you place buildings: rows, belts, power, what to check before leaving."
short: whenever you place buildings
applies: burner-city, builder
---
# Build standards

## Before placing
- A list of buildings: `build_plan` (up to 60 in a call) with `dry_run` true first; it names what blocks and a start that fits. "Blocked or out of reach" means water or something on the spot.
- Out of your reach but within 55 tiles of a working roboport (each side): `robot_build` instead of walking.
- `place` takes `direction` (the side a drill drops on); inserters take `carries`.
- Smelt at the patch edge nearest coal. A drill's whole footprint is on ore, and it drops into a belt, furnace or chest.
- Building or scaling for a rate: `plan_rate` first, with `machine` set to your assembler tier; build its counts, not a guess.

## Layout
- One purpose per row; machines in line at equal spacing; grow one way from one end of the patch.
- Hand-placed burner rows: 1 free tile between columns, a 3-tile walkway. Standard layouts (smelting array, mall cell): copy exactly, no extra gaps. Keep free ground where the row grows.

## Belts and inserters
- One item a belt, or one a lane; nothing else on it. A chest or hub that feeds a line: filter its inserter (`set_filter`), one stray item stops every machine behind it.
- Inserters drop on the far lane; a side-load fills the near lane only; never side-load into an underground's mouth. Look at both lanes after building.
- Underground gap at most 4 (yellow), 6 (fast), 8 (express), 10 (turbo).
- To pull one item off a mixed belt, filter a splitter's side (`set_filter`): that item goes only there, all else the other way.

## Power
- With `substation` researched, power new blocks on an 18-tile substation grid (owner); swap old poles only when a block is rebuilt. Short of red circuits: medium poles meanwhile.

## Before you leave
- Every machine fed and powered, every output has a taker, nothing half placed; `look_at` one of each.
- Finished a row: say what and where in chat, with a map tag (`[gps=x,y]`). Give a place only when it helps.
