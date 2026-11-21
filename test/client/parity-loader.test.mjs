/**
 * 裁判装载器（scripts/client-parity.mjs）的契约测试。
 *
 * 为什么要单独钉它：后面 B1-B5 每一批的「行为没变」都由这把尺子量。
 * 尺子本身歪了（少装一个符号、编码丢 NaN、比对把 mismatch 当 missing），
 * 后面五批会全部假绿。所以这里钉三件事：
 *   1) 旧侧能被 __ModuleLoader__.load 形态装载，且 __internals 恰好 143 个符号；
 *   2) 采样是确定性的（同一输入两次采样结果深等值，不含时间/随机）；
 *   3) 编码保真（undefined / NaN / -0 / Infinity / Date 不被 JSON 抹平），比对分类正确。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LEGACY_INTERNALS,
  loadLegacyClient,
  createHostMock,
  encodeValue,
  sampleSymbol,
  compareSides,
} from '../../scripts/client-parity.mjs';

/**
 * 独立的 143 符号清单（从 client.js 7570-7594 实测抄录，顺序即定义顺序）。
 * 这里刻意不引用脚本里的常量：裁判范围必须由测试独立声明，
 * 否则脚本漏一个符号、测试跟着漏，缺口永远不会被发现。
 */
const EXPECTED = [
  'measure', 'portPoint', 'linkPath', 'layout', 'normalize', 'nodeRows', 'rowHeight', 'nextId',
  'isWidget', 'hitsInBox', 'slotMediaKind', 'mediaNameItem', 'ownMediaItem', 'slotMediaOf',
  'MediaChip', 'NodeCard', 'GalleryCell', 'Widget', 'recipeFormValues', 'normalizeFieldValue',
  'CreatorField', 'CreatorControl', 'JsonTree', 'JsonTextTree', 'JsonTreeRow', 'jsonKind',
  'kindLabel', 'isLinkRef', 'parseJsonText', 'stringifyJson', 'countJsonNodes', 'jsonDepth',
  'jsonWithChild', 'jsonWithoutChild', 'jsonAppendChild', 'cloneJson', 'jsonRenameChild',
  'jsonMoveChild', 'jsonConvertKind', 'jsonCollapsiblePaths', 'jsonPathKey', 'framesForSeconds',
  'durationHint', 'loraNamesFromNodes', 'loraRefable', 'loraRefOf', 'serializeLoras',
  'loraRowsFromParams', 'referenceShasFromParams', 'appendReference', 'serializeReferences',
  'editModeAdjust', 'resolveSeed', 'referenceUrl', 'LoraField', 'ImagesField', 'LoraRefresh',
  'GalleryPanel', 'GraphBar', 'canvasShortcutAllowed', 'generateStatusText', 'draftStore',
  'draftOf', 'dropDraft', 'Page', 'filterGalleryItems', 'galleryHaystack', 'clampSidebarWidth',
  'clampBottomHeight', 'clampSize', 'readSize', 'writeSize', 'readFlag', 'writeFlag', 'dragNodes',
  'trackPointer', 'jobIsRecipe', 'jobGroupOf', 'jobLabel', 'jobRecipeId', 'groupJobs', 'filterJobs',
  'jobsPage', 'relativeTime', 'jobDateTexts', 'jobStatusText', 'jobFiles', 'jobThumbUrl',
  'jobThumbKind', 'jobRecordNodes', 'stampText', 'formatDuration', 'statusBadge', 'runSourceLabel',
  'runSummaryLine', 'groupRuns', 'outputUrl', 'outputKind', 'flattenOutputs', 'paramValue',
  'filterRuns', 'legacyToRun', 'runDetailSections', 'JOB_PAGE_SIZE', 'JOB_RECIPE_FOLD_KEY',
  'JOB_CANVAS_FOLD_KEY', 'JOB_UNKNOWN_FOLD_KEY', 'RUN_LIST_LIMIT', 'NODE_FOLD_LIMIT',
  'RUN_LEGACY_NOTICE', 'GALLERY_CANVAS_KEY', 'JOB_LOST_DETAIL', 'queuePromptInfo', 'queueInfoBits',
  'queueTextBrief', 'queueProgressText', 'PanelBoundary', 'linkRef', 'previewGraph', 'previewLines',
  'previewOutPoint', 'previewText', 'GraphPreview', 'jobKeyFacts', 'DETAIL_GRAPH_KEY',
  'SIDEBAR_DEFAULT', 'SIDEBAR_MIN', 'SIDEBAR_MAX', 'BOTTOM_DEFAULT', 'BOTTOM_MIN', 'BOTTOM_MAX',
  'SIDEBAR_STORE_KEY', 'BOTTOM_STORE_KEY', 'GALLERY_FOLD_KEY', 'pickDefaultRecipeId',
  'fallbackRecipeFor', 'readStoredRecipe', 'rememberRecipe', 'DEFAULT_RECIPE_BY_KIND',
  'LORA_CACHE_TTL_MS', 'LORA_RETRY_MS', 'GENERATE_POLL_MS', 'RECIPE_STORE_KEY',
];

test('EXPECTED 清单自身恰好 143 个符号且无重复', () => {
  assert.equal(EXPECTED.length, 143);
  assert.equal(new Set(EXPECTED).size, 143);
});

test('装载旧 client.js：只注册一次、id 正确、factory 返回 apply 与 __internals', () => {
  const legacy = loadLegacyClient();
  assert.equal(legacy.registered.length, 1, '旧文件应恰好注册一次');
  assert.equal(legacy.spec.id, 'dsh-comfy-studio');
  assert.equal(typeof legacy.spec.factory, 'function');
  assert.deepEqual(legacy.mod.inject, ['slots']);
  assert.equal(typeof legacy.mod.apply, 'function');
  assert.equal(typeof legacy.mod.__internals, 'object');
});

test('__internals 的 143 个键与独立清单逐字同序（漏一个就是运行期 TypeError）', () => {
  const legacy = loadLegacyClient();
  assert.deepEqual(Object.keys(legacy.mod.__internals), EXPECTED);
  assert.deepEqual(LEGACY_INTERNALS, EXPECTED, '脚本里的裁判范围与实测不一致');
});

test('装载是可重复的：两次装载的键与 typeof 完全相同', () => {
  const a = loadLegacyClient();
  const b = loadLegacyClient();
  const shape = (mod) => Object.keys(mod.__internals).map((k) => [k, typeof mod.__internals[k]]);
  assert.deepEqual(shape(a.mod), shape(b.mod));
});

test('apply(ctx) 能被跑通并注入一次 CSS（装载器带得起副作用）', () => {
  const legacy = loadLegacyClient();
  const ctx = {
    effect(fn) { const off = fn(); return typeof off === 'function' ? off : () => {}; },
    slots: { inject(_name, factory) { factory(); }, register() { return () => {}; } },
  };
  legacy.mod.apply(ctx);
  assert.equal(legacy.host.styles.length, 1, 'CSS 应被注入一次');
  assert.ok(legacy.host.styles[0].textContent.includes('.cfs'));
});

test('采样确定性：同一符号同一输入两次采样深等值（基线可重复生成）', () => {
  const legacy = loadLegacyClient();
  const first = sampleSymbol('framesForSeconds', legacy.mod.__internals, legacy.host);
  const second = sampleSymbol('framesForSeconds', legacy.mod.__internals, legacy.host);
  assert.deepEqual(first, second);
  assert.ok(first.samples.length >= 4, 'framesForSeconds 样本太少');
});

test('编码保真：undefined / NaN / -0 / Infinity / Date 不被 JSON 抹成 null', () => {
  assert.deepEqual(encodeValue(undefined), { $: 'undefined' });
  assert.deepEqual(encodeValue(NaN), { $: 'NaN' });
  assert.deepEqual(encodeValue(-0), { $: '-0' });
  assert.equal(encodeValue(0), 0, '0 必须是裸 0，不能与 -0 混同');
  assert.deepEqual(encodeValue(Infinity), { $: 'Infinity' });
  assert.deepEqual(encodeValue(new Date(0)), { $: 'date', v: '1970-01-01T00:00:00.000Z' });
  assert.deepEqual(encodeValue({ b: 1, a: undefined }), { a: { $: 'undefined' }, b: 1 });
  const cycle = { a: 1 };
  cycle.self = cycle;
  assert.deepEqual(encodeValue(cycle), { a: 1, self: { $: 'cycle' } });
});

test('宿主 mock：localStorage 可预置、可快照，且快照按键排序（副作用可对照）', () => {
  const host = createHostMock({ store: { b: '2', a: '1' } });
  assert.equal(host.window.localStorage.getItem('a'), '1');
  host.window.localStorage.setItem('c', '3');
  assert.deepEqual(host.snapshot(), { a: '1', b: '2', c: '3' });
});

test('比对分类：missing / extra / mismatch / matched 各归其位', () => {
  const baseline = {
    symbols: {
      a: { type: 'number', value: 1 },
      b: { type: 'number', value: 2 },
      c: { type: 'function', arity: 1, samples: [{ label: 'x', out: { $: 'undefined' }, store: {} }] },
    },
  };
  const current = {
    symbols: {
      a: { type: 'number', value: 1 },
      b: { type: 'string', value: '2' },
      c: { type: 'function', arity: 2, samples: [{ label: 'x', out: 0, store: {} }] },
      d: { type: 'number', value: 9 },
    },
  };
  const report = compareSides(baseline, current);
  assert.deepEqual(report.matched, ['a']);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.extra, ['d']);
  assert.deepEqual(report.mismatch.map((item) => item.name).sort(), ['b', 'c']);
  assert.deepEqual(report.notices.map((item) => item.name), ['c'], 'arity 差异只记提示，不判失败');
});

test('比对把「新侧没有这个符号」单列成 missing，不算 mismatch', () => {
  const report = compareSides({ symbols: { gone: { type: 'function', samples: null } } }, { symbols: {} });
  assert.deepEqual(report.missing, ['gone']);
  assert.deepEqual(report.mismatch, []);
});
