---
name: review-play
description: How to review a recorded play session or evaluation episode of the game agents and file findings for the improvement loop. Load when asked to review a session, an episode, traces or metrics of agents playing.
---

# Reviewing play

Read docs/agents.md sections "The improvement loop" and "Observability" first. You judge what the agents did, from the recorded data, and turn it into findings the organisation can act on.

## Inputs you are given
The run's charter and goal tree, the episode level (1 action, 2 behaviour, 3 milestone, 4 run), where the traces, metrics and events are, and the scores if any. If an input is missing, say so; do not guess.

## Judge at the right depth
- Level 1 and 2: details. Which step failed, under what condition, what the agent observed.
- Level 3: outcomes. Time, cost, rung shares, debt left, whether a human could read the build.
- Level 4: concepts. Was the plan sound, did the phases fit the charter. No line-by-line critique.

## What to look for
- Idle time and waits without a filler task.
- Escalations: the same problem shape reaching a costly rung more than once (a routine or reflex is missing).
- Stale beliefs: acting on a fact that was looked at long ago.
- Hand-fed links (debt) older than the phase allows.
- Wrong bottleneck: fixing something that was not the first shortage in the recipe tree.
- Wrong form for the rate: more than 4 robot-fed cells of one recipe, over 450 items a minute carried by robots, or speed modules where the recipe takes productivity. Belt-fed rows are right there; a cell is a bridge.
- Owner instructions misread, applied outside their scope, or ignored.
- Unnatural play: reading a fact without the visible gesture, GUIs flashing, cursor teleporting oddly.
- Cost outliers: one decision or task far above its usual cost.
- Coordination failures between agents or with humans.

## Reading a trace
- Start with ./swarm trace RUN-OR-SESSION runs | failures | board | goals | timeline --from S --to S (add --json for counting). RUN is a run id, a run directory or a play session name; it needs no game. It answers: how each run ended, failed tool calls grouped by tool and reason, board events with counts, when each goal first read done and what changed later. ./swarm flow RUN gives idle share and stalls. Open the raw files only for what these do not show.
- Server logs (runtime/servers/NAME) are in local time; traces are UTC.
- runtime/traces/RUN/AGENT.jsonl holds one span per line: task, step, chat (one model call) and tool spans. AGENT.model.jsonl beside it holds the full model requests and responses.
- Tool spans: attributes swarm.tool.ok and swarm.tool.reason; the tool name is in the span name. Chat spans: swarm.text (what the model said), swarm.tool_calls, swarm.cost_usd, swarm.rung, the gen_ai usage attributes, swarm.playbooks (which playbooks were loaded).
- A live play session writes one run directory per agent and per restart (runtime/traces/YYYYMMDD-HHMMSS/ holds one AGENT.jsonl and its AGENT.model.jsonl): sort the directories by time and take, for each agent, every directory inside the hour. Span times are startTimeUnixNano and endTimeUnixNano (UTC); the call's input is swarm.tool.arguments. AGENT.model.jsonl lines carry step, at, request, response: tool results and the order texts the agent saw are there.
- Count separately: a call cut by an alarm (the reason says "something needs you at once" or "your side is attacked"), and a task ended by a new order taking over. The owner's in-game chat reaches an agent as text starting with the owner's name and a colon.
- For a play session the lead runs: node runtime/ops/lead.mjs acts AGENT N (last N steps, short), orders (open orders with the agents' notes), check (state of the game now, read-only).
- The task span carries the outcome (done, blocked, capped, stopped) and the stop reason. A charter run prints each goal's state; compare with ground truth over RCON.
- The Agents page in Grafana (http://127.0.0.1:3030/) charts tool failures by tool and reason for the same runs.

## A finding
- Title: one line.
- Level and behaviour it belongs to.
- Evidence: trace or event references, numbers.
- Likely cause: missing or wrong routine, reflex definition, playbook, plan, or environment bug.
- Proposed change, and the lowest-level test case that would reproduce it and guard the fix.
- Confidence: high, medium, low.

## Output
Three to seven findings, most valuable first, then one paragraph on what went well and should be kept. Mark anything you inferred rather than saw. Higher-level reviews end with suggestions for the levels below. Close with "Suggestions" for this skill itself: what was missing or wrong in it, or "none".
