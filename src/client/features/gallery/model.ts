// 图库域的纯函数（M4-B2）。逐字迁自 client.js 2694-2851。
// 判据：scripts/client-parity.mjs（filterGalleryItems / galleryHaystack）+ test/client/m4b2-*.test.mjs。
// 分区注释保留原文——它们记录了「为什么是这个口径」；改口径先改注释。

/* collectStrings 是 galleryHaystack 的深度受限展平器。施工图把它归 recipes/model.ts，
   B3 尚未落地，这里先做域内实现（不导出、不进 barrel），B3 落地后可改为引用。 */

function collectStrings(value: any, bag: any, depth: any) {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') { if (value !== '') bag.push(value.toLowerCase()); return; }
  if (Array.isArray(value)) { for (const item of value) collectStrings(item, bag, depth + 1); return; }
  if (typeof value === 'object') { for (const item of Object.values(value)) collectStrings(item, bag, depth + 1); }
}

/** 一条产物的可搜文本：taskId / 文件名 / 侧车里的 recipe、name 与 params 字符串。 */
export function galleryHaystack(item: any) {
  const bag: any[] = [];
  if (!item || typeof item !== 'object') return bag;
  for (const value of [item.taskId, item.file, item.kind, item.name]) {
    if (typeof value === 'string' && value !== '') bag.push(value.toLowerCase());
  }
  const meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
  if (meta) {
    for (const value of [meta.recipe, meta.name, meta.label, meta.kind]) {
      if (typeof value === 'string' && value !== '') bag.push(value.toLowerCase());
    }
    collectStrings(meta.params, bag, 0);
  }
  return bag;
}

/**
 * 图库搜索：空查询 = 全部（只受 kind 管）；kind 与查询是交集。
 * 服务器已经按 kind 取过一份，这里再按同一规则过一遍，刷新前后行为才一致。
 */
export function filterGalleryItems(items: any, query: any, kind: any) {
  const list = Array.isArray(items) ? items : [];
  const wanted = kind === 'image' || kind === 'video' ? kind : 'all';
  const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
  return list.filter((item) => {
    if (wanted !== 'all' && (!item || item.kind !== wanted)) return false;
    if (needle === '') return true;
    return galleryHaystack(item).some((text) => text.includes(needle));
  });
}

/* ---------- 图库：排序 / 时间范围 / 来源 / 分组 / 分页 / 大小格式化（纯函数，离线可断言） ---------- */

/** 图库一屏多少条（与任务记录的 JOB_PAGE_SIZE 同一套分页手感）。 */
export const GALLERY_PAGE_SIZE = 60;
export const GALLERY_SORT_KEY = 'dsh-comfy-studio:gallery-sort';
export const GALLERY_RANGE_KEY = 'dsh-comfy-studio:gallery-range';
export const GALLERY_SOURCE_KEY = 'dsh-comfy-studio:gallery-source';

/** 关联状态筛选：未关联栏就是 link=unlinked 的一次查询（服务端 facets 里带原因计数）。 */
export const GALLERY_LINK_KEY = 'dsh-comfy-studio:gallery-link';
export const GALLERY_LINKS = ['all', 'linked', 'unlinked'];
export const GALLERY_LINK_LABEL = {all: '全部', linked: '已关联', unlinked: '未关联'};
export const GALLERY_GROUP_KEY = 'dsh-comfy-studio:gallery-group';
export const GALLERY_SORTS = ['new', 'old', 'sizeDesc', 'sizeAsc'];
export const GALLERY_RANGES = ['all', 'today', '7d', '30d'];
export const GALLERY_SOURCES = ['all', 'recipe', 'canvas', 'nometa'];
export const GALLERY_SORT_LABEL = {new: '最新优先', old: '最旧优先', sizeDesc: '大文件优先', sizeAsc: '小文件优先'};
export const GALLERY_RANGE_LABEL = {all: '全部时间', today: '今天', '7d': '7 天内', '30d': '30 天内'};
export const GALLERY_SOURCE_LABEL = {all: '全部来源', recipe: '配方产物', canvas: '画布产物', nometa: '无参数'};

export function galleryMs(item: any) {
  const at = Date.parse(String((item && item.mtime) || ''));
  return Number.isFinite(at) ? at : 0;
}

export function gallerySizeOf(item: any) {
  const n = Number(item && item.size);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 排序：时间/大小各两向；同值时按时间倒序兜底，顺序稳定，不会每次 render 抖动。 */
export function sortGalleryItems(items: any, sort: any) {
  const list = Array.isArray(items) ? items.slice() : [];
  const byTime = (a: any, b: any) => galleryMs(b) - galleryMs(a);
  if (sort === 'sizeDesc') return list.sort((a, b) => (gallerySizeOf(b) - gallerySizeOf(a)) || byTime(a, b));
  if (sort === 'sizeAsc') return list.sort((a, b) => (gallerySizeOf(a) - gallerySizeOf(b)) || byTime(a, b));
  if (sort === 'old') return list.sort((a, b) => -byTime(a, b));
  return list.sort(byTime);
}

/** 时间范围：今天按本地 0 点算，7d/30d 按滚动窗口算；其它值一律不筛。 */
export function galleryRangeFilter(items: any, range: any) {
  const list = Array.isArray(items) ? items : [];
  if (range !== 'today' && range !== '7d' && range !== '30d') return list;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const floor = range === 'today'
    ? startOfToday.getTime()
    : Date.now() - (range === '7d' ? 7 : 30) * 86400000;
  return list.filter((item) => galleryMs(item) >= floor);
}

/** 本地 0 点：图库的「今天」按用户时区算。 */
export function startOfTodayMs() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 一条产物落在哪个时间桶——与 groupGalleryByTime 的分组口径逐字一致。 */
export function galleryRangeBucket(at: any) {
  const t0 = startOfTodayMs();
  if (!Number.isFinite(at) || at <= 0) return 'older';
  if (at >= t0) return 'today';
  if (at >= t0 - 6 * 86400000) return '7d';
  if (at >= t0 - 29 * 86400000) return '30d';
  return 'older';
}

/** 时间范围筛选：7d 含今天，30d 含今天与 7d（与桶口径一致，不再用另一套滚动窗口）。 */
export function rangeInRange(bucket: any, range: any) {
  if (range === 'all') return true;
  if (range === 'today') return bucket === 'today';
  if (range === '7d') return bucket === 'today' || bucket === '7d';
  return bucket !== 'older';
}

/** 来源：画布产物的侧车恒为 null，配方产物靠 meta.recipe 识别。 */
export function gallerySourceFilter(items: any, source: any) {
  const list = Array.isArray(items) ? items : [];
  const hasMeta = (item: any) => Boolean(item && item.meta && typeof item.meta === 'object');
  if (source === 'canvas') return list.filter((item) => item && item.source === 'canvas');
  if (source === 'recipe') {
    return list.filter((item) => item && item.source !== 'canvas' && hasMeta(item)
      && typeof item.meta.recipe === 'string' && item.meta.recipe !== '');
  }
  if (source === 'nometa') return list.filter((item) => !hasMeta(item));
  return list;
}

/** 时间分组：今天 / 最近 7 天 / 最近 30 天 / 更早，只产出非空组。 */
export function groupGalleryByTime(items: any) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const t0 = startOfToday.getTime();
  const buckets = [
    {key: 'today', label: '今天', items: [] as any[]},
    {key: '7d', label: '最近 7 天', items: [] as any[]},
    {key: '30d', label: '最近 30 天', items: [] as any[]},
    {key: 'older', label: '更早', items: [] as any[]},
  ];
  for (const item of Array.isArray(items) ? items : []) {
    const at = galleryMs(item);
    const index = at >= t0 ? 0 : at >= t0 - 6 * 86400000 ? 1 : at >= t0 - 29 * 86400000 ? 2 : 3;
    buckets[index].items.push(item);
  }
  return buckets.filter((bucket) => bucket.items.length > 0);
}

export function formatBytes(bytes: any) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}
