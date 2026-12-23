---
name: defence
version: 14
description: Load when the base burns coal or mines ore, when nests are near, or when biters attack.
applies: starter-base-60, builder
---
# Defence

Goal: turrets on the threatened side, fed by belt, before the first attack.

## When biters attack
An `ATTACK at x, y` line, or a player saying so, comes before your goal.
- The nearest agent goes: `fight` there, and says so. The other brings magazines or loaded turrets.
- A large attack: call `fight` at the loaded turrets the line names, not at a place among the enemy. `fight` does not walk into more than about 15 small or 2 medium biters in the open.
- Carry a gun with 10 or more magazines. Alone against many: stay near your turrets.
- Once researched, wear the submachine gun and heavy armour: `gear_up` (also after you died).
- Afterwards replace what `fight` says was destroyed, repair (`repair_area` there: it takes repair packs, turrets first), and check that the magazine belt is whole.

## Why attacks come
Pollution (per minute: boiler 30, burner drill 12, electric drill 10, assembler 4, furnace 2) spreads, and a nest the
cloud reaches sends biters. `look_threats` says where cloud and nests are and where turrets go: call it about every
10 minutes and after adding drills or boilers. Tell the human.

## Turrets fed by machine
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
- One block on each side of what must not stop (power plant, refinery, smelters, science): 12 to 16 turrets in 3 to 4 rows,
  3 tiles apart, 20 or more magazines in each. First the side where the last wave walked in.
- A finished block beats three half ones: place, load, then the next. An empty turret is worth nothing.
- Turrets, magazines and piercing rounds come from machines into a chest, all the time, before they are needed.
- Never walk to a crowd. Stand behind the nearest block or loaded turrets and `fight` from there, together.
- After the wave: turrets and magazines, power, the smelters, then the rest.

## Clearing a small nest (`clear_nest`)
Takes at most 5 spawners and 3 small worms, counting the whole linked base (nests within 40 tiles of the place, and all
linked by gaps of up to 40): aiming at a big base's edge does not make it small. One medium worm is possible with 20 turrets,
900 magazines (400 of them piercing), a submachine gun and heavy armour. Two medium worms or a big one: not at all.
A nest that keeps attacking the base is worth clearing: the attacks stop with it.
- Who goes: one agent, the one with the submachine gun. The others hold the base turrets and keep them loaded; go only
  then, and say so in chat.
- What to bring: `dry_run` says (`bring`, `lacking`). Up to 2 spawners and 3 worms: 4 turrets, 80 magazines (6 and
  120 are better). Bigger: 8 to 12 turrets and 300 to 400 magazines (5 spawners: 12, 400 and a submachine gun), max_seconds 420.
- A small nest takes about 2 minutes, 5 spawners about 5. If it breaks off or the time runs out, call it again: less is asked for (with a living medium worm the full kit, turrets still standing there count).
- A NOW order on the board and an attack on the base do not end the run; you see them when it returns.
- A chat line stops the run once no worm reaches you and no biters are within 20 tiles; you see it then. However a run ends you
  step out of every living worm's reach first. Stay out of it, then fetch the turrets it names.
- A crowd at the nest (`dry_run` sees more than 45 biters): bring 14 turrets and 500 magazines. A turret group stands first.
  Never run back over open ground without turrets near: biters are faster than you.
- Do not go in by hand. Small worms reach 25 tiles, turrets 18: do not build inside worm range.
