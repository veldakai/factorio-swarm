---
name: obs-studio
description: How to build and change what factorio-swarm shows in OBS Studio - scene composition with sub-scenes, overlays that switch with their scene, browser sources, obs-websocket batches, transitions, audio, and the safety rules for a live stream. Load before any work in rig/src/stream/, on the overlay pages, the Stream Deck plugin or the OBS scene collection.
---

# Working on the stream picture

Read docs/streaming.md first. It is the contract; keep it true in the same change.

## Safety, never traded away
- Never start or stop a stream, a recording, the replay buffer or the virtual camera.
- Capture single windows only. Never the whole desktop, picture or sound, and never a camera.
- Every request passes rig/src/stream/guard.ts. A request that is not in its list is added there with a test and a reason. It is never sent around the guard.
- Never edit OBS's files while OBS runs. Never switch to or change the owner's own profiles and collections.
- Never print a stream key, a token or the websocket password.
- The Code scene fails closed: when in doubt the card covers the VS Code window.

## Composition: the cut must be complete in one frame
- OBS switches a scene in one step. Whatever belongs to a scene must therefore be IN that scene. One shared source that redraws itself after a switch is always late: it shows the old scene's content on top of the new picture.
- So a page is told by its address what it draws (/overlay?scene=NAME) and never asks what is on air in order to decide what to draw.
- What a scene contains is data in one table (which feeds, which card per tile, which pages, which audio). A test on a scene's name anywhere else is a design fault.
- A scene can be a source in another scene (CreateSceneItem with the scene's name). Use a sub-scene for a part that several scenes show in the same way, so it is changed in one place. Use separate items when only the position differs.
- A sub-scene is drawn at canvas size and then scaled, so text in it shrinks with it. Draw text at its final size.
- One input may be an item in many scenes and is captured once. Do not make a second capture of the same window.
- Make new things hidden, then show everything in one batch.

## Browser sources
- Push state to the page (server-sent events, /events) instead of polling it. A page reconnects by itself and draws the full state on connect.
- Each browser source is a page in memory: do not make one for a scene with nothing to draw.
- For a page that must be right in the first frame, leave 'shutdown when not visible' and 'refresh when scene becomes active' off. Both make it start late.
- A page that is in no scene on air is not painted. Park it as an enabled item just outside the canvas in the other scenes: it keeps painting there (obs-browser source, SetShowing).
- Chromium opens at most six connections to one address for all pages together, and each overlay page holds one for good (/events). So at most five overlay pages; a test counts them.
- OBS may slow a page down while it is not shown. Check that the first frame after a cut is current, not the state from when it was last seen.
- Pages in OBS get window.obsstudio and events such as obsSceneChanged, obsSourceVisibleChanged and obsSourceActiveChanged. They are fine for an animation on entry, not for deciding the content.

## Measured here on OBS 32.1.2, macOS
- A capture input is bound to one window for life: a new window gets a new input. Pointing an old input at a new window left it black or frozen.
- A fresh input shows moving frames within a second.
- Asking for the 'application' property list of the application audio capture crashes OBS.
- A source is heard only while it is enabled in the scene on air. The owner's game sound comes with its window capture, so a hidden tile is parked just outside the canvas, not disabled.

## Events and batches (read in the source of OBS 32.1.2 and obs-websocket)
- CurrentProgramSceneChanged arrives when the transition has ended, not when it starts (OBSBasic::TransitionStopped). It is too late to prepare anything for the cut.
- A batch of type frame runs all its requests in one tick of the video thread, unless it holds a Sleep. A batch of type realtime can spread over several frames.

## Before you say done
- Test a restart of the control server with the production timings: settleMs 0 hid that every start removed all game feeds for 4 s.
- Unit test with the fake OBS: the plan is empty on a second run (no loop of corrections), and a scene switch alone sends exactly one request.
- Test for the cut: the page of each scene is the same whatever is on air.
- Say what still needs the live OBS, and give the lead the exact check: which switch, what to look for in the first frames.

## Look things up
OBS changes between releases. Check the protocol (github.com/obsproject/obs-websocket, docs/generated/protocol.md), the browser source (github.com/obsproject/obs-browser, README and source) and the release notes for the installed version before you rely on a behaviour. Add what you learn here as one line, with how it was verified.
