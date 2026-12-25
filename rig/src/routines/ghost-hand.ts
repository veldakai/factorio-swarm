// What a hand in the remote view does with ghosts, on a space platform (platform_build) and on a planet (robot_build): takes the ghost
// of an item out of the picker, turns and places it, turns what lies there, sets a machine's recipe. Only mouse and keyboard; every
// act is verified by the caller's own read of the place. Measured on 2.1.28 (docs/routines.md, platform_build).
import * as look from './platform-look.ts';
import { wait, type platformView, type ViewHands } from './platform-view.ts';
import { picker, recipeButton, centre, type Tree } from '../layout.ts';
import { KEYS } from '../keys.ts';
import { shownName } from '../shown-names.ts';
import type { Player } from '../player.ts';
import type { Pos } from '../senses.ts';

export const DIRECTIONS = { north: 0, east: 4, south: 8, west: 12 } as const;
export const face = (dir: number): string => Object.keys(DIRECTIONS)[dir / 4] ?? String(dir);

export type GhostHands = ViewHands & Pick<Player, 'type'>;
/** What is to be placed: x, y its middle, dir the game's direction. rotates: it has a direction that counts. */
export type ToPlace = { name: string; x: number; y: number; dir: number; rotates: boolean; recipe?: string };
type Remote = Pick<ReturnType<typeof platformView>, 'refuse' | 'screen' | 'tree' | 'guard' | 'until' | 'closeWindows' | 'emptyHand' | 'pointOf'>;

/** thingAt: what stands or is a ghost at the place now. press: the click that sets the ghost down there. */
export function ghostHand<P extends ToPlace>(h: GhostHands, remote: Remote, thingAt: (p: P) => Promise<{ name: string; dir: number; recipe?: string } | undefined>, press: (at: Pos, p: P) => Promise<void> = (at) => h.click(at)) {
  const { refuse, screen, tree, guard, until, closeWindows, emptyHand, pointOf } = remote;
  /** A window of the picker kind: search, type, click the cell of what is wanted, confirm when the game asks. */
  const choose = async (label: string, index: number, tab: number, first: boolean, find: (t: Tree) => ReturnType<typeof picker>): Promise<boolean> => {
    let p = (await until(tree, (t) => !!t && !!find(t), 2000)).value;
    const open = p && find(p);
    if (!open) return false;
    if (!open.field) await h.click(centre(open.search));
    await until(tree, (t) => !!t && !!find(t)?.field, 1000);
    // The box keeps the words of the search before: select them, so that typing replaces them.
    await h.seq([{ op: 'key', key: KEYS.command, down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'A', down: true }, { op: 'wait', ms: 40 }, { op: 'key', key: 'A', down: false }, { op: 'key', key: KEYS.command, down: false }]);
    await h.type(label);
    await wait(250);
    if (!first) {
      const tabs = (await tree())?.widgets.filter((w) => w.cls === 'ItemGroupTab' && w.clip) ?? [];
      if (tabs[tab]) { await h.click(centre(tabs[tab].rect)); await wait(200); }
    }
    p = await tree();
    const cell = p && find(p)?.cells[index];
    if (!cell) return false;
    await h.click(centre(cell));
    await wait(250);
    const after = await tree(), confirm = after && find(after)?.confirm;
    if (confirm) await h.click(centre(confirm));
    return true;
  };
  /** The ghost picker (E in remote view), laid out as the recipe picker is. */
  const ghostPicker = (t: Tree) => {
    const g = t.widgets.find((w) => w.cls === 'GhostPickerGui');
    return g ? picker({ widgets: t.widgets.map((w) => (w === g ? { ...w, cls: 'IDSelectListGui' } : w)), children: t.children }) : null;
  };

  /** The ghost of an item in the hand. */
  const holdGhost = async (item: string): Promise<void> => {
    // A picker that was not ready or a click that did not take: up to three tries, each with a fresh look.
    for (let attempt = 0; attempt < 3; attempt++) {
      if ((await screen()).ghost === item) return;
      await emptyHand();
      await closeWindows();
      const c = await look.readCells(h, item, 'item');
      const guess = c.names.indexOf(item);
      if (guess < 0) refuse(`the ghost picker does not list ${item}. Next: tell a person`);
      const order = [guess, ...c.names.map((_, i) => i).filter((i) => i !== guess)].slice(0, 6);
      for (const i of order) {
        await guard();
        await closeWindows();
        await h.tap('open-character-gui');
        if (!await choose(shownName(item), i, c.tab, c.first, ghostPicker)) break;
        const got = await until(screen, (s) => !!s.ghost, 800);
        await closeWindows();
        if (got.value.ghost === item) return;
        await emptyHand();
      }
    }
    await closeWindows();
    refuse(`could not take a ${item} ghost into the hand. Next: call again; when it stays so, tell a person`);
  };

  /** Which way the ghost in the hand of each item faces, as far as this call has seen. */
  const facing = new Map<string, number>();
  const turn = async (times: number) => { for (let i = 0; i < times; i++) { await h.tap('rotate'); await wait(80); } };
  const put = async (p: P, item: string): Promise<string | null> => {
    await holdGhost(item);
    const at = await pointOf(p);
    if (p.rotates && facing.has(item)) { await turn((p.dir - facing.get(item)! + 16) % 16 / 4); facing.set(item, p.dir); }
    await h.moveMouse(at);
    await wait(120);
    for (let attempt = 0; attempt < (p.rotates ? 4 : 1); attempt++) {
      await guard();
      await press(at, p);
      const got = await until(() => thingAt(p), (t) => !!t, 500);
      if (got.value) { facing.set(item, got.value.dir); return null; }
      if (p.rotates) await turn(1);
    }
    return `${p.name} at ${p.x}, ${p.y}: the game did not take the ghost there`;
  };
  /** A thing that faces another way than asked is turned with R under an empty hand. */
  const setFacing = async (p: P): Promise<string | null> => {
    const t = await thingAt(p);
    if (!t || !p.rotates || t.dir === p.dir) return null;
    await emptyHand();
    await h.moveMouse(await pointOf(p));
    await wait(150);
    // One press at a time: a thing that is not square may turn by half a circle at once.
    let dir = t.dir;
    for (let i = 0; i < 4 && dir !== p.dir; i++) {
      await turn(1);
      dir = (await until(() => thingAt(p), (x) => x?.dir !== dir, 500)).value?.dir ?? dir;
    }
    return dir === p.dir ? null : `${p.name} at ${p.x}, ${p.y}: faces ${face(dir)}, not ${face(p.dir)}`;
  };
  const setRecipe = async (p: P): Promise<string | null> => {
    const fail = (why: string) => `${p.name} at ${p.x}, ${p.y}: ${why}`;
    const stands = await thingAt(p);
    if (stands?.recipe === p.recipe) return null;
    const c = await look.readCells(h, p.recipe!, 'recipe', stands?.name ?? p.name);
    const index = c.names.indexOf(p.recipe!);
    if (index < 0) return fail(`it cannot make ${p.recipe}, or the recipe is not researched`);
    await emptyHand();
    await closeWindows();
    await guard();
    await h.click(await pointOf(p));
    if (!(await until(screen, (s) => s.opened !== 0, 1500)).held) return fail('its window did not open for the recipe');
    const t = await tree();
    if (t && !picker(t)) { const b = recipeButton(t); if (b) await h.click(centre(b)); }
    const chosen = await choose(shownName(p.recipe!), index, c.tab, c.first, picker);
    const got = chosen ? await until(() => thingAt(p), (x) => x?.recipe === p.recipe, 1500) : null;
    await closeWindows();
    return got?.held ? null : fail(`the recipe could not be set to ${p.recipe}`);
  };

  return { choose, holdGhost, facing, turn, put, setFacing, setRecipe };
}
