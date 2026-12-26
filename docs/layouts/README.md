# Layouts
`liquefaction-nauvis.json`: coal liquefaction on Nauvis at x -212..-178, y 68..94, every entity
in build order (groups of at most 18), with its water, coal and priming lines. Built and run
on a lab copy of the live save (game 2.1.28). Agents build it with the tool `build_layout`
(docs/routines.md): built by it in a lab copy, not yet in a play session.
Measured over 5.6 game minutes: plastic bar 56 a minute, sulfur 53 a minute, coal about 276
a minute (refineries 239, plastic 28, boiler about 9). Power about 1.9 MW, computed from
machine ratings, not measured. No refinery or chemical plant reported a full output, and the
loop restarted after a coal cut. First heavy oil comes through a temporary pipe from the old
refineries: keep it until both new ones work (the group's note).

`refinery-nauvis.json`: a second oil refinery block on Nauvis at x -240..-183, y 168..198,
with its crude, water and coal-feeder lines. 3 refineries, 1 heavy and 3 light cracking
plants, 6 plastic plants, 1 sulfur plant, no modules. Built on a lab copy of the live save
(game 2.1.28) by script, not by a player or `build_layout`.

| Measured over 5.8 game minutes | a minute |
|---|---|
| crude oil used | 3600 (refineries at full speed) |
| plastic bar | 284 |
| sulfur | 45 |
| coal used | 142 |
| petroleum made | about 3500, all used by the plants |

- Crude on the copy came from an infinity pipe. The new wells make about 860 a second x
  0.1 = 86, the old ones 25: about 111 for 140 of demand (old 80, this block 60).
- The plants can take 150 petroleum a second and 58 are made, so they often wait for it.
  Nothing reported a full output. More users join at the pipe end -199.5,178.5.
- Coal: requester chests (set each to 50 coal by hand), fed by one inserter from the coal
  belt at -115.5,93.5. Held over the run; live coal output was below use before this.
- Power about 4 MW, computed from machine ratings, not measured.
- Water comes from the pipe at -150.5,138.5 (segment stays under 320 tiles). Crude joins the
  wells' pipeline at -280.5,163.5: no pump for this branch, the new field's line needs one.
- Product chests are not emptied by the block: full chests stop the plants.
- Not tested: walking between the pipe rows while building.
