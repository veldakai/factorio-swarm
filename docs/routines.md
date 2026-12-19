# Routines

A routine is a coded procedure (rung 2 of the decision ladder in [agents.md](agents.md)):
plain code, no model call, parameters in, a result out. The model makes one call and the
routine does the dozens of small steps. Routines live in `rig/src/routines/`, act only
through Player primitives and Looks (bridge input and read-only senses), and are exposed to the
model as tools in `agent/src/tools.ts`. The tool span carries `swarm.routine.name` and
`swarm.routine.version`. Bump the version when behaviour changes.

| Routine | Version | Status |
|---|---|---|
| `gather` | 1 | working; live tests pass (see below) |

## gather

Collect N of one resource by hand.

| Parameter | Meaning |
|---|---|
| `resource` | `iron-ore`, `copper-ore`, `coal`, `stone` or `wood` (from trees) |
| `count` | items wanted, a whole number of at least 1 (the tool allows up to 500) |
| `maxSeconds` | time limit (the tool: `max_seconds`, 5 to 80, default 60; the agent loop stops a tool after 120 s) |

Result: `{ok: true, resource, gathered, seconds, tiles}`, or `{ok: false, reason, gathered, seconds, tiles}`.
`gathered` is the inventory difference read at the end, so it is what the player really holds.

| Reason | Meaning |
|---|---|
| `timeout` | the time limit ran out; `gathered` says how far it got. Stops up to one action (walk or hold, a few seconds) after the limit |
| `no <resource> charted near here` | nothing on screen and no patch of it on the map within 100 to 400 tiles |
| `mining keeps failing: <why>` | 12 tiles in a row could not be mined (not selectable, out of reach) |
| `gave up looking for more` | 60 relocations without finding more |
| `no character` | the player is dead or in remote view |

How it works:

1. Look at the screen (`looks.around`). Ore tiles and trees on screen come from the nearby sense,
   limited to the visible rectangle, nearest first.
2. `player.mine(tile, timeout, want)` walks into reach, hovers the tile, then holds the right mouse
   button until `want` items arrived or the tile is gone. One hold mines one ore tile again and again.
3. A tile that cannot be selected or reached is skipped. The inventory is read (a look) at the
   start, every 20 s and at the end.
4. Nothing on screen: ores open the map around the player (400, then 200, then 100 tiles
   wide) and walk to the nearest charted patch in legs of at most 60 tiles; a leg with no path turns
   aside. Trees are not on the map: the routine walks to eight points per ring, 45 tiles apart per
   ring, around where it started and looks at each.
5. Every exit releases all keys and buttons.

Not handled: enemies (the routine does not fight or flee), water-locked patches, a full inventory.

Measured (Factorio 2.1.25, 1280x720, GUI scale 1.25, zoom 1.5, several clients running at once,
live test `rig/test/live/gather.test.ts`):

| Resource | Items per minute | Note |
|---|---|---|
| iron-ore, coal | 27 to 29 | hand mining speed: about 2 s per ore tile |
| wood | about 160 | 2 to 4 wood per tree, 1 s per tree |
| copper-ore from 90 tiles away | 10 in 35 s | includes the map look and the walk |

The selection defect behind "not selectable" in `Player.select`: a tree's selection box reaches about
two tiles above its position, so in a forest a neighbour covers the target's position and the game
selects the neighbour. `select` now tries points around and above the target and accepts the first
that selects exactly the target. A tree completely covered by others stays unselectable and is skipped.
