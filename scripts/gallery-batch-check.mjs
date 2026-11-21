/**
 * 批量删除自检：不碰真实的 ~/.dsh/comfy-studio/outputs。
 * 覆盖逐条成功/失败汇总、越界路径拒绝、非媒体扩展名拒绝、不存在文件、
 * 空输入与单删回归——批量接口不该放松任何一条单删的安全边界。
 *
 *   node scripts/gallery-batch-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-gallery-batch-' + process.pid);
rmSync(ROOT, { recursive: true, force: true });
console.log('临时目录：' + ROOT);

const { deleteGalleryItem, deleteGalleryItems, normalizeDeleteItems } = await import('../gallery.js');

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

const OUTPUTS = join(ROOT, 'outputs');
const IMAGES = join(OUTPUTS, 'images');
const VIDEOS = join(OUTPUTS, 'videos');
const META = join(OUTPUTS, '.meta');
const CANVAS = join(ROOT, 'canvas');
const OUTSIDE = join(ROOT, 'outside');
for (const dir of [IMAGES, VIDEOS, META, CANVAS, OUTSIDE]) mkdirSync(dir, { recursive: true });

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';

const f1 = join(IMAGES, U1 + '.png');
const f2 = join(VIDEOS, U2 + '.mp4');
const f3 = join(CANVAS, 'canvas_pic_00001_.png');
const f4 = join(IMAGES, 'notes.txt');
const f5 = join(OUTSIDE, 'secret.png');
for (const file of [f1, f2, f3, f4, f5]) writeFileSync(file, 'bytes');
for (const id of [U1, U2]) writeFileSync(join(META, id + '.json'), JSON.stringify({ taskId: id, recipe: 'qwen-turbo', params: {} }));

const base = { outputsDir: OUTPUTS, metaDir: META, canvasDir: CANVAS };

check('批量删三条（含一份侧车、一条画布产物）', () => {
  const r = deleteGalleryItems({ items: [
    { file: f1, taskId: U1 },
    { file: f2, taskId: U2 },
    { file: f3, taskId: 'canvas_pic_00001_' },
  ], ...base });
  assert.equal(r.deleted.length, 3, '三条都应删掉');
  assert.equal(r.failed.length, 0);
  assert.equal(r.metaDeleted, 2, '两条 uuid 产物各有一份侧车');
  assert.equal(existsSync(f1), false);
  assert.equal(existsSync(f2), false);
  assert.equal(existsSync(f3), false);
  assert.equal(existsSync(join(META, U1 + '.json')), false);
});

check('混入图库之外的路径：只有它失败，其余照删', () => {
  const g1 = join(IMAGES, 'a.png');
  writeFileSync(g1, 'x');
  const r = deleteGalleryItems({ items: [{ file: g1 }, { file: f5 }], ...base });
  assert.equal(r.deleted.length, 1);
  assert.equal(r.failed.length, 1);
  assert.ok(r.failed[0].error.includes('图库目录之外'), r.failed[0].error);
  assert.equal(existsSync(f5), true, '越界文件必须原样留着');
});

check('非媒体扩展名：拒绝且不删', () => {
  const r = deleteGalleryItems({ items: [{ file: f4 }], ...base });
  assert.equal(r.deleted.length, 0);
  assert.equal(r.failed.length, 1);
  assert.ok(r.failed[0].error.includes('非媒体文件'), r.failed[0].error);
  assert.equal(existsSync(f4), true);
});

check('已不存在的文件：记失败，不抛', () => {
  const r = deleteGalleryItems({ items: [{ file: join(IMAGES, 'gone.png') }], ...base });
  assert.equal(r.failed.length, 1);
  assert.ok(r.failed[0].error.includes('已不存在'), r.failed[0].error);
});

check('缺 file 字段：记失败', () => {
  const r = deleteGalleryItems({ items: [{}], ...base });
  assert.equal(r.failed.length, 1);
});

check('空输入 / 非数组：返回空结果', () => {
  assert.deepEqual(deleteGalleryItems({ items: [], ...base }), { deleted: [], failed: [], metaDeleted: 0 });
  assert.deepEqual(deleteGalleryItems({ ...base }), { deleted: [], failed: [], metaDeleted: 0 });
  assert.deepEqual(deleteGalleryItems(), { deleted: [], failed: [], metaDeleted: 0 });
});

check('超过上限整批拒绝：不静默截断、不部分执行', () => {
  const items = Array.from({ length: 1001 }, (_, i) => ({ file: join(IMAGES, 'bulk' + i + '.png') }));
  const r = deleteGalleryItems({ items, ...base });
  assert.equal(r.deleted.length, 0, '超限应一条都不删');
  assert.equal(r.failed.length, 1, '失败项要能解释整批为什么没执行');
  assert.ok(r.failed[0].error.includes('一次最多删除'), r.failed[0].error);
});

check('files 里混入字符串元素：按 {file} 归一化，非对象进 rejected', () => {
  const s1 = join(IMAGES, 'str-1.png');
  writeFileSync(s1, 'x');
  const norm = normalizeDeleteItems({ files: [s1, join(OUTSIDE, 'secret.png'), null] });
  assert.equal(norm.items.length, 2, '字符串元素应被当成 {file}');
  assert.equal(norm.items[0].file, s1);
  assert.equal(norm.rejected.length, 1);
  assert.match(norm.rejected[0].error, /缺少 file/);
});

check('files 超过 1000 条：归一化阶段就 400', () => {
  assert.throws(
    () => normalizeDeleteItems({ files: Array.from({ length: 1001 }, (_, i) => join(IMAGES, 'bulk-n' + i + '.png')) }),
    (error) => error.status === 400,
  );
});

check('字符串元素能真的删掉（归一化 → deleteGalleryItems 全程）', () => {
  const s2 = join(IMAGES, 'str-2.png');
  writeFileSync(s2, 'x');
  const norm = normalizeDeleteItems({ files: [s2] });
  const r = deleteGalleryItems({ items: norm.items, ...base });
  assert.equal(r.deleted.length, 1);
  assert.equal(existsSync(s2), false);
});

check('单删接口仍按原形状工作（回归）', () => {
  const solo = join(IMAGES, 'solo.png');
  writeFileSync(solo, 'x');
  const r = deleteGalleryItem({ file: solo, ...base });
  assert.equal(r.deleted, solo);
  assert.equal(r.metaDeleted, false);
  assert.equal(existsSync(solo), false);
});

rmSync(ROOT, { recursive: true, force: true });
console.log('');
if (failures.length === 0) {
  console.log('全部通过：' + passed + ' 项');
  process.exit(0);
}
console.log('失败 ' + failures.length + ' 项 / 共 ' + (passed + failures.length) + ' 项');
for (const f of failures) console.log('  - ' + f.name + '：' + f.error.message);
process.exit(1);
