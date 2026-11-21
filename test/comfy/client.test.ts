/**
 * src/server/comfy/client.ts 的行为契约（M3-c）。
 *
 * 不起真实 ComfyUI：每个用例都用 node:http 在 127.0.0.1:0 起一个假 8188，
 * 拿随机端口，断言请求行、请求体与返回形状。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

import { ComfyClientError, createComfyClient } from '../../src/server/comfy/client.ts';

interface Recorded {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

type Handler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => void | Promise<void>;

interface Fake {
  baseUrl: string;
  requests: Recorded[];
  close(): Promise<void>;
}

async function startFake(handler: Handler): Promise<Fake> {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      requests.push({ method: req.method ?? 'GET', url: req.url ?? '', headers: req.headers, body });
      void Promise.resolve(handler(req, res, body)).catch(() => { /* 用例已结束，忽略 */ });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object', '假 server 必须拿到端口');
  return {
    baseUrl: 'http://127.0.0.1:' + String(address.port),
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) });
  res.end(text);
}

interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  content: Buffer;
}

/** 只够读懂 fetch 发出的 multipart/form-data：按 boundary 切开，逐段取 Content-Disposition。 */
function parseMultipart(raw: Buffer, contentType: string): MultipartPart[] {
  const matched = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (matched?.[1] ?? matched?.[2] ?? '').trim();
  assert.notEqual(boundary, '', 'multipart 必须带 boundary');
  const marker = Buffer.from('--' + boundary);
  const parts: MultipartPart[] = [];
  let cursor = raw.indexOf(marker);
  while (cursor >= 0) {
    const afterMarker = cursor + marker.length;
    if (raw.subarray(afterMarker, afterMarker + 2).toString('latin1') === '--') break;
    const headerEnd = raw.indexOf('\r\n\r\n', afterMarker);
    if (headerEnd < 0) break;
    const headerText = raw.subarray(afterMarker + 2, headerEnd).toString('utf8');
    const nextMarker = raw.indexOf(marker, headerEnd + 4);
    if (nextMarker < 0) break;
    const content = raw.subarray(headerEnd + 4, Math.max(headerEnd + 4, nextMarker - 2));
    const name = /name="([^"]*)"/i.exec(headerText)?.[1] ?? '';
    const filename = /filename="([^"]*)"/i.exec(headerText)?.[1];
    const partType = /content-type:\s*([^\r\n]+)/i.exec(headerText)?.[1]?.trim();
    parts.push({ name, filename, contentType: partType, content });
    cursor = nextMarker;
  }
  return parts;
}

test('getObjectInfo：GET /object_info，200 JSON 原样返回', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, { KSampler: { input: { required: {} } } }));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });
  const info = await client.getObjectInfo();

  assert.deepEqual(info, { KSampler: { input: { required: {} } } });
  assert.equal(fake.requests.length, 1);
  assert.equal(fake.requests[0].method, 'GET');
  assert.equal(fake.requests[0].url, '/object_info');
});

test('非 2xx：抛 ComfyClientError，保留 status、path 与响应片段', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 404, {
    error: { type: 'prompt_not_found', message: 'no such prompt' },
  }));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });
  await assert.rejects(client.getHistory('missing-id'), (error: unknown) => {
    assert.ok(error instanceof ComfyClientError, '必须是 ComfyClientError');
    assert.equal(error.status, 404);
    assert.equal(error.path, '/history/missing-id');
    assert.deepEqual(error.body, { error: { type: 'prompt_not_found', message: 'no such prompt' } });
    assert.match(error.message, /HTTP 404/);
    assert.match(error.message, /no such prompt/);
    return true;
  });
});

test('超时：抛 status 504 且 timedOut 为 true', async (t) => {
  const fake = await startFake((_req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) sendJson(res, 200, {});
    }, 400);
  });
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl, timeoutMs: 60 });
  const started = Date.now();
  await assert.rejects(client.getQueue(), (error: unknown) => {
    assert.ok(error instanceof ComfyClientError);
    assert.equal(error.status, 504);
    assert.equal(error.timedOut, true);
    assert.equal(error.path, '/queue');
    return true;
  });
  assert.ok(Date.now() - started < 350, '超时必须按 timeoutMs 提前结束');
});

test('cancel：排队中的删任务、运行中的发中断、都不在则 none', async (t) => {
  const queue = {
    queue_running: [[0, 'run-1', {}, {}, []]],
    queue_pending: [[1, 'wait-1', {}, {}, []]],
  };
  const fake = await startFake((req, res) => {
    if (req.method === 'GET' && req.url === '/queue') return sendJson(res, 200, queue);
    return sendJson(res, 200, {});
  });
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });

  assert.deepEqual(await client.cancel('wait-1'), { action: 'dequeued', promptId: 'wait-1' });
  const deleted = fake.requests.find((r) => r.method === 'POST' && r.url === '/queue');
  assert.ok(deleted, '排队任务必须走 POST /queue');
  assert.deepEqual(JSON.parse(deleted.body.toString('utf8')), { delete: ['wait-1'] });

  assert.deepEqual(await client.cancel('run-1'), { action: 'interrupted', promptId: 'run-1' });
  const interrupted = fake.requests.find((r) => r.method === 'POST' && r.url === '/interrupt');
  assert.ok(interrupted, '运行中的任务必须走 POST /interrupt');
  assert.deepEqual(JSON.parse(interrupted.body.toString('utf8')), { prompt_id: 'run-1' });

  assert.deepEqual(await client.cancel('gone'), { action: 'none', promptId: 'gone' });
  assert.equal(fake.requests.filter((r) => r.method === 'POST').length, 2, '未知任务不得发任何写请求');
});

test('upload：multipart 带 image 文件与 overwrite=true', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, { name: 'a.png', subfolder: '', type: 'input' }));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const result = await client.upload('a.png', 'image/png', bytes);

  assert.deepEqual(result, { name: 'a.png', subfolder: '', type: 'input' });
  const request = fake.requests[0];
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/upload/image');
  const contentType = String(request.headers['content-type'] ?? '');
  assert.match(contentType, /^multipart\/form-data; boundary=/);

  const parts = parseMultipart(request.body, contentType);
  const image = parts.find((part) => part.name === 'image');
  assert.ok(image, '必须带 name="image" 的文件段');
  assert.equal(image.filename, 'a.png');
  assert.equal(image.contentType, 'image/png');
  assert.deepEqual([...image.content], [...bytes], '文件字节必须原样上传');
  const overwrite = parts.find((part) => part.name === 'overwrite');
  assert.equal(overwrite?.content.toString('utf8'), 'true');
});

test('viewUrl：拼接 filename/subfolder/type 并按 URL 编码', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, {}));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl + '/' });
  const url = client.viewUrl({ filename: '预览 图.png', subfolder: 'a b/子目录' });

  assert.ok(url.startsWith(fake.baseUrl + '/view?'), '尾斜杠必须归一化：' + url);
  assert.ok(!url.includes(' '), '未编码的空格会把 URL 拆断：' + url);
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/view');
  assert.equal(parsed.searchParams.get('filename'), '预览 图.png');
  assert.equal(parsed.searchParams.get('subfolder'), 'a b/子目录');
  assert.equal(parsed.searchParams.get('type'), 'output');
  assert.equal(fake.requests.length, 0, 'viewUrl 只拼字符串，不发请求');
});

test('postPrompt：POST /prompt 带 prompt 与 client_id，返回 promptId', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, { prompt_id: 'p-1', number: 7, node_errors: {} }));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl, clientId: 'cid-test' });
  const workflow = { '1': { class_type: 'KSampler', inputs: { seed: 1 } } };
  const result = await client.postPrompt(workflow);

  assert.deepEqual(result, { promptId: 'p-1', number: 7, nodeErrors: {} });
  assert.equal(fake.requests[0].method, 'POST');
  assert.equal(fake.requests[0].url, '/prompt');
  const payload = JSON.parse(fake.requests[0].body.toString('utf8'));
  assert.equal(payload.client_id, 'cid-test');
  assert.deepEqual(payload.prompt, workflow);
  assert.equal(payload.prompt_id, undefined);
});

test('postPrompt：响应里没有 prompt_id 就抛错，不返回半条结果', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, { number: 1 }));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });
  await assert.rejects(client.postPrompt({ '1': { class_type: 'X', inputs: {} } }), (error: unknown) => {
    assert.ok(error instanceof ComfyClientError);
    assert.match(error.message, /prompt_id/);
    return true;
  });
});

test('free：POST /free body 为 unload_models+free_memory', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, {}));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });
  await client.free();

  const request = fake.requests[0];
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/free');
  assert.deepEqual(JSON.parse(request.body.toString('utf8')), { unload_models: true, free_memory: true });
});

test('凭据头：apiKey 走 Bearer，token 走 x-dsh-comfy-token', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, {}));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl, apiKey: 'secret-key', token: 'host-token-1' });
  await client.getQueue();

  assert.equal(fake.requests[0].headers.authorization, 'Bearer secret-key');
  assert.equal(fake.requests[0].headers['x-dsh-comfy-token'], 'host-token-1');
});

test('getHistory：200 但历史里没有这个 prompt 时返回 undefined', async (t) => {
  const fake = await startFake((_req, res) => sendJson(res, 200, {}));
  t.after(() => fake.close());

  const client = createComfyClient({ baseUrl: fake.baseUrl });
  assert.equal(await client.getHistory('nope'), undefined);
});
