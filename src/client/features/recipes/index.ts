/**
 * recipes 域的 barrel（M4-B3）。
 *
 * 约束与 B1/B2 一致：这里导出的名字必须与 client.js __internals 里的**一字不差** ——
 * scripts/client-parity.mjs 直接 import 本文件当「新侧」的符号表。
 * 因此不导出：h / useState 这类宿主绑定；域内私有件（fieldFallback、toHex、sha256Hex、
 * uploadReference、loadLoraList、loraBaseName、RECIPE_KIND_LABEL、baseWorkflowName、
 * composeWorkflowFallback、recipeOutputLabel、recipeMatchesKind）——
 * 它们不在 143 符号清单里，从具体模块 import 即可，别让对照面变脏。
 */
export {
  LORA_SHA, REFERENCE_SHA, LORA_CACHE_TTL_MS, LORA_RETRY_MS, GENERATE_POLL_MS,
  DEFAULT_RECIPE_BY_KIND, RECIPE_STORE_KEY,
  loraNamesFromNodes, loraRefable, loraRefOf, serializeLoras, loraRowsFromParams,
  referenceShasFromParams, appendReference, serializeReferences, editModeAdjust, resolveSeed,
} from './model.ts';
export { normalizeFieldValue, recipeFormValues, referenceUrl } from './form.ts';
export {
  readStoredRecipe, rememberRecipe, pickDefaultRecipeId, fallbackRecipeFor,
} from './defaults.ts';
export { generateStatusText } from './status.ts';
export { LoraRefresh } from './LoraRefresh.ts';
export { LoraField } from './LoraField.ts';
export { ImagesField } from './ImagesField.ts';
export { CreatorControl } from './CreatorControl.ts';
export { CreatorField } from './CreatorField.ts';
