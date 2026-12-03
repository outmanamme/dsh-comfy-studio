// 任务记录 / 运行记录 / 队列条目的纯函数（M4-B2）。逐字迁自 client.js 2852-3429。
// 判据：scripts/client-parity.mjs（同名导出逐个对照）+ test/client/m4b2-*.test.mjs（新旧同输入）。
// 这些函数决定「列表里看见什么」：分组、分页、筛选、排序、状态文案，全都要与旧实现逐字节一致。
const pad2 = (value: any) => String(value).padStart(2, '0');

/** 配方任务的识别口径：workflowName 以 recipe: 开头（老记录没有 kind 字段）。 */
export function jobIsRecipe(job: any) {
  return Boolean(job) && typeof job === 'object' && /^recipe:/.test(String(job.workflowName ?? ''));
}

export function jobGroupOf(job: any) {
  return jobIsRecipe(job) ? 'recipe' : 'canvas';
}

/** recipe:qwen-turbo -> 配方 · qwen-turbo；画布任务保留原名，空名给可读占位（不出现裸 known 之类）。 */
export function jobLabel(job: any) {
  const name = job && typeof job === 'object' ? String(job.workflowName ?? '').trim() : '';
  if (name === '') return '未命名工作流';
  const match = /^recipe:(.*)$/.exec(name);
  if (match === null) return name;
  const rest = match[1].trim();
  return '配方 · ' + (rest === '' ? '未命名' : rest);
}

/** 配方 id：落盘记录的 recipe → workflowName 前缀 → params.recipe 三路兜底。 */
export function jobRecipeId(job: any) {
  if (!job || typeof job !== 'object') return '';
  const direct = typeof job.recipe === 'string' ? job.recipe.trim() : '';
  if (direct !== '') return direct;
  const match = /^recipe:(.*)$/.exec(String(job.workflowName ?? '').trim());
  if (match !== null) {
    const id = match[1].trim();
    if (id !== '') return id;
  }
  const params = job.params && typeof job.params === 'object' && !Array.isArray(job.params) ? job.params : null;
  return params && typeof params.recipe === 'string' ? params.recipe.trim() : '';
}

/** 没有配方 id 时的替代品：从节点摘要里抄出可复现的关键参数（不假装有配方）。 */
export function jobKeyFacts(job: any) {
  const nodes = job && Array.isArray(job.nodes) ? job.nodes : [];
  const text = nodes.map((node: any) => String(node && node.summary ? node.summary : '')).join('；');
  const facts = [];
  const push = (label: any, re: any) => {
    const found = re.exec(text);
    if (found !== null) facts.push(label + ' ' + found[1]);
  };
  push('seed', /seed:\s*(\d+)/);
  push('steps', /steps:\s*(\d+)/);
  push('cfg', /cfg:\s*([\d.]+)/);
  push('尺寸', /(\d+×\d+)/);
  push('帧数', /frames:\s*(\d+)/);
  const prefix = /→\s*([^；]+)/.exec(text);
  if (prefix !== null) facts.push('前缀 ' + prefix[1].trim());
  return facts.slice(0, 6).join(' · ');
}

/** 分组：两桶各自保持输入的先后（服务端给的就是新→旧，不在这里重排）。 */
export function groupJobs(list: any) {
  const buckets = {recipe: [] as any[], canvas: [] as any[]};
  if (!Array.isArray(list)) return buckets;
  for (const job of list) {
    if (!job || typeof job !== 'object') continue;
    (jobIsRecipe(job) ? buckets.recipe : buckets.canvas).push(job);
  }
  return buckets;
}

/**
 * 相对时间：刚刚 / N 分钟前 / 今天 HH:MM / 昨天 HH:MM / M月D日 HH:MM / YYYY-MM-DD。
 * now 可传入——纯函数才好用固定时间戳离线断言。
 */
export function relativeTime(at: any, nowMs?: any) {
  const stamp = Date.parse(String(at ?? ''));
  if (!Number.isFinite(stamp)) return '时间未知';
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const diff = now - stamp;
  if (diff >= 0 && diff < 60 * 1000) return '刚刚';
  if (diff >= 0 && diff < 60 * 60 * 1000) return Math.floor(diff / (60 * 1000)) + ' 分钟前';
  const when = new Date(stamp);
  const today = new Date(now);
  const clock = pad2(when.getHours()) + ':' + pad2(when.getMinutes());
  const sameDay = (a: any, b: any) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(when, today)) return '今天 ' + clock;
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (sameDay(when, yesterday)) return '昨天 ' + clock;
  if (when.getFullYear() === today.getFullYear()) return (when.getMonth() + 1) + '月' + when.getDate() + '日 ' + clock;
  return when.getFullYear() + '-' + pad2(when.getMonth() + 1) + '-' + pad2(when.getDate());
}

/** 一条记录的可搜日期串（本地时区）：2026-11-16 / 11-16 / 16:46。 */
export function jobDateTexts(job: any) {
  const stamp = Date.parse(String((job && job.at) ?? ''));
  if (!Number.isFinite(stamp)) return [];
  const when = new Date(stamp);
  const month = pad2(when.getMonth() + 1);
  const day = pad2(when.getDate());
  return [
    when.getFullYear() + '-' + month + '-' + day,
    month + '-' + day,
    pad2(when.getHours()) + ':' + pad2(when.getMinutes()),
  ];
}

/** 搜索：配方名 / 人类化标签包含、promptId 前缀、日期包含；空查询返回全部。 */
export function filterJobs(list: any, query: any) {
  const items = Array.isArray(list) ? list.filter((job) => job && typeof job === 'object') : [];
  const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
  if (needle === '') return items;
  return items.filter((job) => {
    const promptId = String(job.promptId ?? '').toLowerCase();
    if (promptId.startsWith(needle)) return true;
    if ([String(job.workflowName ?? ''), jobLabel(job)].some((text) => text.toLowerCase().includes(needle))) return true;
    return jobDateTexts(job).some((text) => text.includes(needle));
  });
}

/** 分页：只放行前 shown 条（坏值当 0，不退回全量）。 */
export function jobsPage(list: any, shown: any) {
  const items = Array.isArray(list) ? list : [];
  const count = Number.isFinite(Number(shown)) ? Math.max(0, Math.trunc(Number(shown))) : 0;
  return items.slice(0, count);
}

/**
 * 状态映射：绝不把裸 unknown 交给用户，也不再把「查不到」冒充成「详情已丢失」——
 * 查不到只是没记录状态，真丢了由结果 tab 单独说明。
 */
export function jobStatusText(status: any) {
  const raw = typeof status === 'string' ? status.trim() : '';
  if (raw === '' || raw.toLowerCase() === 'unknown') return '状态未记录';
  const known: Record<string, string> = {
    success: '完成', done: '完成', completed: '完成',
    error: '失败', failed: '失败',
    queued: '排队中', pending: '排队中', running: '生成中',
    cancelled: '已取消', canceled: '已取消',
    external: '外部提交', lost: '记录已丢失',
  };
  return known[raw.toLowerCase()] || raw;
}

/** 记录里已知的产物路径（老记录没有 files 字段，返回空数组）。 */
export function jobFiles(job: any) {
  const list = job && Array.isArray(job.files) ? job.files : [];
  return list.filter((path: any) => typeof path === 'string' && path.trim() !== '');
}

/** 缩略图地址：优先用 /api/… 播放地址，绝对路径按 stem 走 /output?id=；没有就返回空串（隐藏缩略图）。 */
export function jobThumbUrl(job: any) {
  for (const path of jobFiles(job)) {
    const text = path.trim();
    if (/^\/api\/comfy-studio\/(output|view)\?/.test(text)) return text;
    if (/^https?:\/\//i.test(text)) return text;
    const name = text.split(/[\\/]/).pop() || '';
    const stem = name.replace(/\.[^.]+$/, '');
    if (/^[A-Za-z0-9_-]{1,64}$/.test(stem)) return '/api/comfy-studio/output?id=' + encodeURIComponent(stem);
  }
  return '';
}

export function jobThumbKind(job: any) {
  for (const path of jobFiles(job)) {
    if (/\.(mp4|webm|mkv|mov)$/i.test(path.trim())) return 'video';
  }
  return 'image';
}

/* --------------- 队列条目的可读化（纯函数，离线可断言） --------------- */

export const QUEUE_TEXT_KEYS = ['prompt', 'text'];
export const QUEUE_MODEL_KEYS = ['unet_name', 'ckpt_name', 'clip_name', 'vae_name', 'lora_name', 'image', 'video', 'filename'];
export const QUEUE_SEED_KEYS = ['seed', 'noise_seed'];
export const QUEUE_FRAME_KEYS = ['length', 'num_frames', 'frames'];

/**
 * /queue 的 prompt 是 API 格式的节点图。队列条目原来只显示 promptId 前 8 位，
 * 用户根本认不出这是哪次任务；这里只摘「一眼能认出来」的那几个字段，
 * 不重建整张图（那件事由「查看」里的工作流详情负责）。
 */
export function queuePromptInfo(prompt: any) {
  const graph = prompt !== null && typeof prompt === 'object' && !Array.isArray(prompt) ? prompt : {};
  const ids = Object.keys(graph);
  const info = {
    nodeCount: ids.length, kind: '', text: '', model: '',
    steps: undefined, size: '', frames: undefined, fps: undefined, sampler: '', seed: undefined,
  };
  for (const id of ids) {
    const node = graph[id];
    const inputs = node !== null && typeof node === 'object' && node.inputs !== null && typeof node.inputs === 'object'
      ? node.inputs : {};
    const cls = node !== null && typeof node === 'object' && typeof node.class_type === 'string' ? node.class_type : '';
    const lower = cls.toLowerCase();
    if (info.kind !== 'video' && (lower.includes('savevideo') || lower.includes('createvideo'))) info.kind = 'video';
    if (info.kind === '' && lower.includes('saveimage')) info.kind = 'image';
    if (info.text === '') {
      for (const key of QUEUE_TEXT_KEYS) {
        if (typeof inputs[key] === 'string' && inputs[key].trim() !== '') { info.text = inputs[key].trim(); break; }
      }
    }
    if (info.steps === undefined && Number.isFinite(inputs.steps)) info.steps = inputs.steps;
    if (info.size === '' && Number.isFinite(inputs.width) && Number.isFinite(inputs.height)) {
      info.size = inputs.width + '×' + inputs.height;
    }
    if (info.frames === undefined) {
      for (const key of QUEUE_FRAME_KEYS) {
        if (Number.isFinite(inputs[key])) { info.frames = inputs[key]; break; }
      }
    }
    if (info.fps === undefined && Number.isFinite(inputs.fps)) info.fps = inputs.fps;
    if (info.sampler === '' && typeof inputs.sampler_name === 'string') info.sampler = inputs.sampler_name;
    if (info.seed === undefined) {
      for (const key of QUEUE_SEED_KEYS) {
        if (Number.isFinite(inputs[key])) { info.seed = inputs[key]; break; }
      }
    }
    if (info.model === '') {
      for (const key of QUEUE_MODEL_KEYS) {
        if (typeof inputs[key] === 'string' && inputs[key].trim() !== '') { info.model = inputs[key].trim(); break; }
      }
    }
  }
  return info;
}

/** 队列条目的参数摘要：只有真有值才出现，不往 UI 里写「—」凑数。 */
export function queueInfoBits(info: any) {
  const source = info !== null && typeof info === 'object' ? info : {};
  const bits = [];
  if (source.kind === 'video') bits.push('视频');
  else if (source.kind === 'image') bits.push('图像');
  if (Number.isFinite(source.nodeCount) && source.nodeCount > 0) bits.push(source.nodeCount + ' 节点');
  if (typeof source.size === 'string' && source.size !== '') bits.push(source.size);
  if (Number.isFinite(source.frames)) bits.push(source.frames + ' 帧');
  if (Number.isFinite(source.fps)) bits.push(source.fps + 'fps');
  if (Number.isFinite(source.steps)) bits.push(source.steps + ' 步');
  if (typeof source.sampler === 'string' && source.sampler !== '') bits.push(source.sampler);
  return bits;
}

/** 提示词片段：队列里最有用的一眼信息，压成一行，超长才截。 */
export function queueTextBrief(info: any, max: any) {
  const text = info !== null && typeof info === 'object' && typeof info.text === 'string'
    ? info.text.replace(/\s+/g, ' ').trim() : '';
  const cap = Number.isFinite(Number(max)) ? Math.max(0, Math.trunc(Number(max))) : 60;
  if (text === '') return '';
  return text.length > cap ? text.slice(0, cap) + '…' : text;
}

/** 进度文案：步数优先，退到百分比，再退到阶段词——三层都空也还有一句「进行中」。 */
export function queueProgressText(current: any) {
  const now = current !== null && typeof current === 'object' ? current : {};
  if (Number.isFinite(now.step) && Number.isFinite(now.totalSteps) && now.totalSteps > 0) {
    const percent = Number.isFinite(now.percent) ? Math.round(now.percent) : Math.round((now.step / now.totalSteps) * 100);
    return now.step + '/' + now.totalSteps + ' 步 ' + percent + '%';
  }
  if (Number.isFinite(now.percent)) return Math.round(now.percent) + '%';
  // 加载 / 解码阶段没有步数：这时候最有用的是「正在加载哪个模型、已经多久」，
  // 而不是一句「加载模型」。phaseText 由后端按日志算好（含已加载秒数）。
  if (typeof now.phaseText === 'string' && now.phaseText !== '') return now.phaseText;
  if (now.stage === 'loading') return '加载模型';
  return '进行中';
}

/* --------------- Task 15：运行记录的纯函数（离线可断言） --------------- */

/** 时间点：MM-DD HH:MM:SS；解析不出来给 —（调用方不用自己判空）。 */
export function stampText(value: any) {
  const stamp = Date.parse(String(value === undefined || value === null ? '' : value));
  if (!Number.isFinite(stamp)) return '—';
  const when = new Date(stamp);
  return pad2(when.getMonth() + 1) + '-' + pad2(when.getDate()) + ' '
    + pad2(when.getHours()) + ':' + pad2(when.getMinutes()) + ':' + pad2(when.getSeconds());
}

/** 耗时：<1 秒 / 12 秒 / 1 分 15 秒 / 1 小时 05 分；没有值给空串（渲染层给 —）。 */
export function formatDuration(seconds: any) {
  if (seconds === null || seconds === undefined) return '';
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1) return '<1 秒';
  const total = Math.round(value);
  if (total < 60) return total + ' 秒';
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return minutes + ' 分 ' + pad2(rest) + ' 秒';
  return Math.floor(minutes / 60) + ' 小时 ' + pad2(minutes % 60) + ' 分';
}

/** 状态徽标：五态固定文案 + 语义令牌，绝不把裸 unknown 交给用户。 */
export function statusBadge(status: any) {
  const raw = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (raw === 'done' || raw === 'success' || raw === 'completed' || raw === 'complete') {
    return {key: 'done', text: '完成', className: 'cfs-badge ok', token: 'var(--cfs-ok)'};
  }
  if (raw === 'error' || raw === 'failed' || raw === 'failure') {
    return {key: 'error', text: '失败', className: 'cfs-badge danger', token: 'var(--cfs-danger)'};
  }
  if (raw === 'running' || raw === 'executing') {
    return {key: 'running', text: '运行中', className: 'cfs-badge warn', token: 'var(--cfs-warn)'};
  }
  if (raw === 'queued' || raw === 'pending' || raw === 'waiting') {
    return {key: 'queued', text: '排队', className: 'cfs-badge dim', token: 'var(--cfs-text-dim)'};
  }
  // 已失效：ComfyUI 重启或队列被清空后，这条任务既不在队列里、历史里也没有条目。
  // 它不是「失败」，所以单列一档，别再显示成「排队」让人以为还在等。
  if (raw === 'lost' || raw === 'orphan' || raw === 'stale') {
    return {key: 'lost', text: '已失效', className: 'cfs-badge danger', token: 'var(--cfs-danger)'};
  }
  return {key: 'unknown', text: '未知', className: 'cfs-badge dim', token: 'var(--cfs-text-dim)'};
}

/** 一次运行的来源：配方 · <id> / 画布 / 来源未知（缺字段一律归到最后一档）。 */
export function runSourceLabel(run: any) {
  const item = run && typeof run === 'object' ? run : {};
  const source = typeof item.source === 'string' ? item.source : '';
  if (source === 'recipe') {
    const recipe = typeof item.recipe === 'string' ? item.recipe.trim() : '';
    return '配方 · ' + (recipe === '' ? '未记录' : recipe);
  }
  if (source === 'canvas') return '画布';
  if (source === 'external') return '外部提交';
  return '来源未知';
}

/** 列表行的摘要：来源 · N 节点 · 已结束才带耗时。 */
export function runSummaryLine(run: any) {
  const item = run && typeof run === 'object' ? run : {};
  const pieces = [runSourceLabel(item)];
  const count = Number(item.nodeCount);
  if (Number.isFinite(count) && count > 0) pieces.push(Math.trunc(count) + ' 节点');
  const state = statusBadge(item.status).key;
  if (state === 'done' || state === 'error') {
    const duration = formatDuration(item.durationSec);
    if (duration !== '') pieces.push(duration);
  }
  return pieces.join(' · ');
}

/** 按 source 分三桶；缺字段 / 没见过的值一律进 unknown（顺序原样保留）。 */
export function groupRuns(list: any) {
  const buckets = {recipe: [] as any[], canvas: [] as any[], unknown: [] as any[]};
  if (!Array.isArray(list)) return buckets;
  for (const run of list) {
    if (!run || typeof run !== 'object') continue;
    const source = run.source === 'recipe' ? 'recipe' : run.source === 'canvas' ? 'canvas' : 'unknown';
    buckets[source].push(run);
  }
  return buckets;
}

/** 产物地址：ComfyUI 侧的 /view（filename + subfolder + type，一律编码）。 */
export function outputUrl(filename: any, subfolder: any, type: any) {
  const name = String(filename === undefined || filename === null ? '' : filename);
  const folder = String(subfolder === undefined || subfolder === null ? '' : subfolder);
  const kind = String(type === undefined || type === null || type === '' ? 'output' : type);
  return '/api/comfy-studio/view?filename=' + encodeURIComponent(name)
    + '&subfolder=' + encodeURIComponent(folder) + '&type=' + encodeURIComponent(kind);
}

/** ComfyUI 的产物字段名（不同节点各用各的）。 */
export const OUTPUT_FIELDS = ['images', 'gifs', 'videos', 'video', 'audio', 'files'];
export const VIDEO_EXT = /\.(mp4|webm|mkv|mov|avi)$/i;
export const AUDIO_EXT = /\.(mp3|wav|flac|ogg|m4a)$/i;

/** 产物类型：先看扩展名，再看服务端给的 type（不是所有节点都把视频放进 videos）。 */
export function outputKind(filename: any, type: any) {
  const name = String(filename === undefined || filename === null ? '' : filename);
  const hint = String(type === undefined || type === null ? '' : type);
  if (VIDEO_EXT.test(name) || VIDEO_EXT.test(hint)) return 'video';
  if (AUDIO_EXT.test(name)) return 'audio';
  return 'image';
}

/* ---------------------- 槽位级媒体预览 ----------------------
 * 画布上凡是有 IMAGE / VIDEO 输入输出的节点，都该直接看得到那张图 / 那段视频；
 * 不再只依赖「跑完贴在节点下面的结果贴条」。三个来源，按可信度排序：
 *   1) 槽位是媒体，节点自己填了文件名（LoadImage.image、VHS 的 video…）；
 *   2) 槽位是媒体且连了线：取上游这次运行的产物，取不到再退回上游自己的媒体文件名；
 *   3) 媒体输出槽：把本次运行的产物按 kind 顺序对到槽位上。
 */
export const MEDIA_FILE_EXT = /\.(png|jpe?g|webp|bmp|gif|avif|mp4|webm|mkv|mov|avi|m4v)$/i;

/** 槽位类型 → 'image' | 'video'。IMAGE/MASK 这类逗号组合只看第一段。 */
export function slotMediaKind(type: any) {
  const raw = Array.isArray(type) ? type[0] : type;
  const head = String(raw === undefined || raw === null ? '' : raw).toUpperCase().split(/[,|]/)[0].trim();
  if (head === 'IMAGE') return 'image';
  if (head === 'VIDEO') return 'video';
  return '';
}

/** widget 值当媒体文件名：ComfyUI 的 /view 只认 input 目录内的相对名，'子目录/名' 要拆开。 */
export function mediaNameItem(value: any, kindWanted: any) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/^["']|["']$/g, '');
  if (text === '' || text.length > 512 || !MEDIA_FILE_EXT.test(text)) return null;
  const flat = text.replace(/\\/g, '/');
  const cut = flat.lastIndexOf('/');
  const filename = cut < 0 ? flat : flat.slice(cut + 1);
  const subfolder = cut < 0 ? '' : flat.slice(0, cut);
  // 绝对路径（C:/… 或 /home/…）不在 input 目录里，硬走 /view 只会 404。
  if (filename === '' || /^[A-Za-z]:/.test(subfolder) || subfolder.startsWith('/')) return null;
  const kind = outputKind(filename, '');
  if (kind !== 'image' && kind !== 'video') return null;
  if (kindWanted !== undefined && kindWanted !== null && kindWanted !== '' && kindWanted !== kind) return null;
  return {kind, url: outputUrl(filename, subfolder, 'input'), filename: text, subfolder, type: 'input'};
}

/** 节点自己填的媒体文件名：加载类节点没有产物，这个值就是唯一预览源。 */
export function ownMediaItem(node: any, def: any, kindWanted: any) {
  const inputs = (node && node.inputs) || {};
  // def 存在但缺 input 的节点（老工作流 / 自定义节点）不能让这里抛 TypeError：
  // PanelBoundary 一旦接住，整块 ComfyUI 面板会变成错误页。
  const hasSchema = Boolean(def && def.input);
  const specs = hasSchema ? {...(def.input.required || {}), ...(def.input.optional || {})} : {};
  const names = hasSchema ? Object.keys(specs) : Object.keys(inputs);
  // 有媒体输入槽的节点是「消费者」（ImageScale / SaveImage）：它的输出不该拿输入的
  // 文件名顶替。只有加载类节点（LoadImage / LoadVideo：媒体值就是文件名控件）才回退。
  const consumer = Object.keys(specs).some((name) => slotMediaKind(specs[name] && specs[name].type) !== '');
  if (consumer) return null;
  for (const name of names) {
    if (Array.isArray(inputs[name])) continue;
    const hit = mediaNameItem(inputs[name], kindWanted);
    if (hit) return hit;
  }
  return null;
}

/**
 * 槽位级媒体解析：给定节点的某个输入槽，找出它此刻代表的图 / 视频。
 * env = {workflow, nodes: 节点定义表, outputs: Map(节点 id → 产物数组)}。
 * 连了线时按「上游本次产物 → 上游自身媒体文件名 → 再往上一跳（上限 3 跳）」找，
 * 于是 SaveImage 这种纯下游节点也能直接显示上游加载 / 生成的是哪张图。
 * 抽成纯函数：可单测，也不必在每次拖拽重渲染时重建闭包。
 */
export function slotMediaOf(env: any, nodeId: any, slotName: any, kindWanted: any) {
  const workflow = (env && env.workflow) || {};
  const defs = (env && env.nodes) || {};
  const produced = env && env.outputs instanceof Map ? env.outputs : new Map();
  const seen = new Set();
  // depth 是「跳数」，不是「访问过的节点数」：同一层的旁支不该把另一支的名额吃掉。
  const visit = (id: any, name: any, wanted: any, depth: any): any => {
    const current = workflow[id];
    if (!current || !current.inputs) return null;
    const value = current.inputs[name];
    if (!Array.isArray(value)) return mediaNameItem(value, wanted);
    const fromId = String(value[0]);
    // 自连与成环都要挡住，否则画布上一条非法线就能把渲染拖进死循环。
    if (fromId === String(id) || seen.has(fromId)) return null;
    if (depth >= 3) return null;
    seen.add(fromId);
    try {
      const up = workflow[fromId];
      if (!up) return null;
      const upDef = defs[up.class_type];
      // 被引用的那个输出槽必须是媒体：LoadImage 有两个输出（IMAGE / MASK），
      // 一根接到 MASK 的线不该把那张图冒充成这个输入槽的内容。
      const slotIndex = Number(value[1]) || 0;
      const upOuts = upDef && Array.isArray(upDef.output) ? upDef.output : null;
      const outKind = upOuts ? slotMediaKind(upOuts[slotIndex]) : '';
      if (upOuts && upOuts.length > 0 && outKind === '') return null;
      const items = produced.get(fromId) || [];
      const hit = wanted ? items.find((item: any) => item && item.kind === wanted) : items[0];
      if (hit) return hit;
      const own = ownMediaItem(up, upDef, wanted || outKind);
      if (own) return own;
      const specs = upDef ? {...(upDef.input.required || {}), ...(upDef.input.optional || {})} : {};
      for (const upName of Object.keys(specs)) {
        if (!Array.isArray(up.inputs ? up.inputs[upName] : undefined)) continue;
        const deeper: any = visit(fromId, upName, wanted, depth + 1);
        if (deeper) return deeper;
      }
      return null;
    } finally {
      // 回溯时释放，兄弟分支才能各自走满自己的三跳。
      seen.delete(fromId);
    }
  };
  return visit(nodeId, slotName, kindWanted, 0);
}

/**
 * outputs -> 按节点分组的 [{nodeId, items, empty}]。
 * executed 里出现过、却没有产物的节点也会有一组（empty=true），渲染层据此说
 * 「该节点没有输出」——不让人以为面板漏画了一块。
 */
export function flattenOutputs(outputs: any, executed: any, files?: any) {
  const groups = [];
  const seen = new Set();
  const table = outputs && typeof outputs === 'object' && !Array.isArray(outputs) ? outputs : {};
  // files 是插件自己的落盘副本清单 [{id, nodeId, index, kind}]（id 形如 <taskId>__s9-0）。
  // 缩略图优先用它：/output?id= 直接读本地 webp（二十几 KB），不走 8188 现拉原图
  // （一两 MB，还要探活转发）—— 图库一直稳，就是因为它走的这条路。
  const localByNode = new Map<string, Map<number, string>>();
  if (Array.isArray(files)) {
    for (const entry of files) {
      if (!entry || typeof entry !== 'object') continue;
      const nodeId = String(entry.nodeId === undefined || entry.nodeId === null ? '' : entry.nodeId);
      const index = Number(entry.index);
      if (nodeId === '' || !Number.isFinite(index) || typeof entry.id !== 'string' || entry.id === '') continue;
      if (!localByNode.has(nodeId)) localByNode.set(nodeId, new Map());
      localByNode.get(nodeId)!.set(index, entry.id);
    }
  }
  const localIdOf = (nodeId: string, index: number): string => {
    const perNode = localByNode.get(nodeId);
    return perNode === undefined ? '' : perNode.get(index) ?? '';
  };
  for (const nodeId of Object.keys(table)) {
    const key = String(nodeId);
    seen.add(key);
    const value = table[nodeId];
    const items = [];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const field of OUTPUT_FIELDS) {
        const list = value[field];
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue;
          const filename = typeof entry.filename === 'string' ? entry.filename.trim() : '';
          if (filename === '') continue;
          const subfolder = typeof entry.subfolder === 'string' ? entry.subfolder.trim() : '';
          const type = typeof entry.type === 'string' && entry.type.trim() !== '' ? entry.type.trim() : 'output';
          const item: any = {kind: outputKind(filename, type), url: outputUrl(filename, subfolder, type), filename, subfolder, type};
          // 只在真有本地副本时才多这个字段：不传 files 的老调用方拿到的结构与改之前逐字节相同。
          const localId = localIdOf(key, items.length);
          if (localId !== '') item.localId = localId;
          items.push(item);
        }
      }
    }
    groups.push({nodeId: key, items, empty: items.length === 0});
  }
  const list = Array.isArray(executed) ? executed : executed && typeof executed === 'object' ? Object.keys(executed) : [];
  for (const raw of list) {
    const key = String(raw);
    if (seen.has(key)) continue;
    seen.add(key);
    groups.push({nodeId: key, items: [], empty: true});
  }
  return groups;
}

/** 参数值：字符串原样、数字/布尔转字符串、对象压一行 JSON（渲染层负责截断）。 */
export function paramValue(value: any) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value === '' ? '（空）' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.length === 0 ? '（空）' : JSON.stringify(value);
  if (typeof value === 'object') {
    const text = JSON.stringify(value);
    return text === undefined ? '—' : text;
  }
  return String(value);
}

/** 搜索：配方 id / promptId 前缀 / 来源标签 / 日期；空查询返回全部。 */
export function filterRuns(list: any, query: any) {
  const items = Array.isArray(list) ? list.filter((run) => run && typeof run === 'object') : [];
  const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
  if (needle === '') return items;
  return items.filter((run) => {
    const promptId = String(run.promptId === undefined || run.promptId === null ? '' : run.promptId).toLowerCase();
    if (promptId.startsWith(needle)) return true;
    const recipe = String(run.recipe === undefined || run.recipe === null ? '' : run.recipe).toLowerCase();
    if (recipe !== '' && recipe.includes(needle)) return true;
    if (runSourceLabel(run).toLowerCase().includes(needle)) return true;
    return jobDateTexts(run).some((text) => text.includes(needle));
  });
}

/** 老 job 记录 -> run 形状；legacy 标记让详情继续走旧的 /history 路径。 */
export function legacyToRun(job: any) {
  if (!job || typeof job !== 'object') return null;
  const recipe = jobRecipeId(job);
  const raw = typeof job.status === 'string' ? job.status.trim().toLowerCase() : '';
  const status = raw === 'success' || raw === 'done' || raw === 'completed'
    ? 'done'
    : raw === 'error' || raw === 'failed'
      ? 'error'
      : raw === 'queued' || raw === 'pending'
        ? 'queued'
        : raw === 'running'
          ? 'running'
          : 'unknown';
  return {
    promptId: String(job.promptId === undefined || job.promptId === null ? '' : job.promptId),
    at: job.at,
    source: jobGroupOf(job),
    kind: 'unknown',
    recipe: recipe === '' ? null : recipe,
    nodeCount: Number(job.nodeCount) || 0,
    status,
    startedAt: job.at,
    finishedAt: null,
    durationSec: null,
    executed: [],
    error: null,
    updatedAt: job.at,
    legacy: true,
    files: jobFiles(job),
  };
}
