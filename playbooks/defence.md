---
name: defence
version: 10
description: Load when the base burns coal or mines ore, when nests are near, or when biters attack.
applies: starter-base-60, builder
---
# Defence

Goal: turrets on the threatened side, fed by belt, before the first attack.

## When biters attack
An `ATTACK at x, y` line, or a player saying so, comes before your goal.
- The nearest agent goes: `fight` there, and says so. The other brings magazines or loaded turrets.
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

## Clearing a small nest (`clear_nest`)
Takes at most 2 spawners and 3 small worms, counting the whole linked base (nests within 40 tiles of the place, and all
linked by gaps of up to 40): aiming at a big base's edge does not make it small. `dry_run` names what you lack (at
least 4 turrets, 80 magazines and a gun; a submachine gun is much better than a pistol). Go only when a teammate covers
the base, and say so. About 2 minutes; 4 or 5 of 6 turrets come back. A chat line stops the run: you step back out of
reach; stay out of worm range, then fetch the turrets it names. A bigger nest: leave it, strengthen that side. Do not
go in by hand. Small worms reach 25 tiles, turrets 18: do not build inside worm range.
