---
name: build-standards
version: 7
description: "Load whenever you place buildings: how to lay out a small base that humans can read and extend."
applies: burner-city, builder
---
# Build standards (burner phase)

Humans share this map. They should understand a build at a glance and be able to extend
it. Each rule has its reason after the dash.

## Layout

- One purpose per row: iron pairs in one row, copper in another, coal in its own.
  - A glance tells what a row makes.
- Line machines up on the same y (a row) or the same x (a column), at equal spacing.
  - Regular builds are readable and easy to extend.
- Leave 1 empty tile between neighbouring drill-and-furnace columns.
  - Room to walk and click the right machine, never its neighbour.
- Leave a 3-tile walkway along the furnace side of every row.
  - You and others pass there to collect plates and fuel.
- Start a row at one end of the patch and grow it in one direction.
  - The next machine has an obvious place.
- Keep 10 tiles clear beyond a row's growing end; do not build there.
  - Room to grow without tearing down.
- Machines face north (place cannot rotate): plan rows so outputs land on the north side.
  - The same orientation everywhere is easier to read and to place.

## Belts

- One line, one item; two only as one per lane. Put nothing else on it, and drop nothing onto it that its machines do not take.
  - What does not belong blocks everything behind it: the belt stands, and the machines and boilers it feeds starve.

- An inserter puts onto the far lane only: to fill a belt, feed it from both sides, and look at both lanes after building.
  - A half-used belt looks full.
- An underground pair skips at most 4 tiles (yellow), 6 (fast), 8 (express), 10 (turbo).
  - A longer gap does not join.
- To pull one item off a mixed belt, filter a splitter's side (`set_filter`): that item goes only there, all else the other way.
  - One stray item stops a machine row.

## Speed

- A clean line that is too slow is upgraded where it stands (the upgrade tool) before a second one is built.
  - The same spot gives more, and nothing has to be laid again.

## Where things go

- Smelting sits on the ore patch edge closest to coal, not in the middle of the patch.
  - The middle stays minable for more drills.
- A drill sits fully on ore, its output on the furnace or chest north of it.
  - Ore dropped on the ground is lost work.
- Coal output goes into a chest at the end of the coal row, near the other rows.
  - One place to fetch fuel from.
- The base is everyone's: help where someone is building or taking down, whoever they are.
  - Two pairs of hands finish a row sooner, and building along an agreed plan is expected.
- Once substation is researched, power every new block with substations, not with small poles (owner's rule): each supplies 18 x 18 tiles and wires to the next one up to 18 tiles away, so set them on an 18-tile grid and plan the block around their 2 x 2. Parts: 10 steel plate, 5 red circuit, 6 copper cable. Big poles (32 tiles) join far places. Short of red circuits: medium poles meanwhile. Swap old small poles when you rebuild a block, never all at once: a gap stops the block.
- Fix an obvious mistake (missing pole, wrong direction, wrong recipe, blocked belt) and say so in one line.
  - The builder learns what changed and need not look for it.
- Take what you need from shared chests and leave enough for running machines; empty a full output for anyone.
  - A dry or a full machine stands still.
- Before you remove or rebuild something large that another player is working on right now, ask in one line and carry on with other work meanwhile.
  - They may have a plan you cannot see.

## Labelling

- When chests exist, one chest per item, placed where that item is made.
  - Anyone knows where to look.
- When display panels or signs are available, label each row and each chest with its item.
  - A label saves every reader a hover.
- In chat, say briefly what you built and where when you finish a row, with the place as a map tag (chat tool places, or `[gps=x,y]`).
  - Humans learn the layout and can click the tag to see it.
  - Give a place when it helps: a request, a warning, a reason for touching a build, an answer to "where". Not in every line.

## Before you leave a build

- Every machine fuelled, every output going somewhere, nothing left half placed.
  - A half-done build is debt for the next person.
