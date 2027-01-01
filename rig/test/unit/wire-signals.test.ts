// wire: fluid and virtual signals and the logistic condition: the cell-by-cell pick, the logistic panel and the refusals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logisticButton, logisticCondition, pickOther } from '../../src/routines/wire.ts';
import { readSignal } from '../../src/routines/wire-sense.ts';
import { wireTool } from '../../../agent/src/wire-tool.ts';
import type { Tree } from '../../src/layout.ts';

const rect = (x: number) => ({ x, y: 0, w: 1, h: 1 });

/** A selection window of 3 tabs; the wanted signal is the second cell of tab 2, the guess says tab 1. */
function picker(tabs: string[][]) {
  let tab = 0, got = '';
  const h = {
    click: async (at: { x: number }) => { const x = Math.floor(at.x); if (x >= 100) tab = x - 100; else got = tabs[tab][x] ?? got; },
    type: async () => {},
  } as unknown as Parameters<typeof pickOther>[0];
  const how = {
    press: async () => {}, chosen: async () => got || undefined, tree: async () => null,
    open: (async (_: unknown, what: string) => what === 'the search box' ? true
      : { search: rect(-1), field: rect(-1), confirm: null, tabs: tabs.map((_, i) => rect(100 + i - 0.5)), cells: tabs[tab].map((_, i) => rect(i - 0.5)) }) as Parameters<typeof pickOther>[2]['open'],
    refuse: (why: string): never => { throw new Error(why); },
  };
  return { h, how, got: () => got };
}
const signal = { id: 'fluid:light-oil', kind: 'fluid' as const, text: 'light oil', tab: 1 };

test('a fluid signal is looked for cell by cell, in the guessed tab first and then beside it', async () => {
  const f = picker([['a'], ['recipe:x'], ['recipe:y', 'fluid:light-oil']]);
  await pickOther(f.h, signal, f.how);
  assert.equal(f.got(), 'fluid:light-oil');
});

test('a signal that is in no tab is refused, not taken for another', async () => {
  const f = picker([['a'], ['recipe:x'], ['b']]);
  await assert.rejects(pickOther(f.h, signal, f.how), /light-oil could not be chosen/);
});

test('a selection window that stays open with its text is emptied before the next search', async () => {
  // The signal is in the third tab only: the tab tried first is empty, so the search is left standing there.
  let text = '', field = false, tab = 0, got = '';
  const h = {
    click: async (at: { x: number }, button?: string) => {
      const x = Math.floor(at.x);
      if (x === -1) field = true;
      else if (x === 50 && button) text = '';
      else if (x >= 100 && x < 200) tab = x - 100;
      else if (x === 200) got = signal.id;
    },
    type: async (t: string) => { text += t; },
  } as unknown as Parameters<typeof pickOther>[0];
  await pickOther(h, signal, {
    press: async () => {}, chosen: async () => got || undefined, tree: async () => null,
    open: (async (_: unknown, what: string) => what === 'the search box' ? true : {
      search: rect(-1.5), field: field ? rect(49.5) : null, confirm: null,
      tabs: [rect(99.5), rect(100.5), rect(101.5)], cells: tab === 2 && text === signal.text ? [rect(199.5)] : [],
    }) as Parameters<typeof pickOther>[2]['open'],
    refuse: (why) => { throw new Error(why); },
  });
  assert.equal(got, signal.id);
});

const widget = (i: number, parent: number, cls: string) => ({ i, parent, cls, clip: true, rect: rect(i) });
const tree = (...w: ReturnType<typeof widget>[]) => ({ widgets: Object.assign([], Object.fromEntries(w.map((x) => [x.i, x]))) }) as unknown as Tree;

test('the logistic button is the one beside the close button; without a panel there is no condition', () => {
  const t = { widgets: [widget(0, -1, 'agui::HorizontalFlow'), widget(1, 0, 'IconButton'), widget(2, 0, 'IconButton'), widget(3, 0, 'CloseButton')] } as unknown as Tree;
  assert.equal(logisticButton(t)?.i, 2);
  assert.equal(logisticCondition(t), null);
});

const bridge = (answer: object) => ({ name: 'a1', bridge: { raw: async () => ({ ok: true, result: JSON.stringify(answer) }) } }) as unknown as Parameters<typeof readSignal>[0];

test('a name the game does not know has no signal', async () => {
  assert.equal(await readSignal(bridge({ unknown: true }), 'lite-oil'), undefined);
});

test('remove and a condition together are refused for the logistic condition too', async () => {
  const r = await wireTool.run({} as never, { name: 'inserter', x: 0, y: 0, logistic: true, remove: true, item: 'iron-plate', comparator: '<', count: 5 });
  assert.equal(r.ok, false);
});
