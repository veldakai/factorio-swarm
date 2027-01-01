---
name: playbooks
description: How the game agents' playbooks (playbooks/) are organised and how to write, change or review one. Load before any work on playbooks/.
---

# Playbooks

| Folder in `playbooks/` | Holds |
| --- | --- |
| `early/` | burner and first electric stages |
| `nauvis/` | building and running the base at home |
| `combat/` | fighting and defence |
| `vulcanus/`, `fulgora/`, `gleba/`, `aquilo/` | that planet |
| `space/` | rocket, platforms, flying, the way to the edge |

Names are unique across folders; read a file in code with `playbookPath(NAME)`, never a literal
path. What is loaded when: playbooks/README.md (update it when you add, move or rename one).

## Writing or changing one
- One job per playbook. The first ten lines let an agent act.
- Sections follow the order of the work. Lines are imperative and carry numbers.
- Each number stands in one place. No rule appears in two playbooks.
- Write nothing the code already enforces. A limit or "how to call it" belongs in the tool's
  description or refusal text: report it if that file is not yours.
- Game facts come from the game data files, then the wiki, never memory. Mark what neither
  confirms "unverified", or leave it out.
- A line must be doable at the time it says, with a tool that exists.
- Never cut a safety rule or an owner rule without naming it in your report.
- Raise `version` on every change of meaning.

## Budgets (characters)
`PLANET-base` 8,000; role (`combat`) 6,000; any topic 6,000. A playbook already over must not grow.

## Text pinned by tests
Run the tests of each playbook you touch, by file name. A pinned table, number or sentence changes
together with its test, in the same commit; a number is re-checked against game data.

| Playbook | Test (`agent/test/unit/` unless it says `rig/`) | Pins |
| --- | --- | --- |
| all | `playbooks.test.ts`, `jev.test.ts` | front matter; no denied names |
| `mall`, `road-to-the-edge` | `playbooks.test.ts` | rate tables |
| `road-to-the-edge` | `drive-tool.test.ts` | one sentence |
| `defence` | `combat.test.ts` | hash of the body |
| `gleba-base` | `gleba-playbook.test.ts` | tables, tools, at most 13,000 characters |
| `gleba-base`, `gleba-ground` | `playbook-tool.test.ts` | planet line; `gleba-ground` under 2,500 characters |
| `gleba-carbon-fiber` | `rig/test/unit/gleba-layouts.test.ts` | agrees with the layout and game data |
| `fulgora-base` | `rig/test/unit/fulgora-layouts.test.ts` | counts, order, places; under 1,050 words |
| `vulcanus-base` | `base-tool.test.ts` | line limit, tool and group names |
| `ship-flight` | `go-tool.test.ts` | line limit, stop fields |
| `rocket-and-platform` | `list-args.test.ts`, `rig/test/unit/` `platform-layout`, `platform-build`, `launch-rocket` | plan table, sentences, line count |
| `oil-and-blue-science` | `rig/test/live/oil-layouts.test.ts` (live) | entity lists |
| names in charter lists | `charter-chain.test.ts`, `robots.test.ts`, `base-tool.test.ts`, `go-tool.test.ts` | the file exists and is listed |
| `burner-city` (the default) | `rig/test/unit/play.test.ts` | `swarm play` passes it to every agent |
| names in tool texts: `combat`, `defence` | `combat`, `threats`, `nest-tool`, `border`, `order-needs`, `reflect`, `run`, `projects` tests | the tool text names the playbook |
| names in tool texts: `gleba-base`, `ship-flight` | `threats`, `nest-tool` tests; `rig/test/unit/platform-build.test.ts` | the tool text names the playbook |
