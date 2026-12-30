# The bridge

The bridge is a small library (`bridge/bridge.m`) loaded into each agent's own Factorio
client. It is the only way an agent touches the game. It does three things, all inside
that one game process:

| Capability | How | Why it is fair |
| --- | --- | --- |
| **Hands** | Feeds key, text and mouse events into the game's own SDL3 input layer | The game cannot tell them from a real keyboard and mouse; every action goes through the normal UI and is sent to the server like any player's |
| **Eyes (pixels)** | Copies the frame the game just rendered | Same picture a player sees |
| **Eyes (state)** | Evaluates read-only Lua in the client's copy of the game | The client already simulates the whole game; nothing is sent to the server |

It also keeps the game window out of the operator's way: the app never activates, the
window never takes keyboard focus, ignores the real mouse, sits one level below every
normal window (so it cannot cover your work, even on a full-screen Space) and keeps
rendering at 60 fps while covered or on another Space.

Nothing here needs access to the server. It works the same on a third-party server.

## Loading

The standalone (factorio.com, non-Steam) macOS build allows library injection out of the
box (entitlements `allow-dyld-environment-variables` and `disable-library-validation`).
No re-signing or patching.

```
DYLD_INSERT_LIBRARIES=runtime/bridge/libfswarm-bridge.dylib \
FSWARM_SOCK=<client dir>/bridge.sock  FSWARM_LOG=<client dir>/bridge.log \
runtime/factorio.app/Contents/MacOS/factorio -c <client dir>/config/config.ini --mp-connect HOST:PORT
```

- Start the binary directly. A launch that passes through a system binary (`/bin/sh`,
  `/usr/bin/env`, `nohup`) loses `DYLD_INSERT_LIBRARIES` (System Integrity Protection).
- `swarm client start` launches through `open -n -g` (LaunchServices, not activated at launch) with
  these variables passed by `--env`; see Focus in docs/environment.md.
- `FSWARM_ATTACHED=1` starts the window as a normal, focusable one (for a human to drive).
- Normally you never type this: `swarm client start` does it.
- `make -C bridge exp` builds the same source to `runtime/bridge-exp/`; `swarm client start NAME
  --bridge exp` loads that build into one client (kept on restarts of that client), so a change is
  tried without touching the others. `make -C bridge` and a restart deploy it to every client.

## Protocol

One JSON object per line over the Unix socket; one reply per request. `id` is echoed.
Every reply has `ok`; failures add `error`. What a late reply or a lost connection means is
under [Slow or lost connections](#slow-or-lost-connections).

| `op` | Fields | Effect |
| --- | --- | --- |
| `ping` | | Process id, SDL version, window size in points and pixels, focus flags, mouse position, frame counter (`frames`: presents since start); `ns_windows` with `level`, `key`, `os_visible` (what macOS says, before the bridge's override) and `on_active_space`; `app_active` |
| `key` | `key` (SDL scancode name: `"W"`, `"Return"`, `"Left Shift"`, `"F1"`) or `scancode`; `down` | Press or release a key |
| `text` | `text` | Type text into the focused text box |
| `mouse_move` | `x`, `y` (window points, origin top-left) | Move the game's cursor |
| `mouse_button` | `button` (1 left, 2 middle, 3 right), `down` | Press or release a mouse button. What the hand holds to throw or fire (grenade, cliff explosives, a targeting remote) is used by the right button, the game's "use item" (`MOUSE.useItem`); the left one does nothing with it (2.1.28, `rig/lab/capsule-click.ts`) |
| `mouse_wheel` | `x`, `y` | Scroll (`y` > 0 is up / zoom in) |
| `seq` | `steps`: list of the ops above plus `{"op":"wait","ms":N}` | Runs the steps back to back inside the game, so gesture timing is exact. A failed step ends it (`failed_step`); of the steps after it only the releases still run, and only for keys and buttons this connection holds |
| `screenshot` | `path` (.png or .jpg), `scale`, `quality` | Writes the last finished frame |
| `lua` | `code` (a chunk that returns a string) | Read-only query of game state; returns `result`. Stopped with `query stopped after 3 s` when it runs longer |
| `console` | `limit` | The player's on-screen console, newest first: chat lines (`from`, `message.s` = `": text"`), map pings as `[gps=x,y]` tags, game notices |
| `gui` | `limit` (default 20000) | What the player sees of the game's own GUI: only visible widgets not wholly cut away by a scrolled or sized parent. `fields` names the columns of each `widgets` row: class (mangled C++ name), x, y, w, h (window pixels), depth, index among the parent's children (private children count down from -1), parent row, toggled (a text button pressed in, such as the selected time frame; null for anything else). Read-only |
| `window` | `detached`, `frame` [x,y,w,h], `order` (`front`, `back`, `out`) | `back` parks the window below all others (default); `front` floats it on top for watching; `detached:false` hands it to a human |

Every field is checked before an op runs. A value of the wrong type is refused with an error that names the
field (`mouse_move: x must be a finite number`), and the game goes on. That includes `null`, which is what
`JSON.stringify` makes of `NaN`. `mouse_move` needs both `x` and `y`. In a `seq` the step fails like any
other. An Objective-C exception inside an op also becomes an error reply. `Player.call` and
`Player.seq` refuse such a mouse position before they send anything.

Window points versus pixels: on a Retina display a 1280x720 window is 2560x1440 pixels.
Mouse coordinates are points; screenshots are pixels (before `scale`).

### Slow or lost connections

Input never happens later than reported, and nothing stays held by an agent that is gone.

| Situation | What happens | What the caller sees |
| --- | --- | --- |
| The game's main thread does not start a request within 5 s | The request is cancelled and never runs | `... it is cancelled and will not run` |
| It started, but did not finish within 5 s | It runs to its end | `... it may have taken effect` |
| A release (`down: false`) does not finish within 5 s | It stays queued and runs: late is better than a key held for good | `... it stays queued and will still run` |
| The connection closes (agent killed, or its side closed) | A running `seq` stops within 20 ms, waiting input is dropped, and its hold on keys and buttons ends: those that no other connection holds are released | |
| The socket is closed on the `rig/src/bridge.ts` side | Waiting and later requests are answered at once, without their timeout | `bridge connection closed`; for a waiting request also that it may have taken effect |

Every connection that pressed a key or button holds it, until it closes or somebody releases it. A
connection that closes, or whose `seq` fails, never releases what another one holds. An explicit
`down: false` releases at once, whoever holds it, and ends every hold. Each `swarm client call` is
its own connection: a key pressed that way is released when the command ends; use `seq` with a
`wait` to hold it.

### The one rule for `lua`

**Queries must not change anything.** A client that alters its own copy of the game
drifts from the server and is dropped ("desync"). Agents never get raw `lua`; they get
the curated queries in `rig/src/senses`, which also limit answers to what the player's
force has actually charted or can see.

In client Lua never call `can_insert` with an item that has durability, ammo or health, or that spoils: it
desyncs the client (measured with `repair-pack`, 2.1.25, `firearm-magazine` on a chest, and `jellynut` and `yumako` in the bag on Gleba,
`jellynut` on Nauvis too, 2.1.28; ore, wood, carbon, plates and circuits do not).
Which items a read meets depends on the base, so do not call it with a list of what lies there. Ask
`count_empty_stacks(false, false)` (without the arguments it counts the slots behind a chest's red bar too), then read the slots.
Never ask Lua for an object the game creates on first use (measured, 2.1.28): `get_item_production_statistics` of a surface
where the force made nothing, `get_pollution` of a chunk that does not exist. First prove it exists (a row in the window, `get_chunks`).
The statistics of fluids are held to be alike, not measured: they are asked for only while an own pumpjack holds what it pumped.
Never call `get_supply_counts` of a logistic network: it changes the network, and the client drops out at the next full checksum
(measured, 2.1.28), which also comes when a player joins. Ask `get_item_count(item)` of the network, with `'storage'` or `'providers'` for
a part of it; `'providers'` has the buffer chests in it, and requester chests are never counted.
`rig/test/unit/lua-writes.test.ts` fails on these calls and on plain writes in the Lua of `rig/src` and `agent/src`;
its short list of safe uses gives a reason for each.

Not every write is noticed at once: statistics created for a second surface passed the running check and
failed only the full one. To test a new read, run it, then `game.force_crc()` over RCON (`rig/test/live/fresh-map.test.ts`,
and `rig/test/live/robot-network.test.ts` for robot networks).

**A new or changed Lua read is proven on a copy of the real save, not only in the empty lab:**

    ./swarm lab real-save --run FILE --only     the reads of FILE (.lua: one query; .ts: default export {name, run(sample)} or a list)
    ./swarm lab real-save                       every read of sense smoke and more, at up to 8 places of the base

It copies the newest save of the server `first` (`--server NAME` or `--save FILE` for another), starts a server and one
client of its own (about 3 GB), asks for a full checksum after each read and removes both at the end. A client that is
thrown out joins again, and the last reads run one by one until the culprit is named. Exit 1 on a desync or a failed read.
The original save is only read. Reads that need an open window see none open here.

## How it works

- **Input.** The game links SDL3 statically and exports its symbols. The bridge calls
  SDL's own internal entry points (`SDL_SendKeyboardKey`, `SDL_SendMouseMotion`, ...),
  the same ones the macOS backend calls for real devices. SDL's keyboard and mouse state
  stay consistent, so held keys, modifiers and drags behave normally.
- **Frames.** `-[CAMetalLayer nextDrawable]` is swizzled. The frame before the current
  one is blitted to a CPU-readable texture on request (drawables are GPU-compressed and
  cannot be read directly).
- **State.** `global` (the game's context object) is an exported symbol. From it:
  `GlobalContext::getGameSafe()` -> `Game` -> `Scenario` -> `LuaContext` ->
  `LuaContext::getDefaultScript()` -> `lua_State`. The query runs on the main thread from
  inside SDL's event pump, a point where the game's update thread is idle between ticks.
  A count hook (`lua_sethook`, exported) looks at the clock every 100 Lua instructions and stops a
  query 3 s after it started, also one that catches errors with `pcall`; the hook the game had is
  put back afterwards. A single C function cannot be interrupted, so the stop comes late by up to a
  dozen or so slow calls: 3.0 s for an empty loop, 3.2 s for a loop that lists all 74,000 entities of
  a surface (2.1.25); one long `string.find` runs to its end. If a hook symbol is missing after a game
  update, `bridge.log` names it in a warning at load and queries run without a limit.
- **Console.** `Game::getLocalPlayer()` and `Player::getOutputConsole()` are exported.
  The console keeps a list of items (tick, sender, message); the bridge walks it with
  fault-safe reads.
- **GUI widgets.** The game draws its windows with its own toolkit, agui. `agui::Gui::instance`
  is an exported variable; from `Gui::getTop()` the bridge walks each widget's private and public
  children with exported const functions (`getPrivateChildCount/At`, `getChildCount/At`,
  `isVisible`, `getAbsolutePosition`, `getSizeRectangle`) on the main thread. The class name is
  read from the C++ type info (vtable[-1], name at +8) with fault-safe reads. For `agui::TextButton`
  (a `Button` at offset 0: its constructor builds `Button` on the same object) the exported
  `agui::Button::isToggled()` says whether it is pressed in. Nothing is written.
  A full walk is about 150 to 350 widgets and takes 2 ms (median, 1476x900).
- **Window.** `NSWindow`/`NSApplication` methods are swizzled: no activation, no key
  window, `ignoresMouseEvents`, window level below normal, the game's own attempts to
  raise the window are ignored, and App Nap is disabled. The window always reports itself
  "visible": Factorio stops rendering when macOS says its window is occluded (covered, or
  on another Space), and this keeps it drawing.
- **Rendering while not seen.** Measured on 2.1.25, `watch` profile: a parked window that is fully
  covered, or not on the active Space (owner on a full-screen Space), presents 63 to 64 frames a
  second. macOS sent no occlusion change and the game got no SDL hidden, minimized or occluded
  event. The bridge logs both kinds to `bridge.log` (`occlusion: ...`, `sdl window event 0x...`)
  so a change here shows up.
- **Message boxes.** `NSAlert runModal` and `beginSheetModalForWindow:completionHandler:` are
  swizzled: a detached client logs the text to `bridge.log` (`alert suppressed: ...`) and takes
  the first button without showing anything. This covers the crash box, which the game shows
  after it has written the crash log; the log stays complete and the process exits. Tested with
  `kill -SEGV` on 2.1.25: no window, no activation.
- **Hidden window.** `window` with `order: out` removes the window from the screen (the
  `background` client profile does this). The game keeps rendering at 60 fps, input,
  `lua` and `screenshot` keep working, and `order: back` brings it back parked. Measured
  on 2.1.25 with the live tests `player`, `gui`, `machines`, `looks`.

## Porting to a new Factorio version

The game exported its names up to 2.1.25. Later builds (standalone and Steam) export few of them, so the
bridge reads the addresses from a table made from the game's own debug file
(`factorio.dSYM`, shipped inside the app): `bridge/symbols.sh APP OUT_DIR` writes `BUILD-UUID.sym` beside
the bridge library, and `swarm setup` runs it. It must say that all names were found. The build id in the
file name ties a table to one binary.

To update: stop all servers and clients, download the **standalone** build (the Steam build refuses to run
outside Steam), copy the app out of the disk image, eject the image, then `swarm setup --from APP`. The old
game is kept as `runtime/factorio-VERSION.app`. macOS checks a new app at its first start, which can take
minutes and longer while the image is still mounted.

The state query depends on three struct offsets, the same in **2.1.25 and 2.1.28 arm64**:

| Constant | Value | Where to re-read it (`lldb -b -o "target create <binary>" -o "disassemble -n <fn>"`) |
| --- | --- | --- |
| `OFF_GAME_SCENARIO` | `0x78` | `InputActionHandler::getScenario`: second `ldr` |
| `OFF_SCENARIO_LUACONTEXT` | `0x608` | `Scenario::processLuaCommand`: first `ldr` |
| `OFF_SCRIPT_LUASTATE` | `0x68` | `LuaGameScript::clearGarbage`: the `ldr x0` before `lua_gc` |

The `console` op adds a few layout facts (2.1.25 and 2.1.28): the item list sits at
`OutputConsole+0x8` (see `OutputConsole::nthToLastMessage`), a list node holds the tick at
`+0x10`, the sender at `+0x18` and the message at `+0x30` (see
`OutputConsole::textIsDuplicate`); a message is a string at `+0`, a kind byte at `+0x18`
and a parameter vector at `+0x20` with 0x58-byte elements.

The `gui` op needs no offsets: only the exported symbols above (it answers "gui symbols
missing" when one is gone).

After an update, for the `gui` op:

| Check | How |
| --- | --- |
| Symbols resolve | `swarm client call NAME '{"op":"gui"}'` answers `ok` |
| `TextButton` still a `Button` at offset 0 | `disassemble -n 'agui::TextButton::TextButton(agui::ButtonStyle const*)'`: `Button::Button` called on the same `x0` |
| Class names and nesting | `npm test` (`layout.test.ts` against saved trees), then `FSWARM_LIVE=1 node --test rig/test/live/layout.test.ts` on a client with the new game |
| No silent fallback | `swarm_agent_gui_layout_fallbacks` stays at 0 in Grafana; a rise means the hands use the measured tables (`fallback` in the primitive's result says why) |

The hands fail closed: an error from the op, missing symbols or a window `layout.ts` no longer
recognises all make them use the measured tables, counted as a fallback. What can change in an update is the class names `rig/src/layout.ts`
matches (`InventoryGuiSlot`, `BurnerInfo`, `InventoryGui`, `RecipeSlot`, `SearchBar`,
`RecipeInfoWidget`, `QualityGui`, `TechnologyGui`, `TechnologySlot`, `TechnologyListGui`,
`ResearchQueueGui`, `FeaturedTechnologyGui`) and how they nest: `npm test` checks them against
trees saved from 2.1.25 (`rig/test/unit/fixtures`), `layout.test.ts` against the live game.

Every pointer on the path is read with a fault-safe read, so a wrong offset gives an error
reply rather than a crash in most cases. `ping` reports any SDL symbol that went missing.
