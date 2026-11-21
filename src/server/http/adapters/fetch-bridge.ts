/**
 * Fetch <-> Koa 桥（M3-a）。
 *
 * DSH 对外只给一条 Fetch 契约：connection.fetch.register({ path, methods, fetch })，
 * fetch 收到标准 Request、必须返回 Response。而插件里 33 条业务 handler 全是 node 形态
 * (req, res) + readBody / sendJson / stream.pipe。所以桥的方向是
 * Fetch -> 仿 node 请求 -> Koa -> 仿 node 响应 -> Fetch，而不是重写 handler。
 *
 * 与 index.js 的 toNodeRequest / CaptureResponse 保持同一套语义，两处差异是有意为之：
 *   1. 响应头支持多值（set-cookie）：index.js 的 String(value) 会把数组压成一行，
 *      浏览器会把两条 cookie 当成一条；
 *   2. 错误体在桥层兜底（业务层没接住的错误也必须是 JSON 500，不能变成裸 500 空响应）。
 *
 * 已知限制（M5 再处理）：
 *   - 流式退化为缓冲：响应字节在 settled() 收到 finish 之后一次性收口，读到的东西是
 *     完整的，但没有 SSE / chunked 的「边写边发」语义——首字节延迟 = 整个响应写完的
 *     时间，几十上百 MB 的 mp4 预览会整体驻留内存；
 *   - 长连接只能靠 abort 收口：handler 永不 end（SSE）时桥会一直挂到客户端 abort，
 *     接 SSE 之前必须先换成真正的 ReadableStream 出口；
 *   - 未做请求体上限：DSH 的 registry 用 requestBody: 'buffered'，上限由宿主的
 *     maxRequestBodyBytes 兜住，桥不重复计量。
 */
import { Buffer } from 'node:buffer';
import { Readable, Writable } from 'node:stream';

import type Koa from 'koa';

/** 仿 node 请求：handler 只用 method / url / headers / socket / 迭代 body 这几样。 */
interface NodeRequestLike extends Readable {
  method: string;
  url: string;
  headers: Record<string, string | string[]>;
  httpVersion: string;
  httpVersionMajor: number;
  httpVersionMinor: number;
  socket: { remoteAddress: string; encrypted: boolean };
}

interface HeaderEntry {
  /** 保留调用方传入的大小写（Fetch 的 Headers 自己会归一化 key，value 不受影响）。 */
  name: string;
  values: string[];
}

/**
 * 捕获式 node 响应：实现 handler 与 Koa 真正用到的那些成员。
 *
 * 与 index.js 的 CaptureResponse 不同，这里不挂 PassThrough：M3 不做流式，
 * 直接在内存里攒字节，settled() 等到 finish 后由 toResponse() 一次交出去
 * （图库要放的 mp4 是走 /api/comfy-studio/view 的流式分支，留给 M5）。
 */
class CaptureResponse extends Writable {
  statusCode = 200;
  statusMessage: string | undefined = undefined;

  #headers = new Map<string, HeaderEntry>();
  #headWritten = false;
  #chunks: Buffer[] = [];
  #bytes = 0;
  /**
   * 流式出口（M5）：非 null 时 _write 不再攒字节，而是直接交给 ReadableStream。
   * 默认 null —— 31 条既有路由仍走「攒完一次性交」的缓冲路径，行为零变化。
   */
  #sink: ((chunk: Buffer) => void) | null = null;
  /** 头部就绪（writeHead / 首次 write / end 任一）时结算：流式 Response 必须先拿到 status+headers。 */
  #headSignal: { resolve: (info: { status: number; headers: Headers; empty: boolean }) => void } | null = null;
  #headSettled = false;
  /** headReady 结算那一刻「有没有 body」的判断结果（流式调用方据此决定 null body）。 */
  #headEmpty = false;
  /**
   * Writable 默认 autoDestroy：正常 end() 之后 destroyed 也会变 true，
   * 所以不能用 destroyed 判断「客户端中途断开」——那会把所有正常响应都当成坏流。
   */
  #aborted = false;

  constructor() {
    super();
    // 客户端断开 / 上游写坏时 body 会被 destroy，没有 error 监听会变成 uncaughtException。
    this.on('error', () => {});
  }

  /** Koa 的 respond / onerror 都读这两个。 */
  get headersSent(): boolean {
    return this.#headWritten || this.writableEnded;
  }

  get finished(): boolean {
    return this.writableFinished;
  }

  /** 客户端中途断开：标记之后 toResponse() 不再交半截 body。 */
  get aborted(): boolean {
    return this.#aborted;
  }

  abort(): void {
    this.#aborted = true;
    this.destroy();
  }

  setHeader(name: string, value: string | number | readonly string[]): void {
    const key = String(name).toLowerCase();
    const values = Array.isArray(value) ? value.map((item) => String(item)) : [String(value)];
    this.#headers.set(key, { name: String(name), values });
  }

  appendHeader(name: string, value: string | number | readonly string[]): void {
    const key = String(name).toLowerCase();
    const values = Array.isArray(value) ? value.map((item) => String(item)) : [String(value)];
    const existing = this.#headers.get(key);
    if (existing === undefined) this.#headers.set(key, { name: String(name), values });
    else existing.values.push(...values);
  }

  getHeader(name: string): string | string[] | undefined {
    const entry = this.#headers.get(String(name).toLowerCase());
    if (entry === undefined) return undefined;
    return entry.values.length === 1 ? entry.values[0] : entry.values.slice();
  }

  getHeaders(): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    for (const [key, entry] of this.#headers) {
      out[key] = entry.values.length === 1 ? entry.values[0] : entry.values.slice();
    }
    return out;
  }

  getHeaderNames(): string[] {
    return [...this.#headers.keys()];
  }

  hasHeader(name: string): boolean {
    return this.#headers.has(String(name).toLowerCase());
  }

  removeHeader(name: string): void {
    this.#headers.delete(String(name).toLowerCase());
  }

  /** 支持 (status) / (status, headers) / (status, statusMessage, headers) 三种 node 形态。 */
  writeHead(status: number, ...rest: any[]): this {
    this.statusCode = status;
    this.#headWritten = true;
    // writeHead 是「状态与头已定」的唯一信号：流式响应可以在这之后立刻构造 Response。
    this.#settleHead(false);
    let headers: any;
    if (typeof rest[0] === 'string') {
      this.statusMessage = rest[0];
      headers = rest[1];
    } else {
      headers = rest[0];
    }
    if (headers !== undefined && headers !== null) {
      if (Array.isArray(headers)) {
        // node 也接受 [key, value, key, value] 的扁平数组
        for (let i = 0; i + 1 < headers.length; i += 2) {
          if (headers[i + 1] === undefined || headers[i + 1] === null) continue;
          this.setHeader(String(headers[i]), headers[i + 1]);
        }
      } else {
        for (const [key, value] of Object.entries(headers)) {
          if (value === undefined || value === null) continue;
          this.setHeader(key, value as string | number | string[]);
        }
      }
    }
    return this;
  }

  override _write(chunk: any, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    // decodeStrings 默认开启：chunk 是 Buffer 时 encoding 恒为 'buffer'，走上面那支。
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding as BufferEncoding);
    this.#bytes += buffer.length;
    if (this.#sink !== null) {
      // 流式：直接交给 ReadableStream，不在内存里再留一份（几十 MB 的 mp4 就是这么救回来的）。
      this.#settleHead(false);
      try {
        this.#sink(buffer);
      } catch {
        // 消费者的流已关闭（客户端断开）：写失败不该反过来把 handler 打挂。
      }
    } else {
      this.#chunks.push(buffer);
    }
    callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    // end() 时若还没有任何 body，headReady 也要结算，否则流式调用方会一直等。
    this.#settleHead(this.#bytes === 0);
    callback();
  }

  /** 已经收到的全部字节。 */
  bodyBuffer(): Buffer {
    return this.#bytes === 0 ? Buffer.alloc(0) : Buffer.concat(this.#chunks, this.#bytes);
  }

  /** node 形态的 JSON 响应：业务层没接住的错误也要是 { error }，不能是空响应。 */
  sendJson(status: number, body: unknown): void {
    const text = JSON.stringify(body);
    this.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text),
    });
    this.end(text);
  }

  /** status + headers 的 Fetch 形态（流式与缓冲两条路径共用，保证两条出口逐字同形）。 */
  toHeaders(): { status: number; headers: Headers } {
    const status = Number.isInteger(this.statusCode) && this.statusCode >= 200 && this.statusCode <= 599
      ? this.statusCode
      : 200;
    const headers = new Headers();
    for (const entry of this.#headers.values()) {
      for (const value of entry.values) headers.append(entry.name, value);
    }
    return { status, headers };
  }

  /**
   * 挂一个流式出口：之后的 write 直接推给 sink，不再驻留内存。
   *
   * 只能挂一次，且必须在 handler 写第一块之前挂（toStreamingFetchHandler 就是这么用的）。
   * 挂上之后 toResponse() 的缓冲 body 会是空的 —— 两条出口互斥，别混用。
   */
  attachLiveSink(sink: (chunk: Buffer) => void): void {
    this.#sink = sink;
  }

  /**
   * 等头部就绪：writeHead() / 第一次 _write() / end() 三者谁先到就按谁的算。
   * 流式 Response 必须在构造时给出 status 与 headers，所以这一步不能省。
   * end() 之前没有任何 body 时 `empty` 为 true，调用方据此返回 null body（204/空响应语义）。
   */
  headReady(): Promise<{ status: number; headers: Headers; empty: boolean }> {
    if (this.#headSettled) {
      const { status, headers } = this.toHeaders();
      return Promise.resolve({ status, headers, empty: this.#headEmpty });
    }
    return new Promise((resolve) => {
      this.#headSignal = { resolve };
    });
  }

  /** 内部：头部第一次有内容时结算 headReady；重复调用无副作用。 */
  #settleHead(empty: boolean): void {
    if (this.#headSettled) return;
    this.#headSettled = true;
    this.#headEmpty = empty;
    const signal = this.#headSignal;
    this.#headSignal = null;
    if (signal === null) return;
    const { status, headers } = this.toHeaders();
    signal.resolve({ status, headers, empty });
  }

  /** 把收到的 status / headers / bytes 收成 Fetch Response。 */
  toResponse(): Response {
    const status = Number.isInteger(this.statusCode) && this.statusCode >= 200 && this.statusCode <= 599
      ? this.statusCode
      : 200;
    const headers = new Headers();
    for (const entry of this.#headers.values()) {
      for (const value of entry.values) headers.append(entry.name, value);
    }
    // 断开后不能再把半截 body 交出去（正常 end 不算断开，见 #aborted 注释）。
    if (this.#aborted) return new Response(null, { status, headers });
    if (status === 204 || status === 304) return new Response(null, { status, headers });
    const body = this.bodyBuffer();
    if (body.length === 0) return new Response(null, { status, headers });
    return new Response(body, { status, headers });
  }
}

/** Fetch 的 Headers -> node 的单层 map；多值头（set-cookie）还原成数组。 */
function headersOf(headers: Headers): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  const getSetCookie = (headers as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === 'function') {
    const cookies = getSetCookie.call(headers);
    if (Array.isArray(cookies) && cookies.length > 0) out['set-cookie'] = cookies;
  }
  return out;
}

/**
 * 把 Fetch Request 还原成 handler 认识的 node 请求：
 * url 取 pathname + search（params() 只读 req.url），headers 摊平成普通对象
 * （crossSite 只读一个键，取值时两种形态都认），body 用 Readable.fromWeb 保持流式。
 * 空 body（GET 最常见）走 Readable.from([]) 立刻结束——不能等一个永远不来的流。
 */
function toNodeRequest(request: Request): NodeRequestLike {
  const url = new URL(request.url);
  const body = request.body === null ? Readable.from([]) : Readable.fromWeb(request.body as any);
  const req = body as unknown as NodeRequestLike;
  req.method = String(request.method ?? 'GET').toUpperCase();
  req.url = url.pathname + url.search;
  const headers = headersOf(request.headers);
  if (headers['host'] === undefined) {
    // Fetch 的 Headers 里没有 Host（那是 HTTP/1.1 传输层的头），但真实 node 请求一定有。
    // 业务用 Host 判断 loopback（handleTicket），缺了它会被当成空字符串而放行得更宽，
    // 所以按 URL 补回去，保持 node 语义。
    headers['host'] = url.host;
  }
  req.headers = headers;
  req.httpVersion = '1.1';
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  // 少数分支读 socket.remoteAddress 判断来源；Fetch 这一层只可能是本机宿主。
  req.socket = { remoteAddress: '127.0.0.1', encrypted: false };
  return req;
}

/** 等响应真的结束（end() 之后 finish 是异步 emit 的）。 */
function settled(res: CaptureResponse): Promise<void> {
  if (res.writableFinished || res.destroyed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = (): void => {
      res.removeListener('finish', done);
      res.removeListener('close', done);
      resolve();
    };
    res.once('finish', done);
    res.once('close', done);
  });
}

function writeErrorJson(res: CaptureResponse, error: unknown): void {
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded) res.end();
    return;
  }
  const record = (error ?? {}) as { status?: unknown; message?: unknown; report?: unknown };
  // 带数字 status 的业务错误沿用自己的 status（与 index.js 的 fail() 对齐），其余一律 500。
  const status = typeof record.status === 'number' && Number.isInteger(record.status) ? record.status : 500;
  const message = error instanceof Error ? error.message : String(error);
  const hasReport = error !== null && typeof error === 'object' && 'report' in error;
  res.sendJson(status, hasReport ? { error: message, report: record.report } : { error: message });
}

/**
 * 把一个 Koa app 适配成 connection.fetch 需要的 fetch 函数。
 *
 * @param app - createApp() 的产物（或任何 shape 相同的 Koa app）。
 * @returns (Request) => Promise<Response>
 */
export function toFetchHandler(app: Koa): (request: Request) => Promise<Response> {
  const handle = app.callback();
  return async (request: Request): Promise<Response> => {
    const res = new CaptureResponse();
    const req = toNodeRequest(request);
    // 浏览器中途关页面 / 拖进度：把 Fetch 的 abort 传导给 handler 的 res.on('close')。
    const signal = request.signal;
    const onAbort = (): void => {
      if (!res.writableEnded) res.abort();
    };
    if (signal !== undefined && typeof signal.addEventListener === 'function') {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      try {
        // koa 3 的 handleRequest 返回 Promise：await 它才知道中间件链已经结算。
        await handle(req as any, res as any);
      } catch (error) {
        writeErrorJson(res, error);
      }
      // 「什么都没写」才兜底 end；handler 已经 writeHead 过就交给它自己收口。
      if (!res.headersSent && !res.writableEnded && !res.destroyed) res.end();
      // abort 监听必须活到 settled() 之后才摘：长连接（SSE / 拖进度）的中间件链
      // 会先结算，收口全靠这根 abort —— 提前摘掉就是永久挂起。
      await settled(res);
      return res.toResponse();
    } finally {
      if (signal !== undefined && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

/**
 * 流式出口（M5-A）：给 SSE / 大文件预览用的 fetch handler。
 *
 * 与 toFetchHandler 的差别只有两处，其余（请求还原、错误兜底、abort 传导）完全复用：
 *   1. **不 await 中间件链**：SSE 的 handler 会一直挂在 while 循环里，await 它就是永久挂起；
 *   2. **不 await settled**：拿到头部就立刻返回 Response，body 是一个真正的 ReadableStream，
 *      之后 handler 每 write 一次，客户端就立刻收到一次（首字节延迟 = 第一次 write 的时间）。
 *
 * 头部就绪的判定在 CaptureResponse.headReady()：writeHead / 首次 write / end 谁先到算谁。
 * 若 15 秒内一个都没发生（handler 既不写头也不写体，属于 bug），退化成 204 空响应并 abort，
 * 让调用方拿到确定结果而不是挂死。
 */
export function toStreamingFetchHandler(app: Koa, options: { headTimeoutMs?: number } = {}): (request: Request) => Promise<Response> {
  const handle = app.callback();
  const headTimeoutMs = Number.isFinite(options.headTimeoutMs) && Number(options.headTimeoutMs) > 0
    ? Number(options.headTimeoutMs)
    : 15_000;

  return async (request: Request): Promise<Response> => {
    const res = new CaptureResponse();
    const req = toNodeRequest(request);

    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let closed = false;
    const closeOnce = (): void => {
      if (closed) return;
      closed = true;
      try { controller?.close(); } catch { /* 已被取消 */ }
    };

    const stream = new ReadableStream<Uint8Array>({
      start(inner) { controller = inner; },
      // 客户端断开：把取消传导给 handler，别让它在后台继续算。
      cancel() { if (!res.writableEnded) res.abort(); },
    });

    res.attachLiveSink((chunk: Buffer) => {
      if (closed || controller === null) return;
      try { controller.enqueue(new Uint8Array(chunk)); } catch { closed = true; }
    });
    res.once('finish', closeOnce);
    res.once('close', () => {
      if (res.writableFinished) { closeOnce(); return; }
      // 非正常结束（客户端断开 / abort）：让消费者感知流已坏，而不是收到一个「正常结束」的半截流。
      if (!closed) { closed = true; try { controller?.error(new Error('response aborted')); } catch { /* 已关闭 */ } }
    });

    const signal = request.signal;
    const onAbort = (): void => { if (!res.writableEnded) res.abort(); };
    if (signal !== undefined && typeof signal.addEventListener === 'function') {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    // 不 await：长连接 handler 的 Promise 要等连接结束才结算。
    void Promise.resolve(handle(req as any, res as any)).catch((error) => writeErrorJson(res, error));

    const timer = setTimeout(() => {
      if (res.writableEnded || res.destroyed) return;
      // handler 既不写头也不写体：给调用方一个确定结果，而不是让它挂到宇宙热寂。
      writeErrorJson(res, Object.assign(new Error('流式响应 ' + headTimeoutMs + 'ms 内没有写出任何头部'), { status: 504 }));
      if (!res.writableEnded) res.end();
    }, headTimeoutMs);
    timer.unref?.();

    try {
      const info = await res.headReady();
      // null-body status（204 / 304）连一个空流都不能给：Fetch 规范不允许这类状态带 body，
      // 构造 Response(stream, {status:204}) 会直接抛 Invalid response status code。
      // 这条与缓冲路径 toResponse 的判断保持同一份语义（那里也是先判 204/304 再取 body）。
      if (info.empty || info.status === 204 || info.status === 304) {
        closeOnce();
        return new Response(null, { status: info.status, headers: info.headers });
      }
      return new Response(stream, { status: info.status, headers: info.headers });
    } finally {
      clearTimeout(timer);
      // abort 监听在流关闭时摘：这里不能摘，否则长连接失去收口渠道。
      res.once('finish', () => {
        if (signal !== undefined && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
      });
    }
  };
}

export { CaptureResponse };