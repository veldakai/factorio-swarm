// swarm stream plugin: builds the Stream Deck plugin (types stripped from stream/streamdeck/.../src into bin/, icons), packs it into
// runtime/stream/com.factorio-swarm.stream.streamDeckPlugin (double-click to install) and writes a profile for the owner's Stream Deck XL
// (runtime/stream/Factorio-Swarm.streamDeckProfile, double-click to import). The plugin's Node 20 cannot run .ts, hence the strip.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { deflateSync } from 'node:zlib';
import { ROOT, RUNTIME } from '../paths.ts';

export const PLUGIN_ID = 'com.factorio-swarm.stream';
export const ACTION_ID = PLUGIN_ID + '.role';
const pluginDir = (root: string) => path.join(root, 'stream/streamdeck', PLUGIN_ID + '.sdPlugin');

// ----- a flat picture: a rounded dark square with a light screen shape, enough for icons -----
function crc32(b: Buffer): number {
  let crc = ~0;
  for (let i = 0; i < b.length; i++) { crc ^= b[i]; for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
  return ~crc >>> 0;
}
function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}
export function iconPng(size: number, bg: [number, number, number, number], fg: [number, number, number, number]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const screen = u > 0.18 && u < 0.82 && v > 0.26 && v < 0.64;
      const stand = u > 0.42 && u < 0.58 && v >= 0.64 && v < 0.76 || u > 0.3 && u < 0.7 && v >= 0.76 && v < 0.82;
      const c = screen || stand ? fg : bg;
      row.set(c, 1 + x * 4);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/** The key layout of the generated profile on a Stream Deck XL (8 columns, 4 rows): "column,row" -> role. */
export const PROFILE_KEYS: Record<string, string> = {
  '0,0': 'overview', '1,0': 'grid', '2,0': 'board', '3,0': 'starting', '4,0': 'brb', '5,0': 'code', '6,0': 'strip', '7,0': 'labels',
  '0,1': 'focus-owner', '1,1': 'focus-1', '2,1': 'focus-2', '3,1': 'focus-3', '4,1': 'focus-4', '5,1': 'grafana', '6,1': 'prev', '7,1': 'next',
};
export const XL_MODEL = '20GAT9902';

export function profileFiles(): { root: string; files: Record<string, string> } {
  const id = randomUUID().toUpperCase();
  const page = randomUUID().toUpperCase();
  const actions = Object.fromEntries(Object.entries(PROFILE_KEYS).map(([pos, role]) => [pos, {
    ActionID: randomUUID(), LinkedTitle: true, Name: 'Stream key', Plugin: { Name: 'Factorio Swarm Stream', UUID: PLUGIN_ID, Version: '0.3.0.0' }, Resources: null,
    Settings: { role }, State: 0, States: [{ FontFamily: '', FontSize: 12, FontStyle: '', FontUnderline: false, OutlineThickness: 2, ShowTitle: false, TitleAlignment: 'bottom', TitleColor: '#ffffff' }], UUID: ACTION_ID,
  }]));
  return {
    root: id + '.sdProfile',
    files: {
      'manifest.json': JSON.stringify({ Device: { Model: XL_MODEL, UUID: '' }, Name: 'Factorio Swarm', Pages: { Current: page.toLowerCase(), Default: page.toLowerCase(), Pages: [page.toLowerCase()] }, Version: '3.0' }),
      [`Profiles/${page}/manifest.json`]: JSON.stringify({ Controllers: [{ Actions: actions, Type: 'Keypad' }], Icon: '', Name: '' }),
    },
  };
}

export function buildPlugin(out: string = path.join(RUNTIME, 'stream'), root: string = ROOT): void {
  const dir = pluginDir(root);
  const src = path.join(dir, 'src');
  fs.rmSync(path.join(dir, 'bin'), { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  for (const f of fs.readdirSync(src).filter((x) => x.endsWith('.ts'))) {
    const js = stripTypeScriptTypes(fs.readFileSync(path.join(src, f), 'utf8'), { mode: 'strip' }).replace(/from '(\.\/[^']+)\.ts'/g, "from '$1.js'");
    fs.writeFileSync(path.join(dir, 'bin', f.replace(/\.ts$/, '.js')), js);
  }
  fs.writeFileSync(path.join(dir, 'bin/package.json'), '{"type":"module"}\n');
  const imgs = path.join(dir, 'imgs');
  fs.mkdirSync(imgs, { recursive: true });
  const dark: [number, number, number, number] = [38, 48, 60, 255], light: [number, number, number, number] = [255, 255, 255, 255], green: [number, number, number, number] = [27, 127, 70, 255];
  for (const [name, size, bg, fg] of [['plugin', 256, dark, green], ['category', 28, dark, light], ['action', 20, [0, 0, 0, 0], light], ['key', 72, dark, light]] as const) {
    fs.writeFileSync(path.join(imgs, name + '.png'), iconPng(size, bg as [number, number, number, number], fg as [number, number, number, number]));
    fs.writeFileSync(path.join(imgs, name + '@2x.png'), iconPng(size * 2, bg as [number, number, number, number], fg as [number, number, number, number]));
  }
  fs.mkdirSync(out, { recursive: true });
  const plugin = path.join(out, PLUGIN_ID + '.streamDeckPlugin');
  fs.rmSync(plugin, { force: true });
  execFileSync('zip', ['-qr', plugin, path.basename(dir), '-x', '*/src/*', '-x', '*.DS_Store'], { cwd: path.dirname(dir), timeout: 20_000 });
  const p = profileFiles();
  const tmp = fs.mkdtempSync(path.join(out, '.profile-'));
  try {
    for (const [f, text] of Object.entries(p.files)) { const t = path.join(tmp, p.root, f); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, text); }
    const prof = path.join(out, 'Factorio-Swarm.streamDeckProfile');
    fs.rmSync(prof, { force: true });
    execFileSync('zip', ['-qr', prof, p.root], { cwd: tmp, timeout: 20_000 });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(`plugin   ${plugin}\nprofile  ${path.join(out, 'Factorio-Swarm.streamDeckProfile')}\ndouble-click each file once; the Stream Deck app installs the plugin and imports the profile (docs/streaming.md)`);
}
