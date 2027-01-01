# aquilo-ship

The platform that flies to Aquilo and back with nobody on board. Built with `platform_build` from
`rig/data/platforms/aquilo-ship.json`. **Not flown or built by us** (`proven` is empty). It is the
old project's `courier4` design (game 2.1.25) without its 22 medium poles.

| Part | What it has |
|---|---|
| Size | 736 tiles, x -14..17, collectors at the front, one thruster at the back |
| Turrets | 6 rocket turrets in front (both sides), 14 gun turrets in front and on both flanks |
| Made aboard | thruster fuel and oxidizer (basic recipes), water, iron ore, iron plates, magazines, rockets |
| Carried | explosives (1 a rocket); nothing else the guns need |
| Tanks | 2 a fluid (50k each), with 3 pumps in front of the thruster |
| Power | 12 solar panels. Aquilo gives 60 % against Nauvis 300 %: expect low power there, so leave with the ammo aboard |

## What the old design did (old project, 2.1.25, not re-measured)

- A round trip took about 1000 to 1100 rockets and 1000 to 1450 magazines; with 5 minutes in Aquilo orbit up to 2200 rockets.
- A leg burned 17 to 27k of each fluid. Big asteroids kept coming in Aquilo orbit (20 to 90 rockets a minute).
- Rocket fire rate was the limit: 3 turrets lost the ship, 6 did not.
- 2.1.7 and later changed rocket turret health, and our damage research differs: the numbers may not hold.

Not as flown: this file joins the old `courier4` list with our build order. Basic asteroid
processing and basic fuel are kept because they are what flew. Advanced processing (calcite,
150 fuel a second a plant instead of 37.5) needs other inserters and was not designed.

## After the build, before it leaves

1. **Wires** (`wires` in the file, tool `wire`, `platform` set), in the order of the file. They hold back the
   collectors and crushers so that chunks, ore and plates do not fill the hub, and stop ammo making at
   1000 magazines in the hub and 3000 rockets.
2. **Turret targets** (`turret_targets` in the file), each with "ignore unprioritised". Never change them in flight.

| Turret | Targets |
|---|---|
| rocket-turret (6) | big metallic, carbonic, oxide asteroid |
| gun-turret (14) | medium and small metallic, carbonic, oxide asteroid |

3. See that every turret holds ammunition.

The magazine wire stops the assembler at 1000 in the hub, below the 1500 to leave with: send the rest.

## Minimums to leave for Aquilo

| What | At least | Gate in `platform_go` |
|---|---|---|
| rockets in the hub | 2200 | `min_rockets` of the call; the layout holds no such field |
| firearm magazines | 1500 | `depart` |
| thruster fuel, oxidizer | 45000 each | `depart_fluid` |
| rocket turrets standing, with targets | 6 | not gated: look |
| ice | 50 | not gated |

The way home alone took 430 to 600 rockets, 400 to 500 magazines and 17 to 26k of each fluid; Aquilo cannot rearm it.
With `proven` empty, `platform_go` refuses every flight to a planet it does not stand at, also to Nauvis or
Vulcanus; only `go_anyway` with `min_magazines` 1 flies, and that drops the magazine minimum.

## Loads (1 t a rocket)

| Cargo | Count | Rockets |
|---|---|---|
| space-platform-foundation (626) and 100 spare | 726 | 15 |
| rocket-turret | 6 (2 spare) | 1 |
| other parts of the layout, mixed | see `parts` | about 4 |
| firearm-magazine | 1500 | 15 |
| explosives, for 2200 rockets | 2200 | 5 |
| iron-plate, for those rockets (the ship makes some itself) | up to 4400 | 5 |

Weights: `rocket-turret` 100 kg, `firearm-magazine` 10 kg, `explosives` 2 kg, `rocket` 40 kg (so 2200
ready rockets would be 88 rocket launches). `platform_build` asks only for the 500 explosives and 500
plates in `hub`: send more as the assembler uses them. It makes about 19 rockets a minute, so 2200 take
about 2 hours. The hub has 59 slots: 2200 rockets take 22, 1500 magazines 15.

## What a lab test must show

1. `platform_build` places all of it: underground belts pair, the pumps face the thruster, no ghost stays open.
2. The three fluids reach their machines and no belt jams; every turret fills.
3. The wires reach and hold the limits; the hub does not fill up.
4. Rockets are made in Nauvis orbit without starving the inserters of power.
5. Flights Vulcanus, then Gleba or Fulgora to Aquilo and back, with rockets, magazines and fluids read per leg
   at our research level, and no loss.
