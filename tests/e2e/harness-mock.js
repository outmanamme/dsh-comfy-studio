/* E2E harness v2：有数据的真实形状 mock */
window.__CFS_TICKET__ = 'e2e-ticket';
try { window.localStorage.setItem('cfs.theme', 'dark'); } catch (e) {}
window.__E2E__ = { calls: [], errors: [], exports: null, moduleId: '' };
const origError = console.error.bind(console);
console.error = function (...a) {
  try {
    const msg = a.map(x => String(x && x.message ? x.message : x)).join(' ');
    if (!/Failed to load resource|net::ERR|Not allowed to load local resource/.test(msg)) window.__E2E__.errors.push('console.error: ' + msg);
  } catch (e) {}
  origError.apply(null, a);
};
window.addEventListener('error', e => {
  const m = String((e && (e.message || e.error)) || '');
  if (!/Failed to load resource|net::ERR/.test(m)) window.__E2E__.errors.push('window.onerror: ' + m);
});
window.addEventListener('unhandledrejection', e => window.__E2E__.errors.push('unhandledrejection: ' + String(e && e.reason)));

const IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#7a6a52"/></svg>');
const NOW = Date.now();
const NODE = (name, cat, inputs, outputs) => ({
  name, category: cat, display_name: name,
  input: { required: inputs }, output: outputs, output_name: outputs,
});
const MOCK = {
  ticket: { ticket: 'e2e-ticket' },
  status: {
    online: true,
    baseUrl: 'http://127.0.0.1:8188',
    comfy: { version: '0.3.40', python: '3.11.9', os: 'nt', ramFree: 12000000000,
      devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 4070 Ti', type: 'cuda', vramTotal: 12882952192, vramFree: 8824000000 }] },
    queue: { running: 1, pending: 1, runningIds: ['p-live'], pendingIds: ['p-next'] },
    config: { port: 8188, gatewayPort: 19488, studioDir: 'D:\\AI\\h3-video' },
    instances: { video: { online: true, port: 8188 }, image: { online: true, port: 8188 }, gateway: { online: true, port: 19488 } },
    gpu: { totalMiB: 12282, freeMiB: 8415 },
    runs: { reconcile: null },
  },
  nodes: { online: true, nodes: {
    KSampler: NODE('KSampler', 'sampling', { seed: ['INT', {}], steps: ['INT', {}], cfg: ['FLOAT', {}], model: ['MODEL', {}] }, ['LATENT']),
    CLIPTextEncode: NODE('CLIPTextEncode', 'conditioning', { text: ['STRING', {}], clip: ['CLIP', {}] }, ['CONDITIONING']),
    EmptyLatentImage: NODE('EmptyLatentImage', 'latent', { width: ['INT', {}], height: ['INT', {}] }, ['LATENT']),
  } },
  recipes: { items: [{ id: 'h3-turbo480', name: 'h3-turbo480', label: 'H3 Turbo 480', kind: 'video' }] },
  jobs: { items: [
    { promptId: 'p1', workflowName: 'recipe:h3-turbo480', status: 'success', files: [IMG], createdAt: NOW - 3600000, finishedAt: NOW - 3300000, params: {} },
    { promptId: 'p2', workflowName: 'qwen-turbo', status: 'error', files: [], createdAt: NOW - 7200000, finishedAt: NOW - 7000000, params: {} },
    { promptId: 'p3', workflowName: 'recipe:h3-quality768', status: 'running', files: [], createdAt: NOW - 120000, params: {} },
  ] },
  runs: { items: [] },
  gallery: {
    items: [
      { file: 'D:/AI/out/images/a.png', kind: 'image', source: 'run', size: 1048576, mtime: '2026-11-21T00:30:00', url: IMG, taskId: 't1', filename: 'a.png' },
      { file: 'D:/AI/out/images/b.png', kind: 'image', source: 'run', size: 2097152, mtime: '2026-11-21T00:20:00', url: IMG, taskId: 't1', filename: 'b.png' },
      { file: 'D:/AI/out/images/c.png', kind: 'image', source: 'canvas', size: 524288, mtime: '2026-11-20T22:10:00', url: IMG, taskId: 't2', filename: 'c.png' },
      { file: 'D:/AI/out/images/d.png', kind: 'image', source: 'run', size: 3145728, mtime: '2026-11-20T20:00:00', url: IMG, taskId: 't3', filename: 'd.png' },
      { file: 'D:/AI/out/videos/e.mp4', kind: 'video', source: 'run', size: 12582912, mtime: '2026-11-19T10:00:00', url: '', taskId: 't4', filename: 'e.mp4' },
      { file: 'D:/AI/out/videos/f.mp4', kind: 'video', source: 'run', size: 8388608, mtime: '2026-11-18T09:00:00', url: '', taskId: 't5', filename: 'f.mp4' },
    ],
    pages: 2, total: 6, totalAll: 6, page: 1, limit: 60, links: {},
    facets: {
      kindCount: { all: 6, image: 4, video: 2 },
      sourceCount: { all: 6, run: 5, canvas: 1 },
      rangeCount: { all: 6, today: 2, '7d': 6, '30d': 6, older: 0 },
      linkCount: { all: 6, linked: 4, unlinked: 2 },
    },
  },
  library: { items: [{ id: 'wf1', name: '我的工作流', nodeCount: 3 }] },
  templates: { items: [{ id: 'tpl1', name: '基础采样模板', file: 'basic.json', nodeCount: 2 }] },
  workflows: { items: [] },
  monitor: {
    current: { source: 'run', stage: 'sampling', percent: 47, promptId: 'p-live' },
    status: 'running', summary: '采样中 47%', compact: 'sampling 47%',
    queue: { running: 1, pending: 1 }, vram: { used: 4400000000, total: 12882952192 },
    ram: { used: 12000000000, total: 34000000000 }, gpu: { util: 98, temp: 71 }, recent: {},
  },
  queue: {
    online: true,
    running: [{ number: 142, promptId: 'p-live', prompt: {}, extraData: {} }],
    pending: [{ number: 143, promptId: 'p-next', prompt: {}, extraData: {} }],
  },
  '*': { ok: true },
};

window.fetch = function (url, init) {
  const u = String(url);
  const path = u.replace(/^\/api\/comfy-studio\//, '').split('?')[0];
  window.__E2E__.calls.push(((init && init.method) || 'GET') + ' ' + u);
  const raw = Object.prototype.hasOwnProperty.call(MOCK, path) ? MOCK[path] : MOCK['*'];
  const body = typeof raw === 'function' ? raw(u) : raw;
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
};

window.__ModuleLoader__ = {
  load: function (def) {
    window.__E2E__.moduleId = def.id;
    window.__E2E__.exports = def.factory(function (name) {
      if (name === 'react') return window.React;
      if (name === 'react-dom') return window.ReactDOM;
      return {};
    });
  },
};
