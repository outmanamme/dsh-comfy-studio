/**
 * 图库扫描：把 outputs/{images,videos} 的落盘产物与 .meta 侧车拼成图库条目，
 * 供创作台「图库」tab 回看参数与「用这些参数再生成」。纯读——除 writeMeta 落一个
 * 侧车文件外不写任何东西，也不连 ComfyUI（8188），可离线断言。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { ComfyError } from './comfy.js';

/** images 收三种位图，videos 收两种容器；其它扩展名一律不进图库。 */
const MEDIA_EXTENSIONS = {
  image: new Set(['.png', '.jpg', '.webp']),
  video: new Set(['.mp4', '.webm']),
};
const KINDS = ['image', 'video'];
const SUBDIR = { image: 'images', video: 'videos' };
/**
 * runner 落盘用 <taskId>.<ext>，taskId 是 uuid 或 16–64 位十六进制。
 * 只有 id 形状的文件名才摘掉扩展名；其它名字（手工塞进来的图）保留整个 basename，
 * 这样 /output?id= 与 findOutput 的 stem 比较仍是同一条路径，也不会有两张不同
 * 扩展名的同名图撞成一个 id。
 */
const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,64})$/i;
/**
 * 产物线命名（v2）：<promptId>__s<nodeId>-<index>[.mid]。归属信息就写在文件名里，
 * 于是"这条产物属于哪个任务"不需要索引表：删任务时 readdir 一次、前缀过滤即可精确列清单。
 */
const OUTPUT_ID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})__s([A-Za-z0-9_]+)-(\d+)(\.mid)?$/i;
/** 关联状态的取值：linked 只有一种，其余都带原因（面板要能解释"为什么没关联"）。 */
export const GALLERY_LINKS = ['all', 'linked', 'unlinked'];
/** 画布产物（ComfyUI 自己的 output 目录）在 UI 里的来源标记与叫法。 */
const CANVAS_LABEL = '画布';
/** 画布产物的默认上限：真的按 mtime 取最新的 400 条，剩下的不扫也不返回。 */
const CANVAS_DEFAULT_LIMIT = 400;
/** 递归扫画布目录时的兜底闸门（条目数 / 深度）：目录再大也不会挂住这个路由。 */
const CANVAS_MAX_ENTRIES = 4000;
const CANVAS_MAX_DEPTH = 4;
/** 侧车文件名不许含路径分隔符：传进来的 taskId 只能落在 metaDir 里。 */
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** 一次批量删除的上限：再多就分批，别让一个请求扫穿整块盘。 */
const MAX_DELETE_ITEMS = 1000;

/**
 * 把批量删除的请求体归一化成 { items, rejected }。
 *
 * files 的元素允许两种形状：字符串（视为 {file}）与对象 {file, taskId}。
 * 其它形状（null / 数字 / 空串）进 rejected 逐条报错——批量接口的价值就是
 * 「合法的照删、非法的逐条解释」，不因为它们形状不对就整批 400。
 * 但整体超限是例外：那是请求本身的错，直接 400。
 */
export function normalizeDeleteItems(body = {}) {
  const raw = body !== null && typeof body === 'object' ? body : {};
  const rejected = [];
  let list;
  if (Array.isArray(raw.files)) {
    if (raw.files.length === 0) throw new ComfyError('files 是空数组：没有要删的产物', 400);
    if (raw.files.length > MAX_DELETE_ITEMS) {
      throw new ComfyError('一次最多删除 ' + MAX_DELETE_ITEMS + ' 条，收到 ' + raw.files.length + ' 条：请分批删', 400);
    }
    list = raw.files;
  } else {
    const single = typeof raw.file === 'string' ? raw.file.trim() : '';
    if (single === '') throw new ComfyError('缺少 file（产物绝对路径）或 files（批量）', 400);
    list = [{ file: single, taskId: typeof raw.taskId === 'string' ? raw.taskId : '' }];
  }
  const items = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      const file = entry.trim();
      if (file === '') rejected.push({ file: '', error: '缺少 file（产物绝对路径）' });
      else items.push({ file, taskId: '' });
      continue;
    }
    const object = entry !== null && typeof entry === 'object' ? entry : {};
    const file = typeof object.file === 'string' ? object.file.trim() : '';
    if (file === '') rejected.push({ file: '', error: '缺少 file（产物绝对路径）' });
    else items.push({ file, taskId: typeof object.taskId === 'string' ? object.taskId : '' });
  }
  return { items, rejected };
}

/** 文件名 → 图库 id。 */
function taskIdOf(filename) {
  const stem = filename.slice(0, filename.length - extname(filename).length);
  // v2 命名（<promptId>__s<node>-<index>[.mid]）：stem 本身就是产物 id，侧车名与它一一对应。
  // 不认这一支，侧车会被找成 "<stem>.png.json"，图库条目就既没参数也没关联。
  if (OUTPUT_ID_RE.test(stem)) return stem;
  return ID_LIKE.test(stem) ? stem : filename;
}

/** 目录不存在、无读权限都当作空目录，扫描不因此失败。 */
function namesIn(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** 读侧车；缺失、损坏、不是对象都回 null——绝不抛，也绝不隐藏产物本身。 */
function readMeta(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 时间倒序；同毫秒的按 taskId 定序，保证同一目录多次调用结果一致。 */
function byNewest(a, b) {
  return (b.sortMs - a.sortMs)
    || (a.item.taskId < b.item.taskId ? -1 : a.item.taskId > b.item.taskId ? 1 : 0);
}

/**
 * 扫 outputs/<images|videos> 这两层，条目形状是图库的既有契约（七个字段：
 * taskId/kind/file/url/mtime/meta/size；画布条目另带 source/label）。
 * size 直接取自这次 statSync，不再额外做一次 IO。
 */
function collectStudioEntries(outputs, metaRoot, wanted) {
  const found = [];
  for (const which of wanted) {
    const dir = join(outputs, SUBDIR[which]);
    for (const name of namesIn(dir)) {
      if (!MEDIA_EXTENSIONS[which].has(extname(name).toLowerCase())) continue;
      const file = join(dir, name);
      let stat;
      try {
        stat = statSync(file);
      } catch {
        continue; // 扫到一半被删/无权限：跳过这一条，不连累整批
      }
      if (!stat.isFile()) continue;
      const taskId = taskIdOf(name);
      found.push({
        sortMs: stat.mtimeMs,
        item: {
          taskId,
          kind: which,
          file,
          url: '/api/comfy-studio/output?id=' + encodeURIComponent(taskId),
          mtime: new Date(stat.mtimeMs).toISOString(),
          meta: readMeta(join(metaRoot, taskId + '.json')),
          // 图库按大小排序/分档用：size 就来自上面这次 statSync，不额外做 IO。
          size: stat.size,
        },
      });
    }
  }
  return found;
}

/**
 * 递归扫 ComfyUI 自己的 output 目录（画布模式 POST /prompt 的产物落在这里）。
 *
 * 三条硬约束：
 *  - 只读：一个字节都不写，也不建侧车（meta 恒为 null，图库因此走「没有参数」的诚实态）。
 *  - 有上限：见文件数与递归深度都封顶，几十万个产物的目录也不会把请求挂死。
 *  - url 走 ComfyUI 自己的 /view（type=output）：这些文件不在 DSH 的 outputs 白名单里，
 *    但 ComfyUI 一直 serving 自己的输出目录，重启不影响磁盘上的文件。
 */
function collectCanvasEntries(root, wanted) {
  const found = [];
  let seen = 0;
  const walk = (dir, rel, depth) => {
    if (depth > CANVAS_MAX_DEPTH || seen >= CANVAS_MAX_ENTRIES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= CANVAS_MAX_ENTRIES) return;
      seen += 1;
      const name = entry.name;
      const relative = rel === '' ? name : rel + '/' + name;
      if (entry.isDirectory()) {
        walk(join(dir, name), relative, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extname(name).toLowerCase();
      const which = wanted.find((candidate) => MEDIA_EXTENSIONS[candidate].has(ext));
      if (which === undefined) continue;
      const file = join(dir, name);
      let stat;
      try {
        stat = statSync(file);
      } catch {
        continue;
      }
      const subfolder = rel === '' ? '' : rel.split(sep).join('/');
      // id 带上子目录（rel 去扩展名）：不同目录的同名图不能撞成一个图库条目。
      const taskId = relative.slice(0, relative.length - ext.length);
      found.push({
        sortMs: stat.mtimeMs,
        item: {
          taskId,
          kind: which,
          file,
          url: '/api/comfy-studio/view?filename=' + encodeURIComponent(name)
            + '&subfolder=' + encodeURIComponent(subfolder) + '&type=output',
          mtime: new Date(stat.mtimeMs).toISOString(),
          meta: null,
          source: 'canvas',
          label: CANVAS_LABEL,
          size: stat.size,
        },
      });
    }
  };
  walk(root, '', 0);
  return found;
}

/**
 * 扫产物目录，返回时间倒序的图库条目。
 * @param {{outputsDir?: string, metaDir?: string, limit?: number, kind?: 'image'|'video',
 *   canvasDir?: string, canvasLimit?: number}} options
 *   metaDir 缺省时按约定取 <outputsDir>/.meta。
 *   canvasDir 是 opt-in 的第二批：传了才扫 ComfyUI 的 output 目录（画布产物），
 *   默认不传 → 与加入这个开关之前逐字节一致。
 * @returns {{items: Array<{taskId: string, kind: string, file: string, url: string, mtime: string, meta: object|null}>}}
 */
export function scanGallery({ outputsDir, metaDir, limit = 60, kind, canvasDir, canvasLimit = CANVAS_DEFAULT_LIMIT, runsDir } = {}) {
  if (typeof outputsDir !== 'string' || outputsDir.trim() === '') {
    throw new Error('scanGallery 需要 outputsDir（通常为 ~/.dsh/comfy-studio/outputs）');
  }
  const outputs = resolve(outputsDir);
  const metaRoot = typeof metaDir === 'string' && metaDir.trim() !== '' ? resolve(metaDir) : join(outputs, '.meta');
  const wanted = KINDS.includes(kind) ? [kind] : KINDS;
  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 60;
  if (cap === 0) return { items: [] };

  const studioFound = collectStudioEntries(outputs, metaRoot, wanted);
  const studio = studioFound.slice().sort(byNewest).slice(0, cap);

  // 传了 runsDir 才挂关联状态：老调用方拿到的条目形状一字不变（没有 link 字段）。
  const linkOptions = typeof runsDir === 'string' && runsDir.trim() !== '' ? { runsDir: runsDir.trim() } : undefined;
  const finish = (items) => ({ items: linkOptions === undefined ? items : attachLinks(items, linkOptions) });

  const canvasCap = Number.isFinite(canvasLimit) ? Math.max(0, Math.trunc(canvasLimit)) : CANVAS_DEFAULT_LIMIT;
  const canvasRoot = typeof canvasDir === 'string' ? canvasDir.trim() : '';
  if (canvasRoot === '' || canvasCap === 0) {
    return finish(studio.map((entry) => entry.item));
  }
  const canvas = collectCanvasEntries(resolve(canvasRoot), wanted).sort(byNewest).slice(0, canvasCap);
  // 两批各截各的上限，再合起来统一按时间倒序——画布产物最多就占 canvasLimit 条。
  return finish(studio.concat(canvas).sort(byNewest).map((entry) => entry.item));
}

/**
 * 图库允许触碰的根目录：outputs 本身、它下面两个媒体子目录、以及 ComfyUI 的画布 output 目录。
 * 删除与反查共用这一份口径——两个入口对「什么算图库产物」必须完全一致。
 * @returns {string[]} 绝对路径（去重前，调用方只管 some()）
 */
export function galleryRoots({ outputsDir, canvasDir } = {}) {
  const roots = [];
  const outputsRoot = typeof outputsDir === 'string' && outputsDir.trim() !== '' ? resolve(outputsDir) : '';
  if (outputsRoot !== '') {
    roots.push(outputsRoot);
    for (const which of KINDS) roots.push(join(outputsRoot, SUBDIR[which]));
  }
  const canvasRoot = typeof canvasDir === 'string' && canvasDir.trim() !== '' ? resolve(canvasDir) : '';
  if (canvasRoot !== '') roots.push(canvasRoot);
  return roots;
}

/** 是不是图库认的媒体文件（扩展名白名单）。反查只读，但同样不该被用来读目录里的其它文件。 */
export function isGalleryMedia(file) {
  const ext = extname(String(file ?? '')).toLowerCase();
  return KINDS.some((which) => MEDIA_EXTENSIONS[which].has(ext));
}

/** 路径是否落在图库根目录之内（含根本身）。反查用它挡住「拿任意绝对路径来读」的请求。 */
export function isInsideGallery(file, options = {}) {
  const raw = typeof file === 'string' ? file.trim() : '';
  if (raw === '') return false;
  const target = resolve(raw);
  return galleryRoots(options).some((root) => target === root || target.startsWith(root + sep));
}

/**
 * 删除一条图库产物：媒体文件 + 对应侧车。
 *
 * 这是全插件唯一的删除路径，所以保守到刻薄：
 *  - 路径先 resolve，再要求落在 outputs/{images,videos}（或画布 output 目录）之内；
 *  - 扩展名必须在图库白名单里（png/jpg/webp/mp4/webm），别拿它当通用删文件接口；
 *  - 侧车只在 metaDir 内、taskId 合法时才删，画布产物本来就没有侧车。
 * @returns {{deleted: string, metaDeleted: boolean}}
 */
export function deleteGalleryItem({ file, taskId, outputsDir, metaDir, canvasDir } = {}) {
  const raw = typeof file === 'string' ? file.trim() : '';
  if (raw === '') throw new Error('deleteGalleryItem 需要 file（产物绝对路径）');
  const target = resolve(raw);
  if (!existsSync(target)) throw new Error('文件已不存在：' + target);
  const stat = statSync(target);
  if (!stat.isFile()) throw new Error('不是文件，拒绝删除：' + target);

  const roots = galleryRoots({ outputsDir, canvasDir });
  if (roots.length === 0) throw new Error('没有配置图库目录，拒绝删除');
  const inside = roots.some((root) => target === root || target.startsWith(root + sep));
  if (!inside) throw new Error('拒绝删除图库目录之外的文件：' + target);
  const outputsRoot = typeof outputsDir === 'string' && outputsDir.trim() !== '' ? resolve(outputsDir) : '';

  const ext = extname(target).toLowerCase();
  if (!KINDS.some((which) => MEDIA_EXTENSIONS[which].has(ext))) {
    throw new Error('拒绝删除非媒体文件：' + target);
  }

  unlinkSync(target);

  let metaDeleted = false;
  const metaRoot = typeof metaDir === 'string' && metaDir.trim() !== ''
    ? resolve(metaDir)
    : (outputsRoot === '' ? '' : join(outputsRoot, '.meta'));
  // 跨页批量删除只拿得到 file（勾选集合按 file 存）：从文件名反推 taskId，
  // 侧车才不会被落下。反推失败（非 id 形状的名字）就不删侧车，与老行为一致。
  const key = typeof taskId === 'string' && taskId.trim() !== ''
    ? taskId.trim()
    : taskIdOf(basename(target));
  if (metaRoot !== '' && key !== '' && SAFE_ID.test(key)) {
    const metaFile = join(metaRoot, key + '.json');
    if (metaFile.startsWith(metaRoot + sep) && existsSync(metaFile)) {
      unlinkSync(metaFile);
      metaDeleted = true;
    }
  }
  return {deleted: target, metaDeleted};
}

/**
 * 单次批量删除的上限。图库本身最多列 600 条（studio 200 + 画布 400），
 * 1000 给足余量；真超了整批拒绝而不是静默砍掉一部分。
 */
const MAX_BATCH_DELETE = 1000;

/**
 * 批量删除：逐条走 deleteGalleryItem 的同一套校验，一条失败不连累其余。
 *
 * 不做「先全部校验、再统一删」的两段式：图库里的文件随时可能被外部删掉或移走，
 * 两段之间天然有竞态。逐条处理让返回结果如实反映磁盘，且每条的安全边界
 * （必须落在图库目录内、必须是媒体扩展名）与单删逐字一致。
 * @param {{items?: Array<{file: string, taskId?: string}>, outputsDir?: string,
 *   metaDir?: string, canvasDir?: string}} options
 * @returns {{deleted: string[], failed: Array<{file: string, error: string}>, metaDeleted: number}}
 */
export function deleteGalleryItems({ items, outputsDir, metaDir, canvasDir } = {}) {
  const list = Array.isArray(items) ? items : [];
  const deleted = [];
  const failed = [];
  let metaDeleted = 0;
  // 超限整批拒绝：静默截断会让调用方以为全删了，剩下那批既不在 deleted 也不在 failed 里。
  if (list.length > MAX_BATCH_DELETE) {
    return {
      deleted: [],
      failed: [{ file: '', error: '一次最多删除 ' + MAX_BATCH_DELETE + ' 条，收到 ' + list.length + ' 条：请分批删' }],
      metaDeleted: 0,
    };
  }
  for (const raw of list) {
    const entry = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const file = typeof entry.file === 'string' ? entry.file.trim() : '';
    if (file === '') {
      failed.push({file: '', error: '缺少 file（产物绝对路径）'});
      continue;
    }
    try {
      const result = deleteGalleryItem({
        file,
        taskId: typeof entry.taskId === 'string' ? entry.taskId : '',
        outputsDir,
        metaDir,
        canvasDir,
      });
      deleted.push(result.deleted);
      if (result.metaDeleted) metaDeleted += 1;
    } catch (error) {
      failed.push({file, error: String(error && error.message ? error.message : error)});
    }
  }
  return {deleted, failed, metaDeleted};
}

/**
 * 原子写 <metaDir>/<taskId>.json：tmp + rename，UTF-8、2 空格缩进。
 * @returns {string} 落盘的绝对路径
 */
export function writeMeta(metaDir, meta) {
  if (typeof metaDir !== 'string' || metaDir.trim() === '') {
    throw new Error('writeMeta 需要 metaDir（通常为 ~/.dsh/comfy-studio/outputs/.meta）');
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new Error('writeMeta 需要一个 meta 对象');
  }
  const taskId = typeof meta.taskId === 'string' ? meta.taskId.trim() : '';
  if (taskId === '') {
    throw new Error('writeMeta 拒绝没有 taskId 的 meta：图库靠 <taskId>.json 与产物对齐');
  }
  if (!SAFE_ID.test(taskId)) {
    throw new Error('writeMeta 的 taskId 含非法字符（只允许字母数字与 . _ -）：' + taskId);
  }
  const dir = resolve(metaDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, taskId + '.json');
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp 已经不在了 */
    }
    throw error;
  }
  return file;
}

/* ------------------------------------------------------------------ *
 * 图库查询：过滤 / 排序 / 分页 / facets（纯函数，便于离线断言）
 * ------------------------------------------------------------------ */

/** 一页最多多少条：再大就回到「一次渲染几百格」的老问题。 */
export const GALLERY_MAX_LIMIT = 200;
export const GALLERY_DEFAULT_LIMIT = 60;
export const GALLERY_KINDS = ['all', 'image', 'video'];
export const GALLERY_SOURCES = ['all', 'recipe', 'canvas', 'nometa'];
export const GALLERY_RANGES = ['all', 'today', '7d', '30d'];
export const GALLERY_SORTS = ['new', 'old', 'sizeDesc', 'sizeAsc'];

/** 本地 0 点：图库的「今天」按用户时区算，不用 UTC。 */
function startOfTodayMs(now) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 一条产物落在哪个时间桶——与前端 groupGalleryByTime 的口径一致。 */
function rangeBucket(at, t0) {
  if (!Number.isFinite(at) || at <= 0) return 'older';
  if (at >= t0) return 'today';
  if (at >= t0 - 6 * 86400000) return '7d';
  if (at >= t0 - 29 * 86400000) return '30d';
  return 'older';
}

/** 7d 含今天，30d 含今天与 7d。 */
function inRange(bucket, range) {
  if (range === 'all') return true;
  if (range === 'today') return bucket === 'today';
  if (range === '7d') return bucket === 'today' || bucket === '7d';
  return bucket !== 'older';
}

/** 侧车里的字符串全部收进搜索袋（限制深度与数量，异常结构也拖不住服务端）。 */
function collectStrings(value, bag, depth) {
  if (depth > 4 || bag.length > 400) return bag;
  if (typeof value === 'string') {
    if (value !== '') bag.push(value.toLowerCase());
    return bag;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    bag.push(String(value));
    return bag;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, bag, depth + 1);
    return bag;
  }
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value)) collectStrings(entry, bag, depth + 1);
  }
  return bag;
}

/** 一条产物的可搜文本：taskId / 文件名 / 侧车里的配方与参数。 */
export function galleryHaystack(item) {
  const bag = [];
  if (item === null || typeof item !== 'object') return bag;
  for (const value of [item.taskId, item.file, item.kind, item.name]) {
    if (typeof value === 'string' && value !== '') bag.push(value.toLowerCase());
  }
  const meta = item.meta !== null && typeof item.meta === 'object' ? item.meta : null;
  if (meta !== null) {
    for (const value of [meta.recipe, meta.name, meta.label, meta.kind]) {
      if (typeof value === 'string' && value !== '') bag.push(value.toLowerCase());
    }
    collectStrings(meta.params, bag, 0);
  }
  return bag;
}

/** 产物的来源分类：画布产物无侧车；配方产物靠 meta.recipe 识别。 */
export function gallerySourceOf(item) {
  if (item === null || typeof item !== 'object') return 'nometa';
  if (item.source === 'canvas') return 'canvas';
  const meta = item.meta !== null && typeof item.meta === 'object' ? item.meta : null;
  return meta !== null && typeof meta.recipe === 'string' && meta.recipe !== '' ? 'recipe' : 'nometa';
}

/* ------------------------------------------------------------------ *
 * 关联层（Task 1）：产物 ↔ 任务记录
 *
 * 归属的唯一凭据是文件名里的 promptId。这里只做"解析 + 判定"，不做任何 IO 之外的
 * 推断：runs 目录 readdir 一次拿到存活集合，然后逐条给 link 状态。永远不抛——
 * 图库少一条能看，整页 500 不行。
 * ------------------------------------------------------------------ */

/**
 * 解析产物 stem。形状不合（老命名、手工图）返回 undefined，交给上层标 unlinked:no-meta。
 * @param {string} stem 不含扩展名的文件名
 * @returns {{id: string, promptId: string, nodeId: string, index: number, mid: boolean}|undefined}
 */
export function parseOutputId(stem) {
  const text = String(stem ?? '');
  const match = OUTPUT_ID_RE.exec(text);
  if (match === null) return undefined;
  return { id: text, promptId: match[1], nodeId: match[2], index: Number(match[3]), mid: match[4] !== undefined };
}

/**
 * 生成产物 stem：parseOutputId 的逆运算。mid 标记中间产物（type=temp / 派生文件），
 * 删除时跟随父产物一起清。
 */
export function outputStem(promptId, nodeId, index, mid = false) {
  const id = String(promptId ?? '').trim();
  const node = String(nodeId ?? '').trim();
  const slot = Number.isFinite(index) ? Math.max(0, Math.trunc(index)) : 0;
  if (id === '') throw new Error('outputStem 需要 promptId');
  if (node === '') throw new Error('outputStem 需要 nodeId');
  return id + '__s' + node + '-' + slot + (mid === true ? '.mid' : '');
}

/**
 * 给图库条目挂上关联状态。
 *
 * 五种结果：
 *   linked              文件名里的 promptId 有对应 run
 *   unlinked:run-pruned 有 promptId，但 run 已被剪枝/删除
 *   unlinked:canvas     ComfyUI 原生 output 产物（本来就没有 promptId）
 *   unlinked:no-meta    名字不合规且侧车也认不出来（手工图 / 史前产物）
 *   unlinked:corrupt    v2 侧车的 promptId 与文件名不一致（文件被改过名，归属不可信）
 *
 * @param {Array<object>} items scanGallery 的条目
 * @param {{runsDir?: string}} options runsDir 缺省或不可读时，全部降级为 run-pruned（不抛）
 */
export function attachLinks(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const runsDir = typeof options.runsDir === 'string' ? options.runsDir.trim() : '';
  let alive = new Set();
  if (runsDir !== '') {
    try {
      alive = new Set(readdirSync(runsDir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)));
    } catch {
      alive = new Set();
    }
  }
  return list.map((item) => {
    if (item === null || typeof item !== 'object') return item;
    if (item.source === 'canvas') return { ...item, link: 'unlinked:canvas' };
    const meta = item.meta !== null && typeof item.meta === 'object' && !Array.isArray(item.meta) ? item.meta : null;
    const parsed = parseOutputId(String(item.taskId ?? ''));
    if (parsed !== undefined) {
      if (meta !== null && meta.v === 2 && typeof meta.promptId === 'string' && meta.promptId !== parsed.promptId) {
        return { ...item, link: 'unlinked:corrupt', promptId: parsed.promptId, nodeId: parsed.nodeId, slot: parsed.index, mid: parsed.mid };
      }
      const base = { promptId: parsed.promptId, nodeId: parsed.nodeId, slot: parsed.index, mid: parsed.mid };
      return alive.has(parsed.promptId)
        ? { ...item, ...base, link: 'linked' }
        : { ...item, ...base, link: 'unlinked:run-pruned' };
    }
    // 老命名（纯 uuid / 十六进制）本身就是 promptId：侧车有没有都不影响归属判断，
    // 只要 run 还在就算已关联 —— 历史产物不该因为"当年没写侧车"就永远躺在未关联栏。
    const legacyId = meta !== null && typeof meta.promptId === 'string' && meta.promptId !== ''
      ? meta.promptId
      : (ID_LIKE.test(String(item.taskId ?? ''))
        ? String(item.taskId)
        : (meta !== null && ID_LIKE.test(String(meta.taskId ?? '')) ? String(meta.taskId) : ''));
    if (legacyId !== '' && alive.has(legacyId)) return { ...item, link: 'linked', promptId: legacyId, slot: -1 };
    // 认得出归属但记录已经不在了：如实报 run-pruned（带 promptId），别降级成"不知道是谁的"。
    if (legacyId !== '') return { ...item, link: 'unlinked:run-pruned', promptId: legacyId, slot: -1 };
    return { ...item, link: 'unlinked:no-meta' };
  });
}

/** 关联状态的计数与原因分布（面板「未关联」栏的徽标数字）。link 缺失按 linked 处理。 */
export function linkCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const reasons = {};
  let linked = 0;
  for (const row of list) {
    const link = row !== null && typeof row === 'object' && typeof row.link === 'string' ? row.link : 'linked';
    if (link === 'linked') {
      linked += 1;
      continue;
    }
    const reason = link.startsWith('unlinked:') ? link.slice('unlinked:'.length) : link;
    reasons[reason] = (reasons[reason] || 0) + 1;
  }
  return { total: list.length, linked, unlinked: list.length - linked, reasons };
}

function timeOf(item) {
  const at = Date.parse(String((item && item.mtime) || ''));
  return Number.isFinite(at) ? at : 0;
}

function sizeOf(item) {
  const n = Number(item && item.size);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 交叉计数：每个维度在「其它维度固定」下还剩多少条。
 * 一次遍历建 kind|source|range 的小表（最多 3x4x4=48 桶），再按当前条件求和。
 */
export function galleryFacets(rows, {kind = 'all', source = 'all', range = 'all', link = 'all'} = {}) {
  const buckets = new Map();
  for (const row of rows) {
    // 第四维是关联状态：桶数 3x4x4x2=96，仍然是一张小表。
    const key = row.kind + '|' + row.source + '|' + row.range + '|' + row.link;
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  const sum = (pred) => {
    let total = 0;
    for (const [key, count] of buckets) {
      const [bucketKind, bucketSource, bucketRange, bucketLink] = key.split('|');
      if (pred(bucketKind, bucketSource, bucketRange, bucketLink)) total += count;
    }
    return total;
  };
  const kindCount = {all: sum((k, s, r, l) => (source === 'all' || s === source) && inRange(r, range) && (link === 'all' || l === link))};
  for (const which of ['image', 'video']) {
    kindCount[which] = sum((k, s, r, l) => k === which && (source === 'all' || s === source)
      && inRange(r, range) && (link === 'all' || l === link));
  }
  const sourceCount = {all: sum((k, s, r, l) => (kind === 'all' || k === kind) && inRange(r, range) && (link === 'all' || l === link))};
  for (const which of GALLERY_SOURCES) {
    if (which === 'all') continue;
    sourceCount[which] = sum((k, s, r, l) => s === which && (kind === 'all' || k === kind)
      && inRange(r, range) && (link === 'all' || l === link));
  }
  const rangeCount = {};
  for (const which of GALLERY_RANGES) {
    rangeCount[which] = sum((k, s, r, l) => (kind === 'all' || k === kind)
      && (source === 'all' || s === source) && inRange(r, which) && (link === 'all' || l === link));
  }
  const linkCount = {};
  for (const which of GALLERY_LINKS) {
    linkCount[which] = sum((k, s, r, l) => (kind === 'all' || k === kind)
      && (source === 'all' || s === source) && inRange(r, range) && (which === 'all' || l === which));
  }
  return {kindCount, sourceCount, rangeCount, linkCount};
}

/**
 * 图库查询：服务端过滤 → 排序 → 分页，一次返回当前页与总数、facets。
 *
 * 分页放服务端的意义不只是少传数据：前端只需要为这 60 条建 vdom、解码 60 张图，
 * 而不是把整库几百条塞进一次渲染里。
 *
 * @param {Array<object>} items scanGallery 的全量结果（未分页）
 * @param {{kind?: string, source?: string, range?: string, query?: string,
 *   sort?: string, page?: number, limit?: number, now?: number}} options
 * @returns {{items: object[], total: number, page: number, pages: number, limit: number, facets: object}}
 */
export function queryGallery(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const t0 = startOfTodayMs(now);
  const kind = GALLERY_KINDS.includes(options.kind) ? options.kind : 'all';
  const source = GALLERY_SOURCES.includes(options.source) ? options.source : 'all';
  const range = GALLERY_RANGES.includes(options.range) ? options.range : 'all';
  // 关联状态也是过滤维度：未关联栏就是 link=unlinked 的一次查询，不需要另一套接口。
  const link = GALLERY_LINKS.includes(options.link) ? options.link : 'all';
  const promptId = typeof options.promptId === 'string' ? options.promptId.trim() : '';
  const sort = GALLERY_SORTS.includes(options.sort) ? options.sort : 'new';
  const needle = String(options.query === undefined || options.query === null ? '' : options.query).trim().toLowerCase();
  // 未传 → 默认 60；显式 0 是「只要计数、不要条目」（老接口 ?limit=0 的语义，host-smoke 有断言）。
  const provided = options.limit !== undefined && options.limit !== null && options.limit !== '';
  const rawLimit = provided ? Number(options.limit) : Number.NaN;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 0
    ? Math.min(GALLERY_MAX_LIMIT, Math.trunc(rawLimit))
    : GALLERY_DEFAULT_LIMIT;

  const rows = list.map((item) => {
    // link 缺失（调用方没跑 attachLinks）按 linked 处理：老调用方的行为一字不变。
    const own = item !== null && typeof item === 'object' && typeof item.link === 'string' ? item.link : 'linked';
    return {
      item,
      kind: item && item.kind === 'video' ? 'video' : 'image',
      source: gallerySourceOf(item),
      range: rangeBucket(timeOf(item), t0),
      link: own === 'linked' ? 'linked' : 'unlinked',
      promptId: item !== null && typeof item === 'object' && typeof item.promptId === 'string' ? item.promptId : '',
      at: timeOf(item),
      size: sizeOf(item),
      hay: needle === '' ? null : galleryHaystack(item),
    };
  });

  // 搜索与 promptId 是"收窄"维度：facets 也得受它们约束，否则按钮上的数字全是虚高。
  const searched = rows
    .filter((row) => (needle === '' ? true : row.hay !== null && row.hay.some((text) => text.includes(needle))))
    .filter((row) => (promptId === '' ? true : row.promptId === promptId));
  const facets = galleryFacets(searched, {kind, source, range, link});

  const matched = searched.filter((row) => {
    if (kind !== 'all' && row.kind !== kind) return false;
    if (source !== 'all' && row.source !== source) return false;
    if (!inRange(row.range, range)) return false;
    if (link !== 'all' && row.link !== link) return false;
    return true;
  });

  const byTime = (a, b) => b.at - a.at;
  if (sort === 'sizeDesc') matched.sort((a, b) => (b.size - a.size) || byTime(a, b));
  else if (sort === 'sizeAsc') matched.sort((a, b) => (a.size - b.size) || byTime(a, b));
  else if (sort === 'old') matched.sort((a, b) => byTime(b, a));
  else matched.sort(byTime);

  const total = matched.length;
  const pages = Math.max(1, Math.ceil(total / Math.max(1, limit)));
  const rawPage = Number(options.page);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(Math.trunc(rawPage), pages) : 1;
  if (limit === 0) {
    return {items: [], total, page: 1, pages: 1, limit: 0, facets};
  }
  const start = (page - 1) * limit;
  return {
    items: matched.slice(start, start + limit).map((row) => row.item),
    total,
    page,
    pages,
    limit,
    facets,
  };
}
