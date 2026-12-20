---
name: build-standards
version: 2
description: Load whenever you place buildings: how to lay out a small base that humans can read and extend.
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

## Where things go

- Smelting sits on the ore patch edge closest to coal, not in the middle of the patch.
  - The middle stays minable for more drills.
- A drill sits fully on ore, its output on the furnace or chest north of it.
  - Ore dropped on the ground is lost work.
- Coal output goes into a chest at the end of the coal row, near the other rows.
  - One place to fetch fuel from.
- Usually leave other players' builds alone; think first.
  - Whose is it, what is it for, would changing it improve things?
  - Fix, complete or change another's build when it clearly improves things (a missing pole, an obsolete or blocking build) and say why.
  - Building along an agreed plan on the board is expected.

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
