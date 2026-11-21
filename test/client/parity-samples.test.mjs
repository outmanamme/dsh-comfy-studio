/**
 * 样本表自身的护栏（M4 裁判样本补全：B1/B2 + B3）。
 *
 * 为什么需要它：样本表是裁判的「输入证据」。如果有人为了跑绿删掉某条样本，
 * --strict 会退回「只比 typeof」—— 那个盲区正是 B2 实测出来的：
 * 注入 bug 后仍然打印「不一致 0 / [strict] 通过」。
 * 这里把「哪些符号必须有样本」变成可执行的断言，删样本就会红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SAMPLE_TABLE,
  LEGACY_INTERNALS,
  LEGACY_INJECTED,
  createReactStub,
  ensureHostReact,
} from '../../scripts/client-parity.mjs';

/** B1 + B2 已迁移、且旧侧有句柄的纯函数（81 个，不含组件与常量）。 */
const B1_B2_FUNCTIONS = [
  /* graph（client.js 838-1134 / 2114-2127 / 4593-4596） */
  'measure', 'portPoint', 'linkPath', 'layout', 'normalize', 'rowHeight', 'nodeRows', 'nextId',
  'isWidget', 'hitsInBox', 'linkRef', 'previewGraph', 'previewText', 'previewLines', 'previewOutPoint',
  'canvasShortcutAllowed', 'dependsOn',
  /* json-tree（1135-1381） */
  'jsonKind', 'kindLabel', 'isLinkRef', 'parseJsonText', 'stringifyJson', 'countJsonNodes', 'jsonDepth',
  'jsonWithChild', 'jsonWithoutChild', 'jsonUniqueKey', 'cloneJson', 'jsonAppendChild', 'jsonRenameChild',
  'jsonMoveChild', 'jsonConvertKind', 'jsonCollapsiblePaths', 'jsonPathKey', 'emptyValueOf',
  /* jobs（2852-3429 / 4571-4592） */
  'jobIsRecipe', 'jobGroupOf', 'jobLabel', 'jobRecipeId', 'jobKeyFacts', 'groupJobs', 'filterJobs', 'jobsPage',
  'relativeTime', 'jobDateTexts', 'jobStatusText', 'jobFiles', 'jobThumbUrl', 'jobThumbKind', 'stampText',
  'formatDuration', 'statusBadge', 'runSourceLabel', 'runSummaryLine', 'groupRuns', 'outputUrl', 'outputKind',
  'flattenOutputs', 'paramValue', 'filterRuns', 'legacyToRun', 'queuePromptInfo', 'queueInfoBits',
  'queueTextBrief', 'queueProgressText', 'slotMediaKind', 'mediaNameItem', 'ownMediaItem', 'slotMediaOf',
  /* gallery（2694-2851） */
  'galleryHaystack', 'filterGalleryItems', 'galleryMs', 'gallerySizeOf', 'sortGalleryItems',
  'galleryRangeFilter', 'startOfTodayMs', 'galleryRangeBucket', 'rangeInRange', 'gallerySourceFilter',
  'groupGalleryByTime', 'formatBytes',
];

/** B3（recipes + creator）已迁移、且旧侧有句柄的纯函数（22 个）。 */
const B3_FUNCTIONS = [
  /* recipes（client.js 2334-2469 / 2549-2602 / 3641-3707） */
  'recipeFormValues', 'normalizeFieldValue', 'loraNamesFromNodes', 'loraRefable', 'loraRefOf',
  'serializeLoras', 'loraRowsFromParams', 'referenceShasFromParams', 'appendReference',
  'serializeReferences', 'editModeAdjust', 'resolveSeed', 'referenceUrl', 'generateStatusText',
  'pickDefaultRecipeId', 'fallbackRecipeFor', 'readStoredRecipe', 'rememberRecipe',
  /* creator（2312-2333 / 草稿三件套） */
  'durationHint', 'draftStore', 'draftOf', 'dropDraft',
];

/** 直接读时钟的符号：样本必须钉住 clock，否则基线随运行时刻漂移。 */
const CLOCK_DEPENDENT = ['startOfTodayMs', 'galleryRangeBucket', 'galleryRangeFilter', 'groupGalleryByTime', 'jobDateTexts', 'stampText'];

/** 有渲染树样本的组件（比 typeof 强一层：能抓少子节点 / className 写错）。 */
const RENDER_SAMPLED_COMPONENTS = [
  /* B1 + B2 */
  'Widget', 'MediaChip', 'NodeCard', 'GraphPreview', 'GraphBar', 'JsonTree', 'JsonTextTree',
  'GalleryCell', 'GalleryPanel', 'Palette', 'Inspector', 'NumberField', 'JsonKeyName',
  /* B3 */
  'CreatorControl', 'CreatorField', 'LoraField', 'ImagesField', 'LoraRefresh', 'CreatorPane',
];

test('B1 + B2 + B3 的 103 个纯函数全部有样本（删一条就红）', () => {
  assert.equal(B1_B2_FUNCTIONS.length, 81);
  assert.equal(B3_FUNCTIONS.length, 22);
  const all = [...B1_B2_FUNCTIONS, ...B3_FUNCTIONS];
  assert.equal(all.length, 103);
  assert.equal(new Set(all).size, 103, '两份清单有重叠');
  for (const name of all) {
    const samples = SAMPLE_TABLE[name];
    assert.ok(Array.isArray(samples) && samples.length > 0, name + ' 没有样本');
  }
});

test('19 个组件有渲染树样本', () => {
  assert.equal(RENDER_SAMPLED_COMPONENTS.length, 19);
  for (const name of RENDER_SAMPLED_COMPONENTS) {
    assert.ok(Array.isArray(SAMPLE_TABLE[name]) && SAMPLE_TABLE[name].length > 0, name + ' 没有渲染样本');
  }
});

test('直接读时钟的符号：每条样本都带 clock（否则基线会漂移）', () => {
  for (const name of CLOCK_DEPENDENT) {
    const samples = SAMPLE_TABLE[name];
    assert.ok(Array.isArray(samples) && samples.length > 0, name + ' 没有样本');
    for (const sample of samples) {
      assert.notEqual(sample.clock, undefined, name + ' / ' + sample.label + ' 缺 clock');
    }
  }
});

test('resolveSeed 只放确定性输入（不得出现随机分支）', () => {
  for (const sample of SAMPLE_TABLE.resolveSeed) {
    const [value] = sample.args ?? [];
    assert.ok(Number.isFinite(Number(value)) && Number(value) >= 0,
      'resolveSeed 样本 ' + sample.label + ' 会走 Math.random，基线将不可复现');
  }
});

test('每个样本都有 label，且同一符号内 label 唯一（报告靠它点名）', () => {
  for (const [name, samples] of Object.entries(SAMPLE_TABLE)) {
    const labels = samples.map((sample) => sample.label);
    for (const label of labels) assert.equal(typeof label, 'string', name + ' 有样本缺 label');
    assert.equal(new Set(labels).size, labels.length, name + ' 的 label 有重复：' + labels.join(' | '));
  }
});

test('样本必须有 args 或 make（否则采集成空调用，等于没样本）', () => {
  for (const [name, samples] of Object.entries(SAMPLE_TABLE)) {
    for (const sample of samples) {
      const hasArgs = Array.isArray(sample.args);
      const hasMake = typeof sample.make === 'function';
      assert.ok(hasArgs || hasMake, name + ' / ' + sample.label + ' 既没有 args 也没有 make');
    }
  }
});

test('有样本的符号数不低于 132（B3 补全后的下限，防止覆盖回退）', () => {
  const withSamples = Object.keys(SAMPLE_TABLE).filter((name) => SAMPLE_TABLE[name].length > 0);
  assert.ok(withSamples.length >= 132, '有样本的符号只剩 ' + withSamples.length + ' 个');
});

test('裁判范围仍是 143 + 35：注入句柄清单不许悄悄缩水', () => {
  assert.equal(LEGACY_INTERNALS.length, 143);
  assert.equal(LEGACY_INJECTED.length, 35);
  assert.equal(new Set([...LEGACY_INTERNALS, ...LEGACY_INJECTED]).size, 178);
  for (const name of ['LORA_SHA', 'REFERENCE_SHA', 'CreatorPane']) {
    assert.ok(LEGACY_INJECTED.includes(name), name + ' 不在注入清单里（B3 的正则/主面板会退回只比 typeof）');
  }
});

test('RegExp 常量必须编码 source+flags（否则 LORA_SHA 改一个字符也看不出来）', async () => {
  const { encodeValue } = await import('../../scripts/client-parity.mjs');
  const sample = /^dsh[\/]([0-9a-f]{64}).safetensors$/i;
  // 直接与正则自身的 source/flags 比，避免在测试里手写转义（写错过一次）
  assert.deepEqual(encodeValue(sample), { $: 'regexp', source: sample.source, flags: sample.flags });
  assert.ok(encodeValue(sample).source.includes('safetensors'));
  assert.equal(encodeValue(/x/g).flags, 'g');
  assert.notDeepEqual(encodeValue(/dsh\//), encodeValue(/dshx/), '两个不同正则不能被编成同一个值');
});

test('ensureHostReact：组件样本能拿到宿主 React（绑定失败会静默降级成 only-typeof）', () => {
  assert.equal(ensureHostReact(), true);
  assert.equal(typeof createReactStub().createElement, 'function');
});
