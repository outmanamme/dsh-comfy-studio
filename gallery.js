/**
 * 图库扫描：把 outputs/{images,videos} 的落盘产物与 .meta 侧车拼成图库条目，
 * 供创作台「图库」tab 回看参数与「用这些参数再生成」。纯读——除 writeMeta 落一个
 * 侧车文件外不写任何东西，也不连 ComfyUI（8188），可离线断言。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';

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
/** 画布产物（ComfyUI 自己的 output 目录）在 UI 里的来源标记与叫法。 */
const CANVAS_LABEL = '画布';
/** 画布产物的默认上限：真的按 mtime 取最新的 400 条，剩下的不扫也不返回。 */
const CANVAS_DEFAULT_LIMIT = 400;
/** 递归扫画布目录时的兜底闸门（条目数 / 深度）：目录再大也不会挂住这个路由。 */
const CANVAS_MAX_ENTRIES = 4000;
const CANVAS_MAX_DEPTH = 4;
/** 侧车文件名不许含路径分隔符：传进来的 taskId 只能落在 metaDir 里。 */
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** 文件名 → 图库 id。 */
function taskIdOf(filename) {
  const stem = filename.slice(0, filename.length - extname(filename).length);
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
export function scanGallery({ outputsDir, metaDir, limit = 60, kind, canvasDir, canvasLimit = CANVAS_DEFAULT_LIMIT } = {}) {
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

  const canvasCap = Number.isFinite(canvasLimit) ? Math.max(0, Math.trunc(canvasLimit)) : CANVAS_DEFAULT_LIMIT;
  const canvasRoot = typeof canvasDir === 'string' ? canvasDir.trim() : '';
  if (canvasRoot === '' || canvasCap === 0) {
    return { items: studio.map((entry) => entry.item) };
  }
  const canvas = collectCanvasEntries(resolve(canvasRoot), wanted).sort(byNewest).slice(0, canvasCap);
  // 两批各截各的上限，再合起来统一按时间倒序——画布产物最多就占 canvasLimit 条。
  return { items: studio.concat(canvas).sort(byNewest).map((entry) => entry.item) };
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

  const roots = [];
  const outputsRoot = typeof outputsDir === 'string' && outputsDir.trim() !== '' ? resolve(outputsDir) : '';
  if (outputsRoot !== '') {
    roots.push(outputsRoot);
    for (const which of KINDS) roots.push(join(outputsRoot, SUBDIR[which]));
  }
  const canvasRoot = typeof canvasDir === 'string' && canvasDir.trim() !== '' ? resolve(canvasDir) : '';
  if (canvasRoot !== '') roots.push(canvasRoot);
  if (roots.length === 0) throw new Error('没有配置图库目录，拒绝删除');
  const inside = roots.some((root) => target === root || target.startsWith(root + sep));
  if (!inside) throw new Error('拒绝删除图库目录之外的文件：' + target);

  const ext = extname(target).toLowerCase();
  if (!KINDS.some((which) => MEDIA_EXTENSIONS[which].has(ext))) {
    throw new Error('拒绝删除非媒体文件：' + target);
  }

  unlinkSync(target);

  let metaDeleted = false;
  const metaRoot = typeof metaDir === 'string' && metaDir.trim() !== ''
    ? resolve(metaDir)
    : (outputsRoot === '' ? '' : join(outputsRoot, '.meta'));
  const key = typeof taskId === 'string' ? taskId.trim() : '';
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
