# Routines

A routine is a coded procedure (rung 2 of the decision ladder in [agents.md](agents.md)):
plain code, no model call, parameters in, a result out. The model makes one call and the
routine does the dozens of small steps. Routines live in `rig/src/routines/`, act only
through Player primitives and Looks (bridge input and read-only senses), and are exposed to the
model as tools in `agent/src/tools.ts`. The tool span carries `swarm.routine.name` and
`swarm.routine.version`. Bump the version when behaviour changes.

| Routine | Version | Status |
|---|---|---|
| `gather` | 9 | working; calcite, rocks and ash trees live tested on Vulcanus, yumako trees and jellystems on Gleba (see below); the older live tests pass on a peaceful map with version 6, except two whose expectations are older than the up-front refusal and the early end without trees |
| `build_plan` | 4 | working; live tests pass (see below); the warning about poles is unit tested only |
| `build_layout` | 4 | robots and hand; unit tests and lab runs (see below) |
| `upgrade` | 1 | working; unit and one live test pass (see below) |
| `route_belt` | 8 | working; unit and live tests pass (see below) |
| `long_belt` | 4 | working; unit tests pass and live runs over 1000 tiles of natural ground (see [long_belt](#long_belt)) |
| `route_pipe` | 8 | working; unit and live tests pass (see below) |
| `build_smelter` | 3 | working; unit and live tests pass (see below) |
| `build_mine` | 4 | working with electric drills (unit and one live test); big drills: unit tests only, not yet built in a game (see below) |
| `move_drills` | 2 | working (`build_mine` with `move_empty`); unit and live tests pass on Nauvis and Vulcanus (2.1.28); see [move_drills](#move_drills) |
| `build_assemblers` | 3 | working; unit and live tests pass (see below) |
| `coal_feed` | 3 | working; unit and live tests pass (see below) |
| `power` | 6 | continues a plant the agent knows of or sees (see below); live run recorded below; stopping and continuing it is live-tested |
| `clear_nest` | 15 | working until a big biter, a medium or a big spitter is seen, for a nest of at most 5 spawners and 5 small worms, 8 of both together, up to 4 spawners and 6 small worms, 10 together, with 20 turrets, or up to 5 spawners, 4 small and 2 medium worms, 11 together, with the parts for medium worms; refuses bigger ones, see [clear_nest](#clear_nest) |
| `repair_area` | 1 | working for turrets and belts, with an attack stopping it (live tested, peaceful otherwise); see [repair_area](#repair_area) |
| `launch_rocket` | 5 | working: a rocket from parts and starter pack to a platform in orbit, and cargo of one or several kinds to a platform by name; stands by for the rocket; says when the silo loads by itself (live tested, 2.1.28); see [launch_rocket](#launch_rocket) |
| `orbital_drop` | 2 | working: items from a platform's hub into its orbital drop slots, a cargo pod brings them to the planet (live tested, 2.1.28); see [orbital_drop](#orbital_drop) |
| `board_platform` | 2 | working: the agent rides a rocket up to a platform in orbit, its bag goes into a chest (live tested, 2.1.28); see [board_platform](#board_platform) |
| `drop_to_planet` | 1 | working: from a platform down to the planet it stands over, Nauvis and Vulcanus (live tested, 2.1.28); see [drop_to_planet](#drop_to_planet) |
| `pad_request` | 2 | working: a standing request on a cargo landing pad, delivered by the platforms in orbit (live tested, 2.1.28); see [pad_request](#pad_request) |
| `ship_wait` | 1 | working: reads a platform's flight plan and sets, adds or removes one wait condition (run on a copy of the live save, 2.1.28); see [ship_wait](#ship_wait) |
| `ship_request` | 1 | working: a standing request in a platform's hub with its planet, count and smallest load, filled by robots and rockets with nobody acting (live tested, 2.1.28); see [ship_request](#ship_request) |
| `silo_auto` | 1 | working: the silo's box for automatic requests (live tested, 2.1.28); see [silo_auto](#silo_auto) |
| `chest_request` | 2 | working (live tested, 2.1.28) for requester chests: a request with the tick for buffer chests, and the tick alone on all chests round a place. Buffer chests and the filter of a storage chest: unit tested; see [Robots](#robots) |
| `bag_request` | 1 | working: personal logistic requests of the own character, a coded set for every agent, tools that let robots bring what they lack (live tested, 2.1.28); see [bag_request](#bag_request) |
| `mall_cell` | 3 | working (live tested, 2.1.28): cells of the robot-fed mall by an imported blueprint string, further ones beside the first, with place and poles. Recipes with one fluid: live checked in a lab (`agent/test/live/mall-fluid.test.ts`); see [mall_cell](#mall_cell) |
| `robot_build` | 1 | working: a row of turrets and poles, belts, inserters and a machine with its recipe drawn from the map and built by robots (live tested, 2.1.28); see [robot_build](#robot_build) |
| `laser_strike` | 2 | a nest beside a roboport falls block by block to lasers that robots place. Version 1 (strike, take_back) was live tested on 2.1.28; power first, creep and outpost are proven against a fake map only; see [laser_strike](#laser_strike) |
| `artillery_aim` | 1 | working: shells by hand at a charted place, only from guns covered by turrets; see `rig/src/routines/artillery-aim.ts` |
| `artillery_auto` | 2 | working: the "Auto targeting" box of one artillery turret, from the map (live tested, 2.1.28); see [artillery_auto](#artillery_auto) |
| `turret_targets` | 1 | working: the target priority list of turrets and the box to ignore unlisted targets, on a platform or the ground (run on a copy of the live save, 2.1.28); see [turret_targets](#turret_targets) |
| `remove_ghosts` | 1 | ghosts of a given-up place taken off the map from afar, nothing that stands marked; see [remove_ghosts](#remove_ghosts) |
| `robot_remove` | 1 | standing things taken down or turned by robots, from the map; see [robot_remove](#robot_remove) |
| `platform_build` | 6 | working: whole ships by layout name, foundation, entities, direction, recipe and inserter filters as ghosts on a platform in remote view, upgrades, modules, removal (live tested, 2.1.28); see [platform_build](#platform_build) |
| `platform_go` | 23 | working: flight plan, check before a departure, start and pause of a space platform (live tested, 2.1.28, without asteroids). The ship ledger and the gates on every turret, free hub slots, rockets and railgun rounds are unit tested only (their reactor and landing pad reads: sense smoke on a copy of the play save, 1 Jan 2027); see [platform_go](#platform_go) |
| `ship_status` | 1 | unit tested only: the ship ledger of a platform, changes nothing; see [Ship ledger](#ship-ledger) |
| `base_layout` | 5 | working: stages A, B, the iron half of C and the plastic block G of the Vulcanus base built live (2.1.28); see [base_layout](#base_layout) |
| `drive_to` | 1 | working: a car to a far place and back with cargo, over the known map (live tested, 2.1.28), a tank on one trip of 265 tiles; see [drive_to](#drive_to) |
| `tank_nest` | 1 | working on small nests on natural ground (live tested, 2.1.28); see [tank_nest](#tank_nest) |
| `kill_demolisher` | 1 | working against a small demolisher with 100 gun turrets, damage 5 and shooting speed 4 (live tested, 2.1.28); medium and big ones are refused; see [kill_demolisher](#kill_demolisher) |
| `fix_power` | 3 | working for a gap in the pole line, an empty boiler and a steam plant without water (live tested); the other causes, and a grid without a steam plant, are unit tested only (see below) |

## gather

Collect N of one resource by hand, or mine N rocks, ash trees or plants of Gleba.

| Parameter | Meaning |
|---|---|
| `resource` | `iron-ore`, `copper-ore`, `coal`, `stone`, `calcite`, `wood` (from trees), `rock`, `ash-tree`, `yumako-tree` or `jellystem` |
| `count` | items wanted, for `rock`, `ash-tree`, `yumako-tree` and `jellystem` the number of them; a whole number of at least 1 (the tool allows up to 500) |
| `maxSeconds` | upper limit of one call (the tool: `max_seconds`, 5 to 180, default 180). The call's own time limit is lower: 2 s per ore, coal or stone (0.25 s per wood; for rocks, ash trees and plants the slowest kind's mining time and 2 s of walking) times the count, plus 15 s margin, plus the time spent walking so far |

A count that cannot be mined by hand in `maxSeconds` is refused before anything is done (`ok: false`, the reason names the
largest count that fits). Fastest hand speed: 2 s per ore, coal or stone, 0.25 s per wood (a tree takes 1 s and gives 4), walking not counted.

`rock` and `ash-tree`:

| | `rock` | `ash-tree` |
|---|---|---|
| What counts | minable rocks of the running game: every one with the word `rock` in its name (`big-rock`, `huge-volcanic-rock-hot`, ...). Not chimneys, ruins or corpses | trees that give carbon (`ashland-lichen-tree`). Not `ashland-lichen-tree-flaming`: mined, it leaves a fire that spreads from tree to tree and killed the character in the lab. Do not `mine` one by name either |
| Mining time by hand | big 4 s, huge 6 s | 1 s |
| One gives | Vulcanus, big: 5 to 9 iron ore, 3 to 7 copper ore, 2 to 12 stone, 2 to 8 tungsten ore; huge: 9 to 27, 6 to 18, 6 to 18, 3 to 15. Nauvis: stone, a huge one coal too | 2 carbon |
| Result | `gathered` is the number of rocks, `gained` the items by name | the same |

`yumako-tree` and `jellystem` (Gleba only):

| | |
|---|---|
| One gives | 50 yumako or 50 jellynut, mined in about 1 s by hand |
| Taken | only fully grown ones (`grown` 100). A young one gives little or nothing and is left to grow, also when it stands nearer |
| Only young ones on screen and on the charted land within 200 tiles | it stops without searching on foot: `no grown yumako-tree near here: ...` with how many and the most grown one |
| Fewer gathered than asked | `not_grown` lists the young ones seen on screen, the most grown first, at most 5 |
| Another plant covers the one aimed at | a grown one of the same name under the cursor is taken instead. Anything else, a young one too, is not mined |

The tool `mine` takes the one plant whose place was given and no other, and says `grown_percent`.

Names, mining times and items are read from the prototypes of the running game, as is whether the planet's map generation
places them. Where none grow the call is refused at once: `wood` on Vulcanus names `ash-tree`. Nothing in the area of a living
demolisher or within 10 tiles of one is taken, see [Demolisher areas](#demolisher-areas).

Result: `{ok: true, resource, gathered, seconds, tiles}`, or `{ok: false, reason, gathered, seconds, tiles}`.
When the time limit ends the call with part of the amount, the result is still ok and adds `missing` and `next`
("call gather again for the missing N"). A time limit with nothing mined is a failure.
`gathered` is the inventory difference read at the end, so it is what the player really holds.
A chat line from another player ends the call within about a second, also in the middle of a hold: the result is ok with
`interrupted: "chat"`, `missing` and `next`, and the model's next step sees both. Not a failure. See
[Stopping a call](#stopping-a-call) and [Chat interrupts](#chat-interrupts).

| Reason | Meaning |
|---|---|
| `timeout: nothing was mined ...` | the time limit ran out with nothing gathered (no way to the ore, or none reachable in time). Stops up to one action (walk or hold, a few seconds) after the limit |
| `inventory full` | the main inventory cannot take one more of the item (read slot by slot; checked at the start and whenever a hold gains nothing) |
| `patch exhausted` | everything in the patch was mined and no other patch of it is charted near |
| `tile blocked by <entity>` | the cursor selects a building (a chest) instead of the ore; those tiles are skipped |
| `another player is standing on the tile` | the cursor selects a character instead of the ore |
| `a window is open and would not close` | a GUI stayed open after the first look (which closes it) |
| `no <resource> charted near here` | nothing on screen and no patch of it on the map within 100 to 400 tiles |
| `mining keeps failing: <why>` | 12 tiles in a row could not be mined (not selectable, out of reach) |
| `gave up looking for more`, `no more trees found` | 150 relocations without finding more |
| `not started` or `stopped`: the nearest is N tiles away | a charted patch or group of trees more than 100 tiles from where the call began: nothing is walked; the answer names place, distance and walking time (`far`), and a chest the agent saw with coal, solid fuel or poles. `walk_to` there, then call again |
| `no <resource> to gather safely near here` | what was near lies in reach of a known nest or worm, or only past one (the rule of the ghosts and losses); the text says to `walk_to` a source farther from the nests or take from a chest. The same holds for the filler's gather job and for `refuel_round`'s hand mining. A patch's middle and a turned walk leg are checked too |
| `no grown yumako-tree near here: ...`, `no more grown ...` | only young plants are left; the same for `jellystem`. Gather again later, or `walk_to` other ones |
| `no trees in view: ...` | no tree on screen, on the map or around: the text says to `walk_to` 100 tiles or more away and call again, or to take wood or poles from a chest |
| `no rocks in view`, `no ash trees in view` | the same for these |
| `no more rocks on the map near here` | the charted map shows no further one; `gathered` and `gained` say what was mined |
| `no wood on <planet>`, `no rocks on <planet>`, `no ash trees on <planet>`, `no yumako trees on <planet>`, `no jellystems on <planet>` | none grow there: refused before a step is taken |
| `could not read which trees there are: <message>` (or rocks) | the read of the prototypes failed; nothing was done |
| `no trees in view: ...` again | A call for the same (wood, rocks, ash trees) within 120 s of game time and 30 tiles of the last `no trees in view` fails at once with the same text, without searching. The memory lives in the process |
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
   aside. A patch is walked to at the near edge of its box, and from there to its middle.
   With no tree or rock in view the map is opened for green dots (trees) or brown ones (rocks); with none there the routine
   sweeps square rings around where it started, up to 100 tiles out, about one screen height apart,
   and looks again after each leg of about one screen width. With known nests (this agent's looks
   and the team's list) nothing near one is taken, and each walk goes whole, round them, as in
   `walk_to`.
5. Every exit releases all keys and buttons.

Not handled: enemies not seen as nests (the routine does not fight or flee; a threat that stops it ends the call as
interrupted), water-locked patches.
A body walled in by buildings: `walk_to` answers with the one piece to pick up, step past and put back, or says there is none ([environment](environment.md)).

Measured (Factorio 2.1.25, 1280x720, GUI scale 1.25, zoom 1.5, several clients running at once,
live test `rig/test/live/gather.test.ts`, run on a server created with the peaceful map files, `swarm server create NAME --map-gen-settings eval/maps/eval-gen.json --map-settings eval/maps/eval-settings.json`):

| Resource | Items per minute | Note |
|---|---|---|
| iron-ore, coal | 27 to 29 | hand mining speed: about 2 s per ore tile |
| wood, natural forest | 110 to 150 | 20 wood in 9 to 12 s; 4 wood per tree, about 1 s per tree, trees a few tiles apart |
| wood, sparse country (3 or fewer trees within 40 tiles) | 0 to 5 | 8 wood in 104 s on one run, 0 in 120 s on another from the same spot: it is walking and searching. Dead desert trees give 2 wood |
| copper-ore from 90 tiles away | 10 in 35 s | includes the map look and the walk |

On Vulcanus (`agent/test/live/gather-vulcanus.test.ts`, two seeds, no steel axe, from the middle of the starting area; the first seed's 25 trees were
taken before the flaming ones were left out):

| Asked | Seconds | Gained |
|---|---|---|
| 20 `rock` | 141, 149 (174 where 20 had been taken before) | 155 to 175 stone, 177 to 241 iron ore, 125 to 145 copper ore, 134 to 143 tungsten ore |
| 25 `ash-tree` | 58, 54 | 50 carbon, no damage taken in the second |
| 60 `calcite`, with the walk to the patch | 132, 142 | 60 calcite |

The selection defect behind "not selectable" in `Player.select`: a tree's selection box reaches about
two tiles above its position, so in a forest a neighbour covers the target's position and the game
selects the neighbour. `select` now tries points around and above the target and accepts the first
that selects exactly the target. A tree completely covered by others stays unselectable and is skipped.

## power

Steam power for one building (a lab), from an offshore pump on a shore. Tool: `setup_power`. Working: one call from 30 tiles away ends with a working engine (below). It continues what stands: call it again after a partial result or a restart. The plant is read only from the screen (a read hitting its limit counts only what the screen shows); the narrow probes that are not screen-bounded are the lab lookup at the lab's own remembered position and the placement probes at shore spots and along the pole path to the lab, which match the green or red ghost a player sees while holding the item.

| Parameter | Meaning |
|---|---|
| `consumer` | name and position of the building to power |
| `engines` | 1 or 2 steam engines (the tool builds 1) |
| `fuel` | item and count for the boiler, default 10 coal (the whole stack in the bag goes in) |
| `maxSeconds` | time limit for the whole call, walks and waits included (the tool uses 170: 40 s of it may go to hand-crafting) |
| `lookShore` | the shore search (`Looks.shoreNearest`), given by the tool: used when no shore on screen has a way on foot; asked near the consumer |
| `reach` | tiles to walk to a tile, or null (the walk's path planner): a shore whose stand tile has no way is never chosen |

Pre: a character; offshore-pump, boiler, steam-engine, small-electric-pole (4 or more asked for, the path decides) and, if you have it, coal for the boiler (missing coal never stops the build). Water: on screen, or charted within 150 tiles of the consumer (the shore search below, then it walks to the stand tile, at most twice). A shore in view or found is used only when the planner finds a way to a stand tile. Already powered consumer: nothing is built, nothing changes, result ok with a note saying so.

| Step | What it does |
|---|---|
| 1 Look | Only what the agent knows or sees, in this order: (a) pumps, boilers and engines it remembers (`placed` records and hover looks; the tool passes them as `remembered`): it walks to each, nearest the consumer first, unless the screen shows it; (b) what the screen shows where it stands; (c) pumps the map look of the shore search showed (when it returns them). At the pump it reads the screen box (pumps, boilers, engines apart from poles and pipes; a read that hits its limit of 50 or 300 stops the call, never read as "no pump"), and walks to the pump first when 14 tiles round it do not fit the screen. A plant nobody knows of is not found. A piece counts as present when its name, position (0.35 tile) and facing match a piece of a valid layout from that pump |
| 2 Craft | what the bag lacks of pump, boiler, engine, 4 poles (and pipes the layout needs) is hand-crafted with `craft` when the bag holds the parts, within 40 s; the result lists `crafted`. What cannot be crafted is reported in one `missing` line with counts and `Could not craft: ...` |
| 3 Layout | with a standing pump its spot is used. The layout that keeps most standing pieces wins; only the other pieces must be green. A pump with no fitting layout is skipped for the next known pump, then a fresh shore (not at a pump already tried); when all fail the reason names each pump and why. A stray in the way is named: `pick up the boiler at X,Y` |
| 4 Poles | standing poles joined (within wire reach) to an engine are used; only the rest of the way is new |
| 5 Build, fuel, check | places only what is missing (`placed`; what was kept is `standing`); the character only steps off the plant's tiles, `Player.place` does the standing. Puts in the coal it has, even none. With none and a dry boiler it ends ok with `powered: false` and `next`: `plant built and connected; the boiler has 0 coal: put coal in the boiler at X, Y ...`. Otherwise checks power as before |
| Does not join | a standing boiler or engine that is not part of any layout, when no piece of its kind fits, stops the call: `the boiler at X,Y facing F does not join the pump at X,Y (at X,Y facing F it would join). Pick it up (pick_up_entity) and call setup_power again`. With a fitting piece standing too, it is only a note (`unused`) |
Post (ok): the consumer's hover status is not no_power, low_power or no_fuel on two looks 1.5 s apart (sustained for that
long; the fuel lasts only as long as the coal does). Result: `{ok, placed: [{name, position, direction}], standing?, crafted?, notes?, statuses: {boiler, engine, <consumer>}, seconds, powered?: false, next?}`.

| Reason | Meaning |
|---|---|
| `missing ITEM: have N, need M. Still to craft or collect: A xN, B xM. Then call setup_power again.` | one line, every item still missing after hand-crafting, with how many more; checked before anything is built |
| `no water in view or charted near: ...` | no shore on screen with a way on foot and none found by the search; the rest of the line says which way to walk |
| `walking to the shore at x,y: ...` | the walk to the stand tile failed |
| `water in view but no free shore for a pump you can walk to` | every shore tile is red, or has no way on foot |
| `no layout fits` | at the first 6 shore spots, with 0 to 2 pipes, the boiler and engine collide with something |
| `no pole path` | poles cannot reach the consumer (blocked, or more than 14 poles) |
| `<item> at x,y: <place reason>` | a placement failed, naming what is in the way; what was placed is in `placed` and stays |
| `<item> stands at ..., not ...` | the game put an entity elsewhere than planned, so connections would not line up |
| `<item> at x,y faces A, not B` | a built piece faces another way than planned (the pump takes its facing from the shore, a steam engine counts south as north and west as east) |
| `the <consumer> is not powered (engine .., boiler .., ..)` | built but no power after the time limit |
| `out of time after N s while WHAT. Built: .. Missing: .. Call setup_power again.` | the time limit came during a walk, the build, the crafting or the checks; every walk and wait is given the time left, so the call ends near the limit. Placements stay. Every failure after a piece stands lists `Standing: ..` with positions and `Remaining: ..`, and ends `Call setup_power again: it continues from what stands.` |

How it works: shore spots are the green pump ghosts along charted water in view, nearest the consumer first. For each, the
boiler and engine positions come from the prototypes' fluid connections (pump output, boiler water side, boiler steam side,
engine end), checked green and not overlapping. Poles go greedily from the engine toward the consumer, each within wire reach
(7.4 tiles) of the one before, the last covering the consumer. Then everything is placed in the order the water flows
(each `place` turns the cursor with R and verifies the direction), the boiler is fuelled (walking back to it when the pole
line led away), and the engine, boiler and consumer are hovered and read. The routine never throws; the hand is cleared on every exit.

Measured: 6.8 s from the call to a powered lab (pump on a shore 8 tiles from the lab, two poles), seed 4242 peaceful map; 23.5 s from 30 tiles away (map look, walk, five poles, walk back to fuel).
Measured (2.1.25, background client, seed 777 peaceful map, cold and warm): `look_shore` with no arguments from 73 to 113 tiles off the nearest water: 1.3 to 1.9 s in 2 map steps (5 to 6 s in 3 steps when the shore was 115 tiles away); the spots had a way on foot (walked to). A pond walled in 14 tiles from the lab was listed "not reachable" and not chosen; `setup_power` from 56 to 76 tiles away built at the real shore with a working engine in 23.1 s and 27.5 s.
Not verified: two engines in a live game, a layout with pipes in a live game, setup_power on a west- or north-facing shore (`look_shore` and `place` were run live on all four facings; the unit tests cover the geometry).

## fix_power

Finds out why a machine has no power and mends it in one call. Tool: `fix_power {name, x, y}`.
Working: a gap in the pole line, an empty boiler and the plant called by itself, live. Unit tested only: every other row below.

1. Walks to the machine and hovers it. It has power: it says so and stops.
2. Opens the map over the machine and the nearest pump, boiler or engine the agent remembers. With none remembered, or no
   engine there: squares of half side 64, then 130 tiles.
3. Reads the rectangle the map showed (`senses.powerLines`): poles, engines with their status, boilers, and which of them
   hang on one line. Own force and charted land only.
4. Mends the first cause, then looks again. A second cause is mended in the same call (at most 6 repairs, 150 s).

| Cause | What it does |
|---|---|
| No pole reaches the machine | poles from the nearest line to it |
| The line is broken: its poles hold no engine | names the two nearest poles across the gap and the distance, puts as few poles as fit evenly into it |
| The engine hangs on no pole | poles from the engine to the line |
| The boiler has no fuel | up to 20 coal, else solid fuel or wood from the bag; not where an inserter with power feeds it from a belt, nor when the plant could not be read |
| A boiler stands the wrong way round | turns it (see the plant below) |
| No water | says why, with the tile (see the plant below) |
| No steam at an engine | follows its pipe to what makes the steam (see below) |
| No engine, or a boiler beside it that is not joined | says so and names `setup_power` |
| Boilers of the plant do not run while others do | names them and the next step |
| More machines than the engines feed | says so |

**Steam or not** is decided by the machine's own electric network, never by the planet. An engine on its line on the map shown
means steam. Else the call walks to a pole on that network, opens its electricity window and reads what that lists as
producers (`power-feed.ts`). No pole or no window: unknown, nothing is read.

| Producers listed | Answer |
|---|---|
| steam engine or turbine | steam. With no engine on the map shown it first looks at the plant from the nearest remembered boiler (walks there, fuels it). The machine still dark (not for want of coal or other items), or no boiler remembered: it reopens the map around the machine and, where other sources are shown, goes on to the non-steam answers |
| only others | the non-steam answers below |
| nothing, on no network, or unknown | the lines on the map decide: the nearer powered one |

The list is everything ever made on the network, not what feeds it now. A line cut in two, or a mined engine, leaves it all on
the larger part, and the other part starts empty (measured 2.1.28). So a listed steam engine does not stop a solar farm
from being bridged; the cause still says that steam was listed. Seen live: an engine 360 tiles off, the boiler found,
fuelled, the drill works. The stale case is unit tested only.

**No steam plant.** Where the answer is not steam, it reads the solar panels, accumulators, lightning rods and
collectors, fusion and burner generators there (`readLand`) and follows the pole lines to those, a line with accumulators
first. Unit tested only; not verified in a game.

| Cause | What it does |
|---|---|
| No pole reaches the machine | poles from the nearest line that stores power to it |
| The machine's line has no source, or no accumulator while another line has | names the two poles, the distance and what each line has, and bridges the gap |
| The line is whole | says the network has no charged accumulator, or too little power, with the counts |
| No source at all, off Nauvis | says none is known here (on Nauvis: `setup_power`) |

It lays the poles in the bag (medium, big, substation; small ones on Nauvis or with wood) and, with none, names which kinds
would do.

**The plant.** Called on a boiler, steam engine or offshore pump it looks at the plant itself (`rig/src/routines/fix-plant.ts`): it
opens the map 40 tiles round it (110 when the water comes from farther off) and reads boilers, engines, pumps and the pipe runs
(`rig/src/plant.ts`).

| Cause | How it is seen | What it does |
|---|---|---|
| Boiler surely the wrong way round | dry, its steam side joins nothing, turned by half a circle it would join a line that holds water and a standing engine that nothing else feeds, and within 6 tiles of the two there is no ghost and no noted loss of a boiler, engine, pipe, pump or tank | turns every such boiler within 32 tiles with R, one after the other from the water on, waits up to 10 s for water; one it may not turn (a teammate's claim) is passed over and named |
| Perhaps the wrong way round | an engine with an open end stands behind it, but any of this does not hold or cannot be told, a pipe is joined to its water side, or its row faces alike and has engines | names it and the ghost or loss in the way, turns nothing |
| Gap in the pipe | the run of the boiler and the one with the pump end at one tile, or point at each other over at most 12 tiles | names the missing tiles; places nothing |
| Not joined, or no pump | no pump on its run | names the nearest pump, or that none is on the map |
| No fuel, fed by hand | empty and nothing burning; also when the inserter at its belt has no power, so that a blackout can end | up to 20 coal, 20 solid fuel, 40 wood or 5 rocket fuel from the bag (the first of these it holds), for the boiler asked about and those just turned |
| No fuel, fed from a belt | an inserter with power takes from a belt for it | waits up to 15 s, then names the belt; never by hand |
| No engine at its steam side | the steam side joins nothing | says so |
| Engine with no boiler beside it | its pipe is followed on the map shown (110 tiles when it goes on) | see the steam pipe below |

**The steam pipe.** Steam may come by pipe from a boiler farther off, a heat exchanger, or a chemical plant or other machine
with a recipe that gives steam. The pipe of the starved engine is read (`STEAM_PIPE` in `fix-plant.ts`, at most 1500 pieces), and
sources are hovered until one shows a reason, at most 8. Unit tested only; not verified in a game.

| Pipe | Answer |
|---|---|
| A source that shows a reason | its name, place and recipe, and why: no power, fuel, water or heat, or too little of an ingredient (acid, calcite) |
| A source that shows no reason | look again in half a minute, or add to it when other engines on the pipe have steam |
| Engines with steam at one look and none at the next (wet then dry between 2 reads, 3 s apart; a plant that warms up does not count) | the source is too small |
| No source, but the pipe goes on, or another engine on it has steam | follow the pipe; never a new boiler |
| No source at all | a boiler or `setup_power`; on Vulcanus the recipe `acid-neutralisation`, on a platform a heat exchanger or solar panels |

It ends ok once the engine has steam. `also` lists the other boilers within 32 tiles that do not run, and why. Live
(`agent/test/live/rebuild-direction.test.ts`, 2.1.28): four boilers turned in 3 s, a missing pipe, a missing pump, an empty boiler.

Which poles: small ones where the bag has them or wood, missing ones are made by hand. Else medium, then big ones, from the bag only. Off
Nauvis an answer never asks for small poles. (Larger kinds: unit tested only.) They are never put in front of a drill or inserter. Returns `cause`,
`did`, `placed`, `status`, and `missing` when an item lacks. A chat line, death or the time limit stops it with what was
done; the same call goes on from there. Poles and coal go through the guarded hands, so a teammate's claim holds.

Measured (2.1.28, background client, loaded machine, peaceful map; the engine 108 tiles from the drill): 20 to 27 s for a gap of
7.62 tiles (5 runs), 39 and 40 s for an empty boiler (2 runs), walks both ways included.

## upgrade

Status: working, unit and live tested (`rig/test/live/upgrade.test.ts`, game 2.1.25). Not yet seen in a session with agents.
`upgrade(hands, {item, points | area, name, count, dryRun})` (`rig/src/routines/upgrade.ts`, tool `upgrade`) swaps standing
things for a better kind: it takes the item into the hand, turns it as the old one faces and clicks the old one (fast replace).

| What | Rule |
|---|---|
| A belt line | A faster `transport-belt` with `name` `transport-belt` or empty also swaps the undergrounds and splitters of that tier, each from the bag (the robots' store is not looked at) |
| Slower left | After a run with a faster belt piece, `slower` (tool: `slower_left`) names up to 8 slower pieces in the area and on the same line up to 12 tiles past it. Short of undergrounds or splitters: `ok` false, the reason starts with them, their rate and the recipes. Unit tested only |
| Which swaps | What the game swaps by hand: same type, same `fast_replaceable_group`, same collision box (read from the prototypes) |
| Kept | Direction, recipe, contents, items on belts, connections; the old one goes into the bag |
| Refused | A lower tier (`next_upgrade` leads from the new one to the old one), and electric turned into burner; burner to electric is fine |
| Before the start | `missing` says how many are needed and how many the bag holds; it swaps as many as are carried |
| Underground belts | Both ends together (the game swaps both with one click), also an end that was not named; fewer than 2 carried or allowed by `count`: neither. A pair or lone end stays, named with the reason, when a same-direction pair of the new tier is braided with it (one end between the two) or runs around it: the upgrade would cut a belt. Unit tested only |
| Full bag | Stops before a swap whose old item has no room (the game would drop it); a last single item frees its own slot |
| Checked | Each new one stands, faces the same way, has the same recipe and underground end |
| Limits | 100 swaps a call, an area of 200 tiles a side; 4 failures in a row end the call |
| Stop | An attack or a chat line stops it; the same call again does the rest |
| Team | A teammate's machine counts as additive help: recorded on the board, allowed inside their claim |

`place` and `build_plan` with a better item on such a spot refuse and name `upgrade`.

## build_plan

Status: working, unit and live tested (`rig/test/live/build-plan.test.ts`, `agent/test/live/build-plan-tool.test.ts`).
`buildPlan(hands, {entities, anchor})` (`rig/src/routines/build-plan.ts`, tool `build_plan`) builds up to 60 entities in one
call. Code calls the same function; its result lists every entry by index.

| Step | What happens |
|---|---|
| Look | A site on the screen is read there; one off the screen is looked at on the map first |
| Check | Names, free ground, overlaps inside the plan, recipes, items in the bag. Nothing is touched yet |
| Decide | Something cannot be built: the call ends with each reason, unless `partial` is true. `dry_run` always ends here |
| Clear | Trees and rocks on the spots, at most 10; more are reported |
| Build | Stands where the nearest entry and most others are in reach, never on a belt, waits until the body is still, builds item by item with the stack kept in the hand, then sets recipes |
| Verify | Reads what stands at each entry: name, direction, underground end, recipe |

| What stands at an entry | Result |
|---|---|
| The right thing | Skipped, so the same call again finishes a plan |
| The right thing facing the wrong way | Turned with R |
| The right machine without its recipe | The recipe is set; a different recipe is reported, not changed |
| Anything else | Reported as in the way, never replaced. `move_by` names a shift of the whole plan (up to 6 tiles) that fits |

Gun turrets put down by hand (`build_plan`, so `build_ghosts` and `build_layout` too, and `place`;
`rig/src/routines/turret-load.ts`). Unit tested only. Robots building a turret ghost load nothing.

| Rule | |
|---|---|
| Order | A turret, its magazines (`insert_into`'s gesture), then the next piece |
| Magazines | 20 each, the best kind (uranium, piercing, firearm); shared down to 10 when short |
| From where | The bag and the gun's ammo slots (`insert_into` moves those out); with a gun carried 10 of each kind in the slots are not counted |
| Too few | Only as many turrets are put down as the bag loads; `turrets` says `placed and loaded 2 of 4: ...` |
| A load fails | No further turret is put down; `place` answers `not_loaded` |

Inserters at the tool surface (`build_plan` and `place`; code keeps the game's raw direction, the side picked up from):

| | |
|---|---|
| Given as | `carries`, the way the item travels. `direction` on an inserter is refused before anything is built |
| Answer, `inserters` | What each moves from and to, grouped (at most 30 are hovered) |
| Answer, `inserters_probably_wrong` | It takes from an assembler into something holding that assembler's ingredient. With the plan complete also: an empty end, or an assembler two or more inserters empty and none fills |
| Answer, `belt_gaps` | A belt of the plan begins one empty tile behind the end of a standing belt in the same line and direction |

Unit tested only; not yet run live.

`x` and `y` are centres. An even side of an entity sits on a whole number and an odd side on .5 (the prototype's tile size,
swapped when turned); a position off that grid is moved and listed in `moved` (at most 12). `direction` means what it means for `place`; it is ignored for
machines without a front (assembling machines that take no fluid, square furnaces; a recycler has one). A chemical plant is placed as asked; a machine that has a
front only with a fluid recipe (foundry, `assembling-machine-2`) gets the recipe first and is turned then. An underground belt needs `underground`: input or output. The call stops
after 5 failures in a row and when its time is up (30 s plus 2 s an entry and 4 s a recipe, at most 210 s). Inside another
agent's claim each entry is judged on its own by the help rules.

The tool (and `buildPlan` with `join: false`; the routines that lay their own joins leave it out) also refuses the whole plan,
dry run too, when a belt, underground exit or splitter of it would feed a standing belt, underground or splitter, with
`route_belt`'s wording. `join: true` allows it; `build_ghosts` passes it, the player drew the belts. Allowed without it: the
standing belt goes on the plan's line (fed from behind, or nothing else feeds it) and the belts before and after carry the same
item, or one of them is empty and nothing else feeds the standing one, so a gap is repaired as it was. A standing belt that runs
into the plan is only named, in `fed_by`. Unit tested; not run live.

`warnings` (also in a dry run) names poles that will not join: two poles of the plan, or the plan and the nearest standing pole
in view, farther apart in a straight line than the wire reaches (7.5 tiles for the small pole, read from the prototype).

Not handled: blueprints and ghosts, fuel.

Measured (Factorio 2.1.25, background client, three runs, the last on a client that had just joined):

| Plan | Time |
|---|---|
| 20 mixed entities (drill, belts, underground pair, furnaces, inserters, poles, assembler with recipe), 2 trees | 16.2, 18.7 and 21.9 s: 0.81, 0.93 and 1.09 s an entity |
| 24 belts, 35 tiles away | 18.1, 18.8 and 18.7 s, map look and walk included |

## build_layout

`buildLayout(hands, {name, from, groups, dryRun, offset})` (`rig/src/routines/build-layout.ts`, tool
`build_layout`) builds a plan file of `docs/layouts`: by construction robots (`robot_build`) where they reach, by
hand (`build_plan`) for the rest. `offset` (tool: `offset_x`, `offset_y`) moves the whole plan and its claims by whole tiles,
the same on every call; a dry run of a moved plan also lists in `failed` the places the game refuses. Unit tested only.
Lab run (2.1.28, copy of the live save, all parts in stock): 29 of 29 groups stood after 6 calls,
about 7 minutes of tool time; 85 entities by hand, 259 by robots. Not yet used in a play session.
Settings, lab run on a copy of the live save (2.1.28): the stations of `fulgora-scrap`, 32 entities by hand with 16 filters and
3 limits, in 60 s; by robots, stopped twice (once in the middle of a filter) and finished by the next call, the belts only
after the last filter; 4 requests and 2 modules of other rows. Not yet run: a whole layout with modules.

| Case | What happens |
|---|---|
| Every call | A dry run of each group first; standing entries are skipped. A look that fails twice: the group is `not_seen` and left alone |
| Robot group | Every entry in the square of a powered roboport whose network has construction robots: drawn as ghosts with direction and recipe, several groups in one `robot_build` call. The answer says `drawn`, `waits` and `network` (what the chests lack) |
| By hand | First the group with the roboport, then groups out of reach, and in robot groups every underground, splitter and boiler. All of it before the first ghost |
| Teammate's claim | A robot group with any entity on claimed ground is left alone, looked at again right before each draw: no ghosts, no hand parts. The answer lists `claimed` with group and owner. Hand groups are judged act by act by the guarded hands |
| `from` empty | Starts at the first group not standing; `groups` 0: at most 6 groups wholly by hand, every robot group |
| `from` a later group | Nothing before it is built; open settings of groups that stand before it are still set |
| A hand group fails | The call stops and names group, entries and reasons; call again. In a robot group the other groups go on |
| `dry_run` | `settings.open`, and two lists: `parts` the bag is short of (hand, and modules) and `network` (robots). Before the power stands everything may count for the bag |
| Settings of the rows (`filter`, `slots`, `modules`, `requests`; fields in `docs/layouts/README.md`) | Read all at once with the map open; what is right costs no click. The rest is set in this order right after the group stands, before the next group, with the gestures of `set_filter`, `limit_chest`, `insert_into` and `chest_request`, each from within 9 tiles, and read back. The answer has `settings`: `set`, `open` (all of the plan, also for what does not stand yet) and `not_set` (entity, setting, reason) |
| A limit, module or request cannot be set | No way there, no module in the bag, a teammate's claim: named in `not_set`, the group counts as built and the next groups go on, the next call tries again |
| A filter is not known to be right | Its group does not stand, was not seen or is claimed, the filter could not be set or read: no later group is built or drawn (but the one with the roboport). `ok: false`, the reason starts with the inserters and why |
| The settings cannot be read | None is set. `settings.not_read` and the reason say why; without filters in the plan the building goes on |
| Robot group with filters | Watched for up to 45 s; no later group is begun before it stands and its filters were set. The other settings of robot groups are set by the call that finds the group standing |
| Priming pipe | With `from` empty, left out (`left_out`) when both refineries stand and work |
| Splitter into a standing belt | The belt is taken up, the splitter set at once; on failure, stop or new order the belt is laid again. No splitter in the bag, or no free bag slot: the belt stays |
| About 7 minutes used | Nothing further is started: call again |
| Unknown name | Lists the layouts |
| Layout standing in part | `stands` and `not_standing` count each kind (a ghost and an empty place are not told apart), `stands_at` names up to 8 places of machines. With parts missing, `next_step` says to look at the ghosts first: robots may have set them |

A part removed on purpose later makes its group open again.

## A belt into the side of an underground

Only one lane of a belt gets into an underground end from the side; the other stands full. An entrance takes the lane on the half
behind it, an exit the half in front (`laneIn` in `rig/src/build.ts`; unit tested, not yet tried in the game).

| Where | What happens |
| --- | --- |
| `route_belt` (join) | never ends a run that way: it arrives another way, or says which tile to end on |
| `lay_belt` | takes the other way round the corner; if only this one is clear, lays it and returns `side_feeds` |
| `build_plan` | builds what was listed and returns `side_feeds` |
| `look_at` on a belt, `look_by_hand` | where items lie on the shut lane: names the underground's tile and the remedy |

A belt that stands full for another reason is not traced to the tile where it stops.

## route_belt

Status: working, unit and live tested (`rig/test/live/belt-route.test.ts`, also as the first action after a client
start, on three starts). `layRoute(hands, {from, to, underground})`
(`rig/src/routines/belt-route.ts`, tool `route_belt`) lays a belt that finds its own way, up to 300 tiles. `lay_belt` stays for
short straight runs, `long_belt` lays longer ones. The pure part, `routeBelt(from, to, ground, options)`, is used by other routines too.

| Step | What happens |
|---|---|
| Look | The land between the ends (16 tiles beside it, then 60 when there is no way) is opened on the map; only charted land counts |
| Path | Cheapest path: a tile costs 1, a turn 2, a tree to clear 4, an underground pair 8 |
| Check | The whole bill against the bag. Short: nothing is built, `missing` lists the rest. `dry_run` always ends here |
| Build | `buildPlan`, 60 pieces at a time, in the order the items travel |

| Rule | Why |
|---|---|
| An end within 2 tiles of the open end of a line of `base_layout`, not on it: `beside` names the right tile (`route_pipe` too) | One tile off joins nothing |
| Both end tiles must be free. A refusal names what stands there, or says that the tile is kept free in front of a belt, drill or inserter, and names the nearest free tile within 2 | Nothing is built on what stands there; a bare refusal ends an agent's tries |
| The last belt does not face a standing belt, unless `join` is true | It would feed it. With `join` it may, from the side or from behind; `joined` in the result names the belt |
| It never uses a tile twice, and no underground sits between the ends of another of its pairs on that axis | It would overwrite itself or pair wrongly. After 12 new searches it gives up with a reason |
| No belt in front of a standing belt's end, or where an inserter or drill takes or drops | The items would mix |
| An underground pair passes under at most 4 tiles, is fed from behind, and never shares its axis with a standing pair | A side feed fills one lane; a pair in between would join the wrong end |
| Nothing goes under lava, only round it (`route_pipe` too) | The game does not connect underground pieces across lava, and says nothing |

The path is remembered by its ends (also in the resume file), so the same call again finishes a run that was stopped, or mends
holes in it. When nothing of it stands any more, it plans anew.

Not handled: splitters, faster belts.
Measured (Factorio 2.1.25, background client): 69 tiles round a lake and under a belt, 65 pieces: 40.4 s, 2 turns, one pair; the
same call again 3.8 s; three belts mended 15.3 s. 200 tiles over broken ground are planned in about 10 ms.

## look_threats

Code: `agent/src/threats-tool.ts`, the read in `rig/src/threats.ts`.

| Part of the answer | What it holds |
| --- | --- |
| Nest groups | all that the map shows, and those you or the team saw before, nearest first: 24 with a line each, up to 60 more by position, then the count |
| Outside what the map showed | remembered; a group centred there with no pollution read near it is said to be unread and gets no advice |
| Gleba | each group says whether its rafts are only small; those have a line however far |

## long_belt

Status: working, unit tested on a fake world of 1100 tiles (`rig/test/unit/long-belt.test.ts`), one whole belt of 899 tiles laid live
in one of three runs with a wave of biters (table below). `layLongBelt(hands, {from, to})` (`rig/src/routines/long-belt.ts`, tool
`long_belt`) lays one belt of up to 1600 tiles in legs. The same call goes on after a stop, a death, a restart or by
another agent: it follows the belts that stand. The team's board keeps, for each pair of ends, which tiles were laid, who
is at it, where enemies stopped it and whether it is broken (`agent/src/long-ways.ts`).

| Step | What happens |
|---|---|
| Look | The whole strip between the ends is opened on the map (96 tiles beside the straight way, 288 when that has no way or the belt runs out of it) and read: land, belts, nests in sight; also the nests this client or the team has seen. A nest under fog that nobody saw is not known |
| Follow | From the first tile along the belts that stand to where they end |
| Plan | The path of `route_belt` with underground belts from there to the next loose piece of the run (a gap of at most 120 tiles, laid by calls with these ends), else to the last tile. A last belt that only faces the wrong way is turned; when the tile after it is blocked, the last 1, 2, 4 or 8 belts are turned round it. Planned in slices of 25 ms, at most 20 s in all |
| Way round | With no way in those, 512 tiles beside the straight way are looked at. A way there is cut into calls of their own (each keeps within 90 tiles of the box round its ends and is planned once to check it) and listed in `next`, with total tiles and belts. Unit tested only |
| Dry run | Ends here: tiles, needs, missing, crossings, nests and how far off (`danger` when one is within 100 tiles), minutes, the next tile |
| Ready? | Not started under half health, without a gun or with fewer than 40 magazines (100 for a belt the team was told is broken) |
| Build | Walks to the next tile, or from hole to hole, and builds 60 pieces at a time, as far as the bag reaches, for at most 420 s |
| Check | When all is built it looks and follows again: `finished` is true only when the belt was followed from the first to the last tile |

| Case | What happens |
|---|---|
| Nests | The way keeps 64 tiles from every known nest and worm, else 45, else 30, but never less than its reach (60 from a spawner or a nest of unknown kind, a worm's range and 10; `safe-route.ts`), also near the ends; `keeps_off_nests` names it. Nearer than 64 only where an end lies nearer. An end inside that reach is refused with the nest and the distance; `next` is the nearest tile within 20 out of reach with a planned way, if any. Unit tested only |
| `from` on a standing line | The run goes on from that line's far end. When no call with these ends laid it, the dry run says so (`carried_on`) with the place it would start |
| Water, cliffs | Gone round, or under when at most 4 tiles wide. With no way and water in it: how many tiles of landfill on the straight line, and whether a way was planned with them filled; a longer stretch names the reach of faster underground belts |
| Land not on the map | No way over it. When only that is missing, the reason names the first such tile |
| No way, but loose belts stand in it (nothing feeds them, no machine drops on them) | The tiles to lift (at most 60), checked by planning with them gone; the run that stands from the first tile is named |
| No way, even on the wide land | `no land way ... on the charted land`, then the narrowest water or barrier and the nest that blocks, measured from the end of the standing run; landfill or a nest is named as helping only when a way was planned so. `next` is the call to the tile reached only when it lies within 10 tiles of the wanted end |
| The planning time runs out | The reason says so and that whether there is a way is not known |
| The same refused call again | After two dry runs refused alike with both ends within 10 tiles, the next one looks at the map again; while it shows the same it gets `you asked this before:` without a search. A changed map, belt or land is searched. A call that takes up a tile the answer named, and a real call, are searched |
| An end tile that is taken | When no call below can be named, the nearest free land within 128 tiles is told; a dry run goes on to plan to it (or to the calls or the crossing for it). Else: the reason names what stands there; `next` is one planned call: the nearest free tile within 2 (2 off only with free tiles between), else it says why none is named; an end in open water: the nearest land within 20 tiles that a way arrives at. A belt on the last tile: the call that ends before it with `join` true and `end_direction`, only from behind into a belt nothing feeds or drops on; for a belt that is part of a line the reason says to check what it carries, and no call is given |
| Trees | As in `route_belt`; more than 10 on one stretch are cleared in smaller bites |
| Enemies within 40 tiles of the body (where the way passes a nest: 20 less than the way is off it, at least 15) | Stops and goes back along the belt, or any way that leads off when they stand on it, until none is within 60 tiles (at most 400 tiles or 90 s). What catches up is shot at (`fight`). Enemies up to 100 tiles off that run at the body count too |
| The call after that | Says how many were seen, where and when. For 3 minutes nobody goes to a next tile within 50 tiles of them, unless the place is in sight and empty; a way that passes them farther on goes round |
| A nest nobody knew, within 64 tiles of what is still to be laid | The team is told, and the way is planned anew |
| Chat, death, takeover | As `route_belt`: ok, `interrupted`, `next` |
| A belt of somebody else | Not taken in, whatever feeds it: only tiles laid with the same ends are. `other_lines` names one that nothing feeds within 12 tiles. A line that runs into one says where |
| Two agents, the same ends | The second call says who is at it and ends. An agent that gave no sign for 60 s (one comes every 10 s) no longer holds the way |
| Two agents | Two runs: the first ends on a middle tile with `join` true and `end_direction` towards the tile after it, the second begins on the tile after it |
| A way with set corners | There are no way points. One call for each straight leg, in the order the items go: a leg ends on the tile before the corner with `join` true and `end_direction` towards the corner, the next begins on the corner tile |
| A body caught between trees | It steps out over the belt already laid and goes on |
| Tiles destroyed later | The same call mends them. Within 200 tiles of the base they are a rebuild job like any loss. Farther out nobody is sent: the team reads one line, at most every 10 minutes, until the belt was followed from end to end again |

Live, 2026-12-24, one client on a server of its own, natural ground, 1000 tiles from end to end with 268 tiles of water on the
straight line. The belt stood after the calls below; the work stopped at four faults on the way, each mended before the
next call (caught between trees, a belt that leaves the strip, holes far apart, a biter at home by a nest that was only passed). That was version 1.

| Call | Seconds | Placed | Result |
|---|---|---|---|
| Dry run | 12 | 0 | 1269 tiles, no underground, 64 tiles off the nests seen |
| Stopped by an order | 61 | 60 | `interrupted: chat` |
| Body killed | 62 | 77 | `interrupted: died` |
| Goes on | 408 | 543 | to 512,-272; a nest came in sight and was gone round, 45 tiles off |
| Goes on | 408 | 697 | to 961,-121 |
| Goes on | 96 | 90 | `finished`: 1471 tiles, 1467 parts, none beside the run |
| One coal on the first tile | 780 of the game | | arrives on the last tile |
| 3 holes hundreds of tiles apart | 241 | 3 | `finished`; nearly all of it is walking |

Version 2, 2026-12-24 (`agent/test/live/long-belt-run.test.ts`): 600 tiles from end to end, natural ground, 37 spawners on the strip, one
client. An order at 150 parts; at 300 parts ten medium biters sent from 110 tiles off to the place where the body was. Nothing set right
from outside.

| Run | Order | Wave | End |
|---|---|---|---|
| 4 (before the last change of what counts as a wave) | ended a second later | 114 tiles back, not hurt | went round the biters, `finished` at 611 s: 899 tiles, 895 parts, none beside the run; coal arrives on the last tile |
| 5 (last version) | ended a second later | 92 tiles back, not hurt | **not finished**, 275 of 899 parts. The test had called `fight` and left the body 25 tiles from the biters, where it died between two calls |
| 6 (last version, the test only waits) | ended a second later | 115 tiles back, not hurt | **not finished**, ended after 10 min at 271 of 739 parts, not hurt |

Open: biters that settle on the end of the belt block it for good. They ate about 25 parts, and each call stops 40 tiles before them or is
refused for 3 minutes. Somebody has to kill them (`fight` asked for about 4 gun turrets), or the belt has to leave its last tiles earlier.

Ten medium biters (14 tiles a second, the body 9) that catch up kill it: a wave sent at the body itself from 70 tiles off did, before
the retreat was made faster; not tried again since. Shooting back live: against one small biter only.

Planning (made-up land of the first real way, 990,303 to 40,120, machine load 30): 0.4 s with a lake across it, 0.4 s with a band off the
map, 0.8 s with a way; no other work waits longer than about 40 ms.

On bare ground (`agent/test/live/long-belt-foes.test.ts`, last version, passes): biters 34 tiles ahead stop it, it goes 46 tiles back along the
belt; a spawner put 20 tiles beside the way is gone round at 42 tiles, and when a biter of it comes within 23 tiles it stops until that is gone.

## route_pipe

Status: working, unit and live tested (`rig/test/live/pipe-route.test.ts`). `layPipe(hands, {from, to})`
(`rig/src/routines/pipe-route.ts`, tool `route_pipe`) lays a pipe for any fluid, up to 600 tiles. Look, path, bill check,
build and the repeat call work as in `route_belt`; the same pure router is used with `pipe: true`.
A plain pipe on an end tile is joined only when it is a lone stub: empty or of the line's
fluid, and beside nothing but the line and at most one machine port that takes that fluid
(or has none set). Another pipe, pipe-to-ground, tank, pump or second port beside it is a
refusal that names it, unless `fluid` makes it part of the line (below).

With `fluid` named (optional in the routine, empty text for none in the tool; not yet run in
the game), the line is for that fluid:

| Standing thing | Treated as |
|---|---|
| Pipe, pipe-to-ground or tank holding or set to that fluid | Of the line: tapped, passed beside, ended on (a pipe-to-ground at its mouth) |
| Dry run of pipes and tanks with at least one machine port of that fluid and no port or content of another | Of the line, the same way. Not when the run goes on out of the land just looked at |
| Machine port holding or set to that fluid | Ended on, not passed beside. A start line joined to it is extended |
| Anything of another fluid, and such a port on an end tile | Foreign: never joined, never passed beside with a plain pipe |
| Any other empty piece | Of the line only when joined to the start tile, or a lone stub as above |

A refusal never says to pick up anything but a lone stub (no pipe, no machine port and no
partner underground). A refusal for an end tile gives at most one next call, with a tile
whose way was planned first; without one it only says what stands there.

| End tile | Next call |
|---|---|
| Pipe whose run has one fluid, `fluid` not given | The same ends with `fluid` |
| Lone stub of another fluid | Pick it up, then the same ends |
| Any other pipe of another line | `to_x`, `to_y` (or `from_`) of a free tile near it that nothing leads to |
| Machine with a free port, or a port that has its pipe already | That tile (with `fluid` for the pipe) |
| Belt, pole, chest and other things without fluid | A free tile beside it |

Unit tests of going on: `rig/test/unit/pipe-resume.test.ts`.

| Rule | Why |
|---|---|
| Pipe-to-ground pairs at their full reach (10 tiles end to end, read from the prototype); single pipes at both ends and at corners | Few pieces, and one can walk over it |
| No plain pipe beside anything with a fluid box, except at the two ends. A pipe-to-ground may stand there, since it joins only at its mouth | Pipes join every neighbour by themselves; so a row of foreign pipes is crossed by one pair |
| An end tile beside another fluid's pipe or port gets a pipe-to-ground, its mouth to what it joins. An end also gets one when there is no way with a single pipe there | A plain pipe would join both |
| No way: the reason names the foreign pipes near the ends, or else the tile nearest the goal that stopped the search and what stands on or beside it. Then one sentence: an end enclosed on all four sides (and by what), something wider than a pair reaches, lines of other fluids cutting the way, or "The plan cannot tell why" | So the agent knows whether another try can work. A taken end names at most one next call (above) |
| The same refusal for the same ends, fluid and `dry_run` begins "nothing changed since your last call (N s ago): the same answer." The plan still runs; kept in memory only | So an agent stops repeating a call |
| Never under a standing pipe-to-ground on the same axis | It would pair with the wrong end |
| A pair is built whole: an end whose other end could not be built is taken up again (`taken_up`). After a call that was cut off the next call does it. Only one this player placed (last user in the tooltip); a teammate's stays and is named when there is no other way | Nothing goes on from a lone end |
| Not begun when a part still to be built lies in the area of a living demolisher (`route_belt` too), also on a remembered path | Half a line up to its edge helps nobody |
| Off the ground that groups of a ready base still need (`route_belt` too): all groups at the anchors that `base_layout` remembers on this surface, those that go on from them (`beside`), and the ends of their other lines (`rig/src/routines/reserved.ts`). When there is no other way the first call (or a dry run) names the groups in `crosses` and builds nothing; the same call again goes across. That it was told is kept with the memory, over a restart too | A line used to take the ground of the next group |
| Belts are passed underground; water, cliffs and buildings are gone round or under | |
| Shallow water and wetland count as water (`route_belt` too): no pipe or belt stands there, a pair may pass over | A player walks there, but the game builds nothing |

### Building and the result (route_pipe and route_belt)

| Rule | What happens |
|---|---|
| A part within reach and on screen | Placed from where the body stands, no step (all of `build_plan`) |
| Out of reach | The body walks to any place the part can be reached from |
| A part that fails 2 times | Left out, the others are built, the result names it and why |
| A walk that times out | The other parts come first, then it is tried once more while time is left; it is left out and named when that fails too |
| Time runs out with nothing built | `timeout: nothing was built (NAME at X, Y: why)` with the last thing that stopped it |
| 10 s with no part placed and no step (1 tile) | The call ends (all of `build_plan`) |
| `ok` | True only when every part stands, or on a dry run. A stop (chat, takeover) still answers ok with `interrupted` |
| Parts missing | `ok` false; the reason says how many stand, what is missing and why; `next` when to call again |

`build_assemblers` and `build_mine` also answer `ok` false when time runs out with parts
missing. The live case of a boiler against the body at the start tile is in
`rig/test/live/pipe-route.test.ts`.

The line's fluid is that of the very machine connection an end touches (what the recipe
wants or gives there, what a drill mines), so a refinery's ports are told apart (not yet run
in the game).

Going on with a line, the world is looked at again, at the start of the call and before each part:

| Found | What the call does |
|---|---|
| A pipe, tank or machine connection on the remaining way, or leading into it | Plans a new way from the last own piece; stops and names the tile when there is none |
| A piece joined to the line that holds another fluid | Stops and names it: pick it up, then call again |
| No remembered path (reload, another agent), or `from` is a pipe of the line's fluid | Follows the line from `from` by its pipe connections and goes on from the open end nearest `to` that has a way out (up to 6 are tried); `began_at` names it |
| The line ends in a pipe-to-ground without its pair, with no way past it | Stops and names it |
| The only way leads over uncharted land | Says `not charted` and the first such tile |

A result that stops short gives the tiles left and the tile it goes on from. `dry_run` also gives `surface_tiles` (pieces
still to place) and `longest_wall` (the longest unbroken stretch of them; a player passes between pairs, at least every
11 tiles).

`from` and `to` are the free tiles beside the two fluid connections (`look_at` a machine: `fluid_connections`).
`set_recipe` works on a refinery and a chemical plant, and `build_plan` places a turned refinery
(`rig/test/live/fluid-machines.test.ts`). The result gives `needs` (pipe, pipe-to-ground),
`missing`, `iron_plates` (for all of it and for what is missing) and, once built, `from_end` and `to_end`: the fluid
boxes that end really joined and the fluid in the pipe there, read from the game.

Measured (Factorio 2.1.25, background client): 144 tiles from a pumpjack to a refinery round a lake and under a belt, 5 pipes
and 28 pipe-to-ground (215 iron plates): 55 s, plan 1.3 s. Crude arrived and the refinery made petroleum gas.

Not handled: pumps (very long lines), teeing onto a standing pipe.

## build_mine

`buildMine(hands, {ore, at, side, drills, drill})` (`rig/src/routines/mine.ts`, tool `build_mine`) builds 4 to 60 electric mining drills, or
the big ones that replace them, on an ore patch, with one output belt.

| | Electric | Big (made on Vulcanus) |
|---|---|---|
| Size, area it mines | 3x3, 5x5 | 5x5, 13x13 |
| Puts out, takes out of the ground | 30, 30 a minute | 150, 75 a minute (tungsten ore: a fifth) |
| Power | 90 kW | 300 kW |
| Rows from the belt: drills, poles | 1 to 3, 4 | 1 to 5, 6 |
| Trunks | 8 tiles apart | 12 tiles apart |
| Fill one yellow output belt | 30 | 6 |

| Which kind | |
|---|---|
| `drill` left out (tool: `auto`) | big when the bag holds enough for the whole mine, else electric; the notes and `big_drills_missing` say how many big ones are lacking. Electric too where they bring more ore than the few big ones that fit, for example beside another ore |
| `drill` given | that kind |
| Unfinished mine | the kind it was begun with, whatever is asked for. A belt with both kinds on it is left alone |
| `drills` | counts electric drills: 14 asked for are 3 big ones, 60 are 6 (the output belt carries no more) |
| Tungsten ore | big ones only |

| Part | How |
|---|---|
| Trunk belts | run toward the output side, drills on both sides without gaps, so both lanes fill |
| Amounts | up to 6 ore tiles spread over the patch are hovered on the map (no new one after 12 s); every other tile counts as the nearest of them |
| Drills | only with the ore under the area they mine and no other resource there; rows with the most ore first; a row that would run dry within 30 minutes is left out, and the result says so |
| Unfinished first | a standing mine of the same ore and output side that lacks something is completed, whatever start point or number is given: a belt under a drill, a drill beside a trunk belt (one with too little ore below it for 30 minutes, 900 or with big drills 2250, is named, not built; with electric drills one odd place is only named when no amount was read), a pole over a drill or in the pole network. The standing splitter and the north turns say how far the rows went, so a mine destroyed in an attack is rebuilt. The result's `mine` is `completed`, `same` or `new` |
| Last place of a big mine | a free place opposite the last drill is a lost drill or an odd number: the ground shows both alike. It is filled when `drills` asks for one more big drill than stands, or for more than fit on the patch; else it stays empty. `notes` says what was assumed |
| Limit | a far end with no drill, belt or joining pole left is rebuilt only by the same call in the same process (it remembers its drills) |
| Number | `drills` is the number of drills of a new mine; drills already standing on the patch are not counted. A mine with fewer drill places than asked says so first in `notes`: asked, standing, missing and why |
| Same call again | the same arguments reuse the whole plan (belts, drills, poles) while any part of it stands, or while nothing else is built on its place: nothing is moved or added, and a finished mine is only checked. The plan is remembered by the agent's process: after a restart it plans anew |
| Trees and rocks | those on or within 1.5 tiles of a part are mined first |
| Time | when it ends, the result is ok with `next`; the same call goes on |
| Poles | in a row beyond the drills, one joining pole at the far end of each trunk. Small when the bag holds enough or they can be crafted from it, else medium on the same places; with neither, the notes and the refusal name both and what they are made of (medium first on Vulcanus and Fulgora). A standing small or medium pole is kept |
| More trunks | each turns toward the first and joins it through a splitter |
| Standing parts | kept; the same call completes a half-built mine |
| Check | each drill's status as the screen shows it, where it drops, the nearest pole when unpowered, items on the output tile's lanes |

The result has `drills_placed`, `drills_already_there`, and `ore_total` with `estimated_hours` (estimates from the
hovered tiles). It does not connect power, and one yellow output belt carries 900 ore a minute, 450 a lane. Tool options: `ore`, `x`, `y`,
`output_side`, `drills`, `drill`, `dry_run`, `move_empty` (see [move_drills](#move_drills)); the routine also takes `to`, a tile the output belt is led to.

Live (`rig/test/live/mine.test.ts`, game 2.1.25, peaceful, background profile): 14 drills on a 12 x 24 patch, two trunks joined by a
splitter, 72 trees and a rock on it, powered by a fixture, ore on both lanes of the output tile (about 200 s). Completing a


## move_drills

`moveDrills(hands, {ore, at, dryRun})` (`rig/src/routines/move-drills.ts`, tool `build_mine` with `move_empty` true) takes up the
electric or big mining drills that show "no minable resources" near a point and puts them back on rich ground of the same field, on a new
belt that runs into the belt they fed. Who is told of such drills, and when: [team.md](team.md), Drills on mined-out ground.

```
D D | D D |        two drills, a gap with a pole, two drills (big drills and short wires: a pole between any two)
>>>>>>>>>>>>>>     the new belt, on to the old one
D D | D D |
```

| Part | How |
|---|---|
| Which ore | Only drills whose whole connected line of belt is known to be of `ore` alone: by what lies on the line, what its working drills dig and, on an empty line, what this agent last saw its drills dig (kept over a restart). A line with another ore on it, with several, or of an ore nobody knows is refused, the dry run too, and nothing is touched: `next` says to check what the belt feeds |
| Which drills | One call moves those of one kind on one line of belt, within 14 tiles of each other and 40 of the point; `notes` says when others wait. A drill without power shows no power, not empty ground: `fix_power` first |
| Same field | The ore within 44 tiles of the point, looked at on the map |
| Place | Each drill's whole reach (5x5, big 13x13) without another ore, and at least 60 minutes of ore. Among those the nearest to the old belt; more ore is worth a longer way up to 10 hours |
| `minutes_of_ore` | The ore in the drill's reach, what several drills reach shared out, by its use at base speed without modules (electric 30 a minute, big 75). `notes` names the places where that sharing leaves less than 60 minutes |
| Ground | Water, lava, cliffs and what stands there are built round, the row's belt passes under up to 4 tiles; areas of living demolishers are left out; trees and rocks are cleared |
| Join | `joins`: behind the first belt of the old line (both lanes), or into its side (one lane) |
| Belts, poles | Belts of the old kind, else any kind the bag has enough of. Poles the bag has enough of: medium, small, substation, big; with none, medium ones are asked for (no wood). They are led to the network the empty drills had |
| Dry run | From, each new place with `minutes_of_ore`, `needs`, `missing`. Nothing is started while something is missing |
| Stopped | The same call goes on, also after a restart of an agent that resumes (`--resume`, on with `--stay`): the plan is in its memory, and it is told once ([team.md](team.md)) |
| End | `status` by drill and `wrong`: each that does not work, and why. Modules come out with a drill and stay in the bag |
| Field used up | Nothing is touched. `next_field`: where the same ore lies next, how far, known nests within 60 tiles of the straight way |
| Not handled | Ore that needs a fluid; drills that drop into a chest or machine; burner drills |

Live (game 2.1.28, own server, background profile, peaceful; `rig/test/live/move-drills.test.ts`), a row of ten drills, 9 to 17 tiles from the ore:

| Case | Time | First coal in the chest | Key, mouse presses | Result |
|---|---|---|---|---|
| Nauvis, electric (3 runs) | 37 to 54 s | 48 to 67 s | 76 to 229, 59 to 61 | all work |
| Nauvis, a row of cliffs in the field (2 runs) | 34 to 40 s | 46 to 52 s | 64 to 132, 62 | all work, the row lies beside the cliffs |
| Vulcanus, big, lava in the field (3 runs) | 50 to 64 s | 69 to 83 s | 92 to 224, 76 | all work, the row lies beside the lava |
| Vulcanus, the ore in a living demolisher's area | 8 s | | | refused, nothing touched |
| Nauvis, field used up | 3 s | | | nothing touched, next field at 169 tiles and the nest near the way named |
| A working line of iron, its first 4 drills empty, copper nearer than iron | 30 s | | | a call for copper is refused; the call for iron moves the 4; 485 iron and no copper in the chest and on the belts 45 s later |
| Stopped with 3 of 10 drills in the bag, gone on with from the saved memory | 49 s | | | all work, none left in the bag |

Through the tool and its guards (`agent/test/live/move-empty.test.ts`): four drills in 19 to 26 s.

## build_smelter

Status: working, unit and live tested (`rig/test/live/smelter.test.ts`, `agent/test/live/smelter-tool.test.ts`).
`buildSmelter(hands, {furnaces, ore, coal})` (`rig/src/routines/smelter.ts`, tool `build_smelter`) builds a column of 4 to 24
stone furnaces that feeds itself, from the last tile of an ore belt and of a coal belt. Afterwards nobody carries ore, coal or
plates to or from it.

```
electric                        burner
>>>>>>>>>>>>>   feed belt       >>>>>>>>>>   one lane ore, one lane coal
 i  i i  i      inserters        i i ii      the middle two bring coal to the inserters below them
 FFpFFFFpFF     furnaces,        FFiCiFF     two furnaces share a chest (C)
 FF FFFF FF     poles (p)        FF   FF
 i  i i  i      inserters
 >>>>>>>>>>>>   plate belt, then inserters into chests
```

| Input | Meaning |
|---|---|
| `ore`, `coal` | the last belt tile and the way it runs, or a mining drill and the side it drops on |
| `furnaces` | 4 to 24; one makes 19 plates a minute. Up to 8 stand on one side of the feed belt, more on both |
| `inserter` | `auto` (default of the tool): electric when a pole stands within 30 tiles of the ore belt's end, else burner |
| `to` | a tile the plate belt is led to; without it the plates go into wooden chests at the column |

| Step | What happens |
|---|---|
| Look | The ground round the belt ends is opened on the map |
| Place | The nearest open ground beside the ore belt's end, or up to 20 tiles on, where the coal belt, the plate belt and the poles find a way too |
| Check | Every part against the game, the whole bill against the bag. Short: nothing is built, `missing` lists the rest. A dry run ends here |
| Build | Furnaces, poles, inserters and belts, with `buildPlan`. The tile where ore and coal meet comes last |
| Watch | Looks at the first furnace, the last one and the plates, for up to 40, 60 and 60 s, and names the first link that is broken |

Two rules of the game shape it (measured, 2.1.25). A belt fed from the side takes items only on its near lane: ore comes in from
one side, coal from the other, and an empty belt behind that tile keeps it straight. A burner inserter takes fuel only from what it carries, not from the
furnace it empties: without the second inserter that brings it coal, it stops after 7 plates.

The place is remembered by the two belt ends, so the same call again goes on where it stopped, or only looks when all of it stands.
The tool remembers every part it built and marks the furnaces and burner inserters as fed by the belt (`rig/src/fed.ts`), so
`refuel_round` and the fuel upkeep leave them alone and goals still count them. One seen without fuel for more than 2 game
minutes may be fuelled by hand, and upkeep asks for the coal belt (below); the mark ends when the machine is removed or placed anew.

Before building it refuses, and names the right tile and direction, when the given tile has no belt but one lies within 2 tiles, or
the belt goes on past it. It walks to the ends and refuses coal or plates seen on the ore belt, and anything but coal on the coal
belt.

Not handled: chests that are full (the column stops), steel furnaces, faster belts, joining a belt that already feeds something. The ore a
drill or belt brings is not measured: 24 furnaces need a full lane (7.5 a second).

Measured (Factorio 2.1.25, background client, a loaded machine), 8 furnaces, then 10 game minutes untouched:

| Kind | Parts | Build and watch | After 10 minutes |
|---|---|---|---|
| electric | 109, coal belt from 18 tiles away and poles included | 105 s | 8 of 8 working, 1504 plates in chests |
| burner | 94, coal belt included | 117 s | 8 of 8 working, 1540 plates in chests |

One run with 24 electric furnaces, ore from a mining drill and plates led to a point: 342 parts in 232 s, close to the limit of 240 s;
a slower one stops with `next` and the same call goes on. Its single drill fed only 2 of the 24 furnaces.

## build_assemblers

Status: working; unit tested, and live tested in `agent/test/live/assemblers-tool.test.ts`: gears that feed science that feeds
labs, three ingredients, chests, a longer row, and an empty chest and missing power named. Not yet live: a second science pack
joined at `second_pack`, two rows of labs, one belt that carries both ingredients.
`buildAssemblers(hands, {recipe, machines, machine, start, grows, side, sources, output})`
(`rig/src/routines/assembler-row.ts`, tool `build_assemblers`) builds a row of 1 to 12 assembling machines on one recipe.

```
 v            ingredient A, on its lane
.>>>>>>>>>>   input belt: the start is the tile where A and B meet
 ^  ii ii     input inserters, one or two a machine     (B comes from the other side)
   MMMpMMM    machines in pairs, one pole (p) for the inserters on both sides
   MMM MMM
   MMM MMM
    ii ii     output inserters
 <<<<<<<<<    output belt, runs back to the start
    i   i     only with labs: inserters and a lab for each machine;
   LLLpLLL    more labs behind these, fed by inserters from lab to lab
```

| Input | Meaning |
|---|---|
| `start`, `grows`, `side` | the first tile of the input belt, the way the row grows, and the side of the belt the machines stand on |
| `sources` | for each ingredient the last belt tile and the way it runs, or `chest`: a new chest at the start, filled by hand. The same tile for the first two: one belt that carries both |
| `output` | `belt` (ends beside the start, carry it on with `route_belt`), `chest` (one at every output inserter) or `labs` (1 to 10, at most two a machine) |
| `pole` | a standing pole to take the power from; default the nearest by the way |

| Step | What happens |
|---|---|
| Refuse | A recipe or machine that is not researched, fluids, more than 3 ingredients, inputs that do not match the recipe |
| Look | The ground round the row and the belt ends is opened on the map |
| Place | Only where the caller says. Taken ground: the reason names what is in the way and the nearest start that fits (`fits_at`). Ore is taken ground for every part but the belts: the reason names the ore |
| Check | Every part against the game, the bill against the bag. A dry run ends here |
| Claim | Only with `claim` given: the rectangle round all parts, belts and poles is asked for before the first part. A teammate holds some of it: nothing is built, the reason names them, `fits_at` a start outside it. **Not wired yet**: nothing hands the tool the team board, so in a game it claims nothing |
| Build | Poles from the network on, then the row and its belts. The start tile comes last, so nothing moves before the lanes are right |
| Watch | The first machine, the last one, two labs and the end of the output, for up to 40, 60 and 45 s. Names the first broken link: no power, no recipe, no ingredients (with the place where they stop, or the wrong item), full output |

The tool answers `running` (the machines work) and, apart from it, `output_seen` (a product was seen at the end of the belt or in the
chest). When that is false, `next` says where to look. With labs it can be false although all is well: they may take every pack.

- Three ingredients (inserters): a second belt beside the first, reached by long-handed inserters. They come with the same
  technology as assembling machine 1, so no other way is needed before it. With three belts the tool chooses which one becomes the
  second, so that they need not cross.
- The rate counts what plain inserters (0.8 items a second each, two at most) and belt lanes (450 a minute) can carry, not only
  the machines. A gear machine makes 48 a minute, a circuit or inserter machine 24, one for red science 6.
- The same call again goes on or repairs, also in a new run that remembers nothing: a belt that was only partly laid to the row is
  taken up again. The row is built before those belts.
- With more machines it makes the row longer: the end of the output belt stays where it is.
- With labs, a belt with another science pack ended at `second_pack` runs past the same labs on the free lane. After that the row
  can no longer be made longer.

A part whose click had no effect is tried once more, at most twice a call: on a loaded machine the game loses some clicks.

Measured (Factorio 2.1.28, background client, a loaded machine): 2 gear machines, 44 parts, in 86 s; fed by them, 10 machines for
red science with 10 labs, 176 parts, in 194 s, the check included. Then 5 game minutes untouched: 60.0 packs a minute made, 59.8
used in the labs. 3 machines for inserters made 79 a minute, against 72 promised.

Not handled: choosing the place by itself, an existing chest as a source, faster belts and inserters, full chests.

## coal_feed

Status: working, unit and live tested (`rig/test/live/coal-feed.test.ts`, `agent/test/live/coal-feed-tool.test.ts`).
`buildCoalFeed(hands, {boiler, patch, drills})` (`rig/src/routines/coal-feed.ts`, tool `build_coal_feed`) feeds a boiler, and up to
three more in the same row, from a coal patch for good.

```
> > > > > >  main belt, to the boilers      B B B  boiler (steam side up)
^ i ^ i ^ i  side belts and inserters       B B B
D D D D D D  burner drills, two by two        i    burner inserter
D D D D D D                                 > > >  the belt runs past the back
```

Every drill drops on its own side belt. The inserter next to it takes coal from the main belt just after that coal has joined,
and puts it back into the drill. So a drill feeds itself first and depends on no other drill. Two drills that face each other also
keep each other fuelled, but nothing leaves such a pair for a belt. Everything burns coal, so a blackout cannot stop the feed.

| Step | What happens |
|---|---|
| Look | The boiler and its row, the nearest known coal (or `patch`), the land between them on the map |
| Plan | Drills as deep inside the coal as is worth the way (amounts are not on the map), the line as in `route_belt`; its end never faces a standing belt |
| Check | The bill against the bag: `needs`, `missing`. Short: nothing is built. `dry_run` always ends here |
| Build | Drills, 3 coal in each, the belt, the boiler inserters. A newly placed burner inserter starts by itself on the first coal in its reach |
| Watch | Waits until coal lies before every boiler and each boiler holds fuel (seen once, not watched further) |
| Not there in time | Walks the line back and names the first broken link in `broken` |

| Number | Value |
|---|---|
| A boiler at full load | burns 27 coal a minute |
| A burner drill | digs 15 coal a minute and burns 2.25 |
| Drills by default | 3 for one boiler, 5 for two, 7 for three; fewer when the bag holds fewer, at least 2 |

The plan is remembered by the boiler's position (also in the resume file): the same call again finishes the feed and puts back what
is gone. A feed that ran dry needs two calls: the first names the drills or inserters without fuel, the second puts 3 coal in every
empty drill and 1 in every empty burner inserter (from the bag, after the build step) and watches the coal arrive.

Measured (Factorio 2.1.25, background client; coal 62 tiles from the boilers behind a lake and a standing belt, 5 drills, two
boilers with an engine each under a steady 1.5 MW):

| What | Result |
|---|---|
| Bill | 98 belts, 2 undergrounds, 5 drills, 7 burner inserters, 15 coal |
| Built | 135 to 142 s, coal in both boilers included |
| 30 game minutes untouched (game speed 5 and 8) | both boilers held coal and both engines worked at every minute; 1220 coal dug |
| The same call again | 20 s |
| All coal and stored energy taken away | the first call names the drills without fuel (143 s). The second gives 3 coal to each drill and 1 to each of the 7 burner inserters, and coal arrives again (125 s) |

Not handled: electric drills, joining a coal belt that stands already, steel furnaces or other users on the line, a patch that is
running out.

## fight

Defends a place against biters (`rig/src/routines/fight.ts`, tool `fight {x, y, max_seconds}`).
It walks to within 15 tiles (from over 60 tiles off first the long-walk way round
known nests and worms, the same as any journey, until 40 tiles off; not in self-defence; the
result repeats the walk's note when it passed a nest. Such a far fight attacks only what is
within 45 tiles of the place, and moving enemies within 25 tiles of the body; a nest seen on
the way is left alone and named in the result as still standing, and what stands within 20 tiles
of it is not weighed as a crowd. The screen is read all the way: an enemy, lost health, a crowd, a
worm's reach, acid or an empty gun ends the far walk at once and the table below takes over.
Before that walk and every 10 s of it, but not within 5 s of a hit there, the place is looked at on the map (`rig/src/attack-look.ts`): with
no enemy there any more, or turrets that can beat them, it ends ok where it stands;
up to 110 s of that walk come on top of `max_seconds`, after that or when the time ends
far off the result says how many tiles are left and to call `fight` again), holds the game's shoot-enemy key (Space) while enemies are on
screen, and lets go when the screen is quiet. First it zooms out with the mouse wheel until the
screen shows 28 tiles up and down (a crowd is seen before a spitter, 13 tiles, reaches); what is already on screen is shot at while it
zooms. It zooms back when it ends (the wheel has fixed steps: 1.5 comes back as 1.49). A worm
that reaches further can still hit from off the screen. The key fires at the enemy nearest to the
mouse, stays silent when that one is out of gun range, and only picks enemies about 10
tiles round the mouse (measured on 2.1.25). So the mouse is beside the body for an enemy
within 9 tiles and goes 8 tiles toward a further one (`rig/src/routines/aim.ts`).

| When | It does |
| --- | --- |
| The tool, for a place the board says is [held by turrets](team.md#a-place-held-by-turrets) | ok without a walk; on the way there it turns back |
| The tool, for a place that a worm the team knows reaches (its range plus 3 tiles) | fights from behind the nearest turret within 40 tiles that is out of that reach; none: refused, the worm is named. No walk passes through that reach either |
| The tool, without armour, under 95 % health or within a minute of a death | stands behind the turrets within 40 tiles of a place before them, also when it is quiet there. None within 40 tiles: it goes to the place itself, unless a worm reaches it |
| The tool, for a place at or before the outermost loaded turrets of a group (3 or more in all), one of them within 40 tiles of it | fights from 5 tiles behind the turret nearest to the place and closes in on nothing from there. Quiet there, but the place was not on the screen, or no enemy was seen and shots or damage within 40 tiles of it go on: it walks on to the place and fights there. Not for a place within 18 tiles of a known nest: it goes there at once (`agent/src/fight-tool.ts`; unit-tested only) |
| Enemy further than 13 tiles | walks closer, round buildings on screen, never into a worm's reach; worms are not walked up to or counted as targets |
| Not moved and no enemy hurt for 3 s | tries the east, south, west, north side of the enemy in turn; the result's `blocked` says what was in the way |
| The walk to the place does not move | goes the long way over the map, dropped as soon as an enemy shows |
| In a worm's reach, or on acid | leaves it first: behind own turrets within 40 tiles if known, else straight away from it; also in self-defence |
| On the way (over 15 tiles off), health under 50 % and falling | turns back to the nearest remembered loaded turret that is not ahead, else to where it started; ok false, `turned_back`. Crowd fall-back, shooting (8 tiles) and give-up stay on; a far fight goes back only the short way below; back and still hunted (within 25 tiles or coming nearer), it goes on to the nearest known turrets; only such an enemy delays the end, and one out of the gun's reach that has come no nearer for 5 s does not |
| Stepping back in a fight begun over 60 tiles off | at most 40 tiles from where it began, away from the enemies on screen, not into the 45 tiles of a known nest (nor nearer to one it is in), rather to the side it came from. Behind loaded turrets: the 40 tiles count to the turrets (it stands 8 tiles behind them), and turrets within 45 tiles of the place it defends are taken up to 80 tiles away (40 when hurt) and also near a nest. Nowhere to go: stands and shoots |
| End of such a fight | the result says where it stands and that a `walk_to` from there goes round known nests by itself; there is no far walk back |
| No way round the known nests and worms to a far place | does not walk there, ok false |
| Health under 45 % and falling | falls back (as from a crowd, turrets within 40 tiles); stays until 80 % or quiet; not within 15 s of another fall back |
| The place to go to is in a worm's reach | does not walk there, ok false |
| More is seen than the player takes on in the open | goes behind turrets or stays out of reach (below), also on the way and in self-defence |
| Health under 40 % | steps back, towards own turrets if some are on screen, still shooting |
| Health under 25 % | steps back further and gives up |
| Several enemies within 20 tiles | both health limits rise 5 points for each one beyond 3, up to 75 % to give up |
| No enemy on screen for 3 s | ends, ok true |
| Health lost in the last 2 s of a fight that would be ok | ok false, "your health is still dropping" |
| The board says the attack is over, still on the way | ends, ok true, "attack over" ([when](agent-runtime.md)) |
| Time over, out of ammunition, chat, death | ends, ok false with the reason; a lone small enemy within 20 tiles is named as not hit |

**Hurt from off the screen** (self-defence, `agent/src/self-defence.ts`; the screen there is at the
usual zoom, about 10 tiles up and down). Health fell in the last 2 s and nothing on the screen can
have done it (only what moves, or a worm that reaches the body, counts; a spawner does not): one look
zoomed out as in a fight. What moves there is fought at once, at that zoom; else the zoom goes back.
With nothing to fight, one step of 8 tiles. A second time while the damage goes on, it leaves the
area (at most 30 tiles, towards the nearest own turrets it knows), says so once and is not
interrupted for it again. A look at most every 10 s. A step is reported only when it was walked.
What these looks show (enemies, acid) is remembered for the death notice.

**Crowds.** At every look the fight weighs the moving enemies on screen within 40 tiles of
the body, the place or the way between (`rig/src/refuge.ts`), in small biters: small spitter
0.7, medium spitter 3, medium biter 7, big 10. Against that stands what the player takes on in
the open: 15 with a submachine gun, 8 with a pistol, times 1.2 to 3 for armour, times the share
of health under 70 %, once more for each teammate within 20 tiles. So 5 small or 2 medium biters
are fought where the body is; 3 medium are not.

| Known, when too much is seen | It does |
| --- | --- |
| Loaded gun turrets seen in the last 15 minutes, by this agent or its team, or on the screen now, within 80 tiles, not beyond the enemy | walks behind a group (first one between the enemy and the place, else the nearest), gun silent until enemies are within 3 tiles, shoots from there; ends after 8 s with none on screen |
| Those turrets cannot hold it (over 15 small biters each plus the player) | stands 70 tiles behind them instead, out of reach while they shoot; ok false, says how many turrets are missing |
| A few run after it on the way out | stops and shoots them |
| Only a teammate seen in the last minute | runs to the teammate |
| Neither | does not go in: backs off until the nearest is over 32 tiles away, shooting only within 8; ok false, says how many turrets or a second agent are missing |

Behind turrets, an enemy farther than 18 tiles from them that has not come nearer for 10 s is left
alone, and the fight ends after the 8 s above. A turret within 9 tiles with under 5 magazines is
filled to 10, the nearest first, without walking (hover to count, then fast transfer). Unit tested
only.

A turret found empty, or gone when its place is on the screen, is forgotten; that, or a way
that is blocked, makes it pick again. While running, a turret coming into sight is taken, and
acid on the straight way is walked round. During a long walk the screen is still read twice a
second. Turrets are kept in the agent's memory, so a restart does not lose them. The line of
a large attack names the nearest loaded group the agent knows, or says to bring turrets.
Small biters run 12 tiles/s and a player 9: a crowd that is already chasing cannot be outrun.

Worms are those on screen, or seen by this player before on screen or on the map (forgotten on a restart); acid is read from
the screen while health falls or a worm is in sight. The result names the worm and its reach, and
`walk_to` to a place in a known reach warns in its answer. `clear_nest` has its own rules.

It needs a gun with magazines in the ammunition slot. A gun holding fewer than 10 is loaded
from the bag (`loadGun`): before the fight when it is empty or no enemy is in the gun's range,
else at the next pause (loading under attack costs health). A gun that runs dry is loaded then,
while the bag has magazines. Once all that moved is gone from within the gun's reach, a fall
back or a give-up answers ok, with the low health named. A nest or worm too far to count that
is still on the screen is named with its place; "every enemy is dead" is said only with nothing
left there. Self-defence loads an empty gun the same way. It does not pick up armour, throw
grenades or capsules, or kite. Enemies are read by `rig/src/combat.ts` (alerts, enemies on
screen, health, gun; reads only). While the player looks elsewhere (remote view, map) it gives the
alerts, the own state and only the enemies on that screen (none on the zoomed-out chart).
At most 30 alerts are given: losses, then hits, then firing turrets. Of losses and of hits the newest
of each place of 40 tiles comes first, so that a large attack does not hide a loss elsewhere.

## Demolisher areas

A building in the area of a living demolisher (Vulcanus, red with stripes on the map) brings it within minutes and it
destroys the whole group; a body in its way dies. `rig/src/demolishers.ts` reads the areas as the map draws them:
charted land and living demolishers only, about 8 ms, kept for a minute (5 s before something is built). Nothing is asked
on Nauvis or aboard a platform, and only once on a planet without demolishers.

| Where | What happens |
|---|---|
| Every part placed by hand (`Player.place`), whichever tool asks | refused before a step is taken; the reason names the nearest free ground. A car may stand there |
| `build_plan`, `lay_belt`, `setup_power`, and all that asks what the build cursor would show (`canPlace`) | the spot counts as red, so the call ends before the first part |
| `route_belt`, `route_pipe` and the ground of `build_mine`, `build_smelter`, `build_assemblers`, `build_coal_feed` (`lookGround`) | the tiles count as taken: the way goes round, an end in an area is refused |
| The last four with their point in an area | refused before the look at the land |
| `build_ghosts` | leaves the ghosts in an area, says so (`in_demolisher_area`), and builds the others |
| `gather` | takes nothing in an area or within 10 tiles of it and walks round them. When only such things are near it fails and says to gather farther from them |
| `walk_to` and every other journey | may cross an area and says so. It is planned 32 tiles off each demolisher the player sees now; the bodies are read again every second, and one that comes within 25 tiles ends the leg and the way is planned anew, at most six times. A place within 25 tiles of a body is refused until it has moved on |
| `look_map`, `look_around` | `demolisher_areas`: rectangles of the areas in the picture, the largest first |

Fights walk their own way. `drive_to` and `upgrade` do not know the areas. A turret is a building too, so `clear_nest`
places none in an area. Proven live on Vulcanus with an area laid beside the start (`agent/test/live/demolisher-areas.test.ts`).

## kill_demolisher

Frees the area of a small demolisher on Vulcanus. `rig/src/routines/kill-demolisher.ts` (hands and eyes),
`demolisher-plan.ts` (reckoning, place, ends); tool in `agent/src/demolisher-tool.ts`. Measured fights:
[vulcanus.md](vulcanus.md#demolishers).

| Parameter | Meaning |
|---|---|
| `x`, `y` | a place in the striped land that has to become free |
| `dry_run` | true: size if seen, place of the block, and with the present research what is needed at least and what is wished for. `missing` lists what the bag lacks for the wish: turrets, magazines (also for turrets that stand empty) and a bait when none can be spared. With enough for the least it starts, and says so |

| Step | What happens |
|---|---|
| Reckoning | damage of one turret on the head from prototypes and the force's bonuses; at least so many that it dies in 1.85 s of full fire, a quarter more as the number asked for. More than 120: research first |
| Place | free ground outside the area, nearest to its border, all turrets within 25 tiles of the bait, 42 tiles from every other area, no lava, cliff, rock, ore or uncharted land beside it |
| Start | refused only when the turrets that stand full and those the bag can fill are fewer than the least |
| Search | walks through the area until the demolisher is seen (it ignores a person), up to 150 s and more than once round, because it moves; a medium or big one is refused before anything is built |
| Building | five clicks in one gesture from few stands, each turret loaded and its ammunition checked. Only turrets with all their magazines count as ready, also when no magazine is left in the bag. Those an earlier call of this process saw full count without a new look, as long as all of them stand and nobody shot. The others that stand are looked at from one place behind the block: the view is zoomed out, the cursor goes over each, and what is not full is filled. It looks for the demolisher before every five turrets that go down and before each that is loaded, and the body backs off while it is within 45 tiles of the block or the body. That wait is no standstill; after 60 s of it the least number of loaded turrets is enough |
| Hurt | below 70 % health it takes no step into the area and no turret, magazine or bait goes down: the body goes back to where it waits, rests until 90 % and goes on, within the time of the call. Before anything is built it rests where it is, when that is outside every area. Walks into the area and to the turrets are cut into legs of at most 10 tiles over the land that was read, with a look at the health before each; when that land shows no way, the walk finds its own in one piece |
| No progress | nothing put down or loaded for 30 s: with enough loaded turrets, or none left to put down, it goes on with what is loaded; else the body walks back and the reason names the last obstacle (`walk`, `click` or `hand`) |
| Bait | wooden-chest, iron-chest, pipe, furnace, belt or pole from the bag: one in each chunk of the area round the block. With none in the bag one turret is kept back for it; when that leaves too few, the call is refused and `missing` names a bait. The land is read again just before: a bait of an earlier call that still lies there is enough, also after a restart; other people's things do not count. None goes in while the demolisher is within 45 tiles: the body steps back and tries again until the time of the call is over, then the demolisher is named as the reason. A bait that does not go down is tried 3 times |
| Fight | whether the area still lives is asked every 5 s, so a kill that nobody saw counts too; the body waits about 48 tiles behind the bait and walks off when hurt or when the demolisher comes near it. Every bait eaten and it is not near: new ones go in. It was shot at, went off and healed: the block is looked at, filled up and baited again. A fight is seen by a turret that falls or by the health bar, and that shows only while the head is in sight; before that the health is not known |
| Long waits | while it waits for the demolisher or rests, one line a minute says so and why (`note`, never the chat). The tool of the agents does not pass `note` on yet, so their trace does not have these lines |
| Picking up | after a kill and 15 s for ash and cracks: the turrets, and of the baits only those the routine put down. A body below 70 % health goes back to where it waits, rests until 90 % and goes on. Each is taken up only when the cursor is seen on it. Three in a row that do not come up end it: `next` says that the bag is full, or names the turret. What is left then, or when the time is over, is picked up by the next call, also in another process: then gun turrets on the map within 150 tiles of x, y and 30 tiles off every living area |
| End | the body walks out of the area and off the block to where it waits (`you_stand_at`), whatever ended the call; only a cut (death, deadline, shutdown) leaves it where it is. Lost (none stands, or half gone and its health over half): walks 95 tiles off and says so. When a bait of its own still lies there, `next` says to stay 100 tiles off and to pick up no turrets; with none left, to pick them up only while the demolisher is not within 45 tiles. A call refused for too few turrets says the same. Not come in time: the block stays loaded, and the answer says how near the demolisher is when it is within 45 tiles of the body |

The same call again goes on where the last one ended:

| Phase | What ends the call there | What the next call does |
|---|---|---|
| Search | 150 s without seeing it, six blocked ways | searches on, from where the body is |
| Turrets, loading | 30 s without progress, the time, a chat line, an order | counts what stands, looks only at turrets it does not know, puts down and loads the rest |
| Bait | the demolisher near until the time is over, no bait left, three misses | with enough full turrets straight to the bait; a bait of its own that lies there counts |
| Waiting | the time, a chat line, an order | does not go to the block again while a bait lies and enough are full; more baits when the bag has some, then it waits on |
| Fight | killed, lost, dead | killed: picks up. Lost: needs the least number of turrets again |
| Picking up | the time, no way to the last turrets, death | picks up the rest |

What was seen full is lost with the process: then every turret that stands is looked at. Which baits are its own is kept in
the agent's memory, with the block and the area, until all is picked up. A chat line or a new order ends searching, building, resting before the fight and waiting; not
baiting, the fight or picking up. The result says when a bait lies in the area, because then the demolisher comes. All
turrets of the block, also those of an earlier call, are told to the board like those of `clear_nest`, so fallen ones are
no losses to rebuild. Unit tested against a fake world (`rig/test/unit/kill-demolisher-run.test.ts`).

## Long walks

Every walk of an agent (`walk_to`, the tools that walk first, the walks of routines) keeps clear of the
nests and worms that it or its team knows, and of the places where one of the team was killed. It says
`went round the nest at x,y to keep clear`. Known are: what the map shows, worms seen on screen, the
agent's last `look_threats` and the team's list (`nests.json`, see [team.md](team.md)). Planning is in
`rig/src/safe-route.ts`, what the team knows comes from `agent/src/walk-nests.ts`. A way round is at most
2.5 times the straight length. Water and buildings are walked round on the way. Fights begun within
60 tiles, steps out of harm and `clear_nest` walk their own way. Unit tested with the places of a session.

| Kept from | Tiles |
| --- | --- |
| A spawner | 60, the same as for rebuilding and drawn ghosts |
| A worm | its range and 10, at least 45 (its size shows only on screen) |
| A place where one of the team was killed by biters | 30 (biters notice a body from there) for half an hour, shrinking to 15, none after an hour. Not under a loaded turret of ours nor within 15 tiles of a machine of ours |

| Case | What the walk does |
| --- | --- |
| A walk up to 60 tiles | planned over what is already known, without a look at the map |
| Every part of the straight way that comes too near lies within 18 tiles of a loaded turret of ours | walks straight |
| The straight line keeps off, but the walking keys, held at once (diagonal first), would not | walks the line in legs of up to 32 tiles, halved down to 2 where the keys would still stray; says `kept to the straight line to keep clear of the nest at x,y`. The same for walks of up to 60 tiles, ways under our turrets, ways round and the plain walk after a failed way round (not the walk round water and buildings). Unit tested only |
| Start or target too near to a nest | goes round at the side only when the line goes more than 5 tiles nearer the nest than that end is |
| `walk_to` to a place too near to a nest | refused with the nest and one next step: a place out of its reach, or `clear_nest`. A repeat or an order does not change that; loaded turrets of ours over the place do |
| `take_from`, `mine` or another walking tool on the body of a dead player in reach of a nest | the same rule as `walk_to`; the refusal says what the body holds (when known), that it does not vanish and waits for turrets or the nest to be gone. Unit tested only |
| No way round, or a way point cannot be reached and the known map has no way either | stops, names the nest and what to do (`clear_nest` only while it does not refuse every nest); a `fight` ends with that reason. For a place outside every nest's reach, `walk_to` again (or the same call of a tool that walks first), or an order for the place, walks past it (a place in reach stays refused): 45 tiles off, else 25, straight only when neither has a way. It says how near it passes |
| Only the place of a death is in the way and nothing leads round | walks past it and says so |
| The way round is longer than the caller's time | goes as far as the time reaches and answers `timeout`; `walk_to` that came at least 5 tiles nearer adds that the same call goes on from there |
| A client without an agent (scripts, live tests) | keeps off what its own map shows on walks over 60 tiles; with no way round it keeps 45, else 25 tiles off; with no such way, or no time for it, it walks as usual. It says `the way passes a nest at x,y` |

**A group ahead.** While the body walks, the screen is read every 0.6 s. When enemies stronger than
the agent can beat alone in the open come into view ahead, and no loaded turret covers it, the walk ends at
once, not only when they are within 12 tiles or bite. Enemies within 18 tiles of a loaded turret on
the screen are left to that turret and do not count. Self-defence takes over (`agent/src/self-defence.ts`): it falls
back while shooting, as in the table of [fight](#fight), and also knows the loaded turrets on the team's
board. Turrets that lie past the enemy are not run to, and a crowd of medium spitters is faster than a player.

## clear_nest

Destroys a small biter nest by turret creep (`rig/src/routines/clear-nest.ts`). Parameters:
`x`, `y`, `max_seconds` (60 to 420), `dry_run`. It is for biter nests only: dry run and real run
refuse, before any walking, a nest with a spawner that is not `biter-spawner` or `spitter-spawner`. For a nest of
only `gleba-spawner-small` the refusal carries a turret-creep plan (rafts, distance, turrets and magazines needed and
held, steps) for the agent to do itself: two lines of 2 gun turrets that leapfrog, or of 4 after its own death near there
within the hour, as the walking guard asks then. Unit tested, not run live. Where no nest is left it says so (a remembered one
"is gone") and to go on with the order; a remembered one out of sight is named as still counted by the walking guard. It refuses without a loaded gun and the parts below,
and on a big worm or a nest over every size: 5 spawners, 5 small worms and 8 together; or 4 spawners, 6 small worms and
10 together; or 5 spawners, 4 small and 2 medium worms, 11 together (see [Medium worms](#medium-worms)). Without armour worn it refuses
a nest with more than 1 spawner and names the armour that can be made now with its parts, light armour too.
Once a big biter, a medium spitter or a big spitter has been seen it refuses every nest (see [Too strong an enemy](#too-strong-an-enemy)). A nest of the second size only (4 spawners and 6 worms, say) asks for 20 turrets, 1100 magazines and a
submachine gun, also when going on. These count the whole base: what is within 40 tiles of `x`, `y` and all linked to it by gaps of up to 40. Worm sizes show
only on screen, so they are checked on the way in, before anything is built. A first group of turrets goes down
outside worm range, then one turret at a time inside range of the outermost worm or spawner.

| | Small: up to 2 spawners and 3 worms | Large |
| --- | --- | --- |
| Least to carry | 4 turrets, 80 magazines | turrets: spawners + worms + 4, at least 8; magazines: 40 a spawner + 20 a worm, at least 300. 5 spawners or 4 or more worms: 12, 400 and a submachine gun. The second size: 20, 1100 and a submachine gun. `dry_run` says it as `bring` |
| First group | up to 3 turrets, 31 tiles out | up to 6 turrets loaded with 15, 52 tiles out |
| Drawing the crowd | waits for what charges | steps forward up to 7 times, never nearer than 30 tiles, and back behind the group when biters come. Before each step: below 60% health it stops and goes home |
| Going forward | one turret 18 tiles from the target | at most 8 tiles past the foremost turret, so the others cover it; 4 on a target |
| Steps back | below 40% health | below 60% health, behind the rearmost turret |
| Gives up | too hurt, out of parts, out of time | the same, or half the turrets brought are lost |

### Too strong an enemy

Every look at the screen for enemies, by any tool, keeps the kinds seen, by surface (lost when the agent restarts). A big or behemoth
biter, or a medium, big or behemoth spitter among them:

| When | What it does |
| --- | --- |
| Medium biters or spitters seen | every trip needs 400 `piercing-rounds-magazine` in bag or gun at the start; the refusal names the number, a chest the agent saw them in and what to do meanwhile. The 400 is a rule, not a measurement |
| Kept over a restart | the kinds seen, in the team's `nests.json` of that surface |
| `dry_run` | `advice`: `do not: too strong: medium-spitter seen on this map, ...` and what helps instead |
| At the start | `not started: too strong: ...`, no step is taken |
| They run at the body on the way in or on the walk home | turrets go down where it stands as soon as they are seen to come, not at 20 tiles; it goes home when they are dead |
| First seen on the way in, while baiting or in the assault | `broke off: too strong: ...`: no further turret goes at the nest; out of worm reach, behind loaded turrets while biters are within 24 tiles (at most 12 s), then home with the turrets it can fetch |

Live on 2.1.25 (version 12), heavy armour, 20 turrets, 1100 magazines (400 piercing), damage and speed research 2, starting 100 tiles
from the nest (the grown one 150). Biters as the spawners made them; at 0.6 small to big ones of both kinds, at 0.3 small and medium
biters and small spitters:

| Evolution | Nest | Big biter seen before | Result |
| --- | --- | --- | --- |
| 0.6 | 2 spawners, 1 small worm | no | turned back 3 of 3, health 250, never nearer than 56 tiles |
| 0.6 | the same, grown to 5 spawners, 3 small and 1 medium worm since the map showed it | no | turned back 3 of 3, health 250, never nearer than 59 tiles |
| 0.6 | 2 spawners, 1 small and 2 big worms | no | turned back 3 of 3, health 250, never nearer than 58 tiles |
| 0.6 | the three | yes | not started: 3 of 3, 1 of 1 (grown), 3 of 3 |
| 0.3 | 2 spawners, 1 small worm | no | cleared 3 of 3 in 97 to 116 s, no turret lost |

Not safe: a wave sent at the body from 42 tiles on the way in, evolution 0.6, the same research, one run each:

| Wave | Magazines | Result |
| --- | --- | --- |
| 6 big, 12 medium, 8 small biters | plain only | died: they arrive before three turrets are loaded |
| 1 big, 3 medium, 4 small biters | plain only | died: turrets and gun with plain magazines did not kill the big biter |
| the same, twice | 400 piercing | came home, lowest health 55, 4 turrets left standing |

Figures with big biters under the waves below are from version 10, before this limit.

### An old sight of the nest

The map keeps what was last seen; a nest grows meanwhile. A player sees at least 64 and at most 96 tiles round itself.

| When | What it does |
| --- | --- |
| `dry_run`, the nest not in sight for over 10 minutes or since an unknown time (a restart, or seen only by `look_threats`) | `sight` says how old it is and that it may have grown; `bring` and `lacking` are for the biggest size: 20 turrets, 1100 magazines of which 400 piercing, a submachine gun, heavy armour |
| 74 tiles before the nearest of it | opens the map and counts again; while a part lies under fog again every 10 tiles, at most 5 times |
| Over the sizes, or more than the kit it set out with is enough for | `broke off: the nest has grown: [at least] 5 spawners and 6 worms stand there now, the map showed 1 and 0; ...`; nothing is built, it walks back to the start, or on to 60 tiles from the nest when the start is nearer and no 3 own loaded turrets stand there |
| The map cannot be read twice | `broke off: the nest could not be counted again from near` (unit tested only) |

Getting there:

| Case | What it does |
| --- | --- |
| Over 70 tiles from the first group's place, or another nest within 45 tiles of the straight line | one search of the way over the known map, round water, walls and the other nests, then point by point; it ends 40 tiles of way short of the place. When no way keeps 45 tiles off, `broke off: no way to the nest keeps 45 tiles from the other nests` |
| Nearer | straight legs of up to 10 tiles |
| Two legs bring it less than 2 tiles nearer | legs of up to 6 tiles turned 30 and 60 degrees to both sides, then one searched way |
| Still no nearer | `broke off: did not get to the nest: stuck at x,y`, with what stands in the way; no turret is tried |

The way home and the way back to own turrets are walked the same way, off all known nests and worms (25 tiles when there
is no way with 45; the answer says so). On every walk:

| What | How |
| --- | --- |
| Looks | health, ammunition, enemies and the aim every second, beside the walk, which keeps its planned way |
| Biters within 20 tiles | it stands and shoots until they are dead (at most 12 s); 10 or more on a long walk or the way home are met behind turrets, which are picked up again. On the way back to own turrets it does not stop |
| A nest nearer than 30 tiles that was not known | a new search from there, at most 3 times a walk |
| No place 5 tiles from all it has been to for 12 s of walking, or two failed legs at one place | the walk ends as stuck |
| A failed read of the nests or a failed search | said in the answer; it walks straight only when no known nest is on the line |
| Time | `max_seconds` is for the way out and the fight. The estimated walk home, by the length of the way out (luring walks not counted), is added to it, at most 120 s; only what is over that shortens the fight |

Short legs and steps use the near planner alone, never the long way over the known map; so does
self-defence's step away. A cleared nest is dropped from the remembered nests.

The ground is judged only within 15 tiles of a turret group's place. The answer tells apart: did not get there, out
of reach, ground takes no turret. Run live once on 2.1.25: from a pocket of boilers and inserters, a lake between,
2 spawners 150 tiles away, cleared in 107 s; and with version 7: 2 spawners and a small worm 200 tiles away behind a
lake 120 tiles long, 5 biters sent on the way out and 5 on the way home, cleared and home in 194 s, standing 0.4 s
after the biters came within 20 tiles. Other nests on the way, failed reads, the stuck answer and the turned legs are
unit tested only.

Biters met on the way (counted on the zoomed-out screen):

| Seen | What it does |
| --- | --- |
| 10 or more with the nearest within 40 tiles, or any within 20, and no own loaded turret within 14 | stands a group of up to 8 (3 for fewer than 10) where it is, takes the charge behind it, then goes on by groups of 4, 10 tiles apart, picking the rear ones up |
| more than 45 | first draws them back to a loaded turret group on the way (its own, one remembered from the screen or one the map shows, within 45 tiles and not seen empty), else one it sets; steps no farther than 45 tiles from it; makes it up to 14 turrets from the bag, waits just behind its middle; too hurt, it only waits there; repeats until fewer than 30 are seen, at most 4 times |

`dry_run` adds `biters_seen` (on screen from here, zoomed out), `way` (direct or thinned first; with a
crowd `bring` is at least 14 turrets and 500 magazines) and `armour` when none is worn or the steel for heavy
armour is carried. After death the answer names where the remains lie and what was in them.

A wave on the way in, before the first group stands: biters within 20 tiles, or within 60 and coming nearer, worth more than half
of what the body stands. It stops where it is, or behind own loaded turrets it reaches first, and puts at least 4 turrets down, in a
ring round the body, 3 at a time and 5 magazines each, shooting meanwhile. When the wave is dead it rests to 80% health (at most
30 s), picks the turrets up, which another wave interrupts, and goes on. Not held, or at the 4th wave: `broke off`, and home.
Live on 2.1.25, body alone in the open, waves sent at it from 42 tiles, 20 turrets, 900 magazines, one run each unless said:

| Wave | Armour, research | Result |
| --- | --- | --- |
| 12 medium and 8 small, twice, then 7 at the nest | heavy, damage and speed 4 | cleared 3 of 3, 140 to 247 s, lowest health 103 to 123 |
| 12 medium and 8 small | none, damage and speed 2 | died: 5 turrets stood, 3 of them loaded, 3.5 s after the first look at them |
| 6 big, 17 medium and 17 small | heavy, damage and speed 4 | died: 4 turrets stood |

3 loaded turrets take about 3.5 s, and medium biters run 42 tiles in 3 s: a wave like the last two is only survived beside turrets.

No turret is put down when only the gun's 10 magazines are left. In a crowd, after 4 placements refused in a row
it shoots what is near and moves 12 tiles towards home, at most twice, then ends (unit tested only). The time limit
holds on the way in too.

A wave during the assault: biters that come at the body (within 20 tiles, or within 45 and coming nearer) and are worth more, in
small biters, than it stands with 5 more for each loaded own turret within 14 tiles. Bullet damage and shooting speed research
count: with damage 5 and speed 4 the body stands 2.3 times as much and a turret 5.8 times. It drops what it does, goes behind the
largest group of own loaded turrets it gets to before them, adds turrets from the bag when the group is too small (10 a turret,
more with research), shoots until none is within 20 tiles, fills the turrets not filled in the last minute and goes on. With no
such group, or none out of worm reach, it first walks to the nearest place no worm reaches and builds there. After 2 waves held
with no worm or spawner killed in between it stays in the assault and leaves it for a wave only below 60% health. With no turrets, or under 40% health there:
`broke off: a wave of ...`, and it walks home without fetching the turrets (unit tested only).
The research is read off the technology screen (T) before it sets out, about 2 s, at most every 10 minutes and not with biters in
sight; a failed look counts as no research and stands in the answer. Live on 2.1.25 (version 10): 6 big, 17 medium and 17 small
biters sent at the body in the assault, evolution 0.6, heavy armour, 20 turrets, 900 magazines (400 piercing), damage 5 and
speed 4, one run each:

| Nest | Wave from | Cleared in | Lowest health | Turrets back |
| --- | --- | --- | --- | --- |
| 2 spawners, 1 small worm | the side | 136 s | 247 | 20 of 20 |
| the same | home | 114 s | 250 | 20 of 20 |
| 4 spawners, 1 medium and 3 small worms | the side | 245 s | 158 | 19 of 20 |
| the same | home | 207 s | 191 | 17 of 20 |

A call that runs out of time with a biter within 24 tiles first falls back behind loaded turrets (standing
ones, or up to 8 set from the bag) and shoots until it is quiet, at most 12 s (unit tested only). It then picks up
what it can, walks home and says so; calling it again goes on with what is left.
The tool remembers a nest it began and did not clear (lost when the agent restarts). There a large nest then asks
for spawners + worms + 2 turrets (at least 6) and 40 magazines a spawner + 20 a worm (at least 80), and turrets
left standing count and are fetched; one fetched since, so no longer on the map or in view, is not counted. The first
group comes from the bag: a large nest is not started with fewer than 4 turrets carried. Unit tested only.

If no first group can be stood, it tries 60 degrees to either side, then comes back and says why
(unit tested only). A NOW order on the team board and an attack on the base do not end a call. Afterwards, cleared or
not, it walks back to where it started, shooting what follows, and keeps shooting there until no biter is within 24
tiles (at most 12 s). A chat line or low health makes it retreat; a chat line waits while a worm reaches the body or a biter is within 20
tiles, and is otherwise told when the run ends. Every way out (chat, stop, error, time over, refusal) first walks out
of the reach of every living worm plus 1 tile (at most 15 s), shooting only what bites, as shooting slows the walk. Death stops
it and the turrets stay out. The call keeps that time in hand, so the tool's deadline does not cut it off (unit tested only). A
stop from outside (shutdown) leaves 2 s, about 16 tiles: from where it builds at a medium worm it was out of reach
0.7 to 0.9 s after the stop (4 stops, live); from deeper inside a worm's reach it may not get out.

A place it cannot walk to is tried twice, then another is taken; turret spots given up, places out of worm reach that
could not be walked to and turrets that did not take magazines twice stand in the answer (unit tested only).

To see worms in time it zooms out until the screen shows 33 tiles up and down (15 wheel notches from the client's
usual zoom at 1280 x 720, still the game view, not the map) and zooms back afterwards. A screen that cannot show
that much is refused.

A behemoth worm (range 48), or a big one (38) straight above or below, can reach the body before it is on screen.
A medium worm that only comes into view on the way there is unit tested only: at 33 tiles it was on screen from the start
in the live case.

| Rule | Why |
| --- | --- |
| The mouse rests beside the body for an enemy within 9 tiles and goes toward a further one, as in `fight`. First the nearest enemy that comes at the body; with none in gun range, the furthest spawner or worm in range | The shoot key only picks enemies about 10 tiles round the mouse. When the nearest of those is out of gun range, the gun stays silent, even under biters |
| It builds and loads only from 25.6 tiles or more from every worm | A small worm reaches 25; a turret is put down from at most 8.5 tiles |
| It does not stand in acid | A puddle takes about 20 health a second and outlasts the worm |

Live on 2.1.25, client freshly started for each run, no research bonuses, submachine gun, 6 turrets, 120 magazines,
health 250, window 1280 x 720:

| Case | Result |
| --- | --- |
| 2 spawners and 3 small worms | cleared 3 of 3, 109 to 117 s, 4 or 5 turrets back, health never under 215, walked home |
| 2 spawners and a small worm 100 tiles away, light armour (version 11) | cleared 3 of 3, 127 to 130 s, all 6 turrets back, health never under 237 |
| The first case through the agent tool | cleared, 4 turrets back, health never under 173 |
| A medium worm 30 tiles north of the nest, not armed for it (version 8) | refused at the start, nothing built |
| 3 spawners in a line, 35 tiles apart, aimed at the end one | refused at the start, no step taken |
| 8 small biters set on the body as it walks home | all shot; health down to 152 |

Large nest, measured on 2.1.25: 5 spawners, 3 small worms, 45 biters (3 of them medium) 55 tiles away, research gun
turrets, physical damage 1 and 2 and shooting speed 1, evolution 0.15, submachine gun, no armour, one call of 420 s.

| Carried | Result |
| --- | --- |
| 12 turrets, 400 magazines | cleared 3 of 3, 229 to 305 s, 2 or 3 turrets lost, 131 to 147 magazines used, health never under 214 |
| 10 turrets, 300 magazines | cleared 3 of 5, 229 to 239 s, 3 or 4 lost, health never under 214; the other 2 gave up with 5 lost, 2 to 3 spawners left, unhurt |

2 spawners and 4 small worms (three in a row on the side of approach), 20 biters (3 medium), evolution 0.21, gun turrets,
physical damage 1 and 2, shooting speed 1 and 2, 12 turrets, 500 magazines, submachine gun, no armour:

| Result | Time | Turrets lost | Lowest health | Magazines used |
| --- | --- | --- | --- | --- |
| cleared 3 of 3 | 159 to 190 s | 2 or 3 | 140 (the other two runs 239 and 250) | 75 to 83 |

Other mixes of 4 or 5 worms are not measured.

The second size, measured on 2.1.25 with one agent: heavy armor, research gun turrets, physical damage 1 and 2, shooting speed
1, evolution 0.29, submachine gun, small and some medium biters and small spitters, 70 tiles away.

| Nest | Carried | Result |
| --- | --- | --- |
| 4 spawners, 6 small worms, 40 biters | 14 turrets, 900 magazines | the body died at 213 s, 13 turrets lost, 4 of 10 nests left |
| the same | 20 turrets, 1100 magazines | no death 5 of 5: the nest gone 4 times, once the last of it fell as half the turrets were lost and it broke off; 238 to 293 s, 5 to 10 turrets lost, 199 to 285 magazines used, lowest health 98 to 246 of 250 |
| 7 spawners, 3 small worms, 60 biters | 14 turrets, 900 magazines | the body died at 196 s, 8 of 10 left |
| the same | 20 turrets, 1100 magazines | the body died at 172 s, 10 of 10 left |

So 7 spawners are refused. 8 spawners, 7 worms, or two agents on one nest are not measured.

Crowd, measured on 2.1.25: the same nest with 90 biters (6 medium) spread 40 tiles towards home, 80 tiles away,
8 loaded turrets behind the body, 14 turrets and 500 magazines carried, same research, no armour.

| Case | Result |
| --- | --- |
| 90 biters | cleared 4 of 4, 293 to 333 s, 1 to 6 turrets lost, 112 to 179 magazines used, health never under 170 |
| 45 biters, 55 tiles, no base group | cleared 2 of 2, 230 and 253 s, 4 and 2 turrets lost, health never under 238 |

### Medium worms

A medium worm reaches 30 tiles and a gun turret 18, so the body builds inside its reach (25.6 tiles off).

| What | With 1 or 2 medium worms |
| --- | --- |
| To bring | 20 turrets, 900 magazines of which 400 piercing-rounds-magazine, a submachine gun, heavy armour or better worn. `dry_run` says it as `bring` and `lacking`; the same on a second call while a medium worm lives, turrets still standing there counted, and for what is left of a nest over the first two sizes (5 spawners and 4 small worms) |
| Order | the medium worm first, 6 turrets on it; piercing rounds go into the turrets while any are left |
| Steps back | below 75% health, out of every worm's reach, until 95% |
| Size seen only on arrival, not armed | `broke off: a medium-worm-turret there and you lack: ...`, nothing built |

The map shows no worm sizes. A nest of up to 11 with 5 spawners whose worms were not yet seen is therefore gone to armed for
medium worms, and judged again on screen.

Measured on 2.1.25: medium worm, 3 small worms, 4 spitter spawners, 1 biter spawner, 40 units (10 medium biters),
evolution 0.39, 87 tiles away, heavy armour, physical damage 1 and 2, shooting speed 1 and 2, 20 turrets, 400 piercing
and 500 firearm magazines.

| Result (4 runs) | Time | Turrets lost of 20 | Lowest health of 250 | Magazines used of 900 |
| --- | --- | --- | --- | --- |
| cleared 4 of 4, no death | 226 to 248 s | 3 or 4 | 212 | 128 to 143 |

A fifth run, with turrets loaded with the best magazine carried: cleared, 255 s, 3 lost, lowest 214.
Big worms, modular armour, no armour and other mixes are not measured.

5 spawners, 2 medium and 4 small worms, 40 units (10 medium biters), 100 tiles away, the rest as above:

| Run | Result | Turrets lost | Lowest health |
| --- | --- | --- | --- |
| 1 | cleared, 258 s | 2 | 130 |
| 2 | both medium worms dead, then broke off on a limit for small worms (since changed) and came home, 185 s | 5 | 134 |
| 3 | cleared, 285 s | 5 | 236 |

3 medium worms and big worms are refused.

## The coded duties

Work an agent does between model steps with no model call. `agent/src/duties.ts` says which one runs
when. Unit-tested with a simulated hour (`agent/test/unit/duty-chain.test.ts`).
Live with one agent (`agent/test/live/duty-chain.test.ts`; 2.1.25, peaceful, order open, one task of twelve minutes, background
profile), seen with an earlier version that gave them one minute in ten instead of two: a wall and a turret were mended, every duty had its turn. Not seen live: a flight, a vehicle, an attack, several agents, spent time.
Repair sees only what is on the screen: about 13 tiles to each side in the background profile.

| Order | Duty | Where |
| --- | --- | --- |
| 1 | power: the look at the power, the boilers | [refuel_round](#refuel_round) |
| 2 | gun and armour. While one is lacking or after a death: at every step, without the limits below | [Rearming](#rearming-after-a-death-the-gun-and-armour-come-first), [Armour duty](#armour-duty-nobody-goes-about-bare) |
| 3 | fuel: machines, watch round | [refuel_round](#refuel_round) |
| 4 | arms: own magazines | [Arming](#arming-from-the-teams-stocks) |
| 5 | gear, repair, belts, unclaimed items in turns: the one that waited longest goes first | [gear_up](#gear_up-submachine-gun-armour-and-its-equipment-grid), [repair_area](#repair_area), [team.md](team.md), [Unclaimed items](#unclaimed-items) |

| Question | Rule |
| --- | --- |
| How often | boilers and fuel before every model step, the look at the power between tasks only. The others at a task's first step, at every step of a wait, and once a minute inside a task |
| In a vehicle | only row 1 goes on, within 100 tiles of a loaded turret of the team: a walk leaves the vehicle behind, and only power is worth that. Farther out none begins |
| How many in one step | asked in order until one had work: it did something, or took 5 s. The next goes on at the next step. A notice (no coal, a machine that waits) is no work: it holds nobody back and is kept in the line for the model |
| Under an order of the lead | at most 2 minutes of work in ten for rows 2 to 5 together. A duty is stopped in time for that. Those of row 5 leave 10 s of it to the others. When the time is spent only row 1 runs, until time is given back |
| Power and boilers | never wait and do not count |
| A turn that finds nothing | does not count. One of a second or more with nothing to say rests: the same agent makes it again after 2 minutes, after the third in a row that found nothing after 4, then 8. Not for rows 1 and 3 |
| A flight from a crowd | always comes to its end: the time limits of the duty and of the step (90 s) stand still, and an order, a chat line or a call to a far attack waits for it. An attack on the body ends it |
| Moved more than 5 tiles | the model reads in one line where it stands now and what changed in its bag, also after a walk that was stopped, failed or had nothing to say |
| An attack, a new order, a chat line | ends the running duty at once (not a flight); no other begins. An URGENT or POWER order holds all of them back |
| An error in a duty | span `duty_error` with the duty and the text, and a warning in the log; once per kind in ten minutes. The other duties go on |
| What ran | span `duty_turns` and one log line per agent in ten minutes: `duties in 10 min: fuel 1 of 40, 5 s; ... no turn: belts`. "1 of 40": asked 40 times, had work once. It is written at the first step after the ten minutes |

Turns, the time spent and the counts live in the process: a restart starts them anew.

## The Gleba watch

No model call and no look of its own (`agent/src/gleba-watch.ts`): it goes by the 10-minute numbers the material-store watch reads every 3 minutes. The agent that read gets one job, ahead of its goal; the team sees it on the board.

| Fall, against the last look without one | Level |
| --- | --- |
| pentapod-egg made | 0 |
| nutrients used | under a quarter |

Once per fall of each row: again only after that row recovered and fell again. At the first look after a start, no eggs made is a job too when a remembered biochamber has the egg recipe. Packs are no sign: they stop whenever no ship asks.

A way on Gleba past pentapods (on screen or a known raft): `walk_to` warns, and goes with `accept_danger` true; a coded trip does not go. Only with neither armour nor ammunition, or past a group the agent died at in the last hour. Never on the way home (behind the loaded turrets), away from the group, or on a trip for armour or ammunition.

## Unclaimed items

A cargo pod from orbit lands as `cargo-pod-container` where no landing pad stands, and waits until it is emptied. The game
shows its alert "Unclaimed items waiting in drop pods" a minute after the landing. Unit-tested; not seen live yet, except
`take_from` on such a pod.

| Part | What it does |
| --- | --- |
| `glance`, `look_around` | `unclaimed`: one line for pods near each other (place, items and counts, how to take them), one for items on the ground. Pods on the screen and those the game has an alert for. What a pod holds is read by pointing at it: once, up to 4 pods a look, only with no window open, an empty hand, standing still, and no enemy on the screen or attack a moment ago. Until then the line says "not looked inside yet" |
| `look_map` | the same line for pods with an alert inside the picture |
| The duty (`agent/src/unclaimed-duty.ts`) | an agent with free hands empties the pods and puts the items away, with no model call |

| The duty | Rule |
| --- | --- |
| Which pods | on the agent's own surface, within 150 tiles of it and 100 of a chest the team knows |
| Never | near enemies: 40 tiles from one on the screen, 60 from a known nest, 10 from the area of a living demolisher; during an attack; in a teammate's claim; with fewer than 5 free bag slots; when an order or a chat line waits. The rules of the coded trips below hold too |
| How often | one trip in 10 minutes per surface for the whole team, also after a restart (it goes by the board line "Unclaimed items near ..."); one agent at a time (a board claim) |
| How long | after 4 minutes no further pod or chest is walked to. A full bag ends the taking |
| No way to a pod | nobody of the team tries it for an hour; one board line says so (after a restart it still holds, without a board it does not) |
| A take that missed | once more, only when the cursor was not on the pod (nothing was clicked) |
| Magazines | those that went into the gun's ammunition slots are named (`in_ammo_slots`) and stay there |
| Where to | the nearest chest that holds the item already; one that an inserter or loader takes from only when the item is alone in it, both as last known and as seen there right before each put (one stray magazine among packs is no stock). Else the nearest at which no inserter or drill works, looked at on the spot. No requester or buffer chest gets a new kind |
| No such chest | the items stay in the bag and the line for the model says so |
| Stopped on the way | what was taken is put away at its next turns, five at most. A restart forgets it: the items stay in the bag |

## Coded trips: records and where they may go

A coded trip is a walk made with no model call: a duty of the table above, arming before a fight, parts for a
rebuild, the line mender, the final supply. `agent/src/trips.ts` records it and decides whether it may go. Unit-tested,
also with the real Player and the run's wiring (`agent/test/unit/trips.test.ts`, `duty-chain.test.ts`). Seen live
(`agent/test/live/rearm.test.ts`): the records of arming, and a fuel trip held
back 13 tiles from an attack. Not seen live: the rule beyond the turrets, a trip turned back or ended by an order.

| Span | When | Attributes (`swarm.`) |
| --- | --- | --- |
| `coded_trip_start` | its first walk begins | `trip` (kind), `trip_reason`, `trip_from`, `trip_target` |
| `coded_trip` | it is over, also when it failed or the body died | the same (`trip_target` is the last), `trip_targets`, `trip_seconds`, `trip_ended`, `trip_result` |

| Question | Rule |
| --- | --- |
| Too far | a trip ends at most 150 tiles from where the body stood when it began, 60 while an open order names a place nearer than the trip's. A place within 30 tiles of one an open order names is the owner's call: any distance. A farther one is left to a nearer agent; with no living teammate that may go there itself (its own 150 or 60 tiles, no nest between), it is named in the prompt as "Left to you" (duties of the table only, once an hour per place). Waiting or a dark base does not lift this. One exception: a plant whose boilers run out of fuel is one agent's past these limits, but never past the boiler leash below ([agent-runtime](agent-runtime.md), "starved plant"). But work at a far place that has waited 10 minutes is served by the nearest agent asking for it that has no open order from the owner's side; with all of them under orders, after 20 minutes by the one whose order is oldest. Only agents that asked in the last 15 minutes and have a fresh position count; the board keeps the wait over a restart. Turrets a trip may not go to are left out before the turrets are ranked |
| Nests and worms | no walk into the reach of a known one (60 tiles of a spawner, 10 beyond a worm's range) unless the agent holds the combat role or a loaded turret of ours covers the place (18 tiles), and none where no way round keeps clear. Where there is a way round, the walk takes it, as `walk_to` does. Arming is not held back by these two rows. Attack calls of the board are not limited by distance in this way |
| Attack at the target or on the way | no walk whose straight way comes within 60 tiles of a place where an attack runs or ran in the last minute, whatever is carried. Known from the own alerts (a firing turret too), three or more enemies on the screen, and the team's board |
| Beyond the turrets | a walk that ends more than 6 tiles beyond the loaded turrets, or crosses such land from one group of them to another, needs all of: a gun, 60 magazines beside those it brings to turrets, heavy armour or better, and no attack, death or enemy seen within 40 tiles of the way in the last 10 minutes (own screen and alerts; of the team attacks and deaths). A place more than 60 tiles from every loaded turret is beyond them too, wherever it lies, and so is a way through such a place. Not covered: a place within 60 tiles of a loaded turret inside a group. On the base it was measured on, 102, 48 (4 tiles from a turret) and -193, 159 (33 tiles) are such places: there only the attack row above helps. Turrets up to 110 tiles apart are one group. Asked only with 3 loaded turrets or more and a nest known within 150 tiles of the way. The refusal names what is missing |
| Too far beyond the turrets | a walk over such land never ends more than 60 tiles from a gun turret somebody of the team saw loaded in the last 15 minutes, whatever is carried, nest or no nest. The model reads "Left to you, the place ..." once per place and hour (a restart begins anew). Arming, and a boiler that has waited its minute, go all the same |
| Magazines for a fight | fetched before a fight or on a call to one: recorded, held back by none of these rules. [Arming](#arming-from-the-teams-stocks) chooses the chest |
| Arming after a death or with a pistol | the same: [Rearming](#rearming-after-a-death-the-gun-and-armour-come-first) keeps off biters by its own rules. A new order ends the walk, and it goes on at the next step |
| Always allowed | a walk that leads away from the attack, or back towards the turrets (from beyond them home also when the way first leads up to 40 tiles farther beyond them); a flight; walks the model asked for; vehicles (their own rules) |
| An attack begins at the target or on the rest of the way | the trip ends there. The same kind of trip to within 40 tiles of that target then rests 2 minutes, after the second in a row 4, then 8 each time; an arrival there ends it, a restart forgets it. Not for a boiler that has waited its minute, with all power out, nor for magazines for a fight |
| A new or changed order | ends the trip within a second when no attack was within 60 tiles of the body in the last minute and it is not outside the turrets near a nest; no other duty begins. Else it goes on until that is so |
| A place not gone to | is not marked unreachable or its chest failed: tried again later. One `coded_trip` a minute says why |

A machine within 60 tiles of a turret that fires waits for its fuel until a minute after the last shot. A boiler waits
one minute at most, then the trip goes there whatever these rules say (`trip_reason`: `a boiler has waited a minute for
an attack`); the wait uses up no try and begins anew after a restart. When all power is out boilers do not wait: the
trip goes there, and to the coal, as if
there were no rule (`trip_reason`: `all power is out`). All power is out when a pole's window or icon shows none, a
machine shows `no_power`, or every known boiler is reckoned empty, unless a pole clicked since (for empty boilers: in
the last 2 minutes) shows good power.

## Arming from the team's stocks

A duty with no model call (`agent/src/stocks.ts`; taking: `rig/src/routines/arm.ts`). Live
tested peaceful: 500 magazines in a chest 60 tiles away, 200 taken in 7 s (Factorio 2.1.25,
background profile). Not tested in an attack or with three agents in a game; three agents, two
stocks and attacks are simulated in `agent/test/unit/stocks.test.ts`.

A stock is a chest an agent saw inside (hover, open window): firearm and piercing magazines,
gun turrets, repair packs, walls. Team agents keep the list on the board. The newest look
wins; an emptied chest goes off. Machines' own inventories are not stocks.

| When | Rule |
| --- | --- |
| Quiet, under 60 magazines | walks to the nearest stock that holds enough to reach 60 (else the nearest with any) and takes 200, or half of a smaller stock but at least what reaches 60; a try per 2 game minutes; a walk of at most 30 s |
| A chest an inserter empties (it feeds a machine or a belt) | only when no other stock can be had, and at most a quarter of what it holds in 10 game minutes, for the whole team. An agent with under 20 magazines may still take past that quarter: up to a quarter of what is there now, enough to reach 60, while half of the chest stays; if that would leave it under 20, nothing, and it does not walk there. With nothing left to give it does not stop the search for other chests. Known from the screens and looks the agent remembers, shared on the board, and seen again beside the chest before taking |
| A stock that failed (no way there, gone window) | this agent skips it for 10 minutes; the board line says who could not get it. The skip does not survive a restart |
| A new order or a chat line | handled first: no walk starts, one under way ends |
| Call to an attack or self-defence, under 20 | fetches first if a stock is within 80 tiles, at most 15 s; not with a biter within 8 tiles or while being bitten; no stock toward or beyond the attack; 2 minutes' wait after a fetch that got nothing |
| Biters seen, an alert or a loss in the last minute | no walk to a stock at them or with them on the way |
| No stock known | hovers up to 3 chests it knows, those beside assembling machines first; a search that finds nothing doubles its wait |
| Rebuilding turrets | fetches the job's turrets and 10 magazines each before the model gets the job; for a job outside the loaded turrets 40 more for the agent itself (below) |
| A model step | one line: own magazines, stocks with place and count. Without a call to an attack at most every 60 s |

**A job outside the loaded turrets** (`agent/src/arms-first.ts`) is a rebuild or a gap whose straight way has more than 60 tiles in a row with
no loaded turret within 18. It is for an agent with a gun other than the pistol and 40 magazines beyond what the job loads into turrets.

| Case | What happens |
| --- | --- |
| Rounds missing | a rebuild: fetched first, once. A gap: no walk of its own, the arming above refills |
| Still short, or a pistol (no stock holds guns) | the job rests 5 minutes for this agent, a teammate may take it; the next job is looked at. Span `job_waits` with the reason |
| No teammate is armed for it, or only one with an urgent order or a rocket | taken as it is |
| Nobody came in 15 minutes | taken as it is |
| An order that names the place, a call to a fight, a broken line | never held up |

Armour is put on before any far walk, by its own rule. Unit-tested only. It lowers the risk and does not remove it: agents with a submachine gun
have died on such ways too.

The inserter rule is tested with fakes only (`agent/test/unit/stocks.test.ts`).

No coded duty carries ammunition to gun turrets: laser turrets hold the base, and agents
replace gun turrets ([team.md](team.md), the turret job).

No order or reservation says that a chest is kept for a kit. Such chests are listed by hand in
`kept-chests.json` in the game's board directory (`runtime/games/SERVER/`), as
`["34.5,101.5"]`. [Rearming](#rearming-after-a-death-the-gun-and-armour-come-first) takes
nothing from them. No file means none.

## launch_rocket

`launchRocket` (`rig/src/routines/launch-rocket.ts`, tool `launch_rocket`) takes a standing silo to a launched rocket.

| Input | Meaning |
|---|---|
| `x`, `y` | the silo |
| `target` | `new` for a new platform, else the name of a platform in orbit here |
| `cargo`, `count` | what the rocket shall hold for a platform by name: a list of `{item, count}`, or one item name with `count` beside it (0: all that fits). A new platform takes one starter pack by itself |
| `dry_run` | only the state and the next step, read [from the map](#settings-from-the-map) |
| `wait_seconds` | 0 to 300: how long to stand at the silo for a rocket that is not finished yet; 0 does not wait |

What the silo does (measured on 2.1.28, no modules):

| Point | Fact |
|---|---|
| Recipe | fixed, no choice: a rocket part is 1 processing unit, 1 low density structure, 1 rocket fuel, 3 s |
| Rocket | 50 parts; then about 15 s until it can be launched. The counter starts again for the next rocket meanwhile |
| Slots | one stack of each ingredient (100, 50, 20), 4 module slots. The cargo is taken before the rocket is built |
| Quick transfer (shift click) | speed module into the module slots, ingredients into the ingredient slots, iron plate into cargo, quality module nowhere |
| Window | Deliver cargo (opens the list of platforms in orbit here, sorted by name; a click launches), Build new space platform (needs the starter pack; opens the remote view and a dialog with name and Create; Create launches), Travel to space platform |
| Flight | 20 s until the silo is free, 28 s from Create to a platform with a hub; cargo is there within half a minute after the rocket has left |
| Mixed cargo | one ton in all, any number of kinds and stacks. Launched by hand to a platform, all of it arrives in the hub |
| Hub nearly full | the rocket leaves only when the hub has room for the whole load, topping up stacks it has counted in. Else the click on the platform does nothing and the cargo stays in the rocket |

Every answer says first whether a finished rocket stands in the silo (`line`, `reason`; also `rocket` in `look_at` and `open_entity`):

| State | First words |
|---|---|
| Finished, cargo in it | `ready: launch now, a finished rocket stands in the silo with 100 firearm-magazine in it; 29 of 50 parts made for the next rocket` |
| Finished, empty | `a finished rocket stands in the silo, empty: load it and launch; …` |
| Not finished | `no finished rocket stands in the silo yet; 29 of 50 rocket parts made; still to put in: …` |
| Target `new`, `dry_run` | `target new would found ANOTHER platform; you have …`, then the state |

The counter in the game belongs to the next rocket once one is finished, so it is then named `next_rocket_parts`.

With `wait_seconds` the cargo goes in first, and the rocket is launched as soon as it is up (live: 58 s of waiting, 77 s in all). The wait ends early:

| When | Answer |
|---|---|
| The rocket takes longer than the rest of the wait, by the rate of the last 10 minutes (known after 30 s) | ok, "assembling, come back in about N minutes", and the part it waits for |
| No part made for 60 s of game time, or no power | refused: what is missing. A call without a wait does the same: the rate of before counts no more |
| An attack, a chat line, a new order | `interrupted`; the same call goes on, the cargo stays in |

While parts are missing that the bag lacks, `next` says what to bring, unless inserters feed the silo.

Just before the first launch click it reads platforms and cargo once more. It clicks nothing when the platform named is not the
only one of its name in orbit here, or when the rocket holds another kind or count than planned (empty cargo: than at the start
of the call; `new`: than one starter pack). The reason names both.

For a platform by name `warning` says, before anything is loaded, that its hub is full or would have fewer than 5 free slots with this
cargo, and that its thruster, hub, magazine machine or chemical plants are under half of their health. See [platform_go](#platform_go).

A cargo-landing-pad on the planet below with an unfilled request for one of the cargo kinds takes it straight back out of the hub.
The launch is then not made and nothing is loaded: `reason` names the pad, what it asks for and the way out (`pad_request` that
item with count 0, then the same launch). The same call again within 2 minutes goes through, and later calls are not held while the
rocket holds that cargo; `dry_run` says it in `warning`. A request the pad has filled holds nothing. Not verified live. Rockets that silos start by themselves (`ship_request`, `silo_auto`) are not checked.

Magazines for a ship that makes them from plates: `advice` names the better cargo, see [ship.md](ship.md#the-small-ship-cargo-ship). So do `platform_build` for that ship and `platform_go` when magazines are short.

Steps: list of platforms (map open), walk, open the silo, cargo in, a stack of each part from the bag in, then, if the
rocket is ready, click and verify; else return "assembling, come back in about N s" (the next call goes on). Launched means the new platform is in the list with its hub, or the silo showed the rocket leave. When parts, pack or power are
missing, what the bag holds goes in, nothing is launched, and the reason names all that is missing. Every refusal has a
`Next:`. Short of parts, it also says to wait when inserters feed the silo. Cargo that is not what was asked, or less than
`count`, is refused before anything goes in.

Several kinds in one rocket: `load` gives the weight and the cargo slots of the list, also in `dry_run`. What the rocket holds
already counts, so the same call goes on after an interruption. It launches only when the whole list is in; `on_board` says
what flew. Refused before anything is moved:

| Case | The reason names |
|---|---|
| The list weighs more than the rocket lifts (one kind alone is cut to a ton, with a `note`) | the weight, and how much of the list fits |
| Cargo that is not on the list, or more of a kind than asked | each kind and count |
| Too few in rocket and bag | what is missing |
| The hub has no room for all of it | free slots and slots needed |

For an existing platform it first opens the platform in remote view and hovers the hub. With no free slot the game takes no
rocket, so it refuses, also in `dry_run`: nothing is loaded or clicked. If the hub cannot be read it goes on and says so in
`note`. The refusal at no free slot is proven against a fake only; the one for a load that needs more slots than are free is live tested.

| Limit | Behaviour |
|---|---|
| Modules and rocket part ingredients as cargo | a quick transfer would give them to the silo, so they are clicked into a cargo slot. With count 0, an ingredient this rocket still needs stays in the bag |
| Modules already in the silo's module slots | named in `line` and `silo.modules`; `take_from` gets them back |
| Two platforms of one name, or a list longer than shown | refused, nothing clicked |
| A stop (chat, death) after the launch click | says the click was made: look at the platforms before launching again |
| A stop (chat, death) before Create | nothing launched. The dialog keeps the keyboard in its name box, so `closeMap` presses Escape first |
| Naming the platform, building on it | not done; the game's own name is kept. Travelling: [board_platform](#board_platform) |

A silo works with the plain tools too: `place` (its middle; a character on the 9 x 9 tiles steps off), `insert_into` (also exact
counts), `take_from` (also cargo), `open_entity` and `read_opened` (`rocket`: parts, parts needed, stage; role `cargo`).

## base_layout

Status: working, unit and live tested (`agent/test/live/base-layout.test.ts` builds `power` and refuses its rival; the other groups below by hand-made calls).
A process killed at 8 of 19 parts was followed by a new one that finished the group with x 0, y 0 (live, 2.1.28). The agent's
memory is saved every 5 s: after a kill within that time of the first part the place is known only by `find` near it.
`baseLayout(hands, {base, stage, group, at, find, dryRun})` (`rig/src/routines/base-layout.ts`, pure part `base-plan.ts`, tool
`base_layout`) builds a ready base from `rig/data/bases/NAME.json`, one group a call. The first one is
[the base on Vulcanus](vulcanus.md), another is the Fulgora science cell (`fulgora-science-cell`, one group,
12 x 7 tiles); the order and the hand work are in the playbook
[vulcanus-base](../playbooks/vulcanus/vulcanus-base.md).

An empty `layout` is the base file whose `planet` is the one the body stands on; with several or none for it the call is
refused and names them (all names when there is none).

| Call | Answer |
|---|---|
| no `group`, no `stage` (or a stage of which no group has a place) | The cargo of each trip; stages and groups: what for, the rule for the place, parts, what the bag lacks, and as `choice` which of two groups that replace each other to build and why |
| `find` true | Up to 3 places within 110 tiles of x, y, at least 12 apart, outside the claims of others, each with why; or why there is none. When no place fits all groups of the anchor a note says where to search on |
| a group at x, y | What is in the way, what is mined first, what is missing, the ends of the lines to other groups |
| the same, `dry_run` false | Mines rocks and trees, builds what the bag has with the machinery of `build_plan`, sets filters |
| `stage` without a `group`, once a group of it has a place | Instead of the list `check`: each group with what stands, whether it has power, whether it stands beside its anchor's place, which machines stand still and lack what, and how many are not in sight; each line laid, open or joined; `next` is what to do first |
| the same again | Goes on with what is open. x 0, y 0 is the place this anchor has already; it is remembered before the first part is placed, so also after a call that was cut off |

| Rule | Why |
|---|---|
| Nothing is built when a part of a group that does not stand yet cannot fit | Half a group is of no use |
| Only on the surface that the file names as `planet`; elsewhere only the list | A place on another planet would be used on the right one later |
| The check asks first whether another agent's claim covers an open part; then nothing is built and the owner is named | The hands would refuse part by part, with the rest already built |
| `next` after a walk that found no way: come from another side; after a claim: ask its owner | The same call alone would end the same way |
| `next` when parts are missing and the bag holds others that do not stand yet: first the same call, which goes on with the building, then what to get | A stopped build read as if only the missing part held it up |
| Of a group and the one it replaces (`instead_of`) one is built: the one whose parts are in the bag, else the newer one once it is researched. The other is refused when it cannot be built, or when parts of the first stand at the place | Both are for the same tiles |
| A machine whose recipe is not unlocked stops the whole group, with what unlocks it (`unlock` in the file). A row marked `later` is placed without its recipe; the same call sets it once it is unlocked | On Vulcanus the base itself unlocks its recipes |
| Before it places anything it opens the map and waits, up to 75 s, until the map shows within 0.5 s of the key | See "Late input" below |
| The place of an anchor is where most parts of its groups stand, within 6 tiles of x, y or of the place remembered; the answer says when that differs, and a call that builds saves it. The check, the lines and `next` go by it, for the anchors at the other ends of the lines too | Groups of one anchor join tile on tile: one built a tile off gets nothing. A remembered place can be a tile off |
| Parts say where a place is from three of two kinds on, or when a group too small for that stands whole. Belts, pipes and poles alone do not count where the rows have anything else, and what belongs to another anchor's place is left out. Fewer, left at the place remembered, are named in a note and x, y counts | One pole left behind would hold the new mine at the old place. An acid line fitted a cell of the plastic block by chance, six tiles off, and the cell was built there |
| While groups stand at two places near each other, the one remembered stays when it has at least half as many parts as the other | The groups built later are the ones a tile off |
| Another well right under x, y is a place of its own | Two geysers can lie close together |
| A geyser on which the pumpjack of another place stands is refused and not proposed; `next` names a free one with its place and yield | One geyser counted for two acid groups |
| Every answer gives the ends of the anchor's lines in world coordinates; with its last group those of the whole stage, laid or open | They are not worked out by the caller |
| A group with poles is finished only when they hang on the network with the most engines outside the group. Else big poles from the bag are built between the two nearest poles, at most 28 tiles apart, off lava, demolisher areas, reserved ground and 3 tiles off line ends. Short, or a dry run: their places are in `power.poles`, as `build_plan` takes them | Far groups stood without power and the answer said finished |
| Without an engine of the base on the map looked at the power is `not seen`: neither the group nor the stage is finished, and `next` names a machine to look at | Not seen is not the same as powered |
| Whether a machine works is told only where its chunk is in sight, as the hover shows it; else `not_in_sight` | The player cannot know it from the map |
| The search for big poles pauses about every 20 ms of work | On wide land it takes seconds, and the agent has to go on hearing and seeing |
| Liquid a character can wade through (the oil sea of Fulgora) counts as taken, like water and lava | No building stands on it |
| A base of one group that makes no power (the science cell) hangs on any line that has a source outside the group (engine, solar panel, accumulator, lightning rod or collector, generator): the nearest such pole within 130 tiles is joined with big poles from the bag | It has no plant of its own, and Fulgora has no engines |
| Land that is not charted is never proposed | The player cannot know it |
| A geyser is proposed only when the tile where its pipe begins and the next one are free | A cliff before the pumpjack leaves no way for the pipe |
| Lines to groups that are only wanted sometimes (`when`) and have no place are left out, and so is a line where two groups meet | There is nothing to lay |
| No place in the area of a living demolisher | It destroys the whole group. Read only for charted chunks and only for areas the game draws on the map: red with stripes |
| Parts of the anchor's groups that stand as planned do not block their place in a search. From three parts of two kinds on it counts as begun and comes first | A base that was begun goes on there, also for an agent that remembers nothing |
| When only own things are in the way `next` names them to pick up; when the land is not charted it says where to walk; "another place" is for lava, cliffs, demolisher areas and the like | The place itself is good |
| A call that ends with nothing standing leaves the remembered place as it was before | Nothing is there to go on with |
| The search counts tiles, the check asks the game for each part | A place it proposes can still be refused by a hair |

**Late input.** After a planet's land was made the client shows input late, though its game clock keeps up: measured from landing on a
new Vulcanus (2.1.28, 400 x 400 tiles charted at once, one client, load 40 to 50) 0.25 s for the first 20 s, then 1.2 to 1.4 s, and 0.05 s
after about 45 s. A placement that is given up after 1 s fails in that time, and a map drag planned from what the last one has not shown yet
overshoots (a look at a site then ended with "could not centre the map there"). So the map drag (`looks.ts`) waits for its own effect, up to 4 s, and the map key gets 4 s too. Other tools still give up earlier.

The `find` field of an anchor in the file says what the search looks for:

| Field | Meaning |
|---|---|
| `on`, `yield` | A resource such as a geyser, and the least yield in percent; a poorer one comes last |
| `ore`, `share` | The ore, and the least share of the tiles under the drills that has it |
| `free`, `no_ore` | A rectangle round the anchor without cliffs, lava and own things, and without these ores |
| `ways` | Shortest sum of the ways to `lava` or an ore, each from a tile of the group |
| `beside` | An anchor and x, y from it: that place comes first, both groups meet there without a line; only the group itself has to fit. Without the other place the search is refused. The search for the other one says how many such groups fit beside each place and prefers room for them |
| none | The nearest ground where the rows fit |

A group in the file with `like` has the rows of the group it names. `from_bag` on a group with `instead_of`: it is the choice only when the
bag has all its machines.

The place, the power link, the line states and the check of a stage are unit tested (`rig/test/unit/base-layout-stage-d.test.ts`).
Seen live on stage D set up by script on flattened land (2.1.28): the check with the chemistry remembered a tile off and a coal mine
94 tiles from the network and out of sight, and the join of that mine. Lines laid by hand and joined were not checked live.

Seen live on a copy of the play save (2.1.28, Fulgora): the land read without a desync, and the science cell of 25 parts
built in one call in 30 s on the place `find` named first, power linked; holmium-solution and heavy-oil put into its inlets
reached the right ports and the electrolyte reached the science plant. Packs were not produced. Run it with
`./swarm lab real-save --run rig/lab/fulgora-cell.ts --only`.

Not handled: moving or turning a layout, fetching items, the lines themselves. In a corner between two slanting cliffs the walk can
end with `enclosed`, though there is a way out; the same call from another side goes on.

Measured (2.1.28, background client, stage A and B on one map, the rest on another, items in the bag):

| Group | Parts | Time |
|---|---|---|
| `power` | 19 | 16 s; 49 s in one call straight after the landing, with the wait for late input; without the wait 37 s and one pipe wrongly given up |
| `power-engines`, three of nine engines | 5 | 9 s |
| `workshop`, `concrete-by-hand` | 18, 6 | 20 s, 11 s |
| `foundry-shop`, in two calls | 6 | 15 s |
| the older `power` with turbines | 21, 10 rocks and chimneys mined | 74 s |
| `iron` | 56 | 109 s |
| `calcite-mine` | 11 | 39 s |
| a call when all stands; `find` | | 1 to 3 s; 12 s for `plastic`, with its power, the places at the other ends of its lines and all lines of the stage |
| the check of stage D, 8 groups standing | | 12 to 20 s |
| `coal-mine` stands, joined by 4 big poles | | 32 to 38 s |
| `plastic-cell-1` | 112 | 105 s |
| `cell-coal-1`, `cell-calcite`, each with 4 big poles | 31, 24 | 62 s, 65 s |

## platform_build

`platformBuild` (`rig/src/routines/platform-build.ts`, tool `platform_build`) places ghosts on an own space platform from the
ground; the hub builds them from its stock. Plans for it: [rocket-and-platform](../playbooks/space/rocket-and-platform.md).

| Input | Meaning |
|---|---|
| `platform` | its name; may be left out when there is one |
| `entities` | `{name, x, y, direction?, carries?, recipe?, filters?, modules?, remove?, w?, h?}`; x, y in tiles from the hub's middle (y south). An entity: its middle. Foundation: the north-west tile of a w by h rectangle. `filters`: 1 to 5 items, the only ones an inserter takes. `modules`: one name per slot, at most the machine's slots. `remove` true: take the thing of that name on that tile away. An inserter: `carries`, the way the item travels, as in `build_plan`; its `direction` is the game's, the side it takes FROM. An optional field that is null counts as not given |
| `layout` | the name of a ready plan in `rig/data/platforms` instead of `entities`, else empty; see [Layouts](#layouts) |
| `dry_run` | only look; also what happens with no entities |

Result: the foundation, what stands, open ghosts, `not_placed` (parts of the plan that are neither built nor a ghost), the hub's
stock and free slots (`line` ends in `hub: N of M slots free`; at 5 or fewer also the biggest stacks), what is needed, `send` (still to be launched: item, count, and the rockets that item alone would take), `launches` (rockets for all of it with mixed loads; `next` gives each one's `cargo` for launch_rocket) and `problems`
(what cannot go where asked: then nothing is placed). The same plan again does only what is left. A partial delivery is built
as far as it reaches: a collector whose foundation is not built yet is left for the next call. The stock is read while the
cursor is on the hub, and remembered for 20 s. A machine that lacks the recipe asked for, or faces another way, is named as open in `next`. `inserters` says what each inserter of the rows takes from and puts into, also in a dry run. A ghost
that was not taken into the hand is tried up to three times. `stands` and `ghosts` show the filter icons of inserters (at most 4, in
alt mode); `filters` says those of the plan's inserters after setting them.

Upgrades, modules and removals, each named in `changes` (with `dry_run` as "would be"):

| Row | Behaviour |
|---|---|
| A better machine where a lesser one stands (the game's own upgrade steps, same size) | the upgrade is ordered; the hub carries it out with the item, the recipe stays. Without the item it is in `send` |
| A lesser machine where a better one stands, or its ghost | left as it is, so an older plan undoes nothing |
| A better machine over the ghost of a lesser one | refused: remove the ghost first |
| `modules` | ordered slot by slot, empty slots first; modules that are in or ordered count. With the upgrade in the hub one call does both; else the old machine's slots get theirs (they stay through the upgrade) and `next` says to call again |
| Another direction than what stands there (the row has `direction` or `carries`) | turned; an inserter gets its filters first |
| `remove` | first of all, so another row may use the place. Another name there: nothing is done. An empty place counts as done. Not for foundation or the hub |
| `remove` of a machine that another row upgrades in place, no better one in the hub | refused: send only the row with the better machine |
| An inserter's upgrade without `direction` | refused, naming the way it faces. With it, a call after a stop turns the inserter back |
| An inserter's upgrade that could throw the hub into space while it turns | refused: remove it first |

An inserter that takes from the hub and drops where there is no foundation and no thing (built, ghost or in the plan) throws
items into space: the way to get rid of surplus chunks. It is guarded, since without a filter it would empty the hub:

| Case | Behaviour |
|---|---|
| Its row has no `filters`, and what stands there has none | refused, nothing is placed |
| The hub holds an inserter of that kind | refused: the hub would build the ghost before its filter is set. Bring them down with `orbital_drop` or use them up first |
| The filters cannot be set, or the call is stopped before | the ghost is removed again; built meanwhile, the inserter is turned round, so it takes nothing from the hub |
| The ghost has its filters | `next` says to launch the inserter; it is built with its filters |

Any other new inserter gets its filters right after its ghost; one that stands gets them before it is turned.

An underground belt with empty space between its two ends is refused: it does not connect.

### Layouts

`layout: "vulcanus-ship"` or `"cargo-ship"` builds [a ship to Vulcanus](ship.md) group by group (`rig/src/routines/platform-layout.ts`). Every call compares
the file with what stands and what is a ghost, does the next part for at most 42 s, and says how far it is; call it until `finished`.
Nothing is remembered between calls, so a stop loses nothing.

| Step | Behaviour |
|---|---|
| Stages, for a layout with gun turrets | 1 the turrets, what reloads them, one solar panel; 2 what makes magazines on board, the other panels; 3 the rest. A stage is laid once the floor of the one before stands: the hub lays open floor in no order. Without turrets all is one stage |
| Order in a stage | foundation, filtered inserters, machines, other inserters. All go down as ghosts, also without stock: the hub builds each when its item arrives |
| Collectors | need built floor, so they wait for a later call |
| An inserter that takes from the hub | laid with its back to the hub, given its filters, then turned. No other inserter is placed until all filtered ones have theirs |
| Recipe, direction, filters | set, read back, and named in `wrong` when they are not as in the file. A row without direction may face any way (gun turrets turn when they shoot) |
| No room to turn (a crusher between others) | taken away and laid again |
| Holes | the game allows no hole in a platform ("cannot form doughnuts"): the hub would leave the last tile of each ring open for good. Tiles the floor shuts in are added; the ship file has no holes |
| Something else in the way, or floor where a collector or thruster needs empty space | refused, `in_the_way` names it, nothing is changed |
| Not researched | left out and named: the ghost picker does not list it |

| Answer | Meaning |
|---|---|
| `line` | `foundation 310 of 329 (19 ghosts), machines-belts-pipes 0 of 84 (84 ghosts), ...` |
| `finished` | all of it stands as the file says; spares and magazines may still be missing |
| `loads` (`dry_run`) | the rockets still to send, in order: `rockets` (how many alike), `kg`, `cargo` for `launch_rocket`. Counted from what is missing now, stage by stage: the first brings the guns with all they need and as many magazines as fit (10 a turret at most). In the last stage foundation comes first and inserters after the machines; then spares, then other magazines; later small items fill gaps. Over a planet other than Nauvis a hub with fewer than 20 magazines gets them with the next rocket. What is still on its way up is not known |
| `make` (`dry_run`) | the same as counts per item |
| `next` | one step: call again, the next rocket's cargo, wait for the hub, or `platform_go` |
| `next` begins with `the guns fall silent and asteroids come over vulcanus: ...` | a turret stands, the platform is over a planet other than Nauvis, and the hub and belts hold no magazine, or inserters stand without any source of power. The cargo to send first follows. What is left in the turrets themselves is not read. Said for plans of single rows too, there also when no inserter loads a turret (`no inserter loads them`) |

Magazines on the belts count as delivered, and 10 in each turret, once the inserter at the hub works.

| Live, lab server, one client (2.1.28, load average 20 to 30) | Result |
|---|---|
| New platform, loads put into the hub by script as `next` names them | 11 calls, 4 of them build, 106 s in the tool, longest 43 s; 13 rockets; all 109 things and 329 tiles as in the file |
| Every part in the hub before the first call | 3 build calls, 98 s; 200 iron plates and all spares still in the hub |
| Stopped after 15 s, twice, once with an inserter's filters open | view left, the inserter faced away from the hub; the next calls finished it |
| A wrong recipe, a missing one and a wrong filter on the standing ship | named, set right in one call of 5 s |
| One flight to Vulcanus and back, fuel and magazines by script | 112 s and 128 s, no damage, nothing lost, 687 magazines used beside 27 over Vulcanus |

The table is from version 4, which laid everything at once. The stages of version 5 were built over Vulcanus on a lab server ([ship.md](ship.md#built-over-vulcanus)), and since by a real client.
Not tested: the loads carried by real rockets, and a small model making the calls.

The remote view hides the character, so it is watched, only through what that view shows: a new attack alert within 60 tiles
of the character (raised in the last 10 s), lost health or shield (of armour that has one) or an urgent order ends the call and
leaves the view. So does a dead character: the answer says so. An alert on the character itself always stops a call. An attack
elsewhere that lasts stops a call once: the next call works on, unless the character was hurt since, an urgent order is there, or
a place not seen under attack is hit nearer than any so far (an alert on the body does not count as nearest). The attack is over when the game drops its alerts, or when no fresh one was
seen for a minute (remembered until a restart). A window opened by the press that drags the camera is closed. Enemies and worms near the character are not
read. The alert and health looks run twice a second. Outside this tool the agent's own attack notice can still end a call.

| Measured (2.1.28, 1280 x 720 window) | Fact |
|---|---|
| Open | map key, then the platform's row in the list of surfaces (top left, below the planets); the camera starts on the hub |
| Panned camera | it stays where it was panned (a row click or reopening does not move it back; the pan stops 37 tiles out on a new platform), so the call drags it back to the hub |
| Screen | as in game view: a tile is 32 * zoom * density / pxPerPt points; one wheel notch is a factor 2^(1/3) |
| Ghost in the hand | E opens "Set ghost cursor": search, click the result, confirm (the confirm shows once quality is researched). The search box keeps its words |
| Floor | dragging paints tile ghosts; the brush starts 2 x 2 or wider, keypad minus makes it smaller |
| Refused spot | a click leaves nothing (the cursor shows red) |
| Direction | R turns the ghost in the hand, and with an empty hand the thing under the cursor. An inserter's direction is the side it takes from |
| Recipe | click the ghost or the machine with an empty hand: the recipe picker opens |
| Filters | click the ghost or the inserter with an empty hand: the inserter window opens, also for a ghost, and stays open when the hub builds it. Three items took about 5 s |
| Time to build | with the item in the hub a ghost was built 0.6 s later: too soon to filter it |
| Remove a ghost or a machine | hold the right button on it; a short click does nothing. The hub takes a machine at once; a full hub leaves it marked until there is room. An inserter that fed it then takes a handful more out of the hub (it drops one item on the floor) |
| Upgrade | click with the better machine's ghost: marked at once, built within 2 s when the hub holds the item, the old machine goes into the hub. An inserter turns at once to where the ghost faces (the call turns it back). On a ghost the click does nothing |
| Modules | a module's ghost in the hand, click the machine: its window opens; each click on a module slot orders one, also over another order. Right click takes no order back. A machine without a recipe shows no slots |
| Cargo bay | an inserter beside it takes nothing from the hub |
| Collector | 3 x 3, two rows on foundation and the row it faces over empty space, nothing beyond it |
| Not allowed | what needs gravity (chests) |

| Limit | Behaviour |
|---|---|
| Plan beyond about 40 tiles from the hub | refused: the camera is not panned |
| An attack alert near the character begins or comes nearer, or its health or shield drops, or it dies | the call ends before the next step; call again when safe |
| Any end, also a stop or an error | windows closed, ghost hand emptied, remote view left |
| A stop (attack, urgent order, chat) during a wait | the wait ends at once |
| The process is killed mid-call | the client stays in the remote view; `close_map` leaves it, and an agent's start closes it (`Player.ready`) |
| Removing foundation, taking back an upgrade order, logistic requests of the hub | not done |

## orbital_drop

`orbitalDrop` (`rig/src/routines/orbital-drop.ts`, tool `orbital_drop`) sends items from an own platform's hub down to the
planet it orbits. A view left zoomed out to the chart (under 0.2) is wheeled in first: nothing can be clicked there
(all tools that work on a platform). It opens the hub's window in remote view, as `platform_build` opens the view
(`rig/src/routines/platform-view.ts`, with the same watch on the character), and moves stacks into the drop slots.

| Input | Meaning |
|---|---|
| `platform` | its name; empty when there is one |
| `item`, `count` | what goes down; 0 is all of it, any other number is rounded up to whole stacks |
| `dry_run` | only look: what the hub holds, free slots, drop slots, landing pad |
| `close` | tool only, else empty: "PLANET: why" gives up the open drop step there; nothing is moved |

Result: `sent`, what the hub still holds, its free slots, where the pods land and how to empty them.
Without a landing pad the tool keeps the drop in the memory of an agent that stands on that planet or on a platform (a drop
for a teammate elsewhere is not kept; after a failed call, what left the drop slots), over a restart and merged per planet, and every task
starts with it ("your drop landed in pods near X, Y on PLANET: ...", at most 6 kinds listed) until `take_from` on a `cargo-pod-container` on
that planet (also the unclaimed-items upkeep) has taken the items, or `close`. Unit tested only.

| Measured (2.1.28, 1280 x 720 window) | Fact |
|---|---|
| Move | Shift and click on a hub slot moves that stack to the drop slots, Left Ctrl and click every stack of its item that fits. A plain click picks nothing up, Left Command or a right click moves nothing |
| Pod | leaves when all 10 drop slots are full, else about 2 s after the last item; it is down about 20 s later. 59 stacks took one call |
| Landing | in the cargo landing pad; without one within about 15 tiles of the spawn point as `cargo-pod-container`, which `take_from` empties |
| Big hub | with many cargo bays the inventory scrolls, one row a wheel notch; the window lists only the rows in sight |

| Limit | Behaviour |
|---|---|
| The platform is travelling, the item is not in the hub | refused with the next step, nothing moved. With a landing pad on the planet it adds that the item may be there already: a ship sends down by itself what the pad requests |
| Moving takes over 35 s, or no pod takes the full drop slots | the call ends and says what is left |
| No slot of the landing pad is free | refused with nothing clicked: names the pad, `0 of N slots free`, the three items on most slots, and to take them out; `dry_run` says it too. An item with room in a part-filled stack still goes, with a `warning`. A pad that cannot be read is not mentioned |
| Items are still in the drop slots 12 s after the last click | `ok` false, says how many; a ship that leaves takes them along. When some left, also how many, where they land and how to pick them up |
| The drop slots are full already and stay so for 12 s | refused with nothing clicked; says to call again in about 2 minutes |
| A stop or an alarm in the middle | what is in the drop slots goes down all the same; the answer says how much |
| The item is an asteroid chunk | goes, with a `warning` (also in `dry_run`): a chunk takes a whole pad slot and nothing on the planet uses it |

## board_platform

`boardPlatform` (`rig/src/routines/passenger.ts`, tool `board_platform`) takes the character itself from the ground up to a
platform in orbit over the planet it stands on.

| Input | Meaning |
|---|---|
| `platform` | its name |
| `chest_x`, `chest_y` | the chest for everything carried, near the silo |
| `dry_run` | only false travels; anything else makes all checks and moves nothing |

An agent travels only on an open `NOW` order of its own (or one to all) that tells it to travel and names the platform, or a planet
other than the one it stands on. One to build or load the ship is not enough. "Tells to travel": a clause of the order begins with
`travel`, `fly to`, `fly with`, `go aboard`, `get aboard`, `go up`, `ride up`, `drop to`, `board <name>` or a tool's name (polite
words such as `please` or `urgent` may come first). The text is not understood further. A look, and a call for a journey already
under way, need no order.

| What a passenger may carry (measured) | Fact |
|---|---|
| Worn armour (also with equipment in it), guns in the gun slots | stay on |
| Ammunition in the weapon slots, anything in the bag (a spare armour or gun too), anything in the trash slots | the game does not open the list of platforms |

Steps: the list of platforms and the own silos (map open; the silo nearest to the chest is used), the silo's window, then the bag and
the weapon slots into the chest, the silo's window again, `Travel to space platform`, the platform's row, the flight. Everything
is checked before anything is put away. Before that personal logistics are switched off, or robots would fill the bag again: they get 30 s
to empty the trash slots, and what is left there goes into the chest too. The coded bag duty switches them on again in the next network
with robots ([bag_request](#bag_request)). The answer says what is worn, and `left_in_chest` where the things lie.

| Measured (2.1.28) | Fact |
|---|---|
| Unlocked by | any planet discovery |
| Flight | 36 s from the click until aboard (8 s on the pad, 20 s up, 8 s to the hub) |
| Hub | a full hub takes a passenger all the same |
| Aboard | the remote view on the platform is the only view: `close_map` does nothing |

| Case | Behaviour |
|---|---|
| Not unlocked, no such platform here, no silo, no rocket ready, cargo in the rocket, something in the crafting queue, no chest there | refused with the next step |
| No order names the journey | refused with nothing done: ask a person in chat for the order |
| Another agent of the team is boarding at the silo | refused before anything is put away. A lock beside the team's board keeps the silo from the first check until the call ends; one of a dead process does not count. A human, or `launch_rocket`, can still take the rocket meanwhile |
| The chest is full | what fits lies in it; the answer names what is still carried and asks for another chest |
| Ended before the rocket took the agent, with ammunition in the chest already | the answer says to take it back with `take_from` |
| A stop (chat, death) while the rocket flies | the flight goes on: the answer says how long, and the same call waits for the arrival |
| Aboard already | ok, says where the platform is |

## drop_to_planet

`dropToPlanet` (same file, tool `drop_to_planet`) takes the character from a platform down to the planet the platform stands over.

| Input | Meaning |
|---|---|
| `planet` | its name |
| `dry_run` | only false drops; anything else only looks, also whether an own silo stands down there. Without one there is no way back |

It needs an open order to travel that names the planet or the platform, as [board_platform](#board_platform) does.

It presses `Drop to a planet` beside the remote view and the planet's row, and returns when the character stands on the ground:
planet, surface and position.

| Measured (2.1.28) | Fact |
|---|---|
| Time | 19 s from the click to standing on the ground |
| Place | near the spawn point |
| List | every planet discovered, in the game's order; filled within 10 ms of the click. A second click on the button closes it. A planet the platform is not over may be chosen too: the drop then waits until it is |

| Case | Behaviour |
|---|---|
| On the ground, or still in the rocket on the way up | refused, says where you are and how long it takes |
| The platform flies | refused, says how far it is and the seconds at its speed now |
| The list is not there 1.5 s after the click, or not all its rows | read again; the button is clicked again only while no list is open, three times at most; then refused with nothing chosen. `board_platform` opens its list the same way |
| The platform stands over another planet | refused; the waiting drop of the game is not used |
| No pod leaves within 15 s | the order is taken back with the cross beside the button |

An agent can start aboard: there the view of the platform counts as the plain view (`Player.ready`). The way back from another planet
needs a silo there.

## Settings from the map

`fromHere` (`rig/src/routines/ground-view.ts`) opens the window of an own thing in the remote view, so
that a setting is made from where the character stands. Status: proven against a fake only.

| Where the thing is | What happens |
|---|---|
| In reach | the window opens by hand, as before |
| Out of reach, its place seen now by a radar, roboport or teammate | hand emptied, map key, back to the character's planet when the map shows another, pan and zoom, hover, check name, position and planet, click, check the window; the answer has `from_map` |
| Not seen now, or the map failed twice | the character walks there; `not_from_map` says why |

| Tool | From the map |
|---|---|
| `look_at` | read by its own look at the map (`seen_on_map`) |
| `open_entity` | the contents are read, then the window is closed |
| `pad_request`, `chest_request` (also with `radius`), `limit_chest`, `set_filter`, `set_recipe`, `silo_auto` | the setting is made and read back |
| `check_freshness` | a chest or machine is read in its window; a belt piece is hovered on screen only, never from the map |
| `set_spoil_priority` | the setting is made and read back |
| `launch_rocket` with `dry_run` | the silo is read; a real launch walks there |

| Rule | Detail |
|---|---|
| Place | may be rounded: any point on the thing, or on the tile of a chest or an inserter; refused when two fit |
| Watch | as in [platform_build](#platform_build): an attack within 25 tiles of the character, health or shield lost during the call, or a stop ends the call at once, without a walk. An attack that lasts stops one call; after that only a newer, nearer one does |
| Stopped half way | the reason says why it stopped and, when the old setting is not back, what stands now |
| End | window closed and map left, however the call ends |
| Time | 40 s for one try (`set_recipe` 20 s), two tries |
| Time after a stop | `limit_chest` and `set_recipe` have up to 9 s to put back and report (other tools 2 s): from the map the window is opened anew for that |
| Not from the map | whatever moves items between bag and thing; `rotate`, `upgrade`; a thing on another planet |

## Freshness and spoil priority

`rig/src/spoilage.ts` (reads) and `rig/src/routines/spoil-priority.ts` (gestures). Tools: `check_freshness`, `set_spoil_priority`.

| What | How |
|---|---|
| Freshness | A chest or machine is opened, a belt, underground or splitter is hovered. One line per spoiling item: count, freshness in percent (stalest and freshest stack), seconds until the first spoils. Items that do not spoil are left out |
| Spoil priority | The inserter window's "Spoiled priority" box and its "Spoiled first" and "Fresh first" buttons; `none` unticks the box. Read back after each click |

## wire

`wire` lays or removes a red or green circuit wire between two own things and sets
"enable/disable" on the first one. Proven live on 2.1.28, lab server: inserter and assembling
machine to a buffer chest, by hand and from the map.

| Input | What |
|---|---|
| `name`, `x`, `y` | the thing from; it takes the condition |
| `to`, `to_x`, `to_y` | the other end |
| `color` | `red` (default) or `green` |
| `remove` | takes this wire away; without it a wire that stands is left and the answer says `was there` |
| `item`, `comparator`, `count` | condition of from: works only while the signal compares so. `item` is an item, a fluid (`light-oil`) or a virtual signal (`signal-A`, `signal-T`); `""` with `count` 0: the condition stays as it is |
| `logistic` | true: the condition counts the logistic network instead. No wire: give the thing as both ends. `remove` true takes it off |
| `dry_run` | only what stands: wires, condition, distance and reach |
| `platform` | the name of an own space platform: both ends are there, and the character stays on the ground; `""` = the ground |

Both windows are opened first (reach, and the look behind the answer). The wire is drawn with the
shortcut (Alt+R, Alt+G), a click on each end; the condition is set in the window of from. The
answer is read back: wire, condition, signal, whether it works or waits, distance and reach. A
chest sends its contents by itself; when it does not, `note` says so. A call that fails or is
stopped takes its own wire away again; a condition it had already set stays and is named.

| Case | What the tool does |
|---|---|
| a condition stood before | the answer has `was`, also after a failure; a different one is replaced and `note` says so, a dry run says it beforehand |
| condition asked on a chest, wall or other thing without enable/disable | refused before any wire is laid |
| last wire removed, condition still on | it reads 0: `note` says `now runs without limit` or `now never runs` |
| removing the wire between a tank and a platform hub | refused: `platform_go` needs it |
| the other colour already joins the two ends | no second wire (a chest would count twice); the condition works over the one that stands |

With `platform` the call opens that platform's remote view (as [platform_build](#platform_build)
does), opens both windows by a click there, draws the wire and sets the condition, and leaves the
view, also when it fails or an alarm ends it. The hub is an end like a chest: it has no condition
and sends its contents while "read contents" is ticked in its window (the game's default). When it
is off, a call that lays or keeps a wire to the hub ticks it and says so. Claims are not asked: they
are places on the ground. An unknown name is refused with the names there are. Proven on 2.1.28 on a
lab copy of a save: an inserter to the hub with `iron-plate > 400`, also with "read contents" off
beforehand. Not tried there: removal with a condition standing, an alarm in the middle.

A fluid or virtual signal is searched in the selection window, in the tab of its group, cell by
cell until the window holds it. Proven on 2.1.28 on a lab copy of a save: a pump with `light-oil > N`
from a wired tank stopped and started, `signal-T > 500` and a logistic `iron-plate < 50` on an
inserter were set, and the logistic one taken off. The tick "read temperature" (heating tower,
reactor) is not set by this tool.

Not tried live: lamp, transport belt, a tank (unit test only),
alarm in the middle on the ground (a chat stop was).

## pad_request

`padRequest` (`rig/src/routines/pad-request.ts`, tool `pad_request`) sets a request in the window of a cargo landing pad. From
then on the platforms over that planet send the item down by themselves whenever the pad holds less.

| Input | Meaning |
|---|---|
| `x`, `y` | the pad; set [from the map](#settings-from-the-map), else the tool walks there (up to 250 tiles; 800 when the pad is known as ours) |
| `item` | empty: only look |
| `count` | how many the pad shall hold; 0 removes the request |

Result: every request with what of it is in the pad, on the way and in orbit, what the pad holds, its free slots, and in
`next` what is still needed. Under 5 free slots `warning` says so.

| Measured (2.1.28, 1280 x 720 window) | Fact |
|---|---|
| Needed | the pad (recipe comes with `rocket-silo`) and a platform over the planet with the item in its hub. No logistics research, robots or setting on the platform |
| Time | a new or changed request, or packs taken out: the pod leaves within 0 to 9 s and lands 19.5 s later |
| Pods | one per item at a time, with what is missing; the next leaves after it has landed. A hub that gets one pack every 3 s sent one pack, then waited |
| Full pad | no pod leaves; the packs stay in the hub |
| Hub that requests the same item from this planet, or from any planet | sends nothing down until that request is gone |
| Hub that requests it from another planet | sends it down as asked: 600 of 1000 coal came, 400 stayed |
| Section box unticked | its requests rest |
| Trash unrequested (box in the window) | moves all other goods from the pad's slots to its 20 trash slots; the tool does not touch it |
| Inserter | takes straight out of the pad |
| Call | 2 to 4 s beside the pad |

| Limit | Behaviour |
|---|---|
| Several items match the search | one piece is requested first; a wrong pick is cleared and the next cell tried. So a single piece may come down before the rest |
| Requests of another quality, or set by the circuit network | not changed |
| Request slot scrolled out of sight or under a tip | refused |
| A stop in the middle | windows closed, the answer says what the pad requests then |
| The pad window closes or cannot be read after a pick | nothing more is clicked; the reason says a wrong item may still be requested |

## ship_request

`shipRequest` (`rig/src/routines/ship-request.ts`, tool `ship_request`) sets what a platform's hub shall hold, from the ground in
remote view. A silo with its box on ([silo_auto](#silo_auto)) then sends it up by itself, loaded by robots.

| Input | Meaning |
|---|---|
| `platform` | its name; empty when there is one |
| `item` | empty: only look |
| `count` | how many the hub shall hold; 0 takes the request away |
| `from` | the planet it comes from; needed for a new request |
| `move` | default false; `true` moves an item's request to another planet |
| `smallest_load` | the least a rocket starts with when the chests hold no full load. 0: the tool chooses a third of a load, or the count when it is smaller, but nothing under a tenth, and says so. A full load: only full rockets |

The answer has every request with what is in the hub and on the way, the free slots, and in `next` the first thing that keeps
rockets away: no silo, box off, no roboport over the silo, no robots, no chest with the item, too few for a load, no room in the hub.
A tail that waits is named with its numbers ("1333 of 2000: the missing 667 are under a full ton and its smallest load is not set"), also by
a `platform_go` look while the stop waits for it. When the hub of a platform over a planet is full, `note` says that the request
loads as room frees up (unit tested only).

| Measured (2.1.28, silo without modules) | Fact |
|---|---|
| Load | with a full ton in the chests (500 coal, 1000 iron-plate) a rocket brings all of it as soon as one piece is missing: 400 plates in the hub, 1000 asked, 1400 after it |
| Less than a ton in the chests | nothing comes, however long the rocket stands, unless the requests fill one together. 100 processing-unit, 200 low-density-structure, 500 coal, 2000 plastic-bar: three rockets, then 1333 plastic-bar in the hub and 835 below for ever |
| With a smallest load | the rocket takes all that the chests hold from that number on: 835 plastic-bar with 667 set. The same four requests with a third of a load each: all aboard with the fourth rocket |
| A few pieces without one | ride along in any rocket for that planet: 5 processing-unit beside 700 plastic-bar |
| Price of a third | where the chests fill slowly (5 a second) 4000 plastic-bar took six rockets instead of two, in the same 15 minutes |
| Several requests from one planet | share the rocket: 600 coal and 100 iron-plate missing, 450 coal and 100 iron-plate came in one |
| Room | the hub needs free slots for what the rocket takes, a full load when the chests hold it, whatever `smallest_load` says: with 9 free no coal came, with 10 it did; 835 plastic-bar came with 9 free. It has 59 without cargo bays. The answer warns when the requests can leave fewer than 5 free: a full hub makes no magazines |
| Time | 1000 coal by ten robots without research, one roboport: 27 minutes. Each carries one piece; a rocket takes 150 s to build |
| Planet named | nothing comes over any other planet, also from a silo with its box on and the goods beside it |
| No planet | every planet fills the hub up, and the pad there gets nothing. So the tool asks for one |
| Same item twice | a hub keeps one request per item. Asking from another planet than the one it is requested from is refused, with the call that moves it (`move` true). Moving means the ship no longer keeps the item at the old planet, and that planet's landing pad may take it |
| List of planets | a new request starts with nauvis. A click on another planet closes the list within 10 ms; on the one already chosen it does nothing, and the next click only closes the list. So the tool closes it by its cross |
| Slow client | works with frames of 150 ms: a new request then takes 10 to 19 s instead of 4 |
| Ghosts and repairs | the hub requests these by itself (50 repair-pack), so a stop `until requests_satisfied` may never end. Wait for `item` and `count` |

Removing a request (`count` 0) or moving it (`move`) also takes that item's "at least" condition out of the stops of the planet
it came from, where the hub no longer requests it, with the clicks of `ship_wait` (an automatic ship pauses meanwhile; its safety
refusals hold). With no earlier request of the item nothing in the plan is clicked. Never taken out: magazine, thruster fluid and
time conditions. A lowered count does not lower a wait. The answer's `waits` shows every stop as it reads then; a condition that
stays is named as `STILL WAITS`, with the `ship_wait` call that changes it. A ship left paused makes the answer not ok and leads
its reason with `LEFT PAUSED`. Unit tested against a fake only.

### A ship that runs by itself

Set once, then nobody acts. Measured with cargo-ship on a lab server (chests kept full, ten robots, tanks and 840 magazines filled
in at the start): 138 minutes, five rockets, one full round and the first coal of the second, nothing lost.

| Where | Setting |
|---|---|
| Silo on Vulcanus | `silo_auto` on, a roboport, robots, provider chests with coal and iron-plate |
| Hub | `ship_request` coal 1000 and iron-plate 1000, both from vulcanus. Not 2000 coal: 40 of 59 slots |
| Pad on Nauvis | `pad_request` coal 400, or what the base uses in two hours |
| `platform_go` | `{"planet": "vulcanus", "item": "coal", "count": 1000}`, `{"planet": "nauvis", "wait_seconds": 300}`. It adds 400 magazines over Vulcanus; over Nauvis 800 magazines, 13,000 of each fluid and the coal unloaded, at the latest after 2376 s (cargo-ship) |

| Part of the round | Minutes | |
|---|---|---|
| Over Vulcanus | 66 | coal there after 25; the rest is the wait for 400 magazines, 288 were left when the plates began to come |
| Over Nauvis | 55 | the coal was down after 5 to 17; magazines from 191 to 856, 900 plates helped |
| Two flights | 3 | |

So 1000 coal in about two hours. More robots shorten the stay over Vulcanus, where the guns use more magazines than chunks give.

| Limit | Behaviour |
|---|---|
| Requests of another quality | not changed |
| The list of planets shows another number of places than expected | nothing is chosen |
| The window does not take the request | the answer says what the search showed, which window is open and what the hub requests; from the second failure in a row (counted until the agent restarts) it names the way by hand: box off, `launch_rocket`, box on |
| The view or the open hub is another platform's | refused, nothing changed there; the same call again |
| A stop in the middle | windows and view closed, the answer says what the hub requests then |

## silo_auto

`siloAuto` (`rig/src/routines/silo-auto.ts`, tool `silo_auto`) ticks or unticks "Automatic requests from space platforms" of the
silo at `x`, `y` and reads it back; `on` "look" only looks. It works [from the map](#settings-from-the-map).

With the box on nobody can put cargo in by hand. `launch_rocket` says so (`automatic` in its answer) and loads nothing; cargo the
robots brought it still launches. Untick and launch: after a launch `launch_rocket` ticks again a box that `silo_auto` unticked,
with the same gesture, and says so (`automatic`). Where the box stays off (no launch, a stop, a launch clicked and not confirmed,
or the tick failed) its answer begins with `AUTOMATIC IS OFF` and the call. After a restart, or for a box another player
unticked, there is no memory of it: a launch then leaves the box off and the answer begins the same way. Proven against a fake only.

Ticking it moves cargo put in by hand from the rocket into the silo's trash (300 plastic-bar, seen on a copy of a real game). The
answer names it (`to_trash`), and a later look says what still lies there. A look also says when a finished rocket fills no request. Send the half-loaded rocket first, or take the cargo out.

## artillery_auto

`artilleryAuto` (`rig/src/routines/artillery-auto.ts`, tool `artillery_auto`) ticks or unticks "Auto targeting" in the window of
an artillery turret on your own planet. Off, the gun fires only by `artillery_aim`; on, it fires by itself at every nest in its
own range, and those nests answer at the gun. A new gun starts with it on: switch a far or decoy gun off before loading it.

| Point | Behaviour |
|---|---|
| Reach | by hand in reach, else [from the map](#settings-from-the-map). It never walks: a gun the map does not open is refused with the reason |
| Which gun | the one whose box holds `x`, `y`, else the only one within 2 tiles; two and in neither box: refused |
| Answer | `gun` (`x`, `y`, `planet`), `was`, `now`, `shells`, `range` (automatic), `nests_known` (spawners and worms inside that range, in sight now or remembered; fogged ones never seen are missing) |
| Nest count | the map is looked over the whole range, in 4 or 16 parts where it does not fit or the list is full; a part not read is named and nothing is counted |
| `dry_run` | changes nothing, same answer; call it before switching a gun on |

`artillery_aim` names the box of each gun in range (`guns`, `auto_targeting`; absent for a gun not in sight).

## turret_targets

`turretTargets` (`rig/src/routines/turret-targets.ts`, tool `turret_targets`) sets the target priority list of turrets and the box
"Ignore unlisted targets" in their windows, and answers `was` and `now` for each turret. Only what differs is clicked; an empty
slot in a list reads as `""`.

| Case | What it does |
|---|---|
| `platform` | every turret of the kind (or the one at "x,y") through the remote view, one after another; the camera is dragged to a turret off screen |
| no `platform` | one turret at "x,y" on the character's planet, by hand in reach, else [from the map](#settings-from-the-map) |
| `dry_run` | reads each list and box, and names the turrets with no list |

Refused: a name the game does not know, more than 10 targets, no such turret, and any change while the platform is between
planets (reading is allowed). A call that ran out of time or was stopped says what it did and leaves out the turrets not tried;
the same call again goes on. A wrong entry left by a failed choice is emptied from its slot.

Smoked on 2.1.28: a gun and a rocket turret on Nauvis, six gun turrets of a platform (about 6 s each with four names). Not run
live: the refusal in flight, dragging to a turret off screen, a platform with rocket turrets.

## ship_wait

`shipWait` (`rig/src/routines/ship-wait.ts`, tool `ship_wait`) reads and changes the wait conditions of a platform's flight plan in the
hub window, from the ground. A stop waits until one of its groups holds; a group is conditions joined by "and".

| Action | What it does |
|---|---|
| `look` | every stop with its numbered groups |
| `set` | the number of one condition: a count, or seconds for `time` |
| `add` | an item-count condition at the end of the last group, or a new group after it |
| `remove` | one condition; the other groups stay apart. Not the only condition of a stop |

`dry_run` shows the stop before and after without clicking.

| Guard | What happens |
|---|---|
| `set`, `add` or `remove` on an automatic platform | thrust is paused before the first click (a half-made condition holds at once) and set to automatic again when the plan reads as meant. The ship may then leave at once when the new plan holds |
| The call fails after the pause, the stop reading as before or as meant (also a button that could not be reached) | automatic is set again and read back; the answer is not ok |
| The call fails and that cannot be done: the switch does not move or cannot be reached, the pause was never read back, a stop is lost or the stop is half changed | `reason` and `line` begin with `LEFT PAUSED` |
| A platform that was paused before the call | stays paused |
| A click removes a stop or changes another one | no further click; `reason` names what was lost, `plan` is the plan as it reads now |
| The ship is under way | it is paused for the edit too and loses speed; `note` says for how long |
| The agents' tool: the edit takes a way out of a stop under the floor | refused before any click in the plan, also with `dry_run`, naming the condition and both numbers. Lifted by an open order that grants `go_anyway` "This once:" (as for [platform_go](#platform_go)). The operator's calls have no floor |

The floor is what `platform_go` writes for the leg after that stop (`waitFloor`), from the ship's layout, known by its thrusters.
With no layout recognised, a Vulcanus stop in a plan of two or more stops keeps its row below:

| Stop over | Magazines in the hub | Each fluid (only when the plan waits for fluids) |
|---|---|---|
| Nauvis | the layout's `depart` (900 without one), more when a stop for cargo needs it | 12,000, or the layout's `depart_fluid` for a round that goes only to planets without supply |
| a planet the layout was measured at (Vulcanus) | 400 | 6,000 |
| another planet, one without supply, a plan of one stop | none | none |

Only what the edit makes worse counts, so a plan already under the floor can still be raised. Removing a whole group is allowed. Unit tested only.
Live checked on a copy of the live save (2.1.28): an `add` of an OR group and its `remove` on a ship waiting over Nauvis. The pause,
the ship staying and automatic coming back were seen. A failed edit, a lost stop and the pause for `set` are unit tested only. Not measured: whether
pausing makes the stop's time condition start anew.

| Not done | Why |
|---|---|
| Adding to a group that is not the last | the window adds at the end of the list; moving a row needs a drag, not built |
| Adding or removing a stop, time or fuel conditions | `platform_go` does that |

A change (not `look`, not `dry_run`) is noted on the team board: `platform_go` then refuses stops that would replace it,
see `replace_schedule` under [platform_go](#platform_go). With `stops` empty it writes nothing: `start` true
unpauses, anything else only looks.

## platform_go

`platformGo` (`rig/src/routines/platform-go.ts`, tool `platform_go`) flies an own space platform from the ground: it looks at the
platform as a pilot does, sets the flight plan in the hub window, and lets it depart or pauses it. Know-how for agents:
[ship-flight](../playbooks/space/ship-flight.md).

| Input | Meaning |
|---|---|
| `platform` | its name; empty when there is one |
| `stops` | 1 to 8 stops, flown in order and then again from the first; they replace the old plan. Over Nauvis with wired tanks, where the ship stands, a load the old stop waited for is kept only while the hub requests it from there or the call names it; left as they are: the loads of a ship tuned with `ship_wait`, a `hold` call, and loads that were added by `hold` or written over after tuning (noted in the ships file's `.kept`, survives a restart) (unit tested only). Empty with `start` true: unpauses, the plan is not written (refused after a stopped call left it half written: repeat that call). Empty otherwise: only look |
| stop | `planet`; `wait_seconds`, `item` with `count` (the hub holds at least so many), `until` requests_satisfied. All it names must hold. Nothing named: 30 s, 600 s where a ready layout was measured (Vulcanus), or it stays there when it is the only stop. The stops of a round trip get more, see [Round trips](#round-trips) |
| `start` | true: automatic. false: paused thrust |
| `min_magazines` | what the hub must hold to depart; 0: `depart` of the ship's layout file (vulcanus-ship 900, cargo-ship 800), 900 for any other ship; to leave a planet in `per_minute` of the layout (Vulcanus) 400. A number holds the ship over any planet. One under what the ship needs there is refused without `go_anyway`; in the plan it never lowers a wait then. The answer names the number used, in the field of the same name |
| `hold` | true: stay longer where it is. `stops` is that one planet with the new wait, `start` is not used, see [Staying longer](#staying-longer-and-turning-round) |
| `go_anyway` | The agents' tool refuses it unless an open order to that agent has a sentence beginning "This once:", "Use" or "You may use" that names `go_anyway` without a negation, "false" or "if"; the operator's CLI needs no order. true: departs now although the pad below still asks for goods (when stuck), a silo loads, the stop waits, or `min_magazines` is under the need. Not to a planet the ship was not proven for, and not on to another planet than Nauvis with a vital part (thruster, chemical-plant, hub, magazine machine) badly damaged, parts missing or only ghosts, or too little fluid: only `min_magazines` 1 with it flies then, and the ship may be lost. Straight home stays free. A damaged vital part, and ghosts away from Nauvis, hold such a departure without `go_anyway` too. The planet where it stands named first: it stays there, on automatic, see [Round trips](#round-trips). Only without a thruster it does not. The plan is the safe one all the same: later stops wait. It does not turn a ship between planets |
| `replace_schedule` | Stops that would drop a planet or a stop from the standing plan are refused without it (`hold` is exempt), tuned or not. Also, once `ship_wait` changed this platform's wait conditions, stops that would replace them are refused before anything changes (also `hold`), naming up to four, the time (UTC) and the one next call that fits (replace_schedule for other stops, to start or pause the same plan, or to send it off with go_anyway; else ship_wait, action add for a hold that adds an item). `dry_run` is answered and only says so. This lasts until `platform_go` writes the stops again (a `hold` keeps the mark; only a call with the same stops as a stopped one finishes it unasked). Every stop of the plan that the new stops lack is named too (`stop gleba is dropped`): in `dry_run`, in the refusal (first) and in the answer. true: they are written and the answer lists them; when this dropped a stop or changed a tuned wait, the tool posts one board line to all (who, ship, new stops, what went), and says so in `note` if it could not. Other changes to a ship nobody tuned are written as asked |
| `min_rockets`, `min_railgun_ammo` | rockets (any kind) or `railgun-ammo` the hub must hold to depart; 0: not judged |
| `turn_round` | true: a ship between planets flies back to the first stop named, see [Staying longer](#staying-longer-and-turning-round) |
| `dry_run` | only look |

| Writing the plan | |
|---|---|
| Only differences are clicked | stops that already wait as wanted stay: after the current stop in a same-round change, from the first stop when it is the next one. So a repeat of a cut-off call goes on where it stopped (a half-typed stop is typed anew) |
| A rocket for the ship is loading or rising | the answer is ok: `set, leaves when the rocket is in and this call is made again`. The game does not start a touched plan by itself |

| Result | Seen where |
|---|---|
| place or way, state, speed, km to go | panel beside the remote view |
| `fuel`, `oxidizer` (thrusters and tanks), magazines per `gun-turret` | pointing at each thruster, tank and turret |
| `hub_magazines`, `plan`, `stops` | hub window |
| `damaged` | health bars, cracked foundation |
| `not_ready` | what is missing or broken: the table below, and the number of damaged foundation tiles |
| `layout` | the ready layout this ship is, known by the places of its thrusters |
| `note` | what is short although it flies; low fuel; critical spares the hub has none of; a planet without a measured flight; magazines over Vulcanus; a stop too short to load; a plan that is not safe, or has only one stop |
| `warning` | the hub is full and no firearm-magazine fits in, with the largest stock no flight needs; thruster, hub, magazine machine or chemical plants under half of their health. In every answer, also of a look or a refusal. With `dry_run` or `start` over a planet also: what the drop slots still hold (a ship that leaves takes it along); it refuses nothing |
| `next` | a step that can be done where the platform is |
| `ledger` | the [ship ledger](#ship-ledger): in a look and in a refusal |

| Missing | Over Nauvis | Over another planet | Under way |
|---|---|---|---|
| No thruster | refused, nothing is changed; names the other platforms (their thrusters are not read) | the same | the same |
| No thruster built, but a ghost of one | refused, nothing is changed; `next`: `platform_build`, or wait for the hub | the same | the same |
| A thruster without fuel or oxidizer, no `gun-turret` | plan set, stays paused | plan set, stays paused | flies on, `note` |
| Parts or foundation that are only ghosts (named) | plan set, stays paused | departs, `note`: the hub may lack the part there | flies on, `note` |
| A turret under 10 magazines, too few magazines in the hub | plan set, stays paused | a ready layout over a planet in `per_minute` of its file (Vulcanus), under 400 in the hub or 10 in a turret: plan set, stays paused; `next`: `launch_rocket` from a silo there. Only the hub is short and it waits by its plan: it waits on. Else departs, `note` (an empty gun turret is held: see the empty turret row) | flies on, `note` |
| Too little fuel or oxidizer in tanks and thrusters | under `depart_fluid` of the layout file (vulcanus-ship 22000, cargo-ship 13000), 12000 for any other ship: plan set, stays paused; with [wired tanks](#wired-tanks) automatic, it waits by its plan | a ready layout over a planet in `per_minute` of its file (Vulcanus), under 6000: plan set, stays paused; with wired tanks automatic, when nothing else is missing and its stop there, as now set, waits for them. Else under 9000: departs, `note` | under 9000: flies on, `note` |
| A turret under 5 magazines and a hub without room for one | plan set, stays paused; `next`: `orbital_drop` first | the same | flies on |
| An empty turret of any kind, gun turrets too, over every planet where it does not wait without supply (gun turrets under 10: the rows above); fewer rockets or railgun rounds than asked | plan set, stays paused | the same | flies on, `note` |
| No free slot in the hub (a full hub stops the crushers and the thrusters starve) | plan set, stays paused | the same | flies on |
| Damaged foundation | departs, `note` | departs, `note` | flies on, `note` |
| No spare `thruster`, `space-platform-foundation`, `pipe` or `storage-tank` in the hub | departs, `note`; a look says it in `next` too | the same | not said |
| A first flight of a ready layout to a planet not in `proven` of its file | refused, nothing is changed | the same | the same |
| The same with a ship that is no ready layout | departs, `note` | the same | flies on, `note` |

With a turret empty the refusal says what to load and does not offer `go_anyway`; the switch still lifts it.

These gates are judged only while `platform_go` runs. A departure by an automatic plan, later rounds too, is not checked again: the ship
can leave with an empty turret.

A first flight is one to an unproven planet other than the one where the ship stands. Under way, the planets of the plan it has are
let through; over a planet they are not, so the next departure there needs `go_anyway` with `min_magazines` 1 again. The way home is never
held. Reason for the rule: a vulcanus-ship sent to Fulgora lost its only thruster to the asteroids, without a spare. cargo-ship is proven for
Fulgora and Gleba too. Both are under `no_supply` in its file: nothing holds it there and its stop ends by itself, unlike the tables here ([ship.md](ship.md#to-fulgora)).
Magazines a leg, least to most: Vulcanus 150 to 170, Fulgora 240 to 310, Gleba 104 to 186 (the ship of 272 tiles, four round trips on a copy of the play save, 29 Dec 2026).

### Ship ledger

Tool `ship_status` `{platform}` reads it from the ground and changes nothing. With several ships and an empty `platform` it opens the
map and gives the list instead: one line a ship, where it is and what holds it. For one ship, a line each:

| Line | Holds |
|---|---|
| hub | slots used and free (cargo bays included), contents |
| turrets | by kind: place and ammunition of each, or `EMPTY` |
| ammunition | hub and turrets together; belts are not counted |
| fluids, thrusters | tanks and thrusters by fluid; each thruster |
| spares | repair packs and foundation in the hub |
| reactor | temperature, fuel cells, burnt result |
| requests | count, item, planet, how many are aboard |
| at risk | hub items the landing pad below requests: it takes them |
| gates | each departure gate as have/need, `SHORT` when it holds the ship |

`ship_request` says in `note` when the pad below requests the item too.

When it is held for fluids or magazines, `reason` says in one sentence how much is missing and in about how many minutes the ship makes
it, at the rate in `per_minute` of its layout file; for any other ship at that of the slower measured ship. Away from Nauvis with parts that
are only ghosts it names no time, since what makes the fluids may be missing: `platform_build` first, then `launch_rocket`. Numbers: [ship.md](ship.md#fuel-how-long-it-takes-and-how-little-is-too-little).

With `start` true the answer lists what the hub holds (`hub_cargo`, without the critical spares). Kinds that `launch_rocket` sent
up to this platform from the planet where it is, in the last 20 minutes of game time, and of which the hub holds less than was sent,
hold the start once: `reason` names them (`1000 of 2000 plastic-bar`), and the same call again within 2 minutes starts. The launches are noted in
`launches.jsonl` beside the team board. Not said: what the ship uses up itself (ammunition, fuel, repair packs, iron-plate on a ship
that makes magazines from it), space-platform-foundation (the ship lays it itself), nor what others launched. A start by
`platform_go` ends the search for everything launched for that ship before it; any call that sees the ship elsewhere ends it for
what was launched over other planets. A ship that leaves and returns by its own plan, unseen, is not noticed. Not verified live.

### Round trips

After the first start the ship flies by itself, so the plan itself must be safe. With two stops or more, also with `go_anyway`:

| Set by the tool | Value |
|---|---|
| Over Nauvis: item count, firearm-magazine | at least `min_magazines`; beside another item to wait for as a condition of its own |
| Over Nauvis, tanks wired to the hub | the facts under [Wired tanks](#wired-tanks) |
| Over Nauvis, tanks not wired: time passed | at least as long as empty tanks take to fill: cargo-ship 33 min, vulcanus-ship 63 min, any other ship 35 min |
| Over a planet in `per_minute` of the ready layout (Vulcanus): item count, firearm-magazine | at least 400, or `min_magazines` when that is less; beside what the call asked |
| The same planet, tanks wired to the hub | also 6,000 of fuel and of oxidizer: the most one leg used from there (5,400) and a reserve |
| The same planet, a stop that waits for cargo or requests | at the latest 1200 s after it came, or `wait_seconds` when that is more, it leaves without the rest, as soon as magazines and fuel are there: goods nobody makes would hold it until its guns are empty. `note` says so. It also goes as soon as only 440 to 400 magazines are left, whatever is on board: its guns use 8 a minute more than it makes, and under 400 no condition would let it go any more |
| The same planet, a stop that names nothing: time passed | 600 s; `note` proposes `item` and `count`. A shorter `wait_seconds` is kept, `note` says it is too short to load |

| Case | Behaviour |
|---|---|
| The ship stands over Nauvis, tanks not wired, and that stop is the first | it goes to the end of the plan, because the time would start anew: once checked, the ship leaves at once. Not when the stop waits for cargo or requests: then it waits the whole time too |
| It waits over Nauvis by such a plan | a look says so. `start` true lets it leave at once when it is ready, else it waits on, whichever stop the call names first |
| `go_anyway` and `start` where it waits, over Nauvis or Vulcanus, the next planet named first | it leaves at once |
| `go_anyway` and `start`, the first stop named is the one where it stands, and the ship is paused or its plan is another round (one stop, three stops, half set) | the plan is set with that stop first, the ship stays, on automatic, and leaves when its wait holds. `note` says how to send it off |
| A call was stopped half way: chat, attack, a killed agent | the ship stands paused, `reason` says so. The same call again ends as the first would have, at whatever click it was stopped (unit-tested against a fake). `runtime/ships.json` keeps until then that the tool paused it, the plan it had where it stood, and where it flew: under way it flies on to the same planet |
| Another order after a stopped one | ends as it would have without the stopped one: what the stop where the ship stands waited for before counts on, what the stopped call left unfinished does not. A stopped call that had reached the switch to automatic is done: the next order finds its plan |
| `hold` after a stopped call | after a stopped `hold`: the wait is set and the ship is on automatic again; it stays paused when the stopped one left a condition of another kind half set, `reason` asks for all stops with `start` true. After any other: refused, it stays paused, nothing is changed, for the plan may lack stops and conditions. `reason` asks for all stops with `start` true |
| The same order again at its goal: `go_anyway`, the first stop named is the one where it stands, on automatic | the plan in force is just what the tool would set now: nothing is changed, "done already", what is still unloading, and when it leaves. It is another one (longer, or by the clock): the new one is set, the ship stays and leaves by it, `note` names the old one. To send it off now, name the next stop first |
| `start` would send it off while the landing pad below asks for goods the hub holds | refused, also with `go_anyway`, with the list and the seconds. When nothing has gone down for 60 s, as the calls of this agent saw it (the pad is full), `go_anyway` lets it leave |
| A plan set, or only changed, while a silo below loads a rocket for the ship | the game shows "no schedule" and never takes the plan up, also not when the rocket has come. The tool switches the request groups of the hub off, thrust to paused and automatic, and the groups on again, also when the call is stopped. The ship waits or leaves by its plan, the rocket is loaded again. Where the stop it stands at waits `until` requests_satisfied, the groups are on again before automatic, or that wait would hold with nothing asked for and the ship leave empty; they go off once a stay, also over several calls and agents (`runtime/ships.json`). When the silo loads again at once, `reason` says to wait until the requests are in the hub and to give the same call then, or how to send the ship off without them; until then its latest time does not run. This order is unit-tested, not yet seen in the game. One already on its way up must come first: the call waits up to 50 s for it, then `reason` says to call again |
| The groups are still off (the agent was killed, a click was lost) | `runtime/ships.json` names them: the next `platform_go` or `ship_request` of any agent, also a look, ticks them and `note` says so. A group a person switched off stays off |
| `start` without `go_anyway` would send it off while a silo below loads a rocket for it | refused, with the seconds left: until the load has not grown for 180 s, or 600 s in all, as the calls saw it. Then the same stops let it go. `go_anyway` does at once |
| It waits over Vulcanus | its guns shoot more than it makes, so under 400 the wait for magazines ends only when some come up. `note` (and `next` of a look) says the rate, how many minutes those in the hub last (at a stop for cargo: until 440 are left and it goes), and what to send: iron-plate when the layout has an inserter for it from the hub, else magazines |
| It stands there with under 400 magazines | it cannot leave by itself. `warning` of every answer, also of a look or a refusal, begins with ALARM: how many minutes those on board last, and how much iron-plate to load. Only a call sees it: the game tells nobody |
| The plan was set with a `min_magazines` under what the ship needs | a look names both numbers and does not ask to set it anew |
| It is under way with an older plan | left as it is, `note` names the stops that do not wait safely, over Nauvis or Vulcanus |
| It waits over Nauvis with an older plan whose Vulcanus stop does not wait for magazines | the same stops set it anew; not ready, it is then paused until the next call |

### Wired tanks

No wait condition sees the tanks, but a hub sends what a red wire brings it to the plan. So with two stops or more, circuit-network
researched and every tank within reach of the hub's wires, the tool draws a red wire from each tank to the hub as a player does (Alt+R,
tank, hub) and reads it back. The stop over Nauvis is then one of two groups, whichever holds first:

| Group | Holds when |
|---|---|
| Facts | 120 s, in which all a full hub holds for the landing pad goes down (measured; a clock, the plan cannot see the pad); `depart` magazines in the hub; `depart_fluid` of fuel and of oxidizer; nothing left of each item another stop names; up to 8 loads the hub requests from nauvis on board (not iron-plate and magazines: they are eaten on the way; `note` names any others) |
| At the latest | a full refill of the layout and a fifth (cargo-ship 2376 s, vulcanus-ship 4536 s), or `wait_seconds` when that is more, `depart` magazines, and 12,000 of fuel and of oxidizer (one leg, and about the 6,000 it leaves Vulcanus with): a full landing pad or a request nobody serves does not hold it for ever, empty tanks do |

| Case | Behaviour |
|---|---|
| `start` over Nauvis while something is missing | automatic: it leaves by itself when the facts are there |
| Not researched, out of reach, or the wire does not hold | the plan waits by the clock, `note` says why. A plan by facts that is in force stays; when a wire is lost the ship leaves no planet by itself: a look says which tank, and the same stops with `start` true over a planet draw it again. When the tank is lost, `note` says so, and `go_anyway` sends it off |
| Wires | drawn only over a planet, after every check that may refuse. Q empties the hand once and is not pressed again before the client shows it: with an empty hand it would pick what is under the cursor, and the next click would not open the hub. When one does not hold, those of this call are taken away again, or the answer names the one that stands |
| A plan by the clock is in force | over any planet the same stops with `start` true make it one by facts |
| The same round again over Vulcanus, or over Nauvis by facts | changed in place: the stop where the ship stands is kept or made stricter, it does not leave. Only conditions that differ are touched; a stop is taken out and added again when it has one too many. `go_anyway` sends it off |
| `hold` over Nauvis | goes above both groups: seconds raise the latest time too, an item or the requests lift it to a day |
| "All requests satisfied" | not used by itself: a request for iron-plate from any planet never holds, the magazine machine eats it |

### Staying longer, and turning round

| Case | Behaviour |
|---|---|
| `hold` where it waits | the new wait is added to that stop, or its number raised; nothing it waits for is dropped or lowered, the other stops stay, the switch ends as it was. `min_magazines` is added in the same way. A higher count is one click; anything else pauses the ship for some seconds and the whole time of the stop counts anew from then, over Nauvis the long one. The new wait stays in the plan for later trips until a later call sets that stop anew (other stops, `go_anyway` and so on); over Nauvis a load added this way is not dropped for want of a hub request. The answer says both |
| `hold` under way, for another planet, with an item the hub holds already, beside conditions the tool does not know, or after another call that was stopped half way | refused, nothing is changed |
| `start` true while it waits away from Nauvis, the new plan begins elsewhere and the hub is under the number needed | its plan holds it there (a single stop, or it waits for more magazines than the hub has and at least 400): refused, nothing is changed: "the hub has 473 of 570 magazines, and its plan lets it leave with 500". Else the new plan is set and the ship paused. A look with the same stops says it before |
| Between planets, the same round, whichever stop the call names first, also with `go_anyway` | "the ship is already under way to nauvis": it flies on, only what its stops wait for changes |
| Between planets, another round whose first stop is not the one it flies to | refused, nothing is changed: how far, how many magazines, when it lands, and what turning costs |
| Either with `turn_round` | it turns only when the hub holds enough for the way back, at 400 magazines for a whole crossing (measured: up to 396), or when the way back is at most half of the way on. For a ship that is no ready layout nobody knows, it turns |
| Between planets, the stop it flies to stays the first | later stops and waits may change. The ship is paused meanwhile, about 8 s, and slows from 157 to 4 km/s; `note` says so, a look beforehand |

A new plan is read back before the switch goes to automatic; when it reads differently, the platform stays paused.

| Measured (2.1.28, 1280 x 720 window) | Fact |
|---|---|
| Stops offered | the planets discovered, in the game's order |
| A rocket launched for the ship | the ship waits for it: its plan let it go while the rocket rose, it left 26 s later with the cargo aboard. A rocket still in the silo does not hold it |
| Goods for the pad | three pods at a time, 10 stacks of one item each; the next three go when those have landed, about 22 s later |
| Plan touched over a planet while a silo loads a rocket for the ship | the game shows "no schedule", also long after that rocket has come (45 s and more, seen for 2 min in a real game). Paused and automatic while it is loaded or rises change nothing; once it has come, or with the request groups off, they start the stop |
| A plan on automatic that the game has not taken up | a call that starts it tries the switch for about 50 s and then says how long it tried. A `dry_run` look begins with `SCHEDULE NOT RUNNING` and the call that starts it (tested against a fake only). `ship_wait` and `ship_request` do not read the flight state and do not say it |
| A half-loaded rocket when the request groups go off | its cargo moves into the silo's trash (326 iron-plate, seen on a copy of a real game) and stays there; the rocket stays ready. When the ship asks for that item again, robots bring the cargo from the trash back into the rocket: nothing is lost |
| Wait conditions offered | 12: all requests satisfied, any request not satisfied, any request zero, circuit, damage taken, inactivity, item count, passenger not present, passenger present, request not satisfied, request satisfied, time passed. No fluid count: only the circuit condition sees them, over a wire |
| Not used by the tool | the other eight conditions, interrupts, unload box, the arrow that sends it to a stop at once |
| Pause on the way | slows from 126 to 12 km/s in 6 s, then drifts on at 10 km/s |
| New plan on the way | taken at once; with another first stop it would turn round |
| Repair by the hub | with `repair-pack` in it, about 12 health a second, one part after the other, the thruster before hub and chemical plant: a thruster (300 health) from 33 to 100 percent in 17 s with 3 to 4 packs. Without a pack nothing is repaired |
| Paused thrust and automatic again over a planet | "time passed" of the stop starts anew: held 50 s after 25 of 40 s, it left 50 s later |
| Test platform (83 t, 1 thruster) | Nauvis to Vulcanus, 15000 km: about 100 s, up to 180 km/s, 6500 of each fluid |
| Vulcanus ship (1 thruster), five round trips on a lab server | at most 12037 of each fluid from Nauvis, 8875 back; up to 744 magazines a round trip, with those from belt and turrets |
| Call | look 1 to 2 s, two stops 4 s, six stops 10 s |

| Limit | Behaviour |
|---|---|
| The game's tips lie over the buttons for about 10 s after research | waited for, up to 12 s |
| The hub window shows about 9 rows | scrolled |
| Conditions set by hand that the tool does not know | shown in words; the same plan is then set anew |
| A stop in the middle of a new plan | windows closed, the platform stays paused; the answer says so |
| Magazines on belts, thrust, the "damage taken" number | not read |

## drive_to

`driveTo` (`rig/src/routines/drive-to.ts`, tool `drive_to`) drives a car or tank over open land to a far place and gets
out there. The way is made in `rig/src/drive-path.ts`, the driving is in `rig/src/drive.ts`.

| Input | Meaning |
|---|---|
| `x`, `y` | the place; 40 to 1500 tiles away |
| `dry_run` | only say which car, how far, how long |

| Step | What it does |
|---|---|
| Car | the nearest of its own that stands within 50 tiles, else the one in the bag, put down on free ground beside the player. Somebody else's is named, never taken. With none near, the refusal names where its own car stands |
| Fuel | reckoned for the planned way before every drive: the engine (tank 600 kW, car 150 kW) for the seconds the way takes, and half more (coal 4 MJ, solid-fuel 12, rocket-fuel 100, wood 2). With less it does not start: `reason` says how much the way takes, what the vehicle, its trunk and the bag hold together and how much is missing; the dry run says the same in `note`. It gets in first and fills up in the vehicle's window, from the trunk, then the bag, up to twice what the way takes (there and back) when there is as much and no enemy is within 40 tiles. A new way under way is reckoned again, and a dry tank is filled from trunk and bag up to 3 times in one call. With none to add and too little for the longer way it stops while some is left (not with an enemy within 40 tiles). When less is left at the end than the same way takes, `note` says for how many tiles |
| Way | the least driving time over the known map, where land nobody has seen counts three times: a way over known land up to nearly twice as long is preferred to one through the dark. The dry run says when nobody has seen the land within 100 tiles of the place, or how much of it (from 10 %): a nest there is likely. The answer and the dry run say in `note` how many tiles lead through the dark and which nests within 100 tiles of the way it passes, and how far off. Water, cliffs, trees, rocks, buildings and standing trains stand in the way, and so do the ends of underground pipes, which a walker steps over: whatever the car's own collision mask meets. Belts, rails, rail signals and heat pipes do not. It goes round a row of pipe ends. Only when they close every other way, or alone keep it more than 2 tiles farther from the place than wanted, it passes between them, at walking pace and straight: car and tank only where 2 tiles are free between pipe ends. A gap of 1 free tile is not driven. When no gap is wide enough, `reason` names the pipe ends. 45 tiles kept from known nests, also those only the team knows, and from the places where one of the team died; 28 when there is no other way. Never nearer to a worm than its reach and 4 tiles where its kind is known (small 29, medium 34, big 42, behemoth 52), 42 where it is not, and 42 to any nest that came in sight in this call; where the car or the place itself lies nearer, no nearer than that. Where nothing else is left it passes a place of a death, never a nest, and `note` says so. Slanted cliffs count with their true shape |
| Where a car does not drive | within 40 tiles of a nest or a worm, or of a group of more than 3 enemies this agent has seen in the last 10 minutes (on the map or the screen; a look that shows the place without them corrects it, a restart forgets it). It drives round them where the land allows; else it refuses before it starts, in the dry run too: `reason` names what stands there and `next` the choice, the tank or walking behind gun turrets. What stands within 40 tiles of the start counts only where the way comes nearer to it. Asked again at every new way. A tank keeps to the row above. Decided because a car past 9 medium biters was lost |
| People | those within 200 tiles (on foot or in a vehicle, in sight) are driven round, some 4 tiles off. Under way it looks for them ten times a second: past somebody within 10 tiles of the way at 7 tiles/s; somebody on the next 40 tiles of it: it brakes to a stand and makes a new way. It never rolls back into anybody. Nobody makes room for 5 s, or 13 stops: it ends, and `next` says to ask them |
| Driving | as fast as the room beside the way and the next curve allow. Land not charted before is driven at 12 tiles/s, slower than a medium biter runs (14.4); once it shows and is free, at the speed of open land |
| Enemies in sight | looked for every 10 ticks on any land: nests spread, also where the map was charted long ago. It sees only what the map shows round the player, never what lies under fog. A nest or worm the way was not made for, within 40 tiles of the way ahead: it turns away. So does a tank before a crowd of 30 on the next 90 tiles (a car goes home, next rows), and when it lost 8 % of its health in 4 s with 4 enemies or a nest in reach ahead. More enemies behind it than ahead: it drives on |
| Turning away | it turns round while it brakes, to the side that has room, and goes back along its own track until the nest is 80 tiles off, no enemy is within 35 and none in sight comes after it: within 40 tiles, or closer by 4 tiles/s or more (at most 30 s). There it makes a new way, round those that still come. No room to turn: it brakes along the way until there is. Each crowd that comes after it, and every other of 4 or more in sight, is a place of its own the new way leads round. Once some came after it, a second crowd does not turn it round again: it drives on, or it would go to and fro between the two. A new nest still does |
| Turning home | a car with a group of more than 3 within 40 tiles of the way ahead: at once, without a stop, `reason` "turned home: 4 enemies ahead at 442,20, more than a car gets past". A car whose way leads on into land nobody has seen, when it loses health with enemies that come after it, or 4 or more come after it for 3 s. Any car with more than 15 that run after it, a tank with more than 40, for 1 s; on the last 80 tiles to a place without loaded turrets, either with more than 5, and a car when more than 3 would be upon it once it stands. Not when loaded turrets stand within 40 tiles of the place: there it brings them. It drives [to a safe place](#where-a-drive-ends) |
| What it saw | is on the team's nest list at once, so every walk and drive of the team keeps off it |
| It ends because of them | the nest is less than 45 tiles from the place, no other way is left, or it turned away 5 times. `reason` names the nest with its place, spawners and worms seen; `next` says how far to keep off, and `clear_nest` where that is still possible |
| Unknown land | when the way grows to more than 1.5 times its first length (plus 150 tiles) it stops there, and `next` names the way back |
| After a crash | `reason` or `note` names what it ran into ("a pipe-to-ground"). It backs off some 5 tiles and makes a new way from a stand; the same place three times, or 8 crashes: it gives up |
| End | within 7 tiles of the place, not on a belt; where the car comes no nearer, up to 45 tiles off, and `next` says how far to walk |
| Out | the player gets out and stands beside the car. With an enemy within 25 tiles it stays in the car, however the call ends, and `note` says so |
| A new order, the time limit | the drive goes on and ends at the first safe place: no enemy within 25 tiles, and either a loaded turret of the team within 18, or no known nest within 100 and on the map no enemy within 64 or coming closer. For an urgent order (URGENT, POWER) it turns towards the nearest loaded turrets of the team, when no enemy is within 40. After 90 s it leaves its way and drives [to a safe place](#where-a-drive-ends). `ended` is true, `next` says that the order waits and that the same call goes on. Away from turrets the player stays in the car. A chat line does not end a drive |
| A stop of the process or of the task, a read that fails | ends it at once; the player stays in the car unless the place is known to be safe. While it is fuelled only loaded turrets of the team within 18 tiles say so |
| Its own failure (stuck, no way) | see [where a drive ends](#where-a-drive-ends). It gets out only under loaded turrets of the team, or where no known nest is within 100 tiles and no enemy at all in sight; else it stays in the car, `note` says so, also that there is no fuel, and `next` says that `walk_to` gets out |
| Whose car | the record of what the agent owns names the place once the car stands (it waits up to 1 s). Under way the record follows once a second with the speed, so a killed process finds its car again: no farther than it can have rolled since (40 to 120 tiles), and only when the game names this player as the car's last user. In doubt it is not the agent's: it is not taken, and the record stays |
| A car that is gone | found missing by a call or a dry run, or driven more than 1 tile away by a teammate: every agent's record of it at that place goes at once (`cars-gone.json` beside the board, one file per surface), so nobody is sent there. One put down there later counts again. Not gone: an empty car of that name stands within 5 tiles of the place (it was pushed), or somebody is within 2 tiles of it (sits in it). Then every record stays, `reason` says which of the two, and `next` says to ask in chat |

### Where a drive ends

No call ends while more than 5 enemies (3 for a car) come after the vehicle, one is within 25 tiles, or a known nest is
within 80 and no loaded turrets of the team stand within 18. It drives to a safe place first (`run` in `drive-to.ts`,
`rig/src/escape.ts`): the nearest loaded turrets of the team up to 1500 tiles off, else where the call began. It ends
earlier where no nest is within 100 tiles and nobody has come after it for 5 s (15 s after more than 5 did, 3 for a car:
they run on out of sight). Turrets are a safe place only with no enemy within 25 tiles and no crowd (more than 5, whether
they seem to follow or not) in sight for 5 s. Safe within 150 tiles of the turrets it drives to: it still drives on to them.

| Off | How |
|---|---|
| At once | of some 25 ways over the open ground round it (a turn to either side, then up to 120 tiles straight) the one on which the fewest enemies reach it, off the nests. No search of the map, no stop |
| Home | the way there is planned while it drives and taken in motion, with a turn onto it that is free, off the nests, not slower than 9 tiles/s with a follower within 20 tiles, and in which they take at most 5 % of its health (reckoned; up to 20 % after refusals). No such turn: it drives on away from them and plans again a second later. With more than 5 after it (3 for a car) the way keeps off every enemy in sight, else off groups of 4 or more. A car also plans again when its way home leads into those it left behind: 8 medium biters it met head-on destroyed it |
| At the turrets with a crowd | past them at speed, 60 tiles on, and back, up to 4 times, for them to shoot at what follows; then on, away from the crowd |
| Held up by enemies | backs a little and takes the best way from there, 25 times at the most |
| The gun of a tank | fires (Space) while an enemy is within 20 tiles. Its magazines must be in the tank already: the drive loads none |
| At the most | 120 s, then it ends where it is, seated, and `note` says that no safe place came |

| End | Before | Now |
|---|---|---|
| At the place, 5 or fewer behind it (3 upon a car) | gets out, seated with one within 25 tiles | the same |
| At the place, more behind it, no loaded turrets there | stopped there | turns 80 tiles before it, to a safe place |
| A new nest less than 45 tiles from the place | turned back along its own track, through those that followed, and stood 80 tiles off | turns when the nest comes in sight, to a safe place |
| A new nest by the way | back along its track, then round it | the same with 5 or fewer behind it; with more: to a safe place |
| More than 15 (car), 40 (tank) behind it | drove on | to a safe place |
| A car hurt or followed on the way into the dark | planned the way home from a stand | plans it in motion |
| No way any more, the way grows too long, turned away 5 times, too many new starts | stood there; with an enemy within 25 tiles back along its track for up to 20 s, given up when held once | to a safe place |
| Stuck, or crashed again and again | the same | to a safe place |
| A group of more than 3 ahead of a car | turned away at 12, drove past fewer | turns round at once and drives home; the same call is refused while it remembers them |
| Crashed or shut off with more than 7 (car), 20 (tank) behind it; held up 5 times by more than 5 | planned from a stand, or pushed on up to 40 times | to a safe place |
| A new order, the time limit | first safe place on its way; after 90 s where it was | the same; after 90 s to a safe place |
| Somebody stands in the way | stood there | to a safe place when it is not one |
| No fuel any more | stands, seated | the same: it cannot drive |
| The process or the task is stopped, a read fails | brakes, seated unless it is safe | the same |
| Destroyed | says where | the same, also when it happened on the way to safety |

| Answer | Meaning |
|---|---|
| `position`, `from_target` | where the player stands, tiles left to the place |
| `tiles`, `seconds` | driven, and the time of the whole call |
| `car` | name, place and health; for `insert_into`, `take_from` and `pick_up_entity` |
| `crashes`, `note`, `next` | what went wrong, damage, what the trunk holds, the next step |
| `note`: "36 follow you: go on at once, or stop only beside loaded turrets" | more than 5 enemies within 100 tiles ran after it in the last minute of the drive (the most seen at one look), and no loaded turret of the team is within 18 tiles of the end |

| Trunk | |
|---|---|
| `insert_into` with name car or tank | into the trunk (80 stacks); fuel fills the fuel slots first |
| `take_from` | by item, with or without a count |
| `pick_up_entity` | the car and all its cargo come into the bag |

| Attack | |
|---|---|
| In the car | drives on, near or far; but turns away from a crowd or a new nest ahead, a car home from more than 3; held up by a few biters it backs a little and goes on along the same way, 12 times at the most; neither the alarm nor a broken belt line cuts the call |
| On foot on the way to the car | hurt and an enemy within 15 tiles: the call ends |
| Sitting in the car after a call | while the model thinks, self-defence looks at the map every 0.6 s: an enemy within 40 tiles or one that comes closer (within 2 chunks, 64 to 96 tiles), and it drives away (`rig/src/routines/drive-away.ts`; an empty tank is fuelled from trunk or bag first), at once over the open ground round it, then towards the nearest loaded turrets of the team (none that this agent has seen empty or gone since they were loaded; the note on the board is corrected), else 250 tiles away from them, to the first safe place; a tank shoots meanwhile. The model is told in one line. Not with a loaded turret within 18 tiles, unless the car or the player is hurt. A running tool is not cut for it: then the model is told, as before. A drive that failed (no fuel, no way) is tried again after 10 s |
| Sitting in a tank | it stays (2000 health): it leaves when it loses health, or when more than 30 come. Health lost between two looks more than 3 s apart (a long tool ran) does not count. With loaded turrets within 20 tiles a bitten tank stays and shoots, 15 s at a time, and the model is told. Of turrets on the screen only their ammunition counts; a note of the team counts only for a place off the screen. When none is loaded any more, the tank is under 40 % of its health, or its gun does not fire or is empty, it stops shooting and drives away at the next look (0.6 s) |
| On foot with the own car or tank within 20 tiles | also while a tool works there (`gather`, `insert_into`) or it fights there: when more than 5 enemies come over the map or are on the screen, or a big or behemoth one is on the screen, the tool or the fight ends, it gets in and drives away, whatever its magazines. With no magazine at all it does so for any. 5 or fewer it fights beside the vehicle. Not with a loaded turret on the screen. With loaded turrets of the team within 40 tiles it fights towards them, and drives only from more than it can shoot |
| The enemies are at the vehicle first | then it counts as not there. Reckoned from the places on the map, the speed of the fastest kind this agent has seen (none yet: a medium biter) and the body's own; enemies within 5 tiles of the body do not count, nor does the race within 2.6 tiles of the vehicle |
| Coded upkeep between steps | rests while the player sits in the car: it would get out. Only power and boilers go on, within 100 tiles of a loaded turret of the team ([the coded duties](#the-coded-duties)) |
| A walk that starts in the car | gets out first. With an enemy within 25 tiles it stays in the car and fails, and the reason names `drive_to`; so do the legs of a fight and every tool that walks. It gets out among enemies when the car has under 25 % of its health, or `drive_to` failed within 5 tiles of there in the last 2 minutes (forgotten at a restart), and says so |
| The car is destroyed | the answer says where and what the trunk held; the player is on foot |

| Measured (2.1.28) | Fact |
|---|---|
| Car | 5.4 degrees a tick with A or D held, only while it rolls; brakes from 21 tiles/s in 0.9 s; coal: 0 to 18 tiles/s in 1.8 s, about 25 at the most |
| Key press | shows after 4 ticks, after about 20 in the first seconds after a join or on a slow machine: the driver measures it and reckons with it, and drives slower above 8 ticks. Up to 20 ticks it keeps to the way in the simulation, at 30 it swings up to 8 tiles off |
| Pedals | W and S changed in the same frame, or a pedal held until the car stands: it goes on braking until both are up. The driver leaves 3 ticks between them |
| Reversing | A and D turn it the other way round. Away from enemies that come from ahead it turns round backwards, where the ground beside it is open |
| What a car survives | 15 medium biters round a standing car: 450 health in about 2 s. It gets away when it rolls before they are there: it needs some 40 tiles. In the open it does 20 to 26 tiles/s, medium and big biters 14, big spitters 9 |
| What a tank does not survive | live, evolution 0.6: 40 medium and big biters and spitters came after it 360 tiles out in land nobody had seen. The way out it took ended after some 45 tiles, no turn onto the way home had room, it came to a stand among them and 2000 health were gone in 10 s. In the simulation with patches of wood it is lost in 10 of 24 such drives, over open ground it comes home. Not solved: bring followers to turrets before they are that many, or keep to open land |
| 600 tiles off through forest, lakes and cliffs, three seeds | 35 to 59 s (623 to 1066 tiles driven), on foot 70 to 120 s; no damage |
| Through a base of 4697 belts, poles, pipes and machines | nothing hit, but 58 s for 420 tiles: on foot 41 s |
| The look for enemies in sight | 0.8 ms with none, 4 ms (95 %: 6.5 ms) with 500 biters on the screen, every 10 ticks |
| Land in sight round a player | the chunk it is in and 2 more on every side: straight ahead 64 to 96 tiles, shown 3 to 12 ticks after a chunk border is passed |

Does the vehicle turn away outside the reach of a new nest that comes in sight at the worst place, 64 tiles ahead?

| Tiles | Car, 26 tiles/s | Car, slow client | Tank, 17 tiles/s | Tank, slow client |
|---|---|---|---|---|
| speed (a slow client, 20 ticks a key, drives slower) | 26 | 16.6 | 17 | 10.9 |
| until the chunk shows (12 ticks), the look (10 + 2) and the key (5 or 20) | 12.6 | 12.2 | 8.2 | 8 |
| forward in the turn, braking (car 13, tank 5 tiles/s2) | 5.9 | 3.6 | 14.9 | 8.5 |
| **left to the nest** | **45** | **48** | **41** | **47** |

A big worm reaches 38 tiles and biters notice from 30, so full speed is safe on land not seen for long. A behemoth
worm reaches 48: it may hit the vehicle in the turn. Braking to a stand instead would leave a car 30 tiles and a tank 29.
The game shows a player nothing about when a charted place was last seen, so `dry_run` cannot say it.

## Fighting from a tank

The hands in `rig/src/tank.ts`, working (live tested, 2.1.28, flat ground). They are no tool; [tank_nest](#tank_nest) uses them.

| Function | What it does |
|---|---|
| `loadTank` | beside the tank or in it: shells, piercing magazines and fuel (one kind, or one for each slot) from the bag into their slots, spares into the trunk, read back from the window. `unpack` takes out of the trunk first what the bag lacks. Counts are at least so many: it moves whole and half stacks |
| `readTank` | health, speed, the chosen gun, rounds in every slot, fuel, trunk: seated, with the tank's window open, or of the own tank at a given place (this last not yet read in a client) |
| `chooseGun` | cannon or machine gun with C, the game's next-weapon key, read back. The game never changes to an empty gun, so that is refused |
| `shootFrom` | shoots from where the tank stands until the target is dead or nothing is in reach. A gun that is to fire and does not, or is empty, ends it with the reason and `mute` |
| `circle`, `shuttle` | an arc round a point, or a short way to a place, shooting on the way or not (`shoot: false`). Everything solid is driven round, own turrets too, and nothing is nearer to the circle's point than 5 tiles inside it |
| `shootWhileDriving` | the gun in the same steps that steer, for a way of one's own |
| `unstick` | what a tank does that has not moved for about a second: one thing a second, back, forward by another heading, a shell at the tree or biter before it (never with anything own within 20 tiles ahead), forward to the other side. None is done twice at a place before all were tried; the machine gun fires meanwhile |
| `repairTank` | gets out, repairs with packs from the bag, gets in. Refused with an enemy within 25 tiles; one that comes sends it back in |

| Rule of the gun | |
|---|---|
| 3 or more biters within 24 tiles | machine gun (Space), 20 tiles |
| Else a spawner or worm within 35 tiles | cannon (Shift and Space): the shell flies to the mouse. Not with an own building within 1.5 tiles of its line or a teammate within 8, nor when the line was not looked at (the lines to all in reach are): then the next target, or the reason says what stands there |
| A silent gun | an enemy in reach and no round gone for a second (the cannon 2.5 s; time the gun still turns does not count): every key up, the right gun chosen, pressed again. After two such tries it is given up. While driving it goes on trying |
| Which biter first | the one the gun points at, not the nearest: the gun needs 1.4 s for half a turn, and among biters round the tank it would only turn |
| The view | zoomed out until 35 tiles show on every side, and back at the end. A client just started can follow the wheel a second late or not at all: it is turned again until the view is wide |

| Measured (2.1.28, no damage research) | |
|---|---|
| Cannon | a shell every 1.5 s; two kill a spawner of 1400 health; turrets 6 tiles behind it were not hit |
| Machine gun | 15 rounds a second standing |
| Ten medium biters chasing it round a circle of 27 tiles | four runs: all dead after 16 to 27 s, one or two turns, 200 to 235 rounds where counted, 3 to 8 damage taken |
| 148 tiles straight on, with and without shooting | 14.4 s both; 0.4 and 0.2 tiles sideways |
| Brakes | 5.4 tiles/s²: 27 tiles and over 3 s from full speed. Every way of a tank is planned with 5, also by `drive_to`: it slows down earlier before people, curves, crashes and the end |
| Turns | on the spot 1.3 radians a second, with A or D alone; a car cannot |
| Placing, loading and picking up turrets | works from the seat, up to 8.3 tiles away |
| Held at a shore, 4 biters and spitters beside it | two runs: off after 4 s, at its goal after 10 s, 413 and 425 of 2000 health lost |

**Spitter acid.** Never stand in it: a puddle stays about 30 s, and each size of spitter or worm has its own acid that slows by
itself. What a tank does in it (puddles put down by script, 2.1.28):

| Acid of | Tank standing, coal | solid-fuel | rocket-fuel | Rolling at 6 to 10 tiles/s, coal |
|---|---|---|---|---|
| one size | starts, about 1 s later than on clean ground | - | - | keeps 10 |
| medium and small | starts, 7 tiles/s after 3 s (10.5 on clean ground) | - | - | - |
| big and medium | **does not move at all**, only turns | starts, 7.6 after 3 s | starts, 11.6 after 3 s | slows to 5 to 6, comes through |
| big, medium and small | **does not move at all** | does not move | starts, 9 after 3 s | slows to about 4, comes through |

Standing among 6 to 15 spitters of mixed sizes it loses 130 to 160 health a second. When they are dead the puddles go on: 100 a second, after 12 s still 50.

## tank_nest

`tankNest` (`rig/src/routines/tank-nest.ts`, tool `tank_nest`) clears a nest of up to 30 spawners and worms from inside a tank, with
20 or 40 gun turrets behind it. Up to 8 measured in a client; above that only in the lab and against a fake. The model names the nest and starts it; the rest is code, about five decisions a second. Measured
runs: [nests.md](nests.md#measured-in-a-client).

| Input | Meaning |
|---|---|
| `x`, `y` | the nest; everything linked to it by gaps of up to 40 tiles counts |
| `dry_run` | what stands there as far as the team has seen it (`sight` says how old that is), `bring`, `lacking`, the place of the block, the way; `advice` names what is lacking before a `drive_to` to a far nest, or says about how long it takes: the way, 4 s for each turret to put down, 160 s for the rest |

| Needs, by spawners and worms together | up to 6 | 7 or 8 | 9 to 14 | 15 to 30 |
|---|---|---|---|---|
| cannon-shell | 20 | 50 | 50 | 50 |
| piercing-rounds-magazine | 500 | 800 | 1000 | 1300 |
| gun-turret | 20 | 20 | 20 | 40 |
| repair-pack | 15 | 30 | 40 | 50 |
| Seconds of one call, the way home on top (60) | 420 | 420 | 420 | 840 |

Also a tank within 50 tiles or in the bag, 60 coal (or 20 solid-fuel, 3 rocket-fuel: the tank burns a coal in 6.7 s; kinds may be
mixed) and heavy-armor or better. The shells are a wish: with 80 % of them it goes. What the tank holds counts, parked too, with
the shells, magazines, turrets, packs and fuel in its trunk; what the call needs in the bag is taken out at the start.

The own tank parked farther off counts with what it held when this agent last saw into it: the dry run says where it stands
(`tank`) and `advice` says to walk there. The call without `dry_run` refuses until the agent is within 50 tiles of it.

| Above 8 together | |
|---|---|
| Block | its front, not its middle, keeps the 58 tiles. For 40: the same lane, 3 wide and 7 deep on each side, put down from three stops along the lane; under 30 turrets down: given up |
| Waiting place | 24 tiles behind the front, on the lane, or the nearest free place within 10 tiles of that; none: no block there. The turrets stand between the tank and what follows |
| Larger on arrival | a nest that shows a larger size at the block: turrets, time, kit and waiting place follow it. Something lacking: `lacking: ...`, nothing is put down |
| Enemies too near to repair | hurt under 70 % and turned back from every pass: the reason says so, not trees or water |
| Refill | between two passes, when nothing is within 28 tiles, turrets that show empty get magazines from the bag or trunk |
| Given up for good | half the turrets gone, or the tank under 40 % and not repaired: it drives back to where it got in, says so, and leaves the turrets (`broke_off`) |

Refused: more than 30 together, a behemoth worm, and a nest with no side where a tank has room (below): the answer (`nearest`) names the
side that came nearest, how wide its lane is and where. Nothing is loaded or moved then. When a block of an earlier call still stands
there, its turrets are fetched first, or named in `left_standing` when the nest has grown up to them. The need for up to 6 is the use of the lab runs with room to spare.

| Step | What it does |
|---|---|
| Side | a place for the block, 58 tiles from every known nest and 17 outside every worm's reach, from which a free lane 18 tiles wide leads to 32 tiles from every spawner and worm, with no water, cliff, tree or building in it. What one side does not reach must have a lane from a second one. When no place keeps off the other nests, the answer names the nest that has to go first |
| Way | at most 250 tiles by itself; for a longer one the answer says `drive_to` and where. 10 biters at the tank before the turrets stand: back to where it came from |
| Building | drives there (up to three times when it comes to a stand beside the place), puts 20 turrets down from the seat, each loaded before the next (a call that ends here leaves none empty), a lane 6 tiles wide between them |
| Pass | out between the turrets, along one side of the lane, round at its end some 28 tiles from the target and home on the other side, shooting, never standing out there and never outside the lane |
| Back | 6 biters within 24 tiles, 3 spitters within 20, or health under 70 %: it turns round in the lane at once, or goes on when it is past the turn |
| Waiting | between its turrets, so that what spits at it stands in their reach. When acid shows on the tank it rolls 4.5 tiles on, twice at most |
| Loading | between the turrets, when the machine gun holds under 5 magazines and the bag or trunk has some. Back at a block that stands, it reads which of its turrets are empty and fills those, or picks them up when no magazines are left |
| Repair | under 85 % health, only with no enemy within 25 tiles, also before the first drive. At most 60 s, and never longer than the call has left. Under 40 % and not repaired: `next` says why and names `repair_area` |
| Block moves | next target farther than 82 tiles, or (once) when what is left has no lane from this side |
| Cleared | picks the turrets up, looks at the map again; kills and what is left go to the team's nest records. On tight ground a turret 8 tiles from the lane can stay behind: `left_standing` names it, also one left at an earlier place of the block |

| Ends early | Then |
|---|---|
| 420 s (840 s above 14), a new order, a chat line, health under 40 % (above 8 only when it can be repaired: else given up for good, above), no shells, under 8 turrets left (above 8: under half) | drives between the turrets (above 8: behind them) and stays in the tank. The block stays; the same call goes on from it; `next` names what to bring when something is used up. For an hour a turret of it that falls is not listed for rebuilding |
| No magazines anywhere (`the magazines are used up`) | the same: the block stays, `next` says how many to bring |
| The cannon stays silent with shells in it | ends with that reason, not with trees, cliffs or water; the block stays and the same call goes on |
| Under 12 turrets could be put down, or they could not be loaded | picks them up; `next` says what to bring for the same call |
| The screen cannot be read four times in a row, the map does not open three times, or another failure under way | drives between the turrets and ends with the reason |
| 480 s (900 s above 14) | the way home is over too: the tank stands where it came to, and `next` says where |
| A stop of the process | at once, keys released, still in the tank |
| Tank destroyed | runs on foot to the middle of the block. It does not get out before: see [nests.md](nests.md#measured-in-a-client) |

## repair_area

`repairArea(x, y, radius)` (`rig/src/routines/repair-area.ts`, tool `repair_area`) repairs by hand: repair pack in the hand,
left button held on each damaged thing until its health bar is gone. Turrets first (worst first), then belts, inserters,
drills, poles, the rest.

| Point | Behaviour |
|---|---|
| Knowing damage | health bars on screen, plus what an earlier call left damaged |
| Packs | crafted when none is carried, enough for the damage seen (at most 20). Not with a full bag: it says to put something into a chest |
| Limits | 100 damaged things are read from the screen at once; more are reported as "call again". A walk that fails is reported, not ok |
| Stops | a moving enemy within 20 tiles, a hit or a loss within 60 tiles of the area in the last 5 s, a stop signal, 120 s |
| Returns | repaired, still damaged, what is missing, packs used |

Duty: between model steps and while waiting, an agent within 30 tiles of a turret below 60 percent health repairs it and
what is damaged within 8 tiles of it. At most once in 3 game minutes, not within 30 s of a fight, one agent per turret.
Its turn: [The coded duties](#the-coded-duties).

| Duty only | Behaviour |
|---|---|
| Parts | crafts packs only with twice the gears and circuits they take in the bag; checked before walking |
| A turret it cannot mend | left for 10 game minutes, doubling each time (at most 160); the next worst is taken |
| Any other run that mends nothing (no materials, no crafting) | the gap doubles each time (6, 12, 24, at most 48 game minutes) until one mends something |
| Parts or packs arrive after a run failed for want of them | the doubling ends: it runs again 3 game minutes after that failure |

Measured (2.1.25): 6 turrets at 5 to 60 percent and 10 belts at 30 percent, packs crafted on the way: 47 s, 4 packs. A
biter arriving stopped it within 1 s. Inserters, drills and poles are not live tested.

## Facing

`place` with a direction turns the cursor with R first and reads the built entity back. Two entities ignore it: an offshore pump takes its
facing from the shore and cannot be turned after it is built (the result says the facing it got), and a steam engine has two ways only
(asking south builds north, west builds east; both measured). `rotate` on either still fails.

## Where the hands stand for a click

Some things turn in steps of 45 degrees (the flamethrower turret; the answers name the ways between
"north-east" and so on, the parameters keep four names):

| Fact (measured 2.1.25, flamethrower turret) | So |
|---|---|
| R on the item in the hand turns it 45 degrees | `place` presses twice for each quarter turn |
| R on the built one only turns it round | for any other way `rotate`, `build_plan` and `build_ghosts` leave it standing and say the next step: look for enemies, `pick_up_entity` (its oil is lost), `place` with the direction |

An assembling machine can be turned only once its fluid recipe is set: `build_plan` sets
the recipe, then turns it (proven against a fake only).

`place` of a flamethrower turret also says on which sides its pipe connections are.

`place` and every click on an entity in reach (open, insert, take, rotate) first take the few steps that put the target
where a click can use it (`Player.standForClick`, `standOff` and `standCandidates` in `rig/src/player.ts`). Working;
live-tested at window 1280 x 720, zoom 1.5, GUI scale 1.25 (the view shows 7.5 tiles above and below the character and 13.3
to each side, so a target 8 tiles up or down is in reach but off screen).

| Rule | Value |
|---|---|
| Distance | within build or normal reach minus 1.5 tiles |
| Edges | one tile in from every window edge |
| GUI over the world | the rectangles of the hotbar, shortcut bar, tool slots and the minimap column, read from the game's widget tree (`Player.guiRects`, kept 10 s), plus half a tile |
| No widget tree | the measured bands: 62 points at the bottom and 160 at the right, scaled with the GUI scale |

Measured: a click straight below at 6.5 tiles lands on the hotbar (the bar is 479 to 812 points wide, from 660 down), the same
height 5 tiles to the side lands on the world. The right column only covers the top 245 points.

When the character is not at a clickable spot, `standCandidates` lists spots best first: the nearest, the same mirrored
about the target, then a ring 2 tiles round it; every one has the target clickable. `standOff` skips spots that are water or
inside something (one obstacle read around the target), and walks to the others in turn: at most 3 walks and 15 s in all.
After every walk, ended short or not, it checks from where the character really stands: a clickable target is ok. If no spot
works it fails with `cannot stand anywhere to click X, Y: water or obstacles on n of m sides` (and the walks tried, with the
last walk's reason). `place` checks reach again after the move. `hover` fails with `off screen (under the hotbar or the
side panel)` for a point on a GUI rectangle, `off screen` outside the window, `out of reach` and `not placed (blocked ...)`
as before.

The agent tools that take a name with x and y (look_at, open_entity, take_from, insert_into,
put_in_slot, pick_from_slot; `agent/src/near.ts`) also accept a point up to
1.5 tiles off: with nothing of that name there, the only one close by is taken and the answer says
where it is. Two or more are listed, not guessed. look_at walks up to 250 tiles first, 800 to a thing of ours.
A name the game does not have (`chest`) is answered with what stands within 1.5 tiles.
rotate and pick_up_entity act on the given point only: with nothing there, the failure names what
stands within 1.5 tiles and where.

## look_shore

A look, not a routine (`Looks.shoreNearest`, `rig/src/shore.ts`). No arguments: where is the nearest shore a pump fits and the agent can walk to.
Working live (see Measured); not verified with two agents on one lake.

| Step | What happens |
|---|---|
| 1 | Opens the map. Zooms out in up to 3 steps: squares of half side 48, 100, 150 tiles round the agent (or the lab, from `setup_power`). Each step reads only the rectangle the map showed (`clipBox`), charted land only. |
| 2 | Pump spots nearest first, 8 tiles apart at least. Each stand tile is tested with the walk's path planner from where the agent stands (6 tests at most; spots over 160 tiles away are not tested). |
| 3 | Stops at the first step with a spot that has a way on foot. A spot with no way (island, behind water, walls, cliffs) is not read again in later steps and is listed last. |
| Time | 45 s for the whole search; no new step starts after it. |

Answer: up to 3 spots `{x, y, facing, stand_x, stand_y, distance, walk_tiles, reachable}`, then up to 2 with `reachable: false`,
`steps`, `seconds`. No spot: `ok: false` and one line: no water charted within N tiles (with the direction of the nearest uncharted
land), water but no way on foot, or water but no free shore. Remembered like any look; building near water makes it stale.
`Looks.shore(near)` (a square round a given point, no way-on-foot test) stays for tests. The tool takes no coordinates: the API
allows 24 optional tool parameters in all and the registry is at that.

## Hands outside routines

`clearBelt(from, to)` (`rig/src/routines/clear-belt.ts`, tool `clear_belt`) empties a belt that is choked with the wrong item: it
picks up at most 10 pieces at a time with what lies on them and lays them again, up to 150 tiles.
Yellow, fast and express belts are lifted, each laid again with its own item; undergrounds, splitters and turbo belts stay and are listed in `skipped`.
Measured in a game: 30 tiles in 76 s, the rest of 50 in 17 s. A stopped call says where the belt is open.

**Standing belts are left as they were** (`rig/src/routines/belt-guard.ts`; unit-tested; not yet run against a game since its read was fixed). A belt clicked
onto a standing one turns it and takes no item, so a click that lands a tile off leaves no other trace. `route_belt`,
`build_plan` and the builders that use it, `lay_belt`, `clear_belt`, and `place` and `rotate` of a belt read the belts within 2
tiles of their own tiles before and after.

| A standing belt afterwards | What happens |
|---|---|
| Faces another way | turned back; listed in `belts_repaired` |
| Plain, fast or express belt is gone, its tile free of belt parts | laid again; listed in `belts_repaired` |
| Its tile holds another belt, underground belt or splitter (upgraded or replaced) | left alone; ok false, `belts_broken` |
| Another player stands within build reach of it | left alone; ok false, `belts_broken` |
| The call was stopped or taken over | no mending clicks; ok false, `belts_broken` |
| Cannot be put right, or an underground belt or splitter is gone, or it no longer leads into the next one | ok false, `belts_broken` with the tile and the direction it must have |
| Other end of an underground belt the call works on (`rotate` turns both) | part of the work, not checked |

For a turned or removed belt the reason names the repair call (`rotate` or `place` with the name, `x`, `y` and `direction`)
and says to repair it now unless a teammate meant the change (the board and the chat tell). Only a tile that holds another belt
part now says look and ask. If the belts cannot be read the call goes on, and the first result of the run says so in
`belts_unchecked`, with the reason (`route_belt` and `build_assemblers` do not pass it on; it is then only in the run's
log). A unit test checks the entity fields the Lua reads against the game's API description
(`rig/test/unit/lua-entity-fields.test.ts`, skipped without `runtime/`). A change by a player
who has walked away, or who works from the map view, is not recognised and is put back. The team board is not consulted.
`build_assemblers` is never ok while `belts_broken` is set.

**A halved line is told on a look** (`look_at` on a belt, `belt_line`; unit-tested on a made-up world, not yet run against a
game). An empty piece that runs into a curve from behind makes the line from the side fill one lane only: the answer names the piece,
to take up if the other lane is not wanted. It is not named when something puts onto the piece, or when the free lane may be
wanted: further along lies another item, something else loads the line, or it serves machines that burn fuel (built or ghost).
Every output of a splitter is followed. Nor is it named when the use of the free lane is not known to the end: a splitter on
the way has another input, a ghost belt lies ahead, an underground entrance has no exit, an inserter takes from the line and
does not put into a machine or a container, the machine it feeds may need something the side line does not carry (a recipe
with another solid ingredient, or none that can be read), land is not shown, or 1500 belts are used up (one count for all pieces of a look). A side-load onto
another belt ends what is followed. If the read of these pieces fails, the answer ends with `belt hint broke: ...`.

**Who lives on a belt is told first** (`beltStakes` in `rig/src/belt-line.ts`; checked once in a game with `rotate`).
`place`, `rotate`, `pick_up_entity` and `mine` of a belt, `lay_belt`, `build_plan` (and so `build_ghosts`), and
`route_belt` with `join` follow the belt before they act (at most 400 belts for a cut and 400 for each join). Each
connected run of a plan is judged by itself, at every place it joins. The first call does nothing and says why; the
same change to the same tiles again within 2 minutes is done, by whichever tool and with whatever reason. This is a warning, not a ban.
An underground entrance puts nothing on the tile in front of it (its exit does), so a line that only passes underneath is
not named; an exit is not fed from behind, a splitter only from behind; turning one end of a pair swaps both ends.

| The call would | The answer names |
|---|---|
| turn or take away a belt, and machines past it would get nothing any more | the machines, the end, the items; the way out is a splitter on that tile |
| feed a standing line with an item it does not carry | the items, the line's machines and end |

No warning when no inserter feeds a machine from that part, when a drill or another belt still brings the same item, or
when the belt is put back where its ghost stands. A splitter put into a line never warns. When the belt cannot be followed the call goes on and says so in `note`.
`clear_belt` and coded routines that lay belts are not covered.

A `clear_belt` that leaves the belt open is ok false and names the `lay_belt` or `place` call that closes it.

`layBelt(from, to)` (tool `lay_belt`) and `placeInserter` (tool `place_inserter`) are single procedures in `rig/src/build.ts`.
`layBelt` refuses a run that would turn a standing belt out of a line that goes on beside it. It takes the L-shaped route that is green, walks beside each stretch within reach (halved while its ends do not fit the screen), reads where the body
is just before the button goes down, drags with the left button held and reads
every tile back (a missing tile is placed, a wrong-facing one turned). Reasons: `missing transport-belt: have N, need M`,
`both routes are blocked at X,Y by NAME`, `belt at X,Y: ...`, `timeout`.
`placeInserter({at, carries})` builds an inserter so it carries toward a direction, hovers it, reads its pickup and drop tile and what
stands on each, and picks it up again when the arm points wrong. It takes every inserter item in the bag (`inserter`, `burner-`,
`long-handed-`, `fast-`, `bulk-`, `stack-inserter`); a long-handed one takes and puts two tiles away.

## Moving items with the fewest clicks
`rig/src/transfer-plan.ts` picks the shortest list out of the ways the game offers; `player.ts` sends
the clicks of one plan together, looks once and plans again from what is true then. Checked against
every click sequence on small cases, against a fake window, and in a running game (2.1.25: chests, furnace,
assembler, centrifuge, silo, roboport, gun turrets; true counts compared on the server).

| Way | Input | Moves |
| --- | --- | --- |
| `all` | Ctrl+left on a slot | every stack of the item |
| `halves` | Ctrl+right on a slot | half of every stack, rounded down but at least 1 |
| `stack`, `half` | Shift+left, Shift+right on a slot | that stack, half of it (rounded down but at least 1) |
| `hand` | click, right clicks, click | the rest: a stack or half taken up, single items put down or back |
| hand to machine | Ctrl+left, Ctrl+right on the entity, Z | the stack in the hand, half of it (rounded down), one |

| Rule | Value |
| --- | --- |
| Too many moved is fewer clicks | the surplus goes back (not into an output slot) |
| `about` | when the exact number needs more than 3 single items or 3 more actions: 80% of it to half a stack more. The agents' tools ask for it; coded routines do not |
| Less moved than clicked | planned again, at most 3 such looks |
| A way that moved nothing, or too much | not used again in that call; named in `swarm.transfer.failed_ways` |
| Limited chest | slots behind the red X do not count as room |
| Module slots full (`insert_into`) | other modules there: refused with one `pick_from_slot` call (role `modules`) for each slot to free (one line on a repeat within 10 minutes); the same module in all: `moved` 0, nothing to do |

### Magazines by half stacks

A gun turret takes up to a stack (100) from the hand, and the hand is a full stack again after each give
while the bag has more, so one Ctrl+right gives 50 (measured on 2.1.25). `insertInto` with a count of
10 or more, without `exact`:

| Rule | Value |
| --- | --- |
| What will do for `count` | 80% of it to half as much again, or 25 |
| Many magazines carried | up to 50 more than `count` each |
| The call in all | a quarter more than asked or half of what is carried; hardly more carried than asked (less than a quarter or 20): never more than asked |
| No whole or half hand fits | half of a bag stack is taken up (E, right click, E), if that gives a number that fits; else single presses (Z) |
| Each turret still to come | keeps 8, or an even share when there are fewer |
| Too few for all | an even share for each |
| An enemy within 40 tiles | the same for a count of 10 |

## refuel_round

Fuel for every burner machine the agent placed or looked at, and a fresh look at each. Tool: `refuel_round`
(`rig/src/routines/refuel.ts`). Working and unit-tested; live test `rig/test/live/refuel.test.ts` (Factorio 2.1.25, peaceful map).

| Parameter | Meaning |
|---|---|
| `target` | fuel items each machine holds afterwards (the tool takes 1 to 50; the playbook says 20) |
| `reserve` | fuel items that stay in the bag; never spent (the playbook says 10) |
| `machines` | `name@x,y` list; an empty list means every remembered burner machine (`agent/src/known.ts` kinds `at` and `placed`) |
| `maxSeconds` | 240 (the tool) |
| `lookOnly` | (upkeep, version 2) walk and hover only: no coal needed, nothing inserted, inventory not read |
| `priority` | (upkeep) machines visited first and filled to the target; the others share what is left |
| `collect` | (upkeep, version 2) `{items, above}`: a visited machine holding more than `above` of an item (plates, bricks above 50) has that item taken from its output slot only (`take_from`; an input of the same item stays) and is hovered again; the row has `took` |

When the fuel above the reserve cannot fill every machine, it is shared over the machines still to visit (each gets at most
its share, rounded up), so the last ones are not left dry. The coded final sequence of a charter run uses reserve 0.

Coal sources for the fetch (`coalChests`, shared with fuel upkeep):

| Chest | Counts as a source |
|---|---|
| Looked at, held coal | yes, with that count (the chest keeps 10, or 20 when it feeds a machine through an inserter) |
| A coal drill drops into it, never looked at | yes |
| A coal drill drops into it, looked at empty | when the estimate reaches the smaller of the coal needed and 10: last count plus 0.125 coal a second (half the drill's 0.25) for the seconds since the look, counted only while the drill's own last look showed fuel (26.7 s a coal) and no stopped status |
| The same, drill seen `no_fuel` or out of fuel by reckoning | no; the line says to gather a little coal by hand and fuel the coal drill first |
| The same, found empty on 2 visits in a row | no for 5 minutes (the memory kind `coalvisit`) |
| Any other chest looked at empty | no |

The line and the `refuel_round` refusal say it is an estimate (`probably holds about N coal by now (empty T s ago)`). The take
re-reads the real content; the look after it restarts the estimate. Unit-tested; live: `agent/test/live/upkeep-coal-refill.test.ts`.

It orders the machines by nearest neighbour and 2-opt from where the body stands, walks only when a machine is more than
6 tiles away, hovers it (`refresh`), adds `min(target - held, carried - reserve)` with `insertInto` (exact count), and hovers again,
so the facts that fuel and working goals read are fresh. A machine it cannot reach or see is listed in `unreachable` with the reason
(`walk: ...`, `look: ...`, `nothing there any more`, `out of time`); the others are still done. Result:
`{ok, item, target, reserve, carried, left, machines: [{name, x, y, had, added, now, status, note?}], unreachable, seconds}`. If the second hover fails, only that machine's fact is made stale. Fuel upkeep's line repeats `now` and `status` per fuelled machine (`after fuelling: NAME at X, Y holds N fuel, STATUS`), so the claim and the goal check read the same numbers.
When the bag holds too little coal for the machines (fuel above the reserve is less than they need) and the tool has fetch hands, it first fetches coal like a player
(version 3, `FetchOptions`), in this order:

| Source | Rule |
|---|---|
| Coal chest in Memory (a chest last seen holding coal, or one a coal drill drops into) | nearest first; `take_from` through the guarded hands, so a chest of another agent is refused and the reason names its owner; the bag keeps only what the round needs: the coal the machines are short of (boiler target included) less what the bag holds, plus the bag reserve (at most 10 taken from a chest). `take_from` moves every stack of coal at once (no smaller take exists), so what the bag does not need goes back in the same visit, in a `finally`, and the hand is cleared there too (a stop between the two leaves the coal in the bag, and the line says how much). The bag keeps the need rounded up to whole stacks (at most 49 more than needed); everything else goes back as whole stacks only, one gesture each: with the chest window open, left click a stack in the bag, then left click a chest slot that fits it (one holding coal with room, else an empty one, read from the window, so other items in the first slot do not matter). A Ctrl+click on a bag stack moves every stack of that item, so it cannot give back a part. A full chest leaves the stack in the bag and the line says so. Only when the chest would end under its keep amount (10, `COAL_CHEST_KEEP`) and machines are not dry, the keep amount goes back by single right clicks into slot 1. The line reads `took 50 coal from the wooden-chest at X, Y (it held 300, 250 went back), left 250 in it`. If a put-back fails the line says how much coal is still in the bag and the chest fact is made stale. Machines come first: while a dry or low machine (under a quarter of the target) still lacks coal, a chest at 10 or fewer is taken too and only what is left above that need goes back; the chest is looked at again afterwards. Measured (Factorio 2.1.25, one boiler at 3, two empty drills, 300 coal and 20 iron plates in the chest): 12.5 s, chest 250, bag 13 after fuelling. The hands' `putStacks(e, item, n)` (`Player.stashInto`) gives the stacks back, `putBack(e, item, n, slot)` the few single items; `agent/src/upkeep.ts` wires both. A take, taken or refused, voids only that chest's look: the looks at machines stay fresh |
| Hand-mining (`gather` coal) | only when no chest gave coal and a coal patch in Memory is within 60 tiles; time is capped so fuelling still fits the 240 s |

It takes what the machines need plus the reserve. A stop (a chat line, for example) ends the fetch: ok, `interrupted: "chat"`, nothing visited.
With no source it fails as `you carry N coal ...; looked for coal: <chests tried and why not>; <patch known or not> (nothing was visited)`.
Fuel upkeep takes from chests with the same code (`takeCoalFromChests`), once per round for all drills and furnaces; with no chest known it says so once (`you carry no coal and no remembered chest holds any`): a chest the agent never looked at is not known. A boiler last seen with no water for over 2 game minutes while another boiler works is offered to the model once as a tidy job (`Tidy job: ... pick it up`); code never picks it up. A boiler last seen with no water (`no_input_fluid`) is never fuelled: the boiler rung goes to another boiler; when it is the only one known, upkeep says `the boiler at X, Y has no water: connect it to the pump` once per 3 minutes. A coal drill that drops on the ground is not a source: it holds one piece.
Without fetch hands a short bag fails at once (`you carry N coal, and R must stay in the bag as the reserve, so none can be spent`) without walking. A chest the guard skips (a teammate's, or refused before) is reported as `did not try to take coal from the CHEST (it held N): it is off limits to you`, not as a failed take. A sense that throws (a dead character) ends it as `{ok: false, reason, machines so far}` after releasing input. The charter
driver runs the same routine in its final sequence and, as fuel upkeep, between model steps ([goals.md](goals.md)).

**Fuel estimate.** `estimateFuel` gives, per burner machine the agent looked at, the seconds of burning left: the fuel the
look showed (items times their energy from `data/gamedata.json`) divided by the machine's power, less the time since the look.
A machine seen idle (waiting for items, no ore, output full) burns nothing, so its estimate does not fall for 5 minutes;
after that it may have restarted, and the time beyond counts as burnt. That it is idle is no reason for a trip: upkeep walks to a
machine seen low, or one that was working and whose burn time says it must be low now.

Upkeep also leaves a machine alone when a screen or look it remembers shows an inserter putting into it from a belt, a machine or
a chest (`suppliedByInserter` in `rig/src/fed.ts`). A pickup seen holding only items that are no fuel (an ore belt or chest, a
drill on ore) does not count; unseen or empty does.

| Supplied or belt-fed machine | What upkeep does |
|---|---|
| Fuel last seen is spent, or dry for over 2 minutes | hovers it if it is on screen (24 by 13 tiles, at most 4 a step, once per 2 minutes each); never walks to it for this |
| Seen dry twice, over 2 minutes apart | fuels it by hand like any other, until a look shows fuel again |
| Dry for over 2 minutes and not seen with fuel since | says `no coal reaches N furnaces near X,Y: run a coal belt to them (route_belt, build_smelter) and check the inserter`, at most every 10 minutes |

A far one seen dry once is told but not walked to until a look nearby confirms it. An inserter the agent never saw is not known.
The map view is not used. Unit tested; not verified in a game.

A stale look still counts; the next look replaces the estimate. A machine that was only placed has no estimate.

**Upkeep thresholds** (`agent/src/upkeep.ts`, game time):

| Rule | Value |
|---|---|
| A round starts when a machine has under | 120 s of estimated fuel |
| It visits the machines under | 300 s (a short tour: nearest neighbour and 2-opt) |
| A drill that mines coal (every machine's fuel comes from it) | starts a round under 240 s, is visited under 900 s, and is visited first and filled to the target (it may take the whole bag before the others) before the others share what is left |
| A machine unreachable twice in a row | no short retry; skipped for 10 game minutes or until a later look at it; the model is told once ("cannot reach NAME at X, Y: free a way or fuel it by hand") |
| It fills each to | 25 fuel items (a drill burns about 2.2 coal a minute, so 10 minutes or more) |
| No walk without coal | a round starts only when the bag and the coal chests and drills known hold 10 coal (or all that is needed, when that is less); it fills what it can. For a dry coal drill any coal is enough, and then only it is visited; a burner drill counts as one unless its last look shows something other than coal under it. Without that no walk; looked at again every 90 s |
| Fuel is missing | said once, with the machines that stand still (8 by name) and the nearest coal patch; again only after a round fuelled something or no machine was low. A dry boiler has its own line, once when low and once when dry |
| Between rounds at least | 300 s; at most 20 rounds and 10 no-coal notes per run |
| A round that moved nothing (no fuel in, no plates out; also a walk to chests that gave too little) | each further one makes the wait at least twice as long, up to 30 min. When too little coal was left, 30 coal coming to hand (looked for every 90 s) end the wait. A dry coal drill does not wait: with any coal at hand it is visited alone after 90 s, until 12 such visits in a row moved nothing |
| After a short round or an unreachable machine | the next attempt may come after 90 s, at most 12 times per run; then 300 s again |
| After coal was taken from a chest | a chest or drill that stands no more is forgotten; else it is hovered again, so its fact is fresh for the reserve goals |
| Mid-task (after the first step of a task) | waits, unless a machine is estimated empty |
| While a window is open | never |
| With an item in the hand | not, unless a machine is estimated empty; the line then says "hand cleared" |
| Wall time of one step | 60 s for the chest walk and the round together; the round ends between machines and reports the rest |
| Furnace output | a round (fuel or watch) empties a visited furnace whose output is above 50 (half a stack) and says so in its line |

**The boiler comes first** (version 4; `boardBoilerTeam` for teams). A boiler burns what the plant draws, 1 W is 1 J/s, so
4 MJ of coal feeds 100 kW for 40 s. Upkeep reckons the draw from the electric machines the agent looked at (lab 60 kW, assembling
machine 75 kW, electric drill 90 kW, inserter 13.2 kW; at least 100 kW, at most the boiler's 1.8 MW) and replaces it with the rate
measured between two looks that both saw the boiler working. Any fuel counts, in coal by its energy; a boiler on another fuel that shows no `no_fuel` counts as holding at least 3, also with the slot empty. Working, unit-tested; live test `rig/test/live/boiler-fuel.test.ts` (a lab and an assembling machine draw 135 to 211 kW, 2 to 3 coal a minute; Factorio 2.1.25).

| Rule | Value |
|---|---|
| Trigger | the boiler's fuel runs out within 180 s, and the trip is worth it (next row); its own clock, not held by the 300 s gap or by a build in hand; a window open or an item in the hand still defers it |
| Worth a trip | within the 180 s trigger, the boiler holds under the line (the coal that burns in 150 s at the measured rate, at least 25, at most a slot less 10) and the fill adds 10 coal or more; or it runs dry within 90 s (always). A trip takes about 40 s plus the fetch, so the line grows with the draw. Seen at 2 / 7.7 / 14.6 coal a minute (unit-tested): a trip every 415 s / 215 s / 55 s, filling 14 / 28 / 14 coal (a slot of 50 lasts 205 s at 14.6: that is the advice's case). Before: at 14.6 a trip about every 30 s adding 0 or 1 coal |
| Order | before any drill: the step fuels the boiler alone, the drills follow in the next slot |
| Too far | a boiler (or its feed chest) more than 150 tiles from the body that needs fuel is never walked to by this step, with or without coal, also as a starved plant or in a blackout. It is told to the model and posted on the board once (again only after it was seen with 3 coal or more); nearer boilers are served first. A power shortage look leaves out a far dry one. A lead order and the model's own `walk_to` are not affected |
| Blackout beyond the leash | the power alarm does not walk there either; it stays open for a nearer agent. With no power at all the model reads "ALL POWER IS OUT at X, Y, N tiles from you" and that `walk_to` is open, X, Y is the dead network's plant (a boiler not last seen with coal; else the pole read), never a boiler seen with coal. A dead network counts only when it was read after every network with some power (a far outpost that is dead beside a healthy main network says nothing). Again every 10 game minutes only while that holds: none while it has some power back, again if it goes dead |
| Target | coal for 10 minutes at the rate, at least 20, at most 50 (the slot holds one stack): 161 kW is 25 coal, 270 kW is 41 |
| Coal | the bag, else a remembered chest (the same fetch as above) |
| Team | the agent that reaches the boiler first claims a 5 x 5 area round it on the board; the others read the post `boiler-fuelled X,Y coal=N lasts=M min` and do not repeat it while it lasts. A claim refused for another reason (4 claims held, a build claim or a human's area over the boiler) is no teammate fuelling: that agent goes without the claim. Wired in `run.ts` for `--team` runs with a board; a single agent fuels alone |
| Coal from a teammate | the coal chest of a teammate agent may be taken from by upkeep and `refuel_round` (coal, wood only; the board gets one line per chest per 10 minutes). Who built a chest does not matter: upkeep and fillers take coal from any remembered one, down to the keep below |
| Coal a chest keeps | 10; 20 when a remembered inserter stands in a straight line between it and a machine (it is that machine's supply; facing is not known, so an output chest counts too). Only the agent's own boiler going dark takes a feeding chest under 20, and the line says so |
| Nearest goes | a hand fill, chest trip or fuel-round machine is left to a living teammate (position under 60 s old) that is 100 tiles or more nearer, and beyond 250 tiles to any nearer one; if nobody takes it for 2 game minutes it is done after all (the time counts across gaps between steps of up to 10 minutes) |
| Belt-fed look | a look only, nothing put in. One visit sees every boiler within 32 tiles of the one it is made for, one agent at a time, and notes each on the board. Proven: fed (3 coal or more) on two looks 10 minutes or more apart and on every look between; the proof is on the board, so it outlives a restart. A proven boiler is looked at when nobody has for 10 minutes and the agent is within 30 tiles (not mid-task), or when nobody has for 60 minutes, by the nearest agent (one such walk for the team per 2 minutes). Not yet proven: within 120 tiles when it is reckoned empty, and after 20 minutes from any distance. None of these while an owner's NOW order is open for the agent. A sign of an outage: an open destroyed-alert loss of a belt, underground belt, splitter, inserter or coal drill that carries the boilers' coal as far as this agent remembers (on the belts up from their inserters, seen with coal, a drill on coal), from anywhere; an unknown one only within 40 tiles of a boiler; one seen carrying something else never. With no belt of the coal path remembered (after a reload), a destroyed belt anywhere counts, unless a belt in line with it is known to carry something else; one over 40 tiles off sends nobody while the click on a pole shows the power good; also a belt jam near a boiler or naming one, or a coal drill this agent saw mining that now has no ore. While the team's clicks on poles show the power good, the sign waits 4 game minutes for a repair; with the power failing or never looked at it does not wait. A sign lapses after 10 game minutes, but a near one stays open until somebody has looked for it. Then the nearest agent goes, at most one walk for signs per 10 minutes for the team (but for the second look below). No such look starts in a fight. An agent with a NOW order goes only when the power is short, or for a sign over 4 minutes old while the power is failing or unknown. One look that saw every boiler of the group with coal settles all signs up to then for the team; while a lost part is of the coal path, or may be (no path remembered), it does not, and the next look comes 4 minutes later. The team's marks are a field on the board, not messages. A belt look that saw no boiler is not made again by that agent for 5 minutes. A belt cut with no alert (a player or agent picks it up) is noticed only by the next row or the 60-minute look. During a power shortage these looks give way to the next row. The map (remote view) is not used. Unit tested; not verified in a game |
| Power look | a click on an electric pole within 12 tiles (7 up or down, so it is on screen), its window read (satisfaction, production, its maximum, demand) and closed; once a minute per network for the whole team, between model steps only, never in a fight, no walking, also under a NOW order. A window that could not be read says nothing: it is not counted as good power. With no pole near, a low or no power icon over a connected machine on screen does instead. Short: satisfaction under 98 percent, or production at its maximum with demand above it (a network producing nothing and asking under 50 kW is a stray line). Then one agent, the nearest with coal, else the nearest (offers gather for 10 s), looks at all known boilers and tells the team which are dry and whether fuel lies on the belt; again at most once per 10 minutes and network. All fed: said once, and the boilers are looked at again only when satisfaction is 10 points lower. A round that saw no dry boiler and not every boiler is tried again, three times at most. A boiler taken down or destroyed loses its proof. A team only. Pole window live tested; the alarm and the icon read unit tested or not run |
| Power plants | with the pole window open (a network of 1 MW or more), at most once in 5 minutes per planet for the whole team: the network's demand as asked for (also when it is not met) and its battery charge, and all generators, boilers, exchangers and nuclear reactors of the planet. A look at a network with none of the planet's turbines or engines (an outpost) does not use up those 5 minutes, waits 5 minutes for itself and tells only its own short power, once a game day. A look over 20 ms or one that failed goes to the trace (`duty_error`), never into the alarm above. Everybody hears the rows below. What was told is kept on the board per planet and outlives a restart. Unit tested, the Lua against a made-up game; this version not run in a game (`rig/lab/power-plant.ts`) |
| Parts that stand | 3 or more turbines or engines without steam, exchangers without water (by the water in them, not their status), or boilers without water or fuel, on two looks in a row: how many, the cause first, where, the MW missing and what to look at; once, and once when it is over (fewer than 3 on two looks in a row). While 3 or more stand, the two rows below are not told |
| Power short or running out | once a game day. Short now: satisfaction under 98 percent, or batteries under 5 percent with nothing left over to charge them. Else the night ahead: the charge there is (by day with what is left over until dusk) against the demand less what turbines and engines can make on the exchangers and boilers that have water, heat and fuel. Says MW, how long before dawn (under 1 minute: nothing), and at most two remedies, the cheapest first. No forecast where the sun does not set, on platforms and on Fulgora |
| Wasted reactor heat | once a game day, also with full batteries: a nuclear reactor at 990 degrees or more gives more (40 MW, and 40 for each neighbour) than the exchangers (10 MW) and turbines (5.82 MW) that work can take; says what to mend or build |
| Power shortage | one episode for the team, on the board: it starts when anybody sees `low_power` or `no_power` (told once, quietly, `low-power: ...`) and ends when nobody has seen it for 5 minutes. A dark machine whose network lists producers but no steam engine or turbine starts none: the agent clicks the pole over the machine on screen and reads its electricity window (one answer is kept for up to 2 game minutes). No pole in view, or no window: unknown, and it counts. A `no_power` machine within 10 tiles of a working electric one has lost its pole and starts none, and so does one inserter alone without power while the clicks on poles of the last 2 minutes found every network good. One agent (the board decides; nearest first) looks at all boilers, then nobody for 10 minutes. Only a look that saw every boiler counts; after a partial one another agent goes. After a look that found all fuelled, a worsening (a machine seen at low power now has none; a boiler without fuel or a steam engine without steam turns up) allows one more look at once, at most one per 3 minutes. A boiler found without fuel is filled as usual. All with fuel: said once per episode, `all boilers have fuel but machines lack power: the plant is too small or a pole is missing` |
| High draw | a full slot (50 coal) that lasts under 180 s: the step goes once per 5 minutes |
| Advice | each boiler trip at a draw where a full slot lasts under 5 minutes, with no feed pair remembered, puts this in the trip's top line, at most once per 3 minutes: `The boiler burns about N coal a minute: I am walking to it every trip. Build a feed now: a chest beside the boiler with a burner inserter between them (place_inserter), then fill the chest: I keep the chest topped up`. It stops once a feed pair is remembered. Team play: one board post per 10 minutes. No cap on trips. Nothing is built by code |
| Feed chest | a burner inserter (or inserter) standing next to the boiler's box (1 tile or less from its edge; when its look carries a drop target, that is the boiler) and a chest one tile further out on the same line (pickup side), from the agent's own looks and placings. While the chest is reckoned to hold fuel of any kind, counted in coal by its energy (last look, less the boiler's rate since) the boiler is not hand-fed, except that a boiler that runs dry within 90 s is hand-fed unless the feed was seen working in the last 2 game minutes: its chest fell by 3 or more across two looks 30 s apart, or its inserter was seen `waiting_for_space_in_destination` (an inserter holds a boiler at 5 coal, measured live, and does not feed one that holds more, so only a seen feed may stop the safety rule). The hand fill and the chest trip each hover the inserter. The belief is dropped for 10 minutes, with one line `the chest beside the boiler at X, Y does not feed it: check the inserter`, when the boiler needed two hand fills within 10 minutes, or fell to 3 or under (from 8 or under) across two looks 30 s apart while the chest is reckoned above 100. A chest reckoned under 100 coal (a chest never looked at counts as empty) gets one trip: coal from the known chest (the fetch above, never the feed chest itself), up to 400, put in with the stack gesture, a hover look, one board post `feed chest topped up: N coal`. Chest empty and the boiler under the trigger: the boiler is hand-fed first, the chest next. An inserter seen without fuel, or a boiler seen dry beside a chest reckoned full, is said once and the boiler is hand-fed. The chest trip takes the same one-agent claim (a post that the boiler was fuelled does not stop it). Live (`agent/test/live/upkeep-feed-chest.test.ts`, 14.4 coal a minute): hand-fed 7 trips of 14 to 35 coal in 8 game minutes; chest-fed 1 trip of 400 and no hand fill, boiler never under 4.8; false pair hand-fed in time. Without a look at the inserter or chest every 2 minutes the boiler is hand-fed as the safe fallback |
| Feed seen working | Once a feed was seen to work (inserter waiting for room or the chest falling, a fuel-bearing belt proven or hovered), it is remembered for that boiler across restarts. The time to run dry counts the chest's fuel too, and nobody walks to, looks at or hand-loads it while it holds up; the map look below is how it is checked. A chest feed is believed only while a look has checked it in the last 17 game minutes: after that its coal does not count and the boiler is fuelled by the normal rule. An inserter seen without power or disabled does not count as working. A requester or buffer chest (not seen outside a robot network) does not run down while it was last seen with fuel. The inserter and chest are looked at on the map, never by walking: at most every 15 minutes, when power drops, or when the boiler was seen empty. Chest empty (robot chest), inserter gone or without fuel: one line with the cause and the repair; a hand load only when the boiler is seen empty and power is short. A belt that needed two hand fills within 20 minutes is doubted and forgotten. Unit tested; the map look is not verified in a game |
| Fed by a belt | an inserter beside the boiler that takes from a belt, underground belt or splitter, whatever fuel lies on it, as the screens, looks and own builds remember them. One that a later screen shows gone is no feed until it is seen again; next to a dry boiler with no feed known, the screen is read anew before anything is said. While the last look showed fuel: no alarm, no coal carried, no advice. A crowded screen lists the nearest 500 things: what lies beyond them does not count as gone |
| Dry alarm | said only from a look under 10 s old; an older one, reckoned empty, sends the nearest agent to look (nothing is said when it holds fuel). One line for the row, one board post `boiler-dry X,Y: ...` for the team per 10 minutes. There is one line for each boiler, and a new one takes the place of the old. When the boiler has fuel again, however little, the dry line ends: it becomes `boiler-low X,Y` (does not last, with what is needed), and running dry again is a new dry line at once. `boiler-fed X,Y` comes when a look by anybody shows fuel for 3 minutes or more (at a rate measured on a boiler without a feed, else at full load: 81 coal), or 3 coal or more and a feed seen to work (hovered: the inserter moves or waits for room, and fuel lies on the belt or in the chest before it) with no part of the whole feed known to be broken. A part is known to be broken when a screen shows it gone, when it is an open loss, or when it is an inserter seen without fuel or power in the last 10 minutes: the low line then names it and asks for fuel by hand. `power is down` is added only when a machine, a pole or an icon showed no power, `power is short` in a shortage episode |
| Not seen | a boiler reckoned dry that a look or a fill does not get to: after the second failure in a row, or 60 s after the first, the line and the post say `not seen, reckoned dry (reason): somebody go and look`, in place of `seen dry`. A later look that sees it dry is told again. The next try comes 30 s after the first failure. Unit tested |
| What counts as fuel | every item of a fuel category the boiler takes, from `data/gamedata.json` (carbon and spoilage too; not nuclear cells, nutrients or fluids) |
| Cause | for a boiler with a belt, dry: the nearest piece of the belt's way that is gone or was destroyed, else where the empty belt starts and what the machine there showed last, else the inserter that does not put in the fuel before it. A boiler seen dry with fuel before its inserter gets a minute to be filled first, but not when the inserter shows no fuel or no power. Limit: a boiler with its steam full (`full_output`) that has burnt solid fuel and shows an empty slot still counts as fuelled, so its broken feed is told once the steam is used and somebody looks. Unit tested; the cut and a rebuild live (`agent/test/live/boiler-alarm.test.ts`) |
| No coal | the model's top line: `the boiler at X, Y runs dry in about 2 min: power will drop; bring coal`, or, with solid fuel (else wood; no other fuel is advised) seen in a chest, on a belt or in a chemical plant: `take about N solid-fuel from the steel-chest at X, Y`; a boiler said to be dry is walked to again after 5 minutes, or when there is coal; retry after 90 s, at most 40 attempts without a fill that lasts (a successful fill resets the count). A measured rate holds 10 game minutes and ends when the electric machines known change |

`refuel_round` visits a boiler first and fills it to the same target (never below the `target` asked, at least 20); the result has `boiler`
(fuel and minutes it lasts) and `lastsMinutes` on the boiler's row. Building the coal feed is the model's job (see Advice). The final supply reckons the boiler by the same rate.

**Watch rounds** (same file). While the open goal is a sustained working goal (`working_count` with `sustainMinutes`), the driver passes
upkeep the machines the goal names, from Memory. Before a model step a look-only tour hovers them all, so the window gets samples
the model's sparse looks would not give. Rules: one per 40 game seconds, never with a window open or an item in the hand (not an
attempt then), 60 s wall, awaited before the model step, at most `ceil(window / 40 s) + 1` tours in a row that all show working (a
machine not working restarts the count), 3 times that per goal, 30 per run. If a fuel round is due too, one tour does both (the
machines are fuelled as well). The driver samples the window at once and the line to the model says when the check now reads done.

**How far coded work goes** (unit-tested, not seen live). Every coded trip leaves two spans (next section). Beside them: `upkeep` (a
look included; any step over 2 s; one with no line for the model names each duty and what it looked at or walked to),
`job_waits` (a job outside the loaded turrets left to an armed teammate), `line_mended` (a broken belt, pipe or pole, see
[team.md](team.md)) or `filler`.

| Duty | Limit |
|---|---|
| Boiler look and fill, fuel round | the Nearest goes and Belt-fed look rows above; a far furnace or burner drill waits beyond 60 tiles |
| Watch round | machines within 150 tiles |
| Arming and rebuild parts from stocks | chests within 150 tiles (before a fight: 80) |
| Walk inside `wait_until` to known work | 250 tiles; a machine the condition names: any distance |
| Turret repair | 30 tiles, one agent per turret |
| Final supply, coal fetch from a chest | no limit |

**Final supply** (`upkeep.supply`). The coded final sequence uses the same code as upkeep: coal from a remembered chest first
when the bag is short, then one round over every remembered burner machine (look only when no coal can be had). It is not held
back by the round cap, and its wall budget is 240 s.
| Run-wide round cap reached | the model gets one line: upkeep has stopped, refuelling is its job |

The loop never starts a model step while the upkeep hook is unsettled: at 90 s it stops the hook like a tool
(see [Stopping a call](#stopping-a-call)); a hook that does not end within 2 s ends the task.

## Stopping a call

Working: unit tested, and live tested in `agent/test/live/cancel.test.ts`. Every tool call can be stopped, and once it was
stopped it sends no input again. The code is `rig/src/cancel.ts`; the loop starts each tool through `callTool`.

| Reason | Raised by |
|---|---|
| `chat`, `died` | the tool's own `watch`, asked every half second (`gather`, `refuel_round`, `wait_until`, `build_plan`, `route_belt`, `build_assemblers`, `build_coal_feed`, `fix_power`) |
| `timeout` | the deadline of the tool, or the end of the task's time |
| `shutdown` | SIGINT or SIGTERM of the process |
| `alarm`, `takeover` | nothing yet: they are for the intent queue ([agent-loop.md](agent-loop.md#intents)) |

| After the stop | Limit |
|---|---|
| Keys and buttons are released | at once |
| Every input call throws `Cancelled`; reads still work | from the stop on |
| The routine reaches its safe point and returns what it did, with `interrupted`. A call that finishes its job here (ok) keeps its result | 2 s, then it is given up |
| Windows and the map are closed, the hand goes back to the bag (the only input still allowed) | 2 s |

For a new routine: take `signal` as an option (a tool gets it as `ctx.signal`), check it between two units of work, use
`rest(ms, signal)` for pauses, and return a partial result. One that would leave a machine half set puts it back inside
`cleanup()` and reports within the 2 s (`rig/src/item-filter.ts`). A routine that does none of this is still safe: its next input
throws, and the model is told that part of the work may be done.

Not handled: coal taken from a chest and not yet put back stays in the bag when the stop falls between the two; the result
says so.

A stopped walk returns when the character stands (waited for at most 1 s), and says that position.
`neutralState` waits for it too, and reports `still walking` if it never stands.

Measured (Factorio 2.1.25, background client, local server, times after the stop). Cold is the first action after a client
start, on three starts; `ready()` runs before it (see [environment.md](environment.md#joining-and-ready)).

| Stopped | Cold | Warm |
|---|---|---|
| Walking character last moved (`walk_to`) | 0.07 s | 0.07 s |
| `walk_to` returned | 0.52 to 0.56 s | 0.57 s |

`gather` and `setup_power` returned after 0.4 to 0.6 s, a routine that ignores its signal was given up after 2.4 s, and nothing
changed in the 5 s after each.

## Chat interrupts

Status: unit tested; one live run (Factorio 2.1.25, background client, peaceful map): a 60 ore `gather` ended 3.4 s
(cold) and 0.9 s (warm) after a line typed from the server side.

| Routine | Checked | Ends with |
|---|---|---|
| `gather` | every half second, also in a walk or a hold | ok, `interrupted: "chat"`, `gathered`, `missing` |
| `refuel_round` | every half second | ok, `interrupted: "chat"`, rows so far, a machine cut in the middle "not finished", the rest "not visited" |
| `wait_until`, filler | every half second, also in a filler step or an idle sleep | the wait ends, result says "stopped because a chat line is waiting" |
| `build_plan` | every half second; acted on at the next input, and before every entity, tree and recipe | ok, `interrupted: "chat"`, what stands so far; the same call finishes it |
| `route_belt`, `long_belt` | as `build_plan` | the same; the same call continues it |
| `build_smelter` | as `build_plan`, and between two looks of the check | the same; the same call continues it |
| `build_mine` | as `build_plan`, and between two looks of the check | the same; the same call continues it |
| `build_assemblers` | as `build_smelter` | the same; the same call continues it |
| `coal_feed` | as `build_plan`, and between two machines it fuels and two looks at the belt's end | the same; the same call continues it |
| `fix_power` | every half second; acted on at the next input and between two steps | `interrupted: "chat"`, what was done so far; the same call goes on |
| `setup_power`, `lay_belt`, other builds | not checked: a half-built plant is worse than a late answer | the line waits for the end |

The question is `Ears.waiting()` (`agent/src/ears.ts`). For all but the filler it is the tool's `watch`, which stops the call with
reason `chat` ([Stopping a call](#stopping-a-call)). The builders end the same way for every other reason
(`timeout`, `died`, ...): ok, `interrupted` names it and `next` says to call again; only `chat` asks for an answer. It is only a pre-filter: any chat
line by someone who is neither this agent nor another agent counts; the model step that follows decides what it means.
A line that begins with, or directly addresses ("hey kit, ..."), another agent's name and neither names this agent nor says
all, both, everyone, team or agents does not interrupt; the next normal poll still hears it. The cached answer is cleared
when a poll takes the line (and by handled and failed), so a routine started right after is not cut at once.
`wait_until` also ends when a teammate answers (`Ears.answered()`, [agent-runtime.md](agent-runtime.md#rulebook)).
In an order's task, `wait_until` "seconds" or "research" ends at once, or while it runs, when a newer order for this agent is
open and has had no task: the answer names the one handed out first. Once per order and task; other waits and a fight are not
affected. The task may then end as blocked at once, also with lines of its order left out.
It reads the console at most once a second and never throws; a failing read is no signal. Fuel alarms are unchanged.

A heard line is handled only after a model call that had it in its prompt completed. After a failed or stopped call it is
offered again; after 3 failed calls it is dropped, logged, and answered in chat ("could not process your last message").
The pending list lives in the process: a restart forgets lines whose model call had not completed.

## Tool deadlines

The agent loop stops a tool call that runs past its deadline (default 120 s). So a tool whose routine can run longer
declares its longest duration for the given arguments (`Tool.deadlineSeconds`), and the deadline is the larger of the default and that value (`toolLimitMs`, never past the
task's own time limit).

| Tool | Declared |
|---|---|
| `gather` | its `max_seconds` (at most 180, default 180) + 30 s |
| `refuel_round` | 240 s + 30 s |
| `setup_power` | 170 s + 30 s |
| `fix_power` | 150 s + 30 s |
| `build_plan` | 30 s + 2 s an entry + 4 s a recipe (at most 210) + 30 s |
| `route_belt`, `route_pipe` | 240 s + 30 s |
| `long_belt` | 420 s + 90 s to get away from enemies + 30 s |
| `build_smelter` | 240 s + 30 s |
| `build_mine` | 420 s + 30 s |
| `build_assemblers` | 330 s + 30 s |
| `build_coal_feed` | 360 s + 30 s |
| `wait_until` | its `max_seconds` (at most 150) + 60 s |

At the deadline the call is stopped with reason `timeout`. A routine that heeds it returns what it did and the task goes on;
one that does not is given up, and the task stops.

## wait_until: the filler

A wait for an item still in the own crafting queue says in how many seconds it is due and
that other work can be done meanwhile. A wait for `request` or `rocket` only watches: no filler step runs.

`wait_until` replaces the plain `wait` tool (`agent/src/filler.ts`). Status: built and unit tested; live effect measured in
[agents.md](agents.md#flow). The model says what it waits for and a maximum; the driver fills the time and ends the wait the
moment the condition holds.

Every tool: the same call (arguments apart from `reason`) that failed twice within 10 minutes with the same reason is answered
once with `unchanged: REASON; change the place, the item or the tool` without running; the next identical call runs
(`notAgain`, `agent/src/tools.ts`). Not the calls meant to be repeated (`REPEATS`, `agent/src/refusals.ts`: looks, waits, walks,
fights, board, chat and the like); a stopped call does not count, nor does a `still locked` craft (it has its own short
line, long again 5 minutes after the last one). An `unchanged:` answer does not reset the repeat count of the `again` line.

A wait that only passes time (`seconds`, `research`) ends at once, or mid-way, when there is open
work, and names the job and its first step. Unit tested only, on a simulated clock.

| Rule | Value |
|---|---|
| Open work (`--stay` only), in this order | the goal in hand, else an unclaimed unit (alone: the next goal); open duties; a teammate's request |
| Short wait that passes without the question | at most 15 s, once a minute |
| Same job refuses again | after 10 minutes; 60 refusals per process at most |
| While a job that already refused is still open | passive waits are cut to 10, 20, 40, then 60 s; 10 s again after a tool that does more than look, or for a new job |
| Model calls in an hour for a job nobody takes (simulated) | 63 per agent |
| With several agents | each open unit, duty or request is named to one of them, dealt by name order among those not silent on the board for 3 minutes; a goal in hand is its holder's |
| Research that progresses | no job: neither the goal nor its duty |
| `items` and `status` waits | never refused |

| Input | Meaning |
|---|---|
| `until` items | at least `count` of `what` in `where` (`inventory`, or a machine or chest as `name@x,y`); looked at by opening the inventory or hovering the machine |
| `until` status | machine `where` shows status `what` (hover) |
| `until` research | technology `what` is researched (HUD, then the research screen) |
| `until` platform | the platform `what` stands over the planet `where` (aboard: the view; on the ground: the list beside the map, looked at every 20 s at most) |
| `until` request | the chest `where` holds what it requests (`what`: one item, empty for all), or, with `where` empty, the hub of the platform `what` does; the chest or hub window, opened every 15 s |
| `until` rocket | the silo `where` is idle again (its window shows `building_rocket`), opened every 15 s |
| `until` seconds | plain time, the last resort, 60 s at most |
| `max_seconds` | 1 to 150 (ends at once on a chat line, or when the machine waited on is blocked: see Power feedback). For a platform: the time for it to start; while it flies the wait goes on until it arrives, 25 minutes at most |

A platform that does not come by itself (paused, no plan, no way) ends the wait at once and names who can start it. For the next
10 minutes a wait for it in that state then stands its `max_seconds`, for the start. A name or place that does not exist ends every wait.

Between steps the condition is looked at again (about every step, and every 5 s while idle). Filler steps, in this order; the
first one that has something to do runs, at most about 10 s each:

| # | Filler | Does |
|---|---|---|
| 1 | fuel | upkeep's round when a machine is under its floor (upkeep's own caps and gap) |
| 2 | watch | upkeep's look-only tour when a sustained working goal is open |
| 3 | collect | takes plates and bricks out of furnaces holding over 50 (one try per machine and minute) |
| 4 | gather | hand-mines 5 of a resource an open `inventory_at_least` goal lacks, when a charted patch is within 25 tiles |
| 5 | craft | queues crafts (at most 5) for items the open goals need and the bag can make; skipped while the queue is busy |
| 6 | walk | walks 10 s toward the machine waited on, else toward the nearest remembered machine of an open goal over 15 tiles away |

When nothing is left it idles in 5 s chunks and the result says so. Rules: no step and no condition look while a window is open
or the hand holds an item (the wait is then idle and says why); a failed step pauses its kind for 30 s of game time; one wait is
bounded by `max_seconds`; run-wide caps of 1200 s of filler, 300 steps, 150 items gathered, 20 craft calls and 60 walks (a new
process starts with fresh caps); no error escapes. With a team board only machines this agent placed are emptied or walked to.
The result has two lines: how the wait ended, and what was done meanwhile. Each step and look is a `filler` span (a filler
that found nothing due is a `probe` span, not visible); `swarm flow` counts the visible ones as active time and the unfilled
rest of the call as an idle wait.

**Metrics.** At the end of a charter run `emitFlow` (`agent/src/flow.ts`) writes one `flow` span with the same idle share and
longest stall as `swarm flow`. Telemetry turns it into the gauges `swarm.agent.idle_share` and `swarm.agent.longest_stall_seconds`
(labels agent, charter), and each filler span into the counters `swarm.agent.filler_steps` (agent, kind, ok) and
`swarm.agent.filler_seconds` (agent, kind, visible). Span attributes: `swarm.idle_share`, `swarm.longest_stall_seconds`,
`swarm.idle_seconds`, `swarm.wait_seconds`, `swarm.model_wait_seconds`, `swarm.filler_seconds`.

## gather: no trees

Wood is asked for in rings around the start (trees are not on the map). After one full ring with no tree seen, or a timeout
with none seen, `gather` ends with `no trees in view: none on screen or around where you stood`, no direction. The burner-city
playbook then says to use an iron chest.

## place: when the spot is not free

The `place` tool (live-tested on server `po`: own character on a drill's drop tile, a chest built there) answers a busy spot like this:

| Situation | What happens |
|---|---|
| Your own character stands on the spot | It steps to a free tile 2 to 3 tiles away (not a building, not another drill's drop tile), then builds. The result says `stepped_aside` |
| Another player's character or a building is there | Fails with `not placed: blocked by NAME at X, Y` (`another player's character` for a person); it does not move |
| An item lies on the spot | Does not block (measured: can_place is true with only an item there); named in the failure if something else blocks |
| A mining drill was placed | The result has `drops_at`, the centre of the tile its output lands on, turned with its direction |

## Power feedback: why a machine has no power

Status: built, unit tested and live tested (server and client of one run, background profile: unpowered inserter 6 tiles from a pole gets the pole and a spot, a pole at that spot powers it by ground truth, a powered spot gives no line, a dry network is named, a wait ends in 0.1 s). A machine that draws electricity (the hover finds an input
electric energy source in its prototype: inserter, assembling machine, drill, lab, nothing hard-coded) is looked at after `place` and
`place_inserter`, and on `look_at`. With no power the result's first field after `ok` is `power`:

| Hover reads | `power` says |
|---|---|
| not connected (no pole's supply square covers it) | outside every supply area; nearest pole on screen with distance and supply size; a free tile for a new pole within wire reach of that pole and supply reach of the machine. No pole on screen: says so and names the remembered pole or engine |
| connected, but its status is `no_power` or its energy buffer is empty (and it is not working) | connected, but the network has no power, then, when the window of the pole over the machine lists producers but no steam engine or turbine, those producers and charged accumulators (no boiler is named); else from the boilers the agent knows (on screen, hovered, placed) with their last status and age: one boiler last seen `no_input_fluid` is named as having no water (not connected to the pump); the one last seen working with coal is named with its coal and age ("the machine may be outside the pole network or the engine is saturated"); one of unknown state: check its fuel and the steam engine; several that cannot be told apart: each with last status and age |
| connected and powered | nothing |

Every such line ends with `Call fix_power on this machine.`; the line of a watch round that saw `no_power` names the machine too.

Fields read, all read-only, on the entity under the cursor alone (`rig/src/senses.ts`, `Hovered.electric`): `electric_network_id` (empty =
the tooltip's "not connected to electric network") and `energy` / `electric_buffer_size` (the satisfaction bar). For a
connected, dark machine also what feeds its network, as the electricity window of the pole over it lists it (`rig/src/power-feed.ts`): that pole on screen is clicked first and the window closed again. The pole's supply half-side and wire reach come from its prototype; the
free tile from the placement probe (the green or red ghost). Tiles in front of and behind an inserter on screen and along a mining drill's output side are never suggested (a belt or chest goes there later). The geometry is in `rig/src/pole-geometry.ts`.

`wait_until` on a machine ends early, and says why, when the hover shows it cannot reach the condition. `no_power` (not
connected, or the network has no power) and `no_recipe` end at once. `no_fuel` and `full_output` (not for furnaces: the collect
filler empties those) end after one round of the wait's own filler steps (refuel, collect) with the status unchanged, or at once
when no step is left that could fix it. The result has `blocked` and `ended_early`. A wait that runs out names the machine's status at the end. A network that stops producing shows on its machines when their status turns `no_power` (the game's delay: with the boiler and engines emptied, an inserter on the network read `no_power` after 21.8 s in two runs, game 2.1.25, background client; that is the time the energy left in the engine and the buffers lasts, not a read delay). Not done: "nothing to
pick up" for an inserter (it flips between working and waiting for items while the source makes things).

## gear_up: submachine gun, armour and its equipment grid

Working (live, game 2.1.25, background client: from a pistol to submachine gun and heavy armour in 26 s; modular armour with
2 shields made and its grid filled in 40 s). Tool `gear_up {armour}` (`rig/src/routines/gear-up.ts`), for what is researched: it
crafts the submachine gun when the bag holds the material, puts it into the selected weapon slot (no weapon key), fills its
ammunition slot, puts the pistol into the bag, wears the best armour in the bag, and answers with one line: what is worn, what is
in the grid and what material is missing; `lies_at` says where the team saw it. The game wears a freshly crafted gun or armour by
itself when a slot is free. All slots are the ones at the bottom left of the screen, clicked with the mouse.

| `armour` | Makes |
|---|---|
| `""`, `"heavy"`, `"heavy-armor"` | heavy armour when less is worn |
| `"modular-armor"` | modular armour and its equipment: the usual choice once `energy-shield-equipment` is researched |
| `"power-armor"` | power armour and its equipment: only on an order, its processing units are for rockets |

The grid (`rig/src/routines/armour-grid.ts`): a right click on the armour slot opens the armour's window, each piece is taken from
the bag shown there and clicked into its place, and the window is read back. It is read only while it is open. In order:

| Grid | Energy shields | Solar panels | Batteries | Exoskeletons |
|---|---|---|---|---|
| Modular armour, 5x5 | 2 | 7 | 1 | |
| Power armour, 6x8, and better | 4 | 12 | 2 | 1 |

Equipment in the bag goes in whatever `armour` says; only the two names make it. Crafting longer than 45 s ends the call with
"call gear_up again". Equipment in armour that is taken off stays in that armour. Power armour with its full
grid from the bag took 5 s; making it and its equipment is unit tested only.

The gun part also runs without the model (`agent/src/gear.ts`; unit tested only): when its turn comes ([The coded duties](#the-coded-duties)), at
most once per 3 game minutes. Its lines are reminders: they leave the low fuel notice in place and wake nobody.

| The gear duty by itself | Rule |
|---|---|
| Waits | while a window is open or the hand is full, and for 30 s after a fight or a moving enemy within 20 tiles |
| Crafts | only with twice the raw material in the bag, so a build keeps its plates; the tool may use all |
| Stopped | by an attack or a chat message, like a fuel round |
| After a failure | waits 3, 6, 12, 24, then 30 game minutes; a stop, a craft still running and a missing character do not count |
| Missing material | said once per run |

## Rearming: after a death the gun and armour come first

Working: seen live with one agent (`agent/test/live/rearm.test.ts`, below), else unit tested. `agent/src/rearm.ts`, no model call. An agent that came back from a death, or has only a
pistol or less than heavy armour, arms itself before anything else: a submachine gun, 100 magazines of the best kind to be had,
then the best armour. In a replay of a real morning (pistol, no gun or armour in stock, plates only in chests that feed machines)
the fake clock shows 45 s for one walk of three legs past four chests, crafting included.

| Part | Rule |
|---|---|
| When | first of [the coded duties](#the-coded-duties) after power, so right after a respawn; at every step while something is lacking, also inside a task and when the two minutes under an order are spent |
| From where | ready in a team chest, else made from the plates of the chests the team has looked into, however old the look (a look over 30 minutes old counts as 40 tiles farther) |
| The walk | one for everything, the shortest that brings it all; the crafting starts on the way; after each chest the rest is planned anew. It goes to 6 chests at most: when the plates for the armour lie in more, it leaves the armour out, then the plates for the gun, fetches the rest, and the line says so |
| A chest that feeds a machine | gives a quarter at most, all visits of the last 10 game minutes together (counted per agent in the process: forgotten at a restart or on another surface); one in `kept-chests.json` gives nothing |
| Teammates | every item is claimed on the board before the walk (`rearm:ITEM@CHEST#SHARE`, 3 minutes); what is claimed is left to them |
| Never | past biters seen in the last minute, more than 150 tiles, or beyond the outermost loaded turrets (3 or more make the line) |
| Waits | while an enemy moves within 20 tiles, a window is open or the hand is full; for 30 s after a fight, but not after the one that killed the agent |
| Gives way | to an `URGENT` or `POWER` order, to an enemy at the body, and to a call to an attack in reach of a loaded turret. A call to another far place waits. An ordinary new order or a chat line ends the walk, which goes on at the next step |
| Gives up | after 3 minutes of work or two chests that gave nothing; the line says what is missing, and the next try is 10 minutes later, or at once when the material is in the bag or after another death. A restart of the agent tries at once |
| Works in parts | of 75 s, because a step's hooks are stopped after 90 s |
| The line | `Arming: after your death done for you: ... You have submachine-gun with 100 piercing-rounds-magazine, heavy-armor.` |
| In the trace | `coded_trip`: `arming after a respawn`, `arming` or `a spare gun and armour`. The [rules for coded trips](#coded-trips-records-and-where-they-may-go) about attacks hold only for the spare set |

| Measured (2.1.28, one agent, peaceful, background profile, chests 36 to 45 tiles from the spawn) | From the death, 10 s of it the respawn |
|---|---|
| Gun, armour and plain magazines in one chest | 21 to 24 s: submachine gun, 100 magazines in it (10 of the new body, 90 from the chest), heavy armour |
| Plates in two chests, piercing magazines in a third | 46 s: gun and armour made, 100 piercing magazines in the gun |

Not seen live: a chest that feeds a machine, two agents, an attack during the walk, the spare set.

A spare set: when no chest of the team holds a submachine gun or heavy armour, an armed agent with no open order and no attack
about makes what is lacking and puts it into the chest that holds the other part, else into the free chest with the most
magazines. One agent at a time, at most every 10 minutes, and only when the chests hold all of the material.

## Armour duty: nobody goes about bare

Working (live, 2.1.25: after a respawn, before a trip, at the corpse). `agent/src/armour.ts`, no model call.

| Part | Rule |
|---|---|
| When | with rearming (above) the first of [the coded duties](#the-coded-duties), so also right after a respawn; not while rearming still lacks something; before a tool aimed more than 100 tiles away (not `fight`, `clear_nest` or a look); after `take_from` or `mine` emptied a `character-corpse` |
| Does | wears the best armour in the bag; puts equipment from the bag into the grid; with less than heavy armour worn makes heavy armour, all of the bag's material if need be |
| Fetches | the copper and steel it lacks from chests the team saw inside in the last 30 minutes, within 150 tiles, not one that feeds a machine, nor past biters; only when all of it is known to lie somewhere |
| Waits | while a moving enemy is on the screen, a window is open or the hand is full |
| After a failed try | 3, 6, 12, then 24 game minutes; not when the material is in the bag |
| Cannot | the line names what is missing; before a trip it stands in the tool's result as `armour`, and the trip goes on |

A corpse keeps the armour with its grid. Emptied with no armour worn, the game puts that armour on by itself; otherwise the duty
swaps it for the worse one.

## rail_bridge

`rail_bridge` builds one straight east-west elevated rail line across shallow oil between two
shores: a rail-ramp at each end and elevated rail between. Proven once on 2.1.28, on a lab copy
of the Fulgora save: ramp centres x -166 and -100 on y 61, three pairs of clicks, 39 s, run as
the agent tool with board-guarded hands (dry run, then build); the server saw one connected line
of 27 pieces; 25 rail, 2 rail-ramp and 2 rail-support used.

| Input | What |
|---|---|
| `x`, `y`, `to_x`, `to_y` | the two ramp centres, either way round: x even, y odd, the same y |
| `dry_run` | only look: what the bag still needs and lacks, whether both ground ends can stand, what is missing |

A ramp is 16 long and 4 wide. Its outer end stands on land; its high end, 8 tiles toward the
other ramp, may hang over shallow oil. The line may be half built: it is finished from the east.

| Step | What |
|---|---|
| Both ramps | placed first, from beside their ground ends. Elevated rail built up to an empty spot gets a support there, which then blocks the ramp |
| Elevated rail | rail in hand: a click on the end where it is drawn (3 tiles above its y), a click up to 20 tiles ahead. Supports come from the bag by themselves |
| Check | the line is read back after every pair |
| A pair that builds nothing | tried once from the west ramp eastward, 10 tiles, then the east goes on; else the run stops. Needed where cliffs under the west end leave no room for a support |
| End | any open window is closed and the hand emptied; if rail stays in the hand the result is a failure that says so |

| Refused | |
|---|---|
| north-south, curves | only two centres with the same y |
| deep oil | rail is only built across shallow oil |
| ground end on oil | the reason says which ramp and which way to move it |
| uncharted ground, a bag that lacks parts | nothing is built |

The read-only sense (`rig/src/rails.ts`) gives the rails, ramps and supports of the own side in a
box: name, position, direction, layer (`ground`, `ramp`, `elevated`, `support`). Lab run:
`rig/lab/rail-bridge.ts`. A second call finished a line whose elevated rail had been
removed, ramps standing. Not tried: zooming out for a click, a line longer than 74 tiles, a
stop by chat, a line with a gap in its middle.

The pair from the west ramp has not yet built anything through the tool. On a lab copy, row y 51
(ramps x -188 and -90, cliffs under the west end), three pairs from the east reached x -158, the
next built nothing, the pair from the west ramp (clicks at x -180.5 and -169.5) built nothing
either, and the run stopped 22 tiles short.

Cliffs under a ramp stop it, and no tool clears cliffs. On the Fulgora play save both ramps of
row y 61 overlap the coast cliffs; row y 49 (ramps x -92 and -186) is free of them.

A whole crossing by the agent tools alone (`rig/lab/rail-train-e2e.ts`, lab copy): `rail_bridge`,
ground rail beyond each ramp with `place` (item `rail`, one call for each 2 tiles, direction
`east`), `train` stop at each end, `train` train, `train` schedule. The train carried 40 tanks
over and came back empty. Ground rail cannot cross a standing belt: the belt goes under it first.

## craft: hand crafting says why

Working (live: 3 inserters from 20 iron and 20 copper plates in about 8 s; 1 each of pipe, transport belt, inserter, small
electric pole, gear, circuit, chest, boiler and lab made exactly that item; game 2.1.25). The `craft` tool opens the
character screen, reads the recipe facts (the panel is on screen), searches the recipe's name and clicks the recipe's own
cell. The search lists every recipe with that word, so the cell is picked by the order the panel draws them (order string,
subgroup, recipe order, name; `burner-inserter` comes before `inserter`). A cell widget carries no recipe name, so two checks
guard the pick: the number of cells equals the recipes the search should list, and the cell's place in the grid equals the
predicted one; when either differs nothing is clicked (`crafting list differs`). The measured table is the fallback when the
widget tree cannot be read. The game crafts the intermediates (circuits, gears, cables) itself. After every click the crafting
queue (bottom left) is read: an entry that is neither the recipe nor one of its ingredients is a wrong click and is cancelled by
clicking its queue entry.

| Failure answer | When |
|---|---|
| `X is not available yet: it needs the technology T researched` | the recipe is not shown in the panel (the unlocking technology comes from the game's prototypes, as the research screen shows it) |
| `X cannot be crafted by hand: a machine makes it` | the hand's categories do not include it (bricks, plates) |
| `4 of 7 can be made now, craft count 4; short for the other 3: ...; raw parts: ...` | some can be made: the recipe's own ingredients the hand cannot cover from the bag (tested in recipe order on shared stock) come first, the raw parts behind them after (unit tested, not seen live) |
| `...; comes out of scrap in a recycler or by hand` | on Fulgora, for anything `scrap-recycling` gives |
| `0 of 3 can be made now; short: ...; raw parts: ...` | none can be made: the same list; the bag is counted through the intermediates it lacks (recipes from `data/gamedata.json`; unit tested, not seen live) |
| `missing for 3 inserter: something in the bag is short, look at the inventory` | the game counts fewer than asked but the recipes show nothing short |
| `the craft queue did not take X: ...` | the click queued nothing |
| `the click queued Y instead of X; I cancelled it in the crafting queue` | a wrong cell was clicked; the entry is cancelled and the craft stops |
| `queued Y by mistake: cancel it in the crafting queue (bottom left)` | the wrong entry could not be cancelled (queue not readable on screen, or still there): cancel it yourself |

The same failure of the same craft with an unchanged inventory, a second time, adds one line: do not repeat it, and what would
change the outcome. The memory is the tool's own, one per agent run; it is not the claim-refusal memory of the guarded hands.

A craft or a build that lacks goods names up to three chests that held them, most of the need first: "In chests: iron-chest at
50.5, 126.5: 50 processing-unit and 141 electric-engine-unit (seen 74 min ago); ...". It stands in the reason of a failure and in
`in_chests` of a dry run. They are the chests the agent looked into, however long ago (the age is said), and those of teammates
that are on the board. A chest that feeds a machine is left out. This goes for every tool that says what is missing
(`agent/src/chest-hint.ts`). The hint takes at most 300 ms: when the board is locked, or the call was stopped, only the agent's own looks
are used. After `take_from` and `insert_into` a chest is remembered with what is left in it, also when the look afterwards fails or
the call was stopped halfway; the age said is then still that of the last real look. Unit tested only.

A craft short of parts that lie ready names them first, with the calls: "the robots' store holds speed-module 50:
bag_request speed-module 36, then craft assembling-machine-3 count 9" (the count of `bag_request` is what the bag shall then
hold), and `take_from` for known chests. The craft count named is what the bag and these ready parts make. Only what the named
chests hold counts as ready. With nothing known in the store, the robots' own `bag_request` hint stays instead. Raw parts are
listed only for what lies ready nowhere, fewer of them when the text would pass 500 characters. The store is the last look
at it on this planet in this run; never read, or older than 10 minutes, it says so and names `look_robots`. Unit tested only.

### Bodies as stock

A body does not expire in this game, so what lies in one is stock too. The same answers name up to three bodies that hold
what is lacking, those on the agent's own planet first and there those without a warning first: in the reason of a failure
after the chests, and in `in_bodies` of a dry run.
`clear_nest` and `tank_nest` word what is lacking as text; that is read too, so their dry runs name chests and bodies. The kit turn of the
combat role names the bodies as well, and says that chests, machine outputs and crafting come first: a body is only an
option, and only one without a warning. Nobody is told to fetch anything.

```
your body at -323.4, 298.2 on nauvis: 50 cannon-shell (338 tiles from you, died 26 min ago; careful: a biter nest 22 tiles from it)
```

| Question | Answer |
| --- | --- |
| Which bodies are known | The agent's own from its death on, with the last read of its bag before it; any body somebody of the team pointed at. All on the board, one list for every planet (`agent/src/bodies.ts`) |
| What is not known | Armour that was worn, and what was used up between the last read and the death. Deaths before this was in the code, unless the body was looked at |
| When one is forgotten | `take_from` or `mine` emptied it or did not find it, or the map no longer marks an own body when it would be named (read only with the game view of that planet open). What was taken in part is taken off |
| The warning | `careful:` with a spawner or worm the team knows within 50 tiles of the body, and with two or more deaths within 30 tiles of it, its own and those of emptied bodies counted (`careful: 2 deaths near it`) |
| Asking the team | `board_request` names bodies on the agent's planet without a warning, after the chests. When they hold all that is asked, the request is not sent the first time; when they hold a part, it is sent and the answer has `in_bodies` |
| Dying twice at one place | The line after the respawn adds: "You have died 2 times near that place: do not go back without a better kit or a mate." It counts the agent's own recorded deaths within 30 tiles |
| Clocks of two agents | The newest record wins. One more than 3600 ticks ahead of the reader's clock is taken for another game's and dropped |
| After a restart | Known again: the agent's memory and the board keep it |

## Robots

Status: the Lua reads were run on a 2.1.28 server; of the table only the last row was played through a client. The
playbook for the agents is `playbooks/nauvis/robots.md`.

| Piece | What it does | Not yet confirmed in a client |
| --- | --- | --- |
| `look_robots` | Opens the map and reads the networks (free robots, items). It answers a summary: where the roboports stand, their construction squares, which ail or are not in sight, and the chests counted by kind (`chests_partial` when not all were read). `full` true lists each roboport (squares) and each logistic chest (contents, requests, filter). Robots inside, charging and repair packs only where the place is in sight. `few_robots`: under 10 construction robots, or none free while ghosts wait, with what the cell of construction-robot lacks and why. `no_tick`: how many requester chests do not take from buffer chests. | the answer against the roboport and network windows |
| `insert_into`, `take_from` on a roboport | A whole stack by Ctrl+click, an exact count by the drop-item key. `take_from` needs an item. | that both work on a roboport; that its window shows the 7 robot slots before the 7 repair pack slots |
| `insert_into`, `take_from` on logistic chests | As on any chest. | a requester chest window with its request section |
| `chest_request` | `rig/src/routines/chest-request.ts`. Request editing is shared with `pad_request` (`request-window.ts`). count 0 takes the request or filter away. The tick for buffer chests: [below](#requests-from-buffer-chests). | the storage chest's filter button and its selection window |
| Leaving work to robots | `rebuild_losses`, `build_ghosts` and the gap sweep leave a ghost or loss to the robots for 2 minutes (`agent/src/robots-wait.ts`), then build it by hand; ghosts drawn by `robot_build` for 30 minutes, also while the item is missing, but only while the network has construction robots, and only until the loss list notes a loss there after the drawing: from then on the place counts as any other. Where only the item is missing, the answer names the chest to fill. A broken line calls nobody for 2 minutes when the robots have the item (`losses-line.ts`); this one read opens no map, because the game itself alerts the player on the screen when robots lack material or are missing. | the call that waits: unit tested only |

### Requests from buffer chests

A cell of the mall keeps what it makes in a buffer chest. A requester chest takes from there only with
the tick "Request from buffer chests" in its window.

| Case | What happens |
| --- | --- |
| `mall_cell` | the blueprint string has the tick. A standing cell without it gets it by the next real call for its item |
| `chest_request` with a count | sets the request and the tick; when the request stands already only the tick, and `line` says so |
| `chest_request` with `radius` 1 to 32 | only the tick, on every requester chest in sight round `x`, `y` that asks for something: the nearest first, one window each, those out of reach [from the map](#settings-from-the-map). It stops between two chests when enemies are within 40 tiles or come (biters that stay at their nest do not count), for something more urgent, or after 200 s, and passes over ground a teammate claims. The next call goes on. `line` says how many got it, how many failed and why; `ok` is false when none did though one should have |
| It would carry in a circle | no tick, and the answer says why: an inserter takes an item the chest asks for into a buffer chest that asks for it, or into a machine that makes it. The reads below then advise a provider chest, or taking that request away first. A chest that has the tick already keeps it, and `line` says that robots carry the item round |
| Nothing taken away | a look and count 0 leave the tick as it is |

The cell that fills the buffer chest makes more as soon as something is taken: its inserter counts that
chest. `look_at` on a requester chest, an inserter that waits at one, `look_by_hand` and `look_robots`
say when what is asked for lies only in buffer chests the chest does not take from.

A place is left to the robots when it lies in the construction square of a powered roboport, its network
has a free construction robot and its chests hold the item (each item is counted once). A roboport out of
sight counts as not working. The first-seen times are shared by the team (`robot-waits.json` beside the
board) and forgotten an hour after the last time anyone asked about the place.

Never ask a network `get_supply_counts` in a read: it changes the network, and the client drops out at the next
full checksum (`game.force_crc()`, measured 2.1.28). `get_contents` is safe.

## area_status

Status: unit tested; the Lua read was run on a lab copy of the save.

| Piece | What it does |
| --- | --- |
| `area_status` | Opens the map over a box of at most 64 by 64 tiles on the planet the agent is on, reads per machine kind (assemblers and the other crafting plants, furnaces, recyclers, drills, labs, inserters) how many work and how many stand still, with the status shown on them and up to 5 places each, then closes the map. |
| Out of sight | Machines no radar or character sees are only counted. |
| Uncharted | The box's uncharted chunks are counted and the answer says part is not charted, also when it lists no machine. |
| Memory | The same box is answered from memory for 30 s; `refresh` looks again. |

## bag_request

Status: live tested on 2.1.28 (`agent/test/live/bag-request.test.ts`). Robots of the network an agent stands in bring what its bag
lacks. The routine `rig/src/routines/bag-request.ts` sets requests by mouse in the character window with the
editing of `pad_request` (`request-window.ts`); what agents do with it is in `agent/src/bag-duty.ts`.

| Piece | What it does |
| --- | --- |
| Tool `bag_request` | A number without a most: brought once, for a job. With a most: a standing request. Both 0 end it; an empty item only looks. Puts the switch "Personal logistics" on. Says what bag and network hold of each, and why nothing comes: no network, no robots, none in it |
| The set (`BAG_SET`) | A duty of [the coded duties](#the-coded-duties) asks for 16 building parts by itself in a network with robots (from the second look at the same one on), 8 per turn, and leaves 20 slots free. It has a least and no most: robots take nothing away. It puts the switch on again after a death or a landing. What the agent set or ended itself stays so |
| Only of plenty | With less than 5 times the least in the network the request of an item is cleared; it is asked for again above 8 times. What a job asks for is not bound by this |
| Rockets first | While a silo of the network has its rocket loaded for a platform, or fewer than half of the robots are free, the set asks for nothing new; during the loading its requests the bag does not meet are cleared too |
| A most | Only `bag_request` sets one, for the agent itself. What is over it goes at once, also what a job carries. A call that needs more than it says so |
| A tool lacks something | The network has all of it, at most 3 kinds and 200 pieces: robots bring exactly what is missing within the call (up to 40 s), the request goes back to what it was, then the same call is made again. More, or a dry run: the answer names the `bag_request` |
| The network lacks it | None there (an item of the set: less than 5 times the least) at every look for 10 game minutes and made by an assembling machine without fluid: one board task for the team, "The mall lacks: ...", given out like a job of `carry.ts` (home planet only) |

| Measured (10 robots, chest 9 tiles away) | Result |
| --- | --- |
| One request | 1.5 to 3 s; the whole set 48 s of open windows, once per game |
| 100 iron plates | in the bag after 6 s |
| A death | the requests stand, the switch is off |
| Another planet (character moved there by command, no rocket flown) | requests and switch stand |
| Over the most | into the trash slots at once, also outside every network, and there until robots come; not with the switch off |
| Trash slots with the switch off | robots fetch them all the same: 130 plates in 3 s |
| An emptied field for the most | counts as 0: all of the item would go. A most is therefore taken off by a new request |
| Walking inside the network | robots follow and deliver |

## robot_build

Status: live tested on 2.1.28. New ghosts are drawn from the map in the construction square of an own roboport and
robots build them; the character stays where it is, anywhere on the planet. Code: `rig/src/routines/robot-build.ts`,
`agent/src/robot-build-tool.ts`; the ghost in the hand (`ghost-hand.ts`) is the one `platform_build` uses.

| Step | What happens |
| --- | --- |
| Look | One read: the roboport for each place, power, free robots, stock of the network, poles, nests, what stands there |
| Draw | Map over the place, ghost from the item window, a click each (Shift over trees), turned and its recipe set at once |
| Watch | Up to 60 s, then what stands, what waits and why. The same call again draws nothing twice |

| One call takes | |
| --- | --- |
| Entries | at most 60 |
| Span | about 100 tiles east to west, 56 north to south. Nothing enforces these numbers: the zoomed-in map has to show the list, else it is refused; past them the answer names the most of it to send first |
| Reach | every entry in the square of a powered roboport (55 tiles to each side); refused when no network has construction robots |

| Refused | Only said |
| --- | --- |
| outside every square: the nearest roboport and by how many tiles | a nest or worm that reaches the place |
| roboport without power, network without robots | items missing, and the chest to put them into |
| another building or ghost in the way | no pole reaches a machine; gun turrets stay empty: robots do not load them |

A refused list of which nothing stands (no mining drill or offshore pump in it) is looked at once more, wider: the answer
names the nearest shift of up to 20 tiles, within what the zoomed-in map shows, at which every footprint is free and in a
working square, only when a read there also finds robots, no worm or nest in reach, no ghost, no guarded ground and no
teammate's claim. Otherwise no shift is said.

| Measured | Result |
| --- | --- |
| 10 laser turrets, 8 poles, 47 tiles from the roboport, 31 from a big worm | drawn in 8 s, all stand after 23 s |
| 11 belts, 2 inserters, a machine with recipe over trees, character 160 tiles from the roboport | all stand after 37 s |
| The look with 31 roboports, 200 poles, 60 places | 4 ms, at most 8 ms |

## remove_ghosts

Takes ghosts off the map in an area of up to 200 by 200 tiles, from wherever the body stands, so that robots stop rebuilding
what is shot again. Code: `rig/src/routines/remove-ghosts.ts`, `agent/src/remove-ghosts-tool.ts`.

| Step | How |
| --- | --- |
| Look | Opens the map there; `dry_run` says what would go, what stays and why, and closes it |
| Ghosts with nothing else between them | The deconstruction planner (Alt+D) in one drag |
| Ghosts among standing things, trees, rocks, items or other ghosts | Several drags round those, or a right-click on the single ghost |
| Proof | A second look: `check` says whether anything that stands has a cross it had not before. Every drag is followed in the same breath by the same one with Shift, which takes off what came on a tree or on something built just then; an alarm or an order in between does not stop that. A cross that stays is a failure with its place, and the next call takes it off |

| What stays | Why |
| --- | --- |
| ghosts of other names than `names` | only when names are given |
| ghosts in a teammate's claim | unless the call names them and its area lies in the claim |
| ghosts of a laser_strike a teammate is making now | robots are on their way with the parts |
| ghosts a teammate drew for the robots, ghosts a human drew | unless the call names them and its area holds nothing else; `left` says how many of whom, with that call. A human's is what is no loss on the board, no agent's drawing or plan and nothing this agent put there |

The board closes the losses of the ghosts that went, a late alert adds none, gaps and open drawings with them are no job any
more, and the others get one line. `rebuild_losses`, `build_ghosts` and `fight` name the call where a worm or nest reaches the place and
`clear_nest` refuses every nest, with the kinds and the area of just the ghosts in that reach.

## robot_remove

Status: unit tests with fakes; in the game only the look at a thing was run (2.1.28, lab copy
of a real save, no desync), marking and turning have not been. Construction robots take down or turn up to 40 standing things of the
team, ordered from the map. Code: `rig/src/routines/robot-remove.ts`, `agent/src/robot-remove-tool.ts`; lab:
`rig/lab/robot-remove.ts`.

| Step | How |
| --- | --- |
| Look | Map over the place: the thing, its owner, contents, robot network |
| Turn | R over the thing on the map (a recipe in its window); when the game does not do it there: taken down, then drawn anew as [robot_build](#robot_build) does |
| Mark | The deconstruction planner in drags that touch only the named things; a cross on anything else is taken off with Shift |
| Watch | Up to 60 s: gone, still marked, refused. The same call again goes on |
| End | Planner put away, map closed, also after an error or a stop |

| Refused, before anything is marked | |
| --- | --- |
| not ours, not there, only a ghost | |
| outside every robot network's building area, or no construction robots there | |
| turret, wall, roboport, silo, landing pad, reactor, pole | unless `reason` names it |
| a chest with content | told once; the same call within 2 minutes acts |
| a turn of what cannot be turned; a recipe that is unknown, locked or not for this machine | |
| a redraw of a mirrored machine, or of a thing with modules, filters, splitter priority, other quality, chest requests or circuit wires, or of an underground, loader, rail or non-square thing turned a quarter | taking it down without a redraw stays allowed; R on the map is still tried, and a thing it does not turn stays |
| a turn of a thing somebody marked already | asked of the team like any other |
| what `pick_up_entity` asks about: a teammate's claim, boilers, machines that would stand | as there |

Every answer, also after a stop, names what is marked and what is still to be drawn anew. Finished entries are remembered
for 10 minutes: the same call again reports them as done. All of this is kept in memory only: after a restart draw it with
`robot_build`.

## laser_strike

Status: version 1 (strike, take_back) live tested on 2.1.28 in a lab, evolution 0.8. Power first, creep and outpost are tested
against a fake map only. Construction robots place blocks of laser turrets against a nest; the character stays where it is. Code: `rig/src/routines/laser-strike.ts`, the arithmetic in
`strike-plan.ts`, `agent/src/laser-strike-tool.ts`; the ghosts are drawn by [robot_build](#robot_build).

| Action | What it does |
| --- | --- |
| `strike` | For a small nest: look, plan, check, draw one block, watch up to 60 s, say what is left and the next step. `dry_run` stops before drawing |
| `creep` | For a nest too strong for one block, or a deep one: block after block towards it, see [Creep](#creep) |
| `take_back` | Marks the lasers of the block at the point, known by its pattern (3 tiles apart; up to 16 tiles from the point); robots bring them into the chests. Blocks beside it are named and stay, and so do the poles, for the next block |
| `outpost` | As `take_back`, but 6 lasers round the point stay |

Lasers come back only into a storage-chest of the roboport's network. All logistic chests are read for it (up to
2000). Without one `take_back` and `outpost` refuse (above 2000 they say that not all were read), and `strike` and
`creep` add a note. The chest part is unit tested only.

Every block goes up in two stages: its substation or poles alone, and once they stand with power all its lasers at once.
Lasers draw every enemy and cannot shoot without power; a substation is mostly left alone. When the poles have no power after 45 s
(later with a long flight), no laser is drawn and the answer says why. The wait ends sooner, from about 15 s, when every
construction robot of the network is idle in two looks 5 s apart: none is on the way. A pole line outside every
construction square of the network is refused before anything is drawn, with the first such place. When a pole of the block falls while lasers wait as ghosts,
those go off the map until it stands again (up to 3 times a call).

A forward store goes only inside turrets. Forward: a known worm or spawner within 100 tiles of the roboport
(the store that was overrun stood 75 from its nest). When fewer than 6 own turrets that can fire (charged
lasers, or other kinds) stand within 15 tiles of it, `strike` and `creep` first draw a guard of up to 8 lasers:
on fixed spots round it, one free tile or more between them, out of every known worm's reach. Standing poles
power a spot as well as new ones; poles are added only where needed. No room for a guard is a note. With
supply for the guard or the block but not both, the guard goes up alone and the answer says what the block
lacks. A refused answer names the guard's spots after the supply line. `take_back` and `outpost` leave the
lasers on the guard spots of a standing roboport and say so. Proven against a fake map only.

Old ghosts in the way go with [remove_ghosts](#remove_ghosts); its hands clear the ghosts of a strike too.

| Rule | Why |
| --- | --- |
| 1 point for each spawner and worm, 2 for a big worm, 4 for a behemoth; 1.75 lasers a point | The biters of all spawners come at once: they decide the first minute, not the worms |
| divided by the root of (damage x shooting speed) from laser research | Twice as strong lasers do not replace half of them: fewer are shot at more. Measured, see below |
| half of the lasers already standing near are taken off | The block behind draws the biters too |
| at least 8; over 30 `strike` refuses and names `creep`; 85 % of the number is enough | One list of robot_build holds no more with its poles |
| front row 16 to 20 tiles from the nearest worm, on the side of the roboport | A laser reaches 24. At the flank robots fly past every worm |
| two rows, three above 16; poles between and behind, two lines back to two standing poles | No single lost pole darkens the block |
| substations when twice as many as needed lie in the chest, else medium poles | |

It refuses with the whole list in `missing`, each line with number and next step. What has to be carried is one line with the chest:
for lasers, poles (twice as many) and, for `strike` only, repair packs (one for each laser; packs in the network's roboports count) it names what is needed
to start, what is there, what is missing and what the whole nest takes. `notes` names the whole nest in every such answer. Lasers that
construction robots carry count as there. Then: idle robots, half as many as the parts of one stage and at least 10 (fewer only take longer), power to spare while all fire (read in the window of a pole of its network, up to 4 poles tried), more than 2
old ghosts of these parts in the network, somebody without armour within 40 tiles or in a worm's reach, more than a quarter
of the chunks from which a worm could hit the block out of sight (up to a quarter is a note that names them). Also refused: no
roboport in reach (`roboport_at` names a place), a pole line that cannot join, no free ground (up to 4 trees are cleared).

Power to spare is what steam, nuclear and the like can give, plus the least the solar panels give in the next 120 s (all of it by
day, less in dusk, nothing when night falls in that time), less what the base asks for (the lower of two readings 2 s apart).
Accumulators count with the energy stored in them. The network has to feed the full draw of the block for 30 s in one go, and
half of it over 350 s: lasers fire for seconds, not without pause. A network that is short already is refused. When the sun at
full strength would cover what is missing, the answer says how many minutes to wait instead of asking for generators (stored
energy counts towards the wait only when the base does not draw on it). These power conditions are unit tested only.

It gives up when, 25 s after the drawing (later when slow robots have a long flight), fewer than two thirds of the lasers
stand with power, or none has shot. Then the deconstruction planner takes the ghosts of the block at once, and a second drag with
Shift takes the marks off what stands. It repeats that for up to 45 s for lasers that fall later. Only what the strike drew goes, by
name and place: when a ghost of somebody else lies between, the planner is drawn in several rectangles round it.

A running call ends for an enemy within 25 tiles of the body, a hit on it, an attack within 10 tiles of it, an order marked URGENT,
a death or the time limit. An alarm elsewhere and a plain order wait until it is over. When two thirds of the lasers stand with
power at that moment, the block stays with its ghosts, and the next call goes on from it.

A strike that is stopped before that must not leave its ghosts: robots would bring the lasers one by one into the fire. So with a team board the block is noted there before the first ghost (`agent/src/strike-note.ts`):

| When | What happens to the note |
| --- | --- |
| the note cannot be written | nothing is drawn |
| the strike held, or gave up and took all ghosts away | it goes |
| the call was stopped, its process is gone, or a living process is silent for longer than the longest step of a strike (175 s) | the next agent on that surface clears the ghosts from the map before anything else in its next step, also under an urgent order and after a restart, without a model call; then the note goes |
| two thirds of its lasers stand with power when a stopped call ends or the next agent looks; of bait (see Creep) any, while the network has lasers | nothing is cleared; it sleeps with `holds` for up to an hour, and is looked at again when more than a third of its lasers fell |
| the clearing agent is stopped, or ghosts are left | it stays; after 3 failed sweeps of the team (a time limit counts, an alarm does not) it is marked `given_up`, holds no agent's turn any more, and the model is told the place once |
| it is of a game tick more than 5 s ahead of the client's | an older save was loaded: it goes, nothing is cleared |
| no ghost is left, but lasers of a failed strike stand | it sleeps for up to an hour; when one of them falls and shows on the list of losses, its ghost is cleared too |

A run without a team board (`--team`) keeps no note: there a stopped strike leaves its ghosts, and [remove_ghosts](#remove_ghosts) takes them away.
Lasers and poles of a strike are no losses for an hour after it, so nobody is sent to rebuild them.

| Measured in the lab (robot speed 2) | Result |
| --- | --- |
| 5 spawners, 2 big and 4 medium worms, 24 biters; no laser research; 13 lasers | overrun, twice |
| the same, 20 to 28 lasers | held each time (6 runs; one of them was given up too early by an older check), the big worm in front dead within 40 s |
| the same, then four more blocks of 8, twice | 10 of 11 worms and spawners dead after 5 minutes; the last one was out of the roboport's square and fell after a second roboport stood where the tool named it. 10 of 200 robots lost |
| the same with substations, 23 lasers on 4 | held, all 23 came back into the chest |
| 13 spawners, 4 big and 8 medium worms, 65 biters; no research; 30 lasers | overrun, the roboport too: now refused |
| the same, 2.21 times by research, 23 lasers | overrun |
| the same, 3.36 times (damage 4, speed 3), 28 lasers | held, the biters dead after 25 s |

| stopped at 8 standing lasers with the power cut: by an order, by a hit on the body, by killing the process | all ghosts gone within 3 s of the next agent's step; of 60 lasers none more was lost to the worms |

Not covered: whether the standing network behind the two joins is itself a single line.

### Creep

| | Rule |
| --- | --- |
| first block | nest too strong for one block: up to 30 lasers, 2 tiles or more beyond every worm's reach; its biters come to it and die. Else as `strike` |
| next blocks | 4 to 12 lasers (a third of what one block would take), 8 to 10 tiles ahead, each within 16 tiles of 4 charged lasers, no nearer than 12 tiles to a worm and 10 to a spawner |
| front too thin | when no next block can be covered or has free ground (a few lasers ahead, the rest far behind): a block on its own, as many lasers as one block takes for the nest (6 to 30), out of every worm's reach and 8 tiles or more nearer to the nest than the front. It is drawn when the store holds four fifths of them (plus what mends bait), else the refusal names in one list all to bring for the whole block and the guard of its store: lasers, poles or substations |
| when, in quiet | 85 % of the last block stand with power for two looks and nothing in its reach died for 20 s; the network holds the next block and half as many lasers again, twice its poles |
| bait | worms (medium 30, big 38) outrange a laser (24). A block they hit without being hit stays, keeps them busy and shoots the biters that come. Once two thirds of it stand, the next block is drawn at once. The block that reaches the worms has its front 16 to 20 tiles from the nearest, where steps of 8 to 10 allow it |
| supply for the first block | that block with its poles, 10 idle robots; the answer names what the next block and the whole nest need |
| short of lasers | a creep under way draws the next block alone when the store holds all of it (6 lasers or more, plus what mends the bait in front) and no worm that it cannot reach shoots at it. The answer names what was left out. Bait still waits for the whole wave |
| lasers near by | when lasers are missing, the answer names own ones as candidates to mine first: within 70 tiles of the point on both axes (farther out one may face a nest that was not read), out of the reach of every known worm and nest, none within 15 tiles of any roboport, none within 12 tiles of a laser of the front, the planned block or a bait. At most 3 groups, nearest the store first. What else a laser guards is not read: keep any that guard the store, a roboport, the front, drills, belts, walls, a power line or an outpost |
| supply for later bait | all blocks up to and including the first that reaches a worm, a third of each block before it for losses, and their poles. It is asked before the next ghost |
| alarms at the front | lasers, poles, walls or robots hit within 50 tiles of a known worm or nest, with every known roboport and chest farther from it: nobody is called; the exceptions are in [team.md](team.md#laser-front). `fight` does not walk into a worm's reach |
| repair packs | never a reason to refuse or stop, nor to take a block back. For a creep keep them out of the roboport and the store until the nest is dead: bait is replaced, not mended |
| idle robots | between two stages the call waits up to 40 s for robots that fly or charge, when the network has at least 10 in all |
| a third is lost | bait is mended and never given up while the network has lasers; without them robots take it back. Another block is waited for up to 45 s, then its ghosts go and the call ends; the next call puts it up again before any step |
| robots lost | a call that has lost more than a third of the construction robots it began with redraws no bait: its ghosts are taken away and the answer says so |
| end | no worm or spawner of the nest is left: `outpost` and `take_back` are offered. Or the roboport's square ends: `roboport_at` names the next one, out of reach and at least 15 tiles nearer to the nest than the best one that stands; where none would be, `next` says why no block fits. The call waits for the front block only while it shoots at some of the nest and the nest gets smaller |

`missing` names the whole way as far as the roboport reaches. A call begins no block after 240 s; the same call again reads the
map and the notes of the blocks that hold and goes on. Each block has its own note.

Not measured: what a bait block loses in a minute, and whether a third of it in spare lasers is enough.

## mall_cell

Status: working (live, 2.1.28: `rig/test/live/mall-more.test.ts`). One call places cells of the
robot-fed mall as ghosts, with every setting. The pattern and its reasons are in
`playbooks/nauvis/robots.md`. Code: `rig/src/routines/mall-cell.ts`, further cells, place and poles in
`rig/src/routines/mall-more.ts`, the string in `rig/src/blueprint.ts`, the import in
`rig/src/routines/import-string.ts`.

| Parameter | Meaning |
| --- | --- |
| `item` | what the cell makes |
| `x`, `y` | middle of the machine. The cell takes 3 x 6 tiles: 1.5 to the north, 4.5 to the south (the last row stays free to walk in). Both 0 or left out: the tool finds the place |
| `cells` | how many cells of the item shall stand, 1 to 10. 0 or left out: one, and a second is refused |
| `target` | the stock of all cells of the item together. Each new cell gets an equal share and works while fewer are in its own buffer chest; one that stands keeps its condition, and `notes` say so. 0: one stack, at most 50, or what the standing cells have |
| `dry_run` | true: only the map is shown at the place and the place read |

| It is refused when | It is only noted when |
| --- | --- |
| the recipe is locked, has two fluids or a fluid product, makes more than one thing, needs another machine, or has a fluid and the machine no fluid input | no chest of the network holds an ingredient (`not_in_network`), for the first cell |
| no place within 22 tiles is free in the network's logistic square | parts of the cell are neither in the network nor in the bag (`missing_parts`) |
| the bag has no free slot: the blueprint would stay in the hand (`your bag is full: put something into a chest first`) | |
| no pole reaches the place and poles are missing, no way is free, or no robots can set them | the network has no construction robots, or they do not reach all of it |
| the item has a cell and `cells` is left out: the answer has the rate now, and after a better machine, speed modules (each only when the network or the bag has them) and one more cell. For a recipe that takes productivity: one more cell or belt-fed rows first, productivity modules inside, speed only in a beacon | the place given was not free: the one taken instead is named |
| a cell that stands has no power, no material in the network, or has reached its target: more machines do not help | the cells, standing plus new, are 5 or more, or their robots would carry over 450 items a minute (ingredients plus product; not counted for built goods, which mostly stand full): `notes` have the numbers and name belt-fed rows as the right form |

A recipe with one fluid ingredient (concrete) gets the same cell; the pipe is not part of it
(live checked in a lab: `agent/test/live/mall-fluid.test.ts`):

| Question | Answer |
| --- | --- |
| Which way the machine faces | from the prototype's fluid box: the first of north, east, west whose input is not at the south, where the chests are. For `assembling-machine-2` and 3 the input is north when facing north |
| The pipe's tile | the one that input joins on, for those machines 2 tiles north of the middle. It must be free or hold a suitable pipe, is looked for with the place and kept clear of new poles; a fluid box beside it that leads there with another fluid rules the place out. An empty pipe run counts for the fluid of anything it is joined to, followed along the pipes in sight, up to 600 pipes and tanks in one read; where that did not reach the end, the answer says the run was not fully checked. Only what the map shows is looked at |
| A suitable pipe there | a pipe or underground pipe, built or a ghost, laid first or shared by a row of cells. An underground one opens toward the machine; a built one and what it is joined to are empty or hold the recipe's fluid |
| Not covered | the pipe tile of a standing dry cell of another item is not read, so a new cell may be put on it |
| What is asked for | only the solid ingredients |
| The answer | `cell.fluid`, `cell.pipe_tile`. `next` begins with `route_pipe` to the tile of every new cell that has no pipe there; where one is there, to see that it brings the fluid |
| A cell that stands dry | its line in `cells` says it has no water, and counts like any standing still. It also says what is on the pipe tile: a pipe that brings none, a pipe of another fluid, another thing, or nothing |
| Where the pipe joins cannot be read | refused, with the game's error |

A cell that only waits for robots, with the material in the network, is no reason to refuse:
`cells` says so in its line.

| Question | Answer |
| --- | --- |
| Which place | the one given, when free. Else on the grid of the cells that stand (5 tiles across, 6 down), the nearest first, a place without power counting as 6 tiles farther. Else any free tile |
| Free means | no thing, ghost, ore, cliff, water, lava or shallows (Gleba, Fulgora's oil) on the 3 x 6, no claim of a teammate (asked again right before each click), no demolisher's area |
| Behind the turrets | a place the tool finds lies, when it can, where a turret with power or magazines stands within 25 tiles on the side of each known nest (within 150 tiles), or machines of ours farther out; an open one counts as 25 tiles farther. Open ground is not refused: `notes` say it, with where to put lasers first |
| Which poles | medium, substation or small: the kind of which there are enough, then the one that needs fewest. Only researched kinds. They start at a pole on the line of the nearest roboport: one that lights the whole cell from there, else a way |
| What a cell makes | the machine's speed with its modules and bonus, while nothing is missing |

What the real call does:

1. Opens the map, reads what stands, looks for the places and plans the poles. All refusals come here.
2. Walks near, draws the poles with [robot_build](#robot_build), and steps off the place.
3. Opens the game's "Import string" dialog from the shortcut bar, types the string in
   pieces of 200 characters and clicks Import. The dialog's Paste button is never clicked: it reads the
   Mac's clipboard.
4. Reads the blueprint in the hand. When it is not the cell, nothing is placed.
5. For each cell: reads the place again, clicks once, and reads recipe, requests, tick, wire and condition back.
6. When something is wrong it undoes that placement (Cmd+Z) and says what is still there.
7. Empties the hand. When the blueprint is still in it, the answer begins with that. After a failure it reads
   the places once more and names each part of the cell that stands or is a ghost there all the same.
8. Deletes the used blueprint, which would stay in the bag: a right click on it, then the red bin of its window.
   `notes` say when that failed. A stopped call skips this.

Every agent client start puts "Import string" first on the shortcut bar, and the routine clicks
that place first. A click that opens no dialog is taken back (hand emptied, or a second click).
Then, on a client not restarted since, it takes the list: the icon there, or else it docks the
button and tries the first two places of the bar. The window tree gives the bar's buttons no
name, so it may still not find it and refuses.

A new cell is not finished before it has power: `unfinished` names each with the pole it waits for. A cell
that stands with a dark machine or inserter is a fault: the answer names the part, the nearest pole and
`fix_power`.

The answer has `cells` (each with its rate and state), `per_minute` (all together), `poles`, `placed`,
`stands`, `waits` (ghosts that robots or `build_ghosts` finish) and `next`. The same call again places
nothing: at a cell that stands it compares the cell with the pattern and lists what differs (`problems`).

| The requester chest asks for | when |
| --- | --- |
| what the machine uses in a minute, at least five crafts | all parts are cheap: plates of iron, copper and steel, copper cable, gears, sticks, green circuits, pipes, stone, bricks, plastic |
| five crafts | the same, and the item is placed, worn or a module: it is made up to its target and then seldom |
| one craft and a tenth, at least one more | any part is dearer (a machine, a module, red circuits, batteries), so that nothing of worth lies idle. The owner's laser turret: 22, 13 and 22 |
| two crafts | the same, and the machine needs less than 5 s for one |

Cheap parts come in full robot loads, at most about 500 pieces together.

A cell that stands and asks for less than half of that makes its machine wait for robots: its line in
`cells` says so. The requests are raised at the chest ([chest_request](#robots)) and listed in
`mended`: by a call for the cell's own place, and by a call with `cells` only where they are one craft
and a tenth, as mall_cell once wrote them. Others were set or cleared by somebody and stay. `dry_run`
only says it. More is left alone.

Not yet confirmed in a client: the way over the shortcut list (its search, icon and box), taken only
when "Import string" is not first on the bar; a cell on Vulcanus ground beside lava and its own cliffs;
small poles as the kind chosen; a long way of poles.

## Trains: a shuttle on one straight line

Working, proven on a lab copy (2.1.28, one locomotive at each end, ground rail and, on Fulgora,
over an elevated line). The agent tool is
`train`; the gestures are `rig/src/routines/train-place.ts` and `train-schedule.ts`; the whole run is
`rig/lab/train-gestures.ts`.

| action | what it does |
|---|---|
| `stop` | A train stop 2 tiles to the right of the rail, seen in the driving direction. Answers its name. |
| `train` | Locomotive at x, y facing `heading`, cargo wagon 7 tiles behind, second locomotive 14 behind facing back; one stack of fuel into each locomotive. A locomotive that then has none is refused. |
| `schedule` | Loading stop with 'full cargo', unloading stop with 'empty cargo', switch to Automatic. Another schedule is cleared first: another agent's claim refuses that unless a reason is given, and the change goes on the board. |
| `status` | The schedule, the switch and the state of the train, from the locomotive's window. |

- A standing locomotive takes fuel with `insert_into`: x, y of that locomotive, one a call. The
  fuel goes in from the hand with no window (the window opens in the map view, without the bag),
  stack after stack until the count is in, the bag is empty or the locomotive takes no more. A
  moving train and an item that is no locomotive fuel are refused. `put_in_slot` points to
  `insert_into`; `take_from` and `pick_from_slot` refuse: no tool takes fuel out.
- A train drives only the way a locomotive faces, so a line without curves needs a locomotive at
  each end.
- At a stop the wagon's centre is 10 tiles short of the stop's rail position, along the driving
  direction: put inserters and chests there.
- Place the train with its front towards the loading stop, with straight rail under all of it
  (from 2 tiles ahead of the front to 16 behind).
- Not tried: a whole run on a north-south line (stop sides and locomotive facing are measured),
  elevated rail, a station list that needs scrolling, a clash of equal stop names.
