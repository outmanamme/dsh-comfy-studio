/**
 * 假 ComfyUI（E2E 用）：真 HTTP 服务，只实现插件真正会打的那几个端点。
 *
 * 为什么不是 mock 函数：端到端测试要验的是「真 HTTP + 真 Koa + 真 fetch」这条链路，
 * 把 ComfyUI 这一端换成 mock 就等于只测了一半。这里的服务会真的收请求、真的回 JSON，
 * 端口随机、只监听 127.0.0.1，跑完 close。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface FakePromptRecord {
  promptId: string;
  workflow: unknown;
  clientId?: string;
}

export interface FakeComfy {
  base: string;
  /** 收到过的 /prompt 提交（按顺序），供断言。 */
  prompts: FakePromptRecord[];
  /** 最近一次 /free 是否被调用。 */
  freed: number;
  /** 让 /prompt 返回指定错误（模拟校验失败）。 */
  failNextPrompt?: string;
  close(): Promise<void>;
}

/** 一份最小可用的 /object_info：两个节点，够拼一条 SaveImage 链路。 */
const OBJECT_INFO = {
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [['model.safetensors']] } },
    output: ['MODEL', 'CLIP', 'VAE'],
    output_name: ['MODEL', 'CLIP', 'VAE'],
    name: 'CheckpointLoaderSimple',
    category: 'loaders',
    output_node: false,
  },
  SaveImage: {
    // 真实 object_info 的形状：STRING 类型 + options 对象；写成 ['ComfyUI'] 会被校验器
    // 当成「未知类型、需要连线」（第一次跑 E2E 就是这么红的）。
    input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } },
    output: [],
    output_name: [],
    name: 'SaveImage',
    category: 'image',
    output_node: true,
  },
};

/** 1x1 PNG：/view 的响应体（缩略图与媒体代理都能吃）。 */
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakeComfy(): Promise<FakeComfy> {
  const prompts: FakePromptRecord[] = [];
  const history: Record<string, unknown> = {};
  const queue = { queue_running: [] as unknown[], queue_pending: [] as unknown[] };
  let counter = 0;
  let freed = 0;
  const state: { failNextPrompt?: string } = {};

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (path === '/system_stats') {
      json(res, 200, {
        system: { comfyui_version: '0.0.0-fake', python_version: '3.12.0' },
        devices: [{ name: 'FAKE GPU', type: 'cuda', vram_total: 12 * 1024 ** 3, vram_free: 8 * 1024 ** 3 }],
      });
      return;
    }
    if (path === '/queue' && req.method === 'GET') {
      json(res, 200, queue);
      return;
    }
    if (path === '/queue' && (req.method === 'POST' || req.method === 'DELETE')) {
      // 清队列 / 删条目：都当成成功，队列清空。
      queue.queue_pending.length = 0;
      json(res, 200, {});
      return;
    }
    if (path === '/interrupt') {
      json(res, 200, {});
      return;
    }
    if (path === '/free') {
      freed += 1;
      json(res, 200, {});
      return;
    }
    if (path === '/object_info') {
      json(res, 200, OBJECT_INFO);
      return;
    }
    if (path === '/prompt' && req.method === 'POST') {
      const text = await readBody(req);
      if (state.failNextPrompt !== undefined) {
        const detail = state.failNextPrompt;
        state.failNextPrompt = undefined;
        json(res, 400, { error: { message: detail, type: 'invalid_prompt' }, node_errors: {} });
        return;
      }
      let parsed: { prompt?: unknown; client_id?: string } = {};
      try { parsed = JSON.parse(text); } catch { /* 非法 JSON 由下面统一报错 */ }
      counter += 1;
      const promptId = 'fake-' + String(counter).padStart(4, '0');
      prompts.push({ promptId, workflow: parsed.prompt, clientId: parsed.client_id });
      // 让 /history 立刻有一条已完成记录：模拟「提交即完成」，E2E 不用等轮询。
      history[promptId] = {
        prompt: [counter, promptId, parsed.prompt, {}, []],
        outputs: {
          '9': { images: [{ filename: 'fake_' + promptId + '.png', subfolder: '', type: 'output' }] },
        },
        status: { status_str: 'success', completed: true, messages: [] },
      };
      json(res, 200, { prompt_id: promptId, number: counter, node_errors: {} });
      return;
    }
    if (path.startsWith('/history/')) {
      const id = path.slice('/history/'.length);
      const entry = history[id];
      if (entry === undefined) json(res, 200, {});
      else json(res, 200, { [id]: entry });
      return;
    }
    if (path === '/history') {
      json(res, 200, history);
      return;
    }
    if (path === '/view') {
      // 媒体代理走这条：回一张真 PNG，断言「字节没被改」时用得到。
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_1PX.length });
      res.end(PNG_1PX);
      return;
    }
    if (path === '/upload/image') {
      // 只证明「收下了」；真实落盘不在 E2E 范围。
      await readBody(req);
      json(res, 200, { name: 'uploaded.png', subfolder: '', type: 'input' });
      return;
    }
    json(res, 404, { error: { message: 'fake comfy: unknown path ' + path, type: 'not_found' } });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    base: 'http://127.0.0.1:' + port,
    prompts,
    get freed() { return freed; },
    get failNextPrompt() { return state.failNextPrompt; },
    set failNextPrompt(value: string | undefined) { state.failNextPrompt = value; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export { OBJECT_INFO, PNG_1PX };
