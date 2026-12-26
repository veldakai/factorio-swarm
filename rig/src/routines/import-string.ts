// Brings a blueprint string into the hand as a person does: the 'Import string' button, first on the shortcut bar or else in the
// bar's list, the string typed into the dialog, Import. The text goes through the bridge's own text op; the dialog's Paste button reads the Mac's clipboard and is
// never clicked. There is no hotkey for the dialog (docs/environment.md, Blueprint tools). The steps up to the blueprint in the hand
// were done by fixed points on 2.1.25; finding them in the window tree is proven against a fake only.
import { query, type Pos } from '../senses.ts';
import { centre, importDialog, lastTreeError, readTree, shortcutBar, shortcutList, shortcutListButton, type ShortcutList, type Tree } from '../layout.ts';
import { cleanup, runningSignal, SETTLE_MS } from '../cancel.ts';
import { pause, refuse } from './request-window.ts';
import type { BlueprintEntity, Wire } from '../blueprint.ts';
import type { Player } from '../player.ts';

export type ImportHands = Pick<Player, 'bridge' | 'name' | 'window' | 'click' | 'tap' | 'type' | 'until' | 'closeGui' | 'clearCursor' | 'freeSlots' | 'ensureAltMode'>;
/** The blueprint lies in the bag when the hand is emptied: without a free slot it would stay in the hand and come down at every click. */
export const NO_ROOM = 'your bag is full: put something into a chest first';
const SEARCH = 'import string';
/** One text op carries this much: 236 characters in one went through on 2.1.25. */
const PIECE = 200;
const CLOSE_MS = 4000;
/** The same for a stopped call: the rest of SETTLE_MS (cancel.ts) is the caller's, so that no click comes after the driver's own cleanup. */
const STOPPED_MS = SETTLE_MS - 800;

/** The blueprint in the hand: its parts as the game understood the string. temporary: gone when the hand is emptied. */
export type Held = { name: string | null; temporary?: boolean; entities: (BlueprintEntity & { wires?: Wire[] })[] };
export const HAND = `local P = game.get_player(A.player)
local s = P.cursor_stack
if not s or not s.valid_for_read then return '{}' end
local o = {name = s.name}
if s.is_blueprint then o.temporary = P.cursor_stack_temporary o.entities = s.is_blueprint_setup() and s.get_blueprint_entities() or {} end
return helpers.table_to_json(o)`;
export async function readHand(h: Pick<Player, 'bridge' | 'name'>): Promise<Held> {
  const r = await query(h.bridge, HAND, { player: h.name });
  return { name: r.name ?? null, temporary: r.temporary, entities: Array.isArray(r.entities) ? r.entities : [] };
}

/** Closes the dialog and the list by their crosses, never by a blind Escape (it would open the game menu). Whether both are gone. */
async function closeBoth(h: ImportHands): Promise<boolean> {
  for (let k = 0; ; k++) {
    const t = await readTree(h.bridge, h.window.pxPerPt);
    const d = t && importDialog(t), l = t && shortcutList(t), cross = d ? d.close : l?.close;
    if (!d && !l) return !!t;
    if (k >= 5) return false;
    if (cross) await h.click(centre(cross));
    else if (d) await h.tap('toggle-menu'); // the dialog is open, so Escape goes to it
    else { const b = shortcutListButton(t!); if (b) await h.click(centre(b)); }
    await pause(250);
  }
}

/** The string as a blueprint in the hand. Refuses (request-window.ts Refused) when a step does not show; no window stays open then. */
export async function importString(h: ImportHands, text: string): Promise<Held> {
  const tree = () => readTree(h.bridge, h.window.pxPerPt);
  const until = async <T>(find: (t: Tree) => T | null, ms: number, ok: (v: T) => boolean = () => true): Promise<T | null> => {
    const r = await h.until(async () => { const t = await tree(); return t && find(t); }, (v) => !!v && ok(v as T), ms, 80);
    return r.held ? (r.value as T) : null;
  };
  const dialogOpen = (ms: number) => until(importDialog, ms);
  const openList = async (): Promise<ShortcutList> => {
    const t = (await tree()) ?? refuse(`the window could not be read (${lastTreeError()}): clicked nothing. Next: tell a person`);
    const open = shortcutList(t);
    if (open) return open;
    const b = shortcutListButton(t) ?? refuse('the shortcut bar is not on screen: clicked nothing. Next: close_gui and close_map, then call again');
    await h.click(centre(b));
    return (await until(shortcutList, 1500)) ?? refuse('the list of shortcuts did not open. Next: call again; the second time tell a person');
  };
  /** The one row left when the list is searched for the shortcut's name. */
  const row = async () => {
    let l = await openList();
    if (l.rows.length > 1) {
      await h.click(centre(l.search ?? refuse('the list of shortcuts has no search button where it was expected. Next: tell a person')));
      if (!await until(shortcutList, 1000, (x) => !!x.field)) refuse('the search box of the shortcut list did not open. Next: call again; the second time tell a person');
      await pause(250); // the box takes the keyboard a frame after it shows
      await h.type(SEARCH);
      l = (await until(shortcutList, 1500, (x) => x.rows.length === 1)) ?? refuse('the search of the shortcut list did not leave just "Import string": nothing in it was clicked. Next: tell a person');
    }
    return l.rows[0];
  };

  /** Clicks place k of the bar. Another shortcut there: what it did is taken back, a tool in the hand by emptying it, a switch by a
   *  second click. Whether the dialog is open. */
  const fromBar = async (k: number): Promise<boolean> => {
    const b: Pos | undefined = shortcutBar((await tree()) ?? refuse(`the window could not be read (${lastTreeError()}): clicked nothing. Next: tell a person`)).map(centre)[k];
    if (!b) return false;
    await h.click(b);
    if (await dialogOpen(1000)) return true;
    if ((await readHand(h)).name) await h.clearCursor(); else await h.click(b);
    return false;
  };

  const open = async (): Promise<void> => {
    if (await dialogOpen(0)) return;
    // A client start puts the shortcut first on the bar (client.ts, unlockShortcuts); one not restarted since takes the list.
    if (await fromBar(0)) return;
    // The small icon of a row is the shortcut itself while it is not on the bar.
    const r = await row();
    if (r.icon) {
      await h.click(centre(r.icon));
      if (await dialogOpen(1000)) return;
    }
    // Its box puts it on the bar (measured), where its button works. Where it lands there is not read: the window tree gives every
    // button of the bar, empty ones too, with the same class and size and no name (live clients have seven shortcuts docked). Only the
    // first two places are tried here; a button that landed farther down the bar is not found, and the call refuses.
    const again = shortcutList((await tree())!)?.rows, one = again?.length === 1 ? again[0] : await row();
    await h.click(centre(one.box ?? refuse('"Import string" did not open from the shortcut list and its box was not found. Next: tell a person')));
    await pause(300);
    // It was on the bar from an earlier call: that click took it off, and the icon works now.
    if (one.icon) {
      await h.click(centre(one.icon));
      if (await dialogOpen(600)) return;
    }
    if (!await closeBoth(h)) refuse('the list of shortcuts did not close. Next: close_gui, then tell a person');
    for (const k of [1, 0]) if (await fromBar(k)) return;
    refuse('"Import string" was put on the shortcut bar and is not where it was expected. Next: tell a person');
  };

  try {
    const none = await h.closeGui();
    if (!none.ok) refuse(none.reason);
    const empty = await h.clearCursor();
    if (!empty.ok) refuse(empty.reason);
    if (!await h.freeSlots()) refuse(NO_ROOM);
    await open();
    await pause(250); // the text box holds the keyboard when the dialog opens (measured), a frame after it shows
    for (let i = 0; i < text.length; i += PIECE) await h.type(text.slice(i, i + PIECE));
    await pause(200);
    const d = (await dialogOpen(500)) ?? refuse('the import dialog closed by itself. Next: call again');
    await h.click(centre(d.ok ?? refuse('the Import button was not found in the dialog: clicked nothing. Next: tell a person')));
    const got = await h.until(() => readHand(h), (x) => x.name === 'blueprint', 3000);
    if (!got.held) refuse('the game did not take the string: no blueprint came into the hand. Next: call again; the second time tell a person');
    if (!await closeBoth(h)) refuse('the list of shortcuts did not close. Next: close_gui, then call again');
    return await readHand(h);
  } catch (e) {
    await cleanup(async () => { await closeBoth(h); await h.clearCursor(); await h.ensureAltMode(); }, runningSignal()?.aborted ? STOPPED_MS : CLOSE_MS).catch(() => {});
    throw e;
  }
}
