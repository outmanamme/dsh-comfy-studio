/**
 * 客户端入口（M4-B5）：把 app / features / shared / styles 装配成宿主能消费的那一个模块。
 *
 * 宿主契约（M4-PLAN §0，逐字对应 client.js 7568-7611）：
 *   window.__ModuleLoader__.load({ id: 'dsh-comfy-studio', factory(require) { … } })
 *   factory 里第一件事是 bindReact(require('react'))，返回 { inject: ['slots'], __internals, apply }
 *   apply 先注入 <style>（CSS_TEXT），再按原顺序注册 main 与 sidebar.panellist。
 *
 * 为什么 React 必须来自 factory 的 require：宿主已经有一份 React；自带副本 = hooks 双实例 =
 * 面板直接崩（Invalid hook call）。src/client 下任何模块都不许直接 import 'react'，
 * build.mjs 有一条门禁在扫；组件统一从 shared/react.ts 取 h / hooks。
 */
import { CSS_TEXT } from './styles/index.ts';
import { bindReact, memo } from './shared/react.ts';
import * as app from './app/index.ts';
import * as shared from './shared/index.ts';
import * as graph from './features/graph/index.ts';
import * as jsonTree from './features/json-tree/index.ts';
import * as gallery from './features/gallery/index.ts';
import * as galleryModel from './features/gallery/model.ts';
import * as jobs from './features/jobs/index.ts';
import * as recipes from './features/recipes/index.ts';
import * as creator from './features/creator/index.ts';

const MODULE_ID = 'dsh-comfy-studio';

/* --------------------------- 宿主 ctx 的最小面 --------------------------- */

type Disposer = () => void;

/** slot 注册的 options：main 是 {key, inject}，sidebar.panellist 是 {id, order, label}。 */
interface SlotOptions { readonly [key: string]: unknown }

/**
 * apply(ctx) 只碰这三个口子，不依赖宿主 ctx 的其它能力：
 *   effect(fn, label) —— 立即执行、返回清理函数（旧实现用它注入 CSS 并在卸载时移除）
 *   slots.inject(name, factory) —— 惰性注册：宿主决定什么时候真正 register
 *   slots.register(options, view) —— 把 view 挂到 slot 上
 */
interface StudioContext {
  effect(effect: () => Disposer | void, label?: string): Disposer;
  slots: {
    inject(name: string, register: () => Disposer): void;
    register(options: { name: string } & SlotOptions, view: unknown): Disposer;
  };
}

/* --------------------------- 宿主 React --------------------------- */

/**
 * 宿主传进来的 require。build.mjs 把 CJS 产物整个放进 `factory(require) { … }`，
 * 所以这里的 free `require` 在那个函数作用域里正好解析成宿主那一份（build.mjs 的注释同理）。
 * `declare` 只为过 tsc：它不产生任何运行时代码。
 */
declare const require: HostRequire;

/**
 * 与 client.js 第 2 行逐字等价：模块体一开始就把宿主 React 绑上。
 *
 * 为什么必须在这一层而不是 createModule 里：组件模块（含本文件的 memo 装配）在模块体执行时
 * 就要能取到 hostReact()；factory 是之后才被宿主调用的，等它就晚了（实测崩在 memo）。
 * 没有 require 的装载环境（把本文件直接当脚本来跑）只跳过绑定，不假装有一份 React。
 */
const hostRequire: HostRequire | null = typeof require === 'function' ? require : null;
if (hostRequire !== null) bindReact(hostRequire('react'));

/* --------------------------- __internals（178） --------------------------- */

/**
 * 对照面：旧 client.js 7570-7594 的 143 个 __internals 成员 + 施工图归属各域、
 * 旧侧没导出、由 scripts/client-parity.mjs 的 LEGACY_INJECTED 注入式取到的 35 个句柄 = 178。
 *
 * 为什么逐条列而不是 `{...shared, ...graph, ...}`：各域 barrel 里还有 60 多个不在对照面的导出
 *（Icon / PageSafe / api / TYPE_COLOR / H3_* 等），整体展开会让裁判报「新侧多出」，
 * 也会让真正的缺口藏在「多出」的噪音里。少一个的后果是运行期 TypeError，所以这里显式到底。
 *
 * 组件记忆化：旧 client.js 全文只有一处 memo —— GalleryCell(4433)。
 * B1/B2/B3 约定组件文件顶层不施加 memo（模块顶层执行早于 bindReact，会抛「宿主 React 未绑定」），
 * 由这一层统一补回：只此一处，与旧实现一一对应。
 */
const INTERNALS = {
  measure: graph.measure,
  portPoint: graph.portPoint,
  linkPath: graph.linkPath,
  layout: graph.layout,
  normalize: graph.normalize,
  nodeRows: shared.nodeRows,
  rowHeight: shared.rowHeight,
  nextId: graph.nextId,
  isWidget: shared.isWidget,
  hitsInBox: graph.hitsInBox,
  slotMediaKind: jobs.slotMediaKind,
  mediaNameItem: jobs.mediaNameItem,
  ownMediaItem: jobs.ownMediaItem,
  slotMediaOf: jobs.slotMediaOf,
  MediaChip: graph.MediaChip,
  NodeCard: graph.NodeCard,
  GalleryCell: hostRequire === null ? gallery.GalleryCell : memo(gallery.GalleryCell),
  Widget: graph.Widget,
  recipeFormValues: recipes.recipeFormValues,
  normalizeFieldValue: recipes.normalizeFieldValue,
  CreatorField: recipes.CreatorField,
  CreatorControl: recipes.CreatorControl,
  JsonTree: jsonTree.JsonTree,
  JsonTextTree: jsonTree.JsonTextTree,
  JsonTreeRow: jsonTree.JsonTreeRow,
  jsonKind: jsonTree.jsonKind,
  kindLabel: jsonTree.kindLabel,
  isLinkRef: jsonTree.isLinkRef,
  parseJsonText: jsonTree.parseJsonText,
  stringifyJson: jsonTree.stringifyJson,
  countJsonNodes: jsonTree.countJsonNodes,
  jsonDepth: jsonTree.jsonDepth,
  jsonWithChild: jsonTree.jsonWithChild,
  jsonWithoutChild: jsonTree.jsonWithoutChild,
  jsonAppendChild: jsonTree.jsonAppendChild,
  cloneJson: jsonTree.cloneJson,
  jsonRenameChild: jsonTree.jsonRenameChild,
  jsonMoveChild: jsonTree.jsonMoveChild,
  jsonConvertKind: jsonTree.jsonConvertKind,
  jsonCollapsiblePaths: jsonTree.jsonCollapsiblePaths,
  jsonPathKey: jsonTree.jsonPathKey,
  framesForSeconds: creator.framesForSeconds,
  durationHint: creator.durationHint,
  loraNamesFromNodes: recipes.loraNamesFromNodes,
  loraRefable: recipes.loraRefable,
  loraRefOf: recipes.loraRefOf,
  serializeLoras: recipes.serializeLoras,
  loraRowsFromParams: recipes.loraRowsFromParams,
  referenceShasFromParams: recipes.referenceShasFromParams,
  appendReference: recipes.appendReference,
  serializeReferences: recipes.serializeReferences,
  editModeAdjust: recipes.editModeAdjust,
  resolveSeed: recipes.resolveSeed,
  referenceUrl: recipes.referenceUrl,
  LoraField: recipes.LoraField,
  ImagesField: recipes.ImagesField,
  LoraRefresh: recipes.LoraRefresh,
  GalleryPanel: gallery.GalleryPanel,
  GraphBar: graph.GraphBar,
  canvasShortcutAllowed: graph.canvasShortcutAllowed,
  generateStatusText: recipes.generateStatusText,
  draftStore: creator.draftStore,
  draftOf: creator.draftOf,
  dropDraft: creator.dropDraft,
  Page: app.Page,
  filterGalleryItems: gallery.filterGalleryItems,
  galleryHaystack: gallery.galleryHaystack,
  clampSidebarWidth: shared.clampSidebarWidth,
  clampBottomHeight: shared.clampBottomHeight,
  clampSize: shared.clampSize,
  readSize: shared.readSize,
  writeSize: shared.writeSize,
  readFlag: shared.readFlag,
  writeFlag: shared.writeFlag,
  dragNodes: app.dragNodes,
  trackPointer: app.trackPointer,
  jobIsRecipe: jobs.jobIsRecipe,
  jobGroupOf: jobs.jobGroupOf,
  jobLabel: jobs.jobLabel,
  jobRecipeId: jobs.jobRecipeId,
  groupJobs: jobs.groupJobs,
  filterJobs: jobs.filterJobs,
  jobsPage: jobs.jobsPage,
  relativeTime: jobs.relativeTime,
  jobDateTexts: jobs.jobDateTexts,
  jobStatusText: jobs.jobStatusText,
  jobFiles: jobs.jobFiles,
  jobThumbUrl: jobs.jobThumbUrl,
  jobThumbKind: jobs.jobThumbKind,
  jobRecordNodes: jobs.jobRecordNodes,
  stampText: jobs.stampText,
  formatDuration: jobs.formatDuration,
  statusBadge: jobs.statusBadge,
  runSourceLabel: jobs.runSourceLabel,
  runSummaryLine: jobs.runSummaryLine,
  groupRuns: jobs.groupRuns,
  outputUrl: jobs.outputUrl,
  outputKind: jobs.outputKind,
  flattenOutputs: jobs.flattenOutputs,
  paramValue: jobs.paramValue,
  filterRuns: jobs.filterRuns,
  legacyToRun: jobs.legacyToRun,
  runDetailSections: jobs.runDetailSections,
  JOB_PAGE_SIZE: shared.JOB_PAGE_SIZE,
  JOB_RECIPE_FOLD_KEY: shared.JOB_RECIPE_FOLD_KEY,
  JOB_CANVAS_FOLD_KEY: shared.JOB_CANVAS_FOLD_KEY,
  JOB_UNKNOWN_FOLD_KEY: shared.JOB_UNKNOWN_FOLD_KEY,
  RUN_LIST_LIMIT: shared.RUN_LIST_LIMIT,
  NODE_FOLD_LIMIT: shared.NODE_FOLD_LIMIT,
  RUN_LEGACY_NOTICE: shared.RUN_LEGACY_NOTICE,
  GALLERY_CANVAS_KEY: shared.GALLERY_CANVAS_KEY,
  JOB_LOST_DETAIL: shared.JOB_LOST_DETAIL,
  queuePromptInfo: jobs.queuePromptInfo,
  queueInfoBits: jobs.queueInfoBits,
  queueTextBrief: jobs.queueTextBrief,
  queueProgressText: jobs.queueProgressText,
  PanelBoundary: app.PanelBoundary,
  linkRef: graph.linkRef,
  previewGraph: graph.previewGraph,
  previewLines: graph.previewLines,
  previewOutPoint: graph.previewOutPoint,
  previewText: graph.previewText,
  GraphPreview: graph.GraphPreview,
  jobKeyFacts: jobs.jobKeyFacts,
  DETAIL_GRAPH_KEY: shared.DETAIL_GRAPH_KEY,
  SIDEBAR_DEFAULT: shared.SIDEBAR_DEFAULT,
  SIDEBAR_MIN: shared.SIDEBAR_MIN,
  SIDEBAR_MAX: shared.SIDEBAR_MAX,
  BOTTOM_DEFAULT: shared.BOTTOM_DEFAULT,
  BOTTOM_MIN: shared.BOTTOM_MIN,
  BOTTOM_MAX: shared.BOTTOM_MAX,
  SIDEBAR_STORE_KEY: shared.SIDEBAR_STORE_KEY,
  BOTTOM_STORE_KEY: shared.BOTTOM_STORE_KEY,
  GALLERY_FOLD_KEY: shared.GALLERY_FOLD_KEY,
  pickDefaultRecipeId: recipes.pickDefaultRecipeId,
  fallbackRecipeFor: recipes.fallbackRecipeFor,
  readStoredRecipe: recipes.readStoredRecipe,
  rememberRecipe: recipes.rememberRecipe,
  DEFAULT_RECIPE_BY_KIND: recipes.DEFAULT_RECIPE_BY_KIND,
  LORA_CACHE_TTL_MS: recipes.LORA_CACHE_TTL_MS,
  LORA_RETRY_MS: recipes.LORA_RETRY_MS,
  GENERATE_POLL_MS: recipes.GENERATE_POLL_MS,
  RECIPE_STORE_KEY: recipes.RECIPE_STORE_KEY,
  dependsOn: graph.dependsOn,
  Palette: graph.Palette,
  Inspector: graph.Inspector,
  NumberField: graph.NumberField,
  JSON_KIND_LABELS: jsonTree.JSON_KIND_LABELS,
  emptyValueOf: jsonTree.emptyValueOf,
  jsonUniqueKey: jsonTree.jsonUniqueKey,
  JsonKeyName: jsonTree.JsonKeyName,
  galleryMs: galleryModel.galleryMs,
  gallerySizeOf: galleryModel.gallerySizeOf,
  sortGalleryItems: galleryModel.sortGalleryItems,
  galleryRangeFilter: galleryModel.galleryRangeFilter,
  startOfTodayMs: galleryModel.startOfTodayMs,
  galleryRangeBucket: galleryModel.galleryRangeBucket,
  rangeInRange: galleryModel.rangeInRange,
  gallerySourceFilter: galleryModel.gallerySourceFilter,
  groupGalleryByTime: galleryModel.groupGalleryByTime,
  formatBytes: galleryModel.formatBytes,
  GALLERY_PAGE_SIZE: galleryModel.GALLERY_PAGE_SIZE,
  GALLERY_SORT_KEY: galleryModel.GALLERY_SORT_KEY,
  GALLERY_RANGE_KEY: galleryModel.GALLERY_RANGE_KEY,
  GALLERY_SOURCE_KEY: galleryModel.GALLERY_SOURCE_KEY,
  GALLERY_LINK_KEY: galleryModel.GALLERY_LINK_KEY,
  GALLERY_LINKS: galleryModel.GALLERY_LINKS,
  GALLERY_LINK_LABEL: galleryModel.GALLERY_LINK_LABEL,
  GALLERY_GROUP_KEY: galleryModel.GALLERY_GROUP_KEY,
  GALLERY_SORTS: galleryModel.GALLERY_SORTS,
  GALLERY_RANGES: galleryModel.GALLERY_RANGES,
  GALLERY_SOURCES: galleryModel.GALLERY_SOURCES,
  GALLERY_SORT_LABEL: galleryModel.GALLERY_SORT_LABEL,
  GALLERY_RANGE_LABEL: galleryModel.GALLERY_RANGE_LABEL,
  GALLERY_SOURCE_LABEL: galleryModel.GALLERY_SOURCE_LABEL,
  LORA_SHA: recipes.LORA_SHA,
  REFERENCE_SHA: recipes.REFERENCE_SHA,
  CreatorPane: creator.CreatorPane,
} as const;

/* --------------------------- slot 注册表 --------------------------- */

/**
 * 注册顺序与 options 逐字照抄 client.js 7602-7607：
 *   ['main', {key:'comfy-studio', inject:()=>({})}, PageSafe]
 *   ['sidebar.panellist', {id:'comfy-studio', order:12, label:'ComfyUI'}, Icon]
 * 顺序有意义：main 先挂，侧栏入口后挂；调换会让面板在侧栏出现之前先渲染一次空壳。
 */
const SLOT_REGISTRATIONS: ReadonlyArray<readonly [string, SlotOptions, unknown]> = [
  ['main', {key: 'comfy-studio', inject: () => ({})}, app.PageSafe],
  ['sidebar.panellist', {id: 'comfy-studio', order: 12, label: 'ComfyUI'}, app.Icon],
];

/* --------------------------- apply --------------------------- */

/** 宿主每次激活调用一次：先注入样式，再注册两个 slot（顺序即上面的表）。 */
function apply(ctx: StudioContext): void {
  ctx.effect(() => {
    const style = document.createElement('style');
    style.textContent = CSS_TEXT;
    document.head.append(style);
    return () => style.remove();
  }, 'comfy studio styles');
  for (const [slot, options, view] of SLOT_REGISTRATIONS) {
    ctx.slots.inject(slot, () => ctx.slots.register({name: slot, ...options}, view));
  }
}

/* --------------------------- factory --------------------------- */

/** 宿主传进来的 require：只该解析 'react'，别的一律不碰（与旧实现同形）。 */
type HostRequire = (id: string) => unknown;

interface StudioModule {
  readonly inject: readonly string[];
  readonly __internals: typeof INTERNALS;
  apply(ctx: StudioContext): void;
}

/** factory(require) 的产物：绑宿主 React，然后把模块面交出去。 */
function createModule(require: HostRequire): StudioModule {
  bindReact(require('react'));
  return {inject: ['slots'], __internals: INTERNALS, apply};
}

/* --------------------------- artifact 自注册 --------------------------- */

interface ModuleLoaderHost {
  load(spec: { id: string; factory(require: HostRequire): unknown }): void;
}

declare global {
  interface Window { __ModuleLoader__: ModuleLoaderHost }
}

/**
 * 自注册：本文件被直接当作 client artifact 装载时（宿主契约那一条），由它自己声明。
 *
 * 生产产物走的是 build.mjs 的包裹：dist/client.js 顶层已经有同一条声明，
 * factory 里执行本文件时宿主 registry 里已经有 dsh-comfy-studio 这个 id。
 * 而 dsh-client-modules 的 register() 对同 id 第二次注册是硬失败：
 *   client-modules: duplicate factory registration for "…" (bundle executed twice without invalidate?)
 * （该包 src/client/system.ts 的 register()，172-175 行）。
 *
 * 所以这里以该条错误文本为唯一判据吞掉「已经被外层声明过」这一种；别的装载错误照旧抛出，
 * 不静默 —— 把真错误一起吞掉会让面板变成「加载成功但什么都不显示」。
 */
if (typeof window !== 'undefined' && window.__ModuleLoader__) {
  try {
    window.__ModuleLoader__.load({id: MODULE_ID, factory: createModule});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('duplicate factory registration')) throw error;
  }
}

/* --------------------------- 模块面 --------------------------- */

export const inject: readonly string[] = ['slots'];
export const __internals = INTERNALS;
export {apply};
export const loaderSpec = { id: MODULE_ID, factory: createModule };
export default {inject, __internals: INTERNALS, apply};

