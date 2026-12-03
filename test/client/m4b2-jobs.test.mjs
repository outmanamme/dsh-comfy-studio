/**
 * jobs 域（M4-B2）与旧实现（client.js 2852-3429 / 3431-3592 / 4567-4587）的逐输入等价性。
 *
 * 判据与 client-parity.mjs 完全一致：旧实现从 client.js 现场装载，输出统一过 encodeValue
 *（它保留 undefined / NaN / -0，不像 JSON.stringify 那样抹平），再 deepEqual。
 * 为什么不复制旧代码进测试：抄一份旧实现来对照，抄错的那一处会永远照不出来。
 *
 * 时间相关函数在固定时钟下对照（mock.timers 的 Date）：relativeTime 本身支持注入 nowMs，
 * 但 galleryRangeFilter / startOfTodayMs / galleryRangeBucket / groupGalleryByTime 是直接
 * 读时钟的，不钉住就会因为「两次调用跨了毫秒/跨了零点」而假红。
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

import { loadLegacyClient, encodeValue, createReactStub } from '../../scripts/client-parity.mjs';
import { bindReact } from '../../src/client/shared/react.ts';
import * as jobs from '../../src/client/features/jobs/index.ts';

// runDetailSections / jobRecordNodes 会调 h；测试里绑一份与旧侧同形的 React 桩。
bindReact(createReactStub());

const legacy = loadLegacyClient().mod.__internals;

/** 迁到本批的符号（barrel 必须全覆盖，且旧侧都得有）。 */
const MIGRATED = [
  'jobIsRecipe', 'jobGroupOf', 'jobLabel', 'jobRecipeId', 'jobKeyFacts', 'groupJobs', 'filterJobs', 'jobsPage',
  'relativeTime', 'jobDateTexts', 'jobStatusText', 'jobFiles', 'jobThumbUrl', 'jobThumbKind', 'jobRecordNodes',
  'stampText', 'formatDuration', 'statusBadge', 'runSourceLabel', 'runSummaryLine', 'groupRuns',
  'outputUrl', 'outputKind', 'flattenOutputs', 'paramValue', 'filterRuns', 'legacyToRun', 'runDetailSections',
  'slotMediaKind', 'mediaNameItem', 'ownMediaItem', 'slotMediaOf',
  'queuePromptInfo', 'queueInfoBits', 'queueTextBrief', 'queueProgressText',
  'JOB_PAGE_SIZE', 'JOB_RECIPE_FOLD_KEY', 'JOB_CANVAS_FOLD_KEY', 'JOB_UNKNOWN_FOLD_KEY',
  'RUN_LIST_LIMIT', 'NODE_FOLD_LIMIT', 'RUN_LEGACY_NOTICE', 'DETAIL_GRAPH_KEY', 'JOB_LOST_DETAIL',
];

/** 同输入 → 新旧输出逐项相等（编码后比较，保留 undefined / NaN / -0）。 */
function eq(name, args, label = '') {
  const before = encodeValue(legacy[name](...args));
  const after = encodeValue(jobs[name](...args));
  assert.deepEqual(after, before, name + (label === '' ? '' : ' / ' + label));
}

/**
 * 输出网格的 <img> 在「缩略图破图」修复里刻意改了行为：
 *   去掉 loading="lazy"（盒子在加载前没有固有尺寸，lazy 的可见性判定会一直不触发）、
 *   加 decoding="async"、加 onError 回退到原图。
 * 这是有意的契约变更，先把它归一化回旧形状再比等价性；
 * 变更本身由下面的专项测试锁住，这里的豁免只是让护栏继续管住其余部分。
 */
function normalizeOutputImgContract(encoded) {
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (node.type === 'img' && node.props !== null && typeof node.props === 'object'
      && node.props.className === 'cfs-outimg') {
      delete node.props.decoding;
      delete node.props.onError;
      node.props.loading = 'lazy';
      // 同一批修复还给 /view 加了 w=320（让 ComfyUI 回 webp 小图，原图几 MB 会画出白框）。
      // 这是有意的契约变更，由下面那条专项测试锁住；这里只把它归一回旧形状再比等价性。
      if (typeof node.props.src === 'string') {
        node.props.src = node.props.src.replace(/([?&])w=\d+(&|$)/, (whole, lead, tail) => (tail === '&' ? lead : ''));
      }
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(encoded);
  return encoded;
}

/** 固定时钟：把「现在」钉在本地 2026-11-21 10:00:00，跑完立刻还原。 */
function withClock(nowMs, run) {
  mock.timers.enable({ apis: ['Date'], now: nowMs });
  try {
    run();
  } finally {
    mock.timers.reset();
  }
}
const NOW = new Date(2026, 10, 21, 10, 0, 0).getTime();

test('本批符号清单 45 个：barrel 全导出、旧侧全存在', () => {
  assert.equal(MIGRATED.length, 45);
  for (const name of MIGRATED) {
    assert.ok(name in legacy, '旧侧没有 ' + name);
    assert.ok(name in jobs, 'jobs/index.ts 缺 ' + name);
  }
});

test('任务分组与标签：recipe 前缀 / 空名 / 配方 id 三路兜底', () => {
  const samples = [
    null, undefined, {}, { workflowName: '' }, { workflowName: 'canvas-x' },
    { workflowName: 'recipe:qwen-turbo' }, { workflowName: 'recipe:' },
    { workflowName: 'recipe:   ' }, { workflowName: ' Recipe:x' }, { workflowName: 'recipe' },
    { workflowName: 'recipe:a', recipe: 'direct-id' },
    { workflowName: 'recipe:a', params: { recipe: 'from-params' } },
    { workflowName: 'recipe:a', params: { recipe: '   ' } },
    { workflowName: 'recipe:a', params: [] },
    { workflowName: 42 }, { workflowName: null },
  ];
  for (const job of samples) {
    for (const name of ['jobIsRecipe', 'jobGroupOf', 'jobLabel', 'jobRecipeId', 'jobKeyFacts']) {
      eq(name, [job], JSON.stringify(job));
    }
  }
});

test('jobKeyFacts：从节点摘要摘 seed/steps/cfg/尺寸/帧数/前缀，最多 6 段', () => {
  eq('jobKeyFacts', [{ nodes: [{ summary: 'seed: 7 steps: 20 cfg: 7.5 尺寸 832×1216 frames: 124 → 前缀A' }] }]);
  eq('jobKeyFacts', [{ nodes: [{ summary: 'seed: 1' }, null, { summary: 'seed: 2 steps: 3' }] }]);
  eq('jobKeyFacts', [{ nodes: 'not-an-array' }]);
  eq('jobKeyFacts', [{ nodes: [{ summary: '' }, {}] }]);
});

test('groupJobs：两桶各自保持输入先后，脏元素被跳过', () => {
  const list = [
    { workflowName: 'recipe:a', promptId: 'p1' },
    null,
    { workflowName: 'canvas', promptId: 'p2' },
    'junk',
    { workflowName: 'recipe:b', promptId: 'p3' },
  ];
  eq('groupJobs', [list]);
  eq('groupJobs', [null]);
  eq('groupJobs', ['not-array']);
  eq('groupJobs', [[]]);
});

test('filterJobs / jobsPage：空查询全量、promptId 前缀、日期串、分页边界', () => {
  const list = [
    { promptId: 'abcdef123456', workflowName: 'recipe:qwen-turbo', at: '2026-11-20T02:03:04.000Z' },
    { promptId: 'zzz', workflowName: 'canvas-shot', at: '2026-11-19T22:33:44.000Z' },
    null,
  ];
  for (const query of ['', '   ', 'abc', 'qwen', 'canvas', '2026-11-20', '11-19', 'nope', null, undefined, 42]) {
    eq('filterJobs', [list, query], String(query));
  }
  eq('filterJobs', [null, 'x']);
  for (const shown of [0, 1, 2, 99, -1, 1.9, undefined, null, '2', 'x', NaN]) {
    eq('jobsPage', [list, shown], String(shown));
  }
});

test('jobStatusText / statusBadge：五态 + 已失效 + 未知一律有可读文案', () => {
  const statuses = ['', 'unknown', ' UNKNOWN ', 'success', 'Done', 'completed', 'error', 'failed', 'queued',
    'pending', 'running', 'cancelled', 'canceled', 'external', 'lost', 'weird', null, undefined, 7];
  for (const status of statuses) {
    eq('jobStatusText', [status], String(status));
    eq('statusBadge', [status], String(status));
  }
});

test('时间：relativeTime 注入 now，stampText / jobDateTexts 用固定时钟', () => {
  const stamps = ['2026-11-21T02:00:00.000Z', '2026-11-20T23:00:00.000Z', '2026-10-01T00:00:00.000Z',
    '2024-01-02T03:04:05.000Z', '', 'not-a-date', null, undefined];
  withClock(NOW, () => {
    for (const at of stamps) {
      for (const nowMs of [NOW, NOW - 30 * 1000, NOW - 90 * 60 * 1000, undefined, NaN]) {
        eq('relativeTime', [at, nowMs], String(at) + ' @ ' + String(nowMs));
      }
      eq('stampText', [at], String(at));
      eq('jobDateTexts', [{ at }], String(at));
    }
  });
});

test('formatDuration：<1 秒 / 秒 / 分 / 小时四档与坏值', () => {
  for (const value of [null, undefined, 0, 0.4, 0.5, 1, 59.4, 59.6, 60, 75, 3599, 3600, 3900, 86399, -1, NaN, Infinity, '61']) {
    eq('formatDuration', [value], String(value));
  }
});

test('运行来源与摘要：三态 + 缺字段 + 未知值', () => {
  const runs = [
    {}, null, { source: 'recipe', recipe: 'qwen-turbo' }, { source: 'recipe' }, { source: 'recipe', recipe: '  ' },
    { source: 'canvas' }, { source: 'external' }, { source: 'weird' },
    { source: 'canvas', nodeCount: 12.7, status: 'done', durationSec: 75 },
    { source: 'recipe', recipe: 'r', nodeCount: 0, status: 'error', durationSec: null },
    { source: 'canvas', nodeCount: '3', status: 'running' },
  ];
  for (const run of runs) {
    eq('runSourceLabel', [run], JSON.stringify(run));
    eq('runSummaryLine', [run], JSON.stringify(run));
  }
});

test('groupRuns：recipe / canvas / unknown 三桶且保序', () => {
  const list = [{ source: 'recipe' }, null, { source: 'canvas' }, { source: 'external' }, { source: '' }, 'x'];
  eq('groupRuns', [list]);
  eq('groupRuns', [null]);
  eq('groupRuns', [[]]);
});

test('产物：outputUrl 编码、outputKind 扩展名优先、flattenOutputs 分组与空组', () => {
  eq('outputUrl', ['a b.png', 'sub dir', 'output']);
  eq('outputUrl', [null, undefined, '']);
  eq('outputUrl', ['x', '', 'temp']);
  for (const [name, type] of [['a.png', ''], ['a.mp4', 'output'], ['a.txt', 'video'], ['a.mp3', 'output'],
    ['a.mp4', 'temp'], ['', ''], [null, null], ['A.MP4', '']]) {
    eq('outputKind', [name, type], String(name) + '/' + String(type));
  }
  const outputs = {
    1: { images: [{ filename: ' a.png ', subfolder: 's', type: 'output' }, { filename: '' }] },
    2: { videos: [{ filename: 'b.mp4' }], audio: [{ filename: 'c.mp3', type: 'temp' }] },
    3: { files: 'nope' },
    4: null,
  };
  eq('flattenOutputs', [outputs, ['1', '2', '9']]);
  eq('flattenOutputs', [outputs, { 5: true }]);
  eq('flattenOutputs', [null, null]);
  eq('flattenOutputs', [[], []]);
});

test('paramValue：null / 空串 / 数组 / 对象 / 标量', () => {
  for (const value of [null, undefined, '', 'x', 0, 1.5, true, false, [], [1, 2], {}, { a: 1 }, NaN]) {
    eq('paramValue', [value], JSON.stringify(value));
  }
});

test('filterRuns / legacyToRun：与 filterJobs 同一套搜索口径，但来源标签也参与', () => {
  const runs = [
    { promptId: 'abc123', source: 'recipe', recipe: 'qwen-turbo', at: '2026-11-20T02:03:04.000Z' },
    { promptId: 'zzz', source: 'canvas', at: '2026-11-19T22:33:44.000Z' },
    null,
  ];
  for (const query of ['', 'abc', 'qwen', '画布', '2026-11-20', 'nope', null]) eq('filterRuns', [runs, query], String(query));

  const jobSamples = [
    null,
    { promptId: 'p', status: 'success', workflowName: 'recipe:x', at: '2026-11-20T02:03:04.000Z', files: ['a.png'] },
    { promptId: 'q', status: 'DONE', workflowName: 'canvas', nodeCount: '7' },
    { promptId: 'r', status: 'weird', at: '2026-01-01T00:00:00.000Z' },
    { status: 'pending' }, { status: 'running' }, { status: 'failed' }, { status: undefined },
  ];
  for (const job of jobSamples) eq('legacyToRun', [job], JSON.stringify(job));
});

test('队列可读化：prompt 图摘要、bits、文本截断、进度三层回退', () => {
  const graph = {
    1: { class_type: 'SaveImage', inputs: {} },
    2: { class_type: 'KSampler', inputs: { prompt: ' a\n b ', steps: 20, seed: 7, sampler_name: 'euler', width: 832, height: 1216 } },
    3: { class_type: 'SaveVideo', inputs: { fps: 24, length: 124 } },
  };
  eq('queuePromptInfo', [graph]);
  eq('queuePromptInfo', [null]);
  eq('queuePromptInfo', [[]]);
  eq('queuePromptInfo', [{ 1: null, 2: { class_type: 'X', inputs: [] } }]);

  const infos = [
    null, {}, { kind: 'video', nodeCount: 3, size: '1×2', frames: 24, fps: 24, steps: 20, sampler: 'euler' },
    { kind: 'image', nodeCount: 0, size: '', frames: NaN, fps: Infinity, steps: 0, sampler: '' },
  ];
  for (const info of infos) {
    eq('queueInfoBits', [info], JSON.stringify(info));
    eq('queueProgressText', [info], JSON.stringify(info));
  }
  for (const [info, max] of [[{ text: '  a   b  ' }, 60], [{ text: 'abcdef' }, 3], [{ text: '' }, 0],
    [{ text: 'x' }, -1], [{ text: 'x' }, 'y'], [{}, 10], [null, 10], [{ text: 'x' }, 2.9]]) {
    eq('queueTextBrief', [info, max], JSON.stringify([info, max]));
  }
});

test('媒体槽位：kind 识别、文件名合法性、own/连线三跳解析', () => {
  for (const type of ['IMAGE', 'VIDEO', ['IMAGE', 'MASK'], 'IMAGE,MASK', 'MASK', '', null, undefined, 42]) {
    eq('slotMediaKind', [type], JSON.stringify(type));
  }
  for (const [value, wanted] of [['a.png', undefined], ['a.mp4', 'video'], ['a.mp4', 'image'], ['  "a b.jpg"  '],
    ['sub/a.png', undefined], ['C:/tmp/a.png'], ['/abs/a.png'], ['a.txt'], [''], ['x'.repeat(513) + '.png'],
    [null], [42], ['a.PNG']]) {
    eq('mediaNameItem', [value, wanted], JSON.stringify([value, wanted]));
  }
  const def = { input: { required: { image: { kind: 'string', type: 'STRING' } } }, output: ['IMAGE'] };
  const loader = { class_type: 'LoadImage', inputs: { image: 'sub/a.png' } };
  const consumer = { class_type: 'ImageScale', inputs: { image: 'b.png' } };
  eq('ownMediaItem', [loader, def, undefined]);
  eq('ownMediaItem', [consumer, def, undefined]);
  eq('ownMediaItem', [{ inputs: { image: 'c.png' } }, undefined, undefined]);
  eq('ownMediaItem', [null, null, null]);

  const env = {
    workflow: {
      1: { class_type: 'LoadImage', inputs: { image: 'in/a.png' } },
      2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
      3: { class_type: 'LoadImage', inputs: { image: 'in/b.png' } },
      4: { class_type: 'SaveImage', inputs: { images: ['4', 0] } },
    },
    nodes: { LoadImage: { input: { required: { image: { kind: 'string', type: 'STRING' } } }, output: ['IMAGE', 'MASK'] },
      SaveImage: { input: { required: { images: { kind: 'link', type: 'IMAGE' } } }, output: [] } },
    outputs: new Map([['1', [{ kind: 'image', url: '/x' }]]]),
  };
  eq('slotMediaOf', [env, '2', 'images', undefined]);
  eq('slotMediaOf', [env, '4', 'images', undefined]);
  eq('slotMediaOf', [env, '1', 'image', 'video']);
  eq('slotMediaOf', [null, '1', 'image', undefined]);
  eq('slotMediaOf', [{ workflow: {}, nodes: {} }, '1', 'image', undefined]);
});

test('详情内容：三态外壳 / 参数表 / 工作流折叠 / 输出网格 / 错误块', () => {
  const view = { busy: false, expanded: false, onCopy() {}, onPreview() {}, onToggleNodes() {}, onRefresh() {},
    onDelete() {}, onLoadCanvas() {}, onClose() {} };
  const record = {
    promptId: 'abcdef1234567890', status: 'done', source: 'recipe', recipe: 'qwen-turbo',
    at: '2026-11-20T02:03:04.000Z', startedAt: '2026-11-20T02:03:04.000Z', finishedAt: '2026-11-20T02:04:19.000Z',
    durationSec: 75, nodeCount: 2, params: { prompt: 'hi', seed: 7 }, executed: ['1', '2'],
    nodes: [{ id: 1, classType: 'LoadImage', summary: 'image: a.png' }, { id: 2, classType: 'KSampler', summary: 'seed: 7' }],
    outputs: { 1: { images: [{ filename: 'a.png', subfolder: '', type: 'output' }] },
      2: { videos: [{ filename: 'b.mp4', subfolder: '', type: 'output' }] } },
    workflow: { 1: { class_type: 'LoadImage', inputs: {} } },
    error: { message: 'boom', nodeId: '2', nodeType: 'KSampler' },
  };
  for (const input of [null, undefined, {}, { phase: 'loading' }, { phase: 'error', error: '读取失败' },
    { phase: 'ready', record }, { phase: 'loading', record }, { phase: 'error', record }, record]) {
    const label = JSON.stringify(input && input.phase ? input.phase : 'raw');
    const before = encodeValue(legacy.runDetailSections(input, view));
    const after = normalizeOutputImgContract(encodeValue(jobs.runDetailSections(input, view)));
    assert.deepEqual(after, before, 'runDetailSections / ' + label);
  }
  eq('runDetailSections', [{ phase: 'ready', record: { promptId: 'p', params: {}, nodes: [], outputs: {}, executed: [] } }, {}]);
  eq('runDetailSections', [{ phase: 'ready', record: { promptId: 'p', params: null, nodes: [], outputs: {} } }, { busy: true }]);
});

test('输出缩略图：优先本地副本 webp，缺副本回退 /view 原图，且不再懒加载', () => {
  const view = { onPreview() {} };
  const collectImgs = (tree) => {
    const found = [];
    const walk = (node) => {
      if (Array.isArray(node)) {
        for (const child of node) walk(child);
        return;
      }
      if (node === null || typeof node !== 'object') return;
      if (node.type === 'img') found.push(node.props);
      for (const value of Object.values(node)) walk(value);
    };
    walk(tree);
    return found;
  };
  const outputs = { 9: { images: [{ filename: 'krea2_compare_00001_.png', subfolder: '', type: 'output' }] } };

  // 记录里带 files（插件落盘副本）→ 缩略图走 /output?id=&w=320，读本地 webp。
  const withLocal = encodeValue(jobs.runDetailSections({ phase: 'ready', record: {
    promptId: 'p', status: 'done', executed: ['9'], outputs,
    files: [{ id: 'task__s9-0', nodeId: '9', index: 0, kind: 'image' }],
  } }, view));
  const imgs = collectImgs(withLocal);
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].src, '/api/comfy-studio/output?id=task__s9-0&w=320');
  assert.equal(imgs[0].loading, undefined, '不能再用 loading=lazy：盒子没有固有尺寸时会一直不加载');
  assert.equal(imgs[0].decoding, 'async');
  assert.deepEqual(imgs[0].onError, { '$': 'function' }, '本地副本取不到要能回退原图');

  // 老记录没有 files → 回退 ComfyUI 的 /view，但仍然带 w=320：
  // 原图动辄几 MB，ComfyUI 采样时一张要十几秒，浏览器等不到字节只画白框。
  const noLocal = encodeValue(jobs.runDetailSections({ phase: 'ready', record: {
    promptId: 'p', status: 'done', executed: ['9'], outputs,
  } }, view));
  assert.equal(collectImgs(noLocal)[0].src,
    '/api/comfy-studio/view?filename=krea2_compare_00001_.png&subfolder=&type=output&w=320');
});

test('jobRecordNodes：无 files 给 null 缩略图、视频/图片两种、脏 job 返回 null', () => {
  eq('jobRecordNodes', [null]);
  eq('jobRecordNodes', ['junk']);
  eq('jobRecordNodes', [{ promptId: 'p1', at: '2026-11-20T02:03:04.000Z', files: [], workflowName: 'recipe:x', kind: 'recipe', nodeCount: 2 }]);
  eq('jobRecordNodes', [{ promptId: 'p2', at: '2026-11-20T02:03:04.000Z', files: ['a.png'], workflowName: 'canvas' }]);
  eq('jobRecordNodes', [{ promptId: 'p3', at: '2026-11-20T02:03:04.000Z', files: ['b.mp4'], nodeCount: '3' }]);
  eq('jobRecordNodes', [{ promptId: 'p4', at: 'bad-date', files: ['/api/comfy-studio/output?id=x'] }]);
});

test('9 个常量与旧侧逐值相等', () => {
  for (const name of MIGRATED) {
    if (typeof legacy[name] === 'function') continue;
    assert.deepEqual(encodeValue(jobs[name]), encodeValue(legacy[name]), name);
  }
});

test('jobRecordNodes / runDetailSections 的点击回调把各自的 id 传出去（函数语义，不只看形状）', () => {
  const calls = [];
  const view = {
    onCopy: (id) => calls.push(['copy', id]),
    onDelete: (id) => calls.push(['delete', id]),
    onClose: (id) => calls.push(['close', id]),
    onLoadCanvas: (record) => calls.push(['canvas', record.promptId]),
  };
  const record = { promptId: 'pid-1', status: 'running', params: {}, nodes: [], outputs: {}, workflow: { 1: {} } };
  const sections = jobs.runDetailSections({ phase: 'ready', record }, view);
  const head = sections[0];
  const buttons = head.props.children.filter((child) => child && child.props && typeof child.props.onClick === 'function');
  const byText = new Map(buttons.map((child) => [child.props.children, child]));
  byText.get('删除记录').props.onClick();
  byText.get('关闭').props.onClick();
  byText.get('载入画布').props.onClick();
  byText.get('刷新').props.onClick();
  const pidButton = buttons.find((child) => typeof child.props.children === 'string' && child.props.children.startsWith('promptId'));
  pidButton.props.onClick();
  assert.deepEqual(calls, [['delete', 'pid-1'], ['close', 'pid-1'], ['canvas', 'pid-1'], ['copy', 'pid-1']]);
});
