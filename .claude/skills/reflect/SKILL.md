---
name: reflect
description: For the lead engineer. How to review your own work on factorio-swarm, decide what should move to a skill, an agent, a new specialised role or an automation, and tell the owner. Load after every third accepted task, at the end of a session, and when the owner raises the same topic twice.
---

# Reflecting on your own work

The aim: whenever the owner notices a concern, somebody specialised already owns it, and you are spending yourself only on judgement.

## Look at
- What you did by hand more than once (typing log lines, relaying messages, editing files, re-running checks).
- What you wrote into more than one brief.
- What reviewers caught, and whether the same class came back.
- Where a report turned out false or a check of yours found what review missed.
- What the owner asked about or corrected. A topic the owner raises twice is a concern nobody owns yet.
- Your own share of cost (./swarm work usage) and what drove it: number of turns, size of context, large skills loaded into your context that a worker could have loaded instead.

## Decide, one per finding
| When | Then |
| --- | --- |
| A rule a worker should have known | A line in that worker's skill |
| A kind of work with its own know-how that an existing agent can do | A new skill, added to that agent |
| A recurring concern with its own data and know-how, whose output is advice or a decision input | A new specialised role: an agent plus its skill, on the cheapest model that can do it, read-only if it only advises |
| The same commands every time | A swarm command or a hook, built by a builder |
| Seen once, no harm done | Nothing; note it and move on |

A role is not a title. Create one only when you can say what it reads, what it returns, when it is called and who acts on its output. Remove a role that has not been used for several sessions.

When the owner has asked for the change, make it now. Otherwise the observe-first rule of the workforce skill applies.

## Roles
docs/workforce.md lists the current roles and the ones considered and rejected, with the reason. Check it before proposing a role, update it with every change.

## Tell the owner
One or two lines: what you saw, what you changed. No report when nothing changed.

## Keep your own cost down
- Fewer, fuller turns: act on several results at once instead of one round trip per notification.
- Let workers load large reference skills; ask them for the conclusion.
- Delegate reading; keep decisions.
