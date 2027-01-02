# The environment

How agents are connected to the game, what they may and may not do, and how to run it.

## The picture

```
                         game server (ours, or anyone's)
                                   ^   ^   ^
               normal multiplayer  |   |   |  normal multiplayer
                                   |   |   |
   +-------------------+   +-------------------+   +----------------+
   | Factorio client   |   | Factorio client   |   | Factorio       |
   | player "a1"       |   | player "a2"       |   | (Steam)        |
   |  + bridge library |   |  + bridge library |   | human player   |
   +---------^---------+   +---------^---------+   +----------------+
             | Unix socket           |
   +---------+---------+   +---------+---------+
   | agent a1          |   | agent a2          |      operator tools
   | senses + motor    |   | senses + motor    |      (swarm CLI, RCON for
   +-------------------+   +-------------------+       our own servers only)
```

- Each agent has **its own game client**: own window, own player name, own data folder.
- The **bridge** is a library loaded into that client. It gives the agent hands (input)
  and eyes (screenshots and state queries). Details: [bridge.md](bridge.md).
- The **server** is a separate concern. We run local ones for practice; agents never
  talk to it except as ordinary players.

## Rules of fair play

| Allowed | Not allowed |
| --- | --- |
| Keyboard and mouse input into the agent's own client | Changing the game through scripts, console commands or the server |
| Reading state from the agent's own client, limited to what its player could find out (own position and inventory, what is on screen, charted map, production statistics, research) | Reading what the player could not know: unexplored map, enemy positions outside vision |
| Screenshots of its own window | Any use of RCON or server files by an agent |
| A shared task board between agents (like voice chat between players) | Teleporting, spawning items, instant building |

What a query may tell about a place:

| Land | What the agent learns |
| --- | --- |
| Not charted | Nothing. Placing says "not charted yet: walk there or open the map first" |
| Charted, under fog | Water, trees, rocks, cliffs and its own side's buildings, as the map shows them |
| Seen right now | Also the things of other forces |

`look_threats` reports enemy nests in chunks visible now and, under fog, only those the agent
saw earlier. Seen on 2.1.25: the map shows a nest charted before the fog, not one made under it.
A remembered nest that a map read no longer shows, in a chunk in sight, is forgotten and leaves
the team's list; under fog it stays remembered. A nest a map read shows goes on the team's list
at once; one under fog is no new sighting and keeps the time it was last seen.

The map seed is kept only as a hash, to tell one game from another on resume. No prompt or
trace carries it.

Two habits keep this honest:

- **Act by input, verify by senses.** A motor primitive does something through the UI,
  then checks through a state query that it happened.
- **Look, then know.** Agents do not parse screenshots; they query their client. But a
  query comes with the gesture a human would make: open the map and pan to the area
  before reading patches there, hover a patch to read its amount, open the inventory to
  read it, hover or open a machine to inspect it. The agent remembers what it looked at
  for a while instead of reopening things constantly. Details: [agents.md](agents.md),
  "Attention".
- **Screenshots are for developers**: reviewing and debugging what an agent did.

RCON exists on our own servers for the **operator**: setting up tests, checking ground
truth when scoring a run. It is never given to an agent.

## Not disturbing the person at the Mac

Agent clients run as background windows on the same desktop. The bridge makes sure that:

- the app never activates and shows no Dock icon;
- the window cannot become the key window and ignores the real mouse;
- it is parked one level below every normal window, so it cannot cover your work, also
  not on a full-screen Space, and the game cannot raise it;
- the game keeps running at 60 fps while covered or on another Space;
- input goes straight into that one process. The system cursor and keyboard are untouched.

Sound is off (`--disable-audio`).

Every server and client that no running `swarm play` session owns runs at niceness 10
(`rig/src/priority.ts`): lab games take only what the played game and the desktop leave.

Lab servers take turns (`rig/src/lab-turns.ts`): at most 2 run at once on the machine, and none
starts while a `swarm land` or `swarm play candidate` runs its checks. A start without a place
prints one line saying for whom it waits, goes on when a place is free, and fails after 15
minutes; who waits longest goes first. It looks at the processes that run, so a killed run holds
nobody up; games that already run go on. A run (a test and what it started) that holds one
server gets its second at once, as a third on the machine, so two such runs never block each
other. The line also names a lab server that has had no client for 20 minutes, with its age:
ask its owner. A server made by `swarm play` (`play-session.json` in its directory) never
waits, is not counted and is not named, also when its supervisor is gone.

**Launch.** `swarm client start` launches the game through LaunchServices in the background
(`open -n -g`, the bridge passed with `--env`). A game started directly by a process of the
front app (Terminal running Claude Code) is activated by AppKit at launch and takes the
keyboard focus; the bridge cannot stop that. Measured on macOS 27.2, game 2.1.25:

| Launch | Launcher's app in front | Focus taken |
| --- | --- | --- |
| Direct spawn (before) | yes | 14 of 14 eval starts in 4 h, held 0.2 to 46 s (median about 2 s) |
| Direct spawn (before) | no | 0 |
| `open -g` (now) | yes | 0 (Terminal stayed in front through start, join, stop) |

Window ops, profile switch and stop took no focus in either case.
Regression test: `FSWARM_LIVE=1 node --test rig/test/live/focus.test.ts` (needs a server, see the file).

Because a parked window ignores the mouse, you move it with a command, not by dragging:

| Command | Effect |
| --- | --- |
| `swarm client window a1 --front` | Float it on top to watch; still cannot take focus |
| `swarm client window a1 --back` | Park it again (the default) |
| `swarm client window a1 --frame 100,100,1280,748` | Move or resize it |
| `swarm client window a1 --attach` | Hand it to a human: a normal, focusable window |
| `swarm client window a1 --detach` | Give it back to the agent |

A client simulates the whole game, like any multiplayer client. What it costs depends on
its profile (next section).

## Client profiles

What a client costs depends on whether anyone looks at it. `swarm client start` takes
`--profile`; the profile is kept in `client.json` and shown by `swarm status`.

| Profile | Use | Graphics (config.ini, read at launch) | Window |
| --- | --- | --- | --- |
| `background` (default) | Tests, unattended agents | Medium sprite quality (half resolution), low-quality texture compression, smoke, clouds, fog, decoratives, particles, animated water, light occlusion and high-quality shadows, animations and terrain off | Hidden (`order out`): nothing on the desktop |
| `watch` | A person may look at it | Same as background | Parked below normal windows; `swarm client window --front` to look |
| `stream` | OBS capture | Full quality | Parked |

All three turn on the game's sprite atlas cache (`atlas-cache.dat` in the client folder,
about 0.9 GB), so a restart joins in 3 to 12 s instead of 20 to 90 s. The first start
after a change of graphics settings rebuilds it.

### Joining and ready

`swarm client start` returns when the client is in the game. For about 7 s after that the game applies every input some
35 ticks (0.55 s) late: a walk overruns and a click lands late. The client's game tick is not behind (0 to 2 ticks under the
server's). Call `Player.ready()` before the first step. It:

1. waits for the character, and closes a map or window left open (research screen, Import string, ...);
2. taps the alt-mode key until three taps in a row show within 12 ticks, then leaves alt mode on;
3. goes on after 20 s when input shows but stays slow (a far server); fails when no key press shows at all.

| `ready()` right after `client start` | on a client already in game |
| --- | --- |
| 9 to 10 s | about 1 s |

Measured on 2.1.25, background profile, local server. Not tested on a far server.

### Disk

A client folder holds about 0.9 GB, nearly all of it the atlas cache (871 MB) and the crop cache
(3.6 MB to 4.8 MB). The caches are the same bytes for every client of the same graphics settings, so
there is one **template** per profile group (background and watch share one, stream has its own) in
`runtime/cache-templates/<key>/`. The key hashes the graphics lines and the game binary, so a game
update makes a new one. A client start clones the template into a folder that has no cache
(`cp -c`, an APFS clone: no disk until a side changes). The first client of a profile with no template
makes it, from its own cache, after it joined and only when the atlas cache is at least 100 MB and
the same size and time on two reads a second apart. A client that finds its cloned cache changed
after join or at stop (the game rejected or rewrote it) marks the template suspect (a `suspect`
file): the next clients build their own caches until `swarm client clean --templates` removes the
templates so they are rebuilt. Measured (Factorio 2.1.25, APFS, background profile):
a clone costs about 20 MB of disk instead of 900 MB, the game does not rewrite it (modification time
and size unchanged after join and stop), and the join takes 3.7 to 8.4 s, as with an own cache (3.7 s).

| Client | What happens to its folder |
| --- | --- |
| Durable: `mira`, `kit`, `juno`, `otto` (the play session's agents) and any name in `runtime/durable-clients.json` (`{"names": ["x1"]}`) | Kept when stopped, with its one cache (a clone) |
| Anything else (evaluation slots `e*1`, live tests, one-off names) | `swarm client stop` removes the folder after the client has stopped. Its logs go to `runtime/client-logs/<name>-<time>/` (evaluation clients `e11` to `e81`: `factorio-current.log` and `bridge.log` whole, the last 1 MB of `client.out`; others the last 200 KB of each). Those folders are deleted after 14 days, and the oldest earlier when they pass 200 MB. Not linked from the episode rows yet |
| A stopped client left over from a crash | `swarm client clean` and the start of `swarm play start` and `swarm eval run` remove its folder when it is not running and has been idle (no start, no log write) for 2 hours |

The clean never touches a running client (pid and command line, as `swarm status`), a client
that is starting (a `starting.marker` file younger than 5 minutes, written before the game is
spawned), a symlink or anything outside `runtime/clients`. `swarm client profile` keeps the folder across its restart.

Switch at run time with `swarm client profile <agent> <profile>`. Between background and
watch only the window changes. To or from stream the client restarts (graphics settings
are read at launch): the player leaves and rejoins.

Measured on an M5 Pro, 48 GB, Factorio 2.1.25, 1280x720 window, one idle client on a
fresh map, with about twelve other game processes running (so CPU and GPU are noisy,
plus or minus 3 points):

| Profile | Memory (physical footprint) | of which graphics | GPU | CPU (one core) | Frames per second | Join |
| --- | --- | --- | --- | --- | --- | --- |
| Before profiles (full quality, window parked) | 4.86 GB (peak 6.6 GB while loading) | 4.23 GB | 8 to 10 % | 13 to 15 % | 60 | 20 to 90 s |
| `stream` | 4.77 GB | 4.25 GB | 15 to 19 % | 13 % | 60 | 17 s (cache build) |
| `background` | 1.81 GB | 1.29 GB | 4 to 12 % | 13 % | 60 | 3 to 12 s |

Graphics memory is GPU memory: it is wired, so macOS cannot compress or swap it. Walking
did not change these numbers. CPU is mostly the game simulation every client has to run;
rendering is about 2 % of a core, so skipping frames would save little.

Each setting on its own (idle, same conditions):

| Setting | Memory | Effect | Used |
| --- | --- | --- | --- |
| `graphics-quality=medium` | 4.86 to 2.15 GB | Sprites at half resolution; GUI layout unchanged | background, watch |
| `texture-compression-level=low-quality` | a further 0.2 GB | Slightly blurrier sprites | background, watch |
| Visual effects off (list above) | a further 0.03 GB | GPU a few points lower | background, watch |
| `cache-sprite-atlas=true` | none | Join 3 to 12 s | all |
| Window hidden (`order out`) | none | GPU about 1 point lower; frames and screenshots continue | background |
| `video-memory-usage=low` | none (graphics moves to ordinary memory: 4.97 GB) | | no |
| `optimize-for-low-vram=true` | none on top of medium | | no |
| `render-in-native-resolution=false` | 0.15 GB | GPU halves, but the GUI scale becomes 0.75 instead of 1.25 and the measured GUI layouts no longer apply | no |

Not possible: a client without graphics (the game's only no-graphics modes are the
server, benchmarks and `--test-scenario`, none of which joins a multiplayer game), and
sharing sprite memory between clients (each process owns its GPU textures; the atlas cache
only speeds up loading).

Live tests in the background profile (hidden window): `player`, `gui`, `machines`,
`looks`, run twice, give the same results as full quality. Failures seen once: the hover
test (a 50 ms hover wait is shorter than the game's 4 to 5 tick selection delay; fixed) and the
viewport-edge test (assumed zoom 1.35; fixed). `richness` passed here. `setRecipe` still
fails on a fresh world: the picker dialog is centred and shorter when few recipes are unlocked,
so its search box sits at y 258 instead of the measured 246 (open, in `recipes.ts`).

Review the cost now and then: `swarm obs load` sends `swarm.env.client_cpu_pct`,
`swarm.env.client_memory_mb` and `swarm.env.client_fps` per running client.

## Operating it: the `swarm` CLI

| Command | What it does |
| --- | --- |
| `swarm setup [--from <factorio.app>]` | Clone the game into `runtime/`, build the bridge |
| `swarm server create <name> [--seed N] [--port P]` | New map and server folder; picks free ports |
| `swarm server create <name> (--save FILE \| --from-play NAME)` | A server on a copy of a save instead of a new map (the original is only read); `--from-play` takes the newest save of that play session |
| `swarm server start <name> [--lan]` | Start it (local only; `--lan` opens the game port to the network) |
| `swarm server stop <name>` | Save and stop |
| `swarm server rcon <name> <command>` | Operator console command |
| `swarm client start <agent> (--server <name> \| --connect host:port) [--size WxH] [--attached] [--profile background\|watch\|stream] [--bridge exp]` | Start an agent's client and wait until it is in game; `--bridge exp` loads the experimental bridge build in this client only |
| `swarm client profile <agent> background\|watch\|stream` | Switch profile; to or from stream restarts the client |
| `swarm client stop <agent>` | Stop it; an ephemeral client's folder is removed, logs kept (see Disk) |
| `swarm client clean [--dry-run] [--templates] [--min-idle-min N]` | Remove folders of stopped, non-durable clients idle for N minutes (default 120) and stale cache templates; `--templates` removes all templates so they are rebuilt; `--dry-run` only reports |
| `swarm client shot <agent> [--scale 0.5] [--out file]` | Save what the agent sees |
| `swarm client window <agent> --front \| --back \| --attach \| --detach [--frame x,y,w,h]` | Show, park, hand over or move the window |
| `swarm client call <agent> '<json>'` | Raw bridge request, for debugging |
| `swarm stream ...` | OBS scenes and Stream Deck control for a streamed play session ([streaming.md](streaming.md)) |
| `swarm play start --owner NAME \| status \| stop` | A play session with a human: server on the default map, agents, watcher ([play.md](play.md)) |
| `swarm status` | Servers, clients, whether each is running and reachable |
| `swarm sense smoke [--client NAME] [name ...]` | Run the reads of `rig/src` on a running client (default `a1`): ok or the Lua error, time, size; reads only, exit 1 on a failure |
| `swarm lab real-save [--run FILE [--only]] [--server first \| --save FILE] [--spots 8]` | Run all reads, and those of FILE, on a copy of a real save with a client of its own; names the read that desyncs; Ctrl-C, hang-up and kill stop what it started, and a run first removes what a killed one left ([bridge.md](bridge.md)) |
| `swarm flow TRACE [--json]` | From a recorded run (run id, run directory or agent trace file): idle share by cause, model latency, longest stalls, actions per minute and the kinds of operator decision ([agents.md](agents.md#flow)); reads files only |
| `swarm look-back AGENT [--at TIME] [--name GAME]`, `--team` instead of AGENT | The facts of the last hour of an agent, or of the team, from the records ([team.md](team.md#look-back-the-facts-of-the-last-hour)); reads files only |
| `swarm science-gap [--at TIME] [--target N] [--name GAME]` | Whether the labs are on target, which pack is the brake, what is behind it, what runs out next and what lies still, from what the agents saw ([team.md](team.md#science-gap-are-the-labs-on-target)); reads files only |
| `swarm obs up` / `load` / `check` | The Grafana dashboard and its stores (see [observability.md](observability.md)) |
| `swarm play order \| orders \| unorder \| zone \| candidate` | Orders and zones for a running session, and the state to load into it ([play.md](play.md#orders-and-loading-into-a-running-session-lead-engineer)) |
| `swarm work loadable ITEM yes\|no` | Reviewer's mark: the item may be loaded into a running session |
| `swarm land [--dry-run]` | In a worktree: rebase on main, `tsc` and `npm test`, fast-forward main, commit the status files ([workforce.md](workforce.md)) |
| `swarm guard [status\|set]` | Report or set the pre-commit guard of the main checkout |
| `swarm work tree list` | Worktrees with unlanded commits, uncommitted files and idle time |
| `swarm matrix set <item-id> <state> [--note "text"]` / `swarm matrix list [--state S]` | Update or list items of the build matrix |

Everything lives under `runtime/`:

```
runtime/factorio.app                  the game (a space-free APFS clone)
runtime/bridge/libfswarm-bridge.dylib the built bridge
runtime/servers/<name>/               map, settings, server.json (ports, RCON password), server.out
runtime/clients/<agent>/              config, player-data.json, bridge.sock, bridge.log, client.out, shots/, caches (clones)
runtime/cache-templates/<key>/        one atlas and crop cache per graphics profile group
runtime/client-logs/<agent>-<time>/   logs of removed client folders (14 days, 200 MB)
```

`FSWARM_SERVERS_ROOT` and `FSWARM_LOCKS_ROOT` move the servers and locks directories. They are test-only (unit tests
use a temp directory): the CLI warns on stderr when either is set, and the milestone runner removes both, like
`FSWARM_RCON*`, from the agent's environment.

Servers are native processes of the same game binary, bound to 127.0.0.1. Players need
no factorio.com account on them (`require_user_verification` is off), which is only safe
because they are local; think before using `--lan`.

## Blueprint tools

Every client start sets the ten blueprint shortcuts to enabled in the client's
`player-data.json` (undo, redo, copy, cut, paste, import string, blueprint, blueprint
book, deconstruction and upgrade planner). The game would otherwise grey them until
construction robotics is researched. Nothing else is unlocked. It also puts "Import string"
first in the list and docks it, so that it takes the first place of the shortcut bar (not
yet confirmed in a client); the other shortcuts keep their order. The owner's Steam client
data is not touched. Agents use no console command.

Measured on 2.1.25, nothing researched, keys sent through the bridge. On macOS the game's
Control is **Left Command** in keyboard shortcuts; Left Ctrl does nothing.

| Action | Input | Locked | Unlocked | Verified by |
| --- | --- | --- | --- | --- |
| Copy | Cmd+C, drag, click to place | works | works | blueprint in cursor, ghosts on the server |
| Paste | Cmd+V, click | works | works | second set of ghosts |
| Cut | Cmd+X, drag, click to place | works | works | originals marked, ghosts placed |
| Undo | Cmd+Z | works | works | last paste's ghosts gone |
| Redo | Cmd+Shift+Z (Cmd+Y does nothing) | works | works | ghosts back |
| Deconstruction planner | Alt+D, drag | works | works | entities marked |
| Upgrade planner | Alt+U, drag | works | works | belt marked for upgrade |
| New blueprint | Alt+B | works | works | blueprint in cursor |
| Blueprint library | B (again to close) | works | works | window on screen |
| Import a string | shortcut panel button, type into the box, Import | no (greyed) | works | ghosts match the string |
| Fill a ghost by hand | hover it, Q, click | works | works | real entity replaces the ghost |

- **Robots are not needed to fill a ghost.** The pipette takes the item from the bag and a
  click builds over the ghost.
- **Import string has no hotkey.** Open the shortcut panel (the small button right of the
  shortcut bar) and click the box of "Import string" once: its button then sits on the bar.
  Do not use the dialog's Paste button: it reads the Mac's clipboard.
- "Locked" was the same client data without the change.

## Streaming

OBS capture of the agent windows, scenes, Stream Deck keys and live commands: see [streaming.md](streaming.md). Start a streamed session with
`swarm play start --owner NAME --stream`.

## Senses and motor primitives

The layer agents are built on lives in `rig/src`:

| File | Gives you |
| --- | --- |
| `senses.ts` | `self()` (position, zoom, inventory, cursor, opened GUI, health, crafting queue, research), `nearby(radius)` (entities in charted chunks around the player), `entitiesIn(box)`, `resources(box?)` (ore patches from charted chunks, limited to the box when given), `hovered()` (what the hover panel shows), `chat()` (chat lines and map pings) |
| `memory.ts` | `Memory`: looked-at facts with game tick, wall time and a freshness window per kind; `recall` gives value, age and `stale`; `invalidate` after the agent changes something. Pure, no game access |
| `seen.ts` | What a `Memory` holds of the things standing somewhere, one entry for each thing however often it was seen, kept up look by look (`standingThings`, `screensOf`, newest first). Ask it instead of going through every look: a long game holds 360,000 sightings |
| `looks.ts` | `Looks`: each look makes the gesture, then the gaze-limited query, and remembers it. `inventory` (E), `around` (viewport only), `at` (hover), `map(area)` (zoom, drag-pan, ore in the visible part, no amounts), `richness` (hover a patch in map view), `crafting` and `research` (HUD glances), `production(frame)` (open the production window with P, click Items and the frame 1m, 10m or 1h, read items made and used per minute; with `graph` also its curves minute by minute, those of fluids on the Fluids tab; the window has a gui type, so its open state is read). A fresh fact is returned with no input unless `refresh` |
| `player.ts` | `walkTo` (closed loop, walks around obstacles), `hover`, `mine`, `chat`, `openMap` / `closeMap` / zoom, `pickItem` (click an inventory slot), `place` (with `direction`: turns the held item with R, reads the placed entity back, turns it with R if it came out wrong; a floor item such as landfill is laid on one tile with a 1 x 1 brush and checked by the tile's name and the bag, not yet tried in a live game), `rotateEntity` (hover, R, verify), `pickUpEntity` (hold the mine button), `craft`, `openEntity` / `closeGui`, `opened` (read the open entity), `insertInto` / `takeFrom` (Ctrl+click fast transfer), `pickFromSlot` / `putInSlot` (exact slot and count), `releaseAll` |
| `build.ts` | Building by hand, working on top of `player.ts`: directions and fluid-connection geometry from the client's prototype data (`protos`, `connections`, `joinTo`), the green or red ghost (`canPlace`, names what is in the way), `shoreSpots` (valid offshore pump spots on charted shore), `layBelt` (drag a belt run), `placeInserter` (arm read back), `inserterEnds`, `dropOf` |
| `routines/power.ts` | `power`: pump, boiler, engine, poles and fuel for a consumer (see [routines.md](routines.md)) |
| `module-slots.ts` | `readModuleGroups(box)`: module slots and empty ones by kind of machine on screen; `readModuleFit`: whether a module may go into a machine (allowed effects of the machine and its recipe), and the words for it |
| `machines.ts` | `readOpened`: inventories by role (contents, fuel, input, output, modules, burnt; an agricultural tower: input = seeds, output = harvest), recipe, status and progress of the entity whose GUI is open; `ENTITY_GUI_LAYOUTS` (slot positions: wooden and iron chest, stone furnace) |
| `research.ts` | The research screen (T): `lookResearchScreen`, `startResearch` (search by the name the screen shows, `TECH_SHOWN_NAMES` in `shown-names.ts`; click, Start research), `feedLab`; `RESEARCH_LAYOUTS` |
| `recipes.ts` | `setRecipe`: assembling machine window, recipe picker, search, click; `PICKER_LAYOUTS` |
| `keys.ts` | Default Factorio key bindings as SDL key names |

Facts measured while building it (Factorio 2.1.25, 1280x720 window, GUI scale 1.25):

- **Screen and world.** In game view, 1 tile = 32 x zoom window points, centred on the
  player. Zoom is readable (default 1.5). Not valid on the map view.
- **Reach.** Mining trees, plants (yumako tree, jellystem; from farther off not tried), rocks and ore needs the short resource reach (about 2.7 tiles),
  not the 10-tile build reach.
- **Map view.** `player.position` and `zoom` are the map centre and zoom (the character's own position
  is separate), with the same points-per-tile formula as game view. A left-button drag of d points pans the
  centre by d / points-per-tile tiles the other way. Hovering ore selects it only in `chart_zoomed_in`
  (zoom 0.25 and up; off by one tile at 0.25, exact at 0.63), not in the flat `chart` view.
  Every map open starts at the default zoom (0.1575) centred on the character, whatever the last view
  was, so `map` and `richness` leave nothing to restore.
- **Hand mining takes only what was asked** (`Player.mine`, `pickUpEntity`; not verified in
  the game). The button is up as soon as another thing is selected or the target is gone. The
  pointer follows the target while a belt carries the character; after 4 presses it fails and
  names what is under the cursor, unless the target is gone by then. What moves by itself (a
  robot, a character) uses up no press, only time. What went all the same is answered as
  `also_mined` when it was under the cursor or its item came into the bag, else as
  `maybe_mined`; `gather`, `build_mine`, `build_plan` and `clear_belt` pass both on.
- **Clicks land or are not made** (`Player.aim`). The camera follows the character, so right
  before a click (place, open, fast transfer, the start of mining) or a rotate press the screen
  point is worked out again from where the character is now, and the game's selection is
  checked: an entity must be the selected one; with a belt in the hand, another tile's belt
  under the mouse stops the click, also when drift is left after the correction. A point under
  the hotbar or the side panel is not clicked. One correction, then nothing is clicked;
  `build_assemblers` tries a refused placement again (at most twice a call). `place` never
  clicks a belt onto a standing belt facing another way unless a direction is given. Measured
  on 2.1.25 (100 placements each): riding a yellow belt 100 wrong before, 0 after; just after
  a walk 15 wrong before, 0 after; riding an express belt 0 of 50 after. Not covered: `rotate`
  and picking up while riding an express belt fail (they did before too).
- **A blueprint left in the hand** builds at every click on the ground or the map. `Player` remembers what the
  last `self()` or `life()` read showed in the hand (`life()` runs before input, at most once a second), so a
  usual click asks nothing more. With a blueprint, a book, a deconstruction or an upgrade planner there, a
  left click that is not on a window or a button first empties the hand, or is refused with the reason. A
  routine that means to use it says so at that one click (`click(p, button, ms, 'blueprint')`).
  `clearCursor` with a full bag drops the blueprint on the nearest free ground within 5 tiles (one Z, 1.4 s) and
  says so in `note`; with the map open it closes the map first. A click that had it dropped, or the map closed, is
  refused with that note and "call again". Free ground is found by `nearby`: with a blueprint in the hand the
  game selects nothing under the mouse, so a hover look (`Looks.at`) says "nothing there" too.
  A tooltip is no window: a click under it goes to the ground.
  Other items stay in the hand and the reason names them. Live, 2.1.28: an imported blueprint is a real
  item, so Q needs a free slot for it and each use leaves one in the bag; the planner of Alt+D vanishes at Q.
- **Belt drags** (`layBelt`) go through the same check before the button goes down. While the
  body is carried, the view is read before every mouse move, and a cursor that slid more than
  0.6 tile ends the drag, which starts again at the next tile. A stretch whose ends do not fit
  the screen is halved. Measured on 2.1.25 (lines of 10 to 20 belts): just after a walk, 20
  lines, 1 tile corrected and 4 lines not laid before, 0 and 0 after; riding a yellow belt, 5
  lines, 8 belts beside the plan and 1 line not laid before, 0 and 0 after. A 20-tile line
  takes 4.6 to 5.0 s (4.5 s before). A stretch whose drag does not finish is walked to
  and dragged once more from the other side. Not measured: riding a fast or express belt.
- **Hover panel** (right side of the screen), measured on 2.1.25 with five entity kinds. `hovered()`
  returns only these fields:

  | Entity | Panel shows |
  | --- | --- |
  | any | name, status, health |
  | ore tile | amount |
  | chest | contents |
  | assembling machine, furnace | "Contents": ingredients and products together; fuel (furnace) |
  | gun turret | ammo |
  | burner mining drill | fuel only (no output items) |
  | machine with module slots | slots, empty ones, modules in them (not measured; its window shows them) |
- **Mouse wheel.** One event is one notch, whatever its value.
- **GUI layout** is not fixed: slots are 25 points, 10 per row, but where a window sits depends
  on what is researched (see "Where GUI controls are"). Every slot click takes its rectangle
  from the widget tree of the open window; `GUI_LAYOUTS` is only a cross-check. Every GUI click
  is verified (did the cursor get the item?).
- **No "local player" in queries.** Senses find their player by name.
- **Machines and containers (live tested: wooden and iron chest, stone furnace, burner
  mining drill, assembling machine 1, lab).** A left click on an entity in reach opens its
  GUI (verified against `opened_gui_type` and the entity's name and position). 2.1 renamed
  the inventories: furnaces and assemblers use `crafter_input` / `crafter_output`; roles are
  decided by entity type, not by inventory number.
- **Fast transfer (2.1.25).** Items in hand, Ctrl+left on the entity in the world: moves what
  fits of the stack, then the hand refills from the inventory. Ctrl+right: half (30 becomes
  15, 15 becomes 7). Fuel goes to fuel, ore to input. Empty hand, Ctrl+left on a furnace:
  its output only; on a chest: everything; Ctrl+right on a chest: half of each stack. With
  a chest GUI open, Ctrl+left on a slot moves every stack of that item; on an empty slot it
  moves everything, so never click an empty slot.
- **`insertInto(turret, item, count, {also})`**: arms that turret and those at `also` in one
  visit each; with an enemy on the minimap within 40 tiles each gets about 10 (`exact`, for
  routines such as clear_nest: 10 each, then the rest, whatever is near); `turrets` says what each got.
  Magazines for gun turrets, from a count of 10: [by half stacks](routines.md#magazines-by-half-stacks). Turrets over 30 tiles from the first are
  refused, none is walked to with an enemy within 40 tiles, and a missing or destroyed one is named.
- **Better magazines** (uranium, then piercing, then firearm; gun turrets): a worse kind in a
  turret comes out (`came_back`) and the better one goes in on the same visit, when the bag holds at
  least 5; a better kind already in it is left alone, unless the turret holds fewer than 3 and at
  most 4 of that kind are carried, then it gets the worse one. Asked for the kind that lies there
  (or into an empty turret) with 20 better in the bag, the better ones go in. A turret is not
  hovered first when the worst kind is asked and fewer than 20 of a better one are carried. It is
  left alone after the Ctrl+click only if the hover clearly shows its old magazines still there. A
  call stopped between out and in still fills the turret in hand. What comes out may land in the
  weapon's ammo slot instead of the bag. `gear_up` and `clear_nest` take the better kind from 5.
- **`takeFrom(gun-turret, item?, {count})`**: Ctrl+click takes all its magazines; a count below
  what it holds takes half (rounded down) by Ctrl+right click, and a count below half is refused.
  `taken` says what came out.
- **`insertInto(entity, item, count?, {about, also})`**: the result has `requested` and `moved`. No
  count: all that fits (a turret: one stack). With a count below what is held, never more than `count`
  goes in, except magazines into a gun turret, into a fuel slot that could not be counted out in 1.5 s from the open window (a half
  or whole stack goes in instead, and `why` says so), and except with `about` (below):

  | Target | How | Count |
  | --- | --- | --- |
  | Chest | the fewest clicks in its window ([Moving items](routines.md#moving-items-with-the-fewest-clicks)) | exact |
  | Furnace, assembler with a recipe, fuel slot | slot clicks | exact below 20; from 20 up to 20% short when that saves clicks; `about: false`: exact |
  | Gun turret, magazines | whole or half hands ([how](routines.md#magazines-by-half-stacks)) | about `count` from 10 up; `exact` or `about: false`: exact, by presses |
  | Other turret, lab, roboport | from the hand: Ctrl+left gives the stack, Ctrl+right half, the drop-item key (Z) one | exact, at most 50 presses a call |
  | `also`: several machines or chests of one kind | from the hand as above, no window; no count: an even share | `count` for each; `machines` says what each got |

  Slot clicks take the whole or half of a bag stack (right click; half rounds up), then
  put surplus back or add singles, one click each. Nothing is clicked into the target while
  the hand holds more than is still wanted, so it never holds more than was asked for, not
  even for a moment (a fuel slot out of time excepted). The bag sorts and merges its stacks at
  once, so surplus goes back into an empty cell, not the one it came from, and a stack cannot
  be halved twice. So a count
  far from a whole or half stack costs one click per item of the difference in a machine's slot. Measured on 2.1.25 (live test `insert-many`): about 1 s for 60 or
  100 of a stack, 9 s for 30 of 100. With no count, or all that is held, one Ctrl+click in the window moves every stack that fits. If no
  slot takes a split (no recipe, say), presses are used, never a whole stack.
- **Magazines in the weapon's ammo slots** (crafted, or quick-transferred by `takeFrom`) can be
  handed out: `insertInto` first moves what it needs to the bag (Shift+click on the HUD slot; no
  window). The slot of the gun in hand keeps 10, whatever the count, so a call may hand out less;
  it keeps none when it holds another kind. A slot below 10 is filled first (`loadGun`: from
  another slot or the bag, single right clicks), also after a stopped call. With a full bag, what
  the bag holds goes first and the slots follow as room appears; with none of them in the bag, a
  slot's stack is taken into the hand, given one press each (at most 50), and the rest put back
  (not verified live). The slot that keeps some is split
  by hand: taken up, single right clicks back, the rest into a free bag slot. `kept` says what the
  gun holds. `takeFrom` names what landed in the slots in `in_ammo_slots`.
- **`releaseAll()`** releases every key and mouse button this Player may hold (it tracks what
  `key`, `click`, `seq` and the rest pressed). `ctrlClick` calls it when its sequence fails.
- **Slot clicks.** Right click on a slot takes half, or with the same item in hand puts one
  item. `pick_from_slot` takes an exact count by a right click and put-backs, one click per
  item put back. Entity GUI layouts (1280x720, scale 1.25; slots 25 points, hit
  anywhere inside): chest slot 1 at (651, 346) 10 per row, furnace input (651, 371), output
  (876, 371), fuel (651, 409); the furnace dialog sits 5 points higher than the chest one.
  Measured since: burner mining drill fuel (651, 379), boiler fuel (651, 346), burner inserter
  fuel (651, 351.5; its dialog is higher, so the inventory panel sits at y 214.5), lab science
  slots (651, 374.5) 10 per row. The dialog is centred, so each entity has its own height.
  Assembling machines depend on the recipe (not measured). Other entities return an error.
- **Building by hand** (live tests `build`, `build-power`, `build-belts`, `build-inserters`; 2.1.25, 1280x720):

  | Fact | Value |
  | --- | --- |
  | Direction numbers | 16-way: north 0, east 4, south 8, west 12 |
  | R | turns the held item or the hovered entity one quarter clockwise; a fresh pick starts facing north; the hand keeps its turn while it holds the same stack |
  | Belt | direction = way items flow |
  | Inserter | direction = the side it picks up from; it drops on the opposite side |
  | Offshore pump | direction = the side it faces the water; output on the opposite side; a spot is valid only on shore (the pump ghost is green only there); water is any tile with a fluid, shallow water one can walk through too |
  | Fluid connections | read from prototype data: per rotation a tile inside the entity and the way it points; two entities join when each one's connection tile is the other's target tile and the directions are opposite. Verified: steam reached the engine |
  | Belt drag | hold the left button and move over the tiles: every tile is built and follows the drag; the first tile takes the held direction, so a few come out wrong and are turned with R |
  | Times | 24 belt tiles with a corner 6.6 s including walking (3.6 tiles/s); pump, boiler, engine and two poles to a lab 6.8 s; drill, 5 belts, inserter and furnace placed in 7.5 s, first plates after 15 s |
  | `insertInto` | without a count, every stack that fits goes in: give a count, or name the other machines in `also` |

  Not done: underground belts, splitters, pipes laid as a route (pipes appear only as 0 to 2 straight pieces between pump and boiler), power poles around obstacles beyond a greedy path, a pump when no shore is charted in view.
- **Hands reliability (live tests `hands-reliability`).**
  - Alt mode: `ready()` also reads `show_entity_info` (read-only) and, when it is off, taps `show-info` (Left Alt; the bridge's SDL name for it is "Left Option"), at most twice, never failing the run. `player.altMode = false` leaves the view alone. It is on for every agent client so viewers can read the factory.
  - Ready: a client has no character for about 30 s after joining. `Player.ready()` waits for
    it (timeout, reason); `swarm agent run` and the live fixtures call it first. Senses return
    `health: null, reach: null` meanwhile and no longer throw "No manual crafter".
    A fresh world starts with the crash-site cutscene (about 900 ticks, 15 s): the view moves and
    the game answers no hover, so `ready()` waits it out (measured 3 to 13 s after the client
    joined, alone and with a second client joining; the probe looks up what to hover each time).
    Live test `ready`.
  - Hover waits 6 game ticks after the mouse moves (the game picks the entity 4 to 5 ticks
    later), not a fixed 50 ms. For about 10 s after a client joins the game answers a mouse
    move only after about 0.5 s (measured 33 ticks, then 3), and ignores the first move:
    `select` keeps hovering for up to 1.8 s; a test that reads one hover must retry.
  - `openEntity` resolves the entity with the game's own query (a position rounded to 0.1 still
    works), verifies the opened window is that entity, closes it if not and retries once on
    other points of the entity. `select` fails at once with "a GUI is open" instead of
    "not selectable". `mine` closes an open GUI first and says "not mining: ..." after 2.5 s
    when nothing is being mined.
  - `walkTo` retries its plan with the character's real half width (a gap of 1.3 tiles is
    open), and `no path` / `stuck` name what is near the target or the character. A start
    pinned inside the obstacle margins, or in a dead-end pocket, first steps out through the
    real gap (0.6 tiles is enough, followed up to 10 tiles, as past a pole between two
    engines; the whole step-out is capped at 20 s); a character with no
    real gap on any side gets `enclosed at X,Y by NAME, NAME` (the nearest boxes within 3
    tiles). A target inside a margin but free by the real boxes, or the nearest such spot
    within the tolerance or 1.5 tiles, is walked to, and the result carries `offTarget`, the
    distance from the asked target. `no path ... near the target` stays for a target walled in.
    Slanted things are taken as they lie (`rig/src/boxes.ts`): the game gives their box upright
    with a turn round its middle. These are most cliffs, cars and tanks, flamethrower and railgun
    turrets set diagonally and living demolishers; rails block nobody, demolisher corpses are
    upright. Both map reads agree with the game's own collision check for every orientation of
    `cliff`, `cliff-vulcanus` and `crater-cliff` (`rig/test/live/cliff-shape.test.ts`). A
    character the map shows inside something starts from the nearest free spot within 0.7 tiles.
    When the near planner finds nothing, or the walk stays stuck, `walkTo` searches the known
    map in 1 tile cells for the long way round (`rig/src/wayfind.ts`: water and building
    footprints of charted land (not entities under half a tile both ways, such as inserters and small poles), uncharted land counted as probably open, up to 640 x 640
    tiles, a farther target in stages) and walks it in legs of at most 32 tiles, searching again
    from where a leg failed (3 times). Its way points keep clear of the nests and worms on
    the map (charted land) or remembered as [Long walks](routines.md#long-walks) says; 45, then 25 tiles when there is no
    other way, for an agent only when an order names the place or it asked again (the result's `note` says
    so; it also names a walk over twice the straight way and 40 tiles longer, with its length
    and the reason); a circle holding the start or the target is entered no farther than needed. Only the
    long way does this: a walk the near planner manages is straight. A search that found no way
    (nests in the way and stages towards a far target too) is remembered for 60 seconds (not
    across a restart) for walks from within 4 tiles of the same spot that do not end within 45
    tiles of a nest or worm: no new search, the failure says when it was searched. A search
    lets the process work between slices of 50 ms, and a walk stopped meanwhile returns
    `interrupted`. One call walks at most 110 s; `walk_to` shares 110 s among its retries, and
    a tool that walks first declares that time on top of its own. After a restart the nests
    under fog are those of the agent's last `look_threats`, less the nests seen to be gone
    since (`clear_nest` or its look at the map). The nests near a target are read once for the
    retries of a `walk_to` (kept 10 s). A really walled-in start gets `walled in, no path: the
    ring round you is NAME from X,Y to X,Y; water on the west`. `walk_to` adds the way out: the one
    pipe, wall, pole, belt or plain chest whose removal alone opens a path (cheapest first, never in a
    teammate's claim, one known as its own first) with `pick_up_entity`, `walk_to` past it and `place` to
    put it back; or that there is none (landfill, cliff explosives, `board_message`). Nothing is done
    by itself; the driver also puts the ring on the board once. Measured (2.1.25, background
    client, live check): reads of one 64 x 64 block median 1.6 ms, max 6.4 ms round trip, all 100
    blocks of 640 x 640 tiles 190 ms; a walk out of a pocket of walls 60 x 44 tiles open away
    from the target arrived in 22 s; a closed ring was named in 1.9 s.
    The game cuts a shore diagonally across a water tile, so a character may stand up to a
    tile inside a water square of the planner's model (measured on 2.1.25); such a start steps
    out over water squares within 1.2 tiles instead of being called enclosed. A target across
    water gets `cannot be reached on foot from here: water in between; nearest point I can
    stand is X, Y, D tiles from it` (checked live on a lake: four starts reach and fuel a
    shore boiler; the message itself is proven by unit test only).

    An agent that cannot fight (no heavy armour or better, or no loaded gun) also keeps 40 tiles
    from the moving enemies it saw in the last 10 minutes and from its own death places of the last
    2 hours. It goes 60 tiles from nests, else 55, and where no way keeps that
    it does not walk, whatever it asks or an order says; the answer names what the straight way
    comes nearest to. This holds for every walk, also the one a tool such as `take_from` makes by
    itself. When the alarm cuts any tool call (`drive_to` aside) with an enemy close, it first walks back the
    way it came, to the last clear point or 60 tiles (straight away from the attacker where that way
    leads at a moving enemy), and only then is the model asked (`agent/src/walk-retreat.ts`). Lost
    health alone counts as an attack only with an enemy within 40 tiles. With full health, an enemy that one
    loaded turret on the screen covers together with the body (both within 18 tiles of it) does not send it
    back.
  - The bridge client sends a read-only request (lua, console, ping, info) once more when the
    game's main thread did not answer in 5 s; input is never repeated.
- **Desync soak.** 2,361 state reads at 20 Hz over two minutes of walking: no desync.

### Where GUI controls are (layout)

Working with the `gui` bridge op (see [bridge.md](bridge.md)); live tested on 2.1.25 with
nothing researched, a mid game and everything researched, at 1280x720 and 1476x900
(`layout.test.ts`). The game's own windows move: a dialog is centred and grows with what is
unlocked: with everything researched the measured tables miss the burner drill's fuel slot by
10.5 points and the inventory beside it by 13 (a slot is 25), and the recipe picker's magnifier
moves from y 258 on a fresh world to y 160. So the hands look the controls up on screen right before each click.

| What | Found as (`rig/src/layout.ts`) |
| --- | --- |
| Entity window slots | `machines.findSlot(p, key, opened, role, slot)`: the slot tables of the open window, matched to the inventory sizes the opened entity reports; `character` is the player's inventory beside it. Burner fuel sits in its own panel. Sizes that do not match give no widget answer |
| Recipe picker | `picker`: magnifier, search box, result cells shown after the search, and the confirm button that appears once quality is researched (then a click on a cell only selects it). `recipeButton`: the button beside the recipe in the machine window |
| Body of a dead player | `bodySlots`: a chest's window with as many slots as the body uses; over 18 rows only those in sight are listed, one wheel notch is one row |
| Research screen | `researchScreen`: magnifier, search box, start button of the selected technology, the list cells inside its scrolled area, the seven queue cells |
| Open windows | `coveringWindows`: research screen, recipe picker, game menu (`modalOpen` uses it; hovering an entity is the fallback) |
| Production window | `productionWindow`: the time-frame buttons with the selected one pressed in, the tabs, and how many rows are listed. `lookProduction` reads only once the asked frame shows selected, and asks for the statistics only when there is a row, for those of fluids also only while a pumpjack holds what it pumped ([bridge.md](bridge.md#the-one-rule-for-lua)); there is no table to fall back to |

- Every answer is a `Found`: the point, `method` (`widget` or `table`), a confidence, the
  distance `off` to the measured table when there is one, and `fallback` (why) when the table
  was used. The tables are the fallback when the widgets cannot be read (no op, missing symbols,
  any error) or a window is not recognised (a class renamed by an update); each fallback is
  counted (`swarm_agent_gui_layout_fallbacks`). They only cover 1280x720 at scale 1.25.
- `pickItem`, `pickFromSlot`, `putInSlot` and `takeFrom` click only where the tree of the open window
  shows the slot (`Player.guiSlot`). The measured table is a cross-check: a difference over
  `DISAGREE` (6) points is recorded once per slot kind (`layout.drift`, `onDrift`) and the tree wins.
  When the tree cannot be read or the window lacks the slot, nothing is clicked and the reason
  says so (`cannot find the fuel slot 1 in the stone-furnace window`). `findSlot` (table fallback)
  stays for the build code.
- **Why the table missed (measured, 2.1.25, 1280x720, scale 1.25).** The character window is
  552 x 267 points with nothing researched and 825 x 467 once the second panel (30 more slots)
  and the extra bag row appear: the window is centred, so its top moves 100 points up. Fresh
  clients with the same research state agree with the table to 0.5 point (chest, furnace,
  drill), the lab's bag to 2.5, the drill's fuel slot to 5.5. A window dragged by its title bar
  stays where it was dropped until closed and opens centred again (character window).
  The character window drags only from the left part of its title bar, not from the middle.
- Still from the table: only the craft code (`craft`, which also reads the crafting panel from the tree where it can).
- No keyboard path avoids positions in the picker: typing without opening the search box, and
  Ctrl+F, do not filter it (2.1.25).

### Research, labs and recipe picker

Working, live tested on 2.1.25 (`research.test.ts`, `machines.test.ts`, `layout.test.ts`).
Positions are window points; the ones in the table are the measured fallback (1280x720, scale
1.25, fresh world): with the `gui` op every control is found on screen (section above). Neither window has a `gui_type` (`self().opened` stays `none`),
so they cannot be read back. They can be seen, though: while the research screen or the game
menu covers the world, the game selects nothing under the mouse. With the `gui` op `modalOpen`
sees the open windows directly; without it, it hovers an entity
on screen and reads the selection (a player glances at the hover panel). Each primitive closes any
covering window first, presses T and checks the screen is open (a chat box that swallowed T is
closed with Escape and T tried again), works, verifies by the force's research queue or the
machine's recipe, and closes it again, also when it fails. Escape is only pressed while a window is
seen open: with none open it would open the game menu. With nothing on screen to hover the
primitives refuse (stand near an entity or a tree). Research queue: at most 7; the first cell
is drawn apart from the other six. A queue cell dragged onto another moves its entry there (the game
refuses a move ahead of a prerequisite); hovering a cell shows its drag handle and red cross.

| Window | Facts |
| --- | --- |
| Research screen (T) | Queue top left, selected technology with its button below it, list of technologies (7 per row), tree on the right. Remembers the last selection |
| Research list | Cells 45 x 62.5 from the first cell at (32, 327). Order: startable (yellow) first, then locked (red), researched (green) last |
| Search | The magnifier at (327, 288) opens a focused box; typing filters by the name as the screen writes it. A second click on the magnifier closes the box and clears the filter. Escape with the box focused only leaves the box |
| Start research | Button at (298, 264); reads "Enqueue research" when something is queued. Clicking it queues the selected technology at the end |
| Queue | One row of cells 45 apart; hovering a cell shows a cross at (44, 86) for the first, which removes it |
| Technologies by action | Early ones (electronics, steam-power, automation-science-pack in this build) are researched by crafting or building, not in labs: the screen lists them as available, but Start research does nothing |
| Recipe picker | Opens by itself on an assembling machine without a recipe; with a recipe, the button at (887, 358) in the machine window opens it (assembling machine 1 and 2). Fallback table (used when the bridge has no `gui` op): magnifier (705, 246), first result cell (527, 322), cells 25 apart, 10 per row, measured with 4 grid rows. The dialog is centred and moves with its height: half a cell down per grid row fewer (grid rows = most subgroups in one tab among enabled recipes), 23 up with the quality bar; `setRecipe` predicts the shift from that, scans half-cell steps around it and remembers the one that worked. Measured: 3 rows 258, 4 rows 246, 7 rows 208, 9 rows + quality bar 160 (confirm check 333 below the magnifier) |
| Lab window | Inventory role `input` (12 slots, packs); status `working`, `no_power`, `no_research_in_progress` and so on |

- **Where technologies are found.** `startResearch` types the name and clicks result 0. Several
  startable technologies can contain the name, so the click is verified by the queue and a wrong
  one is removed with its cross before the next result is tried (at most four).
- **Recipes.** `setRecipe` searches the full name and tries the result its recipe order predicts
  first; success is the machine's recipe as the opened window reports it.
- **Hover after a window.** A click-to-open that starts with the cursor over another entity can
  land on the old selection. Both primitives park the mouse on empty ground when they finish.
- **Not done yet.** Starting a technology that is not startable yet (queueing its prerequisites),
  reordering the queue, recipes of furnaces and chemical plants.

`npm test` takes one of 2 slots shared by all worktrees of the repository before a full
run (8 processes), so parallel builders queue up, first come first served. While it waits
it prints a line a minute with its place and who holds the slots. `swarm land` queues the
same way, before it takes the landing lock, and `swarm play candidate` before it builds.

| Limit | What happens |
| --- | --- |
| 40 min waiting for a slot | the run (or landing) fails and names the holders |
| 24 min of one run | its process group is ended and the run fails |
| 30 min holding a slot | the slot is free again, as that of a dead process is at once |

SIGINT, SIGTERM and SIGHUP end the whole process group of a run. A run that found no tests
(empty directory, pattern without a match) fails. SIGKILL of the gate leaves its run going.

| Command | Slot |
| --- | --- |
| `npm test` | needs one |
| `npm test -- FILE...`, at most 5 files | none, runs at once |
| `FSWARM_TEST_SLOTS=N npm test` | N slots instead of 2; 0 switches the gate off |

Tests: `npm test` (pure logic) and `FSWARM_LIVE=1 node --test --test-concurrency=1
rig/test/live/` (needs a running server and clients; uses operator RCON only to set up
fixtures and to compare with ground truth). Without `FSWARM_LIVE=1` every live test file
is skipped, so a `node --test` with no file named starts nothing.

## Known limits

- macOS on Apple Silicon only; Factorio 2.1.25 verified. Updating the game means
  re-checking three offsets ([bridge.md](bridge.md)).
- State queries must be read-only. A query that changes anything desyncs the client.
- One game copy is shared by all clients; do not let it self-update.
