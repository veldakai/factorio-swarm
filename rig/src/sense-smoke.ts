// `swarm sense smoke`: runs the reads of rig/src against one running client, so that a wrong Lua field name shows before it
// counts as done. Unit fakes cannot see it. Reads only: the bridge handed to a read refuses every op but the two that only read, the Lua query and the list of widgets on screen.
import type { Bridge, Reply, Step } from './bridge.ts';
import * as senses from './senses.ts';
import { readAreaStatus } from './area-status.ts';
import { BLOCK, readBlock, readRing as readWallRing } from './wayfind.ts';
import * as build from './build.ts';
import { powerFeeds } from './power-feed.ts';
import { pipeEnd, PIPES, WHAT } from './routines/pipe-route.ts';
import { lookUpgrade } from './routines/upgrade.ts';
import { REPLACEABLE } from './build.ts';
import { beltLine, beltStakes, supplyStakes } from './belt-line.ts';
import { beltEnds } from './belt-junk.ts';
import { chestFeeds, feedBack, fuelWay } from './feed-chest.ts';
import { ghostGaps } from './ghost-gaps.ts';
import { readByHand } from './by-hand.ts';
import { readStops } from './stops.ts';
import { readCombat } from './combat.ts';
import { readPlace } from './place.ts';
import { readPlaces } from './order-places.ts';
import { readUnclaimed } from './unclaimed.ts';
import { readLosses } from './losses.ts';
import { readStood } from './as-it-stood.ts';
import { readPlant } from './plant.ts';
import { readSteam } from './routines/fix-plant.ts';
import { readCuts } from './line-cuts.ts';
import { readMakers as readRobotMakers, readRobots } from './robots.ts';
import { readOpened } from './machines.ts';
import { readSpoilage, readSpoilPriority } from './spoilage.ts';
import { readModuleFit, readModuleGroups } from './module-slots.ts';
import { AIM, AMMO_SLOTS, BLUEPRINT_NAMED, CRAFTABLE, ENEMY_CLOSE, MAIN_SIZE, Player, readFuelling, SELECTED_GUN, SLOTS, TILE_HERE } from './player.ts';
import { readWindow } from './production.ts';
import { INFO } from './recipes.ts';
import { readView, researchGlance, searchText, techState } from './research.ts';
import { nearestUncharted, readShore, readShoreAvoiding } from './shore.ts';
import { readSoil } from './soil.ts';
import { SHOWN_NAMES, shownName } from './shown-names.ts';
import { enemiesInSight, readThreats } from './threats.ts';
import { RECIPE } from './routines/assembler-row.ts';
import { beltsStood } from './routines/belt-guard.ts';
import { MINE_DRILLS, MINE_LOOK } from './routines/mine.ts';
import { MOVE_LOOK, MOVE_STATE } from './routines/move-drills.ts';
import { LINE_ORES, readDrills } from './dry-drills.ts';
import { readDiggers, readMines } from './ore-falls.ts';
import { readMakers } from './product-falls.ts';
import { readSlowBelt } from './slow-belt.ts';
import { BELT, GROUND, JOINED, standing, UNDER } from './routines/belt-route.ts';
import { FEEDS, readSite } from './routines/build-plan.ts';
import { readRun } from './routines/long-belt.ts';
import { readPath } from './routines/clear-belt.ts';
import { inSight, nameSpawners, readScreen } from './routines/clear-nest.ts';
import { lookOre, ON_BELT } from './routines/coal-feed.ts';
import { KINDS } from './routines/gather.ts';
import { gearHandsOf } from './routines/gear-up.ts';
import { readGrid } from './routines/armour-grid.ts';
import { lanesAt } from './routines/smelter.ts';
import { readDamaged, readRoom } from './routines/repair-area.ts';
import { readSpace } from './routines/arm.ts';
import { crowd, enemyAt } from './routines/turret-ammo.ts';
import { readLand, readMakes, readRuns } from './routines/base-layout.ts';
import { demolisherAreas, readDemolishers } from './demolishers.ts';
import { readField, readPower } from './routines/kill-demolisher.ts';
import { readItems } from './item-filter.ts';
import { readKind, readPart, readPlatforms } from './routines/launch-rocket.ts';
import { readAim, readTarget } from './routines/artillery-aim.ts';
import { readHub, readLanding } from './routines/orbital-drop.ts';
import { readPad, readPadAsks } from './routines/pad-request.ts';
import { readLogistic, readSignal, readWire } from './routines/wire-sense.ts';
import { readRails, readRailSite } from './rails.ts';
import { carriage, locoFuel, readStops as readTrainStops } from './routines/train-place.ts';
import { readTrain } from './routines/train-schedule.ts';
import { WIRE_HAND } from './routines/wire.ts';
import { readBag, readTrash } from './routines/bag-request.ts';
import { readOrigins, readShip } from './routines/ship-request.ts';
import { readGroups } from './routines/ship-groups.ts';
import { readAuto } from './routines/silo-auto.ts';
import { readGunAuto } from './routines/artillery-auto.ts';
import { checkOrder, readPlatformTurrets, readTargets } from './routines/turret-targets.ts';
import { readChest, readOff } from './routines/chest-request.ts';
import { readHand } from './routines/import-string.ts';
import { readBare, readCell, readMallRoom, readMallSite, readRing } from './routines/mall-cell.ts';
import { readNow, readReach } from './routines/robot-build.ts';
import { readInfo } from './routines/robot-remove.ts';
import { readRows } from './routines/build-layout.ts';
import { readStrikeDim } from './in-sight.ts';
import { readStrikeNear, readStrikeNow, readStrikePower, readStrikeSite } from './routines/laser-strike.ts';
import { readGhostsIn, readHeld } from './routines/remove-ghosts.ts';
import * as go from './routines/platform-go.ts';
import { readPadAsks as readShipPadAsks } from './routines/ship-ledger.ts';
import { readPlanets, readSilos, readTrip, readWorn } from './routines/passenger.ts';
import * as platformLook from './routines/platform-look.ts';
import { parkedNear, peopleNear, readTrunk, readVehicle, touched } from './drive.ts';
import { readGround } from './drive-path.ts';
import { carUsers, readFuel } from './routines/drive-to.ts';
import { readSpeeds } from './routines/drive-away.ts';
import { aheadOf, readSight, readTank } from './tank.ts';

export const CALL_MS = 10_000;
const READ_MS = 30_000;
const HALF = 16;

/** What the sample calls are aimed at: the player, a small box around it and whatever stands near. */
export type Sample = {
  b: Bridge; player: string; pos: senses.Pos; box: senses.Box;
  belts: senses.Entity[]; inserter?: senses.Entity; drill?: senses.Entity; machine?: senses.Entity;
};

export type SenseRead = {
  /** The function's name (or the Lua constant's), and the file under rig/src that declares it. */
  name: string; file: string;
  run(s: Sample): Promise<unknown>;
  /** Why only part of the Lua could run here, when the thing it reads is not near. */
  partial?(s: Sample): string | undefined;
};

/** Enough of a Player (or of a routine's hands) for a read: no motor method is there. */
const hands = <T = Player>(s: Sample) => ({ bridge: s.b, name: s.player, window: { w: 1280, h: 720, pxPerPt: 1 } }) as unknown as T;
const lua = (s: Sample, code: string, args: Record<string, unknown> = {}) => senses.query(s.b, code, { player: s.player, ...args });
const read = (file: string, name: string, run: SenseRead['run'], partial?: SenseRead['partial']): SenseRead => ({ file, name, run, partial });

const belt = (s: Sample) => s.belts.find((e) => e.name.endsWith('underground-belt')) ?? s.belts[0];
const spot = (s: Sample) => belt(s)?.position ?? s.pos;
const beltTiles = (s: Sample) => (s.belts.length ? s.belts.slice(0, 20).map((e) => e.position) : [s.pos]);
const dirName = (e: senses.Entity | undefined) => build.DIRS[((e?.direction ?? 0) / 4) % 4];
const noBelt = (s: Sample) => (s.belts.length ? undefined : 'no belt near');
const noUnder = (s: Sample) => (s.belts.some((e) => e.name.endsWith('underground-belt')) ? undefined : 'no underground belt near');
const no = (what: 'inserter' | 'drill' | 'machine') => (s: Sample) => (s[what] ? undefined : `no ${what} near`);
const sample = (s: Sample, e: senses.Entity | undefined, fallback: string) => ({ name: e?.name ?? fallback, position: e?.position ?? s.pos });
const around = (s: Sample) => ({ x: Math.floor(s.pos.x) - HALF, y: Math.floor(s.pos.y) - HALF, w: HALF * 2, h: HALF * 2 });

export const READS: SenseRead[] = [
  read('senses.ts', 'self', (s) => senses.self(s.b, s.player)),
  read('senses.ts', 'life', (s) => senses.life(s.b, s.player, true)),
  read('senses.ts', 'altMode', (s) => senses.altMode(s.b, s.player)),
  read('senses.ts', 'nearby', (s) => senses.nearby(s.b, s.player, HALF, { reach: true })),
  read('senses.ts', 'resources', (s) => senses.resources(s.b, s.player, s.box)),
  read('senses.ts', 'find', (s) => senses.find(s.b, s.player, s.machine?.name ?? 'assembling-machine-2')),
  read('area-status.ts', 'readAreaStatus', (s) => readAreaStatus(s.b, s.player, s.box)),
  read('senses.ts', 'entitiesIn', (s) => senses.entitiesIn(s.b, s.player, s.box)),
  read('senses.ts', 'hovered', (s) => senses.hovered(s.b, s.player)),
  read('routines/artillery-aim.ts', 'readAim', (s) => readAim({ bridge: s.b, name: s.player }, s.pos)),
  read('routines/artillery-aim.ts', 'readTarget', (s) => readTarget({ bridge: s.b, name: s.player }, s.pos)),
  read('module-slots.ts', 'readModuleGroups', (s) => readModuleGroups(s.b, s.player, s.box), () => 'machines with module slots, once a module can be made'),
  read('module-slots.ts', 'readModuleFit', (s) => { const e = sample(s, s.machine, 'assembling-machine-2'); return readModuleFit(s.b, s.player, e.name, e.position, 'productivity-module'); }, () => 'a machine near'),
  read('senses.ts', 'resourceTile', (s) => senses.resourceTile(s.b, s.player, 'iron-ore', s.pos, HALF)),
  read('senses.ts', 'tick', (s) => senses.tick(s.b)),
  read('senses.ts', 'chatTick', (s) => senses.chatTick(s.b)),
  read('senses.ts', 'onlinePlayers', (s) => senses.onlinePlayers(s.b)),
  read('senses.ts', 'obstacles', (s) => senses.obstacles(s.b, s.player, s.pos, HALF)),
  read('senses.ts', 'powerLines', (s) => senses.powerLines(s.b, s.player, s.box, s.machine && sample(s, s.machine, ''))),
  read('power-feed.ts', 'powerFeeds', async (s) => {
    const { poles } = await senses.powerLines(s.b, s.player, s.box);
    const list = [poles[0], s.machine, s.inserter, s.drill].flatMap((e) => (e ? [{ name: e.name, position: e.position }] : []));
    const r = await powerFeeds(s.b, s.player, list.length ? list : [{ name: BELT, position: s.pos }]);
    if (list.length && !r.some((f) => f?.network)) throw new Error(`no network read for ${JSON.stringify(list)}`);
    return r;
  }, (s) => (s.machine || s.inserter || s.drill ? undefined : 'the networks of a pole near, if any')),
  read('senses.ts', 'powerIcon', (s) => senses.powerIcon(s.b, s.player, s.box), () => 'any power icon on screen'),
  read('senses.ts', 'powerWindow', (s) => senses.powerWindow(s.b, s.player), () => 'the open pole window, if any'),
  read('senses.ts', 'powerPlant', async (s) => {
    const { poles } = await senses.powerLines(s.b, s.player, s.box);
    return (await senses.powerPlant(s.b, s.player, poles[0]?.position ?? s.pos)) ?? 'no pole near';
  }, () => 'the power plants of the planet, with an electric pole near'),
  read('build.ts', 'beltsAt', (s) => build.beltsAt(s.b, s.player, beltTiles(s)), noBelt),
  read('build.ts', 'sideNotes', (s) => build.sideNotes(s.b, s.player, [{ ...spot(s), direction: dirName(belt(s)), end: 'output' }]), noUnder),
  read('build.ts', 'protos', (s) => build.protos(s.b, [BELT, UNDER, 'inserter', 'assembling-machine-1'])),
  read('build.ts', 'canPlace', (s) => build.canPlace(s.b, s.player, [{ name: BELT, position: s.pos, direction: 'north' }])),
  read('build.ts', 'inserterEnds', (s) => build.inserterEnds(s.b, s.player, sample(s, s.inserter, 'inserter')), no('inserter')),
  read('build.ts', 'dropOf', (s) => build.dropOf(s.b, s.player, sample(s, s.drill, 'burner-mining-drill')), no('drill')),
  read('build.ts', 'shoreSpots', (s) => build.shoreSpots(s.b, s.player, s.box, s.pos)),
  read('belt-line.ts', 'beltLine', (s) => beltLine(s.b, s.player, spot(s)), noBelt),
  read('belt-line.ts', 'beltStakes', (s) => beltStakes(s.b, s.player, [{ ...spot(s), dir: null }, { ...spot(s), dir: 'north' }]), noBelt),
  read('belt-line.ts', 'supplyStakes', (s) => { const e = sample(s, s.inserter, 'inserter'); return supplyStakes(s.b, s.player, e.position, e.name); }, no('inserter')),
  read('belt-junk.ts', 'beltEnds', (s) => beltEnds(s.b, s.player)),
  read('feed-chest.ts', 'chestFeeds', async (s) => {
    const c = (await senses.nearby(s.b, s.player, 10, { types: ['container'], limit: 1 }))[0];
    return (await chestFeeds(s.b, s.player, c?.position ?? s.pos, 'firearm-magazine', hands(s).window)) ?? 'nothing speaks against it';
  }, () => 'only beside a chest that holds things and that an inserter empties'),
  read('feed-chest.ts', 'feedBack', (s) => feedBack(s.b, s.player, { box: s.box }), () => 'the waiting machines near, if any'),
  read('feed-chest.ts', 'fuelWay', (s) => fuelWay(s.b, s.player, 'stone-furnace', s.pos, s.box), () => 'only beside furnaces without fuel'),
  read('ghost-gaps.ts', 'ghostGaps', (s) => ghostGaps(s.b, s.player, s.box)),
  read('by-hand.ts', 'readByHand', (s) => readByHand(s.b, s.player, s.box)),
  read('stops.ts', 'readStops', (s) => readStops(s.b, s.player, s.box), () => 'the standing machines near, if any'),
  read('combat.ts', 'readCombat', (s) => readCombat(s.b, s.player)),
  read('unclaimed.ts', 'readUnclaimed', (s) => readUnclaimed(s.b, s.player, s.box), () => 'the landed cargo pods, items on the ground and alerts that exist'),
  read('place.ts', 'readPlace', (s) => readPlace(s.b, s.player)),
  read('order-places.ts', 'readPlaces', (s) => readPlaces(s.b, s.player, [{ ...s.pos, before: '' }])),
  read('line-cuts.ts', 'readCuts', (s) => readCuts(s.b, s.player, { box: s.box, spots: [{ name: 'pipe', kind: 'pipe', ...s.pos }], starts: [s.pos] })),
  read('as-it-stood.ts', 'readStood', (s) => readStood(s.b, s.player, s.box, [s.inserter, s.machine, belt(s)].map((e) => ({ ...sample(s, e, 'inserter'), row: true })).map(({ name, position, row }) => ({ name, ...position, row }))), no('machine')),
  read('plant.ts', 'readPlant', (s) => readPlant(s.b, s.player, s.box), () => 'the boilers, engines and offshore pumps near, if any'),
  read('routines/fix-plant.ts', 'readSteam', async (s) => {
    const p = await readPlant(s.b, s.player, s.box);
    return readSteam({ bridge: s.b, name: s.player }, s.box, p.engines[0] ?? s.pos);
  }, () => 'a steam engine near'),
  read('losses.ts', 'readLosses', (s) => readLosses(s.b, s.player, [{ name: 'gun-turret', ...s.pos }])),
  read('robots.ts', 'readRobots', (s) => readRobots(s.b, s.player), () => 'the roboports and logistic chests that exist'),
  read('routines/chest-request.ts', 'readChest', (s) => readChest(hands(s)), () => 'the open logistic chest, if any'),
  read('routines/chest-request.ts', 'readOff', (s) => readOff(hands(s), { left_top: { x: s.pos.x - 32, y: s.pos.y - 32 }, right_bottom: { x: s.pos.x + 32, y: s.pos.y + 32 } }), () => 'the requester chests without the tick near, if any'),
  read('routines/import-string.ts', 'readHand', (s) => readHand(hands(s)), () => 'the blueprint in the hand, if any'),
  read('routines/build-layout.ts', 'readRows', async (s) => {
    const chests = await senses.nearby(s.b, s.player, 32, { types: ['container', 'logistic-container'], limit: 40 });
    return readRows(hands(s), [s.inserter, s.machine, ...(Array.isArray(chests) ? chests : [])].flatMap((e) => (e ? [{ name: e.name, ...e.position }] : [])));
  }, () => 'inserters, machines and chests near'),
  read('routines/mall-cell.ts', 'readMallSite', async (s) => {
    const at = s.machine?.position ?? s.pos, r = await readMallSite(hands(s), 'inserter', { x: Math.floor(at.x) + 0.5, y: Math.floor(at.y) + 0.5 });
    if (!r.recipe || !r.full || r.unread.length) throw new Error(`readMallSite gave ${JSON.stringify({ recipe: r.recipe, full: r.full, unread: r.unread })}`);
    return r;
  }, () => 'chests, wires and conditions only where a mall cell stands'),
  read('routines/mall-cell.ts', 'readCell', async (s) => {
    const at = s.machine?.position ?? s.pos, r = await readCell(hands(s), at);
    if (r.unread.length) throw new Error(r.unread.join('; '));
    return r;
  }, () => 'chests, wires and conditions only where a mall cell stands'),
  read('routines/mall-cell.ts', 'readMallRoom', async (s) => {
    const at = { x: Math.floor(s.pos.x) + 0.5, y: Math.floor(s.pos.y) + 0.5 }, list = [-15, -8, 0, 8, 15].flatMap((x) => [-15, -8, 0, 8, 15].map((y) => ({ x: at.x + x, y: at.y + y })));
    const r = await readMallRoom(hands(s), at, list);
    if (r.free.length !== list.length) throw new Error(`readMallRoom answered ${r.free.length} of ${list.length} places`);
    const wet = await readMallRoom(hands(s), at, list, undefined, { x: 0, y: -2, fluid: 'water' });
    if ([wet.free, wet.piped, wet.unchecked].some((l) => l.length !== list.length)) throw new Error(`readMallRoom with a water port answered ${wet.free.length}, ${wet.piped.length} and ${wet.unchecked.length} of ${list.length} places`);
    return r;
  }, () => 'roboports and poles that exist'),
  read('routines/mall-cell.ts', 'readRing', (s) => readRing(hands(s), s.pos), () => 'turrets and machines that stand near'),
  read('robots.ts', 'readMakers', (s) => readRobotMakers(s.b, s.player), () => 'what makes construction robots, if anything'),
  read('routines/mall-cell.ts', 'readBare', (s) => readBare(hands(s), [s.box])),
  read('routines/robot-build.ts', 'readReach', (s) => readReach(hands(s), [{ name: 'laser-turret', item: 'laser-turret', x: Math.round(s.pos.x), y: Math.round(s.pos.y), box: { left_top: { x: s.pos.x - 1, y: s.pos.y - 1 }, right_bottom: { x: s.pos.x + 1, y: s.pos.y + 1 } } }]), () => 'roboports, poles and worms that exist'),
  read('routines/robot-build.ts', 'readNow', (s) => readNow(hands(s), [{ name: s.machine?.name ?? 'laser-turret', x: s.machine?.position.x ?? s.pos.x, y: s.machine?.position.y ?? s.pos.y }]), () => 'the thing or ghost there, if any'),
  read('routines/laser-strike.ts', 'readStrikeSite', async (s) => {
    const r = await readStrikeSite(hands(s), s.pos);
    if (!(r.speed > 0 && r.strength >= 1)) throw new Error(`readStrikeSite gave speed ${r.speed}, strength ${r.strength}`);
    return r;
  }, () => 'roboports, poles, worms and ghosts that exist'),
  read('routines/laser-strike.ts', 'readStrikeNow', (s) => readStrikeNow(hands(s), [{ name: 'laser-turret', x: Math.round(s.pos.x), y: Math.round(s.pos.y) }], { box: s.box, at: s.pos, radius: 60, units: true }), () => 'a laser turret there, if any'),
  read('routines/laser-strike.ts', 'readStrikeNear', (s) => readStrikeNear(hands(s), s.pos, 30, ['laser-turret']), () => 'laser turrets near, if any'),
  read('routines/laser-strike.ts', 'readStrikePower', (s) => readStrikePower(hands(s)), () => 'the open pole window, if any'),
  read('in-sight.ts', 'readStrikeDim', (s) => readStrikeDim(hands(s), [{ x: Math.floor(s.pos.x / 32), y: Math.floor(s.pos.y / 32) }, { x: 1000, y: 1000 }])),
  read('routines/robot-remove.ts', 'readInfo', (s) => readInfo(hands(s), [{ name: s.machine?.name ?? 'assembling-machine-1', x: s.machine?.position.x ?? s.pos.x, y: s.machine?.position.y ?? s.pos.y }]), () => 'the thing there, if any'),
  read('routines/remove-ghosts.ts', 'readHeld', (s) => readHeld(hands(s)), () => 'the planner in the hand, if any'),
  read('routines/remove-ghosts.ts', 'readGhostsIn', (s) => readGhostsIn(hands(s), s.box), () => 'ghosts and marked things near, if any'),
  read('routines/train-place.ts', 'readStops', (s) => readTrainStops(s.b, s.player), () => 'train stops that exist'),
  read('routines/train-place.ts', 'carriage', (s) => carriage(hands(s), 'locomotive', s.pos), () => 'a locomotive there, if any'),
  read('routines/train-place.ts', 'locoFuel', (s) => locoFuel(hands(s), s.pos), () => 'a locomotive there, if any'),
  read('player.ts', 'readFuelling', (s) => readFuelling(s.b, s.player, s.pos, 'solid-fuel'), () => 'a locomotive there, if any'),
  read('routines/train-schedule.ts', 'readTrain', (s) => readTrain(hands(s)), () => "the open locomotive's window, if any"),
  read('machines.ts', 'readOpened', (s) => readOpened(s.b, s.player), () => 'the open window, if any'),
  read('spoilage.ts', 'readSpoilage', (s) => readSpoilage(s.b, s.player), () => 'the open window or hovered entity, if any'),
  read('spoilage.ts', 'readSpoilPriority', (s) => readSpoilPriority(s.b, s.player), () => 'the open or hovered inserter, if any'),
  read('production.ts', 'readWindow', (s) => readWindow(hands(s), '1m'), () => 'statistics only with the window open'),
  read('ore-falls.ts', 'readDiggers', async (s) => [await readDiggers(hands(s), 'coal'), await readDiggers(hands(s), 'crude-oil', { box: s.box })], () => 'the drills, pumpjacks and pumps that exist'),
  read('ore-falls.ts', 'readMines', (s) => readMines(hands(s))),
  read('product-falls.ts', 'readMakers', async (s) => [await readMakers(hands(s), 'iron-gear-wheel'), await readMakers(hands(s), 'plastic-bar', s.box), await readMakers(hands(s), 'iron-plate', undefined, 'users'), await readMakers(hands(s), 'coal', s.box, 'users')], () => 'the machines that make or use it, if any'),
  read('slow-belt.ts', 'readSlowBelt', (s) => readSlowBelt(hands(s), 'iron-ore', s.pos), () => 'the slowest belt from full drills near to furnaces without ore, if any'),
  read('research.ts', 'readView', (s) => readView(hands(s), 'rocket-silo')),
  read('research.ts', 'researchGlance', (s) => researchGlance(hands(s))),
  read('research.ts', 'techState', (s) => techState(hands(s), 'automation', searchText('automation'))),
  read('threats.ts', 'readThreats', (s) => readThreats(s.b, s.player, s.box)),
  read('threats.ts', 'enemiesInSight', (s) => enemiesInSight(s.b, s.player)),
  read('shore.ts', 'readShore', (s) => readShore(hands(s), s.box, s.pos)),
  read('shore.ts', 'readShoreAvoiding', (s) => readShoreAvoiding(hands(s), s.box, s.pos, [])),
  read('shore.ts', 'nearestUncharted', (s) => nearestUncharted(hands(s), s.pos, 320)),
  read('soil.ts', 'readSoil', (s) => readSoil(hands(s), s.box), () => 'soil and agricultural towers near, if any (Gleba)'),
  read('wayfind.ts', 'readBlock', (s) => readBlock(s.b, s.player)(Math.floor(s.pos.x / BLOCK), Math.floor(s.pos.y / BLOCK))),
  read('wayfind.ts', 'readRing', (s) => readWallRing(s.b, s.player, [s.pos, s.machine?.position ?? s.pos]), no('machine')),
  read('drive.ts', 'readVehicle', async (s) => (await readVehicle(s.b, s.player)) ?? 'on foot', () => 'sitting in a vehicle only'),
  read('drive.ts', 'parkedNear', (s) => parkedNear(s.b, s.player, 50), () => 'a parked car, if any'),
  read('drive.ts', 'peopleNear', (s) => peopleNear(s.b, s.player, 200), () => 'other people in sight, if any'),
  read('drive.ts', 'touched', async (s) => (await touched(s.b, s.player)) ?? 'nothing', () => 'sitting in a vehicle against something only'),
  read('drive.ts', 'readTrunk', (s) => readTrunk(s.b, s.player), () => 'sitting in a vehicle only'),
  read('routines/drive-to.ts', 'carUsers', async (s) => carUsers(s.b, s.player, [s.pos, ...(await parkedNear(s.b, s.player, 50)).map((c) => c.position)]), () => 'a parked car, if any'),
  read('routines/drive-to.ts', 'readFuel', async (s) => { const c = (await parkedNear(s.b, s.player, 50))[0]; return (await readFuel(s.b, s.player, c?.position)) ?? 'on foot, no own car near'; }, () => 'sitting in a vehicle or a parked one near only'),
  read('routines/drive-away.ts', 'readSpeeds', async (s) => {
    const r = await readSpeeds(s.b, s.player, ['medium-biter']);
    if (!(r.foot > 0 && r.speeds['medium-biter']! > 0)) throw new Error(`readSpeeds gave ${JSON.stringify(r)}`);
    return r;
  }),
  read('tank.ts', 'readTank', async (s) => (await readTank(s.b, s.player, s.pos)) ?? 'on foot', () => 'sitting in a car or tank only'),
  read('tank.ts', 'aheadOf', (s) => aheadOf(s.b, s.player, 20), () => 'sitting in a car or tank only'),
  read('tank.ts', 'readSight', async (s) => (await readSight(s.b, s.player, { x: s.pos.x + 20, y: s.pos.y })) ?? 'on foot', () => 'sitting in a car or tank only'),
  read('drive-path.ts', 'readGround', (s) => readGround(s.b, s.player)(Math.floor(s.pos.x / BLOCK), Math.floor(s.pos.y / BLOCK))),
  read('player.ts', 'Player.view', (s) => Player.prototype.view.call(hands(s))),
  read('player.ts', 'AIM', (s) => lua(s, AIM)),
  read('player.ts', 'SLOTS', (s) => lua(s, SLOTS)),
  read('player.ts', 'AMMO_SLOTS', (s) => lua(s, AMMO_SLOTS)),
  read('player.ts', 'BLUEPRINT_NAMED', (s) => lua(s, BLUEPRINT_NAMED, { label: 'mall inserter' })),
  read('player.ts', 'SELECTED_GUN', (s) => lua(s, SELECTED_GUN)),
  read('player.ts', 'ENEMY_CLOSE', (s) => lua(s, ENEMY_CLOSE, { tiles: 40 })),
  read('player.ts', 'TILE_HERE', (s) => lua(s, TILE_HERE, { x: Math.floor(s.pos.x), y: Math.floor(s.pos.y) })),
  read('player.ts', 'MAIN_SIZE', (s) => lua(s, MAIN_SIZE)),
  read('player.ts', 'CRAFTABLE', (s) => lua(s, CRAFTABLE, { recipe: BELT, shown: SHOWN_NAMES })),
  read('recipes.ts', 'INFO', (s) => lua(s, INFO, { entity: 'assembling-machine-1', recipe: BELT, text: shownName(BELT), shown: SHOWN_NAMES })),
  read('routines/assembler-row.ts', 'RECIPE', (s) => lua(s, RECIPE, { recipe: BELT, machine: 'assembling-machine-1' })),
  read('routines/belt-guard.ts', 'beltsStood', async (s) => {
    const r = await beltsStood(hands(s), beltTiles(s));
    if (!r) throw new Error('beltsStood gave null');
    return r;
  }, noUnder),
  read('routines/belt-route.ts', 'GROUND', async (s) => [
    await lua(s, GROUND, { ...around(s), belt: BELT, under: UNDER, start: { x: Math.floor(s.pos.x), y: Math.floor(s.pos.y) }, ore: true }),
    await lua(s, GROUND, { ...around(s), belt: 'pipe', under: 'pipe-to-ground', fluid: true, ends: [], reach: 10, own: [] }), // the ground for a pipe
  ]),
  read('routines/long-belt.ts', 'readRun', (s) => readRun(hands<Parameters<typeof readRun>[0]>(s), s.box), noBelt),
  read('routines/belt-route.ts', 'JOINED', (s) => lua(s, JOINED, { x: spot(s).x, y: spot(s).y }), noBelt),
  read('routines/belt-route.ts', 'standing', (s) => standing(hands<Parameters<typeof standing>[0]>(s), [{ name: BELT, ...spot(s), direction: dirName(belt(s)) }]), noBelt),
  read('routines/build-plan.ts', 'planFeeds', (s) => lua(s, FEEDS, { tiles: [spot(s)] })),
  read('routines/build-plan.ts', 'beltGaps', (s) => lua(s, FEEDS, { tiles: [spot(s), s.pos] })),
  read('routines/build-plan.ts', 'readSite', (s) => readSite(hands<Parameters<typeof readSite>[0]>(s), [{
    name: 'assembling-machine-1', position: s.pos, recipe: BELT,
    box: { left_top: { x: s.pos.x - 1.4, y: s.pos.y - 1.4 }, right_bottom: { x: s.pos.x + 1.4, y: s.pos.y + 1.4 } },
  } as Parameters<typeof readSite>[1][number]])),
  read('build.ts', 'REPLACEABLE', (s) => lua(s, REPLACEABLE, { item: 'fast-transport-belt', position: spot(s) })),
  read('routines/upgrade.ts', 'lookUpgrade', async (s) => [
    await lookUpgrade(hands(s), { item: 'fast-transport-belt', area: s.box && { x1: s.pos.x - 20, y1: s.pos.y - 20, x2: s.pos.x + 20, y2: s.pos.y + 20 } }),
    await lookUpgrade(hands(s), { item: 'fast-transport-belt', points: [spot(s)] }),
  ]),
  read('routines/pipe-route.ts', 'PIPES', (s) => lua(s, PIPES, around(s))),
  read('routines/pipe-route.ts', 'WHAT', (s) => lua(s, WHAT, { x: spot(s).x, y: spot(s).y })),  read('routines/mine.ts', 'MINE_LOOK', (s) => lua(s, MINE_LOOK, { x1: s.pos.x - HALF, y1: s.pos.y - HALF, x2: s.pos.x + HALF, y2: s.pos.y + HALF })),
  read('routines/mine.ts', 'MINE_DRILLS', (s) => lua(s, MINE_DRILLS, { x1: s.pos.x - HALF, y1: s.pos.y - HALF, x2: s.pos.x + HALF, y2: s.pos.y + HALF })),
  read('dry-drills.ts', 'readDrills', (s) => readDrills(s.b, s.player, [{ name: 'electric-mining-drill', x: 1e5, y: 1e5, drop: { x: 1e5, y: 1e5 }, empty: true }])),
  read('dry-drills.ts', 'LINE_ORES', (s) => lua(s, LINE_ORES, { at: [{ x: Math.floor(s.pos.x), y: Math.floor(s.pos.y) }] })),
  read('routines/move-drills.ts', 'MOVE_LOOK', (s) => lua(s, MOVE_LOOK, { x: Math.floor(s.pos.x) - HALF, y: Math.floor(s.pos.y) - HALF, w: 2 * HALF, h: 2 * HALF, ore: 'coal' })),
  read('routines/move-drills.ts', 'MOVE_STATE', (s) => lua(s, MOVE_STATE, { drills: [{ name: 'electric-mining-drill', x: s.pos.x, y: s.pos.y }], joins: [spot(s)] })),
  read('routines/clear-belt.ts', 'readPath', (s) => readPath(s.b, s.player, spot(s), spot(s)), noBelt),
  read('routines/clear-nest.ts', 'readScreen', (s) => readScreen(s.b, s.player)),
  read('routines/clear-nest.ts', 'nameSpawners', (s) => nameSpawners(s.b, s.player, [{ x: s.pos.x, y: s.pos.y, worm: false }])),
  read('routines/clear-nest.ts', 'inSight', async (s) => {
    const r = await inSight(s.b, s.player, [s.pos]);
    if (r.length !== 1) throw new Error(`inSight gave ${r.length} answers for one place`);
    return r;
  }),
  read('routines/coal-feed.ts', 'lookOre', (s) => lookOre(hands<Parameters<typeof lookOre>[0]>(s), s.pos, { ...around(s), cells: new Uint8Array() })),
  read('routines/gather.ts', 'KINDS', (s) => lua(s, KINDS, { type: 'simple-entity', word: 'rock' })),
  read('routines/coal-feed.ts', 'ON_BELT', (s) => lua(s, ON_BELT, { list: [{ name: belt(s)?.name ?? BELT, ...spot(s), direction: belt(s)?.direction ?? 0 }] }), noBelt),
  read('routines/gear-up.ts', 'gearHandsOf', (s) => gearHandsOf(hands(s)).gear()),
  read('routines/armour-grid.ts', 'readGrid', async (s) => (await readGrid(hands(s))) ?? 'no armour window open', () => 'reads the grid only while the armour window is open'),
  read('routines/repair-area.ts', 'readDamaged', (s) => readDamaged(hands(s), s.box)),
  read('routines/repair-area.ts', 'readRoom', (s) => readRoom(hands(s))),
  read('item-filter.ts', 'readItems', async (s) => {
    const r = await readItems(hands(s), 'iron', ['coal', 'no-such-item']);
    if (!r.list.some((i) => i.n === 'iron-plate') || r.unknown.join() !== 'no-such-item') throw new Error('the items by name did not come out');
    return r;
  }),
  read('demolishers.ts', 'demolisherAreas', async (s) => { await readPlace(s.b, s.player); return demolisherAreas(s.b, s.player, { maxAgeMs: 0 }); }, () => 'asks only where demolishers can live (Vulcanus)'),
  read('demolishers.ts', 'readDemolishers', (s) => readDemolishers(s.b, s.player)),
  read('routines/kill-demolisher.ts', 'readPower', (s) => readPower(hands(s))),
  read('routines/kill-demolisher.ts', 'readField', (s) => readField(hands(s), s.box), () => 'a demolisher only where one is in sight'),
  read('routines/base-layout.ts', 'readLand', (s) => readLand(hands<Parameters<typeof readLand>[0]>(s), s.box)),
  read('routines/base-layout.ts', 'readRuns', (s) => readRuns(hands<Parameters<typeof readRuns>[0]>(s), [sample(s, s.machine, 'assembling-machine-1'), sample(s, s.drill, 'electric-mining-drill')]), no('machine')),
  read('routines/base-layout.ts', 'readMakes', (s) => readMakes(hands(s), ['iron-gear-wheel', 'no-such-item'])),
  read('routines/arm.ts', 'readSpace', (s) => readSpace(hands(s), 'firearm-magazine')),
  read('routines/turret-ammo.ts', 'enemyAt', (s) => enemyAt(hands(s), { x: 0, y: 0 }, 40)),
  read('routines/turret-ammo.ts', 'crowd', (s) => crowd(hands(s), 60)),
  read('routines/platform-look.ts', 'readScreen', (s) => platformLook.readScreen(hands(s))),
  read('routines/platform-look.ts', 'readSurfaceName', (s) => platformLook.readSurfaceName(hands(s), 1)),
  read('routines/platform-look.ts', 'readSurface', (s) => platformLook.readSurface(hands(s))),
  read('routines/platform-look.ts', 'readFilterWindow', (s) => platformLook.readFilterWindow(hands(s))),
  read('routines/platform-look.ts', 'readModuleWindow', (s) => platformLook.readModuleWindow(hands(s))),
  read('routines/platform-look.ts', 'readStock', (s) => platformLook.readStock(hands(s))),
  read('routines/platform-look.ts', 'readProtos', (s) => platformLook.readProtos(hands(s), ['space-platform-foundation', 'crusher', 'inserter', 'speed-module'], 'none')),
  read('routines/platform-look.ts', 'readCells', (s) => platformLook.readCells(hands(s), 'crusher', 'item')),
  read('routines/platform-look.ts', 'readOnBelts', (s) => platformLook.readOnBelts(hands(s), 'firearm-magazine')),
  read('routines/platform-look.ts', 'readLocked', (s) => platformLook.readLocked(hands(s), ['crusher', 'pipe'])),
  read('routines/platform-look.ts', 'readDanger', (s) => platformLook.readDanger(hands(s))),
  read('routines/orbital-drop.ts', 'readHub', (s) => readHub(hands(s))),
  read('routines/orbital-drop.ts', 'readLanding', (s) => readLanding(hands(s), 'nauvis')),
  read('routines/pad-request.ts', 'readPad', (s) => readPad(hands(s))),
  read('routines/pad-request.ts', 'readPadAsks', (s) => readPadAsks(hands(s), 'nauvis')),
  read('rails.ts', 'readRails', (s) => readRails(s.b, s.player, { x1: Math.floor(s.pos.x) - 20, y1: Math.floor(s.pos.y) - 20, x2: Math.floor(s.pos.x) + 20, y2: Math.floor(s.pos.y) + 20 })),
  read('rails.ts', 'readRailSite', (s) => readRailSite(s.b, s.player, { x1: Math.floor(s.pos.x) - 20, y1: Math.floor(s.pos.y) - 2, x2: Math.floor(s.pos.x) + 20, y2: Math.floor(s.pos.y) + 2 })),
  read('routines/wire-sense.ts', 'readWire', (s) => readWire(hands(s), { name: 'inserter', position: { x: 2.5, y: 0.5 } }, { name: 'buffer-chest', position: { x: 3.5, y: 0.5 } }, 'red')),
  read('routines/wire-sense.ts', 'readSignal', (s) => readSignal(hands(s), 'virtual:signal-A')),
  read('routines/wire-sense.ts', 'readLogistic', (s) => readLogistic(hands(s), sample(s, s.inserter, 'inserter')), no('inserter')),
  read('routines/wire.ts', 'touch', (s) => lua(s, WIRE_HAND)),
  read('routines/bag-request.ts', 'readTrash', (s) => readTrash(hands(s))),
  read('routines/bag-request.ts', 'readBag', (s) => readBag(hands(s), ['iron-plate', 'repair-pack', 'medium-electric-pole', 'firearm-magazine'])),
  read('routines/ship-request.ts', 'readShip', (s) => readShip(hands(s)), () => 'only with the hub window open'),
  read('routines/ship-request.ts', 'readOrigins', async (s) => {
    const r = await readOrigins(hands(s));
    if (!r.some((x) => x.n === 'nauvis' && x.planet)) throw new Error('nauvis is not among the planets');
    return r;
  }),
  read('routines/silo-auto.ts', 'readAuto', (s) => readAuto(hands(s)), () => 'only with the window of a rocket silo open'),
  read('routines/artillery-auto.ts', 'readGunAuto', (s) => readGunAuto(hands(s)), () => 'only with the window of an artillery turret open'),
  read('routines/turret-targets.ts', 'readTargets', (s) => readTargets(hands(s)), () => 'only with the window of a turret open'),
  read('routines/turret-targets.ts', 'readPlatformTurrets', (s) => readPlatformTurrets(hands(s), 1, ''), (v) => `turrets of the first platform: ${JSON.stringify(v).slice(0, 80)}`),
  read('routines/turret-targets.ts', 'checkOrder', (s) => checkOrder(hands(s), { turret: 'gun-turret', want: { targets: ['big-oxide-asteroid'], ignore_unprioritised: true } }), () => 'asks the game for the names of one order'),
  read('routines/platform-go.ts', 'readFlight', (s) => go.readFlight(hands(s)), () => 'only with the remote view on an own platform'),
  read('routines/platform-go.ts', 'readStops', (s) => go.readStops(hands(s)), () => 'only with the hub window open'),
  read('routines/platform-go.ts', 'readPlaces', async (s) => {
    const r = await go.readPlaces(hands(s));
    if (!r.includes('nauvis')) throw new Error('nauvis is not among the places a platform can fly to');
    return r;
  }),
  read('routines/platform-go.ts', 'readParts', (s) => go.readParts(hands(s)), () => 'only with the remote view on an own platform'),
  read('routines/platform-go.ts', 'readWires', (s) => go.readWires(hands(s)), () => 'only with the remote view on an own platform'),
  read('routines/platform-go.ts', 'readHand', (s) => go.readHand(hands(s))),
  read('routines/platform-go.ts', 'readAsked', (s) => go.readAsked(hands(s)), () => 'only with the hub window open'),
  read('routines/platform-go.ts', 'readBelow', (s) => go.readBelow(hands(s)), () => 'only with the hub window open'),
  read('routines/ship-groups.ts', 'readGroups', (s) => readGroups(hands(s)), () => 'only with the hub window open'),
  read('routines/ship-ledger.ts', 'readPadAsks', (s) => readShipPadAsks(hands(s)), () => 'only with the remote view on an own platform over a planet'),
  read('routines/platform-go.ts', 'readHover', (s) => go.readHover(hands(s)), () => 'only with the cursor on a thruster, tank or turret'),
  read('routines/passenger.ts', 'readTrip', (s) => readTrip(hands(s))),
  read('routines/passenger.ts', 'readWorn', (s) => readWorn(hands(s))),
  read('routines/passenger.ts', 'readSilos', (s) => readSilos(hands(s))),
  read('routines/passenger.ts', 'readPlanets', async (s) => {
    const r = await readPlanets(hands(s), 'nauvis');
    if (!r.names.includes('nauvis') || !r.spawn) throw new Error(`the planets read ${JSON.stringify(r)}`);
    return r;
  }),
  read('routines/launch-rocket.ts', 'readPlatforms', (s) => readPlatforms(hands(s))),
  read('routines/launch-rocket.ts', 'readPart', async (s) => {
    const r = await readPart(hands(s), 'rocket-part');
    if (r.length !== 3) throw new Error(`a rocket part shows ${r.length} ingredients, not 3`);
    return r;
  }),
  read('routines/launch-rocket.ts', 'readKind', async (s) => {
    const r = await readKind(hands(s), 'speed-module');
    if (!r.module || !r.stack || !r.weight || !r.lift) throw new Error(`a speed module reads ${JSON.stringify(r)}`);
    return r;
  }),
  read('routines/pipe-route.ts', 'pipeEnd', (s) => pipeEnd(hands<Parameters<typeof pipeEnd>[0]>(s), s.pos)),
  read('routines/smelter.ts', 'lanesAt', (s) => lanesAt(hands<Parameters<typeof lanesAt>[0]>(s), beltTiles(s)), noBelt),
];

const METHOD = 'a motor primitive (sends input); its Lua reads run as the player.ts entries';
/** Functions of rig/src that call query and are not run here, each with the reason. */
export const EXCEPTIONS: Record<string, string> = {
  ...Object.fromEntries(['aim', 'binBlueprint', 'pickItem', 'takeFromAmmoSlot', 'place', 'layTile', 'rotateEntity', 'replaceEntity', 'craftOpen', 'guiSlot', 'putInSlot', 'putFromBag', 'enemyNear',
    'handOut', 'loadGun', 'putCarried', 'ammoSlots', 'unslotPart', 'have', 'bagSlots', 'freeSlots', 'stackSize', 'slotFinder', 'moveStacks', 'slotWithRoom']
    .map((m) => [`player.ts:Player.${m}`, METHOD])),
  'real-save.ts:readsOf': 'operator tool: runs the Lua of the file it is given',
  'machines.ts:findSlot': 'needs an open window and the gui op; its one query is MAIN_SIZE',
  'recipes.ts:setRecipeOnScreen': 'sends input; its read is INFO',
  'recipes.ts:setRecipeByTable': 'sends input; its read is INFO',
  'routines/robot-remove.ts:badTurn': 'its read is recipes.ts:INFO',
  'shore.ts:withStands': 'runs inside readShore (the stand check only when there is water near)',
  'routines/armour-grid.ts:gridHandsOf': 'sends input; its reads are GRID, SLOTS and MAIN_SIZE',
  'routines/assembler-row.ts:buildAssemblers': 'builds; its read is RECIPE',
  'routines/drive-to.ts:enemyNear': 'its read is ENEMY_CLOSE',
  'routines/tank-nest.ts:movesOf': 'the hands of tank_nest; its read is ENEMY_CLOSE',
  'routines/tank-nest.ts:sweep': 'drives and shoots; its read is ENEMY_CLOSE',
  'tank.ts:loadTank': 'its reads are SLOTS and MAIN_SIZE',
  'tank.ts:ride': 'its read is ENEMY_CLOSE',
  'tank.ts:repairTank': 'its read is ENEMY_CLOSE',
  'routines/mine.ts:buildMine': 'builds; its reads are MINE_LOOK and MINE_DRILLS',
  'routines/move-drills.ts:moveDrills': 'builds; its reads are MOVE_LOOK and MOVE_STATE',
  'routines/belt-route.ts:layRoute': 'builds; its read is JOINED',
  'routines/belt-route.ts:readTiles': 'its read is GROUND',
  'routines/long-belt.ts:layLongBelt': 'builds; its reads are readRun and JOINED',
  'routines/pipe-route.ts:layPipe': 'builds; its reads are IRON, PIPES and pipeEnd',
  'routines/pipe-route.ts:piecesIn': 'its read is PIPES',
  'routines/pipe-route.ts:whatStands': 'its read is WHAT',
  'routines/pipe-route.ts:otherEnd': 'its read is WHAT',
  'routines/coal-feed.ts:onScreenBelts': 'needs a looked-at screen; its read is ON_BELT',
};

export type Outcome = { name: string; ok: boolean; ms: number; bytes: number; error?: string; note?: string };

const short = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(-300); // a Lua error names its cause last

/** The bridge a read gets: the ops that only read (lua, gui), with a timeout; failures are noted even when the read swallows them. */
function readOnly(real: Pick<Bridge, 'raw'>, seen: { calls: number; bytes: number; errors: string[] }): Bridge {
  const refuse = (op: string): never => {
    seen.errors.push(`refused op ${op}: sense smoke only reads`);
    throw new Error(seen.errors.at(-1));
  };
  return {
    async raw(req: Step): Promise<Reply> {
      if (req.op === 'gui') return real.raw(req, CALL_MS); // a read that needs it says so itself when it fails
      if (req.op !== 'lua') refuse(req.op);
      seen.calls++;
      const r = await real.raw(req, CALL_MS);
      if (r.ok) seen.bytes += String(r.result ?? '').length;
      else seen.errors.push(String(r.error));
      return r;
    },
    call: async (op: string) => refuse(op),
    seq: async () => refuse('seq'),
    close: () => {},
  } as unknown as Bridge;
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`no answer within ${ms} ms`)), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** The player's place and what stands near it. A part that cannot be read is left empty: its own entry says why. */
async function look(real: Pick<Bridge, 'raw'>, player: string): Promise<Omit<Sample, 'b'>> {
  const b = readOnly(real, { calls: 0, bytes: 0, errors: [] });
  const pos = (await within(senses.self(b, player), READ_MS)).position;
  const near = (types: string[]) => within(senses.nearby(b, player, 32, { types, limit: 40 }), READ_MS).then((l) => (Array.isArray(l) ? l : []), () => [] as senses.Entity[]);
  const [under, plain, inserters, drills, machines] = await Promise.all(
    [['underground-belt'], ['transport-belt'], ['inserter'], ['mining-drill'], ['assembling-machine', 'furnace']].map(near));
  return {
    player, pos, box: { left_top: { x: pos.x - HALF, y: pos.y - HALF }, right_bottom: { x: pos.x + HALF, y: pos.y + HALF } },
    belts: [...under.slice(0, 10), ...plain.slice(0, 10)], inserter: inserters[0], drill: drills[0], machine: machines[0],
  };
}

/** Runs the named reads (all when none is named) one after the other. */
export async function smoke(real: Pick<Bridge, 'raw'>, player: string, names: string[] = [], reads: SenseRead[] = READS): Promise<Outcome[]> {
  const unknown = names.filter((n) => !reads.some((r) => r.name === n));
  if (unknown.length) throw new Error(`unknown sense ${unknown.join(', ')}; one of: ${reads.map((r) => r.name).join(' ')}`);
  const base = await look(real, player);
  const out: Outcome[] = [];
  for (const r of reads.filter((x) => !names.length || names.includes(x.name))) {
    const seen = { calls: 0, bytes: 0, errors: [] as string[] };
    const s = { ...base, b: readOnly(real, seen) };
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
    const start = Date.now();
    let thrown: string | undefined;
    try {
      await within(r.run(s), READ_MS);
    } catch (e) {
      thrown = e instanceof Error ? e.message : String(e);
    } finally {
      console.warn = warn;
    }
    // the bridge's own error first: a read that swallows it returns something harmless
    const error = seen.errors[0] ?? (thrown && [thrown, ...warned].join('; ')) ?? (warned[0] || (seen.calls ? undefined : 'sent no query'));
    out.push({ name: r.name, ok: !error, ms: Date.now() - start, bytes: seen.bytes, ...(error ? { error: short(error) } : {}), note: r.partial?.(s) });
  }
  return out;
}

export const line = (o: Outcome): string =>
  `${o.name.padEnd(18)} ${o.ok ? 'ok  ' : 'FAIL'} ${String(o.ms).padStart(5)} ms ${String(o.bytes).padStart(7)} B${o.note ? `  (partial: ${o.note})` : ''}${o.error ? `  ${o.error}` : ''}`;
