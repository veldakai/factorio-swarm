#!/usr/bin/env python3
"""Share of the game agents' time by kind of work, from their traces. Usage: work_split.py HOURS [RUNTIME_DIR]. Reads only."""
import collections, glob, json, os, sys, time

HOURS = float(sys.argv[1]) if len(sys.argv) > 1 else 4
RUNTIME = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'runtime')
KINDS = {
    'carry': 'insert_into take_from feed_lab pick_from_slot refuel_round gear_up',
    'craft by hand': 'craft', 'gather': 'gather mine',
    'build': 'build_plan build_ghosts place place_inserter lay_belt route_belt route_pipe rotate set_recipe set_filter upgrade build_smelter base_layout platform_build chest_request fix_power',
    'tidy': 'clear_belt pick_up_entity remove', 'fight and drive': 'fight clear_nest tank_nest drive_to kill_demolisher',
    'repair': 'rebuild_losses repair repair_area', 'wait': 'wait_until', 'walk': 'walk_to', 'rocket and ship': 'launch_rocket platform_go orbital_drop pad_request',
    'talk': 'chat finish_task board_list board_message board_request board_done board_request_met',
}
KIND = {tool: kind for kind, names in KINDS.items() for tool in names.split()}
LOOKS = ('glance', 'open_entity', 'close_gui', 'close_map')


def kind_of(tool):
    return KIND.get(tool) or ('look' if tool.startswith('look') or tool in LOOKS else 'other: ' + tool)


since = time.time() - HOURS * 3600
time_by, trips, carried = collections.defaultdict(collections.Counter), collections.Counter(), collections.Counter()
for path in glob.glob(os.path.join(RUNTIME, 'traces', '*', '*.jsonl')):
    agent = os.path.basename(path)[:-6]
    if '.' in agent or os.path.getmtime(path) < since:
        continue
    with open(path, errors='replace') as lines:
        for line in lines:
            try:
                span = json.loads(line)
                end, start = int(span['endTimeUnixNano']) / 1e9, int(span['startTimeUnixNano']) / 1e9
            except (ValueError, KeyError):
                continue
            if end < since:
                continue
            name, at = span.get('name', ''), span.get('attributes', {})
            if name.startswith('tool '):
                kind = kind_of(name[5:])
                time_by[agent][kind] += end - start
                if kind == 'carry':
                    try:
                        args = json.loads(at.get('swarm.tool.arguments') or '{}')
                    except ValueError:
                        args = {}
                    carried[f"{name[5:]} {args.get('item') or args.get('pack') or '?'} / {args.get('name') or '?'}"] += end - start
            elif name == 'coded_trip':
                trip = str(at.get('swarm.trip'))
                trips[trip] += 1
                time_by[agent]['trip: ' + trip] += float(at.get('swarm.trip_seconds') or 0)

total = collections.Counter()
for agent, kinds in sorted(time_by.items()):
    total.update(kinds)
    print(f"{agent}: {sum(kinds.values()) / 60:.0f} of {HOURS * 60:.0f} min in tools and trips; " + ', '.join(f'{k} {v / 60:.0f}' for k, v in kinds.most_common(10)))
all_time = sum(total.values()) or 1
print('ALL: ' + ', '.join(f'{k} {100 * v / all_time:.0f}%' for k, v in total.most_common(14)))
print('CARRIED (s): ' + ', '.join(f'{k} {v:.0f}' for k, v in carried.most_common(15)))
print('TRIPS: ' + ', '.join(f'{k} {v}' for k, v in trips.most_common()))
