/**
 * monitor.js — ComfyUI 生成监控：进度 / 显存 / 内存 / GPU / 日志事件，一次读全。
 *
 * 三个信息源各自只能看见一部分，snapshot 里用 current.source 明说是谁给的读数：
 *   ws   本进程提交的任务（clientId 与队列里的 client_id 对得上），能看到节点与步数；
 *   log  ComfyUI 自己的 stdout（tqdm 进度、模型加载、中断、报错），任何启动方式都有；
 *   idle 没有正在跑的任务。
 * ComfyUI 的 executing / progress 是「客户端私有」的（execution.py 里按 server.client_id
 * 单播），别人的任务在本进程的 WS 上收不到任何事件 —— 这时只报 source:'log'，不假装看到节点。
 *
 * 约束：snapshot() 是同步纯读缓存，绝不做 IO；所有 IO 都在 refresh() 里异步发生，且有超时。
 * 零依赖：WS 用 Node 22 自带的全局 WebSocket。
 */
import { execFile } from 'node:child_process';
import { open, stat } from 'node:fs/promises';

/** 只读日志末尾这么多字节：ComfyUI 的 stdout 能到几十 MB，不能整份读。 */
export const TAIL_BYTES = 200 * 1024;
const EVENT_KEEP = 20;
const LINE_KEEP = 400;
const FETCH_TIMEOUT_MS = 2500;
/**
 * /queue 的超时要单独给：它返回的每一条都带整张工作流（H3 一条就 40-80KB），
 * 长队列时几十条就是几 MB —— 2.5 秒的通用超时必然超时，一超时队列被清空、
 * 进度全没了，工具那边只能说「读不到 ComfyUI」。队列读取慢是正常的，不是离线。
 */
const QUEUE_TIMEOUT_MS = 15000;
const GPU_TIMEOUT_MS = 3000;
/** WS 静默多久才认为「事件被顶掉了」：模型加载阶段本来就可能一两分钟没有 progress。 */
const WATCHDOG_QUIET_MS = 120_000;

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI, '');
}

/** '02:29' / '1:02:03' / '?' -> 秒；认不出就 undefined。 */
function parseClock(raw) {
  const text = String(raw ?? '').trim();
  if (text === '' || text === '?') return undefined;
  const parts = text.split(':');
  if (parts.length < 2 || parts.length > 3) return undefined;
  const numbers = parts.map((part) => Number(part));
  if (numbers.some((value) => !Number.isFinite(value))) return undefined;
  if (numbers.length === 3) return numbers[0] * 3600 + numbers[1] * 60 + numbers[2];
  return numbers[0] * 60 + numbers[1];
}

/**
 * tqdm 的一行：' 17%|█▋        | 1/6 [02:29<12:28, 149.79s/it]'
 * 末尾的 rate 与描述都可以缺：'100%|██████████| 40/40 [05:00<00:00]'。
 */
const PROGRESS_RE = /(\d{1,3})%\|[^|]*\|\s*(\d+)\/(\d+)\s*\[([\d:?]+)<([\d:?]+)(?:,\s*([\d.]+)\s*(s\/it|it\/s))?/;

/**
 * 解析 tqdm 进度行；不是进度行返回 undefined。
 * percent 直接取行首的整数；没有 rate 时按 elapsed/step 反推 secPerIt（100% 行没有 s/it）。
 */
export function parseProgress(line) {
  if (typeof line !== 'string' || line === '') return undefined;
  const text = stripAnsi(line);
  const match = PROGRESS_RE.exec(text);
  if (match === null) return undefined;
  const step = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isFinite(step) || !Number.isFinite(total) || total <= 0) return undefined;
  const elapsedSec = parseClock(match[4]);
  const etaSec = parseClock(match[5]);
  let secPerIt;
  const rate = match[6] === undefined ? Number.NaN : Number(match[6]);
  if (Number.isFinite(rate)) {
    secPerIt = match[7] === 'it/s'
      ? (rate > 0 ? Math.round((1 / rate) * 100) / 100 : undefined)
      : rate;
  } else if (elapsedSec !== undefined && step > 0) {
    secPerIt = Math.round((elapsedSec / step) * 100) / 100;
  }
  const leading = Number(match[1]);
  return {
    percent: Number.isFinite(leading) ? leading : Math.round((step / total) * 100),
    step,
    total,
    elapsedSec,
    etaSec,
    secPerIt,
  };
}

const DONE_RE = /Prompt executed in ([\d.]+)\s*seconds?/;
const INTERRUPT_RE = /Interrupting prompt ([0-9a-zA-Z-]+)/;
const MODEL_RE = /Requested to load (\S+)/;
const STAGED_RE = /Model (\S+) prepared for dynamic VRAM loading\.\s*([\d.]+)\s*MB Staged/;
/** ComfyUI 每收到一个任务就打一行 'got prompt'（并发时会有很多行）。 */
const GOT_PROMPT_RE = /(?:^|\s)got prompt\s*$/i;
const ERROR_PATTERNS = [
  /Traceback \(most recent call last\)/,
  /CUDA out of memory/i,
  /OutOfMemoryError/,
  /\[ERROR\]/,
  /!!! Exception during processing !!!/,
  /\bAssertionError\b/,
];

/**
 * 把一行日志分类：progress / model-load / interrupt / error / done。
 * 无关行（got prompt、存储策略、VAE load device…）返回 undefined，不进事件列表。
 */
export function parseLogLine(line) {
  if (typeof line !== 'string') return undefined;
  const text = stripAnsi(line).trim();
  if (text === '') return undefined;

  const progress = parseProgress(text);
  if (progress !== undefined) {
    // tqdm 的描述段是加载阶段唯一的心跳：'… Model Initializing …' / '… Initialization complete!'
    // 采样本身有步数，加载没有 —— 所以这两句比 step 更能回答「卡在哪」。
    const note = /Initialization complete/i.test(text)
      ? '模型初始化完成'
      : /Model Initializ/i.test(text)
        ? '模型初始化中'
        : undefined;
    return { kind: 'progress', text, detail: progress, note };
  }

  const done = DONE_RE.exec(text);
  if (done !== null) return { kind: 'done', text, detail: done[1] + ' 秒' };

  const interrupt = INTERRUPT_RE.exec(text);
  if (interrupt !== null) return { kind: 'interrupt', text, detail: interrupt[1] };
  if (/Global interrupt|Processing interrupted/i.test(text)) {
    return { kind: 'interrupt', text, detail: '全局中断' };
  }

  // ComfyUI 常打 '[ERROR] Output will be ignored'（节点输出类型不匹配，图照常跑完）。
  // 把它当失败会让人以为任务挂了，而它连警告都算不上。
  if (/\[ERROR\]\s*Output will be ignored/i.test(text)) return undefined;
  if (ERROR_PATTERNS.some((pattern) => pattern.test(text))) {
    return { kind: 'error', text, detail: text.slice(0, 200) };
  }

  const staged = STAGED_RE.exec(text);
  if (staged !== null) {
    return {
      kind: 'model-ready',
      text,
      detail: staged[1] + ' 已载入 ' + staged[2] + 'MB',
      model: staged[1],
      mb: Number(staged[2]),
    };
  }
  const model = MODEL_RE.exec(text);
  if (model !== null) return { kind: 'model-load', text, detail: '加载 ' + model[1], model: model[1] };
  if (GOT_PROMPT_RE.test(text)) return { kind: 'queued', text, detail: 'ComfyUI 已接收任务', queued: true };

  return undefined;
}

/** 默认取数：只打 127.0.0.1，带超时，失败抛给 refresh 的 catch。 */
function defaultFetchJson(port, options = {}) {
  const queueTimeout = Number.isFinite(options.queueTimeoutMs) && options.queueTimeoutMs > 0
    ? Number(options.queueTimeoutMs)
    : QUEUE_TIMEOUT_MS;
  const timeout = Number.isFinite(options.fetchTimeoutMs) && options.fetchTimeoutMs > 0
    ? Number(options.fetchTimeoutMs)
    : FETCH_TIMEOUT_MS;
  return async (pathname) => {
    const ms = pathname.startsWith('/queue') ? queueTimeout : timeout;
    const response = await fetch('http://127.0.0.1:' + String(port) + pathname, {
      signal: AbortSignal.timeout(ms),
    });
    if (!response.ok) throw new Error('HTTP ' + String(response.status));
    return response.json();
  };
}

/** nvidia-smi 异步读数（不阻塞事件循环；没有 NVIDIA 就返回 undefined）。 */
function defaultGpuProbe() {
  return new Promise((done) => {
    try {
      execFile(
        'nvidia-smi',
        ['--query-gpu=utilization.gpu,temperature.gpu,power.draw', '--format=csv,noheader,nounits'],
        { windowsHide: true, timeout: GPU_TIMEOUT_MS },
        (error, stdout) => {
          if (error || typeof stdout !== 'string') return done(undefined);
          const first = stdout.trim().split(/\r?\n/)[0];
          if (!first) return done(undefined);
          const [util, temp, power] = first.split(',').map((part) => Number(String(part).trim()));
          const out = {};
          if (Number.isFinite(util)) out.utilPct = util;
          if (Number.isFinite(temp)) out.tempC = temp;
          if (Number.isFinite(power)) out.powerW = Math.round(power * 100) / 100;
          return done(Object.keys(out).length > 0 ? out : undefined);
        },
      );
    } catch {
      done(undefined);
    }
  });
}

const MiB = 1048576;
const mib = (bytes) => (Number.isFinite(Number(bytes)) ? Math.round(Number(bytes) / MiB) : undefined);
const gib = (value) => (Number.isFinite(Number(value)) ? (Number(value) / 1024).toFixed(1) : '?');

/** 队列条目 [number, promptId, prompt, extraData, outputsToExecute] -> 可读项。 */
function queueItem(entry, resolveRecipe) {
  if (!Array.isArray(entry)) return undefined;
  const promptId = typeof entry[1] === 'string' && entry[1] !== '' ? entry[1] : undefined;
  if (promptId === undefined) return undefined;
  const graph = entry[2] !== null && typeof entry[2] === 'object' ? entry[2] : undefined;
  const extra = entry[3] !== null && typeof entry[3] === 'object' ? entry[3] : {};
  const item = {
    promptId,
    nodeCount: graph === undefined ? 0 : Object.keys(graph).length,
    clientId: typeof extra.client_id === 'string' ? extra.client_id : undefined,
  };
  if (typeof resolveRecipe === 'function') {
    const recipe = resolveRecipe(promptId);
    if (typeof recipe === 'string' && recipe !== '') item.recipe = recipe;
  }
  return item;
}

/**
 * @param {object} options
 * @param {number} [options.port] 8188
 * @param {string} [options.logPath] ComfyUI stdout 日志（可与 logPaths 一起给）
 * @param {string[]} [options.logPaths] 多个候选，每次 refresh 取最新写入的那个
 * @param {string} [options.clientId] 提交任务时用的 clientId（决定能否收到 executing / progress）
 * @param {Function} [options.resolveRecipe] promptId -> 配方名（队列里没有配方字段，得由调用方补）
 * @param {Function} [options.wsFactory] 测试缝：url -> WebSocket 形状对象
 * @param {Function} [options.fetchJson] 测试缝：pathname -> JSON
 * @param {Function} [options.gpuProbe] 测试缝：async () -> {utilPct,tempC,powerW}
 * @param {Function} [options.now] 测试缝：毫秒时钟
 */
export function createMonitor(options = {}) {
  const port = Number.isFinite(Number(options.port)) && Number(options.port) > 0 ? Number(options.port) : 8188;
  const pollMs = Number.isFinite(options.pollMs) && Number(options.pollMs) >= 0 ? Number(options.pollMs) : 2000;
  const tailBytes = Number.isFinite(options.tailBytes) && Number(options.tailBytes) > 0
    ? Number(options.tailBytes)
    : TAIL_BYTES;
  const backoffBase = Number.isFinite(options.backoffMs) && Number(options.backoffMs) > 0
    ? Number(options.backoffMs)
    : 500;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const fetchJson = typeof options.fetchJson === 'function'
    ? options.fetchJson
    : defaultFetchJson(port, { queueTimeoutMs: options.queueTimeoutMs, fetchTimeoutMs: options.fetchTimeoutMs });
  const gpuProbe = typeof options.gpuProbe === 'function' ? options.gpuProbe : defaultGpuProbe;
  const resolveRecipe = typeof options.resolveRecipe === 'function' ? options.resolveRecipe : undefined;
  const wsFactory = typeof options.wsFactory === 'function'
    ? options.wsFactory
    : (url) => (typeof WebSocket === 'undefined' ? undefined : new WebSocket(url));
  const logPaths = [options.logPath, ...(Array.isArray(options.logPaths) ? options.logPaths : [])]
    .filter((path) => typeof path === 'string' && path !== '');

  const state = {
    clientId: typeof options.clientId === 'string' && options.clientId !== '' ? options.clientId : undefined,
    online: undefined,
    queue: { running: 0, pending: 0, items: [], runningItem: undefined },
    // 队列读数的健康度：长队列时 /queue 会慢甚至超时，这时保留上一份并标 stale，
    // 比把队列清零、把进度全抹掉有用得多。
    queueStale: false,
    queueError: undefined,
    queueMs: 0,
    /** 当前这条 runningItem 是什么时候进入视野的（看门狗算静默起点）。 */
    queueSinceAt: 0,
    /*
     * 加载阶段的状态：日志里是「Requested to load X」→「Model X prepared … N MB Staged」
     * 两步，中间可能几十秒没有任何 tqdm。生图很快，所以用户最常卡在这里 ——
     * 光有 stage:'loading' 说不清是「正在载哪个模型」还是「载完了在准备」。
     */
    loadingModel: undefined,
    loadingAt: 0,
    modelReadyAt: 0,
    modelReadyMb: undefined,
    lastQueuedAt: 0,
    /** 最近一条 tqdm 描述（模型初始化中 / 初始化完成）：加载阶段唯一的心跳。 */
    lastNote: undefined,
    lastNoteAt: 0,
    promptGraphs: new Map(),
    stats: undefined,
    gpu: undefined,
    events: [],
    lines: [],
    lastModel: undefined,
    lastError: undefined,
    lastProgressLine: undefined,
    lastProgressAt: 0,
    logPath: undefined,
    logUpdatedAt: undefined,
    tail: { path: undefined, offset: 0, pending: '' },
    ws: {
      socket: undefined, state: 'closed', manualClose: false,
      promptId: undefined, nodeId: undefined, progress: undefined,
      error: undefined, startAt: 0,
      // 最近一次收到 executing / progress 的时刻：队列读不回来时靠它判断「WS 还在说话」。
      lastEventAt: 0,
      // 上一次看门狗重连的时刻：防止在「一直没事件」时每拍都重连。
      lastReconnectAt: 0,
      // 已经跑完的节点产物（executed 事件里带的 output）：结构同 /history 的 outputs，
      // 运行中就能把图/视频挂到画布节点上，不必等整条 prompt 结束。
      outputs: {},
    },
    timers: { poll: undefined, reconnect: undefined },
    backoff: backoffBase,
    pumping: undefined,
    stopped: true,
  };

  /** 把一条事件归到「加载 / 已载入 / 接收」三个状态位上；重复行也更新时刻。 */
  function trackPhase(event, at) {
    if (event.kind === 'model-load') {
      state.loadingModel = String(event.model ?? event.detail ?? '').slice(0, 120);
      state.loadingAt = at;
      state.modelReadyAt = 0;
      state.modelReadyMb = undefined;
      state.lastModel = state.loadingModel;
      return;
    }
    if (event.kind === 'model-ready') {
      state.lastModel = String(event.model ?? state.lastModel ?? '').slice(0, 120);
      state.modelReadyMb = Number.isFinite(event.mb) ? event.mb : undefined;
      state.modelReadyAt = at;
      state.loadingAt = 0;
      return;
    }
    if (event.kind === 'queued') {
      state.lastQueuedAt = at;
      return;
    }
    if (event.kind === 'progress') {
      // 有步数就说明已经进采样，加载阶段结束。
      state.loadingAt = 0;
      if (typeof event.note === 'string' && event.note !== '') {
        state.lastNote = event.note;
        state.lastNoteAt = at;
      }
    }
  }

  function pushEvent(event, stamp) {
    const at = Number.isFinite(stamp) ? stamp : now();
    // 状态跟踪放在去重之前：同一行重复出现也代表「还停在这一步」，时间要跟着走。
    trackPhase(event, at);
    const last = state.events[state.events.length - 1];
    if (last !== undefined && last.kind === event.kind && last.text === event.text) {
      last.at = at;
      last.count = (last.count ?? 1) + 1;
      return;
    }
    const record = {
      at,
      kind: event.kind,
      text: String(event.text).slice(0, 300),
      detail: event.kind === 'progress' ? event.detail : String(event.detail ?? '').slice(0, 200),
    };
    state.events.push(record);
    if (state.events.length > EVENT_KEEP) state.events.shift();
    // lastModel 由 trackPhase 记（它拿得到模型名本身，而不是「加载 X」这句话）。
    if (event.kind === 'error') state.lastError = String(event.detail ?? event.text).slice(0, 200);
  }

  function handleLine(raw, stamp) {
    const text = stripAnsi(raw).trim();
    if (text === '') return;
    state.lines.push(text);
    if (state.lines.length > LINE_KEEP) state.lines.shift();
    const event = parseLogLine(text);
    if (event === undefined) return;
    if (event.kind === 'progress') {
      state.lastProgressLine = text;
      state.lastProgressAt = Number.isFinite(stamp) ? stamp : now();
    }
    pushEvent(event, stamp);
  }

  /**
   * 增量吃一段文本：tqdm 用 \r 刷新，所以 \r 与 \n 都当行分隔。
   * stamp 用日志文件的 mtime，不用「读到的时刻」：首次读整段尾巴时，里面的行可能已经是
   * 二十分钟前的旧闻，按 now 打戳会把「早停了的任务」说成「刚刚还在跑」。
   */
  function ingest(text, stamp) {
    const combined = state.tail.pending + text;
    const parts = combined.split(/\r\n|\r|\n/);
    state.tail.pending = parts.pop() ?? '';
    for (const part of parts) handleLine(part, stamp);
    // 最后一段没有换行：tqdm 的行内刷新常常就停在这里，它是最新的读数，也要分类。
    if (state.tail.pending !== '') handleLine(state.tail.pending, stamp);
  }

  async function pickLog() {
    if (logPaths.length === 0) return undefined;
    let best;
    for (const path of logPaths) {
      try {
        const info = await stat(path);
        if (info.isFile() && (best === undefined || info.mtimeMs > best.mtimeMs)) best = { path, mtimeMs: info.mtimeMs };
      } catch {
        /* 候选不存在就跳过：网关没起时它那份日志本来就不存在 */
      }
    }
    return best?.path;
  }

  /** 只读末尾 tailBytes：首次 seek 到 size-tailBytes，之后只读新增部分。 */
  let tailInFlight;

  /**
   * 并发调用复用同一次读取。
   *
   * 两个坑都要避开：
   *   1. 两路按同一个 offset 各读一遍，同一批日志事件会被计入两次（幽灵进度）；
   *   2. 用「在飞就 return」把后来的调用直接丢掉 —— 那么 await refresh() 的调用方
   *      （面板 / comfy_monitor）可能拿到一份根本没读日志的快照，表现就是
   *      「模型加载信息没有」。复用 promise 两边都对。
   */
  function pullTail() {
    if (tailInFlight !== undefined) return tailInFlight;
    tailInFlight = pullTailOnce().finally(() => {
      tailInFlight = undefined;
    });
    return tailInFlight;
  }

  async function pullTailOnce() {
    const path = await pickLog();
    if (path === undefined) return;
    if (path !== state.tail.path) {
      state.tail = { path, offset: 0, pending: '' };
    }
    let info;
    try {
      info = await stat(path);
    } catch {
      return;
    }
    if (!Number.isFinite(info.size) || info.size === 0) return;
    if (info.size === state.tail.offset) return;
    let start;
    let skipped = false;
    if (state.tail.offset === 0 || info.size < state.tail.offset) {
      start = Math.max(0, info.size - tailBytes);
    } else if (info.size - state.tail.offset > tailBytes) {
      start = info.size - tailBytes;
      skipped = true;
    } else {
      start = state.tail.offset;
    }
    const length = info.size - start;
    let chunk = '';
    try {
      const handle = await open(path, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const read = await handle.read(buffer, 0, length, start);
        chunk = buffer.subarray(0, read.bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      return;
    }
    state.tail.offset = info.size;
    if (skipped) {
      // 跳过了中间一段：第一行可能是半截，丢掉它免得把片段当事件。
      const firstBreak = chunk.search(/\r|\n/);
      chunk = firstBreak < 0 ? '' : chunk.slice(firstBreak + 1);
    }
    state.logPath = path;
    state.logUpdatedAt = info.mtimeMs;
    ingest(chunk, info.mtimeMs);
  }

  function normalizeQueue(raw) {
    const running = Array.isArray(raw?.queue_running) ? raw.queue_running : [];
    const pending = Array.isArray(raw?.queue_pending) ? raw.queue_pending : [];
    state.promptGraphs.clear();
    // 只有「正在跑」的那条需要节点图（executing 事件只带 node id，类名要回图里查）。
    // 排队中的图以前也全塞进 Map：长队列时这是白占几十 MB 内存、每次 refresh 还要遍历一遍。
    for (const entry of running) {
      if (!Array.isArray(entry)) continue;
      const promptId = typeof entry[1] === 'string' ? entry[1] : undefined;
      const graph = entry[2];
      if (promptId !== undefined && graph !== null && typeof graph === 'object') state.promptGraphs.set(promptId, graph);
    }
    const items = [...running, ...pending]
      .map((entry) => queueItem(entry, resolveRecipe))
      .filter((item) => item !== undefined);
    return {
      running: running.length,
      pending: pending.length,
      items,
      runningItem: running.length > 0 ? items[0] : undefined,
    };
  }

  /**
   * 两个端点分开判定：/system_stats 很轻，是「实例还在不在」的判据；
   * /queue 很重（每条都带整张图），长队列时慢或超时**不等于离线**。
   * 以前的写法把两者塞进一个 try，/queue 一超时就把 online 打成 false 并把队列清零，
   * 于是「工具查不到进度」—— 明明实例在跑、任务在排队。
   */
  async function pullQueue() {
    const started = now();
    const [queueResult, statsResult] = await Promise.allSettled([
      fetchJson('/queue'),
      fetchJson('/system_stats'),
    ]);

    if (queueResult.status === 'fulfilled') {
      const previousId = state.queue.runningItem === undefined ? '' : String(state.queue.runningItem.promptId ?? '');
      const nextQueue = normalizeQueue(queueResult.value);
      const nextId = nextQueue.runningItem === undefined ? '' : String(nextQueue.runningItem.promptId ?? '');
      // 换了一条运行中的任务就重置「它是什么时候开始被看见的」：看门狗用它算静默时长。
      if (nextId !== previousId) state.queueSinceAt = now();
      state.queue = nextQueue;
      state.queueStale = false;
      state.queueError = undefined;
      state.queueMs = Math.max(0, Math.round(now() - started));
    } else {
      // 保留上一份队列：慢一拍的读数仍比「队列未知」有用；同时标记 stale 让调用方知道。
      state.queueStale = true;
      state.queueError = queueResult.reason instanceof Error ? queueResult.reason.message : String(queueResult.reason);
      // 失败也要记耗时：否则 pollDelay() 一直按上次成功的读数决定节奏，
      // 连续超时时仍然每 2 秒打一次 /queue，等于把事件循环让给一个读不回来的请求。
      state.queueMs = Math.max(0, Math.round(now() - started));
    }

    if (statsResult.status === 'fulfilled') {
      state.stats = statsResult.value !== null && typeof statsResult.value === 'object' ? statsResult.value : undefined;
      state.online = true;
      return;
    }
    state.stats = undefined;
    // 状态都读不到才算离线；只丢 /queue 时实例是活的，队列按上一份 stale 展示。
    state.online = queueResult.status === 'fulfilled';
  }

  async function pullGpu() {
    try {
      const reading = await gpuProbe();
      state.gpu = reading !== null && typeof reading === 'object' ? reading : undefined;
    } catch {
      state.gpu = undefined;
    }
  }

  async function refresh() {
    await Promise.all([pullQueue(), pullTail(), pullGpu()]);
  }

  /**
   * WS 看门狗：ComfyUI 的 sockets 是一张以 client_id 为键的字典（server.py），
   * 别的进程用同一个 id 连上来会把我们顶下去 —— 而且**不会关掉我们的 socket**，
   * 于是 onclose 不触发、重连逻辑不启动，表现就是「应用在跑，但进度永远停住」。
   * 判据：队列说本进程的任务在跑，WS 却连续两分钟一条事件都没有 → 强制重连一次，
   * ComfyUI 会在连接建立时补发当前 executing 节点。
   */
  function watchdog() {
    const running = state.queue.runningItem;
    if (running === undefined || state.queueStale === true) return;
    if (typeof running.clientId !== 'string' || running.clientId !== state.clientId) return;
    if (state.ws.state !== 'open') return;
    const anchor = Math.max(state.ws.lastEventAt, state.queueSinceAt);
    if (anchor === 0 || now() - anchor < WATCHDOG_QUIET_MS) return;
    if (now() - state.ws.lastReconnectAt < WATCHDOG_QUIET_MS) return;
    state.ws.lastReconnectAt = now();
    connectWs();
  }

  function pump() {
    watchdog();
    if (state.pumping !== undefined) return state.pumping;
    state.pumping = refresh()
      .catch(() => undefined)
      .finally(() => {
        state.pumping = undefined;
      });
    return state.pumping;
  }

  function nodeClassOf(promptId, nodeId) {
    if (promptId === undefined || nodeId === undefined) return undefined;
    const graph = state.promptGraphs.get(promptId);
    const node = graph?.[String(nodeId)];
    return typeof node?.class_type === 'string' ? node.class_type : undefined;
  }

  /** executing 里没有 class_type，节点类名只能回队列里的图去查。 */
  function onMessage(raw) {
    let message;
    try {
      const text = typeof raw === 'string'
        ? raw
        : (raw instanceof Uint8Array || Buffer.isBuffer(raw) ? Buffer.from(raw).toString('utf8') : String(raw));
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message === null || typeof message !== 'object') return;
    const data = message.data !== null && typeof message.data === 'object' ? message.data : {};
    try {
      if (message.type === 'executing') {
        state.ws.lastEventAt = now();
        const promptId = typeof data.prompt_id === 'string' ? data.prompt_id : undefined;
        if (promptId !== undefined && promptId !== state.ws.promptId) {
          state.ws.promptId = promptId;
          state.ws.progress = undefined;
          state.ws.outputs = {};
          state.ws.startAt = now();
        }
        if (data.node === null || data.node === undefined) {
          state.ws.nodeId = undefined;
          state.ws.progress = undefined;
        } else {
          state.ws.nodeId = String(data.display_node ?? data.node);
          if (state.ws.startAt === 0) state.ws.startAt = now();
        }
      } else if (message.type === 'progress') {
        state.ws.lastEventAt = now();
        const promptId = typeof data.prompt_id === 'string' ? data.prompt_id : undefined;
        if (promptId !== undefined && promptId !== state.ws.promptId) {
          state.ws.promptId = promptId;
          state.ws.startAt = now();
        }
        state.ws.progress = {
          step: Number.isFinite(Number(data.value)) ? Number(data.value) : undefined,
          total: Number.isFinite(Number(data.max)) ? Number(data.max) : undefined,
          node: data.node === undefined ? undefined : String(data.node),
        };
        // 节点高亮不能只靠 executing：ComfyUI 的 executing / progress 都只发给「提交时的
        // client_id」，WS 只要晚连一瞬就再也收不到那条 executing，但 progress 是每步都发的。
        // 只认 executing 时，节点少的任务（典型是 H3 视频）就完全没有高亮。
        const progressNode = data.display_node !== undefined && data.display_node !== null
          ? data.display_node
          : data.node;
        if (progressNode !== undefined && progressNode !== null) state.ws.nodeId = String(progressNode);
        if (state.ws.startAt === 0) state.ws.startAt = now();
      } else if (message.type === 'executed') {
        // ComfyUI 每跑完一个节点就推一条：{node_id, output}。这是运行中唯一可靠的产物来源
        // （/history 只在整个 prompt 结束后才有条目）。
        const promptId = typeof data.prompt_id === 'string' ? data.prompt_id : state.ws.promptId;
        if (promptId !== undefined && promptId !== state.ws.promptId) {
          state.ws.promptId = promptId;
          state.ws.outputs = {};
        }
        // 注意：ComfyUI 实际发的字段名是 node（execution.py 的 executed 报文），
        // executing 事件用的是 display_node/node。两种都认，否则运行中永远拿不到产物。
        const rawNode = data.node_id !== undefined && data.node_id !== null ? data.node_id : data.node;
        const nodeId = rawNode === undefined || rawNode === null ? undefined : String(rawNode);
        if (nodeId !== undefined && data.output !== null && typeof data.output === 'object' && !Array.isArray(data.output)) {
          state.ws.outputs[nodeId] = data.output;
        }
      } else if (message.type === 'execution_error') {
        state.ws.error = String(data.exception_message ?? data.node_type ?? '执行错误').slice(0, 200);
      }
    } catch {
      /* 单条消息解析失败不该打死监视器 */
    }
  }

  function scheduleReconnect() {
    if (state.stopped || state.timers.reconnect !== undefined) return;
    const wait = Math.min(state.backoff, 5000);
    state.backoff = Math.min(state.backoff * 2, 5000);
    state.timers.reconnect = setTimeout(() => {
      state.timers.reconnect = undefined;
      if (!state.stopped) connectWs();
    }, wait);
    state.timers.reconnect?.unref?.();
  }

  function closeWs() {
    const socket = state.ws.socket;
    state.ws.socket = undefined;
    state.ws.state = 'closed';
    if (socket === undefined) return;
    state.ws.manualClose = true;
    try {
      socket.close();
    } catch {
      /* 已经断开的 socket 再关一次不该抛 */
    }
  }

  function connectWs() {
    closeWs();
    const clientId = state.clientId ?? 'dsh-monitor';
    const url = 'ws://127.0.0.1:' + String(port) + '/ws?clientId=' + encodeURIComponent(clientId);
    let socket;
    try {
      socket = wsFactory(url);
    } catch {
      scheduleReconnect();
      return;
    }
    if (socket === undefined || socket === null) {
      // 这个运行时没有 WebSocket：日志口径照常工作，只是没有节点级进度。
      state.ws.state = 'unsupported';
      return;
    }
    state.ws.socket = socket;
    state.ws.state = 'connecting';
    socket.onopen = () => {
      state.ws.state = 'open';
      state.backoff = backoffBase;
    };
    socket.onmessage = (event) => onMessage(event?.data);
    socket.onerror = () => {
      /* 交给 onclose 走重连 */
    };
    socket.onclose = () => {
      state.ws.state = 'closed';
      if (state.ws.socket === socket) state.ws.socket = undefined;
      const manual = state.ws.manualClose;
      state.ws.manualClose = false;
      if (!state.stopped && !manual) scheduleReconnect();
    };
  }

  function setClientId(next) {
    if (typeof next !== 'string' || next === '' || next === state.clientId) return;
    state.clientId = next;
    state.ws.promptId = undefined;
    state.ws.nodeId = undefined;
    state.ws.progress = undefined;
    state.ws.startAt = 0;
    // 换 id 就是换身份：立刻用新 id 重连，服务器会把当前 executing 节点补发过来。
    if (!state.stopped) connectWs();
  }

  /**
   * 下一拍的间隔：/queue 读得越慢，就拉得越稀。
   * 长队列时每 2 秒解析几 MB JSON，等于把事件循环让给监控自己 —— 面板的请求反而排不上队。
   */
  function pollDelay() {
    const readMs = Number.isFinite(state.queueMs) ? state.queueMs : 0;
    if (readMs > 1200) return Math.min(Math.max(pollMs * 4, 8_000), 15_000);
    if (readMs > 600) return Math.min(Math.max(pollMs * 2, 4_000), 8_000);
    return pollMs;
  }

  function schedulePoll() {
    if (state.stopped || pollMs <= 0) return;
    if (state.timers.poll !== undefined) clearTimeout(state.timers.poll);
    const timer = setTimeout(() => {
      void pump().finally(() => schedulePoll());
    }, pollDelay());
    timer?.unref?.();
    state.timers.poll = timer;
  }

  function start() {
    if (!state.stopped) return api;
    state.stopped = false;
    connectWs();
    schedulePoll();
    void pump();
    return api;
  }

  function stop() {
    state.stopped = true;
    if (state.timers.poll !== undefined) {
      clearTimeout(state.timers.poll);
      state.timers.poll = undefined;
    }
    if (state.timers.reconnect !== undefined) {
      clearTimeout(state.timers.reconnect);
      state.timers.reconnect = undefined;
    }
    state.pumping = undefined;
    closeWs();
  }

  function deriveStage(running, wsStep) {
    if (!running) return 'idle';
    if (Number.isFinite(wsStep) && wsStep > 0) return 'sampling';
    // 采样每步可能隔十几秒，中间还穿插别的任务的 'got prompt'。
    // 用「最近一次 tqdm 有多新」判断，比「最后一条事件是什么」稳得多。
    if (state.lastProgressAt > 0 && now() - state.lastProgressAt < 30_000) return 'sampling';
    const last = state.events[state.events.length - 1];
    if (last !== undefined && (last.kind === 'done' || last.kind === 'interrupt')) return 'idle';
    const lastLine = state.lines.length > 0 ? state.lines[state.lines.length - 1] : '';
    if (/decod/i.test(lastLine)) return 'decoding';
    return 'loading';
  }

  /**
   * 一句话说清现在卡在哪：加载哪个模型、载了多久、还是已经在采样。
   * 生图任务只有十几秒，用户需要的正是这一段 —— 光一个 stage:'loading' 不够。
   */
  function phaseTextOf(stage, step, totalSteps) {
    if (stage === 'sampling') {
      if (Number.isFinite(step) && Number.isFinite(totalSteps) && totalSteps > 0) {
        return '采样 ' + String(step) + '/' + String(totalSteps) + ' 步';
      }
      return '采样中';
    }
    if (stage === 'decoding') return 'VAE 解码';
    if (stage === 'loading') {
      if (state.loadingAt > 0 && state.loadingModel !== undefined) {
        const sec = Math.max(0, Math.round((now() - state.loadingAt) / 1000));
        return '正在加载 ' + state.loadingModel + '（已 ' + String(sec) + ' 秒）';
      }
      if (state.modelReadyAt > 0 && state.lastModel !== undefined) {
        const sec = Math.max(0, Math.round((now() - state.modelReadyAt) / 1000));
        return '模型 ' + state.lastModel + ' 已载入'
          + (Number.isFinite(state.modelReadyMb) ? '（' + String(state.modelReadyMb) + 'MB）' : '')
          + '，准备采样（已 ' + String(sec) + ' 秒）';
      }
      return '加载 / 准备中';
    }
    return undefined;
  }

  function vramSnapshot() {
    const device = Array.isArray(state.stats?.devices) ? state.stats.devices[0] : undefined;
    if (device !== undefined && Number.isFinite(Number(device.vram_total))) {
      const totalMiB = mib(device.vram_total);
      const freeMiB = mib(device.vram_free);
      // vram_free 缺失时 totalMiB - undefined 是 NaN，宿主会整条拒收：宁可三个都 null。
      if (!Number.isFinite(freeMiB)) return { usedMiB: null, freeMiB: null, totalMiB };
      return { usedMiB: totalMiB - freeMiB, freeMiB, totalMiB };
    }
    if (state.gpu !== undefined && Number.isFinite(Number(state.gpu.totalMiB))) {
      return {
        usedMiB: mib(state.gpu.usedMiB),
        freeMiB: mib(state.gpu.freeMiB),
        totalMiB: mib(state.gpu.totalMiB),
      };
    }
    return { usedMiB: null, freeMiB: null, totalMiB: null };
  }

  function ramSnapshot() {
    const system = state.stats?.system;
    if (system === undefined || !Number.isFinite(Number(system.ram_total))) {
      return { usedMiB: null, freeMiB: null, totalMiB: null, usedPct: null };
    }
    const totalMiB = mib(system.ram_total);
    const freeMiB = mib(system.ram_free);
    const usedMiB = totalMiB - freeMiB;
    return { usedMiB, freeMiB, totalMiB, usedPct: totalMiB > 0 ? Math.round((usedMiB / totalMiB) * 100) : undefined };
  }

  /**
   * 队列里没有 runningItem 时的兜底：WS 还在说话（30 秒内收到过 executing / progress）
   * 就按 WS 报进度。
   *
   * 为什么需要：/queue 返回的是「每条都带整张图」的大响应，长队列首读就可能超时。
   * 以前只看队列，队列一慢就等于没有进度 —— 明明 ComfyUI 正在跑、WS 正在推步数。
   */
  function wsOnlySnapshot() {
    const ws = state.ws;
    const id = ws.promptId;
    if (id === undefined || ws.lastEventAt === 0) return undefined;
    if (now() - ws.lastEventAt > 30_000) return undefined;
    if (ws.progress === undefined && ws.nodeId === undefined) return undefined;
    const step = ws.progress?.step;
    const total = ws.progress?.total;
    const elapsedSec = ws.startAt > 0 ? Math.round(((now() - ws.startAt) / 1000) * 10) / 10 : undefined;
    const secPerIt = Number.isFinite(step) && step > 0 && elapsedSec !== undefined
      ? Math.round((elapsedSec / step) * 100) / 100
      : undefined;
    return {
      promptId: id,
      outputs: ws.outputs,
      source: 'ws',
      nodeId: ws.nodeId,
      nodeClass: nodeClassOf(ws.promptId, ws.nodeId),
      step,
      totalSteps: total,
      percent: Number.isFinite(step) && Number.isFinite(total) && total > 0 ? Math.round((step / total) * 100) : undefined,
      elapsedSec,
      etaSec: secPerIt !== undefined && Number.isFinite(total) ? Math.round(secPerIt * Math.max(0, total - step)) : undefined,
      secPerIt,
      stage: deriveStage(true, step),
      // 队列读数缺失，前端的「排队数」这段不完整 —— 说出来，不假装。
      queueUnknown: true,
    };
  }

  function currentSnapshot() {
    const runningItem = state.queue.runningItem;
    // 队列读数是上一拍的（/queue 超时）：那份 runningItem 可能早就跑完了。
    // 只有 WS 还在说话才继续报进度，否则如实说空闲 —— 这正是「任务结束了却一直显示运行中」
    // 的反向误导，跟「查不到进度」一样坏。
    if (state.queueStale === true) return wsOnlySnapshot() ?? { source: 'idle', stage: 'idle' };
    if (runningItem === undefined) return wsOnlySnapshot() ?? { source: 'idle', stage: 'idle' };
    const queuedClientId = runningItem.clientId;
    // clientId 对不上 = 这个任务不是本进程提交的，executing / progress 不会发给我们。
    const mismatch = queuedClientId !== undefined && state.clientId !== undefined && queuedClientId !== state.clientId;
    const ws = state.ws;
    const wsVisible = !mismatch
      && ws.promptId === runningItem.promptId
      && (ws.progress !== undefined || ws.nodeId !== undefined);
    const base = {
      promptId: runningItem.promptId,
      // 只把「这一次运行」的已执行产物交出去；对不上就是 undefined，别串台。
      outputs: state.ws.promptId === runningItem.promptId ? state.ws.outputs : undefined,
    };
    if (runningItem.recipe !== undefined) base.recipe = runningItem.recipe;

    if (wsVisible) {
      const step = ws.progress?.step;
      const total = ws.progress?.total;
      const elapsedSec = ws.startAt > 0 ? Math.round(((now() - ws.startAt) / 1000) * 10) / 10 : undefined;
      const secPerIt = Number.isFinite(step) && step > 0 && elapsedSec !== undefined
        ? Math.round((elapsedSec / step) * 100) / 100
        : undefined;
      const etaSec = secPerIt !== undefined && Number.isFinite(total)
        ? Math.round(secPerIt * Math.max(0, total - step))
        : undefined;
      return {
        ...base,
        source: 'ws',
        nodeId: ws.nodeId,
        nodeClass: nodeClassOf(ws.promptId, ws.nodeId),
        step,
        totalSteps: total,
        percent: Number.isFinite(step) && Number.isFinite(total) && total > 0 ? Math.round((step / total) * 100) : undefined,
        elapsedSec,
        etaSec,
        secPerIt,
        stage: deriveStage(true, step),
      };
    }

    const logProgress = state.lastProgressLine === undefined ? undefined : parseProgress(state.lastProgressLine);
    return {
      ...base,
      source: 'log',
      nodeId: null,
      nodeClass: null,
      step: logProgress?.step,
      totalSteps: logProgress?.total,
      percent: logProgress?.percent,
      elapsedSec: logProgress?.elapsedSec,
      etaSec: logProgress?.etaSec,
      secPerIt: logProgress?.secPerIt,
      stage: deriveStage(true, undefined),
    };
  }

  const ageSec = (stamp) => (Number.isFinite(stamp) ? Math.max(0, Math.round((now() - stamp) / 1000)) : undefined);

  function recentSnapshot() {
    const last = state.events[state.events.length - 1];
    const recent = {
      progressLine: state.lastProgressLine,
      lastModel: state.lastModel,
      lastEvent: last === undefined ? undefined : { kind: last.kind, text: last.text, at: new Date(last.at).toISOString() },
      lastError: state.lastError ?? state.ws.error,
      interrupted: last !== undefined && last.kind === 'interrupt',
      // 证据有多新：队列说在跑、日志却早就停了，就是「卡住了吗」的答案。
      logAgeSec: ageSec(state.logUpdatedAt),
      progressAgeSec: ageSec(state.lastProgressAt === 0 ? undefined : state.lastProgressAt),
    };
    recent.stalled = state.queue.running > 0 && state.currentStage === 'idle' && state.queueStale !== true;
    return recent;
  }

  /** 同步纯读缓存；不做任何 IO，不等待任何 Promise。 */
  function snapshot() {
    try {
      const current = currentSnapshot();
      state.currentStage = current.stage;
      // 「卡在哪」的答案就在这几个字段里：加载哪个模型、已多久、有没有 tqdm 心跳。
      const currentWithPhase = {
        ...current,
        phaseText: phaseTextOf(current.stage, current.step, current.totalSteps),
        model: state.lastModel,
        modelMb: state.modelReadyMb,
        // note 只在加载阶段有意义：进采样后那句「模型初始化完成」留在界面上只是噪声。
        note: current.stage === 'loading' ? state.lastNote : undefined,
      };
      // 契约：返回值不含 undefined 键、不含非有限数（宿主严格校验，一个 undefined 就整条拒收）。
      // 「没有这个值」一律表达成「键不存在」或 null，而不是 undefined。
      return dropUndefined({
        port,
        online: state.online === true,
        queue: {
          running: state.queue.running,
          pending: state.queue.pending,
          remaining: state.queue.pending,
          // 读数是否最新：true 表示这一次 /queue 没读回来，下面这份是上一拍留下的。
          stale: state.queueStale === true,
          readMs: Number.isFinite(state.queueMs) ? state.queueMs : 0,
          // 为什么没读回来：只给「stale=true」等于让调用方猜。
          error: state.queueError,
          items: state.queue.items.map((item) => ({ ...item })),
        },
        current: currentWithPhase,
        vram: vramSnapshot(),
        ram: ramSnapshot(),
        gpu: state.gpu === undefined ? {} : { ...state.gpu },
        recent: recentSnapshot(),
        logPath: state.logPath,
        ws: state.ws.state,
        sampledAt: new Date(now()).toISOString(),
      });
    } catch {
      // 监视器坏掉也不能把宿主带下去：给一个最小可用的结构。
      return {
        port,
        online: false,
        queue: { running: 0, pending: 0, remaining: 0, items: [] },
        current: { source: 'idle', stage: 'idle' },
        vram: {}, ram: {}, gpu: {}, recent: {}, sampledAt: new Date(now()).toISOString(),
      };
    }
  }

  const api = { snapshot, refresh, pump, start, stop, setClientId, state };
  return api;
}

function etaText(etaSec) {
  if (!Number.isFinite(Number(etaSec)) || Number(etaSec) <= 0) return '';
  const total = Math.round(Number(etaSec));
  if (total < 60) return '预计还剩 ' + String(total) + ' 秒';
  if (total < 3600) {
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return '预计还剩 ' + String(minutes) + ' 分' + (seconds > 0 ? ' ' + String(seconds) + ' 秒' : '');
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.round((total % 3600) / 60);
  return '预计还剩 ' + String(hours) + ' 小时' + (minutes > 0 ? ' ' + String(minutes) + ' 分' : '');
}

const STAGE_TEXT = { sampling: '采样', loading: '加载模型', decoding: '解码', idle: '空闲' };

/**
 * 一句中文说清：谁在跑、跑到哪、显存内存、还要多久。
 * @param {object} snapshot monitor.snapshot() 的返回值
 * @param {{hint?: boolean}} [options] hint=true 时追加一句「下一步能干什么」
 */
export function summarize(snapshot, options = {}) {
  if (snapshot === null || typeof snapshot !== 'object') return '还没有监控数据：先确认 ComfyUI 在 8188 监听。';
  const vram = snapshot.vram ?? {};
  const ram = snapshot.ram ?? {};
  const memory = '显存 ' + gib(vram.usedMiB) + '/' + gib(vram.totalMiB) + ' GB'
    + ' · 内存 ' + gib(ram.usedMiB) + '/' + gib(ram.totalMiB) + ' GB';
  if (snapshot.online === false) {
    return '读不到 ComfyUI（127.0.0.1:' + String(snapshot.port ?? 8188) + '）：' + memory + '，队列未知。';
  }
  const current = snapshot.current ?? {};
  const items = Array.isArray(snapshot.queue?.items) ? snapshot.queue.items : [];
  // 队列里有任务，但证据说没东西在执行：这是「卡住了吗」最该被说清楚的形态，
  // 不能退回一句「空闲」（真机上任务被打断后队列项常常还挂着）。
  // 队列读数 stale 时不能下「任务停了」的结论：那份 running 可能已经是上一拍的。
  if (snapshot.queue?.running > 0 && snapshot.queue?.stale !== true && current.stage === 'idle' && current.source !== 'idle') {
    const age = Number(snapshot.recent?.logAgeSec);
    const ageText = Number.isFinite(age)
      ? (age >= 60 ? String(Math.round(age / 60)) + ' 分钟' : String(age) + ' 秒')
      : '一段时间';
    const last = snapshot.recent?.lastEvent;
    const why = last?.kind === 'interrupt'
      ? '最后一条是中断'
      : last?.kind === 'done'
        ? '最后一条是执行结束'
        : '最后一条之后没有新事件';
    return '队列里还有 ' + String(snapshot.queue.running) + ' 个任务，但日志 ' + ageText
      + '没有新输出（' + why + '）：这条任务多半已停止，取消后重新提交即可 · ' + memory;
  }
  if (current.source === 'idle' || current.stage === 'idle') {
    const base = items.length === 0 ? '队列为空' : '队列 ' + String(items.length) + ' 个任务';
    // 队列读得慢/超时（长队列常见）时把这件事说出来：面板与工具都不该假装读数是最新的。
    const queueText = snapshot.queue?.stale === true ? base + '（上一次读取没回来，这是上一拍的数据）' : base;
    return '空闲 · ' + queueText + ' · ' + memory;
  }
  const name = typeof current.recipe === 'string' && current.recipe !== ''
    ? current.recipe
    : (typeof current.promptId === 'string' ? current.promptId.slice(0, 8) : '任务');
  // 加载 / 解码阶段没有步数，phaseText 才是那句人话（采样阶段另有 progressText，不重复拼）。
  const phaseWording = (current.stage === 'loading' || current.stage === 'decoding')
    && typeof current.phaseText === 'string' && current.phaseText !== '';
  const stageText = (phaseWording ? current.phaseText : (STAGE_TEXT[current.stage] ?? '执行'))
    + (current.source === 'log' ? '（日志）' : '');
  let progressText;
  if (Number.isFinite(current.step) && Number.isFinite(current.totalSteps) && current.totalSteps > 0) {
    progressText = String(current.step) + '/' + String(current.totalSteps) + ' 步（'
      + String(Number.isFinite(current.percent) ? current.percent : Math.round((current.step / current.totalSteps) * 100)) + '%）';
  } else if (Number.isFinite(current.percent)) {
    progressText = String(current.percent) + '%';
  } else {
    progressText = '步数未知';
  }
  const parts = [name + ' · ' + stageText + ' ' + progressText, memory];
  const eta = etaText(current.etaSec);
  if (eta !== '') parts.push(eta);
  if (snapshot.queue?.stale === true) parts.push('队列读得慢，这份排队数是上一拍的');
  const line = parts.join(' · ');
  if (options.hint !== true) return line;
  return line + '；' + hintLine(snapshot);
}

/** 「下一步能干什么」那一句：单独导出，工具里 hint 与 summary 用的是同一句。 */
export function hintLine(snapshot) {
  const remaining = Number(snapshot?.queue?.remaining) || 0;
  return remaining > 0 ? '队列还有 ' + String(remaining) + ' 个任务' : '队列没有等待中的任务';
}

/** 面板顶栏那一行：'3/6 步 45% · VRAM 11.9G · RAM 31.2G'；没在跑就返回空串。 */
export function compactLine(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object') return '';
  const current = snapshot.current ?? {};
  if (current.source === 'idle') return '';
  if (current.stage === 'idle') {
    // 队列还挂着但没在动：顶栏不装「进行中」，直接说停更。
    return '队列有任务但日志停更 · VRAM '
      + (Number.isFinite(snapshot.vram?.usedMiB) ? (snapshot.vram.usedMiB / 1024).toFixed(1) + 'G' : '?');
  }
  const percent = Number.isFinite(current.percent) ? Math.round(current.percent) + '%' : '';
  const stepText = Number.isFinite(current.step) && Number.isFinite(current.totalSteps)
    ? String(current.step) + '/' + String(current.totalSteps) + ' 步 ' + percent
    : (typeof current.phaseText === 'string' && current.phaseText !== ''
      ? current.phaseText
      : (current.stage === 'loading' ? '加载模型' : '进行中 ' + percent));
  const vram = snapshot.vram ?? {};
  const ram = snapshot.ram ?? {};
  return stepText
    + ' · VRAM ' + (Number.isFinite(vram.usedMiB) ? (vram.usedMiB / 1024).toFixed(1) + 'G' : '?')
    + ' · RAM ' + (Number.isFinite(ram.usedMiB) ? (ram.usedMiB / 1024).toFixed(1) + 'G' : '?');
}

/**
 * 净化成 lossless JSON：删掉 undefined 键、非有限数（NaN/Infinity）转 null、Date 转 ISO。
 * 宿主对工具返回值做严格校验，一个 undefined 键就让整条调用被拒收（D-01），
 * 所以「没有这个值」要表达成「没有这个键」或 null，不能是 undefined。
 * 数组保持长度与顺序：undefined 元素用 null 占位，避免下标错位（链接元组靠下标定位）。
 */
/**
 * comfy_monitor 的返回体（工具出口）。抽成纯函数是为了让 D-01 的原始触发点可被测试：
 * 未开启 watch_hint 时 hint 是 undefined —— 宿主会因此拒收整条返回，所以必须靠
 * dropUndefined 删键而不是给 null（outputProperties 声明 hint 是 string）。
 */
export function monitorReply(snapshot, options = {}) {
  const summary = summarize(snapshot);
  const hint = options.watchHint === true ? hintLine(snapshot) : undefined;
  return dropUndefined({
    // 队列读数陈旧且 WS 也没动静时，不能报 running：那条任务很可能已经结束了。
    status: snapshot.online === false
      ? 'offline'
      : (snapshot.current.source === 'idle'
        ? (snapshot.queue?.stale === true && snapshot.queue?.running > 0 ? 'unknown' : 'idle')
        : 'running'),
    online: snapshot.online,
    baseUrl: `http://127.0.0.1:${snapshot.port}`,
    message: hint === undefined ? summary : `${summary}；${hint}`,
    summary,
    hint,
    compact: compactLine(snapshot),
    current: snapshot.current,
    queue: snapshot.queue,
    vram: snapshot.vram,
    ram: snapshot.ram,
    gpu: snapshot.gpu,
    recent: snapshot.recent,
    logPath: snapshot.logPath,
    sampledAt: snapshot.sampledAt,
    items: snapshot.queue.items,
  });
}

export function dropUndefined(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : dropUndefined(item)));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    out[key] = dropUndefined(item);
  }
  return out;
}
