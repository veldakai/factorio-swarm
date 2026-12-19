---
name: resource-review
description: How to measure what factorio-swarm game clients cost this machine (memory, CPU, GPU, join time) per client profile and keep them within budget. Load when asked to review local resource use, after a game update, after a graphics or bridge change, or when the owner notices fan noise or memory pressure.
---

# Resource review

The owner's laptop runs the game server, several game clients, the observability stack and OBS at once. Clients that nobody watches must be cheap; only the captured one runs at full quality.

## When
- Weekly while agents are being run, after a game update, after any change to graphics settings, client start-up or the bridge, and when the owner notices fans or memory pressure.

## Profiles
- background: default for tests and unattended agents. Reduced sprite quality, effects off, window hidden.
- watch: for a developer looking at a client.
- stream: full quality, for the client OBS captures.
- Commands: swarm client start NAME --profile P; swarm client profile NAME P; swarm status shows the profile. docs/environment.md has the Profiles table with the last measured numbers.

## Measure
Use your own server and client; never touch clients you did not start; never bring a window to the front. For each profile, on one idle client and one that is walking and mining:
- Memory: footprint PID (total and the graphics line). Measure memory first: it has been the real cost, not rendered frames.
- CPU and energy: top -l 2 -s 10 -stats cpu,power for the pid.
- GPU: accumulated GPU time from ioreg -r -c AGXDeviceUserClient, sampled twice.
- Frames per second: two bridge pings a known time apart.
- Join time: from client start to in game.
- Correctness in the background profile: the live tests player, gui, machines and looks once after a fresh join, and no desync line in the server log.

## Budget per client
| Profile | Memory | CPU of one core | GPU | Join |
| --- | --- | --- | --- | --- |
| background | 2.0 GB | 15% | 10% | 15 s |
| stream | 5 GB | - | - | - |

## Known answers (do not re-investigate without a new reason)
- The CPU goes to the game simulation, which every client must run; skipping rendered frames saves about 2% of a core and risks input and GUI state.
- No graphics-free client mode can join a multiplayer game.
- GPU textures cannot be shared between processes or compressed by the system.
- Lowering the render resolution changes the GUI scale and breaks the measured GUI layouts.

## Report
The table of profile against measured numbers and budget, what changed since the last review, any client over budget and why, and the one change that would save the most. Update the Profiles table in docs/environment.md and check the per-client gauges in Grafana (swarm.env.client_cpu_pct, client_memory_mb, client_fps).
