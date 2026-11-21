/**
 * 类型化的 ComfyUI（8188）HTTP 客户端 —— M3-c 传输层。
 *
 * 范围：只做「对 8188 的调用」。进程发现（discoverBase）、启动 / 停止 / 换载编排
 * （startStudio / releaseStudio / freeVram）与队列轮询语义（pollHistory /
 * queuePosition / waitForPrompt / resolvePromptStatus）仍留在 comfy.js，M4/M5 再迁。
 *
 * 与 comfy.js makeClient（约 896 行起）的行为对应：
 *   getObjectInfo  ← client.objectInfo()      GET  /object_info
 *   getQueue       ← client.queue()           GET  /queue
 *   getHistory     ← client.history(id)       GET  /history/{id}（缺条目返回 undefined）
 *   postPrompt     ← client.submit(wf, opts)  POST /prompt（client_id / prompt_id / front 同义）
 *   cancel         ← client.cancel(id)        pending→POST /queue{delete}；running→POST /interrupt
 *   viewUrl        ← client.view(query) 的 URL 部分（本层只拼字符串，不发请求）
 *   upload         ← client.upload(...)       POST /upload/image（multipart，overwrite=true）
 *   free           ← comfy.js 换载里的 POST /free {unload_models, free_memory}
 *
 * 与 makeClient 的差异只有两点，都是为了可测：
 *   1. fetch 可注入（fetchImpl），测试用 node:http 假 server，不碰真 ComfyUI；
 *   2. 超时 / 连接失败 / 非 2xx 统一抛 ComfyClientError，带 status / path / body / text，
 *      不再有 ComfyError（那个类型属于业务层，留在 comfy.js）。
 */
/** 一条队列 / 历史记录的宽松形状：ComfyUI 的字段会随版本增加，别锁死。 */
export type JsonRecord = Record<string, unknown>;

/** API 格式的工作流：节点 id → {class_type, inputs}。 */
export type ComfyWorkflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

/** /queue 的元素：<number, promptId, prompt, extra, outputs>，promptId 在索引 1。 */
export type QueueItem = unknown[];

export interface ComfyQueue {
  queue_running: QueueItem[];
  queue_pending: QueueItem[];
}

export interface HistoryEntry {
  status?: JsonRecord;
  outputs?: Record<string, JsonRecord>;
  [key: string]: unknown;
}

export interface PromptSubmitOptions {
  clientId?: string;
  /** 与 comfy.js submit 的 options.promptId 同义：固定本次 prompt_id。 */
  promptId?: string;
  front?: boolean;
}

export interface PromptSubmitResult {
  promptId: string;
  number: number;
  nodeErrors: Record<string, JsonRecord>;
}

export type CancelAction = 'dequeued' | 'interrupted' | 'none';

export interface CancelResult {
  action: CancelAction;
  promptId: string;
}

export interface ViewQuery {
  filename: string;
  subfolder?: string;
  type?: string;
}

export interface UploadResult {
  name?: string;
  subfolder?: string;
  type?: string;
  [key: string]: unknown;
}

export interface ComfyClientOptions {
  baseUrl: string;
  /** 8188 开了 --api-key 时的 Bearer 凭据。 */
  apiKey?: string;
  /** dsh_guard 的 x-dsh-comfy-token；缺了它守卫一生效连 DSH 自己的提交都会被 403。 */
  token?: string;
  /** 单次请求超时，默认 30s（上传 / view 由调用方单独放宽）。 */
  timeoutMs?: number;
  /** /prompt 的 client_id 默认值；监控按它单播，M5 迁移时应显式传 comfy.js 的 STUDIO_CLIENT_ID。 */
  clientId?: string;
  fetchImpl?: typeof fetch;
}

export interface ComfyClient {
  readonly baseUrl: string;
  getObjectInfo(): Promise<JsonRecord>;
  getQueue(): Promise<ComfyQueue>;
  getHistory(promptId: string): Promise<HistoryEntry | undefined>;
  postPrompt(workflow: ComfyWorkflow, options?: PromptSubmitOptions): Promise<PromptSubmitResult>;
  cancel(promptId: string): Promise<CancelResult>;
  viewUrl(query: ViewQuery): string;
  upload(filename: string, contentType: string, bytes: Uint8Array | ArrayBuffer): Promise<UploadResult>;
  free(): Promise<JsonRecord | undefined>;
}

interface ComfyClientErrorOptions {
  status: number;
  path: string;
  body?: unknown;
  text?: string;
  timedOut?: boolean;
  cause?: unknown;
}

/** 传输层错误：status 既可能是真实 HTTP 码，也可能是合成的 502（连不上）/ 504（超时）。 */
export class ComfyClientError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: unknown;
  readonly text: string;
  readonly timedOut: boolean;

  constructor(message: string, options: ComfyClientErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ComfyClientError';
    this.status = options.status;
    this.path = options.path;
    this.body = options.body;
    this.text = options.text ?? '';
    this.timedOut = options.timedOut === true;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;
const ERROR_TEXT_LIMIT = 300;

function normalizeBaseUrl(baseUrl: string): string {
  return String(baseUrl ?? '').replace(/\/+$/, '');
}

function isAbortError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 从 ComfyUI 的错误体里挑一句能看的原因：{error:{message|type}}，否则截响应文本。 */
function describeFailure(body: unknown, text: string): string {
  const error = (body as { error?: { message?: unknown; type?: unknown } } | null)?.error;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (message !== '') return message;
  const type = typeof error?.type === 'string' ? error.type : '';
  if (type !== '') return type;
  return text === '' ? '' : text.slice(0, ERROR_TEXT_LIMIT);
}

function parseJsonIfPossible(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 拼 /view 的绝对 URL：文件名里带空格 / 中文 / 子目录斜杠都必须编码。 */
export function buildViewUrl(baseUrl: string, query: ViewQuery): string {
  const params = new URLSearchParams({
    filename: String(query.filename ?? ''),
    subfolder: String(query.subfolder ?? ''),
    type: String(query.type ?? 'output'),
  });
  return normalizeBaseUrl(baseUrl) + '/view?' + params.toString();
}

export function createComfyClient(options: ComfyClientOptions): ComfyClient {
  const root = normalizeBaseUrl(options.baseUrl);
  const timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : DEFAULT_TIMEOUT_MS;
  const defaultClientId = options.clientId ?? 'dsh-comfy-studio-' + String(process.pid);
  const doFetch: typeof fetch = options.fetchImpl ?? globalThis.fetch;

  /** 只发字符串头：8188 的守卫与 --api-key 都只认这两个键。 */
  const authHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined && options.token !== '') headers['x-dsh-comfy-token'] = options.token;
    if (options.apiKey !== undefined && options.apiKey !== '') headers.authorization = 'Bearer ' + options.apiKey;
    return headers;
  };

  interface RequestInitWithTimeout extends RequestInit {
    timeoutMs?: number;
  }

  /** 发一个请求并返回原始 Response；超时与连接失败在这里就转成 ComfyClientError。 */
  const request = async (path: string, init: RequestInitWithTimeout = {}): Promise<Response> => {
    const { timeoutMs: perCall = timeoutMs, ...rest } = init;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), perCall);
    const externalSignal = rest.signal ?? undefined;
    const signal = externalSignal === undefined ? controller.signal : AbortSignal.any([externalSignal, controller.signal]);
    try {
      return await doFetch(root + path, {
        ...rest,
        signal,
        headers: { ...authHeaders(), ...((rest.headers as Record<string, string> | undefined) ?? {}) },
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw new ComfyClientError(
          'ComfyUI ' + path + ' 超时（' + String(perCall) + 'ms 无响应）',
          { status: 504, path, timedOut: true, cause: error },
        );
      }
      throw new ComfyClientError(
        'ComfyUI ' + path + ' 连接失败：' + messageOf(error),
        { status: 502, path, cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  };

  const toHttpError = (path: string, response: Response, text: string): ComfyClientError => {
    const body = parseJsonIfPossible(text);
    const detail = describeFailure(body, text);
    return new ComfyClientError(
      'ComfyUI ' + path + ' → HTTP ' + String(response.status) + (detail === '' ? '' : '：' + detail),
      { status: response.status, path, body, text: text.slice(0, ERROR_TEXT_LIMIT) },
    );
  };

  const requestJson = async (path: string, init: RequestInitWithTimeout = {}): Promise<unknown> => {
    const response = await request(path, init);
    const text = await response.text();
    if (!response.ok) throw toHttpError(path, response, text);
    if (text === '') return undefined;
    try {
      return JSON.parse(text);
    } catch {
      throw new ComfyClientError('ComfyUI ' + path + ' 返回了非 JSON 内容', {
        status: 502,
        path,
        text: text.slice(0, ERROR_TEXT_LIMIT),
      });
    }
  };

  const postJson = (path: string, payload: unknown, perCall?: number): Promise<unknown> =>
    requestJson(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      ...(perCall === undefined ? {} : { timeoutMs: perCall }),
    });

  const queueIds = (items: QueueItem[]): string[] =>
    items
      .map((entry) => (Array.isArray(entry) ? entry[1] : undefined))
      .filter((id): id is string => typeof id === 'string');

  const client: ComfyClient = {
    baseUrl: root,

    async getObjectInfo(): Promise<JsonRecord> {
      const data = await requestJson('/object_info', { timeoutMs: 120_000 });
      assertRecord(data, '/object_info');
      return data as JsonRecord;
    },

    async getQueue(): Promise<ComfyQueue> {
      const data = await requestJson('/queue');
      const record = (data !== null && typeof data === 'object' ? data : {}) as JsonRecord;
      return {
        queue_running: Array.isArray(record.queue_running) ? (record.queue_running as QueueItem[]) : [],
        queue_pending: Array.isArray(record.queue_pending) ? (record.queue_pending as QueueItem[]) : [],
      };
    },

    async getHistory(promptId: string): Promise<HistoryEntry | undefined> {
      const path = '/history/' + encodeURIComponent(String(promptId));
      const data = await requestJson(path);
      const entry = (data as Record<string, unknown> | undefined)?.[promptId];
      return entry !== null && typeof entry === 'object' ? (entry as HistoryEntry) : undefined;
    },

    async postPrompt(workflow: ComfyWorkflow, submit: PromptSubmitOptions = {}): Promise<PromptSubmitResult> {
      const clientId = typeof submit.clientId === 'string' && submit.clientId !== '' ? submit.clientId : defaultClientId;
      const payload: JsonRecord = { prompt: workflow, client_id: clientId };
      if (submit.promptId !== undefined) payload.prompt_id = submit.promptId;
      if (submit.front === true) payload.front = true;
      const data = await postJson('/prompt', payload);
      const record = (data !== null && typeof data === 'object' ? data : {}) as JsonRecord;
      const promptId = record.prompt_id;
      if (typeof promptId !== 'string' || promptId === '') {
        throw new ComfyClientError('ComfyUI /prompt 没有返回 prompt_id', { status: 502, path: '/prompt', body: data });
      }
      return {
        promptId,
        number: Number.isFinite(Number(record.number)) ? Number(record.number) : 0,
        nodeErrors: (record.node_errors !== null && typeof record.node_errors === 'object')
          ? (record.node_errors as Record<string, JsonRecord>)
          : {},
      };
    },

    async cancel(promptId: string): Promise<CancelResult> {
      const queue = await client.getQueue();
      if (queueIds(queue.queue_pending).includes(promptId)) {
        await postJson('/queue', { delete: [promptId] });
        return { action: 'dequeued', promptId };
      }
      if (queueIds(queue.queue_running).includes(promptId)) {
        await postJson('/interrupt', { prompt_id: promptId });
        return { action: 'interrupted', promptId };
      }
      return { action: 'none', promptId };
    },

    viewUrl(query: ViewQuery): string {
      return buildViewUrl(root, query);
    },

    async upload(filename: string, contentType: string, bytes: Uint8Array | ArrayBuffer): Promise<UploadResult> {
      const form = new FormData();
      const type = contentType === '' ? 'application/octet-stream' : contentType;
      form.append('image', new Blob([bytes], { type }), filename);
      form.append('overwrite', 'true');
      const path = '/upload/image';
      const response = await request(path, { method: 'POST', body: form, timeoutMs: 120_000 });
      const text = await response.text();
      if (!response.ok) {
        throw new ComfyClientError(
          '上传失败：HTTP ' + String(response.status) + (text === '' ? '' : '：' + text.slice(0, 200)),
          { status: response.status, path, body: parseJsonIfPossible(text), text: text.slice(0, ERROR_TEXT_LIMIT) },
        );
      }
      if (text === '') return {};
      const data = parseJsonIfPossible(text);
      if (data === undefined) {
        throw new ComfyClientError('ComfyUI ' + path + ' 返回了非 JSON 内容', { status: 502, path, text: text.slice(0, ERROR_TEXT_LIMIT) });
      }
      assertRecord(data, path);
      return data as UploadResult;
    },

    async free(): Promise<JsonRecord | undefined> {
      const data = await postJson('/free', { unload_models: true, free_memory: true }, 60_000);
      if (data === undefined) return undefined;
      assertRecord(data, '/free');
      return data as JsonRecord;
    },
  };

  return client;
}

function assertRecord(value: unknown, path: string): asserts value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ComfyClientError('ComfyUI ' + path + ' 返回的不是 JSON 对象', { status: 502, path });
  }
}
