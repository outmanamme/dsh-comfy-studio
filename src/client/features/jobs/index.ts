// jobs 域 barrel（M4-B2）。只转出 __internals 的 143 个符号里属于本域的，
// 以及施工图归到 shared/constants.ts、但语义属于任务/运行记录的 9 个常量。
// 内部常量（QUEUE_*、OUTPUT_FIELDS、VIDEO_EXT…）留在模块文件里，不进 barrel：
// 它们不在宿主 __internals 里，转出会让 parity 的「新侧多出」列表变脏。

export {
  jobIsRecipe, jobGroupOf, jobLabel, jobRecipeId, jobKeyFacts, groupJobs, filterJobs, jobsPage,
  relativeTime, jobDateTexts, jobStatusText, jobFiles, jobThumbUrl, jobThumbKind,
  stampText, formatDuration, statusBadge, runSourceLabel, runSummaryLine, groupRuns,
  outputUrl, outputKind, flattenOutputs, paramValue, filterRuns, legacyToRun,
  slotMediaKind, mediaNameItem, ownMediaItem, slotMediaOf,
  queuePromptInfo, queueInfoBits, queueTextBrief, queueProgressText,
} from './model.ts';
export { runDetailSections } from './runDetail.ts';
export { jobRecordNodes } from './recordNodes.ts';
export {
  JOB_PAGE_SIZE, JOB_RECIPE_FOLD_KEY, JOB_CANVAS_FOLD_KEY, JOB_UNKNOWN_FOLD_KEY,
  RUN_LIST_LIMIT, NODE_FOLD_LIMIT, RUN_LEGACY_NOTICE, DETAIL_GRAPH_KEY, JOB_LOST_DETAIL,
} from '../../shared/constants.ts';
