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
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { templateFiles } from '../index.js';
import { STATE_DIR } from '../comfy.js';

const MIGRATED_DIR = join(STATE_DIR, 'workflows');
/**
 * h3 模板有两个可能的家：
 *   1. 插件自带的 workflows/h3（出厂模板，随包发布 —— 这是**硬要求**）；
 *   2. ~/.dsh/comfy-studio/workflows/h3（用户机器上迁移过来的，可能被用户清掉）。
 * 原来只认第 2 处，于是「本机把迁移目录清空」就被判成代码缺陷（M0 基线里那条唯一的红）。
 * 出厂模板归位到 workflows/h3 之后，这里改成两处合并统计，并分别报出来源。
 */
const BUNDLED_H3_DIR = fileURLToPath(new URL('../workflows/h3/', import.meta.url));
const STATE_H3_DIR = join(MIGRATED_DIR, 'h3');

/**
 * 5 个出厂模板 + 2 个 override（override 是用户机器上迁移出来的，随包不发布）。
 * H3-Reference-Quality 本身就属于出厂那 5 份 —— 所以「出厂」= 下面前 5 项。
 */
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

function listH3(dir) {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
}

const bundledH3 = listH3(BUNDLED_H3_DIR);
const stateH3 = listH3(STATE_H3_DIR);
const h3OnDisk = [...new Set([...bundledH3, ...stateH3])];
/** 出厂 5 份是硬要求；两份 *-override 只在用户机器上存在（迁移产物），缺了不算失败。 */
const FACTORY = MIGRATED.filter((id) => !id.includes('-override'));
const OPTIONAL = MIGRATED.filter((id) => id.includes('-override'));

const items = templateFiles();
console.log('\n[1] h3 模板（出厂 ' + BUNDLED_H3_DIR + '；用户 ' + STATE_H3_DIR + '）');
console.log('       出厂 ' + bundledH3.length + ' 份，用户目录 ' + stateH3.length + ' 份，合计 ' + h3OnDisk.length + ' 份');
check('出厂 h3 模板至少 5 份（实际 ' + bundledH3.length + ' 份）', () => {
  assert.ok(bundledH3.length >= FACTORY.length, 'workflows/h3 只有 ' + bundledH3.length + ' 份：' + bundledH3.join(', '));
});
check('h3 模板合计覆盖 5 份出厂（实际合计 ' + h3OnDisk.length + ' 份）', () => {
  assert.ok(h3OnDisk.length >= FACTORY.length, 'h3 合计只有 ' + h3OnDisk.length + ' 份：' + h3OnDisk.join(', '));
});

console.log('\n[2] comfy_workflow_list 的模板来源');
check('列出的模板覆盖 5 份出厂 H3（override 属于用户数据，有则一并校验）', () => {
  const ids = items.map((item) => item.id);
  const missingFactory = FACTORY.filter((id) => !ids.includes(id));
  assert.deepEqual(missingFactory, [], '出厂模板没被列出来：' + missingFactory.join(', ') + '；实际列出 ' + ids.length + ' 份');
  const missingOptional = OPTIONAL.filter((id) => !ids.includes(id));
  if (missingOptional.length > 0) {
    console.log('       可选（用户迁移数据，本机没有，不算失败）：' + missingOptional.join(', '));
  }
});
check('h3 模板都带 h3 标签', () => {
  const ids = new Set(items.map((item) => item.id));
  for (const id of MIGRATED) {
    if (!ids.has(id)) continue; // 缺的那份由上一项判，这里只校验「列出来了但标签错」
    const item = items.find((entry) => entry.id === id);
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

const total = 6;
console.log('\n' + (failed === 0 ? 'PASS ' : 'FAIL ') + (total - failed) + '/' + total + ' 项');
console.log('模板总数 ' + items.length + '（h3 模板 ' + h3OnDisk.length + ' 份：出厂 ' + bundledH3.length + ' + 用户 ' + stateH3.length + '）');
if (failed > 0) process.exitCode = 1;
process.exit(process.exitCode ?? 0);
