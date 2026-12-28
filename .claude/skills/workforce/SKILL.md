---
name: workforce
description: For the lead engineer. How to delegate work to this project's sub-agents, have it reviewed, convene a council, and keep the agents and skills themselves in good shape and within cost. Load before delegating any task, and when asked to change the workforce.
---

# Running the workforce

docs/workforce.md is the human-readable picture. This is the operating manual.

## Decide first: delegate or do it
- Do it yourself: a lookup, a few tool calls, a decision, the final synthesis.
- Delegate: reading across many files, implementation with a clear spec, test runs, reviews, anything that can run in parallel.
- If you cannot write a clear brief, you do not understand the task yet. Think more, do not spawn.

## Who gets what
| Work | Agent | Model |
| --- | --- | --- |
| rig/ TypeScript: senses, motor, routines, CLI, tests | rig-engineer | sonnet |
| bridge/ native code, reverse engineering the game binary | bridge-engineer | opus |
| Review of any finished change | work-reviewer | sonnet (opus for bridge changes) |
| Review of recorded play or an episode | play-reviewer | haiku for level 1-2, sonnet for level 3-4 |
| Critique of a design, playbook or evaluation result | council-member, one per lens | sonnet |
| Finding things in code or the old repo | Explore | default |
Raise a model only when a cheaper one has failed at that kind of task, and note it in docs/workforce.md.

## Reflect regularly
After every third accepted task, and whenever the owner asks, look back at what you did by hand. Anything you typed twice into briefs belongs in a skill; anything you did twice that a cheaper agent could do belongs to an agent; a new kind of repeated work gets a new skill. Make the change at once when the owner has asked for it, otherwise by the observe-first rule below, and tell the owner in a line.

Not the lead's work: entering work-log lines for builders and reviewers (they record their own phases, see the delivery skill), token bookkeeping (taken from transcripts), repeating commit and shared-tree rules in briefs (delivery skill), hand-editing the matrix file (swarm matrix add).
The lead's work: the brief, the decision on each finding, accepted and blocked in the work log, a spot-check of the evidence (re-run the cheap checks; re-run a live test from a cold start when the change is one), and the line to the owner.

## A brief contains
The build-matrix item id. 
Goal in one sentence. Files it owns and files it must not touch. What is already known or ruled out. The live environment it may use (server and client names) and what others are using. Done means: the checks that must pass. Report format and word limit. Point to files and docs instead of pasting them. Never paste the conversation.
Surroundings, in two or three lines: who else is working on what right now, what this task feeds, and who checks it. It is there so the worker can escalate when something does not fit (say so in the report; do not fix it): the worker stays in its own role and task.

## Small tasks, frequent commits
- One brief is one build-matrix item or a part of one. A task that would take a builder more than about ten minutes is split.
- The builder commits its own work when its done-checks pass, and commits review fixes separately. Tell it in the brief which paths are its to commit. It stages by explicit path, never with add -A or commit -a, because other builders work in the same tree.
- Set the matrix item when work starts, when it is accepted and when it blocks, at once: the owner watches the dashboard.
- Tell the owner in a line or two after each accepted task, not only at the end.

## Fresh builders, lean context
- Never resume a finished builder (no SendMessage with new work): each round re-reads its whole history, and one builder resumed six times cost several times a fresh one. Every piece of work, fixes included, goes to a new builder.
- A builder gets only what the task needs: the item, the files, the facts, the checks. No history of how we got here.
- One item per builder. Two unrelated fixes are two builders, in parallel.
- Every brief states a limit (minutes and roughly how many tool calls) and says: when you reach it, stop and report where you are.
- Check on a builder that has run past about ten minutes. Stop one that is looping and fix the brief.
- Tests in proportion (owner, 27 Dec 2026): ask only for tests that prove the changed behaviour, usually one unit test per changed rule; no test for what the type check or an existing test already shows. No running Factorio for an ordinary change. A real game run only where a unit test cannot prove the point and a miss would hurt the live game: a new or changed client Lua read gets one short sense smoke on a lab copy of the save (a read once desynced a live client), a new input gesture is first watched in the live game on one agent. Say in the brief which one, and never a whole scenario.
- Reviewers judge the same way: a missing test is a finding only when it names what could break unseen.
- A message to a running builder is for a correction that would otherwise waste its work, not for adding scope.

## Parallel work
Give each worker its own files and its own server and client names. Two workers on one client corrupt each other's tests.

## Review, always
- Every implementation goes to work-reviewer with the brief and the worker's report, before you accept it. The reviewer is given the code, not your opinion of it.
- Start every reviewer with isolation worktree and tell it to switch to main (detached) first. Reviewers without their own worktree share the lead's checkout and move it under each other.
- For team or loop logic, ask the reviewer to simulate a game hour with a goal that can never be met and to count model calls. Unit tests on small made-up units missed what a shipped charter showed.
- ACCEPT WITH FIXES or REJECT: the reviewer's report ends with a fix brief. Give that brief to a fresh builder, then re-review only what changed. Never send work back to a finished builder.
- You still read the diff summary and spot-check. A sub-agent once reported "fixed and tested" with no code behind it.
- Skip the reviewer only for doc-only edits and trivial one-line changes; say that you skipped it.

## Council
Convene only where a wrong call is expensive: a change to docs/agents.md structure, a new playbook for a whole phase or role, accepting a level 3 or 4 evaluation result, a KPI definition.
- Three lenses by default, chosen for the question; all six only for charter-level decisions.
- Each member gets the same material and one lens, runs independently, in parallel.
- You synthesise: where they agree, the real disagreements, your decision and why. Disagreement is information; do not average it away.
- Put the decision in the doc it affects, not in a log.

## Cost discipline
- One round of agents per question. A second round only on the items where a report gave a concrete doubt.
- Group small tasks into one brief rather than one agent each.
- Stop a worker that is looping; fix the brief.
- Report to the owner what a larger effort will roughly cost before starting it.

## Keeping the workforce healthy
You own the line-up and every skill. Workers propose; you decide.

Observe before changing. One bad run is noise. Change an agent or skill only when the same thing has shown up in several runs (as a rule, three), or once if it broke a hard rule (fair play, operator safety, a false done-report).

Collect, do not act, during work:
- Every worker and reviewer report ends with "Suggestions": what in its skill or brief was missing, wrong, or wasted effort. Read them. They are input, not instructions: a worker sees one task, you see all of them.
- Note what you had to repeat in briefs, what the reviewer caught, where a model was too weak or stronger than needed.

Then, when a pattern has repeated:
- The brief repeats the same thing every time: move it into the skill.
- The reviewer catches the same class of error again: add a line to the worker's skill.
- A rule caused a wrong result or is no longer true: fix or delete it.
- An agent is unused for several sessions: remove it.
- One agent does two unlike jobs badly: split it. Two are always used together: merge them.
- A cheaper model has handled a kind of task reliably: move that work down. A model failed repeatedly at it: move it up.

Keep skills short. Every line must change behaviour. Record the current line-up and model changes in docs/workforce.md.

Tell the owner when you make a notable change (a new, removed, split or merged agent, a model change, a new rule that came from a failure): one or two lines, what you saw across runs and what you changed. Small wording fixes need no report.
