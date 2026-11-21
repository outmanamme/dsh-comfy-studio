/**
 * Offline self-check: no ComfyUI needed.
 * Covers the pure graph logic the UI and the tools depend on:
 * spec compaction, link resolution, validation, UI→API conversion, layout, library IO.
 *
 *   node scripts/selfcheck.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  compactTypeSpec,
  isWidgetSpec,
  compactObjectInfo,
  resolveRefs,
  stripEditorFields,
  topoOrder,
  validateWorkflow,
  convertUiWorkflow,
  applyAutoLayout,
  normalizeWorkflow,
  widgetRows,
  defaultInputs,
  mediaKind,
  guessContentType,
  saveLibrary,
  readLibrary,
  listLibrary,
  deleteLibrary,
  studioArgs,
} from '../comfy.js';
import { deleteRecipe, loadRecipes, recipeDir, recipeId, saveRecipe } from '../recipes.js';
import { specToWorkflow } from '../index.js';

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

const RAW_INFO = {
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [['sd.safetensors', 'other.safetensors']] } },
    input_order: { required: ['ckpt_name'] },
    output: ['MODEL', 'CLIP', 'VAE'],
    output_name: ['MODEL', 'CLIP', 'VAE'],
    category: 'loaders',
    output_node: false,
  },
  CLIPTextEncode: {
    input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP'] } },
    output: ['CONDITIONING'],
    output_name: ['CONDITIONING'],
    category: 'conditioning',
  },
  EmptyLatentImage: {
    input: {
      required: {
        width: ['INT', { default: 512, min: 16, max: 4096, step: 8 }],
        height: ['INT', { default: 512, min: 16, max: 4096, step: 8 }],
        batch_size: ['INT', { default: 1, min: 1, max: 64 }],
      },
    },
    output: ['LATENT'],
    output_name: ['LATENT'],
    category: 'latent',
  },
  KSampler: {
    input: {
      required: {
        model: ['MODEL'],
        seed: ['INT', { default: 0, min: 0, max: 18446744073709552000, control_after_generate: true }],
        steps: ['INT', { default: 20, min: 1, max: 10000 }],
        cfg: ['FLOAT', { default: 8, min: 0, max: 100, step: 0.1 }],
        sampler_name: [['euler', 'dpmpp_2m']],
        scheduler: [['normal', 'karras']],
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        latent_image: ['LATENT'],
        denoise: ['FLOAT', { default: 1, min: 0, max: 1, step: 0.01 }],
      },
    },
    output: ['LATENT'],
    output_name: ['LATENT'],
    category: 'sampling',
  },
  VAEDecode: {
    input: { required: { samples: ['LATENT'], vae: ['VAE'] } },
    output: ['IMAGE'],
    output_name: ['IMAGE'],
    category: 'latent',
  },
  SaveImage: {
    input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } },
    input_order: { required: ['images', 'filename_prefix'] },
    output: [],
    output_name: [],
    category: 'image',
    output_node: true,
  },
};

const NODES = compactObjectInfo(RAW_INFO);

function baseWorkflow() {
  return {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd.safetensors' } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: 'a cat on a mat', clip: '1:1' } },
    3: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    4: {
      class_type: 'KSampler',
      inputs: {
        model: '1',
        seed: 42,
        steps: 20,
        cfg: 8,
        sampler_name: 'euler',
        scheduler: 'normal',
        positive: '2:0',
        negative: '2:0',
        latent_image: '3',
        denoise: 1,
      },
    },
    5: { class_type: 'VAEDecode', inputs: { samples: '4', vae: '1:2' } },
    6: { class_type: 'SaveImage', inputs: { images: '5', filename_prefix: 'selfcheck' } },
  };
}

console.log('\n[1] spec compaction');
check('INT 归一', () => {
  assert.deepEqual(compactTypeSpec(['INT', { default: 5, min: 1, max: 10, step: 1 }]), {
    kind: 'int',
    type: 'INT',
    default: 5,
    min: 1,
    max: 10,
    step: 1,
  });
});
check('老式 COMBO（首项是数组）', () => {
  const spec = compactTypeSpec([['a', 'b'], {}]);
  assert.equal(spec.kind, 'combo');
  assert.deepEqual(spec.options, ['a', 'b']);
  assert.equal(spec.default, 'a');
});
check('新式 COMBO（options 在 meta 里）', () => {
  const spec = compactTypeSpec(['COMBO', { options: ['x', 'y'] }]);
  assert.equal(spec.kind, 'combo');
  assert.deepEqual(spec.options, ['x', 'y']);
  assert.equal(spec.default, 'x');
});
check('STRING multiline', () => {
  const spec = compactTypeSpec(['STRING', { multiline: true }]);
  assert.equal(spec.multiline, true);
  assert.equal(spec.default, '');
});
check('BOOLEAN 默认 false', () => {
  assert.equal(compactTypeSpec(['BOOLEAN', {}]).default, false);
});
check('连接型输入不是 widget', () => {
  const spec = compactTypeSpec(['IMAGE']);
  assert.equal(spec.kind, 'link');
  assert.equal(isWidgetSpec(['IMAGE']), false);
  assert.equal(isWidgetSpec(['INT', {}]), true);
});

console.log('\n[2] object_info 精简');

// JSON 文本白名单：面板靠这个标记把 regions_data 这类 STRING 输入改成树编辑。
check('JSON 文本白名单：命中节点打 jsonText，其它 STRING 不打标', () => {
  const nodes = compactObjectInfo({
    Krea2RegionalBuilder: {
      input: {
        required: {
          width: ['INT', {default: 1024, min: 64, max: 16384, step: 16}],
          base_prompt: ['STRING', {default: '', multiline: true}],
          regions_data: ['STRING', {default: '', multiline: false}],
        },
        optional: { import_json: ['STRING', {forceInput: true}] },
      },
      output: ['KREA2_REGIONS', 'CONDITIONING'],
      output_name: ['regions', 'base_conditioning'],
      category: 'conditioning/krea2_regional',
    },
  });
  const inputs = nodes.Krea2RegionalBuilder.input.required;
  assert.equal(inputs.regions_data.kind, 'string');
  assert.equal(inputs.regions_data.jsonText, 'object');
  assert.deepEqual(inputs.regions_data.jsonSeed, {regions: []});
  assert.equal(inputs.regions_data.jsonArrayItem.shape, 'rect');
  assert.equal(inputs.base_prompt.jsonText, undefined, '普通 STRING 被误标');
  assert.equal(inputs.width.jsonText, undefined, 'INT 被误标');
});

check('JSON 文本白名单：只给 string 输入打标（同名 INT 不算）', () => {
  const nodes = compactObjectInfo({
    WeirdNode: {
      input: {required: {config_json: ['INT', {default: 0, min: 0, max: 10}]}},
      output: [], output_name: [], category: 'x',
    },
  });
  assert.equal(nodes.WeirdNode.input.required.config_json.kind, 'int');
  assert.equal(nodes.WeirdNode.input.required.config_json.jsonText, undefined);
});
check('保留输出与槽位名', () => {
  assert.deepEqual(NODES.CheckpointLoaderSimple.output, ['MODEL', 'CLIP', 'VAE']);
  assert.equal(NODES.CheckpointLoaderSimple.outputNode, false);
  assert.equal(NODES.SaveImage.outputNode, true);
});
check('分类与顺序', () => {
  assert.equal(NODES.EmptyLatentImage.category, 'latent');
  assert.deepEqual(NODES.EmptyLatentImage.order.required, ['width', 'height', 'batch_size']);
});
check('widget 行只含可编辑参数', () => {
  const names = widgetRows(NODES.KSampler).map((row) => row.name);
  assert.ok(names.includes('seed'));
  assert.ok(names.includes('sampler_name'));
  assert.ok(!names.includes('model'));
  assert.ok(!names.includes('latent_image'));
});
check('默认参数能直接建节点', () => {
  const inputs = defaultInputs(NODES.KSampler);
  assert.equal(inputs.steps, 20);
  assert.equal(inputs.sampler_name, 'euler');
  assert.equal(Object.hasOwn(inputs, 'model'), false);
});

console.log('\n[3] 链接解析');
check('字符串引用转成 [id, slot]', () => {
  const resolved = resolveRefs(baseWorkflow());
  assert.deepEqual(resolved['2'].inputs.clip, ['1', 1]);
  assert.deepEqual(resolved['4'].inputs.model, ['1', 0]);
  assert.deepEqual(resolved['5'].inputs.vae, ['1', 2]);
  assert.deepEqual(resolved['6'].inputs.images, ['5', 0]);
});
check('指向不存在节点时保持原样', () => {
  const resolved = resolveRefs({ 1: { class_type: 'VAEDecode', inputs: { samples: '99', vae: '1:0' } } });
  assert.equal(resolved['1'].inputs.samples, '99');
});
check('已解析的不重复包装', () => {
  const once = resolveRefs(baseWorkflow());
  const twice = resolveRefs(once);
  assert.deepEqual(twice['4'].inputs.model, ['1', 0]);
});
check('剥离编辑器字段', () => {
  const wf = baseWorkflow();
  wf['1'].__ui = { x: 10, y: 20, w: 270 };
  wf['1'].__note = 'a note';
  const clean = stripEditorFields(wf);
  assert.equal(Object.hasOwn(clean['1'], '__ui'), false);
  assert.equal(Object.hasOwn(clean['1'], '__note'), false);
});

console.log('\n[4] 拓扑与校验');
check('拓扑序里依赖在前', () => {
  const order = topoOrder(resolveRefs(baseWorkflow()));
  assert.ok(order.indexOf('1') < order.indexOf('4'));
  assert.ok(order.indexOf('4') < order.indexOf('5'));
  assert.ok(order.indexOf('5') < order.indexOf('6'));
});
check('图钉式工作流校验通过', () => {
  const report = validateWorkflow(stripEditorFields(resolveRefs(baseWorkflow())), NODES);
  assert.equal(report.ok, true, report.errors.join(' | '));
  assert.equal(report.errors.length, 0);
});
check('缺必填输入要报错', () => {
  const wf = stripEditorFields(resolveRefs(baseWorkflow()));
  delete wf['6'].inputs.images;
  const report = validateWorkflow(wf, NODES);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((line) => line.includes('缺少必填输入 images')));
});
check('未知 class_type 要报错', () => {
  const wf = stripEditorFields(resolveRefs(baseWorkflow()));
  wf['6'].class_type = 'NoSuchNode';
  const report = validateWorkflow(wf, NODES);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((line) => line.includes('NoSuchNode')));
});
check('环形依赖要报错', () => {
  const wf = {
    1: { class_type: 'VAEDecode', inputs: { samples: ['2', 0], vae: ['2', 0] } },
    2: { class_type: 'VAEDecode', inputs: { samples: ['1', 0], vae: ['1', 0] } },
  };
  const report = validateWorkflow(wf, NODES);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((line) => line.includes('环形依赖')));
});
check('越界输出槽要报错', () => {
  const wf = { 1: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } }, 2: { class_type: 'VAEDecode', inputs: { samples: ['1', 0], vae: ['1', 5] } } };
  reportHasSlotError(wf);
  function reportHasSlotError(workflow) {
    const report = validateWorkflow(workflow, NODES);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((line) => line.includes('只有 1 个')));
  }
});
check('没有输出节点给提示', () => {
  const wf = { 1: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } } };
  const report = validateWorkflow(wf, NODES);
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some((line) => line.includes('没有输出节点')));
});
check('空工作流要报错', () => {
  const report = validateWorkflow({}, NODES);
  assert.equal(report.ok, false);
});

console.log('\n[5] UI 格式转换');
const UI_FORMAT = {
  nodes: [
    { id: 1, type: 'CheckpointLoaderSimple', pos: [10, 20], size: [315, 98], widgets_values: ['sd.safetensors'], inputs: [] },
    { id: 3, type: 'EmptyLatentImage', pos: [10, 200], size: [315, 106], widgets_values: [512, 512, 1], inputs: [] },
    { id: 4, type: 'KSampler', pos: [380, 200], widgets_values: [42, 'fixed', 20, 8, 'euler', 'normal', 1], inputs: [
      { name: 'model', link: 1 },
      { name: 'positive', link: 2 },
      { name: 'negative', link: 2 },
      { name: 'latent_image', link: 3 },
    ] },
    { id: 6, type: 'SaveImage', pos: [760, 20], widgets_values: ['selfcheck'], inputs: [{ name: 'images', link: 4 }] },
  ],
  links: [
    [1, 1, 0, 4, 0, 'MODEL'],
    [2, 1, 1, 4, 1, 'CONDITIONING'],
    [3, 3, 0, 4, 3, 'LATENT'],
    [4, 4, 0, 6, 0, 'LATENT'],
  ],
};
check('widgets_values 按 schema 顺序落位', () => {
  const wf = convertUiWorkflow(UI_FORMAT, NODES);
  assert.equal(wf['1'].class_type, 'CheckpointLoaderSimple');
  assert.equal(wf['1'].inputs.ckpt_name, 'sd.safetensors');
  assert.equal(wf['3'].inputs.width, 512);
  assert.equal(wf['3'].inputs.batch_size, 1);
  assert.equal(wf['6'].inputs.filename_prefix, 'selfcheck');
});
check('seed 的「生成后行为」占位被跳过，后续控件不错位', () => {
  const wf = convertUiWorkflow(UI_FORMAT, NODES);
  // widgets_values 是 [42, 'fixed', 20, 8, 'euler', 'normal', 1]：
  // 'fixed' 是 seed 的 control_after_generate 控件，不是 steps 的值。
  assert.equal(wf['4'].inputs.seed, 42);
  assert.equal(wf['4'].inputs.steps, 20);
  assert.equal(wf['4'].inputs.cfg, 8);
  assert.equal(wf['4'].inputs.sampler_name, 'euler');
  assert.equal(wf['4'].inputs.scheduler, 'normal');
  assert.equal(wf['4'].inputs.denoise, 1);
});
check('没有 control_after_generate 的控件不被多跳一格', () => {
  const wf = convertUiWorkflow({ nodes: [{ id: 3, type: 'EmptyLatentImage', widgets_values: [640, 480, 2] }] }, NODES);
  assert.equal(wf['3'].inputs.width, 640);
  assert.equal(wf['3'].inputs.height, 480);
  assert.equal(wf['3'].inputs.batch_size, 2);
});
check('连线按 link 表还原', () => {
  const wf = convertUiWorkflow(UI_FORMAT, NODES);
  assert.deepEqual(wf['4'].inputs.model, ['1', 0]);
  assert.deepEqual(wf['4'].inputs.latent_image, ['3', 0]);
  assert.deepEqual(wf['6'].inputs.images, ['4', 0]);
});
check('位置搬进 __ui', () => {
  const wf = convertUiWorkflow(UI_FORMAT, NODES);
  assert.equal(wf['4'].__ui.x, 380);
  assert.equal(wf['4'].__ui.y, 200);
  assert.equal(wf['1'].__ui.w, 315);
});
check('对象形式的 links 也认', () => {
  const wf = convertUiWorkflow({
    nodes: [
      { id: 3, type: 'EmptyLatentImage', widgets_values: [512, 512, 1] },
      { id: 6, type: 'SaveImage', widgets_values: ['x'], inputs: [{ name: 'images', link: 9 }] },
    ],
    links: [{ id: 9, origin_id: 3, origin_slot: 0, target_id: 6, target_slot: 0, type: 'LATENT' }],
  }, NODES);
  assert.deepEqual(wf['6'].inputs.images, ['3', 0]);
});
check('UI 格式里没有 nodes 要报错', () => {
  assert.throws(() => convertUiWorkflow({}, NODES), /没有 nodes/);
});

console.log('\n[6] 布局与归一');
check('缺位置的节点自动排成列', () => {
  const wf = applyAutoLayout(resolveRefs(baseWorkflow()), NODES);
  for (const id of Object.keys(wf)) {
    assert.ok(Number.isFinite(wf[id].__ui.x), 'node ' + id + ' 没有 x');
    assert.ok(Number.isFinite(wf[id].__ui.y), 'node ' + id + ' 没有 y');
  }
  assert.ok(wf['1'].__ui.x < wf['4'].__ui.x);
  assert.ok(wf['4'].__ui.x < wf['6'].__ui.x);
});
check('已有位置不被覆盖', () => {
  const wf = baseWorkflow();
  wf['1'].__ui = { x: 999, y: 888, w: 270 };
  const laid = applyAutoLayout(resolveRefs(wf), NODES);
  assert.equal(laid['1'].__ui.x, 999);
  assert.equal(laid['1'].__ui.y, 888);
});
check('已有位置的节点仍参与深度计算（依赖者不塌回第一列）', () => {
  const wf = baseWorkflow();
  // 2 是 1 的下游（depth 1），已自带坐标；4 依赖 2，正确 depth 是 2 → x 应为 60+2*300。
  // 若跳过已有 __ui 的节点不记列号，4 只能算到 depth 1（x=360），整条链被压扁。
  wf['2'].__ui = { x: 500, y: 0, w: 270 };
  const laid = applyAutoLayout(resolveRefs(wf), NODES);
  assert.ok(laid['4'].__ui.x > 400, '4 的列号被压扁：' + laid['4'].__ui.x);
  assert.ok(laid['5'].__ui.x > laid['4'].__ui.x, '5 应在 4 右侧');
  assert.ok(laid['6'].__ui.x > laid['5'].__ui.x, '6 应在 5 右侧');
});
check('normalizeWorkflow 同时吃 API 与 UI 格式', () => {
  const fromApi = normalizeWorkflow(baseWorkflow(), NODES);
  assert.deepEqual(fromApi['6'].inputs.images, ['5', 0]);
  const fromUi = normalizeWorkflow(UI_FORMAT, NODES);
  assert.deepEqual(fromUi['6'].inputs.images, ['4', 0]);
  assert.ok(Number.isFinite(fromUi['6'].__ui.x));
});

console.log('\n[7] spec 生成');
check('spec 节点 + 链接 → API 格式', () => {
  const wf = specToWorkflow({
    nodes: [
      { id: '1', class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd.safetensors' } },
      { id: '6', class_type: 'SaveImage', inputs: { filename_prefix: 'x' } },
    ],
    links: [{ from: '1:0', to: '6.images' }],
  });
  assert.deepEqual(wf['6'].inputs.images, ['1', 0]);
  assert.equal(wf['1'].inputs.ckpt_name, 'sd.safetensors');
});
check('坏链接要抛错', () => {
  assert.throws(() => specToWorkflow({ nodes: [{ id: '1', class_type: 'VAEDecode' }], links: [{ from: '9:0', to: '1.samples' }] }), /不存在的节点/);
  assert.throws(() => specToWorkflow({ nodes: [{ id: '1' }] }), /id 与 class_type/);
});

console.log('\n[8] 媒体识别');
check('常见扩展名分类', () => {
  assert.equal(mediaKind('a.png'), 'image');
  assert.equal(mediaKind('a.mp4'), 'video');
  assert.equal(mediaKind('a.flac'), 'audio');
  assert.equal(mediaKind('a.glb'), 'file');
  assert.equal(guessContentType('a.png'), 'image/png');
  assert.equal(guessContentType('a.mp4'), 'video/mp4');
});

console.log('\n[9] 工作流库读写');
check('保存 / 读取 / 列表 / 删除', () => {
  const id = 'selfcheck-tmp';
  try {
    deleteLibrary(id);
  } catch { /* not there yet */ }
  const saved = saveLibrary({ id, name: '自检工作流', note: 'selfcheck', workflow: baseWorkflow() });
  assert.equal(saved.id, id);
  const back = readLibrary(id);
  assert.equal(back.name, '自检工作流');
  assert.equal(Object.keys(back.workflow).length, 6);
  assert.ok(listLibrary().some((item) => item.id === id));
  deleteLibrary(id);
  assert.throws(() => readLibrary(id), /找不到工作流/);
});

console.log('\n[10] 启动参数');
check('直启参数与 Global Constraints 一致（端口取配置）', () => {
  const args = studioArgs({ port: 8188 });
  assert.deepEqual(args, [
    '-s', 'main.py',
    '--listen', '127.0.0.1',
    '--port', '8188',
    '--reserve-vram', '0.6',
    '--disable-auto-launch',
    '--preview-method', 'none',
    '--offline',
  ]);
  assert.ok(!args.includes('--cache-none'));
  assert.ok(studioArgs({ port: 8190 }).includes('8190'));
});
check('端口非法时拒绝启动', () => {
  assert.throws(() => studioArgs({ port: 0 }), /端口配置无效/);
  assert.throws(() => studioArgs({ port: 'abc' }), /端口配置无效/);
});

console.log('\n[11] 配方层');
check('id 由 kind + name 稳定派生', () => {
  const expected = createHash('sha256').update('image:自检配方').digest('hex').slice(0, 16);
  assert.equal(recipeId('image', '自检配方'), expected);
  assert.notEqual(recipeId('video', '自检配方'), expected);
});
check('保存 / 读取 / 删除（同名同类型覆盖同一文件）', () => {
  const saved = saveRecipe({
    kind: 'image',
    name: '自检配方',
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    bind: { width: '1.width' },
    output: { type: 'image' },
  });
  // 同名同类型再存一次：id 不变，文件被覆盖（bind 应换成新的空表）。
  const again = saveRecipe({
    kind: 'image',
    name: '自检配方',
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    bind: {},
    output: { type: 'image' },
  });
  assert.equal(again.id, saved.id);
  const back = loadRecipes('image').find((item) => item.id === saved.id);
  assert.ok(back, '保存后读不回来');
  assert.deepEqual(back.bind, {});
  assert.equal(loadRecipes('video').some((item) => item.id === saved.id), false, '图像配方不该出现在 video 列表');
  deleteRecipe(saved.id);
  assert.equal(loadRecipes('image').some((item) => item.id === saved.id), false, '删除后仍在列表里');
});
check('坏配方文件被跳过并记进 errors', () => {
  const dir = recipeDir('image');
  mkdirSync(dir, { recursive: true });
  const broken = join(dir, 'selfcheck-broken.json');
  writeFileSync(broken, '{ 坏文件', 'utf8');
  try {
    const items = loadRecipes();
    assert.ok(Array.isArray(items.errors), '返回值上应挂 errors');
    assert.ok(items.errors.some((line) => String(line).includes('selfcheck-broken')), 'errors 未点名坏文件：' + items.errors.join(' | '));
    assert.equal(items.some((item) => item.id === 'selfcheck-broken'), false, '坏文件不该被当成配方');
  } finally {
    unlinkSync(broken);
  }
});

const total = passed + failures.length;
console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过');
if (failures.length > 0) process.exitCode = 1;
