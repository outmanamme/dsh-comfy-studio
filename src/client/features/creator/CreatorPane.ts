/**
 * 创作台（client.js 3926-4404）。
 *
 * 自身一直挂载（切到工作流模式只 display:none），所以表单里改了一半的值切走再回来还在。
 * 左 220px 配方列表（按 图像/视频 分组 + 搜索），右侧由 ui.fields 驱动的表单。
 *
 * ⚠ hook 调用顺序是硬契约（M4-PLAN §6 R1）：这个组件 20 个 hooks，
 * 顺序与旧实现逐行对齐（17 useState → 3 useRef → 6 useEffect → 3 useMemo →
 * 2 useState（视图覆盖 / 全量配方）→ 4 useEffect → 2 useMemo）。
 * 重排不会报错，只会让「切配方后表单闪回默认值」这类 bug 变成偶发。
 */
import { h, useEffect, useMemo, useRef, useState } from '../../shared/react.ts';
import { api } from '../../shared/api.ts';
import {
  DRAFTS_KEY, H3_MAX_FRAMES, H3_MAX_SECONDS, H3_MIN_SECONDS, SIDEBAR_DEFAULT, framesForSeconds,
} from '../../shared/constants.ts';
import { GraphPreview } from '../graph/GraphPreview.ts';
import { CreatorField } from '../recipes/CreatorField.ts';
import { RECIPE_KIND_LABEL, GENERATE_POLL_MS, LORA_RETRY_MS, appendReference, editModeAdjust,
  loadLoraList, loraRowsFromParams, referenceShasFromParams, resolveSeed, serializeLoras,
  serializeReferences, uploadReference } from '../recipes/model.ts';
import { normalizeFieldValue, recipeFormValues } from '../recipes/form.ts';
import { fallbackRecipeFor, pickDefaultRecipeId, readStoredRecipe, rememberRecipe } from '../recipes/defaults.ts';
import { recipeMatchesKind, recipeOutputLabel } from '../recipes/outputs.ts';
import { generateStatusText } from '../recipes/status.ts';
import { draftOf, draftStore, dropDraft } from './drafts.ts';
import { readText, writeText } from './text.ts';

export interface CreatorPaneProps {
  mode: any;
  onNotify: any;
  onGenerated: any;
  prefill: any;
  defaultsReq: any;
  sidebarWidth: any;
  onSidebarDrag: any;
  onSidebarReset: any;
}

export function CreatorPane({ mode, onNotify, onGenerated, prefill, defaultsReq, sidebarWidth, onSidebarDrag, onSidebarReset }: CreatorPaneProps) {
  const [recipes, setRecipes] = useState<any[]>([]);
  const [listError, setListError] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  // 一份清单 + 类型筛选：图像与视频共用同一个入口，只是模型/节点图不同。
  const [kindFilter, setKindFilter] = useState<string>(() => readText('dsh-comfy-studio:recipe-kind', 'all'));
  const [recipeId, setRecipeId] = useState<string>('');
  const [fields, setFields] = useState<any[]>([]);
  const [values, setValues] = useState<any>({});
  const [generating, setGenerating] = useState<boolean>(false);
  const [loraNames, setLoraNames] = useState<any[]>([]);
  const [loraError, setLoraError] = useState<string>('');
  const [uploading, setUploading] = useState<boolean>(false);
  // 草稿落 localStorage：从工作流树点配方会重挂创作台，不能把没提交的表单改动丢掉。
  const [drafts, setDrafts] = useState<any>(() => {
    try {
      const raw = readText(DRAFTS_KEY, '');
      if (raw === '') return {};
      const parsed = JSON.parse(raw);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  });
  const [elapsed, setElapsed] = useState<number>(0);
  const [queueInfo, setQueueInfo] = useState<any>({ running: [], pending: [] });
  const [loraTick, setLoraTick] = useState<number>(0);
  const [loraBusy, setLoraBusy] = useState<boolean>(false);
  const appliedRef = useRef<any>('');
  const prefillRef = useRef<any>('');
  const defaultsRef = useRef<any>('');
  const draftsRef = useRef<any>({});
  // 刚在这份配方上生成成功：切走时不要把它重新存成草稿（否则「清空草稿」等于没清）。
  const cleanRef = useRef<any>('');
  // 草稿读在副作用里，用 ref 镜像当前值，免得把 drafts 塞进 effect 依赖造成重复套用。
  draftsRef.current = drafts;

  useEffect(() => {
    try { writeText(DRAFTS_KEY, JSON.stringify(drafts)); } catch { /* 存不下不影响使用 */ }
  }, [drafts]);

  async function loadRecipeList() {
    try {
      const data: any = await api('GET', 'recipes');
      const items = data && Array.isArray(data.items) ? data.items : [];
      setRecipes(items);
      setListError(items.length === 0 ? '配方库是空的：~/.dsh/comfy-studio/recipes 下没有可读配方' : '');
      setRecipeId((current: any) => {
        if (current !== '' && items.some((item: any) => item.id === current)) return current;
        // 默认选 qwen-turbo（快的那个），并沿用用户上次选过的配方。
        return pickDefaultRecipeId(items, readStoredRecipe());
      });
    } catch (error: any) {
      setListError('配方列表加载失败：' + error.message);
      onNotify('配方列表加载失败：' + error.message, 'err');
    }
  }

  // 挂载时拉一次；每次切进创作模式再拉一次（配方可能刚被别的标签页改过）。
  useEffect(() => { loadRecipeList(); }, [mode]);

  /**
   * LoRA 选项只在表单里真有 loras 字段时才拉（GET nodes，模块内缓存 60 秒）。
   * - 打开面板时 ComfyUI 还没起来（names 空 / 请求失败）→ 8 秒后自动重试一次；
   * - 点「刷新」按钮 → loraTick 变化，重跑本 effect 并强制绕过缓存。
   * 离线时 nodes 为空，控件给「ComfyUI 未运行」而不是静默没有选项。
   */
  const wantLoras = fields.some((field: any) => field.type === 'loras');
  useEffect(() => {
    if (!wantLoras) return undefined;
    let alive = true;
    let retry: any = 0;
    const apply = (cache: any) => {
      setLoraNames(Array.isArray(cache.names) ? cache.names : []);
      setLoraError(cache.names.length === 0
        ? (cache.online ? 'LoRA 列表为空：ComfyUI 的 models/loras 下没有文件' : 'ComfyUI 未运行，LoRA 列表不可用')
        : '');
    };
    const run = (force: any, retryOnce: any) => {
      if (force) setLoraBusy(true);
      loadLoraList(force)
        .then((cache: any) => {
          if (!alive) return;
          apply(cache);
          // ComfyUI 是面板打开之后才起来的：只自动重试一次，别无限打服务端。
          if (retryOnce && cache.names.length === 0) {
            retry = setTimeout(() => { if (alive) run(true, false); }, LORA_RETRY_MS);
          }
        })
        .catch((error: any) => {
          if (!alive) return;
          setLoraError('LoRA 列表加载失败：' + error.message);
          if (retryOnce) retry = setTimeout(() => { if (alive) run(true, false); }, LORA_RETRY_MS);
        })
        .finally(() => { if (alive) setLoraBusy(false); });
    };
    run(loraTick > 0, true);
    return () => { alive = false; clearTimeout(retry); };
  }, [wantLoras, loraTick]);

  const selected = useMemo(() => recipes.find((item: any) => item.id === recipeId), [recipes, recipeId]);

  /**
   * 切到另一份配方前，把当前表单值按配方 id 存成草稿。切回来时（下面的 effect）
   * 优先读草稿，prompt / 尺寸这些用户打过的字不会被配方默认值冲掉。
   */
  function stashDraft() {
    if (recipeId === '') return;
    if (cleanRef.current === recipeId) return;
    setDrafts((store: any) => draftStore(store, recipeId, values));
  }

  function pickRecipe(id: any) {
    if (id === recipeId) return;
    stashDraft();
    cleanRef.current = '';
    rememberRecipe(id);
    setRecipeId(id);
  }

  /* ---------- 渲染器：配方 = 工作流 + 渲染方式 ---------- */

  // null = 跟随配方自带的 render（视频→节点图，图像→表单）；用户点切换后临时覆盖。
  const [viewOverride, setViewOverride] = useState<any>(null);
  // 节点图需要 recipe.workflow，而列表是 slim 的（不带 workflow），所以选中后再拉一份全量。
  const [recipeFull, setRecipeFull] = useState<any>(null);

  const selectedId = selected ? selected.id : '';
  const defaultView = selected && selected.render === 'graph' ? 'graph' : 'form';
  const activeView = viewOverride === 'graph' || viewOverride === 'form' ? viewOverride : defaultView;

  useEffect(() => { setViewOverride(null); }, [selectedId]);

  useEffect(() => {
    // 先清空：切配方/切视图时，上一份的节点图绝不能顶着新配方的名字继续显示。
    setRecipeFull(null);
    if (selectedId === '' || activeView !== 'graph') return undefined;
    let alive = true;
    (async () => {
      try {
        const data: any = await api('POST', 'recipe', { id: selectedId });
        if (!alive) return;
        if (data && data.workflow !== null && typeof data.workflow === 'object') setRecipeFull(data);
        else onNotify('这份配方没有可画的节点图，已停在参数视图', 'err');
      } catch (error: any) {
        // 失败不能静默：否则用户会以为看到的是新配方的图。
        if (alive) onNotify('读取节点图失败：' + error.message, 'err');
      }
    })();
    return () => { alive = false; };
  }, [selectedId, activeView]);

  useEffect(() => {
    if (!selected) return;
    // 列表重载会换掉对象身份，但同一份配方不该把用户改过的值冲掉。
    if (appliedRef.current === selected.id) return;
    appliedRef.current = selected.id;
    const list = selected.ui && Array.isArray(selected.ui.fields) ? selected.ui.fields : [];
    setFields(list);
    const draft = draftOf(draftsRef.current, selected.id);
    setValues(draft === undefined ? recipeFormValues(selected, list) : draft);
  }, [selected]);

  /**
   * 图库「用这些参数再生成」：Page 递进来 {token, recipe, params}。
   * 配方列表可能还没拉到，所以 recipes 变化时也重试；token 相同不重复套用。
   */
  useEffect(() => {
    if (!prefill || typeof prefill !== 'object') return;
    if (!prefill.recipe || prefill.token === prefillRef.current) return;
    const recipe = recipes.find((item: any) => item.id === prefill.recipe);
    if (!recipe) {
      if (recipes.length === 0) return; // 等配方列表回来再试
      prefillRef.current = prefill.token;
      onNotify('图库里记录的配方不在配方库：' + prefill.recipe, 'err');
      return;
    }
    prefillRef.current = prefill.token;
    const list = recipe.ui && Array.isArray(recipe.ui.fields) ? recipe.ui.fields : [];
    const params = prefill.params && typeof prefill.params === 'object' ? prefill.params : {};
    const next: any = recipeFormValues(recipe, list);
    for (const field of list) {
      if (field.type === 'loras') {
        next[field.key] = loraRowsFromParams(params[field.key]);
        continue;
      }
      if (field.type === 'images') {
        next[field.key] = referenceShasFromParams(params);
        continue;
      }
      if (Object.hasOwn(params, field.key)) next[field.key] = normalizeFieldValue(field, params[field.key]);
    }
    stashDraft();
    appliedRef.current = recipe.id;
    rememberRecipe(recipe.id);
    setRecipeId(recipe.id);
    setFields(list);
    setValues(next);
    onNotify('已回填「' + (recipe.label || recipe.name || recipe.id) + '」，确认参数后点生成');
  }, [prefill, recipes]);

  /**
   * 图库无侧车产物的「用当前配方的默认值生成」：Page 只给 kind，配方列表在这里，
   * 所以由创作台按 kind 选配方（image → 上次的图像配方或 qwen-turbo；video → h3-turbo480），
   * 填该配方的默认值，并清掉这份配方的草稿——不假装恢复那条产物的参数。
   */
  useEffect(() => {
    if (!defaultsReq || typeof defaultsReq !== 'object') return;
    if (!defaultsReq.token || defaultsReq.token === defaultsRef.current) return;
    if (recipes.length === 0) return; // 等配方列表回来再试
    defaultsRef.current = defaultsReq.token;
    const wanted = defaultsReq.kind === 'video' ? 'video' : 'image';
    const id = fallbackRecipeFor(wanted, recipes, readStoredRecipe());
    const recipe = recipes.find((item: any) => item.id === id);
    if (!recipe) {
      onNotify('配方库里没有可用的' + (wanted === 'video' ? '视频' : '图像') + '配方', 'err');
      return;
    }
    const list = recipe.ui && Array.isArray(recipe.ui.fields) ? recipe.ui.fields : [];
    appliedRef.current = recipe.id;
    setDrafts((store: any) => dropDraft(store, recipe.id));
    cleanRef.current = recipe.id;
    rememberRecipe(recipe.id);
    setRecipeId(recipe.id);
    setFields(list);
    setValues(recipeFormValues(recipe, list));
    onNotify('已选中「' + (recipe.label || recipe.name || recipe.id) + '」：参数是配方默认值，不是这条产物的参数');
  }, [defaultsReq, recipes]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const wanted = kindFilter === 'image' || kindFilter === 'video' ? kindFilter : 'all';
    return recipes.filter((item: any) => {
      if (!recipeMatchesKind(item, wanted)) return false;
      if (needle === '') return true;
      return (String(item.label || '') + ' ' + String(item.name || '') + ' ' + String(item.id || '')).toLowerCase().includes(needle);
    });
  }, [recipes, query, kindFilter]);

  // 计数按「产物」算：双输出配方会同时进图像和视频两档，加起来可能大于总数。
  const kindCounts = useMemo(() => {
    const bag: any = { all: recipes.length, image: 0, video: 0 };
    for (const item of recipes) {
      if (recipeMatchesKind(item, 'image')) bag.image += 1;
      if (recipeMatchesKind(item, 'video')) bag.video += 1;
    }
    return bag;
  }, [recipes]);

  const grouped = useMemo(() => {
    const buckets: any = { image: [], video: [] };
    for (const item of visible) (item.kind === 'video' ? buckets.video : buckets.image).push(item);
    return buckets;
  }, [visible]);

  function setFieldValue(key: any, next: any) {
    // 用户又动手改了：这份配方重新变成「有未保存的改动」，值得留草稿。
    cleanRef.current = '';
    setValues((current: any) => ({ ...current, [key]: next }));
  }

  /**
   * 参考图上传：每张先算 sha256，再以 <sha>.png 落到 ComfyUI 的 input/dsh/。
   * 逐张累加，到上限就停并提示；返回最新的 sha 列表。
   */
  async function uploadImages(files: any, field: any, current: any) {
    const max = Number.isInteger(field.max) && field.max > 0 ? field.max : 8;
    let list = Array.isArray(current) ? current.slice() : [];
    setUploading(true);
    try {
      for (const file of Array.from(files || []) as any[]) {
        if (list.length >= max) { onNotify('参考图最多 ' + max + ' 张', 'err'); break; }
        if (!/^image\//.test(String(file.type || ''))) { onNotify('只支持图片文件：' + file.name, 'err'); continue; }
        const sha = await uploadReference(file);
        const next = appendReference(list, sha, max);
        if (next.length === list.length) { onNotify('这张已经加过了：' + file.name); continue; }
        list = next;
        setFieldValue(field.key, list);
      }
      if (list.length > 0) onNotify('参考图已上传：' + list.length + ' 张');
    } catch (error: any) {
      onNotify('参考图上传失败：' + error.message, 'err');
    } finally {
      setUploading(false);
    }
    return list;
  }

  /**
   * 提交：逐字段序列化。
   * - loras → [{sha|name, scale}]（能取 sha 就取，服务端只吃 sha）
   * - images → 1 张写 source_sha，2–8 张写 source_shas（两者不能并存）
   * - seed 为 -1 → 换成随机非负 int32，服务端永远收不到 -1
   * - duration_seconds 越界 → 中文报错并中止，不静默截断
   */
  async function generate() {
    if (generating) return;
    if (recipeId === '') { onNotify('先选一份配方', 'err'); return; }
    const params: any = {};
    const missing: any[] = [];
    let randomSeed: any;
    for (const field of fields) {
      const raw = values[field.key];
      if (field.type === 'loras') {
        const refs = serializeLoras(raw);
        if (refs.length > 0) params[field.key] = refs;
        continue;
      }
      if (field.type === 'images') {
        Object.assign(params, serializeReferences(Array.isArray(raw) ? raw : []));
        continue;
      }
      if (raw === undefined || raw === null) continue;
      if (field.required && String(raw).trim() === '') {
        missing.push(field.label || field.key);
        continue;
      }
      if (field.type === 'seed') {
        const seed = resolveSeed(raw);
        if (Number(raw) < 0) randomSeed = seed;
        params[field.key] = seed;
        continue;
      }
      if (field.key === 'duration_seconds') {
        const seconds = Number(raw);
        if (!Number.isFinite(seconds) || seconds < H3_MIN_SECONDS || seconds > H3_MAX_SECONDS) {
          onNotify('视频时长必须在 ' + H3_MIN_SECONDS + '–' + H3_MAX_SECONDS + ' 秒之间（'
            + H3_MAX_SECONDS + ' 秒 = ' + H3_MAX_FRAMES + ' 帧上限），当前 ' + String(raw)
            + ' 秒会换算成 ' + framesForSeconds(raw) + ' 帧：不会自动截断，请改小或拆分镜头。', 'err');
          return;
        }
        params[field.key] = seconds;
        continue;
      }
      params[field.key] = raw;
    }
    if (missing.length > 0) { onNotify('请填写：' + missing.join('、'), 'err'); return; }
    // 2 张以上参考图走 reference_mode=edit：先收敛它那两条硬约束，再提交。
    // 图库「用这些参数再生成」也走这条路，所以多图任务的重跑同样不会再 400。
    const editNotes = editModeAdjust(params);
    if (editNotes.length > 0) onNotify('多图编辑约束已收敛：' + editNotes.join('；'));
    setElapsed(0);
    setQueueInfo({ running: [], pending: [] });
    setGenerating(true);
    try {
      const data: any = await api('POST', 'recipe/run', { recipe: recipeId, params });
      // files 是 [落盘路径, 播放地址] 两条指向同一个产物：只数落盘路径才是「几个文件」。
      const produced = Array.isArray(data.files)
        ? data.files.filter((item: any) => typeof item === 'string' && !item.startsWith('/api/')).length
        : (data.url ? 1 : 0);
      onNotify('生成完成 · ' + Number(data.elapsed_seconds || 0).toFixed(1) + ' 秒 · ' + produced + ' 个文件'
        + (randomSeed === undefined ? '' : ' · 种子 ' + randomSeed));
      if (Array.isArray(data.warnings) && data.warnings.length > 0) onNotify(data.warnings.slice(0, 3).join('\n'), 'err');
      // 生成成功就把这份配方的草稿清掉：再切回来看到的是配方默认值，不是刚才那套。
      // cleanRef 一起记上，免得切走时 stashDraft 又把它存回去。
      setDrafts((store: any) => dropDraft(store, recipeId));
      cleanRef.current = recipeId;
      onGenerated(data);
    } catch (error: any) {
      onNotify(error.message, 'err');
    } finally {
      setGenerating(false);
    }
  }

  /**
   * 生成中每 2 秒看一次队列：按钮从静态「生成中…」变成「已排队 / 生成中 · N 秒」。
   * 失败也只保留上一次状态，不打断这次生成；generating 变 false（完成或报错）时
   * effect 清理会停掉轮询，组件卸载时同样停。
   */
  useEffect(() => {
    if (!generating) return undefined;
    let alive = true;
    const startedAt = Date.now();
    const tick = async () => {
      try {
        const data: any = await api('GET', 'queue');
        if (!alive) return;
        setQueueInfo({
          running: data && Array.isArray(data.running) ? data.running : [],
          pending: data && Array.isArray(data.pending) ? data.pending : [],
        });
      } catch { /* 队列读不到就沿用上一份快照，别把生成中的提示变成报错 */ }
      if (alive) setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    };
    tick();
    const timer = setInterval(tick, GENERATE_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [generating]);

  const rowOf = (item: any) => h('div', {
    key: item.kind + ':' + item.id,
    className: 'cfs-item' + (item.id === recipeId ? ' on' : ''),
    onClick: () => pickRecipe(item.id),
  },
  h('span', {}, item.label || item.name || item.id),
  h('i', {}, recipeOutputLabel(item)));

  const fieldList = (list: any[]) => list.map((field: any) => h(CreatorField, {
    key: field.key, field,
    value: values[field.key],
    onChange: (next: any) => setFieldValue(field.key, next),
    loraNames,
    loraError,
    onUpload: uploadImages,
    uploading,
    loraRefresh: () => setLoraTick((count: any) => count + 1),
    loraRefreshing: loraBusy,
  }));

  return h('div', { className: 'cfs-creator', style: mode === 'graph' ? { display: 'none' } : undefined },
    h('div', { className: 'cfs-rlist', style: { width: (sidebarWidth || SIDEBAR_DEFAULT) + 'px' } },
      h('span', {
        className: 'cfs-vsplit', title: '拖动改宽度 · 双击恢复 220px',
        onPointerDown: onSidebarDrag, onDoubleClick: onSidebarReset,
      }),
      h('input', {
        className: 'cfs-search', value: query, placeholder: '搜索配方…',
        onChange: (event: any) => setQuery(event.target.value),
      }),
      h('div', { className: 'cfs-kfilter' },
        ...['all', 'image', 'video'].map((kind) => h('button', {
          key: kind,
          className: 'cfs-btn' + (kindFilter === kind ? ' p' : ''),
          style: { padding: '1px 7px' },
          onClick: () => { setKindFilter(kind); writeText('dsh-comfy-studio:recipe-kind', kind); },
        }, kind === 'all' ? '全部 ' + kindCounts.all : kind === 'image' ? '图像 ' + kindCounts.image : '视频 ' + kindCounts.video))),
      h('div', { className: 'cfs-scroll' },
        listError !== '' ? h('div', { className: 'cfs-empty' }, listError) : null,
        visible.length === 0 && listError === '' ? h('div', { className: 'cfs-empty' }, '没有匹配的配方') : null,
        grouped.image.length > 0
          ? h('div', { className: 'cfs-cat' }, RECIPE_KIND_LABEL.image + '（' + grouped.image.length + '）')
          : null,
        ...grouped.image.map(rowOf),
        grouped.video.length > 0
          ? h('div', { className: 'cfs-cat' }, RECIPE_KIND_LABEL.video + '（' + grouped.video.length + '）')
          : null,
        ...grouped.video.map(rowOf))),
    h('div', { className: 'cfs-rform' },
      h('div', { className: 'cfs-h' }, selected ? (selected.label || selected.name || selected.id) : '创作台'),
      selected === undefined ? null : h('div', { className: 'cfs-rview' },
        h('button', { className: 'cfs-btn' + (activeView === 'form' ? ' on' : ''), onClick: () => setViewOverride('form') }, '表单'),
        h('button', { className: 'cfs-btn' + (activeView === 'graph' ? ' on' : ''), onClick: () => setViewOverride('graph') }, '节点图'),
        h('span', { className: 'cfs-tag' },
          '默认 ' + (defaultView === 'graph' ? '节点图（视频配方）' : '表单（图像配方）')
          + (fields.length > 0 ? ' · ' + fields.length + ' 个可调参数' : ''))),
      h('div', { className: 'cfs-rbody' },
        selected === undefined
          ? h('div', { className: 'cfs-empty' }, '左栏选一份配方，这里就会出现它的表单。')
          : (activeView === 'graph'
            ? [
              h('div', { key: 'gview', className: 'cfs-rgraph' },
                recipeFull
                  ? h(GraphPreview, { key: 'gp', workflow: recipeFull.workflow, defs: null, height: 320 })
                  : h('div', { className: 'cfs-empty' }, '正在读取这张配方的节点图…'),
                h('div', { className: 'cfs-tag' },
                  recipeFull
                    ? '配方本体：' + Object.keys(recipeFull.workflow || {}).length + ' 个节点（只读预览，连线与参数都在图上）'
                    : '')),
              ...fieldList(fields),
            ]
            : (fields.length === 0
              ? h('div', { className: 'cfs-empty' }, '这份配方没有可编辑字段。')
              : fieldList(fields)))),
      h('div', { className: 'cfs-rfoot' },
        h('button', { className: 'cfs-btn p', disabled: generating || uploading || recipeId === '', onClick: generate },
          generating ? generateStatusText(elapsed, queueInfo) : uploading ? '上传中…' : '生成'),
        h('span', { className: 'cfs-rhint' },
          selected && selected.output && selected.output.type
            ? '产物：' + (selected.output.type === 'video' ? '视频' : '图片') + ' · 生成后自动切到「结果」'
            : '')),
    ));
}
