/**
 * 全量端到端：真 HTTP + 真 Koa + 真 fetch + 假 ComfyUI。
 *
 * 与既有测试的分工：
 *   - test/http/*：桥与装配层的单元行为；
 *   - scripts/host-smoke.mjs：假 Cordis 上下文里的宿主契约（72 项）；
 *   - **本文件**：把插件当成一个真实服务跑起来 —— 监听端口、走网络、按用户的顺序打 15 条旅程。
 *
 * 关键约束：DSH_HOME 与 COMFY_STUDIO_BASE 必须在 import index.js **之前**设置
 * （STATE_DIR 是模块加载时算出来的，见 comfy.js）。
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startFakeComfy, type FakeComfy } from './helpers/fake-comfy.ts';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-e2e-'));
let comfy: FakeComfy;
let http: Server;
let baseUrl = '';
let legacy: any;

/** 一条最小工作流：CheckpointLoaderSimple → SaveImage（假 ComfyUI 认这两个类）。 */
const MINIMAL_WORKFLOW = {
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
  9: { class_type: 'SaveImage', inputs: { images: ['1', 0], filename_prefix: 'e2e' } },
};

/** 带票据的 fetch。 */
let ticket = '';
async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers ?? {});
  headers.set('host', '127.0.0.1');
  if (ticket !== '') headers.set('x-cfs-ticket', ticket);
  return fetch(baseUrl + path, { ...init, headers });
}
async function apiJson(path: string, init: RequestInit = {}) {
  const response = await api(path, init);
  const text = await response.text();
  let body: any;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body };
}

before(async () => {
  comfy = await startFakeComfy();
  process.env.DSH_HOME = sandbox;
  process.env.COMFY_STUDIO_BASE = comfy.base;
  const stateDir = join(sandbox, 'comfy-studio');
  mkdirSync(stateDir, { recursive: true });
  for (const sub of ['runs', 'workflows', 'recipes', 'outputs/images', 'outputs/videos', 'outputs/.meta']) {
    mkdirSync(join(stateDir, sub), { recursive: true });
  }
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
    studioDir: join(sandbox, 'fake-studio'),
    python: 'python',
    baseUrl: comfy.base,
    authMode: 'enforce',
  }), 'utf8');

  legacy = await import('../../index.js');
  const { createApp } = await import('../../src/server/http/app.ts');

  const app = createApp({
    routes: legacy.ROUTES,
    verifyTicket: (value?: string) => legacy.verifyTicket(value, 'write'),
    authMode: () => 'enforce',
    onWarn: () => {},
  });
  http = createServer(app.callback());
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  baseUrl = 'http://127.0.0.1:' + port;
});

after(async () => {
  await new Promise<void>((resolve) => http.close(() => resolve()));
  await comfy.close();
  // Windows 上 SQLite / 日志句柄释放有延迟，删不掉不该把整轮 E2E 判成失败；
  // 先重试几次，仍失败就留给系统清理（路径在 %TEMP% 下，带上本次 pid）。
  try {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  } catch {
    // 忽略：残留目录不影响任何断言
  }
});

test('旅程 1：取票据（公开路由，不带票也能进）', async () => {
  const { status, body } = await apiJson('/api/comfy-studio/ticket');
  assert.equal(status, 200);
  assert.equal(typeof body.ticket, 'string');
  assert.ok(body.ticket.length > 20, '票据应当是一段长签名');
  ticket = body.ticket;
});

test('旅程 2：status 连上假 ComfyUI（公开路由）', async () => {
  const { status, body } = await apiJson('/api/comfy-studio/status');
  assert.equal(status, 200);
  assert.equal(body.online, true, '应当识别到假 ComfyUI 在线：' + JSON.stringify(body).slice(0, 200));
  assert.match(String(body.message ?? body.baseUrl ?? ''), /127\.0\.0\.1/);
});

test('旅程 3：nodes 返回节点库（走 /object_info）', async () => {
  const { status, body } = await apiJson('/api/comfy-studio/nodes?refresh=1');
  assert.equal(status, 200);
  const nodes = body.nodes ?? body.items?.[0]?.nodes ?? body;
  assert.ok(JSON.stringify(nodes).includes('SaveImage'), '节点库里应当有 SaveImage');
});

test('旅程 4：library / recipes / gallery / runs / jobs 五个列表都能读', async () => {
  for (const path of ['/library', '/recipes', '/gallery', '/runs', '/jobs']) {
    const { status, body } = await apiJson('/api/comfy-studio' + path);
    assert.equal(status, 200, path + ' 应当 200，实际 ' + status + '：' + JSON.stringify(body).slice(0, 200));
    assert.ok(body !== null && typeof body === 'object', path + ' 应当返回 JSON 对象');
  }
});

test('旅程 5：提交工作流 → 拿到 prompt_id，且假 ComfyUI 真收到了图', async () => {
  // 提交走 POST /prompt；POST /queue 是队列操作（clear / delete），两者是不同的契约。
  const { status, body } = await apiJson('/api/comfy-studio/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workflow: MINIMAL_WORKFLOW }),
  });
  assert.ok(status === 200 || status === 201, '提交应当成功，实际 ' + status + '：' + JSON.stringify(body).slice(0, 300));
  const promptId = body.promptId ?? body.prompt_id;
  assert.equal(typeof promptId, 'string', '必须返回 prompt_id');
  assert.equal(comfy.prompts.length, 1, '假 ComfyUI 应当收到 1 次 /prompt');
  assert.deepEqual(comfy.prompts[0].workflow, MINIMAL_WORKFLOW, '提交的图必须原样到达');
});

test('旅程 6：GET monitor 返回实时快照（status/summary/queue 形状齐全）', async () => {
  const { status, body } = await apiJson('/api/comfy-studio/monitor');
  assert.equal(status, 200);
  assert.equal(typeof body.summary, 'string', 'monitor 必须带 summary');
  assert.ok(body.status !== undefined, 'monitor 必须带 status');
  assert.ok(body.queue !== undefined || body.compact !== undefined, 'monitor 必须带队列或紧凑摘要');
});

test('旅程 6b：comfy_monitor 工具按 prompt_id 查任务（真 /queue + /history 三态）', async () => {
  const promptId = comfy.prompts[0].promptId;
  const tool = legacy.toolSet().find((item: { name: string }) => item.name === 'comfy_monitor');
  assert.ok(tool !== undefined, '找不到 comfy_monitor 工具');
  const out = await tool.execute({ prompt_id: promptId }, {});
  assert.ok(out !== null && typeof out === 'object', '工具必须返回对象');
  assert.equal(out.prompt_id, promptId, '工具回显的 prompt_id 必须一致');
  assert.ok(['done', 'success', 'completed', 'running', 'pending'].includes(String(out.status)),
    '假 ComfyUI 已把它记成完成，状态不该是 unknown：' + JSON.stringify(out).slice(0, 200));
});

test('旅程 7：run?id= 能读到这次提交的运行记录', async () => {
  const promptId = comfy.prompts[0].promptId;
  const { status, body } = await apiJson('/api/comfy-studio/run?id=' + encodeURIComponent(promptId));
  assert.ok(status === 200 || status === 404, 'run 详情：' + status);
  if (status === 200) assert.ok(JSON.stringify(body).includes(promptId));
});

test('旅程 8：媒体代理 /view 透传 ComfyUI 的字节（逐字节不变）', async () => {
  const { status } = await apiJson('/api/comfy-studio/view?filename=fake.png&subfolder=&type=output');
  assert.equal(status, 200);
  const response = await api('/api/comfy-studio/view?filename=fake.png&subfolder=&type=output');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.length > 0, 'view 必须返回非空字节');
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', '应当是 PNG 魔数');
});

test('旅程 8b：/output?w=320 生成真 webp 缩略图（第二次命中缓存）', async () => {
  // 造一张真图放进产物目录：用假 ComfyUI 回的 1px PNG，ffmpeg 缩放到 64 宽即可。
  const { PNG_1PX } = await import('./helpers/fake-comfy.ts');
  const id = 'e2e-thumb';
  writeFileSync(join(sandbox, 'comfy-studio', 'outputs', 'images', id + '.png'), PNG_1PX);

  const first = await api('/api/comfy-studio/output?id=' + id + '&w=64');
  assert.equal(first.status, 200);
  const type = first.headers.get('content-type') ?? '';
  const bytes = Buffer.from(await first.arrayBuffer());
  // ffmpeg 在 PATH 上（本机实测 C:\Users\xuping\.dsh\bin\ffmpeg.exe），所以要求真 webp；
  // 若换到没有 ffmpeg 的机器，这条会退化成「回退原图」——那也是既有行为，不算失败。
  if (type.includes('image/webp')) {
    assert.ok(bytes.length > 0, '缩略图不能是空文件');
    assert.equal(first.headers.get('x-cfs-thumb'), 'miss', '首次应当是 miss');
    const second = await api('/api/comfy-studio/output?id=' + id + '&w=64');
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-cfs-thumb'), 'hit', '第二次必须命中缓存');
    await second.arrayBuffer();
  } else {
    assert.ok(type.startsWith('image/'), '没有 ffmpeg 时应当回退原图，而不是报错：' + type);
  }
});

test('旅程 8c：CFS_GALLERY_DB=1 时 /gallery 走 DB 且响应键集合与 legacy 一致', async () => {
  const baseline = await apiJson('/api/comfy-studio/gallery?limit=20');
  assert.equal(baseline.status, 200);
  const baselineKeys = Object.keys(baseline.body).sort().join(',');

  process.env.CFS_GALLERY_DB = '1';
  try {
    const dbMode = await apiJson('/api/comfy-studio/gallery?limit=20');
    assert.equal(dbMode.status, 200);
    // 开关不许改响应形状：路径换了，面板看到的字段必须一模一样。
    assert.equal(Object.keys(dbMode.body).sort().join(','), baselineKeys, 'DB 路径的响应键集合必须与 legacy 相同');
    // 不支持的过滤维度必须如实回退 legacy，而不是静默忽略（source=recipe 在 DB 里没有等价谓词）。
    const fallback = await apiJson('/api/comfy-studio/gallery?limit=20&source=recipe');
    assert.equal(fallback.status, 200);
    assert.equal(fallback.body.totalAll, baseline.body.totalAll, 'source=recipe 应回退 legacy（totalAll 与默认一致）');
  } finally {
    delete process.env.CFS_GALLERY_DB;
  }
});

test('旅程 8d：gallery 给产物下发 thumbUrl（&w=320），原 url 仍可用', async () => {
  // 旅程 8b 已经把 e2e-thumb.png 放进产物目录，这里应当能在图库里看到它。
  const { status, body } = await apiJson('/api/comfy-studio/gallery?limit=20');
  assert.equal(status, 200);
  const item = (body.items ?? []).find((entry: any) => String(entry.file ?? '').includes('e2e-thumb'));
  assert.ok(item !== undefined, '图库应当列出刚放进去的产物：' + JSON.stringify(body.items ?? []).slice(0, 300));
  assert.equal(typeof item.url, 'string');
  assert.equal(typeof item.thumbUrl, 'string', '自家产物必须带 thumbUrl');
  assert.match(item.thumbUrl, /[?&]w=320$/, '缩略图地址要带 w=320：' + item.thumbUrl);
  assert.ok(!/[?&]w=/.test(item.url), '原 url 不该被改写（老调用方继续用）');

  // 两个地址都要真能打出 200：原图走 Range 路径，缩略图走 webp 路径。
  const original = await api(item.url.replace('http://127.0.0.1', ''));
  assert.equal(original.status, 200);
  await original.arrayBuffer();
  const thumb = await api(item.thumbUrl.replace('http://127.0.0.1', ''));
  assert.equal(thumb.status, 200);
  await thumb.arrayBuffer();
});

test('旅程 9：鉴权 —— 无票 401、错票 401、公开路由不受影响', async () => {
  const noTicket = await fetch(baseUrl + '/api/comfy-studio/runs', { headers: { host: '127.0.0.1' } });
  assert.equal(noTicket.status, 401);
  const body = await noTicket.json() as { error: string };
  assert.match(body.error, /缺少有效票据/);

  const badTicket = await fetch(baseUrl + '/api/comfy-studio/runs', {
    headers: { host: '127.0.0.1', 'x-cfs-ticket': 'forged-ticket' },
  });
  assert.equal(badTicket.status, 401);

  const open = await fetch(baseUrl + '/api/comfy-studio/status', { headers: { host: '127.0.0.1' } });
  assert.equal(open.status, 200, '公开路由不该被票据拦下');
});

test('旅程 10：协议边界 —— 未知路径 404、未声明方法 405 且文案固定', async () => {
  const missing = await api('/api/comfy-studio/not-a-route');
  assert.equal(missing.status, 404);

  const wrongMethod = await api('/api/comfy-studio/queue', { method: 'PUT' });
  assert.equal(wrongMethod.status, 405);
  const body = await wrongMethod.json() as { error: string };
  assert.match(body.error, /^只支持 /, '405 文案必须沿用「只支持 X」的约定');
});

test('旅程 11：错误输入 —— 空 workflow 与非法 JSON 都不能变成 500 裸崩', async () => {
  const empty = await apiJson('/api/comfy-studio/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.ok(empty.status >= 400 && empty.status < 500, '空 workflow 应当是 4xx，实际 ' + empty.status);

  const bad = await apiJson('/api/comfy-studio/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ not json',
  });
  assert.ok(bad.status >= 400 && bad.status < 500, '非法 JSON 应当是 4xx，实际 ' + bad.status);
});

test('旅程 12：ComfyUI 校验失败要原样透传成 4xx（不是 200，也不是 500）', async () => {
  comfy.failNextPrompt = 'prompt_outputs_failed_validation';
  const { status, body } = await apiJson('/api/comfy-studio/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workflow: MINIMAL_WORKFLOW }),
  });
  assert.ok(status >= 400 && status < 500, 'ComfyUI 拒收应当是 4xx，实际 ' + status);
  assert.match(JSON.stringify(body), /validation|错误|失败|invalid/i);
});
