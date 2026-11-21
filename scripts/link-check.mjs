/**
 * 关联层自检（Task 1）：不连 ComfyUI，夹具全在系统临时目录。
 * 覆盖：output id 解析 / 生成 / .mid 识别 / attachLinks 五种 link 状态 / linkCounts / queryGallery 的 link 维度。
 *
 *   node scripts/link-check.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-link-check-' + process.pid);
console.log('临时目录：' + ROOT);

let gallery;
try {
  gallery = await import('../gallery.js');
} catch (error) {
  console.log('FAIL 无法加载 ../gallery.js：' + error.message);
  process.exit(1);
}
const { parseOutputId, outputStem, attachLinks, linkCounts, queryGallery, scanGallery } = gallery;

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

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const UUID_D = '44444444-4444-4444-8444-444444444444';

check('parseOutputId 解析合规名', () => {
  const got = parseOutputId(UUID_A + '__s9-0');
  assert.deepEqual(got, { id: UUID_A + '__s9-0', promptId: UUID_A, nodeId: '9', index: 0, mid: false });
});

check('parseOutputId 识别中间的 .mid 标记', () => {
  const got = parseOutputId(UUID_A + '__s12-3.mid');
  assert.equal(got.mid, true);
  assert.equal(got.nodeId, '12');
  assert.equal(got.index, 3);
});

check('parseOutputId 对老命名与非 id 名回 undefined', () => {
  assert.equal(parseOutputId(UUID_A), undefined);
  assert.equal(parseOutputId('holiday-photo'), undefined);
  assert.equal(parseOutputId(''), undefined);
  assert.equal(parseOutputId(UUID_A + '__s'), undefined);
});

check('outputStem 与 parseOutputId 互为逆运算', () => {
  const stem = outputStem(UUID_A, '9', 0, false);
  assert.equal(stem, UUID_A + '__s9-0');
  assert.deepEqual(parseOutputId(stem).promptId, UUID_A);
  assert.equal(outputStem(UUID_A, '12', 3, true), UUID_A + '__s12-3.mid');
});

// ── 夹具：runs 目录 + 四种条目 ────────────────────────────────────────────
const RUNS = join(ROOT, 'runs');
mkdirSync(RUNS, { recursive: true });
writeFileSync(join(RUNS, UUID_A + '.json'), JSON.stringify({ promptId: UUID_A, status: 'done' }), 'utf8');

function entry(over = {}) {
  return { taskId: '', kind: 'image', file: 'x.png', url: '/u', mtime: '2026-11-20T10:00:00Z', meta: null, size: 1, ...over };
}

check('attachLinks：run 在 → linked 且带 promptId/nodeId/slot', () => {
  const [row] = attachLinks([entry({ taskId: UUID_A + '__s9-0' })], { runsDir: RUNS });
  assert.equal(row.link, 'linked');
  assert.equal(row.promptId, UUID_A);
  assert.equal(row.nodeId, '9');
  assert.equal(row.slot, 0);
});

check('attachLinks：run 不在 → unlinked:run-pruned（仍带 promptId）', () => {
  const [row] = attachLinks([entry({ taskId: UUID_B + '__s1-0' })], { runsDir: RUNS });
  assert.equal(row.link, 'unlinked:run-pruned');
  assert.equal(row.promptId, UUID_B);
});

check('attachLinks：canvas 条目 → unlinked:canvas', () => {
  const [row] = attachLinks([entry({ taskId: 'sub/ComfyUI_0001', source: 'canvas', label: '画布' })], { runsDir: RUNS });
  assert.equal(row.link, 'unlinked:canvas');
});

check('attachLinks：名字不合规且无侧车 → unlinked:no-meta', () => {
  const [row] = attachLinks([entry({ taskId: 'holiday-photo' })], { runsDir: RUNS });
  assert.equal(row.link, 'unlinked:no-meta');
});

check('attachLinks：v2 侧车 promptId 与文件名不一致 → unlinked:corrupt', () => {
  const meta = { v: 2, taskId: UUID_C + '__s1-0', promptId: UUID_D };
  const [row] = attachLinks([entry({ taskId: UUID_C + '__s1-0', meta })], { runsDir: RUNS });
  assert.equal(row.link, 'unlinked:corrupt');
});

check('attachLinks：老侧车（无 v2）但 taskId 是 run id → linked（向后兼容）', () => {
  const meta = { taskId: UUID_A, recipe: 'krea2', params: { seed: 42 } };
  const [row] = attachLinks([entry({ taskId: UUID_A, meta })], { runsDir: RUNS });
  assert.equal(row.link, 'linked');
  assert.equal(row.promptId, UUID_A);
});

check('attachLinks：老命名（纯 uuid）+ 无侧车，但 run 在 → linked（历史产物不必等迁移）', () => {
  const [row] = attachLinks([entry({ taskId: UUID_A })], { runsDir: RUNS });
  assert.equal(row.link, 'linked');
  assert.equal(row.promptId, UUID_A);
  assert.equal(row.slot, -1);
});

check('attachLinks：老命名 uuid 但 run 不在 → run-pruned（不是 no-meta）', () => {
  const [row] = attachLinks([entry({ taskId: UUID_C })], { runsDir: RUNS });
  assert.equal(row.link, 'unlinked:run-pruned');
  assert.equal(row.promptId, UUID_C);
});

check('attachLinks：runsDir 不存在时全部降级为 run-pruned，不抛', () => {
  const rows = attachLinks([entry({ taskId: UUID_A + '__s9-0' })], { runsDir: join(ROOT, 'nope') });
  assert.equal(rows[0].link, 'unlinked:run-pruned');
});

check('linkCounts 分原因计数', () => {
  const rows = attachLinks([
    entry({ taskId: UUID_A + '__s9-0' }),
    entry({ taskId: UUID_B + '__s1-0' }),
    entry({ taskId: 'sub/a', source: 'canvas' }),
    entry({ taskId: 'photo' }),
  ], { runsDir: RUNS });
  const counts = linkCounts(rows);
  assert.equal(counts.total, 4);
  assert.equal(counts.linked, 1);
  assert.equal(counts.unlinked, 3);
  assert.equal(counts.reasons['run-pruned'], 1);
  assert.equal(counts.reasons.canvas, 1);
  assert.equal(counts.reasons['no-meta'], 1);
});

check('queryGallery 支持 link 过滤并给 facets.linkCount', () => {
  const rows = attachLinks([
    entry({ taskId: UUID_A + '__s9-0', mtime: '2026-11-20T10:00:00Z' }),
    entry({ taskId: UUID_B + '__s1-0', mtime: '2026-11-20T09:00:00Z' }),
  ], { runsDir: RUNS });
  const linked = queryGallery(rows, { link: 'linked', limit: 10, now: Date.parse('2026-11-20T12:00:00Z') });
  assert.equal(linked.total, 1);
  assert.equal(linked.facets.linkCount.linked, 1);
  assert.equal(linked.facets.linkCount.unlinked, 1);
  const unlinked = queryGallery(rows, { link: 'unlinked', limit: 10, now: Date.parse('2026-11-20T12:00:00Z') });
  assert.equal(unlinked.total, 1);
  assert.equal(unlinked.items[0].taskId, UUID_B + '__s1-0');
});

check('queryGallery 支持 promptId 过滤', () => {
  const rows = attachLinks([
    entry({ taskId: UUID_A + '__s9-0' }),
    entry({ taskId: UUID_A + '__s9-1' }),
    entry({ taskId: UUID_B + '__s1-0' }),
  ], { runsDir: RUNS });
  const page = queryGallery(rows, { promptId: UUID_A, limit: 10 });
  assert.equal(page.total, 2);
});

check('scanGallery 认 v2 命名：taskId 是 stem（不含扩展名），侧车读得到', () => {
  const scanRoot = join(ROOT, 'scan');
  mkdirSync(join(scanRoot, 'outputs', 'images'), { recursive: true });
  mkdirSync(join(scanRoot, 'outputs', '.meta'), { recursive: true });
  const stem = UUID_A + '__s9-0';
  writeFileSync(join(scanRoot, 'outputs', 'images', stem + '.png'), 'x', 'utf8');
  writeFileSync(join(scanRoot, 'outputs', '.meta', stem + '.json'), JSON.stringify({ v: 2, id: stem, promptId: UUID_A }), 'utf8');
  const { items } = scanGallery({
    outputsDir: join(scanRoot, 'outputs'),
    runsDir: RUNS,
    limit: 10,
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].taskId, stem, 'taskId 必须是 stem，否则侧车名对不上');
  assert.ok(items[0].meta && items[0].meta.v === 2, '侧车必须读得到');
  assert.equal(items[0].link, 'linked');
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  console.log('失败：');
  for (const failure of failures) console.log('  - ' + failure.name);
  rmSync(ROOT, { recursive: true, force: true });
  process.exit(1);
}
rmSync(ROOT, { recursive: true, force: true });
console.log('全部通过');