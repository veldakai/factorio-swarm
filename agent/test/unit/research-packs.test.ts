// The duty and a wish: no technology goes first whose packs are at 0, and a mere mention in an order is no wish.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Board } from '../../src/board.ts';
import { researchDuty, SLOW_MS } from '../../src/research-duty.ts';
import { comesBack, dry, namedIn, NONE_MADE, standIn, withResearchWish, type First, type Order, type Wish } from '../../src/research-order.ts';
import { ToolRegistry } from '../../src/tools.ts';
import type { ResearchView, Tech } from '../../../rig/src/research.ts';

const pack = (c: string) => c + '-science-pack';
const [RED, BLUE, PURPLE, YELLOW, EM] = ['automation', 'chemical', 'production', 'utility', 'electromagnetic'].map(pack) as [string, string, string, string, string];
const tech = (name: string, units: number, packs: string[]): Tech => ({ name, units, seconds: 60, progress: 0, packs: Object.fromEntries(packs.map((p) => [p, 1])) });
const bomb = tech('atomic-bomb', 5000, [RED, BLUE, YELLOW]), steel = tech('steel-plate-productivity', 1500, [RED, BLUE, PURPLE]), processing = tech('processing-unit-productivity', 1000, [RED, EM]);
const LABS = 29;

const KNOWN = [bomb.name, steel.name, processing.name];
test('only a text that asks for a technology is an order for it: the sentences of 27 Dec are none', () => {
  for (const x of [
    'NOW otto: otto, two things on NAUVIS, from the map, by 18:30 UTC. 1. Labs: 1 of 29 works. processing-unit-productivity needs electromagnetic-science-pack and none reaches the labs (696 lie in the robot store): feed them to the labs, or put at the front a research that needs only automation packs.',
    'Labs on Nauvis need electromagnetic-science-pack (order p12818, processing-unit-productivity). Juno reported 1226 of them in the chest.',
    'the labs stand: processing-unit-productivity cannot run', 'processing-unit-productivity is in the research queue', 'no processing-unit-productivity for now',
    'not research processing-unit-productivity',
  ]) assert.deepEqual(namedIn(x, KNOWN), [], x);
  for (const x of ['research processing-unit-productivity', 'start processing-unit-productivity', 'processing-unit-productivity first', 'processing-unit-productivity to the front', 'queue processing-unit-productivity']) {
    assert.deepEqual(namedIn(x, KNOWN), [processing.name], x);
  }
});

test('a pack is at 0: none in store and fewer than 10 a minute made; an unknown store says nothing', () => {
  assert.deepEqual(dry([YELLOW], { [YELLOW]: 5 }, { [YELLOW]: 0 }), [YELLOW]);
  assert.deepEqual(dry([YELLOW], { [YELLOW]: NONE_MADE }, { [YELLOW]: 0 }), []);
  assert.deepEqual(dry([YELLOW], { [YELLOW]: 5 }, { [YELLOW]: 1 }), []);
  assert.deepEqual(dry([YELLOW], { [YELLOW]: 5 }, {}), []);
});

test('18:17: atomic-bomb is neither a stand-in nor back first with utility packs at 0 in store and 5 a minute, whatever is wished', () => {
  const made = { [RED]: 60, [BLUE]: 60, [PURPLE]: 11, [YELLOW]: 5 }, store = { [YELLOW]: 0 }, supply = { made, stock: { [YELLOW]: 400 } };
  const slow = tech('x', 1000, [RED, PURPLE]);
  const view = { available: [slow, bomb], queue: [slow.name, bomb.name] };
  const pick = (s?: Record<string, number>) => standIn({ view, current: slow.name, supply, now: 0, labs: LABS, wishes: [bomb.name], queueMax: 7, ...(s ? { store: s } : {}) })?.name;
  assert.equal(pick(), bomb.name);
  assert.equal(pick(store), undefined);
  assert.equal(comesBack([{ tech: bomb }], { supply, store, now: 0, labs: LABS, current: slow }), undefined);
});

test('a current research that hardly moves does not make next to nothing enough', () => {
  const crawling = tech('x', 1000, [EM]);
  assert.equal(comesBack([{ tech: bomb }], { supply: { made: { [RED]: 60, [BLUE]: 60, [YELLOW]: 5, [EM]: 0.3 }, stock: {} }, now: 0, labs: LABS, current: crawling }), undefined);
});

test('17:53: the current one needs a pack at 0 in store: the duty switches although a lab still moves it', async () => {
  const board = new Board(fs.mkdtempSync(path.join(os.tmpdir(), 'packs-')));
  let t = 1_000_000_000, progress = 0.5;
  const topics = [bomb, steel], queue = [bomb.name, steel.name], puts: string[] = [];
  await board.researchRecord((r) => { r.topics = topics; });
  const rates = { [RED]: 75, [BLUE]: 60, [PURPLE]: 11, [YELLOW]: 5 };
  const duty = researchDuty({ now: () => t, record: (f) => board.researchRecord(f), glance: async () => ({ name: queue[0]!, progress }), goals: async () => [], packs: async () => Object.keys(rates), rates: async () => rates, labs: async () => LABS,
    view: async () => ({ current: { name: queue[0]!, progress }, queue: [...queue], researched: [], by_action: [], available: topics }),
    store: async () => ({ [YELLOW]: 0, [PURPLE]: 200 }),
    start: async (name) => { puts.push(name); queue.splice(0, queue.length, name, ...queue.filter((n) => n !== name)); return { ok: true, queue: [...queue] }; } });
  for (let i = 0; i < 3; i++) { await duty.job(); t += SLOW_MS; progress += 10 / bomb.units; }
  assert.deepEqual(puts, [steel.name]);
});

const view = (queue: string[]): ResearchView => ({ current: { name: queue[0]!, progress: 0 }, queue, researched: [], by_action: [], available: [processing, steel, bomb] });
async function start(o: { orders: Order[]; wishes: string[]; stock: Record<string, number>; ok?: boolean; names: string[] }) {
  const calls: Record<string, unknown>[] = [], notes: (Wish | First | undefined)[] = [];
  const tool = withResearchWish(new ToolRegistry().add({ name: 'start_research', run: async (_h: unknown, i: Record<string, unknown>) => {
    calls.push(i); return o.ok === false ? { ok: false, reason: 'not queued', queue: [bomb.name] } : { ok: true, current: { name: processing.name }, queue: [processing.name, steel.name], packs: {} };
  } } as never), { agent: 'otto', queueMax: 7, orders: async () => o.orders, wishes: async () => ({ names: o.wishes, at: 1, ordered: o.wishes }), note: async (f, w) => { notes.push(f, w); }, view: () => view([processing.name]),
    supply: async () => ({ made: { [RED]: 60, [BLUE]: 60, [PURPLE]: 11 }, stock: o.stock }), labs: async () => LABS });
  return { out: await tool.get('start_research')!.run({} as never, { names: o.names, first: true }) as { note?: string }, calls };
}

test('a wish whose pack is at 0 does not stay ahead; the result says it is kept and comes back', async () => {
  const { out, calls } = await start({ orders: [], wishes: [processing.name], stock: {}, names: [steel.name] });
  assert.deepEqual(calls[0], { names: [steel.name], first: true, keep: [processing.name] });
  assert.match(out.note!, /processing-unit-productivity is a wish that is kept, not put first while there are no electromagnetic science packs; it comes back/);
  const own = await start({ orders: [], wishes: [processing.name], stock: {}, names: [processing.name] });
  assert.equal(own.calls[0]!.first, false);
});

test('a refusal names a technology that can run now', async () => {
  const ahead = await start({ orders: [], wishes: [processing.name], stock: { [EM]: 500 }, names: [steel.name] });
  assert.match(ahead.out.note!, /processing-unit-productivity stays ahead: a human ordered it\. (processing-unit|steel-plate)-productivity can run now\./);
  const failed = await start({ orders: [], wishes: [], stock: {}, ok: false, names: [bomb.name] });
  assert.match(failed.out.note!, /steel-plate-productivity can run now\./);
});
