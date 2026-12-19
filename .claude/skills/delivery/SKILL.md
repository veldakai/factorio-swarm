---
name: delivery
description: How a builder or reviewer in factorio-swarm delivers a task: recording its own phases for the dashboard, working in a tree shared with others, committing its own work, and reporting. Load at the start of every implementation or review task.
---

# Delivering a task

Your brief names one build-matrix item id (ITEM below). The owner watches the dashboard, which is fed by the work log. You keep your own part of it true; nobody does it for you.

## Record your phases
- Builder, when you start: ./swarm work phase ITEM build --agent YOUR_AGENT_TYPE --model YOUR_MODEL_ID --note "one line: what you are doing"
- Builder, when you start on review findings: the same with fix, and the note says what is being fixed.
- Reviewer, when you start: the same with review.
- Anyone who cannot proceed: ./swarm work phase ITEM blocked --note "why", then stop and report.
- Do not record accepted or committed, and do not record spend: the lead does the first, and spend is taken from the transcripts.
- A task that outgrows its estimate on the dashboard is fine; a task that changes scope is not: report instead.

## A shared working tree
- Other builders work in the same tree at the same time. Touch only the paths your brief gives you.
- Re-read a shared file (a doc, cli.ts, run.ts) from disk right before you edit it. A builder once overwrote a doc section another had added two minutes earlier.
- No scratch files in the repository: use a temp directory and remove it.
- Unrelated test or type failures in someone else's files: say so in the report, do not fix them.

## Commit your own work
- Builders commit when their done-checks pass, and commit review fixes as a further commit. Reviewers never commit.
- Stage by explicit path only: never git add -A, git add ., or git commit -a. Check git diff --cached --stat before committing.
- One short subject line saying what the change does. End the message with the Co-Authored-By attribution line your own session specifies. Do not push.
- status/build-matrix.json and status/work-log.jsonl change all the time: include them in your commit when they are modified, by path.
- A shared file (cli.ts, tools.ts, player.ts, a doc) may hold another builder's uncommitted hunks. git commit PATH takes the whole working-tree file, so it would commit their work too. Stage only your own hunks (write your patch with git diff, trim it to your hunks, git apply --cached), check git diff --cached, then commit without a path.
- Retry once on an index.lock error.
- Run swarm matrix and swarm work commands one after the other, not in parallel.
- A phase recorded by mistake: record the right phase straight after with a note saying which line was wrong; never edit the log.

## Report
- Builders: the format in the rig-typescript skill, with the commit hash. Reviewers: the verdict format in the review-work skill.
- Keep to the word limit in the brief. End with Suggestions for your skill or brief, or "none".
