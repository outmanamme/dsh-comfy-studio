/**
 * 参数束的两条写接口（薄封装）。不 import React：Page 与创作台都用它，避免各写一份 URL 与
 * payload 形状 —— 后端还没同步上线时，这里就是「前端按契约说话」的唯一落点。
 *
 * 为什么单独成文件而不是塞进 model.ts：model.ts 里的每个函数都被 scripts/client-parity.mjs
 * 当纯函数逐个对照（m4b3 的 22 个符号），把发请求的东西混进去会让那份对照面变脏。
 */
import { api } from '../../shared/api.ts';
import type { RecipeListResponse, RecipePinResponse } from '../../shared/api.ts';
import { recipeItemsOf, recipeTotalOf, recipesPath } from './bundle.ts';

/**
 * GET recipes?kind=&name=<q>。
 * 名称是模糊查：返回的是**集合**（可能多条），total 才是「一共命中几条」。
 * old kind（'all'）不写进 query，交给服务端返回全部。
 */
export async function listRecipes(options?: { kind?: any; name?: any }): Promise<RecipeListResponse<any>> {
  const opts = options === null || options === undefined ? {} : options;
  const data: any = await api('GET', recipesPath(opts.kind, opts.name));
  return { items: recipeItemsOf(data), total: recipeTotalOf(data) };
}

/**
 * POST recipe/pin {id,pinned}。
 * 幂等写：服务端回执就是请求本身，所以本地直接按请求值返回 —— 调用方拿到它就能立刻刷列表，
 * 不必等回执体（旧宿主可能回空体，api() 那层会返回 undefined）。
 */
export async function pinRecipe(id: any, pinned: any): Promise<RecipePinResponse> {
  const key = String(id === undefined || id === null ? '' : id).trim();
  if (key === '') throw new Error('pin 需要参数束 id');
  const next = pinned === true;
  const data: any = await api('POST', 'recipe/pin', { id: key, pinned: next });
  const echoed = data !== null && data !== undefined && typeof data === 'object' && typeof data.pinned === 'boolean';
  return { id: key, pinned: echoed ? data.pinned : next };
}
