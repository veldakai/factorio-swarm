# Streaming a play session with OBS and a Stream Deck

You, plus up to four AI agents, each in its own game window, shown by OBS. You switch scenes and focus a game from Stream Deck keys
or the `swarm stream` commands, while the stream runs. Nothing here starts or stops a stream, a recording, the virtual camera or the
replay buffer: those stay yours (the Elgato OBS plugin keys). The tool has no code that calls them.

Status: layout, scenes, commands, labels, placeholders, mic copy, profile copy, resolution switch and Stream Deck plugin are built and
tested (unit tests with a fake OBS; live against OBS 32.1.2). Agent windows are captured live on and off the active macOS Space, and
your own Steam game is captured (see Capture). Not verified: importing the Stream Deck profile, and a full session with a live stream.

## One-time setup

| Step | Do |
| --- | --- |
| 1. OBS | Start OBS. Its websocket server must be on (it is: port 4455, password set). The tool reads the password from `OBS_WEBSOCKET_PASSWORD`, else from OBS's own config file, at run time; it never prints or stores it |
| 2. Profile, collection, audio | In OBS, select the profile and scene collection you stream with today, then run `./swarm stream setup`. It makes the OBS profile **Factorio Swarm** as a copy of the current profile (`--from NAME` picks another), the scene collection **Factorio Swarm**, and copies the microphone and desktop audio from the current collection (`--audio-from NAME`). Refuses while anything is live. If it fails half way it puts OBS back on your profile and collection; the next run repairs the half-made profile |
| 3. Stream Deck | `./swarm stream plugin`, then double-click `runtime/stream/com.factorio-swarm.stream.streamDeckPlugin` (installs the plugin) and `runtime/stream/Factorio-Swarm.streamDeckProfile` (imports a profile for the Stream Deck XL with the keys laid out). Or drag the keys into your own profile: the action is called *Stream key*, its setting chooses the role |
| 4. Screen recording | OBS needs macOS Screen Recording permission (System Settings, Privacy and Security). It has it if OBS ever captured a window |

Why a profile: video size and output encoder live in the OBS profile and cannot change while live, so the resolution switch below needs one of its own. OBS has no request
to duplicate a profile, so OBS makes an empty one and the tool then copies the files of your profile into its folder with the operating system's `cp`; the tool never reads
the stream key file. Service and encoder settings carry over. OBS re-saves the profile and collection it leaves when the tool switches, but no setting of yours is changed.

**Recovery.** To start over: quit OBS, delete the folder `basic/profiles/Factorio_Swarm` and the file `basic/scenes/Factorio_Swarm.json` under
`~/Library/Application Support/obs-studio`, start OBS and run `./swarm stream setup` again. `./swarm stream check` says when the profile is incomplete.

## Start a streamed session

```sh
./swarm play start --owner YOUR_NAME --stream        # agents in the watch profile, control server on 127.0.0.1:4470
```

Open OBS (it may already be open) and start streaming with your Elgato keys. The layout follows the session: an agent that joins or leaves
appears or goes without a command. `./swarm stream serve` runs only the control server (OBS must be running; it reconnects by itself).

## Scenes (all in the collection Factorio Swarm)

| Scene | Shows |
| --- | --- |
| Overview | Your game large, the agents as a column of tiles beside it. With no owner feed the agents share the canvas evenly |
| Focus | One feed full screen; the others as a small strip along the bottom (`strip off` hides it) |
| Grid | All feeds as equal tiles |
| Board | The Grafana live dashboard full screen with the focused game as an inset |
| Starting soon, Be right back | Plain cards |

Every tile has a name label and one status line (the agent's state and current goal); `labels off` hides them. A feed whose window is gone
(a restarted client, a game not running) shows a card with its name, and rebinds by itself when the window returns. All sizes are computed
from the canvas of the OBS profile, so they follow the resolution. A browser **page** (for example the narrow stream dashboard) can be a tile
in Overview and Grid: see `pages` below. Labels and cards are one local browser source (the control server's `/overlay`), not OBS text sources:
one page draws every tile's label from the live state, so a label change or a new goal costs no OBS request and cannot flicker.

## Commands

All return in well under a second (3 to 70 ms measured) and are safe while live. They talk to the control server.

| Command | Does |
| --- | --- |
| `swarm stream status` | OBS, canvas, scene on air, each feed's state (live, down, black) and its line |
| `swarm stream check` | The same, plus which agent clients are in a capturable profile, the profile (and whether it is incomplete) and the microphone: present, muted or not, level seen within 2 s. No level: check the macOS microphone permission for OBS and the device's own mute |
| `swarm stream overview \| grid \| board \| starting \| brb` | Put that scene on air |
| `swarm stream focus NAME\|owner\|next\|prev` | Focus scene with that game full screen |
| `swarm stream add NAME \| remove NAME` | Show or hide an agent (at most four) |
| `swarm stream strip on\|off`, `labels on\|off` | The Focus strip, the name labels |
| `swarm stream apply` | Make OBS match the layout now (also switches to the collection when nothing is live) |
| `swarm stream audio` / `audio check` | Copy the microphone and desktop audio again / read their level for 2.5 s (records nothing) |
| `swarm stream resolution 1080p\|1440p` | Canvas and output size of the Factorio Swarm profile; refuses while any output is live; then re-applies the layout |
| `swarm stream plugin` | Build the Stream Deck plugin and profile |

Changes to a scene that is on air go out as one batch; new sources are made hidden first. Nothing that did not change is recreated.

## The layout file

`runtime/stream/layout.json` (the committed default is `stream/layout.default.json`). Edit it while streaming: the server follows the file within a second.
A mistake is reported in `status` and the last good layout stays. The commands above edit the same file.

| Key | Meaning |
| --- | --- |
| `owner` | `enabled`, `label`: your own game feed and the name on its tile |
| `agents` | `follow`: the play session to follow (`null`: none); `names`: always shown; `hidden`: never shown |
| `pages` | Up to two browser tiles: `name`, `label`, `url` (this machine only), `w`, `h` (page size; smaller than the tile makes text larger) |
| `board.url` | The Board scene's page |
| `focus`, `strip`, `labels` | Focus feed, strip on or off, labels on or off |
| `scenes` | Which of the six scenes exist |

The live dashboard in a tile: `"pages":[{"name":"dash","label":"Live","url":"http://127.0.0.1:3030/d/swarm-stream-team/x?orgId=1&kiosk&_dash.hideTimePicker=true&_dash.hideVariables=true&_dash.hideLinks=true","w":640,"h":360}]`
(readable at 640 x 360 in a Grid tile: checked on a screenshot of the scene). The existing wide pages are made for 1920 x 300 and 640 x 1080 ([observability.md](observability.md#stream)).

## Stream Deck keys (Stream Deck XL, 8 x 4)

| Row | Keys left to right |
| --- | --- |
| 1 | Overview, Grid, Board, Starting soon, Be right back, (empty), Strip, Labels |
| 2 | Focus owner, Focus slot 1, 2, 3, 4, (empty), Previous, Next |
| 3 and 4 | Free: put your Elgato OBS start and stop keys here |

A key shows its state, pushed from the control server: green when its scene is on air or its game is focused, the agent's name on a slot key, a dimmed key for
an empty slot, a red mark when that feed is black, "OBS off" when OBS is not connected. A key press that cannot run shows the alert icon.

## Audio

Your microphone (`swarm-mic`) and desktop audio (`swarm-desktop`) are copied from your usual collection with the same device, volume, balance, monitoring,
sync offset and every filter with its settings, and are part of every scene. The tool never starts recording. Agent game clients start with `--disable-audio`:
they are silent. Your own game's sound goes where it does today (the Loopback desktop device). Making only the focused agent audible would need audio
in that client and a restart or a bridge switch: not built.

## Capture, and what a feed costs

Window capture (OBS macOS Screen Capture, type Window, by window id from the bridge) of a parked window, measured with OBS 32.1.2: a window below other
windows and never active delivered a new frame at every OBS frame (4 different screenshots in 4 a second apart), whether in the watch or the stream profile,
**on or off the active Space**. The setting that makes it work is **Show hidden windows** (`show_hidden_windows`): a window that is not on the active Space
is not an on-screen window, and without the setting OBS does not list it, so the capture stays black (measured off the active Space: black without, moving
with; the older Window Capture source is black too). The tool sets it on every feed. The background profile has no window (ordered out): nothing to capture.

Your own game: the tool finds your Steam Factorio window (a Factorio window OBS lists that is none of ours, while a Factorio process outside `runtime/` runs).
Measured on a Retina display, windowed, in the main menu: window 3024 x 1898 px (1512 x 949 points) against a 1920 x 1080 canvas, so the picture is scaled
down (to 0.63 in a full-screen Focus) and letterboxed, as its shape is 1.59 : 1 against 1.78 : 1. Overview and Focus owner both showed the animated menu.

| Client profile | Memory | CPU | Game fps | Capture | Picture |
| --- | --- | --- | --- | --- | --- |
| `watch` (what `--stream` uses) | 1.85 GB | 21 % of a core | 60 | canvas rate | Half-resolution sprites: fine at tile size, soft at full screen |
| `stream` (`--stream-profile stream`) | 4.78 GB | 20 % of a core | 60 | canvas rate | Full quality |
| OBS itself with one feed | 0.44 GB | 1 to 2 % | | | |

Two agents in the stream profile cost about 10 GB: use `watch` and look at the picture. Switching a client to or from the stream profile restarts it (it leaves
the game for about 5 s), so a feed cannot be promoted while on air.

**1440p.** `swarm stream resolution 1440p` gives 2560 x 1440. The video encoder needs about 1.8 times the pixels of 1080p (raise the bitrate to about 1.8 times, for
example 9 to 16 Mbps, and check that the hardware encoder takes 1440p); your service's limits decide. Agent windows are 1280 x 720 points, which is 2560 x 1440 pixels
on a Retina display, so a full-screen Focus at 1440p is 1:1 and sharp; at 1080p it is scaled down. The window size is left at the default.

## Known limits

- **Your own game, off the active Space.** Steam's Factorio stops drawing when its window is not on screen, so its tile freezes on the last frame
  while you work in another Space or full-screen app (measured: 45 s, identical screenshots, while the agent tiles kept moving). It moves again when you
  return. The picture does not go black. Nothing is done to your window: no input, no focus change, no tool bound to it.
- **A restarted agent client** is captured again only once its window has existed for 5 s: a capture bound to a window that was just made stays black.
  The tile shows the placeholder card for those seconds.
- OBS Studio Mode is not handled: scene switches go to the program output directly.
- The Stream Deck profile import and the plugin install are by double-click and were not run here (the Stream Deck app is yours). The plugin runs in the
  Node 20 that the app installs and was run there for its keys module; its socket protocol is tested against a fake Stream Deck.
- The title bar of a window capture is cropped by its share of the height (28 of 748 points).
