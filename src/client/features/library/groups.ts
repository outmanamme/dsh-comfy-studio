/**
 * 面板「工作流 / 配方」树的分组（Task 8）。纯函数：不 import React、不读全局、不碰磁盘 ——
 * attribution 由调用方按参数传入（Page 传的是模块级 attributionCache 的快照）。
 *
 * 修的是什么：旧渲染按**结构签名**取配方（recipesBySig.get(node.signature)），而签名只看
 * 节点类型与连线拓扑。A/B/C 三条真实不同的单支工作流共用一个签名，于是每条工作流下面都
 * 挂上同一份配方清单 —— 用户看到的就是「三组里列着同样的 A/B/C」。
 *
 * 现在的语义：
 *   组头 = 一个工作流条目（GET workflows 的列表项）；
 *   组内 = workflowId 指向它的配方，**一份配方只进一个组**。
 *
 * 归属优先级（与 features/recipes/save-plan.ts 的 planSaveTarget 同口径）：
 *   1. 配方原文的 workflowId（Ruling 26：原文最权威），且该 id 仍在当前条目里；
 *   2. GET library/attribution 的 map（整库快照，历史配方的兜底）；
 *   3. 都没有 → 待归属（pending），不挂到任何组。
 *
 * 冗余判定（控制方裁定）：客户端拿不到节点图（列表项不含 workflow），算不了内容等价性，
 * 只能按「同签名组内、且不是 primaries 指定的那个」判冗余。这是保守判定：签名相同但内容
 * 不同的真实变体也会被标上，所以 duplicateIds 只是**标记**，条目照样是独立组、配方照样
 * 可见；页面用折叠行 + 「合并」按钮呈现，能否真合并由服务端 POST library/merge 校验
 * （不等价整批 409）。客户端不做「等价」判定。
 *
 * 三条容易踩反的边界（Ruling 27 / 28 / 29，改之前先读）：
 *   27 · 删除是**按签名删整组**（studio-deletion.js 的 deleteRecipesBySignature），所以
 *        组上还要有一个「该签名下全部配方数」signatureRecipeTotal：它只认签名、不认归属，
 *        与 recipeTotal（归属到这一条的数）是两个用途，别互相替代。
 *   28 · 服务端 pending 有两种语义：candidates 为空 = 库条目里没有同签名条目（不是歧义），
 *        并列最小 = 真歧义。只有**候选 ≥ 2** 时才禁止客户端的「唯一同签名条目」兜底。
 *   29 · duplicateIds 的桶只放 source === 'library' 的条目：primaries 本来就只来自库条目
 *        （computeAttribution 的 entries = libraryEntriesWithGraph），把模板 / recipe-base
 *        算进桶里会让「只读模板」被打成副本、本体与副本说反。候选列表仍用全量（比服务端宽，
 *        因为模板也能当归属目标）。
 */
import { normalizeAttribution, type AttributionSnapshot } from '../recipes/save-plan.ts';

/** 列表项的最小形状（GET workflows 的 items）。只用这几个字段，其余原样带回页面。 */
export interface WorkflowEntryLike {
  id?: unknown;
  name?: unknown;
  signature?: unknown;
  source?: unknown;
  origin?: unknown;
  nodeCount?: unknown;
  recipeCount?: unknown;
  [key: string]: unknown;
}

/** 配方列表项（GET recipes 的 items，slim：不带 workflow，但**带 bind**）。 */
export interface RecipeLike {
  id?: unknown;
  label?: unknown;
  name?: unknown;
  /** 撞键复用时用户给过的新名字：模糊查与本地过滤都要认，否则「我起过这个名字」找不到。 */
  aliases?: unknown;
  workflowId?: unknown;
  workflowSig?: unknown;
  /** 旧形状：产物类型数组。 */
  outputs?: unknown;
  /** 新形状：{type:'image'|'video'} —— 束只有一种产物。 */
  output?: unknown;
  /** 非 pinned 且 30 天无 run 会被归档：列表要显示出来。 */
  pinned?: unknown;
  [key: string]: unknown;
}

export interface LibraryTreeInput {
  /** 工作流条目（GET workflows items / 客户端兜底拼的同形数组）。 */
  library?: unknown;
  /** 配方（GET recipes items）。 */
  recipes?: unknown;
  /** GET library/attribution 快照；缺字段 / 旧宿主 404 时按空映射处理。 */
  attribution?: unknown;
  /** 搜索词（已由页面 libQuery 传入，这里自己再 trim + lower）。 */
  needle?: unknown;
  /** 折叠状态：按 node.id 记（ruling 5：语义不变）。缺省一律收起。 */
  openGroups?: unknown;
}

export interface LibraryTreeGroup {
  /** 组头对应的条目 id（= 折叠状态键）。 */
  workflowId: string;
  name: string;
  /** 指向这条工作流、且通过搜索过滤的配方。 */
  recipes: RecipeLike[];
  /**
   * 同一签名组里的冗余条目 id：不含 primaries 指定的本体；**自身冗余时包含自身**，
   * 页面据此判断「这是同签名副本」并给「并入本体」按钮。
   */
  duplicateIds: string[];
  /** 折叠状态（openGroups[workflowId] === true）。 */
  open: boolean;
  /**
   * 归属到这条工作流的配方总数（**不受搜索影响**）。
   * 只用于「这条工作流自己挂了几份」的说明，**不能**拿去当删除确认的数量（见下一个字段）。
   */
  recipeTotal: number;
  /**
   * 该**结构签名**下的配方总数（不认归属，只认签名；同样不受搜索影响）。
   *
   * 删除确认必须用这个：服务端 `deleteWorkflowWithRecipes` 走的是
   * `deleteRecipesBySignature(signature)` —— 删一条会连坐同签名其他条目挂的配方
   * （studio-deletion.js:58，回执里也写着「同一张图还有 N 个库条目…它们挂的配方也已一起删除」）。
   * A/B/C 同签名时用 recipeTotal 会写着「1 份」实际删 3 份，B/C 的配方被毁还一句告警都没有。
   *
   * 签名为空（0 节点 UI 存档）时找不到有意义的签名，退回 recipeTotal：删它不会波及别人。
   */
  signatureRecipeTotal: number;
}

export interface LibraryTree {
  groups: LibraryTreeGroup[];
  /** 待归属：服务端说「推断不唯一」的，加上本地完全找不到归属的。 */
  pending: Array<{recipeId: string; candidates: string[]}>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 搜索归一：两端空白、大小写都不该影响匹配。 */
function needleOf(value: unknown): string {
  return text(value).toLowerCase();
}

/**
 * 配方（参数束）是否命中搜索词：名字 / label / id / **别名** / 产物类型。
 *
 * 别名必须算进来：撞键复用时用户给的新名字只存在于 aliases 里，不认它就等于
 * 「用户起过的名字搜不到自己那份束」。产物类型同时认新形状 output.type 与旧 outputs[]。
 */
export function recipeMatches(item: RecipeLike | null | undefined, needle: unknown): boolean {
  const want = needleOf(needle);
  if (want === '') return true;
  if (item === null || typeof item !== 'object') return false;
  const output = item.output;
  const outputType = output !== null && typeof output === 'object' && typeof (output as { type?: unknown }).type === 'string'
    ? (output as { type: string }).type : '';
  const aliases = Array.isArray(item.aliases) ? item.aliases : [];
  const hay = [item.label, item.name, item.id, outputType]
    .concat(Array.isArray(item.outputs) ? item.outputs : [])
    .concat(aliases)
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return hay.includes(want);
}

/** 组头是否命中搜索词：名字 / id / 来源（与旧 wfNodes 过滤同口径）。 */
function entryMatches(item: Record<string, unknown>, needle: string): boolean {
  if (needle === '') return true;
  const hay = [item.name, item.id, item.origin, item.source]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return hay.includes(needle);
}

/**
 * 按真实归属把工作流条目与配方组装成树。
 *
 * 纯函数：同一份输入恒得同一份输出，不改入参（返回的 recipe 数组是新数组，元素引用原对象）。
 */
export function buildLibraryTree(input: LibraryTreeInput = {}): LibraryTree {
  const rawLibrary = Array.isArray(input.library) ? input.library : [];
  const rawRecipes = Array.isArray(input.recipes) ? input.recipes : [];
  const attribution: AttributionSnapshot = normalizeAttribution(input.attribution);
  const needle = needleOf(input.needle);
  const openGroups = input.openGroups !== null && typeof input.openGroups === 'object' && !Array.isArray(input.openGroups)
    ? input.openGroups as Record<string, unknown>
    : {};

  // ── 条目索引（id 恒唯一；重复 id 只认第一条，顺序沿用服务端给的顺序）──
  const entries: Array<{id: string; node: Record<string, unknown>; signature: string}> = [];
  const byId = new Map<string, {id: string; node: Record<string, unknown>; signature: string}>();
  for (const raw of rawLibrary) {
    if (raw === null || typeof raw !== 'object') continue;
    const node = raw as Record<string, unknown>;
    const id = text(node.id);
    if (id === '' || byId.has(id)) continue;
    const row = {id, node, signature: text(node.signature)};
    byId.set(id, row);
    entries.push(row);
  }

  // ── 签名桶 ──
  // buckets：**全量**条目，只给「孤儿配方的候选」用 —— 模板与 recipe-base 也能当归属目标
  //（服务端 computeAttribution 的 entries 只来自库条目，所以这里比服务端宽，是有意的）。
  const buckets = new Map<string, string[]>();
  // libraryBuckets：**只放 source === 'library'**，给冗余判定用。primaries 本来就只来自库条目
  //（attribution.js 用 libraryEntriesWithGraph），桶里混进模板会让「本体 / 副本」说反：
  // 从模板存进库之后，模板会被算成「同签名副本」，而它的本体其实是那条库条目。
  // 口径与 studio-deletion.js 的 siblingLibraryEntries 对齐。
  const libraryBuckets = new Map<string, string[]>();
  for (const row of entries) {
    if (row.signature === '') continue; // 0 节点条目共用一个空签名，不参与分组与冗余判定
    const bucket = buckets.get(row.signature);
    if (bucket === undefined) buckets.set(row.signature, [row.id]);
    else bucket.push(row.id);
    if (row.node.source !== 'library') continue;
    const libBucket = libraryBuckets.get(row.signature);
    if (libBucket === undefined) libraryBuckets.set(row.signature, [row.id]);
    else libBucket.push(row.id);
  }

  // 服务端 pending 的候选数（Ruling 28）：candidates 为空只说明「库条目里没有同签名条目」，
  // 不是歧义；只有 >= 2 才是真歧义，那才禁止客户端的「唯一同签名条目」兜底。
  const pendingCandidateCount = new Map<string, number>();
  for (const row of attribution.pending) {
    const id = text(row && row.recipeId);
    if (id === '') continue;
    const count = Array.isArray(row.candidates)
      ? row.candidates.filter((candidate: unknown) => text(candidate) !== '').length : 0;
    pendingCandidateCount.set(id, Math.max(count, pendingCandidateCount.get(id) ?? 0));
  }

  // 签名级配方数（Ruling 27）：只认 workflowSig，不认归属 —— 服务端删除就是按签名删整组。
  const signatureRecipeCount = new Map<string, number>();
  for (const raw of rawRecipes) {
    if (raw === null || typeof raw !== 'object') continue;
    const signature = text((raw as RecipeLike).workflowSig);
    if (signature === '') continue;
    signatureRecipeCount.set(signature, (signatureRecipeCount.get(signature) ?? 0) + 1);
  }

  // ── 每份配方落到唯一一个组：原文 workflowId > 整库快照 > 唯一同签名条目 ──
  const owned = new Map<string, RecipeLike[]>();
  const recipes = new Map<string, RecipeLike>();
  const unresolved: RecipeLike[] = [];
  for (const raw of rawRecipes) {
    if (raw === null || typeof raw !== 'object') continue;
    const item = raw as RecipeLike;
    const id = text(item.id);
    if (id === '') continue;
    recipes.set(id, item);

    const declared = text(item.workflowId);
    let owner = declared !== '' && byId.has(declared) ? declared : '';
    if (owner === '') {
      const mapped = text(attribution.map[id]);
      if (mapped !== '' && byId.has(mapped)) owner = mapped;
    }
    // 没有归属快照时（旧宿主没有 GET library/attribution，整份快照为空）的唯一兜底：
    // 同签名条目只有一条就归它 —— 这正是 attribution.js 分支 b 的「唯一最小」，保守且可解释。
    // 服务端判成 pending 的要分两种（Ruling 28）：candidates 为空只说明「库条目里没有同签名
    // 条目」（模板 / recipe-base 根本不在服务端视野里），不是歧义，照旧兜底；只有候选 >= 2
    // 才是它算过距离后的真歧义，那时客户端不覆盖。
    if (owner === '' && (pendingCandidateCount.get(id) ?? 0) < 2) {
      const signature = text(item.workflowSig);
      const candidates = signature === '' ? [] : (buckets.get(signature) ?? []);
      if (candidates.length === 1) owner = candidates[0];
    }
    if (owner === '') {
      unresolved.push(item);
      continue;
    }
    const bucket = owned.get(owner);
    if (bucket === undefined) owned.set(owner, [item]);
    else bucket.push(item);
  }

  // ── 待归属：服务端 pending 优先（候选是它算出来的距离并列集合），
  //    本地完全找不到归属的补进来（旧宿主没有 attribution 路由时的兜底）──
  const pending: Array<{recipeId: string; candidates: string[]}> = [];
  const pendingSeen = new Set<string>();
  for (const row of attribution.pending) {
    if (row === null || typeof row !== 'object') continue;
    const recipeId = text(row.recipeId);
    if (recipeId === '' || pendingSeen.has(recipeId)) continue;
    // 已经挂进组的（例如原文 workflowId 还在、但服务端按签名距离算成 pending）不重复列。
    if (!recipes.has(recipeId) || isOwned(owned, recipeId)) continue;
    const candidates = Array.isArray(row.candidates)
      ? row.candidates.filter((id) => typeof id === 'string' && id !== '' && byId.has(id))
      : [];
    pendingSeen.add(recipeId);
    pending.push({
      recipeId,
      candidates: candidates.length > 0 ? candidates : candidatesFor(recipes.get(recipeId), buckets, byId),
    });
  }
  for (const item of unresolved) {
    const recipeId = text(item.id);
    if (recipeId === '' || pendingSeen.has(recipeId)) continue;
    pendingSeen.add(recipeId);
    pending.push({recipeId, candidates: candidatesFor(item, buckets, byId)});
  }

  // ── 组装组 ──
  const groups: LibraryTreeGroup[] = [];
  for (const row of entries) {
    const all = owned.get(row.id) ?? [];
    const kids = needle === '' ? all : all.filter((item) => recipeMatches(item, needle));
    // 组头命中就显示（哪怕组内一份都没命中）；否则组内至少一份命中才显示。
    // 反过来就会「搜一个配方，父组消失」，那等于把结果藏起来。
    const headHit = entryMatches(row.node, needle);
    if (!headHit && kids.length === 0) continue;

    // 冗余是**库条目之间**的概念（服务端 mergeLibraryEntries 也只认库条目）：模板 / recipe-base
    // 自身不进桶，它的冗余名单恒为空，否则只读模板会挂上一行「+N 个同签名条目」的库条目。
    const duplicateIds = row.node.source === 'library'
      ? duplicateIdsFor(row.signature, libraryBuckets, attribution.primaries) : [];
    groups.push({
      workflowId: row.id,
      name: text(row.node.name) || row.id,
      recipes: kids,
      duplicateIds,
      open: openGroups[row.id] === true,
      recipeTotal: all.length,
      // 删除确认要的是「签名下全部配方数」（服务端按签名删整组）；空签名退回归属数。
      signatureRecipeTotal: row.signature === '' ? all.length : (signatureRecipeCount.get(row.signature) ?? all.length),
    });
  }

  return {groups, pending};
}

/** 这份配方是否已经挂进了某个组（pending 去重用）。 */
function isOwned(owned: Map<string, RecipeLike[]>, recipeId: string): boolean {
  for (const bucket of owned.values()) {
    for (const item of bucket) if (text(item.id) === recipeId) return true;
  }
  return false;
}

/**
 * 同签名组里的冗余条目：primaries 指定的那个是本体，其余都算冗余。
 *
 * 只遍历**库条目**的桶（Ruling 29）：primaries 只来自库条目，把模板 / recipe-base 算进来会让
 * 「从模板存进库」之后模板被打成副本、本体与副本说反。没有 primaries 就一个都不标 ——
 * 客户端不猜本体。
 */
function duplicateIdsFor(signature: string, bucketMap: Map<string, string[]>, primaries: Record<string, string>): string[] {
  if (signature === '') return [];
  const bucket = bucketMap.get(signature) ?? [];
  if (bucket.length < 2) return [];
  const primary = text(primaries[signature]);
  if (primary === '' || !bucket.includes(primary)) return [];
  return bucket.filter((id) => id !== primary);
}

/**
 * 孤儿配方的候选：同签名的条目。服务端 pending 给的候选是「距离并列最小」的集合；
 * 这里没有节点图，只能给同签名全量（字典序，和 attribution.js 的排序口径一致）。
 *
 * 注意这里传的是**全量**桶（含模板 / recipe-base），比服务端宽：服务端只认库条目，
 * 而模板与 recipe-base 也能当归属目标（POST recipe/save 的 workflowId 接受它们）。
 */
function candidatesFor(
  item: RecipeLike | undefined,
  buckets: Map<string, string[]>,
  byId: Map<string, unknown>,
): string[] {
  if (item === undefined) return [];
  const signature = text(item.workflowSig);
  if (signature === '') return [];
  return (buckets.get(signature) ?? []).filter((id) => byId.has(id)).slice().sort();
}
