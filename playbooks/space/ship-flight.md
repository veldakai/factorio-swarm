---
name: ship-flight
version: 37
description: "Load when a space platform with a thruster shall fly to another planet, or one is on its way: what it needs before it departs, how platform_go sets its plan, what to do when something goes wrong, and how you travel yourself with board_platform and drop_to_planet."
short: a ship shall fly or is flying or you travel
applies: starter-base-60, builder
---
# Flying a space platform (2.1.28)
1. Name the platform, exact case; `ship_status` with platform "" lists all ships. It flies by `platform_go` from the ground; a pack platform stops making packs while away: fly another.
2. `ship_status` before `start` true (also later: an automatic plan leaves without looking), then `platform_go` `dry_run` true; `not_ready` and `SHORT` name what is missing. Bring spare thruster, foundation, pipe, storage-tank and `repair-pack` 50: a ship that loses its only thruster is stranded. No ghost (`platform_build`).
3. Set once, then leave it; look at most every 5 minutes, otherwise other work or `wait_until` platform. Never ask for `go_anyway`: fix what the refusal names. Cargo reaches it only over a planet.
4. Magazines: 10 in each gun-turret, 900 in the hub (cargo-ship 800). `launch_rocket` brings 100 a rocket; cargo-ship makes 250 from 1000 iron-plate in 20 minutes (magazines only for guns empty now). Request the ship's own ammunition from the planet where it waits longest: `pad_request` takes an item off a ship in orbit unless the ship requests it from that planet.
| Route (planet must be researched) | Departure needs | Plan |
| --- | --- | --- |
| Vulcanus: both ships | from Nauvis 22000 fuel and oxidizer (cargo-ship 13000, hand-built 12000), home 400 magazines and 6000 | never arrive with empty tanks: cargo-ship takes 20 to 90 minutes to make 5000. While it waits send 100 magazines every 12 minutes |
| Fulgora: cargo-ship, 8 solar-panel better than 3 | at least 600 magazines (better 800), 13000 fluids, 1000 iron-plate, 20 foundation | nauvis second stop. Nothing goes up there: the stop ends by itself (900 s, 440 magazines or cargo aboard). Passenger or goods down: `min_magazines` 800 in every call, no `item` on that stop. Home early: stops nauvis then fulgora, `start` and `replace_schedule` true; never pause it there |
| Gleba: cargo-ship | at least 600 magazines (better 900), 13000 fluids before each start | nauvis next (cargo rots); with more planets Gleba right after the stop that fills magazines. Only our silo there sends up what the hub asks from gleba (`silo_auto` on); the stop ends after its wait or at 440; magazines only fall there |
| Aquilo: layout aquilo-ship, never flown | rockets 1500 (`min_rockets`), magazines 1500, 45000 of each fluid | build only by the lead's order; do not fly, tell the lead; do not wait in Aquilo orbit |
## Guns
| Asteroid | Gun (fire and electric never harm one) |
| --- | --- |
| small, medium | any for small; gun-turret for medium, lasers do 10 % |
| big | rocket-turret (bullets nothing, lasers 5 %); blind inside 15 tiles, range 36: gun-turrets in front |
| huge | railgun-turret (rockets 1 %), nothing but space ahead of it. `turret_targets`: gun-turret small and medium, rocket-turret big, railgun-turret huge, each ignore unprioritised; a turret built from a ghost has no list; never change them in flight |
## The plan
Stops repeat for ever: give the Nauvis stop a cargo `item` or make it the only stop. A hold is `wait_seconds` 1200 at most; no wait only a person can end. After a hold: send the normal stops again and read every stop's waits. Over Vulcanus name cargo with `item` and `count` (a stop for cargo ends after 20 minutes). `ship_request` each one-off item to count 0 before `start` unless the planet's store holds the full count now; once aboard, set 0. Before it leaves a planet, `ship_request` what the next holds that home lacks. Change a request's planet only after the ship left it. Stops: `{"planet": "nauvis", "wait_seconds": 60, "item": "firearm-magazine", "count": 900}`, `{"planet": "vulcanus", "item": "plastic-bar", "count": 2000}`
| Want | Call |
| --- | --- |
| Depart | `stops`, `start` true; read the plan back. "Time ran out": same call with all stops. A rocket loading for it: wait 3 minutes, same call; the same answer again: `silo_auto` on "false" at the silo there, wait 60 s, call once, on "true". SCHEDULE NOT RUNNING: it moves only after a call with `start` true |
| One way / only unpause | one stop (never Fulgora or Gleba); dropping stops needs `replace_schedule` true; unpause: `stops` [] and `start` true |
| Hold back / keep longer | same `stops`, `start` false, over a planet only (between planets it drifts among asteroids) / that planet as only stop, new wait, `hold` true |
| Change one number of a wait | `ship_wait` (`look` first); to change stops use `platform_go` |
| Turn back | let it land, or `turn_round` true (loses the way, up to 400 magazines) |

After an answer not ok read `paused` and each stop's waits and `warnings`; one more call, never two blind.
- Damage or a turret under 10 magazines: let it come home, repair and load first. Over a planet without a silo do not wait, fly home. ALARM: tell the team in chat and load the iron-plate it names. Send `repair-pack` 20 to 50 if the hub lacks it.
- Hub full, no magazine fits: `orbital_drop` (only over a planet) the stock it names, keep 5 slots free. First `orbital_drop` `dry_run` true (pad slots, or `pad_request` item ""); drop slots still full after 60 s: empty the pad, do not retry. Never drop magazines below 900 in the hub.
## Travel yourself
1. To travel yourself: only on an order that says travel and names the platform or planet. Needs the planet discovered, a silo with a finished empty rocket, a platform in orbit, a chest by the silo. You keep worn armour and guns; what you need below goes up first (`launch_rocket`).
2. `board_platform` with platform and chest x, y, `dry_run` true, then false (36 s). One passenger a rocket.
3. `wait_until` platform with name and planet. Then `drop_to_planet` `dry_run` true, then false; then `orbital_drop` the goods: without a pad they lie in pods until `take_from` emptied them (give up: `close` "PLANET: why").
