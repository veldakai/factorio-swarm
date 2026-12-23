# factorio-swarm

AI agents that play Factorio (Space Age) together with human players, each through its
own real game client, the way a person plays: keyboard, mouse, screen.

- **Fair.** An agent touches only its own local client and needs no access to the server.
  Operator tools (test fixtures, scoring) use RCON; the agents never do.
- **Teammates.** Agents cooperate with people: they help to build and take down and fix
  each other's mistakes.
- **Watchable.** What an agent does is what its window shows, and the windows can be
  streamed.
- **Out of your way.** Agent clients never take focus, keyboard or mouse from the person
  working on this Mac.

## Status

Agents play, alone and in a team. They mostly carry out a hand-written charter by hand
labour; they do not yet build a base that runs itself ([review](docs/review.md), ratings
in [maturity.md](docs/maturity.md)). Factorio 2.1.28, macOS arm64.

| Part | State |
| --- | --- |
| Bridge (input, screenshots, state queries in the client) | Working |
| `swarm` CLI (servers, clients, play sessions) | Working |
| Senses, hands and routines | Working on the burner and early power stages |
| Agent loop with a model, charters, playbooks | Working; being simplified ([agent-loop.md](docs/agent-loop.md)) |
| Team play (task board, claims, chat) | Working with a scripted stand-in human; play with a real person not verified |
| Evaluation | Levels 1 to 3 work for one agent; team and whole-run levels not built |
| Dashboard (Grafana) | Working |

## Quick start

You need macOS on Apple Silicon, Node 26+, Xcode command line tools, and the standalone
(factorio.com, not Steam) `factorio.app`. The Steam client stays yours.

```sh
./swarm setup --from /path/to/factorio.app   # clones the game into runtime/, builds the bridge
./swarm play start --owner YOUR_INGAME_NAME  # a server and two agents; see docs/play.md
./swarm play stop
```

Game agents call a paid model API; [play.md](docs/play.md) says what to set up.

Without agents:

```sh
./swarm server create dev --seed 1234
./swarm server start dev
./swarm client start a1 --server dev         # an agent's client joins as player "a1"
./swarm client shot a1                       # what a1 sees right now
./swarm status
./swarm client stop a1 && ./swarm server stop dev
```

## Documentation

| Read this | To learn |
| --- | --- |
| [play.md](docs/play.md) | Play with the agents: start, join, what to say |
| [environment.md](docs/environment.md) | How the pieces fit, what is allowed, how to operate it |
| [bridge.md](docs/bridge.md) | The in-client library and porting to a new game version |
| [agents.md](docs/agents.md) | The agent design: decision ladder, goals, phases, roles |
| [agent-runtime.md](docs/agent-runtime.md) | The model loop: `swarm agent run`, tools, spend cap, trace |
| [agent-loop.md](docs/agent-loop.md) | How one agent decides what to do next, and the steps to get there |
| [goals.md](docs/goals.md) | Charters: goal trees with checks |
| [team.md](docs/team.md) | Several agents on one map |
| [routines.md](docs/routines.md) | Coded procedures the model can call |
| [nests.md](docs/nests.md) | Which weapons clear a nest at evolution 0.6 to 0.8 (lab figures) |
| [ship.md](docs/ship.md) | The space platform that flies to Vulcanus: layout, parts, loads, measurements |
| [reflexes.md](docs/reflexes.md) | Typed small-model decisions |
| [evaluation.md](docs/evaluation.md) | How agents are tested and scored |
| [observability.md](docs/observability.md) | The Grafana dashboard, build matrix and work log |
| [streaming.md](docs/streaming.md) | Streaming play sessions with OBS |
| [review.md](docs/review.md) | Outside review of 22 December and what to do next |
| [vulcanus.md](docs/vulcanus.md) | The first base on Vulcanus: what to send, where and in which order to build |
| [maturity.md](docs/maturity.md) | How far each component has come, with the evidence |
| [roadmap.md](docs/roadmap.md) | The next blocks of work and their state |
| [workforce.md](docs/workforce.md) | The Claude Code sub-agents that develop this project |
| [lessons.md](docs/lessons.md) | What the previous project taught us |

## Layout

```
bridge/     native library injected into the game client (Objective-C)
rig/        TypeScript: bridge client, senses, motor primitives, routines, the swarm CLI
agent/      TypeScript: agent loop, tools, charters driver, team, reflexes
charters/   goal trees
playbooks/  written know-how a model loads
reflexes/   reflex definitions and labelled cases
eval/       evaluation cases, seeds, save manifest
obs/        observability as code: dashboards, Postgres schema, loader
githooks/   the guard on the main checkout
status/     build matrix and work log
docs/       documentation
runtime/    game copy, servers, clients, logs, results (not in git)
```
