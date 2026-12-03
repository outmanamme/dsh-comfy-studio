// 配方表单值（M4-B3）。逐字迁自 client.js 2536-2598。
// 判据：scripts/client-parity.mjs + scripts/json-tree-ui-check.mjs（311-316 直接断言 normalizeFieldValue 的 json 分支）。
// 这一族决定「打开配方时表单里是什么值」；json 字段必须原样返回对象，
// 一旦退化成 String(raw)，树编辑器就只会拿到 [object Object]。
import { loraRowsFromParams, pickReferenceValues, referenceShasFromParams } from './model.ts';

/** ui 字段没给 default 时的类型兜底值（select 取第一个选项）。 */
export function fieldFallback(field: any) {
  if (field.type === 'json') return field.rootKind === 'array' ? [] : {};
  if (field.type === 'select') {
    return Array.isArray(field.options) && field.options.length > 0 ? field.options[0] : '';
  }
  if (field.type === 'bool') return false;
  if (field.type === 'int' || field.type === 'float' || field.type === 'seed') {
    return Number.isFinite(field.min) ? field.min : 0;
  }
  return '';
}

/** 把 params / default 里的原始值收成控件能直接吃的类型（"5.5" → 5.5，越界不管，交给服务端校验）。 */
export function normalizeFieldValue(field: any, raw: any) {
  if (raw === undefined || raw === null) return fieldFallback(field);
  // json 字段原样返回：走下面那条 String(raw) 会把对象变成 "[object Object]"，
  // 树编辑器拿到的必须是对象本身。
  if (field.type === 'json') return raw;
  if (field.type === 'int' || field.type === 'seed') {
    const number = typeof raw === 'number' ? raw : Number(String(raw).trim());
    return Number.isFinite(number) ? Math.trunc(number) : fieldFallback(field);
  }
  if (field.type === 'float') {
    const number = typeof raw === 'number' ? raw : Number(String(raw).trim());
    return Number.isFinite(number) ? number : fieldFallback(field);
  }
  if (field.type === 'bool') return raw === true || raw === 1 || String(raw).toLowerCase() === 'true';
  if (field.type === 'select') {
    const options = Array.isArray(field.options) ? field.options.map(String) : [];
    const text = String(raw);
    if (options.length === 0) return text;
    return options.includes(text) ? text : options[0];
  }
  return typeof raw === 'string' ? raw : String(raw);
}

/**
 * 一份配方的初始表单值：配方 params 优先，其次 ui 字段的 default，最后按类型兜底。
 * 只收 ui.fields 里声明的键，绝不往 params 里塞 ui 没声明的键（服务端会按 ui 校验）。
 */
export function recipeFormValues(recipe: any, fields: any) {
  const params = recipe && recipe.params && typeof recipe.params === 'object' ? recipe.params : {};
  const values: any = {};
  for (const field of fields) {
    if (field.type === 'loras') {
      values[field.key] = loraRowsFromParams(params[field.key]);
      continue;
    }
    if (field.type === 'images') {
      // 先看字段自己的值与默认值（ref_image / ref_images 这类 key 就是真身），
      // 再退回 Qwen 系的 source_sha / source_shas 兼容路径。以前只看后者，
      // 于是「ref_image 填了文件名，表单却显示空」——那正是「为什么是空的」的成因。
      const own = Object.hasOwn(params, field.key) ? params[field.key] : field.default;
      const picked = pickReferenceValues(own);
      values[field.key] = picked.length > 0 ? picked : referenceShasFromParams(params);
      continue;
    }
    values[field.key] = normalizeFieldValue(field, Object.hasOwn(params, field.key) ? params[field.key] : field.default);
  }
  return values;
}

/** 参考图缩略图地址：ComfyUI input/dsh/ 下的 <sha>.png，复用既有 view 路由。 */
export function referenceUrl(sha: any) {
  return '/api/comfy-studio/view?filename=' + encodeURIComponent(String(sha) + '.png')
    + '&subfolder=dsh&type=input';
}
