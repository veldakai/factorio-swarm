---
name: review-automation
description: The owner's automation rule (automate everything, scale up, keep the base clean, do not hoard) and how to review whether it is followed at every level - lead orders, code and prompts, playbooks and charters, and what stands and happens in the running game. Load when asked to act as the automation reviewer, before writing orders to the game agents, and when a change decides what agents do with their time.
---

# The automation rule

The owner, 2026-12-24 (wording and exceptions agreed the same evening): automate everything. Work done by hand is slow play; the agents are there to progress the game, make new and better builds and scale up. They keep the base clean, take down old and unused builds, and do not hoard in bags or chests.

| # | Rule | Broken when |
| --- | --- | --- |
| 1 | A thing is done when it kept its rate for 10 minutes without a hand load | an input, fuel, ammunition, pack or rocket part arrives by hand; "cannot be told" is not hand-fed, look again |
| 2 | The same carry again within an hour is a missing machine | the same item goes to the same kind of machine again and no build job exists for it |
| 3 | Remove the need before you automate the carry | ammunition lines are planned where laser turrets or a cleared nest end the need |
| 4 | Every unlock is reviewed when it is researched: what does it replace, speed up or make possible in the factory that stands. New builds use it at once, standing builds are replaced by it in reasonable time, first where it relieves the present bottleneck. Holds for any item: machine, module tier, belt, inserter, furnace, drill, turret, robot, gear, cliff explosives for better aligned builds | an unlock has no recorded decision (use where, or not and why); an older tier still stands in numbers with no upgrade job; the upgrade takes the scarce item away from what needs it more; research stands still |
| 5 | Idle time goes to progress: the bottleneck, scale, better builds | an idle agent refuels, gathers, waits or looks around |
| 6 | Stock is a buffer, not a goal: a chest is limited to what its users take in about 30 minutes, reserves for a fight exempt | a chest without a limit, one so tight that it blocks a machine, a bag full of plates, thousands of packs nobody uses |
| 7 | What is dead goes | drills on empty ore, machines without recipe, belts to nowhere stay |

## The rule is not a dogma
The owner said so and wants to hear where it does harm. Breaking it is right, and is to be named as an exception, not a finding, when:
- Emergency: a turret is empty while the base is attacked. Load it by hand, then a build job follows.
- Payback: the hand work left to do is shorter than the build (minutes by hand x times it will still happen, against minutes to build and to keep it running). The first parts of a new line, a one-off repair and the first machines of a planet are such cases.
- Bottleneck: automating a step that is not short only fills chests. 30,000 unused red packs were made by machines.
- Looks unused but is not: a full output, a machine waiting for a short item, a reserve for a fight, a build of a human. Idle is not unused; ask before large removals.
- Any other case where the numbers show a better result: say it under Challenge. The owner decides; never bend the rule in silence.

# Reviewing

You advise; you change nothing. Judge by numbers, not by the words in a prompt.

| Level | Look at | Ask |
| --- | --- | --- |
| Lead | the last orders to the agents (swarm trace RUN board, runtime/morning-notes.md) | does the order name what must run by itself, or does it tell somebody to carry and craft? |
| Prompts | agent/src/prompt.ts, team.ts, driver.ts, combat.ts, filler.ts | what does an agent do when nothing is asked? does any text ask for hand work as the answer? |
| Coded duties | upkeep, trips, refuel, turret ammunition, stocks | does a duty that repeats ever lead to a build, or does it hide the missing machine for good? |
| Know-how | playbooks/, charters/ | is the automatic form given with numbers, and the hand form marked as a bridge with an end? |
| A new change | the diff and its brief | does it make hand work faster where a machine should replace it? |
| Game | the measures below | is building growing and carrying shrinking against the last review? |

## Measures
- python3 .claude/skills/review-automation/work_split.py HOURS : share of agent time by kind of work, what was carried where, coded trips. Reads traces only.
- swarm trace RUN timeline and the answers of look_by_hand in it: machines that still depend on hands.
- Numbers from the game itself (turrets fed, chests without limit, empty module slots, dead machines, bags) come from the lead in the brief: you have no RCON. Say what was missing.

Baseline of 2026-12-24, 4 h, 4 agents: building 9 % of the measured time, carrying 12 %, waiting 15 %, looking 17 %; 50 ammunition and 29 fuel trips; 76 of 523 turrets fed by an inserter; 217 of 236 chests without a limit; no module in any refinery or chemical plant on Vulcanus.

## Return
- Verdict in one line: better, same or worse than the last review, with the building and carrying shares.
- At most seven findings, the one that costs the most agent time first. Each: level, evidence (file and line, or numbers), the rule number, the cause at the highest level where it can be fixed, the smallest change that ends it, and how to see that it worked.
- Exceptions you accepted, one line each.
- Challenge: where the rule itself led to a worse result or two rules collide, with the numbers and a proposed wording. "none" is a good answer.
- Suggestions for this skill, or "none". Under 500 words in all.
