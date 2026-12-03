/**
 * 布局 / 存储键 / 节奏常量（从 client.js 4-7、2249-2302 抽离）。
 *
 * 为什么集中在 shared：这批值被 Page、graph、jobs、gallery、creator 五处共用。
 * 只要有两个模块各自写字面量，'dsh-comfy-studio:sidebar-width' 这种键就一定会漂移，
 * 表现为「拖过宽度，刷新后回到默认」这种只有用户才会发现的 bug。
 * 每个常量都注明它约束的行为，别删注释——它们是「为什么是这个数」的唯一记录。
 */

/** 节点行高 / 标题栏高 / 内边距 / 默认宽 / 最小宽（client.js 第 4 行一条声明五个）。 */
export const ROW = 26;
export const HEADER = 30;
export const PAD = 6;
export const DEF_W = 270;
export const MIN_W = 210;

/** 顶栏实时进度的轮询间隔：3 秒够跟上 tqdm 的刷新，又不会把 8188 读成压力。 */
export const MONITOR_POLL_MS = 3000;

/** 随机种子上限（ComfyUI 的 INT 上限）。 */
export const MAX_SEED = 2147483647;

/** 创作台草稿：{配方id: 表单值}，重挂/刷新都不丢。 */
export const DRAFTS_KEY = 'dsh-comfy-studio:creator-drafts';

/* ---------------- 面板尺寸：左右侧栏与底部面板 ---------------- */

export const SIDEBAR_DEFAULT = 220;
export const SIDEBAR_MIN = 160;
export const SIDEBAR_MAX = 520;
export const BOTTOM_DEFAULT = 180;
export const BOTTOM_MIN = 100;
export const BOTTOM_MAX = 560;
export const SIDEBAR_STORE_KEY = 'dsh-comfy-studio:sidebar-width';
export const BOTTOM_STORE_KEY = 'dsh-comfy-studio:bottom-height';
export const GALLERY_FOLD_KEY = 'dsh-comfy-studio:gallery-folded';

/* ---------------- 任务记录 / 运行记录 ---------------- */

/** 任务记录一屏多少条（「显示更多」按这个步长放行）。 */
export const JOB_PAGE_SIZE = 20;
export const JOB_RECIPE_FOLD_KEY = 'dsh-comfy-studio:jobs-recipe-folded';
/** 「运行记录」是唯一的分组（配方只是预载参数的画布任务），折叠状态单独记。 */
export const JOB_ALL_FOLD_KEY = 'dsh-comfy-studio:runs-all-folded';
export const JOB_CANVAS_FOLD_KEY = 'dsh-comfy-studio:jobs-canvas-folded';
/** 图库「包含画布产物」开关：默认关，开了才让服务端多扫 ComfyUI 的 output 目录。 */
export const GALLERY_CANVAS_KEY = 'dsh-comfy-studio:gallery-canvas';
/** 第三组（来源未知）的折叠状态；配方/画布沿用任务记录的键，不另起一套。 */
export const JOB_UNKNOWN_FOLD_KEY = 'dsh-comfy-studio:runs-unknown-folded';
/** 列表一次要多少条轻量记录（服务端不分页，前端自己按组显示 20 条）。 */
export const RUN_LIST_LIMIT = 200;
/** 详情里的工作流表先显示几行（超过就出「展开全部」）。 */
export const NODE_FOLD_LIMIT = 8;
/** 运行详情「图 / 参数表」的选择：记在 localStorage，别每次打开都重置。 */
export const DETAIL_GRAPH_KEY = 'cfs.detail.graph';
/** runs 为空但 jobs 有货时的原话：说清这批记录为什么没有工作流与输出。 */
export const RUN_LEGACY_NOTICE = '这些是旧记录，没有工作流与输出（新的运行会带完整记录）。';
/** 详情丢失时的原话（ComfyUI 重启过）：说清发生了什么，别让人对着空面板猜。 */
export const JOB_LOST_DETAIL = '这次运行的详情已不在 ComfyUI 内存里（它重启过），只能看到记录本身';

/* ---------------- 多图编辑 / 视频时长栅格 ---------------- */

/** 多图编辑的硬约束（与 recipe-qwen.js QWEN_SPEC.referenceEdit 同一组值）。 */
export const EDIT_DIMENSION_STEP = 32;
export const EDIT_MAX_DIMENSION = 2048;
export const EDIT_MIN_DIMENSION = 512;
export const EDIT_SCHEDULER = 'linear';

/** 视频时长栅格：与 recipe-h3.js 的 framesFor 同一公式（5 + 17k，24 fps）。 */
export const H3_FPS = 24;
export const H3_GRID_BASE = 5;
export const H3_GRID_STEP = 17;
export const H3_MIN_SECONDS = 1;
export const H3_MAX_SECONDS = 17;
export const H3_MAX_FRAMES = 413;
export const DURATION_GRID_HINT = '帧网格 1 秒 = 39 · 5 秒 = 124 · 10 秒 = 243 · 15 秒 = 362 · 17 秒 = 413 帧（24 fps，17k+5 取整；362 以上属未验证区间）';

/**
 * 秒 → 帧数，与 recipe-h3.js 的 framesFor 逐字同式。
 * 非有限数返回 0（而不是 NaN）：调用方拿它算进度条宽度，NaN 会让整条样式失效。
 */
export function framesForSeconds(seconds: unknown): number {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return 0;
  return H3_GRID_BASE + H3_GRID_STEP * Math.ceil((value * H3_FPS - H3_GRID_BASE) / H3_GRID_STEP);
}
