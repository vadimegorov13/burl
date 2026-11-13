// Drives a harness build of Burl: starts it with a throwaway data folder,
// runs a steps module against the live window, saves screenshots.
//
//   cargo build --manifest-path src-tauri/Cargo.toml --features harness,tauri/custom-protocol
//   node scripts/drive.mjs steps.mjs [--settings settings.json] [--keep]
//
// A steps module: export default async ({ js, shot, sleep, click, type, key, log }) => { … }
//   js(body)      runs an async function body in the window and returns its result
//   shot(name)    saves <out>/<name>.png (out: $BURL_SHOTS or ./shots)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const stepsFile = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--settings');
const settingsFile = args.includes('--settings') ? args[args.indexOf('--settings') + 1] : null;
const bin = process.env.BURL_BIN || path.resolve('src-tauri/target/debug/burl');
const outDir = path.resolve(process.env.BURL_SHOTS || 'shots');
fs.mkdirSync(outDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burl-harness-'));
if (settingsFile) fs.copyFileSync(settingsFile, path.join(dataDir, 'settings.json'));
const sock = path.join(os.tmpdir(), `burl-h-${process.pid}.sock`);

const child = spawn(bin, [], {
  env: { ...process.env, BURL_DATA_DIR: dataDir, BURL_HARNESS_SOCK: sock },
  stdio: ['ignore', 'inherit', 'inherit'],
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 200; i++) {
    if (fs.existsSync(sock)) {
      try {
        return await new Promise((resolve, reject) => {
          const c = net.connect(sock, () => resolve(c));
          c.on('error', reject);
        });
      } catch {}
    }
    await sleep(100);
  }
  throw new Error('Burl did not start');
}

const conn = await connect();
let buf = '';
const waiters = [];
conn.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    const w = waiters.shift();
    if (w) w(JSON.parse(line));
  }
});
const send = (cmd) =>
  new Promise((resolve) => {
    waiters.push(resolve);
    conn.write(JSON.stringify(cmd) + '\n');
  });

const js = async (body) => {
  const r = await send({ eval: body });
  if (!r.ok) throw new Error(`in window: ${r.error}`);
  return r.value;
};
const shot = async (name) => {
  await js('await new Promise((r) => setTimeout(r, 160));');
  const file = path.join(outDir, `${name}.png`);
  const r = await send({ shot: file });
  if (!r.ok) throw new Error(`shot: ${r.error}`);
  console.log('shot', file);
  return file;
};
// Click the first element matching a selector (optionally containing text).
const click = (sel, text, opts = {}) =>
  js(`const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => ${JSON.stringify(text || '')} === '' || e.textContent.includes(${JSON.stringify(text || '')}));
      const el = els[${opts.index || 0}]; if (!el) throw new Error('no element ' + ${JSON.stringify(sel + ' ' + (text || ''))});
      const r = el.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: ${opts.button || 0}, metaKey: ${!!opts.meta}, shiftKey: ${!!opts.shift} };
      el.dispatchEvent(new MouseEvent('mousedown', o)); el.dispatchEvent(new MouseEvent('mouseup', o));
      if (${opts.button === 2}) el.dispatchEvent(new MouseEvent('contextmenu', o)); else el.dispatchEvent(new MouseEvent('click', o));
      if (${!!opts.double}) el.dispatchEvent(new MouseEvent('dblclick', o));
      return el.textContent.slice(0, 80);`);
const type = (sel, text) =>
  js(`const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no field ${sel}'); el.focus();
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
const key = (k, mods = {}) =>
  js(`const t = document.activeElement || document.body; const o = { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true, metaKey: ${!!mods.meta}, shiftKey: ${!!mods.shift}, altKey: ${!!mods.alt}, ctrlKey: ${!!mods.ctrl} };
      t.dispatchEvent(new KeyboardEvent('keydown', o)); t.dispatchEvent(new KeyboardEvent('keyup', o)); return true;`);
const menu = (id) => js(`await window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'menu', payload: ${JSON.stringify(id)} }); return true;`);

let code = 0;
try {
  await js('await new Promise((r) => { const t = () => (document.querySelector(".app") ? r() : setTimeout(t, 50)); t(); });');
  if (stepsFile) {
    const steps = (await import(path.resolve(stepsFile))).default;
    await steps({ js, shot, sleep, click, type, key, menu, log: console.log, dataDir });
  }
} catch (e) {
  console.error(e.message || e);
  code = 1;
} finally {
  if (!args.includes('--keep')) {
    await send({ quit: true }).catch(() => {});
    await sleep(300);
    child.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  conn.end();
  process.exit(code);
}
