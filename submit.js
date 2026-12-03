/**
 * 提交单点化（Task 3）：所有把任务送进 ComfyUI 的路径都必须过这里。
 *
 * 顺序是有意的：先落 run 记录与 planned 占位，再提交。这样即使进程在提交后立刻崩，
 * 磁盘上也留着"这条任务存在过、预期有哪些产物"的事实——图库能显示未完成，删除知道清哪些。
 * 提交失败也要留一条 error 记录：占位侧车跟着删掉，不留幽灵槽位。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { ComfyError, STATE_DIR, STUDIO_CLIENT_ID, waitForPrompt } from './comfy.js';
import { dropOutputs, finalizeOutput, outputFilePath, planOutputs } from './outputs.js';
import { recordSubmit, updateRun } from './runs.js';

/** 保存类节点：这些节点每跑一次就往磁盘写一个产物。 */
const SAVE_CLASSES = ['saveimage', 'saveanimatedwebp', 'savevideo', 'saveaudio', 'savewebm', 'savepng', 'saveimagewebp'];

/**
 * 从 API 格式工作流推"预期产物槽位"：一个保存节点至少一个槽位。
 * batch 的实际数量要跑完才知道，所以这里只是下限；完成时按 /history 的真实清单补齐。
 */
export function planFromWorkflow(workflow) {
  const nodes = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
  const plan = [];
  for (const [nodeId, node] of Object.entries(nodes)) {
    const cls = String(node !== null && typeof node === 'object' ? node.class_type ?? '' : '').toLowerCase();
    if (cls === '') continue;
    if (!SAVE_CLASSES.some((key) => cls.includes(key))) continue;
    const isVideo = cls.includes('video') || cls.includes('webm');
    plan.push({ nodeId, index: 0, kind: isVideo ? 'video' : 'image', mid: false, nodeType: node.class_type });
  }
  return plan;
}

/**
 * 把 client.outputs() 的 files 清单折成槽位：同节点同 mid 标记内按出现顺序给 index。
 * temp 产物（H3 中间帧 / 重编码）用 .mid 后缀单独占位，删除时跟着父产物走。
 */
export function slotsFromFiles(files) {
  const out = [];
  const cursor = new Map();
  for (const file of Array.isArray(files) ? files : []) {
    if (file === null || typeof file !== 'object') continue;
    const nodeId = typeof file.nodeId === 'string' && file.nodeId !== '' ? file.nodeId : '';
    const filename = typeof file.filename === 'string' ? file.filename : '';
    if (nodeId === '' || filename === '') continue;
    const mid = String(file.type ?? 'output') === 'temp';
    const key = nodeId + (mid ? '#mid' : '#out');
    const index = cursor.get(key) ?? 0;
    cursor.set(key, index + 1);
    out.push({
      nodeId,
      index,
      mid,
      kind: file.kind === 'video' ? 'video' : 'image',
      filename,
      subfolder: typeof file.subfolder === 'string' ? file.subfolder : '',
      type: typeof file.type === 'string' ? file.type : 'output',
    });
  }
  return out;
}

/** 非阻塞提交的后台收集上限：6 小时。H3 长片也不会超过它，超了只告警不改状态。 */
const BACKGROUND_WAIT_MS = Number.isFinite(Number(process.env.CFS_BACKGROUND_WAIT_MS)) && Number(process.env.CFS_BACKGROUND_WAIT_MS) > 0
  ? Number(process.env.CFS_BACKGROUND_WAIT_MS)
  : 6 * 60 * 60 * 1000;

/**
 * waitSeconds=0 的后台收集链：任务完成后再落盘、写侧车，不阻塞调用方。
 * 超时只告警、不改状态——任务可能仍在跑，把状态改成失败等于谎报。
 * 任何异常都收在这里：它跑在没有调用方的异步上下文里，冒泡出去就是 unhandledRejection。
 */
function backgroundCollect({ client, stateDir, promptId, wait, source, origin }) {
  const finish = async () => {
    const result = await wait(client, promptId, { timeoutMs: BACKGROUND_WAIT_MS });
    if (result === undefined || result === null || result.status === 'timeout') {
      console.warn('[comfy-studio] 后台收集超时或拿不到结果，产物仍停在 planned：' + promptId);
      return { status: 'timeout', outputs: [] };
    }
    const collected = await collectAndFinalize({ stateDir, client, promptId, files: result.files, source, origin });
    const status = result.status === 'error' ? 'error' : 'done';
    updateRun(stateDir, promptId, {
      status,
      outputSlots: collected.map(slotLight),
      error: status === 'error'
        ? { message: typeof result.error === 'string' && result.error !== '' ? result.error : '执行失败', nodeId: null, nodeType: null }
        : null,
    });
    return { status, outputs: collected, error: status === 'error' ? result.error : undefined };
  };
  // 把 promise 交出去：配方运行要等它拿 slots，绝不能自己再收集一遍（双下载、图库两条）。
  return finish().catch((error) => {
    try {
      updateRun(stateDir, promptId, {
        status: 'error',
        error: { message: error instanceof Error ? error.message : String(error), nodeId: null, nodeType: null },
      });
    } catch { /* 连记录都写不进时放弃，但绝不冒泡 */ }
    return { status: 'error', outputs: [], error: error instanceof Error ? error.message : String(error) };
  });
}

/** run.outputSlots 的轻量形状：只留面板与删除要用的字段，不带文件名与 sha。 */
function slotLight(slot) {
  return {
    id: slot.id,
    nodeId: slot.nodeId,
    index: slot.index,
    mid: slot.mid === true,
    kind: slot.kind === 'video' ? 'video' : 'image',
    state: typeof slot.state === 'string' ? slot.state : 'planned',
  };
}

/** 从 ComfyUI 取回一个产物并落到 outputs/{images|videos}/<stem>.<ext>；拿不到就回 undefined。 */
async function downloadTo(client, slot, stateDir, promptId) {
  const ext = extname(slot.filename).slice(1).toLowerCase() || (slot.kind === 'video' ? 'mp4' : 'png');
  const target = outputFilePath(stateDir, promptId, slot.nodeId, slot.index, ext, slot.mid);
  try {
    const response = await client.view({ filename: slot.filename, subfolder: slot.subfolder, type: slot.type });
    if (response === undefined || response === null || response.ok !== true || response.body === null) return undefined;
    const bytes = Buffer.from(await response.arrayBuffer());
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    return target;
  } catch {
    return undefined;
  }
}

/**
 * 收尾：把 /history 的真实产物逐个落盘 + 写 ready 侧车。
 * 单个产物下载失败只让它自己的 slot 没有 file，不影响其余的。
 */
export async function collectAndFinalize({ stateDir, client, promptId, files, source, origin, recipe, params }) {
  const slots = slotsFromFiles(files);
  const done = [];
  for (const slot of slots) {
    const file = await downloadTo(client, slot, stateDir, promptId);
    let meta;
    try {
      meta = finalizeOutput(stateDir, promptId, slot, { file: file ?? '', source, origin });
    } catch {
      // 兜底 id 必须与真实 stem 同形（含 .mid），否则面板拿到的 id 指向不存在的侧车。
      meta = { id: promptId + '__s' + slot.nodeId + '-' + slot.index + (slot.mid === true ? '.mid' : ''), state: 'missing' };
    }
    done.push({ ...slot, id: meta.id, state: meta.state, file: file ?? '' });
  }
  return done;
}

/**
 * 唯一提交入口。
 *
 * @param {{workflow: object, origin?: 'tool'|'ui'|'gateway', source?: 'recipe'|'canvas',
 *   promptId?: string, requestId?: string, ticketRef?: string, recipe?: string, params?: object,
 *   kind?: string, clientId?: string, waitSeconds?: number}} input
 * @param {{stateDir?: string, client?: object, waitForPrompt?: Function, onBeforeSubmit?: Function}} hooks
 */
export async function submitTracked(input = {}, hooks = {}) {
  const stateDir = typeof hooks.stateDir === 'string' && hooks.stateDir !== '' ? hooks.stateDir : STATE_DIR;
  const workflow = input.workflow !== null && typeof input.workflow === 'object' && !Array.isArray(input.workflow) ? input.workflow : undefined;
  if (workflow === undefined) throw new ComfyError('submitTracked 需要 workflow（API 格式节点图）', 400);
  const client = hooks.client;
  if (client === undefined || client === null || typeof client.submit !== 'function') {
    throw new ComfyError('ComfyUI 未运行：先调用 comfy_start_service，或在本面板点「启动 ComfyUI」', 503);
  }
  const origin = input.origin === 'ui' || input.origin === 'gateway' ? input.origin : 'tool';
  const source = input.source === 'recipe' ? 'recipe' : 'canvas';
  const promptId = typeof input.promptId === 'string' && input.promptId !== '' ? input.promptId : randomUUID();
  const requestId = typeof input.requestId === 'string' && input.requestId !== '' ? input.requestId : 'req-' + randomUUID();
  const clientId = typeof input.clientId === 'string' && input.clientId !== '' ? input.clientId : STUDIO_CLIENT_ID;
  const plan = planFromWorkflow(workflow);

  // 1) 先落记录 + planned 占位（提交前，崩溃也有据可查）
  const run = recordSubmit(stateDir, {
    promptId,
    requestId,
    origin,
    ticketRef: input.ticketRef,
    source,
    workflow,
    clientId,
    recipe: input.recipe,
    params: input.params,
    kind: input.kind,
    // 名字与签名只负责「列表里怎么称呼这次任务」，缺了不影响提交。
    workflowName: input.workflowName,
    libraryId: input.libraryId,
    workflowSig: input.workflowSig,
  });
  // 占位侧车是旁路：写不进去（磁盘满、.meta 被占成文件、权限）绝不能把这次提交打挂。
  // 已经有回归用例钉这条（host-smoke「侧车目录不可写时工具仍成功」）。
  let planned = [];
  try {
    planned = planOutputs(stateDir, promptId, plan, {
      source,
      origin,
      recipe: typeof input.recipe === 'string' ? input.recipe : '',
      params: input.params,
    });
  } catch (error) {
    console.warn('[comfy-studio] planned 占位写入失败（已跳过，不影响提交）：'
      + (error instanceof Error ? error.message : String(error)));
  }
  const plannedSlots = planned.map((meta) => ({
    id: meta.id, nodeId: meta.nodeId, index: meta.slot?.index ?? 0, mid: meta.slot?.mid === true,
    kind: meta.kind, state: meta.state,
  }));
  updateRun(stateDir, promptId, { outputSlots: plannedSlots });
  if (typeof hooks.onBeforeSubmit === 'function') {
    try { hooks.onBeforeSubmit(run); } catch { /* 钩子坏了不影响提交 */ }
  }

  // 2) 提交
  let queued;
  try {
    queued = await client.submit(workflow, { promptId, clientId, ...(input.front === true ? { front: true } : {}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 占位跟着撤回：一次没提交成功的任务不该在图库里留下 ghost 槽位。
    try { dropOutputs(stateDir, promptId, planned.map((meta) => meta.id)); } catch { /* 清理是尽力而为 */ }
    updateRun(stateDir, promptId, {
      status: 'error',
      error: { message, nodeId: null, nodeType: null },
      outputSlots: [],
    });
    throw error;
  }
  const id = queued !== null && typeof queued === 'object' && typeof queued.promptId === 'string' && queued.promptId !== ''
    ? queued.promptId
    : promptId;
  const waitSeconds = Number.isFinite(input.waitSeconds) ? Math.max(0, input.waitSeconds) : 0;
  const queuedNumber = queued !== null && typeof queued === 'object' && Number.isFinite(queued.number) ? queued.number : undefined;
  const queuedNodeErrors = queued !== null && typeof queued === 'object' ? queued.nodeErrors : undefined;
  const wait = typeof hooks.waitForPrompt === 'function' ? hooks.waitForPrompt : waitForPrompt;
  if (waitSeconds === 0) {
    // 非阻塞提交 ≠ 不收集：后台把这条任务等完、落盘、写侧车，调用方立刻拿回 promptId。
    // done 同时交出去：需要「等它收完」的调用方（配方运行）直接 await 它，不要再收一遍。
    // 没有保存类节点的图不会产出任何东西：起一条 6 小时的后台等待纯属浪费。
    const done = plan.length === 0
      ? Promise.resolve({ status: 'done', outputs: [] })
      : backgroundCollect({ client, stateDir, promptId: id, wait, source, origin });
    return {
      promptId: id, requestId, status: 'queued', planned: planned.length, outputs: [],
      number: queuedNumber, nodeErrors: queuedNodeErrors, done,
    };
  }

  // 长队列守门人：排在别人后面时立刻交回队位，别把调用方挂在那儿等几十分钟。
  if (input.returnPendingWhenAhead === true && typeof hooks.queuePosition === 'function') {
    try {
      const spot = await hooks.queuePosition(client, id);
      if (spot !== null && typeof spot === 'object' && spot.state === 'pending' && (spot.ahead > 0 || spot.running > 0)) {
        return {
          promptId: id,
          requestId,
          status: 'queued',
          planned: planned.length,
          outputs: [],
          queuePosition: spot.ahead + 1,
          queuedAhead: spot.ahead,
        };
      }
    } catch { /* 读不到队列就照常等 */ }
  }

  // 3) 等结果 + 逐槽落盘
  const result = await wait(client, id, { timeoutMs: waitSeconds * 1000 });
  if (result === undefined || result === null || result.status === 'timeout') {
    // 等不到 ≠ 不收集：任务还在队列里跑。长视频（H3 一条 5-10 分钟）永远等不满 wait_seconds，
    // 不转后台就必然丢产物——图库空、/output 404，只剩一个 prompt_id。
    const done = plan.length === 0
      ? Promise.resolve({ status: 'done', outputs: [] })
      : backgroundCollect({ client, stateDir, promptId: id, wait, source, origin });
    return { promptId: id, requestId, status: 'queued', planned: planned.length, outputs: [], timeout: true, done };
  }
  const collected = await collectAndFinalize({
    stateDir, client, promptId: id, files: result.files, source, origin,
  });
  const status = result.status === 'error' ? 'error' : 'done';
  updateRun(stateDir, id, {
    status,
    outputSlots: collected.map(slotLight),
    error: status === 'error' ? { message: typeof result.error === 'string' && result.error !== '' ? result.error : '执行失败', nodeId: null, nodeType: null } : null,
  });
  return {
    promptId: id,
    requestId,
    status,
    planned: planned.length,
    outputs: collected,
    error: status === 'error' && typeof result.error === 'string' ? result.error : undefined,
  };
}