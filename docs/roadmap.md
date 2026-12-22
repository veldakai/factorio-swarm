# Roadmap

The next blocks of work, from the recommendations in [review.md](review.md#recommendations).
Finish one block before the next; add no new stages until block 2 is done. State is taken
from `swarm matrix list` and git on 22 December 2026. Item ids are in `code`.

| Block | Work | State |
| --- | --- | --- |
| **1. Never stand still, and know it** | Fix the stand-still; blocked goals no longer hold a stage (`loop-standstill`) | done; matrix item still open. The review's done check (lab13 repaired within 5 game minutes) is not verified |
| | Idle metric, loader fix, input cancel, charted-land check (`idle-metric`, `obs-loader-fix`, `bridge-edges`, `charted-place`) | done |
| | Alert when a data source is older than 10 minutes | not verified (stale sources are marked) |
| **2. Measure what is played** | Record the owner's time to each milestone | not started |
| | Score a two-agent, stay-mode episode from a power-on save (`team-case`) | not started |
| | Count machines still working after the agents leave | not started |
| | Run burner city once on the held-out seeds (`held-out`) | not started |
| **3. Bases that run themselves** | `build_plan`: a checked list of entities (`build-plan`) | done |
| | Belts routed around obstacles (`routed-belts`) | code landed (`route_belt`); matrix item still open |
| | Coal belt to the boiler (`coal-feed`) | in progress |
| | Smelting column (`smelting-column`) | in progress |
| | Throughput goals that replace count goals | not started |
| **4. Strategy in the model** | Planner writes the team board (`planner-team`) | not started |
| | Ranked "what limits us now" list (`gap-report`) | not started |
| | Stronger model for second attempts and blocked goals (`model-escalation`) | not started |
| | Handover and last failures into each new conversation | not verified; a retry of a blocked goal is told the last failures |
| **5. Simplify what grew by patches** | Tools and routines can be cancelled (`loop-cancel`) | done; matrix item still open |
| | Body with an intent queue (`loop-body`) | not started |
| | One belief record, one wait, a pure decide step (`loop-beliefs`, `loop-turn-wait`, `loop-decide`) | not started |
| | Act while the model thinks (`loop-overlap`) | not started |
| | Split `rig/src/player.ts` | not started |
| | Cut the docs (`docs-true`) | in progress |

The loop steps are listed in [agent-loop.md](agent-loop.md#steps). The longer stage plan is
in [agents.md](agents.md#build-plan), and the stage exit numbers in
[evaluation.md](evaluation.md#gates).
