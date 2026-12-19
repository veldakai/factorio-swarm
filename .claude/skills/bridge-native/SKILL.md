---
name: bridge-native
description: How to change the native bridge (bridge/bridge.m) and how to find hook points in the Factorio binary. Load before any work in bridge/ or any reverse engineering of the game client.
---

# Working on the bridge

Read docs/bridge.md first. It is the contract; keep it true in the same change.

## What is possible
- The standalone client allows DYLD_INSERT_LIBRARIES and unsigned libraries. It does NOT allow patching code pages: no inline hooks, no trampolines.
- So we only: call exported functions found with dlsym, swizzle Objective-C methods, and read memory.
- The binary is not stripped. List symbols once into a scratch file and grep it: nm -arch arm64 BINARY | c++filt
- Type layouts are not in the dSYM. Offsets come from disassembling small accessor functions: xcrun lldb -b -o "target create BINARY" -o "disassemble -n 'Class::method'"
- Prefer an exported function over an offset. Each offset is a porting cost; add it to the table in docs/bridge.md with the function it was read from.

## Rules
- Game state is touched only on the main thread, inside onMain. That runs in SDL's event pump, when the game's update thread is idle.
- Read memory you did not allocate with the fault-safe readers (readPtr, readBytes). A wrong offset must give an error reply, not a crash.
- Read only. Never write game memory. Never call a game function that changes state.
- Input goes through SDL's own entry points so SDL's keyboard and mouse state stay consistent.
- Window behaviour is a safety feature: detached windows stay parked below normal windows, never key, never activated. After any window change check that ping shows level -1 and app_active false, and that the front app did not change (lsappinfo front before and after).

## Build and test
- make -C bridge (no warnings), then restart clients: the library loads at launch.
- A new op needs: an entry in the protocol table in docs/bridge.md, a method or use in rig/src, and a live test.
- A read op returns only what is visible on screen. No flag or mode that returns hidden, clipped or off-screen data, not even for debugging.
- Try a change in one client first: make -C bridge exp, then swarm client start NAME --bridge exp. The shared library is deployed by the lead when no client is running.
- Follow the live-game-testing skill for running clients.

## Report format
What changed, the evidence (commands and output), any new offsets and where they were read, risks for the next game version.

End with "Suggestions": anything in this skill or in your brief that was missing, wrong, or made you waste effort. One line each, or "none".
