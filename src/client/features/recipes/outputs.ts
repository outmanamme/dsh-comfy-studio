// 配方的产物标签 / 筛选 / 旧宿主的降级树（M4-B3）。逐字迁自 client.js 2131-2230。
//
// 这三个「产物口径」函数不直接对宿主暴露（不在 __internals 的 143 个符号里），
// 但配方列表、筛选计数、Page 的图库兜底都走它们，所以单列一个模块。
// 判据：test/client/m4b3-recipes.test.mjs（与旧实现同输入同输出）。
import { RECIPE_KIND_LABEL } from './model.ts';

/**
 * 与 host 的 baseWorkflowName 同一套规则：配方内嵌图没有文件名，用组内配方名推标题，
 * 不再显示「工作流 3cb3dd」。
 */
export function baseWorkflowName(recipes: any, nodeCount: any) {
  const list = Array.isArray(recipes) ? recipes : [];
  const labels = list.map((item: any) => (item && typeof item.label === 'string' ? item.label : '').trim())
    .filter((text: any) => text !== '');
  const count = list.length;
  const nodes = Number(nodeCount) || 0;
  if (labels.length === 0) {
    // 没有 label 的配方（早期 hash 文件名）还有 name：用它兜底，比「配方图 · N 节点」可读。
    const named = list.map((item: any) => (item && typeof item.name === 'string' ? item.name.trim() : ''))
      .filter((text: any) => text !== '');
    if (named.length > 0) return named[0] + (count > 1 ? ' 等 ' + count + ' 份配方' : '');
    return '配方图 · ' + nodes + ' 节点';
  }
  const sorted = labels.slice().sort((a: any, b: any) => a.localeCompare(b, 'zh'));
  // 只有一份配方：它的名字就是这张图的名字，不截断也不加「1 份配方」。
  if (labels.length === 1) return sorted[0];
  let prefix = sorted[0];
  for (const label of sorted) {
    while (prefix !== '' && !label.startsWith(prefix)) prefix = prefix.slice(0, -1);
    if (prefix === '') break;
  }
  const cut = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('·'), prefix.lastIndexOf('-'), prefix.lastIndexOf('_'));
  const head = (cut >= 3 ? prefix.slice(0, cut) : prefix).trim();
  // 阈值 6：太短的前缀（「V2 裸」）比配方名本身更难认。
  if (head.length >= 6) return head + ' · ' + count + ' 份配方';
  const first = sorted[0];
  const short = first.length > 24 ? first.slice(0, 24) + '…' : first;
  return short + ' 等 ' + count + ' 份配方';
}

/**
 * 旧 host（没有 GET workflows 路由）时的降级树：模板 + 库 + 配方 base 在客户端拼。
 * 只用于「宿主还没重启」这一种情况，字段与新接口保持一致，UI 不必分叉。
 */
export function composeWorkflowFallback(library: any, templates: any, recipes: any) {
  const items: any[] = [];
  for (const tpl of Array.isArray(templates) ? templates : []) {
    items.push({
      id: tpl.id, name: tpl.name, source: 'template', origin: tpl.origin,
      nodeCount: tpl.nodeCount, tags: tpl.tags, signature: '',
      recipeCount: 0, recipeIds: [],
    });
  }
  for (const entry of Array.isArray(library) ? library : []) {
    items.push({
      id: entry.id, name: entry.name, source: 'library', origin: 'library',
      nodeCount: entry.nodeCount, tags: entry.tags, signature: '',
      recipeCount: 0, recipeIds: [],
    });
  }
  // 先按签名分组：名字要看整组配方才能推出来（单个配方只能看到签名）。
  const baseGroups = new Map();
  for (const recipe of Array.isArray(recipes) ? recipes : []) {
    const sig = typeof recipe.workflowSig === 'string' ? recipe.workflowSig : '';
    if (sig === '') continue;
    if (!baseGroups.has(sig)) baseGroups.set(sig, []);
    baseGroups.get(sig).push(recipe);
  }
  for (const [sig, group] of baseGroups) {
    const head = group[0] || {};
    items.push({
      id: 'wf-' + sig,
      name: baseWorkflowName(group, head.nodeCount),
      source: 'recipe-base',
      origin: 'recipes',
      nodeCount: head.nodeCount,
      tags: head.outputs,
      signature: sig,
      recipeCount: group.length,
      recipeIds: group.map((recipe: any) => recipe.id),
    });
  }
  return items;
}

/**
 * 束的产物类型集合。
 *
 * 新形状是 `output:{type:'image'|'video'}`（束只有一种产物）；旧数据可能是 `outputs:[...]`
 * 或干脆只有目录 kind。三种都认，顺序即可信度：output.type → outputs[] → kind。
 */
export function recipeOutputKinds(item: any): string[] {
  const output = item && typeof item === 'object' ? item.output : undefined;
  if (output !== null && typeof output === 'object' && typeof output.type === 'string' && output.type !== '') {
    return [output.type];
  }
  const raw = item && Array.isArray(item.outputs) && item.outputs.length > 0 ? item.outputs : [item && item.kind];
  return raw.filter((kind: any) => typeof kind === 'string' && kind !== '');
}

/**
 * 束的产物标签：以 output.type 为准，没有的旧数据退回目录 kind。
 * 这样列表不会再「按目录撒谎」（同一份图既出图又出视频时也不会被折叠成一个）。
 */
export function recipeOutputLabel(item: any) {
  const labels = recipeOutputKinds(item).map((kind: any) => RECIPE_KIND_LABEL[kind] || kind);
  return labels.length > 0 ? labels.join('+') : '参数束';
}

/** 筛选判据：同样以 output 为优先。 */
export function recipeMatchesKind(item: any, wanted: any) {
  if (wanted !== 'image' && wanted !== 'video') return true;
  return recipeOutputKinds(item).includes(wanted);
}
