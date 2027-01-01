---
name: defence
version: 27
description: Load when the base burns coal or mines ore, when nests are near, or when biters attack.
applies: starter-base-60, builder
---
# Defence

Goal: laser turrets on power on the threatened side before the first attack. Before `laser-turret` is researched: gun turrets fed by belt.

## When biters attack
Turrets and robots defend, not you. `Attack at x, y: held by 24 turrets`, or another line that says to keep on with your work: do so.
Do not go and look, do not `fight` there: the rows hold it, and before them worms and spitters kill you.
Only an `ATTACK at x, y` line that says go, or a player asking, comes before your goal.
Lasers or poles under a nest are bait, meant to be shot at: do not go there; an `ATTACK at the front` line means stand at its roboport.
- The one called goes: `fight` there. Nobody else, unless it asks for help.
- A place that calls again and again lacks turrets, power or robots: build 8 or more lasers with power there, by `robot_build`.
- Without armour, hurt or just back from a death: stay behind the turrets.
- A large attack: call `fight` at the loaded turrets the line names, not at a place among the enemy. `fight` does not walk into more than about 15 small or 2 medium biters in the open.
- Carry a gun with 10 or more magazines. Alone against many: stay near your turrets.
- Never go about without armour. Heavy armour (100 copper, 50 steel) comes by itself after a respawn when the team's chests hold the plates; `gear_up` makes it and the submachine gun from your bag.
- Once energy-shield-equipment is researched: `gear_up` with armour modular-armor. In all 54 advanced circuits, 115 steel, 7 solar panels and 5 batteries; it names what is missing and where it lies. The shields take the first hits and load again by day.
- power-armor only when an order says so: its 50 processing units are for rockets.
- Your corpse holds your armour with its grid: fetch it when the place is quiet, it is worn again by itself.
- With laser-turret researched, `rebuild_losses` puts a laser where a gun turret fell: take them from the chest the job names. Where
  it puts a gun turret back all the same, `lasers_missing` says why: end that with lasers on power, then `robot_remove` the gun turret.
  Make and carry no magazines for it. A laser without power is not done: bring power.
- Afterwards replace what `fight` says was destroyed, repair (`repair_area` there: it takes repair packs, turrets first), and check that the lasers there have power. In reach of a worm or nest rebuild nothing: `remove_ghosts`, or robots go on with it.

## Use what is researched
- `laser-turret`: new turrets for base defence are laser-turrets where power reaches (20 steel-plate, 20 electronic-circuit,
  12 battery; 2x2, range 24, no ammunition; 24 kW idle, 1.2 MW firing). At night: playbook automation. `clear_nest` and
  `tank_nest` still take gun-turret: never lasers there.
- Under fire or near a nest, inside a roboport's square: a row of laser-turret with poles by `robot_build`, from a safe place. To kill the nest: `laser_strike`, below.
- With laser-turret researched gun turrets are obsolete (not on Gleba): craft, carry and load no magazines for them. Once the
  lasers at a place have power, take your own team's gun turrets down with `robot_remove`; their rounds go to military science.
  Ask in chat before touching a human's turret.
- `flamethrower`, oil near: flamethrower-turret (30 steel-plate, 15 iron-gear-wheel, 10 pipe, 5 engine-unit; 2x3, range 30,
  blind under 6 tiles) behind gun or laser turrets; crude, heavy or light oil by `route_pipe`. No power needed.
- Resistances: biters take full laser and fire; big and behemoth ones shrug off much of each bullet (piercing or better). Nests and
  worms resist fire: no flame on them. Big and behemoth worms resist lasers too. Table: playbook combat.

## Why attacks come
Pollution (per minute: heating tower 100, big mining drill 40, boiler 30, burner drill 12, electric drill 10, pumpjack 10, assembling
machine 1 4, furnace 2) spreads, and a nest the
cloud reaches sends biters. `look_threats` says where cloud and nests are and where turrets go: call it about every
10 minutes and after adding drills or boilers. Tell the human.
Efficiency modules in drills facing nests cut their pollution: put them in first (`insert_into`).
Each destroyed nest raises evolution as much as 2222 pollution: kill those in the cloud, within 100 tiles of its edge or blocking, not others.

## Gun turrets fed by machine (only before `laser-turret` is researched)
- One assembling machine on a plate belt (the mall's, or one by the turrets), recipe firearm-magazine (4 iron plates): 24 a minute with two input inserters (12 with one), 96 plates.
- Its magazines ride a belt along a group of 4 to 8 turrets. One electric inserter from the belt into each turret,
  powered by a pole (a burner inserter would starve: no fuel on that belt). It stops at 10 in the turret.
- A turret firing without pause uses 60 a minute and an inserter brings 50, so the 10 inside last a minute. A yellow
  belt carries 900: enough for 15 turrets firing at once. The stock on the belt covers the attack.
- Groups on one belt, not far-apart pairs: they cover each other and one belt feeds all.
- Loading by hand is the bridge until that belt arrives.

Gun turret: 20 iron plates, 10 gears, 10 copper plates, research `gun-turret`; range 18 tiles. Stand a group between the
nest and the drills and boilers, beside the ore, never on it.

## Large waves (medium biters and spitters)
From about evolution 0.35 waves of 50 to 180 come from every side, several at once. Measured: a block of 16 loaded turrets
killed 164 and 180 without losing one; 86 walked through a side with no block and tore down a factory quarter. Pairs and
lines of 7 were overrun.
- One block on each side of what must not stop (power plant, refinery, smelters, science): with `laser-turret`, laser turrets
  on power; before it, 12 to 16 gun turrets in 3 to 4 rows, 3 tiles apart, 20 or more magazines in each. First the side where the last wave walked in.
- Every defence roboport keeps 20 construction-robot and 50 repair-pack in its network, and spare laser-turrets in a chest.
- A firing laser draws 1.2 MW, more with each laser-shooting-speed: add no row the network cannot feed.
- A finished block beats three half ones: place, power (or load), then the next. A turret without power or ammunition is worth nothing.
- Turrets come from machines into a chest, all the time, before they are needed.
- Never walk to a crowd. Stand behind the nearest block or loaded turrets and `fight` from there, together.
- After the wave: turrets, power, the smelters, then the rest.

## Killing nests with lasers (`laser_strike`)
Which first: the one the owner or lead names, then the one that blocks what the team needs next, then those the pollution reaches. Not every nest.
Robots place the lasers, nobody walks there. Stay at the store or farther back, not right behind the last block: an enemy near you ends the call, and walking near the nest kills you.
Power first: a block gets its substation or poles alone, and only when they have power all its lasers at once. Lasers draw every enemy and
cannot shoot without power; a substation is mostly left alone.
1. Roboport 35 to 50 tiles from the nest, out of the worms' reach, on the power network; `dry_run` names a place. In it 25 or more idle construction-robot (fewer only take longer).
   A store goes only inside charged lasers, or 6 to 8 go up round it before any goods go in; never overnight without them; keep all robots on one front.
2. The store beside it, before the first ghost: a passive-provider-chest with lasers, substations (or medium-electric-pole), for a single `strike` also repair-pack, and a storage-chest.
   Link this roboport to the mall's network by roboports about 50 tiles apart. At the front a buffer-chest with `chest_request` for the `dry_run` amounts: robots fill it.
   Carry by hand only for the first block. For far over 30 lasers, have a second block in the store first.
3. Small nest: `action` strike, one block. Too strong for that, or deep: `action` creep, block after block, 8 to 10 tiles forward each, in the cover of those behind.
4. Worms outrange a laser (24 tiles): a block they hit without being hit stays as bait. It keeps them busy and shoots the biters that run at the line,
   while the next block goes up in front of it, until one reaches the worms. Its losses are the price: spare lasers in the store.
   For a creep keep repair packs out of the roboport and the store until the nest is dead: bait is replaced, not mended (robots die mending it).
5. Call the same again until the nest is dead; it goes on from what stands. A call that was cut leaves a block that holds: do not clear its ghosts, do not start elsewhere.
6. The square ends: build the roboport it names behind the front block, robots and store too, then go on.
7. Dead, not before: `action` outpost at the front block (6 lasers stay), `take_back` at the others, then the next nest.
A block shrinks: it mends itself while lasers and robots are in the network. Bring those, draw nothing by hand.
Stop when it gave up twice at the same place: look why (robots, power, a wave), and say what is lacking.
Lasers too weak for one block: go on with creep, do not wait. Meanwhile queue laser-weapons-damage and laser-shooting-speed; they need
military-science-pack, and when no machine makes it, build that line.

## Clearing a small nest (`clear_nest`)
Only while the biters are small: once a big biter, a medium spitter or a big spitter has been seen it refuses every nest, and at
the first sight of one it turns back. Do not go in another way then: hold the base with the blocks above, piercing rounds,
flamethrower turrets and damage research. For the nest itself, once construction robots and laser-turret are there: `laser_strike` (creep for large nests), for any
size. Only before that use `tank_nest` (a tank and 20 gun turrets, up to 8 spawners
and worms together): call it with `dry_run` first, bring what `lacking` names, call it again when it ends early. If it names a nest
that has to go first, take that one first. On foot only some lab runs did it, and large nests are not solved.

| Nest, counted whole | Bring (all with a submachine gun but the first) |
| --- | --- |
| up to 2 spawners and 3 small worms | 4 turrets, 80 magazines (6 and 120 are better) |
| up to 5 spawners and 5 small worms, 8 together | 8 to 12 turrets, 300 to 400 magazines |
| up to 4 spawners and 6 small worms, 10 together | 20 turrets, 1100 magazines |
| up to 5 spawners, 4 small and 2 medium worms, 11 together | 20 turrets, 900 magazines (400 of them piercing), heavy armour |

Once medium biters or spitters were seen, no trip starts without 400 piercing-rounds-magazine in the bag or gun (a rule, not a measured
figure). Without them, leave the nest and hold that side with loaded turrets.
Carry piercing rounds on the way there too: turrets with plain magazines hardly hurt a big biter.
Bigger ones and any big worm: not at all. Whole means the nests within 40 tiles of the place and all linked by gaps of up to 40:
aiming at a big base's edge does not make it small. A nest that keeps attacking the base is worth clearing: the attacks stop with it.
- Armour: with more than 1 spawner it does not go without armour worn. Light armour (40 iron plates) is enough where no medium worm stands.
- Who goes: one agent, the one with the submachine gun. The others hold the base (laser turrets need nothing; before them, keep the gun turrets loaded); go only
  then, and say so in chat.
- `dry_run` says exactly what this nest needs (`bring`, `lacking`). For more than 2 spawners or 3 worms max_seconds 420.
- A small nest takes about 2 minutes, 5 spawners about 5. If it breaks off or the time runs out, call it again: less is asked for (with a living medium worm the full kit, turrets still standing there count).
- A NOW order on the board and an attack on the base do not end the run; you see them when it returns.
- A chat line stops the run once no worm reaches you and no biters are within 20 tiles; you see it then. However a run ends you
  step out of every living worm's reach first. Stay out of it, then fetch the turrets it names.
- A crowd at the nest (`dry_run` sees more than 45 biters): bring 14 turrets and 500 magazines. A turret group stands first.
  Never run back over open ground without turrets near: biters are faster than you.
- Do not go in by hand. Small worms reach 25 tiles, turrets 18: do not build inside worm range.
