/**
 * SSE 客户端测试（M5：面板监控从轮询切到流）。
 *
 * 两层分开测：
 *   - parseSseFrames：纯函数，按 WHATWG 的 event stream 规范逐条覆盖（分块、半帧、心跳、CRLF）；
 *   - openMonitorStream：连接生命周期（首连失败降级 / 连上后断流重连 / close 后零请求）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseSseFrames, openMonitorStream } from '../../src/client/shared/sse.ts';

/* ---------------------------------------------------------------- 解析器 */

test('parseSseFrames：单帧、data 原样、默认 event=message', () => {
  const { frames, rest } = parseSseFrames('data: {"status":"ok"}\n\n');
  assert.equal(rest, '');
  assert.deepEqual(frames, [{ event: 'message', data: '{"status":"ok"}' }]);
});

test('parseSseFrames：半帧留在 rest 里，拼上下一次才成帧', () => {
  const first = parseSseFrames('data: {"a"');
  assert.equal(first.frames.length, 0);
  assert.equal(first.rest, 'data: {"a"');
  const second = parseSseFrames(first.rest + ':1}\n\n');
  assert.deepEqual(second.frames, [{ event: 'message', data: '{"a":1}' }]);
});

test('parseSseFrames：心跳注释不产生帧，也不污染 rest', () => {
  const { frames, rest } = parseSseFrames(': ping\n\n: keep-alive\n\n');
  assert.equal(frames.length, 0);
  assert.equal(rest, '');
});

test('parseSseFrames：event 名 + 多帧 + 只有 event 没有 data 不算帧', () => {
  const text = [
    'event: monitor',
    'data: {"n":1}',
    'data: {"n":2}',
    '',
    'event: empty',
    '',
    'event: monitor',
    'data: {"n":3}',
    '',
    '',
  ].join('\n');
  const { frames } = parseSseFrames(text);
  assert.equal(frames.length, 2, '只有 data 的块才是事件');
  assert.equal(frames[0].event, 'monitor');
  assert.equal(frames[0].data, '{"n":1}\n{"n":2}', '多行 data 按规范用 \n 拼接');
  assert.equal(frames[1].data, '{"n":3}');
});

test('parseSseFrames：CRLF / CR / LF 三种换行都能切', () => {
  for (const nl of ['\r\n\r\n', '\r\r', '\n\n']) {
    const { frames } = parseSseFrames('data: x' + nl);
    assert.equal(frames.length, 1, JSON.stringify(nl) + ' 应当能切出一帧');
    assert.equal(frames[0].data, 'x');
  }
});

test('parseSseFrames：值只去掉一个前导空格（规范原文）', () => {
  const { frames } = parseSseFrames('data:  two-spaces\n\n');
  assert.equal(frames[0].data, ' two-spaces');
});

/* ---------------------------------------------------------------- 连接 */

/** 造一个可控的 SSE 响应：先喂 chunks，再决定是否结束。 */
function streamResponse(chunks, { status = 200 } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
}

test('openMonitorStream：收到帧就回调，帧体是解析后的 JSON', async () => {
  const got = [];
  const handle = openMonitorStream({
    ticket: 't',
    fetchImpl: async () => streamResponse([
      'event: monitor\ndata: {"status":"idle","n":1}\n\n',
      'event: monitor\ndata: {"status":"busy","n":2}\n\n',
    ]),
    onFrame: (payload, event) => got.push({ payload, event }),
  });
  // 等流读完（readable 的 read 是微任务链，给两拍）
  await new Promise((resolve) => setTimeout(resolve, 30));
  handle.close();
  assert.equal(got.length, 2);
  assert.deepEqual(got[0].payload, { status: 'idle', n: 1 });
  assert.equal(got[0].event, 'monitor');
  assert.equal(got[1].payload.n, 2);
});

test('openMonitorStream：首连 401 → onUnavailable 一次，且不重试', async () => {
  let calls = 0;
  let unavailable = 0;
  const handle = openMonitorStream({
    ticket: 't',
    fetchImpl: async () => { calls += 1; return new Response('{}', { status: 401 }); },
    onFrame: () => { assert.fail('401 不该产生帧'); },
    onUnavailable: () => { unavailable += 1; },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  handle.close();
  assert.equal(unavailable, 1, '降级信号只能发一次');
  assert.equal(calls, 1, '首连失败后不许自己死循环重连');
});

test('openMonitorStream：连上后断流会自动重连（连上过一次才重试）', async () => {
  let calls = 0;
  const got = [];
  const handle = openMonitorStream({
    ticket: 't',
    retryDelaysMs: [10, 10],
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return streamResponse(['data: {"n":1}\n\n']);
      return streamResponse(['data: {"n":2}\n\n']);
    },
    onFrame: (payload) => got.push(payload),
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  handle.close();
  assert.ok(calls >= 2, '应当重连过，实际请求 ' + calls + ' 次');
  assert.ok(got.length >= 2, '两次连接都应收到帧：' + JSON.stringify(got));
});

test('openMonitorStream：close 之后不再发请求，也不再回调', async () => {
  let calls = 0;
  const got = [];
  const handle = openMonitorStream({
    ticket: 't',
    retryDelaysMs: [10],
    fetchImpl: async () => { calls += 1; return streamResponse(['data: {"n":1}\n\n']); },
    onFrame: (payload) => got.push(payload),
  });
  handle.close();
  const callsAtClose = calls;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(calls, callsAtClose, 'close 后不该再建连接');
  assert.equal(handle.state(), 'closed');
});

test('openMonitorStream：帧里非 JSON 的 data 被忽略，不炸整条流', async () => {
  const got = [];
  const handle = openMonitorStream({
    ticket: 't',
    fetchImpl: async () => streamResponse(['data: not-json\n\n', 'data: {"ok":true}\n\n']),
    onFrame: (payload) => got.push(payload),
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  handle.close();
  assert.deepEqual(got, [{ ok: true }]);
});
