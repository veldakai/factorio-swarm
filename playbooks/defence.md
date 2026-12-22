---
name: defence
version: 6
description: Load when the base burns coal or mines ore, when nests are near, or when biters attack.
applies: starter-base-60, builder
---
# Defence

Goal: turrets with magazines stand on the threatened side before the first attack.

## When biters attack
An `ATTACK at x, y` line, or a player saying so, comes before your goal.
- The nearest agent goes: `fight` at that place. Say in chat that you go.
- The other one brings magazines, or gun turrets with magazines, and sets them up there.
- Carry a gun with 10 or more magazines at all times (4 iron plates each, crafted by hand).
- Alone and against many: stay near your turrets; feed them before you shoot yourself.
- Afterwards: replace what `fight` says was destroyed, repair what is damaged, refill turrets.
- Then build turrets on that side, so the next wave meets them.

## Why attacks come
- Burning and mining make pollution. It spreads over the map (the pollution overlay shows the cloud).
- A nest that the cloud reaches soaks it up and sends biters. A nest it does not reach leaves you alone.
- Most pollution (per minute): boiler 30, burner drill 12, electric drill 10. Furnace 2, assembler 4.
  Engines, pumps and belts make none.

## Look
`look_threats` says how far the cloud is, where the nests are, and where to put turrets. Call it about
every 10 minutes, and after adding boilers or drills. Tell the human what it found.

## Turrets
| What | Number |
| --- | --- |
| Gun turret | 10 iron plates, 10 iron gears, 10 copper plates; needs research `gun-turret` |
| Firearm magazine | 4 iron plates |
| Magazines per turret | 10 (`insert_into`) |
| Range | 18 tiles |

- Place them in pairs, so one covers the other, on the side facing the nest, between it and the
  machines. Drills and boilers are what biters come for. Beside an ore patch, never on it: ore stays
  free for drills.
- Keep them loaded: look at them now and then and after every attack, top up to 10, carry spares.

## Clearing a small nest (`clear_nest`)
`clear_nest` destroys a nest of at most 2 spawners and 3 small worms by turret creep. Call it with
`dry_run` first: it names what you lack. The limits count the whole linked base: the nests within 40
tiles of the place you name and all linked to them by gaps of up to 40. Aiming at the edge of a big base
does not make it small. Carry 6 gun turrets, 120 firearm magazines and a submachine
gun (at least 4 turrets and 80 magazines). A pistol passes the check, but a submachine gun is much better.
Go only when a teammate covers the base. Say in chat that you go.

Expect about 2 minutes; 4 or 5 of 6 turrets come back. A chat line stops the run: you step back out of
reach first. After a stopped run, stay out of worm range, then fetch the turrets it names. It refuses a bigger nest: leave that
one alone and strengthen the turrets on its side of the base. Do not go in by hand instead.
Worms outrange turrets (small worm 25 tiles, gun turret 18), so do not build inside worm range by hand.
