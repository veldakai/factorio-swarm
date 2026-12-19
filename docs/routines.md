# Routines

A routine is a coded procedure (rung 2 of the decision ladder in [agents.md](agents.md)):
plain code, no model call, parameters in, a result out. The model makes one call and the
routine does the dozens of small steps. Routines live in `rig/src/routines/`, act only
through Player primitives and Looks (bridge input and read-only senses), and are exposed to the
model as tools in `agent/src/tools.ts`. The tool span carries `swarm.routine.name` and
`swarm.routine.version`. Bump the version when behaviour changes.

| Routine | Version | Status |
|---|---|---|
| `gather` | 2 | working; live tests pass on a peaceful map (see below) |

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
| `inventory full` | the main inventory cannot take one more of the item (checked at the start and whenever a hold gains nothing) |
| `patch exhausted` | everything in the patch was mined and no other patch of it is charted near |
| `tile blocked by <entity>` | the cursor selects a building (a chest) instead of the ore; those tiles are skipped |
| `another player is standing on the tile` | the cursor selects a character instead of the ore |
| `a window is open and would not close` | a GUI stayed open after the first look (which closes it) |
| `no <resource> charted near here` | nothing on screen and no patch of it on the map within 100 to 400 tiles |
| `mining keeps failing: <why>` | 12 tiles in a row could not be mined (not selectable, out of reach) |
| `gave up looking for more`, `no more trees found` | 150 relocations without finding more |
| `no character` | the player is dead or in remote view (also when a sense reports it) |
| `error: <message>` | any other error from a sense or primitive; keys and buttons are still released |

The routine never throws for game situations or bridge errors: it returns the reason and what was gathered.

How it works:

1. Look at the screen (`looks.around`; it also closes any open window or map). `around` gives the
   ore patches and the viewport rectangle; single ore tiles and trees come from the nearby sense, kept
   to that rectangle, so it knows only what a viewer sees on screen. Each tile is then hovered before
   it is mined (the visible gesture); nothing beyond the screen is read, except the charted patches on
   the map, which are read with the map open and panned there (`looks.map`).
2. `player.mine(tile, timeout, want)` walks into reach, hovers the tile, then holds the right mouse
   button until `want` items arrived or the tile is gone. One hold mines one ore tile again and again.
3. A tile that cannot be selected or reached is skipped. The inventory is read (a look) at the
   start, every 20 s and at the end.
4. Nothing on screen: ores open the map around the player (400, then 200, then 100 tiles
   wide) and walk to the nearest charted patch in legs of at most 60 tiles; a leg with no path turns
   aside. Trees are not on the map: the routine sweeps square rings around where it started, about one
   screen height apart, and looks again after each leg of about one screen width.
5. Every exit releases all keys and buttons.

Not handled: enemies (the routine does not fight or flee), water-locked patches.

Measured (Factorio 2.1.25, 1280x720, GUI scale 1.25, zoom 1.5, several clients running at once,
live test `rig/test/live/gather.test.ts`, run on a server created with the peaceful map files, `swarm server create NAME --map-gen-settings eval/maps/eval-gen.json --map-settings eval/maps/eval-settings.json`):

| Resource | Items per minute | Note |
|---|---|---|
| iron-ore, coal | 27 to 29 | hand mining speed: about 2 s per ore tile |
| wood, natural forest | 110 to 150 | 20 wood in 9 to 12 s; 4 wood per tree, about 1 s per tree, trees a few tiles apart |
| wood, sparse country (3 or fewer trees within 40 tiles) | 0 to 5 | 8 wood in 104 s on one run, 0 in 120 s on another from the same spot: it is walking and searching. Dead desert trees give 2 wood |
| copper-ore from 90 tiles away | 10 in 35 s | includes the map look and the walk |

The selection defect behind "not selectable" in `Player.select`: a tree's selection box reaches about
two tiles above its position, so in a forest a neighbour covers the target's position and the game
selects the neighbour. `select` now tries points around and above the target and accepts the first
that selects exactly the target. A tree completely covered by others stays unselectable and is skipped.
