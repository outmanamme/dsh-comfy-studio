/**
 * 前端接线断言：图库选择模式 / 运行记录分页 / 分页居中。
 *
 * 为什么是静态检查：client.js 是浏览器模块，跑渲染需要 react（本机 profile 与 DSH 包里都没有），
 * 所以用源码结构 + 纯函数断言钉住关键行为，防止以后改回去。
 *
 *   node scripts/ui-wiring-check.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

function count(pattern) {
  const matches = src.match(pattern);
  return matches === null ? 0 : matches.length;
}

check('选择模式存在且由「全选」入口进入', () => {
  assert.match(src, /const \[gallerySelectMode, setGallerySelectMode\] = useState\(false\)/);
  assert.match(src, /function enterGallerySelect\(\)/);
  assert.match(src, /function exitGallerySelect\(\)/);
  assert.match(src, /onClick: enterGallerySelect\}, '全选'\)/);
});

check('勾选框只在选择模式下渲染', () => {
  assert.match(src, /selectMode\s*\n?\s*\? h\('button', \{key: 'chk'/, '勾选框必须由 selectMode 条件渲染');
  assert.match(src, /!selectMode && onDelete/, '选择模式里不该出现单条删除按钮');
});

check('选择模式下整格点击只切选中、不打开预览', () => {
  assert.match(src, /onClick: \(event\) => \(selectMode \? onCheck\(item, event\) : onOpen\(item\)\)/);
  assert.match(src, /if \(selectMode\) onCheck\(item, event\);/, '视频占位按钮在选择模式里也要只切选中');
});

check('两个 GalleryCell 渲染点都传了 selectMode', () => {
  assert.equal(count(/selectMode: gallerySelectMode,/g), 2, '分组视图与普通视图各一处');
});

check('批量条由模式驱动（不是由勾选数驱动）', () => {
  assert.match(src, /gallerySelectMode && !galleryFolded/);
  assert.match(src, /onClick: exitGallerySelect\}, '退出选择'\)/);
  assert.match(src, /galleryAllSelected \? '取消全选' : '全选'/);
});

check('快捷键：Ctrl+A 进入模式并全选，Esc 退出模式', () => {
  assert.match(src, /event\.key === 'Escape' && gallerySelectMode/);
  assert.match(src, /event\.preventDefault\(\);\s*\n\s*enterGallerySelect\(\);/);
});

check('运行记录是真分页（页码 + 每页条数 + 上一页/下一页）', () => {
  assert.match(src, /const \[runPageIndex, setRunPageIndex\] = useState\(1\)/);
  assert.match(src, /const \[runPageSize, setRunPageSize\] = useState\(JOB_PAGE_SIZE\)/);
  assert.match(src, /runFiltered\.slice\(\(runPageSafe - 1\) \* runPageSize, runPageSafe \* runPageSize\)/);
  assert.match(src, /key: 'rpager', className: 'cfs-pager'/);
  assert.match(src, /'第 ' \+ runPageSafe \+ ' \/ ' \+ runPages \+ ' 页 · 共 ' \+ runMatched \+ ' 条'/);
  assertEquals(0, count(/jobShown/g), '旧「显示更多」状态必须清干净');
});
function assertEquals(expected, actual, message) {
  assert.equal(actual, expected, message);
}

check('分页条居中（图库与运行记录共用同一条 CSS）', () => {
  assert.match(src, /\.cfs-pager\{[^}]*justify-content:center/);
  assert.match(src, /\.cfs-pager \.cfs-sp\{display:none\}/);
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');