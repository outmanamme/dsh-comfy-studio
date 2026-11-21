// 上次用过的配方 / 默认配方选择（M4-B3）。逐字迁自 client.js 2603-2619、3641-3667。
// 判据：scripts/client-parity.mjs + test/client/m4b3-recipes.test.mjs（localStorage 副作用逐条对照）。
// 两个语义要保住：localStorage 不可用时读回 ''（不是抛错）、记住的 id 不在库里就退回同 kind 第一份。
import { DEFAULT_RECIPE_BY_KIND, RECIPE_STORE_KEY } from './model.ts';

/** 上次选过的配方 id。localStorage 不可用（隐私模式、无 localStorage、SSR）就当没记住。 */
export function readStoredRecipe() {
  try {
    const store = typeof window === 'undefined' ? undefined : window.localStorage;
    const value = store ? store.getItem(RECIPE_STORE_KEY) : null;
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

export function rememberRecipe(id: any) {
  if (typeof id !== 'string' || id === '') return;
  try {
    const store = typeof window === 'undefined' ? undefined : window.localStorage;
    if (store) store.setItem(RECIPE_STORE_KEY, id);
  } catch { /* 隐私模式 / localStorage 被禁：只是记不住，不影响本次选择 */ }
}

/**
 * 什么都没记住时选中哪份配方：钉 qwen-turbo（最快），不是列表第一行 qwen-quality。
 * 记住过且还在库里就用记住的那份；偏好 id 不在库里就退回同 kind 第一份。
 */
export function pickDefaultRecipeId(items: any, storedId: any) {
  const list = Array.isArray(items) ? items : [];
  const stored = String(storedId === undefined || storedId === null ? '' : storedId);
  if (stored !== '' && list.some((item) => item.id === stored)) return stored;
  const preferred = list.find((item) => item.id === DEFAULT_RECIPE_BY_KIND.image);
  if (preferred) return preferred.id;
  const first = list.find((item) => item.kind === 'image') || list[0];
  return first ? first.id : '';
}

/**
 * 图库里没有侧车的产物点「用当前配方的默认值生成」时该选哪份配方：
 * image → 上次用的图像配方，否则 qwen-turbo；video → h3-turbo480。
 * 记住的是别的 kind 不算数；偏好 id 不在库里就退回同 kind 第一份。
 */
export function fallbackRecipeFor(kind: any, items: any, remembered: any) {
  const list = Array.isArray(items) ? items : [];
  const wanted = kind === 'video' ? 'video' : 'image';
  const kindOf = (item: any) => (item && item.kind === 'video' ? 'video' : 'image');
  const same = list.filter((item) => kindOf(item) === wanted);
  const saved = String(remembered === undefined || remembered === null ? '' : remembered);
  if (wanted === 'image' && saved !== '' && same.some((item) => item.id === saved)) return saved;
  const preferred = same.find((item) => item.id === DEFAULT_RECIPE_BY_KIND[wanted]);
  if (preferred) return preferred.id;
  if (same.length > 0) return same[0].id;
  return list.length > 0 ? list[0].id : '';
}
