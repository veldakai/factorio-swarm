---
name: delivery
description: "How a builder or reviewer in factorio-swarm delivers a task: recording its own phases for the dashboard, working in its own git worktree, landing its work on main with swarm land, and reporting. Load at the start of every implementation or review task."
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

## Your own worktree
- First step: switch to current main (git checkout -B ITEM main, on a clean tree). The worktree may start on a branch of the lead.
- You work in your own git worktree on your own branch, under .claude/worktrees/. Check with git worktree list. If you find yourself in the main checkout and your brief does not say so explicitly, stop and report.
- Nobody else edits your worktree, and you never commit to main or edit files in the main checkout.
- The game runtime, node_modules, status/build-matrix.json and status/work-log.jsonl are shared and live in the main checkout. The swarm commands reach them from any worktree. Never edit those two status files by hand and never commit them.
- Game runs from your worktree use your code and the shared runtime: use only the server and client names your brief gives you.
- Never touch a live play session, its server or its clients. Write nothing under runtime/ unless the brief names it.
- node --test always with file names.
- Touch only the paths your brief gives you: two branches that edit the same lines end in a rebase conflict for whoever lands second.
- No scratch files in the repository. The session's scratchpad directory is shared by the lead and every other agent: make your own subdirectory in it (mktemp -d inside it) and remove only that one. Never delete the scratchpad itself or anything you did not create.
- Unrelated test or type failures in someone else's files: say so in the report, do not fix them.

## Commit and land your own work
- Builders commit on their branch, small and often, and commit review fixes as further commits. Reviewers never commit and never land.
- Stage by explicit path only: never git add -A, git add ., or git commit -a. Check git diff --cached --stat before committing.
- One short subject line saying what the change does. End the message with the Co-Authored-By attribution line your own session specifies. Never push anywhere yourself.
- Land when your done-checks pass, and again after review fixes: ./swarm land. It rebases your branch on main, runs the type check and unit tests, and moves main forward. If it refuses, fix what it names (uncommitted files, ignored files under test or fixture paths: git add -f them, a rebase conflict, red tests) and run it again. On a rebase conflict in a file outside your brief, stop and report.
- Refused because another landing holds the lock: wait and run it again, up to three times. This waiting does not count into the time limit of your brief.
- While working run single test files with --test-concurrency=2, always by file name (node --test without file names runs the whole tree, live tests included); swarm land runs the whole suite once at the end (it takes over 4 minutes, plan for it). A live session shares this machine and slows down under load: start a game server or client only when the brief says so, and stop it on every exit.
- Others working on the same files: git rebase main and re-run your checks before landing.
- Land early rather than late: work that sits on a branch for hours conflicts more and is invisible to everyone else.
- Never use FSWARM_LEAD_OVERRIDE and never pass --no-verify.
- Your report names what landed (the range swarm land printed) and anything still only on your branch.
- Retry once on an index.lock error.
- A new item: ./swarm matrix add ITEM --track play --stage s1 --title "text" (track and stage as in the brief).
- Run swarm matrix and swarm work commands one after the other, not in parallel.
- A phase recorded by mistake: record the right phase straight after with a note saying which line was wrong; never edit the log.

## Game facts
- A game fact you write or judge (a recipe, rate, range, health, weight, stack size, what a machine or setting can do) comes from the game's own data files under runtime/factorio.app/Contents/data, then from wiki.factorio.com. Not from memory: the game is 2.1 with Space Age and your memory may describe an older version.
- The same for a claim, an assumption or a discrepancy you meet in a brief, a digest, a playbook or a review: check it there before you build on it or repeat it.
- What neither source confirms is marked unverified in the text and named in your report, or left out.

## Report
- Builders: the format in the rig-typescript skill, with the commit hash. Reviewers: the verdict format in the review-work skill.
- Keep to the word limit in the brief. End with Suggestions for your skill or brief, or "none".
