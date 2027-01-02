---
name: defence
version: 28
description: Load when the base burns coal or mines ore, when nests are near, or when biters attack.
short: biters attack or nests are near or the base pollutes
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
- A large attack: `fight` from the loaded turrets the line names.
- Carry a gun with 10+ magazines and never go without armour (`gear_up`).
- power-armor only when an order says so: its 40 processing units are for rockets.
- Your corpse holds your armour with its grid: fetch it when the place is quiet, it is worn again by itself.
- With laser-turret researched, `rebuild_losses` puts a laser where a gun turret fell: take them from the chest the job names. Where
  it puts a gun turret back all the same, `lasers_missing` says why: end that with lasers on power, then `robot_remove` the gun turret.
  Make and carry no magazines for it. A laser without power is not done: bring power.
- Afterwards replace what `fight` says was destroyed, repair (`repair_area` there: it takes repair packs, turrets first), and check that the lasers there have power. In reach of a worm or nest rebuild nothing: `remove_ghosts`, or robots go on with it.

## Large waves (medium biters and spitters)
From evolution 0.35: 50 to 180 biters from several sides at once. A block of 16 turrets holds; lines of 7 are overrun.

- One block on each side of what must not stop (power plant, refinery, smelters, science): with `laser-turret`, laser turrets
  on power; before it, 12 to 16 gun turrets in 3 to 4 rows, 3 tiles apart, 20 or more magazines in each. First the side where the last wave walked in.
- Every defence roboport keeps 20 construction-robot and 50 repair-pack in its network, and spare laser-turrets in a chest.
- A firing laser draws 1.2 MW, more with each laser-shooting-speed: add no row the network cannot feed.
- A finished block beats three half ones: place, power (or load), then the next. A turret without power or ammunition is worth nothing.
- Turrets come from machines into a chest, all the time, before they are needed.
- Never walk to a crowd. Stand behind the nearest block or loaded turrets and `fight` from there, together.
- After the wave: turrets, power, the smelters, then the rest.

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

## Gun turrets (only before `laser-turret` is researched)

- A magazine machine (playbook mall) onto a belt past groups of 4 to 8 turrets, an electric inserter into each; one yellow belt feeds 15 firing. Load by hand only until the belt arrives.
- 12 to 16 in a block between the nest and the drills and boilers, beside the ore, never on it.
- Gun turret: 20 iron plates, 10 gears, 10 copper plates, research `gun-turret`; range 18 tiles.

## Why attacks come
Pollution (per minute: heating tower 100, big mining drill 40, boiler 30, burner drill 12, electric drill 10, pumpjack 10, assembling
machine 1 4, furnace 2) spreads, and a nest the
cloud reaches sends biters. `look_threats` says where cloud and nests are and where turrets go: call it about every
10 minutes and after adding drills or boilers. Tell the human.
Efficiency modules in drills facing nests cut their pollution: put them in first (`insert_into`).
Each destroyed nest raises evolution as much as 2222 pollution: kill those in the cloud, within 100 tiles of its edge or blocking, not others.

## Killing nests with lasers (`laser_strike`)
Which first: the one the owner or lead names, then the one that blocks what the team needs next, then those the pollution reaches. Not every nest.
Robots place the lasers, nobody walks there. Stay at the store or farther back, not right behind the last block: an enemy near you ends the call, and walking near the nest kills you.
Power first: a block gets its substation or poles alone, and only when they have power all its lasers at once. Lasers draw every enemy and
cannot shoot without power; a substation is mostly left alone.
1. Roboport 35 to 50 tiles from the nest, out of worm reach, powered, 25 or more idle construction-robot (fewer only take longer).
   `dry_run` says 'no working roboport' and names a place: build it (`robot_build`; by hand (`build_plan`) if no square covers it) and wait for power before calling again.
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

## Small nests

Robots and lasers: `laser_strike` for any size. Before: `tank_nest` or, while only small biters, `clear_nest`; `dry_run` first (playbook combat).
