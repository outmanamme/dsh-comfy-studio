/**
 * 参数束唯一键与运行时覆盖白名单的单测。
 * 跑法：node --test test/recipes/params-bundle.test.mjs
 *
 * 这些断言就是「填的参数一样 → 自动匹配成同一条束」的可执行定义；
 * 键口径一变（比如把 prompt 也算进去），这里必须先红。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bundleId,
  bundleKey,
  canonicalValue,
  isKeyParam,
  isVolatileOverride,
  keyParams,
  looksLikeMedia,
  splitOverrides,
  suggestBundleName,
  volatileParams,
} from '../../params-bundle.js';

test('数值与数字串归一：0.8 / "0.80" / " 0.8 " 是同一条束', () => {
  const a = bundleId('image', 'wf-1', { lora_strength: 0.8 });
  const b = bundleId('image', 'wf-1', { lora_strength: '0.80' });
  const c = bundleId('image', 'wf-1', { lora_strength: ' 0.8 ' });
  assert.equal(a, b);
  assert.equal(a, c);
  assert.match(a, /^b[0-9a-f]{16}$/);
});

test('键顺序不影响唯一性', () => {
  const left = { width: 1080, height: 1536, steps: 8 };
  const right = { steps: 8, height: 1536, width: 1080 };
  assert.equal(bundleId('image', 'wf-1', left), bundleId('image', 'wf-1', right));
});

test('prompt / negative / seed / 参考图不进唯一键', () => {
  const base = { width: 1024, prompt: 'a', seed: 1 };
  const other = { width: 1024, prompt: 'b', seed: 999 };
  assert.equal(bundleId('image', 'wf-1', base), bundleId('image', 'wf-1', other));
  assert.deepEqual(Object.keys(keyParams(base)), ['width']);
});

test('本地媒体路径与参考图键名都不进键', () => {
  const params = {
    width: 1024,
    reference_image: 'C:\\refs\\a.png',
    ref_images: { ref_image_0: 'C:\\refs\\b.png' },
    image: 'uploaded_sha.png',
  };
  const keys = Object.keys(keyParams(params));
  assert.deepEqual(keys, ['width']);
  assert.equal(isKeyParam('mask', 'x.png'), false);
  assert.equal(looksLikeMedia('C:\\refs\\a.PNG'), true);
});

test('lora 数组顺序不同视为同一配置', () => {
  const left = { loras: [{ name: 'a.safetensors', scale: 0.8 }, { name: 'b.safetensors', scale: 0.6 }] };
  const right = { loras: [{ name: 'b.safetensors', scale: 0.6 }, { name: 'a.safetensors', scale: 0.8 }] };
  assert.equal(bundleId('image', 'wf-1', left), bundleId('image', 'wf-1', right));
});

test('工作流不同就是不同的束（唯一性作用域是工作流内）', () => {
  const params = { width: 1024 };
  assert.notEqual(bundleId('image', 'wf-1', params), bundleId('image', 'wf-2', params));
  assert.notEqual(bundleId('image', 'wf-1', params), bundleId('video', 'wf-1', params));
});

test('浮点噪声不会分裂键', () => {
  assert.equal(bundleId('image', 'wf-1', { cfg: 0.1 + 0.2 }), bundleId('image', 'wf-1', { cfg: 0.3 }));
});

test('canonicalValue 排序对象键、稳定数组', () => {
  const value = canonicalValue({ b: 1, a: [{ y: 2, x: 1 }] });
  assert.deepEqual(value, { a: [{ x: 1, y: 2 }], b: 1 });
  assert.equal(JSON.stringify(canonicalValue([2, 1])), '[1,2]');
});

test('volatileParams 只挑不进键的那部分，作为束的运行时默认值', () => {
  const params = { width: 1024, prompt: '雪山', seed: 42 };
  assert.deepEqual(volatileParams(params), { prompt: '雪山', seed: 42 });
});

test('splitOverrides 放行提示词/种子，拦住结构性参数并点名', () => {
  const { overrides, rejected } = splitOverrides({
    prompt: '雪山',
    seed: 7,
    width: 1024,
    loras: [{ name: 'x', scale: 1 }],
  });
  assert.deepEqual(Object.keys(overrides).sort(), ['prompt', 'seed']);
  assert.deepEqual(rejected, ['width', 'loras']);
});

test('bundleKey 可读且包含 kind / workflowId / 参数', () => {
  const text = bundleKey('image', 'wf-1', { width: 1024 });
  assert.match(text, /^image#wf-1#/);
  assert.match(text, /width/);
});

test('自动命名带上工作流名与前几个参数', () => {
  const name = suggestBundleName('krea2-ref', { width: 1024, height: 1536 });
  assert.match(name, /^krea2-ref · /);
  assert.match(name, /width=1024/);
});

test('唯一键吸收写法差异：布尔串 / 指数 / 正号 / 前导点 / Unicode 组合符 / 空容器', () => {
  const cases = [
    [{ a: true }, { a: 'true' }],
    [{ a: 1000 }, { a: '1e3' }],
    [{ a: 5 }, { a: '+5' }],
    [{ a: 0.5 }, { a: '.5' }],
    [{ a: 'é' }, { a: 'e\u0301' }],
    [{ width: 1024 }, { width: 1024, extra: [] }],
    [{ width: 1024 }, { width: 1024, extra: {} }],
    [{ width: 1024 }, { width: 1024, extra: null }],
    [{ cfg: 7 }, { cfg: 7, loras: [] }],
  ];
  for (const [left, right] of cases) {
    assert.equal(
      bundleId('image', 'wf-1', left),
      bundleId('image', 'wf-1', right),
      '应视为同一组参数：' + JSON.stringify([left, right]),
    );
  }
});

test('batch_size 仍在唯一键里（只有 prompt / negative / seed / 参考图不进键）', () => {
  assert.notEqual(bundleId('image', 'wf-1', { batch_size: 4 }), bundleId('image', 'wf-1', { batch_size: 8 }));
  assert.notEqual(bundleId('image', 'wf-1', { steps: 20 }), bundleId('image', 'wf-1', { steps: 20, batch_size: 2 }));
});

test('image_mode 这类「media 词开头」的参数必须进唯一键', () => {
  // 曾经用名字正则判媒体键，image_mode 命中 image+_ 被当成参考图：
  // 不进键 + 可单次覆盖 → turbo 与 quality 撞同一个 id，第二次保存静默丢值。
  assert.equal(isKeyParam('image_mode', 'turbo'), true);
  assert.notEqual(
    bundleId('image', 'wf-1', { steps: 8, image_mode: 'turbo' }),
    bundleId('image', 'wf-1', { steps: 8, image_mode: 'quality' }),
  );
  assert.equal(isVolatileOverride('image_mode', 'quality'), false);
});

test('真·参考图键名仍然不进键（含槽位后缀）', () => {
  for (const key of ['image', 'images', 'ref_image', 'ref_image_0', 'ref_images', 'mask', 'init_image', 'first_frame']) {
    assert.equal(isKeyParam(key, 'x.png'), false, key + ' 不该进唯一键');
  }
  // 嵌套写法也认
  assert.equal(isKeyParam('ref_images.ref_image_0', 'x.png'), false);
  assert.equal(isKeyParam('lora[0].image', 'x.png'), false);
});
