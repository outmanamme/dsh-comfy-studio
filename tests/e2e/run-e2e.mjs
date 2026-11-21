// cfs-e2e runner: headless Edge + CDP，跑 harness 并回收报告与截图
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const DIR = process.argv[2];
const PORT = Number(process.argv[3] || 9335);
const url = 'file:///' + DIR.replace(/\\/g, '/') + '/index.html';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const profile = DIR + '\\profile-' + Date.now();

try {
  execFileSync('powershell', ['-NoProfile', '-Command',
    "Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*cfs-e2e*' } | Stop-Process -Force -ErrorAction SilentlyContinue"], { windowsHide: true });
} catch {}

const child = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
  '--hide-scrollbars', '--window-size=1600,1000', url], { detached: true, stdio: 'ignore' });
child.unref();

let page = null;
for (let i = 0; i < 30; i++) {
  await sleep(400);
  try {
    const ts = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
    page = ts.find(t => t.type === 'page');
    if (page) break;
  } catch {}
}
if (!page) { console.log(JSON.stringify({ fatal: 'no page target' })); process.exit(2); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
const pending = new Map();
const exceptions = [];
let nextId = 1;
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    exceptions.push({ text: d.text, stack: (d.stackTrace?.callFrames || []).slice(0, 4).map(f => f.functionName + '@' + (f.lineNumber + 1)) });
  }
});
await new Promise(r => ws.addEventListener('open', r));
const send = (method, params = {}) => new Promise(res => { const id = nextId++; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const evalJs = async e => {
  const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
  return r?.result?.result?.value;
};
await send('Runtime.enable');

let report = null;
for (let i = 0; i < 50; i++) {
  await sleep(300);
  const raw = await evalJs('window.__REPORT__ ? JSON.stringify(window.__REPORT__) : ""');
  if (raw) { report = JSON.parse(raw); break; }
}
const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot?.result?.data) await fs.writeFile(DIR + '\\e2e-shot.png', Buffer.from(shot.result.data, 'base64'));

console.log(JSON.stringify({ exceptions, report, title: await evalJs('document.title') }, null, 1));
process.exit(report && report.failed === 0 ? 0 : 1);
