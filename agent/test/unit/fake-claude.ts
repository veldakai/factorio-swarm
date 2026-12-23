// A stand-in for the claude program: speaks as much of its stream-json and MCP client side as agent/src/claude-cli.ts uses. No network
// but the game tool server on 127.0.0.1. Run as: node fake-claude.ts DIR ARGS... ; DIR/script.json holds what it answers, DIR/log.jsonl what it got.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const [dir, ...args] = process.argv.slice(2);
type Answer = { content?: any[]; stop?: string; usage?: object; delayMs?: number; limit?: object; /** A usage report after the answer, as the real program sends it, this long after. */ limitAfter?: object; limitAfterMs?: number; error?: string; onItsOwn?: boolean };
const script: { login?: object; keySource?: string; answers?: Answer[]; noAccount?: boolean; dropTool?: boolean } = JSON.parse(fs.readFileSync(path.join(dir, 'script.json'), 'utf8'));
const logFile = path.join(dir, 'log.jsonl');
const log = (o: object) => fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...o }) + '\n');
const asked = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes('"request":')).length : 0);
const value = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const out = (o: object) => process.stdout.write(JSON.stringify(o) + '\n');

if (args[0] === 'auth') {
  console.log(JSON.stringify(script.login ?? { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'owner@example.com' }));
  process.exit(0);
}
// the account entry, written at the start as the real program does
const cfg = path.join(process.env.CLAUDE_CONFIG_DIR!, '.claude.json');
const had = fs.existsSync(cfg) ? JSON.parse(fs.readFileSync(cfg, 'utf8')) : {};
if (!had.oauthAccount && !script.noAccount) fs.writeFileSync(cfg, JSON.stringify({ ...had, oauthAccount: { accountUuid: 'u', emailAddress: 'owner@example.com', displayName: 'Owner', fullName: 'Owner Name', profileFetchedAt: Date.now() } }));
const model = value('--model');
if (script.noAccount && !model) process.exit(1);
if (model) log({ start: args, env: Object.keys(process.env).sort(), account: JSON.stringify(had), system: fs.readFileSync(value('--system-prompt-file')!, 'utf8'), cwdFiles: fs.readdirSync('.') });

const url = value('--mcp-config') ? JSON.parse(fs.readFileSync(value('--mcp-config')!, 'utf8')).mcpServers.g.url : undefined;
let rpcId = 0;
const rpc = async (method: string, params: object = {}): Promise<any> => (await (await fetch(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) })).json()).result;

let waitingText: string[] = [], busy = false, begun = false;
async function request(input: any): Promise<void> {
  const n = asked(), a = script.answers?.[n] ?? { content: [{ type: 'text', text: 'done' }] };
  log({ request: n, input });
  if (a.delayMs) await sleep(a.delayMs);
  if (a.limit) out({ type: 'rate_limit_event', rate_limit_info: a.limit });
  if (a.error) { out({ type: 'assistant', error: a.error, message: { id: 'e' + n, model: '<synthetic>', content: [{ type: 'text', text: 'API Error: ' + a.error }] } }); out({ type: 'result', is_error: true, result: a.error }); return; }
  const id = `msg_${process.pid}_${n}`, ev = (event: object) => out({ type: 'stream_event', event, parent_tool_use_id: null });
  ev({ type: 'message_start', message: { id, model, usage: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 700, cache_creation_input_tokens: 40 } } });
  const content = (a.content ?? []).map((b, i) => (b.type === 'tool_use' ? { id: `tu_${n}_${i}`, ...b, name: b.name === 'StructuredOutput' ? b.name : 'mcp__g__' + b.name } : b));
  for (const b of content) out({ type: 'assistant', message: { id, model, content: [b] }, parent_tool_use_id: null });
  const uses = content.filter((b) => b.type === 'tool_use');
  ev({ type: 'message_delta', delta: { stop_reason: a.stop ?? (uses.length ? 'tool_use' : 'end_turn') }, usage: { output_tokens: 20, ...a.usage } });
  ev({ type: 'message_stop' });
  if (a.limitAfter) { await sleep(a.limitAfterMs ?? 0); out({ type: 'rate_limit_event', rate_limit_info: a.limitAfter }); }
  if (a.onItsOwn) return request('on its own');
  if (!uses.length || a.stop) { out({ type: 'result', is_error: false, result: 'ok', num_turns: 1 }); return; }
  const results = [];
  for (const u of uses) { const r = await rpc('tools/call', { name: u.name, arguments: u.input, _meta: { 'claudecode/toolUseId': u.id } }); results.push({ id: u.id, text: r.content[0].text, isError: r.isError }); }
  const texts = waitingText; waitingText = [];
  return request({ results, ...(texts.length ? { texts } : {}) });
}

const queue: any[] = [];
async function next(): Promise<void> {
  if (busy) return;
  busy = true;
  for (let m; (m = queue.shift());) {
    if (!begun) {
      begun = true;
      const tools = url ? (await rpc('tools/list')).tools.map((t: any) => 'mcp__g__' + t.name) : [];
      if (script.dropTool) tools.pop();
      out({ type: 'system', subtype: 'init', apiKeySource: script.keySource ?? 'none', tools });
    }
    if (m.type === 'assistant') log({ replay: m.message.content });
    else if (m.shouldQuery === false) { log({ replayUser: m.message.content }); await sleep(5); out({ type: 'result', num_turns: 0 }); }
    else await request(m.message.content);
  }
  busy = false;
}
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (busy && m.type === 'user' && m.shouldQuery !== false) waitingText.push(...m.message.content.map((b: any) => b.text));
  else { queue.push(m); void next(); }
});
setInterval(() => {}, 1000); // like the real one it does not end by itself when its parent dies
