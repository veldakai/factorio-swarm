// What an agent of a play session is on, in words a viewer may see: the kind of a task from its first prompt, and a short plain
// phrase for an order. An order is free text of the lead. Only words of a fixed list reach the phrase, so a path, the name of a person or
// anything that is not about the game cannot; when no clause passes, a general phrase stands for the order. Pure functions, no network.

export type Job = 'order' | 'goal' | 'rebuild' | 'turrets' | 'help' | 'science' | 'gap' | 'jam' | 'research' | 'upkeep' | 'check' | 'away' | 'wait' | 'fight' | 'base';

/** Now and role of the jobs that have no text of their own. */
export const JOB_WORDS: Record<Exclude<Job, 'order' | 'goal'>, { now: string; role: string }> = {
  rebuild: { now: 'Rebuilding what the biters destroyed', role: 'repairs' },
  turrets: { now: 'Loading the turrets', role: 'defence' },
  help: { now: 'Helping a teammate', role: 'helper' },
  science: { now: 'Getting science going again', role: 'lab and research' },
  gap: { now: 'Closing gaps in the base', role: 'repairs' },
  jam: { now: 'Clearing a jammed belt', role: 'repairs' },
  research: { now: 'Choosing what to research next', role: 'lab and research' },
  upkeep: { now: 'Keeping the machines running', role: 'keeping machines running' },
  check: { now: 'Checking that everything still works', role: 'keeping machines running' },
  away: { now: 'Working on another planet', role: 'space travel' },
  wait: { now: 'Waiting for the next job', role: 'standing by' },
  fight: { now: 'Fighting off biters', role: 'defence' },
  base: { now: 'Working on the base', role: 'all-round builder' },
};
export const isJob = (s: string): s is Job => s === 'order' || s === 'goal' || s in JOB_WORDS;

/** How each kind of task begins in the prompt, as the agent code writes it (agent/src/driver.ts, team.ts, losses.ts, science.ts and the duties). The first that matches wins. */
const HEADS: [RegExp, Job][] = [
  [/(?:^|\s)Your task now is this order, from the owner's side: "(p\d+):/, 'order'],
  [/(?:^|\s)Your goal (?:now|after that): (.+)/, 'goal'],
  [/(?:^|\s)Rebuild first, before your goal: /, 'rebuild'],
  [/(?:^|\s)Turrets come first: |You have the turret job\. /, 'turrets'],
  [/(?:^|\s)Close a gap before your goal\. /, 'gap'],
  [/(?:^|\s)Clear a belt jam before your goal\. /, 'jam'],
  [/(?:^|\s)JOB \(research\), when your hands are free: /, 'research'],
  [/(?:^|\s)Team job, yours alone: science: /, 'science'],
  [/The base at home is the others' work now\./, 'away'],
  [/You have no part of your own to take now: if nothing is asked, /, 'upkeep'],
  [/You have no part of your own to take now\. Re-check unit /, 'check'],
  [/You have no part of your own to take now\. |(?:^|\s)Your unit needs time, not work: |(?:^|\s)A teammate asks for something: /, 'help'],
];

/** What a task is, from its first prompt: the kind, where its own text begins, and the goal's title or the order's id. The line about the task before a restart is not looked at. */
export function jobOf(prompt: string): { job: Job; at: number; title?: string; order?: string } {
  const from = /^You resumed after a restart[^\n]*(?:\n|$)/.exec(prompt)?.[0].length ?? 0, text = prompt.slice(from);
  for (const [re, job] of HEADS) {
    const m = re.exec(text);
    if (m) return { job, at: from + m.index + (/^\s/.test(m[0]) ? 1 : 0), ...(job === 'order' ? { order: m[1] } : job === 'goal' ? { title: m[1].trim() } : {}) };
  }
  return { job: 'base', at: from };
}

/** The order quoted in a prompt (JSON, after its id), or undefined. */
export function orderIn(prompt: string): string | undefined {
  const m = /Your task now is this order, from the owner's side: ("p\d+:(?:[^"\\]|\\.)*")/.exec(prompt);
  try { return m ? (JSON.parse(m[1]) as string).replace(/^p\d+:\s*/, '') : undefined; } catch { return undefined; }
}

// ---- an order as a phrase --------------------------------------------------------------------------------------------

const words = (s: string) => new Set(s.trim().split(/\s+/));
/** What a phrase may begin with: work a viewer can see. Not here: go, stay, leave, look, wear, put on, call. */
const VERBS = words(`build rebuild repair keep make finish complete fuel refuel connect join load reload fill refill bring carry deliver supply mend fix rotate replace
  clear remove craft place set defend protect guard clean research extend launch smelt mine gather collect take fetch feed upgrade automate prepare produce expand light
  empty unload stock restore restart destroy kill pick lay double move arm drain pump load insert`);
/** A phrase needs one of these: what the work is about. */
const NOUNS = words(`turret turrets wall walls line lines belt belts machine machines furnace furnaces foundry foundries drill drills miner miners mine mines plate plates ore iron
  copper steel coal stone brick bricks concrete wood oil water steam acid sulfur lava calcite tungsten carbon plastic lubricant petroleum fuel gear gears circuit circuits cable
  pipe pipes pole poles power boiler boilers engine engines panel panels accumulator accumulators inserter inserters chest chests magazine magazines round rounds ammunition
  gun guns armour armor grenade grenades pack packs science lab labs research rocket rockets silo platform satellite asteroid asteroids refinery refineries plant plants
  pumpjack pumpjacks pump pumps outpost factory base block stage row rows rail rails train trains track tank tanks car cars robot robots roboport module modules radar radars
  assembler assemblers crusher crushers collector collectors thruster thrusters foundation foundations foundry smelter smelters storage barrel barrels battery batteries
  processor processors unit units structure structures explosives cannon laser flamethrower flamethrowers defence field fields nest nests biters demolisher parts supply
  splitter splitters underground undergrounds lamp lamps heat reactor beacon beacons cargo wreck wrecks gap gaps greenhouse tree trees cliff cliffs landfill`);
const SMALL = words(`a an the its their our your this that these those it them all every each both one two three four five six more most some any other another next last new old lost
  damaged broken hurt empty full loaded fallen missing big small large medium long short second third whole half and or of in on at to from for with without into onto by round around
  near along between behind beside inside outside over under again back up down out off together there here now first then so as is are was be stands stand stay after look before until
  north south east west northern southern eastern western middle centre left right inner outer upper lower main forward
  red green blue black yellow purple grey light heavy hot molten electric electronic advanced basic burner assembling chemical processing low density solid piercing firearm
  submachine combat stack bulk fast express transport storage passive active logistic construction military production utility space automation metallurgic electromagnetic
  agricultural cryogenic oxide metallic carbonic mining solar medium wooden personal flying vulcanus nauvis fulgora gleba aquilo running working coming going moving full further
  own ready well enough many same good better only still also not no they we you which where when while`);
/** Things an agent takes for itself on the way to its work: such a clause is not what the order is about. */
const GEAR = /\b(gun|armou?r|repair packs?|car|tank)\b/;
const PLANETS = /\b(vulcanus|nauvis|fulgora|gleba|aquilo)\b/g;
/** A verb with nothing a reader could know as its object. */
const NO_OBJECT = /^\w+ (?:up |down )?(?:it|them|this|that|these|those|both|now|here|there|and|all and|from|to|in|into|on|at|by|with|without|for|of|as|or|off|out|so|is|are|not|no)\b/;
/** Not the end of a phrase. */
const DANGLING = /\s+(?:a|an|the|its|their|our|your|this|that|these|those|all|every|each|both|any|more|other|and|or|of|in|on|at|to|from|for|with|without|into|onto|by|round|around|near|along|between|behind|beside|over|under|then|so|as|is|are|now|there|here|first|which|where|when|while|until|after|before|only|also|again and|from the|west|east|north|south)$/;
export const ORDER_PHRASE_MAX = 60;

const N = String.raw`-?\d+(?:\.\d+)?`;
const PLACE = new RegExp(String.raw`\b(?:x|y)\s*${N}(?:\s*(?:to|\.\.)\s*${N})?|${N}\s*(?:,|\.\.|/)\s*${N}(?:\s*,\s*${N})*`, 'g');

const MASS = /(?:ore|coal|wood|stone|water|oil|steam|acid|sulfur|steel|iron|copper|concrete|fuel|science|power|calcite|carbon|plastic|lava|cable|cargo|storage|supply|defence|research|ammunition|s)$/;
const plural = (item: string): string => (MASS.test(item) ? item : item.replace(/([^aeou])y$/, '$1ie') + 's');
/** A lone machine or item without an article gets one: "pick up pipe" is said "pick up the pipe". */
const withArticle = (s: string): string => {
  const m = /^(\w+(?: up| down| after)?) (.+?)( (?:and|to|into|from|for|with|of|on|in|by|at|round|beside|near|along|between|behind) .*)?$/.exec(s);
  return !m || MASS.test(m[2]) || /^(?:a|an|the|its|their|our|your|this|that|every|each|one|another|any|all|stage) /.test(m[2]) ? s : `${m[1]} the ${m[2]}${m[3] ?? ''}`;
};

/** One clause as a phrase, or undefined when it is not plain work on known things. */
function phraseOf(clause: string): string | undefined {
  let s = clause.toLowerCase().split('§')[0] // a place in numbers ends what can be said
    .replace(/\s(?:at|to|with|below|above|under|over|of|by|for|until)\s+(?:about\s+|at least\s+)?\d.*$/, '')
    .replace(/ 1 (?=[a-z])/g, ' a ').replace(/\bpiercing-rounds-magazine\b/g, 'piercing-rounds')
    .replace(/\b(\d[\d.,]*) ([a-z]+(?:-[a-z]+)*)(?= (?:and|or|from|to|into|in|on|at|for|with|of|by|here|there|now)\b|\s*$)/g, (_, _n: string, item: string) => plural(item)).replace(/\b\d[\d.,]*\s*(?:%|x\b)?/g, ' ')
    .replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:(?:now|then|first|next|also|and|please|at once|again)\s+)+/, '').replace(/\s+(?:from|into|in|to|out of)\s+(?:the\s+|a\s+)?chests?$/, '');
  if (!/^[a-z' ]+$/.test(s)) return undefined;
  const cut = () => { while (DANGLING.test(s)) s = s.replace(DANGLING, ''); };
  cut();
  if (s.length > ORDER_PHRASE_MAX) {
    const head = s.slice(0, ORDER_PHRASE_MAX + 1), joint = Math.max(head.lastIndexOf(' and '), head.lastIndexOf(' so '), head.lastIndexOf(' then '), head.lastIndexOf(' with '), head.lastIndexOf(' from '));
    s = head.slice(0, joint > 15 ? joint : head.lastIndexOf(' '));
    cut();
  }
  const w = s.split(' '), begins = VERBS.has(w[0]) || /^look after /.test(s);
  if (w.length < 2 || !begins || !w.slice(1).some((x) => NOUNS.has(x))) return undefined;
  if (!w.every((x, i) => VERBS.has(x) || NOUNS.has(x) || SMALL.has(x) || (/^[a-f]$/.test(x) && w[i - 1] === 'stage'))) return undefined;
  if (/^(?:take|fetch|collect|pick|bring|carry|craft) /.test(s) && GEAR.test(s)) return undefined;
  if (/^repair packs?\b/.test(s) || NO_OBJECT.test(s)) return undefined;
  s = withArticle(s).replace(/^(\w+(?: up| down)?) (?:its|their) /, '$1 the ').replace(/^(keep .*\bturrets?)$/, '$1 loaded');
  return s.replace(PLANETS, (p) => p[0].toUpperCase() + p.slice(1)).replace(/ stage ([a-f])\b/, (_, l: string) => ' stage ' + l.toUpperCase()).replace(/^./, (c) => c.toUpperCase());
}

/** What an order is about when no clause of it can be shown: the first subject it names. */
const SUBJECTS: [RegExp, string][] = [
  [/\b(?:no|without|lacks?) power\b/, 'Bringing power to the machines'],
  [/\b(?:turrets?|magazines?|piercing|walls?|biters|attacks?|nests?)\b/, 'Strengthening the defence'],
  [/\b(?:rockets?|silo)\b/, 'Preparing a rocket'],
  [/\b(?:platform|ship|asteroids?)\b/, 'Looking after the space platform'],
  [/\b(?:science|labs?|research)\b/, 'Working on science'],
  [/\b(?:refiner(?:y|ies)|plastic|chemistry|chemical|acid|oil|sulfur)\b/, 'Working on oil and chemistry'],
  [/\bcoal\b/, 'Working on the coal supply'],
  [/\b(?:steel|iron|copper|foundr(?:y|ies)|furnaces?)\b/, 'Working on the metal supply'],
  [/\b(?:circuits?|gears?)\b/, 'Working on circuits and gears'],
  [/\b(?:poles?|solar|steam|boilers?|power)\b/, 'Working on the power supply'],
  [/\b(?:belts?|inserters?|splitters?)\b/, 'Working on the belts'],
  [/\b(?:stones?|bricks?|concrete)\b/, 'Working on stone and bricks'],
];
export const GENERAL_ORDER = 'Working on a special order';

/** An order in a few plain words: its first clause that is work on known things, else what it is about in general. */
export function orderPhrase(text: string): string {
  let s = text.replace(/\s*\n\s*/g, ' ; ').trim();
  const name = /^NOW(?: +([\w-]+))? *:/.exec(s)?.[1];
  for (let was = ''; was !== s;) { was = s; s = s.replace(/^NOW(?: +[\w-]+)? *: */, ''); if (name && s.toLowerCase().startsWith(name.toLowerCase() + ':')) s = s.slice(name.length + 1).trim(); }
  s = s.slice(0, 900).replace(/"[^"]*"?/g, ' ? ').replace(/\([^()]*(?:\)|$)/g, ' ').replace(/\bby playbook ([a-z]+(?:-[a-z]+)*)/g, (_, p: string) => 'of the ' + p.replace(/-/g, ' ')).replace(PLACE, ' § ');
  for (const clause of s.split(/[:;!?|]|\.(?!\d)|,(?!\d)|\s-\s/).slice(0, 14)) { const p = phraseOf(clause); if (p) return p; }
  const low = s.toLowerCase();
  if (SUBJECTS[0][0].test(low)) return SUBJECTS[0][1];
  const first = SUBJECTS.map(([re, say]) => ({ at: low.search(re), say })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at)[0];
  return first?.say ?? GENERAL_ORDER;
}
