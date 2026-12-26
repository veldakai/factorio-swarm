// The numbers an order names as its goal, "Goal: 20 production-science-pack a minute USED by the labs on Nauvis, held 10 minutes": the one parser
// for the look back (look-back.ts, reflect.ts) and for the check of an order that is reported done (goal-check.ts). Text in, no file and no look.

/** What people call an item, and its name in the production window. */
const CALLED: [RegExp, string][] = ([
  ['(automation|logistic|military|chemical|production|utility|space|metallurgic)[ -](?:science[ -]packs?|science|packs?)', '$1-science-pack'],
  ...Object.entries({ red: 'automation', green: 'logistic', blue: 'chemical', purple: 'production', yellow: 'utility' }).map(([c, n]) => [`${c} (?:science packs?|science|packs?)`, `${n}-science-pack`]),
  ['green circuits?', 'electronic-circuit'], ['red circuits?', 'advanced-circuit'], ['blue circuits?|processors?|processing units?', 'processing-unit'],
  ['plastic(?: bars?)?', 'plastic-bar'], ['steel(?: plates?)?', 'steel-plate'], ['batteries', 'battery'], ['(iron|copper) (ore|plate)s?', '$1-$2'], ['(rocket|solid) fuel', '$1-fuel'], ['rails', 'rail'],
] as [string, string][]).map(([a, b]) => [new RegExp(`(?<![\\w-])(?:${a})(?![\\w-])`, 'g'), b]);

/** An order in small letters, its items by their names in the production window. */
export const plainGoal = (text: string): string => CALLED.reduce((s, [a, b]) => s.replace(a, b), text.toLowerCase().replace(/\s+/g, ' '));

export const PLANET = '(?:nauvis|vulcanus|gleba|fulgora|aquilo)';
const NUM = '\\d+(?:,\\d{3})*(?:\\.\\d+)?', ITEM = '(?:[a-z]+(?:-[a-z0-9]+)+|coal|stone|sulfur|battery|pipe|rail|calcite|concrete|carbon)', PER = '(?:a|per) minute';
const HOW = '(?: are| is)? (?:made|used|consumed|arriv(?:e|es|ing))(?: by (?:the |all )?(?:labs|machines?))?';
const WHERE = `(?: (?:on|for|in|from) ${PLANET}| in the (?:main )?base|${HOW})*`, OVER = '(?: ?(?:over|above|at|to|at least|more than))?';
/** "60 ITEM a minute", "20 ITEM and 5 ITEM a minute", or "ITEM from 15 to 60 a minute", with nothing after it that makes it a part of what is made ("from the field at", "reach the labs", "more"). */
const RATE = new RegExp(`(?:(?:look_production shows|${PLANET} makes) )?(?:${OVER} ?(?<list>(?:${NUM} ${ITEM}(?:,| and) )*)(?<n>${NUM}) (?:or more )?(?<item>${ITEM})${WHERE} ${PER}|(?<item2>${ITEM})(?: packs)?${WHERE}(?: (?:is|are|runs?|makes?|made))?${WHERE}[,:]?(?: from ${NUM})?${OVER} (?<n2>${NUM})(?: packs)? ${PER})${WHERE}` +
  '(?=$|[,:)]| \\(| (?:and|without|with nobody|with no hand|by itself|by robots|in look_production|(?:for|over) \\d+ min))', 'g');
/** Between "goal" and its rate stand only such words, or a label ("goal, the only one now:"); else the rate may belong to something else. */
const FILLER = new RegExp(`^(?:, [^:\\d]{1,50}:)?(?:[ ,:=]|for the next hour|until it is reached|you decide the steps|stays|alone|unchanged|goal|is|now|at home|on ${PLANET})*$`);
const HELD = /\b(?:held|holds?)(?: for)?(?: at least)? (\d+|one|an) (min|h)/;

/** flow: what the production window shows as made or as used; arriving goods it does not show. minutes: how long it is to hold, 10 when the text does not say. planet: only when the goal names it. */
export type GoalRate = { item: string; perMinute: number; flow: 'made' | 'used' | 'arriving'; planet?: string; minutes: number };
const HELD_MINUTES = 10;

/** The rates an order has as its goal. Empty: it names none; undefined: there is a rate that cannot be read for certain. */
export function goalRates(order: string): GoalRate[] | undefined {
  const text = plainGoal(order), marked = /\b(?:goals?|aim|target)\b|(?<!well )\bdone(?= ?[=:]| when)/g;
  const read = (rest: string, list: boolean, before: string): { found: GoalRate[]; sure: boolean } => {
    const found: GoalRate[] = [], held = HELD.exec(rest), n = held && (Number(held[1]) || 1), minutes = held ? n! * (held[2] === 'h' ? 60 : 1) : HELD_MINUTES;
    const left = rest.replace(RATE, (all: string, ...more: unknown[]) => {
      const g = more.at(-1) as Record<string, string | undefined>, lead = rest.slice(0, more.at(-3) as number);
      if (!(FILLER.test(lead) || (list && /(?:^|[,:=)]|\band|\bwhen|\bis) ?$/.test(lead)))) return all;
      const planet = new RegExp(`(?<!from )${PLANET}`).exec(all)?.[0] ?? before, flow = /\b(?:used|consumed)\b/.test(all) ? 'used' as const : /\barriv|\bfrom [nvgfa][a-z]+\b/.test(all) ? 'arriving' as const : 'made' as const;
      const pairs = [...(g.list ?? '').matchAll(new RegExp(`(${NUM}) (${ITEM})`, 'g'))].map((m) => [m[1]!, m[2]!]);
      for (const [n, item] of [...pairs, [g.n ?? g.n2!, g.item ?? g.item2!]]) found.push({ item: item!, perMinute: Number(n!.replaceAll(',', '')), flow, ...(planet ? { planet } : {}), minutes });
      return '';
    });
    return { found, sure: !/\d[^.;]*\b(?:a|per|each|every) minute\b|\/ ?min\b/.test(left) };
  };
  /** A goal word that is about another goal than this order's: the one after it, the one before it, or the whole team's after the list of jobs that the order's own goal opens ("your goal: 1) ... 2) ... Goal: ..."). */
  const other = (before: string, after: string): boolean => /\bback to (?:your|the) (?:own )?$/.test(before)
    || (/\byour next $/.test(before) && (/^ (?:is|will be)\b/.test(after) || new RegExp(marked.source).test(before)))
    || /\b(?:goals?|aim|target)\b[^.;!?]*: ?1\) [^]*\s2\) /.test(before);
  const sentences = text.split(/[.;!?](?=\s|$)/), goals = sentences.flatMap((s, i) => {
    const earlier = sentences.slice(0, i).map((x) => `${x}.`).join('');
    const m = [...s.matchAll(marked)].find((x) => !other(earlier + s.slice(0, x.index), s.slice(x.index + x[0].length)));
    return m ? [{ first: /^[^\d]{0,20}$/.test(s.slice(0, m.index)), ...read(s.slice(m.index + m[0].length), m[0] === 'done', new RegExp(`\\bon (${PLANET}),? (?:your|the) (?:next )?$`).exec(s.slice(0, m.index))?.[1] ?? '') }] : [];
  });
  /** A sentence that begins with the goal and is read whole says it; one that only talks about the goal ("closed too early: 14 a minute are used") then does not count. */
  const said = goals.filter((g) => g.first && g.sure && g.found.length), told = said.length ? said : goals;
  if (!goals.length) for (const s of sentences) { const m = /(?:^|[:,)]|\bthen) ?(?:make|raise|bring) /.exec(s); if (m) told.push(read(s.slice(m.index + m[0].length), false, '') as typeof goals[0]); }
  if (told.some((g) => !g.sure)) return undefined;
  const all = told.flatMap((g) => g.found), planets = new Set(all.map((f) => f.planet).filter(Boolean)), out = new Map<string, GoalRate>();
  if (planets.size > 1) return undefined;
  for (const f of all) {
    const had = out.get(f.item);
    if (had && had.perMinute !== f.perMinute) return undefined;
    out.set(f.item, { ...had, ...f, ...(planets.size ? { planet: [...planets][0]! } : {}) });
  }
  return [...out.values()];
}
