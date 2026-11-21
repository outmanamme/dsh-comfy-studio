/**
 * 产物 → 节点图反查：图库里「没有参数侧车」的产物靠这条链路把工作流读回来。
 *
 * 三级数据源，从最准到最兜底：
 *   meta  —— <outputs>/.meta/<taskId>.json：配方任务，有 recipe + params（本身不含节点图）
 *   runs  —— <stateDir>/runs/<promptId>.json：所有 DSH 提交的任务（含画布提交），
 *            有完整 workflow 与 outputs；用产物文件名反查
 *   png   —— PNG 的 tEXt/iTXt 'prompt'（ComfyUI 自己写进文件的 API 图，实测 2.5KB 级），
 *            以及网页端提交时才会有的 'workflow'（UI 图）
 *
 * 全程只读：不连 ComfyUI、不写任何文件、不改图库条目。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { parseOutputId } from './gallery.js';
import { basename, extname, join, resolve, sep } from 'node:path';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** 扫描（png 与 mp4/webm 共用）的体积上限：产物不会这么大，超了多半是误传进来的别的文件。 */
const MAX_SCAN_BYTES = 64 * 1024 * 1024;
/** 只认这三个 tEXt 键：ComfyUI 与 A1111 系都用它们写生成参数。 */
const TEXT_KEYS = ['prompt', 'workflow', 'parameters'];
/** runs 全扫的闸门：目录异常膨胀时不让一次请求挂死。 */
const MAX_RUN_FILES = 4000;
/** 反查索引缓存：runs 目录 mtime 一变就重建。 */
let runsIndexCache = { sig: '', index: new Map() };

/** 目录不存在、无读权限都当空：反查失败只该降级，不该抛。 */
function namesIn(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function readJson(file) {
  try {
    const text = readFileSync(file, 'utf8');
    if (text === '') return undefined;
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 解析 PNG 的文本块。非 PNG、读不动、块结构坏掉一律返回 null —— 调用方据此降级。
 * 支持 tEXt（keyword\0text, latin1）与 iTXt（keyword\0压缩标志\0压缩方法\0语言\0译名\0text, utf8）。
 * zTXt 是 deflate 压缩的，ComfyUI 不写，这里不实现；遇到就跳过。
 * @returns {Record<string,string>|null}
 */
export function parsePngText(file) {
  const path = typeof file === 'string' ? file.trim() : '';
  if (path === '') return null;
  let buf;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SCAN_BYTES) return null;
    buf = readFileSync(path);
  } catch {
    return null;
  }
  if (buf.length < 8 + 12 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

  const found = {};
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) break; // 截断的 PNG：已读到的照用
    if (type === 'tEXt' || type === 'iTXt') {
      const chunk = buf.subarray(dataStart, dataEnd);
      const zero = chunk.indexOf(0);
      if (zero > 0) {
        const key = chunk.toString('latin1', 0, zero);
        if (TEXT_KEYS.includes(key)) {
          let value = '';
          if (type === 'tEXt') {
            value = chunk.toString('latin1', zero + 1);
          } else {
            // iTXt: 压缩标志(1) 压缩方法(1) 语言(\0) 译名(\0) 文本(剩余)
            const compressed = chunk[zero + 1];
            let cursor = zero + 3;
            for (let field = 0; field < 2 && cursor < chunk.length; field += 1) {
              const end = chunk.indexOf(0, cursor);
              if (end < 0) { cursor = chunk.length; break; }
              cursor = end + 1;
            }
            if (compressed === 0 && cursor <= chunk.length) value = chunk.toString('utf8', cursor);
          }
          if (value !== '') found[key] = (found[key] ?? '') + value;
        }
      }
    }
    offset = dataEnd + 4; // 跳过 CRC
    if (type === 'IEND') break;
  }
  return Object.keys(found).length === 0 ? null : found;
}

/** 从 png 的 tEXt 里取 prompt，拿到就返回节点图，否则 null。 */
function graphFromPngChunks(file) {
  const chunks = parsePngText(file);
  if (chunks === null || typeof chunks.prompt !== 'string') return null;
  try {
    const parsed = JSON.parse(chunks.prompt);
    return isApiGraph(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** ComfyUI 的 API 图：顶层是 {节点id: {class_type, inputs}}。 */
function isApiGraph(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const values = Object.values(value);
  if (values.length === 0) return false;
  return values.every((node) => node !== null && typeof node === 'object' && !Array.isArray(node)
    && typeof node.class_type === 'string');
}

/** 单个 JSON 对象最长这么多字符：实测最大的 H3 图约 40KB，256KB 留足余量又不让病态文件拖住解析。 */
const MAX_JSON_CHARS = 256 * 1024;
/** 往前找对象起点时最多试多少个 '{'：真实产物 1-3 个就命中，16 次足够且把最坏情况摁住。 */
const MAX_BRACE_TRIES = 16;
/** 一个文件里最多找几处 class_type：多段命中说明文件不正常，早早收手。 */
const MAX_PROMPT_CANDIDATES = 4;

/** 从 text[start] 的 '{' 起配平括号截出一个 JSON 对象；字符串内的括号不计数。 */
function sliceJsonObject(text, start) {
  if (text[start] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  const limit = Math.min(text.length, start + MAX_JSON_CHARS);
  for (let i = start; i < limit; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) { escape = false; continue; }
      if (ch === '\\') { escape = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          return isApiGraph(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * 在任意产物容器里找内嵌的 API 图。
 *
 * ComfyUI / VHS 用 ffmpeg 写 mp4 时会把 prompt 放进 udta（实测命中 class_type），
 * png 则在 tEXt 里。这里不解析容器结构，直接按 'class_type' 定位、往前找对象起点
 * 再配平括号——对 png、mp4、webm 一律有效，也不怕容器版本变化。
 * 只在前面几条路径都没命中时调用。
 * @returns {object|null} 合法 API 图，或 null
 */
export function findEmbeddedPrompt(file) {
  const path = typeof file === 'string' ? file.trim() : '';
  if (path === '') return null;
  let text;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SCAN_BYTES) return null;
    text = readFileSync(path).toString('latin1');
  } catch {
    return null;
  }
  let from = 0;
  let seen = 0;
  while (seen < MAX_PROMPT_CANDIDATES) {
    const at = text.indexOf('class_type', from);
    if (at < 0) return null;
    seen += 1;
    from = at + 1;
    let tries = 0;
    for (let i = at; i >= 0 && tries < MAX_BRACE_TRIES; i -= 1) {
      if (text[i] !== '{') continue;
      tries += 1;
      const graph = sliceJsonObject(text, i);
      if (graph !== null) return graph;
    }
  }
  return null;
}

/** runs 目录签名：文件数与最新 mtime，用来判断索引缓存是否过期。 */
function runsSignature(dir) {
  const names = namesIn(dir).filter((name) => name.endsWith('.json'));
  let newest = 0;
  for (const name of names) {
    try {
      const mtime = statSync(join(dir, name)).mtimeMs;
      if (mtime > newest) newest = mtime;
    } catch {
      /* 读不到就跳过：签名只用于缓存失效 */
    }
  }
  return names.length + ':' + newest;
}

/**
 * 建「产物文件名 → run 记录」索引：画布产物的文件名（krea2_idcard_00001_.png）不是
 * promptId，只能从记录的 outputs 里反查。索引按 subfolder 分别记，同名的两份产物
 * 不会互相顶掉。
 * 记录一律保留全量（含 workflow），调用方自己挑字段。
 */
function buildRunsIndex(stateDir) {
  const dir = join(String(stateDir), 'runs');
  const sig = runsSignature(dir);
  if (runsIndexCache.sig === sig && runsIndexCache.dir === dir) return runsIndexCache.index;
  const index = new Map();
  let seen = 0;
  for (const name of namesIn(dir)) {
    if (!name.endsWith('.json')) continue;
    if (seen >= MAX_RUN_FILES) break;
    seen += 1;
    const record = readJson(join(dir, name));
    if (record === undefined) continue;
    for (const [key, outputs] of Object.entries(record.outputs ?? {})) {
      void key;
      const files = [].concat(outputs?.images ?? [], outputs?.gifs ?? [], outputs?.videos ?? []);
      for (const media of files) {
        const filename = typeof media?.filename === 'string' ? media.filename : '';
        if (filename === '') continue;
        const subfolder = typeof media?.subfolder === 'string' ? media.subfolder : '';
        index.set(subfolder + '/' + filename, record);
      }
    }
  }
  runsIndexCache = { sig, dir, index };
  return index;
}

/** 只给测试与「换了一件任务目录」的调用方用：下一次反查强制重建索引。 */
export function clearRecoverCache() {
  runsIndexCache = { sig: '', index: new Map() };
}

/**
 * 产物路径 → ComfyUI 的 subfolder（相对画布 output 目录的那截目录，正斜杠）。
 * 不在画布目录里（DSH 自己的 outputs 产物）返回空串：那些产物靠 promptId 直读记录，用不到它。
 */
function subfolderOf(file, canvasDir) {
  const root = typeof canvasDir === 'string' && canvasDir.trim() !== '' ? resolve(canvasDir.trim()) : '';
  const target = typeof file === 'string' && file.trim() !== '' ? resolve(file.trim()) : '';
  if (root === '' || target === '' || target === root || !target.startsWith(root + sep)) return '';
  const rel = target.slice(root.length + 1);
  const cut = rel.lastIndexOf(sep);
  return cut < 0 ? '' : rel.slice(0, cut).split(sep).join('/');
}

/**
 * 按产物文件名找它的 run 记录。
 * taskId（uuid / 长十六进制）直接当 promptId 命中，O(1)；否则才去扫索引。
 * @returns {object|undefined}
 */
export function findRunForOutput(stateDir, { taskId, filename, subfolder } = {}) {
  const dir = join(String(stateDir ?? ''), 'runs');
  const id = typeof taskId === 'string' ? taskId.trim() : '';
  // v2 命名把归属写在名字里（<promptId>__s<node>-<idx>）：直接命中记录，不用扫索引。
  const parsed = parseOutputId(id);
  if (parsed !== undefined) {
    const direct = readJson(join(dir, parsed.promptId + '.json'));
    if (direct !== undefined) return direct;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    const direct = readJson(join(dir, id + '.json'));
    if (direct !== undefined) return direct;
  }
  const name = typeof filename === 'string' && filename.trim() !== '' ? basename(filename.trim()) : '';
  if (name === '') return undefined;
  const index = buildRunsIndex(stateDir);
  const sub = typeof subfolder === 'string' ? subfolder.trim() : '';
  const exact = index.get(sub + '/' + name);
  if (exact !== undefined) return exact;
  // 子目录没传 / 记错 / 记录里没写 subfolder 时，只有在「全局只有一条记录带这个文件名」时才认。
  // 两条以上同名（不同 subfolder）宁可查不到，也不能把别人的节点图当成这条产物的。
  let only;
  let matches = 0;
  for (const [key, record] of index) {
    if (!key.endsWith('/' + name)) continue;
    matches += 1;
    if (matches > 1) return undefined;
    only = record;
  }
  return matches === 1 ? only : undefined;
}

/**
 * 反查一条图库产物背后能拿来复现的东西。
 *
 * 优先级：runs（带完整节点图，画布任务也能救）→ 产物内嵌的 prompt（png 的 tEXt / mp4-webm 的 udta，
 * 任何产物都能救）→ meta（只有配方 id 与参数，节点图要靠配方取）。三者能补就补，不互相排斥。
 * @param {{file?: string, taskId?: string, metaDir?: string, stateDir?: string,
 *   canvasDir?: string}} options canvasDir 用来从产物路径推出 ComfyUI 的 subfolder，
 *   避免不同 subfolder 的同名产物反查到彼此的工作流。
 * @returns {{workflow: object|null, recipe: string|null, params: object|null,
 *   promptId: string|null, source: 'runs'|'embed'|'meta', note: string}|null}
 */
export function recoverWorkflow({ file, taskId, metaDir, stateDir, canvasDir } = {}) {
  const path = typeof file === 'string' ? file.trim() : '';
  const id = typeof taskId === 'string' ? taskId.trim() : '';
  const stem = path === '' ? id : basename(path).slice(0, basename(path).length - extname(path).length);

  // meta 侧车：只有配方 id 与参数，没有节点图
  let recipe = null;
  let params = null;
  if (typeof metaDir === 'string' && metaDir.trim() !== '' && stem !== '') {
    const meta = readJson(join(metaDir, stem + '.json'));
    if (meta !== undefined) {
      recipe = typeof meta.recipe === 'string' && meta.recipe !== '' ? meta.recipe : null;
      params = meta.params !== null && typeof meta.params === 'object' && !Array.isArray(meta.params) ? meta.params : null;
    }
  }

  // runs：DSH 提交过的任务都有记录，画布任务也在里面
  let workflow = null;
  let recipeFromRuns = null;
  let paramsFromRuns = null;
  let promptId = null;
  let source = '';
  let note = '';
  const stateDirOk = typeof stateDir === 'string' && stateDir.trim() !== '';
  if (stateDirOk) {
    const record = findRunForOutput(stateDir, {
      taskId: stem,
      filename: path === '' ? '' : basename(path),
      subfolder: subfolderOf(path, canvasDir),
    });
    if (record !== undefined) {
      const graph = record.workflow;
      if (graph !== null && typeof graph === 'object' && !Array.isArray(graph) && Object.keys(graph).length > 0) {
        workflow = graph;
        source = 'runs';
        promptId = typeof record.promptId === 'string' ? record.promptId : null;
        note = '来自运行记录 ' + String(promptId ?? '').slice(0, 8) + '（' + (record.source === 'canvas' ? '画布任务' : '配方任务') + '）';
      }
      if (typeof record.recipe === 'string' && record.recipe !== '') recipeFromRuns = record.recipe;
      if (record.params !== null && typeof record.params === 'object' && !Array.isArray(record.params)) paramsFromRuns = record.params;
    }
  }

  // 内嵌图：ComfyUI 把收到的 API 图写进产物本身——png 在 tEXt 里，mp4/webm 在 udta 里。
  // png 先走 chunk 解析（最准），任何容器都再走一次关键字扫描（实测 mp4 的 udta 命中 class_type）。
  if (workflow === null && path !== '') {
    let graph = null;
    let where = '';
    if (extname(path).toLowerCase() === '.png') {
      graph = graphFromPngChunks(path);
      if (graph !== null) where = 'PNG 的 tEXt';
    }
    if (graph === null) {
      graph = findEmbeddedPrompt(path);
      if (graph !== null) where = '内嵌元数据';
    }
    if (graph !== null) {
      workflow = graph;
      source = 'embed';
      note = '从产物的' + where + '读回（' + Object.keys(graph).length + ' 个节点）';
    }
  }

  const finalRecipe = recipe ?? recipeFromRuns;
  const finalParams = params ?? paramsFromRuns;
  if (workflow === null && finalRecipe === null && finalParams === null) return null;
  if (workflow !== null && source === '') {
    source = 'meta';
    note = '侧车记录了配方与参数：用配方就能复现';
  } else if (workflow === null && source === '') {
    source = 'meta';
    note = finalRecipe === null ? '只有参数侧车，没有配方 id' : '侧车记录了配方「' + finalRecipe + '」：用配方就能复现';
  }
  return { workflow, recipe: finalRecipe, params: finalParams, promptId, source, note };
}
