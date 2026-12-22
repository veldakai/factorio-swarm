# Maturity model

How far each component has come, what proves it, and what the next level requires. Rated on
22 December 2026 at commit `3a86ccb`. The reasoning is in [review.md](review.md).

## Levels

A component gets a level only with evidence. Code that exists but was never seen working
in a game is level 0.

| Level | Name | Evidence needed |
|---|---|---|
| 0 | Idea | A design, or code not seen working live |
| 1 | Works once | Seen live at least once |
| 2 | Repeatable | Works on several seeds or sessions; failures are known |
| 3 | Proven | Holds on held-out seeds or in the real play mode, against a reference |
| 4 | Teammate | Holds for hours with people, and recovers from surprises |
| 5 | Improving | Gets better through its own measured, gated loop |

## Overview

"Start" is the end of the first hours on 19 December. "Reach" is a sensible ambition, not
a promise. Not every component needs level 5.

| Component | Start | Now | Next | Reach |
|---|---|---|---|---|
| **Environment** | | | | |
| Bridge to the game | 1 | **3** | 4 | 4 |
| Hands (walk, place, craft, insert) | 1 | **2** | 3 | 4 |
| Senses and looks | 0 | **2** | 3 | 4 |
| Learning environment (reset, step, score) | 0 | **2** | 3 | 5 |
| **Agent** | | | | |
| Hand-work routines (gather, fuel, feed) | 0 | **2** | 3 | 3 |
| Building and logistics | 0 | **1** | 2 | 5 |
| Decision loop, one agent | 0 | **2** | 3 | 4 |
| Goals and beliefs | 0 | **2** | 3 | 4 |
| Strategy and planning | 0 | **1** | 2 | 5 |
| Playbooks | 0 | **2** | 3 | 5 |
| Reflexes: chat classification | 0 | **2** | 3 | 3 |
| Reflexes: game decisions | 0 | **0** | 1 | 3 |
| **Together** | | | | |
| Agent teamwork | 0 | **1** | 2 | 4 |
| Play with people | 0 | **1** | 2 | 5 |
| **Around it** | | | | |
| Evaluation | 0 | **2** | 3 | 5 |
| Observability | 0 | **2** | 3 | 4 |
| Streaming | 0 | **1** | 2 | 3 |
| Development process | 1 | **2** | 3 | 5 |
| Learning from play | 0 | **0** | 1 | 5 |

The pattern: the lower layers are repeatable, while strategy, logistics, teamwork and
learning are at 0 or 1. More work on the lower layers will not move the result much.

The predecessor, `agentic-factorio`, won Space Age in about 451 game hours with a scripted
character controlled over RCON. It went much further in the game, but with one agent and
without a real client, so its levels do not compare.

## Environment

| Component | Why this level | To reach the next |
|---|---|---|
| Bridge | Hundreds of runs through real input, also in team play. Weak at the edges: late clicks, stuck keys, slow failure on a dead client | Cancel late input, release keys on disconnect, survive a 4-hour session |
| Hands | Effects are verified; 6.3% of tool calls fail. Belts used once; undergrounds and splitters untested | `build_plan` and routed belts pass on held-out seeds |
| Senses | Looks are paired with a gesture and age correctly. The rule is mostly convention, with one real leak | Every read goes through one scoped, logged query |
| Learning environment | Seeds, saves, fixtures, truth scoring and parallel games exist. No single interface, no replay of input, real time only | One `reset / observe / act / score` interface used by every case |

## Agent

| Component | Why this level | To reach the next |
|---|---|---|
| Hand-work routines | Gathering and fuelling work in every session | Hold on held-out seeds, and take less than 15% of the time |
| Building and logistics | Power plant and drill rows were built live. `setup_power` failed 20 of 29 calls. No base feeds itself | A coal-fed boiler and a smelting column on 3 seeds, untouched for 10 minutes |
| Decision loop | Burner city passed 15 of the last 16. In team mode the loop can freeze | No stall over 60 s in the team case |
| Goals and beliefs | Scored against server truth and usually right. Too many versions of one verdict | One belief record; no goal can block a stage for over 5 minutes |
| Strategy | The planner ran once, for 3 calls. Charters decide the rest | Beat a fixed charter on 3 seeds, in team play |
| Playbooks | Five, versioned and used. Effect of each never measured | Each has a with-and-without result; cut those that do not help |
| Chat classification | About 96 to 98% right on 48 held-out lines | Measured on real people's chat |
| Game-decision reflexes | No better than the most common answer | One decision where Jev clearly beats that answer |

## Together

| Component | Why this level | To reach the next |
|---|---|---|
| Agent teamwork | Two agents share a board, claim work and reached stage 2 in several sessions. No scored case | Two agents beat one on time to milestone, 3 seeds |
| Play with people | Only a scripted stand-in is on record. Answers can come in seconds, but six lines went unanswered in one session | One hour with a person: every direct question answered within 10 s, no stall over 60 s |

## Around it

| Component | Why this level | To reach the next |
|---|---|---|
| Evaluation | Independent truth, fixed seeds, versioned cases. One saturated case; later stages and teams unscored | Team case, held-out seeds, human reference time |
| Observability | Traces explain most failures. The idle metric is wrong for sleeping agents, and the loader failed unnoticed | Metrics tested on known sessions; stale data raises an alert |
| Streaming | Works according to its docs; not reviewed in depth | A 2-hour stream without a black feed |
| Development process | Worktrees, review and landing work well. Files grow by patches, docs drift, "done" is self-reported | "Done" needs a linked live or scored result |
| Learning from play | People turn findings into fixes. Nothing carries over from one game to the next | One playbook change proposed from traces and accepted by a paired evaluation |

## Where it could head

| Horizon | What it looks like | Components that must rise |
|---|---|---|
| **Reliable helpers** | Two agents keep working for an hour, answer people and never freeze | Decision loop, play with people, observability to 3 |
| **Factory builders** | The base feeds itself. Red and green science run while everyone is away | Building to 3, hands to 3, evaluation to 3 |
| **Teammates** | Told "we need oil", they plan it, split it and build it to fit the existing base | Strategy to 3, teamwork to 3, play with people to 4 |
| **Learners** | Each session leaves tested know-how that makes the next faster | Learning from play to 3, playbooks and evaluation to 4 |

Rockets and other planets come after "Factory builders". A hand-fed base cannot get there.

## Using this table

- Re-rate after each block of work, not after each task.
- Raise a level only with a link to the session or result that proves it.
- Lower it when the evidence no longer holds, for example after a game update.
- Work on the lowest level that blocks the next horizon.
