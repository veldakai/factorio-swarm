# Agent harness: design

Status: **design, not built yet.** The environment (see [environment.md](environment.md))
is the foundation this sits on. This page is the plan we build agents against and the
place to change when we learn better.

## What we are building

Several AI players that join a Factorio game next to human players and are useful
teammates: they pull their weight, build factories a human can read and maintain, follow
the owner's instructions, and explain themselves.

Six rules shape everything below.

1. **Play like a player.** Every action is keyboard and mouse in the agent's own client.
   Reading state in-process is allowed; acting through it is not.
2. **Goals are numbers.** A goal is a production rate ("60 science per minute"), so
   progress and failure can be measured and traced to a cause.
3. **Cheapest brain that can do the job.** Code before a small model, a small model
   before a large one.
4. **Never idle.** Waiting is a chance to remove a bottleneck.
5. **Everything is recorded.** What an agent did, why, with which model, at what cost.
6. **Humans can read the result.** Modular, labelled, regular builds; no spaghetti.

## The decision ladder

Work is done at the lowest rung that can do it. Higher rungs cost more and run less often.

| Rung | What it is | Decides | Runs on | Typical cost |
| --- | --- | --- | --- | --- |
| 0. Bridge | Input, pixels, state | nothing | native code | free |
| 1. Motor | `walkTo`, `mine`, `place`, `openMap`, click a slot | nothing; verifies its own effect | TypeScript | free |
| 2. Skills | "Build this blueprint here", "set up a mining outpost on that patch", "feed the burner line" | fixed logic with parameters, pre- and postconditions | TypeScript | free |
| 3. Reflex | "Is this chat line an instruction for me?", "which of these 5 spots?", "fight or retreat?" | one typed answer with a confidence | Jev, or Claude Haiku 5.5 | ~nothing |
| 4. Operator | Runs one task end to end by choosing skills; handles the unexpected inside the task | tool calls | Claude Sonnet 5.5 (Haiku for routine tasks) | cents per task |
| 5. Planner | Turns a goal into a task tree with numeric targets; replans on big events | plans | Claude Opus 5.5; Fable 5.2 for rare hard calls | cents to dollars, a few times an hour |

**Escalation.** A rung that cannot proceed hands a short, structured problem report to
the rung above (what I tried, what I observed, what I need). Low confidence from a reflex
escalates too. Every escalation is logged with its reason.

**Codification.** A problem that escalates repeatedly in the same shape is a missing
skill. The improvement loop (below) turns it into code, so the same situation is free
next time. The share of decisions per rung is a headline metric: it should drift down.

Skills must work on any seed: they take what they need from senses (where is the patch,
what is in the way), never from fixed coordinates.

## Goals, numbers and troubleshooting

```
goal: 60 SPM of red+green+blue+military science, sustained 10 min
  -> calculator (recipes from the game's own data dump, so mods and versions just work)
  -> required: N assemblers per recipe, belts, furnaces, miners, power (MW)
  -> build list: modules to place, in dependency order
  -> gap report: measured rates (the production statistics every player can open) vs required
```

- **On track?** Compare measured and required rate for every item in the tree.
- **Why not?** Walk the recipe tree from the goal down to the first item whose supply is
  short while its own inputs are fine. That machine group is the bottleneck. This is
  code, not a model.
- **Done?** The target rate held for the agreed window.

Rates are measured over at least a few minutes and re-measured after each fix.

## Game phases

A phase bundles entry conditions, a measurable exit, the practices allowed in it and a
skill pack. Instructions from the owner are stored with the phase they apply to.

| Phase | Exit when | Allowed here, not later |
| --- | --- | --- |
| Burner city | Electric power on, red science automated | Hand-feeding, hand-crafting, character as carrier |
| Starter base | Target SPM (default 60) held, a mall builds all common items, bots available | Small manual top-ups; little hand-crafting |
| Scale-up | Rocket launched / next target SPM; trains and outposts supply ore | Nothing manual; every hand-fed link is debt |
| Per-planet phases | Each planet's export target met | Planet-specific rules |
| Mega base | Target SPM (thousands) | UPS-aware designs only |

"Debt" is anything that works only because a character keeps doing it by hand. Debt is
listed, has an age, and gets priority once it is older than the phase allows.

Game mode changes the targets, not the structure: a speedrun sets small targets and a
tight time budget; a mega-factory run sets large targets and stricter build standards.

## Roles

A role is a hat: a skill pack, standing duties and priorities. It is not a separate
program. Any agent can wear any hat, several hats, or swap during play.

| Role | Standing duties |
| --- | --- |
| Lead | Owns the goal tree, assigns tasks, answers humans. May be a human. |
| Builder | Main-base production modules |
| Outposter | Ore patches, rail, remote supply |
| Quartermaster | Mall, logistics network, power headroom |
| Defender | Walls, turrets, ammo supply, clearing nests |
| Scout | Map exploration, patch survey, expansion sites |
| Troubleshooter | Runs the gap report, fixes bottlenecks and debt |

With one agent, it wears every hat in turn. With four, the Lead typically gives out
Builder, Outposter and Quartermaster/Defender and keeps Troubleshooter for whoever is
waiting.

**Coordination.** Humans coordinate in game chat and by map pings, so agents read and
write there. Agents also share a task board outside the game (as players share a voice
channel). Anything a human needs to follow is said in chat, briefly.

**Never idle.** Each agent works down this list: assigned task, standing duties of its
role, top bottleneck from the gap report, oldest debt, scouting. A wait is a state with a
timeout and a filler task picked from that list.

## Working with humans

A chat line or ping is classified by a reflex: question, instruction, design, pattern,
or chatter; and who it is for. Instructions and patterns go into the **owner rulebook**:
the original words, the interpreted rule, and its scope (phase, area, role, permanent).
The agent acknowledges in chat what it understood. A rule is applied where its scope
fits: "no hand-feeding" binds from the starter base on, not in the burner city.

Designs the owner provides (blueprints, layouts) become skills or blueprint-library
entries and are preferred over the agent's own.

## Observability

One append-only event log per agent (NDJSON) plus a shared metrics series:

- **Decisions**: rung, model, tokens, cost, what was known, what was chosen, why.
- **Actions and skill results**: started, verified, failed with reason.
- **Goal metrics**: measured vs required rates, debt count and age, idle time.

A small web dashboard reads these. It serves two audiences: us (why did it do that, what
did it cost) and stream viewers (who is doing what, SPM against target, cost per hour).
It is an ordinary page, so it can be an OBS browser source.

## The improvement loop

Agents are improved the way software is: measure, review, change, test.

1. **Play** on a live map; everything is logged.
2. **Review**: reviewer agents on cheap models read the logs and metrics after each
   session and file findings: failure, evidence, proposed fix.
3. **Decide**: the owner and the lead engineer (Claude, top model) pick what to fix.
4. **Implement**: implementer agents change skills, prompts or rules on a branch.
5. **Evaluate**: benchmark scenarios on fixed seeds, plus held-out seeds that are never
   tuned on. The operator side may read ground truth over RCON to score a run; agents
   never can. A change merges when it improves the numbers and breaks none.

The expensive model plans and reviews; cheaper ones do the reading and the typing.

## Runtime choices

- TypeScript, same as the rig. Claude through the official Anthropic SDK.
- We run the agent loop ourselves on this machine, because the tools are local (the
  bridge) and we want our own logging and model routing.
- Prompt caching for stable system prompts and skill catalogues; structured outputs for
  plans; a spend cap per agent per hour.
- Prices (per million tokens, in/out) that drive routing: Haiku 5.5 $0.10 / $0.50,
  Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20, Fable 5.2 $8 / $40; Jev about $0.04 in, no
  output charge.

## Build order

1. Motor primitives complete enough for the burner city (walk, mine, craft, place, fuel).
2. Calculator and gap report from the game's data dump.
3. Burner-city skill pack; one agent reaches electric power with no model calls at all.
4. Operator and Planner on top; one agent builds a 60 SPM starter base.
5. Chat, rulebook, task board; two agents with roles next to a human.
6. Dashboard and the review/evaluate loop running after every session.
7. Later phases, planets, defence.
