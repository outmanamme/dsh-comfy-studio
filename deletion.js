/**
 * 级联删除（Task 4）：产物与任务记录的引用完整性。
 *
 * 两条规则：删任务记录 → 它名下所有产物一起走；删图库条目 → 该任务产物归零则记录跟着走。
 * 三条硬要求：
 *   1) 批量删除必须「批末统一结算」——边删边判空会让后半批变成无主删除；
 *   2) open 状态（排队/运行中）不能硬删，先 cancel；cancel 失败就挂 deleting 等终态；
 *   3) 两阶段：先写 tombstone（清单），再动文件——进程中途死掉，重启能续。
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { parseOutputId } from './gallery.js';
import { dropOutputs, listOutputs, outputsDir, readOutputMeta } from './outputs.js';
import { isOpenStatus, updateRun } from './runs.js';

/**
 * 写一份删除清单（tombstone）。进程在「配方已删、库文件还没删」之间死掉时，
 * 下次启动由 replayTombstones 收尾；写完当场删成功的话调用方要调 clearTombstone。
 * 返回清单路径；id 不合规或写盘失败返回空串（清单只是加速恢复，不能挡住删除本身）。
 */
export function writeTombstone(stateDir, plan) {
  const record = plan !== null && typeof plan === 'object' ? plan : {};
  const id = String(record.id ?? record.promptId ?? '').trim();
  if (id === '' || !SAFE_PROMPT_ID.test(id)) return '';
  const dir = join(String(stateDir ?? ''), 'runs', '.tombstone');
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, id + '.json');
    writeFileSync(file, JSON.stringify({ ...record, id, at: record.at ?? new Date().toISOString() }, null, 2), 'utf8');
    return file;
  } catch {
    return '';
  }
}

/** 删掉一份清单（删除已经成功收尾时调用）。 */
export function clearTombstone(stateDir, id) {
  const wanted = String(id ?? '').trim();
  if (wanted === '' || !SAFE_PROMPT_ID.test(wanted)) return;
  try {
    unlinkSync(join(String(stateDir ?? ''), 'runs', '.tombstone', wanted + '.json'));
  } catch { /* 已经不在了 */ }
}

/** 媒体扩展名白名单：删除接口绝不拿任意文件名当可删对象。 */
const MEDIA_RE = /\.(png|jpe?g|webp|mp4|webm)$/i;
/**
 * promptId 白名单：只允许 uuid 与十六进制那几种形状。
 * 这一条是安全闸，不是风格要求——实测 '../../secret' 会被 join 拼到 runs 之外，
 * 于是删除接口就变成"删任意 .json"的入口。不合规一律拒绝，不做"清洗后当成别人"。
 */
const SAFE_PROMPT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** 删除清单允许的 kind；不在集合里的一律跳过并保留（fail-closed）。 */
const TOMBSTONE_KINDS = new Set(['run', 'workflow', 'recipe']);
/** deleting 也算「还在动」：已经排进删除流程的记录不该被重复删一遍。 */
const BUSY = new Set(['queued', 'pending', 'waiting', 'running', 'executing', 'deleting']);

/** target 是否严格位于 root 之下（不允许等于 root，也不允许 ..\ 逃逸）。 */
function underRoot(root, target) {
  const base = resolve(String(root));
  const file = resolve(String(target));
  return file !== base && file.startsWith(base + sep);
}

function runFileOf(stateDir, promptId) {
  return join(stateDir, 'runs', promptId + '.json');
}

function readRunSafe(stateDir, promptId) {
  try {
    const value = JSON.parse(readFileSync(runFileOf(stateDir, promptId), 'utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 路径白名单：只认 outputs 目录里的文件。
 *
 * 这是删除链的最后一道闸。实测踩过：老侧车的 files 数组里存的是
 * "output?id=xxx" 这种 URL（不是路径），照抄进待删清单就会变成"删不掉的一堆垃圾"；
 * 更糟的情况是侧车被手改成外部路径 —— 那一下就是删用户别的文件。
 */
function insideOutputs(stateDir, file) {
  const root = resolve(outputsDir(stateDir));
  const target = resolve(file);
  return target === root || target.startsWith(root + sep);
}

/** 磁盘上属于该 promptId 的媒体：名字前缀 + 侧车登记双路求并集（改名过的手工文件也能被收走）。 */
export function mediaOf(stateDir, promptId) {
  const id = String(promptId ?? '').trim();
  if (id === '') return [];
  const out = [];
  for (const sub of ['images', 'videos']) {
    let names;
    try { names = readdirSync(join(outputsDir(stateDir), sub)); } catch { continue; }
    for (const name of names) {
      if (!MEDIA_RE.test(name)) continue;
      const stem = name.slice(0, name.length - extname(name).length);
      // 三种归属写法都算：v2（<promptId>__s…）、旧配方命名（<promptId>.<ext>）、旧中间产物（<promptId>.mid）。
      const owned = name.startsWith(id + '__') || stem === id || stem.startsWith(id + '.mid');
      if (!owned) continue;
      out.push(join(outputsDir(stateDir), sub, name));
    }
  }
  // v2 侧车登记的 file（命名可能被手工改过，按登记走）。
  //
  // **必须 existsSync**：侧车会先于媒体残留（图库删了媒体、侧车没删干净），
  // 不查存在性就会把「一个已经不在磁盘上的路径」算成产物 —— 于是 deleteOutputs 的
  // 「产物归零 → 删运行记录」永远判不成立，表现为「图库删干净了、任务记录还在」。
  // 实测就是这么复现的：记录在、媒体 0 个、.meta 里还剩 1 份侧车。
  for (const meta of listOutputs(stateDir, id)) {
    const file = typeof meta.file === 'string' ? meta.file : '';
    if (file !== '' && MEDIA_RE.test(file) && insideOutputs(stateDir, file) && existsSync(file) && !out.includes(file)) out.push(file);
  }
  // v1 侧车（<promptId>.json）把产物清单放在 files 数组里：配方通道的老记录全靠它。
  const legacyMeta = readOutputMeta(stateDir, id);
  if (legacyMeta !== undefined && Array.isArray(legacyMeta.files)) {
    for (const file of legacyMeta.files) {
      if (typeof file !== 'string' || file === '') continue;
      // 老记录里混着 URL 与外部路径：只收 outputs 内的媒体文件，其余一概不进待删清单。
      // existsSync 同 v2：登记的路径可能早就被删了，那不算「还有产物」。
      if (!MEDIA_RE.test(file) || !insideOutputs(stateDir, file) || !existsSync(file)) continue;
      if (!out.includes(file)) out.push(file);
    }
  }
  return out;
}

/** 回收站目标：outputs/.trash/<yyyy-MM-dd>/<name>；同名已存在就加序号，绝不覆盖。 */
function trashTarget(stateDir, file) {
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(outputsDir(stateDir), '.trash', day);
  mkdirSync(dir, { recursive: true });
  const name = basename(file);
  let target = join(dir, name);
  let n = 1;
  while (existsSync(target)) {
    target = join(dir, name.replace(/(\.[^.]+)$/, '-' + n + '$1'));
    n += 1;
  }
  return target;
}

/** 删一个媒体：trashDays > 0 走回收站（跨盘 rename 失败就复制后删），否则硬删。 */
function removeMedia(stateDir, file, trashDays) {
  if (typeof file !== 'string' || file === '' || !existsSync(file)) return false;
  if (Number(trashDays) > 0) {
    const target = trashTarget(stateDir, file);
    try {
      renameSync(file, target);
      return true;
    } catch {
      try {
        copyFileSync(file, target);
        unlinkSync(file);
        return true;
      } catch {
        return false;
      }
    }
  }
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/** 删 jobs 面板里的那条记录（jobs.json 是数组，找不到就什么都不做）。 */
function removeJob(stateDir, promptId) {
  const file = join(stateDir, 'jobs.json');
  let list;
  try { list = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
  if (!Array.isArray(list)) return;
  const next = list.filter((item) => !(item !== null && typeof item === 'object' && item.promptId === promptId));
  if (next.length === list.length) return;
  try { writeFileSync(file, JSON.stringify(next), 'utf8'); } catch { /* 面板列表是旁路 */ }
}

/** 删除审计：append-only，一次动作一行。 */
function writeLedger(stateDir, entry) {
  const dir = join(outputsDir(stateDir), '.ledger');
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'deletions.jsonl'), JSON.stringify(entry) + String.fromCharCode(10), 'utf8');
  } catch { /* 审计写不进去不影响删除本身 */ }
}

/**
 * 删一条任务记录：它名下的全部产物（媒体 + 侧车）一起删，然后删记录与面板条目。
 *
 * @param {{stateDir: string, promptId: string, trigger?: string, trashDays?: number,
 *   cancel?: (promptId: string) => Promise<unknown>}} input
 */
export async function deleteRun(input = {}) {
  const stateDir = String(input.stateDir ?? '');
  const id = String(input.promptId ?? '').trim();
  const trigger = typeof input.trigger === 'string' && input.trigger !== '' ? input.trigger : 'ui:run';
  const trashDays = Number.isFinite(input.trashDays) ? input.trashDays : 7;
  const result = { promptId: id, deletedOutputs: [], media: [], runDeleted: false, pending: false, errors: [] };
  if (id === '' || stateDir === '') {
    result.errors.push('缺少 promptId 或 stateDir');
    return result;
  }
  if (!SAFE_PROMPT_ID.test(id)) {
    result.errors.push('promptId 不合法（只允许字母数字与 _ -，最长 64）：' + id);
    return result;
  }
  const run = readRunSafe(stateDir, id);
  if (run === undefined) return result; // 幂等：已经不在了就是成功

  // open 状态先取消：删一个还在跑的任务，不然它会把产物继续写回来。
  if (BUSY.has(String(run.status ?? '').toLowerCase()) && run.status !== 'deleting' && typeof input.cancel === 'function') {
    try {
      await input.cancel(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try { updateRun(stateDir, id, { status: 'deleting', deleteError: message }); } catch { /* 写不进去也不硬删 */ }
      result.pending = true;
      result.errors.push('取消失败，已挂起等待终态：' + message);
      return result;
    }
  }

  const files = mediaOf(stateDir, id);
  const slots = listOutputs(stateDir, id).map((meta) => meta.id);
  // 阶段 1：tombstone（清单先落盘，进程中途死掉也有据可续）
  const tombDir = join(stateDir, 'runs', '.tombstone');
  const tomb = join(tombDir, id + '.json');
  try {
    mkdirSync(tombDir, { recursive: true });
    writeFileSync(tomb, JSON.stringify({ promptId: id, files, slots, at: new Date().toISOString() }, null, 2), 'utf8');
  } catch { /* tombstone 只是加速恢复，写不进去照删 */ }

  // 阶段 2：动文件
  let bytes = 0;
  for (const file of files) {
    let size = 0;
    try { size = statSync(file).size; } catch { size = 0; }
    if (removeMedia(stateDir, file, trashDays)) {
      result.media.push(file);
      bytes += size;
    } else {
      result.errors.push('删不掉：' + file);
    }
  }
  const dropped = dropOutputs(stateDir, id, slots);
  result.deletedOutputs = dropped.removed;
  removeJob(stateDir, id);
  try {
    unlinkSync(runFileOf(stateDir, id));
    result.runDeleted = true;
  } catch {
    result.errors.push('运行记录删除失败：' + runFileOf(stateDir, id));
  }
  try { unlinkSync(tomb); } catch { /* 已清 */ }
  writeLedger(stateDir, {
    at: new Date().toISOString(),
    trigger,
    promptId: id,
    outputs: result.deletedOutputs,
    media: result.media.length,
    bytes,
  });
  return result;
}

/**
 * 重放 tombstone：进程在删除中途死掉留下的清单，启动时在这里收尾。
 * 幂等：文件已经不在就跳过；tombstone 本身收尾后删掉，不留垃圾。
 * @returns {number} 成功收尾的条数
 */
export async function replayTombstones({ stateDir, trashDays = 7 } = {}) {
  const base = String(stateDir ?? '');
  const dir = join(base, 'runs', '.tombstone');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return { done: 0, skipped: 0 };
  }
  const libraryRoot = join(base, 'workflows');
  const recipesRoot = join(base, 'recipes');
  const outputRoot = outputsDir(base);
  let done = 0;
  let skipped = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const tomb = join(dir, name);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(tomb, 'utf8'));
    } catch {
      try { unlinkSync(tomb); } catch { /* 坏清单直接丢 */ }
      continue;
    }
    const plan = parsed !== null && typeof parsed === 'object' ? parsed : {};
    // kind 缺省视为 run：旧清单（deletion.js 老版本写的）行为必须一字不变。
    // 未知 kind 一律跳过并保留清单——fail-closed，但必须留痕（见下面的 skipped 计数）。
    const kind = typeof plan.kind === 'string' && plan.kind !== '' ? plan.kind : 'run';
    if (!TOMBSTONE_KINDS.has(kind)) {
      skipped += 1;
      continue;
    }
    const promptId = String(plan.promptId !== undefined && plan.promptId !== null ? plan.promptId : name.slice(0, -5));
    if (!SAFE_PROMPT_ID.test(promptId)) {
      try { unlinkSync(tomb); } catch { /* 非法名单不执行 */ }
      continue;
    }
    // 白名单按 kind 分：工作流只认 workflows\ 下的 .json，配方只认 recipes\ 下的 .json，
    // run 保持原来的「媒体扩展名 + outputs/ 之内」。
    const allow = (file) => {
      if (typeof file !== 'string' || file === '') return false;
      if (kind === 'workflow') return /\.json$/i.test(file) && underRoot(libraryRoot, file);
      if (kind === 'recipe') return /\.json$/i.test(file) && underRoot(recipesRoot, file);
      return MEDIA_RE.test(file) && underRoot(outputRoot, file);
    };
    const rawFiles = Array.isArray(plan.files) ? plan.files.filter((file) => typeof file === 'string' && file !== '') : [];
    const rawSlots = Array.isArray(plan.slots) ? plan.slots.filter((slot) => typeof slot === 'string') : [];
    const files = rawFiles.filter(allow);
    // slots 只对 run 有意义：拿工作流清单去 dropOutputs 等于用错的清单删 outputs。
    const slots = kind === 'run' ? rawSlots : [];

    // 本来就没有要删的东西（空写的清单）：直接收尾，不算异常。
    if (rawFiles.length === 0 && rawSlots.length === 0) {
      try { unlinkSync(tomb); done += 1; } catch { /* 下次再来 */ }
      continue;
    }
    // 有内容但一条都过不了白名单：这才是「这份清单什么也做不了」，保留它并计数。
    // 以前这里照样 unlink 并计成功，目标文件于是永久留在磁盘上而调用方以为收尾了。
    if (files.length === 0 && slots.length === 0) {
      skipped += 1;
      continue;
    }

    for (const file of files) {
      if (kind === 'run') removeMedia(base, file, trashDays);
      else {
        // 工作流 / 配方不进 outputs/.trash：回收站的找回路径只认 outputs，塞进去只会变成不可见垃圾。
        try { unlinkSync(file); } catch { /* 下次再来 */ }
      }
    }
    if (slots.length > 0) dropOutputs(base, promptId, slots);
    try {
      unlinkSync(tomb);
      done += 1;
    } catch { /* 下次再来 */ }
  }
  return { done, skipped };
}

/**
 * 删一批图库条目。批内只删条目本身；**全部处理完之后**再按 promptId 统一结算
 * 「产物归零 → 删记录」。边删边判空会让同一批里的后半段找不到自己的任务记录。
 */
export async function deleteOutputs(input = {}) {
  const stateDir = String(input.stateDir ?? '');
  const trigger = typeof input.trigger === 'string' && input.trigger !== '' ? input.trigger : 'ui:output';
  const trashDays = Number.isFinite(input.trashDays) ? input.trashDays : 7;
  const items = Array.isArray(input.items) ? input.items : [];
  const result = { deleted: [], failed: [], runsDropped: [], metaDeleted: 0, errors: [] };
  if (stateDir === '') {
    result.errors.push('缺少 stateDir');
    return result;
  }
  const touched = new Set();
  for (const raw of items) {
    const entry = raw !== null && typeof raw === 'object' ? raw : {};
    const file = String(entry.file ?? '').trim();
    if (file === '') {
      result.failed.push({ file: '', error: '缺少 file（产物绝对路径）' });
      continue;
    }
    const stem = basename(file).replace(/\.[^.]+$/, '');
    const parsed = parseOutputId(stem);
    if (!removeMedia(stateDir, file, trashDays)) {
      result.failed.push({ file, error: '文件不存在或删不掉' });
      continue;
    }
    if (parsed !== undefined) {
      const dropped = dropOutputs(stateDir, parsed.promptId, [stem]);
      result.metaDeleted += dropped.removed.length;
      touched.add(parsed.promptId);
    } else if (SAFE_PROMPT_ID.test(stem)) {
      // v1 命名（<promptId>.<ext>，配方通道的老产物）：文件名本身就是 promptId，
      // 归零判定也要算上它们，否则"删完产物记录还在"这个坑对配方产物永远不收敛。
      touched.add(stem);
    }
    result.deleted.push(file);
  }
  // 批末统一结算（本次删到的 promptId）
  for (const promptId of touched) {
    if (mediaOf(stateDir, promptId).length > 0) continue;
    const run = readRunSafe(stateDir, promptId);
    if (run === undefined) continue;
    if (isOpenStatus(run.status)) {
      // 任务还在跑：不在这里取消（删图不是删任务），标 orphaned，终态后由对账清理。
      try { updateRun(stateDir, promptId, { status: 'orphaned' }); } catch { /* 尽力而为 */ }
      continue;
    }
    const dropped = await deleteRun({ stateDir, promptId, trigger, trashDays, cancel: input.cancel });
    if (dropped.runDeleted) result.runsDropped.push(promptId);
  }
  // 批末全量清扫：本次删到的 promptId 只是一小撮。
  //
  // 用户的心智是「我把图库清空了，任务列表也该空」，但图库只显示一页（60 条），
  // 他删的是看得见的那些；剩下「产物早就没了、记录还挂着」的历史记录，永远等不到 touched。
  // 所以每次删图库顺带对一次账 —— 判据严格（见 sweepOrphanRuns），不会误伤从没产出过的失败记录。
  try {
    const swept = await sweepOrphanRuns({ stateDir, trigger, trashDays, cancel: input.cancel, skip: touched });
    for (const id of swept) if (!result.runsDropped.includes(id)) result.runsDropped.push(id);
  } catch { /* 清扫失败不影响本次删除的结果 */ }

  writeLedger(stateDir, {
    at: new Date().toISOString(),
    trigger,
    promptId: null,
    batch: result.deleted.length,
    runsDropped: result.runsDropped,
  });
  return result;
}

/**
 * 清扫「产物已归零、记录还挂着」的运行记录。
 *
 * 两条判据同时成立才动：
 *   ① 记录里**曾经有**产物（outputs 或 outputSlots 非空）—— 从没产出过的失败记录不在范围；
 *   ② 现在 mediaOf() 一个文件都没有（mediaOf 已改成只认磁盘上真实存在的文件）。
 * open 状态的记录不删，按既有约定标 orphaned 等终态。
 *
 * 逐条失败不连累其余；返回真正删掉的 promptId 列表。
 */
async function sweepOrphanRuns({ stateDir, trigger, trashDays, cancel, skip }) {
  const skipped = skip instanceof Set ? skip : new Set();
  let names;
  try { names = readdirSync(join(stateDir, 'runs')); } catch { return []; }
  const dropped = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const promptId = name.slice(0, -'.json'.length);
    if (skipped.has(promptId) || !SAFE_PROMPT_ID.test(promptId)) continue;
    const run = readRunSafe(stateDir, promptId);
    if (run === undefined) continue;
    const hadOutputs = (run.outputs !== null && typeof run.outputs === 'object' && !Array.isArray(run.outputs)
        && Object.keys(run.outputs).length > 0)
      || (Array.isArray(run.outputSlots) && run.outputSlots.length > 0);
    if (!hadOutputs) continue;
    if (mediaOf(stateDir, promptId).length > 0) continue;
    if (isOpenStatus(run.status)) {
      try { updateRun(stateDir, promptId, { status: 'orphaned' }); } catch { /* 尽力而为 */ }
      continue;
    }
    try {
      const result = await deleteRun({ stateDir, promptId, trigger, trashDays, cancel });
      if (result.runDeleted) dropped.push(promptId);
    } catch { /* 单条失败跳过 */ }
  }
  return dropped;
}

/** 供路由直接调用：手动清理一次孤儿记录（任务列表的「清理无产物的记录」）。 */
export async function pruneOrphanRuns({ stateDir, trashDays = 7, cancel } = {}) {
  const ids = await sweepOrphanRuns({ stateDir, trigger: 'ui:runs-prune', trashDays, cancel, skip: new Set() });
  return { dropped: ids, count: ids.length };
}