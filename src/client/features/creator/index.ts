/**
 * creator 域的 barrel（M4-B3）。
 *
 * 只转出 __internals 里属于本域的名字：草稿三件套、帧网格提示（含 framesForSeconds 的同名
 * re-export，唯一实现仍在 shared/constants.ts）、创作台自身。
 * 不进 barrel 的：readText / writeText（B4 的 Page 直接从 ./text.ts 取）、DRAFTS_KEY
 * （不在 143 清单里，从 shared/constants.ts 或 ./drafts.ts 取）。
 */
export { draftStore, draftOf, dropDraft } from './drafts.ts';
export { durationHint, framesForSeconds } from './duration.ts';
export { CreatorPane } from './CreatorPane.ts';
