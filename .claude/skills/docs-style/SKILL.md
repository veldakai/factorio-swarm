---
name: docs-style
description: Writing style for documentation in this repository (README, docs/). Load before writing or editing any documentation here.
---

# Documentation style

The reader is a human who wants to understand quickly, and may be reading during a live stream.

- Lead with what the thing is and whether it works. Then how to use it. Internals last.
- Short sentences, plain words. Define a term once, then use the same word every time (routine, reflex, playbook, charter, look).
- Tables for anything with rows of the same shape: commands, options, rules, comparisons.
- A small diagram or code block when it replaces a paragraph.
- State the status honestly: working, designed, not verified. Say what has not been tested.
- Document what is, not how we got there. No decision logs, no history, no session notes.
- Measured facts carry their conditions (game version, window size).
- One topic per file. Link instead of repeating.
- Change the doc in the same change as the behaviour. A doc that is no longer true is a bug.
- Wrap at about 90 columns. No trailing summary sections.
