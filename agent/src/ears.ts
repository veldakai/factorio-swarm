// Hearing chat: reads the lines this player's console shows, classifies each with the chat-line reflex and, for an
// instruction or pattern meant for this agent, interprets it into the rulebook and acknowledges in chat.
// poll() is meant to run between steps (the loop's beforeStep hook); it returns what the operator should know, or nothing.
import type { ConsoleLine } from '../../rig/src/senses.ts';
import { ask, loadReflex, type AskDeps, type ReflexDef } from './reflex.ts';
import type { Rulebook, ScopeKind } from './rulebook.ts';

export type EarsDeps = {
  /** Console lines after a tick, oldest first: the real one is Player.heard. */
  heard: (sinceTick: number) => Promise<ConsoleLine[]>;
  /** Says a line in chat: the real one is Player.chat. */
  say: (text: string) => Promise<unknown>;
  book: Rulebook;
  me: string;
  ask: AskDeps;
  chatLine?: ReflexDef;
  interpret?: ReflexDef;
};

const RECENT = 5;
const MAX_NOTE_LINES = 6;

export class Ears {
  private readonly d: EarsDeps;
  private readonly chatLine: ReflexDef;
  private readonly interpret: ReflexDef;
  private recent: string[] = [];

  constructor(d: EarsDeps) {
    this.d = d;
    this.chatLine = d.chatLine ?? loadReflex('chat-line');
    this.interpret = d.interpret ?? loadReflex('interpret-rule');
  }

  /**
   * Handles every chat line since the last poll, once. The newest handled tick is kept in the rulebook file, so a restart
   * does not hear old lines again. Never throws: a failing sense or reflex leaves the line for the operator in the note.
   */
  async poll(): Promise<string | undefined> {
    let lines: ConsoleLine[];
    try {
      lines = await this.d.heard(this.d.book.heardUntil);
    } catch (e) {
      return undefined; // no console this moment; the next poll tries again
    }
    const notes: string[] = [];
    for (const l of lines) {
      if (l.kind !== 'chat') continue;
      this.d.book.setHeardUntil(l.tick);
      const mine = l.from === this.d.me;
      const recent = [...this.recent];
      this.recent = [...this.recent, `${l.from}: ${l.text}`].slice(-RECENT);
      if (mine) continue;
      const note = await this.handle(l, recent);
      if (note) notes.push(note);
    }
    if (!notes.length) return undefined;
    return `Chat you heard:\n${notes.slice(-MAX_NOTE_LINES).map((n) => `- ${n}`).join('\n')}`;
  }

  private async handle(l: ConsoleLine, recent: string[]): Promise<string | undefined> {
    const said = `${l.from}: "${l.text}"`;
    const r = await ask(this.chatLine, { line: l.text, speaker: l.from, me: this.d.me, recent }, this.d.ask);
    // A line the reflex cannot place goes up to the operator, who reads it.
    if (r.escalate || !r.answer) return `${said} (could not tell what this is: ${r.reason ?? 'no answer'}; read it yourself)`;
    const { kind, addressed_to: to } = r.answer;
    if (to === 'another_agent' || to === 'nobody' || kind === 'chatter') return undefined;
    if (kind === 'question') return to === 'me' ? `${said} is a question for you; answer it in chat if you know` : undefined;
    if (kind === 'design') return `${said} is a design idea (${to === 'me' ? 'for you' : 'for everyone'}); remember it, no action needed`;
    // instruction or pattern, for me or everyone
    const i = await ask(this.interpret, { line: l.text, speaker: l.from, me: this.d.me, kind }, this.d.ask);
    if (i.escalate || !i.answer) return `${said} is ${kind === 'pattern' ? 'a standing rule' : 'an instruction'} but could not be written into the rulebook (${i.reason ?? 'no answer'}); read it yourself`;
    const scope = i.answer.scope as ScopeKind;
    const rule = this.d.book.add({ words: l.text, speaker: l.from, tick: l.tick, kind: kind as 'instruction' | 'pattern', rule: i.answer.rule, scope: { kind: scope, value: i.answer.scope_value } });
    const where = scope === 'permanent' ? '' : ` (${scope}${rule.scope.value ? ': ' + rule.scope.value : ''})`;
    try { await this.d.say(`Understood, ${l.from}: ${rule.rule}${where}`.slice(0, 200)); } catch { /* a failed acknowledgement does not undo the rule */ }
    return `new rule [${rule.id}] from ${l.from}: ${rule.rule}${where}`;
  }
}
