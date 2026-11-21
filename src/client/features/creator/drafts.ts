// 创作台草稿（M4-B3）。逐字迁自 client.js 3669-3689。
// 判据：scripts/client-parity.mjs + test/client/m4b3-creator.test.mjs（三个函数的不可变性逐条断言）。
// 为什么是纯函数：切配方、生成成功、重挂三处都要改同一份 store，
// 把「谁来改」定成纯函数后，切配方与离线探针走的就是同一段逻辑。
export { DRAFTS_KEY } from '../../shared/constants.ts';

/** 每份配方一份草稿：{recipeId: values}。纯函数，切配方与离线探针走同一段逻辑。 */
export function draftStore(store: any, recipeId: any, values: any) {
  const next = { ...(store && typeof store === 'object' ? store : {}) };
  if (typeof recipeId !== 'string' || recipeId === '') return next;
  next[recipeId] = { ...(values && typeof values === 'object' ? values : {}) };
  return next;
}

/** 读某份配方的草稿；没改过就返回 undefined（= 用配方默认值）。 */
export function draftOf(store: any, recipeId: any) {
  if (!store || typeof store !== 'object') return undefined;
  if (typeof recipeId !== 'string' || recipeId === '' || !Object.hasOwn(store, recipeId)) return undefined;
  return { ...store[recipeId] };
}

/** 生成成功后清掉该配方的草稿：再切回来看到的是配方默认值，不是上次那套参数。 */
export function dropDraft(store: any, recipeId: any) {
  const next = { ...(store && typeof store === 'object' ? store : {}) };
  if (typeof recipeId === 'string' && recipeId !== '') delete next[recipeId];
  return next;
}
