# Lessons from the previous project

`agentic-factorio` (the neighbouring repository) won Space Age with one Claude Opus player
over 25 days and about 451 in-game hours, moving a scripted character by Lua on the server.
These lessons are starting points, not rules: each was true there and may be wrong here.

## Gameplay

- **Automate early.** The agent became a servant of its own machines: half its time went to
  refuelling and carrying. Keep the burner phase short.
- **Hand-fed links fail.** Boilers, coal, steel and whole outposts ran dry because they
  depended on the agent's rounds. Treat each as debt with an age.
- **Copper before red science, coal mining before boilers.** Seeds ran 45 to 55 minutes
  behind a human at red science mostly for this.
- **Build for the next two milestones in one trip.**
- **Keep 25% power headroom.**
- **Use waits.** Increase production instead of waiting for a long time.
- **Size science to demand**, per pack, on its own lane.
- **Late game is logistics.** Eight ships were lost to supply shortages, none to hull
  design. Count every consumable for the whole route.

## Agents

- **Believe the game, not your notes.** It planned on 75 iron per minute from drills that
  had run dry. Re-read state before planning.
- **Trace bottlenecks backwards** from the labs to the ore; measure rates over at least
  three minutes.
- **A step must not start a project.** A "research step" once started a production chain and
  starved the planner. Give the planner a turn on a fixed cadence.
- **Verify through the real path.** Admin-style placement ignores collisions, so tests that
  used it passed while real placement failed.
- **Alerts are observations.** Put them in front of the agent.
- **Codify what repeats**, once it shows up on several seeds.
- **Check a sub-agent's diff.** One "fixed and tested" report had no code behind it.
- **Prune notes.** Lesson files passed 100 KB and became unreadable.
- **Measure cost from the start.** It never was there.
