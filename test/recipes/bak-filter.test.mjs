/**
 * Task 4 · 备份文件不再被当成正常配方/工作流加载。
 *
 * 规则（控制方裁定，定义在 signature.js）：.json 结尾 且 文件名不含 .bak（大小写不敏感），
 * 不限制字符集 —— 中文文件名的历史配方必须继续可读。
 *
 * 隔离方式照 test/library/dedupe.test.ts：先 DSH_HOME 指到临时目录，再动态 import。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = mkdtempSync(join(tmpdir(), 'cfs-bak-filter-'));
process.env.DSH_HOME = sandbox;

const recipes = await import('../../recipes.js');
const comfy = await import('../../comfy.js');
const signature = await import('../../signature.js');

const { RECIPES_DIR, loadRecipes, recipeDir } = recipes;
const { LIBRARY_DIR, listLibrary, saveLibrary } = comfy;
const { isLoadableJsonFile } = signature;

assert.equal(RECIPES_DIR, join(sandbox, 'comfy-studio', 'recipes'), 'RECIPES_DIR 必须落在本用例的临时 sandbox 内');
assert.equal(LIBRARY_DIR, join(sandbox, 'comfy-studio', 'workflows'), 'LIBRARY_DIR 必须落在本用例的临时 sandbox 内');

/** 完整节点图；两处加载器都要求非空 workflow。 */
const shellGraph = {
  '1': { class_type: 'Krea2RegionalBuilder', inputs: { clip: ['2', 0], width: 768 } },
  '2': { class_type: 'UNETLoader', inputs: { unet_name: 'a.safetensors' } },
};

/** 参数束存档（新模型）：必须有 workflowId，不存节点图。 */
const bundleRecord = (extra = {}) => JSON.stringify({ kind: 'image', workflowId: 'wf-keep', params: {}, ...extra });

mkdirSync(recipeDir('image'), { recursive: true });
mkdirSync(LIBRARY_DIR, { recursive: true });

test('bak 后缀文件不被加载', () => {
  writeFileSync(join(recipeDir('image'), 'ab12.bak-2026-01-01.json'), bundleRecord());
  assert.equal(loadRecipes({ kind: 'image' }).some((r) => r.id.startsWith('ab12.bak')), false);
});

test('中文文件名仍被加载，不因收紧规则丢失', () => {
  writeFileSync(join(recipeDir('image'), '旧配方.json'), bundleRecord({ name: '旧配方' }));
  assert.equal(loadRecipes({ kind: 'image' }).some((r) => r.id === '旧配方'), true);
});

test('大写 .BAK 同样按备份过滤（大小写不敏感）', () => {
  writeFileSync(join(recipeDir('image'), 'cd34.BAK-2026-01-01.json'), bundleRecord());
  assert.equal(loadRecipes({ kind: 'image' }).some((r) => r.id.toLowerCase().startsWith('cd34.bak')), false);
});

test('正常 16 位 hex 文件名照常加载（不限制字符集）', () => {
  writeFileSync(join(recipeDir('image'), 'ab12cd34ef567890.json'), bundleRecord());
  writeFileSync(join(recipeDir('image'), 'a.b_c-d.json'), bundleRecord());
  const ids = loadRecipes({ kind: 'image' }).map((r) => r.id);
  assert.equal(ids.includes('ab12cd34ef567890'), true);
  assert.equal(ids.includes('a.b_c-d'), true);
});

test('listLibrary 用同一条规则：bak 文件不进工作流库列表', () => {
  saveLibrary({ id: 'wf-keep', name: 'wf-keep', workflow: shellGraph });
  writeFileSync(join(LIBRARY_DIR, 'ef56.bak-2026-01-01.json'), JSON.stringify({ id: 'ef56.bak-2026-01-01', name: 'bak', workflow: shellGraph }));
  const ids = listLibrary().map((item) => item.id);
  assert.equal(ids.includes('wf-keep'), true);
  assert.equal(ids.some((id) => String(id).includes('.bak')), false);
});

test('isLoadableJsonFile 判定表', () => {
  assert.equal(isLoadableJsonFile('ab12cd34ef567890.json'), true);
  assert.equal(isLoadableJsonFile('旧配方.json'), true);
  assert.equal(isLoadableJsonFile('a.b_c-d.json'), true);
  assert.equal(isLoadableJsonFile('ab12.bak-2026-01-01.json'), false);
  assert.equal(isLoadableJsonFile('ab12.BAK-2026-01-01.json'), false);
  assert.equal(isLoadableJsonFile('ab12.Bak.json'), false);
  assert.equal(isLoadableJsonFile('ab12.json.bak'), false);
  assert.equal(isLoadableJsonFile('ab12.json'), true);
  assert.equal(isLoadableJsonFile('ab12.txt'), false);
  assert.equal(isLoadableJsonFile('ab12'), false);
  assert.equal(isLoadableJsonFile(''), false);
});
