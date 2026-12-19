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

Verified: starting a client while another app was in front left that app in front.
Sound is off (`--disable-audio`).

Because a parked window ignores the mouse, you move it with a command, not by dragging:

| Command | Effect |
| --- | --- |
| `swarm client window a1 --front` | Float it on top to watch; still cannot take focus |
| `swarm client window a1 --back` | Park it again (the default) |
| `swarm client window a1 --frame 100,100,1280,748` | Move or resize it |
| `swarm client window a1 --attach` | Hand it to a human: a normal, focusable window |
| `swarm client window a1 --detach` | Give it back to the agent |

Cost per client on an M5 Pro: about 3.3 GB of memory and a fifth of one core at
1280x720. A client simulates the whole game, like any multiplayer client.

## Operating it: the `swarm` CLI

| Command | What it does |
| --- | --- |
| `swarm setup [--from <factorio.app>]` | Clone the game into `runtime/`, build the bridge |
| `swarm server create <name> [--seed N] [--port P]` | New map and server folder; picks free ports |
| `swarm server start <name> [--lan]` | Start it (local only; `--lan` opens the game port to the network) |
| `swarm server stop <name>` | Save and stop |
| `swarm server rcon <name> <command>` | Operator console command |
| `swarm client start <agent> (--server <name> \| --connect host:port) [--size WxH] [--attached]` | Start an agent's client and wait until it is in game |
| `swarm client stop <agent>` | Stop it |
| `swarm client shot <agent> [--scale 0.5] [--out file]` | Save what the agent sees |
| `swarm client window <agent> --front \| --back \| --attach \| --detach [--frame x,y,w,h]` | Show, park, hand over or move the window |
| `swarm client call <agent> '<json>'` | Raw bridge request, for debugging |
| `swarm status` | Servers, clients, whether each is running and reachable |
| `swarm dashboard [--port 8787]` | Live status page on 127.0.0.1 (see [dashboard.md](dashboard.md)) |
| `swarm matrix set <item-id> <state> [--note "text"]` / `swarm matrix list [--state S]` | Update or list items of the build matrix |

Everything lives under `runtime/`:

```
runtime/factorio.app                  the game (a space-free APFS clone)
runtime/bridge/libfswarm-bridge.dylib the built bridge
runtime/servers/<name>/               map, settings, server.json (ports, RCON password), server.out
runtime/clients/<agent>/              config, player-data.json, bridge.sock, bridge.log, client.out, shots/
```

Servers are native processes of the same game binary, bound to 127.0.0.1. Players need
no factorio.com account on them (`require_user_verification` is off), which is only safe
because they are local; think before using `--lan`.

## Streaming

Each agent window is a normal macOS window titled "Factorio: Space Age", so OBS window
capture can pick it up. Factorio normally stops drawing when macOS reports its window as
covered or on another Space; the bridge removes that (the same fix as the earlier
`Factorio (capture).app` experiment), so an agent window keeps producing frames wherever
it is. An OBS capture against this build has not been re-run yet; do that before the
first stream.

## Senses and motor primitives

The layer agents are built on lives in `rig/src`:

| File | Gives you |
| --- | --- |
| `senses.ts` | `self()` (position, zoom, inventory, cursor, opened GUI, health, crafting queue, research), `nearby(radius)` (entities in charted chunks around the player), `resources()` (ore patches from the charted map), `chat()` (chat lines and map pings) |
| `player.ts` | `walkTo` (closed loop, walks around obstacles), `hover`, `mine`, `chat`, `openMap` / `closeMap` / zoom, `pickItem` (click an inventory slot), `place`, `craft` |
| `keys.ts` | Default Factorio key bindings as SDL key names |

Facts measured while building it (Factorio 2.1.25, 1280x720 window, GUI scale 1.25):

- **Screen and world.** In game view, 1 tile = 32 x zoom window points, centred on the
  player. Zoom is readable (default 1.5). Not valid on the map view.
- **Reach.** Mining trees, rocks and ore needs the short resource reach (about 2.7 tiles),
  not the 10-tile build reach.
- **Mouse wheel.** One event is one notch, whatever its value.
- **GUI layout** is fixed for a given window size and GUI scale: inventory slots are 25
  points, 10 per row. Known layouts are stored in `GUI_LAYOUTS`; an unknown size returns
  an error instead of guessing. Every GUI click is verified (did the cursor get the item?).
- **No "local player" in queries.** Senses find their player by name.
- **Desync soak.** 2,361 state reads at 20 Hz over two minutes of walking: no desync.

Tests: `npm test` (pure logic) and `node --test rig/test/live/` (needs a running server
and clients; uses operator RCON only to set up fixtures and to compare with ground truth).

## Known limits

- macOS on Apple Silicon only; Factorio 2.1.25 verified. Updating the game means
  re-checking three offsets ([bridge.md](bridge.md)).
- State queries must be read-only. A query that changes anything desyncs the client.
- One game copy is shared by all clients; do not let it self-update.
