// What an owner says in chat to nobody by name, one record per line for the whole team, kept on the board (so over a restart too).
// Every agent hears the same line; the first one asks the model what it is, the others read the answer here. The record says who does it
// (one agent, posted as an ordinary NOW order), what is a rule for all, who answered in chat, and that a repeated line is the same one.
import { withoutTags } from '../../rig/src/chat-text.ts';
import { HOME } from '../../rig/src/place.ts';
import { ABSENT_MS, HUMAN_PREFIX, type Board, type Plan } from './board.ts';

export type WordPlace = { x: number; y: number; surface?: string };
export type WordKind = 'question' | 'instruction' | 'design' | 'pattern' | 'chatter' | 'ping' | 'unknown';
/** What the line was taken for. to: an agent's name, 'everyone' or 'nobody'. rule: it holds from now on for all. task: one agent does it; each: every agent does it, so it is no order for one. short: a few words for the chat answer. */
export type Sorted = { kind: WordKind; to: string; rule: boolean; task: boolean; each?: boolean; /** Ends the owner's stops of all work, for every agent. */ release?: boolean; /** It releases and asks for something more: that is sorted as in any line. */ wish?: boolean; short?: string };
export type OwnerWord = {
  id: string; tick: number; from: string; text: string; places?: WordPlace[];
  /** Board clock (ms): first heard; when the agent `by` began to ask the model. */ at: number; by: string; askedAt: number;
  sorted?: Sorted; taker?: string; /** The order on the board. */ plan?: string;
  answered?: { by: string; at: number }; /** The end of the order was said in chat, or needs no word. */ over?: boolean;
  /** Ticks of later lines that only said this again. */ repeats?: number[];
  /** The order went to another agent because its taker was gone: that happens once. */ moved?: boolean;
  /** Was a rule for all until newer ones took its place. told: said in chat. */ gone?: { told?: boolean };
  /** This stop has stood for STOP_REMIND_MS and the owner was reminded of it. */ reminded?: boolean;
};
type Where = Record<string, { x: number; y: number; at?: number; fightingAt?: number }>;
/** The part of the board's state this needs (the page of Nauvis open). */
export type WordState = { seq: number; words?: OwnerWord[]; agents: string[]; seen?: Record<string, number>; away?: Record<string, string>; where?: Where; surfaces?: Record<string, Record<string, unknown>>; plans?: Plan[]; combat?: { by: string } };
/** Posts a NOW order of this owner for an agent; the plan id. */
export type PostOrder = (from: string, agent: string, text: string) => string;

/** The same words again within this time are the same wish (game ticks): 10 minutes. */
export const REPEAT_TICKS = 10 * 3600;
/** One line reaches the consoles of all clients at one tick; so much apart is still the same line. */
const SAME_TICKS = 60;
/** An agent that began to ask the model and has said nothing for this long is taken as gone: longer than two asks of 20 s. */
export const ASK_MS = 45_000;
/** The taker has this long to answer in chat; then another agent does. */
export const ANSWER_DUE_MS = 40_000;
/** An unanswered line older than this is let go. */
export const ANSWER_OVER_MS = 10 * 60_000;
/** Rules for all on the board, and in every agent's rulebook: at most so many, and so many characters in all. Past either the oldest goes. */
export const MAX_RULES = 30;
export const MAX_RULE_CHARS = 12_000;
/** A stop of all work that stands this long is brought to the owner's mind once, by one agent. */
export const STOP_REMIND_MS = 10 * 60_000;
const FIGHT_MS = 30_000;
const KEEP = 60;

const flat = (t: string): string => t.toLowerCase().replace(/["“”«»]/g, '').replace(/\s+/g, ' ').trim().replace(/[\s.!]+$/, '');
/** The words in quotes when only a few stand round them ('I said "stop"'). */
const quoted = (text: string): string | undefined => {
  const q = /["“«](.+)["”»]/.exec(text);
  return q && text.replace(q[0], ' ').split(/\s+/).filter((w) => /\w/.test(w)).length <= 6 ? q[1]! : undefined;
};
/** Whether this line only says the earlier one again: the same words, or the earlier ones in quotes with a few words round them. */
export const saysAgain = (text: string, earlier: string): boolean => [text, quoted(text)].some((t) => t !== undefined && flat(t) === flat(earlier));
const HALT = '(?:stop|wait|halt|freeze|pause|hold on)', CALL = '(?:everyone|everybody|all of you|all|both of you|both|you two|you all|team|guys)';
const LEAD = `^\\W*(?:(?:hey|ok|okay)\\W+)*(?:please\\W+)?(?:${CALL}\\W+(?:please\\W+)?)?`;
const HALTS = new RegExp(`${LEAD}${HALT}\\b`, 'i');
const ONLY_HALT = new RegExp(`${LEAD}${HALT}(?:\\W+(?:${HALT}|${CALL}|now|please|it|everything))*\\W*$`, 'i');
/** "Wait, the pump is broken, fix it": the wait only calls for attention, the work is one agent's, unless a word says that something is to stop or that all are meant. */
const WAIT_WORK = /^\W*(?:please\W+)?(?:wait|hold on)\s*(?=[,.;:!-]).*(?:[,.;:!-]\s*|\band\s+)(?:please\s+|can you\s+|could you\s+)?(?:fix|repair|bring|build|clean|make|put|get|take|move|remove|give|craft|check|help)\b/i;
/** Away from a place: that is for everyone who stands there. */
const AWAY = /\b(?:get|move|come|stay|keep|step|run|back)\s+(?:the hell\s+)?(?:out(?=\s+of\b|\W*$)|away|off|clear|back(?!\s+(?:the|my|our|your|\d)))\b/i;
const STILL_STOP = /\b(?:stop|don'?t|do not|not|no|until|let me|i'?ll|i will|everyone|everybody|all|both|team|guys)\b/i;
const bare = (text: string): string => withoutTags(quoted(text) ?? text);
/** Nothing but a stop: "stop", "everyone, stop now". */
export const fullStop = (text: string): boolean => ONLY_HALT.test(bare(text));
/** An instruction that starts so is for each agent, however often it is said: "stop", "everyone, please stop building at the lake", "hold on, not there". */
export const isStop = (text: string): boolean => { const t = bare(text); return (HALTS.test(t) || fullStop(text)) && !(WAIT_WORK.test(t) && !STILL_STOP.test(t) && !AWAY.test(t)); };
/** The words round a release that change nothing in it. */
const ROUND = new Set(("ok okay alright right fine good great thanks thank hey now please so and well yes yep i we you can could would will may should let's lets again all both of two everyone everybody team guys agents bots folks work working with the your everything "
  + "just then but it it's its is are that that's this back to on as before up what where were was did you've had been doing left off do building build playing play moving jobs job tasks task goals goal game factory things stuff normal usual").split(' '));
/** What may stand before a release in its part of the line; after anything else it is a doubtful one. */
const LEAD_IN = new Set("ok okay alright right fine good great perfect thanks thank hey now please just yes yep well so and then you you're can could would will may should all all's both of two everyone everybody team guys agents bots folks the again everything everything's is are it it's that that's there done fixed ready clear let's lets".split(' '));
const DOING = '(?:work|build|play|mov|runn?|min|craft)(?:e|ing)?';
/** Words that end a stop. They count only while one holds. */
const GO_ON = "go on|move on|go ahead|carry on|keep (?:on|going|it up|working|building|playing|moving)|continue|resume|proceed|unpause|unstop|unfreeze|as you were|(?:(?:get|go|be) )?back (?:to|at) (?:work|it|business|your (?:work|jobs?|tasks?|goals?|stuff|things?))"
  + "|(?:re)?start(?:ing)? (?:(?:to )?" + DOING + " )?(?:again|over)|start (?:working|building|playing|moving)|(?:" + DOING + "|begin|go) again|stop (?:waiting|idling|standing (?:around|still|there))|(?:don'?t|do not) wait(?! for)|no (?:need|reason) to wait|(?:don'?t|do not) (?:have|need) to wait"
  + "|(?:stop|pause|break|wait) is over|you(?:'re| are) (?:free|released)(?: to (?:go|" + DOING + "))?";
const GOING = new RegExp("\\b(?:" + GO_ON + ")\\b", 'g');
const NO_GO = /\b(?:don'?t|do not|not|never|no|can'?t|cannot|won'?t|nobody|until|before|wait|if|when|once|after|unless)\b/;
const LATER = /(?<!\bas )\b(?:when|once|if|after|unless|later|soon|tomorrow|before|not yet)\b|\bin (?:a|an|one|two|five|ten|\d+) ?(?:s|m|h|sec|min|hour|moment|bit|while)/;
const CONDITION = /^\W*(?:only|not yet|unless|as soon as|(?:when|once|if|after) (?:i|the|it|that|this|we)\b)/;
const wordsOf = (t: string): string[] => t.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
/**
 * What a line says about a stop that holds. only: nothing but its end ("go on building", "ok go"); wish: its end and something more ("go on
 * building the wall"); maybe: it could be meant so, the model's answer decides ("I think you can all go on"). Undefined: it does not end it.
 */
export function goesOn(text: string): 'only' | 'wish' | 'maybe' | undefined {
  if (fullStop(text)) return undefined;
  const t = bare(text).toLowerCase().replace(/[’`]/g, "'").replace(/\bwhy don't you\b/g, 'please').replace(/\bi (?:think|guess|said|say|mean)\b/g, ' ');
  const parts = t.split(/([,.;:!?\n]+|\s-+\s|\b(?:and|then|so|but|because)\b)/);
  let sure = false, maybe = false, more = false, held = false;
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i]!, asks = parts[i + 1]?.includes('?'), at = part.search(GOING);
    if (at < 0) {
      const own = wordsOf(part), go = own.findIndex((w) => /^(?:go|start|begin)$/.test(w)), may = own.findIndex((w, k) => k > 0 && /^(?:can|may)$/.test(own[k - 1]!) && new RegExp("^" + DOING + "$").test(w)), k = go >= 0 ? go : may;
      if (k >= 0 && !asks && own.every((w, n) => n === k || w === own[k] || LEAD_IN.has(w))) { sure = true; continue; }
      if (CONDITION.test(part)) held = true;
      if (own.some((w) => !ROUND.has(w) && !LEAD_IN.has(w))) more = true;
      if (/\bagain\b/.test(part) && /\b(?:start|begin)\b/.test(part) && !asks && !NO_GO.test(part)) maybe = true;
      continue;
    }
    const lead = part.slice(0, at), rest = part.slice(at).replace(GOING, ' ');
    if (asks && !/^\W*(?:(?:ok|okay|so|now|please|hey) )*(?:can|could|would|will) (?:you|everyone|everybody|all)\b/.test(part)) { more = true; continue; }
    if (NO_GO.test(lead) || LATER.test(rest)) { held = true; continue; }
    if (/\b(?:i|he|she|it|they)(?:'ll| will| can| must| should)?\s*$/.test(lead)) { more = true; continue; }
    if (wordsOf(lead).every((w) => LEAD_IN.has(w))) sure = true; else maybe = true;
    if (wordsOf(lead + ' ' + rest).some((w) => !ROUND.has(w) && !LEAD_IN.has(w))) more = true;
  }
  return held || !(sure || maybe) ? undefined : !more ? 'only' : sure ? 'wish' : 'maybe';
}
/** Nothing but the end of a stop: "go on", "ok, you can go on now", "everyone, continue". */
export const releases = (text: string): boolean => goesOn(text) === 'only';

const num = (w: { id: string }): number => Number(w.id.slice(1));
/** Whether the first record is older than the second: the order on the board, not the game tick, which goes back with an older save. */
export const isBefore = (a: string, b: string): boolean => num({ id: a }) < num({ id: b });
const isHalt = (w: OwnerWord): boolean => fullStop(w.text) && (!w.sorted || !!w.sorted.each);
/** Each owner's newest stop of all work or release: how it stands now. */
const lastHalts = (list: OwnerWord[]): OwnerWord[] => [...new Map(list.filter((w) => w.sorted?.release || isHalt(w)).map((w) => [w.from, w])).values()];
/** The newest rule that went, by the number in its id: rules go oldest first, so every one up to it is gone. */
export const goneUpTo = (list: OwnerWord[]): number => Math.max(-1, ...list.filter((w) => w.gone).map(num));
/** Whether a rulebook's rule from this record has left the board. */
export const isGone = (id: string, upTo: number): boolean => num({ id }) <= upTo;
/** Keeps the rules within MAX_RULES and MAX_RULE_CHARS: the oldest are no rules any more. */
function boundRules(list: OwnerWord[]): void {
  const rules = list.filter((w) => w.sorted?.rule).sort((a, b) => num(a) - num(b)), upTo = goneUpTo(list);
  let chars = rules.reduce((n, w) => n + w.text.length, 0);
  while (rules.length && (rules.length > MAX_RULES || chars > MAX_RULE_CHARS || num(rules[0]!) <= upTo)) {
    const w = rules.shift()!;
    chars -= w.text.length;
    w.sorted!.rule = false;
    w.gone = {};
  }
}

const openOrder = (p: Plan, agent: string): boolean => p.closedAt === undefined && p.by.startsWith(HUMAN_PREFIX) && new RegExp(`^NOW(?: +${agent})? *:`).test(p.text) && !p.reports?.some((r) => r.by === agent);
const whereOf = (s: WordState, n: string) => { const on = s.away?.[n] ?? HOME; return (on === HOME ? s.where : s.surfaces?.[on]?.where as Where | undefined)?.[n]; };
/** When this agent was last seen on the board: by an act or by its position. */
const lastSeen = (s: WordState, n: string): number => Math.max(s.seen?.[n] ?? -Infinity, whereOf(s, n)?.at ?? -Infinity);
/** The agent for a line that names nobody: on the surface of the place, not in a fight, not the attacker, without an order of its own, the nearest. */
export function bestPlaced(s: WordState, names: string[], now: number, at?: WordPlace): string {
  const score = (n: string): number[] => {
    const on = s.away?.[n] ?? HOME, w = whereOf(s, n);
    return [on === (at?.surface ?? HOME) ? 0 : 1, w?.fightingAt !== undefined && now - w.fightingAt < FIGHT_MS ? 1 : 0, s.combat?.by === n ? 1 : 0,
      (s.plans ?? []).some((p) => openOrder(p, n)) ? 1 : 0, at ? (w ? Math.hypot(w.x - at.x, w.y - at.y) : 1e6) : 0];
  };
  return names.map((n) => ({ n, v: score(n) })).sort((a, b) => { const i = a.v.findIndex((x, k) => x !== b.v[k]); return i < 0 ? a.n.localeCompare(b.n) : a.v[i]! - b.v[i]!; })[0]!.n;
}

export class OwnerWords {
  private readonly board: Pick<Board, 'ownerWords' | 'wordsNow' | 'wordState' | 'read' | 'time'>;
  private readonly me: string;
  private readonly team: string[];
  /** team: the names of the other agents. */
  constructor(o: { board: Pick<Board, 'ownerWords' | 'wordsNow' | 'wordState' | 'read' | 'time'>; me: string; team: string[] }) { this.board = o.board; this.me = o.me; this.team = o.team; }

  now(): number { return this.board.time(); }
  /** All records as last written, without the lock. */
  all(): OwnerWord[] { return this.board.wordsNow(); }
  get(id: string): OwnerWord | undefined { return this.all().find((w) => w.id === id); }
  plan(id: string): Plan | undefined { return this.board.read().find((p) => p.id === id); }

  /** Whether a stop of all work of this owner held when the record came. */
  stopped(from: string, id: string): boolean { return lastHalts(this.all().filter((x) => x.from === from && isBefore(x.id, id))).some((w) => !w.sorted?.release); }
  /** Whether this owner has released the team after this record. */
  releasedSince(from: string, id: string): boolean { return this.all().some((w) => w.from === from && isBefore(id, w.id) && w.sorted?.release); }
  /** The stops of all work that have stood for STOP_REMIND_MS without a word about it. */
  longStops(): OwnerWord[] { return lastHalts(this.all()).filter((w) => w.sorted && !w.sorted.release && !w.reminded && this.now() - w.at >= STOP_REMIND_MS); }
  /** True for exactly one caller: that agent reminds the owner. */
  claimReminder(id: string): Promise<boolean> { return this.change(id, (w) => { if (w.reminded) return false; w.reminded = true; return true; }); }
  /** It could not be typed: it is due again. */
  unreminded(id: string): Promise<boolean> { return this.change(id, (w) => { delete w.reminded; return true; }); }

  /** A heard line. mine: this agent asks the model; wait: another is asking; known: sorted already. again: the first agent to hear a line that only repeats another. */
  hear(l: { tick: number; from: string; text: string; places?: WordPlace[] }): Promise<{ word: OwnerWord; state: 'mine' | 'wait' | 'known' | 'repeat'; again?: boolean }> {
    return this.board.ownerWords((s, _order, now) => {
      const list = (s.words ??= []);
      const same = list.find((w) => w.from === l.from && Math.abs(w.tick - l.tick) <= SAME_TICKS && w.text === l.text);
      if (same) {
        if (same.sorted) return { word: same, state: 'known' as const };
        if (same.by !== this.me && now - same.askedAt < ASK_MS) return { word: same, state: 'wait' as const };
        same.by = this.me; same.askedAt = now;
        return { word: same, state: 'mine' as const };
      }
      const held = lastHalts(list.filter((w) => w.from === l.from)).some((w) => !w.sorted?.release);
      const old = isStop(l.text) || releases(l.text) || (held && goesOn(l.text)) ? undefined : list.findLast((w) => (w.sorted?.task || w.sorted?.rule) && l.tick >= w.tick && l.tick - w.tick <= REPEAT_TICKS && saysAgain(l.text, w.text));
      if (old) {
        const again = !old.repeats?.some((t) => Math.abs(t - l.tick) <= SAME_TICKS);
        if (again) (old.repeats ??= []).push(l.tick);
        return { word: old, state: 'repeat' as const, again };
      }
      const word: OwnerWord = { id: 'w' + ++s.seq, tick: l.tick, from: l.from, text: l.text, ...(l.places?.length ? { places: l.places } : {}), at: now, by: this.me, askedAt: now };
      list.push(word);
      boundRules(list);
      const upTo = goneUpTo(list), halts = lastHalts(list); // how a stop stands is kept, however old
      const spare = list.filter((w) => !w.sorted?.rule && !halts.includes(w) && !(w.gone && (!w.gone.told || num(w) === upTo))).slice(0, -KEEP); // a rule stays; so does the newest that went, which says what is gone
      s.words = list.filter((w) => !spare.includes(w));
      return { word, state: 'mine' as const };
    });
  }

  /** What the line is, said once: the first word counts. Picks the one agent for it and posts its order, all in one locked write. */
  decide(id: string, sorted: Sorted): Promise<OwnerWord | undefined> {
    return this.board.ownerWords((s, order, now) => {
      const w = s.words?.find((x) => x.id === id);
      if (!w || w.sorted) return w;
      w.sorted = sorted;
      boundRules(s.words!);
      const here = this.present(s, now);
      w.taker = here.includes(sorted.to) ? sorted.to : bestPlaced(s, here, now, w.places?.[0]);
      if (sorted.task && !sorted.each) {
        const places = (w.places ?? []).map((p) => `[gps=${p.x},${p.y}${p.surface ? ',' + p.surface : ''}]`).filter((t) => !w.text.includes('[gps='));
        this.post(s, order, w, `${w.text}${places.length ? ` (the place: ${places.join(' ')})` : ''}`);
      }
      return w;
    });
  }

  /** The agents there now: this one, and each teammate seen on the board less than ABSENT_MS ago. */
  private present(s: WordState, now: number): string[] { return [this.me, ...this.team.filter((n) => n !== this.me && now - lastSeen(s, n) < ABSENT_MS)]; }
  private post(s: WordState, order: PostOrder, w: OwnerWord, text: string): void {
    const busy = (s.plans ?? []).some((p) => openOrder(p, w.taker!)); // only an urgent order goes before one that is being done
    w.plan = order(w.from, w.taker!, `${busy ? 'URGENT ' : ''}${text}`);
  }
  /** The open order of this record when its taker has given no sign of life (an act on the board, or its position, noted every few seconds) for ABSENT_MS. */
  private left(s: WordState, w: OwnerWord, now: number): Plan | undefined {
    if (!w.plan || !w.taker || w.taker === this.me || w.moved) return undefined;
    const p = s.plans?.find((x) => x.id === w.plan);
    return p && openOrder(p, w.taker) && now - Math.max(lastSeen(s, w.taker), p.at) >= ABSENT_MS ? p : undefined;
  }
  /** Gives the order of an agent that is gone to the best placed one present, once; the old order is closed. False: nothing to do. */
  async handOver(id: string): Promise<boolean> {
    const seen = this.board.wordState(), known = seen.words?.find((x) => x.id === id);
    if (!known || !this.left(seen, known, this.now())) return false;
    return this.board.ownerWords((s, order, now) => {
      const w = s.words?.find((x) => x.id === id), old = w && this.left(s, w, now);
      if (!w || !old) return false;
      const gone = w.taker!, text = old.text.replace(/^NOW[^:]*: */, '');
      w.taker = bestPlaced(s, this.present(s, now), now, w.places?.[0]);
      w.moved = true;
      old.closedAt = now;
      (old.notes ??= []).push({ by: this.me, at: now, line: `${gone} is away: ${w.taker} has it now` });
      this.post(s, order, w, /^URGENT /.test(w.text) ? text : text.replace(/^URGENT /, ''));
      return true;
    });
  }

  private change(id: string, f: (w: OwnerWord, now: number) => boolean): Promise<boolean> {
    return this.board.ownerWords((s, _order, now) => { const w = s.words?.find((x) => x.id === id); return !!w && f(w, now); });
  }
  /** True for exactly one caller: that agent says the answer. */
  claimAnswer(id: string): Promise<boolean> { return this.change(id, (w, now) => { if (w.answered) return false; w.answered = { by: this.me, at: now }; return true; }); }
  /** The answer could not be typed: it is due again. */
  unanswered(id: string): Promise<boolean> { return this.change(id, (w) => { if (w.answered?.by !== this.me) return false; delete w.answered; return true; }); }
  /** A question whose taker is silent goes to this agent, once per time due. */
  takeOver(id: string, from: string | undefined): Promise<boolean> { return this.change(id, (w, now) => { if (w.answered || w.taker !== from) return false; w.taker = this.me; w.askedAt = now; return true; }); }
  /** The rules that went and that nobody has said yet: for exactly one caller, which says it. */
  async claimGone(): Promise<OwnerWord[]> {
    const news = (w: OwnerWord) => !!w.gone && !w.gone.told;
    if (!this.all().some(news)) return [];
    return this.board.ownerWords((s) => { const out = (s.words ?? []).filter(news); for (const w of out) w.gone!.told = true; return out; });
  }
  /** It could not be typed: the next agent says it. */
  untoldGone(ids: string[]): Promise<void> { return this.board.ownerWords((s) => { for (const w of s.words ?? []) if (w.gone && ids.includes(w.id)) delete w.gone.told; }); }
  /** True once: this agent says how the order ended. */
  claimEnd(id: string): Promise<boolean> { return this.change(id, (w) => { if (w.over) return false; w.over = true; return true; }); }
}
