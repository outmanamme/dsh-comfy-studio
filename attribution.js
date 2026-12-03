/**
 * 归属计算：每份配方属于哪个工作流，以及每个签名组的主条目。
 *
 * 这是**上层模块**——它同时 import comfy.js 与 recipes.js，而这两者谁都不许 import 回来
 * （recipes.js 已经 import comfy.js，反向连线会成环）。index.js 再 import 本文件。
 *
 * 两套输出、一份数据：
 *  - primaries：每个结构签名（workflowSignature）组里的主条目 id
 *  - map：每份配方的归属 id
 * 两者都由同一份 pointerCount（每份配方的 workflowId 指向谁）推出，不各算一遍 ——
 * 否则「主条目」与「配方实际挂在谁下面」会出现两种答案。
 *
 * 与 Task 2 的分界：Task 2 在 comfy.js 的 findReusable 里 pointerCount 一律传 0，
 * 因为那里拿不到配方；**本文件必须传真实值**，它就是 pickPrimary 的首选判据。
 *
 * 库条目的 id 规则、createdAt 口径、节点数口径都不在本文件复述：盘上数据一律走
 * comfy.js 的 libraryEntriesWithGraph()（与 listLibrary 的 id 集合恒等）。
 */
import { ComfyError, LIBRARY_DIR, libraryEntriesWithGraph } from './comfy.js';
import { loadRecipes } from './recipes.js';
import { countParams, pickPrimary, workflowDistance, workflowSignature } from './signature.js';

export { LIBRARY_DIR };

/** 配方的 workflowId：非字符串 / 空白一律当「没写」（写入侧也是这么规范化的）。 */
function workflowIdOf(recipe) {
  return typeof recipe.workflowId === 'string' ? recipe.workflowId.trim() : '';
}

/** 配方的节点图；slim 列表（剥掉 workflow）返回 null。 */
function graphOf(recipe) {
  const raw = recipe.workflow;
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

/** 配方的结构签名：优先用 loadRecipes 现算好的 workflowSig，缺了才从节点图补算。 */
function signatureOfRecipe(recipe) {
  if (typeof recipe.workflowSig === 'string' && recipe.workflowSig !== '') return recipe.workflowSig;
  const graph = graphOf(recipe);
  return graph === null ? '' : workflowSignature(graph);
}

/**
 * 纯调用方没给 nodeCount 时的兜底（盘上路径一律用 libraryEntriesWithGraph 的值）。
 * 口径与 comfy.js 的 nodeCountOf / workflowSignature 一致：只数 class_type 节点。
 */
function countNodes(graph) {
  let total = 0;
  for (const node of Object.values(graph)) {
    if (node !== null && typeof node === 'object' && typeof node.class_type === 'string') total += 1;
  }
  return total;
}

/**
 * 算归属。纯函数：只吃传进来的数据，不碰磁盘（盘上快照见 libraryAttribution）。
 *
 * @param {{library?: Array<{id: string, workflow?: object, nodeCount?: number, createdAt?: number}>, recipes?: Array<object>}} input
 *   library：库条目，**必须带 workflow 节点图**（listLibrary 不带，用 libraryEntriesWithGraph
 *            或调用方自己补）；缺图时直接抛 ComfyError（见下）。nodeCount / createdAt 可选。
 *   recipes：配方，带 id / workflowId? / workflowSig? / workflow?。
 * @returns {{map: Record<string,string>, pending: Array<{recipeId: string, candidates: string[]}>, primaries: Record<string,string>}}
 */
export function computeAttribution(input = {}) {
  const library = Array.isArray(input.library) ? input.library : [];
  const recipes = Array.isArray(input.recipes) ? input.recipes : [];

  // pointerCount 的唯一来源。用真实值而不是 0：这是 pickPrimary 的首选判据，
  // 传 0 会让「被十份配方指向的本体」输给一个空壳（两者参数数相同时）。
  const pointers = new Map();
  for (const recipe of recipes) {
    if (recipe === null || typeof recipe !== 'object') continue;
    const target = workflowIdOf(recipe);
    if (target === '') continue;
    pointers.set(target, (pointers.get(target) ?? 0) + 1);
  }

  const entries = [];
  const seen = new Set();
  for (const item of library) {
    if (item === null || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id : String(item.id ?? '');
    if (id === '' || seen.has(id)) continue;
    const raw = item.workflow;
    // brief 声明的形状（library 只有 {id}）会让每一条的距离都算不出来，
    // 结果是「看着正常、其实全 pending」的空结果 —— 那比报错更难查。这里当场抛。
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ComfyError(
        `归属计算需要库条目带节点图：「${id}」只有元数据。改用 comfy.js 的 libraryEntriesWithGraph()，或给每条补上 workflow`,
        400,
      );
    }
    seen.add(id);
    const declared = Number(item.nodeCount);
    const nodeCount = Number.isFinite(declared) ? declared : countNodes(raw);
    const created = Number(item.createdAt);
    entries.push({
      id,
      workflow: raw,
      nodeCount,
      // 0 节点条目（UI 格式存档）的签名恒为同一个空签名，把它们并进同签名组会把
      // 互不相关的存档折叠成一组，还会让 0 节点的配方对它们算出距离 0 的唯一最小。
      // 所以它们不分组、不当距离候选 —— 但仍可用显式 workflowId 直接归属（见分支 a）。
      signature: nodeCount > 0 ? workflowSignature(raw) : '',
      // slotParams 一律用 countParams：手数参数键会把连线与编辑器字段一起算进去。
      slotParams: countParams(raw),
      pointerCount: pointers.get(id) ?? 0,
      createdAt: Number.isFinite(created) ? created : 0,
    });
  }

  // 签名分组：primaries 与 map 共用这一份 entries，不各算一遍。
  const groups = new Map();
  for (const entry of entries) {
    if (entry.nodeCount === 0) continue;
    const bucket = groups.get(entry.signature);
    if (bucket === undefined) groups.set(entry.signature, [entry]);
    else bucket.push(entry);
  }

  const primaries = {};
  for (const [signature, bucket] of groups) {
    const picked = pickPrimary(bucket);
    // pickPrimary 只在候选为空时返回 null；组里的 bucket 恒非空，这里只是兜空。
    if (picked !== null) primaries[signature] = picked;
  }

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const map = {};
  const pending = [];
  for (const recipe of recipes) {
    if (recipe === null || typeof recipe !== 'object') continue;
    const recipeId = typeof recipe.id === 'string' ? recipe.id : String(recipe.id ?? '');
    if (recipeId === '') continue;

    // ── 判定顺序（改之前先读这段：顺序本身是裁定结果，不是实现细节）──
    //  a. 配方有 workflowId 且该 id 在库中存在 → 直接归属。
    //     这里**不比对签名**：写入侧（Task 4）保证 workflowId 与图一致，读侧再比一次
    //     会让「刚换了底图、还没重存」的配方突然掉出归属。
    //  b. 否则在同签名的库条目里算 workflowDistance，取唯一最小者。
    //  c. 并列最小、或同签名候选为空 → pending，不从候选里随手挑一个。
    const explicit = workflowIdOf(recipe);
    if (explicit !== '' && byId.has(explicit)) {
      map[recipeId] = explicit;
      continue;
    }

    const candidates = groups.get(signatureOfRecipe(recipe)) ?? [];
    if (candidates.length === 0) {
      pending.push({ recipeId, candidates: [] });
      continue;
    }
    const graph = graphOf(recipe);
    // 拿不到节点图（slim 输入）时所有候选并列 0：唯一候选仍可归属，多个一律 pending。
    const measured = candidates.map((entry) => ({
      id: entry.id,
      distance: graph === null ? 0 : workflowDistance(graph, entry.workflow),
    }));
    let best = Infinity;
    for (const row of measured) if (row.distance < best) best = row.distance;
    // candidates 排序固定（字典序）：pending 是给人看的，同一批输入必须给出同一串。
    const tied = measured.filter((row) => row.distance === best).map((row) => row.id).sort();
    if (tied.length === 1) map[recipeId] = tied[0];
    else pending.push({ recipeId, candidates: tied });
  }

  return { map, pending, primaries };
}

/**
 * 盘上快照 → computeAttribution。HTTP 出口与脚本共用这一个入口。
 *
 * 库条目走 comfy.js 的 libraryEntriesWithGraph()：id 规则与 listLibrary 恒等、createdAt 与
 * saveLibrary 的复用判据同源、节点数不用本文件再数一遍。配方走 loadRecipes()（带 workflow，
 * 距离需要它）。
 *
 * @returns {{map: Record<string,string>, pending: Array<{recipeId: string, candidates: string[]}>, primaries: Record<string,string>}}
 */
export function libraryAttribution() {
  const library = libraryEntriesWithGraph().map((entry) => ({
    id: typeof entry.id === 'string' ? entry.id : String(entry.id ?? ''),
    workflow: entry.workflow,
    nodeCount: entry.nodeCount,
    createdAt: entry.createdAt,
  }));
  const recipes = loadRecipes().map((recipe) => ({
    id: recipe.id,
    kind: recipe.kind,
    workflowId: recipe.workflowId,
    workflowSig: recipe.workflowSig,
    workflow: recipe.workflow,
  }));
  return computeAttribution({ library, recipes });
}
