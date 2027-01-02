// Which tools do work on an order and which only look or talk. order-pace.ts asks: a task that did no work makes its order wait.
// Every registered tool stands in one of the two lists; a unit test (order-goes-on.test.ts) fails until a new one does.
// Free play counts by its own list (team.ts, madeAChange).
import type { Message } from './model.ts';
import { onlyLooked, toolCalls, type ToolCall } from './team.ts';

/** Success changes the world, the bag, a machine's setting or the research queue. */
export const WORK_TOOLS: ReadonlySet<string> = new Set([
  'mine', 'gather', 'craft', 'cancel_craft', 'gear_up', 'insert_into', 'take_from', 'put_in_slot', 'pick_from_slot', 'feed_lab', 'refuel_round',
  'place', 'place_inserter', 'lay_belt', 'clear_belt', 'pick_up_entity', 'rotate', 'set_recipe', 'set_filter', 'set_spoil_priority', 'limit_chest', 'wire', 'upgrade', 'start_research',
  'build_plan', 'build_layout', 'build_ghosts', 'route_belt', 'long_belt', 'route_pipe', 'build_smelter', 'build_mine', 'build_assemblers', 'build_coal_feed', 'setup_power', 'fix_power',
  'base_layout', 'rebuild_losses', 'repair_area', 'fight', 'clear_nest', 'tank_nest', 'kill_demolisher',
  'launch_rocket', 'platform_build', 'platform_go', 'orbital_drop', 'pad_request', 'ship_request', 'ship_wait', 'silo_auto', 'artillery_auto', 'turret_targets', 'chest_request', 'mall_cell', 'robot_build', 'laser_strike', 'remove_ghosts', 'robot_remove', 'train', 'drive_to', 'board_platform', 'drop_to_planet', 'rail_bridge', 'artillery_aim',
]);
/** Looks, windows, a stack taken into the hand, waiting and talk. walk_to: only its first end at a place of the order counts (order-pace.ts). */
export const LOOK_TOOLS: ReadonlySet<string> = new Set([
  'glance', 'look_inventory', 'look_around', 'look_at', 'check_freshness', 'look_map', 'find_on_map', 'area_status', 'look_soil', 'look_patch_richness', 'look_crafting', 'look_research', 'look_recipe', 'plan_rate', 'look_technologies', 'look_production', 'look_shore', 'look_threats', 'look_by_hand', 'ship_status', 'gap_report', 'look_robots', 'open_playbook',
  'bag_request', 'open_map', 'close_map', 'close_gui', 'open_entity', 'read_opened', 'pick_item', 'walk_to', 'wait_until', 'finish_task', 'chat',
  'board_list', 'board_claim_task', 'board_claim_area', 'board_release', 'board_done', 'board_request', 'board_request_met', 'board_share', 'board_plan', 'board_plan_edit', 'board_plan_remove', 'board_message',
]);

/** Where an answer says what the call itself brought: items in the bag, parts that stand now, shells fired at a nest, turrets set down. */
const GAINS = ['gathered', 'gained', 'taken', 'moved', 'queued', 'crafted', 'placed', 'turned', 'swapped', 'did', 'shells_used', 'turrets_placed'];
const some = (v: unknown): boolean => (typeof v === 'number' ? v > 0 : Array.isArray(v) ? v.length > 0 : !!v && typeof v === 'object' && Object.values(v).some(some));
/** A failed or stopped call that got something all the same. A part that was placed but not turned or fuelled stands; "occupied by" shows one that stood before. */
const gotPart = (out: Record<string, unknown>): boolean => GAINS.some((k) => some(out[k])) || (!!out.entity && /^(placed facing|fuel:)/.test(String(out.reason)));

/** This call did work: it succeeded, or it failed with part of it done, and it was no dry run or look by its arguments. */
const worked = (c: ToolCall): boolean => WORK_TOOLS.has(c.name) && !onlyLooked(c) && !((c.name === 'pad_request' || c.name === 'chest_request') && !String(c.input.item ?? '').trim() && !Number(c.input.radius)) && (c.ok || gotPart(c.out));
export const didWork = (messages: Message[]): boolean => toolCalls(messages).some(worked);

/** So many work calls are remembered to tell new work from a repeat. */
const REMEMBERED_WORK = 500;
/** A work call without what differs between two tries of the same job. */
const signature = (c: ToolCall): string => `${c.name} ${Object.entries(c.input).filter(([k]) => k !== 'count' && k !== 'max_seconds').map(([k, v]) => `${k}=${JSON.stringify(v)}`).sort().join(' ')}`;
/** Whether these messages hold a work call that is not in `seen`; all of them are remembered there, the oldest dropped. */
export function newWork(messages: Message[], seen: Set<string>): boolean {
  let fresh = false;
  for (const s of toolCalls(messages).filter(worked).map(signature)) { fresh ||= !seen.has(s); seen.delete(s); seen.add(s); }
  for (const s of seen) { if (seen.size <= REMEMBERED_WORK) break; seen.delete(s); }
  return fresh;
}
