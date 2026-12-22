---
name: defence
version: 3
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

## Clearing a small nest early (turret creep)
Worms outrange turrets: small worm 25 tiles, medium 30, big 38. So place a group at once and keep it fed.

1. Only a small nest (about 3 spawners, 2 small worms at most). Tell the human or a teammate in chat
   first and go together when you can.
2. Carry 4 or more turrets, 10 magazines for each and 40 spare, and a weapon with ammunition.
3. Place 4 turrets just outside worm range, load every one before moving on.
4. Move forward: place the next turrets a few tiles closer, load them, then pick up the ones behind
   (`pick_up_entity`) and leapfrog. Repeat until the spawners and worms are inside turret range.
5. Hurt, or turrets dying faster than you place them: walk back behind the first turrets. Come again
   with more.

## Not tested with our agents
Turret creep has not been tried in a game; fighting by hand only against 3 small biters.
The numbers above are the game's usual values, not measured here.
