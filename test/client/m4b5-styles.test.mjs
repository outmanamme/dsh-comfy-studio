/**
 * M4-B5 样式归位：12 个 .css 文件与旧 `css` 模板串的关系。
 *
 * 这条测试守的是施工图 §3 + §6 R3/R5：
 *   R3  781-783 的端口色覆写、178-212 的亮色覆盖必须排在它们覆盖的对象之后
 *   R5  §3.2 的行区间归属不能有缺行、不能把规则切两半
 *   §3.3 cfs-input / cfs-textarea / cfs-mini / cfs-field 从 graph 区段提到 app.css
 *
 * 判据是**逐字节**的：把提到 app.css 的那 8 行抽掉后，12 个文件按 index.ts 的顺序拼接
 * 必须与 client.js 的模板串完全相等。任何多一个空格、少一行注释、规则顺序错位都会红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '../..');
const STYLES_DIR = resolve(PLUGIN_ROOT, 'src/client/styles');

/** client.js 的 css 模板串（反引号之间）与它的行数组。 */
const LEGACY_SOURCE = readFileSync(resolve(PLUGIN_ROOT, 'client.js'), 'utf8');
const LEGACY_LINES = LEGACY_SOURCE.split('\n');
const BACKTICK = String.fromCharCode(96);
const CSS_OPEN = '  const css = ' + BACKTICK;
const CSS_START = LEGACY_SOURCE.indexOf(CSS_OPEN) + CSS_OPEN.length;
const LEGACY_CSS = LEGACY_SOURCE.slice(CSS_START, LEGACY_SOURCE.indexOf(BACKTICK + ';', CSS_START));

/** 1-indexed inclusive 的旧行区间切片（含行尾换行，与写盘时同形）。 */
function slice(a, b) {
  return LEGACY_LINES.slice(a - 1, b).join('\n') + '\n';
}

/** 施工图 §3.2 的 8 个域 + 因级联位置必须独立成文件的三段（jobs 前半 / app 中段 / app 末段）。 */
const RANGES = [
  ['tokens.css', [[58, 212]], 'client.js 58-212'],
  ['app.css', [[213, 263], [308, 314], [327, 327]], 'client.js 213-263 + 308-314、327'],
  ['graph.css', [[264, 307], [315, 326]], 'client.js 264-327 去掉四个基元'],
  ['json-tree.css', [[328, 397]], 'client.js 328-397'],
  ['jobs-queue.css', [[398, 401]], 'client.js 398-401'],
  ['recipes.css', [[402, 430]], 'client.js 402-430'],
  ['app-shell.css', [[431, 458]], 'client.js 431-458'],
  ['creator.css', [[459, 492]], 'client.js 459-492'],
  ['gallery.css', [[493, 630]], 'client.js 493-630'],
  ['jobs.css', [[631, 730]], 'client.js 631-730'],
  ['app-refine.css', [[731, 780]], 'client.js 731-780'],
  ['ports.css', [[781, 783]], 'client.js 781-783'],
];

const readStyle = (name) => readFileSync(resolve(STYLES_DIR, name), 'utf8');

/**
 * jobs.css 的一处**有意变更**（缩略图破图修复，2026-11-21）：
 * .cfs-outimg 从 max-width/max-height 改成固定盒子 + object-fit —— 图片加载前就有
 * 确定尺寸，布局不跳，也不会被懒加载的可见性判定当成「0 高度元素」而永不加载。
 * 这批改动与 runDetail.ts 的 w=320 / onError 回退同源，行为由 m4b2 的专项测试锁住；
 * 这里只把它归一回旧行区间，字节对照继续管住其余部分。
 */
const NEW_OUTIMG = [
  '/* 固定盒子 + object-fit：图片加载前就有确定尺寸，布局不跳，',
  '   也避免「0 高度元素被判成不在视口」这类懒加载误判。 */',
  '.cfs-outimg{width:min(240px,100%);height:180px;object-fit:contain;border-radius:var(--cfs-r);',
].join('\n');
const OLD_OUTIMG = '.cfs-outimg{max-width:min(240px,100%);max-height:180px;border-radius:var(--cfs-r);';

/** 读一份样式并按「有意变更」归一化（目前只有 jobs.css 需要）。 */
function readStyleForCompare(name) {
  const text = readStyle(name);
  return name === 'jobs.css' ? text.split(NEW_OUTIMG).join(OLD_OUTIMG) : text;
}

/** 四个基元的 8 行（§3.3）：6 条规则，其中 5 条在 308-314、1 条在 327。 */
const MOVED_A = slice(308, 314);
const MOVED_B = slice(327, 327);

test('styles/ 十二个文件都存在且非空', () => {
  for (const [name] of RANGES) {
    const file = resolve(STYLES_DIR, name);
    assert.ok(existsSync(file), '缺少 ' + name);
    assert.ok(readStyle(name).length > 0, name + ' 是空文件');
  }
});

test('每个文件逐字节等于它的旧行区间（app/graph 含 §3.3 的重排）', () => {
  for (const [name, ranges] of RANGES) {
    const expected = ranges.map(([a, b]) => slice(a, b)).join('');
    assert.equal(readStyleForCompare(name), expected, name + ' 与旧行区间不一致');
  }
});

test('§3.3：四个基元只定义在 app.css，graph.css 里已移出', () => {
  const app = readStyle('app.css');
  const graph = readStyle('graph.css');
  assert.ok(app.endsWith(MOVED_A + MOVED_B), 'app.css 末尾应是 308-314 + 327 这 8 行');
  assert.ok(!graph.includes(MOVED_A), 'graph.css 里还留着 .cfs-input 段');
  assert.ok(!graph.includes(MOVED_B), 'graph.css 里还留着 .cfs-field');
  const selectors = ['.cfs-input{', '.cfs-input:focus{', '.cfs-textarea{', '.cfs-mini{', '.cfs-mini:hover{', '.cfs-field{'];
  for (const selector of selectors) {
    const hits = RANGES.map(([name]) => (readStyle(name).match(new RegExp(escapeRe(selector), 'g')) || []).length)
      .reduce((a, b) => a + b, 0);
    assert.equal(hits, 1, selector + ' 应恰好定义一次，实际 ' + hits);
  }
});

function escapeRe(text) { return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

test('把四个基元放回原位后，12 个文件按 index.ts 的顺序拼接 === 旧模板串（逐字节）', () => {
  const order = segmentOrder();
  assert.deepEqual(order, RANGES.map(([name]) => name), 'index.ts 的段顺序与 §3.2 的行区间顺序不一致');
  const concatenated = '\n' + order.map(readStyleForCompare).join('') + '\n';
  const countOf = (haystack, needle) => haystack.split(needle).length - 1;
  const strip = (text) => text.split(MOVED_A).join('').split(MOVED_B).join('');
  assert.equal(concatenated.length, LEGACY_CSS.length, '总字节数必须与旧模板串相同');
  assert.equal(countOf(concatenated, MOVED_A), 1, '§3.3 的第一段应只出现一次');
  assert.equal(countOf(concatenated, MOVED_B), 1, '§3.3 的第二段应只出现一次');
  assert.equal(strip(concatenated), strip(LEGACY_CSS), '两边各抽掉 §3.3 的 8 行后必须逐字节相等');
});

/**
 * M4 之后新增的样式段：它们没有对应的 client.js 行区间，所以不进字节对照，
 * 但必须在 CSS_SEGMENTS 里排在 12 个旧段之后（否则会改变旧段的级联结果）。
 */
const EXTRA_SEGMENTS = ['field-editors.css', 'gallery-pager.css'];

/** 从 styles/index.ts 读出 CSS_SEGMENTS 的顺序（唯一真源），只返回参与字节对照的旧段。 */
function segmentOrder() {
  const source = readFileSync(resolve(STYLES_DIR, 'index.ts'), 'utf8');
  const tail = source.slice(source.indexOf('CSS_SEGMENTS'));
  return [...tail.matchAll(/\{file: '([^']+)'/g)].map((match) => match[1])
    .filter((name) => !EXTRA_SEGMENTS.includes(name));
}

/** 扩展段必须真的登记过，且排在所有旧段之后。 */
test('扩展段（M4 后新增）只在旧段之后追加，不插进旧段中间', () => {
  const source = readFileSync(resolve(STYLES_DIR, 'index.ts'), 'utf8');
  const tail = source.slice(source.indexOf('CSS_SEGMENTS'));
  const all = [...tail.matchAll(/\{file: '([^']+)'/g)].map((match) => match[1]);
  const firstExtra = all.findIndex((name) => EXTRA_SEGMENTS.includes(name));
  if (firstExtra >= 0) {
    assert.equal(firstExtra, RANGES.length, '扩展段必须紧跟在最后一个旧段之后');
    assert.deepEqual(all.slice(firstExtra), EXTRA_SEGMENTS, '扩展段的顺序应与白名单一致');
  }
});

test('级联顺序（R3）：端口色覆写最后、视觉细化层倒数第二、亮色覆盖在暗色令牌之后', () => {
  const order = segmentOrder();
  assert.equal(order[order.length - 1], 'ports.css', '781-783 的端口色覆写必须是最后一段');
  assert.equal(order[order.length - 2], 'app-refine.css', '731-780 的细化覆盖层必须紧跟其后');
  const concatenated = order.map(readStyle).join('');
  const at = (needle) => {
    const index = concatenated.indexOf(needle);
    assert.ok(index >= 0, '找不到锚点：' + needle);
    return index;
  };
  // 令牌：暗色 .cfs{} 在前，亮色覆盖在后，端口色覆写最末
  const darkBlock = at('--cfs-bg: var(--cfs-ink-970);');
  const lightBlock = at('--cfs-bg: var(--cfs-paper-20);');
  const portDark = at('--cfs-type-model: oklch(0.740 0.100 292);');
  const portLight = at('--cfs-type-model: oklch(0.545 0.135 292);');
  assert.ok(darkBlock < lightBlock, '178-212 的亮色覆盖必须排在暗色令牌之后');
  assert.ok(lightBlock < portDark, '781-783 必须排在亮色覆盖之后');
  assert.ok(portDark < portLight, '782/783 内部顺序：暗色在前、亮色在后');
  // 细化层必须排在它覆盖的对象之后
  assert.ok(at('.cfs-canvas{flex:1') < at('/* 6. 图纸网格'), '细化层的画布网格必须排在 .cfs-canvas 基底之后');
  assert.ok(at('.cfs-btn{background:var(--cfs-btn-bg)') < at('.cfs-btn.p{background:var(--cfs-accent)'), '763 的强调态覆盖必须排在 .cfs-btn 基底之后');
  assert.ok(at('.cfs-jt{display:flex') < at('.cfs-jt,.cfs-wfbox,.cfs-gview'), '774 的边界补强必须排在 .cfs-jt 之后');
});

test('tokens.css 是整块单条 .cfs{} 规则（58-176 不可拆）', () => {
  const tokens = readStyle('tokens.css');
  const darkRuleStarts = (tokens.match(/^\.cfs\{/gm) || []).length;
  assert.equal(darkRuleStarts, 1, 'tokens.css 里应只有一条以 .cfs{ 开头的规则（令牌 + 根容器同块）');
  assert.ok(tokens.includes('background:var(--cfs-bg);'), '根容器样式应仍在同一块内');
  assert.ok(tokens.includes('font-variant-numeric:tabular-nums'), '根容器样式应仍在同一块内');
  assert.ok(tokens.includes('.cfs[data-theme="light"]{'), '亮色覆盖应留在 tokens.css');
});

test('§3.4 七个静态扫不到的类名都还在（R7）', () => {
  const all = RANGES.map(([name]) => readStyle(name)).join('');
  for (const name of ['cfs-job', 'cfs-thumb', 'cfs-vid', 'cfs-lost', 'cfs-gmore', 'cfs-gsentinel', 'cfs-dswitch']) {
    assert.ok(all.includes('.' + name), '动态类名 .' + name + ' 的规则丢了');
  }
});

