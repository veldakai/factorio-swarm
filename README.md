# factorio-swarm

AI agents that play Factorio (Space Age) together with human players, each through its
own real game client, the way a person plays: keyboard, mouse, screen.

- **Fair.** An agent only touches its own local client. It needs no access to the
  server, so it can join a third-party server like any other player.
- **Watchable.** What the agent does is what its game window shows: it opens the map to
  look for ore, walks, clicks, builds. The windows can be streamed.
- **Out of your way.** Agent clients never take focus, the keyboard or the mouse of the
  person working on this Mac.

## Status

| Part | State |
| --- | --- |
| Bridge (input, screenshots, state queries inside the client) | Working, Factorio 2.1.25, macOS arm64 |
| `swarm` CLI (servers and agent clients) | Working |
| Senses and motor primitives | First set working, see [environment.md](docs/environment.md) |
| Agent harness (skills, roles, planner, dashboard) | Designed, not built: [agents.md](docs/agents.md) |

## Quick start

You need macOS on Apple Silicon, Node 26+, Xcode command line tools, and the standalone
(factorio.com, not Steam) `factorio.app`. The Steam client stays yours.

```sh
./swarm setup --from /path/to/factorio.app   # clones the game into runtime/, builds the bridge
./swarm server create dev --seed 1234        # a local map
./swarm server start dev
./swarm client start a1 --server dev         # an agent's client joins as player "a1"
./swarm client shot a1                       # what a1 sees right now
./swarm status
./swarm client stop a1 && ./swarm server stop dev
```

To play alongside: connect your own Factorio to `127.0.0.1:<port>` (see `swarm status`).

## Documentation

| Read this | To learn |
| --- | --- |
| [docs/play.md](docs/play.md) | Play with the agents: one command starts a server and agents, how to join and what to say |
| [docs/environment.md](docs/environment.md) | How the pieces fit, what is allowed, how to operate it |
| [docs/bridge.md](docs/bridge.md) | The in-client library: protocol, internals, porting to a new game version |
| [docs/observability.md](docs/observability.md) | The dashboard (Grafana) and the stack behind it in podman (Prometheus, Loki, Tempo, Postgres): `swarm obs`, the build matrix and work log |
| [docs/agents.md](docs/agents.md) | The agent harness design: decision ladder, goals, phases, roles, improvement loop |
| [docs/agent-runtime.md](docs/agent-runtime.md) | The model loop: `swarm agent run`, tools, spend cap, trace |
| [docs/goals.md](docs/goals.md) | Charters: goal trees with checks evaluated from what was looked at |
| [docs/lessons.md](docs/lessons.md) | What the previous project taught us |

## Layout

```
bridge/     native library injected into the game client (Objective-C)
rig/        TypeScript: bridge client, senses, motor primitives, the swarm CLI
obs/        observability as code: Grafana dashboards, Postgres schema, loader
docs/       documentation
runtime/    game copy, servers, clients, logs (not in git)
```
