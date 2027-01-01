---
name: gleba-eggs
version: 3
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
- With one biochamber standing, one egg restarts everything: 1 pentapod-egg and 30
  nutrients in the input slot (not the fuel slot), 60 water, gives 2; ten minutes later
  there were 71. Never mine or recycle your last biochamber.
- Reserve that cannot spoil: spare biochambers in a chest; a recycler gives the egg back
  1 time in 4.
- Above that seed, never stop or cap the egg consumer unless surplus eggs can burn: the breeder's own
  eggs then age and hatch (2 % to 58-73 % spoiled in 6 minutes).
- Breeder: no productivity modules (four productivity-module-2 cost 30 % of the eggs),
  a fast-inserter for its nutrients. Two breeders hand each other an egg
  (long-handed-inserter both ways).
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

## Old shells
A dead stomper leaves a shell (small-stomper-shell, medium-, big-) that does not decay.
`mine` it: stone, spoilage and, about every second time, a fresh pentapod-egg. For a
restart, fetch eggs from old shells before you attack a raft.

## Fetching eggs
- The 15 min run from the raft's death, on the ground too. Take them at once; if home is
  more than 8 min away by then, leave them: they hatch in the bag.
- Only a small raft with no strafer or stomper within 100 tiles. A medium strafer reaches
  28, a gun-turret 18: such a group needs tesla-turret (30, no resistance) or artillery.
- rocket-launcher (range 36) from inside a ring of 3 to 4 gun-turret, shooting from about
  34 tiles, took lone small rafts. Stand behind the turrets.
- Before a raid: a biochamber, water and 30 nutrients ready at home.
- Before leaving, have the way there and the way home point by point; no shortcut past
  another nest. Turrets of the creep stay.
- The seed chamber burns nutrients too: its fuel requester empty, the seed is lost.
