---
name: gleba-eggs
version: 2
description: "Load on Gleba before any work on pentapod eggs: the seed, the egg hold, restarting from one egg, egg requests, hatching."
applies: starter-base-60, builder
---
# Pentapod eggs (2.1.28)

Read it with gleba-base.

## Keep the seed
- Hold science's feed inserter by a wire that reads the egg cell's own feed chest: enabled
  only at 12 or more pentapod-egg there. A condition that reads the science requester never
  opens.
- Never remove a hold without naming what protects the seed: unheld, science eats it.
- Restart from one egg: 1 pentapod-egg and 30 nutrients in the input slot (not the fuel
  slot), 60 water, gives 2; ten minutes later there were 71.
- Under 20 eggs in stock, only the egg cell's feed chest requests pentapod-egg: every
  other egg request is 0.
- Cell running and science not eating: eggs pile up and hatch. Cap the feed chest's
  request at 14 and keep science's request on.

## Hatching
- Eggs hatch after 15 min, also in bags, chests and stopped machines: the wriggler (400
  health) kills the unarmoured, dies after 50 s.
- Carry none past the walk home. Store none. E off while S stands. Loaded gun-turrets at
  egg cells.
- Chain stops: `pick_up_entity` inserter 6.5, 1.5, `take_from` E and S all eggs but the
  seed, `insert_into` the boiler. Restart in 15 min or burn the seed.

## Fetching eggs
- The 15 min run from the raft's death, on the ground too. Take them at once; if home is
  more than 8 min away by then, leave them: they hatch in the bag.
- Only a small raft with no strafer or stomper within 100 tiles. A medium strafer reaches
  28, a gun-turret 18: such a group needs tesla-turret (30, no resistance) or artillery.
- Before leaving, have the way there and the way home point by point; no shortcut past
  another nest. Turrets of the creep stay.
- The seed chamber burns nutrients too: its fuel requester empty, the seed is lost.
