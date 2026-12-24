# factorio-swarm: working notes for Claude

AI agents that play Factorio (Space Age) with humans, each through its own real game
client. Read `README.md`, then `docs/environment.md` and `docs/agents.md`.

## Hard rules

- **Agents act only by keyboard and mouse in their own client** (bridge input ops) and
  verify by senses. No RCON, no server files, no console commands in agent code.
- **Senses are read-only Lua.** Any write desyncs the client. A sense returns only what
  the player could learn from screen, map or GUIs.
- **RCON is operator-only**: test fixtures and ground truth when scoring.
- **Never disturb the operator's desktop.** Do not run `swarm client window --front` or
  `--attach` unless the user asks. Agent windows stay parked. The Steam client is the user's.
- **Every command and every wait gets a timeout.** A hung call once cost 30 minutes.
- **Look, then know.** Agents query the client instead of parsing screenshots, but every
  query is paired with the visible gesture a human would make (open the map and pan
  there, hover the belt, open the machine or inventory), and the result is remembered
  for a while instead of re-looked at constantly. Screenshots are a developer tool.
- **Vocabulary:** routine = coded procedure, reflex = typed small-model decision,
  playbook = written know-how a model loads (LLM skill). All three are versioned and tested.

## How to work here

- You are the lead engineer acting for the owner. Plan and review; delegate reading and
  typing to the project's sub-agents and have every change reviewed. Load the
  `workforce` skill before delegating; `docs/workforce.md` is the overview. You own the
  agents and skills in `.claude/`: observe over several runs before changing them, and
  tell the owner about notable changes.
- Two tracks: (1) the environment (`bridge/`, `rig/`), (2) the agents
  (`docs/agents.md` is the plan and build order).
- Stack: TypeScript run directly by Node 26 (type stripping: no enums, no parameter
  properties, imports end in `.ts`), zero runtime dependencies in the rig. The bridge is
  one Objective-C file; rebuild with `make -C bridge`, then restart clients.
- Check: `npx tsc --noEmit -p .`, `npm test`, `node --test rig/test/live/` (live tests
  need a server and clients `a1`, `a2`).
- Docs are for a human reader: short, tables over prose, no decision logs. Update the
  doc in the same change as the behaviour.
- The previous project is `../agentic-factorio`; `docs/lessons.md` is the digest. It is
  inspiration, not authority.

## Useful facts

- Game: `runtime/factorio.app`, version 2.1.28, shared by server and all clients.
- A client in the default `background` profile needs about 1.8 GB of memory and joins in 3 to 12 s; the
  `stream` profile (full quality, for the client OBS captures) needs about 4.9 GB. See the Profiles table
  in `docs/environment.md`; the `resource-review` skill says how to re-measure.
- After a game update, re-check the offsets listed in `docs/bridge.md`.
