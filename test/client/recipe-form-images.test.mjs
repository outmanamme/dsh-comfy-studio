/**
 * images 字段取值链（2026-11-24 修「ref_image 填了、表单是空的」）：
 * 先认字段自己的 key（字符串或数组），再退回 Qwen 系的 source_sha / source_shas。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const { pickReferenceValues } = await import('../../src/client/features/recipes/model.ts');
const { recipeFormValues } = await import('../../src/client/features/recipes/form.ts');

test('pickReferenceValues 认字符串、数组、空值', () => {
  assert.deepEqual(pickReferenceValues('cnface\\ID-01_full_front.png'), ['cnface\\ID-01_full_front.png']);
  assert.deepEqual(pickReferenceValues(['a.png', '  ', 'b.png']), ['a.png', 'b.png']);
  assert.deepEqual(pickReferenceValues(''), []);
  assert.deepEqual(pickReferenceValues(undefined), []);
  assert.deepEqual(pickReferenceValues({}), []);
});

test('表单优先用字段自己的 key（不再只看 source_sha）', () => {
  const fields = [{ key: 'ref_image', type: 'images' }];
  const values = recipeFormValues({ params: { ref_image: 'cnface\\ID-01_full_front.png' } }, fields);
  assert.deepEqual(values.ref_image, ['cnface\\ID-01_full_front.png']);
});

test('字段没有值时仍退回 source_sha / source_shas 兼容路径', () => {
  const fields = [{ key: 'ref_image', type: 'images' }];
  const sha = 'a'.repeat(64);
  assert.deepEqual(recipeFormValues({ params: { source_sha: sha } }, fields).ref_image, [sha]);
  assert.deepEqual(recipeFormValues({ params: { source_shas: [sha] } }, fields).ref_image, [sha]);
});

test('字段默认值参与取值（新建束时就能看到默认图）', () => {
  const fields = [{ key: 'ref_image', type: 'images', default: 'cnface\\default.png' }];
  assert.deepEqual(recipeFormValues({ params: {} }, fields).ref_image, ['cnface\\default.png']);
});
