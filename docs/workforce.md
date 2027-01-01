# The development workforce

Who builds and reviews this project. These are Claude Code sub-agents used to *develop*
factorio-swarm; they are not the agents that play the game (those are in
[agents.md](agents.md)).

## Organisation

```
owner  +  lead engineer (Claude, top model): decide, plan, brief, synthesise
   |
   +-- builders        rig-engineer, bridge-engineer, stream-engineer, obs-engineer
   +-- reviewers       work-reviewer (every change), play-reviewer (every session or episode),
   |                   automation-reviewer (every session, and changes to what agents do with their time)
   +-- council         council-member x N, one lens each, for expensive decisions
```

The lead does little typing. It writes briefs, reads verdicts and decides.

## Agents

Defined in `.claude/agents/`. The model column is what runs today; the lead may override the
model in the file for one task.

| Agent | Job | Model today | Can edit files |
| --- | --- | --- | --- |
| `rig-engineer` | TypeScript in `rig/` and `agent/`: senses, motor primitives, routines, CLI, tests | Sonnet 5.6; Opus 5.6 for agent loop and logistics work | yes |
| `bridge-engineer` | Native bridge, reverse engineering the game binary, porting to a new game version | Opus 5.6 | yes |
| `work-reviewer` | Checks a finished change against its brief: reads the diff, re-runs the checks, verifies the rules | Sonnet 5.6; Opus 5.6 for bridge and loop | no |
| `play-reviewer` | Reads a recorded session or episode and files findings | Sonnet (Haiku for small episodes) | no |
| `council-member` | One critic with one lens | Sonnet | no |
| `obs-engineer` | Observability stack and telemetry: collector, stores, Postgres loader, Grafana dashboards as code | Sonnet | yes |
| `stream-engineer` | The OBS Studio expert: scenes and sub-scenes, overlays, OBS automation, audio, Stream Deck (`rig/src/stream/`) | Opus | yes |
| `cost-analyst` | Reads measured usage of development and of game agents; returns the few changes that would save the most | Sonnet | no |
| `automation-reviewer` | Checks the owner's automation rule at every level (lead orders, prompts and code, playbooks, the running game) and challenges the rule where breaking it is better | Opus | no |

Searching code and the old repository uses Claude Code's built-in `Explore` agent.

## Skills

Defined in `.claude/skills/`. A skill is the written know-how an agent loads for a kind
of work, so briefs stay short and the same mistakes are not repeated.

| Skill | For | Says |
| --- | --- | --- |
| `delivery` | builders, reviewers | Recording your own phases for the dashboard, working in your own worktree, landing with `swarm land`, reporting |
| `rig-typescript` | builders | Stack rules, fair-play rules, the shape of a primitive, done-checks, report format |
| `live-game-testing` | builders, reviewers | Starting and stopping clients, never disturbing the operator, timeouts, fixtures, desync check |
| `bridge-native` | bridge-engineer | What injection allows, how to find functions and offsets, safety rules, window checks |
| `playbooks` | builders, reviewers | How the game agents' playbooks are filed, written, budgeted and pinned by tests |
| `docs-style` | anyone writing docs | How documentation here is written |
| `review-work` | work-reviewer | Review steps, the standing rules to check, the verdict format |
| `review-play` | play-reviewer | What to look for at each evaluation level, the finding format |
| `council-critique` | council-member | The six lenses and the critique format |
| `reflect` | lead | Reviewing your own work: what moves to a skill, an agent, a new role or an automation |
| `observability` | obs-engineer | What goes into which store, how code emits, dashboards as code, how to verify |
| `obs-studio` | stream-engineer | Composing scenes so a cut is complete in one frame, browser sources, live-stream safety, what was measured on OBS |
| `cost-review` | cost-analyst | What to read, what to look for, the finding format |
| `review-automation` | automation-reviewer, lead, work-reviewer | The automation rule and its exceptions, where to look at each level, `work_split.py` (agent time by kind of work) |
| `workforce` | lead | Who gets what, what a brief contains, when to review and convene a council, cost discipline, upkeep |

## How a change flows

1. The lead writes a brief: goal, files owned, files off-limits, done-checks, and a short summary of the surroundings (who else works on what, who checks this) so the worker can escalate what does not fit while staying in its own role.
2. A builder implements and reports with evidence.
3. `work-reviewer` gets the brief and the report, re-runs the checks, returns
   ACCEPT, ACCEPT WITH FIXES or REJECT with findings. A reviewer works in its own worktree,
   switched to main (detached), so that it does not share the lead's checkout.
4. Fixes go to a fresh builder with the reviewer's fix brief (a finished builder is never resumed); only the changed part is re-reviewed.
5. The lead spot-checks, accepts and marks the build-matrix item, which Grafana shows at once.

Tasks are kept small: one build-matrix item or less per brief. A builder commits its own
files when its checks pass, lands them, and commits review fixes separately, so the history
and the commits table of the dashboard move with the work.

Doc-only edits and one-line changes skip step 3.

## How a builder works: tree, commit, land

Every builder works in its own git worktree on its own branch and never commits to main.
The guard is set in the main checkout (`core.hooksPath` is `githooks/`).

| Step | Command |
| --- | --- |
| Get a tree | `git worktree add .claude/worktrees/NAME -b NAME` (a worktree outside `.claude/worktrees` has no node_modules, its checks fail, and `swarm land` refuses it) |
| Work and commit | in the tree, by explicit path, on the branch |
| Land | `swarm land` inside the tree; `--dry-run` shows what would happen |
| See all trees | `swarm work tree list` (branch, commits not landed, uncommitted files, age; warns after a day idle) |
| Clean up | `swarm work tree clean` shows what it would remove and why it keeps the rest; `--yes` removes trees that are landed, clean, idle 2 h (`--idle-hours N`), not locked by a live process and not a play session's. `--unlanded` adds trees idle 24 h (commits stay on a branch), `--ignored` those with ignored files. A checkout or staging in a tree ends its idle time. Refuses unless the main checkout is on `main`, or when a running play session's tree cannot be told |
| Clean up branches | `swarm work branch clean` shows; `--yes` deletes. Stale: fully in main; every commit in main as the same patch; an older round (item, item-2) with a later one not older that has commits beyond main or has landed; 80% of its added lines (over 12 characters, at least 20 found) in main; or contained in a kept branch. Never main or a checked-out branch; one not fully in main is kept for 24 h (`--idle-hours N`). What is left is listed as unlanded work. Those not in main go into `runtime/keep/branches-removed-DATE-TIME.bundle` first; restore: `git fetch BUNDLE refs/heads/NAME:refs/heads/NAME` |
| Guard | `swarm guard` reports, `swarm guard set` sets core.hooksPath to `githooks/` in the main checkout |

`swarm land` refuses with uncommitted changes (untracked files included) and with ignored files
under test or fixture paths (they pass the checks in the tree and fail on main: `git add -f PATH` or
move the fixture); ignored files elsewhere under source paths only warn. `--dry-run` shows both. It rebases onto main (on a
conflict it aborts and names the files), runs `tsc --noEmit` and `npm test` on the result (after queueing for a
[test slot](environment.md)), takes a landing lock, fast-forwards
main without touching uncommitted files there (it refuses and names files the branch also changes),
and commits the two status files.
Each check has 25 minutes from its own start (waiting in a queue does not count); then its processes are stopped.
When a whole run ends with failures in at most five test files, those files run once more, one after the other: what passes then
does not block, and the landing names it as a test that depends on time or load. `swarm play candidate` does the same.
The whole output is kept in `.git/fswarm-land/BRANCH.log` of the main checkout; a refusal names the failed tests first.

| Shared by all trees (main checkout) | From the tree |
| --- | --- |
| `runtime/` (servers, clients, bridge, traces, eval results), `node_modules` | source, charters, playbooks, eval cases, tests |
| `status/build-matrix.json`, `status/work-log.jsonl`, read and written under a lock | |

A game run in a tree therefore uses the tree's code on the shared runtime. The guard hook
refuses a commit in the main checkout unless it comes from `swarm land` or the lead sets
`FSWARM_LEAD_OVERRIDE=1` (exactly 1; set on that one command, never exported).

## The council

Used only where a wrong call is expensive: the structure of the agent design, a playbook
for a whole phase or role, accepting a milestone- or run-level evaluation result, a KPI
definition.

| Lens | Asks |
| --- | --- |
| Fair play and viewers | Is it what a player could do and know? Will it look like a person playing? |
| Economy | What does it cost? Does it belong lower on the ladder? |
| Factory quality | Would a human teammate understand and maintain what gets built? |
| Generality | Any seed, other charters, more players? Is it overfitted to the test? |
| Owner intent | Does it match what the owner asked for? |
| Evidence | Do the numbers actually show the claimed improvement? |

Three members by default, each alone with the same material and one lens, in parallel.
The lead synthesises: agreements, real disagreements, the decision and why.

## Cost rules

- Cheapest model that has shown it can do that kind of task; a model is raised only
  after a cheaper one failed at it.
- One round of agents per question; a second round only on points with a concrete doubt.
- Small tasks are grouped into one brief.
- The owner hears the rough cost before a large effort starts.

## Upkeep

The lead owns the line-up and decides what each agent knows.

- **Observe first.** An agent or skill changes only after the same thing has shown up in
  several runs, or at once if a hard rule was broken.
- **Workers propose.** Every report ends with suggestions for the worker's own skill or
  brief. The lead weighs them; a worker sees one task, the lead sees all of them.
- **Typical changes.** Something every brief repeats moves into a skill; an error the
  reviewer catches again becomes a line in the builder's skill; an untrue rule is
  deleted; an unused agent is removed; work moves to a cheaper model once that model has
  handled it reliably.
- **The owner is told** about notable changes: an agent added, removed, split or merged,
  a model change, a rule that came out of a failure.

Skills stay short: every line must change behaviour. This page is updated with any change.

## Roles: when a concern gets its own specialist

A role is created when a concern keeps coming back, has its own data and know-how, and
someone can say what it reads, what it returns and who acts on it. Otherwise it is a
line in a skill.

| Concern | Decision | Reason |
| --- | --- | --- |
| Cost ("CFO") | `cost-analyst`, advises only | Cost came up repeatedly, and the first estimate was five times too low |
| Automation in the game | `automation-reviewer`, advises only | The owner raised it three times; the prompts of idle agents still asked for hand work |
| Observability | `obs-engineer` | A stack of its own (stores, collector, dashboards) with rules unlike rig code |
| Stream picture (OBS Studio) | `stream-engineer` | The owner asked for an expert: overlays lagged behind scene switches because the design worked around OBS instead of with it |
| Release and commits | No role; the `delivery` skill | Every builder commits its own work; nothing left to coordinate |
| Security and fair play | No role; standing rules in `review-work` | Checked on every change already |
| Game design and factory quality | No role; a council lens | Not enough recurring work yet |
