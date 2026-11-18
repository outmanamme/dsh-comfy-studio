/**
 * Offline assertion for the migrated templates (final-fix item 1).
 *
 * comfy_workflow_list must see every template that the unification migrated into
 * ~/.dsh/comfy-studio/workflows (recursively, so h3/ counts), and must not name any
 * of them "dsh-h3-video" any more: that plugin is uninstalled and its leftover
 * ~/.dsh/h3-video/workflows must not be a template source.
 *
 * Read-only. No ComfyUI, no GPU, no network:
 *
 *   node scripts/template-check.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { templateFiles } from '../index.js';
import { STATE_DIR } from '../comfy.js';

const MIGRATED_DIR = join(STATE_DIR, 'workflows');
const H3_DIR = join(MIGRATED_DIR, 'h3');

/** 5 个出厂模板 + 2 个 override = 7 份；注意 H3-Reference-Quality 本身就属于出厂那 5 份。 */
const MIGRATED = [
  'H3-Quality-480p-20steps',
  'H3-Quality-768p-20steps',
  'H3-Reference-Quality',
  'H3-Turbo-480p-8steps',
  'H3-Turbo-480p-8steps-override',
  'H3-Turbo-768p-8steps',
  'H3-Turbo-768p-8steps-override',
];

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log('  ok   ' + name);
  } catch (error) {
    failed += 1;
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const items = templateFiles();
const h3OnDisk = readdirSync(H3_DIR).filter((name) => name.endsWith('.json'));
console.log('\n[1] 迁移后的模板（' + MIGRATED_DIR + '）');
check('h3/ 目录下至少有 7 份模板（磁盘实有 ' + h3OnDisk.length + ' 份）', () => {
  assert.ok(h3OnDisk.length >= MIGRATED.length, 'h3/ 只有 ' + h3OnDisk.length + ' 份：' + h3OnDisk.join(', '));
});

console.log('\n[2] comfy_workflow_list 的模板来源');
check('列出的模板覆盖全部 7 份迁移模板', () => {
  const ids = items.map((item) => item.id);
  const missing = MIGRATED.filter((id) => !ids.includes(id));
  assert.deepEqual(missing, [], '模板没被列出来：' + missing.join(', ') + '；实际列出 ' + ids.length + ' 份');
});
check('h3 子树里的模板都带 h3 标签', () => {
  for (const id of MIGRATED) {
    const item = items.find((entry) => entry.id === id);
    assert.ok(item, '缺少模板 ' + id);
    assert.ok(item.tags.includes('h3'), id + ' 没有 h3 标签：' + JSON.stringify(item.tags));
  }
});
check('没有任何模板来自 dsh-h3-video', () => {
  for (const item of items) {
    const haystack = [item.id, item.name, item.file, item.source].join('|');
    assert.ok(!haystack.includes('dsh-h3-video'), '仍指向已卸载插件：' + haystack);
  }
  assert.ok(!items.some((item) => item.source === 'dsh-h3-video'), 'source 里还残留 dsh-h3-video');
});
check('模板不来自已卸载插件的 ~/.dsh/h3-video/workflows（ComfyUI 项目目录允许）', () => {
  // 只看「旧插件目录」这一条路径。原断言用 includes('h3-video') 会误伤
  // D:\AI\h3-video\comfy-workflows —— 那是 ComfyUI 项目自己的历史工作流仓库，
  // 现在是受支持的模板来源之一。
  const legacy = /[\\/]\.dsh[\\/]h3-video[\\/]workflows/i;
  for (const item of items) {
    assert.equal(typeof item.dir, 'string', item.id + ' 缺少内部目录字段');
    assert.ok(!legacy.test(item.dir), item.id + ' 居然从已卸载插件目录 ' + item.dir + ' 读出');
  }
});

const total = 5;
console.log('\n' + (failed === 0 ? 'PASS ' : 'FAIL ') + (total - failed) + '/' + total + ' 项');
console.log('模板总数 ' + items.length + '（h3/ 子目录 ' + h3OnDisk.length + ' 份）');
if (failed > 0) process.exitCode = 1;
process.exit(process.exitCode ?? 0);
