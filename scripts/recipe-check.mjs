/**
 * 配方层自检：不需要运行的 ComfyUI。
 * 覆盖 loadRecipes / saveRecipe 的落盘契约、kind 过滤、坏文件容错，
 * 以及 runRecipe 的四字段产物契约、超时、bind schema 校验、原子落盘。
 *
 * runRecipe 的联网部分用 fake client + fake waitForPrompt 注入（runRecipe 第二参数
 * 是测试钩子），因此本脚本不探测任何端口。
 *
 *   node scripts/recipe-check.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 隔离到临时 DSH_HOME：测试配方绝不写进真实的 ~/.dsh/comfy-studio/recipes。
// 必须在 import 之前设置，recipes.js 的 STATE_DIR 是在模块加载时算出来的。
const SANDBOX = join(tmpdir(), `dsh-recipe-check-${process.pid}`);
process.env.DSH_HOME = SANDBOX;
console.log('临时 DSH_HOME：' + SANDBOX);

const { loadRecipes, saveRecipe, saveRecipeUi, runRecipe, deleteRecipe, recipeId, RECIPES_DIR, OUTPUTS_DIR } = await import('../recipes.js');
const { deriveUi, normalizeUi } = await import('../recipe-ui.js');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const IMAGE_RECIPE = {
  kind: 'image',
  name: 't',
  workflow: { 1: { class_type: 'SaveImage', inputs: { filename_prefix: 'x' } } },
  bind: {},
  output: { type: 'image' },
};

/** 只实现 runRecipe 用到的那几个方法；object_info 默认失败（= 离线，跳过 schema 校验）。 */
function fakeClient({ bytes = Buffer.from('fake-bytes'), objectInfo } = {}) {
  const seen = { submitted: undefined, views: [] };
  return {
    seen,
    async objectInfo() {
      if (typeof objectInfo === 'function') return objectInfo();
      throw new Error('object_info 不可用（测试默认离线）');
    },
    async submit(workflow) {
      seen.submitted = workflow;
      return { promptId: 'task-abc', number: 1 };
    },
    async view(query) {
      seen.views.push(query);
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      };
    },
  };
}

/** 假 waitForPrompt：记下 timeoutMs，直接给一份成功产物。 */
function captureWaiter(files) {
  const seen = { timeoutMs: undefined, calls: 0 };
  seen.wait = async (_client, _taskId, options) => {
    seen.calls += 1;
    seen.timeoutMs = options?.timeoutMs;
    return { status: 'success', files, entry: undefined };
  };
  return seen;
}

const OK_FILES_IMAGE = [{ filename: 'out.png', subfolder: '', type: 'output' }];

/** 跑一遍完整 runRecipe，返回四字段 + 捕获到的注入。 */
async function runWith({ kind = 'image', filename = 'out.png', bytes = Buffer.from('png-bytes'), input = {}, objectInfo } = {}) {
  const client = fakeClient({ bytes, objectInfo });
  const waiter = captureWaiter([{ filename, subfolder: '', type: 'output' }]);
  const recipe = {
    kind,
    name: `contract-${kind}`,
    workflow: { 1: { class_type: kind === 'video' ? 'VHS_VideoCombine' : 'SaveImage', inputs: {} } },
    bind: {},
    output: { type: kind },
  };
  const result = await runRecipe({ recipe, ...input }, { client, waitForPrompt: waiter.wait });
  return { result, waiter, client, recipe };
}

console.log('\n[1] 空库');
await check('loadRecipes() 返回数组', () => {
  const items = loadRecipes();
  assert.ok(Array.isArray(items), '不是数组');
  assert.equal(items.length, 0, '空库应返回 0 条，实际 ' + items.length);
  assert.ok(Array.isArray(items.errors), '返回值上应挂 errors 数组');
  assert.equal(items.errors.length, 0);
});

console.log('\n[2] 保存与 round-trip');
let savedId;
await check('saveRecipe 落盘到 recipes/image/<id>.json 且内容可 round-trip', () => {
  const saved = saveRecipe(IMAGE_RECIPE);
  savedId = saved.id;
  const file = join(RECIPES_DIR, 'image', saved.id + '.json');
  assert.equal(saved.path, file, 'path 应指向 ' + file);
  assert.ok(existsSync(file), '文件不存在：' + file);
  const back = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(back.id, saved.id);
  assert.equal(back.kind, 'image');
  assert.equal(back.name, 't');
  assert.deepEqual(back.workflow, IMAGE_RECIPE.workflow);
  assert.deepEqual(back.bind, {});
  assert.equal(back.output.type, 'image');
  assert.ok(typeof back.updatedAt === 'string' && back.updatedAt.length > 0, '缺少 updatedAt');
});

await check('id = sha256(kind + ":" + name) 前 16 位', () => {
  const expected = createHash('sha256').update('image:t').digest('hex').slice(0, 16);
  assert.equal(savedId, expected);
  assert.equal(savedId.length, 16);
});

await check('loadRecipes() 读回刚保存的配方', () => {
  const items = loadRecipes();
  assert.equal(items.length, 1);
  assert.equal(items[0].id, savedId);
  assert.equal(items[0].name, 't');
  assert.equal(items[0].kind, 'image');
  assert.deepEqual(items.errors, []);
});

console.log('\n[3] kind 过滤');
await check('loadRecipes("video") 不返回该图像配方', () => {
  assert.equal(loadRecipes('video').length, 0, 'video 过滤应返回空');
  assert.equal(loadRecipes('image').length, 1, 'image 过滤应返回 1 条');
});

console.log('\n[4] 坏文件容错');
await check('坏 JSON 文件被跳过并记进 errors', () => {
  const dir = join(RECIPES_DIR, 'image');
  mkdirSync(dir, { recursive: true });
  const broken = join(dir, 'recipe-check-broken.json');
  writeFileSync(broken, '{ 这不是 JSON', 'utf8');
  const items = loadRecipes();
  assert.equal(items.length, 1, '好配方应仍在，实际 ' + items.length);
  assert.equal(items.errors.length, 1, '应报 1 个坏文件，实际 ' + items.errors.length);
  assert.ok(String(items.errors[0]).includes('recipe-check-broken'), 'errors 应点名文件：' + items.errors[0]);
});

console.log('\n[5] bind 契约');
await check('bind 指向不存在的节点时抛错并点名该 id', async () => {
  const recipe = {
    id: 'bind-missing',
    kind: 'image',
    name: 'bind-missing',
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    bind: { width: '99.width' },
    output: { type: 'image' },
  };
  await assert.rejects(
    () => runRecipe({ recipe, width: 512 }),
    (error) => {
      assert.ok(String(error.message).includes('99'), '错误信息应点名节点 99：' + error.message);
      return true;
    },
  );
});

console.log('\n[6] runRecipe 四字段契约（fake client，不联网）');
await check('图像配方：taskId / filePath / sha256 / playbackUrl 自洽', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const { result } = await runWith({ kind: 'image', filename: 'out.png', bytes });
  assert.equal(result.taskId, 'task-abc');
  assert.equal(result.filePath, join(OUTPUTS_DIR, 'images', 'task-abc.png'), '图像产物应落 outputs/images');
  assert.deepEqual(readFileSync(result.filePath), bytes, '落盘字节应等于 /view 取回的字节');
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'), 'sha256 应是实际写出字节的哈希');
  assert.equal(result.playbackUrl, '/api/comfy-studio/output?id=task-abc', 'playbackUrl 必须精确等于该路由');
  assert.ok(Array.isArray(result.warnings), 'runRecipe 应返回 warnings 数组');
});

await check('视频配方：产物落 outputs/videos，扩展名跟随 /view 文件名', async () => {
  const bytes = Buffer.from('1a45dfa3a34286810142f781', 'hex');
  const { result } = await runWith({ kind: 'video', filename: 'clip.webm', bytes });
  assert.equal(result.filePath, join(OUTPUTS_DIR, 'videos', 'task-abc.webm'), '视频产物应落 outputs/videos');
  assert.deepEqual(readFileSync(result.filePath), bytes);
  assert.equal(result.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(result.playbackUrl, '/api/comfy-studio/output?id=task-abc');
});

await check('任务失败（timeout）时不返回半成品', async () => {
  const client = fakeClient();
  const waiter = { wait: async () => ({ status: 'timeout', files: [], entry: undefined }) };
  await assert.rejects(
    () => runRecipe({ recipe: { ...IMAGE_RECIPE, name: 'timeout-case' } }, { client, waitForPrompt: waiter.wait }),
    (error) => {
      assert.ok(String(error.message).includes('task-abc'), '超时错误应带 taskId：' + error.message);
      assert.equal(error.status, 504);
      return true;
    },
  );
});

console.log('\n[7] 超时默认值（C1：默认值曾被 /60 压成 10s / 30s）');
await check('图像默认 600 秒', async () => {
  const { waiter } = await runWith({ kind: 'image', filename: 'out.png' });
  assert.equal(waiter.timeoutMs, 600_000, '图像默认超时应为 600000ms，实际 ' + waiter.timeoutMs);
});

await check('视频默认 1800 秒', async () => {
  const { waiter } = await runWith({ kind: 'video', filename: 'clip.mp4' });
  assert.equal(waiter.timeoutMs, 1_800_000, '视频默认超时应为 1800000ms，实际 ' + waiter.timeoutMs);
});

await check('显式 wait_seconds 原样生效（1–4 秒不被抬到 5 秒）', async () => {
  const { waiter } = await runWith({ kind: 'image', filename: 'out.png', input: { wait_seconds: 3 } });
  assert.equal(waiter.timeoutMs, 3000, '3 秒应得 3000ms，实际 ' + waiter.timeoutMs);
});

await check('wait_seconds 非正数时抛错而不是静默兜底', async () => {
  const client = fakeClient();
  const waiter = captureWaiter(OK_FILES_IMAGE);
  for (const bad of [0, -5, 'abc']) {
    await assert.rejects(
      () => runRecipe({ recipe: { ...IMAGE_RECIPE, name: 'bad-wait' }, wait_seconds: bad }, { client, waitForPrompt: waiter.wait }),
      (error) => String(error.message).includes('wait_seconds'),
      'wait_seconds=' + String(bad) + ' 应被拒绝',
    );
  }
});

console.log('\n[8] bind 的 schema 校验与类型转换（I1）');
const KSAMPLER_INFO = {
  KSampler: {
    input: {
      required: { steps: ['INT', { default: 20, min: 1, max: 10000 }], cfg: ['FLOAT', { default: 8 }] },
      optional: {},
    },
    output: ['LATENT'],
    output_name: ['LATENT'],
  },
};
const KSAMPLER_RECIPE = {
  kind: 'image',
  name: 'ksampler',
  workflow: { 2: { class_type: 'KSampler', inputs: { steps: 20, cfg: 8 } } },
  bind: {},
  output: { type: 'image' },
};

await check('输入名打错（节点对、输入错）→ 抛错并点名 nodeId.inputName', async () => {
  const client = fakeClient({ objectInfo: () => KSAMPLER_INFO });
  const waiter = captureWaiter(OK_FILES_IMAGE);
  const recipe = { ...KSAMPLER_RECIPE, bind: { stpes: '2.stpes' } };
  await assert.rejects(
    () => runRecipe({ recipe, stpes: 33 }, { client, waitForPrompt: waiter.wait }),
    (error) => {
      assert.ok(String(error.message).includes('2.stpes'), '错误应点名 2.stpes：' + error.message);
      assert.ok(String(error.message).includes('steps'), '错误应给出可用输入名：' + error.message);
      return true;
    },
  );
});

await check('字符串 "33" 写进 INT 输入时按 schema 转成数字', async () => {
  const client = fakeClient({ objectInfo: () => KSAMPLER_INFO });
  const waiter = captureWaiter(OK_FILES_IMAGE);
  const recipe = { ...KSAMPLER_RECIPE, bind: { steps: '2.steps' } };
  const result = await runRecipe({ recipe, steps: '33' }, { client, waitForPrompt: waiter.wait });
  assert.equal(client.seen.submitted['2'].inputs.steps, 33, '提交的工作流里应是数字 33');
  assert.equal(typeof client.seen.submitted['2'].inputs.steps, 'number');
  assert.ok(Array.isArray(result.warnings));
});

await check('runRecipe 把 validateWorkflow 的 warnings 带出来', async () => {
  const client = fakeClient({ objectInfo: () => KSAMPLER_INFO });
  const waiter = captureWaiter(OK_FILES_IMAGE);
  const recipe = { ...KSAMPLER_RECIPE, workflow: { 2: { class_type: 'KSampler', inputs: { steps: 20, cfg: 8, bogus_input: 1 } } } };
  const result = await runRecipe({ recipe }, { client, waitForPrompt: waiter.wait });
  assert.ok(result.warnings.some((line) => String(line).includes('bogus_input')), 'warnings 应提到 bogus_input：' + JSON.stringify(result.warnings));
});

console.log('\n[9] 内联配方 bind 修剪 / 保留名 / id 派生（M4 M5 M6）');
await check('内联配方的 bind 目标也会 trim', async () => {
  const client = fakeClient({ objectInfo: () => KSAMPLER_INFO });
  const waiter = captureWaiter(OK_FILES_IMAGE);
  const recipe = { ...KSAMPLER_RECIPE, bind: { steps: '  2.steps  ' } };
  await runRecipe({ recipe, steps: 5 }, { client, waitForPrompt: waiter.wait });
  assert.equal(client.seen.submitted['2'].inputs.steps, 5, 'bind 里的前后空格应被忽略');
});

await check('保留参数名 recipe / wait_seconds 被拒绝', () => {
  for (const reserved of ['recipe', 'wait_seconds']) {
    assert.throws(
      () =>
        saveRecipe({
          kind: 'image',
          name: 'reserved-' + reserved,
          workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
          bind: { [reserved]: '1.width' },
          output: { type: 'image' },
        }),
      (error) => String(error.message).includes(reserved),
      'bind 参数名 ' + reserved + ' 应被拒绝',
    );
  }
});

await check('调用方给的 recipe.id 被忽略，始终按 kind:name 派生', () => {
  const saved = saveRecipe({
    id: 'caller-chosen-id',
    kind: 'image',
    name: 'derive-id',
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    bind: {},
    output: { type: 'image' },
  });
  assert.equal(saved.id, recipeId('image', 'derive-id'), 'id 应恒等于 sha256(kind:name) 前 16 位');
  assert.equal(existsSync(join(RECIPES_DIR, 'image', 'caller-chosen-id.json')), false, '不该按调用方的 id 落盘');
});

console.log('\n[10] 目录派生 kind / id（M7）');
await check('文件内容与目录不一致时按目录+文件名处理，并进 errors', () => {
  const dir = join(RECIPES_DIR, 'video');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'm7-mismatch.json');
  writeFileSync(
    file,
    JSON.stringify({
      id: 'other-id',
      kind: 'image',
      name: 'mismatch',
      workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
      bind: {},
      output: { type: 'video' },
    }),
    'utf8',
  );
  try {
    const items = loadRecipes('video');
    const item = items.find((entry) => entry.id === 'm7-mismatch');
    assert.ok(item, '应按文件名列为 m7-mismatch，实际：' + items.map((entry) => entry.id).join(', '));
    assert.equal(item.kind, 'video', 'kind 应跟随目录');
    assert.ok(items.errors.some((line) => String(line).includes('m7-mismatch')), '不一致应进 errors：' + items.errors.join(' | '));
    const removed = deleteRecipe('m7-mismatch');
    assert.equal(removed.kind, 'video', 'deleteRecipe 应按目录找到它（以前这里 404）');
  } finally {
    try {
      unlinkSync(file);
    } catch {
      /* 已删除 */
    }
  }
});

console.log('\n[11] 原子落盘（I3）');
await check('取回失败时不留半截产物、也不留 .tmp', async () => {
  const failing = {
    async objectInfo() {
      throw new Error('offline');
    },
    async submit() {
      return { promptId: 'task-fail', number: 1 };
    },
    async view() {
      return { ok: false, status: 500, async arrayBuffer() { return new ArrayBuffer(0); } };
    },
  };
  const waiter = captureWaiter([{ filename: 'out.png', subfolder: '', type: 'output' }]);
  await assert.rejects(() => runRecipe({ recipe: { ...IMAGE_RECIPE, name: 'atomic-fail' } }, { client: failing, waitForPrompt: waiter.wait }));
  const dir = join(OUTPUTS_DIR, 'images');
  assert.equal(existsSync(join(dir, 'task-fail.png')), false, '失败路径不该留下最终文件');
  const leftovers = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.tmp')) : [];
  assert.deepEqual(leftovers, [], '失败后不该留下 .tmp：' + leftovers.join(', '));
});

await check('成功落盘后目录里没有残留 .tmp', () => {
  const dir = join(OUTPUTS_DIR, 'images');
  const leftovers = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.tmp')) : [];
  assert.deepEqual(leftovers, []);
});

console.log('\n[12] 表单 schema 集成（Task 2：slim 列表 / saveRecipeUi / 前置校验）');

// 夹具全部写在 SANDBOX（临时 DSH_HOME）里，真实配方库一个字节都不碰。
const UI_FIXTURE_ID = 'ui-save-fixture';
const UI_FIXTURE_FILE = join(RECIPES_DIR, 'image', UI_FIXTURE_ID + '.json');
const UI_FIXTURE_RECIPE = {
  id: UI_FIXTURE_ID,
  kind: 'image',
  name: 'ui-save-fixture',
  label: '表单保存夹具',
  workflow: {
    1: { class_type: 'SaveImage', inputs: { filename_prefix: 'x' } },
    2: { class_type: 'KSampler', inputs: { steps: 20, cfg: 8 } },
  },
  bind: { steps: '2.steps' },
  params: { prompt: '一个红色方块', steps: 20 },
  output: { type: 'image' },
  source: 'migrated',
  updatedAt: '2026-11-16T00:00:00.000Z',
};
const UI_V1 = {
  version: 1,
  fields: [
    { key: 'prompt', type: 'textarea', rows: 8, required: true },
    { key: 'steps', type: 'int', min: 1, max: 100 },
  ],
};
const UI_V2 = { version: 1, fields: [{ key: 'prompt', type: 'textarea', rows: 4, required: true }] };
const sha256 = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

await check('saveRecipeUi 只改 ui 段：workflow / params 的 SHA256 不变，其余字节原样', () => {
  mkdirSync(join(RECIPES_DIR, 'image'), { recursive: true });
  writeFileSync(UI_FIXTURE_FILE, JSON.stringify(UI_FIXTURE_RECIPE, null, 2), 'utf8');
  const before = readFileSync(UI_FIXTURE_FILE, 'utf8');
  const beforeData = JSON.parse(before);
  const workflowHash = sha256(beforeData.workflow);
  const paramsHash = sha256(beforeData.params);

  const saved = saveRecipeUi(UI_FIXTURE_ID, UI_V1);
  assert.deepEqual(saved, { saved: true, id: UI_FIXTURE_ID }, 'saveRecipeUi 应返回 {saved:true, id}');

  const after = readFileSync(UI_FIXTURE_FILE, 'utf8');
  const afterData = JSON.parse(after);
  assert.equal(sha256(afterData.workflow), workflowHash, 'workflow 的 SHA256 变了');
  assert.equal(sha256(afterData.params), paramsHash, 'params 的 SHA256 变了');
  assert.deepEqual(afterData.bind, beforeData.bind, 'bind 不该被改');
  assert.deepEqual(afterData.ui, normalizeUi(UI_V1), 'ui 应是 normalizeUi 之后的内容');

  // 字节级证明：原文只多出「, + "ui": {...}」这一段，其余逐字节相同。
  const body = JSON.stringify(normalizeUi(UI_V1), null, 2).replace(/\n/g, '\n  ');
  const close = before.lastIndexOf('}');
  let at = close;
  while (at > 0 && /\s/.test(before[at - 1])) at -= 1;
  assert.equal(
    after,
    before.slice(0, at) + ',\n  "ui": ' + body + before.slice(at),
    '除 ui 段之外出现了别的字节改动',
  );

  // 再存一次：只替换 ui 段本身，前后缀与 workflow / params 仍逐字节不变。
  saveRecipeUi(UI_FIXTURE_ID, UI_V2);
  const second = readFileSync(UI_FIXTURE_FILE, 'utf8');
  const secondData = JSON.parse(second);
  assert.deepEqual(secondData.ui, normalizeUi(UI_V2), '第二次保存应替换 ui');
  assert.equal(sha256(secondData.workflow), workflowHash, '第二次保存后 workflow 的 SHA256 变了');
  assert.equal(sha256(secondData.params), paramsHash, '第二次保存后 params 的 SHA256 变了');
  assert.equal(second.match(/"ui"/g).length, 1, 'ui 段应被替换而不是重复追加');
  const leftovers = readdirSync(join(RECIPES_DIR, 'image')).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], '不该留下 .tmp：' + leftovers.join(', '));
});

await check('saveRecipeUi 对未知 id 抛 404、对非法 ui 抛 400 且不动文件', () => {
  const before = readFileSync(UI_FIXTURE_FILE, 'utf8');
  assert.throws(
    () => saveRecipeUi('no-such-recipe', UI_V1),
    (error) => error.status === 404 && String(error.message).includes('no-such-recipe'),
  );
  assert.throws(
    () => saveRecipeUi(UI_FIXTURE_ID, { fields: [{ key: 'x', type: 'color' }] }),
    (error) => error.status === 400 && String(error.message).includes('type'),
  );
  assert.equal(readFileSync(UI_FIXTURE_FILE, 'utf8'), before, '非法 ui 不该改动文件');
});

await check('loadRecipes({slim:true}) 每项都不含 workflow，且 ui 一定在', () => {
  const items = loadRecipes({ slim: true });
  assert.ok(items.length > 0, 'slim 列表不该为空');
  for (const item of items) {
    assert.equal(Object.hasOwn(item, 'workflow'), false, item.id + ' 不该带 workflow');
    assert.ok(item.ui && item.ui.version === 1 && Array.isArray(item.ui.fields), item.id + ' 缺 ui');
    for (const key of ['id', 'kind', 'name', 'bind', 'output']) {
      assert.ok(Object.hasOwn(item, key), item.id + ' 缺 ' + key);
    }
  }
  assert.ok(Array.isArray(items.errors), 'slim 返回值上仍应挂 errors 数组');
});

await check('loadRecipes() 仍带 workflow，缺 ui 的配方在内存里补 deriveUi 结果', () => {
  const deriveId = 'ui-derive-fixture';
  const deriveFile = join(RECIPES_DIR, 'image', deriveId + '.json');
  writeFileSync(
    deriveFile,
    JSON.stringify(
      {
        id: deriveId,
        kind: 'image',
        name: 'ui-derive-fixture',
        workflow: { 1: { class_type: 'SaveImage', inputs: { filename_prefix: 'x' } } },
        bind: {},
        params: { prompt: '默认提示词' },
        output: { type: 'image' },
      },
      null,
      2,
    ),
    'utf8',
  );
  const items = loadRecipes('image');
  const item = items.find((entry) => entry.id === deriveId);
  assert.ok(item, '读不到夹具 ' + deriveId);
  assert.ok(item.workflow && typeof item.workflow === 'object', '非 slim 必须仍带 workflow');
  assert.deepEqual(item.ui, deriveUi(item), '缺 ui 时应补 deriveUi(recipe)');
  assert.ok(item.ui.fields.some((field) => field.key === 'prompt' && field.required === true), '推导结果应含必填 prompt');
});

await check('越界参数在 runRecipe 建连之前被拒，假 client 记录 0 次调用', async () => {
  let calls = 0;
  const tripwire = new Proxy(
    {},
    {
      get() {
        return async () => {
          calls += 1;
          throw new Error('NETWORK_TOUCHED');
        };
      },
    },
  );
  const recipe = { ...IMAGE_RECIPE, name: 'ui-range', bind: { width: '1.width' } };
  await assert.rejects(
    () => runRecipe({ recipe, width: 4096 }, { client: tripwire }),
    (error) => {
      assert.ok(!String(error.message).includes('NETWORK_TOUCHED'), 'ui 校验走到了网络上：' + error.message);
      assert.ok(String(error.message).includes('2048'), '错误信息应带上限 2048：' + error.message);
      assert.equal(error.status, 400, '应是 ComfyError(400) 风格');
      return true;
    },
  );
  assert.equal(calls, 0, 'ui 校验失败时不该有任何 HTTP 调用，实际 ' + calls);
});

await check('缺省参数用配方默认值补齐，必填 prompt 不会误报；显式空 prompt 才拒绝', async () => {
  const client = fakeClient();
  const waiter = captureWaiter(OK_FILES_IMAGE);
  const recipe = {
    kind: 'image',
    name: 'ui-defaults',
    workflow: { 1: { class_type: 'SaveImage', inputs: {} } },
    bind: {},
    params: { prompt: '默认提示词' },
    output: { type: 'image' },
  };
  const result = await runRecipe({ recipe }, { client, waitForPrompt: waiter.wait });
  assert.equal(result.taskId, 'task-abc', '缺省 prompt 不该拦住执行');
  assert.ok(client.seen.submitted, '应提交过一次工作流');
  await assert.rejects(
    () => runRecipe({ recipe, prompt: '   ' }, { client, waitForPrompt: waiter.wait }),
    (error) => {
      assert.ok(String(error.message).includes('必填字段「画面描述」'), '应给中文必填错误：' + error.message);
      assert.equal(error.status, 400);
      return true;
    },
  );
});

// 收尾：SANDBOX 在 %TEMP% 里，先打印再删。
console.log('\n清理临时目录：' + SANDBOX);
rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

const total = passed + failures.length;
console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过');
if (failures.length > 0) process.exitCode = 1;
