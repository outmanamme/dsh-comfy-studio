/**
 * 保存目标与画布标签（Task 7）。纯函数：不 import React、不碰磁盘，node --test 直接装载。
 *
 * 保存链的 bug 不是某一个点写错，而是一条链：openWorkflowOnCanvas 清空 libId → 载入配方只挂回
 * canvasRecipe → 保存时找不到归属 → newWorkflow() 新建一条「X · 配方 · 工作流」→ 配方 id 由
 * 名字派生（sha256(kind:name)），多一层名字就是新文件、永不覆盖。所以这里把「该写回哪条工作流」
 * 与「画布该显示什么名字」抽成两个纯函数，由 Page 的载入与保存两处共用同一口径。
 */

/** GET library/attribution 的快照。三个字段都可能缺（旧宿主 404 时降级成空映射）。 */
export interface AttributionSnapshot {
  map: Record<string, string>;
  pending: Array<{recipeId: string; candidates: string[]}>;
  primaries: Record<string, string>;
}

export interface SaveTarget {
  /** 该写回的工作流 id。为空表示没有归属 —— 交给服务端去重分支，客户端不猜。 */
  workflowId?: string;
  /** 浮层里的默认名，按 purpose 分开算（Ruling 25）；空串表示调用方自己兜底（nameRef）。 */
  defaultName: string;
  /** 名字后缀恒为空。留着这个字段是为了让调用点显式写出来：这里不再追加任何后缀。 */
  suffix: '';
}

/**
 * 保存意图。名字必须按意图分开，否则一个默认名会同时服务「写回」与「另存」：
 * 配方 id 恒由 sha256(kind:name) 派生，同名即覆盖原文件，而 UI 同时承诺过「原配方不动」。
 */
export type SavePurpose = 'save-back' | 'save-copy' | 'save-workflow';

export interface SaveTargetInput {
  /** 默认 save-copy：浮层默认名服务「另存」路径，写回路径本来就不读名字。 */
  purpose?: SavePurpose;
  canvasRecipe?: {id?: unknown; label?: unknown; name?: unknown; workflowId?: unknown} | null;
  libId?: string | undefined;
  attribution?: Partial<AttributionSnapshot> | null | unknown;
  /** id → 显示名（库条目与配方共用的映射），只在画布对象缺 label 时用来兜底默认名。 */
  libraryName?: Map<string, string>;
}

/** 降级用的空快照。与 GET library/attribution 成功返回同一形状。 */
export const EMPTY_ATTRIBUTION: AttributionSnapshot = {map: {}, pending: [], primaries: {}};

/** 画布标签上曾被拼上去的来源后缀（历史条目里可能叠了两层）。 */
const TRAILING_STAGE = /\s*·\s*(配方|工作流)$/u;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 只返回名字本身。历史 label 里拼过「 · 配方」（甚至「 · 配方 · 工作流」），这里逐层剥掉；
 * 来源信息由 canvasRecipe 状态表达，不再进名字。
 */
export function canvasLabel(recipe?: {label?: unknown; name?: unknown; id?: unknown} | null): string {
  if (recipe === null || typeof recipe !== 'object') return '';
  let name = text(recipe.label) || text(recipe.name) || text(recipe.id);
  if (name === '') return '';
  // 最多剥三层：正常只有一个后缀，历史 bug 会产生两层，再多就是用户自己起的名字，不动。
  for (let i = 0; i < 3; i += 1) {
    const next = name.replace(TRAILING_STAGE, '').trim();
    if (next === name) break;
    name = next;
  }
  return name;
}

/** 把接口回执 / 任意形状归一成快照：只留非空字符串归属，缺字段补空。 */
export function normalizeAttribution(input: unknown): AttributionSnapshot {
  const source = input !== null && typeof input === 'object' ? input as Record<string, unknown> : {};

  const map: Record<string, string> = {};
  const rawMap = source.map;
  if (rawMap !== null && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [key, value] of Object.entries(rawMap as Record<string, unknown>)) {
      const id = text(value);
      if (id !== '') map[key] = id;
    }
  }

  const pending: AttributionSnapshot['pending'] = [];
  for (const row of Array.isArray(source.pending) ? source.pending : []) {
    if (row === null || typeof row !== 'object') continue;
    const recipeId = text((row as Record<string, unknown>).recipeId);
    if (recipeId === '') continue;
    const rawCandidates = (row as Record<string, unknown>).candidates;
    const candidates = Array.isArray(rawCandidates)
      ? rawCandidates.filter((candidate): candidate is string => typeof candidate === 'string' && candidate !== '')
      : [];
    pending.push({recipeId, candidates});
  }

  const primaries: Record<string, string> = {};
  const rawPrimaries = source.primaries;
  if (rawPrimaries !== null && typeof rawPrimaries === 'object' && !Array.isArray(rawPrimaries)) {
    for (const [signature, value] of Object.entries(rawPrimaries as Record<string, unknown>)) {
      const id = text(value);
      if (id !== '') primaries[signature] = id;
    }
  }

  return {map, pending, primaries};
}

/**
 * 保存该落到哪条工作流。
 *
 * 优先级（控制方裁定，不要改成「先看 libId」）：
 *   1. canvasRecipe.id 在 attribution.map 里有归属 → 用归属。配方是「工作流 + 参数」，
 *      它自己的归属才是本体；画布上碰巧绑着别的库条目不能改写这一点。
 *   2. 否则用画布当前绑定 libId（从库/工作流节点载入的图）。
 *   3. 都没有 → workflowId 为空，交给服务端 saveLibrary 的复用分支自己找可并条目。
 *
 * defaultName 与 workflowId 分开算：名字只用于浮层输入框的初值，不影响写回目标。
 */
export function planSaveTarget(input: SaveTargetInput = {}): SaveTarget {
  const recipe = input.canvasRecipe !== null && typeof input.canvasRecipe === 'object'
    ? input.canvasRecipe : null;
  const attribution = normalizeAttribution(input.attribution);
  const libId = text(input.libId);
  const recipeId = recipe === null ? '' : text(recipe.id);

  // 归属优先级（Ruling 26）：配方原文自带的 workflowId 是权威值（POST recipe 会返回它），
  // attribution 是整库快照、更弱也更晚，只作「历史配方没有该字段」时的兜底。
  const declared = recipe === null ? '' : text(recipe.workflowId);
  const owned = declared !== ''
    ? declared
    : (recipeId === '' ? '' : text(attribution.map[recipeId]));
  const workflowId = owned !== '' ? owned : (libId !== '' ? libId : undefined);

  const names = input.libraryName instanceof Map ? input.libraryName : new Map<string, string>();
  const purpose: SavePurpose = input.purpose === 'save-back' || input.purpose === 'save-workflow'
    ? input.purpose : 'save-copy';
  let defaultName = '';
  if (purpose === 'save-copy') {
    // 另存必须与原名不同：配方 id = sha256(kind:name)，同名就会覆盖原配方，
    // 而「保存为新的配方」按钮承诺原配方一个字节都不动。
    // 有显式 label / name 就以它为准（canvasLabel 会剥历史后缀）；只有 id 时先查名字映射，
    // 查不到才退到 id —— 拿 id 当默认名会让人在浮层里看到一串哈希。
    let baseName = '';
    if (recipe !== null) {
      if (text(recipe.label) !== '' || text(recipe.name) !== '') baseName = canvasLabel(recipe);
      if (baseName === '' && recipeId !== '') baseName = text(names.get(recipeId));
      if (baseName === '' && recipeId !== '') baseName = recipeId;
    }
    if (baseName === '' && libId !== '') baseName = text(names.get(libId));
    defaultName = baseName === '' ? '' : baseName + ' · 副本';
  } else if (purpose === 'save-workflow') {
    // 存工作流写的是绑定条目的名字（saveLibrary 带 id 时会用请求里的 name 覆盖条目名），
    // 所以这里只能用该条目既有名字，绝不能用配方 label —— 那会把别人的工作流改名。
    defaultName = libId === '' ? '' : text(names.get(libId));
  }
  // save-back：不读名字（saveRecipeBack 按 id 写回）。

  return {workflowId, defaultName, suffix: ''};
}
