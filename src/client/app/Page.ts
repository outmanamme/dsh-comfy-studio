/**
 * 面板主体（M4-B4）。逐字迁自 client.js 4640-7556（2918 行）。
 *
 * ── 三条硬约束（施工图 §6，改动前先读） ─────────────────────────────
 * R1 · hooks 顺序：本组件内有 122 个 hooks 调用（useState 72 / useRef 26 / useEffect 16 /
 *      useMemo 5 / useCallback 3，另有 1 个 useTheme）。React 只按调用序号匹配状态，
 *      任何一次「挪进子组件 / 挪进条件分支 / 调整相邻顺序」都会让后续状态静默错台，
 *      而且 tsc 抓不到。所以本文件里的 hook 行序 = 旧文件行序，一行不动；
 *      子组件（Layout/Tabs/Toast/Icon）一律只收 props，内部不出现任何 hook。
 * R2 · Ref 桥：4648-4819 那 25 个 useRef（wfRef / viewRef / selectedRef / nodesRef /
 *      saveRef / nameRef / libIdRef / modeRef / dragRef / undoRef / redoRef …）专供
 *      applyDrag(5711) / endDrag(5781) / onPortDown(5691) / nearestPort(5828) 读到「最新值」。
 *      改成 props 传当前值会退化成上一帧快照（连线吸附偏移、撤销丢栈），所以 ref 与它的
 *      读写点都留在本组件内，一个字都不外提。
 * R4 · slot 注册顺序在 entry（B5），本文件不碰。
 *
 * ── 本批动了哪里（只有三处，且都是「同形换位」） ─────────────────────
 *   1) return 的根节点 -> workspaceLayout({theme, header, main, bottom, overlays})：
 *      Layout.ts 里拼回 h('div', {className:'cfs', 'data-theme':...}, header, main, bottom, ...overlays)，
 *      节点类型、props、children 顺序与旧实现完全一致（overlays = 预览 / 图库预览 / 提示条）。
 *   2) 底部 tab 头 -> tabStrip(...)：同样是 4 个 h('button') + cfs-sp + 收起按钮。
 *   3) toast -> toastNode(...)：role / aria-live / 撤销按钮的 onClick 语义不变，
 *      清定时器与 setToast 仍在 Page 的闭包里（onAction 传进去）。
 *
 * 组件一律 .ts + h()：node 的 type-stripping 直接装载 .tsx 不行，parity 与 node --test
 * 都要能 import 本文件（施工图 §5 的装载方式）。
 */
import {
  h as hImpl,
  useState as useStateImpl,
  useEffect as useEffectImpl,
  useRef as useRefImpl,
  useMemo as useMemoImpl,
  useCallback as useCallbackImpl,
} from '../shared/react.ts';
import { useTheme } from '../shared/hooks/useTheme.ts';
import { api as apiImpl, panelTicket as panelTicketImpl } from '../shared/api.ts';
import { openMonitorStream as openMonitorStreamImpl } from '../shared/sse.ts';
import {
  BOTTOM_DEFAULT, BOTTOM_STORE_KEY, DEF_W, DETAIL_GRAPH_KEY, GALLERY_CANVAS_KEY, GALLERY_FOLD_KEY,
  JOB_ALL_FOLD_KEY, JOB_PAGE_SIZE, MIN_W, MONITOR_POLL_MS, RUN_LEGACY_NOTICE, RUN_LIST_LIMIT,
  SIDEBAR_DEFAULT, SIDEBAR_STORE_KEY,
} from '../shared/constants.ts';
import { isWidget } from '../shared/format.ts';
import { clampBottomHeight, clampSidebarWidth, readFlag, readSize, writeFlag, writeSize } from '../shared/persist.ts';
import { TYPE_COLOR } from '../features/graph/constants.ts';
import { JsonTextTree } from '../features/json-tree/JsonTextTree.ts';
import { hitsInBox, measure, portPoint } from '../features/graph/geometry.ts';
import { isEmptyGraph, layout, linkPath, nextId, normalize, normalizeGraphSafe, workflowForLibrary } from '../features/graph/model.ts';
import { canvasShortcutAllowed } from '../features/graph/drag.ts';
import { Inspector, dependsOn } from '../features/graph/Inspector.ts';
import { GraphBar } from '../features/graph/GraphBar.ts';
import { NodeCard } from '../features/graph/NodeCard.ts';
import { Palette } from '../features/graph/Palette.ts';
import { GalleryCell } from '../features/gallery/GalleryCell.ts';
import { GalleryGrid, GALLERY_GRID_WIDTH, columnsForWidth, renderGalleryGrid } from '../features/gallery/GalleryGrid.ts';
import { VIRTUAL_THRESHOLD } from '../features/gallery/useVirtual.ts';
import { GalleryPanel } from '../features/gallery/GalleryPanel.ts';
import {
  formatBytes, GALLERY_GROUP_KEY, GALLERY_LINK_KEY, GALLERY_LINK_LABEL, GALLERY_LINKS, GALLERY_PAGE_SIZE,
  GALLERY_RANGE_KEY, GALLERY_RANGE_LABEL, GALLERY_RANGES, GALLERY_SORT_KEY, GALLERY_SORT_LABEL, GALLERY_SORTS,
  GALLERY_SOURCE_KEY, GALLERY_SOURCE_LABEL, GALLERY_SOURCES, groupGalleryByTime,
} from '../features/gallery/model.ts';
/* label 表是字面量对象（没有 index signature），旧实现按 any 索引；这里补一层同义表。 */
const GALLERY_SOURCE_LABEL_ANY: {[key: string]: any} = GALLERY_SOURCE_LABEL;
const GALLERY_LINK_LABEL_ANY: {[key: string]: any} = GALLERY_LINK_LABEL;
const GALLERY_RANGE_LABEL_ANY: {[key: string]: any} = GALLERY_RANGE_LABEL;
const GALLERY_SORT_LABEL_ANY: {[key: string]: any} = GALLERY_SORT_LABEL;
import {
  filterRuns, flattenOutputs, formatDuration, legacyToRun, queueInfoBits, queueProgressText,
  queuePromptInfo, queueTextBrief, relativeTime, runSummaryLine, slotMediaOf, statusBadge,
} from '../features/jobs/model.ts';
import { runDetailSections } from '../features/jobs/runDetail.ts';
import { JobList, renderJobList } from '../features/jobs/JobList.ts';
import { DEFAULT_RECIPE_BY_KIND } from '../features/recipes/model.ts';
import { rememberRecipe } from '../features/recipes/defaults.ts';
import { baseWorkflowName, composeWorkflowFallback, recipeOutputLabel } from '../features/recipes/outputs.ts';
import {
  recipeDisplayName, recipeIsPinned, recipeParamsOf, recipePinHint, recipePinText, resolveBind, saveNotice,
  paramsFromBind,
} from '../features/recipes/bundle.ts';
import { pinRecipe, listRecipes } from '../features/recipes/endpoints.ts';
import { EMPTY_ATTRIBUTION, canvasLabel, normalizeAttribution, planSaveTarget } from '../features/recipes/save-plan.ts';
import { buildLibraryTree } from '../features/library/groups.ts';
import { readText, writeText } from '../features/creator/text.ts';
import { dragNodes, trackPointer } from './legacyDrag.ts';
import { bottomSplit, workspaceLayout } from './Layout.ts';
import { tabStrip } from './Tabs.ts';
import { toastNode } from './Toast.ts';

/* R1：调用点与旧文件同形（同名、同参数位置），只把类型放宽到 any。
   编译期松、运行期严：这几个 const 仍然是 shared/react.ts 转发出来的宿主那份 React，
   模块顶层没有调用任何 hook，所以不影响 Page 的 hook 序号。 */
const h: (type: any, props?: any, ...children: any[]) => any = hImpl as any;
const useState: <T = any>(init?: any) => [any, (next: any) => void] = useStateImpl as any;
const useEffect: (effect: () => any, deps?: readonly any[]) => void = useEffectImpl as any;
const useRef: <T = any>(value?: any) => {current: any} = useRefImpl as any;
const useMemo: <T = any>(factory: () => T, deps?: readonly any[]) => any = useMemoImpl as any;
const useCallback: <T = any>(callback: any, deps?: readonly any[]) => any = useCallbackImpl as any;
/* api 的返回值在旧实现里是无类型的 JSON（397 处 await 后直接取 data.nodes / data.items）。
   B0 的 api.ts 把它标成了 Promise<unknown>，这里收回成 any —— 只影响本文件的编译期，
   运行时仍是同一个 api（票据、401 重试、错误体透传都在 shared/api.ts 里）。 */
const api: (method: any, path: any, body?: any, retried?: any) => Promise<any> = apiImpl as any;

/* 旧实现里 workflow / nodes / 记录都是无类型 JSON，属性随手取。
   strict + lib.es2023 下 Object.entries(any) 推成 [string, unknown][]、Object.values(any) 推成 unknown[]，
   与旧运行期行为不符（那里拿到的就是 JSON 值）。这两个壳只做类型收窄，运行时逐个转发原生方法。 */
function entriesOf(source: any): Array<[string, any]> {
  return Object.entries(source) as Array<[string, any]>;
}

/* 归属快照（GET library/attribution）：每份配方属于哪条工作流、每个签名组的主条目。
   为什么是模块级变量而不是 useState：R1 把 Page 的 hook 构成锁死（77 个 useState / 26 个 useRef），
   多一个 hook 会让 m4b4-app 的构成断言红；而这份数据不参与渲染，只在 loadLibrary 时写、
   在保存与 Task 8 的库树里读，模块级就够。同一面板实例共享一份，不会串库。 */
let attributionCache: typeof EMPTY_ATTRIBUTION = EMPTY_ATTRIBUTION;

/* ------------------------------------------------------------------ */
/* M4-D4 · 虚拟滚动的两个接线点                                        */
/* ------------------------------------------------------------------ */

/**
 * 图库网格的列数：从 gallery.css 的 repeat(auto-fill, minmax(132px,1fr)) + gap:8px 推导。
 * 面板宽度是显式常量（GALLERY_GRID_WIDTH，560），换宽度就换列数，不靠猜。
 */
export const GALLERY_GRID_COLUMNS = columnsForWidth(GALLERY_GRID_WIDTH);

/**
 * 图库网格接线：小列表直接调用纯渲染器，大列表交给 GalleryGrid 的组件边界。
 *
 * 为什么分两条路：Page 的 123 个 hook 是静态判据（test/client/m4b4-app.test.mjs R1），
 * 而组件里的 useVirtual 是两条 hook。直接在 Page 体内调用组件会改变 hook 序列，
 * 折叠分组 / 切 tab 时调用次数还会跟着变 —— React 会按错位的序号配对状态。
 *   · 小列表是 parity / m4b4 逐节点对照覆盖的路径：直接调用纯渲染器，一个节点都不多；
 *   · 大列表本来就没有等价样本：用组件边界把滚动状态关进组件自己的 hook 槽。
 */
export function galleryGridNode(props: any) {
  const items = Array.isArray(props && props.items) ? props.items : [];
  if (items.length <= VIRTUAL_THRESHOLD) return renderGalleryGrid(props);
  return h(GalleryGrid, Object.assign({key: 'ggrid'}, props));
}

/**
 * 运行记录接线：renderItem 返回「这条运行要挂的节点数组」（运行行 + 展开中的详情块）。
 * 小列表由 renderJobList 摊平，结果与旧的 rows.flatMap(…) 逐节点相同（含外层数组的嵌套位置）；
 * 大列表换成 JobList 组件边界，只挂窗口内的运行。
 */
export function jobListNodes(items: any, renderItem: any, key?: any) {
  const rows = Array.isArray(items) ? items : [];
  if (rows.length <= VIRTUAL_THRESHOLD) return renderJobList({items: rows, renderItem});
  return h(JobList, {key: key === undefined ? 'rlist' : key, items: rows, renderItem});
}

export function Page() {
  // 主题：auto 跟随系统，dark / light 手动锁定；切换只改根节点 data-theme。
  const [themePref, themeResolved, cycleTheme] = useTheme();
  const [status, setStatus] = useState(undefined);
  const [nodes, setNodes] = useState({});
  // 画布当前承载的运行（从队列/记录载入时设置）：节点高亮、进度与产物都按它取。
  const [canvasRun, setCanvasRun] = useState(null);
  // 详情请求的序号：连点两条记录时，先发的那个回来得晚也不能覆盖后点的。
  const detailSeqRef = useRef(0);

  // 画布承载的运行跑完后，monitor 会转 idle（运行态的 live 产物随之消失），
  // 这里补拉一次落盘记录，把 record.outputs 接上——节点产物不该跑完就没了。
  const canvasPollId = canvasRun && typeof canvasRun.promptId === 'string' ? canvasRun.promptId : '';
  // 注意：从队列/记录载入运行中的任务时 record 已经存在（status=queued、outputs 为空），
  // 所以判据必须是「有没有产物」，不是「有没有 record」——否则补拉永远不会启动。
  const canvasHasOutputs = Boolean(canvasRun && canvasRun.record
    && canvasRun.record.outputs !== null && typeof canvasRun.record.outputs === 'object'
    && Object.keys(canvasRun.record.outputs).length > 0);
  useEffect(() => {
    if (canvasPollId === '' || canvasHasOutputs) return undefined;
    let alive = true;
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      try {
        const data = await api('GET', 'run?id=' + encodeURIComponent(canvasPollId));
        if (!alive) return;
        if (data && typeof data === 'object' && Object.keys(data.outputs || {}).length > 0) {
          setCanvasRun((prev: any) => (prev && prev.promptId === canvasPollId ? {...prev, record: data} : prev));
          clearInterval(timer);
        }
      } catch { /* 还没落盘：下一轮再试 */ }
      if (tries >= 100) clearInterval(timer);
    }, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [canvasPollId, canvasHasOutputs]);
  const [workflow, setWorkflow] = useState({});
  const [name, setName] = useState('未命名工作流');
  // 创作台已下线，模式恒为工作流：GraphBar（含「运行」）只在 graph 模式渲染，
  // 初值若还是 'create'，首屏就没有运行入口。
  const [mode, setMode] = useState('graph');
  const [libId, setLibId] = useState(undefined);
  const [selected, setSelected] = useState([]);
  const [view, setView] = useState({x: 40, y: 24, k: 0.95});
  const [pending, setPending] = useState(null);
  const [queue, setQueue] = useState({running: [], pending: []});
  // 监控快照（GET monitor）：有任务在跑时顶栏显示「3/6 步 45% · VRAM 11.9G · RAM 31.2G」。
  const [live, setLive] = useState(undefined);
  const [jobs, setJobs] = useState([]);
  const [library, setLibrary] = useState([]);
  const [templates, setTemplates] = useState([]);
  // 配方也在同一个面板里列出来（创作台左栏太深，找配方时没人会想到去那儿）。
  const [recipeList, setRecipeList] = useState([]);
  // 两级：base 工作流 → 它下面的配方（host 的 GET recipes.groups）。
  const [recipeGroups, setRecipeGroups] = useState([]);
  // 统一工作流清单（模板 / 库 / 配方 base）：配方挂在各自的 signature 下面。
  const [workflowList, setWorkflowList] = useState([]);
  const [openGroups, setOpenGroups] = useState({});
  // 点配方要让创作台重新挂载一次，才会按「上次选择的配方」重新选中。
  const [creatorNonce, setCreatorNonce] = useState(0);
  // 库/模板/配方现在一共上百项，没搜索框找不动。
  const [libQuery, setLibQuery] = useState('');
  const [tab, setTab] = useState('queue');

  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState('');
  const [panning, setPanning] = useState(false);
  const [showBottom, setShowBottom] = useState(true);
  const [marquee, setMarquee] = useState(null);
  const [gallery, setGallery] = useState([]);
  const [galleryKind, setGalleryKind] = useState('all');
  const [gallerySel, setGallerySel] = useState('');
  const [galleryBusy, setGalleryBusy] = useState(false);
  // 首次加载 / 刷新 / 失败三态分开：刷新时不清空已有内容（清空会让整张网格闪一下）。
  const [galleryError, setGalleryError] = useState('');
  const [galleryLoaded, setGalleryLoaded] = useState(false);
  // UX pass：图库搜索 / 抽屉折叠 + 两条可拖拽面板尺寸。尺寸与折叠都从 localStorage
  // 恢复，缺值 / 坏值一律退回默认值（readSize / clamp* 负责兜底）。
  // 输入值立即响应、过滤值滞后 120ms（打字不卡）；两者不同就是「正在筛」。
  const [galleryQueryInput, setGalleryQueryInput] = useState('');
  const [galleryQuery, setGalleryQuery] = useState('');
  const [galleryFolded, setGalleryFolded] = useState(() => readFlag(GALLERY_FOLD_KEY, false));
  // 图库分类/排序/分页：排序、时间范围、来源、分组都持久化（readText/readFlag 兜底坏值），
  // 分页与运行记录同风格（页码 + 每页条数）：每次进来从头显示 60 条。
  const [gallerySort, setGallerySort] = useState(() => {
    const stored = readText(GALLERY_SORT_KEY, 'new');
    return GALLERY_SORTS.includes(stored) ? stored : 'new';
  });
  const [galleryRange, setGalleryRange] = useState(() => {
    const stored = readText(GALLERY_RANGE_KEY, 'all');
    return GALLERY_RANGES.includes(stored) ? stored : 'all';
  });
  const [gallerySource, setGallerySource] = useState(() => {
    const stored = readText(GALLERY_SOURCE_KEY, 'all');
    return GALLERY_SOURCES.includes(stored) ? stored : 'all';
  });
  const [galleryLink, setGalleryLink] = useState(() => {
    const stored = readText(GALLERY_LINK_KEY, 'all');
    return GALLERY_LINKS.includes(stored) ? stored : 'all';
  });
  const [galleryGroup, setGalleryGroup] = useState(() => readFlag(GALLERY_GROUP_KEY, false));
  // 分页状态全部来自服务端：page / pages / total / facets 都由 GET gallery 返回。
  const [galleryPageIndex, setGalleryPageIndex] = useState(1);
  const [galleryPages, setGalleryPages] = useState(1);
  const [galleryTotal, setGalleryTotal] = useState(0);
  const [galleryTotalAll, setGalleryTotalAll] = useState(0);
  const [galleryPageSize, setGalleryPageSize] = useState(GALLERY_PAGE_SIZE);
  // 选择模式：只有点了工具条上的「全选」才进来。进来后格子才长勾选框、整格点击只切选中。
  const [gallerySelectMode, setGallerySelectMode] = useState(false);
  const [galleryFacets, setGalleryFacets] = useState({
    kindCount: {all: 0, image: 0, video: 0},
    sourceCount: {all: 0, recipe: 0, canvas: 0, nometa: 0},
    rangeCount: {all: 0, today: 0, '7d': 0, '30d': 0},
    linkCount: {all: 0, linked: 0, unlinked: 0},
  });
  // 手动刷新 / 删除后补位：递增它就会重跑同一次请求。
  const [galleryReloadToken, setGalleryReloadToken] = useState(0);
  const galleryReqSeq = useRef(0);
  // 来源/时间/分组这些「低频筛选」收进抽屉，主行只留类型、搜索、排序、刷新。
  const [galleryFilterOpen, setGalleryFilterOpen] = useState(false);
  const [galleryView, setGalleryView] = useState(null);
  // jsonText 输入的浮层编辑器（regions_data / caption_json 这类）：节点卡片里只留摘要。
  const [jsonEdit, setJsonEdit] = useState(null);
  // 保存浮层：「存为工作流（整张图带参数）」还是「存为配方（绑到它上面再预置参数）」。
  const [saveDialog, setSaveDialog] = useState(null);
  // 画布当前承载的配方（从配方载入时记住）。保存浮层的默认动作是「写回这一份」，
  // 而不是按画布名再新建一条：配方的 id 由 kind+name 派生，名字一变就是另一份配方，
  // 所以覆盖保存必须沿用原 name，改名属于「保存为新的配方」。
  const [canvasRecipe, setCanvasRecipe] = useState<any>(null);
  // image 类输入的两个入口：图库选择浮层 / 本机上传目标字段。
  const [imagePick, setImagePick] = useState(null);
  const [uploadTarget, setUploadTarget] = useState(null);
  // 批量删除：选择模式 + 已勾选的产物（按 file 绝对路径去重，画布产物与 DSH 产物不会撞）。
  const [galleryChecked, setGalleryChecked] = useState([]);
  // Shift 连选的锚点（file）：不参与渲染，放 ref。
  const galleryAnchorRef = useRef('');
  // 待执行的删除：file → {timer, item, index}。乐观移除 + 5 秒撤销窗口。
  const galleryTrashRef = useRef(new Map());
  // 反查结果按 file 缓存：关掉详情再点回来不用重复请求。
  const [galleryRecovery, setGalleryRecovery] = useState({});
  const [galleryRecovering, setGalleryRecovering] = useState(false);
  // 预览浮窗的拖动位置：null = 居中；拖动过就记住视口坐标，避免挡住 DSH 的其它区域。
  const [galleryViewPos, setGalleryViewPos] = useState(null);
  const gvDragRef = useRef(null);
  // 预览浮层的焦点管理：容器（做焦点陷阱）、打开它的元素（关闭后还原焦点）。
  const galleryViewBoxRef = useRef(null);
  const galleryViewReturnRef = useRef(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => clampSidebarWidth(readSize(SIDEBAR_STORE_KEY, SIDEBAR_DEFAULT)));
  const [bottomHeight, setBottomHeight] = useState(() => clampBottomHeight(readSize(BOTTOM_STORE_KEY, BOTTOM_DEFAULT)));
  const [prefill, setPrefill] = useState(null);
  const [defaultsReq, setDefaultsReq] = useState(null);
  // Task 10：任务记录的搜索 / 分页 / 两组折叠；图库的「包含画布产物」开关。
  // 折叠与开关都从 localStorage 恢复，缺值 / 坏值退回「展开 / 关」（readFlag 兜底）。
  const [jobQuery, setJobQuery] = useState('');
  // 运行记录改成真分页（与图库同一套翻页手感）：页码从 1 起，每页条数可调。
  const [runPageIndex, setRunPageIndex] = useState(1);
  const [runPageSize, setRunPageSize] = useState(JOB_PAGE_SIZE);
  const [jobAllFolded, setJobAllFolded] = useState(() => readFlag(JOB_ALL_FOLD_KEY, false));

  const [galleryCanvas, setGalleryCanvas] = useState(() => readFlag(GALLERY_CANVAS_KEY, false));
  // Task 15：运行记录列表（GET runs）+ 运行详情（GET run，只读持久化记录）。

  const [runs, setRuns] = useState([]);
  const [runsLegacy, setRunsLegacy] = useState(false);
  const [runSel, setRunSel] = useState('');
  const [runDetail, setRunDetail] = useState(null);
  const [runDetailBusy, setRunDetailBusy] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);
  // 详情区默认看图；选择记在 localStorage，别每次打开都重置。
  const [detailGraph, setDetailGraph] = useState(() => readFlag(DETAIL_GRAPH_KEY, true));
  const [preview, setPreview] = useState(null);

  const canvasRef = useRef(null);
  const wfRef = useRef({});
  const viewRef = useRef(view);
  const selectedRef = useRef(selected);
  const nodesRef = useRef(nodes);
  const undoRef = useRef([]);
  const redoRef = useRef([]);
  const dragRef = useRef(null);
  const clipRef = useRef(null);
  const fileRef = useRef(null);
  const toastTimer = useRef(0);
  // toast 的最新值放 ref：撤销按钮的回调用它取当前动作，不必把 notify 包进依赖。
  const toastRef = useRef(null);
  const toastSeq = useRef(0);
  const valueTimer = useRef(0);
  const saveRef = useRef(() => {});
  const nameRef = useRef(name);
  const libIdRef = useRef(libId);
  const modeRef = useRef(mode);

  wfRef.current = workflow;
  viewRef.current = view;
  selectedRef.current = selected;
  nodesRef.current = nodes;
  nameRef.current = name;
  libIdRef.current = libId;
  modeRef.current = mode;

  /* 画布绑定工作流的统一写口：state 供渲染，ref 供同一帧内的连续保存读到最新值。
     集中在这里而不是每次保存各自摸 libIdRef —— R2 对 ref 引用次数有逐项白名单，
     散落的写入点会让那条断言红；helper 仍在 Page 体内，ref 桥没有搬家。 */
  function boundLibId() { return libIdRef.current; }
  function setBoundLibId(next?: any) { libIdRef.current = next; setLibId(next); }

  /* ------------------- 面板尺寸拖拽（侧栏 / 底部面板） ------------------- */

  /**
   * 侧栏宽度：按下时记起点，move 里按 dx 夹到 160–520，松手才写 localStorage。
   * 双击复位 220。画布模式（graph）有自己的左右栏，不读这个值。
   */
  function onSidebarDrag(event?: any) {
    if (!event || event.button !== 0) return;
    event.stopPropagation();
    const startX = event.clientX;
    const base = sidebarWidth;
    let live = base;
    trackPointer(event, (move: any) => {
      live = clampSidebarWidth(base + (move.clientX - startX));
      setSidebarWidth(live);
    }, () => writeSize(SIDEBAR_STORE_KEY, live));
  }

  function resetSidebarWidth() {
    setSidebarWidth(SIDEBAR_DEFAULT);
    writeSize(SIDEBAR_STORE_KEY, SIDEBAR_DEFAULT);
  }

  /**
   * 底部面板高度：往上拖变高，夹到 100–560，双击复位 180。
   * 只存高度，不碰「收起/展开」——展开状态另有 setShowBottom 管。
   */
  function onBottomDrag(event?: any) {
    if (!event || event.button !== 0) return;
    event.stopPropagation();
    const startY = event.clientY;
    const base = bottomHeight;
    let live = base;
    trackPointer(event, (move: any) => {
      live = clampBottomHeight(base + (startY - move.clientY));
      setBottomHeight(live);
    }, () => writeSize(BOTTOM_STORE_KEY, live));
  }

  function resetBottomHeight() {
    setBottomHeight(BOTTOM_DEFAULT);
    writeSize(BOTTOM_STORE_KEY, BOTTOM_DEFAULT);
  }

  /**
   * 提示条。action 给一个按钮（删除后的「撤销」），停留时长跟着撤销窗口走；
   * 没有 action 时仍是 3 秒（错误 7 秒）。带自增 id：同一条文案连点两次也重新计时。
   */
  function notify(message?: any, kind?: any, action?: any) {
    clearTimeout(toastTimer.current);
    toastRef.current = {
      id: (toastSeq.current += 1),
      message,
      kind: action === undefined ? (kind || 'ok') : 'undo',
      ...(action === undefined ? {} : {action}),
    };
    setToast(toastRef.current);
    toastTimer.current = setTimeout(() => setToast(null), action === undefined ? (kind === 'err' ? 7000 : 3000) : 5200);
  }

  useEffect(() => () => {
    clearTimeout(toastTimer.current);
    clearTimeout(valueTimer.current);
    // 还没到点的删除要在卸载前立刻提交：删除意图已经表达过，不能因为切面板就悄悄取消。
    const batches = new Set();
    for (const entry of galleryTrashRef.current.values()) batches.add(entry.batchId);
    for (const batchId of batches) void commitGalleryDelete(batchId);
  }, []);

  function pushUndo() {
    // 连选中态一起存：撤销后还能接着对同一批节点操作。
    undoRef.current.push(JSON.stringify({wf: wfRef.current, sel: selectedRef.current}));
    if (undoRef.current.length > 80) undoRef.current.shift();
    redoRef.current = [];
  }

  function applySnapshot(text?: any) {
    const snapshot = JSON.parse(text);
    const restored = snapshot && snapshot.wf ? snapshot.wf : snapshot;
    const selection = snapshot && Array.isArray(snapshot.sel) ? snapshot.sel : [];
    setWorkflow(restored);
    setSelected(selection.filter((id: any) => restored[id] !== undefined));
    // 撤销/重做换的也是另一张图：运行态一起清掉。
    setCanvasRun(null);
  }

  function undo() {
    // 参数编辑的 700ms 合并窗口必须一起关掉，否则接下来的编辑不会入栈。
    clearTimeout(valueTimer.current);
    valueTimer.current = 0;
    const text = undoRef.current.pop();
    if (text === undefined) return;
    redoRef.current.push(JSON.stringify({wf: wfRef.current, sel: selectedRef.current}));
    applySnapshot(text);
  }

  function redo() {
    clearTimeout(valueTimer.current);
    valueTimer.current = 0;
    const text = redoRef.current.pop();
    if (text === undefined) return;
    undoRef.current.push(JSON.stringify({wf: wfRef.current, sel: selectedRef.current}));
    applySnapshot(text);
  }

  /* ------------------------- data loading ------------------------- */

  async function loadStatus(refresh?: any) {
    try {
      const data = await api('GET', 'status' + (refresh ? '?refresh=1' : ''));
      setStatus(data);
      return data;
    } catch (error: any) {
      setStatus({online: false, hint: error.message});
      return undefined;
    }
  }

  async function loadNodes(refresh?: any) {
    try {
      const data = await api('GET', 'nodes' + (refresh ? '?refresh=1' : ''));
      setNodes(data.nodes || {});
      if (!data.online) notify('节点库为空：ComfyUI 未运行', 'err');
    } catch (error: any) {
      notify('拉取节点库失败：' + error.message, 'err');
    }
  }

  async function loadQueue() {
    try {
      const data = await api('GET', 'queue');
      setQueue({running: data.running || [], pending: data.pending || []});
    } catch { /* offline is fine */ }
  }

  /** 老接口 GET jobs：只在 runs 一条都没有时兜底（新运行都带完整记录）。 */
  async function loadJobs() {
    try {
      const data = await api('GET', 'jobs');
      const items = data && Array.isArray(data.items) ? data.items : [];
      setJobs(items);
      setRuns(items.map((job: any) => legacyToRun(job)).filter(Boolean));
      setRunsLegacy(items.length > 0);
      return items;
    } catch {
      return [];
    }
  }

  /** 运行记录列表：GET runs（轻量：没有 workflow / outputs）；空则回退老 jobs。 */
  async function loadRuns() {
    try {
      const data = await api('GET', 'runs?limit=' + RUN_LIST_LIMIT);
      const items = data && Array.isArray(data.items) ? data.items : [];
      if (items.length > 0) {
        setRuns(items);
        setRunsLegacy(false);
        return;
      }
      await loadJobs();
    } catch {
      await loadJobs();
    }
  }

  /**
   * 删一条运行记录（POST runs/delete）：服务端会先 cancel、再清 tombstone 清单里的产物、
   * 最后删记录。确认框把后果说清楚，删完同步刷新图库（产物已经不在盘上了）。
   */
  async function deleteRunRecord(pid?: any) {
    const id = String(pid === undefined || pid === null ? '' : pid);
    if (id === '') return;
    const ask = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm('删除这条任务记录？\n\n它名下的所有产物（含中间产物）会一起删除；\n7 天内可以在图库的回收站里找回。')
      : true;
    if (!ask) return;
    try {
      const result = await api('POST', 'runs/delete', {id});
      const count = result && Array.isArray(result.deletedOutputs) ? result.deletedOutputs.length : 0;
      notify('已删除记录，并清掉 ' + count + ' 个产物');
      setRunSel('');
      setRunDetail(null);
      await loadRuns();
      setGalleryReloadToken((n: any) => n + 1);
    } catch (error: any) {
      notify('删除失败：' + (error && error.message ? error.message : String(error)), 'err');
    }
  }

  /**
   * 运行详情：GET run?id= —— 只读服务端持久化的那条记录，不碰 ComfyUI 的 live /history。
   * quiet=true 用于「运行中」的刷新：不清屏，失败了也保留上一份记录。
   */
  async function loadRunDetail(promptId?: any, quiet?: any) {
    const id = String(promptId === undefined || promptId === null ? '' : promptId);
    if (id === '') return;
    setRunSel(id);
    setDetailExpanded(false);
    if (quiet !== true) setRunDetail({phase: 'loading', promptId: id, record: null, error: ''});
    setRunDetailBusy(true);
    const seq = ++detailSeqRef.current;
    try {
      const data = await api('GET', 'run?id=' + encodeURIComponent(id));
      if (seq !== detailSeqRef.current) return undefined;   // 期间又点了别的记录
      setRunDetail({phase: 'ready', promptId: id, record: data, error: ''});
      return data;
    } catch (error: any) {
      if (seq !== detailSeqRef.current) return undefined;
      // 刷新失败不清屏：还在用上一次读到的记录，只提醒一句。
      if (quiet === true) notify('刷新失败（先看上一次读到的记录）：' + error.message, 'err');
      else setRunDetail({phase: 'error', promptId: id, record: null, error: error.message});
    } finally {
      setRunDetailBusy(false);
    }
  }

  /** 头部 promptId：点一下就复制（拿不到剪贴板就把整串交给用户自己选）。 */
  function copyPromptId(promptId?: any) {
    const text = String(promptId === undefined || promptId === null ? '' : promptId);
    if (text === '') return;
    const clip = typeof navigator !== 'undefined' && navigator.clipboard ? navigator.clipboard : null;
    if (clip && typeof clip.writeText === 'function') {
      clip.writeText(text)
        .then(() => notify('已复制 promptId ' + text))
        .catch(() => notify('复制失败，手动选中即可：' + text, 'err'));
      return;
    }
    notify('这个环境不允许自动复制，手动选中即可：' + text, 'err');
  }

  /**
   * 图库：GET gallery?limit=200&kind=&canvas=1 → 网格。kind 为空表示「全部」。
   * canvas 不传就沿用面板上的开关状态；只有开关打开才追加画布产物（默认关，行为不变）。
   */
  /**
   * 拉当前页。筛选 / 排序 / 分页全部拼进查询串交给服务端——前端不再对整库做过滤排序。
   * 请求序号防竞态：连点筛选时先发的请求回来晚了，也不能覆盖后点的结果。
   */
  async function loadGallery(options: any = {}) {
    // 有待删批次就先落盘：撤销窗口里服务端还没删，直接请求会把它们又拉回来。
    if (galleryTrashRef.current.size > 0) await flushPendingGalleryDeletes();
    const seq = (galleryReqSeq.current += 1);
    const query = [
      'page=' + encodeURIComponent(String(galleryPageIndex)),
      'limit=' + encodeURIComponent(String(galleryPageSize)),
      // 「全部」按老约定不发这个参数：空 = 全部，后端不会因为收到 all 而挑刺。
      ...(galleryKind === 'all' ? [] : ['kind=' + encodeURIComponent(galleryKind)]),
      'source=' + encodeURIComponent(gallerySource),
      ...(galleryLink === 'all' ? [] : ['link=' + encodeURIComponent(galleryLink)]),
      'range=' + encodeURIComponent(galleryRange),
      'sort=' + encodeURIComponent(gallerySort),
      ...(galleryQuery.trim() === '' ? [] : ['q=' + encodeURIComponent(galleryQuery.trim())]),
      ...(galleryCanvas ? ['canvas=1'] : []),
      ...(options.fresh === true ? ['fresh=1'] : []),
    ].join('&');
    setGalleryBusy(true);
    setGalleryError('');
    try {
      const data = await api('GET', 'gallery?' + query);
      if (seq !== galleryReqSeq.current) return;
      setGallery(data && Array.isArray(data.items) ? data.items : []);
      setGalleryPages(Number.isFinite(data && data.pages) ? data.pages : 1);
      setGalleryTotal(Number.isFinite(data && data.total) ? data.total : 0);
      setGalleryTotalAll(Number.isFinite(data && data.totalAll) ? data.totalAll : 0);
      if (data && data.facets && typeof data.facets === 'object') setGalleryFacets(data.facets);
      // 服务端会把越界页夹回最后一页：本地页码跟着走，否则「下一页」会一直请求同一个值。
      if (Number.isFinite(data && data.page) && data.page !== galleryPageIndex) setGalleryPageIndex(data.page);
      setGalleryLoaded(true);
    } catch (error: any) {
      // 失败不再只弹一条会消失的 toast：错误留在网格位置，并给重试。
      if (seq === galleryReqSeq.current) setGalleryError(error && error.message ? error.message : String(error));
    } finally {
      if (seq === galleryReqSeq.current) setGalleryBusy(false);
    }
  }

  // 任何筛选 / 排序 / 页码 / 每页条数变化，以及手动刷新，都只走这一处请求。
  useEffect(() => {
    void loadGallery();
  }, [galleryPageIndex, galleryPageSize, galleryKind, gallerySource, galleryLink, galleryRange,
    gallerySort, galleryQuery, galleryCanvas, galleryReloadToken]);

  /**
   * 回填参数：把侧车里的 params 按配方的 bind 写进对应节点的 inputs，再载入画布。
   * 只回填标量（字符串/数字/布尔）——数组/对象（loras、参考图等）原样写在节点里才安全，
   * 硬塞会把图写坏；跳过的数量会在提示里说清楚，不假装全量恢复。
   */
  async function applyRecipeParams(recipeId?: any, params?: any) {
    const id = String(recipeId === undefined || recipeId === null ? '' : recipeId).trim();
    if (id === '') return false;
    try {
      const data = await api('POST', 'recipe', {id});
      if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份配方没有节点图');
      const workflow = JSON.parse(JSON.stringify(data.workflow));
      const bind = data.bind !== null && typeof data.bind === 'object' ? data.bind : {};
      const source = params !== null && typeof params === 'object' ? params : {};
      let applied = 0;
      let skipped = 0;
      for (const [key, target] of entriesOf(bind)) {
        if (!Object.hasOwn(source, key)) continue;
        const value = source[key];
        if (value === null || typeof value === 'object') { skipped += 1; continue; }
        const ref = typeof target === 'string' ? target.split('.') : [];
        if (ref.length !== 2) { skipped += 1; continue; }
        const node = workflow[ref[0]];
        if (!node || node.inputs === null || typeof node.inputs !== 'object') { skipped += 1; continue; }
        node.inputs[ref[1]] = value;
        applied += 1;
      }
      const label = canvasLabel(data);
      const ok = openWorkflowOnCanvas(workflow, label);
      if (ok) {
        const recipe = {
          id: String(data.id || id),
          kind: String(data.kind || 'image'),
          name: String(data.name || ''),
          label: String(label),
          // 工作流级 bind 跟着画布走：保存时要用它把参数读回来（saveAsRecipe 的 params），
          // 丢掉它就只能退回「节点id.输入名」这种不可读的参数名。
          bind: data.bind !== null && typeof data.bind === 'object' ? data.bind : {},
          pinned: data.pinned === true,
          // 产物类型随画布记下来：另存为参数束时直接沿用，不靠 kind 猜。
          output: data.output !== null && typeof data.output === 'object' ? data.output : null,
          // 束原文的 workflowId 是权威归属（Ruling 26）；整库快照更弱，只作历史束兜底。
          workflowId: String(data.workflowId || ''),
        };
        setCanvasRecipe(recipe);
        // openWorkflowOnCanvas 换图时会清空 libId（换图即脱钩），这里按归属把绑定恢复回来：
        // 不恢复的话保存时 workflowId 为空，newWorkflow() 就会造一条「X · 配方 · 工作流」。
        const target = planSaveTarget({
          canvasRecipe: recipe, libId: undefined, attribution: attributionCache, libraryName: nameIndex(),
        });
        setBoundLibId(target.workflowId);
        setShowBottom(false);
        notify('已载入配方「' + label + '」：回填 ' + applied + ' 个参数'
          + (skipped > 0 ? '，' + skipped + ' 个结构化参数请在该节点上确认' : ''));
      }
      return ok;
    } catch (error: any) {
      notify('回填参数失败：' + error.message, 'err');
      return false;
    }
  }

  /** 「用这些参数再生成」：侧车的 {recipe, params} → 回填到节点 → 载入画布。 */
  function reuseParams(item?: any) {
    const meta = item && item.meta;
    if (!meta || typeof meta !== 'object') {
      notify('这条产物没有参数侧车（.meta/' + String(item && item.taskId) + '.json），无法回填', 'err');
      return;
    }
    if (typeof meta.recipe !== 'string' || meta.recipe === '') {
      notify('侧车没记录配方 id，无法回填', 'err');
      return;
    }
    applyRecipeParams(meta.recipe, meta.params);
  }

  /**
   * 「复用工作流」：图库产物 → 它关联的运行记录 → 节点图 → 画布。
   * 记录在且 workflow 非空就直接载入（这是最短的一条链路）；
   * 记录缺失、被旧版本精简、或产物根本不是这次运行产出的，回退到反查（运行记录 → PNG 内嵌 prompt → 侧车）。
   */
  async function reuseGalleryWorkflow(item?: any) {
    const taskId = String((item && item.taskId) || '').trim();
    if (taskId === '') {
      notify('这条产物没有关联的运行记录，无法复用工作流', 'err');
      return;
    }
    try {
      const record = await api('GET', 'run?id=' + encodeURIComponent(taskId));
      const workflow = record && record.workflow;
      if (workflow !== null && typeof workflow === 'object' && Object.keys(workflow).length > 0) {
        const ok = openWorkflowOnCanvas(workflow, '复用 ' + taskId.slice(0, 8), {promptId: taskId, record});
        if (ok) {
          closeGalleryView();
          setShowBottom(false);
          notify('已把运行记录 ' + taskId.slice(0, 8) + ' 的节点图载入画布');
          return;
        }
        notify('运行记录里的节点图没有可用节点，改用反查', 'err');
      } else {
        notify('运行记录 ' + taskId.slice(0, 8) + ' 没有节点图（可能被旧版本精简），改用反查');
      }
    } catch (error: any) {
      notify('没有关联的运行记录（' + String((error && error.message) || error) + '），改用反查');
    }
    await recoverGalleryItem(item);
    // 反查成功或失败都把预览收掉：点「复用工作流」的人下一步要看的是画布，不是这张图。
    closeGalleryView();
  }

  /** 打开大图/播放器预览：底部详情与预览浮层共享同一个选中态，两处永远一致。 */
  /**
   * 删除 = 乐观移除 + 5 秒撤销窗口，不再先弹 window.confirm：
   * 1) 格子立刻从网格消失（连续删几张，不必每张点一次确认）；
   * 2) 提示条上给「撤销」，5 秒内点了就按原索引放回来；
   * 3) 窗口结束才真正发请求；失败（含批量的部分失败）原位还原并说明原因。
   * 删除后也不再整表重载——网格不闪、滚动位置不动、预览不无故关闭。
   */
  const GALLERY_UNDO_MS = 5000;

  function galleryBaseName(file?: any) {
    return String(file || '').split(/[\\/]/).pop() || '';
  }

  /** 按记录下来的原索引插回：同时撤销多条也不会错位。 */
  function galleryRestore(entries?: any) {
    if (entries.length === 0) return;
    setGallery((prev: any) => {
      const next = prev.slice();
      for (const entry of entries.slice().sort((a: any, b: any) => a.index - b.index)) {
        // 跨页占位没有本地条目（index<0），插回去只会在本页多出一格假数据。
        if (entry.extra === true || entry.index < 0) continue;
        if (next.includes(entry.item)) continue;
        next.splice(Math.min(entry.index, next.length), 0, entry.item);
      }
      return next;
    });
  }

  /** 立即结算所有待删批次（翻页、筛选、刷新之前调用）。 */
  async function flushPendingGalleryDeletes() {
    const batches = new Set();
    for (const entry of galleryTrashRef.current.values()) batches.add(entry.batchId);
    for (const batchId of batches) await commitGalleryDelete(batchId);
  }

  async function commitGalleryDelete(batchId?: any) {
    const entries = [];
    for (const [file, entry] of [...galleryTrashRef.current]) {
      if (entry.batchId !== batchId) continue;
      clearTimeout(entry.timer);
      galleryTrashRef.current.delete(file);
      entries.push({...entry, file});
    }
    if (entries.length === 0) return;
    try {
      if (entries.length === 1) {
        const data = await api('POST', 'gallery/delete', {file: entries[0].file, taskId: entries[0].item.taskId});
        if (data && data.ok === false) throw new Error(String(data.error || '后端拒绝删除'));
        setGalleryReloadToken((token: any) => token + 1);
        return;
      }
      const data = await api('POST', 'gallery/delete', {
        files: entries.map((entry: any) => ({file: entry.file, taskId: entry.item.taskId})),
      });
      const failed = Array.isArray(data && data.failed) ? data.failed : [];
      const gone = new Set(Array.isArray(data && data.deleted) ? data.deleted : []);
      const keep = entries.filter((entry: any) => !gone.has(entry.file)
        || failed.some((item: any) => item && item.file === entry.file));
      if (keep.length > 0) {
        setGalleryTotal((prev: any) => prev + keep.length);
        setGalleryReloadToken((token: any) => token + 1);
        const first = failed[0];
        notify('有 ' + keep.length + ' 条没删掉，已还原'
          + (first ? '：' + String(first.error || '未知原因') : ''), 'err');
      } else {
        // 全删成功：本页少了几条，服务端 offset 已经变了，重拉一页把尾部补上。
        setGalleryReloadToken((token: any) => token + 1);
      }
    } catch (error: any) {
      // 失败：总数加回来，列表重拉。不插回数组——这 5 秒里可能已经翻页/换筛选，插错页更糟。
      setGalleryTotal((prev: any) => prev + entries.length);
      setGalleryReloadToken((token: any) => token + 1);
      notify('删除失败，已还原：' + (error && error.message ? error.message : String(error)), 'err');
    }
  }

  /**
   * 删除入口（单条与批量共用一条路径）。
   * 单条与批量的差别只在提示文案：批量说「N 条」，单条说文件名。
   */
  function removeGalleryItems(items?: any, extraFiles?: any) {
    const list = (Array.isArray(items) ? items : [])
      .filter((item: any) => item && typeof item.file === 'string' && item.file !== '');
    // 勾选是按 file 记的，切页后仍然保留：这些不在本页的也要一起删，
    // 否则「删除 5 条」实际只删本页那 2 条。后端能按 file 反推 taskId 连带删侧车。
    const extras = (Array.isArray(extraFiles) ? extraFiles : [])
      .filter((file: any) => typeof file === 'string' && file !== '');
    const count = list.length + extras.length;
    if (count === 0) { notify('没有可删除的产物', 'err'); return; }
    const batchId = 'del-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const files = new Set([...list.map((item: any) => item.file), ...extras]);
    const indexOf = new Map();
    for (const [index, item] of gallery.entries()) indexOf.set(item.file, index);

    // 界面先响应：网格立即少掉这几格，勾选与选中态一起收敛。
    setGallery((prev: any) => prev.filter((item: any) => !files.has(item.file)));
    setGalleryChecked((prev: any) => prev.filter((file: any) => !files.has(file)));
    if (galleryPick !== undefined && files.has(String(galleryPick.file || ''))) setGallerySel('');
    // 正在预览的这条被删：切到它位置上的下一张（没有就上一张），不要粗暴关窗。
    if (galleryView !== null && files.has(String(galleryView.file || ''))) {
      const at = galleryVisible.findIndex((item: any) => item.file === galleryView.file);
      const next = at >= 0 ? (galleryVisible[at + 1] || galleryVisible[at - 1]) : undefined;
      if (next) { setGalleryView(next); setGallerySel(next.taskId); } else { closeGalleryView(); }
    }

    // 总数跟着减：分页条马上显示「共 N 项」的正确值。
    setGalleryTotal((prev: any) => Math.max(0, prev - count));
    // 本页被删空：有上一页就退一页；还在第一页但后面有页，就重新拉一页补位。
    const remaining = galleryPage.length - list.length;
    if (remaining <= 0 && galleryPageIndex > 1) {
      setGalleryPageIndex(galleryPageIndex - 1);
    } else if (remaining <= 0 && galleryPageIndex === 1 && galleryPages > 1) {
      setGalleryReloadToken((token: any) => token + 1);
    }
    const armTimer = (file: any, entry: any) => {
      // 同一个文件再次进入待删（撤销后又删一次）：旧 timer 必须清掉，否则会提前提交。
      const previous = galleryTrashRef.current.get(file);
      if (previous !== undefined) clearTimeout(previous.timer);
      galleryTrashRef.current.set(file, {
        ...entry,
        batchId,
        timer: setTimeout(() => { void commitGalleryDelete(batchId); }, GALLERY_UNDO_MS),
      });
    };
    for (const item of list) {
      armTimer(item.file, {item, index: indexOf.get(item.file) ?? 0});
    }
    for (const file of extras) {
      // 占位条目：commit 只用到 file，撤销时靠重拉把服务端那条拿回来。
      armTimer(file, {item: {file}, index: -1, extra: true});
    }
    const label = count === 1
      ? '「' + (galleryBaseName(list[0] ? list[0].file : extras[0]) || '1 条产物') + '」'
      : count + ' 条产物';
    notify('已删除 ' + label, undefined, {
      label: '撤销',
      onClick: () => {
        const restored = [];
        for (const [file, entry] of [...galleryTrashRef.current]) {
          if (entry.batchId !== batchId) continue;
          clearTimeout(entry.timer);
          galleryTrashRef.current.delete(file);
          restored.push(entry);
        }
        if (restored.length === 0) {
          // 这些条目已经被 flush 真删掉了：说清楚，别弹一句「已撤销」骗人。
          notify('撤销窗口已结束：这批已经删掉了', 'err');
          return;
        }
        galleryRestore(restored);
        setGalleryTotal((prev: any) => prev + restored.length);
        // 跨页那部分没有本地对象可插回，重拉一页最准。
        setGalleryReloadToken((token: any) => token + 1);
        notify('已撤销删除（' + restored.length + ' 条）');
      },
    });
  }

  /** 单条删除就是「只勾了一条」的批量删除，走同一条路径。 */
  function removeGalleryItem(item?: any) {
    removeGalleryItems([item]);
  }

  /**
   * 勾选 / 取消一条。Shift 连选：以上次点的那条为锚点，按当前筛选顺序整段选上或取消，
   * 删「这一屏的十几张」不用点十几次。file 是唯一键（画布产物的 taskId 带子目录）。
   */
  function toggleGalleryCheck(item?: any, event?: any) {
    const file = item && typeof item.file === 'string' ? item.file : '';
    if (file === '') return;
    const order = galleryVisible.map((entry: any) => (entry && typeof entry.file === 'string' ? entry.file : ''));
    const anchor = galleryAnchorRef.current;
    if (event && event.shiftKey && anchor !== '' && order.includes(anchor) && order.includes(file)) {
      const from = order.indexOf(anchor);
      const to = order.indexOf(file);
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1).filter((key: any) => key !== '');
      setGalleryChecked((prev: any) => {
        const set = new Set(prev);
        const allIn = range.every((key: any) => set.has(key));
        for (const key of range) { if (allIn) set.delete(key); else set.add(key); }
        return [...set];
      });
      return;
    }
    setGalleryChecked((prev: any) => (prev.includes(file) ? prev.filter((key: any) => key !== file) : prev.concat(file)));
    galleryAnchorRef.current = file;
  }

  /** 全选当前页（分页之后一页就是一次操作的边界）。 */
  function checkAllVisible() {
    setGalleryChecked(galleryVisible
      .map((item: any) => (item && typeof item.file === 'string' ? item.file : ''))
      .filter((file: any) => file !== ''));
  }

  function clearGalleryChecks() {
    setGalleryChecked([]);
    galleryAnchorRef.current = '';
  }

  /**
   * 进入选择模式：工具条上的「选择」就是唯一入口。
   * 默认一条都不勾（以前进来就全选，误点批量删除的代价太大）；
   * 要全选走选择模式内的「全选本页」。
   */
  function enterGallerySelect(selectAll: boolean = false) {
    setGallerySelectMode(true);
    if (selectAll) checkAllVisible();
    else clearGalleryChecks();
  }

  /** 退出选择模式：清空勾选，格子回到「点击预览」。 */
  function exitGallerySelect() {
    setGallerySelectMode(false);
    clearGalleryChecks();
  }

  /** 选择模式内的「全选 / 取消全选」：本页已全选就反向取消，否则全选本页。 */
  function toggleSelectAllVisible() {
    const visible = galleryVisible
      .map((item: any) => (item && typeof item.file === 'string' ? item.file : ''))
      .filter((file: any) => file !== '');
    const set = new Set(galleryChecked);
    const allIn = visible.length > 0 && visible.every((file: any) => set.has(file));
    if (allIn) setGalleryChecked((prev: any) => prev.filter((file: any) => !visible.includes(file)));
    else checkAllVisible();
  }

  /**
   * 从产物反查工作流：运行记录（画布任务也在里面，带完整 API 图）→ PNG 内嵌 prompt → 侧车。
   * 拿到节点图就直接载入画布；只有配方与参数时交给配方的参数回填。
   */
  async function recoverGalleryItem(item?: any) {
    if (!item || typeof item.file !== 'string' || item.file.trim() === '') return;
    const file = item.file;
    setGalleryRecovering(true);
    try {
      const data = await api('POST', 'gallery/recover', {file, taskId: item.taskId});
      setGalleryRecovery((prev: any) => ({...prev, [file]: data}));
      if (!data || data.ok !== true) {
        notify('反查不到这条产物的工作流：'
          + String((data && data.note) || '没有运行记录，也没有内嵌 prompt'), 'err');
        return;
      }
      const workflow = data.workflow;
      if (workflow === null || typeof workflow !== 'object' || Object.keys(workflow).length === 0) {
        // 只有配方 + 参数：节点图从配方取，参数按反查到的回填。
        if (typeof data.recipe === 'string' && data.recipe !== '') {
          const applied = await applyRecipeParams(data.recipe, data.params);
          if (applied) notify('已按反查到的配方「' + data.recipe + '」回填参数并载入画布');
        } else {
          notify('反查到参数但没有节点图，也没有配方 id：无从载入画布', 'err');
        }
        return;
      }
      const label = '反查 ' + String(item.taskId || '').slice(0, 8);
      const ok = openWorkflowOnCanvas(workflow, label, {promptId: data.promptId || '', record: null});
      if (ok) {
        setShowBottom(false);
        notify('已把反查到的节点图载入画布（' + String(data.note || '') + '）');
      } else {
        notify('反查到的节点图里没有可用的节点', 'err');
      }
    } catch (error: any) {
      notify('反查失败：' + error.message, 'err');
    } finally {
      setGalleryRecovering(false);
    }
  }

  function openGalleryViewer(item?: any) {
    if (!item) return;
    // 记下是谁打开的：关掉预览时焦点要回到那个格子，键盘用户才不会掉到页面顶上。
    galleryViewReturnRef.current = typeof document !== 'undefined' && document.activeElement
      && typeof (document.activeElement as HTMLElement).focus === 'function' ? document.activeElement : null;
    setGallerySel(item.taskId);
    setGalleryView(item);
  }

  /**
   * 没有侧车的产物：切到创作台，让创作台按 kind 选配方（image → 上次的图像配方或
   * qwen-turbo；video → h3-turbo480）并填该配方的默认值——不假装恢复这条产物的参数。
   */
  function defaultsFor(kind?: any) {
    const wanted = kind === 'video' ? 'video' : 'image';
    openRecipeOnCanvas(DEFAULT_RECIPE_BY_KIND[wanted]);
    notify('这条产物没有记录参数：已载入' + (wanted === 'video' ? '视频' : '图像') + '的默认配方到画布');
  }

  /**
   * 库顶搜索框回车：按名称向服务端查参数束（GET recipes?name=<q>，id / name / label / aliases 都命中）。
   *
   * 为什么不在这里加一个新的搜索框：Page 的 hook 序列与首屏渲染树被 m4b4 逐项钉住
   * （加 useState 会破 hook 序，加元素会破树对照）。复用既有输入框 + 既有 setRecipeList，
   * 既拿到了服务端的模糊查（命中别名是客户端做不到的），又不动首屏。
   * 清空后回车 = 回到全量列表（loadLibrary），不会把列表永久钉在一次搜索结果上。
   */
  async function searchRecipeNames() {
    const needle = libQuery.trim();
    if (needle === '') { await loadLibrary(); return; }
    try {
      const data = await listRecipes({ name: needle });
      setRecipeList(data.items);
      notify('按名称查到 ' + data.items.length + ' 个参数束'
        + (data.total > data.items.length ? '（共 ' + data.total + ' 个，只显示前 ' + data.items.length + ' 个）' : ''));
    } catch (error: any) {
      notify('按名称查参数束失败：' + error.message, 'err');
    }
  }

  async function loadLibrary() {
    try {
      const [lib, tpl, rec, att] = await Promise.all([
        api('GET', 'library'), api('GET', 'templates'), api('GET', 'recipes'),
        // 归属是保存链的判据，但它不能拖垮库列表：旧宿主没有这条路由（404）或宿主临时出错时
        // 降级成空映射，保存行为退回「交给服务端去重分支」，列表照常渲染。
        api('GET', 'library/attribution').catch(() => EMPTY_ATTRIBUTION),
      ]);
      setLibrary(lib.items || []);
      setTemplates(tpl.items || []);
      setRecipeList(rec && Array.isArray(rec.items) ? rec.items : []);
      setRecipeGroups(rec && Array.isArray(rec.groups) ? rec.groups : []);
      attributionCache = normalizeAttribution(att);
      // 条目被删 / 被合并后，画布上可能还挂着它的 id。拿陈旧 id 去 POST library 会按该 id
      // 新建文件（saveLibrary 带 id 时跳过复用），等于把已经消失的条目复活成「多出来的那一条」。
      const known = new Set((Array.isArray(lib.items) ? lib.items : [])
        .map((item: any) => (item && typeof item.id === 'string' ? item.id : ''))
        .filter((id: string) => id !== ''));
      const live = boundLibId();
      if (typeof live === 'string' && live !== '' && !known.has(live)) setBoundLibId(undefined);
    } catch (error: any) {
      // 读库失败时旧快照可能指向已不存在的条目：清空比留着更安全（保存会退回服务端去重）。
      attributionCache = EMPTY_ATTRIBUTION;
      notify('读取工作流库失败：' + error.message, 'err');
    }
    // workflows 是后加的接口：宿主还没重启（旧 host 没这条路由）时它会 404。
    // 单独一次请求 + 独立降级，绝不能把上面的 library/templates/recipes 一起拖垮。
    try {
      const wfs = await api('GET', 'workflows');
      setWorkflowList(wfs && Array.isArray(wfs.items) ? wfs.items : []);
    } catch {
      // 旧 host：用模板 + 库 + 配方 base 在客户端拼一份等价的树，功能不丢。
      setWorkflowList(composeWorkflowFallback(library, templates, recipeList));
    }
  }

  // 图库在首屏就拉一次：tab 上的计数不该等到用户点开才是 0 → 真实值。
  useEffect(() => { loadStatus(false); loadRuns(); loadLibrary(); }, []);

  useEffect(() => {
    const timer = setInterval(() => loadStatus(false), 7000);
    return () => clearInterval(timer);
  }, []);

  // 输出预览：挂着的时候才挂 keydown，关掉（含 Esc）就一并摘掉。
  useEffect(() => {
    if (preview === null) return undefined;
    const onKeyDown = (event: any) => { if (event.key === 'Escape') setPreview(null); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview]);

  const online = !!(status && status.online);

  // 监控：优先走 SSE 流（M5），连不上才降级回轮询。
  //
  // 降级是有意的：服务端 SSE 端点要 34 条路由里那一条真的存在、且中间层不许缓冲；
  // 任何一环不满足（旧宿主 / 代理改了头 / 401）都必须退回 3 秒轮询，否则顶栏会整片空白。
  // 判定只发生一次：首次连接失败 → onUnavailable → 起轮询；连上之后再断流由 SSE 自己重连。
  //
  // hook 数量与顺序不变（只改这个 useEffect 的内部实现），R1 的 123 条断言仍然成立。
  useEffect(() => {
    if (!online) { setLive(undefined); return; }
    let stopped = false;
    let stream: { close(): void } | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;

    const startPolling = () => {
      if (stopped || timer !== undefined) return;
      const tick = async () => {
        try {
          const data = await api('GET', 'monitor');
          if (!stopped) setLive(data);
        } catch { /* 下一次轮询再试 */ }
      };
      void tick();
      timer = setInterval(tick, MONITOR_POLL_MS);
    };

    void (async () => {
      try {
        const ticket = await panelTicketImpl();
        if (stopped) return;
        stream = openMonitorStreamImpl({
          ticket,
          onFrame: (payload: unknown) => { if (!stopped) setLive(payload); },
          // 首连不可用：这一轮就退回轮询，不在这里重试（避免每隔几秒建一次失败连接）。
          onUnavailable: () => { if (!stopped) startPolling(); },
        });
      } catch {
        startPolling();
      }
    })();

    return () => {
      stopped = true;
      stream?.close();
      if (timer !== undefined) clearInterval(timer);
    };
  }, [online]);

  useEffect(() => {
    if (!online) return;
    loadNodes(false);
    loadQueue();
    const timer = setInterval(loadQueue, 5000);
    return () => clearInterval(timer);
  }, [online]);

  // 运行记录跟着后端对账走：实例重启 / 队列被清空后，那些假排队会被判成「已失效」，
  // 这里每 10 秒取一次，用户不用手动点刷新才看得到真实状态。
  useEffect(() => {
    if (!online) return undefined;
    const timer = setInterval(() => { void loadRuns(); }, 10_000);
    return () => clearInterval(timer);
  }, [online]);

  /* ------------------------- graph editing ------------------------- */

  function addNode(cls?: any) {
    const def = nodesRef.current[cls];
    if (!def) {
      notify('节点库未加载，先启动 ComfyUI 并点刷新', 'err');
      return;
    }
    const rect = canvasRef.current ? canvasRef.current.getBoundingClientRect() : {width: 800, height: 500};
    const current = viewRef.current;
    const centerX = (rect.width / 2 - current.x) / current.k;
    const centerY = (rect.height / 2 - current.y) / current.k;
    const id = nextId(wfRef.current);
    const inputs: any = {};
    const all = {...(def.input.required || {}), ...(def.input.optional || {})};
    for (const [key, spec] of entriesOf(all)) {
      if (!isWidget(spec)) continue;
      if (spec.kind === 'combo') inputs[key] = spec.default !== undefined ? spec.default : ((spec.options || [])[0] || '');
      else if (spec.kind === 'boolean') inputs[key] = spec.default !== undefined ? spec.default : false;
      else if (spec.kind === 'string') inputs[key] = spec.default !== undefined ? spec.default : '';
      else inputs[key] = Number.isFinite(spec.default) ? spec.default : 0;
    }
    const next = {...wfRef.current, [id]: {class_type: cls, inputs, __ui: {
      x: Math.round(centerX - DEF_W / 2 + (Math.random() * 60 - 30)),
      y: Math.round(centerY - 90 + (Math.random() * 60 - 30)),
      w: DEF_W,
    }}};
    pushUndo();
    setWorkflow(next);
    setSelected([id]);
  }

  function setValue(id?: any, key?: any, value?: any) {
    const node = wfRef.current[id];
    if (!node) return;
    if (!valueTimer.current) pushUndo();
    clearTimeout(valueTimer.current);
    valueTimer.current = setTimeout(() => { valueTimer.current = 0; }, 700);
    setWorkflow({...wfRef.current, [id]: {...node, inputs: {...node.inputs, [key]: value}}});
  }

  /* ---------------- jsonText 浮层编辑器 / image 双入口 ---------------- */

  /** 打开 JSON 编辑器浮层：节点卡片只有 270px，整棵树铺进去会把卡片撑到 800px。 */
  function openJsonEditor(nodeId: any, name: any, payload: any) {
    setJsonEdit({nodeId: String(nodeId), name: String(name),
      mode: String((payload && payload.mode) || 'object'), text: payload ? payload.text : undefined,
      seed: payload ? payload.seed : undefined, arrayItem: payload ? payload.arrayItem : undefined});
  }

  /** 浮层里每次改动直接写回节点（与画布内联编辑同一个入口 setValue）。 */
  function commitJsonEdit(next: any) {
    if (jsonEdit === null) return;
    setValue(jsonEdit.nodeId, jsonEdit.name, next);
    setJsonEdit((prev: any) => (prev ? {...prev, text: next} : prev));
  }

  /** 把任意来源（本机文件 / 图库产物）喂进 ComfyUI 的 input 目录，返回它给的文件名。 */
  async function uploadToInput(file: File): Promise<string> {
    const form = new FormData();
    form.append('image', file, file.name);
    const ticket = await panelTicketImpl();
    const init: any = {method: 'POST', body: form};
    if (ticket !== '') init.headers = {'x-cfs-ticket': ticket};
    const response = await fetch('/api/comfy-studio/upload', init);
    const text = await response.text();
    let data: any;
    try { data = text === '' ? undefined : JSON.parse(text); } catch { data = undefined; }
    if (!response.ok) throw new Error((data && data.error) || ('上传失败 HTTP ' + response.status));
    const name = String((data && (data.name || data.filename)) || '');
    if (name === '') throw new Error('上传返回里没有文件名');
    return name;
  }

  /** 入口一：本机文件选择器（动态建 input，不额外占 hooks）。 */
  function startUploadFor(nodeId: any, name: any) {
    setUploadTarget({nodeId: String(nodeId), name: String(name)});
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        const uploaded = await uploadToInput(file);
        setValue(nodeId, name, uploaded);
        // 新文件此刻才出现在 ComfyUI 的 input 目录里：不重拉节点定义，下拉框没有这个选项，值会显示成旧文件。
        void loadNodes(true);
        notify('已上传 ' + uploaded + ' 并写入 ' + name);
      } catch (error: any) {
        notify('上传失败：' + String((error && error.message) || error), 'err');
      }
    };
    input.click();
  }

  /** 入口二：从图库挑一张 —— 先拉到浏览器，再走同一条 upload 进 input 目录。 */
  async function openImagePicker(nodeId: any, name: any) {
    setImagePick({nodeId: String(nodeId), name: String(name), items: [], loading: true, error: ''});
    try {
      const data: any = await api('GET', 'gallery?limit=60&kind=image&source=all&range=all&sort=new');
      setImagePick((prev: any) => (prev === null ? prev
        : {...prev, items: Array.isArray(data && data.items) ? data.items : [], loading: false}));
    } catch (error: any) {
      setImagePick((prev: any) => (prev === null ? prev
        : {...prev, loading: false, error: String((error && error.message) || error)}));
    }
  }

  async function pickGalleryImage(item: any) {
    const target = imagePick;
    if (target === null || !item || typeof item.url !== 'string') return;
    try {
      const ticket = await panelTicketImpl();
      const response = await fetch(item.url, ticket === '' ? {} : {headers: {'x-cfs-ticket': ticket}});
      if (!response.ok) throw new Error('读取产物失败 HTTP ' + response.status);
      const blob = await response.blob();
      const base = String(item.name || (item.file || '').split(/[\\/]/).pop() || 'gallery.png');
      const uploaded = await uploadToInput(new File([blob], base, {type: blob.type || 'image/png'}));
      setValue(target.nodeId, target.name, uploaded);
      // 同上：失败在这一步会让「选好了但下拉框还显示旧文件」，看起来像没生效。
      void loadNodes(true);
      setImagePick(null);
      notify('已从图库选入 ' + uploaded + ' 并写入 ' + target.name);
    } catch (error: any) {
      notify('从图库选图失败：' + String((error && error.message) || error), 'err');
    }
  }

  function rename(id?: any, title?: any) {
    const node = wfRef.current[id];
    if (!node) return;
    // 改名与改参数共用同一个合并窗口，否则一次改名会在撤销栈里留下错位的快照。
    if (!valueTimer.current) pushUndo();
    clearTimeout(valueTimer.current);
    valueTimer.current = setTimeout(() => { valueTimer.current = 0; }, 700);
    setWorkflow({...wfRef.current, [id]: {...node, __ui: {...node.__ui, title: title === '' ? undefined : title}}});
  }

  function disconnect(id?: any, key?: any) {
    const node = wfRef.current[id];
    if (!node || !Object.hasOwn(node.inputs || {}, key)) return;
    pushUndo();
    const inputs = {...node.inputs};
    delete inputs[key];
    setWorkflow({...wfRef.current, [id]: {...node, inputs}});
  }

  function connect(fromId?: any, slot?: any, toId?: any, inputName?: any) {
    if (!Object.hasOwn(wfRef.current, fromId) || !Object.hasOwn(wfRef.current, toId)) return;
    if (fromId === toId) { notify('不能把节点连到自己', 'err'); return; }
    if (dependsOn(wfRef.current, fromId, toId)) { notify('这条连线会形成环', 'err'); return; }
    const node = wfRef.current[toId];
    pushUndo();
    setWorkflow({...wfRef.current, [toId]: {...node, inputs: {...node.inputs, [inputName]: [fromId, Number(slot) || 0]}}});
  }

  function removeSelected() {
    const ids = selectedRef.current;
    if (ids.length === 0) return;
    pushUndo();
    const next: any = {};
    for (const [id, node] of entriesOf(wfRef.current)) {
      if (ids.includes(id)) continue;
      const inputs = {...node.inputs};
      for (const [key, value] of entriesOf(inputs)) {
        if (Array.isArray(value) && ids.includes(String(value[0]))) delete inputs[key];
      }
      next[id] = {...node, inputs};
    }
    setWorkflow(next);
    setSelected([]);
  }

  function duplicateSelected() {
    const ids = selectedRef.current;
    if (ids.length === 0) return;
    pushUndo();
    const map = new Map();
    const next = {...wfRef.current};
    for (const id of ids) { const fresh = nextId(next); map.set(id, fresh); next[fresh] = {class_type: '', inputs: {}}; }
    for (const id of ids) {
      const node = wfRef.current[id];
      const fresh = map.get(id);
      const inputs: any = {};
      for (const [key, value] of entriesOf(node.inputs || {})) {
        inputs[key] = Array.isArray(value) && map.has(String(value[0])) ? [map.get(String(value[0])), value[1]] : value;
      }
      next[fresh] = {
        class_type: node.class_type,
        inputs,
        __ui: {...node.__ui, x: (node.__ui ? node.__ui.x : 0) + 40, y: (node.__ui ? node.__ui.y : 0) + 40},
      };
    }
    setWorkflow(next);
    setSelected([...map.values()]);
  }

  function autoArrange() {
    const stripped: any = {};
    for (const [id, node] of entriesOf(wfRef.current)) {
      stripped[id] = {...node, __ui: {...node.__ui, x: undefined, y: undefined}};
    }
    pushUndo();
    setWorkflow(layout(stripped));
    notify('已重新排列');
  }

  function select(id?: any, additive?: any) {
    setSelected((current: any) => {
      if (!additive) return [id];
      return current.includes(id) ? current.filter((value: any) => value !== id) : [...current, id];
    });
  }

  /* ------------------------- interaction ------------------------- */

  function onCanvasDown(event?: any) {
    if (event.button !== 0 && event.button !== 1) return;
    // 缩放条与提示条浮在画布内部，点它们不该清空选中、也不该进入框选/平移。
    if (event.target && event.target.closest && event.target.closest('.cfs-zoom,.cfs-toast')) return;
    const world = toWorld(event.clientX, event.clientY);
    // 左键空白直接平移（不用按 Alt，也不用中键）；框选改成 Shift+左键，中键仍是平移。
    if (event.button === 1 || !event.shiftKey) {
      event.preventDefault();
      setPanning(true);
      dragRef.current = {mode: 'pan', startX: event.clientX, startY: event.clientY, base: {...viewRef.current}, moved: false};
      return;
    }
    dragRef.current = {mode: 'marquee', startX: event.clientX, startY: event.clientY, world, additive: true};
    setMarquee({x: world.x, y: world.y, w: 0, h: 0});
  }

  function toWorld(clientX?: any, clientY?: any) {
    const rect = canvasRef.current.getBoundingClientRect();
    const current = viewRef.current;
    return {x: (clientX - rect.left - current.x) / current.k, y: (clientY - rect.top - current.y) / current.k};
  }

  function onNodeDragStart(event?: any, id?: any) {
    if (event.button !== 0) return;
    const ids = selectedRef.current.includes(id) ? selectedRef.current.slice() : [id];
    const base: any = {};
    for (const nodeId of ids) {
      const ui = wfRef.current[nodeId].__ui || {x: 0, y: 0};
      base[nodeId] = {x: ui.x, y: ui.y};
    }
    // 先不压栈：只是点一下标题不该产生一个「撤销了但画面没变」的空快照。
    dragRef.current = {mode: 'node', ids, base, startX: event.clientX, startY: event.clientY, k: viewRef.current.k, moved: false};
  }

  function onResizeStart(event?: any, id?: any) {
    const ui = wfRef.current[id].__ui || {w: DEF_W};
    dragRef.current = {mode: 'resize', id, startX: event.clientX, base: ui.w || DEF_W, k: viewRef.current.k, moved: false};
  }

  function onPortDown(event?: any, kind?: any, id?: any, key?: any) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const node = wfRef.current[id];
    if (!node) return;
    const def = nodesRef.current[node.class_type];
    const point = portPoint(node, def, kind, key);
    const value = node.inputs ? node.inputs[key] : undefined;
    const from = kind === 'out'
      ? {id, slot: key}
      : Array.isArray(value) ? {id: String(value[0]), slot: String(value[1] || 0)} : null;
    const toInput = kind === 'in' && !Array.isArray(value) ? {id, name: key} : null;
    dragRef.current = {
      mode: 'port', kind, id, key, moved: false, from, toInput, point,
      startX: event.clientX, startY: event.clientY,
    };
    setPending({from, toInput, cursor: point});
  }

  function applyDrag(event?: any) {
    const drag = dragRef.current;
    if (!drag) return;
    // 鼠标在窗口外松开时收不到 pointerup：移动事件里发现按键已全放，就地收尾。
    if (event.pointerType === 'mouse' && event.buttons === 0) { endDrag(event); return; }
    if (drag.mode === 'pan') {
      if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 3) drag.moved = true;
      setView({
        ...drag.base,
        x: drag.base.x + (event.clientX - drag.startX),
        y: drag.base.y + (event.clientY - drag.startY),
      });
      return;
    }
    if (drag.mode === 'marquee') {
      const world = toWorld(event.clientX, event.clientY);
      drag.moved = Math.abs(world.x - drag.world.x) + Math.abs(world.y - drag.world.y) > 3;
      drag.box = {
        x: Math.min(world.x, drag.world.x), y: Math.min(world.y, drag.world.y),
        w: Math.abs(world.x - drag.world.x), h: Math.abs(world.y - drag.world.y),
      };
      setMarquee(drag.box);
      return;
    }
    if (drag.mode === 'node') {
      const dx = Math.round((event.clientX - drag.startX) / drag.k);
      const dy = Math.round((event.clientY - drag.startY) / drag.k);
      if (!drag.moved) {
        if (Math.abs(dx) + Math.abs(dy) < 3) return;
        drag.moved = true;
        pushUndo();
      }
      // 位置由纯函数算出来并整体提交：拖动过程中 __ui 真的跟着指针走。
      setWorkflow(dragNodes(wfRef.current, drag.base, dx, dy));
      return;
    }
    if (drag.mode === 'resize') {
      const width = Math.max(MIN_W, drag.base + Math.round((event.clientX - drag.startX) / drag.k));
      if (!drag.moved) {
        if (Math.abs(width - drag.base) < 3) return;
        drag.moved = true;
        pushUndo();
      }
      const node = wfRef.current[drag.id];
      if (!node) return;
      setWorkflow({...wfRef.current, [drag.id]: {...node, __ui: {...node.__ui, w: width}}});
      return;
    }
    if (drag.mode === 'port') {
      const distance = Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY);
      if (!drag.moved && distance > 4) {
        drag.moved = true;
        if (drag.kind === 'in' && Array.isArray(wfRef.current[drag.id] && wfRef.current[drag.id].inputs[drag.key])) {
          const node = wfRef.current[drag.id];
          const inputs = {...node.inputs};
          delete inputs[drag.key];
          pushUndo();
          setWorkflow({...wfRef.current, [drag.id]: {...node, inputs}});
        }
      }
      if (!drag.moved) return;
      const rect = canvasRef.current.getBoundingClientRect();
      const point = {
        x: (event.clientX - rect.left - viewRef.current.x) / viewRef.current.k,
        y: (event.clientY - rect.top - viewRef.current.y) / viewRef.current.k,
      };
      setPending({from: drag.from, toInput: drag.toInput, cursor: point});
    }
  }

  function endDrag(event?: any) {
    const drag = dragRef.current;
    dragRef.current = null;
    setPanning(false);
    if (!drag) return;
    if (drag.mode === 'pan') {
      // 只是点了一下空白（没拖动）：顺手取消选中，保留「点空白清除选择」的手感。
      if (drag.moved !== true) setSelected([]);
      return;
    }
    if (drag.mode === 'marquee') {
      setMarquee(null);
      if (!drag.moved || !drag.box) return;
      const hit = hitsInBox(wfRef.current, nodesRef.current, drag.box);
      if (drag.additive) setSelected((current: any) => Array.from(new Set([...current, ...hit])));
      else setSelected(hit);
      return;
    }
    if (drag.mode !== 'port') { setPending(null); return; }
    setPending(null);
    if (!drag.moved) return;
    // 端口只有 10px，缩放后更小：用「最近的端口」而不是精确点中，否则十次有七八次静默丢线。
    const hit = nearestPort(event.clientX, event.clientY, 20 / Math.max(0.2, viewRef.current.k));
    if (hit) {
      if (hit.kind === 'in' && drag.from) {
        connect(drag.from.id, drag.from.slot, hit.id, hit.key);
      } else if (hit.kind === 'out' && drag.toInput) {
        connect(hit.id, hit.key, drag.toInput.id, drag.toInput.name);
      }
      return;
    }
    const element = document.elementFromPoint(event.clientX, event.clientY);
    const port = element && element.closest ? element.closest('[data-port]') : null;
    const attr = port ? port.getAttribute('data-port') : null;
    if (!attr) return;
    const parts = attr.split(':');
    const target = parts[0];
    const targetId = parts[1];
    const targetKey = parts.slice(2).join(':');
    if (target === 'in' && drag.from) {
      connect(drag.from.id, drag.from.slot, targetId, targetKey);
    } else if (target === 'out' && drag.toInput) {
      connect(targetId, targetKey, drag.toInput.id, drag.toInput.name);
    }
  }

  /** 找屏幕坐标附近最近的端口，容差按缩放换算。 */
  function nearestPort(clientX?: any, clientY?: any, tolerance?: any) {
    if (!canvasRef.current) return null;
    let best = null;
    for (const element of canvasRef.current.querySelectorAll('[data-port]')) {
      const rect = element.getBoundingClientRect();
      const dx = clientX - (rect.left + rect.width / 2);
      const dy = clientY - (rect.top + rect.height / 2);
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > tolerance) continue;
      if (!best || distance < best.distance) {
        const attr = element.getAttribute('data-port') || '';
        const parts = attr.split(':');
        best = {distance, kind: parts[0], id: parts[1], key: parts.slice(2).join(':')};
      }
    }
    return best;
  }

  useEffect(() => {
    const move = (event: any) => applyDrag(event);
    const up = (event: any) => endDrag(event);
    const cancel = () => { dragRef.current = null; setPanning(false); setPending(null); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const wheel = (event: any) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const current = viewRef.current;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      const k = Math.min(2.5, Math.max(0.2, current.k * factor));
      setView({
        k,
        x: px - ((px - current.x) * k) / current.k,
        y: py - ((py - current.y) * k) / current.k,
      });
    };
    canvas.addEventListener('wheel', wheel, {passive: false});
    return () => canvas.removeEventListener('wheel', wheel);
  }, []);

  useEffect(() => {
    const onKey = (event: any) => {
      // 创作模式下画布是 display:none：Delete / Ctrl+Z / Ctrl+D / Ctrl+C/V 不该打到看不见的
      // 节点图上。只有焦点真的落在画布元素内才放行（隐藏元素拿不到焦点，等于全部不响应）。
      if (!canvasShortcutAllowed(modeRef.current, event.target, canvasRef.current)) return;
      const tag = (event.target && event.target.tagName ? event.target.tagName : '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      const mod = event.ctrlKey || event.metaKey;
      // 保存是少数在输入框里也该生效的快捷键。
      if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); saveRef.current(); return; }
      // 其余快捷键在输入框内一律让位给浏览器：Ctrl+Z 要退文字、Ctrl+C/V 要复制文字。
      if (typing) return;
      if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
      if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); return; }
      if (mod && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setSelected(Object.keys(wfRef.current));
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeSelected(); return; }
      if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateSelected(); return; }
      if (mod && event.key.toLowerCase() === 'c') {
        const ids = selectedRef.current;
        if (ids.length === 0) return;
        const subset: any = {};
        for (const id of ids) subset[id] = wfRef.current[id];
        clipRef.current = JSON.stringify(subset);
        notify('已复制 ' + ids.length + ' 个节点');
        return;
      }
      if (mod && event.key.toLowerCase() === 'v') {
        if (!clipRef.current) return;
        event.preventDefault();
        try {
          const parsed = JSON.parse(clipRef.current);
          const map = new Map();
          const next = {...wfRef.current};
          for (const id of Object.keys(parsed)) { const fresh = nextId(next); map.set(id, fresh); next[fresh] = {class_type: '', inputs: {}}; }
          for (const [id, node] of entriesOf(parsed)) {
            const inputs: any = {};
            for (const [key, value] of entriesOf(node.inputs || {})) {
              inputs[key] = Array.isArray(value) && map.has(String(value[0])) ? [map.get(String(value[0])), value[1]] : value;
            }
            next[map.get(id)] = {class_type: node.class_type, inputs, __ui: {...(node.__ui || {}), x: ((node.__ui && node.__ui.x) || 0) + 50, y: ((node.__ui && node.__ui.y) || 0) + 50}};
          }
          pushUndo();
          setWorkflow(next);
          setSelected([...map.values()]);
          notify('已粘贴 ' + map.size + ' 个节点');
        } catch { notify('粘贴失败：剪贴板内容不是工作流', 'err'); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ------------------------- actions ------------------------- */

  async function startService() {
    setBusy('启动中…');
    try {
      // 90 秒上限：服务端要等网关 spawn + ComfyUI 冷启动，但面板不能无限转圈——
      // 超时只说明「还没回来」，不代表启动失败，后台可能仍在继续。
      const data: any = await api('POST', 'start', {}, false, 90000);
      notify(data?.hint || '已触发启动');
      setTimeout(() => loadStatus(true), 8000);
      setTimeout(() => loadStatus(true), 20000);
      setTimeout(() => loadStatus(true), 45000);
    } catch (error: any) {
      const timedOut = error?.name === 'TimeoutError' || /timeout|abort/i.test(String(error?.message ?? ''));
      if (timedOut) {
        notify('启动请求 90 秒未返回：后台可能仍在拉起实例。先看状态；仍失败就查 comfy.log 与 gateway.log（comfy_status 的 howTo 里有完整路径）。', 'err');
      } else {
        const detail = error.hint ? ' — ' + error.hint : (Array.isArray(error.attempts) && error.attempts.length ? ' — ' + error.attempts.join('；') : '');
        notify('启动失败：' + error.message + detail, 'err');
      }
      loadStatus(true);
    } finally { setBusy(''); }
  }

  /** 拉起常驻网关（19488）：网关一死，「启动 ComfyUI」会退回到那条会被 console-close 打死的直启路径。 */
  async function startGatewayService() {
    if (busy !== '') return;
    setBusy('启动网关…');
    try {
      const data = await api('POST', 'gateway/start', {});
      notify(data.message || '网关已启动', 'ok');
      await loadStatus(true);
    } catch (error: any) {
      notify('启动网关失败：' + error.message + (error.hint ? ' — ' + error.hint : ''), 'err');
      await loadStatus(true);
    } finally { setBusy(''); }
  }

  async function stopVideo() {
    if (busy !== '') return;
    setBusy('停止中…');
    try {
      const data = await api('POST', 'release', {});
      notify(data.message || '已停止视频实例', data.ok ? 'ok' : 'err');
      await loadStatus(true);
    } catch (error: any) {
      notify('停止失败：' + error.message, 'err');
    } finally { setBusy(''); }
  }

  async function run() {
    if (Object.keys(wfRef.current).length === 0) { notify('画布是空的', 'err'); return; }
    setBusy('提交中…');
    try {
      const data = await api('POST', 'prompt', {workflow: wfRef.current, name: nameRef.current, libraryId: libIdRef.current});
      notify('已入队 #' + (data.number || '') + ' · ' + String(data.promptId).slice(0, 8));
      // 画布自己就是结果视图：把这次 promptId 挂上，节点会高亮、跑完出产物。
      setCanvasRun({promptId: String(data.promptId), record: null});
      if (Array.isArray(data.nodeErrors) && data.nodeErrors.length > 0) notify(data.nodeErrors.slice(0, 5).join('\n'), 'err');
      else if (Array.isArray(data.warnings) && data.warnings.length > 0) notify(data.warnings.slice(0, 3).join('\n'));
      loadQueue();
      loadRuns();
    } catch (error: any) {
      const detail = error.report && error.report.errors ? '\n' + error.report.errors.slice(0, 5).join('\n') : '';
      notify(error.message + detail, 'err');
    } finally { setBusy(''); }
  }

  async function validate() {
    // 空画布没有可校验的东西：本地拦下，别把空对象发给服务端换回一条 4xx 技术文案。
    if (isEmptyGraph(wfRef.current)) {
      notify('画布是空的：先加节点，或从「模板/库」载入一张图', 'err');
      return;
    }
    setBusy('校验中…');
    try {
      const data = await api('POST', 'prompt', {workflow: wfRef.current, validateOnly: true});
      const report = data.report || {};
      if (report.ok) notify('校验通过' + (report.warnings && report.warnings.length ? '\n提示：' + report.warnings.slice(0, 4).join('；') : ''));
      else notify('校验失败：\n' + (report.errors || []).slice(0, 6).join('\n'), 'err');
    } catch (error: any) {
      notify('校验失败：' + error.message, 'err');
    } finally { setBusy(''); }
  }

  async function interrupt() {
    try {
      // 只清等待队列不会停下正在跑的那个：先逐个中断运行中的任务，再清队列。
      const running = ((queue && queue.running) || []).map((item: any) => item.promptId).filter(Boolean);
      for (const promptId of running) await api('POST', 'cancel', {promptId});
      await api('POST', 'cancel', {clear: true});
      notify(running.length ? '已中断 ' + running.length + ' 个任务并清空队列' : '已清空等待队列');
      loadQueue();
      setCanvasRun(null);
    } catch (error: any) {
      notify(error.message, 'err');
    }
  }

  /** id → 显示名（库条目 + 配方）：只在画布对象缺 label 时给浮层默认名兜底，不参与归属判定。 */
  function nameIndex() {
    const names = new Map<string, string>();
    const items = [...(Array.isArray(library) ? library : []), ...(Array.isArray(recipeList) ? recipeList : [])];
    for (const item of items) {
      if (item === null || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id : '';
      if (id === '') continue;
      const label = typeof item.label === 'string' && item.label !== '' ? item.label
        : (typeof item.name === 'string' ? item.name : '');
      if (label !== '') names.set(id, label);
    }
    return names;
  }

  /**
   * 「存库」打开浮层让人选：存为工作流（整张图带当前参数）还是存为配方
   * （绑到同一张工作流上、再预置参数）。两者都带参数，区别是配方多一层预置值。
   */
  function save() {
    if (Object.keys(wfRef.current).length === 0) { notify('画布是空的', 'err'); return; }
    // 默认名按「另存」意图给（Ruling 25）：有配方 →「原名 · 副本」，因为配方 id 由
    // sha256(kind:name) 派生，同名就会覆盖原配方，而界面承诺过「原配方不动」；
    // 没有配方 → 绑定工作流的既有名字，不拿画布名去改它。写回按钮本来就不读这个名字。
    const purpose = canvasRecipe === null ? 'save-workflow' : 'save-copy';
    const target = planSaveTarget({
      purpose, canvasRecipe, libId, attribution: attributionCache, libraryName: nameIndex(),
    });
    setSaveDialog({
      name: target.defaultName || nameRef.current || '未命名',
      defaultName: target.defaultName,
      // 默认选中已知归属；没有归属就选「自动」——服务端会挂到同签名的工作流，
      // 一条都没有才新建。用户在浮层里可以改成具体某条。
      workflowChoice: target.workflowId || 'auto',
      busy: false,
    });
  }

  /**
   * 浮层里的名字按哪种意图用：没手动改过就用该意图的默认名；改过就尊重用户输入。
   * 一个输入框服务三个按钮时，这一步是「另存不撞原名 / 存工作流不改别人名字」的最后一道。
   */
  function dialogNameFor(purpose: 'save-copy' | 'save-workflow') {
    if (saveDialog === null) return undefined;
    if (saveDialog.name !== saveDialog.defaultName) return saveDialog.name;
    const target = planSaveTarget({
      purpose, canvasRecipe, libId, attribution: attributionCache, libraryName: nameIndex(),
    });
    return target.defaultName || saveDialog.name;
  }

  /** 存为工作流：整张图带当前参数落库（配方可以在它之上预置参数）。 */
  async function saveAsWorkflow(name?: any) {
    if (Object.keys(wfRef.current).length === 0) { notify('画布是空的', 'err'); return null; }
    const label = String(name || nameRef.current || '未命名工作流').trim() || '未命名工作流';
    setBusy('保存中…');
    try {
      // 绑定只在「库里确实还有这一条」时才发：saveLibrary 带 id 时跳过复用、直接按该 id 写文件，
      // 陈旧 id 会把已删 / 已合并的条目复活成新的一条。拿不准就不带 id，交给服务端按签名复用。
      const names = nameIndex();
      const bound = typeof libId === 'string' && names.has(libId) ? libId : undefined;
      // 不传 newCopy：服务端默认在同一张图（结构签名相同）上复用已有条目，只有用户显式要
      // 独立副本时才新建 —— 这条默认值就是「点一次保存不多出一条」的服务端半边。
      const data: any = await api('POST', 'library', {
        id: bound, name: label, workflow: workflowForLibrary(wfRef.current),
      });
      // ref 与 state 一起写：setLibId 要等下一帧，连点两次保存时第二次仍会读到旧值。
      setBoundLibId(data.id);
      setName(label);
      loadLibrary();
      setTab('library');
      if (data && data.reused === true) {
        notify('已并入「' + (data.name || label) + '」，参数沿用本体');
      } else {
        notify('已存为工作流「' + (data.name || label) + '」：含当前参数，配方可在它之上预置参数');
      }
      return data;
    } catch (error: any) {
      notify('保存工作流失败：' + error.message, 'err');
      return null;
    } finally { setBusy(''); }
  }

  /**
   * 存为参数束（新增一套参数组合）：只会新建或复用，不会改动任何既有束的名字。
   *
   * 形状按新契约：{kind,name,params,workflowId?,workflow?,bind?,output?,pinned?,ui?}。
   * - params 由 bind 从画布当前节点 inputs 里读标量得来（paramsFromBind）—— 束只存参数值；
   * - bind 优先沿用这份画布来源束的映射（保住「width」这种可读参数名），没有才从节点推导；
   * - 撞键（同一张工作流 + 同一套进键参数）时服务端返回 matched:true 并复用既有那条，
   *   所以提示必须说「已复用」，不能一律说「已新建」。
   * 类型沿用画布来源束的 kind —— 从视频束载入的图画进 image 会丢掉它的渲染方式。
   */
  async function saveAsRecipe(name?: any, workflowChoice?: any) {
    if (Object.keys(wfRef.current).length === 0) { notify('画布是空的', 'err'); return null; }
    const label = String(name || nameRef.current || '未命名参数束').trim() || '未命名参数束';
    const kind = canvasRecipe && (canvasRecipe.kind === 'image' || canvasRecipe.kind === 'video')
      ? canvasRecipe.kind : 'image';
    // 目标工作流由浮层决定：'auto' = 交给服务端按签名归属，'__new__' = 强制新建一条，
    // 其它值 = 用户选定的工作流 id。保存结果必须有归属 —— 服务端在没指定时会先挂
    // 同签名的既有工作流，一条都没有才新建，所以这里不再自己 POST library 造容器。
    const choice = typeof workflowChoice === 'string' ? workflowChoice.trim() : '';
    const target = planSaveTarget({
      canvasRecipe, libId, attribution: attributionCache, libraryName: nameIndex(),
    });
    let workflowId: string | undefined = target.workflowId;
    let workflowMode = '';
    if (choice === '__new__') { workflowId = undefined; workflowMode = 'new'; }
    else if (choice === 'auto') { workflowId = undefined; }
    else if (choice !== '') { workflowId = choice; }
    setBusy('保存中…');
    try {
      const body: any = { kind, name: label, workflow: wfRef.current };
      const graph = body.workflow;
      const bind = resolveBind(graph, canvasRecipe === null ? undefined : canvasRecipe.bind);
      body.bind = bind;
      body.params = paramsFromBind(graph, bind);
      // 产物类型跟着 kind 走：新形状是 output:{type}（旧数据才有 outputs 数组）。
      body.output = canvasRecipe && canvasRecipe.output && typeof canvasRecipe.output === 'object'
        ? canvasRecipe.output : { type: kind };
      if (workflowId) body.workflowId = workflowId;
      if (workflowMode !== '') body.workflowMode = workflowMode;
      const data: any = await api('POST', 'recipe/save', body);
      // 归属写回：服务端回的规范 id 才是权威（auto 分支可能挂到了已有工作流）。
      const owned = data && typeof data.workflowId === 'string' ? data.workflowId : '';
      if (owned !== '') setBoundLibId(owned);
      loadLibrary();
      setTab('library');
      // matched:true = 这套参数组合已经存在，服务端复用了既有那条（名字没被覆盖，
      // 用户这次给的名字进别名 —— 一并说明，否则会以为名字丢了）。
      notify(saveNotice(data, bind, label));
      return data;
    } catch (error: any) {
      // 显式选定的目标与这张图拓扑不一致（或已被删）：直接报出来，不偷偷改挂到别处。
      // 静默重挂正是「束跑到另一条同签名工作流下」的来源。
      const hint = workflowId === undefined ? '' : '（目标工作流与这张图的拓扑不一致；换一个目标或选「自动」）';
      notify('保存参数束失败：' + error.message + hint, 'err');
      return null;
    } finally { setBusy(''); }
  }

  /**
   * 保存回当前参数束（「原样 save」）：同一份束、同一个 id，只把画布上的节点图换进去。
   *
   * 为什么先把整份束读回来：recipe/save 走 workflow 分支时会按调用方给的 bind/params/ui
   * 重建记录，束自带的参数（params）、工作流级 bind 映射（bind）、显式改过的表单（ui）
   * 如果没一起带回去，覆盖一次就等于静默清空 —— 用户下次在创作台看到的是一张没有参数的表。
   * 所以读回原值再原样送回，只有 workflow 是新的。
   * 注：bind 现在归工作流条目所有，但保存链要它来重建记录，所以照样随请求带上。
   */
  async function saveRecipeBack() {
    const cur = canvasRecipe;
    if (!cur || typeof cur.id !== 'string' || cur.id === '') { notify('画布没有承载参数束', 'err'); return null; }
    setBusy('保存中…');
    try {
      const full: any = await api('POST', 'recipe', {id: cur.id});
      if (!full || typeof full !== 'object' || full.workflow === null || typeof full.workflow !== 'object') {
        throw new Error('读不到这个参数束（它可能已被删除，或它引用的工作流已不存在）');
      }
      const label = recipeDisplayName(full) || String(cur.label || cur.id);
      const data: any = await api('POST', 'recipe/save', {
        kind: full.kind, name: full.name,
        params: recipeParamsOf(full),
        workflowId: String(full.workflowId || cur.workflowId || '') || undefined,
        workflow: wfRef.current,
        bind: full.bind && typeof full.bind === 'object' ? full.bind : {},
        output: full.output,
        pinned: full.pinned === true,
        ui: full.ui,
      });
      loadLibrary();
      setTab('library');
      notify('已保存回参数束「' + label + '」：同一份束，参数与绑定都没动');
      return data;
    } catch (error: any) {
      notify('保存回参数束失败：' + error.message, 'err');
      return null;
    } finally { setBusy(''); }
  }

  /** 删一份配方：只动这份配方，工作流本体与已生成的媒体都不受影响。 */
  async function removeRecipe(item?: any) {
    const id = String((item && item.id) || '');
    if (id === '') return;
    const label = String((item && (item.label || item.name)) || id);
    const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm('删除配方「' + label + '」？\n工作流本体与已生成的图片/视频不受影响。')
      : true;
    if (!proceed) return;
    try {
      await api('POST', 'recipe/delete', {id});
      notify('已删除配方「' + label + '」');
      loadLibrary();
    } catch (error: any) {
      notify('删除配方失败：' + error.message, 'err');
    }
  }
  saveRef.current = save;

  function exportJson() {
    const clean: any = {};
    for (const [id, node] of entriesOf(wfRef.current)) clean[id] = node;
    const blob = new Blob([JSON.stringify(clean, null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = String(name || 'workflow').replace(/[\\/:*?"<>|\r\n]/g, '_') + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function importJson() {
    if (fileRef.current) fileRef.current.click();
  }

  async function onFile(event?: any) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const wf = normalize(raw, nodesRef.current);
      pushUndo();
      setWorkflow(wf);
      setSelected([]);
      setName(file.name.replace(/\.json$/i, ''));
      setBoundLibId(undefined);
      setCanvasRun(null);
      setCanvasRecipe(null);
      notify('已导入 ' + file.name + '（' + Object.keys(wf).length + ' 节点）');
    } catch (error: any) {
      notify('导入失败：' + error.message, 'err');
    }
  }

  async function loadEntry(entry?: any, kind?: any) {
    try {
      const data = kind === 'template'
        ? await api('GET', 'templates?id=' + encodeURIComponent(entry.id))
        : await api('GET', 'library?id=' + encodeURIComponent(entry.id));
      const wf = normalize(data.workflow, nodesRef.current);
      pushUndo();
      setWorkflow(wf);
      setSelected([]);
      setName(data.name || entry.id);
      setBoundLibId(kind === 'template' ? undefined : data.id);
      setCanvasRecipe(null);
      notify('已载入 ' + (data.name || entry.id) + '（' + Object.keys(wf).length + ' 节点）');
    } catch (error: any) {
      notify('载入失败：' + error.message, 'err');
    }
  }

  /**
   * 打开一个 base 工作流：把它的节点图载入画布，参数手填、直接跑。
   * 组里没有内嵌 workflow，所以取该组第一份配方的全量记录（配方基于这张图，图就是本体）。
   */
  /**
   * 画布是唯一入口：任何来源（模板/库/配方/运行记录）都走这里。
   * runInfo = {promptId, record}：带上它，节点才会显示运行高亮与产物。
   */
  /**
   * 把视野适配到这张图的全部节点。
   * 载入别人的图（运行记录 / 配方 / 模板 / 导入）时必须做这一步：否则沿用上一次的平移与缩放，
   * 节点落在视野外，表现就是「点了记录，画布上什么都没有」。
   */
  function fitViewToGraph(graph?: any) {
    const rect = canvasRef.current ? canvasRef.current.getBoundingClientRect() : null;
    if (!rect || rect.width < 80 || rect.height < 80) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [, node] of entriesOf(graph)) {
      const ui = node.__ui || {};
      const size = measure(node, nodesRef.current[node.class_type]);
      const x = Number.isFinite(ui.x) ? ui.x : 0;
      const y = Number.isFinite(ui.y) ? ui.y : 0;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + size.width);
      maxY = Math.max(maxY, y + size.height);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX <= minX || maxY <= minY) return;
    const pad = 48;
    const k = Math.max(0.2, Math.min(1, Math.min(
      (rect.width - pad * 2) / (maxX - minX),
      (rect.height - pad * 2) / (maxY - minY))));
    setView({
      k,
      x: rect.width / 2 - ((minX + maxX) / 2) * k,
      y: rect.height / 2 - ((minY + maxY) / 2) * k,
    });
  }

  function openWorkflowOnCanvas(workflow?: any, label?: any, runInfo?: any) {
    const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : null;
    // 形状守卫挡不住「非空但不是图」（{foo:1} 这类），normalize 会抛错并冒到 click handler；
    // 所以异常边界一起收进 normalizeGraphSafe：载不进就返回 null，由调用方给可读提示。
    const wf = normalizeGraphSafe(graph, nodesRef.current);
    if (wf === null) return false;
    pushUndo();
    setWorkflow(wf);
    setSelected([]);
    setName(label || '载入的工作流');
    setBoundLibId(undefined);
    // 换图即脱钩：从这以后画布不再代表任何既有配方，保存默认只能新建。
    setCanvasRecipe(null);
    setCanvasRun(runInfo || null);
    setMode('graph');
    // 先让节点进渲染，再按新图适配视野（rect 此时是画布真实尺寸）。
    requestAnimationFrame(() => fitViewToGraph(wf));
    return true;
  }

  /** 从一条运行记录载入它的节点图，并记住 promptId（画布据此做高亮与产物）。 */
  function loadRecordToCanvas(record?: any) {
    if (!record || typeof record !== 'object') return;
    const pid = String(record.promptId === undefined || record.promptId === null ? '' : record.promptId);
    const ok = openWorkflowOnCanvas(record.workflow, '运行 ' + (pid === '' ? '记录' : pid.slice(0, 8)), {
      promptId: pid,
      record,
    });
    if (ok) notify('已载入画布：' + (pid === '' ? '这条记录' : pid.slice(0, 8)) + '（节点上会显示运行状态与产物）');
    else notify('这条记录没有可用的节点图', 'err');
  }

  /**
   * 配方 → 画布：配方就是「预置了参数的图」，所以直接装进画布，
   * 参数在节点的 widget 上改，点「运行」就提交（不再有第二套表单）。
   */
  async function openRecipeOnCanvas(recipeId?: any) {
    const id = String(recipeId === undefined || recipeId === null ? '' : recipeId).trim();
    if (id === '') return false;
    try {
      const data = await api('POST', 'recipe', {id});
      if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份配方没有节点图');
      // 名字只写名字本身：来源由 canvasRecipe 状态表达，不再拼「 · 配方」。
      const label = canvasLabel(data);
      const ok = openWorkflowOnCanvas(data.workflow, label);
      if (!ok) throw new Error('节点图里没有可用的节点');
      // openWorkflowOnCanvas 会把 canvasRecipe 清成 null、把 libId 清空（换图即脱钩），
      // 这里紧接着挂回这份配方，并按归属恢复它绑定的工作流 —— 只挂 canvasRecipe 不恢复 libId，
      // 保存时 workflowId 就是空的，会新建一条「X · 配方 · 工作流」。
      const recipe = {
        id: String(data.id || id),
        kind: String(data.kind || 'image'),
        name: String(data.name || ''),
        label: String(label),
        // bind 与 pinned 随画布一起记：保存链要 bind 来取参数、pin 开关要它显示当前状态。
        bind: data.bind !== null && typeof data.bind === 'object' ? data.bind : {},
        pinned: data.pinned === true,
        output: data.output !== null && typeof data.output === 'object' ? data.output : null,
        // 束原文的 workflowId 是权威归属（Ruling 26）；整库快照更弱，只作历史束兜底。
        workflowId: String(data.workflowId || ''),
      };
      setCanvasRecipe(recipe);
      const target = planSaveTarget({
        canvasRecipe: recipe, libId: undefined, attribution: attributionCache, libraryName: nameIndex(),
      });
      setBoundLibId(target.workflowId);
      setShowBottom(false);
      notify('已把配方「' + label + '」载入画布：参数已预置，改节点后点「运行」；'
        + '「存到库」会默认保存回这份配方');
      return true;
    } catch (error: any) {
      notify('载入配方失败：' + error.message, 'err');
      return false;
    }
  }

  /** 打开任意工作流节点（模板 / 库 / 配方 base）：载入画布，参数手填。 */
  async function openWorkflowNode(node?: any) {
    const source = node && typeof node.source === 'string' ? node.source : '';
    const id = node && typeof node.id === 'string' ? node.id : '';
    if (id === '') return;
    try {
      const data = await api('GET', 'workflows?id=' + encodeURIComponent(id)
        + (source === '' ? '' : '&source=' + encodeURIComponent(source)));
      if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份工作流没有节点图');
      const ok = openWorkflowOnCanvas(data.workflow, data.name || id);
      if (!ok) throw new Error('节点图里没有可用的节点');
      setBoundLibId(source === 'library' ? id : undefined);
      setShowBottom(false);
      notify('已载入画布：' + Object.keys(data.workflow).length + ' 节点，参数手填后点「运行」');
    } catch (error: any) {
      notify('打开工作流失败：' + error.message, 'err');
    }
  }

  async function openBaseWorkflow(group?: any) {
    const first = group && Array.isArray(group.recipes) && group.recipes.length > 0 ? group.recipes[0] : undefined;
    if (!first) return;
    try {
      const data = await api('POST', 'recipe', {id: first.id});
      if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份配方没有节点图');
      const wf = normalize(data.workflow, nodesRef.current);
      pushUndo();
      setWorkflow(wf);
      setSelected([]);
      setName(baseWorkflowName(group.recipes, group.nodeCount) + ' · ' + group.nodeCount + ' 节点');
      setBoundLibId(undefined);
      setCanvasRecipe(null);
      setMode('graph');
      setShowBottom(false);
      notify('已载入 ' + group.nodeCount + ' 节点的工作流：参数手填，点「运行」提交');
    } catch (error: any) {
      notify('打开工作流失败：' + error.message, 'err');
    }
  }

  /**
   * 删一个工作流节点：库条目连库记录一起删，挂在它下面的配方（= 它的下一级）一起删；
   * recipe-base（图只存在于配方里）删的就是那组配方。删前确认一次，并把配方数量说清楚。
   */
  async function removeEntry(node?: any, attached?: any, owned?: any) {
    const key = String((node && typeof node === 'object' ? node.id : node) || '');
    if (key === '') return;
    // 数量必须用「签名级总数」（group.signatureRecipeTotal）：服务端 deleteWorkflowWithRecipes 走
    // deleteRecipesBySignature，删一条会连坐同签名其他条目挂的配方。用「归属到这一条」的数会
    // 写着「1 份」实际删 3 份。host 只在同签名第一行记 recipeCount，所以 attached 缺省时逐级退。
    const kids = Number.isFinite(Number(attached))
      ? Number(attached)
      : (Number(node && typeof node === 'object' ? node.recipeCount : 0) || 0);
    // owned 是归属到这一条自己的份数；它与 kids 的差 = 同签名其他条目挂的配方（会被连坐删掉）。
    const shared = Number.isFinite(Number(owned)) ? Math.max(0, kids - Number(owned)) : 0;
    const isBase = Boolean(node && typeof node === 'object' && node.source === 'recipe-base');
    const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm((isBase ? '删除只存在于配方里的工作流图「' : '从工作流库删除「') + key + '」？'
        + '\n' + (kids > 0 ? '它下面（含同一张图的其他条目）的 ' + kids + ' 份配方会一起删除。'
          : '同一张图（结构签名相同）下若有配方，也会一起删除。')
        + (shared > 0 ? '\n其中 ' + shared + ' 份挂在同一张图的其他库条目上：配方按结构签名归属，分不到条目，也会一起删。' : '')
        + '\n已生成的图片/视频不受影响。')
      : true;
    if (!proceed) return;
    try {
      const result = await api('POST', 'library/delete', {id: key, recipes: 'delete'});
      const gone = result && result.recipes && Array.isArray(result.recipes.removed) ? result.recipes.removed.length : 0;
      const stuck = result && result.recipes && Array.isArray(result.recipes.failed) ? result.recipes.failed.length : 0;
      const siblings = result && Number(result.siblingsRemaining) > 0 ? Number(result.siblingsRemaining) : 0;
      notify((isBase ? '已删除工作流图 ' : '已从工作流库删除 ') + key
        + (gone > 0 ? '，并删除 ' + gone + ' 份配方' : '')
        + (siblings > 0 ? '；同一张图还有 ' + siblings + ' 个库条目，它们挂的配方也已一起处理' : '')
        + (stuck > 0 ? '；' + stuck + ' 份配方删不掉，工作流本体已保留' : ''));
      if (libId === key) setBoundLibId(undefined);
      loadLibrary();
    } catch (error: any) {
      notify('删除失败：' + error.message, 'err');
    }
  }

  /** 删磁盘上的工作流文件（模板来源）：不可恢复，确认框说清删的是哪个路径。 */
  async function removeTemplate(node?: any) {
    const id = String((node && node.id) || '');
    if (id === '') return;
    const origin = node && typeof node.origin === 'string' && node.origin !== '' ? node.origin : '';
    const where = origin === '' ? '' : '（' + origin + '）';
    const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm('删除磁盘上的工作流文件「' + id + '」' + where + '？\n这会真的删掉 .json 文件，不可恢复；已生成的图片/视频不受影响。')
      : true;
    if (!proceed) return;
    try {
      await api('POST', 'template/delete', {id});
      notify('已删除工作流文件 ' + id);
      loadLibrary();
    } catch (error: any) {
      notify('删除失败：' + error.message, 'err');
    }
  }

  async function newBlank() {
    pushUndo();
    setWorkflow({});
    setSelected([]);
    setName('未命名工作流');
    setBoundLibId(undefined);
    // 换了图：上一次运行的产物与高亮绝不能再挂到这张新图上。
    setCanvasRun(null);
    setCanvasRecipe(null);
  }

  /** 在已加载的图库里按 taskId 找这条记录的产物（找不到就是 undefined）。 */
  function galleryPickOf(list?: any, promptId?: any) {
    const id = String(promptId === undefined || promptId === null ? '' : promptId);
    if (id === '') return undefined;
    return (Array.isArray(list) ? list : []).find((item: any) => item && String(item.taskId) === id);
  }

  /** 图库里有这条记录的产物：选中它（抽屉收着也展开），别让人自己去翻。 */
  function jumpToGallery(item?: any) {
    if (!item) return;
    setTab('gallery');
    setShowBottom(true);
    setGalleryFolded(false);
    writeFlag(GALLERY_FOLD_KEY, false);
    // 分页/筛选上线后目标可能被挡在页面外：先清条件、复位分页，再定位并直接打开预览。
    setGalleryKind('all');
    setGalleryQuery('');
    setGalleryRange('all');
    setGallerySource('all');
    setGallerySort('new');
    setGalleryPageIndex(1);
    setGallerySel(item.taskId);
    setGalleryView(item);
    notify('已定位到图库里的这条产物：' + String(item.taskId).slice(0, 8));
  }

  /** 用同样的配方再跑一次：切到创作台、选中那份配方，参数是配方默认值（不假装恢复参数）。 */
  function rerunRecipe(recipeId?: any) {
    const id = String(recipeId === undefined || recipeId === null ? '' : recipeId).trim();
    if (id === '') {
      notify('这条记录没写配方 id，无法确定用哪份配方重跑', 'err');
      return;
    }
    openRecipeOnCanvas(id);
  }

  /**
   * 「查看」一条运行：只做一件事——把它的节点图放回画布。
   * 运行中会被高亮、跑完节点上直接出产物；结果 tab 已下线。
   */
  async function loadJob(promptId?: any) {
    const id = String(promptId === undefined || promptId === null ? '' : promptId);
    if (id === '') return;
    let snap = null;
    try {
      const data = await api('GET', 'run?id=' + encodeURIComponent(id));
      if (data !== null && typeof data === 'object') snap = data;
    } catch { snap = null; }
    if (snap === null || snap.workflow === null || typeof snap.workflow !== 'object'
      || Object.keys(snap.workflow).length === 0) {
      notify('这条记录没有落盘的节点图（老记录或别处提交），载不到画布', 'err');
      return;
    }
    loadRecordToCanvas(snap);
  }

  /* ------------------------- render ------------------------- */

  const links = useMemo(() => {
    const list = [];
    for (const [id, node] of entriesOf(workflow)) {
      const def = nodes[node.class_type];
      for (const [key, value] of entriesOf(node.inputs || {})) {
        if (!Array.isArray(value)) continue;
        const srcId = String(value[0]);
        const src = workflow[srcId];
        if (!src) continue;
        const srcDef = nodes[src.class_type];
        const slot = Number(value[1]) || 0;
        const from = portPoint(src, srcDef, 'out', String(slot));
        const to = portPoint(node, def, 'in', key);
        const type = srcDef && srcDef.output ? srcDef.output[slot] : undefined;
        list.push({key: id + ':' + key, from, to, color: TYPE_COLOR[type] || 'var(--cfs-border-strong)'});
      }
    }
    return list;
  }, [workflow, nodes]);

  const pendingFrom = pending && pending.from
    ? portPoint(workflow[pending.from.id], nodes[(workflow[pending.from.id] || {}).class_type], 'out', String(pending.from.slot))
    : null;
  const pendingTo = pending && pending.toInput
    ? portPoint(workflow[pending.toInput.id], nodes[(workflow[pending.toInput.id] || {}).class_type], 'in', pending.toInput.name)
    : null;

  // 画布运行态：只有画布承载的正是这次运行时才挂高亮与产物，避免串台。
  const canvasRunId = canvasRun && canvasRun.promptId !== undefined && canvasRun.promptId !== null
    ? String(canvasRun.promptId) : '';
  const livePromptId = live && live.current && live.current.promptId !== undefined && live.current.promptId !== null
    ? String(live.current.promptId) : '';
  const canvasLive = canvasRunId !== '' && livePromptId === canvasRunId
    && live.current.source !== 'idle' && live.current.stage !== 'idle' ? live.current : null;
  const canvasRunningNode = canvasLive && canvasLive.nodeId !== undefined && canvasLive.nodeId !== null
    ? String(canvasLive.nodeId) : '';

  const canvasOutputs = new Map();
  // (a) 运行中：monitor 的 executed 事件已经缓存了「跑完的那个节点」的产物，先挂上，
  //     这样存图分支跑完就能看到图，不必等整条 prompt 结束。
  if (canvasLive && canvasLive.outputs !== null && typeof canvasLive.outputs === 'object') {
    for (const group of flattenOutputs(canvasLive.outputs, [])) {
      if (!Array.isArray(group.items) || group.items.length === 0) continue;
      const prev = canvasOutputs.get(String(group.nodeId)) || [];
      canvasOutputs.set(String(group.nodeId), [...group.items, ...prev]);
    }
  }
  // (b) 已完成：落盘记录的 outputs 是最终真相，合并在后（同节点排在前面的位置）。
  if (canvasRun && canvasRun.record && canvasRun.record.outputs !== null && typeof canvasRun.record.outputs === 'object') {
    for (const group of flattenOutputs(canvasRun.record.outputs, canvasRun.record.executed || [])) {
      if (!Array.isArray(group.items) || group.items.length === 0) continue;
      const prev = canvasOutputs.get(String(group.nodeId)) || [];
      canvasOutputs.set(String(group.nodeId), [...prev, ...group.items]);
    }
  }

  // 槽位媒体解析挂在当前工作流 / 节点定义 / 本次产物上，逻辑本体是模块级的纯函数。
  const slotMediaOfLocal = (nodeId: any, slotName: any, kindWanted: any) =>
    slotMediaOf({workflow, nodes, outputs: canvasOutputs}, nodeId, slotName, kindWanted);

  const selectedNode = selected.length === 1 ? workflow[selected[0]] : undefined;
  const selectedId = selected.length === 1 ? selected[0] : undefined;

  /* ------------------------- 运行记录 tab ------------------------- */

  const runFiltered = filterRuns(runs, jobQuery);
  // 现在所有任务本质都是「画布任务」：配方只是预加载了参数的同一张图。
  // 所以不再分「配方任务 / 画布任务 / 未知来源」三桶，来源改由每行的标签说明。
  const runMatched = runFiltered.length;
  const runPages = Math.max(1, Math.ceil(runMatched / runPageSize));
  // 页码夹在合法范围里：搜索/删除把总数变小时不会停在空页上。
  const runPageSafe = Math.min(Math.max(1, runPageIndex), runPages);
  const runShownRows = runFiltered.slice((runPageSafe - 1) * runPageSize, runPageSafe * runPageSize);
  const runShownIds = new Set(runShownRows
    .map((run: any) => String(run && run.promptId !== undefined && run.promptId !== null ? run.promptId : '')));

  const runRowNode = (run: any) => {
    const badge = statusBadge(run.status);
    const pid = String(run.promptId === undefined || run.promptId === null ? '' : run.promptId);
    const summary = runSummaryLine(run);
    return h('button', {
      key: 'run:' + pid,
      type: 'button',
      className: 'cfs-run' + (runSel !== '' && pid === runSel ? ' on' : ''),
      title: pid + ' · ' + summary + ' · ' + relativeTime(run.at),
      onClick: async () => {
        if (run.legacy === true) {
          // 老记录没有节点图（旧接口只有元数据），载不进画布；产出去图库看。
          notify('这条是旧记录，没有节点图可载入画布；产物请到「图库」看', 'err');
          return;
        }
        // 再点同一条 = 收起；第一次点 = 展开详情 + 把这张图放回画布。
        if (runSel === pid) {
          setRunSel('');
          setRunDetail(null);
          return;
        }
        const record = await loadRunDetail(pid);
        if (record !== undefined && record !== null) loadRecordToCanvas(record);
      },
    },
      h('span', {className: 'when'}, relativeTime(run.at)),
      h('span', {className: badge.className}, badge.text),
      h('span', {className: 'pid'}, pid.slice(0, 8)),
      h('span', {className: 'what'}, summary));
  };
  /** 详情块只建一次：插在被选中那一行下面，而不是整个列表的末尾。 */
  const runDetailBlock = (pid: any) => h('div', {key: 'rdetail:' + pid, className: 'cfs-detail'},
    ...runDetailSections(runDetail, {
      expanded: detailExpanded,
      busy: runDetailBusy,
      onCopy: copyPromptId,
      onPreview: (item: any) => setPreview(item),
      onToggleNodes: () => setDetailExpanded(!detailExpanded),
      onLoadCanvas: (record: any) => loadRecordToCanvas(record),
      onRefresh: () => loadRunDetail(runSel, true),
      onDelete: (pid: any) => deleteRunRecord(pid),
      onClose: () => { setRunSel(''); setRunDetail(null); },
    }));

  const rowPid = (run: any) => String(run && run.promptId !== undefined && run.promptId !== null ? run.promptId : '');

  const runGroupBlock = (key: any, title: any, folded: any, onToggle: any, rows: any, emptyText: any) => [
    h('button', {key: 'rgh:' + key, className: 'cfs-drawer',
      title: (folded ? '展开' : '收起') + title,
      onClick: onToggle},
      (folded ? '▸ ' : '▾ ') + title + ' · ' + rows.length),
    // 组收起：整块（含已展开的详情）一起藏起来；runSel 不动，
    // 所以再展开时原来那条仍然是展开状态。
    folded
      ? null
      : (rows.length === 0
        ? h('div', {key: 'rge:' + key, className: 'cfs-empty'}, emptyText)
        : jobListNodes(rows, (run: any) => (rowPid(run) === runSel
          ? [runRowNode(run), runDetailBlock(runSel)]
          : [runRowNode(run)]), 'rlist:' + key)),
  ];
  const jobsNodes = runs.length === 0 && !runsLegacy
    ? [h('div', {key: 'rempty', className: 'cfs-empty'}, '没有任务记录')]
    : [
      // 「清理无产物的记录」：把图库删空之后，任务列表里那些点开没产物的历史记录一键收敛。
      // 走服务端 runs/prune（判据：曾经有产物 + 现在一个文件都没有），不做前端过滤。
      h('div', {key: 'rbar', style: {width: '100%', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap'}},
        h('input', {key: 'rq', className: 'cfs-search cfs-gsearch', value: jobQuery,
          placeholder: '搜索运行（配方 / promptId / 日期）…',
          onChange: (event: any) => { setJobQuery(event.target.value); setRunPageIndex(1); }}),
        h('span', {key: 'rcount', className: 'cfs-tag'},
          (jobQuery.trim() === '' ? '共 ' : '匹配 ') + runMatched + ' 条'),
        // 一键收敛：图库删空之后，任务列表里那些「点开没产物」的历史记录不再能靠手动逐条删。
        // 判据在服务端（曾经有产物 + 现在一个文件都没有），前端不做任何过滤。
        h('button', {key: 'rprune', type: 'button', className: 'cfs-btn',
          title: '清理「产物已经没了、记录还挂着」的历史记录；从没产出过的失败记录不动，还在跑的只标 orphaned',
          onClick: async () => {
            try {
              const data: any = await api('POST', 'runs/prune');
              const n = Number(data && data.droppedCount !== undefined ? data.droppedCount : 0);
              notify(n > 0 ? '已清理 ' + n + ' 条无产物的记录' : '没有可清理的记录：剩下那些要么还有产物，要么从没产出过');
              await loadRuns();
            } catch (error: any) {
              notify(String(error && error.message ? error.message : error), 'err');
            }
          }}, '清理无产物记录')),
      // 旧接口兜底时明说一句：这批记录本来就没有工作流与输出。
      runsLegacy
        ? h('div', {key: 'rlegacy', className: 'cfs-empty',
          style: {padding: '0', textAlign: 'left', width: '100%'}}, RUN_LEGACY_NOTICE)
        : null,
      ...runGroupBlock('all', '运行记录', jobAllFolded, () => {
        const next = !jobAllFolded;
        setJobAllFolded(next);
        writeFlag(JOB_ALL_FOLD_KEY, next);
      }, runShownRows, '还没有运行记录'),
      runMatched === 0
        ? h('div', {key: 'rnone', className: 'cfs-empty'}, '没有匹配的运行记录：换个关键词，或清空搜索框')
        : null,
      // 分页条与图库同一套外观（.cfs-pager 已居中）。
      runMatched === 0
        ? null
        : h('div', {key: 'rpager', className: 'cfs-pager', role: 'group', 'aria-label': '运行记录分页'},
          h('button', {key: 'rprev', type: 'button', className: 'cfs-btn',
            disabled: runPageSafe <= 1,
            title: '上一页',
            onClick: () => setRunPageIndex(Math.max(1, runPageSafe - 1))}, '‹ 上一页'),
          h('span', {key: 'rpos', className: 'cfs-tag', 'aria-live': 'polite'},
            '第 ' + runPageSafe + ' / ' + runPages + ' 页 · 共 ' + runMatched + ' 条'),
          h('button', {key: 'rnext', type: 'button', className: 'cfs-btn',
            disabled: runPageSafe >= runPages,
            title: '下一页',
            onClick: () => setRunPageIndex(Math.min(runPages, runPageSafe + 1))}, '下一页 ›'),
          h('label', {key: 'rsize', className: 'cfs-tag'}, '每页 ',
            h('select', {className: 'cfs-select', value: String(runPageSize),
              'aria-label': '运行记录每页条数',
              onChange: (event: any) => {
                const next = Number(event.target.value);
                setRunPageSize(Number.isFinite(next) && next > 0 ? next : JOB_PAGE_SIZE);
                setRunPageIndex(1);
              }},
              ...[20, 50, 100].map((n: any) => h('option', {key: n, value: String(n)}, String(n)))))),
      // 兜底：选中行被分页挤出本页时，详情仍然能看到（否则点了没反应）。
      runSel !== '' && !runShownIds.has(runSel) && !jobAllFolded ? runDetailBlock(runSel) : null,
    ];

  /* ------------------------- 图库 tab ------------------------- */

  /**
   * 分页在服务端，这里只剩最小派生：
   *   galleryPage    —— 当前页（服务端已过滤、排序、切片）；
   *   galleryVisible —— 语义别名，供预览翻页与批量操作沿用；
   *   galleryById    —— taskId → 条目，选中与预览查找 O(1)。
   * 原来的 rows / facets / visible 三遍本地计算，整套搬进了 gallery.js 的 queryGallery。
   */
  const galleryPage = gallery;
  const galleryVisible = gallery;

  /**
   * 翻页 / 换每页条数之后把图库滚回顶部。
   * 滚动发生在本组件之外的抽屉上（.cfs-body），所以从点到的按钮往上找第一个可滚动祖先；
   * 不额外挂 ref —— Page 的 hook 构成是静态契约（m4b4 R1），不能为滚动再加一个 useRef。
   */
  function scrollGalleryToTop(node?: any) {
    let el = node;
    for (let guard = 0; el && typeof el === 'object' && guard < 24; guard += 1) {
      const height = Number(el.clientHeight);
      const scrollHeight = Number(el.scrollHeight);
      if (Number.isFinite(height) && height > 0 && scrollHeight > height) { el.scrollTop = 0; return; }
      el = el.parentElement;
    }
  }
  const galleryById = useMemo(() => {
    const map = new Map();
    for (const item of galleryPage) {
      const id = String((item && item.taskId) || '');
      if (id !== '' && !map.has(id)) map.set(id, item);
    }
    return map;
  }, [galleryPage]);
  const galleryGroups = useMemo(
    () => (galleryGroup ? groupGalleryByTime(galleryPage) : []),
    [galleryPage, galleryGroup],
  );
  // 选中态按全量查：预览翻页或从任务记录跳过来时，目标可能不在当前页。
  const galleryPick = gallerySel === '' ? undefined : galleryById.get(gallerySel);
  const galleryMeta = galleryPick && galleryPick.meta && typeof galleryPick.meta === 'object' ? galleryPick.meta : null;
  const galleryFiltered = galleryQuery.trim() !== '' || galleryKind !== 'all'
    || gallerySource !== 'all' || galleryRange !== 'all';
  // 抽屉里生效了几项：按钮上直接显示，不点开也知道有筛选在起作用。
  const galleryFilterCount = (gallerySource !== 'all' ? 1 : 0) + (galleryRange !== 'all' ? 1 : 0)
    + (galleryGroup ? 1 : 0) + (galleryCanvas ? 1 : 0);

  // 空结果时把"到底筛了什么"写清楚，并给一键重置。
  const galleryFilterSummary = [
    galleryKind === 'all' ? '' : '类型 ' + (galleryKind === 'image' ? '图像' : '视频'),
    gallerySource === 'all' ? '' : '来源 ' + GALLERY_SOURCE_LABEL_ANY[gallerySource],
    galleryRange === 'all' ? '' : '时间 ' + GALLERY_RANGE_LABEL_ANY[galleryRange],
    galleryQuery.trim() === '' ? '' : '搜索「' + galleryQuery.trim() + '」',
    galleryGroup ? '按时间分组' : '',
    galleryCanvas ? '含画布产物' : '',
  ].filter((text: any) => text !== '').join(' · ');

  /**
   * 搜索防抖：输入值立刻上屏，过滤值 120ms 后跟上。
   * 原来的写法是每敲一个字符就重排 + 重建整张网格，中文输入法连续输入时尤其卡。
   * 清空搜索立刻生效（点了清除不该还要等 120ms）。
   */
  useEffect(() => {
    if (galleryQueryInput === '') {
      setGalleryQuery('');
      setGalleryPageIndex(1);
      return undefined;
    }
    const timer = setTimeout(() => {
      setGalleryQuery(galleryQueryInput);
      // 换了搜索词就该回到第一页：留在第 7 页看新结果等于什么都没搜到。
      setGalleryPageIndex(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [galleryQueryInput]);

  /**
   * 筛选不再「自动纠正」：以前换类型后若来源 / 时间恰好为空，会偷偷把用户刚点的选择改回
   * 「全部」再弹一句提示——点下去就被系统推翻，这正是割裂感的来源。
   * 现在保留用户的选择，出口放到空态里的「移除这一个筛选」。
   */
  const gallerySearchPending = galleryQueryInput !== galleryQuery;

  function resetGalleryFilters() {
    // 搜索也是筛选的一部分：重置要连它一起清，否则点完还是一片空。
    setGalleryQueryInput('');
    setGalleryQuery('');
    setGallerySource('all');
    writeText(GALLERY_SOURCE_KEY, 'all');
    setGalleryRange('all');
    writeText(GALLERY_RANGE_KEY, 'all');
    setGalleryGroup(false);
    writeFlag(GALLERY_GROUP_KEY, false);
    setGalleryCanvas(false);
    writeFlag(GALLERY_CANVAS_KEY, false);
    setGallerySel('');
    setGalleryPageIndex(1);
  }
  // 已选的 file 集合：格子判定从 O(n) 的 includes 变成 O(1)。
  const galleryCheckedSet = useMemo(() => new Set(galleryChecked), [galleryChecked]);
  const galleryVisibleFiles = useMemo(
    () => new Set(galleryVisible.map((item: any) => (item && item.file) || '')),
    [galleryVisible],
  );
  const galleryCheckedHidden = galleryChecked.reduce(
    (count: any, file: any) => (galleryVisibleFiles.has(file) ? count : count + 1), 0,
  );
  const galleryAllSelected = galleryVisibleFiles.size > 0
    && [...galleryVisibleFiles].every((file: any) => galleryCheckedSet.has(file));

  /**
   * 传给 GalleryCell 的回调必须引用稳定，否则 memo 每次都失效（60 格全重画）。
   * 函数体通过 ref 取当前实现，闭包永远是最新那份（Shift 连选要读最新的 galleryVisible）。
   */
  const galleryHandlers = useRef({open: null, del: null, check: null});
  galleryHandlers.current = {
    open: openGalleryViewer,
    del: removeGalleryItem,
    check: toggleGalleryCheck,
  };
  const galleryCellOpen = useCallback((item: any) => galleryHandlers.current.open(item), []);
  const galleryCellDelete = useCallback((item: any) => galleryHandlers.current.del(item), []);
  const galleryCellCheck = useCallback((item: any, event: any) => galleryHandlers.current.check(item, event), []);

  // 空结果时给「移除这一个筛选」的 chip：比一句笼统的「重置筛选」精确。
  const galleryFilterChips = [
    galleryQuery.trim() === '' ? null : {
      key: 'q', label: '搜索「' + galleryQuery.trim() + '」',
      clear: () => { setGalleryQueryInput(''); setGalleryQuery(''); },
    },
    galleryKind === 'all' ? null : {
      key: 'k', label: '类型：' + (galleryKind === 'image' ? '图像' : '视频'),
      clear: () => { setGalleryKind('all'); setGalleryPageIndex(1); },
    },
    gallerySource === 'all' ? null : {
      key: 's', label: '来源：' + GALLERY_SOURCE_LABEL_ANY[gallerySource],
      clear: () => { setGallerySource('all'); writeText(GALLERY_SOURCE_KEY, 'all'); },
    },
    galleryLink === 'all' ? null : {
      key: 'l', label: '关联：' + GALLERY_LINK_LABEL_ANY[galleryLink],
      clear: () => { setGalleryLink('all'); writeText(GALLERY_LINK_KEY, 'all'); setGalleryPageIndex(1); },
    },
    galleryRange === 'all' ? null : {
      key: 'r', label: '时间：' + GALLERY_RANGE_LABEL_ANY[galleryRange],
      clear: () => { setGalleryRange('all'); writeText(GALLERY_RANGE_KEY, 'all'); },
    },
    galleryCanvas ? {
      key: 'c', label: '含画布产物',
      clear: () => { setGalleryCanvas(false); writeFlag(GALLERY_CANVAS_KEY, false); setGalleryPageIndex(1); },
    } : null,
    galleryGroup ? {
      key: 'g', label: '按时间分组',
      clear: () => { setGalleryGroup(false); writeFlag(GALLERY_GROUP_KEY, false); },
    } : null,
  ].filter((chip: any) => chip !== null);

  const galleryNodes = [
    // 抽屉就在图库 tab 内部：跟底部面板自己的「收起/展开」按钮各管各的，互不覆盖。
    h('button', {
      key: 'gfold', className: 'cfs-drawer',
      title: galleryFolded ? '展开图库' : '收起图库（只留这一行摘要）',
      onClick: () => {
        const next = !galleryFolded;
        setGalleryFolded(next);
        writeFlag(GALLERY_FOLD_KEY, next);
      },
    }, (galleryFolded ? '▸ ' : '▾ ') + '图库 · ' + galleryTotalAll + ' 项'
      + (galleryFiltered ? ' · 匹配 ' + galleryVisible.length : '')),
    galleryFolded ? null : h('div', {key: 'ghead', className: 'cfs-gtools'},
      // 主行只放高频操作：类型 / 搜索 / 筛选 / 排序 / 刷新 / 计数。
      h('div', {key: 'grow1', className: 'cfs-grow'},
        h('div', {key: 'gseg', className: 'cfs-gseg', role: 'group', 'aria-label': '产物类型'},
          ...['all', 'image', 'video'].map((kind: any) => {
            const label = kind === 'all' ? '全部' : kind === 'image' ? '图像' : '视频';
            const count = (galleryFacets.kindCount && galleryFacets.kindCount[kind]) || 0;
            return h('button', {
              key: kind,
              type: 'button',
              className: galleryKind === kind ? 'on' : '',
              'aria-pressed': galleryKind === kind,
              title: label + '：' + count + ' 项',
              onClick: () => { setGalleryKind(kind); setGalleryPageIndex(1); },
            }, label, h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
          })),
        // 关联：未关联单独一栏（服务端 facets.linkCount 给计数，原因分布在 title 里）。
        h('div', {key: 'glseg', className: 'cfs-gseg', role: 'group', 'aria-label': '关联状态'},
          ...GALLERY_LINKS.map((value: any) => {
            const count = (galleryFacets.linkCount && galleryFacets.linkCount[value]) || 0;
            return h('button', {
              key: 'l:' + value,
              type: 'button',
              className: galleryLink === value ? 'on' : '',
              'aria-pressed': galleryLink === value,
              title: GALLERY_LINK_LABEL_ANY[value] + '：' + count + ' 项',
              onClick: () => {
                setGalleryLink(value);
                writeText(GALLERY_LINK_KEY, value);
                setGalleryPageIndex(1);
              },
            }, GALLERY_LINK_LABEL_ANY[value], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
          })),
        // 搜索：输入立刻上屏，过滤 120ms 后跟上；有内容时给清除按钮（Esc 同效）。
        h('div', {key: 'gsearchwrap', className: 'cfs-gsearchwrap'},
          h('input', {key: 'gsearch', type: 'search', className: 'cfs-search cfs-gsearch',
            value: galleryQueryInput,
            placeholder: '搜索 prompt / 配方 / 文件名…',
            'aria-label': '搜索图库',
            enterKeyHint: 'search',
            onChange: (event: any) => { setGalleryQueryInput(event.target.value); setGalleryPageIndex(1); },
            onKeyDown: (event: any) => {
              if (event.key === 'Escape' && galleryQueryInput !== '') {
                event.stopPropagation();
                setGalleryQueryInput('');
                setGalleryQuery('');
              }
            }}),
          galleryQueryInput === '' ? null : h('button', {key: 'gclear', type: 'button', className: 'cfs-gclear',
            title: '清除搜索（Esc）', 'aria-label': '清除搜索',
            onClick: () => { setGalleryQueryInput(''); setGalleryQuery(''); }}, '✕')),
        gallerySearchPending
          ? h('span', {key: 'gpending', className: 'cfs-tag', role: 'status'}, '筛选中…')
          : null,
        h('button', {key: 'gfilt', type: 'button',
          className: 'cfs-btn' + (galleryFilterOpen || galleryFilterCount > 0 ? ' p' : ''),
          'aria-expanded': galleryFilterOpen,
          title: '来源 / 时间范围 / 分组',
          onClick: () => setGalleryFilterOpen(!galleryFilterOpen)},
          '筛选' + (galleryFilterCount > 0 ? ' · ' + galleryFilterCount : '')),
        h('select', {key: 'gsort', className: 'cfs-select', value: gallerySort,
          'aria-label': '排序方式',
          onChange: (event: any) => {
            setGallerySort(event.target.value);
            writeText(GALLERY_SORT_KEY, event.target.value);
            setGalleryPageIndex(1);
          }}, ...GALLERY_SORTS.map((sort: any) => h('option', {key: sort, value: sort}, GALLERY_SORT_LABEL_ANY[sort]))),
        h('button', {key: 'grefresh', type: 'button', className: 'cfs-btn', disabled: galleryBusy,
          title: '重新扫描产物目录',
          onClick: () => loadGallery({fresh: true})},
          galleryBusy ? '刷新中…' : '刷新'),
        // 选择模式的唯一入口：点它就全选本页，格子随即长出勾选框。
        gallerySelectMode
          ? null
          : h('button', {key: 'gsel', type: 'button', className: 'cfs-btn',
            title: '进入选择模式（本页 ' + galleryVisible.length + ' 项，进来后默认不勾选）',
            onClick: () => enterGallerySelect(false)}, '选择'),
        h('span', {key: 'gsp', className: 'cfs-sp'}),
        h('span', {key: 'gcount', className: 'cfs-tag'},
          (galleryFiltered ? '匹配 ' + galleryTotal + ' / ' : '共 ') + galleryTotalAll + ' 项'
          + ' · 本页 ' + galleryPage.length)),
      // 刷新中但已有内容：顶部一条细进度，不清空、不遮挡、不跳滚动。
      galleryBusy && galleryLoaded
        ? h('div', {key: 'gbar', className: 'cfs-gbar', role: 'status', 'aria-label': '正在刷新图库'})
        : null,
      galleryFilterOpen ? h('div', {key: 'gfilters', className: 'cfs-gfilters'},
        h('span', {key: 'lblsrc', className: 'cfs-gtaglbl'}, '来源'),
        ...GALLERY_SOURCES.map((source: any) => {
          const count = (galleryFacets.sourceCount && galleryFacets.sourceCount[source]) || 0;
          return h('button', {
            key: 'gsrc:' + source,
            className: 'cfs-btn' + (gallerySource === source ? ' p' : ''),
            title: GALLERY_SOURCE_LABEL_ANY[source] + '：' + count + ' 项',
            'aria-pressed': gallerySource === source,
            onClick: () => {
              setGallerySource(source);
              writeText(GALLERY_SOURCE_KEY, source);
              setGalleryPageIndex(1);
            },
          }, GALLERY_SOURCE_LABEL_ANY[source], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
        }),
        h('button', {key: 'gcanvas', className: 'cfs-btn' + (galleryCanvas ? ' p' : ''),
          'aria-pressed': galleryCanvas,
          title: '连同 ComfyUI output 目录一起列（画布提交的产物，没有参数侧车）',
          onClick: () => {
            const next = !galleryCanvas;
            setGalleryCanvas(next);
            writeFlag(GALLERY_CANVAS_KEY, next);
            setGalleryPageIndex(1);
          }},
          '包含画布产物'),
        h('span', {key: 'sep1', className: 'cfs-gsep'}),
        h('span', {key: 'lblrange', className: 'cfs-gtaglbl'}, '时间'),
        ...GALLERY_RANGES.map((range: any) => {
          const count = (galleryFacets.rangeCount && galleryFacets.rangeCount[range]) || 0;
          return h('button', {
            key: 'grange:' + range,
            className: 'cfs-btn' + (galleryRange === range ? ' p' : ''),
            title: GALLERY_RANGE_LABEL_ANY[range] + '：' + count + ' 项',
            'aria-pressed': galleryRange === range,
            onClick: () => {
              setGalleryRange(range);
              writeText(GALLERY_RANGE_KEY, range);
              setGalleryPageIndex(1);
            },
          }, GALLERY_RANGE_LABEL_ANY[range], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
        }),
        h('span', {key: 'sep2', className: 'cfs-gsep'}),
        h('button', {key: 'ggroup', className: 'cfs-btn' + (galleryGroup ? ' p' : ''),
          'aria-pressed': galleryGroup,
          title: '按今天 / 最近 7 天 / 最近 30 天 / 更早 分组显示',
          onClick: () => {
            const next = !galleryGroup;
            setGalleryGroup(next);
            writeFlag(GALLERY_GROUP_KEY, next);
          }}, '按时间分组'),
        galleryFilterCount > 0
          ? h('button', {key: 'greset', className: 'cfs-btn', onClick: resetGalleryFilters}, '重置筛选')
          : null)
      : null),
    // 四态：首次加载给骨架、失败给重试、空库给引导、筛空给「哪一项在挡路」。
    galleryFolded ? null : (galleryError !== ''
      ? h('div', {key: 'gerr', className: 'cfs-empty', role: 'alert'},
        h('div', {}, '图库加载失败：' + galleryError),
        h('button', {key: 'gretry', className: 'cfs-btn p', style: {marginTop: 6},
          onClick: () => loadGallery({fresh: true})}, '重试'))
      : galleryBusy && !galleryLoaded
        ? h('div', {key: 'gskel', className: 'cfs-ggrid', 'aria-hidden': 'true'},
          ...Array.from({length: 12}, (_: any, index: any) => h('div', {key: 'sk' + index, className: 'cfs-gskel'})))
        : galleryTotalAll === 0
          ? h('div', {key: 'gempty', className: 'cfs-empty'},
            galleryBusy ? '正在读图库…' : '图库是空的：生成一次后产物会出现在这里')
          : galleryVisible.length === 0
            ? h('div', {key: 'gnone', className: 'cfs-empty'},
              h('div', {}, '没有符合当前筛选的产物'),
              galleryFilterSummary === '' ? null
                : h('div', {key: 'gwhy', className: 'cfs-gemptyhint'}, galleryFilterSummary),
              h('div', {key: 'gchips', className: 'cfs-gchips'},
                ...galleryFilterChips.map((chip: any) => h('button', {
                  key: 'c:' + chip.key,
                  type: 'button',
                  className: 'cfs-btn',
                  title: '移除这个筛选条件',
                  onClick: chip.clear,
                }, chip.label + ' ✕'))),
              h('button', {key: 'greset2', className: 'cfs-btn p', style: {marginTop: 6},
                onClick: resetGalleryFilters}, '重置全部筛选'))
            : h('div', {key: 'ggridwrap', className: 'cfs-gwrap'},
              galleryGroup
                ? galleryGroups.map((bucket: any) => h('div', {key: 'gb:' + bucket.key, className: 'cfs-gbucket'},
                  h('div', {className: 'cfs-gbhead'}, bucket.label + ' · ' + bucket.items.length + ' 项'),
                  h('div', {className: 'cfs-ggrid', role: 'list'},
                    ...bucket.items.map((item: any) => h(GalleryCell, {
                      key: item.taskId + ':' + item.file,
                      item,
                      selected: gallerySel === item.taskId,
                      checked: galleryCheckedSet.has(item.file),
                      selectMode: gallerySelectMode,
                      onOpen: galleryCellOpen,
                      onDelete: galleryCellDelete,
                      onCheck: galleryCellCheck,
                    })))))
                : galleryGridNode({
                  items: galleryPage,
                  selected: gallerySel,
                  checkedFiles: galleryCheckedSet,
                  selectMode: gallerySelectMode,
                  onOpen: galleryCellOpen,
                  onDelete: galleryCellDelete,
                  onCheck: galleryCellCheck,
                  // 列数不在这里注入：面板宽度决定列数（560px 是 4 列、1580px 是 9 列），
                  // 由 GalleryGrid 挂载后按真实宽度实测。写死常量会让虚拟窗口把整页切少，
                  // 剩下的高度变成 padding-bottom 空白 —— 分页后正好落进那片空区就是白屏。
                }),
              // 分页条：后端分页之后，滚动加载换成了明确的翻页。
              h('div', {key: 'gpager', className: 'cfs-pager', role: 'group', 'aria-label': '分页'},
                h('button', {key: 'prev', type: 'button', className: 'cfs-btn',
                  disabled: galleryBusy || galleryPageIndex <= 1,
                  title: '上一页',
                  onClick: (event: any) => { scrollGalleryToTop(event && event.currentTarget); setGalleryPageIndex(Math.max(1, galleryPageIndex - 1)); }}, '‹ 上一页'),
                h('span', {key: 'pos', className: 'cfs-tag', 'aria-live': 'polite'},
                  '第 ' + galleryPageIndex + ' / ' + galleryPages + ' 页 · 共 ' + galleryTotal + ' 项'),
                h('button', {key: 'next', type: 'button', className: 'cfs-btn',
                  disabled: galleryBusy || galleryPageIndex >= galleryPages,
                  title: '下一页',
                  onClick: (event: any) => { scrollGalleryToTop(event && event.currentTarget); setGalleryPageIndex(Math.min(galleryPages, galleryPageIndex + 1)); }}, '下一页 ›'),
                h('span', {key: 'sp', className: 'cfs-sp'}),
                h('label', {key: 'size', className: 'cfs-tag'}, '每页 ',
                  h('select', {className: 'cfs-select', value: String(galleryPageSize),
                    'aria-label': '每页条数',
                    onChange: (event: any) => {
                      const next = Number(event.target.value);
                      scrollGalleryToTop(event && event.currentTarget);
                      setGalleryPageSize(Number.isFinite(next) && next > 0 ? next : GALLERY_PAGE_SIZE);
                      setGalleryPageIndex(1);
                    }},
                    ...[24, 48, 60, 96].map((n: any) => h('option', {key: n, value: String(n)}, String(n)))))))),
    // 选择模式的操作条：进入模式就出现（哪怕一条没选），退出才算结束。
    gallerySelectMode && !galleryFolded
      ? h('div', {key: 'gbatchbar', className: 'cfs-gbatch', role: 'region', 'aria-label': '批量操作'},
        h('span', {'aria-live': 'polite'},
          galleryChecked.length === 0
            ? '选择模式：点卡片任意位置即可选中'
            : '已选 ' + galleryChecked.length + ' 条'
              + (galleryCheckedHidden > 0 ? '（其中 ' + galleryCheckedHidden + ' 条不在本页）' : '')),
        h('span', {className: 'cfs-sp'}),
        h('button', {key: 'ball', type: 'button', className: 'cfs-btn',
          title: galleryAllSelected ? '取消全选本页（' + galleryVisible.length + ' 项）' : '全选本页（' + galleryVisible.length + ' 项）',
          onClick: toggleSelectAllVisible}, galleryAllSelected ? '取消全选' : '全选'),
        h('button', {key: 'binv', type: 'button', className: 'cfs-btn',
          title: '反选本页',
          onClick: () => {
            const visible = new Set(galleryVisible.map((item: any) => (item && item.file) || ''));
            setGalleryChecked((prev: any) => {
              const set = new Set(prev);
              for (const file of visible) { if (set.has(file)) set.delete(file); else set.add(file); }
              return [...set];
            });
          }}, '反选'),
        h('button', {key: 'bdel', type: 'button', className: 'cfs-btn cfs-danger',
          disabled: galleryChecked.length === 0,
          title: galleryChecked.length === 0 ? '先选中要删的产物' : '删除勾选的产物（5 秒内可在提示条上撤销）',
          onClick: () => {
            const wanted = new Set(galleryChecked);
            const onPage = gallery.filter((item: any) => wanted.has(item.file));
            const offPage = galleryChecked.filter((file: any) => !galleryVisibleFiles.has(file));
            removeGalleryItems(onPage, offPage);
          }}, '删除 ' + galleryChecked.length + ' 条'),
        h('button', {key: 'bclose', type: 'button', className: 'cfs-btn',
          title: '退出选择模式（Esc）', onClick: exitGallerySelect}, '退出选择')) : null,
    galleryFolded || galleryPick === undefined ? null : h(GalleryPanel, {
      key: 'gpanel', pick: galleryPick, meta: galleryMeta,
      onReuse: reuseParams, onDefaults: defaultsFor, onOpenViewer: openGalleryViewer,
      onRecover: recoverGalleryItem, recovering: galleryRecovering,
      recovery: galleryRecovery[String((galleryPick && galleryPick.file) || '')] ?? null,
    }),
  ];

  // 预览翻页序列 = 当前页的顺序：分页之后 ←/→ 在页内循环，跨页请先用分页条翻。
  const galleryIndex = galleryView === null ? -1
    : galleryVisible.findIndex((item: any) => item.taskId === galleryView.taskId && item.file === galleryView.file);

  /** 预览浮窗拖动：只有按住标题栏才移动；按钮/链接/播放器不触发。 */
  function onGvHeadDown(event?: any) {
    if (event.button !== 0) return;
    if (event.target && event.target.closest && event.target.closest('button,a,input,video')) return;
    const box = event.currentTarget && event.currentTarget.closest ? event.currentTarget.closest('.cfs-gvbox') : null;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    event.preventDefault();
    // 抓住指针：快速甩动时事件不会丢给 DSH 的其它区域，拖动不会中断。
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
      gvDragRef.current = {dx: event.clientX - rect.left, dy: event.clientY - rect.top, node: event.currentTarget, pointerId: event.pointerId};
    } catch {
      gvDragRef.current = {dx: event.clientX - rect.left, dy: event.clientY - rect.top, node: null, pointerId: event.pointerId};
    }
    setGalleryViewPos({x: rect.left, y: rect.top, w: rect.width});
  }

  function onGvMove(event?: any) {
    const drag = gvDragRef.current;
    if (drag === null) return;
    setGalleryViewPos((prev: any) => {
      if (prev === null) return prev;
      const maxX = Math.max(0, (window.innerWidth || 1600) - prev.w);
      const maxY = Math.max(0, (window.innerHeight || 900) - 48);
      return {...prev,
        x: Math.max(0, Math.min(maxX, event.clientX - drag.dx)),
        y: Math.max(0, Math.min(maxY, event.clientY - drag.dy))};
    });
  }

  function onGvUp() {
    const drag = gvDragRef.current;
    // 捕获是在标题栏上申请的，就得在标题栏上释放（作用在遮罩上是空操作）。
    if (drag && drag.node && typeof drag.node.releasePointerCapture === 'function') {
      try { drag.node.releasePointerCapture(drag.pointerId); } catch { /* 已释放 */ }
    }
    gvDragRef.current = null;
  }

  function closeGalleryView() {
    setGalleryView(null);
    setGalleryViewPos(null);
    gvDragRef.current = null;
  }

  function stepGallery(delta?: any) {
    if (galleryIndex < 0 || galleryVisible.length === 0) return;
    const next = galleryVisible[(galleryIndex + delta + galleryVisible.length) % galleryVisible.length];
    setGalleryView(next);
    setGallerySel(next.taskId);
  }

  /**
   * 预览打开期间的四件事：锁住背后的滚动、把焦点关进浮层、键盘操作、关掉后还原焦点。
   * 少任何一件，用键盘或触控板的人就会觉得「这个浮窗很毛」——背景在动、Tab 跑丢、Esc 找不到。
   */
  useEffect(() => {
    if (galleryView === null) return undefined;
    const previousOverflow = document.body.style.overflow;
    const previousOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'contain';
    const box = galleryViewBoxRef.current;
    const focusables = () => (box === null ? [] : Array.from(
      box.querySelectorAll('button, a[href], video[controls], [tabindex]:not([tabindex="-1"])'),
    )).filter((node: any) => !node.disabled);
    const close = box === null ? null : box.querySelector('.cfs-gvclose');
    if (close && typeof close.focus === 'function') close.focus();

    const onKeyDown = (event: any) => {
      if (event.key === 'Escape') { event.preventDefault(); closeGalleryView(); return; }
      if (event.key === 'ArrowLeft') { event.preventDefault(); stepGallery(-1); return; }
      if (event.key === 'ArrowRight') { event.preventDefault(); stepGallery(1); return; }
      if (event.key === 'Home') {
        event.preventDefault();
        if (galleryVisible.length > 0) { setGalleryView(galleryVisible[0]); setGallerySel(galleryVisible[0].taskId); }
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        if (galleryVisible.length > 0) {
          const last = galleryVisible[galleryVisible.length - 1];
          setGalleryView(last);
          setGallerySel(last.taskId);
        }
        return;
      }
      // Delete 与格子上的 ✕ 走同一条「乐观删除 + 可撤销」路径；播放器里的删除键留给视频。
      if ((event.key === 'Delete') && !(event.target && event.target.closest && event.target.closest('video'))) {
        event.preventDefault();
        removeGalleryItem(galleryView);
        return;
      }
      if (event.key === 'Tab') {
        const list = focusables();
        if (list.length === 0) return;
        const at = list.indexOf(document.activeElement);
        if (event.shiftKey && (at <= 0)) { event.preventDefault(); (list[list.length - 1] as HTMLElement).focus(); }
        else if (!event.shiftKey && (at === list.length - 1 || at === -1)) { event.preventDefault(); (list[0] as HTMLElement).focus(); }
        return;
      }
      if (event.key === 'Enter') {
        if (typeof galleryView.url === 'string' && galleryView.url !== '') {
          window.open(galleryView.url, '_blank', 'noopener');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      document.body.style.overscrollBehavior = previousOverscroll;
      const back = galleryViewReturnRef.current;
      if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
    };
  }, [galleryView, galleryIndex, galleryVisible]);

  /** 预加载前后各一张：按 ←/→ 时不用等网络，翻页手感才连得上。 */
  useEffect(() => {
    if (galleryView === null || galleryIndex < 0 || galleryVisible.length < 2) return;
    for (const delta of [-1, 1]) {
      const next = galleryVisible[(galleryIndex + delta + galleryVisible.length) % galleryVisible.length];
      if (next && next.kind !== 'video' && typeof next.url === 'string' && next.url !== '') {
        const image = new Image();
        image.src = next.url;
      }
    }
  }, [galleryView, galleryIndex, galleryVisible]);

  /**
   * 图库区域内的快捷键：Ctrl/Cmd+A 全选筛选结果、Esc 清空选择。
   * 只在焦点落在图库内时生效，不抢宿主的全选与 Esc。
   */
  useEffect(() => {
    if (galleryFolded) return undefined;
    const onKeyDown = (event: any) => {
      if (galleryView !== null) return;
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      if (!target.closest('.cfs-gwrap, .cfs-gtools')) return;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
      if ((event.key === 'a' || event.key === 'A') && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        enterGallerySelect();
        return;
      }
      if (event.key === 'Escape' && gallerySelectMode) {
        event.preventDefault();
        exitGallerySelect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [galleryFolded, galleryView, gallerySelectMode, galleryChecked.length, galleryVisible]);

  /* ------------------------- 模板/库 ------------------------- */

  const libNeedle = libQuery.trim().toLowerCase();

  const workflowSourceLabel = (source: any) => (source === 'template' ? '外部工作流'
    : source === 'library' ? '我的库'
      : source === 'recipe-base' ? '配方 base'
        : String(source || '工作流'));

  /* 库树（Task 8）：组头 = 一个工作流条目，组内 = 指向它的配方。
     以前这里按**结构签名**取配方（recipesBySig.get(node.signature)），而签名只看节点类型与
     连线拓扑 —— 同拓扑的 A/B/C 三条真实不同工作流共用一个签名，每条下面都挂上同一份清单，
     于是「三组里列着同样的 A/B/C」。归属口径与冗余标记都在 features/library/groups.ts。 */
  const libTree = buildLibraryTree({
    library: workflowList,
    recipes: recipeList,
    attribution: attributionCache,
    needle: libNeedle,
    openGroups,
  });

  // 组头要原条目（source / origin / nodeCount / signature 都在上面），树里只带 id。
  const entryById = new Map<string, any>();
  for (const node of workflowList) {
    if (node && typeof node.id === 'string' && !entryById.has(node.id)) entryById.set(node.id, node);
  }
  const entryName = (id?: any) => {
    const key = String(id === undefined || id === null ? '' : id);
    const hit = entryById.get(key);
    return String((hit && (hit.name || hit.id)) || key);
  };
  const recipeNameById = new Map<string, string>();
  for (const item of recipeList) {
    if (item && typeof item.id === 'string') {
      recipeNameById.set(item.id, String(item.label || item.name || item.id));
    }
  }

  // 搜索时树头显示「匹配到多少条配方」，别拿全量数糊人：把各组过完搜索的配方加起来。
  const recipeShownCount = () => libTree.groups.reduce((sum: number, group: any) => sum + group.recipes.length, 0);

  /**
   * 合并同签名重复条目。客户端**不做等价判定**（列表项不含节点图，算不了距离）：
   * 只发请求，由服务端 POST library/merge 校验，不等价会整批 409 —— 失败不动数据。
   */
  async function mergeDuplicate(fromId?: any, intoId?: any) {
    const from = String(fromId === undefined || fromId === null ? '' : fromId);
    const into = String(intoId === undefined || intoId === null ? '' : intoId);
    if (from === '' || into === '' || from === into) return;
    const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm('把「' + entryName(from) + '」并入「' + entryName(into) + '」？'
        + '\n配方会改挂到保留的那一条上；两者的节点图不等价时服务端会拒绝（不删任何东西）。')
      : true;
    if (!proceed) return;
    setBusy('合并中…');
    try {
      const result: any = await api('POST', 'library/merge', {from: [from], into});
      notify('已合并「' + entryName(from) + '」：改挂 ' + (Number(result && result.moved) || 0) + ' 份配方');
      loadLibrary();
    } catch (error: any) {
      notify('合并被拒绝：' + error.message, 'err');
    } finally { setBusy(''); }
  }

  /**
   * 把「待归属」里的一份参数束写回指定工作流。走现有的保存链（POST recipe 读全份 →
   * POST recipe/save 带 workflowId），不新造路由：saveRecipeCore 会校验签名一致性。
   */
  async function attributeRecipe(recipeId?: any, workflowId?: any) {
    const id = String(recipeId === undefined || recipeId === null ? '' : recipeId);
    const target = String(workflowId === undefined || workflowId === null ? '' : workflowId);
    if (id === '' || target === '') return;
    setBusy('归属中…');
    try {
      const full: any = await api('POST', 'recipe', {id});
      if (!full || full.workflow === null || typeof full.workflow !== 'object') throw new Error('读不到这个参数束');
      await api('POST', 'recipe/save', {
        kind: full.kind, name: full.name,
        params: recipeParamsOf(full), workflow: full.workflow, bind: full.bind,
        output: full.output, pinned: full.pinned === true, ui: full.ui, workflowId: target,
      });
      loadLibrary();
      notify('已把「' + (recipeDisplayName(full) || id) + '」归属到「' + entryName(target) + '」');
    } catch (error: any) {
      notify('归属失败：' + error.message, 'err');
    } finally { setBusy(''); }
  }

  /** 从「工作流树」直接跳到创作台选中这份配方：写「上次选择」→ 切模式 → 重挂创作台。 */
  function jumpRecipe(item?: any) {
    const id = String(item && item.id ? item.id : '');
    if (id === '') return;
    rememberRecipe(id);
    // 配方就是预置了参数的图：直接载入画布，不再切第二套表单。
    openRecipeOnCanvas(id);
  }

  /**
   * pin 开关：POST recipe/pin {id,pinned}，成后重新拉库（列表里 pin 徽标跟着变）。
   *
   * 不本地翻转：pin 影响服务端归档判定（非 pinned 且 30 天无 run → _trash），
   * 另一个标签页也可能刚改过，重拉才是唯一可信状态。
   */
  async function toggleRecipePin(item?: any) {
    const id = String((item && item.id) || '');
    if (id === '') return;
    const next = !recipeIsPinned(item);
    try {
      await pinRecipe(id, next);
      notify('「' + (recipeDisplayName(item) || id) + '」' + (next
        ? '已固定：30 天不生成也不会被归档'
        : '已取消固定：30 天不生成会归档到 _trash（产物不删）'));
      loadLibrary();
    } catch (error: any) {
      notify('固定参数束失败：' + error.message, 'err');
    }
  }

  /**
   * 库视图里的一行参数束：点行 = 载入画布；右侧 pin 开关与「删」只动这个束，
   * 工作流本体保留。pin 徽标必须一直显示（未固定也要写出来）—— 否则束被归档时
   * 用户不知道是因为「没固定」。
   */
  function recipeRowItem(item: any) {
    const pinned = recipeIsPinned(item);
    return h('div', {className: 'cfs-item cfs-wchild',
      key: 'r' + item.id, title: item.id, onClick: () => jumpRecipe(item)},
      h('span', {className: 'cfs-tag', title: recipePinHint(item), style: pinned ? undefined : {opacity: 0.55}},
        recipePinText(item)),
      h('span', {style: {flex: 1}}, recipeDisplayName(item) + (item && item.stale === true ? '（失效）' : '')),
      h('i', {}, recipeOutputLabel(item)),
      h('button', {className: 'cfs-mini', style: {padding: '0 5px', marginLeft: 4, width: 'auto'},
        title: pinned ? '取消固定（30 天后可能被归档）' : '固定（不会被归档）',
        onClick: (event: any) => { event.stopPropagation(); void toggleRecipePin(item); }},
      pinned ? '取消固定' : '固定'),
      h('button', {className: 'cfs-btn cfs-danger', style: {padding: '0 5px', marginLeft: 4},
        title: '删除这个参数束（工作流本体保留）',
        onClick: (event: any) => { event.stopPropagation(); void removeRecipe(item); }}, '删'));
  }

  /* ------------------------- 队列 tab ------------------------- */

  // promptId -> 记录：队列条目拿得到「这是哪个配方提交的」，不用再猜。
  const runByPid = new Map();
  for (const run of runs) {
    if (run && typeof run.promptId === 'string' && run.promptId !== '') runByPid.set(run.promptId, run);
  }

  /* -------- 队列条目的名字：工作流名-配方名 -------- */
  // 三个索引都从已有清单来，不额外请求：
  //   recipeTitles 配方 id -> {label, sig}；nameByLibId 库 id -> 名字；nameBySig 结构签名 -> 工作流名。
  const recipeTitles = new Map();
  for (const item of recipeList) {
    if (!item || typeof item.id !== 'string' || item.id === '') continue;
    recipeTitles.set(item.id, {
      label: String(item.label || item.name || item.id),
      sig: typeof item.workflowSig === 'string' ? item.workflowSig : '',
    });
  }
  const nameByLibId = new Map();
  for (const entry of library) {
    if (!entry || typeof entry.id !== 'string' || entry.id === '') continue;
    const label = String(entry.name || '');
    if (label !== '') nameByLibId.set(entry.id, label);
  }
  const nameBySig = new Map();
  for (const node of workflowList) {
    if (!node || typeof node.signature !== 'string' || node.signature === '') continue;
    const label = String(node.name || '');
    if (label !== '') nameBySig.set(node.signature, label);
  }

  /**
   * 队列行的标题：工作流名-配方名。缺哪一半就只显示另一半，两半都没有返回空串。
   *
   * 为什么不是只写配方名：提交记录里原本只有配方 id，「未记录配方」既认不出图也认不出任务。
   * 名字按可信度排队取 —— 提交时记下的 workflowName（画布名 / 工具 name）→ libraryId 对应的
   * 当前库名 → 结构签名反查统一清单（配方改了名、库条目被改名都还能对上）。
   */
  const queueTitleOf = (run: any) => {
    if (!run || typeof run !== 'object') return '';
    const rawName = typeof run.workflowName === 'string' ? run.workflowName.trim() : '';
    // 老记录把配方写在 workflowName 的 recipe: 前缀里，那不是工作流名。
    const givenName = /^recipe:/.test(rawName) ? '' : rawName;
    const recipeId = typeof run.recipe === 'string' ? run.recipe.trim() : '';
    const trail = recipeId === '' ? undefined : recipeTitles.get(recipeId);
    const sig = typeof run.workflowSig === 'string' && run.workflowSig !== ''
      ? run.workflowSig
      : (trail === undefined ? '' : trail.sig);
    const libraryId = typeof run.libraryId === 'string' ? run.libraryId : '';
    const workflowName = givenName
      || (libraryId === '' ? '' : (nameByLibId.get(libraryId) || ''))
      || (sig === '' ? '' : (nameBySig.get(sig) || ''));
    const recipeName = trail === undefined
      ? (recipeId === '' ? '' : recipeId.slice(0, 8))
      : trail.label;
    if (workflowName !== '' && recipeName !== '') return workflowName + '-' + recipeName;
    if (workflowName !== '') return workflowName;
    return recipeName;
  };

  /**
   * 一条队列任务：第一行认人（配方 / 类别 / 节点数 / 参数），第二行是它自己的进度，
   * 第三行是提示词，脚注放 promptId 与时间。原来的「运行 #123 abcdef12」没有任何可用信息。
   */
  const queueRowNode = (item: any, state: any) => {
    const pid = String(item && item.promptId !== undefined && item.promptId !== null ? item.promptId : '');
    const info = queuePromptInfo(item && item.prompt ? item.prompt : null);
    const run = runByPid.get(pid);
    const title = queueTitleOf(run);
    const liveCurrent = live && live.current && live.current.promptId === pid ? live.current : null;
    const percent = liveCurrent && Number.isFinite(liveCurrent.percent)
      ? Math.max(0, Math.min(100, Math.round(liveCurrent.percent))) : 0;
    const bits = queueInfoBits(info);
    const brief = queueTextBrief(info, 76);
    const running = state === 'running';
    const stopIt = (label: any, call: any) => h('button', {
      className: 'cfs-btn d', style: {padding: '1px 6px'}, type: 'button',
      onClick: () => call().then(loadQueue).catch((error: any) => notify(error.message, 'err')),
    }, label);
    return h('div', {className: 'cfs-qrow' + (running ? ' running' : ''), key: state + ':' + pid},
      h('div', {className: 'cfs-qline1'},
        h('span', {className: 'cfs-badge ' + (running ? 'ok' : 'dim')}, running ? '运行中' : '排队中'),
        h('span', {className: 'cfs-qnum'}, '#' + String(item && item.number !== undefined ? item.number : '?')),
        title === ''
          ? h('span', {className: 'cfs-qname dim'}, '未记录工作流')
          : h('b', {className: 'cfs-qname', title}, title),
        bits.length === 0 ? null : h('span', {className: 'cfs-qbits'}, bits.join(' · ')),
        h('span', {className: 'cfs-sp'}),
        h('button', {className: 'cfs-btn', style: {padding: '1px 6px'}, type: 'button',
          onClick: () => loadJob(pid)}, '查看'),
        running
          ? stopIt('中断', () => api('POST', 'cancel', {promptId: pid}))
          : stopIt('取消', () => api('POST', 'queue', {delete: [pid]}))),
      running
        ? h('div', {className: 'cfs-qline2'},
          h('div', {className: 'cfs-qbar' + (percent > 0 ? '' : ' idle')},
            h('i', {style: {width: percent + '%'}})),
          h('span', {className: 'cfs-qprog'}, queueProgressText(liveCurrent)),
          liveCurrent && Number.isFinite(liveCurrent.etaSec) && liveCurrent.etaSec > 0
            ? h('span', {className: 'cfs-tag'}, '预计 ' + formatDuration(liveCurrent.etaSec))
            : null,
          liveCurrent && typeof liveCurrent.nodeClass === 'string' && liveCurrent.nodeClass !== ''
            ? h('span', {className: 'cfs-tag'}, liveCurrent.nodeClass)
            : null,
          // 模型初始化阶段的 tqdm 描述：加载时没有步数，这一句就是「还在动」的证据。
          liveCurrent && liveCurrent.stage === 'loading'
            && typeof liveCurrent.note === 'string' && liveCurrent.note !== ''
            ? h('span', {className: 'cfs-tag'}, liveCurrent.note)
            : null)
        : null,
      brief === '' ? null : h('div', {className: 'cfs-qtext', title: queueTextBrief(info, 300)}, brief),
      h('div', {className: 'cfs-qfoot'},
        h('span', {className: 'cfs-tag'}, 'promptId ' + (pid.length > 12 ? pid.slice(0, 12) + '…' : pid)),
        run && typeof run.at === 'string' ? h('span', {className: 'cfs-tag'}, '提交 ' + relativeTime(run.at)) : null,
        liveCurrent && Number.isFinite(liveCurrent.elapsedSec) && liveCurrent.elapsedSec > 0
          ? h('span', {className: 'cfs-tag'}, '已跑 ' + formatDuration(liveCurrent.elapsedSec))
          : null));
  };

  const queueActive = queue.running.length + queue.pending.length;
  const queueNodes = [
    h('div', {key: 'qhead', className: 'cfs-qhead'},
      h('span', {className: 'cfs-tag'}, '运行 ' + queue.running.length + ' · 排队 ' + queue.pending.length),
      live && live.queue && live.queue.stale === true
        ? h('span', {className: 'cfs-tag', title: '长队列时 /queue 会读得慢；这一次没读回来，显示的是上一拍的排队数'},
          '队列读数偏旧')
        : null,
      live && typeof live.compact === 'string' && live.compact !== ''
        ? h('span', {className: 'cfs-tag cfs-qhint', title: live.compact}, live.compact)
        : null,
      h('span', {className: 'cfs-sp'}),
      h('button', {key: 'qrefresh', className: 'cfs-btn', style: {padding: '1px 7px'}, type: 'button',
        onClick: () => loadQueue()}, '刷新')),
    queueActive === 0
      ? h('div', {key: 'qempty', className: 'cfs-empty'},
        '队列为空：提交任务后，这里会逐条列出「运行中 / 排队中」，进度就画在对应那条上')
      : null,
    queue.running.length === 0
      ? null
      : h('div', {key: 'qgr', className: 'cfs-qgroup'}, '运行中 · ' + queue.running.length),
    ...queue.running.map((item: any) => queueRowNode(item, 'running')),
    queue.pending.length === 0
      ? null
      : h('div', {key: 'qgp', className: 'cfs-qgroup'}, '排队中 · ' + queue.pending.length),
    ...queue.pending.map((item: any) => queueRowNode(item, 'pending')),
  ];

  const zoom = (factor: any) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const px = rect.width / 2;
    const py = rect.height / 2;
    const current = viewRef.current;
    const k = Math.min(2.5, Math.max(0.2, current.k * factor));
    setView({k, x: px - ((px - current.x) * k) / current.k, y: py - ((py - current.y) * k) / current.k});
  };

  const instanceTag = (inst: any, key: any, label: any) => {
    const slot = inst && inst[key];
    const on = Boolean(slot && slot.online);
    const pidText = on && Array.isArray(slot.pids) && slot.pids.length > 0 ? ' · PID ' + slot.pids.join('、') : '';
    return h('span', {
      className: 'cfs-tag' + (on ? '' : ' off'),
      title: label + ' 端口 ' + (slot ? slot.port : '?') + (on ? ' 运行中' + pidText : ' 未运行'),
    }, label + (on ? ' ●' : ' ○'));
  };

  /**
   * 网关那一格：在线照旧是只读状态灯，离线时换成按钮。
   * 以前这里是死标签——网关没起时用户点它毫无反应，也没有别处能拉起来。
   */
  const gatewayTag = (inst: any) => {
    const slot = inst && inst.gateway;
    if (slot && slot.online) return instanceTag(inst, 'gateway', '网关');
    const port = slot ? slot.port : 19488;
    return h('button', {
      type: 'button',
      className: 'cfs-tag cfs-gwgo',
      disabled: busy !== '',
      title: '网关（' + port + '）未监听：点这里拉起常驻网关 qwen_gateway.py。网关在跑时「启动 ComfyUI」由它代劳——无控制台窗口，也不会随 DSH 重启被杀。',
      onClick: startGatewayService,
    }, busy === '启动网关…' ? '网关 启动中…' : '网关 ○ 点此启动');
  };

  const statusText = status === undefined
    ? '连接中…'
    : status.online
      ? '在线 · ' + String(status.baseUrl || '').replace('http://', '') + (status.comfy && status.comfy.version ? ' · ' + status.comfy.version : '')
      : '离线 · ' + ((status.config && status.config.candidates && status.config.candidates[0]) || '');

  const gpu = status && status.comfy && status.comfy.devices && status.comfy.devices[0];
  const localGpu = status && status.gpu;
  const gpuText = gpu && gpu.vramTotal
    ? Math.round((gpu.vramFree || 0) / 1048576) + '/' + Math.round(gpu.vramTotal / 1048576) + 'MB'
    : localGpu && localGpu.totalMiB
      ? localGpu.freeMiB + '/' + localGpu.totalMiB + 'MB'
      : '';

    return workspaceLayout({
      theme: themeResolved,
      header:
    h('div', {className: 'cfs-top'},
      h('span', {className: 'cfs-dot' + (online ? ' on' : '')}),
      h('span', {className: 'cfs-tag'}, statusText),
      gpuText ? h('span', {className: 'cfs-tag'}, '显存 ' + gpuText) : null,
      status && status.instances ? h('span', {className: 'cfs-inst'},
        instanceTag(status.instances, 'video', '视频'),
        instanceTag(status.instances, 'image', '图像'),
        gatewayTag(status.instances)) : null,
      // 进度属于「正在跑的那一条」，所以进度条画在队列条目上；顶栏只留一个能跳过去的运行指示。
      live && live.current && live.current.source !== 'idle' && live.current.stage !== 'idle'
        ? h('button', {
          type: 'button', className: 'cfs-live',
          title: (live.summary || '正在执行') + ' · 点开队列看每一条的进度',
          onClick: () => { setTab('queue'); setShowBottom(true); },
        },
          h('span', {className: 'cfs-dot on'}),
          h('span', {className: 'cfs-tag'},
            '运行中' + (Number.isFinite(live.current.percent) ? ' ' + Math.round(live.current.percent) + '%' : '')))
        : null,
      !online ? h('button', {className: 'cfs-btn p', disabled: busy !== '', onClick: startService}, busy || '启动 ComfyUI') : null,
      online ? h('button', {className: 'cfs-btn', onClick: stopVideo, disabled: busy !== '', title: '杀掉 8188 上的进程树并释放显存'}, '停止视频实例') : null,
      h('span', {className: 'cfs-mode'},
        h('span', {className: 'cfs-tag'}, '工作流（画布）')),
      h('button', {
        type: 'button',
        className: 'cfs-btn cfs-theme',
        onClick: cycleTheme,
        title: '主题：自动（跟随系统）→ 暗色 → 亮色，点击切换',
      }, themePref === 'auto' ? '主题·自动' : themePref === 'light' ? '主题·亮' : '主题·暗'),
      h('span', {className: 'cfs-sp'}),
      // 工作流工具条只在工作流模式渲染（创作模式下画布是隐藏的，运行会提交看不见的图）。
      h(GraphBar, {
        mode, busy, online, name, onName: setName,
        onNew: newBlank,
        onLibrary: () => { loadLibrary(); setTab('library'); setShowBottom(true); },
        onImport: importJson,
        onExport: exportJson,
        onSave: save,
        onValidate: validate,
        onArrange: autoArrange,
        onInterrupt: interrupt,
        onRun: run,
        fileRef,
        onFile,
      })),

    // 创作台已下线：配方就是预置参数的图，统一在画布上改与运行。
      main: h('div', {className: 'cfs-main'},
      h(Palette, {nodes, categories: [], onAdd: addNode, onReload: () => { loadStatus(true); loadNodes(true); }}),

      h('div', {className: 'cfs-canvas' + (panning ? ' panning' : ''), ref: canvasRef, onPointerDown: onCanvasDown},
        h('div', {className: 'cfs-world', style: {transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')'}},
          h('svg', {className: 'cfs-links', width: 100, height: 100, style: {overflow: 'visible'}},
            links.map((link: any) => h('path', {key: link.key, d: linkPath(link.from, link.to), fill: 'none',
              stroke: link.color, strokeWidth: 1.8, opacity: 0.85})),
            pendingFrom ? h('path', {d: linkPath(pendingFrom, pending.cursor), fill: 'none', stroke: 'var(--cfs-link-pending)',
              strokeWidth: 1.8, strokeDasharray: '5 4', opacity: 0.9}) : null,
            pendingTo ? h('path', {d: linkPath(pending.cursor, pendingTo), fill: 'none', stroke: 'var(--cfs-link-pending)',
              strokeWidth: 1.8, strokeDasharray: '5 4', opacity: 0.9}) : null),
          entriesOf(workflow).map(([id, node]: any) => h(NodeCard, {
            key: id, id, node, def: nodes[node.class_type], selected: selected.includes(id),
            running: canvasRunningNode !== '' && canvasRunningNode === id,
            progress: canvasRunningNode !== '' && canvasRunningNode === id ? canvasLive.percent : undefined,
            outputs: canvasOutputs.get(id) || [],
            mediaOf: slotMediaOfLocal,
            onPreview: (item: any) => setPreview(item),
            onSelect: select,
            onDragStart: onNodeDragStart,
            onPortDown,
            onValue: setValue,
            onDisconnect: disconnect,
            onRename: rename,
            onResize: onResizeStart,
            onEditJson: openJsonEditor,
            onOpenGallery: openImagePicker,
            onUploadFile: startUploadFor,
          })),
          marquee ? h('div', {className: 'cfs-marquee', style: {
            left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h,
          }}) : null),
        h('div', {className: 'cfs-hint'},
          Object.keys(workflow).length === 0
            ? '左侧搜索并点击节点即可加入画布；载入模板最快：点「模板/库」。'
            : '拖动标题移节点 · 拖圆点连线 · 拖右下角改宽 · 滚轮缩放 · 左键空白拖动平移 · Shift+左键框选 · Del 删除'),
        h('div', {className: 'cfs-zoom'},
          h('button', {className: 'cfs-btn', onClick: () => zoom(1 / 1.15)}, '−'),
          h('button', {className: 'cfs-btn', onClick: () => setView({x: 40, y: 24, k: 0.95})}, Math.round(view.k * 100) + '%'),
          h('button', {className: 'cfs-btn', onClick: () => zoom(1.15)}, '+'))),

      h(Inspector, {
        node: selectedNode, id: selectedId, def: selectedNode ? nodes[selectedNode.class_type] : undefined,
        onValue: setValue, onDisconnect: disconnect, onRename: rename,
        onDelete: removeSelected,
        onEditJson: openJsonEditor,
        onOpenGallery: openImagePicker,
        onUploadFile: startUploadFor,
        onFocus: (id: any) => {
          const node = wfRef.current[id];
          if (!node) return;
          const rect = canvasRef.current.getBoundingClientRect();
          const ui = node.__ui || {x: 0, y: 0};
          const k = viewRef.current.k;
          setView({k, x: rect.width / 2 - (ui.x + DEF_W / 2) * k, y: rect.height / 2 - (ui.y + 100) * k});
        },
      })),

      bottom: h('div', {className: 'cfs-bottom' + (showBottom ? '' : ' closed'),
      style: showBottom ? {height: bottomHeight + 'px'} : undefined},
      // 收起时高度交给 .closed{height:auto}，把手一起藏起来；展开后才有得拖。
        showBottom ? bottomSplit({onPointerDown: onBottomDrag, onDoubleClick: resetBottomHeight}) : null,
        tabStrip({
          active: tab,
          collapsed: !showBottom,
          labels: {
            queue: '队列 ' + (queue.running.length + queue.pending.length),
            jobs: '任务记录',
            library: '工作流 ' + workflowList.length + ' · 配方 ' + recipeList.length,
            gallery: '图库 ' + gallery.length,
          },
          onPick: (id: any) => {
            setTab(id);
            setShowBottom(true);
            if (id === 'jobs') loadRuns();
            if (id === 'library') loadLibrary();
            // 图库每次进来都重扫一次：新产物落在 outputs 里时，没有 fresh 会一直看旧缓存。
            if (id === 'gallery') void loadGallery({fresh: true});
          },
          onToggle: () => setShowBottom(!showBottom),
        }),

      showBottom ? h('div', {className: 'cfs-body'},
        tab === 'queue' ? queueNodes : null,

        tab === 'jobs' ? jobsNodes : null,

        tab === 'library' ? [
          h('div', {key: 'libbar', className: 'cfs-qhead'},
            h('input', {key: 'lq', className: 'cfs-search cfs-gsearch', value: libQuery,
              placeholder: '搜索工作流 / 参数束（名字、id、别名、来源）…',
              title: '本地过滤工作流与参数束；回车按名称向服务端查参数束（GET recipes?name=，命中别名）',
              onChange: (event: any) => setLibQuery(event.target.value),
              onKeyDown: (event: any) => { if (event.key === 'Enter') void searchRecipeNames(); }}),
            h('span', {key: 'lc', className: 'cfs-tag'},
              '工作流 ' + workflowList.length + ' · 参数束 ' + recipeList.length
              + (libQuery.trim() === '' ? '' : ' · 匹配 工作流 ' + libTree.groups.length + ' / 参数束 ' + recipeShownCount())),
            h('button', {key: 'lr', className: 'cfs-btn', style: {padding: '1px 7px'},
              onClick: () => loadLibrary()}, '刷新')),
          h('div', {key: 'tree', style: {width: '100%'}},
            h('div', {className: 'cfs-cat', style: {borderRadius: 4}},
              '工作流（' + libTree.groups.length + '）· 参数束 ' + (libQuery.trim() === '' ? recipeList.length : recipeShownCount())),
            h('div', {key: 'treehint', className: 'cfs-tag', style: {padding: '0 0 5px', display: 'block'}},
              '工作流 = 节点图本体（打开画布、参数手填）；参数束挂在它下面，只是这张图的一组参数值'
              + '（同一套参数组合只会有一条束，撞键时服务端复用既有那条）。'),
            libTree.groups.length === 0
              ? h('div', {key: 'empty', className: 'cfs-empty'},
                workflowList.length === 0 ? '没有读到工作流：检查模板目录与 ~/.dsh/comfy-studio' : '没有匹配的工作流')
              : null,
            ...libTree.groups.map((group: any) => {
              // 组头 = 一个工作流条目；组内 = workflowId 指向它的配方（各归各的，不再按签名挂全量）。
              const node = entryById.get(group.workflowId) || {id: group.workflowId, name: group.name};
              const kids = group.recipes;
              const open = group.open;
              const signature = typeof node.signature === 'string' ? node.signature : '';
              const primaryId = signature === '' ? '' : String((attributionCache.primaries || {})[signature] || '');
              // 冗余名单里包含自身 = 这一条不是本体；合并按钮只对冗余条目出现（ruling 2）。
              const isDuplicate = group.duplicateIds.indexOf(group.workflowId) >= 0;
              const peers = group.duplicateIds.filter((id: string) => id !== group.workflowId);
              // 只有库里两条都能当合并的 from / into：模板与 recipe-base 不在 library/merge 的作用域里。
              const canMerge = (fromId: string, intoId: string) => {
                const from = entryById.get(fromId);
                const into = entryById.get(intoId);
                return Boolean(from && into && from.source === 'library' && into.source === 'library');
              };
              const mergeBtn = (fromId: string, intoId: string) => (canMerge(fromId, intoId)
                ? h('button', {key: 'mg:' + fromId, className: 'cfs-btn', style: {padding: '0 5px', marginLeft: 4},
                  title: '把「' + entryName(fromId) + '」并入「' + entryName(intoId) + '」：客户端不判等价，服务端校验签名与内容，不等价就拒绝',
                  onClick: () => mergeDuplicate(fromId, intoId)}, '合并')
                : null);
              return h('div', {key: 'wf:' + group.workflowId, className: 'cfs-wgroup'},
                h('div', {className: 'cfs-whead'},
                  h('button', {className: 'cfs-btn', style: {padding: '1px 6px'},
                    title: kids.length === 0 ? '这个工作流下面还没有配方' : (open ? '收起配方' : '展开配方'),
                    disabled: kids.length === 0,
                    onClick: () => setOpenGroups((prev: any) => ({...prev, [group.workflowId]: !open}))},
                    (kids.length === 0 ? '· ' : (open ? '▾ ' : '▸ ')) + node.nodeCount + ' 节点'),
                  h('span', {className: 'cfs-wtitle', title: node.id}, node.name || node.id),
                  h('span', {className: 'cfs-badge dim'}, workflowSourceLabel(node.source)),
                  isDuplicate
                    ? h('span', {className: 'cfs-tag', title: '与本体结构签名相同（内容未必等价）：合并不在前端判定，由服务端校验'},
                      '同签名副本') : null,
                  node.source === 'recipe-base'
                    ? h('span', {className: 'cfs-tag', title: '这张图没有独立的 .json，只存在于配方里：删它会连这组配方一起删'},
                      '只存在于配方') : null,
                  node.source === 'template' && typeof node.origin === 'string' && node.origin !== ''
                    ? h('span', {className: 'cfs-tag'}, node.origin) : null,
                  h('span', {className: 'cfs-tag',
                    title: libNeedle === '' || group.recipeTotal === kids.length
                      ? '' : '共 ' + group.recipeTotal + ' 份，当前过滤后 ' + kids.length + ' 份'},
                  kids.length + ' 个配方'),
                  h('span', {className: 'cfs-sp'}),
                  node.source === 'library' || node.source === 'recipe-base'
                    ? h('button', {className: 'cfs-btn cfs-danger', style: {padding: '1px 6px'},
                      title: node.source === 'recipe-base'
                        ? '删除这组配方（这张图没有独立文件）'
                        : '删除工作流，连同挂在它下面的配方',
                      onClick: () => removeEntry(node, group.signatureRecipeTotal, group.recipeTotal)}, '删除')
                    : node.source === 'template'
                      ? h('button', {className: 'cfs-btn cfs-danger', style: {padding: '1px 6px'},
                        title: '删除磁盘上的这个 .json 工作流文件（不可恢复）',
                        onClick: () => removeTemplate(node)}, '删除')
                      : null,
                  h('button', {className: 'cfs-btn', style: {padding: '1px 6px'},
                    title: '把这张节点图载入画布，参数手填',
                    onClick: () => openWorkflowNode(node)}, '打开画布')),
                // 同签名副本 /「+N 个同签名条目」/ 合并入口已下线（2026-11-24 参数束重构）：
                // 同签名只说明 class_type 与连线形状相同，参数值不同就是真变体——服务端 merge 按
                // compareWorkflows 判 variant、直接 400（实测 wf-mwt8nlns vs wf-mwthnkbs 距离 10）。
                // 而新模型保存时按拓扑复用、结构冻结，不会再产出同拓扑的重复工作流，这个入口只会误导。
                // duplicateIds / peers 仍由 groups.ts 算出（内部核对用），页面不再呈现。
                open ? kids.map(recipeRowItem) : null);
            }),
            // 待归属：推断不唯一 / 找不到归属的配方单列，给「归属到…」入口，不静默丢弃。
            ...(libTree.pending.length === 0 ? [] : [
              h('div', {key: 'pendcat', className: 'cfs-cat', style: {borderRadius: 4, marginTop: 6}},
                '待归属（' + libTree.pending.length + '）'),
              h('div', {key: 'pendhint', className: 'cfs-tag', style: {padding: '0 0 5px', display: 'block'}},
                '这些配方找不到唯一的工作流（历史数据没写归属，或同签名条目距离并列）。点「归属到」写回目标；'
                + '写回走的是保存链，签名不一致会被服务端拒绝。'),
              ...libTree.pending.map((row: any) => {
                const label = recipeNameById.get(row.recipeId) || row.recipeId;
                return h('div', {key: 'pend:' + row.recipeId, className: 'cfs-wgroup'},
                  h('div', {className: 'cfs-whead'},
                    h('span', {className: 'cfs-wtitle', title: row.recipeId}, label),
                    h('span', {className: 'cfs-tag dim'},
                      row.candidates.length === 0 ? '没有同签名候选' : '候选 ' + row.candidates.length + ' 条'),
                    h('span', {className: 'cfs-sp'}),
                    ...row.candidates.map((id: string) => h('button', {
                      key: 'to:' + id, className: 'cfs-btn', style: {padding: '1px 6px', marginLeft: 4},
                      title: '把「' + label + '」归属到「' + entryName(id) + '」',
                      onClick: () => attributeRecipe(row.recipeId, id),
                    }, '归属到「' + entryName(id) + '」'))),
                  h('div', {className: 'cfs-tag', style: {padding: '0 0 4px 8px', display: 'block'}},
                    row.candidates.length === 0
                      ? '这份配方的结构签名没有对应的工作流条目：先把它存成工作流，再回来归属。'
                      : '候选：' + row.candidates.map((id: string) => entryName(id)).join('、')));
              }),
            ])),
        ] : null,
        tab === 'gallery' ? galleryNodes : null)
        : null),

      overlays: [
    // 输出预览：点图片开遮罩，Esc 或点遮罩空白处关掉。
    preview && typeof preview.url === 'string' && preview.url !== ''
      ? h('div', {
        className: 'cfs-overlay', role: 'dialog', 'aria-modal': 'true',
        'aria-label': '预览 ' + String(preview.filename || ''),
        onClick: (event: any) => { if (event.target === event.currentTarget) setPreview(null); },
      }, preview.kind === 'video'
        ? h('video', {className: 'cfs-pvid', src: preview.url, controls: true, autoPlay: true})
        : h('img', {src: preview.url, alt: String(preview.filename || '')}))
      : null,

    // 保存浮层：工作流带参数落库，配方在它之上再预置参数 —— 这个区别必须在按下按钮前说清。
    ...(saveDialog === null ? [] : [h('div', {
      key: 'savedlg', className: 'cfs-overlay cfs-jmask', role: 'dialog', 'aria-modal': 'true',
      'aria-label': '存到库',
      onClick: (event: any) => { if (event.target === event.currentTarget && saveDialog.busy !== true) setSaveDialog(null); },
    },
      h('div', {className: 'cfs-jeditor cfs-savedlg'},
        h('div', {className: 'cfs-jeditor-head'},
          h('b', {}, '存到库'),
          h('span', {className: 'cfs-tag'}, Object.keys(wfRef.current).length + ' 节点'),
          canvasRecipe === null
            ? null
            : h('span', {className: 'cfs-tag', title: '画布是从这个参数束载入的：默认保存回它'},
              '正在编辑参数束：' + canvasRecipe.label),
          h('span', {className: 'cfs-sp'}),
          h('button', {className: 'cfs-btn', disabled: saveDialog.busy === true,
            onClick: () => setSaveDialog(null)}, '取消')),
        h('div', {className: 'cfs-jeditor-body cfs-savebody'},
          h('div', {className: 'cfs-field'},
            h('div', {className: 'cfs-label'}, h('b', {}, canvasRecipe === null ? '名称' : '另存的名称')),
            h('input', {className: 'cfs-bignum', value: saveDialog.name, autoFocus: true,
              onChange: (event: any) => setSaveDialog((prev: any) => (prev === null ? prev : {...prev, name: event.target.value}))})),
          h('div', {className: 'cfs-field'},
            h('div', {className: 'cfs-label'}, h('b', {}, '目标工作流')),
            h('select', {className: 'cfs-select', style: {width: '100%'},
              value: saveDialog.workflowChoice || 'auto',
              onChange: (event: any) => setSaveDialog((prev: any) => (prev === null ? prev : {...prev, workflowChoice: event.target.value}))},
              h('option', {value: 'auto'}, '自动：同结构的工作流已有就挂上去，没有就新建'),
              h('option', {value: '__new__'}, '新建一个工作流'),
              ...(Array.isArray(workflowList) ? workflowList : [])
                .filter((node: any) => node && typeof node.id === 'string' && node.id !== '' && Number(node.nodeCount) > 0)
                .map((node: any) => h('option', {key: 'wfopt-' + node.id, value: node.id},
                  String(node.name || node.id) + ' · ' + Number(node.nodeCount || 0) + ' 节点')))),
          h('div', {className: 'cfs-savehint'},
            canvasRecipe === null ? null : h('div', {},
              h('b', {}, '保存回参数束'), '：写回「' + canvasRecipe.label + '」这一条（同 id，不新增），'
              + '参数与工作流级绑定原样保留。'),
            canvasRecipe === null ? null : h('div', {},
              h('b', {}, '另存为参数束'), '：用上面的名称再建一条，原束一个字节都不动。'),
            h('div', {}, h('b', {}, '工作流'), '：整张图带当前参数 —— 连线与参数都落盘，可直接跑。'),
            h('div', {},
              h('b', {}, '撞键复用'), '：同一张工作流 + 同一套进键参数（模型/LoRA/尺寸/步数/cfg/采样器/时长）'
              + '已经存在时，服务端直接复用那一条并保留它原来的名字（新名字进别名），不会覆盖别人的束。'),
            h('div', {},
              h('b', {}, '固定（pin）'), '：固定过的束不会被「30 天没生成」归档到 _trash；'
              + '未固定的束归档时产物不删，但列表里就不见了。')),
          h('div', {className: 'cfs-saverow'},
            canvasRecipe === null
              ? null
              : h('button', {className: 'cfs-btn p', disabled: saveDialog.busy === true,
                title: '写回「' + canvasRecipe.label + '」：同一个参数束，不新增',
                onClick: async () => {
                  setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: true}));
                  const saved = await saveRecipeBack();
                  if (saved === null) setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: false}));
                  else setSaveDialog(null);
                }}, '保存回参数束'),
            canvasRecipe === null
              ? h('button', {className: 'cfs-btn p', disabled: saveDialog.busy === true,
                title: '挂到工作流，并记录当前画布上的参数（同参数组合会复用既有的束）',
                onClick: async () => {
                  setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: true}));
                  const saved = await saveAsRecipe(dialogNameFor('save-copy'), saveDialog.workflowChoice);
                  if (saved === null) setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: false}));
                  else setSaveDialog(null);
                }}, '存为参数束')
              : h('button', {className: 'cfs-btn', disabled: saveDialog.busy === true,
                title: '用上面的名称再建一条参数束，原束不动（同一套参数会复用原束）',
                onClick: async () => {
                  setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: true}));
                  const saved = await saveAsRecipe(dialogNameFor('save-copy'), saveDialog.workflowChoice);
                  if (saved === null) setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: false}));
                  else setSaveDialog(null);
                }}, '另存为参数束'),
            h('button', {className: 'cfs-btn', disabled: saveDialog.busy === true,
              title: '整张图带当前参数一起存，参数束可在它之上预置参数',
              onClick: async () => {
                setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: true}));
                const saved = await saveAsWorkflow(dialogNameFor('save-workflow'));
                if (saved === null) setSaveDialog((prev: any) => (prev === null ? prev : {...prev, busy: false}));
                else setSaveDialog(null);
              }}, '存为工作流')))))]),

    // jsonText 浮层编辑器：节点卡片只留摘要，真正改结构在这里（宽度够、行不挤）。
    ...(jsonEdit === null ? [] : [h('div', {
      key: 'jeditor', className: 'cfs-overlay cfs-jmask', role: 'dialog', 'aria-modal': 'true',
      'aria-label': 'JSON 编辑器 ' + jsonEdit.name,
      onClick: (event: any) => { if (event.target === event.currentTarget) setJsonEdit(null); },
    },
      h('div', {className: 'cfs-jeditor'},
        h('div', {className: 'cfs-jeditor-head'},
          h('b', {}, 'JSON'),
          h('span', {className: 'cfs-tag'}, jsonEdit.name),
          h('span', {className: 'cfs-tag'}, jsonEdit.mode),
          h('span', {className: 'cfs-sp'}),
          h('button', {className: 'cfs-btn', onClick: () => setJsonEdit(null)}, '完成')),
        h('div', {className: 'cfs-jeditor-body'},
          h(JsonTextTree, {text: jsonEdit.text, onChange: commitJsonEdit, mode: jsonEdit.mode,
            seed: jsonEdit.seed, arrayItem: jsonEdit.arrayItem, maxNodes: 400}))))]),

    // 图库选图：给 image 类输入挑一张，选中后自动复制进 ComfyUI 的 input 目录。
    ...(imagePick === null ? [] : [h('div', {
      key: 'ipick', className: 'cfs-overlay cfs-ipmask', role: 'dialog', 'aria-modal': 'true',
      'aria-label': '从图库选图 ' + imagePick.name,
      onClick: (event: any) => { if (event.target === event.currentTarget) setImagePick(null); },
    },
      h('div', {className: 'cfs-ipick'},
        h('div', {className: 'cfs-jeditor-head'},
          h('b', {}, '从图库选图'),
          h('span', {className: 'cfs-tag'}, imagePick.name),
          h('span', {className: 'cfs-sp'}),
          h('button', {className: 'cfs-btn', onClick: () => setImagePick(null)}, '取消')),
        h('div', {className: 'cfs-ipick-body'},
          imagePick.loading
            ? h('div', {className: 'cfs-empty'}, '加载图库…')
            : imagePick.error !== ''
              ? h('div', {className: 'cfs-empty'}, '读图库失败：' + imagePick.error)
              : imagePick.items.length === 0
                ? h('div', {className: 'cfs-empty'}, '图库还没有图：先用「上传」，或在画布上跑一张')
                : imagePick.items.map((item: any) => h('button', {
                  key: String(item.taskId || item.file), type: 'button', className: 'cfs-ipick-cell',
                  title: String(item.name || item.file || ''),
                  onClick: () => { void pickGalleryImage(item); }},
                  h('img', {src: item.thumbUrl || item.url, alt: '', loading: 'lazy', decoding: 'async'}))))))]),

    // 图库预览：大图/播放器 + 上一张/下一张 + 打开原文件 + 复用参数（← → 翻页，Esc 关闭）。
    galleryView === null ? null : h('div', {
      key: 'gview', className: 'cfs-overlay cfs-gvmask', role: 'dialog', 'aria-modal': 'true',
      'aria-label': '图库预览 ' + String(galleryView.taskId || ''),
      onPointerMove: onGvMove,
      onPointerUp: onGvUp,
      onPointerCancel: onGvUp,
      onClick: (event: any) => { if (event.target === event.currentTarget) closeGalleryView(); },
    },
      h('div', {className: 'cfs-gvbox', ref: galleryViewBoxRef, tabIndex: -1,
        style: galleryViewPos === null ? undefined : {
          position: 'fixed',
          left: galleryViewPos.x + 'px',
          top: galleryViewPos.y + 'px',
          width: galleryViewPos.w + 'px',
          margin: 0,
          maxWidth: 'none',
          maxHeight: 'calc(100vh - ' + Math.round(galleryViewPos.y + 24) + 'px)',
        }},
        h('div', {className: 'cfs-gvhead cfs-gvdrag', title: '按住这里拖动窗口',
          onPointerDown: onGvHeadDown},
          h('b', {}, (galleryView.meta && typeof galleryView.meta.recipe === 'string' && galleryView.meta.recipe !== '')
            ? galleryView.meta.recipe
            : (galleryView.source === 'canvas' ? '画布产物' : '未记录配方')),
          // 图库条目与运行记录的关联直接摆在头上：没有它，用户不知道"复用工作流"复用的是哪一次。
          h('span', {className: 'cfs-tag', title: '关联的运行记录 promptId：' + String(galleryView.taskId || '')},
            '运行 ' + (String(galleryView.taskId || '').slice(0, 8) || '未知')),
          h('span', {}, galleryView.kind === 'video' ? '视频' : '图像'),
          h('span', {}, String(galleryView.mtime || '').slice(0, 19).replace('T', ' ')),
          typeof galleryView.size === 'number' && galleryView.size > 0
            ? h('span', {}, formatBytes(galleryView.size)) : null,
          galleryIndex >= 0
            ? h('span', {}, '第 ' + (galleryIndex + 1) + ' / ' + galleryVisible.length + ' 张（本页）') : null,
          h('span', {className: 'cfs-sp'}),
          h('button', {className: 'cfs-btn', title: '上一张（←）', onClick: () => stepGallery(-1)}, '‹ 上一张'),
          h('button', {className: 'cfs-btn', title: '下一张（→）', onClick: () => stepGallery(1)}, '下一张 ›'),
          galleryViewPos === null
            ? null
            : h('button', {className: 'cfs-btn', title: '回到默认位置（屏幕下方）',
              onClick: () => setGalleryViewPos(null)}, '复位'),
          h('a', {className: 'cfs-btn', href: galleryView.url, target: '_blank', rel: 'noreferrer'}, '打开原文件'),
          h('button', {className: 'cfs-btn cfs-danger', title: '删除这条产物（Delete 键同效，5 秒内可撤销）',
            onClick: () => removeGalleryItem(galleryView)}, '删除'),
          h('button', {className: 'cfs-btn p',
            title: '把这条产物对应运行记录的节点图直接载入画布（找不到记录会自动反查）',
            onClick: () => { void reuseGalleryWorkflow(galleryView); }}, '复用工作流'),
          h('button', {className: 'cfs-btn',
            disabled: !(galleryView.meta && typeof galleryView.meta.recipe === 'string' && galleryView.meta.recipe !== ''),
            title: '按侧车里的参数回填到节点，再载入画布',
            onClick: () => { reuseParams(galleryView); closeGalleryView(); }}, '用这些参数再生成'),
          h('button', {className: 'cfs-btn cfs-gvclose', title: '关闭（Esc）',
            onClick: () => closeGalleryView()}, '关闭 ✕')),
        h('div', {className: 'cfs-gvbody'},
          galleryView.kind === 'video'
            ? h('video', {className: 'cfs-gvvid', src: galleryView.url, controls: true, autoPlay: true,
              playsInline: true, preload: 'metadata'})
            : h('img', {className: 'cfs-gvimg', src: galleryView.url, alt: galleryView.taskId, decoding: 'async'}),
          galleryView.meta && typeof galleryView.meta === 'object'
            ? h('pre', {className: 'cfs-gvparams'}, JSON.stringify(galleryView.meta.params, null, 2))
            : h('div', {className: 'cfs-gvparams cfs-rhint'},
              galleryView.source === 'canvas'
                ? '画布产物没有参数侧车（ComfyUI 直接落盘），prompt / 尺寸 / 种子都无从回填。'
                : '该产物生成于创作台之前，没有记录参数。')))),

      // 提示条：删除后的撤销按钮就在这里（role 跟着语义走，读屏能听到「已删除」）。
      toastNode({
        toast,
        onAction: (action: any) => {
          clearTimeout(toastTimer.current);
          setToast(null);
          action.onClick();
        },
      }),
      ],
    });
}
