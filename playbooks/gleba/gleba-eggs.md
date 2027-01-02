---
name: gleba-eggs
version: 7
description: "Load on Gleba before any work on pentapod eggs: the seed, the egg hold, restarting from one egg, blackout restart, fuel and egg sink, egg requests, hatching."
short: before any work on pentapod eggs
applies: starter-base-60, builder
---
# Pentapod eggs (2.1.28)
Read it with gleba-base. Eggs hatch after 15 min, so the seed and the sink come first.

## Seed and sink
- Until a heating-tower stands (rocket 3), never hold or stop science, even if packs rot: there is no sink, kept eggs hatch. The holds and sink below need the tower.
- Science takes eggs at 12 or more; above 20 a fast-inserter burns them in the heating-tower. Wire science's feed inserter to the egg cell's own feed chest (12 or more pentapod-egg there), and the sink inserter to the egg chest (more than 20).
- Never remove a hold without naming what protects the seed: unheld, science eats it.
- Never cap science or stop the egg consumer without that sink: the breeder's own eggs then age and hatch. The heating-tower burns even at full heat; a boiler only for used steam.
- One biochamber and one egg restart everything: 1 pentapod-egg and 30 nutrients in the input slot (not the fuel slot), 60 water, gives 2. Never mine or recycle your last biochamber.
- `check_freshness` before you carry or request an egg. `set_spoil_priority`: "fresh" on the inserters feeding the pack biochamber and any lab, "spoiled" on those feeding a heating-tower or taking spoilage out.
- Make packs only while a ship requests them; else eggs go to the sink. Before a ship takes agricultural-science-pack, `check_freshness` the source chest: ship only above 70 %.
- Breeder: no productivity modules, a fast-inserter for its nutrients. Two breeders hand each other an egg (long-handed-inserter both ways). Keep 2 egg chambers, each with an output inserter.
- Keep 2 spare biochambers in a chest, and parts for one more (20 iron-plate, 5 electronic-circuit, 1 landfill, 5 nutrients): one egg becomes a new chamber at once. A recycler gives a spare's egg back 1 time in 4.
- Under 20 eggs in stock, only the egg cell's feed chest requests pentapod-egg: every other egg request is 0.
- A read of an egg chest older than 15 min says nothing: `look_at` it before you request.

## Hatching
- Eggs hatch after 15 min, also in bags, chests and stopped machines: the wriggler (400 health) kills the unarmoured, dies after 50 s.
- Carry none past the walk home. Store none. When you stop science, stop the breeder too, keeping 1 egg in it. Loaded gun-turrets at egg cells.
- With eggs in the bag never wait and never walk off for parts: at once each egg goes into the egg biochamber, into a biochamber you craft (it needs no extra iron), or into the boiler.
- Chain stops: `pick_up_entity` the inserter at `at`+(6,1), `take_from` E and S all eggs but the seed, `insert_into` the heating-tower. Restart in 15 min or burn the seed.

## No egg left: sources in this order
Ready the chamber first (a biochamber, water, 30 nutrients). Keeping the seed afterwards: "Seed and sink".
1. A lone small egg raft (gleba-spawner-small): 1 to 3 eggs. Check with `look_threats` before any shot: no strafer, stomper or other raft within 100 tiles. `clear_nest` with `dry_run` true gives the turret creep (4 gun-turret; it does not clear it itself). One loaded gun-turret within 18 kills the raft in about 5 s. Wait 50 s, its 5 small premature wrigglers die alone; then walk over the drop to pick it up.
2. Old shells still standing (small-, medium- or big-stomper-shell; they do not decay): `mine` one for stone, spoilage and about every second time a half-spoiled egg. Leave it if home is over 6 min away. `look_around` where stompers died (`find_on_map` lists only our things).
3. Where artillery killed a nest, eggs lie on the ground: fetch them at once.
4. A spare biochamber in a recycler: the egg comes back 1 time in 4, one at a time, never the last. The recycler is made on Fulgora only.

Not a big raft, not another planet's eggs (they spoil in 15 min on the way). Biochambers, water and nutrients make no egg.

## Fetching eggs
- The 15 min run from the raft's death, on the ground too. Take them at once; if home is more than 8 min away by then, leave them: they hatch in the bag.
- A small raft gives 1 to 3 eggs, a normal one 9.
- Only a small raft with no strafer or stomper within 100 tiles. A medium strafer reaches 28, a gun-turret 18: such a group needs tesla-turret (30, no resistance) or artillery.
- rocket-launcher (range 36) from inside a ring of 3 to 4 gun-turret, shooting from about 34 tiles, took lone small rafts. Stand behind the turrets.
- Before a raid: a biochamber, water and 30 nutrients ready at home.
- Before leaving, have the way there and the way home point by point; no shortcut past another nest. Turrets of the creep stay.
- The seed chamber burns nutrients too: its fuel requester empty, the seed is lost.

## Restart after a blackout
In this order, each step read before the next:
1. Power: accumulators and boiler fuel. Boiler empty: `insert_into` 20 rocket-fuel, once.
2. assembling-machine-2 on nutrients-from-spoilage runs: requester asks spoilage 400, output to a provider.
3. Fruit chambers have fruit: tower holds seeds and has free soil.
4. Fuel every biochamber in one round: jellynut-processing, yumako-processing, bioflux, nutrients-from-bioflux.
5. Egg chamber last: 30 nutrients, water, then 1 egg.
6. Leave only when each step runs from its inserter, not from your bag.

## Power and spoilage
- Build step: feed the boiler from a requester-chest (10 rocket-fuel) by inserter, into the boiler only, so power lives when the chain stops.
- Boiler or heating-tower fuel, first to last: eggs, spoilage, spare fruit and seeds, rocket-fuel. Eggs and spoilage go to the heating-tower.
- Every biochamber and requester chest: one fast-inserter, `set_filter` spoilage, out to a provider chest. Input inserters: whitelist their item only. Never carry spoilage by hand: add the inserter.
