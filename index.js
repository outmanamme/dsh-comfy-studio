/**
 * dsh-comfy-studio — ComfyUI workflow studio for DSH.
 *
 * Host side: an HTTP surface under /api/comfy-studio (status, live node schema,
 * prompt queue, submit/cancel, media proxy, workflow library, template import),
 * a set of agent tools that can build, validate and run graphs, and the
 * comfy-workflow skill that turns a shot description into an assembled graph.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, readdirSync, statSync, createReadStream, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { PassThrough, Readable, Writable, pipeline } from 'node:stream';

import {
  ComfyError,
  STATE_DIR,
  bindOf,
  compactObjectInfo,
  deriveBind,
  discoverBase,
  freeModels,
  freeSettings,
  guessContentType,
  hostToken,
  listJobs,
  listLibrary,
  libraryEntriesWithGraph,
  mergeLibraryEntries,
  makeClient,
  mediaKind,
  normalizeWorkflow,
  normalizeWorkflowBind,
  readLibrary,
  rememberJob,
  requireBase,
  safeId,
  promptStatusLabel,
  queuePosition,
  STUDIO_CLIENT_ID,
  resolveConnection,
  resolvePromptStatus,
  resolveRefs,
  saveLibrary,
  gpuInfo,
  gatewayOnline,
  instances,
  managedInstance,
  startupGuide,
  comfyLogPath,
  closeStudioLog,
  lastSubmit,
  releaseService,
  startGateway,
  startService,
  stripEditorFields,
  updateJob,
  validateWorkflow,
  waitForPrompt,
  writeJson,
} from './comfy.js';
import { archiveIdleBundles, applyBind, assertRecipeRebindable, baseWorkflowName, deleteRecipe, groupRecipes, listRecipes, loadRecipes, readRecipe, recipeAliases, recipeFile, recipeId, resolveRecipeRef, runRecipe, saveRecipe, saveRecipeUi, setRecipePinned, workflowSignature } from './recipes.js';
import { canonicalValue, isVolatileOverride, splitOverrides, stableText } from './params-bundle.js';
import { countParams } from './signature.js';
import { deleteOneRecipe, deleteWorkflowWithRecipes } from './studio-deletion.js';
import { libraryAttribution } from './attribution.js';
import { GALLERY_MAX_LIMIT, deleteGalleryItem, deleteGalleryItems, isGalleryMedia, isInsideGallery, linkCounts, normalizeDeleteItems, queryGallery, scanGallery, writeMeta } from './gallery.js';
import { recoverWorkflow } from './recover.js';
import { submitTracked } from './submit.js';
import { deleteOutputs, deleteRun, pruneOrphanRuns, replayTombstones } from './deletion.js';
import { outputsDir, promptIdsWithOutputs } from './outputs.js';
import { createMonitor, monitorReply } from './monitor.js';
import { isTerminalStatus, listRuns, listStaleRuns, markLost, pruneRuns, readRun, recordHistory, recordSubmit, updateRun } from './runs.js';
import { deriveUi, normalizeUi } from './recipe-ui.js';
import { h3Prepare, h3Validate } from './recipe-h3.js';
import { qwenPrepare, qwenValidate } from './recipe-qwen.js';

/**
 * M3-A：18 个工具的 schema 唯一来源是 src/server/tools/registry.ts（构建进 dist/server.js）。
 *
 * 这里用**动态 import + 顶层 await** 取它，而不是静态 import：
 *   - 静态 import 一旦失败（产物没构建、宿主不允许 node:sqlite、路径不对），整个插件
 *     模块都加载不起来 —— 面板、路由、技能一起消失，只剩下一条看不懂的加载错误；
 *   - 动态 import 失败只让工具回退到本文件的内联定义（toolSet()），其余功能照常。
 *
 * 执行体不搬：createToolSet 收的是 runtime 表，这里把 legacyRunMap() 原样喂进去，
 * 于是 schema 单源、业务逻辑仍只有一份（工具层按方案 §3.7 只做薄封装）。
 */
const runtimeModule = await import('./dist/server.js').catch(() => undefined);
/** 工具注册表（M3-A）：schema 单源，见 src/server/tools/registry.ts。 */
const createToolSetFromRegistry = typeof runtimeModule?.createToolSet === 'function'
  ? runtimeModule.createToolSet
  : undefined;
/** Koa 装配器（M3-B）：CFS_USE_KOA=1 时用它替换 toFetchDispatch，见 src/server/entry.ts。 */
const createKoaFetchHandlersFromRegistry = typeof runtimeModule?.createKoaFetchHandlers === 'function'
  ? runtimeModule.createKoaFetchHandlers
  : undefined;

/**
 * 运行时装配诊断：M3 的切换是**开关式**的（CFS_USE_KOA / registry 回退），出问题时
 * 最费时间的一步是「到底走了哪条路径」。这两个值在装配时被真实改写，不靠猜。
 */
const assemblyState = { http: 'dispatch', tools: 'inline' };

/** 当前装配形态：http=koa|dispatch，tools=registry|inline；available 说明产物是否带对应能力。 */
export function runtimeDiagnostics() {
  return {
    http: assemblyState.http,
    tools: assemblyState.tools,
    registryAvailable: createToolSetFromRegistry !== undefined,
    koaAvailable: createKoaFetchHandlersFromRegistry !== undefined,
    koaSwitch: process.env.CFS_USE_KOA === '1',
  };
}

/**
 * 配方钩子按 provider 串起来：H3 只认带 h3 元数据的视频配方，Qwen 只认带 qwen
 * 元数据的图像配方，两个钩子都是「不认识就原样放行」，顺序调用即可。
 * 写成数组而不是各调一次，是为了以后再加 provider 时不必改 comfy_recipe_run。
 */
function chainRecipeHooks(handlers) {
  return async (context) => {
    for (const handler of handlers) await handler(context);
  };
}
export const RECIPE_VALIDATE = chainRecipeHooks([h3Validate, qwenValidate]);
export const RECIPE_PREPARE = chainRecipeHooks([h3Prepare, qwenPrepare]);

export const name = 'comfy-studio';
export const inject = ['tools'];

const PREFIX = '/api/comfy-studio/';
const OUTPUT_DIR = outputsDir(STATE_DIR);
const BUNDLED_TEMPLATES = fileURLToPath(new URL('./workflows/', import.meta.url));
// 迁移后的模板都住在这里（h3/ 子目录也算），必须递归扫才看得见。
const UNIFIED_TEMPLATES = join(STATE_DIR, 'workflows');

let schemaCache = { base: undefined, at: 0, nodes: undefined };

/* ------------------------------------------------------------------ *
 * 生成监控（comfy_monitor / GET monitor / 面板顶栏那一行）
 * ------------------------------------------------------------------ */

/** 监控单例：一次只连一个 WS，面板轮询与工具调用共用同一份缓存。 */
const monitorHandle = { monitor: undefined };

/**
 * promptId -> 配方名。队列条目里只有 client_id / create_time，没有配方字段；
 * 配方名是我们自己 std 进 jobs.json 的，所以这里按 3 秒 TTL 建一次索引，
 * 避免每次轮询都把 jobs.json 读一遍。
 */
const recipeIndexCache = { at: 0, map: new Map() };

function recipeIndex() {
  const now = Date.now();
  if (now - recipeIndexCache.at < 3000) return recipeIndexCache.map;
  const map = new Map();
  for (const job of listJobs() ?? []) {
    if (job === null || typeof job !== 'object') continue;
    if (typeof job.promptId !== 'string' || job.promptId === '') continue;
    const recipe = typeof job.recipe === 'string' ? job.recipe.trim() : '';
    const label = recipe !== '' ? recipe : String(job.workflowName ?? '').replace(/^recipe:/, '').trim();
    if (label !== '') map.set(job.promptId, label);
  }
  recipeIndexCache.at = now;
  recipeIndexCache.map = map;
  return map;
}

/** 日志候选：插件直启的那份 + 网关那份，监控每次取最新写入的。 */
function monitorLogPaths() {
  const paths = [comfyLogPath()];
  try {
    const { gatewayRoot } = resolveConnection();
    if (typeof gatewayRoot === 'string' && gatewayRoot !== '') paths.push(join(gatewayRoot, 'comfy.log'));
  } catch {
    /* 配置不全时只用自己的日志：监控不该因为路径没配就整体不可用 */
  }
  return paths;
}

/**
 * 拿到（必要时创建并启动）监控，并把 clientId 对齐到最近一次提交。
 * clientId 变了就重连：新身份才能收到新任务的 executing / progress。
 */
function monitorNow() {
  if (monitorHandle.monitor === undefined) {
    let port = 8188;
    try {
      port = Number(resolveConnection().port) || 8188;
    } catch {
      /* 用默认 8188 */
    }
    const record = lastSubmit();
    monitorHandle.monitor = createMonitor({
      port,
      logPaths: monitorLogPaths(),
      // 兜底也必须是同一个身份：第一次提交前监控就以它连上，之后不必再重连。
      clientId: record?.clientId ?? STUDIO_CLIENT_ID,
      resolveRecipe: (promptId) => recipeIndex().get(promptId),
    });
    monitorHandle.monitor.start();
  }
  const record = lastSubmit();
  if (typeof record?.clientId === 'string') monitorHandle.monitor.setClientId(record.clientId);
  return monitorHandle.monitor;
}

function stopMonitor() {
  if (monitorHandle.monitor !== undefined) {
    monitorHandle.monitor.stop();
    monitorHandle.monitor = undefined;
  }
  closeStudioLog();
}

/* ------------------------------------------------------------------ *
 * 运行记录与补跑轮询（Task 12）
 *
 * 提交成功那一刻把工作流落成 <stateDir>/runs/<promptId>.json（runs.js），
 * 之后每 2 秒读一次 ComfyUI 的 /history/<id>：一进历史就合并产物并停表。
 * 只按 promptId 查，**不依赖 WebSocket 的 clientId** —— 别的客户端（面板刷新、
 * 另一个会话、命令行）提交的任务照样能补齐产物，因为 /history 是服务端全局的。
 * ------------------------------------------------------------------ */

/** 轮询节奏与上限（spec C）：2 秒一次，最多 60 分钟，连续 3 次传输失败就放弃。 */
const RUN_POLL = {
  intervalMs: 2_000,
  // 长队列里几十条记录要合并产物，每 2 秒打一次 /history 会把 ComfyUI 拖慢；
  // 跑得越久的记录越不急，按年龄退避到 8 / 15 秒。
  slowIntervalMs: 8_000,
  idleIntervalMs: 15_000,
  timeoutMs: 60 * 60 * 1000,
  maxFailures: 3,
  // 一次 push 十几条时，上限太小会让后面的记录永远停在 queued（拿不到 /history 合并）。
  // 超出的不再丢弃，进 waiting 队列，前面的记录一停表就补位。
  maxPollers: 24,
  keep: 500,
};

/** 默认取历史：连不上就算一次传输失败（由轮询器计数）。 */
async function fetchHistoryEntry(promptId) {
  const { client } = await connect(false);
  if (client === undefined) throw new ComfyError('ComfyUI 未运行', 503);
  // 单条 /history 最多等 10 秒：客户端默认 30 秒，一条卡住就会把整轮对账
  // （预算 8 秒）和 reconcileHandle.running 一起占死，期间别的触发全部被复用掉。
  let timer;
  try {
    return await Promise.race([
      client.history(promptId),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('读 /history 超时（10 秒）')), 10_000);
        timer?.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 补跑轮询器工厂。默认值走真 ComfyUI；host-smoke 用 fetchHistory 注入假 client。
 * 定时器一律 unref：记录追踪不能把 DSH 进程钉住。
 */
export function createRunTracker(options = {}) {
  const stateDir = typeof options.stateDir === 'string' ? options.stateDir : STATE_DIR;
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs > 0 ? options.intervalMs : RUN_POLL.intervalMs;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : RUN_POLL.timeoutMs;
  const maxFailures = Number.isFinite(options.maxFailures) && options.maxFailures > 0 ? options.maxFailures : RUN_POLL.maxFailures;
  const maxPollers = Number.isFinite(options.maxPollers) && options.maxPollers > 0 ? options.maxPollers : RUN_POLL.maxPollers;
  const fetchHistory = typeof options.fetchHistory === 'function' ? options.fetchHistory : fetchHistoryEntry;
  const onDone = typeof options.onDone === 'function'
    ? options.onDone
    : () => {
      try {
        // 有产物的记录不参与 keep 计数、只瘦身：剪掉它们会让图库里的产物永久变成孤儿。
        pruneRuns(stateDir, { keep: RUN_POLL.keep, protectedIds: promptIdsWithOutputs(stateDir) });
      } catch { /* 剪枝失败不影响记录 */ }
    };

  const pollers = new Map();
  /** 超过 maxPollers 时在这里排队等补位：以前是直接丢掉，那些记录就永远停在 queued。 */
  const waiting = [];

  /**
   * 下一拍什么时候来：跑得越久越不急。
   * 2 秒是一开始要的（用户盯着条），15 秒是长队列时的上限（几十条记录一起打 /history 没意义）。
   */
  function intervalFor(entry) {
    const slow = Number.isFinite(options.slowIntervalMs) && options.slowIntervalMs > 0
      ? options.slowIntervalMs
      : RUN_POLL.slowIntervalMs;
    const idle = Number.isFinite(options.idleIntervalMs) && options.idleIntervalMs > 0
      ? options.idleIntervalMs
      : RUN_POLL.idleIntervalMs;
    const age = Date.now() - entry.startedAt;
    if (age < 60_000) return intervalMs;
    if (age < 10 * 60_000) return Math.max(intervalMs, slow);
    return Math.max(intervalMs, idle);
  }

  /** 用一次性的 setTimeout 串起下一拍：间隔能随任务年龄变，setInterval 做不到。 */
  function schedule(promptId) {
    const entry = pollers.get(promptId);
    if (entry === undefined) return;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    const timer = setTimeout(() => {
      void tick(promptId).finally(() => {
        if (pollers.has(promptId)) schedule(promptId);
      });
    }, intervalFor(entry));
    timer?.unref?.();
    entry.timer = timer;
  }

  /** 有空位就把 waiting 里最老的一条提上来。 */
  function promote() {
    while (waiting.length > 0 && pollers.size < maxPollers) {
      const next = waiting.shift();
      if (next === undefined || pollers.has(next)) continue;
      start(next);
    }
  }

  function stop(promptId) {
    const entry = pollers.get(promptId);
    if (entry !== undefined) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      pollers.delete(promptId);
    }
    // 清掉等待位：显式停下（取消 / 清空队列）的任务不该在补位时又活过来。
    const at = waiting.indexOf(String(promptId ?? ''));
    if (at >= 0) waiting.splice(at, 1);
    if (entry === undefined) return false;
    promote();
    return true;
  }

  function stopAll() {
    waiting.length = 0;
    for (const promptId of [...pollers.keys()]) stop(promptId);
  }

  /**
   * 放弃追踪：状态留在「进行中」（queued 直接记成 running），绝不编造 done/error。
   * 原因写进一条 warn —— 记录本身不猜，面板也不会看到假完成。
   */
  function abandon(promptId, reason) {
    stop(promptId);
    // 状态一个字都不改：abandon 只代表「本进程不再盯这条」，既不等于失败，也不等于开始跑。
    // 以前把 queued 直接写成 running，长队列里会与周期对账互相拉扯（对账改回 queued、
    // 超时又改回 running），面板上于是长期显示「运行中」而任务其实还在排队。
    console.warn(`[comfy-studio] 运行记录 ${promptId} ${reason}，停止追踪，状态保持原样。`);
  }

  async function tick(promptId) {
    const entry = pollers.get(promptId);
    if (entry === undefined) return;
    if (Date.now() - entry.startedAt > timeoutMs) {
      // 超时放弃：状态留在 running，不编造完成。
      abandon(promptId, `提交后超过 ${Math.round(timeoutMs / 60000)} 分钟仍未进 /history`);
      return;
    }
    let history;
    try {
      history = await fetchHistory(promptId);
    } catch {
      if (!pollers.has(promptId)) return;
      entry.failures += 1;
      if (entry.failures >= maxFailures) abandon(promptId, `连续 ${entry.failures} 次读 /history 失败`);
      return;
    }
    if (!pollers.has(promptId)) return; // 等历史期间被 dispose / stopAll 了
    entry.failures = 0;
    if (history === undefined || history === null) return; // 还没进历史，下一拍再来
    const status = history !== null && typeof history === 'object' && history.status !== null && typeof history.status === 'object' ? history.status : {};
    const terminal = status.completed === true || status.status_str === 'success' || status.status_str === 'error';
    if (!terminal) return;
    recordHistory(stateDir, promptId, history);
    stop(promptId);
    try { onDone(promptId); } catch { /* 剪枝/回调失败不影响记录 */ }
  }

  /**
   * 一条记录「已经等了多久」的起点：优先用记录自己的提交时间。
   * 用 track 的那一刻做起点会把排队时长算漏 —— 长队列里一条任务可能先排 50 分钟、
   * 再跑 8 分钟，「60 分钟还没进 history」就该从提交算起。
   */
  function startedAtOf(promptId) {
    try {
      const run = readRun(stateDir, promptId);
      const ms = Date.parse(run?.at ?? '');
      if (Number.isFinite(ms)) return ms;
    } catch {
      /* 读不到就用现在 */
    }
    return Date.now();
  }

  function start(id) {
    if (pollers.has(id)) return;
    const entry = { failures: 0, startedAt: startedAtOf(id), timer: undefined };
    pollers.set(id, entry);
    schedule(id);
  }

  /**
   * 盯上一条记录。满了就进 waiting 排队，**不丢**：
   * 丢掉的记录没有任何东西会再把它从 queued 推到终态，面板上就永远是一条假排队。
   */
  function track(promptId) {
    const id = String(promptId ?? '');
    if (id === '') return false;
    if (pollers.has(id)) return true;
    if (waiting.includes(id)) return true;
    if (pollers.size >= maxPollers) {
      waiting.push(id);
      return false;
    }
    start(id);
    return true;
  }

  return {
    track,
    stop,
    stopAll,
    active: () => [...pollers.keys()],
    waiting: () => [...waiting],
  };
}

/** 插件自己用的那一个轮询器：与进程同寿，dispose 时 stopAll。 */
const runTracker = createRunTracker();

/* ------------------------------------------------------------------ *
 * 对账：把「队列里没有、/history 里也没有」的记录判成 lost
 *
 * 为什么必须有它：runs/*.json 是落盘的，ComfyUI 的队列与 /history 都在内存里。
 * DSH 一重启，内存里的轮询器全丢；ComfyUI 若也重启过，那条记录就再没有任何东西
 * 会把它从 queued/running 推到终态 —— 面板「运行记录」里于是永远挂着一堆假排队。
 * 这里每次触发都做一次三态核对：
 *   在队列里 → 按队列修正状态，并重新盯上；
 *   有历史   → 合并产物；
 *   都没有   → 判 lost 并写清原因（不再是「排队中」）。
 * ------------------------------------------------------------------ */

const RECONCILE = {
  /** 两次对账的最小间隔：面板每 3 秒轮询 /monitor，不能每拍都去扫一遍记录。 */
  minIntervalMs: 30_000,
  /** 刚提交的记录给一段宽限：它可能还在 /prompt 的返回路上，尚未进 /queue。 */
  graceMs: 45_000,
  /** 单轮对账的时间预算：超了就留到下一轮，绝不因为对账把接口拖住。 */
  budgetMs: 8_000,
  /** 一次最多核对多少条：只有 open 状态的记录会被检查，这里再给个上限兜底。 */
  maxChecks: 60,
};

const reconcileHandle = { at: 0, running: undefined, last: undefined };

async function reconcileWork() {
  let client;
  try {
    const connected = await connect(false);
    client = connected.client;
  } catch {
    return { status: 'offline', reason: '读不到 ComfyUI 连接配置' };
  }
  if (client === undefined) return { status: 'offline', reason: 'ComfyUI 未运行' };
  let queue;
  try {
    queue = await client.queue();
  } catch (error) {
    return { status: 'offline', reason: '读 /queue 失败：' + (error instanceof Error ? error.message : String(error)) };
  }

  // 队列是服务端唯一权威的「还活着」的证据：先记录每条的任务状态。
  const live = new Map();
  for (const entry of Array.isArray(queue?.queue_running) ? queue.queue_running : []) {
    if (typeof entry?.[1] === 'string' && entry[1] !== '') live.set(entry[1], 'running');
  }
  for (const entry of Array.isArray(queue?.queue_pending) ? queue.queue_pending : []) {
    if (typeof entry?.[1] === 'string' && entry[1] !== '' && !live.has(entry[1])) live.set(entry[1], 'queued');
  }

  const stale = listStaleRuns(STATE_DIR, { limit: RECONCILE.maxChecks });
  const started = Date.now();
  const result = { status: 'ok', checked: 0, resumed: 0, recovered: 0, lost: 0, skipped: 0, live: live.size };

  for (const run of stale) {
    const id = run !== null && typeof run === 'object' && typeof run.promptId === 'string' ? run.promptId : '';
    if (id === '') continue;
    result.checked += 1;

    const liveStatus = live.get(id);
    if (liveStatus !== undefined) {
      if (run.status !== liveStatus) {
        try { updateRun(STATE_DIR, id, { status: liveStatus }); } catch { /* 写不进去就下一轮 */ }
      }
      // 重启后轮询器是空的：还活着的任务必须重新盯上，否则产物永远不会合并。
      runTracker.track(id);
      result.resumed += 1;
      continue;
    }

    const ageMs = Date.now() - Date.parse(run.at ?? run.updatedAt ?? '');
    if (Number.isFinite(ageMs) && ageMs < RECONCILE.graceMs) {
      result.skipped += 1;
      continue;
    }
    if (Date.now() - started > RECONCILE.budgetMs) {
      result.skipped += 1;
      continue;
    }

    let history;
    try {
      history = await fetchHistoryEntry(id);
    } catch {
      // 读不到不是「任务不存在」的证据：这一轮跳过，下一轮再说。
      result.skipped += 1;
      continue;
    }
    if (history !== undefined && history !== null) {
      recordHistory(STATE_DIR, id, history);
      runTracker.track(id); // 可能还差最后一步收敛，让它自己补齐
      result.recovered += 1;
      continue;
    }
    markLost(STATE_DIR, id, { reason: 'ComfyUI 的队列与历史里都没有这条任务（实例重启或队列被清空）' });
    runTracker.stop(id);
    result.lost += 1;
  }

  return result;
}

/**
 * 对账入口：30 秒节流，同一时刻只跑一轮，永不抛。
 * 对账是旁路 —— /runs 不能因为 ComfyUI 慢就变成 500。
 */
export async function reconcileRuns(options = {}) {
  if (reconcileHandle.running !== undefined) return reconcileHandle.running;
  const now = Date.now();
  if (options.force !== true && now - reconcileHandle.at < RECONCILE.minIntervalMs) {
    return reconcileHandle.last ?? { status: 'skipped' };
  }
  reconcileHandle.at = now;
  reconcileHandle.running = reconcileWork()
    .catch((error) => ({ status: 'error', reason: error instanceof Error ? error.message : String(error) }))
    .then((result) => {
      reconcileHandle.last = { ...result, at: new Date().toISOString() };
      reconcileHandle.running = undefined;
      // 只在真的动了记录时打一行：静默的对账不该每 30 秒刷一次日志。
      if (result.status === 'ok' && (result.lost > 0 || result.recovered > 0 || result.resumed > 0)) {
        console.info('[comfy-studio] 对账：检查 ' + String(result.checked) + ' 条，回到队列 ' + String(result.resumed)
          + '，合并历史 ' + String(result.recovered) + '，判失效 ' + String(result.lost) + '，跳过 ' + String(result.skipped));
      }
      return reconcileHandle.last;
    });
  return reconcileHandle.running;
}

/**
 * 一条运行记录的开始：落盘 + 盯上它的 /history。
 * 记录是旁路，写失败也不能把已经成功的提交打成失败，所以这里一律吞掉异常。
 */
function startRunRecord(input) {
  try {
    const run = recordSubmit(STATE_DIR, input);
    runTracker.track(run.promptId);
    // 提交用的 clientId 只有监控知道（ComfyUI 的 executing / progress 是单播给它的）。
    // 每次提交都对齐一次：图像与视频走的是同一条路，谁都不该缺节点高亮。
    try { monitorNow(); } catch { /* 监控起不来不影响记录 */ }
    return run;
  } catch (error) {
    console.warn('[comfy-studio] 运行记录写入失败（已提交的任务不受影响）：' + (error instanceof Error ? error.message : String(error)));
    return undefined;
  }
}

/**
 * 代理一个 client，只为抓住 runRecipe 内部真正入队的那张图与 promptId。
 * runRecipe 会自己建 client，而工作流在它内部被 H3/Qwen 钩子改过（秒转帧、参考图接线），
 * 所以只能在 submit 这一层取值 —— 拿配方原图重建是错的。
 */
function captureClient(client, onSubmitted) {
  if (client === undefined || client === null) return undefined;
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop !== 'submit') return value.bind(target);
      return async (workflow, options = {}) => {
        const clientId = typeof options.clientId === 'string' && options.clientId !== '' ? options.clientId : STUDIO_CLIENT_ID;
        const queued = await value.call(target, workflow, { ...options, clientId });
        try { onSubmitted({ workflow, promptId: queued.promptId, clientId }); } catch { /* 记录不打断运行 */ }
        return queued;
      };
    },
  });
}

/* ------------------------------------------------------------------ *
 * HTTP plumbing
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 面板票据（认证面 1）
 *
 * 目标不是"防外人"，而是"让每次控制都留下一条任务记录"：写操作必须带票据，
 * 而票据只能从 DSH 页面或工具拿到。媒体走签名 URL（<img> 带不了 header）。
 *
 * 强度要说清楚：票据挡得住"本机其它进程顺手 curl"，挡不住"能读 DSH 页面内存的攻击者"。
 * 真正的强制点在 8188 的 dsh_guard（宿主 token）与 19488 的双凭证。
 * ------------------------------------------------------------------ */

const TICKET_TTL_MS = 12 * 3600_000;
/** 不需要票据的路径：状态查询与媒体读取（媒体另有签名 URL 加强）。 */
const PUBLIC_SUFFIXES = new Set(['status', 'output', 'view', 'ticket']);

export function issueTicket(claims = {}) {
  const payload = Buffer.from(JSON.stringify({
    v: 1,
    kind: typeof claims.kind === 'string' ? claims.kind : 'ui',
    scope: Array.isArray(claims.scope) && claims.scope.length > 0 ? claims.scope : ['read', 'write'],
    jti: randomBytes(8).toString('hex'),
    iat: Date.now(),
    exp: Date.now() + TICKET_TTL_MS,
  })).toString('base64url');
  const mac = createHmac('sha256', hostToken()).update(payload).digest('base64url');
  return payload + '.' + mac;
}

/**
 * 票据 scope：GET/HEAD 只读，其余方法写。
 * 这不是装饰——同一条 path 上 GET 与 POST 共存的（queue / library）必须按**本次方法**取 scope，
 * 否则"只读票"能打写接口，scope 就等于没做。
 */
export function needOf(method) {
  const normalized = String(method ?? 'GET').toUpperCase();
  return normalized === 'GET' || normalized === 'HEAD' ? 'read' : 'write';
}

export function verifyTicket(ticket, need) {
  const raw = typeof ticket === 'string' ? ticket.trim() : '';
  const at = raw.lastIndexOf('.');
  if (at <= 0) return undefined;
  const payload = raw.slice(0, at);
  const mac = raw.slice(at + 1);
  if (mac === '') return undefined;
  const expect = createHmac('sha256', hostToken()).update(payload).digest('base64url');
  const given = Buffer.from(mac);
  const wanted = Buffer.from(expect);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return undefined;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (claims === null || typeof claims !== 'object' || Array.isArray(claims)) return undefined;
  if (!Number.isFinite(claims.exp) || claims.exp < Date.now()) return undefined;
  if (need !== undefined && !(Array.isArray(claims.scope) && claims.scope.includes(need))) return undefined;
  return claims;
}

/** 媒体签名 URL：id + 过期时间一起签，地址不可枚举、不可伪造。 */
export function signMediaUrl(id, ttlMs) {
  const ttl = Number.isFinite(ttlMs) ? ttlMs : 7 * 24 * 3600_000;
  const exp = Date.now() + ttl;
  const sig = createHmac('sha256', hostToken()).update(String(id) + '|' + exp).digest('base64url').slice(0, 32);
  return PREFIX + 'output?id=' + encodeURIComponent(String(id)) + '&exp=' + exp + '&sig=' + sig;
}

/** 校验媒体签名；缺参数回 'absent'，不匹配回 'invalid'，通过回 'ok'。 */
export function verifyMediaSig(id, exp, sig) {
  if (exp === undefined || exp === null || sig === undefined || sig === null || String(exp) === '' || String(sig) === '') return 'absent';
  const at = Number(exp);
  if (!Number.isFinite(at) || at < Date.now()) return 'invalid';
  const expect = createHmac('sha256', hostToken()).update(String(id) + '|' + at).digest('base64url').slice(0, 32);
  const given = Buffer.from(String(sig));
  const wanted = Buffer.from(expect);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return 'invalid';
  return 'ok';
}

/** authMode：enforce（默认）/ warn / off。warn 只告警不拦，便于排障。 */
function authModeOf() {
  try {
    const own = JSON.parse(readFileSync(join(STATE_DIR, 'config.json'), 'utf8'));
    const mode = String(own?.authMode ?? '').trim().toLowerCase();
    return mode === 'off' || mode === 'warn' ? mode : 'enforce';
  } catch {
    return 'enforce';
  }
}

/** 从 node req 或 fetch Request 上取 header（两种形态都在用）。 */
function headerOf(req, name) {
  const headers = req !== null && typeof req === 'object' ? req.headers : undefined;
  if (headers === undefined || headers === null) return '';
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return typeof value === 'string' ? value : '';
  }
  const value = headers[name] ?? headers[String(name).toLowerCase()];
  return typeof value === 'string' ? value : '';
}

const TICKET_401 = { error: '缺少有效票据：面板操作请从 DSH 页面发起（工具调用不受影响）；也可以 GET /api/comfy-studio/ticket 取一张。' };

/**
 * GET ticket —— 取一张面板票据。
 *
 * 只认 loopback Host：这不是身份（本机进程都能伪造），是"别把票据发给外部来源"的防呆。
 * DSH 页面若拿到 index-inject 注入的 __CFS_TICKET__，根本不需要调这里。
 */
async function handleTicket(req, res) {
  const host = headerOf(req, 'host').toLowerCase();
  const loopback = host === '' || host.startsWith('127.0.0.1') || host.startsWith('localhost') || host.startsWith('[::1]');
  if (!loopback) throw new ComfyError('票据只发给本机面板：' + host, 403);
  sendJson(res, 200, {
    ticket: issueTicket({ kind: 'ui', scope: ['read', 'write'] }),
    ttlMs: TICKET_TTL_MS,
    authMode: authModeOf(),
  });
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function fail(res, error) {
  const status = error instanceof ComfyError && error.status ? error.status : 500;
  sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
}

function params(req) {
  return new URL(req.url ?? '/', 'http://127.0.0.1').searchParams;
}

async function readBody(req, limit = 48 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new ComfyError('请求体过大', 413);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  if (raw.length === 0) return undefined;
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ComfyError('请求体不是合法 JSON', 400);
  }
}

function crossSite(req) {
  return req.headers['sec-fetch-site'] === 'cross-site';
}

/* ------------------------------------------------------------------ *
 * node 风格 handler 的 Fetch 桥
 *
 * DSH 对 /api 只开一条 prefix 路由（client/connection/src/index.ts:147-160），
 * 它的 handler 先 connection.admit(req)，没有浏览器 cookie 就直接 401 —— 宿主
 * 把鉴权放在 prefix 内部，插件自己的 exact 路由永远轮不到。官方给插件留的出口是
 * ctx.connection.fetch.register：createSharedFetchHandler 在鉴权通过后先查这张表
 * （rpc-host.ts:212-223），命中即由插件回答，不再经过 RPC 拦截器。
 *
 * 这些 handler 全是 node 风格（req/res + readBody / sendJson / stream.pipe），
 * 所以桥的方向是 Fetch -> node -> Fetch，而不是把 25 个 handler 重写一遍。
 * ------------------------------------------------------------------ */

/** Fetch 形态的 JSON 响应：方法不符这类不必进 sink 的提前返回走这里。 */
function jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return new Response(text, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(text)),
    },
  });
}

/**
 * 把 Fetch Request 还原成 handler 认识的 node 请求：url 取 pathname + search
 * （params() 只读 req.url），headers 摊平成单层普通对象（crossSite 只读一个键），
 * body 用 Readable.fromWeb —— readBody 的 for await 与 upload 的逐块累加都不用改。
 */
function toNodeRequest(request) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const req = request.body === null ? Readable.from([]) : Readable.fromWeb(request.body);
  req.method = (request.method ?? 'GET').toUpperCase();
  req.url = url.pathname + url.search;
  req.headers = headers;
  req.httpVersion = '1.1';
  // 少数分支读 socket.remoteAddress 判断来源；Fetch 这一层只可能是本机宿主。
  req.socket = { remoteAddress: '127.0.0.1', encrypted: false };
  return req;
}

/**
 * 捕获式 node 响应：只实现 handler 真正用到的那几样（writeHead / setHeader /
 * write / end / destroy / on('close')），字节直接进 PassThrough。
 * 不在内存里攒完整 body —— 图库要放 mp4，几十上百 MB 不能整体驻留。
 */
class CaptureResponse extends Writable {
  constructor() {
    super();
    this.statusCode = 200;
    this.headWritten = false;
    this.headerMap = new Map();
    this.bodyStream = new PassThrough();
    // 客户端中途断开时 bodyStream 会被 destroy，没有 error 监听会变成 uncaughtException。
    this.bodyStream.on('error', () => {});
  }

  setHeader(name, value) {
    this.headerMap.set(String(name).toLowerCase(), String(value));
  }

  getHeader(name) {
    return this.headerMap.get(String(name).toLowerCase());
  }

  removeHeader(name) {
    this.headerMap.delete(String(name).toLowerCase());
  }

  writeHead(status, headers) {
    this.statusCode = status;
    this.headWritten = true;
    if (headers !== undefined && headers !== null) {
      for (const [key, value] of Object.entries(headers)) this.setHeader(key, value);
    }
    return this;
  }

  _write(chunk, encoding, callback) {
    if (this.bodyStream.destroyed) {
      callback();
      return;
    }
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding === 'buffer' ? 'utf8' : encoding ?? 'utf8');
    // 消费端（bridge）还没开始读时先把数据压在这里，靠 Writable 的背压停住生产者。
    if (this.bodyStream.write(buffer)) callback();
    else this.bodyStream.once('drain', callback);
  }

  _final(callback) {
    if (!this.bodyStream.destroyed) this.bodyStream.end();
    callback();
  }

  _destroy(error, callback) {
    if (!this.bodyStream.destroyed) this.bodyStream.destroy();
    callback(error);
  }

  toResponse() {
    const status = Number.isInteger(this.statusCode) && this.statusCode >= 200 && this.statusCode <= 599 ? this.statusCode : 200;
    const headers = new Headers();
    for (const [key, value] of this.headerMap) headers.set(key, value);
    // 断开/出错后 bodyStream 已销毁：回空 body，不要把一条坏的流交给 bridge。
    if (this.bodyStream.destroyed) return new Response(null, { status, headers });
    if (status === 204 || status === 304) return new Response(null, { status, headers });
    return new Response(Readable.toWeb(this.bodyStream), { status, headers });
  }
}

/**
 * 流式版本的 CaptureResponse：多一个「头部就绪」信号（M5-SSE）。
 *
 * 旧类的 Response 只能等 handler 结算之后再取（toFetchRoute 里 await handler），
 * 长连接永远结算不了，于是 SSE 一个字节也发不出去。这里把 headReady 提前到
 * writeHead / 首次 write / end 任一时刻，fetch 就能先交 Response、再让 handler 继续写。
 */
class StreamingCaptureResponse extends CaptureResponse {
  constructor() {
    super();
    this.headSettled = false;
    this.headReady = new Promise((resolve) => {
      this.resolveHead = resolve;
    });
  }

  settleHead(empty) {
    if (this.headSettled) return;
    this.headSettled = true;
    const status = Number.isInteger(this.statusCode) && this.statusCode >= 200 && this.statusCode <= 599 ? this.statusCode : 200;
    const headers = new Headers();
    for (const [key, value] of this.headerMap) headers.set(key, value);
    this.resolveHead({ status, headers, empty });
  }

  writeHead(status, headers) {
    const result = super.writeHead(status, headers);
    this.settleHead(false);
    return result;
  }

  _write(chunk, encoding, callback) {
    // handler 没写头就直接写体（极少数）：按 node 的默认 200 处理。
    if (!this.headWritten) this.headWritten = true;
    this.settleHead(false);
    return super._write(chunk, encoding, callback);
  }

  _final(callback) {
    // 既没写头也没写体 = 空响应（204 语义），交给 toStreamingFetchRoute 回 null body。
    this.settleHead(!this.headWritten);
    return super._final(callback);
  }
}

/**
 * 一条 ROUTES 表项 -> 一个 connection.fetch 路由的 fetch 函数。
 * 方法检查与错误映射跟原来的 webServer 包装逐字对齐：
 *   - 方法不符 -> 405 JSON（原包装就有的行为，不能因为换注册表就丢）
 *   - 带 report 的业务错误 -> { error, report }，其余 ComfyError -> 自己的 status
 */
function toFetchRoute(handler, method) {
  return async (request) => {
    if ((request.method ?? 'GET').toUpperCase() !== method) {
      return jsonResponse(405, { error: `只支持 ${method}` });
    }
    const res = new CaptureResponse();
    // 浏览器中途关页面/拖进度：把 Fetch 的 abort 传导给 handler 的 res.on('close')。
    if (request.signal !== undefined && typeof request.signal.addEventListener === 'function') {
      request.signal.addEventListener('abort', () => {
        res.destroy();
      }, { once: true });
    }
    try {
      await handler(toNodeRequest(request), res);
    } catch (error) {
      if (!res.destroyed) {
        if (error && typeof error === 'object' && 'report' in error) {
          sendJson(res, error.status ?? 400, { error: error.message, report: error.report });
        } else {
          fail(res, error);
        }
      }
    }
    // handler 已经写过头（含 stream.pipe(res) 的流式响应）就交给它自己 end：
    // 这里主动 end 会把还没流进来的视频字节截断成 0。只有「什么都没写」才兜底。
    if (!res.headWritten && !res.writableEnded && !res.destroyed) res.end();
    return res.toResponse();
  };
}

/**
 * 流式版本的 toFetchRoute（M5-SSE）：与它**只差两处**，其余（405、错误映射、abort 传导）
 * 逐条复用，避免两条出口在错误语义上漂移：
 *   1. 不 await handler：SSE 的 handler 装完定时器就返回，但即使它挂住也不能卡住 Response；
 *   2. 不等 handler 结算：头部一就绪就交 Response，body 是 handler 正在写的真流。
 */
export function toStreamingFetchRoute(handler, method) {
  return async (request) => {
    if ((request.method ?? 'GET').toUpperCase() !== method) {
      return jsonResponse(405, { error: `只支持 ${method}` });
    }
    const res = new StreamingCaptureResponse();
    if (request.signal !== undefined && typeof request.signal.addEventListener === 'function') {
      request.signal.addEventListener('abort', () => {
        if (!res.destroyed) res.destroy();
      }, { once: true });
    }
    // 不 await：长连接 handler 要一直挂着写帧，await 它等于永久挂起。
    void Promise.resolve(handler(toNodeRequest(request), res)).catch((error) => {
      if (res.destroyed) return;
      if (error && typeof error === 'object' && 'report' in error) {
        sendJson(res, error.status ?? 400, { error: error.message, report: error.report });
      } else {
        fail(res, error);
      }
      if (!res.writableEnded) res.end();
    });

    // 消费者取消（reader.cancel / 连接断开）会 destroy bodyStream：反过来收掉 handler，
    // 否则 res.on('close') 永远等不到，定时器就留在宿主里。
    res.bodyStream.once('close', () => {
      if (!res.writableEnded && !res.destroyed) res.destroy();
    });

    const info = await res.headReady;
    if (info.empty || info.status === 204 || info.status === 304) {
      return new Response(null, { status: info.status, headers: info.headers });
    }
    return new Response(Readable.toWeb(res.bodyStream), { status: info.status, headers: info.headers });
  };
}

/* ------------------------------------------------------------------ *
 * Route registration
 * ------------------------------------------------------------------ */

/** Connection + client, remembering which base answered. */
async function connect(force = false) {
  const { base, config } = await discoverBase(force);
  const client = base === undefined ? undefined : makeClient(requireBase(base), config.apiKey);
  return { base, config, client };
}

/**
 * 节点 schema 缓存（M5-B）：内存 → node_schema 表 → 8188。
 *
 * 为什么要持久化：/object_info 是 MB 级的，重启宿主后原来那份内存缓存就没了，
 * 面板一打开就要再下一遍。落库之后冷启动直接命中。
 * 取不到产物（dist 缺失 / 库打不开）时返回 null，nodeSchema 回落到本文件原有的内存缓存，
 * 于是 SQLite 出问题也不会把节点面板拖死。
 */
let nodeSchemaCache = null;
function schemaCacheWithStorage() {
  if (nodeSchemaCache !== null) return nodeSchemaCache;
  if (typeof runtimeModule?.NodeSchemaCache !== 'function' || typeof runtimeModule?.createDbSchemaStorage !== 'function') {
    return null;
  }
  try {
    nodeSchemaCache = new runtimeModule.NodeSchemaCache({
      storage: runtimeModule.createDbSchemaStorage(runtimeModule.storage().db),
      // 与旧实现的 240s 保持一致：缓存窗口是行为契约，不是性能参数。
      ttlMs: 240_000,
    });
    return nodeSchemaCache;
  } catch {
    nodeSchemaCache = null;
    return null;
  }
}

/** Live node schema, cached for a few minutes because /object_info is multi-MB. */
async function nodeSchema(client, force = false) {
  const cache = schemaCacheWithStorage();
  if (cache !== null) {
    try {
      // force 语义与旧实现一致：跳过已有缓存，重新取一份并覆盖持久化记录。
      if (force) cache.invalidate(client.base);
      return await cache.get(client.base, () => client.objectInfo());
    } catch {
      // 落回内存路径：持久化层坏了不该影响出图/建图。
    }
  }
  const now = Date.now();
  if (!force && schemaCache.nodes && schemaCache.base === client.base && now - schemaCache.at < 240_000) {
    return schemaCache.nodes;
  }
  const raw = await client.objectInfo();
  const nodes = compactObjectInfo(raw);
  schemaCache = { base: client.base, at: now, nodes };
  return nodes;
}

/* ------------------------------------------------------------------ *
 * Route handlers
 * ------------------------------------------------------------------ */

async function handleStatus(req, res) {
  // 后台对账：面板开着就会持续收敛，不必等用户点「刷新」。
  void reconcileRuns();
  let connected;
  try {
    connected = await connect(params(req).get('refresh') === '1');
  } catch (error) {
    // studioDir / python 没配置属于「离线」，不是服务端故障：面板的两灯照常渲染，
    // hint 直接带 resolveConnection() 那句修复指引，不让状态请求打成 500。
    if (!(error instanceof ComfyError)) throw error;
    sendJson(res, 200, {
      online: false,
      baseUrl: undefined,
      config: undefined,
      gpu: gpuInfo(),
      instances: instances(undefined),
      hint: error.message,
    });
    return;
  }
  const { base, config, client } = connected;
  if (base === undefined) {
    sendJson(res, 200, {
      online: false,
      baseUrl: undefined,
      config: { port: config.port, gatewayPort: config.gatewayPort, studioDir: config.studioDir, python: config.python, candidates: config.candidates },
      gpu: gpuInfo(),
      instances: instances(config),
      hint: 'ComfyUI 未监听。点「启动 ComfyUI」会先探活复用，没在跑就直接拉起 python main.py 再轮询到在线（8188 一套实例同时服务图像与视频）。',
    });
    return;
  }
  const [stats, queue] = await Promise.all([
    client.systemStats().catch(() => undefined),
    client.queue().catch(() => undefined),
  ]);
  const devices = Array.isArray(stats?.devices) ? stats.devices : [];
  sendJson(res, 200, {
    online: true,
    baseUrl: base,
    comfy: {
      version: stats?.system?.comfyui_version ?? stats?.system?.comfyui ?? undefined,
      python: stats?.system?.python_version,
      os: stats?.system?.os,
      devices: devices.map((d) => ({
        name: d.name,
        type: d.type,
        vramTotal: d.vram_total,
        vramFree: d.vram_free,
        torchVramTotal: d.torch_vram_total,
        torchVramFree: d.torch_vram_free,
      })),
      ramFree: stats?.system?.ram_free,
    },
    queue: {
      running: Array.isArray(queue?.queue_running) ? queue.queue_running.length : 0,
      pending: Array.isArray(queue?.queue_pending) ? queue.queue_pending.length : 0,
      runningIds: (queue?.queue_running ?? []).map((e) => e?.[1]).filter((v) => typeof v === 'string'),
      pendingIds: (queue?.queue_pending ?? []).map((e) => e?.[1]).filter((v) => typeof v === 'string'),
    },
    config: { port: config.port, gatewayPort: config.gatewayPort, studioDir: config.studioDir },
    instances: instances(config),
    // 对账是可观测的：面板/脚本不必等「记录看起来不对」才发现它没在跑。
    runs: { reconcile: reconcileHandle.last ?? null },
  });
}

async function handleStart(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const { base, config } = await connect(true);
  if (base !== undefined) {
    const who = managedInstance(config);
    // 只有「网关托管」的实例才算无需启动。未托管的实例（手动 python main.py、旧直启残留）
    // 继续往下走，由 startService 返回 foreign + howTo —— 否则用户点启动只会看到一句
    // 「已在线」，完全看不出这个实例根本不受管、换载和显存回收都会失败。
    if (who.managed) {
      sendJson(res, 200, {
        ok: true, already: true, managed: true, baseUrl: base, pid: who.recordPid,
        hint: 'ComfyUI 已在线且由网关托管（归属 pid ' + who.recordPid + '），无需再次启动。',
      });
      return;
    }
  }
  const gpu = gpuInfo();
  const result = await startService(config);
  if (result.ok) {
    sendJson(res, 200, { ok: true, ...result, gpu, hint: result.message });
    return;
  }
  sendJson(res, 503, { ok: false, error: result.message, ...result, gpu });
}

/**
 * 拉起常驻网关（19488）。面板顶栏「网关 ○」离线时点击就是走这里：
 * 网关在跑就复用，没在跑就 spawn qwen_gateway.py 并轮询到监听为止。
 */
async function handleGatewayStart(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const { config } = await connect(false);
  const result = await startGateway(config);
  sendJson(res, result.ok ? 200 : 503, result);
}

async function handleRelease(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const { config } = await connect(false);
  const result = releaseService(config);
  sendJson(res, result.ok ? 200 : 409, { ...result, gpu: gpuInfo(), instances: instances(config) });
}

async function handleNodes(req, res) {
  const query = params(req);
  const { client } = await connect(query.get('refresh') === '1');
  if (client === undefined) {
    sendJson(res, 200, { online: false, nodes: {}, categories: [], count: 0, hint: 'ComfyUI 未运行，节点库不可用。启动后自动加载。' });
    return;
  }
  const nodes = await nodeSchema(client, query.get('refresh') === '1');
  const search = (query.get('q') ?? '').trim().toLowerCase();
  const category = (query.get('category') ?? '').trim();
  const limit = Number(query.get('limit') ?? 0);
  const categories = new Map();
  const filtered = {};
  for (const [cls, def] of Object.entries(nodes)) {
    categories.set(def.category, (categories.get(def.category) ?? 0) + 1);
    if (category !== '' && !def.category.startsWith(category)) continue;
    if (search !== '' && !cls.toLowerCase().includes(search) && !def.category.toLowerCase().includes(search)) continue;
    filtered[cls] = def;
  }
  const keys = Object.keys(filtered);
  const finalNodes = limit > 0 ? Object.fromEntries(keys.slice(0, limit).map((k) => [k, filtered[k]])) : filtered;
  sendJson(res, 200, {
    online: true,
    count: keys.length,
    total: Object.keys(nodes).length,
    categories: [...categories.entries()].map(([path, n]) => ({ path, count: n })).sort((a, b) => a.path.localeCompare(b.path)),
    nodes: finalNodes,
  });
}

/**
 * 外部（脚本 / 其它客户端）直接 push 给 ComfyUI 的任务没有 runs 快照：
 * /queue 的 entry[2] 就是完整节点图，第一次见到就补一份，之后永远可查参数。
 * 队列本身就是最新的状态证据，所以顺带把 running/queued 标对，不留「永远排队中」。
 */
function adoptQueueSnapshot(list, status) {
  for (const entry of Array.isArray(list) ? list : []) {
    const promptId = typeof entry?.[1] === 'string' ? entry[1] : '';
    const graph = entry?.[2];
    if (promptId === '' || graph === null || typeof graph !== 'object' || Array.isArray(graph)) continue;
    try {
      let record = readRun(STATE_DIR, promptId);
      if (record === undefined) {
        recordSubmit(STATE_DIR, {
          promptId,
          source: 'external',
          workflow: graph,
          clientId: typeof entry?.[3]?.client_id === 'string' ? entry[3].client_id : '',
        });
        runTracker.track(promptId);
        record = readRun(STATE_DIR, promptId);
      }
      if (record === undefined) continue;
      // 终态保护：done / error / cancelled / lost 一律不再被队列降级。
      // 以前这里自写了一份不含 lost 的列表，于是被判死的记录一旦在过期队列快照里露出
      // 又被改回 queued —— 徽标说「排队」，详情里却还挂着「已失效」的理由。
      const terminal = isTerminalStatus(record.status);
      if (record.status !== status && !terminal) {
        updateRun(STATE_DIR, promptId, { status, lostReason: null, error: null });
      }
    } catch {
      /* 快照是旁路，写不进去不影响队列查询 */
    }
  }
}

async function handleQueue(req, res) {
  void reconcileRuns();
  const { client } = await connect(false);
  if (client === undefined) {
    sendJson(res, 200, { online: false, running: [], pending: [] });
    return;
  }
  const queue = await client.queue();
  const shape = (list) =>
    (Array.isArray(list) ? list : []).map((entry) => ({
      number: entry?.[0],
      promptId: entry?.[1],
      prompt: entry?.[2],
      extraData: entry?.[3],
    }));
  const running = shape(queue?.queue_running);
  const pending = shape(queue?.queue_pending);
  // 只读路由不改变队列本身；这里只顺手补旁路快照，异常已在函数内吞掉。
  adoptQueueSnapshot(running, 'running');
  adoptQueueSnapshot(pending, 'queued');
  sendJson(res, 200, { online: true, running, pending });
}

async function handleQueueOp(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 256 * 1024)) ?? {};
  const { client } = await connect(false);
  if (client === undefined) throw new ComfyError('ComfyUI 未运行', 503);
  if (body.clear === true) {
    await client.clearQueue();
    // 队列都清了，补跑轮询器没有继续盯的理由（否则每条要空转到 60 分钟超时）。
    runTracker.stopAll();
    sendJson(res, 200, { ok: true, cleared: true });
    return;
  }
  const ids = Array.isArray(body.delete) ? body.delete.map(String) : [];
  if (ids.length === 0) throw new ComfyError('delete 需要 prompt id 数组', 400);
  await client.deleteQueueItems(ids);
  for (const id of ids) runTracker.stop(id);
  sendJson(res, 200, { ok: true, deleted: ids });
}

export async function prepareWorkflow(body, client) {
  const raw = body.workflow;
  // 空对象/空数组/标量都按「没有 workflow」处理：否则 normalizeWorkflow 会抛普通 Error，
  // 调用方按 500 收口，用户看到的是 Internal Server Error 而不是能读的提示。
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length === 0) {
    throw new ComfyError('缺少 workflow：画布是空的，先加节点或从模板/库载入', 400);
  }
  let nodes;
  if (body.skipValidation !== true && client !== undefined) {
    nodes = await nodeSchema(client);
  }
  const normalized = normalizeWorkflow(raw, nodes);
  const clean = stripEditorFields(resolveRefs(normalized));
  const report = validateWorkflow(clean, nodes);
  if (body.validateOnly !== true && report.errors.length > 0) {
    throw Object.assign(new ComfyError(`工作流校验失败：${report.errors.slice(0, 6).join('；')}`, 400), { report });
  }
  return { workflow: clean, normalized, report };
}

/**
 * 这次提交的类别（Task 10 的记录富化）：带 recipe 的是「按配方跑」，其余是画布 POST /prompt。
 * 老记录没有 kind 字段，客户端一律按 workflowName 的 recipe: 前缀兜底，所以这里缺字段也不算坏。
 */
function jobShape(body) {
  const recipe = typeof body?.recipe === 'string' && body.recipe.trim() !== '' ? body.recipe.trim() : undefined;
  return { kind: recipe === undefined ? 'canvas' : 'recipe', recipe };
}

async function handlePrompt(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  const { client } = await connect(false);
  if (client === undefined) throw new ComfyError('ComfyUI 未运行，无法提交', 503);
  const { workflow, report } = await prepareWorkflow(body, client);
  if (body.validateOnly === true) {
    sendJson(res, 200, { ok: report.ok, report, workflow });
    return;
  }
  const promptId = typeof body.promptId === 'string' && /^[a-zA-Z0-9-]{6,64}$/.test(body.promptId) ? body.promptId : randomUUID();
  // clientId 用插件自己的固定身份：ComfyUI 只把 executing / progress 单播给这个 id，
  // 随机一个就等于让监控认不出这次提交（队列越长、前面正在跑的那条越看不到进度）。
  const clientId = STUDIO_CLIENT_ID;
  // 面板提交也走唯一入口：先落记录 + planned 占位，再入队。
  // 以前是"先提交、成功后才 startRunRecord"，一旦进程在两步之间挂掉，这次任务就是无主产物。
  let outcome;
  try {
    outcome = await submitTracked({
      workflow,
      origin: 'ui',
      source: 'canvas',
      promptId,
      clientId,
      front: body.front === true,
      waitSeconds: 0,
      // 队列列表要显示「工作流名-配方名」：名字与签名必须在提交那一刻记进 run 记录。
      workflowName: typeof body.name === 'string' ? body.name : '',
      libraryId: typeof body.libraryId === 'string' ? body.libraryId : undefined,
      workflowSig: workflowSignature(workflow),
    }, {
      client,
      stateDir: STATE_DIR,
      onBeforeSubmit: (run) => rememberJob({
        promptId: run.promptId,
        at: run.at,
        workflowName: typeof body.name === 'string' ? body.name : '',
        nodeCount: Object.keys(workflow).length,
        libraryId: typeof body.libraryId === 'string' ? body.libraryId : undefined,
        ...jobShape(body),
      }),
    });
  } catch (error) {
    // ComfyUI 的 400 带 node_errors：把「哪个节点哪个字段」翻成人能读的清单。
    const nodeErrors = error?.body?.node_errors;
    if (nodeErrors && typeof nodeErrors === 'object') {
      const lines = [];
      for (const [nodeId, detail] of Object.entries(nodeErrors)) {
        const cls = typeof detail?.class_type === 'string' ? detail.class_type : '';
        const messages = (Array.isArray(detail?.errors) ? detail.errors : [])
          .map((item) => item?.message || item?.type || '')
          .filter((text) => text !== '')
          .join('；');
        if (messages !== '' || cls !== '') lines.push(`节点 ${nodeId}${cls === '' ? '' : `(${cls})`}: ${messages || '参数不合法'}`);
      }
      if (lines.length > 0) {
        error.message = `ComfyUI 拒绝了工作流：${lines.slice(0, 8).join('｜')}`;
        error.report = { ok: false, errors: lines, warnings: report.warnings };
      }
    }
    throw error;
  }
  sendJson(res, 200, {
    ok: true,
    promptId: outcome.promptId,
    number: outcome.number,
    warnings: report.warnings,
    nodeErrors: outcome.nodeErrors,
  });
}

async function handleCancel(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 64 * 1024)) ?? {};
  const { client } = await connect(false);
  if (client === undefined) throw new ComfyError('ComfyUI 未运行', 503);
  if (body.clear === true) {
    await client.clearQueue();
    runTracker.stopAll();
    sendJson(res, 200, { ok: true, cleared: true });
    return;
  }
  if (typeof body.promptId !== 'string') throw new ComfyError('需要 promptId 或 clear:true', 400);
  const result = await client.cancel(body.promptId);
  // 中断了就别再盯 /history：轮询器空转到 60 分钟超时只是白烧请求。
  runTracker.stop(body.promptId);
  sendJson(res, 200, { ok: true, ...result });
}

async function handleHistory(req, res) {
  const query = params(req);
  const { client } = await connect(false);
  if (client === undefined) {
    sendJson(res, 200, { online: false, entry: undefined, files: [] });
    return;
  }
  const id = query.get('id');
  if (id === null || id === '') {
    const recent = await client.recentHistory(Number(query.get('limit') ?? 20));
    sendJson(res, 200, { online: true, recent: recent.map((entry) => ({ promptId: entry.promptId, status: entry.status?.status_str ?? 'unknown', outputs: Object.keys(entry.outputs ?? {}) })) });
    return;
  }
  const result = await client.outputs(id);
  sendJson(res, 200, { online: true, promptId: id, status: result.status, error: result.error, files: result.files });
}

/**
 * GET view?filename=&subfolder=&type=&w= —— 取 ComfyUI 的产物。
 *
 * 顺序：本地 ComfyUI 目录 → 代理落盘缓存 → 回源（带并发闸门，拿到就落盘）。
 * 前两步是毫秒级，只有这台机器上真正没见过的文件才会碰到 ComfyUI ——
 * 任务记录里的缩略图与输出预览因此不再受采样期排队影响（实测曾要 2.5-11.5 秒）。
 */
async function handleView(req, res) {
  const query = params(req);
  const filename = query.get('filename');
  if (filename === null || filename === '') throw new ComfyError('缺少 filename', 400);
  // 只认单段文件名：分隔符 / 通配符一律拒；localViewPath 里还会再挡一次路径穿越。
  if (!/^[^\\/:*?"<>|]{1,255}$/.test(filename)) throw new ComfyError(`filename 不合法：${filename}`, 400);
  const subfolder = query.get('subfolder') ?? '';
  const type = query.get('type') ?? 'output';
  const thumbId = viewThumbId(filename, subfolder, type);
  // output 用 ComfyUI 的递增命名（唯一且内容不变）→ 可以 immutable；
  // input/temp 会被同名覆盖 → 必须每次回源校验，否则一次错缓存能钉住 7 天。
  const kindOfType = String(type).trim().toLowerCase();
  const cacheControl = kindOfType === 'input' || kindOfType === 'temp'
    ? 'private, max-age=0, must-revalidate'
    : 'private, max-age=604800, immutable';

  // 1) ComfyUI 自己的目录（output/input/temp）：命中就直读磁盘，不碰 HTTP。
  const local = localViewPath(filename, subfolder, type);
  if (local !== undefined) {
    try {
      const stat = statSync(local);
      if (stat.isFile()) {
        await serveLocalMedia(req, res, local, stat.size, thumbId, local, cacheControl);
        return;
      }
    } catch { /* 不在本地：往下走 */ }
  }

  // 2) 代理缓存：这台机器上曾经取到过的产物，第二次起不再回源。
  //    两个前提：本地目录里原本有的文件被删了，就不能再拿旧缓存糊上去；
  //    缓存本身也有 TTL（ComfyUI 的 temp/input 会复用文件名，永久缓存是错的）。
  const cached = viewCachePath(filename, subfolder, type);
  // 「该有却没有」才算产物被删：本地子目录本身存在才成立。只看文件不存在的话，
  // studioDir 配错一格就会让整个缓存层静默失效（每次回源、写完永不读）。
  const localGone = local !== undefined && existsSync(dirname(local)) && !existsSync(local);
  if (!localGone) {
    try {
      const stat = statSync(cached);
      if (stat.isFile() && stat.size > 0 && Date.now() - stat.mtimeMs < VIEW_CACHE_TTL_MS) {
        await serveLocalMedia(req, res, cached, stat.size, thumbId, cached, cacheControl);
        return;
      }
    } catch { /* 没缓存 */ }
  }

  // 3) 回源：Range 请求（视频拖进度）原样转发；图片整块取回并落盘。
  const range = req.headers.range;
  const outcome = await withViewSlot(async () => {
    const { client } = await connect(false);
    if (client === undefined) return { offline: true };
    // 注意：这里**不能**给 fetch 挂 AbortSignal.timeout。signal 会一路绑到 body 上，
    // 流式分支（视频、拖进度）在 15 秒后被一起砍断 —— header 已承诺的长度就短发了。
    // 超时只包住「整块读图片」这一段，见下面的 withTimeout。
    const response = await client.view({ filename, subfolder, type }, range ? { range } : {});
    if (!response.ok || response.body === null) return { failed: response.status };
    const contentType = response.headers.get('content-type') ?? guessContentType(filename);
    const encoded = response.headers.get('content-encoding');
    const uncompressed = encoded === null || encoded === 'identity';
    // 图片走「整块读完再一次写完」：writeHead 先声明长度再边读边发时，背压/并发时序
    // 会让 body 比 header 短，Chromium 判 net::ERR_CONTENT_LENGTH_MISMATCH 直接当坏图。
    if (range === undefined && uncompressed && /^image\//i.test(contentType)) {
      let bytes;
      try {
        bytes = Buffer.from(await withTimeout(response.arrayBuffer(), VIEW_SOURCE_TIMEOUT_MS, 'view body'));
      } catch {
        return { readFailed: true };
      }
      if (bytes.length > 0 && bytes.length <= VIEW_CACHE_MAX_BYTES) {
        try {
          mkdirSync(VIEW_CACHE_DIR, { recursive: true });
          const tmp = cached + '.' + process.pid + '.' + randomBytes(4).toString('hex') + '.tmp';
          writeFileSync(tmp, bytes);
          renameSync(tmp, cached);
        } catch { /* 缓存写不进去不影响这次响应 */ }
      }
      return { bytes, contentType };
    }
    return { response, contentType, encoded };
  });

  if (outcome.offline === true) throw new ComfyError('ComfyUI 未运行', 503);
  if (outcome.readFailed === true) throw new ComfyError('读取 ComfyUI 产物超时（' + VIEW_SOURCE_TIMEOUT_MS + 'ms）', 504);
  if (outcome.failed !== undefined) {
    sendJson(res, outcome.failed === 200 ? 502 : outcome.failed, { error: `ComfyUI /view 返回 ${outcome.failed}` });
    return;
  }
  if (outcome.bytes !== undefined) {
    // 长度取自实际读到的字节，header 与 body 不可能再对不上。
    res.writeHead(200, {
      'content-type': outcome.contentType,
      'content-length': String(outcome.bytes.length),
      'cache-control': cacheControl,
    });
    res.end(outcome.bytes);
    return;
  }

  const response = outcome.response;
  const headers = {
    'content-type': outcome.contentType,
    'cache-control': cacheControl,
    'accept-ranges': response.headers.get('accept-ranges') ?? 'bytes',
  };
  const contentRange = response.headers.get('content-range');
  if (contentRange !== null) headers['content-range'] = contentRange;
  const length = response.headers.get('content-length');
  // 只有未压缩的响应才能照搬 content-length，否则长度与实际字节不符、浏览器会截断。
  if (length !== null && (outcome.encoded === null || outcome.encoded === 'identity')) headers['content-length'] = length;
  res.writeHead(response.status === 206 ? 206 : 200, headers);
  // pipeline 而不是 pipe：源结束才 end、任一端出错就双向收尾，不会变成 uncaughtException。
  pipeline(Readable.fromWeb(response.body), res, (error) => {
    if (error === null || error === undefined || res.destroyed) return;
    try { res.destroy(); } catch { /* 已断开 */ }
  });
}

async function handleUpload(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.startsWith('multipart/form-data')) throw new ComfyError('需要 multipart/form-data', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024 * 1024) throw new ComfyError('上传文件过大', 413);
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const { client } = await connect(false);
  if (client === undefined) throw new ComfyError('ComfyUI 未运行', 503);
  const response = await client.raw('/upload/image', { method: 'POST', headers: { 'content-type': contentType }, body });
  const text = await response.text();
  if (!response.ok) throw new ComfyError(`上传失败：HTTP ${response.status}${text ? `：${text.slice(0, 200)}` : ''}`, response.status);
  sendJson(res, 200, text === '' ? {} : JSON.parse(text));
}

async function handleLibrary(req, res) {
  const query = params(req);
  const id = query.get('id');
  if (id !== null && id !== '') {
    const entry = readLibrary(id);
    sendJson(res, 200, entry);
    return;
  }
  sendJson(res, 200, { items: listLibrary() });
}

async function handleLibrarySave(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  if (!body.workflow || typeof body.workflow !== 'object') throw new ComfyError('缺少 workflow', 400);
  // newCopy 走 options 而不是塞进 body：saveLibrary 的 entry 是条目内容，选项是另一回事。
  // 两种键名都认：工具侧叫 new_copy，画布/浮层的 HTTP 载荷沿用 camelCase。
  const entry = saveLibrary(body, { newCopy: body.newCopy === true || body.new_copy === true });
  sendJson(res, 200, { ok: true, ...entry });
}

/**
 * GET library/attribution —— 每份配方属于哪个工作流 + 每个签名组的主条目。
 *
 * 纯转发：读盘、算距离、挑主条目都在 attribution.js（它同时 import comfy.js 与
 * recipes.js，是这个方向的唯一上层）。这里不缓存 —— 配方与库都是文件，用户刚存完
 * 就刷新面板，缓存会让归属落后一步。
 */
async function handleLibraryAttribution(req, res) {
  sendJson(res, 200, libraryAttribution());
}

/**
 * 磁盘上这份配方原文里有没有 ui 段。
 *
 * 为什么要读原文：loadRecipes 的 attachUi **总是**给内存对象补 ui —— 文件没写就按 params
 * 推导。拿那个 ui 去 saveRecipeUi 等于把推导值固化成用户从没写过的表单定义，
 * 所以只有原文真有这个键时才补回去。
 */
function storedRecipeHasUi(kind, id) {
  try {
    const data = JSON.parse(readFileSync(recipeFile(kind, id), 'utf8'));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return false;
    // 新模型把用户改过的表单存在 uiOverride；旧 `ui` 键只在迁移前的文件里出现。
    const stored = Object.hasOwn(data, 'uiOverride') ? data.uiOverride : (Object.hasOwn(data, 'ui') ? data.ui : undefined);
    if (stored === undefined) return false;
    // 原文有 ui 但非法：在写盘之前就抛（normalizeUi 的 400），而不是先重绑再补写失败。
    normalizeUi(stored);
    return true;
  } catch (error) {
    if (error instanceof ComfyError) throw error;
    return false;
  }
}

/**
 * 合并时的配方重绑：把归属在 from 名下的配方改挂到 into 上。
 *
 * 三件必须做对的事：
 *  1. **显式传 into 的 id**。saveRecipe 的 workflowId 是三态的：undefined = 沿用磁盘既有值。
 *     传 undefined 会把旧归属原样留住，合并看起来成功、配方还挂在被删掉的 id 上。
 *  2. **整份字段带回去**。saveRecipe 是整份 payload 重写：kind / name / workflow 必填，
 *     bind / params / output / label 漏一个就被洗掉。
 *  3. **ui 单独补**。saveRecipe 不写 ui（它只负责配方本体），所以原文有 ui 的要在重绑后
 *     saveRecipeUi 写回；原文没有的（ui 是推导出来的）不写。
 *
 * 一次 merge 只算一遍 attribution：要的是「合并前指向 from 的那批配方」。逐条重算会把
 * 已经改走的那批重新分组，白读一遍盘。
 */
function recipeRebinder() {
  const buckets = new Map();
  for (const [recipeId, workflowId] of Object.entries(libraryAttribution().map)) {
    const bucket = buckets.get(workflowId);
    if (bucket === undefined) buckets.set(workflowId, [recipeId]);
    else bucket.push(recipeId);
  }
  return (fromId, intoId) => {
    const ids = buckets.get(fromId) ?? [];
    // bind 属于工作流：合并时先把 from 的参数名映射并进 into，再重绑束。
    // 顺序不能反 —— 束重绑后 id 由 (into, params) 派生，但参数名能不能落到节点全靠 bind；
    // 不合并的话，合并完的束参数全部落空（看上去成功，跑起来静默不生效）。
    // from 已经没有条目时跳过（重试路径），不影响后面的重绑。
    try {
      const fromLib = readLibrary(fromId);
      const fromBind = bindOf(fromLib);
      if (Object.keys(fromBind).length > 0) {
        const intoLib = readLibrary(intoId);
        saveLibrary({
          id: intoId,
          name: intoLib.name,
          note: intoLib.note ?? '',
          tags: intoLib.tags ?? [],
          workflow: intoLib.workflow ?? {},
          bind: { ...bindOf(intoLib), ...fromBind },
        });
      }
    } catch {
      /* from 已经不在了：重绑照做，bind 以 into 现有为准 */
    }
    if (ids.length === 0) return ids;
    // 先把这批束全读出来并校验 ui：任何一条不合法都在写盘之前失败，不留半途状态。
    const rows = ids.map((recipeId) => {
      const recipe = readRecipe(recipeId);
      return { recipeId, recipe, hasStoredUi: storedRecipeHasUi(recipe.kind, recipeId) };
    });
    for (const row of rows) {
      // 束 id 由「工作流 + 参数」派生：换成 into 之后 id 会变，所以是「在新 id 下写一份，再删旧的」。
      // 写完再删的顺序不能反：中途失败时最差是两条同内容的束，不会一条都不剩。
      const saved = saveRecipe({
        kind: row.recipe.kind,
        name: row.recipe.name,
        label: row.recipe.label,
        params: row.recipe.params,
        workflowId: intoId,
        workflow: row.recipe.workflow,
        h3: row.recipe.h3,
        qwen: row.recipe.qwen,
      });
      if (saved.id !== row.recipeId) {
        try {
          deleteRecipe(row.recipeId);
        } catch {
          /* 旧束已经不在了：重绑本身已经成功 */
        }
      }
      if (row.hasStoredUi) saveRecipeUi(saved.id, row.recipe.ui);
    }
    return ids;
  };
}

/**
 * 合并前的整批预校验：把所有 from 名下会被重绑的配方一次性读出来，全部过 assertRecipeRebindable 与 normalizeUi。
 *
 * 为什么必须有这一层：`mergeLibraryEntries` 的校验段只校**等价性**，执行段是「一个 from 接一个」地
 * 重绑 + 删条目。只看单个 from 的预校验挡不住跨 from 的半途状态 —— from: ['wf-a','wf-b'] 时
 * wf-a 已经重绑并删掉、轮到 wf-b 才因为某份配方的 bind 含保留名（saveRecipe 抛 400）失败，
 * 接口回失败，wf-a 却已经没了。所以把「写盘时才会触发的数据校验」整体前移到一个批次里：
 * 任一条非法就整批 400，一个字节都不写。
 *
 * 校验用的就是落盘时那几个函数（saveRecipe 自己调的就是 assertRecipeRebindable，加上 ui 的
 * normalizeUi），不另写一套规则 —— 否则预校验放过、saveRecipe 当场抛，等于白做。
 * 曾经这里只查 bind 与 ui，漏掉「workflow 必须非空」（loadRecipes 读得进 {}、saveRecipe 写不出），
 * 结果与下面的跨 from 半途状态完全同形 —— 所以现在一律走复合校验，不再逐项拼。
 *
 * 顺序：这层在等价校验（409）之前。两个都是「整批拒绝、零写入」；同时命中时先报数据错误 ——
 * 数据本身不合法时，讨论它跟 into 是否等价没有意义。
 */
function assertRebindableRecipes(fromIds) {
  const targets = new Set();
  for (const raw of Array.isArray(fromIds) ? fromIds : []) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (id === '') continue;
    // 按归一化身份比对：comfy.js 内部会把 from 归到 safeId（'wf-a/' → 'wf-a'）再重绑，
    // 这里若用原串，'wf-a/' 名下的配方就漏检 —— 预校验报「没事」，执行段照样半途。
    targets.add(safeId(id));
  }
  if (targets.size === 0) return;
  const map = libraryAttribution().map;
  for (const [recipeId, workflowId] of Object.entries(map)) {
    if (!targets.has(workflowId)) continue;
    const recipe = readRecipe(recipeId);
    // 复合校验就是 saveRecipe 自己那一份（kind / name / workflow 非空 / bind / output），
    // 不再在这里拼规则：漏掉任何一条，执行段就会在「前几条 from 已删」之后才炸。
    assertRecipeRebindable(recipe);
    // ui 不进 saveRecipe 的 payload，但它会在重绑后由 saveRecipeUi 写回，所以同样要前置校验；
    // 只在原文真有 ui 键时查（推导出来的 ui 本来就不落盘）。
    if (storedRecipeHasUi(recipe.kind, recipeId)) normalizeUi(recipe.ui);
  }
}

/**
 * 合并的唯一入口：HTTP 路由与 comfy_workflow_merge 工具都走这里，两条路不可能一条有预校验、
 * 一条没有（工具直连 mergeLibraryEntries 时同样会踩跨 from 的半途状态）。
 */
function mergeWorkflows(from, into) {
  assertRebindableRecipes(from);
  return mergeLibraryEntries(from, into, { rebind: recipeRebinder() });
}

/**
 * POST library/merge —— 把几条重复的工作流合并成一条。
 *
 * 分工：等价校验与删条目在 comfy.js 的 mergeLibraryEntries（它先全量校验再写，variant 整批 409）；
 * 配方重绑在本文件 —— 这里同时持有 comfy.js 与 recipes.js，而 comfy.js 不许 import recipes.js（成环）。
 */
async function handleLibraryMerge(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 64 * 1024)) ?? {};
  if (!Array.isArray(body.from)) throw new ComfyError('缺少 from：要合并掉的工作流 id 数组', 400);
  if (typeof body.into !== 'string' || body.into.trim() === '') throw new ComfyError('缺少 into：要保留的工作流 id', 400);
  const result = mergeWorkflows(body.from, body.into);
  sendJson(res, 200, { ok: true, moved: result.moved, deleted: result.deleted });
}

async function handleLibraryDelete(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 64 * 1024)) ?? {};
  if (typeof body.id !== 'string' || body.id.trim() === '') throw new ComfyError('缺少 id', 400);
  sendJson(res, 200, { ok: true, ...deleteWorkflowWithRecipes(body.id, { recipes: body.recipes }) });
}

async function handleRecipeDelete(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 64 * 1024)) ?? {};
  if (typeof body.id !== 'string' || body.id.trim() === '') throw new ComfyError('缺少 id', 400);
  sendJson(res, 200, { ok: true, ...deleteOneRecipe(body.id) });
}

/**
 * 额外模板来源（全部只读，一个字节都不往这些目录写）：
 *  - ComfyUI 自己的 user/default/workflows：ComfyUI 前端「保存工作流」写这里；
 *  - ComfyUI 目录的同级 comfy-workflows / workflows：历史项目仓库就堆在这；
 *  - config.json 的 workflowDirs：想再加目录就写这个数组。
 * 只收「存在」的目录，坏路径静默跳过——扫描来源不该让模板列表整体失败。
 */
function extraTemplateRoots() {
  const dirs = [];
  let studioDir = '';
  try {
    const info = resolveConnection();
    studioDir = typeof info.studioDir === 'string' ? info.studioDir : '';
  } catch { studioDir = ''; }
  if (studioDir !== '') {
    const parent = dirname(studioDir);
    dirs.push(join(studioDir, 'user', 'default', 'workflows'));
    dirs.push(join(parent, 'comfy-workflows'));
    dirs.push(join(parent, 'workflows'));
  }
  try {
    const own = JSON.parse(readFileSync(join(STATE_DIR, 'config.json'), 'utf8'));
    if (Array.isArray(own && own.workflowDirs)) {
      for (const dir of own.workflowDirs) {
        if (typeof dir === 'string' && dir.trim() !== '') dirs.push(dir.trim());
      }
    }
  } catch { /* 没有 config.json 或坏 JSON：只用推导目录 */ }
  return dirs.filter((dir) => { try { return existsSync(dir); } catch { return false; } });
}

/**
 * 模板来源：(a) 本包自带的 workflows/；(b) 统一实例的
 * ~/.dsh/comfy-studio/workflows（**递归**扫，h3/ 子目录也在内）；(c) extraTemplateRoots()。
 * 已卸载的 dsh-h3-video 留下的 ~/.dsh/h3-video/workflows 不再作为来源：
 * 那是旧插件的尸体，扫它只会把 2 个过期模板当成真货。
 */
function templateRoots() {
  const roots = [];
  if (existsSync(BUNDLED_TEMPLATES)) roots.push(BUNDLED_TEMPLATES);
  roots.push(UNIFIED_TEMPLATES);
  for (const dir of extraTemplateRoots()) {
    if (!roots.includes(dir)) roots.push(dir);
  }
  return roots;
}

/** 递归列出一个根下的 .json，记下自己的目录与相对路径（相对路径用来认 h3/ 子树）。 */
function walkTemplateFiles(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.json')) continue;
      found.push({ dir, file: entry.name, relative: relative(root, full).split('\\').join('/') });
    }
  };
  walk(root);
  return found;
}

export function templateFiles() {
  const items = [];
  const seen = new Set();
  for (const root of templateRoots()) {
    for (const entry of walkTemplateFiles(root)) {
      const id = entry.file.replace(/\.json$/, '');
      if (seen.has(id)) continue;
      try {
        const workflow = JSON.parse(readFileSync(join(entry.dir, entry.file), 'utf8'));
        if (!workflow || typeof workflow !== 'object') continue;
        const nodes = Object.values(workflow).filter((n) => n && typeof n === 'object' && typeof n.class_type === 'string');
        if (nodes.length === 0) continue;
        const classes = [...new Set(nodes.map((n) => n.class_type))];
        // h3 标签看两件事：文件在 h3/ 子树里，或图里用了 H3 节点。迁移后的模板两条都成立。
        const inH3Tree = entry.relative.split('/').some((part) => part.toLowerCase() === 'h3');
        const h3 = inH3Tree || classes.includes('MiniMaxH3ImageToVideo') || classes.includes('MiniMaxH3ReferenceToVideo');
        items.push({
          id,
          name: id,
          file: entry.file,
          source: 'dsh-comfy-studio',
          // origin = 这个模板来自哪个目录（外部仓库与自带模板一眼分得开）
          origin: basename(root),
          nodeCount: nodes.length,
          classes,
          tags: h3 ? ['h3', 'video'] : ['workflow'],
          // dir 是内部用的绝对目录（重新读取模板内容时要用），对外一律经 publicTemplate() 剥掉。
          dir: entry.dir,
        });
        seen.add(id);
      } catch {
        /* skip unreadable template */
      }
    }
  }
  return items;
}

/**
 * 统一工作流索引：模板 / 工作流库 / 配方 base 合成一份。
 * 工作流是本体（节点图，参数手填），配方只是挂在它下面的预置参数版本——
 * 所以每个工作流都带 recipeCount / recipeIds。去重口径是结构签名（节点类型 + 连线拓扑），
 * 改参数不会把同一张图分裂成两个工作流。
 */
export function listWorkflows() {
  const items = [];
  const bySig = new Map();
  for (const tpl of templateFiles()) {
    let signature = '';
    try {
      signature = workflowSignature(JSON.parse(readFileSync(join(tpl.dir, tpl.file), 'utf8')));
    } catch { signature = ''; }
    const item = {
      id: tpl.id,
      name: tpl.name,
      source: 'template',
      origin: tpl.origin,
      nodeCount: tpl.nodeCount,
      tags: tpl.tags,
      classes: tpl.classes,
      signature,
      recipeCount: 0,
      recipeIds: [],
    };
    items.push(item);
    if (signature !== '' && !bySig.has(signature)) bySig.set(signature, item);
  }
  for (const entry of listLibrary()) {
    let signature = '';
    try { signature = workflowSignature(readLibrary(entry.id).workflow); } catch { signature = ''; }
    const item = {
      id: entry.id,
      name: entry.name,
      source: 'library',
      origin: 'library',
      nodeCount: entry.nodeCount,
      tags: Array.isArray(entry.tags) ? entry.tags : [],
      classes: [],
      signature,
      recipeCount: 0,
      recipeIds: [],
    };
    items.push(item);
    if (signature !== '' && !bySig.has(signature)) bySig.set(signature, item);
  }
  for (const group of groupRecipes(loadRecipes({ slim: true }))) {
    const hit = bySig.get(group.signature);
    const ids = group.recipes.map((recipe) => recipe.id);
    if (hit !== undefined) {
      hit.recipeCount = group.recipes.length;
      hit.recipeIds = ids;
      continue;
    }
    // 磁盘上没有这张图的独立文件：它的本体就住在配方里，这里单列，UI 与工具都能直接选。
    items.push({
      id: group.id,
      name: baseWorkflowName(group.recipes, group.nodeCount),
      source: 'recipe-base',
      origin: 'recipes',
      nodeCount: group.nodeCount,
      tags: group.kinds,
      classes: group.classes,
      signature: group.signature,
      recipeCount: group.recipes.length,
      recipeIds: ids,
    });
  }
  items.sort((left, right) => right.recipeCount - left.recipeCount || left.nodeCount - right.nodeCount);
  return items;
}

/**
 * 按 id 取节点图时的来源尝试顺序。
 * source 只是「先查哪一路」的**提示**，不排除其他来源：以前用互斥的 if (kind === 'x')
 * 分支，传 "all" 时两个分支都不进入，直接 404（D-08）。三种来源始终都在序列里。
 */
export function resolveReadOrder(source) {
  const kind = typeof source === 'string' ? source.trim() : '';
  if (kind === 'template') return ['template', 'library', 'recipe-base'];
  if (kind === 'library') return ['library', 'template', 'recipe-base'];
  if (kind === 'recipe-base') return ['recipe-base', 'template', 'library'];
  // 'all' / 空 / 未知值一律按默认顺序，不报错也不缩小范围。
  return ['template', 'library', 'recipe-base'];
}

/** 按 id 取节点图：按 resolveReadOrder 的顺序依次尝试 template / library / recipe-base。 */
export function readWorkflow(id, source) {
  const wanted = String(id === undefined || id === null ? '' : id).trim();
  if (wanted === '') throw new ComfyError('需要工作流 id', 400);
  for (const kind of resolveReadOrder(source)) {
    if (kind === 'template') {
      const match = templateFiles().find((item) => item.id === wanted || item.file === wanted);
      if (match) {
        return {
          id: match.id, name: match.name, source: 'template', origin: match.origin,
          workflow: JSON.parse(readFileSync(join(match.dir, match.file), 'utf8')),
        };
      }
      continue;
    }
    if (kind === 'library') {
      try {
        const entry = readLibrary(wanted);
        return { id: entry.id, name: entry.name, source: 'library', origin: 'library', workflow: entry.workflow ?? {} };
      } catch {
        // 这一路没有就继续下一条，不因为「先查 library」就只查 library。
      }
      continue;
    }
    const group = groupRecipes(loadRecipes({ slim: true }))
      .find((item) => item.id === wanted || item.signature === wanted);
    if (!group) continue;
    const first = group.recipes[0];
    if (!first) throw new ComfyError(`工作流 ${wanted} 没有可读取的配方`, 404);
    const recipe = readRecipe(first.id);
    return {
      id: group.id,
      name: baseWorkflowName(group.recipes, group.nodeCount),
      source: 'recipe-base',
      origin: 'recipes',
      workflow: recipe.workflow ?? {},
      recipeCount: group.recipes.length,
    };
  }
  throw new ComfyError(`找不到工作流 ${wanted}`, 404);
}

function handleWorkflows(req, res) {
  const query = params(req);
  const id = query.get('id');
  if (id !== null && id !== '') {
    sendJson(res, 200, readWorkflow(id, query.get('source') ?? undefined));
    return;
  }
  sendJson(res, 200, { items: listWorkflows() });
}

/** 模板对外的形状：id / name / file / source / nodeCount / classes / tags（不含内部 dir）。 */
function publicTemplate(item) {
  const { dir: _dir, ...rest } = item;
  return rest;
}

async function handleTemplates(req, res) {
  const query = params(req);
  const id = query.get('id');
  const items = templateFiles();
  if (id !== null && id !== '') {
    const match = items.find((item) => item.id === id || item.file === id);
    if (!match) throw new ComfyError(`找不到模板 ${id}`, 404);
    const workflow = JSON.parse(readFileSync(join(match.dir, match.file), 'utf8'));
    sendJson(res, 200, { ...publicTemplate(match), workflow });
    return;
  }
  sendJson(res, 200, { items: items.map(publicTemplate) });
}

/**
 * POST template/delete —— 删一个磁盘上的工作流文件（模板来源）。
 *
 * 模板是「磁盘上真实存在的工作流」，所以删除就是删文件，只允许落在 templateRoots() 之内、
 * 且必须 .json；path 先 resolve 再比前缀，防止 ../ 越界。
 */
async function handleTemplateDelete(req, res) {
  const body = (await readBody(req)) ?? {};
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (id === '') throw new ComfyError('缺少 id', 400);
  const match = templateFiles().find((item) => item.id === id || item.file === id);
  if (!match) throw new ComfyError(`找不到模板 ${id}`, 404);
  const target = resolve(join(match.dir, match.file));
  const roots = templateRoots().map((root) => resolve(root));
  const inside = roots.some((root) => target === root || target.startsWith(root + sep));
  if (!inside) throw new ComfyError('拒绝删除模板目录之外的文件：' + target, 400);
  if (!target.toLowerCase().endsWith('.json')) throw new ComfyError('只允许删除 .json 工作流文件：' + target, 400);
  if (!existsSync(target)) throw new ComfyError('文件已不存在：' + target, 404);
  unlinkSync(target);
  sendJson(res, 200, { ok: true, id: match.id, deleted: target });
}

/** 产物目录：images 与 videos；404 时要原样报给调用方。 */
function outputDirs() {
  return [join(OUTPUT_DIR, 'images'), join(OUTPUT_DIR, 'videos')];
}

/** 在 images/ 与 videos/ 里按 <taskId>.<ext> 找产物，返回命中的文件或查过的目录。 */
function findOutput(taskId) {
  const dirs = outputDirs();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const stem = name.slice(0, name.length - extname(name).length);
      if (stem !== taskId) continue;
      // 只服务 guessContentType 认得出的媒体类型：probeB.exe 之类一律当作没有，
      // 否则 /output 会当真回一段 application/octet-stream。
      if (guessContentType(name) === 'application/octet-stream') continue;
      const file = join(dir, name);
      try {
        const stat = statSync(file);
        if (!stat.isFile()) continue;
        return { file, dir, size: stat.size };
      } catch {
        continue;
      }
    }
  }
  return { dirs };
}

/** 只认单段 bytes=a-b；返回 undefined 表示不按 Range 处理，null 表示不可满足。 */
function parseRange(text, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(text ?? '').trim());
  if (!match) return undefined;
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return undefined;
  let start;
  let end;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Number(rawEnd);
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

/**
 * 缩略图（M5-D1）：给 /output?w= 用。
 *
 * 三条不变量：
 *   1. 只在**验签 + id 白名单之后**调用（调用点在 handleOutput 里），w 不参与签名计算，
 *      所以老图库 URL 一个都不会失效；
 *   2. 生成不出来（ffmpeg 缺失 / 源不是图片视频 / 失败）一律返回 undefined，
 *      调用方回退原图 —— 缩略图是加速手段，不是新故障点；
 *   3. 缓存键带宽度：thumbPathFor 只认 id，同一 id 换宽度必须换槽位，否则 320 与 640 互相覆盖。
 */
async function ensureThumbForOutput(id, sourcePath, width) {
  const ensure = runtimeModule?.ensureThumb;
  if (typeof ensure !== 'function') return undefined;
  try {
    const result = await ensure({ stateDir: STATE_DIR, id: id + '-w' + width, sourcePath, width });
    if (result === null || typeof result !== 'object') return undefined;
    return result.kind === 'ready' && typeof result.path === 'string' ? result : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 图库缩略图地址（M5-D1 的前端出口）。
 *
 * 只给自家的 /output 地址追加 w=<width>：签名只绑 id+exp，w 不进签名，所以既有 URL 一个都不失效。
 * 返回 undefined 时序列化会丢掉该字段 —— 老调用方拿到的响应与加这个字段之前逐字节一致。
 */
function thumbUrlOf(url, width = 320) {
  if (typeof url !== 'string' || url === '') return undefined;
  if (!url.includes('/api/comfy-studio/output')) return undefined;
  if (/([?&])w=/.test(url)) return url;
  return url + (url.includes('?') ? '&' : '?') + 'w=' + width;
}

/* ------------------------------------------------------------------ *
 * 产物直读 + 代理缓存（M6：任务记录取图不再穿透 ComfyUI）
 *
 * 实测（2026-11-22，ComfyUI 正在跑采样时，本机环回）：
 *   - 一张 747KB 的 png 走 /view 要 11.5 秒；
 *   - 8 张并发时最小的那张（54KB）也要 2.5 秒，最大的 5 秒；
 *   - 浏览器 <img> 等不到字节就只画一个白框 —— 用户看到的就是「白图 / 裂图」，
 *     刷新一次有时又好了，因为那一拍 ComfyUI 的事件循环恰好空着。
 *
 * 产物文件本来就在本机磁盘上（<studioDir>/output），直读是毫秒级，也不占
 * ComfyUI 一分算力。所以这里的顺序是：本地磁盘 → 代理落盘缓存 → 回源（限并发）。
 * ------------------------------------------------------------------ */

/** base 指向的是不是本机的 ComfyUI：只有本机才允许直读它的磁盘目录。 */
function isLocalComfyBase(baseUrl) {
  try {
    const host = new URL(String(baseUrl)).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * ComfyUI 落盘根（output / input / temp 的上级）；没配置或 ComfyUI 不在本机时返回
 * undefined，退回代理。为什么要这条校验：baseUrl 指向另一台机器时，本机残留的
 * studioDir 里可能有同名旧文件 —— 直读会把那张旧图当成产物发出去。
 */
let studioDirMemo = { at: 0, dir: undefined, base: undefined };
function comfyStudioDir() {
  if (studioDirMemo.dir !== undefined && Date.now() - studioDirMemo.at < 60_000) return studioDirMemo.dir;
  let dir;
  try {
    const conn = resolveConnection();
    const base = Array.isArray(conn.candidates) && conn.candidates.length > 0 ? conn.candidates[0] : undefined;
    if (isLocalComfyBase(base) && typeof conn.studioDir === 'string' && conn.studioDir.trim() !== '') {
      dir = resolve(conn.studioDir.trim());
    }
  } catch { /* 没配置：不直读 */ }
  studioDirMemo = { at: Date.now(), dir };
  return dir;
}

/** 在 baseDir 内安全拼接 subfolder/filename：越界（../、绝对路径）一律 undefined。 */
function safeJoinInside(baseDir, subfolder, filename) {
  const base = resolve(baseDir);
  const target = resolve(join(base, String(subfolder ?? ''), String(filename ?? '')));
  if (target === base || !target.startsWith(base + sep)) return undefined;
  return target;
}

/** /view 的 filename+subfolder+type → 本地磁盘路径；type 决定子目录，与 ComfyUI 的约定一致。 */
function localViewPath(filename, subfolder, type) {
  const root = comfyStudioDir();
  if (root === undefined) return undefined;
  const kind = String(type ?? '').trim().toLowerCase();
  const sub = kind === 'input' ? 'input' : kind === 'temp' ? 'temp' : 'output';
  return safeJoinInside(join(root, sub), subfolder, filename);
}

/**
 * 代理回源只发生一次：拿到的字节落到 <stateDir>/.viewcache，之后 /view 直读本地。
 * 键含 type+subfolder+filename，扩展名保留给 content-type 与缩略图判断。
 */
const VIEW_CACHE_DIR = join(STATE_DIR, '.viewcache');
/** 超过这个体积不做内存中转缓存：几十 MB 的视频首次仍走流式 + Range。 */
const VIEW_CACHE_MAX_BYTES = 64 * 1024 * 1024;
function viewCachePath(filename, subfolder, type) {
  const key = createHash('sha256')
    .update(String(type ?? 'output') + '|' + String(subfolder ?? '') + '|' + String(filename ?? ''))
    .digest('hex').slice(0, 24);
  const ext = extname(String(filename ?? '')).toLowerCase().replace(/[^.a-z0-9]/g, '');
  return join(VIEW_CACHE_DIR, key + (ext === '' ? '.bin' : ext));
}

/** 给一个 promise 加超时；定时器一定被清掉，不会因为提前完成而泄漏。 */
async function withTimeout(promise, ms, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' 超过 ' + ms + 'ms')), ms);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 同一个产物在缓存与直读两条路径上共用一个缩略图槽位。 */
function viewThumbId(filename, subfolder, type) {
  return 'view-' + createHash('sha256')
    .update(String(type ?? 'output') + '|' + String(subfolder ?? '') + '|' + String(filename ?? ''))
    .digest('hex').slice(0, 24);
}

/**
 * 发一个本地媒体文件：可选缩略图（w=）、Range、长缓存。
 *
 * 产物文件名唯一且内容永不改写（ComfyUI 递增编号），所以可以直接 immutable；
 * 原来 /view 只给 120 秒，等于每次展开详情都重新拉一遍原图。
 */
async function serveLocalMedia(req, res, file, size, thumbId, thumbSource, cacheControl) {
  // 只有「文件名唯一且内容不变」的产物才配 immutable；input/temp 会被同名覆盖，
  // 那边必须回源校验，否则一次错缓存能让用户 7 天看不到新图。
  const cache = typeof cacheControl === 'string' && cacheControl !== ''
    ? cacheControl
    : 'private, max-age=604800, immutable';
  const query = params(req);
  const widthRaw = (query.get('w') ?? '').trim();
  if (widthRaw !== '') {
    const width = Number(widthRaw);
    if (Number.isFinite(width) && width > 0) {
      const thumb = await ensureThumbForOutput(thumbId, thumbSource ?? file, Math.min(Math.trunc(width), 1600));
      if (thumb !== undefined) {
        res.writeHead(200, {
          'content-type': 'image/webp',
          'content-length': String(thumb.bytes),
          'cache-control': cache,
          'x-cfs-thumb': thumb.cached === true ? 'hit' : 'miss',
        });
        pipeline(createReadStream(thumb.path), res, () => {});
        return;
      }
    }
  }
  const total = size;
  const requested = req.headers?.range;
  const range = parseRange(requested, total);
  if (range === null) {
    const body = JSON.stringify({ error: `Range ${String(requested)} 超出文件大小 ${total}`, size: total });
    res.writeHead(416, {
      'content-type': 'application/json; charset=utf-8',
      'content-range': `bytes */${total}`,
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
    return;
  }
  const start = range === undefined ? 0 : range.start;
  const end = range === undefined ? total - 1 : range.end;
  const headers = {
    'content-type': guessContentType(file),
    'accept-ranges': 'bytes',
    'cache-control': cache,
    'content-length': String(Math.max(0, end - start + 1)),
  };
  if (range !== undefined) headers['content-range'] = `bytes ${start}-${end}/${total}`;
  res.writeHead(range === undefined ? 200 : 206, headers);
  if (total === 0) {
    res.end();
    return;
  }
  pipeline(createReadStream(file, { start, end }), res, (error) => {
    if (error === null || error === undefined || res.destroyed) return;
    try { res.destroy(); } catch { /* 已断开 */ }
  });
}

/**
 * 回源的并发闸门：ComfyUI 忙时一次只会往前推一两个请求。
 * 十几个 <img> 一起打进去不是更快，是一起排队 —— 实测 8 并发总耗时 5 秒，
 * 全部落在同一批 ComfyUI 事件循环空档上。
 */
const VIEW_PARALLEL = 2;
/** 回源单次下载的总时长上限（含 body）：超时回 504，而不是无限占着槽位。 */
const VIEW_SOURCE_TIMEOUT_MS = 15_000;
/** 排队等槽的上限：等太久不如让前端自己重试（重试那一次往往已经进了本地/缓存）。 */
const VIEW_WAIT_TIMEOUT_MS = 12_000;
/** 代理缓存 TTL（7 天）：temp/input 会复用文件名，永久缓存是错的。 */
const VIEW_CACHE_TTL_MS = 7 * 24 * 3600_000;
let viewRunning = 0;
const viewWaiting = [];
async function withViewSlot(task) {
  if (viewRunning >= VIEW_PARALLEL) {
    const got = await new Promise((release) => {
      let settled = false;
      const entry = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        release('slot');
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // 超时的等待者必须把自己从队列里摘掉，否则它会在槽位释放时白白吃掉一个名额。
        const at = viewWaiting.indexOf(entry);
        if (at >= 0) viewWaiting.splice(at, 1);
        release('timeout');
      }, VIEW_WAIT_TIMEOUT_MS);
      timer.unref?.();
      viewWaiting.push(entry);
    });
    if (got === 'timeout') throw new ComfyError('取图排队超时（ComfyUI 正忙）：稍后重试这一张即可', 504);
  }
  viewRunning += 1;
  try {
    return await task();
  } finally {
    viewRunning -= 1;
    const next = viewWaiting.shift();
    if (next !== undefined) next();
  }
}

/** 按 taskId 直接回放落盘产物；视频必须支持 Range，否则进度条拖不动。 */
async function handleOutput(req, res) {
  const query = params(req);
  const taskId = String(query.get('id') ?? '').trim();
  const dirs = outputDirs();
  // 带签名地址时先验签：地址里的 id + 过期时间一起签，改一个字节就打不开。
  if (verifyMediaSig(taskId, query.get('exp'), query.get('sig')) === 'invalid') {
    sendJson(res, 403, { error: '媒体签名无效或已过期：从图库重新打开这条产物即可' });
    return;
  }
  // v2 命名含下划线与短横线、中间产物还带 .mid，白名单要放行点号；长度按 96 给足。
  if (!/^[A-Za-z0-9._-]{1,96}$/.test(taskId)) {
    sendJson(res, 400, { error: `id 不合法：${taskId === '' ? '（空）' : taskId}`, checked: dirs });
    return;
  }
  const found = findOutput(taskId);
  if (found.file === undefined) {
    // 404 的 body 写清查过哪些目录，省得人对着空响应猜是不是路径不对。
    sendJson(res, 404, { error: `找不到任务 ${taskId} 的产物`, checked: found.dirs });
    return;
  }
  // 缩略图（w=）+ Range + 长缓存：与 /view 共用同一条本地直发路径。
  await serveLocalMedia(req, res, found.file, found.size, taskId, found.file);
}

async function handleJobs(req, res) {
  sendJson(res, 200, { items: listJobs() });
}

/* ------------------------------------------------------------------ *
 * 创作台路由：配方列表 / 单份配方 / 跑配方 / 存配方 / 图库
 * ------------------------------------------------------------------ */

/** 只认 image / video：kind 拼错要立刻 400，不能静默当成「全部」。 */
function kindParam(query) {
  const raw = (query.get('kind') ?? '').trim().toLowerCase();
  if (raw === '') return undefined;
  if (raw !== 'image' && raw !== 'video') throw new ComfyError(`kind 只能是 image 或 video，收到 ${raw}`, 400);
  return raw;
}

/**
 * GET recipes?kind=&name=&workflowId=&pinned=&exact=&limit=&offset=
 * 创作台左栏：参数束列表（不再带节点图——图在工作流库里，束只引用 workflowId）。
 * name 是对 id / name / label / aliases 的模糊匹配；exact=1 时要求唯一命中。
 */
/**
 * 归档节流：GET recipes 是面板最热的请求，不能每次都扫一遍全部束。
 * 一小时一次足够 —— 归档判据是 30 天，早一小时晚一小时没有区别。
 */
let lastArchiveMs = 0;
function maybeArchiveIdleBundles() {
  if (Date.now() - lastArchiveMs < 3600_000) return;
  lastArchiveMs = Date.now();
  try {
    archiveIdleBundles(30);
  } catch {
    /* 归档失败不该让列表接口失败 */
  }
}

async function handleRecipes(req, res) {
  const query = params(req);
  // 归档是写盘动作（把束文件移到 recipes/_trash），不能挂在读接口上：
  // 以前 GET recipes 每小时会自动移一次文件，而全仓没有恢复入口（归档后新旧 id 都 404）。
  // 现在只在这个显式开关下执行。
  if (query.get('archive') === '1') {
    try {
      archiveIdleBundles(30);
    } catch {
      /* 归档失败不该让列表失败 */
    }
  }
  const rawName = (query.get('name') ?? query.get('q') ?? '').trim();
  const rawPinned = (query.get('pinned') ?? '').trim();
  const options = {
    kind: kindParam(query),
    ...(rawName === '' ? {} : { name: rawName }),
    ...(rawPinned === '' ? {} : { pinned: rawPinned === '1' || rawPinned === 'true' }),
    ...((query.get('workflowId') ?? '').trim() === '' ? {} : { workflowId: query.get('workflowId').trim() }),
    exact: query.get('exact') === '1' || query.get('exact') === 'true',
    limit: positiveIntParam(query, 'limit', 200, 500),
    offset: positiveIntParam(query, 'offset', 0, 100000),
  };
  const { items, total, errors } = listRecipes(options);
  // 列表必须带 bind 与派生 ui：前端拿它直接渲染表单与「这个参数落到哪个节点」，
  // 否则每条束都要再 POST recipe 一次（19 条 = 19 次往返）。ui=0 可显式关掉。
  const withUi = query.get('ui') !== '0';
  const bindCache = new Map();
  const rows = items.map((item) => {
    const bind = bindOfWorkflow(item.workflowId, bindCache);
    if (!withUi) return { ...item, bind };
    try {
      const full = readRecipe(item.id);
      return { ...item, bind: Object.keys(bind).length > 0 ? bind : full.bind, ui: full.ui };
    } catch {
      return { ...item, bind };
    }
  });
  // 两级视图：groups 是工作流本体，items 是参数束（扁平，旧客户端不受影响）。
  // errors 必须一起交出去：以前 HTTP 只回 items/total，坏文件在面板上完全不可见
  // （工具侧有 errors，两个入口对同一批坏数据的说法不一致）。
  sendJson(res, 200, { items: rows, total, errors, groups: groupRecipes(rows) });
}

/** POST recipe {id|recipe} —— 切到某条束时取完整内容（含工作流图、bind、ui，供表单回填与复现）。 */
async function handleRecipe(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 256 * 1024)) ?? {};
  const ref = (typeof body.id === 'string' ? body.id.trim() : '') || (typeof body.recipe === 'string' ? body.recipe.trim() : '');
  if (ref === '') throw new ComfyError('需要 id：要读哪一条参数束', 400);
  // ref 可以是 id、完整名称或唯一模糊名；未知由 resolveRecipeRef 抛 404 / 多命中的 400。
  sendJson(res, 200, resolveRecipeRef(ref));
}

/**
 * POST recipe/run {recipe, params, wait_seconds?, floor_mib?}
 *
 * 与 comfy_recipe_run 走同一条 runRecipe（同样挂 H3/Qwen 的 validate + prepare 钩子），
 * 不另写执行路径。成功后在 outputs/.meta/<taskId>.json 落一份图库侧车：
 * 图库靠它「点开看参数 / 一键复现」。
 * floor_mib 为前向兼容而接受（校验形状后忽略）：生成前主动腾显存会打断用户正在跑的任务，
 * 这里绝不向 8188 发 /free。
 */
/**
 * 图库侧车（spec D5）：图库靠它「点开看参数 / 用这些参数再生成」。
 * 键固定这 7 个，Task 6 的客户端与 Task 7 的端到端验收都按这份形状写。
 */
export function recipeRunMeta({ taskId, recipe, kind, params, files, startedAt, elapsed }) {
  return {
    taskId: String(taskId ?? ''),
    recipe: typeof recipe === 'string' ? recipe : '',
    kind: kind === 'video' ? 'video' : 'image',
    params: params !== null && typeof params === 'object' ? params : {},
    files: Array.isArray(files) ? files.filter((item) => typeof item === 'string') : [],
    startedAt: new Date(startedAt).toISOString(),
    elapsed: Number.isFinite(elapsed) ? elapsed : 0,
  };
}

/**
 * 把一次成功的配方运行落成图库侧车（spec D5）：<stateDir>/outputs/.meta/<taskId>.json。
 *
 * recipe/run 路由与 comfy_recipe_run 工具共用这一处——两边不再各自拼字段，图库里的记录
 * 不会因为「从面板跑」还是「从会话跑」而漂移。**永不抛错**：产物已经在磁盘上，
 * 侧车写不进去只该变成一句备注（路由进 warnings，工具进 metaError），绝不能把
 * 一次成功的生成打成失败。
 *
 * @param {{stateDir: string, taskId: string, recipe: string|object, kind?: string,
 *   params?: object, files?: string[], startedAt: number, elapsed: number}} input
 *   recipe 给配方对象或 id 字符串都行：对象取 id，字符串原样用。
 * @returns {{meta: object, file?: string, error?: string}} 失败时 error 是原因，meta 仍返回。
 */
export function recordRunMeta({ stateDir, taskId, recipe, kind, params, files, startedAt, elapsed }) {
  const recipeId = typeof recipe === 'string'
    ? recipe.trim()
    : (recipe !== null && typeof recipe === 'object' && typeof recipe.id === 'string' ? recipe.id.trim() : '');
  const meta = recipeRunMeta({ taskId, recipe: recipeId, kind, params, files, startedAt, elapsed });
  try {
    return { meta, file: writeMeta(join(outputsDir(stateDir), '.meta'), meta) };
  } catch (error) {
    return { meta, error: error instanceof Error ? error.message : String(error) };
  }
}

async function handleRecipeRun(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  const ref = body.recipe;
  if (typeof ref === 'string') {
    if (ref.trim() === '') throw new ComfyError('需要 recipe：配方 id 或配方对象', 400);
  } else if (ref === null || typeof ref !== 'object') {
    throw new ComfyError('需要 recipe：配方 id 或配方对象', 400);
  }
  if (body.floor_mib !== undefined && body.floor_mib !== null
    && !(Number.isInteger(body.floor_mib) && body.floor_mib >= 0)) {
    throw new ComfyError(`floor_mib 需要是不小于 0 的整数，收到 ${String(body.floor_mib)}`, 400);
  }
  // 侧车要写束 id，所以字符串引用先解析出来：未知 id / 多命中都在建连之前失败。
  const recipe = typeof ref === 'string' ? resolveRecipeRef(ref.trim()) : ref;

  // 运行记录要的是**真正入队**的那张图：runRecipe 内部会按 H3/Qwen 钩子改工作流
  // （秒转帧、参考图上传接线），所以用代理 client 在 submit 那一层取值，
  // 失败（连不上 ComfyUI）就退回原来的错误路径，不影响既有行为。
  const recipeId = typeof recipe?.id === 'string' && recipe.id !== ''
    ? recipe.id
    : (typeof ref === 'string' ? ref.trim() : '');
  let watcher;
  try {
    const { client } = await connect(false);
    watcher = captureClient(client, (submitted) => {
      startRunRecord({
        promptId: submitted.promptId,
        source: 'recipe',
        recipe: recipeId,
        params: body.params,
        workflow: submitted.workflow,
        clientId: submitted.clientId,
      });
    });
  } catch {
    watcher = undefined;
  }

  const startedMs = Date.now();
  const result = await runRecipe(
    recipeRunInput({ recipe, params: body.params, wait_seconds: body.wait_seconds }),
    { validate: RECIPE_VALIDATE, prepare: RECIPE_PREPARE, returnPending: true, ...(watcher === undefined ? {} : { client: watcher }) },
  );
  // 超时未完成：任务已入队，回 202 + prompt_id，前端可以接着轮询，不必把 id 埋在错误里。
  if (result.pending === true) {
    sendJson(res, 202, {
      ok: true,
      pending: true,
      promptId: result.taskId,
      prompt_id: result.taskId,
      waitedMs: result.timeoutMs,
      submittedAt: result.submittedAt,
      hint: `配方已入队但没在 ${Math.round(result.timeoutMs / 1000)} 秒内跑完，任务 ${result.taskId} 仍在队列；用 GET jobs 或 POST history 继续查。`,
    });
    return;
  }
  const elapsed = Number(((Date.now() - startedMs) / 1000).toFixed(1));
  const kind = mediaKind(result.filePath) === 'video' ? 'video' : 'image';
  const files = [result.filePath, result.playbackUrl];
  const warnings = Array.isArray(result.warnings) ? result.warnings.slice() : [];
  const metaVerdict = recordRunMeta({
    stateDir: STATE_DIR,
    taskId: result.taskId,
    // 与旧行为逐字一致：对象优先用自身 id，字符串 id 就原样记。
    recipe: typeof recipe.id === 'string' && recipe.id !== '' ? recipe : (typeof ref === 'string' ? ref : recipe),
    kind,
    params: body.params,
    files,
    startedAt: startedMs,
    elapsed,
  });
  if (metaVerdict.error) {
    // 产物已经落盘，侧车写不进去只该变成一句警告，不能把这次生成打成失败。
    warnings.push(`元数据侧车写入失败：${metaVerdict.error}`);
  }
  // 配方运行的 rememberJob 由 recipes.js 在 runRecipe 里写；这里就地补上类别、配方 id 与
  // 产物绝对路径（不是新记一条），任务记录重启后照样能看缩略图、能一键再跑。
  if (typeof result.taskId === 'string' && result.taskId !== '') {
    const jobRecipe = typeof recipe?.id === 'string' && recipe.id !== ''
      ? recipe.id
      : (typeof ref === 'string' ? ref.trim() : '');
    updateJob(result.taskId, {
      kind: 'recipe',
      recipe: jobRecipe,
      files: [result.filePath].filter((path) => typeof path === 'string' && path !== ''),
    });
  }
  sendJson(res, 200, {
    status: 'done',
    taskId: result.taskId,
    kind,
    files,
    url: result.playbackUrl,
    sha256: result.sha256,
    elapsed_seconds: elapsed,
    warnings,
  });
}

/**
 * 参数束保存的唯一实现：HTTP POST /recipe/save 与工具 comfy_recipe_save 都调它。
 *
 * 新模型（2026-11-24）：
 *  - 束只存「工作流引用 + 结构性参数」，不存节点图、不存 bind；
 *  - 只给 workflowId：直接挂到那条工作流（结构由工作流自己冻结）；
 *  - 给 workflow 图：先 saveLibrary 拿一条工作流（同结构复用、结构变了新建），再建束；
 *  - 参数组合撞上已有束时 saveRecipe 会返回既有那条（matched:true），名字进 aliases。
 *
 * @param {{kind?: string, name?: string, label?: string, params?: object, workflowId?: string,
 *   workflow?: object, workflowName?: string, bind?: object, output?: object, pinned?: boolean,
 *   ui?: object, h3?: object, qwen?: object, newCopy?: boolean, new_copy?: boolean}} input
 * @returns {{saved: object, ui: object, derivedUi: boolean, matched: boolean,
 *   aliases: string[], warnings: string[], workflowCreated: boolean}}
 */
export function saveRecipeCore(input = {}) {
  const wanted = typeof input.workflowId === 'string' ? input.workflowId.trim() : '';
  const hasGraph = input.workflow !== null && typeof input.workflow === 'object' && Object.keys(input.workflow).length > 0;
  // 落盘一律存**规范 id**：wf-<签名> / 裸签名 / 库 id / 模板 id 四种写法要收敛成一个字符串，
  // 否则同一归属会变成多个不同的 workflowId，按 workflowId 分组的视图就挂不上。
  let canonicalWorkflowId = '';
  if (wanted !== '') {
    let found;
    try {
      found = readWorkflow(wanted);
    } catch (error) {
      if (error instanceof ComfyError && error.status === 404) {
        throw new ComfyError('找不到工作流 ' + wanted + '：workflowId 要用库 id、模板 id 或 wf-<签名>', 404);
      }
      throw error;
    }
    if (hasGraph && workflowSignature(found.workflow) !== workflowSignature(input.workflow)) {
      throw new ComfyError(
        '参数束不存图：传了 workflow 就必须与工作流 ' + wanted + ' 结构一致（当前结构不同）。'
        + '要基于另一张图建束，就不传 workflowId，或先单独保存那张工作流',
        400,
      );
    }
    canonicalWorkflowId = typeof found.id === 'string' && found.id !== '' ? found.id : wanted;
  }
  // ui 先规范化再做任何写入：坏 ui 不该留下半份束。
  const explicitUi = input.ui === undefined || input.ui === null ? undefined : normalizeUi(input.ui);
  const saved = saveRecipe({
    kind: input.kind,
    name: input.name,
    label: input.label,
    params: input.params,
    ...(canonicalWorkflowId === '' ? {} : { workflowId: canonicalWorkflowId }),
    // 只在没有 workflowId 时才把图交下去：saveRecipe 会顺手存成一条工作流。
    ...(hasGraph && canonicalWorkflowId === '' ? { workflow: input.workflow } : {}),
    ...(typeof input.workflowName === 'string' && input.workflowName.trim() !== '' ? { workflowName: input.workflowName } : {}),
    ...(input.bind === undefined ? {} : { bind: input.bind }),
    ...(input.output === undefined ? {} : { output: input.output }),
    ...(typeof input.pinned === 'boolean' ? { pinned: input.pinned } : {}),
    ...(explicitUi === undefined ? {} : { ui: explicitUi }),
    ...(input.h3 === undefined ? {} : { h3: input.h3 }),
    ...(input.qwen === undefined ? {} : { qwen: input.qwen }),
    newCopy: input.newCopy === true || input.new_copy === true || input.workflowMode === 'new',
  });
  // 不传 ui 就按工作流 bind + 参数推导：两条入口同一行为。
  const full = readRecipe(saved.id);
  return {
    saved: { id: saved.id, kind: saved.kind, name: saved.name, path: saved.path, workflowId: saved.workflowId },
    ui: full.ui,
    derivedUi: explicitUi === undefined,
    matched: saved.matched,
    aliases: saved.aliases,
    warnings: saved.warnings,
    workflowCreated: saved.workflowCreated,
  };
}

async function handleRecipeSave(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  const ui = body.ui === undefined || body.ui === null ? undefined : normalizeUi(body.ui);
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const hasWorkflow = Boolean(body.workflow) && typeof body.workflow === 'object' && Object.keys(body.workflow).length > 0;
  const hasParams = body.params !== undefined && body.params !== null;
  // 只给 id + ui：改表单，束的参数与归属一个字节都不动。
  if (!hasWorkflow && !hasParams && id !== '') {
    if (!ui) throw new ComfyError('只改已有参数束时也需要 ui', 400);
    sendJson(res, 200, { saved: true, ...saveRecipeUi(id, ui) });
    return;
  }
  const result = saveRecipeCore({
    kind: body.kind,
    name: body.name,
    label: body.label,
    params: body.params,
    workflow: body.workflow,
    workflowName: body.workflowName,
    bind: body.bind,
    output: body.output,
    pinned: body.pinned,
    ui,
    workflowId: body.workflowId,
    workflowMode: body.workflowMode,
    newCopy: body.newCopy === true || body.new_copy === true,
  });
  sendJson(res, 200, {
    saved: true,
    ...result.saved,
    matched: result.matched,
    aliases: result.aliases,
    warnings: result.warnings,
    workflowCreated: result.workflowCreated,
    derivedUi: result.derivedUi,
    ui: result.ui,
  });
}

/** POST recipe/pin {id, pinned} —— 固定/取消固定一条束（未固定的长期不用会被归档）。 */
async function handleRecipePin(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req, 64 * 1024)) ?? {};
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (id === '') throw new ComfyError('需要 id：要固定哪一条参数束', 400);
  if (typeof body.pinned !== 'boolean') throw new ComfyError('需要 pinned：true 固定 / false 取消', 400);
  sendJson(res, 200, { ok: true, ...setRecipePinned(id, body.pinned) });
}

/**
 * 某条工作流的节点 id 集合（bind 目标校验用）。cache 让同一批列表只读一次盘。
 */
function workflowNodeIds(workflowId, cache = new Map()) {
  const key = String(workflowId ?? '');
  if (cache.has(key)) return cache.get(key);
  let ids = new Set();
  if (key !== '') {
    try {
      ids = new Set(Object.keys(readLibrary(key).workflow ?? {}));
    } catch {
      ids = new Set();
    }
  }
  cache.set(key, ids);
  return ids;
}

/** 把 wf-<签名> / 裸签名 / 库 id / 模板 id 收敛成库 id；认不出来就原样返回（过滤为空比抛错好）。 */
function canonicalWorkflowRef(ref) {
  const text = typeof ref === 'string' ? ref.trim() : '';
  if (text === '') return '';
  try {
    const found = readWorkflow(text);
    return typeof found.id === 'string' && found.id !== '' ? found.id : text;
  } catch {
    return text;
  }
}

/**
 * 某条工作流的 bind（参数名 → 节点输入）。没有显式 bind 时按节点 widget 自动推导，
 * 保证「刚存进来的工作流」也能直接开参数束跑。cache 让同一批列表只读一次盘。
 */
function bindOfWorkflow(workflowId, cache = new Map()) {
  const key = String(workflowId ?? '');
  if (cache.has(key)) return cache.get(key);
  let bind = {};
  if (key !== '') {
    try {
      const entry = readLibrary(key);
      const explicit = bindOf(entry);
      bind = Object.keys(explicit).length > 0 ? explicit : deriveBind(entry.workflow ?? {});
    } catch {
      bind = {};
    }
  }
  cache.set(key, bind);
  return bind;
}

/**
 * 图库默认条数：以前是 60，产物一多就有「磁盘上有、图库里看不见」。
 * 200 是「一次看不清全部也够用」的折中，需要更多显式传 limit。
 */
const GALLERY_DEFAULT_LIMIT = 200;

/* ---------- 图库扫描缓存：目录签名没变、且没超过 TTL，就直接回上一次的结果 ---------- */

/** 一次扫描要「每文件一次 statSync + 一次侧车 readFileSync」，反复刷新时不必每次重扫磁盘。 */
// 30 秒：缓存的是「整库扫描结果」，翻页不该每次重扫磁盘；目录 mtime 一变（新增/删除）
// 签名就对不上，照样会重扫，所以放宽 TTL 不会让图库变旧。刷新按钮走 ?fresh=1 立即清空。
const GALLERY_CACHE_TTL_MS = 30_000;
/** 一次扫描最多收多少条：上限只防极端目录，正常图库远小于它。 */
const GALLERY_SCAN_CAP = 2000;
/** 画布产物单独封顶：那是 ComfyUI 的 output 目录，动辄上 GB 原图。 */
const GALLERY_CANVAS_SCAN_CAP = 400;
const galleryCache = new Map(); // key -> { at, sig, value }

/** 目录 mtime 签名：新增/删除文件都会改父目录 mtime，够用作失效信号。 */
function galleryDirSig(dir) {
  if (typeof dir !== 'string' || dir === '') return 0;
  try {
    return statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/** 手动刷新（?fresh=1）时清空：让「刷新」按钮真的重扫磁盘。 */
function clearGalleryCache() {
  galleryCache.clear();
}

/**
 * ComfyUI 自己的 output 目录（画布模式 POST /prompt 的产物）。
 * 路径一律来自 config.json 的 studioDir，不写死盘符；配置缺失时返回 undefined，
 * 图库照常只列 DSH 自己的产物——打开「包含画布产物」不该因为没配置就报错。
 */
function canvasOutputDir() {
  try {
    const { studioDir } = resolveConnection();
    return join(studioDir, 'output');
  } catch {
    return undefined;
  }
}

/** 枚举型查询参数：空值走默认，非法值 400（静默忽略会让人对着不一致的结果猜）。 */
function enumParam(query, name, allowed, fallback) {
  const raw = (query.get(name) ?? '').trim();
  if (raw === '') return fallback;
  if (!allowed.includes(raw)) throw new ComfyError(name + ' 只能是 ' + allowed.join(' / ') + '，收到 ' + raw, 400);
  return raw;
}

/** 正整数查询参数。 */
function positiveIntParam(query, name, fallback, max) {
  const raw = (query.get(name) ?? '').trim();
  if (raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1 || !Number.isInteger(parsed)) {
    throw new ComfyError(name + ' 需要是正整数，收到 ' + raw, 400);
  }
  return max === undefined ? parsed : Math.min(parsed, max);
}

/**
 * GET gallery?page=&limit=&kind=&source=&range=&q=&sort=&canvas=1&fresh=1
 *
 * 过滤 / 排序 / 分页都在这里做，前端只拿「当前页 + 总数 + facets」：
 * 以前一次回 200 条全量，前端要为每个产物建 vdom、解码缩略图，几百条就卡成幻灯片。
 * 现在前端每页只要 60 条，翻页只是换一页数据。
 */
/**
 * 解析图库查询参数（与执行分离，便于离线断言）。
 * 非法值一律 400：静默忽略会让人对着不一致的结果猜自己错在哪。
 * @param {URLSearchParams} query
 * @returns {{page: number, limit: number, kind: string, source: string, range: string,
 *   sort: string, needle: string, includeCanvas: boolean, fresh: boolean}}
 */
export function parseGalleryParams(query) {
  const rawLimit = (query.get('limit') ?? '').trim();
  let limit = GALLERY_DEFAULT_LIMIT;
  if (rawLimit !== '') {
    const parsed = Number(rawLimit);
    if (!Number.isFinite(parsed) || parsed < 0) throw new ComfyError(`limit 需要是不小于 0 的数字，收到 ${rawLimit}`, 400);
    // 上限在解析层就夹住：一次几百条又会把前端拖回「渲染整页缩略图」的老问题。
    limit = Math.min(GALLERY_MAX_LIMIT, Math.trunc(parsed));
  }
  // canvas=1 是 opt-in：不带这个参数时 scanGallery 收到的 canvasDir 是 undefined，
  // 结果与加这个开关之前逐字节一致（host-smoke 的 65 项用例就是这条基线）。
  const canvasRaw = (query.get('canvas') ?? '').trim().toLowerCase();
  const freshRaw = (query.get('fresh') ?? '').trim().toLowerCase();
  return {
    page: positiveIntParam(query, 'page', 1),
    limit,
    // 前端「全部」按老约定根本不发 kind；这里顺带接受 all，避免别的调用方踩同一个坑。
    kind: enumParam(query, 'kind', ['all', 'image', 'video'], 'all'),
    source: enumParam(query, 'source', ['all', 'recipe', 'canvas', 'nometa'], 'all'),
    range: enumParam(query, 'range', ['all', 'today', '7d', '30d'], 'all'),
    sort: enumParam(query, 'sort', ['new', 'old', 'sizeDesc', 'sizeAsc'], 'new'),
    needle: (query.get('q') ?? '').trim(),
    // 关联状态：未关联栏就是 link=unlinked 的一次查询；promptId 用来「看这个任务产出了哪些图」。
    link: enumParam(query, 'link', ['all', 'linked', 'unlinked'], 'all'),
    promptId: (query.get('promptId') ?? '').trim(),
    includeCanvas: canvasRaw === '1' || canvasRaw === 'true' || canvasRaw === 'yes',
    fresh: freshRaw === '1' || freshRaw === 'true',
  };
}

async function handleGallery(req, res) {
  const query = params(req);
  const parsed = parseGalleryParams(query);
  const { page, limit, kind, source, range, sort, needle, link, promptId, includeCanvas } = parsed;
  if (parsed.fresh) clearGalleryCache();

  // M5-D2：DB 查询路径（开关）。为什么默认关：DB 比磁盘扫描**更完整** ——
  // media 表里有 122 条任务子目录产物（images/<promptId>/x.png），legacy 的 scanGallery
  // 只扫两层看不到它们。所以打开它不是「等价替换」，而是一次有意的行为升级。
  // 服务对 source/range/link/sort 的非默认值、以及 canvas=1 会自报 supported=false，
  // 这里如实回退 legacy —— 绝不静默丢掉过滤条件。
  if (process.env.CFS_GALLERY_DB === '1' && includeCanvas !== true) {
    const queryFromDb = runtimeModule?.queryGalleryFromDb;
    if (typeof queryFromDb === 'function') {
      try {
        const fromDb = queryFromDb(runtimeModule.storage().db, {
          needle, kind, source, range, sort, link, promptId, page, limit,
        });
        if (fromDb !== null && typeof fromDb === 'object' && fromDb.supported === true) {
          // 与 legacy 响应逐字节同形：四个自描述键（supported/unsupportedFilters/searchMode/elapsedMs）
          // 只用于排障，不下发给面板。
          const { supported, unsupportedFilters, searchMode, elapsedMs, ...body } = fromDb;
          sendJson(res, 200, body);
          return;
        }
      } catch {
        // 库没开 / 表缺失 / 查询抛错：一律落回 legacy 扫盘，图库不能因为 DB 而空白。
      }
    }
  }
  const metaDir = join(OUTPUT_DIR, '.meta');
  const canvasDir = includeCanvas ? canvasOutputDir() : undefined;

  // 缓存的是「扫描结果」，与分页/过滤无关：翻页、换筛选都不该重扫磁盘。
  const cacheKey = ['scan', includeCanvas, canvasDir ?? ''].join('|');
  const sig = [
    galleryDirSig(join(OUTPUT_DIR, 'images')),
    galleryDirSig(join(OUTPUT_DIR, 'videos')),
    galleryDirSig(metaDir),
    galleryDirSig(canvasDir),
    // runs 也进签名：删掉/新增一条任务记录会改变条目的 link，缓存必须跟着失效。
    galleryDirSig(join(STATE_DIR, 'runs')),
  ].join(':');
  const cached = galleryCache.get(cacheKey);
  let scanned;
  if (cached !== undefined && cached.sig === sig && Date.now() - cached.at < GALLERY_CACHE_TTL_MS) {
    scanned = cached.value;
  } else {
    scanned = scanGallery({
      outputsDir: OUTPUT_DIR,
      metaDir,
      runsDir: join(STATE_DIR, 'runs'),
      limit: GALLERY_SCAN_CAP,
      canvasDir,
      // 画布目录能有上 GB、上千个原图：这里仍按老口径封顶 400，分页负责把它切成页，
      // 不是把上限抬高——一次扫 2000 个几 MB 的 mp4 只会把后端也拖慢。
      canvasLimit: GALLERY_CANVAS_SCAN_CAP,
    }).items;
    galleryCache.set(cacheKey, { at: Date.now(), sig, value: scanned });
  }

  const result = queryGallery(scanned, {
    kind: kind ?? 'all',
    source,
    range,
    sort,
    link,
    promptId,
    query: needle,
    page,
    limit,
  });
  // 播放地址一律用 stem 重算：handleOutput 的白名单不含点号，且按 stem 匹配落盘文件。
  // gallery.js 的 taskId 对非 uuid 文件名会保留扩展名（那是侧车键，必须与文件名对齐），
  // 直接拿它拼 url 会让「手工放进 outputs 的图」点开就是 400。
  const items = result.items.map((item) => {
    if (item.source === 'canvas') return item;
    const url = outputUrl(item.file);
    const thumbUrl = thumbUrlOf(url);
    // thumbUrl 只在自家的 /output 地址上出现；生成不出来时后端自动回退原图，
    // 所以前端把「有就用、没有就退回 url」当成唯一规则，不需要知道 ffmpeg 在不在。
    return thumbUrl === undefined ? { ...item, url } : { ...item, url, thumbUrl };
  });
  sendJson(res, 200, {
    items,
    page: result.page,
    pages: result.pages,
    limit: result.limit,
    total: result.total,
    // totalAll 是「本次扫描到的全部产物数」，用来显示「共 N 项 / 匹配 M 项」。
    totalAll: scanned.length,
    facets: result.facets,
    // links 是全量的关联汇总（不受分页影响），面板用它渲染「未关联 N」徽标与原因分布。
    links: linkCounts(scanned),
    source,
    range,
    sort,
    link,
  });
}

/**
 * POST gallery/delete —— 删图库产物（媒体文件 + 侧车）。
 *
 * 两种形状：
 *   {file, taskId}                  单条，老调用方保持原样
 *   {files: [{file, taskId}, ...]}  批量，最多 1000 条，逐条报告成败
 * 越界路径与非媒体扩展名：单条 400；批量收进 failed 数组，不中断其余条目。见 gallery.js。
 */
/** 回收站保留天数：config.json 的 trashDays，缺省 7；0 表示硬删。 */
function trashDaysOf() {
  try {
    const own = JSON.parse(readFileSync(join(STATE_DIR, 'config.json'), 'utf8'));
    const days = Number(own?.trashDays);
    return Number.isFinite(days) && days >= 0 ? Math.trunc(days) : 7;
  } catch {
    return 7;
  }
}

/** 取消一条还在跑/排队的任务：停追踪 + interrupt + 从队列删。 */
async function cancelRun(promptId) {
  runTracker.stop(promptId);
  const { client } = await connect(false);
  if (client === undefined) return { ok: true, skipped: 'ComfyUI 未运行' };
  let interrupted = false;
  try {
    await client.interrupt(promptId);
    interrupted = true;
  } catch { /* 任务可能已经跑完 */ }
  try { await client.deleteQueueItems([promptId]); } catch { /* 队列里没有就算了 */ }
  return { ok: true, interrupted };
}

/**
 * POST gallery/delete —— 删图库产物。
 *
 * 两种形状（保持不变）：
 *   {file, taskId}                  单条
 *   {files: [{file, taskId}, ...]}  批量，最多 1000 条，逐条报告成败
 *
 * 与老实现的差别（这才是本次任务的要点）：删除走 deletion.js，于是
 *   ① 回收站（trashDays>0 时进 outputs/.trash/<date>/，可找回）；
 *   ② 批末统一结算——该任务的产物归零时，对应的运行记录一起删（runsDropped 里回报）。
 * 安全边界不变：路径必须落在图库目录内、扩展名必须是媒体。
 */
async function handleGalleryDelete(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  const canvasDir = canvasOutputDir();
  const single = Array.isArray(body.files)
    ? undefined
    : (typeof body.file === 'string' ? body.file.trim() : '');
  // 元素形状归一化（字符串也算 {file}、null 进 rejected）在 gallery.js，单测覆盖；
  // 这里只做安全校验：越界路径与非媒体文件一律逐条拒绝。
  const normalized = normalizeDeleteItems(body);
  const accepted = [];
  const rejected = [...normalized.rejected];
  for (const entry of normalized.items) {
    const file = entry.file;
    if (!isInsideGallery(file, { outputsDir: OUTPUT_DIR, canvasDir })) {
      rejected.push({ file, error: '拒绝删除图库目录之外的文件：' + file });
      continue;
    }
    if (!isGalleryMedia(file)) {
      rejected.push({ file, error: '拒绝删除非媒体文件：' + file });
      continue;
    }
    accepted.push({ file });
  }
  // 单条且被拒：保持老的 400 语义；批量保持「逐条报告成败」。
  if (single !== undefined && accepted.length === 0 && rejected.length > 0) {
    throw new ComfyError(rejected[0].error, 400);
  }
  const result = await deleteOutputs({
    stateDir: STATE_DIR,
    items: accepted,
    trigger: 'ui:output',
    trashDays: trashDaysOf(),
    cancel: cancelRun,
  });
  // 删完清了缓存：下一次 GET gallery 立刻反映真实磁盘，不会返回刚删掉的那条。
  clearGalleryCache();
  const failed = [...rejected, ...result.failed];
  sendJson(res, 200, {
    ok: true,
    deleted: result.deleted,
    failed,
    // metaDeleted 用真实删掉的侧车数（deletion.js 回报），不再拿媒体数顶替。
    metaDeleted: Number.isFinite(result.metaDeleted) ? result.metaDeleted : 0,
    deletedCount: result.deleted.length,
    failedCount: failed.length,
    // 本次删除顺带清掉的运行记录（产物归零的任务）。
    runsDropped: result.runsDropped,
  });
}

/**
 * POST runs/delete {id} —— 删一条运行记录，连同它名下的全部产物（含中间产物与 temp）。
 *
 * 顺序由 deletion.js 保证：先 tombstone 清单、再动文件、最后删记录。
 * open 状态先 cancel；cancel 失败返回 409 并如实说「等它停下再删一次」。
 */
async function handleRunDelete(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (id === '') throw new ComfyError('需要 id：要删哪一条运行记录', 400);
  const result = await deleteRun({
    stateDir: STATE_DIR,
    promptId: id,
    trigger: 'ui:run',
    trashDays: trashDaysOf(),
    cancel: cancelRun,
  });
  clearGalleryCache();
  if (result.pending === true) {
    throw new ComfyError('任务还在跑，取消没成功：' + result.errors.join('；') + '。记录已挂起，等它停下后再删一次。', 409);
  }
  sendJson(res, 200, { ok: true, ...result });
}

/**
 * POST gallery/recover —— 从一条产物反查它背后的节点图 / 配方。
 *
 * 图库里没有参数侧车的条目（画布提交的产物、创作台之前的产物）靠这条链路救回来：
 * 运行记录（画布任务也在里面，带完整 API 图）→ PNG 内嵌的 prompt → 侧车的配方与参数。
 * 反查不到就如实回 ok:false + 一句原因，不编造工作流。见图 recover.js。
 */
async function handleGalleryRecover(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const body = (await readBody(req)) ?? {};
  const file = typeof body.file === 'string' ? body.file.trim() : '';
  if (file === '') throw new ComfyError('缺少 file（产物绝对路径）', 400);
  const canvasDir = canvasOutputDir();
  // 与删除同一套口径：只读图库目录里的媒体文件。反查要扫文件内容，
  // 放开路径就等于给了「拿任意绝对路径让宿主同步读」的入口。
  if (!isInsideGallery(file, { outputsDir: OUTPUT_DIR, canvasDir })) {
    throw new ComfyError('拒绝反查图库目录之外的文件：' + file, 400);
  }
  if (!isGalleryMedia(file)) throw new ComfyError('拒绝反查非媒体文件：' + file, 400);
  const result = recoverWorkflow({
    file,
    taskId: typeof body.taskId === 'string' ? body.taskId : '',
    metaDir: join(OUTPUT_DIR, '.meta'),
    stateDir: STATE_DIR,
    canvasDir,
  });
  if (result === null) {
    sendJson(res, 200, {
      ok: false,
      workflow: null,
      recipe: null,
      params: null,
      promptId: null,
      source: null,
      note: '这条产物没有可反查的记录：既没有运行记录，PNG 里也没有内嵌 prompt。',
    });
    return;
  }
  sendJson(res, 200, { ok: true, ...result });
}

/** <outputs>/images/<stem>.<ext> → /api/comfy-studio/output?id=<stem>；stem 不合白名单就原样交给 /output 去拒。 */
function outputUrl(file) {
  const name = basename(String(file ?? ''));
  const stem = name.slice(0, name.length - extname(name).length);
  const id = /^[A-Za-z0-9_-]{1,64}$/.test(stem) ? stem : name;
  return `${PREFIX}output?id=${encodeURIComponent(id)}`;
}

/**

 * 等一小会儿（comfy_monitor 的 sample_ms）：让新的进度行落盘再取快照。
 */
function sleep(ms) {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    timer?.unref?.();
  });
}

/**
 * 一份监控快照的响应体：GET monitor（轮询）与 GET monitor/stream（SSE 帧）共用这一份。
 *
 * status / summary / compact 都由 monitorReply 算，前端与脚本不必各自推导。
 * 两条出口共用同一份字段集之后，面板从 3 秒轮询切到 EventSource 时解析代码一行都不用改。
 */
async function monitorPayload(monitor) {
  await monitor.refresh();
  const snapshot = monitor.snapshot();
  const reply = monitorReply(snapshot);
  return { ...snapshot, status: reply.status, summary: reply.summary, compact: reply.compact };
}

/**
 * GET monitor —— 面板顶栏 / 外部脚本共用的一份实时快照。
 * sample_ms 与工具参数同义：先等这么久再读，上限 5 秒（再长就只是在等一个 tqdm 刷新）。
 */
async function handleMonitor(req, res) {
  const query = params(req);
  const raw = (query.get('sample_ms') ?? '').trim();
  let wait = 0;
  if (raw !== '') {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) throw new ComfyError(`sample_ms 需要是不小于 0 的数字，收到 ${raw}`, 400);
    wait = Math.min(Math.trunc(parsed), 5000);
  }
  void reconcileRuns();
  const monitor = monitorNow();
  if (wait > 0) await sleep(wait);
  sendJson(res, 200, await monitorPayload(monitor));
}

/* ------------------------------------------------------------------ *
 * 监控流（M5-SSE）：GET monitor/stream
 * ------------------------------------------------------------------ */

/** 帧间隔：与面板原来的 3 秒轮询一致 —— 换传输层不该顺带改观感。 */
export const MONITOR_STREAM_POLL_MS = 3000;
/**
 * 心跳间隔：15 秒，也就是每 5 帧插一行 `: ping` 注释帧。
 * 中间层（反代 / VPN / 宿主 keep-alive）对静默长连接的超时普遍在 30-60 秒；
 * 5 帧一次足够早，又不会把一条空闲连接写成流量。
 */
export const MONITOR_STREAM_HEARTBEAT_MS = 15000;
/**
 * 走流式出口的 path（suffix 形态，与 ROUTES 第二列同形）。
 * entry.ts 的 streamingPaths 与 index.js 的 dispatch 分流共用这一份，两处不会各说各话。
 */
export const STREAMING_SUFFIXES = new Set(['monitor/stream']);

/**
 * 流式 handler 的可观测状态：活连接数与已发帧数。
 *
 * 为什么要暴露：SSE 的定时器是**服务端资源**，客户端走了却没收干净时，从外部只会看到
 * 白烧的 ComfyUI 请求。E2E 靠这两个数验证「断开即停」，宿主排障时也能一眼看出
 * 「面板说有两条连接，其实早该关了」。
 */
const monitorStreamState = { active: 0, frames: 0 };

/** 当前活连接数与累计帧数（frames 只增不减，比较时看差分）。 */
export function monitorStreamStats() {
  return { active: monitorStreamState.active, frames: monitorStreamState.frames };
}

/** env 覆盖（测试注入更短的周期用）：空值 / 非法 / 过小一律回落到默认常量。 */
function envMs(name, fallback, min) {
  const raw = String(process.env[name] ?? '').trim();
  if (raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.trunc(parsed);
}

function monitorStreamTiming() {
  return {
    pollMs: envMs('CFS_MONITOR_STREAM_POLL_MS', MONITOR_STREAM_POLL_MS, 10),
    heartbeatMs: envMs('CFS_MONITOR_STREAM_HEARTBEAT_MS', MONITOR_STREAM_HEARTBEAT_MS, 10),
  };
}

/**
 * GET monitor/stream —— 把一次性快照换成一条长连接（Server-Sent Events）。
 *
 * 三个约束决定了形状：
 *   1. **首帧立刻发**：EventSource 在 onopen 之后才认定连接可用，等第一个周期（3s）再发，
 *      面板顶栏就是三秒空白。所以先 emitFrame() 一次，再挂 setInterval；
 *   2. **帧与 GET monitor 同形**：两条出口共用 monitorPayload()，前端不必写两套解析；
 *   3. **断开即停**：req/res 任一 close 就 clearInterval。SSE 泄漏的定时器不会报错，
 *      只会安静地每 3 秒把 ComfyUI 查一遍 —— 这正是最难从外部发现的那种浪费。
 *
 * 单帧取数失败不断流：发一条 event: error，下一拍照常。一条读不到 /queue 的连接
 * 对面板仍然有用（vram、日志那几条线照样在推进）。
 */
async function handleMonitorStream(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const { pollMs, heartbeatMs } = monitorStreamTiming();
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    // no-transform：别让中间层压缩/改写分块 —— 一旦被攒成一个大块，边写边发就失去意义。
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    // nginx 默认缓冲上游响应：没有这条，帧会攒到连接关闭才一次性吐出来。
    'x-accel-buffering': 'no',
  });

  const monitor = monitorNow();
  // 首帧前对一次账（与 GET monitor 一致）；之后每帧不再重扫运行记录，避免 3 秒一次全量扫盘。
  void reconcileRuns();
  monitorStreamState.active += 1;

  let stopped = false;
  let inFlight = false;
  let pollTimer;
  let pingTimer;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (pollTimer !== undefined) clearInterval(pollTimer);
    if (pingTimer !== undefined) clearInterval(pingTimer);
    pollTimer = undefined;
    pingTimer = undefined;
    monitorStreamState.active = Math.max(0, monitorStreamState.active - 1);
  };

  const write = (chunk) => {
    if (stopped || res.writableEnded || res.destroyed) return;
    res.write(chunk);
  };

  const emitFrame = async () => {
    // 上一帧还没取完就跳过这一拍：不排队（refresh 比周期慢时，排队只会把延迟越堆越大）。
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const payload = await monitorPayload(monitor);
      if (stopped) return;
      monitorStreamState.frames += 1;
      write('event: monitor\ndata: ' + JSON.stringify(payload) + '\n\n');
    } catch (error) {
      if (stopped) return;
      write('event: error\ndata: ' + JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) + '\n\n');
    } finally {
      inFlight = false;
    }
  };

  // 首帧立刻发，再挂定时器：客户端连上就能看到 status/summary，不用等一个周期。
  void emitFrame();
  pollTimer = setInterval(() => { void emitFrame(); }, pollMs);
  pingTimer = setInterval(() => write(': ping\n\n'), heartbeatMs);

  // 断开即停：两条 close 都挂。真 HTTP 下 req 先 close，Fetch 出口下 res 被 destroy。
  req.on('close', stop);
  res.on('close', stop);
  res.on('error', stop);
}

/* ------------------------------------------------------------------ *
 * 运行记录路由（Task 12）：GET runs（轻量列表） / GET run（完整记录）
 * ------------------------------------------------------------------ */

function optionalQuery(query, key) {
  const value = query.get(key);
  if (value === null) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** GET runs?limit=&status=&source=&q= —— 列表永不返回 workflow / outputs（单条 H3 图 40-80KB）。 */
async function handleRuns(req, res) {
  const query = params(req);
  const rawLimit = optionalQuery(query, 'limit');
  let limit;
  if (rawLimit !== undefined) {
    limit = Number(rawLimit);
    if (!Number.isFinite(limit) || limit < 0) throw new ComfyError(`limit 需要是不小于 0 的数字，收到 ${rawLimit}`, 400);
  }
  // 对账只等半秒：它跑完时失效条目才会当场变成「已失效」，但让整张列表
  // 一直干等 1.5 秒才是「点开任务记录卡一下」的主因，剩下的结果下一拍再说。
  await Promise.race([reconcileRuns(), sleep(500)]);
  sendJson(res, 200, listRuns(STATE_DIR, {
    limit,
    status: optionalQuery(query, 'status'),
    source: optionalQuery(query, 'source'),
    q: optionalQuery(query, 'q'),
  }));
}

/**
 * POST runs/prune —— 清掉「产物已归零、记录还挂着」的运行记录。
 *
 * 为什么需要它：用户把图库清空之后，任务列表里还挂着一堆点开没产物的记录。
 * 删图库时（deleteOutputs 批末）已经会自动扫一次；这条路由给的是**手动入口**，
 * 不用为了触发清扫而随便删一张图。
 *
 * 判据与自动清扫完全同源（deletion.js 的 sweepOrphanRuns）：曾经有产物 + 现在一个文件都没有；
 * 从没产出过的失败记录不动；open 状态只标 orphaned。
 */
async function handleRunsPrune(req, res) {
  if (crossSite(req)) throw new ComfyError('拒绝跨站请求', 403);
  const result = await pruneOrphanRuns({ stateDir: STATE_DIR, trashDays: trashDaysOf(), cancel: cancelRun });
  clearGalleryCache();
  sendJson(res, 200, { ok: true, dropped: result.dropped, droppedCount: result.count });
}

/** GET run?id= —— 完整记录（含 workflow 与每个节点的产物），未知 id 一律 404。 */
async function handleRun(req, res) {
  const id = optionalQuery(params(req), 'id');
  if (id === undefined) throw new ComfyError('需要 id：要读哪一条运行记录', 400);
  const run = readRun(STATE_DIR, id);
  if (run === undefined) throw new ComfyError(`找不到运行记录 ${id}`, 404);
  sendJson(res, 200, run);
}

/**
 * 路由表（M3 起对外导出）：Koa 传输层按这张表装配，不复制任何一条路由定义。
 * 加 export 之外没有改动任何一行 handler 逻辑。
 */
export const ROUTES = [
  ['GET', 'status', handleStatus],
  ['GET', 'monitor', handleMonitor],
  // monitor/stream 是**新 path**，自成一組（ROUTES 按 path 分组，它不是 monitor 的第二个方法）。
  ['GET', 'monitor/stream', handleMonitorStream],
  ['POST', 'start', handleStart],
  ['POST', 'gateway/start', handleGatewayStart],
  ['POST', 'release', handleRelease],
  ['GET', 'nodes', handleNodes],
  ['GET', 'queue', handleQueue],
  ['POST', 'queue', handleQueueOp],
  ['POST', 'prompt', handlePrompt],
  ['POST', 'cancel', handleCancel],
  ['GET', 'history', handleHistory],
  ['GET', 'view', handleView],
  ['POST', 'upload', handleUpload],
  ['GET', 'library', handleLibrary],
  ['POST', 'library', handleLibrarySave],
  ['POST', 'library/delete', handleLibraryDelete],
  // library/attribution 是**新 path**（只声明 GET）：同 path 的第二个方法要写进同一条
  // path 的合并表里，另起一行会被判重复注册、整条丢掉。
  ['GET', 'library/attribution', handleLibraryAttribution],
  ['POST', 'library/merge', handleLibraryMerge],
  ['GET', 'templates', handleTemplates],
  ['POST', 'template/delete', handleTemplateDelete],
  ['GET', 'workflows', handleWorkflows],
  ['GET', 'recipes', handleRecipes],
  ['POST', 'recipe', handleRecipe],
  ['POST', 'recipe/run', handleRecipeRun],
  ['POST', 'recipe/save', handleRecipeSave],
  ['POST', 'recipe/pin', handleRecipePin],
  ['POST', 'recipe/delete', handleRecipeDelete],
  ['GET', 'gallery', handleGallery],
  ['POST', 'gallery/delete', handleGalleryDelete],
  ['POST', 'gallery/recover', handleGalleryRecover],
  ['GET', 'jobs', handleJobs],
  ['GET', 'output', handleOutput],
  ['GET', 'runs', handleRuns],
  ['GET', 'run', handleRun],
  ['POST', 'runs/delete', handleRunDelete],
  ['POST', 'runs/prune', handleRunsPrune],
  ['GET', 'ticket', handleTicket],
];

/** 诊断探针：只证明「路由注册成功且请求到达插件」，不读配置、不碰 ComfyUI。 */
const PROBE_PATH = '/__comfy-probe';

function warnRegister(label, error) {
  console.warn(`[comfy-studio] ${label} 注册失败，已跳过：${error instanceof Error ? error.message : String(error)}`);
}

/** ROUTES 按 path 分组：connection 的路由表只按 path 去重，同路径多方法必须合成一条。 */
function groupRoutesByPath() {
  const grouped = new Map();
  for (const [method, suffix, handler] of ROUTES) {
    const path = PREFIX + suffix;
    const handlers = grouped.get(path) ?? new Map();
    handlers.set(method, handler);
    grouped.set(path, handlers);
  }
  return grouped;
}

/**
 * 一条 path 上的多方法分派：未声明的方法仍回 405，与逐条注册时的行为一致。
 * 票据校验放在这里：一条 path 一个入口，26 条路由不必各自写一遍。
 */
function toFetchDispatch(handlers, suffix) {
  const routes = new Map();
  // 默认配置（未设 CFS_USE_KOA）走的就是这条：流式 path 必须在这里也换成流式出口，
  // 否则新路由在默认配置下会「等 handler 结算」——一条永不到来的结算。
  const toRoute = STREAMING_SUFFIXES.has(String(suffix ?? '')) ? toStreamingFetchRoute : toFetchRoute;
  for (const [method, handler] of handlers) routes.set(method, toRoute(handler, method));
  const guarded = !PUBLIC_SUFFIXES.has(String(suffix ?? ''));
  return async (request) => {
    const method = String(request.method ?? 'GET').toUpperCase();
    // 顺序：先验票、再判方法。方法表本身是「这个 path 能做什么」的信息，不该免费发给
    // 未授权的调用方（未声明方法一律先撞 401）。这是有意的 parity 契约变更，见 CHANGELOG。
    // authMode 每请求求值：它是排障开关，改配置不该要求重载插件。
    const mode = authModeOf();
    if (guarded && mode !== 'off') {
      const claims = verifyTicket(headerOf(request, 'x-cfs-ticket'), needOf(method));
      if (claims === undefined) {
        if (mode !== 'warn') return jsonResponse(401, TICKET_401);
        console.warn('[comfy-studio] 无票请求（authMode=warn，已放行）：' + String(suffix));
      }
    }
    const route = routes.get(method);
    if (route === undefined) return jsonResponse(405, { error: '只支持 ' + [...routes.keys()].join(' / ') });
    return route(request);
  };
}

/**
 * 注册一条路由，失败只跳过这一条。
 * cordis 的 effect 挂在 inject fiber 上：任何一条 register 抛错（重复注册最常见）都会让
 * 整个 fiber 回滚，25 条一起消失、面板全 401 —— 正是本次修的故障形态，所以逐条隔离。
 */
/**
 * CFS_CONNECTION_PROBE_MS > 0 时的告警文案（纯函数，便于单测）。
 *
 * 默认 0 = 探测一次就定型。打开重探会让插件优先切到 connection.fetch 分支，
 * 那种请求先过宿主的 connection.admit()，没有 host 认证 cookie 的调用方一律 401
 * （2026-11-21 修过一次，见提交 3abcc59）。非排障场景应设回 0。
 */
export function connectionProbeWarning(budgetMs) {
  const ms = Number(budgetMs);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return '[comfy-studio] CFS_CONNECTION_PROBE_MS=' + String(ms) + '：connection 晚注册重探已开启，' +
    '无 host 认证 cookie 的调用方将收到 401（见 3abcc59）。非排障场景请设回 0。';
}

/** 重载重叠窗口的退避序列：旧实例的 disposer 跑完远小于这个量级。 */
const RETRY_DELAYS_MS = [50, 200, 800];

/**
 * 注册一条路由，失败按退避序列补，补满才放弃。
 *
 * 为什么不是"补一次就行"：重载重叠窗口里首次注册必然撞重复，补一次只覆盖 50ms 的窗口；
 * 一次性 reload 里 25+ 条路由的 disposer 队列常常超过它，剩下的 path 就永久丢失（面板全 401）。
 * 为什么失败的那几次仍然各包一层 effect：cordis 里任何一条 register 抛错都会回滚整个 fiber，
 * 逐条隔离是硬约束；失败层的 disposer 是 no-op，真正的注册只发生在成功的那一次。
 *
 * @param {{ effect: (fn: () => unknown, label: string) => unknown }} owner
 * @param {() => unknown} register
 * @param {string} label
 * @param {{ delaysMs?: number[], onWarn?: (label: string, error: unknown) => void }} [options]
 */
export function registerRoute(owner, register, label, options = {}) {
  const delays = Array.isArray(options.delaysMs) && options.delaysMs.length > 0 ? options.delaysMs : RETRY_DELAYS_MS;
  const onWarn = typeof options.onWarn === 'function' ? options.onWarn : warnRegister;
  const attempt = (index) => {
    let failure;
    let ok = false;
    try {
      owner.effect(() => {
        try {
          const dispose = register();
          ok = true;
          return dispose === undefined ? () => {} : dispose;
        } catch (error) {
          failure = error;
          return () => {};
        }
      }, label);
    } catch (error) {
      failure = error;
    }
    if (ok) return;
    if (index + 1 >= delays.length) {
      onWarn(label, failure);
      return;
    }
    const timer = setTimeout(() => attempt(index + 1), delays[Math.min(index, delays.length - 1)]);
    timer?.unref?.();
  };
  attempt(0);
}

function registerProbe(owner) {
  const server = owner.get('webServer');
  registerRoute(
    owner,
    () =>
      server.register({
        kind: 'exact',
        path: PROBE_PATH,
        handler: (_req, res) => {
          sendJson(res, 200, { ok: true, plugin: 'dsh-comfy-studio', routes: ROUTES.length });
        },
      }),
    'comfy-studio probe route',
  );
}

/**
 * 优先把路由挂到 connection.fetch；拿不到 connection 服务时退回 webServer exact 注册。
 *
 * 两条 transport 的鉴权闸门**方向是相反的**（2026-11-21 查证 dsh-client-connection）：
 * - fetch 路由挂在 /api 前缀下，请求先过 connection.admit()，要 host 认证 cookie
 *   （浏览器由 ?token= 打开页面时自动带上）。没有 cookie 一律 401，压根到不了插件 handler，
 *   所以它只适合面板这种同源带 cookie 的场景。
 * - webServer exact 表优先于 /api 前缀匹配，命中后全程不经过 host 鉴权，
 *   鉴权交给插件自己的 x-cfs-ticket —— 脚本与外部调用方走的是这条。
 * 早期注释把 fetch 写成「唯一能绕开 /api prefix 鉴权的出口」，方向正好相反。
 * @param owner - 注入了 webServer 的上下文。
 * @param connection - 可选的 connection 服务；缺省时读 owner。
 */
function registerHttp(owner, connection = owner.get('connection')) {
  registerProbe(owner);
  const registry = connection?.fetch;
  if (registry !== undefined && typeof registry.register === 'function') {
    // M3-B：入口整体换 Koa。开关默认关——不设 CFS_USE_KOA=1 就还是今天的行为。
    // 装配器缺失或抛错时静默回退旧 dispatch：切换传输层不该让面板整片 401。
    if (process.env.CFS_USE_KOA === '1' && createKoaFetchHandlersFromRegistry !== undefined) {
      let koaRoutes;
      try {
        koaRoutes = createKoaFetchHandlersFromRegistry({
          routes: ROUTES,
          // 按本次方法取 need（needOf）；?? 'write' 只是兜底，createApp 的 dispatch 总会传。
          verifyTicket: (ticket, need) => verifyTicket(ticket, need ?? 'write'),
          publicSuffixes: PUBLIC_SUFFIXES,
          // PREFIX 带尾斜杠（'/api/comfy-studio/'），装配器要的是不带尾斜杠的挂载前缀。
          prefix: PREFIX.replace(/\/+$/, ''),
          authMode: authModeOf,
          // 流式出口：命中集合的 path 走真 ReadableStream，其余 31 条仍是缓冲路径。
          streamingPaths: STREAMING_SUFFIXES,
        });
      } catch (error) {
        warnRegister('comfy-studio koa assembly（已回退旧 dispatch）', error);
        koaRoutes = undefined;
      }
      if (Array.isArray(koaRoutes) && koaRoutes.length > 0) {
        assemblyState.http = 'koa';
        for (const route of koaRoutes) {
          registerRoute(
            owner,
            () => registry.register({ ...route, requestBody: 'buffered' }),
            'comfy-studio koa route ' + route.path,
          );
        }
        return;
      }
    }
    // connection 的 exact 路由表只按 **path** 去重（rpc-host.ts:245-249），不认 method：
    // GET/POST 同路径的 queue 与 library 各注册一次时，第二条抛重复并整条丢失。
    // 所以按 path 合并成一条、methods 给全，请求进来再按方法分派。
    for (const [path, handlers] of groupRoutesByPath()) {
      registerRoute(
        owner,
        () =>
          registry.register({
            path,
            methods: [...handlers.keys()],
            // 统一 buffered：handler 一律先读完整 body 再解析，与 node 形态逐字等价；
            // 上限由宿主的 maxRequestBodyBytes（默认 300MiB）兜住。
            requestBody: 'buffered',
            fetch: toFetchDispatch(handlers, path.slice(PREFIX.length)),
          }),
        'comfy-studio fetch route ' + path,
      );
    }
    return;
  }
  const server = owner.get('webServer');
  // 回退分支同样按 path 合并：宿主 exact 表按 path 去重，同 path 注册第二条直接抛
  // 「duplicate exact route」，GET 在 ROUTES 里排在 POST 前面时 POST 会被静默丢掉。
  // 启动竞态拿不到 connection 服务时走的就是这里（07a 之前 POST /queue 恒 405 的根因）。
  for (const [path, handlers] of groupRoutesByPath()) {
    const suffix = path.slice(PREFIX.length);
    const guarded = !PUBLIC_SUFFIXES.has(suffix);
    registerRoute(
      owner,
      () =>
        server.register({
          kind: 'exact',
          path,
          handler: async (req, res) => {
            const method = (req.method ?? 'GET').toUpperCase();
            // 与 fetch 分支同序：先验票、再判方法（未声明方法不再免费暴露方法表）。
            const mode = authModeOf();
            if (guarded && mode !== 'off') {
              const claims = verifyTicket(headerOf(req, 'x-cfs-ticket'), needOf(method));
              if (claims === undefined && mode !== 'warn') {
                sendJson(res, 401, TICKET_401);
                return;
              }
            }
            const handler = handlers.get(method);
            if (handler === undefined) {
              // 文案与 fetch 分支的 toFetchDispatch 逐字同形：两种 transport 对调用方没有区别。
              sendJson(res, 405, { error: '只支持 ' + [...handlers.keys()].join(' / ') });
              return;
            }
            try {
              await handler(req, res);
            } catch (error) {
              if (error && typeof error === 'object' && 'report' in error) {
                sendJson(res, error.status ?? 400, { error: error.message, report: error.report });
                return;
              }
              fail(res, error);
            }
          },
        }),
      `comfy-studio route ${path}`,
    );
  }
}

/* ------------------------------------------------------------------ *
 * Agent tools
 * ------------------------------------------------------------------ */

/**
 * 取消后立刻收口的工具结果。dsh 的取消是协作式的：工具体一旦开始，注册表只会把
 * signal abort，不会抛弃已经启动的 promise（packages/core/tools/src/pipeline.ts
 * 的「Cancellation never abandons the body」）。这套工具里最长的等待是启动服务与
 * 排队出片，最长可达 20 分钟；不在这里收口，用户点「终止」之后要一直等到那段等待
 * 自然结束，界面上就是「终止没反应」。
 */
function cancelledToolResult(name) {
  return {
    status: 'cancelled',
    message: name + ' 已按停止请求中断：后台工作没有被丢下（服务照样启动、任务照样出片），用 comfy_status 或 comfy_monitor 跟进即可。',
  };
}

/**
 * 把 exec.signal 接到工具体上：信号一到立刻返回 cancelled，后台 promise 继续跑。
 * 取消只决定「这次调用还占不占用会话」，不撤销已经发生的副作用。
 */
function withToolCancellation(name, run, args, exec) {
  const signal = exec?.signal;
  const work = Promise.resolve().then(() => run(args, exec));
  if (signal === undefined || typeof signal.addEventListener !== 'function') return work;
  if (signal.aborted) return work;
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => settle(resolve, cancelledToolResult(name));
    signal.addEventListener('abort', onAbort, { once: true });
    // work 始终挂着 settle：取消之后它自己结算（含失败）也不会变成 unhandled rejection。
    work.then((value) => settle(resolve, value), (error) => settle(reject, error));
  });
}

/**
 * 宿主（@deepseek-ai/dsh-api-gateway 的 visitJsonValue）只接收 lossless JSON：
 * undefined、NaN、Infinity、-0、稀疏数组、非普通原型对象、Symbol 键、循环引用全部判非法，
 * 而且只要有**一个**字段踩中，整次工具调用就抛 "not lossless JSON" —— 图已经在磁盘上了，
 * 模型却拿不到结果。工具返回值只回给模型（HTTP 路由与面板不经过这里），所以统一在
 * tool() 出口收口：保语义地把不可序列化的值折叠掉，而不是 stringify 整份结果。
 */
export function toLosslessJson(value, ancestors = new Set()) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  // -0 与 JSON 的 0 语义不可区分，折成 0；NaN / Infinity 没有 JSON 表示，落 null。
  if (type === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
  // undefined / function / symbol / bigint：没有 JSON 表示，交给调用方按「无此字段」处理。
  if (type !== 'object') return undefined;
  // 循环引用整枝丢弃：宁可少一个字段，也不返回一张带洞的图。
  if (ancestors.has(value)) return undefined;
  ancestors.add(value);
  try {
    if (value instanceof Date) {
      const time = value.getTime();
      return Number.isFinite(time) ? value.toISOString() : null;
    }
    if (value instanceof Error) {
      const plain = { name: value.name, message: value.message };
      if (typeof value.code === 'string' || typeof value.code === 'number') plain.code = value.code;
      return plain;
    }
    if (ArrayBuffer.isView(value)) return `<${value.constructor?.name ?? 'binary'} ${value.byteLength}B>`;
    if (Array.isArray(value)) {
      // 数组长度即契约：空洞补 null，不删索引（删了会让下游对位失败）。
      return Array.from({ length: value.length }, (_, index) => {
        const item = toLosslessJson(value[index], ancestors);
        return item === undefined ? null : item;
      });
    }
    if (value instanceof Map) return toLosslessJson(Object.fromEntries(value), ancestors);
    if (value instanceof Set) return toLosslessJson([...value], ancestors);
    const out = {};
    for (const key of Object.keys(value)) {
      const item = toLosslessJson(value[key], ancestors);
      if (item !== undefined) out[key] = item;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

function tool(def) {
  // outputProperties 只给需要的工具追加输出字段：共享 schema 里多一个键，
  // 就等于向模型声明「所有工具都会返回它」，那是假契约（comfy_free 的 unloaded 三键就是这样漏出去的）。
  const { name: toolName, description, properties = {}, required = [], timeoutMs = 120000, outputProperties = {}, run } = def;
  const definition = {
    name: toolName,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
    timeoutMs,
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          message: { type: 'string' },
          online: { type: 'boolean' },
          baseUrl: { type: 'string' },
          prompt_id: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          workflow: { type: 'object' },
          nodes: { type: 'object' },
          errors: { type: 'array', items: { type: 'string' } },
          warnings: { type: 'array', items: { type: 'string' } },
          items: { type: 'array', items: { type: 'object' } },
          ...outputProperties,
        },
        required: ['status'],
      },
      presentationMeta: (_args, result) => ({ status: result.status, message: result.message ?? '', prompt_id: result.prompt_id ?? '' }),
      render: (_args, result) => {
        const lines = [];
        if (result.message) lines.push(String(result.message));
        if (Array.isArray(result.files)) {
          for (const file of result.files) lines.push(String(file));
        }
        if (Array.isArray(result.errors) && result.errors.length > 0) lines.push(`错误：${result.errors.join('；')}`);
        if (Array.isArray(result.warnings) && result.warnings.length > 0) lines.push(`提示：${result.warnings.join('；')}`);
        if (lines.length === 0) lines.push(JSON.stringify(result));
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    // 出口统一净化：见 toLosslessJson 的注释。取消收口的 cancelledToolResult 也一并过一遍，
    // 免得以后再往工具返回值里加一个可选字段就整次调用失败。
    execute: (args, exec) => Promise.resolve(withToolCancellation(toolName, run, args, exec))
      .then((result) => (result === undefined ? result : toLosslessJson(result))),
  };
  // M3：把 tool() 的**入参原件**挂成不可枚举属性。registry.ts 侧据此取裸 run 与
  // schema 原件（legacyRunMap），不必把 18 个工具的业务逻辑复制第二份。
  // 不可枚举：ctx.tools.register 看到的仍是原来的六个字段，序列化/校验都看不见它。
  Object.defineProperty(definition, '__spec', { value: def, enumerable: false, configurable: true });
  return definition;
}

/** Copy a produced file into ~/.dsh/comfy-studio/outputs so the path outlives history. */
async function saveOutput(client, promptId, file) {
  const dir = join(OUTPUT_DIR, promptId.replace(/[^a-zA-Z0-9-]/g, ''));
  mkdirSync(dir, { recursive: true });
  const target = join(dir, file.filename.replace(/[\\/]/g, '_'));
  try {
    if (!existsSync(target)) {
      const response = await client.view({ filename: file.filename, subfolder: file.subfolder, type: file.type });
      if (!response.ok || response.body === null) return undefined;
      const bytes = Buffer.from(await response.arrayBuffer());
      writeFileSync(target, bytes);
    }
    return target;
  } catch {
    return undefined;
  }
}

async function runAndCollect(body, options = {}) {
  const { client } = await connect(false);
  if (client === undefined) throw new ComfyError('ComfyUI 未运行：先调用 comfy_start_service，或在本面板点「启动 ComfyUI」', 503);
  const { workflow, report } = await prepareWorkflow(body, client);
  if (body.validateOnly === true) return { status: report.ok ? 'valid' : 'invalid', report, workflow };
  // 画布通道也走唯一提交入口：记录 / planned 占位 / 产物落盘 / 侧车全由 submitTracked 负责。
  // 于是 comfy_run 的产物第一次能被图库看见——以前它们落在 outputs/<promptId>/ 里，没人扫那个目录。
  const outcome = await submitTracked({
    workflow,
    origin: options.origin === 'ui' || options.origin === 'gateway' ? options.origin : 'tool',
    source: 'canvas',
    ticketRef: typeof options.ticketRef === 'string' ? options.ticketRef : undefined,
    workflowName: typeof body.name === 'string' ? body.name : '',
    libraryId: typeof body.libraryId === 'string' ? body.libraryId : undefined,
    workflowSig: workflowSignature(workflow),
    waitSeconds: options.waitSeconds === 0
      ? 0
      : Math.max(5, Number.isFinite(options.waitSeconds) ? options.waitSeconds : 60),
    returnPendingWhenAhead: true,
  }, {
    client,
    stateDir: STATE_DIR,
    queuePosition,
    waitForPrompt,
    onBeforeSubmit: (run) => rememberJob({
      promptId: run.promptId,
      at: run.at,
      workflowName: typeof body.name === 'string' ? body.name : '',
      nodeCount: Object.keys(workflow).length,
      libraryId: typeof body.libraryId === 'string' ? body.libraryId : undefined,
      ...jobShape(body),
    }),
  });
  const promptId = outcome.promptId;
  if (outcome.status === 'queued') {
    return {
      status: 'queued',
      promptId,
      queuePosition: outcome.queuePosition,
      queuedAhead: outcome.queuedAhead,
      waiting: false,
      report,
    };
  }
  const saved = (Array.isArray(outcome.outputs) ? outcome.outputs : []).map((slot) => ({
    nodeId: slot.nodeId,
    key: slot.mid === true ? 'temp' : 'output',
    filename: slot.filename,
    subfolder: slot.subfolder,
    type: slot.type,
    kind: slot.kind,
    // 签名 URL：<img> 带不了 header，地址里的 id+过期时间一起签，图库与 IM 都能直接打开。
    url: slot.state === 'ready' ? signMediaUrl(slot.id) : PREFIX + 'output?id=' + encodeURIComponent(slot.id),
    path: slot.file,
  }));
  // 产物路径要到运行结束才知道：补写进同一条记录（不是新记一条），任务记录的详情因此
  // 能直接给缩略图，也不用回去问 ComfyUI 的 /history——它重启过就没有了。
  const jobFiles = saved.map((item) => item.path).filter((path) => typeof path === 'string' && path !== '');
  if (jobFiles.length > 0) updateJob(promptId, { files: jobFiles });
  return { status: outcome.status, promptId, files: saved, error: outcome.error, report };
}

/**
 * comfy_recipe_run 的参数合并：params 整体透传（wait_seconds 也可以从里面来），
 * 只在调用方显式给了 wait_seconds 时才覆盖它——以前这里总把 params 里的值覆盖成 undefined。
 */
export function recipeRunInput(args = {}) {
  const params = args?.params && typeof args.params === 'object' ? args.params : {};
  const merged = { ...params, recipe: args?.recipe };
  if (args?.wait_seconds !== undefined && args.wait_seconds !== null) merged.wait_seconds = args.wait_seconds;
  return merged;
}

/**
 * 18 个工具的**裸定义**（含 run），tool() 负责包装成宿主认得的花括号形状。
 * 这样拆开是为了让 M3 的 src/server/tools/registry.ts 能复用同一批 run 实现
 * （`legacyRunMap()`），而不必把业务逻辑复制一份。
 */
export function toolSet() {
  return [
    tool({
      name: 'comfy_status',
      description: '查询本机 ComfyUI 是否在线、端口、版本、显卡显存、队列长度。工作流编辑与提交前先用它确认服务状态。',
      properties: { refresh: { type: 'boolean', description: '强制重新探测端口，默认 false。' } },
      run: async (args) => {
        const { base, config, client } = await connect(args.refresh === true);
        const who = managedInstance(config);
        if (client === undefined) {
          const squatter = who.listeners.length > 0
            ? `端口 ${who.port} 上还有 pid ${who.listeners.join('、')}，但它不应答 /system_stats：先 comfy_release（只杀归属记录在案的 pid），或 taskkill /PID <pid> /T /F。`
            : '';
          return {
            status: 'offline',
            online: false,
            gateway: gatewayOnline(config),
            port: who.port,
            listeners: who.listeners,
            message: `ComfyUI 未监听 ${config.candidates[0]}。` + squatter
              + '启动只有一条路：comfy_start_service —— 它先确保 19488 网关在跑，再由网关 spawn main.py（网关没跑时会自动拉起）。',
            howTo: startupGuide(config),
          };
        }
        const [stats, queue] = await Promise.all([client.systemStats().catch(() => undefined), client.queue().catch(() => undefined)]);
        const devices = Array.isArray(stats?.devices) ? stats.devices : [];
        const running = Array.isArray(queue?.queue_running) ? queue.queue_running.length : 0;
        const pending = Array.isArray(queue?.queue_pending) ? queue.queue_pending.length : 0;
        const gpu = devices.map((d) => `${d.name ?? 'device'} 空闲 ${Math.round((d.vram_free ?? 0) / 1048576)}MB / 共 ${Math.round((d.vram_total ?? 0) / 1048576)}MB`).join('；');
        const ownership = who.managed
          ? `网关托管中（归属 pid ${who.recordPid}，root ${who.root ?? '未记录'}）`
          : `未托管：${who.port} 上有 pid ${who.listeners.join('、')}，但不在网关的归属记录里（多半是手动 python main.py 起的）——comfy_release 不会碰它，显存也无法由网关回收；正确做法是 comfy_release 后走 comfy_start_service`;
        return {
          status: 'online',
          online: true,
          managed: who.managed,
          baseUrl: base,
          message: `ComfyUI ${stats?.system?.comfyui_version ?? ''} 在线：${base}；队列 运行 ${running} / 等待 ${pending}${gpu ? `；${gpu}` : ''}；${ownership}`,
          items: [{ running, pending, gpu: devices, managed: who.managed, listeners: who.listeners }],
          ...(who.managed ? {} : { howTo: startupGuide(config) }),
        };
      },
    }),
    tool({
      name: 'comfy_monitor',
      description: '一眼看全生成进度：当前节点 / 步数 / 百分比 / 预计剩余时间、显存与内存占用、队列剩余、GPU 利用率与温度、最近一次模型加载 / 中断 / 报错。用户问「生成到哪一步了 / 进度 / 显存 / 内存 / 卡住了吗 / 还要多久」时用我。',
      properties: {
        sample_ms: { type: 'integer', description: '先等这么久（毫秒）再取快照，让新的 tqdm 进度行落盘；默认 0 表示立刻返回缓存快照；上限 5000。' },
        watch_hint: { type: 'boolean', description: 'true 时追加一句中文建议，例如「队列还有 2 个任务」。' },
        prompt_id: { type: 'string', description: '传了就查这个任务的最终状态与产物（含图/视频链接）；不传则看实时快照。' },
        wait_seconds: { type: 'integer', description: '配合 prompt_id 用：最多等这么多秒，每 2 秒查一次，任务跑完（或失败/查不到）就立刻返回。默认 0 = 只查一次。用它替代自己 sleep：在短超时的执行环境里硬等会把整段代码拖超时。' }
      },
      timeoutMs: 900000,
      // 只有这个工具返回这些字段：监控的形状与别的工具不同，别往共享 schema 里塞假契约。
      outputProperties: {
        summary: { type: 'string' },
        hint: { type: 'string' },
        compact: { type: 'string' },
        current: { type: 'object' },
        queue: { type: 'object' },
        vram: { type: 'object' },
        ram: { type: 'object' },
        gpu: { type: 'object' },
        recent: { type: 'object' },
        sampledAt: { type: 'string' },
        logPath: { type: 'string' },
      },
      run: async (args) => {
        // 按 prompt_id 查单个任务（原 comfy_job_status）：状态 + 产物链接，一次拿全。
        if (typeof args.prompt_id === 'string' && args.prompt_id !== '') {
          const { client } = await connect(false);
          if (client === undefined) return { status: 'offline', online: false, message: 'ComfyUI 未运行。' };
          const pid = args.prompt_id;
          // 三态：先看队列（运行中 / 排队中），再看历史（已完成）。只看 /history 会把
          // 运行中的任务报成 unknown，跟编造的 id 返回一模一样，用户会以为任务丢了（D-02）。
          // 两个查询各自失败都不致命：读不到就按「这一路没有」处理，最后落 unknown 才说明不存在。
          // 读失败要能与「确实没有」区分开：把 .catch 成空对象后一律报 unknown，
          // 等于把一次网络抖动说成任务丢失（I3，与 D-05 的教训相反）。
          let queue = {};
          let queueFailed = false;
          let entry;
          let historyFailed = false;
          let promptState;
          // wait_seconds：在这里等，而不是让调用方 sleep 一个固定秒数。
          // 实测代价：别的会话用 setTimeout(115s) 硬等，撞上 run_code 的 120s 预算直接超时。
          const waitSeconds = Number.isInteger(args.wait_seconds) && args.wait_seconds > 0 ? args.wait_seconds : 0;
          const deadline = Date.now() + waitSeconds * 1000;
          for (;;) {
            queue = {};
            queueFailed = false;
            entry = undefined;
            historyFailed = false;
            try { queue = await client.queue(); } catch { queueFailed = true; }
            try { entry = await client.history(pid); } catch { historyFailed = true; }
            promptState = resolvePromptStatus(pid, queue, entry === undefined ? {} : { [pid]: entry }, { queueFailed, historyFailed });
            // 只有真的还在跑 / 还在排队才继续等：done / unknown / unavailable 都是终局判断。
            if (waitSeconds === 0) break;
            if (promptState.status !== 'running' && promptState.status !== 'pending') break;
            if (Date.now() >= deadline) break;
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
          if (promptState.status === 'unavailable') {
            return {
              status: 'unavailable',
              prompt_id: pid,
              queue_position: null,
              files: [],
              errors: [],
              message: '读不到 ComfyUI 的队列与历史（连接失败）：无法判断任务 ' + pid + ' 的状态，稍后重试即可，不要当成任务丢失。',
            };
          }
          if (promptState.status === 'unknown') {
            return {
              status: 'unknown',
              prompt_id: pid,
              queue_position: null,
              files: [],
              errors: [],
              message: '任务 ' + pid + ' 不在队列也不在历史里，可能已过期或被 ComfyUI 清理（重启会清空历史）：'
                + '如果它刚提交过，用不带 prompt_id 的 comfy_monitor 看实时进度。'
                + (promptState.degraded === true ? '（注意：队列或历史有一路读取失败，这个判断可能不完整。）' : ''),
            };
          }
          const result = await client.outputs(pid);
          const files = (result.files ?? []).map((file) => {
            const url = '/api/comfy-studio/view?filename=' + encodeURIComponent(file.filename)
              + '&subfolder=' + encodeURIComponent(file.subfolder ?? '') + '&type=' + encodeURIComponent(file.type ?? 'output');
            return file.kind === 'image' ? '![' + file.filename + '](' + url + ')' : '[' + file.filename + '](' + url + ')';
          });
          // done 分支的 files / errors 与改造前逐字段一致（产物列表与失败原因不能被三态吞掉）。
          // 失败任务（history 有条目但 outputs 判 error）必须保持 error，不能被显示成「已完成」（I2）。
          const { status, label } = promptStatusLabel(promptState.status, result.status);
          const where = status === 'pending' ? label + '，第 ' + String(promptState.queue_position) + ' 位' : label;
          return {
            status,
            prompt_id: pid,
            queue_position: promptState.queue_position,
            files,
            errors: result.error ? [result.error] : [],
            message: where + '：' + files.length + ' 个产物',
          };
        }
        // 工具也会被用来「看进度」：顺手对账，长队列里失效的排队项下一次就消失了。
        void reconcileRuns();
        const requested = Number.isInteger(args.sample_ms) && args.sample_ms > 0 ? Math.min(args.sample_ms, 5000) : 0;
        const monitor = monitorNow();
        // sample_ms 是「等一下让新进度落盘」，不是「多刷几次」：刷新只有一次，且有 2.5s 超时。
        if (requested > 0) await sleep(requested);
        await monitor.refresh();
        const snapshot = monitor.snapshot();
        // 出口（含 lossless 净化）抽在 monitor.js 的 monitorReply 里：那一条 undefined 键
        // 就整条被宿主拒收（D-01），所以它必须有独立可测的入口。
        return monitorReply(snapshot, { watchHint: args.watch_hint === true });
      },
    }),
    tool({
      name: 'comfy_start_service',
      description: '启动本机统一 ComfyUI（8188，一套实例同时服务 Qwen 图像与 H3 视频）。这是唯一允许的启动入口：已在线就直接复用 → 否则让 19488 网关 spawn 实例；网关没在跑会先把它拉起来。不会再直启 python main.py——那样出来的实例没有归属记录（网关接管不了、显存回收不了），ComfyUI 入口守卫也会拒绝。失败回执带 howTo：该看哪个日志、端口被外来进程占了怎么处理。',
      timeoutMs: 30000,
      run: async () => {
        const config = resolveConnection();
        const result = await startService(config);
        return { status: result.ok ? 'ok' : 'failed', message: result.message, items: [result] };
      },
    }),
    tool({
      name: 'comfy_release',
      description: '停止统一 ComfyUI（8188）：只结束所有权记录在案的 pid（插件 started.json，或网关 instance.json 里命令行确为 main.py 的 pid），并杀掉整棵进程树；端口上认不出来的进程一律拒绝并点名，不按监听者推断归属。不碰 19488（网关）。',
      properties: {},
      timeoutMs: 30000,
      run: async () => {
        const config = resolveConnection();
        const result = releaseService(config);
        return {
          // 三种结果分开：停掉了 / 端口上还有别的进程 / 所有权不明直接拒绝（不杀）。
          status: result.ok ? 'released' : result.denied ? 'refused' : 'partial',
          message: result.message,
          items: [{ ...result, instances: instances(config) }],
        };
      },
    }),
    tool({
      name: 'comfy_free',
      description: '清空已载权重腾显存，进程保留：向 8188 的 ComfyUI 直发 POST /free（unload_models + free_memory），再按每秒一次的 /system_stats 读数确认显存真的被释放。unloaded 只在实测释放量连续两次达到阈值（config 的 free_min_release_mib，默认 512 MiB）时为 true；超时返回 false 并说明实测等了多少秒。实例本来就空（used ≤ floor 或 free ≥ total − floor，网关 120 秒空闲后是常态）时立即返回 unloaded:true 并说明「本来就是空的」，不再等满上限。还有任务在跑/排队时拒绝换载（status=busy），读不到实例时如实报不可达（status=unreachable），不返回 0/0 假读数。不经 19488 网关，网关挂了照样能换载。',
      properties: {
        floor_mib: { type: 'integer', description: '判为成功的最小实测释放量（MiB）。不传就读 config 的 free_min_release_mib，默认 512。' },
        wait_seconds: { type: 'integer', description: '最长等待秒数。不传就读 config 的 gpu_wait_seconds，默认 600。' },
      },
      // 只有这个工具返回显存三键，不要把假契约挂到别的工具上（M5）。
      outputProperties: {
        unloaded: { type: 'boolean' },
        vram_used: { type: 'integer' },
        vram_free: { type: 'integer' },
      },
      timeoutMs: 900000,
      run: async (args) => {
        const settings = freeSettings();
        // floor_mib=0 会让 released >= 0 恒真（两次采样就报假的 unloaded，D-04）：显式拒绝，
        // 不静默回落到默认阈值 —— 用户以为自己指定了阈值，实际拿到的是默认值，更误导。
        if (args.floor_mib !== undefined && args.floor_mib !== null
          && !(Number.isInteger(args.floor_mib) && args.floor_mib > 0)) {
          return {
            status: 'invalid',
            unloaded: false,
            message: 'floor_mib 必须是大于 0 的整数（收到 ' + String(args.floor_mib) + '）：0 会让任何释放都算达标，回报假的 unloaded。'
              + '不传则用配置默认值 ' + settings.floorMiB + 'MiB。',
          };
        }
        const floor = Number.isInteger(args.floor_mib) && args.floor_mib > 0 ? args.floor_mib : settings.floorMiB;
        // wait_seconds: 显式 0 = 只采一次样（不等待、不轮询）。以前 0 被当成「没传」而等满默认 600 秒（D-18）。
        const wait = Number.isInteger(args.wait_seconds) && args.wait_seconds >= 0 ? args.wait_seconds : settings.waitSeconds;
        const { base, client } = await connect(false);
        if (client === undefined) {
          return { status: 'offline', online: false, message: 'ComfyUI 未运行，无法换载：先 comfy_start_service，或确认 8188 在监听。' };
        }
        // 用实测耗时说话：请求的 wait_seconds 是上限，不是已经过去的时间（I4）。
        const started = Date.now();
        let result;
        try {
          result = await freeModels(client, { floorMiB: floor, timeoutMs: wait * 1000, intervalMs: settings.pollSeconds * 1000 });
        } catch (error) {
          const elapsed = Math.max(0, Math.round((Date.now() - started) / 1000));
          const code = Number(error?.status);
          // 前置条件不满足：不吐 vram 读数（那是假的），只报为什么没换载。
          return {
            status: code === 409 ? 'busy' : 'unreachable',
            online: true,
            baseUrl: base,
            unloaded: false,
            items: [{ error: String(error?.message ?? error), code: Number.isFinite(code) ? code : undefined, elapsed_seconds: elapsed, floor_mib: floor, wait_seconds: wait }],
            message: String(error?.message ?? error) + '（已用 ' + elapsed + ' 秒，未改动显存）',
          };
        }
        const elapsed = Math.max(0, Math.round((Date.now() - started) / 1000));
        // 三种结局要说得不一样：已卸载 / 本来就空（短路，没等也没发 /free）/ 没到阈值。
        const message = result.already_empty === true
          ? '显存本来就是空的（进程保留）：vram_used ' + result.vram_used + 'MiB / vram_free ' + result.vram_free + 'MiB，未发 /free、未等待。'
          : result.unloaded
            ? '已卸载模型（进程保留）：实测腾出显存，用时 ' + elapsed + ' 秒，vram_used ' + result.vram_used + 'MiB / vram_free ' + result.vram_free + 'MiB。'
            : '换载未达阈值：实测已等 ' + elapsed + ' 秒（上限 ' + wait + ' 秒），vram_used ' + result.vram_used + 'MiB / vram_free ' + result.vram_free + 'MiB（阈值 ' + floor + 'MiB）。';
        return {
          status: result.unloaded ? 'unloaded' : 'kept',
          online: true,
          baseUrl: base,
          unloaded: result.unloaded,
          vram_used: result.vram_used,
          vram_free: result.vram_free,
          items: [{ ...result, floor_mib: floor, wait_seconds: wait, elapsed_seconds: elapsed }],
          message,
        };
      },
    }),
    tool({
      name: 'comfy_nodes',
      description: '按关键字或分类检索 ComfyUI 节点库，返回节点类名、分类、输入参数（类型/默认值/范围/可选项）、输出槽位。搭建工作流前必须用它核对真实类名与参数名，不要凭记忆写节点。搭出来的是「工作流」（节点图本体）；要复用就先 comfy_workflow_save，再基于它用 comfy_recipe_save 建配方。',
      properties: {
        query: { type: 'string', description: '类名或分类关键字，例如 KSampler、MiniMaxH3、video、image。' },
        category: { type: 'string', description: '按分类前缀过滤，例如 "image" 或 "MiniMax H3"。' },
        limit: { type: 'integer', description: '最多返回多少个节点，默认 40。' },
      },
      run: async (args) => {
        const { client } = await connect(false);
        if (client === undefined) return { status: 'offline', online: false, message: 'ComfyUI 未运行，节点库不可用。' };
        const nodes = await nodeSchema(client);
        const query = String(args.query ?? '').trim().toLowerCase();
        const category = String(args.category ?? '').trim().toLowerCase();
        const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 40;
        const hits = [];
        for (const [cls, def] of Object.entries(nodes)) {
          if (query !== '' && !cls.toLowerCase().includes(query) && !def.category.toLowerCase().includes(query)) continue;
          if (category !== '' && !def.category.toLowerCase().startsWith(category)) continue;
          hits.push([cls, def]);
        }
        hits.sort((a, b) => (a[0] === args.query ? -1 : b[0] === args.query ? 1 : a[0].localeCompare(b[0])));
        const picked = Object.fromEntries(hits.slice(0, limit));
        return {
          status: 'ok',
          nodes: picked,
          message: `匹配 ${hits.length} 个节点，返回前 ${Math.min(limit, hits.length)} 个：${Object.keys(picked).join(', ')}`,
        };
      },
    }),
    tool({
      name: 'comfy_build',
      description:
        '装配并校验工作流。传 workflow 直接规范化（把 "3" 这类引用转成 ["3",0]，自动补布局）；传 spec 则按 {"nodes":[{id,class_type,inputs,ui}],"links":[{"from":"3:0","to":"5.prompt"}]} 组装。返回校验后的 API 格式工作流与错误/提示清单。产物是「工作流」本体：要长期复用就 comfy_workflow_save，要预置参数就基于它 comfy_recipe_save。【节点命名是硬要求】给每个节点的 __ui.title 写这个节点在本图里的用途（如「风格化lora」「人物lora」「正向提示词」「首帧参考」「尺寸控制」），不许留空、不许照抄 class_type：同名 class_type 在一张图里常常有好几个（两条 LoraLoaderModelOnly、三四个 CLIPTextEncode），不写用途，图存下来之后人和 agent 都分不清哪个是哪个。spec 形式把同一对象放在 nodes[].ui。',
      properties: {
        workflow: { type: 'object', description: 'API 格式工作流对象（节点 id → {class_type, inputs, __ui}）。__ui 写 {title, x, y}：title 是节点用途名，必须每个节点都给。' },
        spec: { type: 'object', description: '简化装配描述：nodes + links。nodes[].ui 与 workflow 的 __ui 同形（{title,x,y}），按用途命名。' },
        validate: { type: 'boolean', description: '是否对照在线节点库强校验，默认 true。' },
      },
      run: async (args) => {
        const { client } = await connect(false);
        let raw = args.workflow;
        if (!raw && args.spec) raw = specToWorkflow(args.spec);
        if (!raw) throw new ComfyError('需要 workflow 或 spec');
        // validate:false = 跳过「对照在线节点库」的必填/类型比对；结构校验（链接元组形状、
        // 悬空链接、环形依赖）始终跑。以前这个参数完全没接进链路，true/false/缺省返回逐字节
        // 相同、verified 恒 true（D-09）。
        const wantValidate = args.validate !== false;
        // 返回给调用方的是 normalized，不是 prepareWorkflow 的 workflow：后者是 stripEditorFields
        // 过的「提交体」（__ui / 注释全剥），拿它接着去 comfy_workflow_save 就等于把节点用途名丢掉。
        // normalized 带 __ui.title 与自动布局，才是下一步要写进库里的那张图。
        const { normalized, report } = await prepareWorkflow(
          { workflow: raw, validateOnly: true, skipValidation: !wantValidate },
          client,
        );
        const workflow = normalized ?? {};
        // 软约束：不拦下这次装配，但把「还有几个节点没按用途命名」明说出来。
        const untitled = Object.values(workflow).filter(
          (node) => !(node && node.__ui && typeof node.__ui.title === 'string' && node.__ui.title !== ''),
        ).length;
        const namingHints = untitled === 0
          ? []
          : [`${untitled} 个节点没有 __ui.title：按用途给每个节点命名（同名 class_type 在面板和以后读这张图时全靠它区分）。`];
        // 只有「在线且没关校验」才算 verified；否则只能说未对照节点库校验，不能说校验通过。
        const verified = client !== undefined && wantValidate;
        const why = !wantValidate
          ? '已按 validate:false 跳过在线节点库比对，只做了结构校验（链接元组 / 悬空链接 / 环形依赖）'
          : '未对照节点库校验必填与类型；如需强校验请先 comfy_status 确认在线';
        return {
          status: !verified ? 'unverified' : report.ok ? 'valid' : 'invalid',
          verified,
          workflow,
          errors: report.errors,
          warnings: verified ? [...report.warnings, ...namingHints] : [...report.warnings, why + '。', ...namingHints],
          message: !verified
            ? `已规范化 ${Object.keys(workflow).length} 个节点（未对照节点库校验）`
            : report.ok ? `校验通过，${Object.keys(workflow).length} 个节点` : `校验失败：${report.errors.slice(0, 6).join('；')}`,
        };
      },
    }),
    tool({
      name: 'comfy_run',
      description: '提交工作流到 ComfyUI 队列并取回结果。可用 workflow 直接提交，或用 library_id 提交已保存的工作流。返回 prompt_id、状态与产物（本地路径 + 预览链接）。只有任务已经在跑或排在队首时才等 wait_seconds；前面还有别的任务时立即返回 status=queued + queue_position（长队列里干等几十分钟没有意义，凭 prompt_id 用 comfy_monitor 追）。这里提交的是「工作流本体」（临时改图/调试用）；常规出图出片优先 comfy_recipe_run —— 配方 = 某个工作流 + 预置参数。',
      properties: {
        workflow: { type: 'object', description: 'API 格式工作流。' },
        library_id: { type: 'string', description: '已保存工作流的 id，二选一。' },
        name: { type: 'string', description: '本次运行的名字，写进任务记录。' },
        wait_seconds: { type: 'integer', description: '只对「已经在跑 / 排在队首」的任务生效的等待秒数，0 表示只提交不等待，默认 90；任务排在别人后面时不等待，直接返回 prompt_id 与队列位置。' },
      },
      timeoutMs: 300000,
      run: async (args) => {
        const body = { validateOnly: false };
        if (typeof args.library_id === 'string' && args.library_id !== '') {
          const entry = readLibrary(args.library_id);
          // 空壳（只剩连线）提交上去只会换回一串「缺必需输入」的 ComfyUI 报错；
          // 在这里拦下并说清怎么修，比让调用方猜更有用。
          if (countParams(entry.workflow) === 0) {
            throw new ComfyError('这份工作流没有参数：请先在画布上填参数再保存，或改用配方运行', 400);
          }
          body.workflow = entry.workflow;
          body.name = entry.name;
          body.libraryId = entry.id;
        } else if (args.workflow) {
          body.workflow = args.workflow;
          body.name = typeof args.name === 'string' ? args.name : '';
        } else {
          throw new ComfyError('需要 workflow 或 library_id');
        }
        const result = await runAndCollect(body, { waitSeconds: Number.isInteger(args.wait_seconds) ? args.wait_seconds : 90 });
        const files = (result.files ?? []).map((file) => {
          const url = `/api/comfy-studio/view?filename=${encodeURIComponent(file.filename)}&subfolder=${encodeURIComponent(file.subfolder ?? '')}&type=${encodeURIComponent(file.type ?? 'output')}`;
          return file.kind === 'image' ? `![${file.filename}](${url})` : `[${file.filename}](${url})`;
        });
        const queuedAhead = Number.isInteger(result.queuedAhead) ? result.queuedAhead : 0;
        return {
          status: result.status,
          prompt_id: result.promptId,
          files,
          // 排队早退时把位置说清楚：调用方要的是「它在队里第几」，不是一句「已入队」。
          // 没有排队位置就不带这个键：值是 undefined 会让宿主把整次调用判成 not lossless JSON。
          ...(Number.isInteger(result.queuePosition) ? { queue_position: result.queuePosition } : {}),
          errors: result.error ? [result.error] : [],
          warnings: result.report?.warnings ?? [],
          message:
            result.status === 'done'
              ? `完成：${(result.files ?? []).length} 个产物${(result.files ?? []).some((f) => f.path) ? `，已存到 ${(result.files ?? []).filter((f) => f.path).map((f) => f.path).join(', ')}` : ''}`
              : result.status === 'timeout'
                ? `已提交但尚未完成（超时），用 comfy_monitor 带 prompt_id ${result.promptId} 继续查`
                : result.status === 'queued'
                  ? (queuedAhead > 0
                    ? `已入队 prompt_id=${result.promptId}，前面还有 ${queuedAhead} 个任务（队列第 ${queuedAhead + 1} 位）：没有在这里挂着等，跑到了再用 comfy_monitor 带 prompt_id 查，或稍后重新取产物`
                    : `已入队 prompt_id=${result.promptId}`)
                  : `状态 ${result.status}${result.error ? `：${result.error}` : ''}`,
        };
      },
    }),
    tool({
      name: 'comfy_cancel',
      description: '取消一个排队/运行中的任务（prompt_id），或 clear:true 清空整个等待队列。运行中的任务会被 interrupt。',
      properties: {
        prompt_id: { type: 'string' },
        clear: { type: 'boolean' },
      },
      run: async (args) => {
        const { client } = await connect(false);
        if (client === undefined) throw new ComfyError('ComfyUI 未运行', 503);
        if (args.clear === true) {
          await client.clearQueue();
          return { status: 'cleared', message: '等待队列已清空' };
        }
        if (typeof args.prompt_id !== 'string') throw new ComfyError('需要 prompt_id 或 clear:true');
        const result = await client.cancel(args.prompt_id);
        return { status: result.action, message: `任务 ${args.prompt_id}：${result.action}` };
      },
    }),
    tool({
      name: 'comfy_workflow_save',
      description: '把工作流存进 DSH 的工作流库（~/.dsh/comfy-studio/workflows），之后面板里能直接用 library_id 打开与运行。存的是「工作流本体」：节点与连线一经保存就冻结，参数值可以改，结构不能改 —— 要改结构请新建一条（不传 id 或 new_copy:true）。bind 是「参数名 → 节点id.输入名」的映射，属于工作流；参数束只带参数值。要建参数束用 comfy_recipe_save。【保存前给每个节点写 __ui.title】按用途命名（「风格化lora」「人物lora」「正向提示词」「参考图」…），这是面板与后续读取唯一能认出节点的东西；缺了它，以后打开这张图只能看到一片 class_type。title 不参与结构签名，改名不会把图判成变体，也不会影响已有配方。',
      properties: {
        name: { type: 'string' },
        workflow: { type: 'object', description: 'API 格式工作流（节点 id → {class_type, inputs, __ui:{title,x,y}}）。__ui.title 按用途命名，每个节点都要有。' },
        id: { type: 'string', description: '同一条工作流重存时给 id（只允许改参数值，结构变了会 400）。' },
        note: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        bind: { type: 'object', description: '{ 参数名: "节点id.输入名" }：参数束按这张表把参数写进节点。不传则沿用既有映射；传 {} 清空。' },
        new_copy: { type: 'boolean', description: 'true 时跳过复用，强制新建一条同形态条目（用户要独立命名的副本时用）。' },
      },
      required: ['name', 'workflow'],
      run: async (args) => {
        // 空图不该进库：以前 pass 一次就落一条点不开的空壳（实测两条 workflow:{}）。
        if (args.workflow === null || typeof args.workflow !== 'object' || Array.isArray(args.workflow)
          || Object.keys(args.workflow).length === 0) {
          throw new ComfyError('需要非空 workflow：nodes 里至少要有一个节点，否则存进库里只是个点不开的空壳', 400);
        }
        const entry = saveLibrary(
          {
            id: typeof args.id === 'string' && args.id !== '' ? args.id : undefined,
            name: args.name,
            note: args.note ?? '',
            tags: Array.isArray(args.tags) ? args.tags : [],
            workflow: args.workflow,
            ...(args.bind === undefined ? {} : { bind: args.bind }),
          },
          { newCopy: args.new_copy === true },
        );
        // id / path 必须回给调用方：从 message 里正则捞 id 是踩过坑的（取错就删错同签名条目）。
        // 复用分支要把「请求的名字没采用」说清：否则调用方会以为库里多了它要的那条。
        const message = entry.reused
          ? `已并入既有工作流 ${entry.name}（id=${entry.id}）到 ${entry.path}`
            + (entry.requestedName === undefined ? '' : `；请求的名字「${entry.requestedName}」未采用，要独立条目请传 new_copy:true`)
          : `已保存 ${entry.name}（id=${entry.id}）到 ${entry.path}`;
        // 软约束：入库照旧，但把「还有几个节点没按用途命名」写进回执，别让它悄悄沉进库底。
        const untitled = Object.values(args.workflow).filter(
          (node) => !(node && node.__ui && typeof node.__ui.title === 'string' && node.__ui.title !== ''),
        ).length;
        const namingNote = untitled === 0 ? '' : `；${untitled} 个节点没有 __ui.title，打开面板只能看到 class_type（建议按用途补名）`;
        return {
          status: 'saved',
          id: entry.id,
          name: entry.name,
          path: entry.path,
          message: message + namingNote + (entry.bindCount > 0 ? `；bind ${entry.bindCount} 个参数` : '；还没有 bind，运行时按节点 widget 自动推导'),
        };
      },
    }),
    tool({
      name: 'comfy_workflow_bind',
      description: '只改一条工作流的 bind（参数名 → "节点id.输入名" 的映射），不动节点图、不动任何参数束。参数束只存参数值，落点全靠这张表：bind 少一个键，对应参数在运行时就没有落点（会被拒绝，而不是静默用节点默认值）。mode=merge（默认）逐键覆盖、未提到的键沿用；mode=replace 整表替换。每个目标节点的 nodeId 必须真的存在于这条工作流里，否则 400 点名——写错 nodeId 的后果是「参数看着有、跑起来不生效」。',
      properties: {
        id: { type: 'string', description: '工作流 id（库 id / wf-<签名>）。' },
        bind: { type: 'object', description: '{ 参数名: "节点id.输入名" }；参数名不能用保留名 recipe / wait_seconds。' },
        mode: { type: 'string', enum: ['merge', 'replace'], description: 'merge（默认）逐键覆盖；replace 整表替换。' },
      },
      required: ['id', 'bind'],
      outputProperties: {
        id: { type: 'string' },
        bindCount: { type: 'integer' },
        added: { type: 'array', items: { type: 'string' } },
        removed: { type: 'array', items: { type: 'string' } },
      },
      run: async (args) => {
        const raw = typeof args.id === 'string' ? args.id.trim() : '';
        if (raw === '') throw new ComfyError('需要 id：要改哪条工作流的 bind', 400);
        if (args.bind === null || typeof args.bind !== 'object' || Array.isArray(args.bind)) {
          throw new ComfyError('需要 bind：{ 参数名: "节点id.输入名" }', 400);
        }
        const found = readWorkflow(raw);
        const workflow = found.workflow !== null && typeof found.workflow === 'object' ? found.workflow : {};
        // readWorkflow 只保证「找得到这张图」，不带 bind（模板条目也没有）；既有 bind 一律从库条目读。
        const libId = typeof found.id === 'string' && found.id !== '' ? found.id : raw;
        let libEntry = null;
        try {
          libEntry = readLibrary(libId);
        } catch {
          libEntry = null;
        }
        const next = normalizeWorkflowBind(args.bind);
        // 目标节点必须存在：打错一个 nodeId，运行期就是「参数静默不生效」。
        const missing = [];
        for (const [param, target] of Object.entries(next)) {
          const nodeId = String(target).split('.')[0];
          if (!Object.hasOwn(workflow, nodeId)) missing.push(param + ' → ' + target);
        }
        if (missing.length > 0) {
          const ids = Object.keys(workflow).slice(0, 12).join(', ');
          throw new ComfyError(
            `bind 指向不存在的节点：${missing.join('、')}（这条工作流的前 12 个节点 id：${ids}）`,
            400,
          );
        }
        const before = libEntry === null ? {} : bindOf(libEntry);
        const mode = args.mode === 'replace' ? 'replace' : 'merge';
        const merged = mode === 'replace' ? next : { ...before, ...next };
        const saved = saveLibrary({
          id: libId,
          name: typeof found.name === 'string' && found.name !== '' ? found.name : libId,
          note: typeof (libEntry ?? {}).note === 'string' ? libEntry.note : '',
          tags: Array.isArray((libEntry ?? {}).tags) ? libEntry.tags : [],
          workflow,
          bind: merged,
        }, { bindMode: mode });
        const added = Object.keys(merged).filter((key) => !Object.hasOwn(before, key));
        const removed = Object.keys(before).filter((key) => !Object.hasOwn(merged, key));
        return {
          status: 'ok',
          id: String(saved.id),
          bindCount: Object.keys(merged).length,
          added,
          removed,
          message: `${mode === 'replace' ? '整表替换' : '合并'}完成：bind ${Object.keys(before).length} → ${Object.keys(merged).length} 个参数`
            + (added.length > 0 ? `；新增 ${added.join('、')}` : '')
            + (removed.length > 0 ? `；移除 ${removed.join('、')}` : ''),
        };
      },
    }),
    tool({
      name: 'comfy_workflow_list',
      description: '列出工作流（节点图本体）：模板（磁盘上的历史工作流）、工作流库（用 workflow_save 存的）、以及只存在于配方里的 base 工作流。每个工作流带 recipeCount / recipeIds —— 配方是它的下一级：基于它 + 预置参数，不复制节点图，也不能脱离它存在。要图就用本工具（传 id），要参数就用 comfy_recipe_list。读图先看每个节点的 __ui.title：那是保存时写的用途名（「风格化lora」「正向提示词」…），没有 title 才退回去看 class_type。',
      properties: {
        source: { type: 'string', enum: ['all', 'template', 'library', 'recipe-base'], description: '只看某一类来源，默认全部；传 id 时作为读取来源提示（不传则依次尝试三种）。' },
        withRecipes: { type: 'boolean', description: 'true 时附带每个工作流下面的配方清单（id / name / label / kind / outputs）。' },
        id: { type: 'string', description: '传了就只返回这个工作流的完整节点图（模板 id / 库 id / wf-<签名>）；不传则列清单。' },
      },
      run: async (args) => {
        // 按 id 读单个工作流的节点图（原 comfy_workflow_get）。
        if (typeof args.id === 'string' && args.id !== '') {
          const found = readWorkflow(args.id, args.source);
          return {
            status: 'ok',
            id: found.id,
            name: found.name,
            source: found.source,
            workflow: found.workflow,
            message: '工作流 ' + found.name + '：' + Object.keys(found.workflow ?? {}).length + ' 个节点',
          };
        }
        const wanted = typeof args.source === 'string' && args.source !== '' ? args.source : 'all';
        const all = listWorkflows();
        const items = wanted === 'all' ? all : all.filter((item) => item.source === wanted);
        const recipes = loadRecipes({ slim: true });
        const byId = new Map(recipes.map((item) => [item.id, item]));
        const rows = items.map((item) => (args.withRecipes === true
          ? {
            ...item,
            recipes: (item.recipeIds || []).map((id) => {
              const recipe = byId.get(id);
              return recipe === undefined
                ? { id }
                : { id: recipe.id, name: recipe.name, label: recipe.label, kind: recipe.kind, outputs: recipe.outputs };
            }),
          }
          : item));
        const attached = rows.filter((item) => item.recipeCount > 0).length;
        const total = rows.reduce((sum, item) => sum + (Number(item.recipeCount) || 0), 0);
        return {
          status: 'ok',
          items: rows,
          message: `工作流 ${rows.length} 个（${attached} 个挂着配方，共 ${total} 份配方）`,
        };
      },
    }),
    tool({
      name: 'comfy_workflow_delete',
      description: '删除一个工作流，并默认把挂在它下面的配方一起删掉（配方是它的下一级，本体没了就成孤儿）。id 用 comfy_workflow_list 返回的 id：库条目连库文件一起删；recipe-base（id 形如 wf-<签名>，图只存在于配方里）删的就是那组配方。传 recipes:"keep" 时只删工作流本体、配方留在磁盘上（失去归属但仍能直接运行）。只删工作流与配方文件，已生成的图片/视频不受影响；模板来源的 .json 不在这里删（走模板删除）。',
      properties: {
        id: { type: 'string', description: '工作流 id：库条目 id，或 wf-<签名> / 裸签名。' },
        recipes: { type: 'string', enum: ['delete', 'keep'], description: 'delete（默认）连配方一起删；keep 只删工作流本体。' },
      },
      required: ['id'],
      // 只有删除工具返回这些键（配方明细、同签名条目数），别往共享 schema 里塞假契约。
      outputProperties: {
        id: { type: 'string' },
        signature: { type: 'string' },
        workflowDeleted: { type: 'boolean' },
        partial: { type: 'boolean' },
        recipes: { type: 'object' },
        siblingsRemaining: { type: 'integer' },
        sharedWith: { type: 'array', description: '同签名下的其他库条目（它们的配方也在这批里）' },
        recipeNames: { type: 'array', description: '本次真删掉的配方名' },
      },
      run: async (args) => {
        const result = deleteWorkflowWithRecipes(args.id, { recipes: args.recipes });
        // partial：有配方删不掉，工作流本体故意留着——status 说实话，别让调用方以为已清干净。
        return { status: result.partial === true ? 'partial' : 'ok', ...result };
      },
    }),
    tool({
      name: 'comfy_workflow_merge',
      description: '把几条重复的工作流合并成一条：from 里的形态副本（equal / shape-copy）并入 into，挂在副本下的配方改归属到 into，副本条目删除。任一条是真实变体就整批 409 且一个字节都不写（先全量校验再执行写）。合并只换归属，不删任何配方。面板与清理脚本共用这条能力。',
      properties: {
        from: { type: 'array', items: { type: 'string' }, description: '要合并掉的工作流 id 数组（只接受与 into 等价的形态副本；id 来自 comfy_workflow_list）。' },
        into: { type: 'string', description: '保留的工作流 id：name / note / tags / 节点图一律保持原样。' },
      },
      required: ['from', 'into'],
      // 合并回执的专属形状：moved 是被重绑的配方，deleted 是被删掉的副本 id。
      outputProperties: {
        moved: { type: 'array', items: { type: 'object' }, description: '被重绑的配方：[{recipeId, from}]' },
        deleted: { type: 'array', items: { type: 'string' }, description: '被合并掉的（已删除的）工作流 id' },
      },
      run: async (args) => {
        // 等价门槛与 409 在 comfy.js：任一条 variant 整批拒绝，且写之前就失败。
        const result = mergeWorkflows(args.from, args.into);
        return {
          status: 'ok',
          moved: result.moved,
          deleted: result.deleted,
          message: `把 ${result.deleted.length} 条工作流并进 ${args.into}，重绑配方 ${result.moved.length} 份`,
        };
      },
    }),
    tool({
      name: 'comfy_recipe_list',
      description: '列出参数束。参数束 = 「某条工作流 + 一组结构性参数」：不复制节点图、不存 bind；同一工作流下参数组合唯一，填一样的参数就是同一条束（撞键自动复用）。每条回执都带 bind（{参数名:"节点id.输入名"}）与 params，拿到就能直接 comfy_recipe_run。name 对 id / 名称 / label / 别名做模糊匹配，一律返回集合；exact:true 时要求唯一命中。',
      properties: {
        kind: { type: 'string', enum: ['image', 'video'], description: '只看图像束或视频束，默认两类都列。' },
        name: { type: 'string', description: '按名称模糊查（同时匹配 id / 名称 / label / 别名）。' },
        workflowId: { type: 'string', description: '只看挂在某条工作流下的束（库 id / wf-<签名> / 模板 id 都认）。' },
        params: { type: 'object', description: '按结构性参数精确筛选：只返回参数与这几项完全相同的束。' },
        exact: { type: 'boolean', description: 'true 时名称必须精确命中一条，多命中直接报错。' },
        pinned: { type: 'boolean', description: 'true 只看已固定；false 只看未固定。' },
        limit: { type: 'integer', description: '最多返回多少条，默认 50。' },
        offset: { type: 'integer', description: '跳过前 N 条，默认 0。' },
      },
      run: async (args) => {
        const { items, total, errors } = listRecipes({
          ...(typeof args.kind === 'string' && args.kind !== '' ? { kind: args.kind } : {}),
          ...(typeof args.name === 'string' && args.name.trim() !== '' ? { name: args.name.trim() } : {}),
          ...(typeof args.workflowId === 'string' && args.workflowId.trim() !== ''
            ? { workflowId: canonicalWorkflowRef(args.workflowId) }
            : {}),
          ...(args.params !== null && typeof args.params === 'object' ? { params: args.params } : {}),
          exact: args.exact === true,
          ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
          limit: Number.isInteger(args.limit) && args.limit >= 0 ? args.limit : 50,
          offset: Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0,
        });
        const bindCache = new Map();
        const nodeCache = new Map();
        const rows = items.map((item) => {
          const bind = bindOfWorkflow(item.workflowId, bindCache);
          // bind 的目标节点在这条工作流里不存在 = 这个参数运行时必然没有落点。
          // 提前标出来，比等到 applyBind 抛「指向不存在的节点」早一步，也解释了「为什么这个参数不生效」。
          const nodeIds = workflowNodeIds(item.workflowId, nodeCache);
          const bindMissing = Object.entries(bind)
            .filter(([, target]) => nodeIds.size > 0 && !nodeIds.has(String(target).split('.')[0]))
            .map(([param, target]) => ({ param, target }));
          return {
            id: item.id,
            kind: item.kind,
            name: item.name,
            ...(item.label === '' ? {} : { label: item.label }),
            ...(item.aliases.length === 0 ? {} : { aliases: item.aliases }),
            workflowId: item.workflowId,
            workflowSig: item.workflowSig,
            params: item.params,
            bind,
            ...(bindMissing.length === 0 ? {} : { bindMissing }),
            // 形状与 HTTP 一致（{type}，不是裸字符串）：前端两处都读 output.type。
            output: item.output,
            pinned: item.pinned,
            // 工作流被删/被重建时前端要能标出「这条束跑不了」，不能等到点生成才报错。
            stale: item.stale === true,
            updatedAt: item.updatedAt,
          };
        });
        // 两类「查不到」必须给出可操作的下一步，否则调用方会反复怀疑缓存/重启：
        // ① 旧 id（已迁到新 id）；② 旧格式配方文件（内嵌 workflow、没有 workflowId，被跳过）。
        // 实测另一个会话为此绕了 6 次调用，最后手写回一份旧格式文件还是查不到。
        const notes = [];
        const asked = typeof args.name === 'string' ? args.name.trim() : '';
        if (asked !== '' && rows.length === 0) {
          const alias = recipeAliases()[asked];
          if (typeof alias === 'string' && alias !== '') {
            const target = listRecipes({ name: alias, exact: true }).items[0];
            notes.push('「' + asked + '」是旧 id，已迁移为 ' + alias + (target ? '（' + target.name + '）' : '') + '，换新 id 再查');
          }
        }
        const legacyCount = errors.filter((text) => text.includes('缺少 workflowId')).length;
        if (legacyCount > 0) {
          notes.push(
            legacyCount + ' 个旧格式配方被跳过（内嵌 workflow、没有 workflowId）：'
            + '用 scripts/migrate-bundles.mjs 迁移，或调 comfy_recipe_save 传它的 workflow + bind + params 建成参数束',
          );
        }
        return {
          status: 'ok',
          items: rows,
          errors,
          message: `参数束 ${rows.length} 条（共 ${total} 条）`
            + (rows.length > 0 ? `；工作流 ${new Set(rows.map((row) => row.workflowId)).size} 条` : '')
            + (errors.length > 0 ? `；${errors.length} 个文件读不出来，首条：${errors[0]}` : '')
            + (notes.length > 0 ? '；' + notes.join('；') : ''),
        };
      },
    }),
    tool({
      name: 'comfy_recipe_delete',
      description: '删除单份配方（image / video 两个目录都会找；id 来自 comfy_recipe_list，不是配方名）。配方文件与它自带的 ui 一起消失，已生成的媒体不受影响。要把一张图下面的配方全部清掉（连工作流本体）就用 comfy_workflow_delete。',
      properties: { id: { type: 'string', description: '配方 id（comfy_recipe_list 返回的 id）。' } },
      required: ['id'],
      // 删除回执的形状：id / kind / deleted / path 只有这一族工具会出现。
      outputProperties: {
        id: { type: 'string' },
        kind: { type: 'string' },
        deleted: { type: 'boolean' },
        path: { type: 'string' },
      },
      run: async (args) => {
        const removed = deleteOneRecipe(args.id);
        return { status: 'ok', ...removed };
      },
    }),
    tool({
      name: 'comfy_recipe_save',
      description: '保存参数束：某条工作流 + 一组结构性参数（模型/lora 名与强度、尺寸/画幅、时长、步数、cfg、sampler）。束不存节点图、不存 bind：图与 bind 都在工作流上。唯一性：同一工作流下参数组合相同就是同一条束 —— 撞键时不新建，直接返回既有那条（matched:true），你给的新名字记进别名。prompt / negative / seed / 参考图不是结构性参数，不参与唯一性（运行时临时覆盖即可），作为束的运行时默认值保存。只传 workflowId 表示挂到已有工作流；同时传 workflow 图会先按「结构冻结」规则存成/复用一条工作流（结构变了会新建）。',
      properties: {
        kind: { type: 'string', enum: ['image', 'video'], description: '束类型：image 出图，video 出视频。' },
        name: { type: 'string', description: '束名（标签）。撞键时既有名字优先，这里给的名字进 aliases。' },
        params: { type: 'object', description: '结构性参数。键名对应工作流 bind（如 width/lora_strength）；提示词、种子、参考图也可放进来，它们不进唯一键。' },
        workflowId: { type: 'string', description: '挂到哪条工作流（库 id / wf-<签名> / 模板 id）。推荐：先 comfy_workflow_save，再只传 workflowId。' },
        workflow: { type: 'object', description: '可选：API 格式节点图。不传 workflowId 时先用它存成一条工作流；工作流结构一经保存不可覆盖。同样给每个节点带 __ui.title 按用途命名。' },
        workflowName: { type: 'string', description: '同时传 workflow 时，新建工作流用的名字；不传就用 label 或 name。' },
        bind: { type: 'object', description: '可选：{ 参数名: "节点id.输入名" }，写进工作流（首个束建立映射时用）。' },
        label: { type: 'string', description: '显示名（面板里显示的名字）。' },
        output: { type: 'object', description: '{type:"image"|"video"}；不传就按工作流里的输出节点推断。' },
        pinned: { type: 'boolean', description: 'true 固定这条束（未固定且 30 天不用会被归档）。' },
        ui: { type: 'object', description: '可选表单 schema（{version:1, fields:[...]}）。不传就按工作流 bind + 参数自动推导。' },
      },
      required: ['kind', 'params'],
      run: async (args) => {
        // 校验与写盘全在 saveRecipeCore：这个工具与 HTTP /recipe/save 是同一套 CRUD。
        const result = saveRecipeCore(args);
        const saved = result.saved;
        const message = result.matched
          ? `参数组合已存在参数束「${saved.name}」（id=${saved.id}），已复用；参数与名字保持原样`
            + (result.aliases.length > 0 ? `，别名：${result.aliases.join('、')}` : '')
          : `已新建参数束 ${saved.name}（id=${saved.id}）→ 工作流 ${saved.workflowId}`
            + (result.workflowCreated ? '（新建）' : '（复用）');
        return {
          status: 'saved',
          id: saved.id,
          name: saved.name,
          path: saved.path,
          matched: result.matched,
          aliases: result.aliases,
          warnings: result.warnings,
          message: message + (result.derivedUi ? `；表单按 bind 推导 ${result.ui.fields.length} 个字段` : `；表单 ${result.ui.fields.length} 个字段`),
        };
      },
    }),
    tool({
      name: 'comfy_recipe_run',
      description: '用户要出图、画图、生成图片、出片、生成视频时用我（首选入口）。按参数束出图或出视频：束只带参数，图与 bind 取自它所属的工作流；params 按 bind 写进节点，提交 /prompt、轮询 /history，再用 /view 取回产物存到 ~/.dsh/comfy-studio/outputs/{images,videos}/<taskId>.<ext>。返回 taskId、本地路径、sha256 与 /api/comfy-studio/output?id=<taskId> 播放地址。recipe 可传束 id 或束名（唯一模糊命中即可）。params 只放行运行时覆盖：prompt / negative / seed / 参考图 / wait_seconds —— 结构性参数（尺寸、lora 强度、时长、步数）要改就新建一条束，否则跑出来的东西没有对应的束。要临时改图或拼新图，用 comfy_run。时长上限 17 秒（17 秒 = 413 帧，17.2 秒以上不接受）；「时长必须在 1 到 15 之间」是旧版本的报错，已经放开到 17，看到它说明你在跟旧数据/旧会话对话，不要据此把镜头降到 15 秒。',
      properties: {
        recipe: { type: 'string', description: '参数束：id 或名称（名称多命中会列出候选并报错）；也可以把束对象 JSON.stringify 后传进来。' },
        workflowId: { type: 'string', description: '可选断言：这条束必须属于该工作流（库 id / wf-<签名>），不匹配直接报错。' },
        params: { type: 'object', description: '运行时覆盖，放行 prompt / negative / seed / 参考图路径 / wait_seconds / duration_seconds。**duration_seconds 可单次覆盖**（1–17 秒，17 秒 = 413 帧）：想跑 17 秒就直接传，不必新建束；遇到「时长」相关报错时先确认上限是 17，不要自己降到 15。值为本地图片路径（绝对或相对）时先上传到 ComfyUI input 的 dsh-ref/，文件名取内容 sha256：换图必换名，不受节点缓存影响；路径写错或落不到 LoadImage 槽位会直接报错。' },
        wait_seconds: { type: 'integer', description: '等待结果的秒数，默认图像 600、视频 1800。只对「已经在跑 / 排在队首」的任务生效：前面还有别的任务时立即返回 status=queued + queue_position，不占用会话空等。' },
        dry_run: { type: 'boolean', description: 'true 时只做预检：把你给的 params 按 bind 试写一遍，报出「哪些参数没有落点 / bind 指向不存在的节点 / 工作流已失效」，不提交任何任务。调参数时先用它，别靠跑实验试。' },
      },
      required: ['recipe'],
      timeoutMs: 1800000,
      run: async (args) => {
        // startedAt 取「提交前」这一刻：与 recipe/run 的计时口径一致，elapsed 才是同一种数。
        const startedMs = Date.now();
        let recipe = args.recipe;
        if (typeof recipe === 'string' && recipe.trim().startsWith('{')) {
          // 面板顺手传对象时是 JSON 字符串：还原成对象，runRecipe 两种都收。
          try {
            recipe = JSON.parse(recipe);
          } catch {
            throw new ComfyError('recipe 不是合法 JSON');
          }
        }
        // 断言：这条束必须属于指定工作流。束模型下归属就是 workflowId 字段，不必再比签名。
        if (typeof args.workflowId === 'string' && args.workflowId.trim() !== '') {
          const raw = args.workflowId.trim();
          const wanted = canonicalWorkflowRef(raw);
          const bundle = typeof recipe === 'string' ? resolveRecipeRef(recipe.trim()) : recipe;
          const actual = typeof bundle?.workflowId === 'string' ? bundle.workflowId.trim() : '';
          if (actual === '' || (actual !== wanted && actual !== raw)) {
            const label = typeof recipe === 'string' ? recipe : (bundle?.id ?? '（对象）');
            throw new ComfyError(`参数束 ${label} 不属于工作流 ${raw}（它属于 ${actual || '未知工作流'}）`, 400);
          }
          recipe = bundle;
        }
        // schema 写了 required:['recipe']，执行体也必须自己拦：宿主不一定替我们校验
        // （实测传 dry_run 不带 recipe 会一路走到 bundle.defaults，抛 TypeError 变成 500）。
        if (recipe === undefined || recipe === null || (typeof recipe === 'string' && recipe.trim() === '')) {
          throw new ComfyError('需要 recipe：参数束 id 或名称（也可以把束对象 JSON 传进来）', 400);
        }
        // dry_run：只做「参数能不能真的落到节点上」的预检，不提交任何任务。
        // 实测代价：另一个会话为了确认参数完整可用，反复跑 1 秒实验，每条 1–2 分钟。
        if (args.dry_run === true) {
          const bundle = typeof recipe === 'string' ? resolveRecipeRef(recipe.trim()) : recipe;
          const merged = {
            ...(bundle.defaults !== null && typeof bundle.defaults === 'object' ? bundle.defaults : {}),
            ...(bundle.params !== null && typeof bundle.params === 'object' ? bundle.params : {}),
            ...(args.params !== null && typeof args.params === 'object' ? args.params : {}),
          };
          const bound = applyBind(bundle, merged);
          const loose = bound.unbound.filter((key) => !isVolatileOverride(key, merged[key]));
          // 预检必须和真跑用同一套白名单判定：以前只查「有没有落点」，
          // 于是改一个结构性参数（例如 resolution）预检说通过、真跑却 400 —— 预检结论直接骗人。
          const rawParams = args.params !== null && typeof args.params === 'object' ? args.params : {};
          const conflicting = splitOverrides(rawParams).rejected.filter((key) => {
            const stored = bundle.params !== null && typeof bundle.params === 'object' ? bundle.params[key] : undefined;
            if (stored === undefined) return false;
            return stableText(canonicalValue(stored)) !== stableText(canonicalValue(rawParams[key]));
          });
          const problems = [];
          for (const key of conflicting) {
            problems.push('参数 ' + key + ' 是结构性参数，单次运行不能覆盖（要改就新建一条束）');
          }
          if (bundle.stale === true) problems.push('工作流 ' + bundle.workflowId + ' 已不存在或结构与快照不一致');
          for (const key of loose) problems.push('参数 ' + key + ' 在 bind 里没有落点');
          for (const [key, target] of Object.entries(bundle.bind ?? {})) {
            if (!Object.hasOwn(bundle.workflow ?? {}, String(target).split('.')[0])) {
              problems.push('bind ' + key + ' → ' + target + ' 指向不存在的节点');
            }
          }
          return {
            status: problems.length === 0 ? 'ok' : 'invalid',
            bundle: { id: bundle.id, name: bundle.name, workflowId: bundle.workflowId },
            applied: bound.applied.map((item) => item.param + '→' + item.nodeId + '.' + item.inputName),
            skipped: bound.skipped,
            unbound: loose,
            problems,
            message: problems.length === 0
              ? `预检通过：${bound.applied.length} 个参数都能落到节点（没有提交任何任务）。`
              : `预检发现 ${problems.length} 个问题：${problems.join('；')}`,
          };
        }
        // 运行记录：runRecipe 自己建 client，所以这里代理一个来抓「真正入队的那张图」。
        // 连不上 ComfyUI 时退回原错误路径（runRecipe 自己抛 503）。
        const recipeLabel = typeof recipe === 'string' ? recipe : (typeof recipe?.id === 'string' ? recipe.id : '');
        let watcher;
        try {
          const { client } = await connect(false);
          watcher = captureClient(client, (submitted) => {
            startRunRecord({
              promptId: submitted.promptId,
              source: 'recipe',
              recipe: recipeLabel,
              params: args.params,
              workflow: submitted.workflow,
              clientId: submitted.clientId,
            });
          });
        } catch {
          watcher = undefined;
        }
        // prepare 钩子只对带 h3 元数据的配方生效：秒转帧、参考图上传接线；其余配方原样放行。
        const result = await runRecipe(
          recipeRunInput({ recipe, params: args.params, wait_seconds: args.wait_seconds }),
          { validate: RECIPE_VALIDATE, prepare: RECIPE_PREPARE, returnPending: true, ...(watcher === undefined ? {} : { client: watcher }) },
        );
        // 超时未完成：任务已入队，必须把 prompt_id 交出去，否则调用方只拿到一个错误、丢了唯一凭据。
        if (result.pending === true) {
          const label0 = typeof recipe === 'string' ? recipe : recipe.id ?? '（对象）';
          const ahead = Number.isInteger(result.queuedAhead) ? result.queuedAhead : 0;
          // 早退不是超时：ahead=0（我排第一）但队列里别人正在跑，同样是毫秒级返回。
          const early = typeof result.earlyReturn === 'string' ? result.earlyReturn : (ahead > 0 ? 'ahead' : 'timeout');
          // 参考图上传回执必须跟着 queued 一起交出去：这是「这次到底换没换图」的唯一凭据。
          // 以前只在成功路径带 ingested，排队早退就丢了，调用方只能靠猜（实测会话为此反复确认 ref）。
          const ingested = Array.isArray(result.ingested) ? result.ingested : [];
          const nextStep = '等它跑完用 comfy_monitor 带 prompt_id 再传 wait_seconds（例如 600）：每 2 秒查一次、跑完立刻返回；不要自己 setTimeout，那会把执行预算耗光。';
          return {
            status: 'queued',
            prompt_id: result.taskId,
            taskId: result.taskId,
            // 字符串配方没有 output 元数据：宁可不带 kind，也不留一个 undefined 键。
            ...(typeof recipe === 'object' && typeof recipe?.output?.type === 'string' ? { kind: recipe.output.type } : {}),
            submittedAt: result.submittedAt,
            ...(Number.isInteger(result.queuePosition) ? { queue_position: result.queuePosition } : {}),
            waitedMs: early === 'timeout' ? result.timeoutMs : 0,
            ...(ingested.length === 0 ? {} : { ingested }),
            ...(result.bundle === undefined ? {} : { bundle: result.bundle }),
            message: (early === 'timeout'
              ? `配方 ${label0} 已入队但 ${Math.round(result.timeoutMs / 1000)} 秒内没跑完，任务 ${result.taskId} 仍在 ComfyUI 队列。`
              : early === 'busy'
                // GPU 忙：任务排在第 1 位，但别人正占着卡，这时候等下去是在等别人的任务。
                ? `配方 ${label0} 已入队，前面没有排队的任务但 GPU 正被别的任务占用。`
                : `配方 ${label0} 已入队，前面还有 ${ahead} 个任务（队列第 ${ahead + 1} 位）。`)
              + (ingested.length === 0
                ? ''
                : `已上传 ${ingested.length} 张参考图（${ingested.map((item) => item.param + '→' + item.image).join('、')}）。`)
              + nextStep,
            items: [{
              taskId: result.taskId,
              pending: true,
              timeoutMs: result.timeoutMs,
              ...(Number.isInteger(result.queuePosition) ? { queue_position: result.queuePosition } : {}),
              ...(ahead > 0 ? { queued_ahead: ahead } : {}),
            }],
          };
        }
        const elapsed = Number(((Date.now() - startedMs) / 1000).toFixed(1));
        const videoExt = /\.(mp4|webm|mov|mkv)$/i.test(result.filePath);
        const kind = videoExt ? 'video' : 'image';
        // 与 recipe/run 共用 recordRunMeta：会话里生成的产物也要能在图库里看参数、一键复现。
        // files 用绝对路径 + 播放地址，与路由逐字一致；写失败只签名，不影响已在磁盘上的产物。
        const recorded = recordRunMeta({
          stateDir: STATE_DIR,
          taskId: result.taskId,
          recipe,
          kind,
          params: args.params,
          files: [result.filePath, result.playbackUrl],
          startedAt: startedMs,
          elapsed,
        });
        const preview = videoExt ? `[${result.taskId}](${result.playbackUrl})` : `![${result.taskId}](${result.playbackUrl})`;
        const label = typeof recipe === 'string' ? recipe : recipe.id ?? '（对象）';
        const message = `配方 ${label} 完成：${result.taskId} → ${result.filePath}（sha256 ${result.sha256.slice(0, 12)}…）`
          + (recorded.error === undefined
            ? '；图库记录已写入 .meta/' + result.taskId + '.json'
            : '；图库记录写入失败（产物已落盘，本次生成仍算成功）');
        const output = {
          status: 'done',
          taskId: result.taskId,
          prompt_id: result.taskId,
          kind,
          files: [result.filePath, result.playbackUrl, preview],
          sha256: result.sha256,
          elapsed,
          // runRecipe 只有成功路径会带 warnings，pending / 旧配方都没有：缺就空数组。
          warnings: Array.isArray(result.warnings) ? result.warnings : [],
          // 参考图回执同样要给：成功路径也要能一眼确认「这次用的是哪张图、落在哪个节点」。
          ...(Array.isArray(result.ingested) && result.ingested.length > 0 ? { ingested: result.ingested } : {}),
          ...(result.bundle === undefined ? {} : { bundle: result.bundle }),
          items: [{ ...result, kind }],
          message: message
            + (Array.isArray(result.ingested) && result.ingested.length > 0
              ? `；已上传 ${result.ingested.length} 张参考图（${result.ingested.map((item) => item.param + '→' + item.image).join('、')}）`
              : ''),
        };
        if (recorded.error !== undefined) output.metaError = '图库侧车写入失败：' + recorded.error;
        return output;
      },
    }),
  ];
}

/** 工具名 → 裸 run（M3 的 registry 用它在 TS 侧装配，不复制业务逻辑）。 */
export function legacyRunMap() {
  const map = new Map();
  for (const definition of toolSet()) map.set(definition.name, definition.__spec.run);
  return map;
}

/** `{nodes:[{id,class_type,inputs}], links:[{from:"3:0", to:"5.prompt"}]}` → API format. */
export function specToWorkflow(spec) {
  const workflow = {};
  const list = Array.isArray(spec?.nodes) ? spec.nodes : [];
  for (const node of list) {
    if (typeof node?.id !== 'string' || typeof node?.class_type !== 'string') throw new ComfyError('spec.nodes 需要 id 与 class_type');
    workflow[node.id] = { class_type: node.class_type, inputs: { ...(node.inputs ?? {}) }, ...(node.ui ? { __ui: node.ui } : {}) };
  }
  for (const link of Array.isArray(spec?.links) ? spec.links : []) {
    const from = String(link?.from ?? '');
    const to = String(link?.to ?? '');
    const [srcId, slotText] = from.split(':');
    const [dstId, dstName] = to.split('.');
    if (!Object.hasOwn(workflow, srcId ?? '') || !Object.hasOwn(workflow, dstId ?? '') || dstName === undefined) {
      throw new ComfyError(`链接 ${from} → ${to} 指向不存在的节点`);
    }
    workflow[dstId].inputs[dstName] = [srcId, Number(slotText ?? 0)];
  }
  return workflow;
}

/* ------------------------------------------------------------------ *
 * Plugin entry
 * ------------------------------------------------------------------ */

/**
 * 逐个隔离注册 agent 工具。
 *
 * tools 是全局命名空间：同名再注册直接抛 'tool "x" is already registered in this scope'
 * （packages/core/tools/src/index.ts:69）。apply 里裸调 ctx.tools.register 失败会让整个插件
 * fiber 失败回滚 —— 18 个工具、25 条路由、探针一起消失，正是「工具都没注册进来、
 * /__comfy-probe 404、/api 全 401」的故障形态。路由本来就逐条隔离（registerRoute），
 * 工具这条路径是唯一没隔离的致命点。
 *
 * 重载重叠时旧实例的注册要等它的 disposer 跑完才释放，所以失败项退一个 tick 再补一次。
 */
/**
 * 注册用的工具集合：优先 registry（schema 单源），失败回退内联定义。
 * 两条路径的执行体完全相同（runs 都是 legacyRunMap() 的同一批函数），差别只在 schema
 * 从哪儿来；回退分支一并 warn，免得构建产物缺失时悄悄跑旧定义。
 */
function activeToolSet() {
  if (createToolSetFromRegistry === undefined) {
    assemblyState.tools = 'inline';
    return toolSet();
  }
  try {
    const definitions = createToolSetFromRegistry({ runtime: Object.fromEntries(legacyRunMap()) });
    assemblyState.tools = 'registry';
    return definitions;
  } catch (error) {
    warnRegister('comfy-studio tool registry（已回退内联 toolSet）', error);
    assemblyState.tools = 'inline';
    return toolSet();
  }
}

function registerTools(ctx) {
  const retry = [];
  for (const definition of activeToolSet()) {
    try {
      ctx.tools.register(definition);
    } catch (error) {
      retry.push(definition);
      warnRegister('comfy-studio tool ' + definition.name, error);
    }
  }
  if (retry.length === 0) return;
  const timer = setTimeout(() => {
    for (const definition of retry.splice(0)) {
      try {
        ctx.tools.register(definition);
      } catch (error) {
        warnRegister('comfy-studio tool ' + definition.name, error);
      }
    }
  }, RETRY_DELAY_MS);
  timer?.unref?.();
}

/** 把面板票据注入 index 页面：DSH 的 index 已过 BrowserAuth，cookie 与这支票同一条通道下发。 */
function injectTicket(ctx) {
  try {
    ctx.inject(['webServer'], (webCtx) => {
      if (webCtx === null || typeof webCtx !== 'object' || typeof webCtx.on !== 'function') return;
      webCtx.on('webserver/index-inject', (table) => {
        if (Array.isArray(table)) table.push({ kind: 'global', name: '__CFS_TICKET__', value: issueTicket() });
      });
    });
  } catch { /* 老宿主没有这个钩子：前端会退回 GET /ticket */ }
}

/**
 * 插件自带的技能目录（skills/<name>/SKILL.md）。
 * comfy-workflow：一句描述 → 镜头表 → 节点图 → 校验执行。
 * comfy-json-tree：结构化参数用级联树编辑，而不是手写 JSON。
 */
const SKILL_DIRS = ['comfy-workflow', 'comfy-json-tree'];

export function apply(ctx) {
  mkdirSync(STATE_DIR, { recursive: true });
  mkdirSync(join(STATE_DIR, 'workflows'), { recursive: true });
  mkdirSync(join(STATE_DIR, 'runs'), { recursive: true });
  mkdirSync(OUTPUT_DIR, { recursive: true });

  ctx.inject(['skills'], (owner) => {
    // 插件自带的技能：一个目录一份 SKILL.md，frontmatter 决定 name 与 description。
    // 表格里「技能」那一栏由这里驱动，加技能只需要往 SKILL_DIRS 里写目录名。
    for (const name of SKILL_DIRS) {
      const path = fileURLToPath(new URL('./skills/' + name + '/SKILL.md', import.meta.url));
      const text = readFileSync(path, 'utf8');
      const match = text.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]+)$/);
      if (!match) throw new Error(name + ' SKILL.md 缺少 frontmatter');
      const meta = Object.fromEntries(
        match[1]
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== '' && !line.startsWith('#'))
          .map((line) => {
            const index = line.indexOf(':');
            if (index <= 0) return [line, ''];
            // description 里本身可能带冒号：只按第一个冒号切，并去掉成对的引号。
            const value = line.slice(index + 1).trim();
            return [line.slice(0, index).trim(), value.replace(/^(["'])([\s\S]*)\1$/, '$2')];
          }),
      );
      owner.effect(
        () =>
          owner.get('skills').register({
            ...meta,
            content: match[2].trim(),
            path,
            source: 'ComfyUI',
            invocation: { modelInvocable: true, userInvocable: true },
          }),
        'ComfyUI ' + name + ' skill',
      );
    }
  });

  // connection 是可选服务：cordis 的 inject 是全有或全无，把 connection 写进依赖数组会让
  // 没有它的宿主连回退注册都不执行（scripts/host-smoke.mjs 的 [2b] 专门测这个场景），
  // 所以这里只硬依赖 webServer，connection 用同一个 owner 探测。
  ctx.inject(['webServer'], (owner) => {
    // connection 是可选服务：cordis 的 inject 全有或全无，写进依赖数组会让没有它的宿主
    // 连回退注册都不执行（host-smoke 的 [2b] 专测这个场景），所以仍然只硬依赖 webServer。
    //
    // 但它**晚于** webServer 就绪：启动瞬间 owner.get('connection') 是 undefined（cordis 的
    // get 默认 strict，提供者 fiber 未 active 时返回 undefined），一站到底就会永久落到
    // webServer exact 回退分支。所以给一个短窗口重探：探到 fetch 注册表就优先用它，超时才回退。
    // 默认 0 = 探测一次就定型。
    //
    // 不是「晚注册不被采纳」——fetchRoutes 是活 Map，晚注册同样生效（已查证）。真正的原因是：
    // 切到 fetch 分支后请求先过宿主的 connection.admit()，没有 host 认证 cookie 一律 401。
    // 面板同源带 cookie 没问题，但脚本/工具只带 x-cfs-ticket，一升级就全站 401。
    // 回退分支（webServer exact）优先于 /api 前缀匹配、不经过 host 鉴权，才是无 cookie 场景的可用路径，
    // POST /queue 那类「同 path 两个方法」的问题由回退分支按 path 合并解决（见下方）。
    //
    // 环境变量留住：将来若所有调用方都自带 host cookie，一行就能打开重探。
    const probeBudgetMs = Number.isFinite(Number(process.env.CFS_CONNECTION_PROBE_MS)) && Number(process.env.CFS_CONNECTION_PROBE_MS) >= 0
      ? Number(process.env.CFS_CONNECTION_PROBE_MS)
      : 0;
    // 打开重探是排障动作，不是配置项：出声一次，别让它悄悄把 /api 变成全 401。
    const probeWarning = connectionProbeWarning(probeBudgetMs);
    if (probeWarning !== null) console.warn(probeWarning);
    const probeStepMs = 50;
    let settled = false;
    let timer;
    const settle = (connection) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      registerHttp(owner, connection);
    };
    const probe = (elapsed) => {
      if (settled) return;
      // 插件被卸载/宿主已撤掉 webServer：停止探测，别对着死 owner 注册。
      if (owner.get('webServer') === undefined) {
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        return;
      }
      const connection = owner.get('connection');
      if (connection !== undefined && connection.fetch !== undefined && typeof connection.fetch.register === 'function') {
        settle(connection);
        return;
      }
      if (elapsed >= probeBudgetMs) {
        settle(connection);
        return;
      }
      timer = setTimeout(() => probe(elapsed + probeStepMs), probeStepMs);
    };
    probe(0);
  });

  // 面板票据注入：与 /api 路由同一条 webServer 通道，页面加载时就能拿到。
  injectTicket(ctx);

  registerTools(ctx);

  // M2/M5：存储层生命周期（建库 + JSON→SQLite 增量同步 + schema 缓存介质）。
  // dist 的 apply 只干这一件事，路由与工具仍由本文件装配，两者不重叠。
  // CFS_STORAGE=json 时它自己会跳过；产物缺失 / 库打不开时这里只告警，插件照常工作。
  if (typeof runtimeModule?.apply === 'function') {
    try {
      const disposeStorage = runtimeModule.apply(ctx);
      if (typeof disposeStorage === 'function') {
        ctx.effect(() => () => disposeStorage(), 'comfy-studio storage lifecycle');
      }
    } catch (error) {
      warnRegister('comfy-studio storage layer（已跳过 SQLite，继续用 JSON）', error);
    }
  }

  // 启动即收尾上次崩溃留下的删除清单（幂等）。没有这一步，runs/.tombstone/ 就是只写不读的目录，
  // 「崩在中途能续删」只是一句注释。放在这里而不是 storage 层：清单是文件系统事实，与存储模式无关。
  void replayTombstones({ stateDir: STATE_DIR })
    .then((result) => {
      const done = Number(result?.done ?? 0);
      const skipped = Number(result?.skipped ?? 0);
      if (done > 0) console.log('[comfy-studio] tombstone 重放完成：' + done + ' 份');
      if (skipped > 0) {
        console.warn('[comfy-studio] ' + skipped + ' 份删除清单被跳过（白名单过滤后为空），见 '
          + join(STATE_DIR, 'runs', '.tombstone'));
      }
    })
    .catch((error) => {
      console.warn('[comfy-studio] tombstone 重放失败：', error instanceof Error ? error.message : error);
    });

  // 监控的轮询与 WS 跟着插件生命周期走：插件卸载后还留着一个每 2 秒重连的 socket 就是泄漏。
  ctx.effect(() => () => stopMonitor(), 'comfy-studio monitor lifecycle');

  // 运行记录的补跑轮询同理：卸载后还留着每 2 秒读 /history 的定时器就是泄漏（都 unref 过，但还是要清）。
  ctx.effect(() => () => runTracker.stopAll(), 'comfy-studio run tracker lifecycle');

  // 启动后对账一次：DSH / ComfyUI 重启之后，runs 里那些 queued/running 的记录已经失效，
  // 必须当场收敛，否则面板永远挂着一堆「排队中」。之后每分钟一次，让长队列自己收敛。
  const reconcileBoot = setTimeout(() => { void reconcileRuns({ force: true }); }, 4_000);
  reconcileBoot?.unref?.();
  const reconcileTimer = setInterval(() => { void reconcileRuns(); }, 60_000);
  reconcileTimer?.unref?.();
  ctx.effect(() => () => {
    clearTimeout(reconcileBoot);
    clearInterval(reconcileTimer);
  }, 'comfy-studio reconcile lifecycle');

  // Keep config discoverable for humans debugging the install.
  const configPath = join(STATE_DIR, 'config.json');
  if (!existsSync(configPath)) {
    writeJson(configPath, { note: '必填 studioDir / python；可选 port（默认 8188）、gatewayPort（默认 19488）、baseUrl、apiKey。' });
  }
}
