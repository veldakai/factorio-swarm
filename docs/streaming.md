# Streaming a play session with OBS and a Stream Deck

You, plus up to four AI agents, each in its own game window, shown by OBS. You switch scenes and focus a game from Stream Deck keys
or the `swarm stream` commands, while the stream runs. Nothing here starts or stops a stream, a recording, the virtual camera or the
replay buffer: those stay yours (the Elgato OBS plugin keys). The tool has no code that calls them.

Status: layout, scenes (Code and Grafana included), commands, labels, placeholders, mic copy, profile copy, resolution switch and Stream Deck plugin are built and
tested (unit tests with a fake OBS; live against OBS 32.1.2). Agent windows are captured live on and off the active macOS Space, and
your own Steam game is captured (see Capture). Nothing captures the whole desktop, picture or sound (see Audio). Not verified: importing the Stream
Deck profile, a full session with a live stream, and that your game's sound reaches the meter (your game was muted when tried).

## One-time setup

| Step | Do |
| --- | --- |
| 1. OBS | The websocket server must be on (it is: port 4455, password set). The tool reads the password from `OBS_WEBSOCKET_PASSWORD`, else from OBS's own config file, at run time; it never prints or stores it. Quit OBS or leave it: you do not need to select anything first |
| 2. Profile, collection, audio | `./swarm stream setup [--from PROFILE_FOLDER] [--audio-from COLLECTION]`. With OBS not running it makes the profile **Factorio Swarm** (a `cp` copy of the profile OBS used last, or `--from`) and the collection **Factorio Swarm** (one scene, Starting soon, nothing in it) on disk, starts OBS in the background straight into them, turns the global Desktop Audio off in that profile, and copies your microphone from the collection you used last (`--audio-from NAME`). With OBS running in your own profile it makes one switch, straight to ours, and stays there. It never switches to, loads or restores your profiles and collections, and refuses while anything is live |
| 2b. Start OBS | `./swarm stream obs` starts OBS the same way when it is not running (`open -g -a OBS --args --profile ... --collection ... --scene "Starting soon" --disable-updater --disable-missing-files-check`), waits up to 45 s for the websocket, and says where OBS is. `swarm play start --stream` does it too. You see the Starting soon card: no capture, no camera, no device of yours is loaded. After an OBS crash OBS may ask about Safe Mode: that dialog blocks the websocket (OBS 32.1.2 has no flag to suppress it) |
| 3. Stream Deck | `./swarm stream plugin`, then double-click `runtime/stream/com.factorio-swarm.stream.streamDeckPlugin` (installs the plugin) and `runtime/stream/Factorio-Swarm.streamDeckProfile` (imports a profile for the Stream Deck XL with the keys laid out). Or drag the keys into your own profile: the action is called *Stream key*, its setting chooses the role |
| 4. Screen recording | OBS needs macOS Screen Recording permission (System Settings, Privacy and Security). It has it if OBS ever captured a window |

Why a profile: video size and output encoder live in the OBS profile and cannot change while live, so the resolution switch below needs one of its own. OBS has no request
to duplicate a profile, so the tool copies the files of your profile into the new folder with the operating system's `cp` while OBS is not running; the tool never reads
the stream key file. Service and encoder settings carry over. Every command that changes OBS refuses unless our profile and collection are current, and says to run `stream obs` or `stream setup`.

**Recovery.** To start over: quit OBS, delete the folder `basic/profiles/Factorio_Swarm` and the file `basic/scenes/Factorio_Swarm.json` under
`~/Library/Application Support/obs-studio`, and run `./swarm stream setup` again. `./swarm stream check` says when the profile is incomplete.

## Start a streamed session

```sh
./swarm play start --owner YOUR_NAME --stream        # agents in the watch profile, control server on 127.0.0.1:4470
```

Open OBS (it may already be open) and start streaming with your Elgato keys. The layout follows the session: an agent that joins or leaves
appears or goes without a command. A session that runs already becomes a streamed one with
`./swarm play reload --stream` ([All day, with nobody at the machine](#all-day-with-nobody-at-the-machine)). `./swarm stream serve` runs only the control server (OBS must be running; it reconnects by itself).

## All day, with nobody at the machine

```sh
./swarm play reload --stream       # the running session is a streamed one from now on; --no-stream takes it back
```

| What | A session with the stream option |
| --- | --- |
| Control server | One that runs already (also started by hand) is reused and never stopped by the session; its layout follows the session. Otherwise the session starts one. Looked at every half minute, started again when it is gone |
| Tile server | The same look every half minute |
| Agent clients | Those in the background profile change to watch, without a restart. A lost client comes back in the watch profile |
| OBS closed or not answering | A note in `play status`. The control server connects by itself when OBS is back |
| A failure of any of these | A note. The agents and the reload go on |
| Never | Starts or stops a stream, starts OBS on a reload, switches a scene |

The option stays over later reloads; `play status` ends its `mode` line with `stream on`. `--no-stream` stops the control
server only when the session itself runs it, and leaves the clients in the watch profile.

Restart only the tile server (for new tile code): `kill $(cat runtime/obs/tile.pid)` in the main checkout. A session with the
stream option starts it again within about 35 s, from the code the session runs on.

Status: unit tests with fakes (`stream-play.test.ts`). Not verified: `--stream` and `--no-stream` on a live session.

## Scenes (all in the collection Factorio Swarm)

| Scene | Shows |
| --- | --- |
| Overview | Your game large, the agents as a column of tiles beside it, a page (see `pages`) in the strip below your game. With no owner feed it is the Grid |
| Focus | One game full screen, an agent's with a card (who, where, what, why); the other games as a small strip along the bottom (`strip off` hides it) |
| Grid | The agents as equal tiles, without your game (its sound stays on) and without pages |
| Board | [The team board](#the-team-board) full screen with the focused game as an inset |
| Code | The VS Code window that has this repository open, full screen (bars at the sides when its shape differs), the agents as a small strip along the bottom (`strip off` hides it). See [VS Code on stream](#vs-code-on-stream-what-is-shown-and-what-is-not) |
| Grafana | Our own Grafana window, full screen, to click through live; the agents as the same strip. See [Grafana on stream](#grafana-on-stream) |
| Starting soon, Be right back | Plain cards |

Layer order in every scene, bottom to top: the board page (Code and Grafana: the card, then the window), feeds from the largest rectangle to the smallest (so the full-canvas focused feed is under the strip tiles), the overlay, audio. The plan sets the order in the same batch as the transforms, only when it differs.

In Grid every agent has a card at the bottom left of its picture: name, place and role, and what it is doing (the first rows of the strip in Overview).
In Focus the agent that fills the canvas has the same card with a smaller line for why, at the top left: the bottom edge belongs to the strip, the
game's quick bar, weapons and crafting queue, the top right to its map. Only what is known is shown. The strip is bare, and so is your own game there.
The other scenes show the agents' games bare; without the owner's game or the strip, Overview then has no names. In Overview and Board the owner's tile has a name label (`human-OWNER` from the play session's owner, `computer-NAME` for an agent; the words are `labelPrefix.human` and `labelPrefix.computer` in the layout file, empty for none, followed live) and one status line (the agent's state and current goal); `labels off` hides them. A feed whose window is gone
(a restarted client, a game not running) shows a card with its name; a client that comes back is captured again by itself (your own game: see [When OBS is asked](#when-obs-is-asked)). All sizes are computed
from the canvas of the OBS profile, so they follow the resolution. A browser **page** (for example the narrow stream dashboard) can be a tile
in Overview: see `pages` below. Labels and cards are browser sources, not OBS text sources, so a label change or a new goal costs no OBS request.

**One overlay page per scene.** Each scene that shows games has its own input, `swarm-overlay-SCENE` (address `/overlay?scene=SCENE`), which always draws that
scene, whatever is on air. A scene switch is one OBS request, and picture and labels change in the same cut.

| Part | How |
| --- | --- |
| What a scene's overlay draws | The table `SCENE_OVERLAYS` in `rig/src/stream/layout.ts`: agents with a card, only the large one, or bare, and whether the page guards a desktop window |
| Current in the first frame | OBS stops painting a page that is in no scene on air and then shows its last painting first ([obs-browser](https://github.com/obsproject/obs-browser/blob/ea04212e4bbadd077f9e6038758c4e4779c24fa3/obs-browser-source.cpp), `SetShowing`). So every page is an item in all our scenes, the cards too: full size on top in its own, parked just outside the canvas in the others. After a scene of your own was on air, the first frames can still show the last painting |
| Focus moves to another game | The page of Focus is five canvases high and holds one frame per game, each with its own card. OBS shows one frame (a crop), and moves it in the batch that moves the pictures. The page draws nothing then. Seen with a fake OBS and in headless Chrome only |
| State | Pushed (`/events?scene=SCENE`): a page hears only changes of its own scene. While the stream is broken it asks `/state?scene=SCENE` every 0.7 s |
| Coming from the one shared overlay | The old input `swarm-overlay` stays under the new pages until each of them has run for a second, then it is removed |
| Limit | A browser opens at most six connections to one address, and the five pages hold five. So Grafana has no page of its own: the page of Code is two canvases high and holds a frame for each, covered one by one (`page` in the table `SCENE_OVERLAYS`) |

## When OBS is asked

The control server sends OBS nothing on a timer. Nothing is checked, repaired or restarted by itself: a wrong picture stays until you use a command.

| When | What is sent |
| --- | --- |
| It connects to OBS, or OBS changes profile or collection | One read of canvas, profile, collection, outputs and scene; the window list; the layout is applied |
| The layout file is edited, an agent joins or leaves, a client ends, says that its window is gone or has a new one for 3 s, your game starts (3 s later) or ends | The window list once, the layout once |
| `status`, `check`, `apply` | All of the first row, once |
| `add`, `remove`, `rebind` | The window list and the layout, once. `focus` and `strip`: the layout only. `labels`: nothing |
| Code or Grafana goes on air, by key, command or by hand in OBS | The window list twice (three times if only the second title was fine), the layout |
| Any other scene switch | The switch alone |
| A new capture has no picture size yet | The layout again, once a second, at most five times (the title bar crop needs the size) |
| OBS refuses or does not answer | Two more tries, then nothing until the next command, change or event. `status` says what went wrong |

A game client that is slow or does not answer, and a `ps` that fails, change nothing: while the client's process runs, its last known window stays.
After a restart of the control server that is the window OBS already captures.

OBS itself tells the server the scene on air, stream, recording, replay buffer and virtual camera going on or off, a change of profile or collection, and an
input of ours that was removed or renamed (it is made again).

| Not noticed until a command | Do |
| --- | --- |
| The title of the VS Code or Grafana window changes on air, **also to a secret file** | Switch to another scene, or press the key again |
| Your game's window appears later than 3 s after its start, or is replaced (it was made full screen, for example) | `swarm stream apply` |
| A capture stays black or frozen | `swarm stream rebind NAME` |
| Something of ours is moved or hidden by hand in OBS, or the canvas is changed there | `swarm stream apply` |

Proven against a fake OBS (no request in 100 idle turns), not yet watched on a live one.

## Commands

All are safe while live and talk to the control server. A scene switch takes 3 to 70 ms (measured); those that read the window list wait for OBS to make it.

| Command | Does |
| --- | --- |
| `swarm stream status` | OBS, canvas, scene on air, each feed's state (live: its window is captured; down: it has none) and its line. Reads OBS again and applies the layout first |
| `swarm stream check` | The same, plus which agent clients are in a capturable profile, the profile (and whether it is incomplete), the page of the Board scene (`drawn`; `NO NEWS`: drawn, but the tile server does not give our page its content; `BLANK`; or `not known` while a scene of your own is on air) and the microphone: present, muted or not, level seen within 2 s. No level: check the macOS microphone permission for OBS and the device's own mute |
| `swarm stream overview \| grid \| board \| starting \| brb` | Put that scene on air |
| `swarm stream code` | Put the Code scene on air (about 0.5 s: the window's title is read twice first) and say whether the window or its card is shown. `status` and `check` have a `code` line: `ready`, `live`, `missing` or `HIDDEN`, why, and whether several windows match |
| `swarm stream grafana` | The same as the Grafana key: put the Grafana scene on air and bring its window to the front, or open the window when there is none. `status` and `check` have a `grafana` line: `ready`, `live`, `missing`, `opening`, `HIDDEN` or `DOWN`, and why |
| `swarm stream focus NAME\|owner\|next\|prev` | Focus scene with that game full screen |
| `swarm stream add NAME \| remove NAME` | Show or hide an agent (at most four) |
| `swarm stream rebind NAME` | Replace one game feed's capture with a fresh input (when its picture stays black); `rebind code` and `rebind grafana` for those windows |
| `swarm stream strip on\|off`, `labels on\|off` | The Focus strip, the name labels |
| `swarm stream apply` | Make OBS match the layout now (also switches to the collection when nothing is live) |
| `swarm stream obs` | Start OBS in the background in our profile and collection (see setup) |
| `swarm stream audio` / `audio check` | Copy the microphone again / read its level for 2.5 s (records nothing) |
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
| `board.url` | The Board scene's page; `""` (the default) is [our own](#the-team-board). A file made before 25 December 2026 names the Grafana dashboard: set it to `""` |
| `focus`, `strip`, `labels` | Focus feed, strip on or off, labels on or off |
| `labelScale`, `labelOpacity` | Label size (default 0.75, 0.4 to 1.5) and opacity of the whole label (default 0.8, 0.3 to 1); followed live within seconds; a bad value is clamped or replaced by the default and `check` says so |
| `code.folder` | The folder name the VS Code title must show (default `factorio-swarm`) |
| `code.hide` | Words that hide the VS Code window while its title contains one (any case), added to the built-in list, for example `["diary", "invoice"]` |
| `grafana.url` | The page the Grafana window opens with (default `http://127.0.0.1:3030/`, the Home dashboard); only this Grafana is accepted |
| `scenes` | Which of the eight scenes exist. A file from before the Code or the Grafana scene (no `code` or `grafana` key) gets it without a change |

The live dashboard in a tile: `"pages":[{"name":"dash","label":"Live","url":"http://127.0.0.1:3030/d/swarm-stream-team/x?orgId=1&kiosk&_dash.hideTimePicker=true&_dash.hideVariables=true&_dash.hideLinks=true","w":640,"h":360}]`
(readable at 640 x 360 in a Grid tile: checked on a screenshot of the scene). The existing wide pages are made for 1920 x 300 and 640 x 1080 ([observability.md](observability.md#stream)).

### The why strip

A page of our own, 1430 x 237, for the strip below your game in Overview: the agents side by side, each with its place and role, **what
it is doing**, **why**, and for 5 minutes **what changed** and its cause. Working on a live session (headless Chrome shot); not verified:
the OBS browser source itself.

```sh
node obs/tile-server.ts --port 3031     # the page is /why
```

`"pages":[{"name":"why","label":"Agents","url":"http://127.0.0.1:3031/why","w":1430,"h":237}]`

| Part | How |
| --- | --- |
| Facts | per agent: its open `NOW name:` order, last 12 meaningful actions with reason and failure, chat, reports, attacks, deaths, from the trace tail and the team board (read only) |
| Words | `claude-haiku-5-5` through the installed `claude` program on your subscription, no tools. Asked when the facts changed, at most once a minute per agent, one call at a time, 25 s timeout. Stops at the share of the plan the running session may use (`--max-share`), read from `claude-plan.json` (read only) |
| No answer | a line made by code from the order and the last reason. A model line is dropped after 4 minutes unless still true; a silent agent shows *No news for a while* |
| Privacy | email addresses, paths, your login name, ship and person names, places in numbers and order ids are removed from what is sent and from what is shown |
| Name labels | the lines are written to `runtime/stream/now.json`; the agent cards in Grid and Focus use them (place, role, job; in Focus why as well) while younger than 4 minutes, else the job is the goal as before and the rest is left out |

The calls start with the first request for `/why` or `/why.json` and go on while the server runs (about 2000 input and 450 output
tokens each; about 200 calls an hour for four busy agents, 240 at most). `/why.json` also counts calls and tokens.

### The team board

The page of the Board scene, 1920 x 1080 (scaled to other canvases); the corner of the inset stays free. Per agent: name, place,
role, **what it does**, why, and its open order. Beside them the research with the packs the labs lack, the last word on the
ship, and the last five events of the hour.

| Part | How |
| --- | --- |
| Page | `/board` of the control server. Its address changes with every start of that server, so OBS loads it again by itself, also when it was opened before the server was up |
| Content | `/board.json` of the tile server (port 3031), asked every 3 s. It reads the files of the running session and asks no model; what an agent does is the line of the why strip while younger than 4 minutes, else one made by code |
| Privacy | The filter of the why strip, the owners' names and the ships' names. A ship's name is known once an agent used the ship, until the tile server restarts. A line that does not pass is left out; so are an order's sentences with a place in numbers |
| Tile server silent | The board stays and says *no news since 17:05* after 20 s. Never an answer: *The board is on its way*. No session: *The team is not playing now* |
| Painted before the cut | OBS paints a page only while an item of it is in the scene on air. So the page is an item in all our scenes, just outside the canvas in the others, as the overlay pages are |

To put new board code on a running streamed session, in this order:

| Step | Do | Why |
| --- | --- | --- |
| 1 | Land the change, then `./swarm play candidate --name S` ([play.md](play.md#orders-and-loading-into-a-running-session-lead-engineer)) | The session runs its own checkout, not `main` |
| 2 | `./swarm play reload --name S --to HASH` | Moves that checkout and restarts the control server (`/board`) if the session runs it; one started by hand you restart yourself. Not the tile server |
| 3 | [Restart the tile server](#all-day-with-nobody-at-the-machine) | It serves `/board.json` from the session's checkout: before the reload it would start with the old code again |
| 4 | Set `board.url` to `""` in `runtime/stream/layout.json` while Board is off air | OBS loads our page instead of the old one |
| 5 | `./swarm stream check` | The `board` line says `drawn` |

Measured on OBS 32.1.2: a page that is an item of the Board scene only is loaded at once, but off air it is `hidden`, gets no
animation frame and its picture is transparent (a viewer of images may show that as white). A picture of it taken off air says
nothing then. Grafana 13.4 draws in Chrome 127, the version inside OBS; whether it draws in OBS in time after a cut is not known.
`node obs/tile-server.ts --port 3041` serves the same board on `/board` for a look in a browser. Not verified: the board in the
Board scene of the live OBS (seen in headless Chrome 127 at 1080p and 1440p; the OBS browser loads it and asks for its content).

The older **team tile** (`/`, `/state.json`) is still served. It is not reliable: it shows the kind of the last task or the oldest
open order in place of what the agent does.

## VS Code on stream: what is shown and what is not

The Code scene shows one real desktop window, so the tool decides by the window's **title** whether viewers may see it. Anything it does not recognise is hidden.

| Rule | Detail |
| --- | --- |
| Which window | A window of the application Code whose title has `code.folder` as its folder: `factorio-swarm`, or `FILE — factorio-swarm`. A file of that name in another folder, `factorio-swarm-old` and `factorio-swarm (Workspace)` do not count. Other VS Code windows are never captured. Several match: the first is used and kept, and `status` says so |
| Hidden by file name | While the title contains `.env`, `credential`, `.pem`, `.key`, `.p12`, `id_rsa`, `id_ed25519`, `secret`, `token` (any case) or a word from `code.hide`. It hides too much rather than too little: `tokenizer.ts` is hidden as well |
| When the title is read | When Code goes on air, at a press of its key while it is on air, and at `status`, `check`, `apply` or a change of the play session. **Not in between: see below** |
| Hidden when unknown | An empty title, another folder in the same window, a changed VS Code title format (`window.title`), or OBS not answering the window list within 1 s |
| What viewers see then | A card, *Code, back in a moment*. The scene stays on air. The window returns when the title is read again and is fine: at a press of the key, or by itself at anything else that makes the server read the window list ([When OBS is asked](#when-obs-is-asked)), for example a client that restarts |
| Off air | VS Code is captured only while Code is on air and its title is fine; each time a new capture is made (an old one would show its last picture for one frame). A scene chosen by hand in OBS shows the card first |
| The control server stops | It hides the window before it leaves. If it is killed, the overlay page of the scene covers everything after two failed requests (1 to 2 s); if it hangs, after 2 to 3 s of silence (the server repeats its state to this page every 0.7 s). All this is decided off air as well |
| The server starts, or connects to OBS again | The page covers everything until the server has brought OBS to the layout once on this connection: a killed server can have left the window up. While OBS refuses, it stays covered |
| The scene collection is changed | The page covers everything at once, until the server has brought OBS to the layout again on our collection and read the title anew. On another collection the server changes nothing, and commands say so |
| The server loses OBS | OBS closes the connection: the server tells the page to cover right away. OBS that hangs with the connection open is noticed at the next command only |
| Sound | The capture is muted at creation and again at every showing: nothing from VS Code is heard |

**A title that changes on air is not noticed.** Open `.env` or another folder while Code is on air and viewers see it until the next command. Switch to another scene
first. After a mistake any other scene hides it at once; so does the Code key, which reads the title again.

**What this cannot catch.** Look at your editor before you press the key.

- A secret printed in the VS Code terminal, a notification, a search result, a hover, a chat panel, or text inside a file with a harmless name.
- A file in the other half of a split editor: the title names only the active one. The same for the preview of a diff or a peek window.
- Files of another folder in a multi-root workspace. Such a window is hidden by default, since its title ends in `(Workspace)`; if you put that name into `code.folder`, all its folders can be seen.
- File names in the explorer and the open tabs.

**A covered window or another Space.** VS Code draws with Electron, which may stop drawing a window nobody can see.

| VS Code window | What the capture shows |
| --- | --- |
| Partly covered | The real window, sharp (checked with 80 to 90 % of it covered) |
| Fully covered by other windows, same Space | Live. Measured with a small test window of the Electron version VS Code 1.151 uses (43.8.13), fully covered: 15 different pictures in 15 shots |
| On another Space, or behind a full-screen app | Not tested. Expect the picture to freeze: keep VS Code on the Space you work in |
| Minimised | Not tested |

## Grafana on stream

The Grafana key (or `swarm stream grafana`) shows a real Grafana window in which you click with the mouse. Status: unit tests with a fake OBS; titles
and the block on other addresses tried in headless Chrome 159 with Grafana 13.4. Not verified: the window itself, its capture in OBS, and coming to the front.

| At a press | What happens |
| --- | --- |
| No window yet | The scene goes on air with a card, *Grafana is starting*, and the window opens in front of you. OBS is asked for it once, 5 s after the press, and the picture takes the place of the card. Not there or still loading by then: the card says *back in a moment*, press the key again |
| The window is there | The scene goes on air with it (about half a second), and the window comes to the front. If macOS refuses that, the command says so: click the second Chrome icon in the Dock |
| Grafana does not run | The card says *Grafana is not running* and the key has a red mark. Nothing is started: `swarm obs up` does it |

The window is opened or raised by a press only, never by the server on its own or by a scene chosen in OBS.

| Part | How |
| --- | --- |
| The window | Google Chrome as an application window: no tabs, no address bar, no bookmarks. It has its own data folder, `runtime/stream/grafana-browser`, so nothing of your everyday Chrome is in it. 1440 x 810 points with its title bar (16:9, no bars); another size gets bars at the sides |
| Signed in | No: an anonymous viewer. Do not sign in there: it is on stream. The login page itself is hidden |
| Other sites | Cannot be opened: the window reaches `127.0.0.1:3030` only (every other address goes to a proxy that does not exist). A link elsewhere shows an error page, which stays on air until the next command |
| Which window may be shown | One of the application Google Chrome, of the process with our data folder, with a title that ends in ` - Grafana`, while Grafana answers. Your own Chrome is never captured, not even with Grafana open |
| Anything else or unknown | The card, *Grafana, back in a moment*. The rules and times are those of [Code](#vs-code-on-stream-what-is-shown-and-what-is-not): the title is read when the scene goes on air and at commands, not in between; a new capture at each showing, hidden when the server stops, covered when it is silent |
| A click to another dashboard | Stays on air: the title ends in ` - Grafana` all the time. So does a reload of the page (cmd-R) |
| Grafana stops or starts | Noticed at a press of the key and at `status`, `check`, `apply`; until then the window stays on air with what it shows, and the key keeps its mark |
| Mouse and sound | The pointer is in the picture; the sound is muted |
| Close it | Close the window as any other. The control server leaves it open when it stops |
| After closing | Our second Chrome goes on running without a window; Cmd-Q in it ends it |
| Back to an older version | Take `Grafana` out of `scenes` in `runtime/stream/layout.json` first: an older version refuses the file with it |

**Full screen and Spaces** (what macOS does by its own rules, not tested here). A new window opens on the Space you are on. From a full-screen game macOS takes you to a
desktop Space, and to the Space of the window when it exists already; your own game's tile stands still until you go back ([Known limits](#known-limits)).
The Grafana window made full screen has the shape of your display, so it gets bars.

## Stream Deck keys (Stream Deck XL, 8 x 4)

| Row | Keys left to right |
| --- | --- |
| 1 | Overview, Grid, Board, Starting soon, Be right back, Code, Strip, Labels |
| 2 | Focus owner, Focus slot 1, 2, 3, 4, Grafana (below Code), Previous, Next |
| 3 and 4 | Free: put your Elgato OBS start and stop keys here |

A key shows its state, pushed from the control server: green when its scene is on air or its game is focused, the agent's name on a slot key, a dimmed key for
an empty slot, "OBS off" when OBS is not connected. Code has a red mark and the words
"no window" or "hidden" when a press would show the card instead of VS Code. Grafana has the red mark with "not running" or "hidden", and says "starting" while its window opens;
without a window it has no mark, since the press opens one.

To add a key to a profile you already use: drag *Stream key* onto a free slot and choose its role. Importing the profile file again makes a second profile, it does not change
the first. A new plugin version is picked up when you double-click the plugin file again, or when the Stream Deck app starts. A key press that cannot run shows the alert icon.

## Audio

Nothing captures the whole desktop: no display capture, no desktop or output audio device, no camera. The Factorio Swarm profile has Desktop Audio and Desktop Audio 2
disabled (its own setting, yours untouched), and a guard stops the tool from ever sending such a source (the allowed kinds are browser page, window capture and microphone).
Agent game clients start with `--disable-audio` and are silent.

| Source | Carries | Heard in |
| --- | --- | --- |
| `swarm-mic` (microphone, copied from your collection with device, volume, balance, monitoring, sync and filters) | Your voice | Every scene |
| `feed:Code@WINDOW` (VS Code), `feed:Grafana@WINDOW` | Muted | Never |
| `feed:owner@WINDOW` (window capture of your Steam game) | The sound of that window's application only, from the same capture that gives the picture | Overview, Focus, Grid, Board, Code, Grafana, also where your tile is hidden (kept enabled just outside the canvas, because a source is heard only while enabled in the scene on air). Not in Starting soon and Be right back |
| `feed:NAME@WINDOW` (agent windows) | Nothing (clients have no audio) | Where the agent is shown |
| Page sources (labels, board, dashboard, cards) | Nothing | |

The window capture is bound by window number, which belongs to one process: an agent client cannot leak in, although it shares the bundle id `com.factorio`. There is no
separate audio source (a second one would double the sound), and monitoring is off for it, so you do not hear your game twice. The macOS Audio Capture source (`sck_audio_capture`)
is not used: its type 0 is the whole desktop and listing its applications crashes OBS 32.1.2. `swarm stream check` lists every audio source with its kind and marks anything global.
Status: the source and its meter exist and the picture is live; the meter showed no level because the game was muted (`master-muted`), so it is not verified that the sound arrives.

## Capture, and what a feed costs

Window capture (OBS macOS Screen Capture, type Window, by window id from the bridge, which also carries that application's sound on macOS 13 and later) of a parked window, measured with OBS 32.1.2: a window below other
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
- **Capture binding.** A game capture input is bound to one window for life and is named `feed:NAME@WINDOW` (browser feeds keep `feed:NAME`). A feed without a
  window has no input and no scene item: its tile shows the placeholder card. A restarted client has a new window, so it gets a new input and the old one is removed;
  an input is never pointed at another window, because measured on OBS 32.1.2 that left it black or frozen, while a fresh input shows moving frames within a second.
  The first bind of a window waits 3 s. A restarted control server keeps the captures OBS already holds, without that wait, as long as their windows exist. The helper input `swarm-windows` (a window capture of nothing, a disabled item in each game scene) is what the engine asks for the window list.
- **A capture that stays black** is not looked for. `swarm stream rebind NAME` makes a fresh input with the next generation in its name (`feed:NAME@WINDOW.1`, `.2`, ...)
  and removes the old one. `remove` of a feed OBS no longer has is done, not an error.
- The addresses of the overlay pages change with every start of the control server, so OBS loads them again after a restart: labels are gone for a moment then.
- OBS Studio Mode is not handled: scene switches go to the program output directly.
- The Stream Deck profile import and the plugin install are by double-click and were not run here (the Stream Deck app is yours). The plugin runs in the
  Node 20 that the app installs and was run there for its keys module; its socket protocol is tested against a fake Stream Deck.
- The title bar of a window capture is cropped by its share of the height (28 of 748 points).

## What keeps OBS stable

- Every request passes a validator before it is sent (`rig/src/stream/guard.ts`): only requests the tests cover, no null or empty values, capture type 1 only, and only the window list is ever asked of a source; a refused request is reported, not sent. Experiments need an explicit developer flag that the control server never sets.
- Nothing is requested on a timer ([When OBS is asked](#when-obs-is-asked)). Measured on OBS 32.1.2 (heap of the main process): asking for the window list every 1.5 s made it grow 1.2 to 1.3 MB a minute, without it 0.2 MB. For each such request OBS asks macOS for all windows three times (`mac-sck-video-capture.m`, `content_settings_changed`).
- Nothing is requested while OBS changes scene collection (obs-websocket: undefined behaviour); `swarm stream check` reports any OBS crash report newer than the server's start.

Sources: [obs-websocket protocol 5.x](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md), OBS 32.1.2 [mac-capture](https://github.com/obsproject/obs-studio/tree/32.1.2/plugins/mac-capture) (`mac-sck-video-capture.m`, `mac-sck-audio-capture.m`). Running OBS 32.1.2 with obs-websocket 5.7.3 (RPC 1, 151 requests) is what was tested; where documentation and OBS differed, OBS was followed.
