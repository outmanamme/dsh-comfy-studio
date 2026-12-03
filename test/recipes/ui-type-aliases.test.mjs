/**
 * 参数层两处互相矛盾的地方（2026-11-24 修）：
 *  1. ui 字段声明 images（多图），但 bind 指向单值输入（LoadImage.image）：传单路径报「必须是数组」，
 *     传数组写进节点又被当成连线引用（数组形状 [nodeId, slot]）→ 报「指向不存在的节点」，死循环。
 *  2. 字段类型只认 int/float，写 `number` 直接拒绝（LLM 和人都更常写 number）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const ui = await import('../../recipe-ui.js');
const recipes = await import('../../recipes.js');

const { normalizeUi, validateAgainstUi } = ui;

test('number 是 float 的别名（normalizeUi 接受，不再报类型非法）', () => {
  const normalized = normalizeUi({ version: 1, fields: [{ key: 'cfg', type: 'number' }] });
  assert.equal(normalized.fields[0].type, 'float');
});

test('boolean / string / integer 同样是别名', () => {
  const normalized = normalizeUi({
    version: 1,
    fields: [
      { key: 'flag', type: 'boolean' },
      { key: 'note', type: 'string' },
      { key: 'steps', type: 'integer' },
    ],
  });
  assert.deepEqual(normalized.fields.map((f) => f.type), ['bool', 'text', 'int']);
});

test('images 字段接受单张图片路径（单值 bind 的前半段）', () => {
  const normalized = normalizeUi({ version: 1, fields: [{ key: 'ref_image', type: 'images', required: true }] });
  const verdict = validateAgainstUi(normalized, { ref_image: 'C:\\refs\\a.png' });
  assert.equal(verdict.ok, true, verdict.ok ? '' : verdict.errors.join('；'));
});

test('images 字段仍然接受数组与空值', () => {
  const normalized = normalizeUi({ version: 1, fields: [{ key: 'ref_images', type: 'images', max: 3 }] });
  assert.equal(validateAgainstUi(normalized, { ref_images: ['a.png', 'b.png'] }).ok, true);
  assert.equal(validateAgainstUi(normalized, { ref_images: [] }).ok, true);
  assert.equal(validateAgainstUi(normalized, { ref_images: ['a', 'b', 'c', 'd'] }).ok, false, '超过 max 仍要拒');
});

test('单元素数组写到单值输入时取首元素（否则会被当成连线）', () => {
  const nodes = {
    LoadImage: { input: { required: { image: [['a.png', 'b.png'], { image_upload: true }] } } },
  };
  const recipe = {
    id: 'x',
    workflow: { 4: { class_type: 'LoadImage', inputs: { image: 'a.png' } } },
    bind: { ref_image: '4.image' },
  };
  const bound = recipes.applyBind(recipe, { ref_image: ['C:\\refs\\a.png'] });
  recipes.conformBind(bound.workflow, bound.applied, nodes);
  assert.equal(bound.workflow['4'].inputs.image, 'C:\\refs\\a.png');
});

test('多值输入不受影响：数组原样写入', () => {
  const nodes = {
    Concat: { input: { required: { images: ['IMAGE'] } } },
  };
  const recipe = {
    id: 'y',
    workflow: { 9: { class_type: 'Concat', inputs: {} } },
    bind: { images: '9.images' },
  };
  const bound = recipes.applyBind(recipe, { images: ['a.png', 'b.png'] });
  recipes.conformBind(bound.workflow, bound.applied, nodes);
  assert.deepEqual(bound.workflow['9'].inputs.images, ['a.png', 'b.png']);
});
