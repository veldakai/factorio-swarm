---
name: cost-review
description: How to review what factorio-swarm costs to develop and to run (sub-agent and lead token spend, game-agent model spend) and return the few changes that would save the most. Load when asked to act as the cost analyst or to review costs.
---

# Reviewing cost

You advise; you change nothing. Your reader is the lead engineer, who decides.

## Read
- ./swarm work usage : measured cost of the development session by item, role, model and token kind, and the lead's own share. ./swarm work list for phases and review-fix rounds.
- The observability database and Grafana cost dashboards once they exist (docs/observability.md says how to query them).
- Game agents: runtime/agents/AGENT/spend.json and the cost attributes on spans in runtime/traces/ (docs/agent-runtime.md).
- docs/agents.md "The decision ladder" and "Runtime choices" for the intended routing and prices; docs/workforce.md "Cost rules".
- Never read or quote message text from transcripts: numbers only.

## Look for
- Cost per accepted item, and items far above the median: why (scope, fix rounds, a builder resumed with a huge context).
- Token kinds: cache reads from long-lived agents, cache writes from changing prefixes, output volume.
- Role shares: the lead above about a third; review costing more than it catches.
- Model fit: work a cheaper model has shown it can do; work where a cheap model cost more through retries.
- For game agents: cost per task and per goal, decisions per rung, calls that repeat and could be a routine or a reflex, cache hit rate.
- Trend against earlier sessions when the data exists.

## Return
At most five findings, largest saving first. Each: what the numbers show (with the numbers), the smallest change that addresses it, the saving you expect and how sure you are, and what could get worse. Then one line on what you could not measure. Under 300 words. End with Suggestions for this skill, or "none".
