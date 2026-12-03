/**
 * Host-side smoke test: boots the plugin against a mock Cordis context.
 * Verifies route registration, tool definitions and the skill frontmatter
 * without needing a running DSH or ComfyUI.
 *
 *   node scripts/host-smoke.mjs
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';

// 隔离到临时 DSH_HOME：/output 用例绝不写进真实的 ~/.dsh/comfy-studio/outputs。
// STATE_DIR 是模块加载时算出来的，所以必须先设环境变量再 import。
const SANDBOX = join(tmpdir(), `dsh-host-smoke-${process.pid}`);
// 覆盖之前先记下真实 home：创作台路由要拿真配方库当基准（只读复制进沙箱）。
const REAL_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh');
process.env.DSH_HOME = SANDBOX;
// 这个桩宿主的 connection 是同步可用的：探测窗口设 0，让「有 connection」与「没有 connection」
// 两种情况都立刻定型，用例不必等 3 秒。真实宿主用默认的 3000ms 等它晚到的 connection。
process.env.CFS_CONNECTION_PROBE_MS = '0';
console.log('临时 DSH_HOME：' + SANDBOX);
// resolveConnection 没有 config.json 会抛「路径没配置」；沙箱里给一份最小配置，
// 端口由各用例自己的 COMFY_STUDIO_BASE 钉住，这里不会被真的连上。
mkdirSync(join(SANDBOX, 'comfy-studio'), { recursive: true });
writeFileSync(
  join(SANDBOX, 'comfy-studio', 'config.json'),
  JSON.stringify({ studioDir: join(SANDBOX, 'fake-studio'), python: 'python' }),
  'utf8',
);
// 创作台路由（Task 4）的基准是真实配方库（数量随用户新增而变，一律按磁盘推导），把它**只读复制**
// 进沙箱：读的是真数据，写入一律落在 %TEMP%，真实配方库一个字节都不碰。
const REAL_RECIPES = join(REAL_HOME, 'comfy-studio', 'recipes');
if (existsSync(REAL_RECIPES)) {
  cpSync(REAL_RECIPES, join(SANDBOX, 'comfy-studio', 'recipes'), { recursive: true });
  console.log('已只读复制真实配方库：' + REAL_RECIPES);
} else {
  console.log('没找到真实配方库：' + REAL_RECIPES + '（创作台路由用例会因此报错）');
}

const { apply, createRunTracker, issueTicket, recipeRunInput, recipeRunMeta } = await import('../index.js');
const { listRuns, pruneRuns, readRun, recordHistory, recordSubmit, runPath } = await import('../runs.js');
const { STATE_DIR, discoverBase, releaseService } = await import('../comfy.js');
const { deleteRecipe, loadRecipes, readRecipe, RECIPES_DIR } = await import('../recipes.js');
// 过滤口径与 loadRecipes 同源：这两个脚本的「盘上条数」必须与 API 条数一致。
const { isLoadableJsonFile } = await import('../signature.js');

// 用户随时会改配方库（改名、删除、新增）：别把 id 写死。
// 优先挑一个「ui 里有 width 上限」的图像配方，越界用例才有确定的判定值。
const KNOWN = (() => {
  const list = loadRecipes().filter((item) => item && item.kind === 'image');
  for (const item of list) {
    let ui = null;
    try { ui = readRecipe(item.id).ui; } catch { ui = null; }
    const field = ui && Array.isArray(ui.fields) ? ui.fields.find((entry) => entry && entry.key === 'width') : null;
    const max = field ? Number(field.max) : 0;
    if (Number.isFinite(max) && max > 0) return {id: item.id, maxWidth: max};
  }
  return list.length > 0 ? {id: list[0].id, maxWidth: 0} : {id: '', maxWidth: 0};
})();

const collected = { routes: [], connectionRoutes: [], tools: [], skills: [] };

/**
 * 假 Cordis 上下文。overrides 让 fallback 用例用独立收集器，避免污染主用例的计数：
 *   routes / connection / tools / skills —— 各自落进哪个数组。
 *   withConnection: false 模拟没有 connection 服务的老宿主。
 */
function makeContext(overrides = {}) {
  const sink = {
    routes: overrides.routes ?? collected.routes,
    connection: overrides.connection ?? collected.connectionRoutes,
    tools: overrides.tools ?? collected.tools,
    skills: overrides.skills ?? collected.skills,
  };
  const webServer = {
    getOrigin: () => 'http://127.0.0.1:1',
    register(route) {
      if (route.path === overrides.failWebPath) throw new Error('duplicate exact route: ' + route.path);
      sink.routes.push(route);
      return () => {};
    },
  };
  const skills = {
    register(meta) {
      sink.skills.push(meta);
      return () => {};
    },
  };
  // DSH 的 connection 服务形状：{ fetch: { register(route) -> disposer } }。
  const connection = overrides.withConnection === false
    ? undefined
    : {
      fetch: {
        register(route) {
          if (route.path === overrides.failConnectionPath) throw new Error('duplicate exact route: ' + route.path);
          sink.connection.push(route);
          return () => {};
        },
      },
    };
  const services = { webServer, skills, tools: { register() {} } };
  if (connection !== undefined) services.connection = connection;
  const owner = {
    effect(fn) {
      const dispose = fn();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    get(name) {
      return services[name];
    },
  };
  return {
    inject(_names, factory) {
      factory(owner);
    },
    effect(fn) {
      fn();
    },
    get(name) {
      return services[name];
    },
    tools: {
      register(definition) {
        sink.tools.push(definition);
      },
    },
  };
}

// 真实响应是 EventEmitter + Writable；流式路由要 pipe 进来，所以 mock 也得像。
function makeResponse() {
  const response = new EventEmitter();
  return Object.assign(response, {
    statusCode: 0,
    headers: {},
    body: '',
    finished: false,
    setHeader(key, value) {
      this.headers[key.toLowerCase()] = value;
    },
    writeHead(code, headers) {
      this.statusCode = code;
      for (const [key, value] of Object.entries(headers || {})) this.headers[key.toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) this.body += String(chunk);
      this.finished = true;
      this.emit('finish');
    },
    write(chunk) {
      this.body += String(chunk);
      return true;
    },
    destroy() {
      this.finished = true;
    },
  });
}

/**
 * 统一出口。优先走 connection.fetch（生产形态：exact Fetch 路由先于 RPC 拦截器），
 * 宿主没有 connection 时才退回 webServer 的 node 风格 handler（老宿主 + fallback 用例）。
 * 两种形态都归一成 { response: { statusCode, headers, body }, json } 给断言用。
 */
async function invoke(routePath, { method = 'GET', query = '', headers = {}, body } = {}) {
  const search = query === '' ? '' : query.startsWith('?') ? query : '?' + query;
  const route = collected.connectionRoutes.find((item) => item.path === routePath);
  if (route !== undefined) {
    const request = new Request('http://127.0.0.1:1' + routePath + search, {
      method,
      // 面板票据：写操作没有它会被 401（认证层就是这条路径的守门人）。
      headers: { 'sec-fetch-site': 'same-origin', 'x-cfs-ticket': issueTicket(), ...headers },
      ...(body === undefined ? {} : { body }),
    });
    const response = await route.fetch(request);
    const text = await response.text();
    const flat = {};
    response.headers.forEach((value, key) => {
      flat[key] = value;
    });
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { response: { statusCode: response.status, headers: flat, body: text }, json };
  }
  const legacy = collected.routes.find((item) => item.path === routePath);
  assert.ok(legacy, '路由不存在（connection 与 webServer 都没有）：' + routePath);
  const response = makeResponse();
  const request = Readable.from(body === undefined ? [] : [Buffer.from(String(body), 'utf8')]);
  Object.assign(request, {
    method,
    url: routePath + search,
    headers: { 'sec-fetch-site': 'same-origin', ...headers },
  });
  await legacy.handler(request, response);
  let json;
  try {
    json = JSON.parse(response.body);
  } catch {
    json = undefined;
  }
  return { response, json };
}

async function call(routePath, options = {}) {
  return invoke(routePath, options);
}

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

console.log('\n[1] 装配');
await check('apply 不抛错', () => {
  apply(makeContext());
});

console.log('\n[2] 路由（connection.fetch exact Fetch 注册）');

/**
 * 37 条路由的声明表（与 index.js 的 ROUTES 一一对应；M5-SSE 加 monitor/stream 得 34，
 * runs/prune 得 35，配方归属加 library/attribution 得 36，合并重复工作流加 library/merge 得 37）。
 * host-smoke 显式写死这张表：断言的是「注册出来的东西」而不是「代码里的常量」，
 * 否则 ROUTES 写错时测试会跟着一起错。
 */
const EXPECTED_ROUTES = [
  ['GET', 'status'],
  ['GET', 'monitor'],
  ['GET', 'monitor/stream'],
  ['POST', 'start'],
  ['POST', 'gateway/start'],
  ['POST', 'release'],
  ['GET', 'nodes'],
  ['GET', 'queue'],
  ['POST', 'queue'],
  ['POST', 'prompt'],
  ['POST', 'cancel'],
  ['GET', 'history'],
  ['GET', 'view'],
  ['POST', 'upload'],
  ['GET', 'library'],
  ['POST', 'library'],
  ['POST', 'library/delete'],
  ['GET', 'library/attribution'],
  ['POST', 'library/merge'],
  ['GET', 'templates'],
  ['POST', 'template/delete'],
  ['GET', 'workflows'],
  ['GET', 'recipes'],
  ['POST', 'recipe'],
  ['POST', 'recipe/run'],
  ['POST', 'recipe/save'],
  ['POST', 'recipe/delete'],
  ['GET', 'gallery'],
  ['POST', 'gallery/delete'],
  ['POST', 'gallery/recover'],
  ['GET', 'jobs'],
  ['GET', 'output'],
  ['GET', 'runs'],
  ['GET', 'run'],
  ['POST', 'runs/delete'],
  ['POST', 'runs/prune'],
  ['GET', 'ticket'],
];
await check('connection.fetch 注册了 37 条路由', () => {
  // 37 条 ROUTES 声明按 path 合并：queue 与 library 各带 GET+POST，所以落在 35 个 path 上。
  const paths = new Set(collected.connectionRoutes.map((r) => r.path));
  assert.equal(collected.connectionRoutes.length, paths.size, '同一 path 不应重复注册');
  assert.equal(paths.size, 35,
    '实际 ' + paths.size + ' 个 path：' + [...paths].join(', '));
});
await check('路径、方法集逐条对齐 ROUTES 声明', () => {
  for (const [method, suffix] of EXPECTED_ROUTES) {
    const path = '/api/comfy-studio/' + suffix;
    // 同一路径可能有多条（queue 同时有 GET 与 POST），按方法对齐那一条。
    const route = collected.connectionRoutes.find((item) => item.path === path && item.methods.includes(method));
    assert.ok(route, '缺 connection 路由 ' + method + ' ' + path);
    const merged = path === '/api/comfy-studio/queue' || path === '/api/comfy-studio/library';
    const wanted = merged ? ['GET', 'POST'] : [method];
    assert.deepEqual([...route.methods].sort(), [...wanted].sort(), path + ' 的方法集应为 ' + wanted.join('+') + '，实际 ' + JSON.stringify(route.methods));
    assert.equal(typeof route.fetch, 'function', path + ' 缺 fetch');
    assert.ok(['buffered', 'streaming'].includes(route.requestBody), path + ' 的 requestBody 不合法：' + route.requestBody);
  }
});
await check('connection 在时不再往 webServer 抢 /api exact 座位', () => {
  const apiRoutes = collected.routes.filter((route) => route.path.startsWith('/api/'));
  assert.deepEqual(apiRoutes.map((route) => route.path), [], '有 connection 时 /api 应交由 Fetch 注册表处理');
});
await check('关键路由齐备', () => {
  const paths = collected.connectionRoutes.map((route) => route.path);
  for (const expected of [
    '/api/comfy-studio/status',
    '/api/comfy-studio/start',
    '/api/comfy-studio/nodes',
    '/api/comfy-studio/queue',
    '/api/comfy-studio/prompt',
    '/api/comfy-studio/cancel',
    '/api/comfy-studio/history',
    '/api/comfy-studio/view',
    '/api/comfy-studio/upload',
    '/api/comfy-studio/library',
    '/api/comfy-studio/library/delete',
    '/api/comfy-studio/templates',
    '/api/comfy-studio/jobs',
    '/api/comfy-studio/output',
    '/api/comfy-studio/recipes',
    '/api/comfy-studio/recipe',
    '/api/comfy-studio/recipe/run',
    '/api/comfy-studio/recipe/save',
    '/api/comfy-studio/gallery',
    '/api/comfy-studio/runs',
    '/api/comfy-studio/run',
  ]) {
    assert.ok(paths.includes(expected), '缺 ' + expected);
  }
});

console.log('\n[2b] Fetch 适配器 / 探针 / 回退');
// 下面几条真的会走 discoverBase：先把基址钉到不可达端口，别误连本机 8188。
process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:65535';

await check('adapter：GET status 返回 200 + JSON', async () => {
  assert.ok(collected.connectionRoutes.some((item) => item.path === '/api/comfy-studio/status'), 'status 没注册到 connection.fetch');
  const { response, json } = await call('/api/comfy-studio/status', { query: '?refresh=1' });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(typeof json, 'object');
  assert.equal(json.online, false);
});

await check('adapter：方法不符返回 405 + JSON', async () => {
  assert.ok(collected.connectionRoutes.some((item) => item.path === '/api/comfy-studio/cancel'), 'cancel 没注册到 connection.fetch');
  const { response, json } = await call('/api/comfy-studio/cancel', { method: 'GET' });
  assert.equal(response.statusCode, 405, '实际 ' + response.statusCode + '：' + response.body);
  assert.ok(String(json.error).includes('POST'), '405 文案应点名只支持 POST：' + json.error);
});

await check('adapter：非法 JSON 体映射成 400（ComfyError 文案不丢）', async () => {
  assert.ok(collected.connectionRoutes.some((item) => item.path === '/api/comfy-studio/cancel'), 'cancel 没注册到 connection.fetch');
  const { response, json } = await call('/api/comfy-studio/cancel', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{',
  });
  assert.equal(response.statusCode, 400, '实际 ' + response.statusCode + '：' + response.body);
  assert.ok(String(json.error).includes('JSON'), '错误文案应是「请求体不是合法 JSON」：' + json.error);
});

await check('adapter：流式文件响应（Range 206，字节完整）', async () => {
  const taskId = 'host-smoke-fetch-' + process.pid;
  const dir = join(STATE_DIR, 'outputs', 'images');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, taskId + '.mp4');
  const bytes = Buffer.alloc(4096);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251;
  writeFileSync(file, bytes);
  try {
    const route = collected.connectionRoutes.find((item) => item.path === '/api/comfy-studio/output');
    assert.ok(route, '缺 output 路由');
    const whole = await route.fetch(new Request('http://127.0.0.1:1/api/comfy-studio/output?id=' + taskId));
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.equal(whole.headers.get('content-length'), String(bytes.length));
    const wholeBytes = Buffer.from(await whole.arrayBuffer());
    assert.equal(wholeBytes.length, bytes.length, '流式 body 长度应与文件一致');
    assert.equal(wholeBytes[0], bytes[0]);
    assert.equal(wholeBytes[wholeBytes.length - 1], bytes[bytes.length - 1]);
    const partial = await route.fetch(new Request('http://127.0.0.1:1/api/comfy-studio/output?id=' + taskId, { headers: { range: 'bytes=0-3' } }));
    assert.equal(partial.status, 206, 'Range 请求应回 206');
    assert.equal(partial.headers.get('content-range'), 'bytes 0-3/' + bytes.length);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), bytes.subarray(0, 4));
  } finally {
    console.log('       清理测试产物：' + file);
    rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

await check('probe 注册在 webServer 的 /__comfy-probe，且只回三键', async () => {
  const probe = collected.routes.find((item) => item.path === '/__comfy-probe');
  assert.ok(probe, '缺 /__comfy-probe 探针路由');
  assert.equal(probe.kind, 'exact');
  assert.equal(typeof probe.handler, 'function');
  const response = makeResponse();
  await probe.handler({ method: 'GET', url: '/__comfy-probe', headers: { 'sec-fetch-site': 'same-origin' } }, response);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true, plugin: 'dsh-comfy-studio', routes: 37 });
});

await check('单条 connection 注册失败不连坐：其余 34 个 path 仍注册', () => {
  const fb = { routes: [], connection: [], tools: [], skills: [] };
  apply(makeContext({ ...fb, failConnectionPath: '/api/comfy-studio/status' }));
  assert.equal(fb.connection.length, 34, '应注册 34 个 path（35 减去被刻意打断的那一条），实际 ' + fb.connection.length);
  assert.ok(!fb.connection.some((route) => route.path === '/api/comfy-studio/status'), '失败的那条不该在列表里');
  assert.ok(fb.routes.some((route) => route.path === '/__comfy-probe'), '探针不能被连坐');
});

await check('协议不支持 connection 时也退回 webServer', () => {
  const prev = process.env.CFS_CONNECTION_PROBE_MS;
  // 探测窗口设 0：这条测的是「探不到就立刻回退」，不是「等 3 秒再回退」。
  process.env.CFS_CONNECTION_PROBE_MS = '0';
  try {
    const fb = { routes: [], connection: [], tools: [], skills: [] };
    const ctx = makeContext({ ...fb });
    ctx.get('connection').fetch = undefined;
    apply(ctx);
    // 回退分支按 path 合并后注册 35 个 path：37 条路由里 queue / library 各把 GET+POST 合成一条。
    assert.equal(fb.routes.filter((route) => route.path.startsWith('/api/comfy-studio/')).length, 35);
  } finally {
    if (prev === undefined) delete process.env.CFS_CONNECTION_PROBE_MS; else process.env.CFS_CONNECTION_PROBE_MS = prev;
  }
});

await check('connection 缺席时回退：37 条仍注册到 webServer', () => {
  const prev = process.env.CFS_CONNECTION_PROBE_MS;
  process.env.CFS_CONNECTION_PROBE_MS = '0';
  const fb = { routes: [], connection: [], tools: [], skills: [] };
  try {
    apply(makeContext({ ...fb, withConnection: false }));
  } finally {
    if (prev === undefined) delete process.env.CFS_CONNECTION_PROBE_MS; else process.env.CFS_CONNECTION_PROBE_MS = prev;
  }
  assert.equal(fb.connection.length, 0, '没有 connection 服务时不该往它上面注册');
  const api = fb.routes.filter((route) => route.path.startsWith('/api/comfy-studio/'));
  assert.equal(api.length, 35, '回退路径注册了 ' + api.length + ' 个 path（37 条路由合并掉 queue/library 的重复方法）');
  for (const route of api) {
    assert.equal(route.kind, 'exact', route.path);
    assert.equal(typeof route.handler, 'function', route.path);
  }
  assert.ok(fb.routes.some((route) => route.path === '/__comfy-probe'), '回退路径也要注册探针');
});

await check('POST template/delete 真的删掉沙箱里的模板文件', async () => {
  const dir = join(STATE_DIR, 'workflows');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'host-smoke-tpl.json');
  writeFileSync(file, JSON.stringify({ '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } } }), 'utf8');
  const { response, json } = await post('/api/comfy-studio/template/delete', { id: 'host-smoke-tpl' });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(json.ok, true);
  assert.equal(existsSync(file), false, '文件应被删掉');
});

await check('POST template/delete 未知 id 回 404 且不误删', async () => {
  const { response } = await post('/api/comfy-studio/template/delete', { id: 'host-smoke-no-such-tpl' });
  assert.equal(response.statusCode, 404, '实际 ' + response.statusCode);
});

console.log('\n[3] 工具');
await check('注册了 17 个工具', () => {
  assert.equal(collected.tools.length, 17, '实际：' + collected.tools.map((tool) => tool.name).join(', '));
});
await check('工具名唯一且带完整 schema', () => {
  const names = new Set();
  for (const tool of collected.tools) {
    assert.equal(typeof tool.name, 'string');
    assert.ok(tool.name.startsWith('comfy_'), tool.name);
    assert.ok(!names.has(tool.name), '重名 ' + tool.name);
    names.add(tool.name);
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.execute, 'function');
    assert.equal(tool.output.schema.type, 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.output.presentationMeta, 'function');
  }
});
await check('comfy_free 描述中文且点名腾显存、进程保留', () => {
  const free = collected.tools.find((tool) => tool.name === 'comfy_free');
  assert.ok(free, '没有注册 comfy_free');
  assert.ok(/[\u4e00-\u9fff]/.test(free.description), '描述里没有中文：' + free.description);
  assert.ok(free.description.includes('显存'), '描述没提显存：' + free.description);
  assert.ok(free.description.includes('进程'), '描述没提进程保留：' + free.description);
  assert.ok(Object.hasOwn(free.parameters.properties, 'floor_mib'), '缺 floor_mib 参数');
  assert.ok(Object.hasOwn(free.parameters.properties, 'wait_seconds'), '缺 wait_seconds 参数');
});
await check('comfy_monitor 描述带触发词、参数是 sample_ms / watch_hint', () => {
  const monitor = collected.tools.find((tool) => tool.name === 'comfy_monitor');
  assert.ok(monitor, '没有注册 comfy_monitor');
  for (const word of ['进度', '显存', '内存', '还要多久', '卡住了吗']) {
    assert.ok(monitor.description.includes(word), '描述缺触发词 ' + word + '：' + monitor.description);
  }
  assert.ok(Object.hasOwn(monitor.parameters.properties, 'sample_ms'), '缺 sample_ms 参数');
  assert.ok(Object.hasOwn(monitor.parameters.properties, 'watch_hint'), '缺 watch_hint 参数');
  // prompt_id 是并入 comfy_job_status 后的入口：查单个任务的状态与产物。
  assert.ok(Object.hasOwn(monitor.parameters.properties, 'prompt_id'), '缺 prompt_id 参数');
  // 监控的返回形状与别的工具不同：summary / current / vram 只在它身上声明。
  for (const key of ['summary', 'current', 'queue', 'vram', 'ram', 'gpu', 'recent'])
    assert.ok(Object.hasOwn(monitor.output.schema.properties, key), '输出缺 ' + key);
  assert.ok(!Object.hasOwn(collected.tools.find((tool) => tool.name === 'comfy_status').output.schema.properties, 'summary'),
    'comfy_status 不该多出 summary 键');
});
await check('工具名单符合技能文档', () => {
  const names = collected.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'comfy_build',
    'comfy_cancel',
    'comfy_free',
    'comfy_monitor',
    'comfy_nodes',
    'comfy_recipe_delete',
    'comfy_recipe_list',
    'comfy_recipe_run',
    'comfy_recipe_save',
    'comfy_release',
    'comfy_run',
    'comfy_start_service',
    'comfy_status',
    'comfy_workflow_delete',
    'comfy_workflow_list',
    'comfy_workflow_merge',
    'comfy_workflow_save',
  ]);
});

console.log('\n[4] 技能');
await check('注册了 comfy-workflow 与 comfy-json-tree 两个技能', () => {
  assert.equal(collected.skills.length, 2);
  const byName = Object.fromEntries(collected.skills.map((skill) => [skill.name, skill]));
  const workflow = byName['comfy-workflow'];
  assert.ok(workflow, '缺少 comfy-workflow');
  assert.ok(workflow.description.length > 20, 'description 太短');
  assert.ok(workflow.content.includes('comfy_run'), '正文应提到 comfy_run');
  const jsonTree = byName['comfy-json-tree'];
  assert.ok(jsonTree, '缺少 comfy-json-tree');
  assert.ok(jsonTree.description.includes('Use when'), 'description 应说明触发条件');
  assert.ok(jsonTree.content.includes('JsonTree'), '正文应提到 JsonTree 组件');
  assert.ok(jsonTree.content.includes('删父节点连带整棵子树'), '正文应写明连带删除');
  for (const skill of [workflow, jsonTree]) {
    assert.equal(skill.invocation.modelInvocable, true);
    assert.equal(skill.invocation.userInvocable, true);
    assert.equal(skill.source, 'ComfyUI');
  }
});

// 这一段验证「离线」行为：把基址钉到一个不可达端口，
// 否则本机 ComfyUI 正在运行时 discoverBase 会真的连上，断言必然误判。
process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:65535';
// 模板目录也孤岛化：统一实例的模板目录是 STATE_DIR/workflows，且必须**递归**扫（h3/ 子目录也算）。
// 同时在旧插件留下的 h3-video/workflows 放一个诱饵，验证这个来源已经彻底不算数。
const TEMPLATE_DIR = join(SANDBOX, 'comfy-studio', 'workflows');
const H3_TEMPLATE_DIR = join(TEMPLATE_DIR, 'h3');
const STALE_DIR = join(SANDBOX, 'h3-video', 'workflows');
for (const dir of [TEMPLATE_DIR, H3_TEMPLATE_DIR, STALE_DIR]) mkdirSync(dir, { recursive: true });
writeFileSync(join(TEMPLATE_DIR, 'host-smoke-template.json'), JSON.stringify({ 1: { class_type: 'SaveImage', inputs: {} } }), 'utf8');
writeFileSync(join(H3_TEMPLATE_DIR, 'host-smoke-h3-template.json'), JSON.stringify({ 1: { class_type: 'MiniMaxH3ImageToVideo', inputs: {} } }), 'utf8');
writeFileSync(join(STALE_DIR, 'host-smoke-stale-template.json'), JSON.stringify({ 1: { class_type: 'SaveImage', inputs: {} } }), 'utf8');
console.log('\n[5] 离线读接口');
await check('GET status 离线时返回 online:false', async () => {
  const { response, json } = await call('/api/comfy-studio/status', { query: 'refresh=1' });
  assert.equal(response.statusCode, 200);
  assert.equal(json.online, false);
  assert.ok(Array.isArray(json.config.candidates));
  assert.ok(typeof json.hint === 'string' && json.hint.length > 0);
});
await check('GET library 返回数组', async () => {
  const { response, json } = await call('/api/comfy-studio/library');
  assert.equal(response.statusCode, 200);
  assert.ok(Array.isArray(json.items));
});
await check('GET templates 递归扫 STATE_DIR/workflows（根级 + h3/ 子目录都算）', async () => {
  const { response, json } = await call('/api/comfy-studio/templates');
  assert.equal(response.statusCode, 200);
  assert.ok(Array.isArray(json.items));
  const ids = json.items.map((item) => item.id);
  assert.ok(ids.includes('host-smoke-template'), '未列出根级模板：' + ids.join(', '));
  assert.ok(ids.includes('host-smoke-h3-template'), '未递归到 h3/ 子目录：' + ids.join(', '));
  for (const item of json.items) {
    assert.equal(typeof item.id, 'string');
    assert.ok(item.nodeCount > 0, item.id + ' 解析出 0 个节点');
    assert.equal(Object.hasOwn(item, 'dir'), false, 'dir 是内部字段，不该出现在返回体里：' + item.id);
  }
});
await check('h3/ 子树的模板带 h3 标签，根级模板不带', async () => {
  const { json } = await call('/api/comfy-studio/templates');
  const nested = json.items.find((item) => item.id === 'host-smoke-h3-template');
  const root = json.items.find((item) => item.id === 'host-smoke-template');
  assert.deepEqual(nested.tags.slice(0, 2), ['h3', 'video']);
  assert.deepEqual(root.tags, ['workflow']);
});
await check('已卸载的 dsh-h3-video 目录不再是模板来源', async () => {
  const { json } = await call('/api/comfy-studio/templates');
  const stale = json.items.find((item) => item.id === 'host-smoke-stale-template');
  assert.equal(stale, undefined, '~/.dsh/h3-video/workflows 的模板不该再出现：' + json.items.map((item) => item.id).join(', '));
  assert.equal(json.items.every((item) => item.source === 'dsh-comfy-studio'), true, '模板 source 只应剩 dsh-comfy-studio');
});
await check('GET jobs 返回数组', async () => {
  const { json } = await call('/api/comfy-studio/jobs');
  assert.ok(Array.isArray(json.items));
});
await check('GET nodes 离线时给空表不抛错', async () => {
  const { response, json } = await call('/api/comfy-studio/nodes', { query: 'refresh=1' });
  assert.equal(response.statusCode, 200);
  assert.equal(json.online, false);
  assert.deepEqual(Object.keys(json.nodes), []);
});
await check('GET output 找不到时 404 且列出查过的目录', async () => {
  const { response, json } = await call('/api/comfy-studio/output', { query: '?id=host-smoke-missing' });
  assert.equal(response.statusCode, 404);
  assert.ok(json.error.includes('host-smoke-missing'), '错误信息应点名 id：' + json.error);
  assert.ok(Array.isArray(json.checked), 'checked 应是目录数组');
  assert.equal(json.checked.length, 2, '应列出 images 与 videos 两个目录：' + JSON.stringify(json.checked));
});
await check('GET output 拒绝穿越型 id', async () => {
  const { response } = await call('/api/comfy-studio/output', { query: '?id=..%2F..%2Fconfig' });
  assert.equal(response.statusCode, 400);
});
await check('GET output 命中落盘文件并支持 Range', async () => {
  const taskId = 'host-smoke-tmp-' + process.pid;
  const dir = join(STATE_DIR, 'outputs', 'images');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, taskId + '.png');
  const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  writeFileSync(file, bytes);
  try {
    const whole = await call('/api/comfy-studio/output', { query: '?id=' + taskId });
    assert.equal(whole.response.statusCode, 200);
    assert.equal(whole.response.headers['accept-ranges'], 'bytes');
    assert.equal(whole.response.headers['content-length'], String(bytes.length));
    const partial = await call('/api/comfy-studio/output', { query: '?id=' + taskId, headers: { range: 'bytes=0-3' } });
    assert.equal(partial.response.statusCode, 206, '带 Range 应回 206');
    assert.equal(partial.response.headers['content-range'], 'bytes 0-3/' + bytes.length);
    // 不用 sleep 等文件流：整个临时 DSH_HOME 在脚本末尾统一删，删不掉也只是 %TEMP% 里的残留。
  } finally {
    console.log('       清理测试产物：' + file);
    rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
  }
});
await check('GET output 只服务媒体扩展名（.exe → 404）', async () => {
  const taskId = 'host-smoke-exe-' + process.pid;
  const dir = join(STATE_DIR, 'outputs', 'images');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, taskId + '.exe');
  writeFileSync(file, Buffer.from('4d5a', 'hex'));
  try {
    const { response, json } = await call('/api/comfy-studio/output', { query: '?id=' + taskId });
    assert.equal(response.statusCode, 404, '非媒体扩展名应 404，实际 ' + response.statusCode);
    assert.ok(String(json.error).includes(taskId), '错误应点名 id：' + json.error);
  } finally {
    console.log('       清理测试产物：' + file);
    rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
  }
});
await check('写接口拒绝跨站请求', async () => {
  const { response } = await call('/api/comfy-studio/prompt', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    body: '{}',
  });
  assert.ok(response.statusCode >= 400, '跨站请求被放行：' + response.statusCode);
});

console.log('\n[6] 配方工具参数合并（M5）');
await check('params 里的 wait_seconds 不被覆盖，显式 wait_seconds 优先', () => {
  const fromParams = recipeRunInput({ recipe: 'r1', params: { wait_seconds: 2, steps: 8 } });
  assert.equal(fromParams.wait_seconds, 2, 'params 里的 wait_seconds 应透传');
  assert.equal(fromParams.steps, 8);
  assert.equal(fromParams.recipe, 'r1');
  const explicit = recipeRunInput({ recipe: 'r1', params: { wait_seconds: 2 }, wait_seconds: 9 });
  assert.equal(explicit.wait_seconds, 9, '显式 wait_seconds 应优先');
  assert.equal(recipeRunInput({ recipe: 'r1' }).wait_seconds, undefined, '没给 wait_seconds 时不应注入 undefined 覆盖');
});

console.log('\n[7] comfy_release 的所有权判定（绝不按监听者杀进程）');
const GW_ROOT = join(SANDBOX, 'gw');
const STARTED = join(STATE_DIR, 'started.json');
const INSTANCE = join(GW_ROOT, 'instance.json');
const portConfig = { port: 8188, gatewayRoot: GW_ROOT };

function releaseFixture({ started, instance, listeners, commandLine }) {
  mkdirSync(GW_ROOT, { recursive: true });
  rmSync(STARTED, { force: true });
  rmSync(INSTANCE, { force: true });
  if (started !== undefined) writeFileSync(STARTED, JSON.stringify(started), 'utf8');
  if (instance !== undefined) writeFileSync(INSTANCE, JSON.stringify(instance), 'utf8');
  const killed = [];
  let calls = 0;
  const result = releaseService(portConfig, {
    // 第一次调用给出「杀之前」的监听者，第二次给出「杀之后」的监听者。
    portOwners: () => {
      calls += 1;
      return calls === 1 ? listeners : listeners.filter((pid) => !killed.includes(pid));
    },
    killTree: (pid) => {
      killed.push(pid);
      return true;
    },
    commandLine,
  });
  return { result, killed };
}

await check('外来进程占着端口：拒绝、点名 PID、一个都不杀', () => {
  const { result, killed } = releaseFixture({
    listeners: [3333],
    commandLine: () => 'C:/Windows/System32/notepad.exe',
  });
  assert.deepEqual(killed, [], '没有任何所有权记录时不能杀任何进程');
  assert.equal(result.ok, false);
  assert.equal(result.denied, true, '应标记为拒绝（denied）而不是普通失败');
  assert.ok(result.message.includes('3333'), '错误信息必须点名 PID 3333：' + result.message);
  assert.ok(/自己结束|任务管理器/.test(result.message), '要告诉用户自己停：' + result.message);
  assert.ok(result.refused.some((item) => item.pid === 3333), 'refused 里应列出 3333');
});

await check('网关记录里命令行不是 main.py：拒绝，不按记录杀', () => {
  const { result, killed } = releaseFixture({
    instance: { pid: 4444, port: 8188, root: 'D:\\AI\\h3-video\\ComfyUI' },
    listeners: [4444],
    commandLine: () => 'C:/Program Files/DSH/dsh.exe --serve',
  });
  assert.deepEqual(killed, [], 'instance.json 只是线索，命令行对不上就不能杀');
  assert.equal(result.denied, true);
  assert.ok(result.message.includes('4444'), '错误信息必须点名 PID 4444：' + result.message);
});

await check('插件 started.json 记录 + 网关 main.py 记录：只杀这两个', () => {
  const { result, killed } = releaseFixture({
    started: { pid: 5555, port: 8188, portPid: 5556 },
    instance: { pid: 6666, port: 8188, root: 'D:\\AI\\h3-video\\ComfyUI' },
    listeners: [5556, 6666],
    // started.json 的两条 pid 与网关记录一样必须是真 main.py 进程：两条归属路径共用
    // ownedPid 判定（D-06），端口对得上但命令行对不上的一律拒绝并点名。
    commandLine: () => 'python.exe -s main.py --port 8188',
  });
  assert.deepEqual(killed.sort(), [5555, 5556, 6666], '只该杀记录里的 pid，实际：' + killed.join(','));
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(result.remaining, []);
});

await check('记录里的端口对不上就不算（端口是所有权的一部分）', () => {
  const { result, killed } = releaseFixture({
    instance: { pid: 7777, port: 9999, root: 'D:\\AI\\h3-video\\ComfyUI' },
    listeners: [7777],
    commandLine: () => 'python.exe -s main.py --port 9999',
  });
  assert.deepEqual(killed, [], '端口不吻合的记录不能用来杀进程');
  assert.equal(result.denied, true);
});

console.log('\n[8] 创作台路由（Task 4：recipes / recipe / recipe.run / recipe.save / gallery）');

/** POST 便捷封装：readBody 走 for await，所以请求体得是能异步迭代的流。 */
async function post(routePath, body) {
  return invoke(routePath, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** 数一遍 fetch 出口：这些断言要求「失败发生在联网之前」，就得能证明 0 次 HTTP 调用。 */
async function countHttp(fn) {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (...args) => {
    calls += 1;
    return original(...args);
  };
  try {
    const value = await fn();
    return { value, calls };
  } finally {
    globalThis.fetch = original;
  }
}

const sandboxImageIds = () => (existsSync(join(RECIPES_DIR, 'image')) ? readdirSync(join(RECIPES_DIR, 'image')) : []);
/**
 * 沙箱里某一类配方的文件名（与 loadRecipes 的过滤逐字一致：.json 且不含 .bak）。
 * 数量一律从磁盘推导：真实配方库会随用户保存配方增长，写死数量会让本套件误红；
 * 过滤规则两处必须同一口径，否则真实库里混一个 .bak-…json 就会让「盘上数量 ≠ API 条数」。
 */
const sandboxRecipeFiles = (kind) => (existsSync(join(RECIPES_DIR, kind))
  ? readdirSync(join(RECIPES_DIR, kind)).filter((name) => isLoadableJsonFile(name))
  : []);

await check('GET recipes 列出磁盘上全部配方：每项无 workflow、一定带 ui', async () => {
  const { response, json } = await call('/api/comfy-studio/recipes');
  assert.equal(response.statusCode, 200, 'GET recipes 应 200，实际 ' + response.statusCode + '：' + response.body);
  assert.ok(Array.isArray(json.items), 'items 应是数组');
  // 沙箱是真实配方库的只读副本，数量从磁盘推导（用户每存一份新配方都会变）。
  const expected = sandboxRecipeFiles('image').length + sandboxRecipeFiles('video').length;
  assert.ok(expected > 0, '沙箱里没有配方，基准缺失');
  assert.equal(json.items.length, expected, '应列出 ' + expected + ' 份配方，实际 ' + json.items.length);
  for (const item of json.items) {
    assert.equal(Object.hasOwn(item, 'workflow'), false, item.id + ' 是列表项，不该带 workflow');
    assert.ok(item.ui && item.ui.version === 1 && Array.isArray(item.ui.fields), item.id + ' 缺 ui');
    for (const key of ['id', 'kind', 'name', 'bind', 'output']) {
      assert.ok(Object.hasOwn(item, key), item.id + ' 缺 ' + key);
    }
  }
});

await check('GET recipes?kind=video 只回视频配方，且全是 video', async () => {
  const { response, json } = await call('/api/comfy-studio/recipes', { query: '?kind=video' });
  assert.equal(response.statusCode, 200);
  const expected = sandboxRecipeFiles('video').length;
  assert.ok(expected > 0, '沙箱里没有视频配方，基准缺失');
  assert.equal(json.items.length, expected, '视频配方应为 ' + expected + ' 份，实际 ' + json.items.length);
  for (const item of json.items) assert.equal(item.kind, 'video', item.id + ' 不是视频配方');
});

await check('GET recipes?kind=mp3 回 400 而不是静默忽略', async () => {
  const { response, json } = await call('/api/comfy-studio/recipes', { query: '?kind=mp3' });
  assert.equal(response.statusCode, 400, '未知 kind 应 400，实际 ' + response.statusCode);
  assert.ok(/[\u4e00-\u9fff]/.test(String(json.error)), '错误信息应是中文：' + json.error);
});

await check('POST recipe 未知 id 回 404 且中文点名 id', async () => {
  const { response, json } = await post('/api/comfy-studio/recipe', { id: 'host-smoke-no-such-recipe' });
  assert.equal(response.statusCode, 404, '未知配方应 404，实际 ' + response.statusCode + '：' + response.body);
  assert.ok(/[\u4e00-\u9fff]/.test(String(json.error)), '错误信息应是中文：' + json.error);
  assert.ok(String(json.error).includes('host-smoke-no-such-recipe'), '错误应点名 id：' + json.error);
});

await check('POST recipe 已知 id 回完整配方（含 workflow）', async () => {
  if (KNOWN.id === '') {
    console.log('      跳过：配方库里没有图像配方');
    return;
  }
  const { response, json } = await post('/api/comfy-studio/recipe', { id: KNOWN.id });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(json.id, KNOWN.id);
  assert.ok(json.workflow && Object.keys(json.workflow).length > 0, '单个配方必须带 workflow');
  assert.ok(json.ui && Array.isArray(json.ui.fields), '单个配方也要带 ui');
});

await check('POST recipe/run 参数越界回 400，且 0 次 HTTP 调用', async () => {
  if (KNOWN.maxWidth <= 0) {
    // 配方库是用户数据：带 width 上限的图像配方可能被删掉或改名，这条用例就无从验证。
    // 这是数据前提不成立，不是回归 —— 跳过并说明原因，别把整轮自检钉成失败。
    console.log('      跳过：配方库里没有带 width 上限的图像配方');
    return;
  }
  const over = Math.max(KNOWN.maxWidth * 2, 8192);
  const { value, calls } = await countHttp(() =>
    post('/api/comfy-studio/recipe/run', { recipe: KNOWN.id, params: { width: over } }),
  );
  const { response, json } = value;
  assert.equal(response.statusCode, 400, '越界宽度应 400，实际 ' + response.statusCode + '：' + response.body);
  // 先过 provider 钩子，再落到 ui 层：两条都在建连之前，任一条命中都算「参数不合法且没提交」。
  assert.ok(String(json.error).includes(String(KNOWN.maxWidth)),
    '错误应点名上限 ' + KNOWN.maxWidth + '：' + json.error);
  assert.equal(calls, 0, 'ui 校验失败时不该有任何 HTTP 调用，实际 ' + calls);
  assert.equal(existsSync(join(STATE_DIR, 'outputs', '.meta')), false, '失败时不该留下图库侧车');
});

await check('POST recipe/save 非法 ui 回 400 且不落任何文件', async () => {
  const before = sandboxImageIds();
  const { response, json } = await post('/api/comfy-studio/recipe/save', {
    kind: 'image',
    name: 'host-smoke-bad-ui-' + process.pid,
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    output: { type: 'image' },
    ui: { version: 1, fields: [{ key: 'x', type: 'color' }] },
  });
  assert.equal(response.statusCode, 400, '非法 ui 应 400，实际 ' + response.statusCode + '：' + response.body);
  assert.ok(/[\u4e00-\u9fff]/.test(String(json.error)), '错误信息应是中文：' + json.error);
  assert.deepEqual(sandboxImageIds(), before, '非法 ui 不该写出任何配方文件');
});

let uiSaveFixtureId;
await check('POST recipe/save 带 ui 保存后 ui / label / params 都能读回', async () => {
  const name = 'host-smoke-ui-save-' + process.pid;
  const ui = {
    version: 1,
    fields: [
      { key: 'prompt', type: 'textarea', rows: 4, required: true },
      { key: 'width', type: 'int', min: 256, max: 2048, step: 16, default: 1024 },
    ],
  };
  const { response, json } = await post('/api/comfy-studio/recipe/save', {
    kind: 'image',
    name,
    label: '宿主机冒烟夹具',
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    bind: { prompt: '1.state_text' },
    params: { prompt: '默认提示词' },
    ui,
    output: { type: 'image' },
  });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(json.saved, true);
  assert.equal(typeof json.id, 'string');
  uiSaveFixtureId = json.id;
  const back = loadRecipes({ kind: 'image' }).find((item) => item.id === json.id);
  assert.ok(back, '读不回刚保存的配方 ' + json.id);
  assert.equal(back.ui.fields[0].key, 'prompt', 'ui 被丢了');
  assert.equal(back.ui.fields[1].key, 'width', 'ui 的第二个字段被丢了');
  assert.ok(back.workflow && back.workflow['1'], 'workflow 应落盘');
  assert.equal(back.label, '宿主机冒烟夹具', 'label 应落盘');
  assert.deepEqual(back.params, { prompt: '默认提示词' }, 'params 应落盘（否则表单默认值丢失）');
});

await check('POST recipe/run 用刚保存的配方越界时回 400 中文错误，仍 0 次 HTTP 调用', async () => {
  assert.ok(uiSaveFixtureId, '上一个用例没留下夹具配方');
  try {
    const { value, calls } = await countHttp(() =>
      post('/api/comfy-studio/recipe/run', { recipe: uiSaveFixtureId, params: { width: 4096 } }),
    );
    const { response, json } = value;
    assert.equal(response.statusCode, 400, '越界宽度应 400，实际 ' + response.statusCode + '：' + response.body);
    assert.ok(/[\u4e00-\u9fff]/.test(String(json.error)), '错误信息应是中文：' + json.error);
    assert.ok(String(json.error).includes('2048'), '错误应带上限 2048：' + json.error);
    assert.equal(calls, 0, 'ui 校验失败时不该有任何 HTTP 调用，实际 ' + calls);
  } finally {
    deleteRecipe(uiSaveFixtureId);
  }
});

await check('comfy_recipe_save 工具能带 ui / params / label（存配方不再丢表单定义）', async () => {
  const save = collected.tools.find((tool) => tool.name === 'comfy_recipe_save');
  assert.ok(save, '没有注册 comfy_recipe_save');
  for (const key of ['ui', 'params', 'label']) {
    assert.ok(Object.hasOwn(save.parameters.properties, key), '工具参数缺 ' + key);
  }
  assert.ok(save.description.includes('ui'), '描述应提到 ui：' + save.description);
  const name = 'host-smoke-tool-ui-' + process.pid;
  const workflow = { 1: { class_type: 'SaveImage', inputs: {} } };
  const ui = { version: 1, fields: [{ key: 'prompt', type: 'textarea', required: true }] };
  const result = await save.execute({
    kind: 'image',
    name,
    label: '工具夹具',
    workflow,
    bind: { prompt: '1.state_text' },
    params: { prompt: '工具默认提示词' },
    ui,
    output: { type: 'image' },
  });
  assert.equal(result.status, 'saved', '工具没报 saved：' + JSON.stringify(result));
  assert.ok(result.message.includes('ui'), '返回值应说明 ui 已写入：' + result.message);
  const back = loadRecipes({ kind: 'image' }).find((item) => item.name === name);
  assert.ok(back, '工具保存的配方读不回来');
  try {
    // 写盘前会过 normalizeUi：补 version 与中文 label，形状要对得上。
    assert.deepEqual(back.ui, {
      version: 1,
      fields: [{ key: 'prompt', label: '画面描述', type: 'textarea', required: true }],
    }, '工具保存的 ui 被丢了或被改写：' + JSON.stringify(back.ui));
    assert.equal(back.label, '工具夹具', 'label 被丢了');
    assert.deepEqual(back.params, { prompt: '工具默认提示词' }, 'params 被丢了');
  } finally {
    deleteRecipe(back.id);
  }
});

// 级联删除夹具用两个不存在的 class_type：结构签名因此独一无二，绝不会撞上真实配方副本的签名。
const CASCADE_GRAPH = {
  1: { class_type: 'HostSmokeCascadeSource', inputs: {} },
  2: { class_type: 'HostSmokeCascadeSink', inputs: { images: ['1', 0] } },
};
const recipeFilePath = (kind, id) => join(RECIPES_DIR, kind, id + '.json');

await check('POST recipe/delete 删掉沙箱里的配方文件，二次删是 404', async () => {
  const saved = await post('/api/comfy-studio/recipe/save', {
    kind: 'image', name: 'host-smoke-recipe-del-' + process.pid, workflow: CASCADE_GRAPH, bind: {}, output: { type: 'image' },
  });
  assert.equal(saved.response.statusCode, 200, '保存夹具失败：' + saved.response.body);
  const id = saved.json.id;
  assert.equal(existsSync(recipeFilePath('image', id)), true, '夹具没落盘');
  const { response, json } = await post('/api/comfy-studio/recipe/delete', { id });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(json.ok, true);
  assert.equal(json.deleted, true);
  assert.equal(existsSync(recipeFilePath('image', id)), false, '文件应被删掉');
  const again = await post('/api/comfy-studio/recipe/delete', { id });
  assert.equal(again.response.statusCode, 404, '再删一次应 404，实际 ' + again.response.statusCode);
});

await check('工具 comfy_recipe_delete 真能执行（不只是名字在名单里）', async () => {
  const del = collected.tools.find((tool) => tool.name === 'comfy_recipe_delete');
  assert.ok(del, '没有注册 comfy_recipe_delete');
  assert.ok(Object.hasOwn(del.parameters.properties, 'id'), '缺 id 参数');
  const saved = await post('/api/comfy-studio/recipe/save', {
    kind: 'video', name: 'host-smoke-tool-del-' + process.pid, workflow: CASCADE_GRAPH, bind: {}, output: { type: 'video' },
  });
  assert.equal(saved.response.statusCode, 200, '保存夹具失败：' + saved.response.body);
  const id = saved.json.id;
  const result = await del.execute({ id });
  assert.equal(result.status, 'ok', '工具没说 ok：' + JSON.stringify(result));
  assert.equal(result.deleted, true);
  assert.equal(result.kind, 'video');
  assert.equal(existsSync(recipeFilePath('video', id)), false, '工具没删掉文件');
  await assert.rejects(() => del.execute({ id }), (error) => error.status === 404, '再删应 404');
});

await check('POST library/delete 默认把挂在上面的配方一起删掉', async () => {
  const libId = 'host-smoke-cascade-' + process.pid;
  const saved = await post('/api/comfy-studio/library', { id: libId, name: '级联夹具', workflow: CASCADE_GRAPH });
  assert.equal(saved.response.statusCode, 200, '建库条目失败：' + saved.response.body);
  const first = await post('/api/comfy-studio/recipe/save', {
    kind: 'image', name: 'host-smoke-cascade-a-' + process.pid, workflow: CASCADE_GRAPH, bind: {}, output: { type: 'image' },
  });
  const second = await post('/api/comfy-studio/recipe/save', {
    kind: 'video', name: 'host-smoke-cascade-b-' + process.pid, workflow: CASCADE_GRAPH, bind: {}, output: { type: 'video' },
  });
  assert.equal(first.response.statusCode, 200, '夹具配方 A 没存上：' + first.response.body);
  assert.equal(second.response.statusCode, 200, '夹具配方 B 没存上：' + second.response.body);
  const { response, json } = await post('/api/comfy-studio/library/delete', { id: libId, recipes: 'delete' });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(json.workflowDeleted, true);
  assert.equal(json.partial, false);
  assert.deepEqual(json.recipes.removed.map((item) => item.id).sort(), [first.json.id, second.json.id].sort(),
    '配方没跟着删：' + JSON.stringify(json.recipes));
  assert.equal(existsSync(recipeFilePath('image', first.json.id)), false);
  assert.equal(existsSync(recipeFilePath('video', second.json.id)), false);
});

await check("POST library/delete 带 recipes:'keep' 只删本体，配方留在磁盘上", async () => {
  const libId = 'host-smoke-keep-' + process.pid;
  const saved = await post('/api/comfy-studio/library', { id: libId, name: '保留夹具', workflow: CASCADE_GRAPH });
  assert.equal(saved.response.statusCode, 200, '建库条目失败：' + saved.response.body);
  const kept = await post('/api/comfy-studio/recipe/save', {
    kind: 'image', name: 'host-smoke-keep-a-' + process.pid, workflow: CASCADE_GRAPH, bind: {}, output: { type: 'image' },
  });
  assert.equal(kept.response.statusCode, 200, '夹具配方没存上：' + kept.response.body);
  const { response, json } = await post('/api/comfy-studio/library/delete', { id: libId, recipes: 'keep' });
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.equal(json.workflowDeleted, true);
  assert.deepEqual(json.recipes.ids, [kept.json.id]);
  assert.equal(json.recipes.removed.length, 0);
  assert.equal(existsSync(recipeFilePath('image', kept.json.id)), true, 'keep 时不该删配方');
  deleteRecipe(kept.json.id); // 收尾：别把夹具留给后面的数量类用例
});

await check('GET gallery 在空产物目录回 200 与空数组', async () => {
  const { response, json } = await call('/api/comfy-studio/gallery');
  assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
  assert.deepEqual(json.items, [], '空产物目录应回空数组，实际 ' + JSON.stringify(json.items).slice(0, 200));
});

await check('recipe/run 侧车字段齐全（D5：taskId/recipe/kind/params/files/startedAt/elapsed）', async () => {
  const meta = recipeRunMeta({
    taskId: 'host-smoke-sidecar',
    recipe: 'qwen-quality',
    kind: 'image',
    params: { width: 1024 },
    files: ['C:/tmp/a.png', '/api/comfy-studio/output?id=host-smoke-sidecar'],
    startedAt: Date.UTC(2026, 10, 16, 12, 0, 0),
    elapsed: 1.5,
  });
  for (const key of ['taskId', 'recipe', 'kind', 'params', 'files', 'startedAt', 'elapsed']) {
    assert.ok(Object.hasOwn(meta, key), '侧车缺 ' + key);
  }
  assert.deepEqual(Object.keys(meta).sort(), ['elapsed', 'files', 'kind', 'params', 'recipe', 'startedAt', 'taskId'], '侧车字段应恰好是这 7 个');
  assert.equal(meta.startedAt, '2026-11-16T12:00:00.000Z', 'startedAt 应是 ISO 时间');
  assert.deepEqual(meta.params, { width: 1024 });
});

await check('gallery 的 url id 能被 GET output 解析，且点开能带出侧车参数', async () => {
  const { writeMeta } = await import('../gallery.js');
  const taskId = 'a1b2c3d4e5f60718';
  const dir = join(STATE_DIR, 'outputs', 'images');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, taskId + '.png');
  writeFileSync(file, Buffer.from('89504e470d0a1a0a', 'hex'));
  const metaFile = writeMeta(join(STATE_DIR, 'outputs', '.meta'), {
    taskId,
    recipe: 'qwen-quality',
    kind: 'image',
    params: { prompt: '一个红色方块', width: 1024 },
    files: [file],
    startedAt: '2026-11-16T12:00:00.000Z',
    elapsed: 12.5,
  });
  try {
    const { response, json } = await call('/api/comfy-studio/gallery');
    assert.equal(response.statusCode, 200);
    const item = json.items.find((entry) => entry.taskId === taskId);
    assert.ok(item, '图库里没有刚落的产物：' + JSON.stringify(json.items).slice(0, 200));
    assert.equal(item.url, '/api/comfy-studio/output?id=' + taskId, 'url 应只带 stem id：' + item.url);
    assert.ok(/^[A-Za-z0-9_-]{1,64}$/.test(item.taskId), 'id 必须能过 /output 的白名单：' + item.taskId);
    assert.equal(item.meta?.params?.width, 1024, '侧车参数没被图库带出来：' + JSON.stringify(item.meta));
    const playable = await call('/api/comfy-studio/output', { query: '?id=' + item.taskId });
    assert.equal(playable.response.statusCode, 200, 'url 里的 id 应能被 /output 解析，实际 ' + playable.response.statusCode);
  } finally {
    console.log('       清理测试产物：' + file);
    rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
    rmSync(metaFile, { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

await check('gallery 对非 uuid 文件名也给出能点开的 url（用 stem，不用带扩展名的 basename）', async () => {
  const dir = join(STATE_DIR, 'outputs', 'images');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'holiday-photo.png');
  writeFileSync(file, Buffer.from('89504e470d0a1a0a', 'hex'));
  try {
    const { json } = await call('/api/comfy-studio/gallery');
    const item = json.items.find((entry) => entry.file === file);
    assert.ok(item, '图库里没有手工放入的产物');
    const id = decodeURIComponent(String(item.url).replace('/api/comfy-studio/output?id=', ''));
    assert.ok(/^[A-Za-z0-9_-]{1,64}$/.test(id), '/output 的白名单不含点号，url 里的 id 应是 stem：' + item.url);
    const playable = await call('/api/comfy-studio/output', { query: '?id=' + id });
    assert.equal(playable.response.statusCode, 200, 'url 里的 id 应能被 /output 解析，实际 ' + playable.response.statusCode + '：' + playable.response.body.slice(0, 120));
  } finally {
    console.log('       清理测试产物：' + file);
    rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

await check('GET gallery 默认上限是 200：磁盘上 65 项全部可见（旧的 60 会漏 5 项）', async () => {
  const dir = join(STATE_DIR, 'outputs', 'images');
  mkdirSync(dir, { recursive: true });
  const made = [];
  for (let index = 0; index < 65; index += 1) {
    const taskId = 'fix1gal' + String(index).padStart(9, '0');
    const file = join(dir, taskId + '.png');
    writeFileSync(file, Buffer.from('89504e470d0a1a0a', 'hex'));
    made.push(file);
  }
  try {
    const { response, json } = await call('/api/comfy-studio/gallery');
    assert.equal(response.statusCode, 200);
    assert.equal(json.items.length, 65, '默认应返回 65 项（上限 200），实际 ' + json.items.length);
    const capped = await call('/api/comfy-studio/gallery', { query: '?limit=60' });
    assert.equal(capped.json.items.length, 60, '显式 limit=60 仍应只回 60 项');
  } finally {
    for (const file of made) rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

await check('GET gallery?limit=0 回空数组、?kind=mp3 回 400', async () => {
  const zero = await call('/api/comfy-studio/gallery', { query: '?limit=0' });
  assert.equal(zero.response.statusCode, 200);
  assert.deepEqual(zero.json.items, []);
  const bad = await call('/api/comfy-studio/gallery', { query: '?kind=mp3' });
  assert.equal(bad.response.statusCode, 400, '未知 kind 应 400，实际 ' + bad.response.statusCode);
});

console.log('\n[9] comfy_recipe_run 也写图库侧车（与 recipe/run 同一份记录，D5）');

// 假 ComfyUI：runRecipe 仍走真代码路径（discoverBase → /prompt → /history → /view），
// 只把端点换成 127.0.0.1 上的桩，真 8188 一次都不会被连。
const TOOL_TASK_ID = 'host-smoke-tool-sidecar';
const TOOL_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const FAKE_NODES = {
  EmptyImage: {
    input: {
      required: {
        width: ['INT', { default: 512, min: 1, max: 8192 }],
        height: ['INT', { default: 512, min: 1, max: 8192 }],
        batch_size: ['INT', { default: 1 }],
        color: ['INT', { default: 0 }],
      },
    },
    output: ['IMAGE'],
    output_name: ['IMAGE'],
  },
  SaveImage: {
    input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } },
    output: [],
    output_name: [],
  },
};
// 内联配方：不依赖磁盘上的真实配方，节点只用 EmptyImage → SaveImage 两个。
const TOOL_RECIPE = {
  id: 'host-smoke-tool-recipe',
  kind: 'image',
  name: 'host-smoke-tool-recipe',
  workflow: {
    1: { class_type: 'EmptyImage', inputs: { width: 512, height: 512, batch_size: 1, color: 0 } },
    2: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'smoke' } },
  },
  bind: { width: '1.width', height: '1.height' },
  output: { type: 'image' },
};
const toolMetaDir = join(STATE_DIR, 'outputs', '.meta');

/** 起一个只回答 ComfyUI 最小 API 的本地桩，返回端口与已收到的提交。 */
async function startFakeComfy(promptId = TOOL_TASK_ID) {
  const submitted = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const sendJson = (value) => {
      const text = JSON.stringify(value);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(text);
    };
    if (path === '/system_stats') return sendJson({ system: { comfyui_version: 'fake' }, devices: [] });
    if (path === '/object_info') return sendJson(FAKE_NODES);
    if (path === '/prompt') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          submitted.push(JSON.parse(body === '' ? '{}' : body));
        } catch {
          submitted.push(undefined);
        }
        sendJson({ prompt_id: promptId, number: 1, node_errors: {} });
      });
      return;
    }
    if (path === '/history/' + promptId) {
      return sendJson({
        [promptId]: {
          status: { completed: true, status_str: 'success', messages: [] },
          outputs: { 2: { images: [{ filename: promptId + '.png', subfolder: '', type: 'output' }] } },
        },
      });
    }
    if (path === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(TOOL_PNG);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, port: Number(server.address().port), submitted };
}

/** 把工具跑一轮：端点指向桩，并强制重探（否则 discoverBase 的 15 秒缓存会指回上一个用例的端口）。 */
async function runToolWithStub(port, args) {
  const definition = collected.tools.find((item) => item.name === 'comfy_recipe_run');
  assert.ok(definition, '没注册 comfy_recipe_run');
  const previous = process.env.COMFY_STUDIO_BASE;
  process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:' + port;
  try {
    await discoverBase(true);
    return await definition.execute(args);
  } finally {
    if (previous === undefined) delete process.env.COMFY_STUDIO_BASE;
    else process.env.COMFY_STUDIO_BASE = previous;
  }
}

await check('comfy_recipe_run 成功后写 <stateDir>/outputs/.meta/<taskId>.json，字段恰好 7 个', async () => {
  const fake = await startFakeComfy();
  try {
    const result = await runToolWithStub(fake.port, {
      recipe: TOOL_RECIPE,
      params: { width: 640, height: 384 },
      wait_seconds: 60,
    });
    assert.equal(result.status, 'done', '工具应成功：' + JSON.stringify(result).slice(0, 300));
    const metaFile = join(toolMetaDir, TOOL_TASK_ID + '.json');
    assert.ok(existsSync(metaFile), '工具没写图库侧车：' + metaFile);
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    assert.deepEqual(
      Object.keys(meta).sort(),
      ['elapsed', 'files', 'kind', 'params', 'recipe', 'startedAt', 'taskId'],
      '侧车字段应恰好是这 7 个，实际 ' + Object.keys(meta).sort().join(','),
    );
    assert.equal(meta.taskId, TOOL_TASK_ID);
    assert.equal(meta.recipe, TOOL_RECIPE.id);
    assert.equal(meta.kind, 'image');
    assert.deepEqual(meta.params, { width: 640, height: 384 }, '侧车记的应是这次实际发送的 params');
    assert.deepEqual(meta.files, [result.files[0], result.files[1]], 'files 应是绝对路径 + 播放地址');
    // 单收集者之后产物统一走 v2 命名（<taskId>__s<node>-<index>），不再是裸 taskId。
    assert.equal(basename(meta.files[0]), TOOL_TASK_ID + '__s2-0.png');
    assert.equal(Number.isNaN(Date.parse(meta.startedAt)), false, 'startedAt 应是 ISO 时间：' + meta.startedAt);
    assert.equal(Number.isFinite(meta.elapsed), true, 'elapsed 应是数字：' + meta.elapsed);
    assert.equal(result.metaError, undefined, '成功写侧车时不该有 metaError');
    for (const key of ['status', 'taskId', 'files', 'sha256', 'elapsed']) {
      assert.ok(Object.hasOwn(result, key), '工具结果缺 ' + key);
    }
    assert.match(result.sha256, /^[0-9a-f]{64}$/, 'sha256 应是 64 位十六进制：' + result.sha256);
    assert.equal(fake.submitted.length, 1, '应当只提交一次，实际 ' + fake.submitted.length);
    assert.equal(fake.submitted[0].prompt['1'].inputs.width, 640, '工具没把 params 写进工作流');
    // Task 12：comfy_recipe_run 也要落运行记录，图必须是**真正入队**的那张（含 params 绑定后的值）。
    const toolRun = readRun(STATE_DIR, TOOL_TASK_ID);
    assert.ok(toolRun, 'comfy_recipe_run 没落运行记录');
    assert.equal(toolRun.source, 'recipe');
    assert.equal(toolRun.recipe, TOOL_RECIPE.id);
    assert.deepEqual(toolRun.params, { width: 640, height: 384 }, '记录里应是这次实际发送的 params');
    assert.deepEqual(toolRun.workflow, fake.submitted[0].prompt, '记录的工作流应与真正入队的图逐字一致');
    assert.equal(toolRun.clientId, fake.submitted[0].client_id, '记录的 clientId 应与提交里的 client_id 一致');
    assert.ok(['queued', 'running', 'done'].includes(toolRun.status), '状态：' + toolRun.status);
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    rmSync(join(STATE_DIR, 'outputs', 'images', TOOL_TASK_ID + '__s2-0.png'), { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

await check('侧车目录不可写时工具仍成功，只附 metaError（非致命）', async () => {
  // .meta 换成同名文件：mkdirSync(dir, recursive) 必然失败，等价于只读/不可写目录。
  rmSync(toolMetaDir, { recursive: true, force: true });
  writeFileSync(toolMetaDir, 'not a directory', 'utf8');
  const fake = await startFakeComfy();
  try {
    const result = await runToolWithStub(fake.port, {
      recipe: TOOL_RECIPE,
      params: { width: 384, height: 384 },
      wait_seconds: 60,
    });
    assert.equal(result.status, 'done', '侧车失败不该把生成打成失败：' + JSON.stringify(result).slice(0, 300));
    assert.equal(typeof result.metaError, 'string', '应附一句 metaError：' + JSON.stringify(result.metaError));
    assert.ok(result.metaError.length > 0, 'metaError 不该是空串');
    assert.ok(existsSync(result.files[0]), '产物必须已在磁盘上：' + result.files[0]);
  } finally {
    await new Promise((resolve) => fake.server.close(resolve));
    rmSync(toolMetaDir, { force: true, maxRetries: 5, retryDelay: 50 });
    rmSync(join(STATE_DIR, 'outputs', 'images', TOOL_TASK_ID + '__s2-0.png'), { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

await check('画布提交（POST prompt）也落运行记录：source=canvas，图原样', async () => {
  const CANVAS_ID = 'host-smoke-canvas-run';
  const fake = await startFakeComfy(CANVAS_ID);
  const previous = process.env.COMFY_STUDIO_BASE;
  process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:' + fake.port;
  try {
    await discoverBase(true);
    const { response, json } = await post('/api/comfy-studio/prompt', { workflow: TOOL_RECIPE.workflow, promptId: CANVAS_ID });
    assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
    assert.equal(json.promptId, CANVAS_ID);
    const run = readRun(STATE_DIR, CANVAS_ID);
    assert.ok(run, '画布提交没落运行记录');
    assert.equal(run.source, 'canvas');
    assert.equal(run.kind, 'image');
    assert.equal(run.params, null);
    assert.equal(run.clientId, fake.submitted[0].client_id, '记录的 clientId 应与提交里的 client_id 一致');
    assert.deepEqual(run.workflow, fake.submitted[0].prompt, '记录的工作流应与真正入队的图逐字一致');
    assert.ok(['queued', 'running', 'done'].includes(run.status), '状态：' + run.status);
  } finally {
    if (previous === undefined) delete process.env.COMFY_STUDIO_BASE;
    else process.env.COMFY_STUDIO_BASE = previous;
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

await check('配方路由（POST recipe/run）也落运行记录：source=recipe，图=真正入队的图', async () => {
  const ROUTE_ID = 'host-smoke-route-recipe-run';
  const fake = await startFakeComfy(ROUTE_ID);
  const previous = process.env.COMFY_STUDIO_BASE;
  process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:' + fake.port;
  try {
    await discoverBase(true);
    const { response, json } = await post('/api/comfy-studio/recipe/run', {
      recipe: TOOL_RECIPE,
      params: { width: 640, height: 384 },
      wait_seconds: 30,
    });
    assert.equal(response.statusCode, 200, '实际 ' + response.statusCode + '：' + response.body);
    assert.equal(json.taskId, ROUTE_ID);
    const run = readRun(STATE_DIR, ROUTE_ID);
    assert.ok(run, '配方路由没落运行记录');
    assert.equal(run.source, 'recipe');
    assert.equal(run.recipe, TOOL_RECIPE.id);
    assert.deepEqual(run.params, { width: 640, height: 384 });
    assert.deepEqual(run.workflow, fake.submitted[0].prompt, '记录的工作流应与真正入队的图逐字一致');
    assert.equal(run.clientId, fake.submitted[0].client_id, '记录的 clientId 应与提交里的 client_id 一致');
    assert.ok(['queued', 'running', 'done'].includes(run.status), '状态：' + run.status);
  } finally {
    if (previous === undefined) delete process.env.COMFY_STUDIO_BASE;
    else process.env.COMFY_STUDIO_BASE = previous;
    await new Promise((resolve) => fake.server.close(resolve));
    rmSync(join(STATE_DIR, 'outputs', 'images', ROUTE_ID + '.png'), { force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/* ------------------------------------------------------------------ *
 * [10] 运行记录（Task 12）：runs.js 的纯逻辑 + 两条路由 + 补跑轮询器
 * ------------------------------------------------------------------ */
console.log('\n[10] 运行记录');

const IMAGE_RUN_GRAPH = {
  4: { class_type: 'TextEncodeQwenImage21', inputs: { prompt: 'a red cube on a marble table' } },
  5: { class_type: 'EmptyLatentImage', inputs: { width: 1328, height: 1328, batch_size: 1 } },
  6: { class_type: 'KSampler', inputs: { seed: 42, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple' } },
  9: { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'dsh/qwen' } },
};
const VIDEO_RUN_GRAPH = {
  5: { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: 'a slow dolly shot through a neon alley', width: 864, height: 480, length: 124 } },
  13: { class_type: 'CreateVideo', inputs: { images: ['11', 0], fps: 24 } },
  14: { class_type: 'SaveVideo', inputs: { video: ['13', 0], filename_prefix: 'dsh-h3-video/clip' } },
};
const RUN_PID = 'host-smoke-run-' + process.pid;
const RUN_VIDEO_PID = 'host-smoke-video-' + process.pid;
const VIDEO_HISTORY = {
  status: { status_str: 'success', completed: true, messages: [['execution_success', { prompt_id: RUN_VIDEO_PID }]] },
  outputs: { 17: { images: [{ filename: 'dsh-h3-video_00001_.mp4', subfolder: '', type: 'output' }] } },
};

await check('recordSubmit 写出一份带节点摘要的完整记录', () => {
  const run = recordSubmit(STATE_DIR, {
    promptId: RUN_PID,
    source: 'canvas',
    workflow: IMAGE_RUN_GRAPH,
    clientId: 'host-smoke-client',
  });
  assert.equal(run.status, 'queued');
  assert.equal(run.kind, 'image');
  assert.equal(run.nodeCount, 4);
  assert.equal(run.nodes.length, 4);
  assert.match(run.nodes[0].summary, /^prompt: a red cube/, run.nodes[0].summary);
  const onDisk = JSON.parse(readFileSync(runPath(STATE_DIR, RUN_PID), 'utf8'));
  assert.deepEqual(onDisk.workflow, IMAGE_RUN_GRAPH, 'workflow 必须原样保留');
  assert.equal(onDisk.clientId, 'host-smoke-client');
  assert.equal(onDisk.params, null);
  assert.deepEqual(onDisk.executed, []);
  assert.deepEqual(onDisk.outputs, {});
  assert.equal(onDisk.finishedAt, null);
});

await check('recordHistory 合并 outputs 并把 status 从 queued 翻成 done', () => {
  recordSubmit(STATE_DIR, { promptId: RUN_VIDEO_PID, source: 'recipe', recipe: 'h3-quality480', params: { prompt: 'x' }, workflow: VIDEO_RUN_GRAPH, clientId: 'c2' });
  const merged = recordHistory(STATE_DIR, RUN_VIDEO_PID, VIDEO_HISTORY);
  assert.equal(merged.status, 'done');
  assert.deepEqual(merged.outputs, VIDEO_HISTORY.outputs);
  assert.deepEqual(merged.executed, ['17']);
  assert.equal(merged.kind, 'video', 'kind 从 SaveVideo 推出来');
  assert.equal(Number.isNaN(Date.parse(merged.finishedAt)), false);
  assert.equal(typeof merged.durationSec, 'number');
  assert.equal(readRun(STATE_DIR, RUN_VIDEO_PID).status, 'done');
});

await check('畸形历史条目不会抛，记录仍可读', () => {
  for (const bad of [null, 'oops', {}, { status: 'x' }, { outputs: 'nope' }, { status: { messages: 'nope' } }]) {
    recordHistory(STATE_DIR, RUN_PID, bad);
    const back = readRun(STATE_DIR, RUN_PID);
    assert.ok(back !== undefined && back.promptId === RUN_PID, '记录被写坏：' + JSON.stringify(bad));
  }
});

await check('listRuns 不含 workflow / outputs，但保留 nodeCount 与 at', () => {
  const { items, total } = listRuns(STATE_DIR, { limit: 100 });
  assert.ok(total >= 2, 'total=' + total);
  for (const item of items) {
    assert.ok(!('workflow' in item), '列表不该带 workflow');
    assert.ok(!('outputs' in item), '列表不该带 outputs');
    assert.equal(typeof item.nodeCount, 'number');
    assert.equal(typeof item.at, 'string');
  }
  assert.equal(items[0].promptId, RUN_VIDEO_PID, '最新的（视频那条）应排第一');
  assert.ok(listRuns(STATE_DIR, { status: 'done' }).total >= 1);
  assert.ok(listRuns(STATE_DIR, { source: 'recipe' }).items.every((item) => item.source === 'recipe'));
  assert.ok(listRuns(STATE_DIR, { q: 'SaveVideo' }).total >= 1, 'q 应能命中节点类名');
});

await check('pruneRuns 只留最新 N 条', () => {
  const PRUNE_DIR = join(SANDBOX, 'prune-state');
  mkdirSync(PRUNE_DIR, { recursive: true });
  for (let i = 0; i < 5; i += 1) {
    const id = 'prune-' + i + '-' + process.pid;
    recordSubmit(PRUNE_DIR, { promptId: id, source: 'canvas', workflow: IMAGE_RUN_GRAPH, clientId: 'c' });
    // at 直接改成递增值：剪枝只看 at
    const path = runPath(PRUNE_DIR, id);
    const record = JSON.parse(readFileSync(path, 'utf8'));
    record.at = new Date(Date.parse('2026-02-01T00:00:00.000Z') + i * 1000).toISOString();
    writeFileSync(path, JSON.stringify(record), 'utf8');
  }
  const verdict = pruneRuns(PRUNE_DIR, { keep: 2 });
  assert.equal(verdict.removed, 3);
  assert.equal(verdict.kept, 2);
  const left = listRuns(PRUNE_DIR, { limit: 10 }).items.map((item) => item.promptId).sort();
  assert.deepEqual(left, ['prune-3-' + process.pid, 'prune-4-' + process.pid]);
});

await check('GET run?id= 未知 id 是 404 类，已知 id 带 workflow 与 outputs', async () => {
  const missing = await call('/api/comfy-studio/run', { query: '?id=no-such-run' });
  assert.equal(missing.response.statusCode, 404, '实际 ' + missing.response.statusCode + '：' + missing.response.body);
  assert.match(String(missing.json.error), /找不到运行记录/, '错误文案应点明找不到：' + missing.json.error);
  const blank = await call('/api/comfy-studio/run');
  assert.equal(blank.response.statusCode, 400, '缺 id 应是 400');
  const found = await call('/api/comfy-studio/run', { query: '?id=' + encodeURIComponent(RUN_VIDEO_PID) });
  assert.equal(found.response.statusCode, 200, found.response.body);
  assert.deepEqual(found.json.workflow, VIDEO_RUN_GRAPH);
  assert.deepEqual(found.json.outputs, VIDEO_HISTORY.outputs);
});

await check('GET runs 列表轻量 + limit/status/source/q 生效', async () => {
  const all = await call('/api/comfy-studio/runs', { query: '?limit=100' });
  assert.equal(all.response.statusCode, 200, all.response.body);
  assert.ok(Array.isArray(all.json.items));
  assert.equal(typeof all.json.total, 'number');
  assert.ok(all.json.items.every((item) => !('workflow' in item) && !('outputs' in item)), '列表不该带大字段');
  const one = await call('/api/comfy-studio/runs', { query: '?limit=1' });
  assert.equal(one.json.items.length, 1);
  assert.equal(one.json.total, all.json.total);
  const done = await call('/api/comfy-studio/runs', { query: '?status=done' });
  assert.ok(done.json.items.every((item) => item.status === 'done'));
  const byQ = await call('/api/comfy-studio/runs', { query: '?q=' + encodeURIComponent('neon alley') });
  assert.ok(byQ.json.total >= 1, 'q 应能命中节点摘要');
  const bad = await call('/api/comfy-studio/runs', { query: '?limit=-3' });
  assert.equal(bad.response.statusCode, 400, '非法 limit 应 400：' + bad.response.body);
});

await check('GET monitor 返回 200 且带 summary（缺 import 时这里会 500）', async () => {
  // 这条用例是回归钉：曾经 index.js 用了 summarize 却没从 monitor.js 导入，
  // /monitor 每次 500、前端 live 永远 undefined —— 队列行只剩一句「进行中」，
  // 画布也没有节点高亮，而 comfy_monitor 工具却一切正常。路由层必须有人真跑一次。
  const res = await call('/api/comfy-studio/monitor');
  assert.equal(res.response.statusCode, 200, '实际 ' + res.response.statusCode + '：' + res.response.body);
  assert.equal(typeof res.json.summary, 'string', 'summary 必须是字符串');
  assert.ok(['running', 'idle', 'offline', 'unknown'].includes(res.json.status), 'status 取值不合法：' + res.json.status);
  assert.ok(res.json.current !== undefined && res.json.current !== null, 'current 必须存在');
  assert.equal(typeof res.json.compact, 'string', 'compact 必须是字符串');
});

await check('补跑轮询器：连续 3 次传输失败即停表（注入假 client）', async () => {
  const TRACK_PID = 'host-smoke-track-' + process.pid;
  recordSubmit(STATE_DIR, { promptId: TRACK_PID, source: 'canvas', workflow: IMAGE_RUN_GRAPH, clientId: 'c3' });
  let attempts = 0;
  const tracker = createRunTracker({
    stateDir: STATE_DIR,
    intervalMs: 6,
    maxFailures: 3,
    fetchHistory: async () => { attempts += 1; throw new Error('ECONNREFUSED'); },
  });
  tracker.track(TRACK_PID);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(attempts, 3, '应恰好试 3 次，实际 ' + attempts);
  assert.deepEqual(tracker.active(), [], '失败 3 次后应停表');
  const back = readRun(STATE_DIR, TRACK_PID);
  // 行为变更（2026-11-19）：abandon 只代表「本进程不再盯这条」，不再改写 status。
  // 旧断言（queued → running）在长队列里会让 abandon 与周期对账互相拉扯：
  // 对账按 /queue 改回 queued、60 分钟超时又改回 running，面板长期显示「运行中」
  // 而任务其实还在排队。判「还在跑」是 /queue 的事，abandon 不该编造。
  assert.equal(back.status, 'queued', '放弃后保持原状态（既不编造 running，也不编造完成）');
  tracker.stopAll();
});

await check('补跑轮询器：拿到完成条目就合并并停止（不依赖 WebSocket clientId）', async () => {
  const TRACK_PID = 'host-smoke-track-ok-' + process.pid;
  recordSubmit(STATE_DIR, { promptId: TRACK_PID, source: 'recipe', recipe: 'h3-quality480', params: {}, workflow: VIDEO_RUN_GRAPH, clientId: 'c4' });
  let calls = 0;
  let done = 0;
  const tracker = createRunTracker({
    stateDir: STATE_DIR,
    intervalMs: 6,
    fetchHistory: async () => { calls += 1; return calls >= 2 ? VIDEO_HISTORY : undefined; },
    onDone: () => { done += 1; },
  });
  tracker.track(TRACK_PID);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(calls >= 2, 'calls=' + calls);
  assert.deepEqual(tracker.active(), [], '完成后应停表');
  const back = readRun(STATE_DIR, TRACK_PID);
  assert.equal(back.status, 'done');
  assert.deepEqual(back.outputs, VIDEO_HISTORY.outputs);
  assert.equal(done, 1, '完成后只回调一次（剪枝一次），实际 ' + done);
  tracker.stopAll();
});

console.log('\n清理临时目录：' + SANDBOX);
try {
  rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
} catch (error) {
  console.log('       临时目录留待系统清理：' + String(error.message));
}

const total = passed + failures.length;
console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过');
if (failures.length > 0) process.exitCode = 1;
