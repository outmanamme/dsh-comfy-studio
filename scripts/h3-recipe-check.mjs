/**
 * H3 视频配方自检：不需要运行的 ComfyUI。
 * 覆盖 framesFor 的四点换算、quality768 配方与出厂模板的键集合相等、
 * 非法 preset 报错列出允许值、362 帧 / 15 秒上限的拒绝文本三项数字齐全，
 * 以及 5 份 h3-* 配方能被 loadRecipes() 读出来。
 *
 * 这里**不**重定向 DSH_HOME：配方与迁移后的模板都在真实的
 * ~/.dsh/comfy-studio 下，测试只读不写。
 *
 *   node scripts/h3-recipe-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STATE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'comfy-studio');
const H3_DIR = join(STATE, 'workflows', 'h3');
// 出厂模板的对照件：Task 9 卸载了 dsh-h3-video，原来指向
// profiles/desktop/node_modules/dsh-h3-video/workflows 的路径已经不存在。
// 这里用迁移前冻结的同一批字节（scripts/fixtures/h3-shipped/），断言仍然成立：
// 迁移目录里的模板一旦被改动，这条就会红。
const SHIPPED = fileURLToPath(new URL('./fixtures/h3-shipped/', import.meta.url));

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

console.log('模板目录：' + H3_DIR);
const { framesFor, h3RecipeFor, assertDuration, h3Validate, H3_MAX_FRAMES, H3_MAX_SECONDS, H3_PRESETS, H3_TEMPLATES_DIR } =
  await import('../recipe-h3.js');
const { loadRecipes } = await import('../recipes.js');

console.log('\n[1] framesFor 换算');
await check('framesFor(5) === 124', () => assert.equal(framesFor(5), 124));
// 任务简报给的 1 秒 → 22 帧、10 秒 → 242 帧与权威公式不符，两处都是算错的：
//   1 秒：请求 24 帧，5+17k 网格上 22 是向下吸附、39 是向上吸附；
//         节点 tooltip 写明 "snapped up"，出厂实现 dsh-h3-video/index.js:101 也向上取，
//         所以 1 秒 → 39。
//   10 秒：242 不在网格上（(242-5)%17=16），length 的 step 是 17，ComfyUI 会拒；
//         公式给 243 = 5+17*14，出厂实现同样给 243。
// 已穷举 a + 17*round((24s-c)/17)（a,c<=20，round 取 ceil/round/floor/trunc）：
// 没有任何变体能同时满足简报那四个数，故以公式 + 网格不变式为准。
await check('framesFor(1) === 39（简报写 22 是向下吸附，与 "snapped up" 相反）', () => {
  assert.equal(framesFor(1), 39);
});
await check('framesFor(10) === 243（简报写 242 不在 5+17k 网格上）', () => {
  assert.equal(framesFor(10), 243);
});
await check('1–15 秒全程落在 5+17k 网格上且单调不减', () => {
  let previous = 0;
  for (let seconds = 1; seconds <= 15; seconds += 0.25) {
    const frames = framesFor(seconds);
    assert.equal((frames - 5) % 17, 0, seconds + ' 秒 → ' + frames + ' 帧不在网格上');
    assert.ok(frames >= previous, seconds + ' 秒的帧数回退了');
    assert.ok(frames >= 22, seconds + ' 秒 → ' + frames + ' 帧低于最小网格点');
    previous = frames;
  }
});
await check('framesFor(15) === 362（= H3_MAX_FRAMES，正好 15 秒）', () => {
  assert.equal(framesFor(15), 362);
  assert.equal(H3_MAX_FRAMES, 362);
  assert.equal(H3_MAX_SECONDS, 15);
});
// Minor（Task 9）：docstring 与常量必须和实现对得上，否则下一个读者会按注释写错。
const H3_SRC = readFileSync(new URL('../recipe-h3.js', import.meta.url), 'utf8');
await check('framesFor docstring 写的是 10 秒 → 243（不是 242）', () => {
  assert.ok(/10 秒 → 243/.test(H3_SRC), 'docstring 里没有「10 秒 → 243」');
  assert.equal(/10 秒 → 242/.test(H3_SRC), false, 'docstring 还写着 242');
});
await check('H3_MIN_FRAMES 未使用的下限常量已删除且注释不再自相矛盾', () => {
  assert.equal(/H3_MIN_FRAMES/.test(H3_SRC), false, 'H3_MIN_FRAMES 仍在（定义但没人用）');
  assert.equal(/低于它的时长会被网格吸附上来，不拒/.test(H3_SRC), false, '矛盾的注释还在');
  // 1 秒合法：39 帧，低于 124 也照样接受 —— 这正是「有下限但不拒」说法不成立的原因。
  assert.deepEqual(assertDuration(1), { seconds: 1, frames: 39 });
});

console.log('\n[2] quality768 配方与出厂模板键集合相等');
await check('顶层键逐键相等（出厂 H3-Quality-768p-20steps.json）', () => {
  const shipped = JSON.parse(readFileSync(join(SHIPPED, 'H3-Quality-768p-20steps.json'), 'utf8'));
  const recipe = h3RecipeFor('quality768');
  assert.deepEqual(Object.keys(recipe.workflow).sort(), Object.keys(shipped).sort());
  assert.deepEqual(recipe.workflow, shipped);
  assert.equal(recipe.kind, 'video');
  assert.equal(recipe.output.type, 'video');
});
await check('quality768 模板落在迁移目录里', () => {
  assert.equal(H3_TEMPLATES_DIR, H3_DIR);
  assert.ok(existsSync(join(H3_DIR, 'H3-Quality-768p-20steps.json')));
});

console.log('\n[3] 非法 preset 报错并列出允许值');
await check("h3RecipeFor('bad') 抛出含全部允许值的错误", () => {
  assert.throws(
    () => h3RecipeFor('bad'),
    (error) => {
      for (const preset of H3_PRESETS) assert.ok(error.message.includes(preset), '错误里缺少 ' + preset);
      assert.ok(error.message.includes('bad'), '错误里没点名非法值');
      return /preset/.test(error.message);
    },
  );
});

console.log('\n[4] 超过 362 帧 / 15 秒的拒绝文本');
await check('15 秒本身合法（362 帧正好是训练范围上限）', () => {
  const ok = assertDuration(15);
  assert.equal(ok.frames, 362);
  assert.equal(ok.seconds, 15);
});
await check('16 秒报错，文本含 362 / framesFor(16)=396 / 15 三个数字', () => {
  assert.throws(
    () => assertDuration(16),
    (error) => {
      assert.ok(error.message.includes('362'), '缺上限帧数 362：' + error.message);
      assert.ok(error.message.includes(String(framesFor(16))), '缺实算帧数 ' + framesFor(16) + '：' + error.message);
      assert.ok(error.message.includes('15'), '缺允许最大秒数 15：' + error.message);
      return true;
    },
  );
});
await check('15.5 秒报错，文本含 362 / framesFor(15.5)=379 / 15', () => {
  assert.throws(
    () => assertDuration(15.5),
    (error) => {
      assert.ok(error.message.includes('362'));
      assert.ok(error.message.includes(String(framesFor(15.5))));
      assert.ok(error.message.includes('15'));
      return true;
    },
  );
});
await check('0 与负数被拒（下限 1 秒）', () => {
  assert.throws(() => assertDuration(0), /1/);
  assert.throws(() => assertDuration(-3), /1/);
});

console.log('\n[5] 5 份配方能通过 loadRecipes() 读出');
const WANTED = {
  'h3-turbo480': 'turbo480',
  'h3-turbo768': 'turbo768',
  'h3-quality480': 'quality480',
  'h3-quality768': 'quality768',
  'h3-reference': 'reference',
};
await check('video 目录里 5 个 id 齐全，kind=video、output=video', () => {
  const items = loadRecipes('video');
  assert.deepEqual(items.errors, [], 'loadRecipes 报错：' + JSON.stringify(items.errors));
  const ids = items.map((item) => item.id);
  for (const id of Object.keys(WANTED)) assert.ok(ids.includes(id), '缺少配方 ' + id + '（现有：' + ids.join(', ') + '）');
  for (const item of items.filter((row) => row.id in WANTED)) {
    assert.equal(item.kind, 'video', item.id + ' 的 kind 不是 video');
    assert.equal(item.output.type, 'video', item.id + ' 的 output.type 不是 video');
    assert.equal(item.h3.preset, WANTED[item.id], item.id + ' 的 h3.preset 不对');
    assert.ok(item.bind.duration_seconds, item.id + ' 缺 duration_seconds 绑定');
    assert.ok(item.bind.prompt, item.id + ' 缺 prompt 绑定');
    assert.ok(item.bind.seed, item.id + ' 缺 seed 绑定');
  }
});
await check('每份配方的 bind 节点都在 workflow 里，且 prompt 绑到正向文本节点', () => {
  for (const preset of H3_PRESETS) {
    const recipe = h3RecipeFor(preset);
    for (const [param, target] of Object.entries(recipe.bind)) {
      const nodeId = String(target).split('.')[0];
      assert.ok(recipe.workflow[nodeId], preset + ' 的 ' + param + ' → ' + target + ' 指向不存在的节点');
    }
    const h3Node = recipe.workflow[recipe.h3.nodeId];
    assert.ok(h3Node, preset + ' 的 h3.nodeId ' + recipe.h3.nodeId + ' 不存在');
    assert.ok(String(h3Node.class_type).startsWith('MiniMaxH3'), preset + ' 的节点不是 MiniMaxH3*：' + h3Node.class_type);
    assert.equal(String(recipe.bind.duration_seconds), recipe.h3.nodeId + '.length');
  }
});
await check('reference 配方带 ref_images.ref_image_0 与 LoadImage 节点', () => {
  const recipe = h3RecipeFor('reference');
  const node = recipe.workflow[recipe.h3.nodeId];
  assert.ok(Object.hasOwn(node.inputs, 'ref_images.ref_image_0'), 'reference 节点没有 ref_images.ref_image_0');
  const link = node.inputs['ref_images.ref_image_0'];
  assert.ok(Array.isArray(link) && recipe.workflow[String(link[0])]?.class_type === 'LoadImage', 'ref 槽位不是指向 LoadImage 的链接');
});
await check('turbo 档用 8 步、quality 档 20 步，480 长边 864 / 768 长边 1344', () => {
  for (const preset of H3_PRESETS) {
    const recipe = h3RecipeFor(preset);
    const inputs = recipe.workflow[recipe.h3.nodeId].inputs;
    if (preset.includes('480') || preset === 'reference') assert.deepEqual([inputs.width, inputs.height], [864, 480], preset);
    if (preset.includes('768')) assert.deepEqual([inputs.width, inputs.height], [1344, 768], preset);
    if (preset.startsWith('turbo')) {
      const steps = Object.values(recipe.workflow).find((node) => node.class_type === 'BasicScheduler').inputs.steps;
      assert.equal(steps, 8, preset + ' 的步数不是 8');
    }
  }
});

console.log('\n[6] runRecipe 端到端（沙箱 DSH_HOME + 假客户端，不联网）');
// 在临时 DSH_HOME 里跑：模板先拷进去，配方由 installH3Recipes 现场生成，
// 这样 prepare 钩子的顺序（conformBind 之后 -> 校验之前）与 MP4 落盘都被真实代码覆盖，
// 真实的 ~/.dsh/comfy-studio/outputs 与 jobs.json 一个字节都不写。
await check('5s/10s 提交的 length 是帧数不是秒，MP4 落 outputs/videos 且 sha256 与文件一致', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, cpSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');

  const sandbox = mkdtempSync(join(tmpdir(), 'dsh-h3-check-'));
  cpSync(H3_DIR, join(sandbox, 'comfy-studio', 'workflows', 'h3'), { recursive: true });
  const child = `
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const P = ${JSON.stringify('C:/Users/xuping/.dsh/plugins/dsh-comfy-studio')};
const { installH3Recipes, h3Prepare, h3Validate, framesFor } = await import(pathToFileURL(join(P, 'recipe-h3.js')).href);
const { readRecipe, runRecipe } = await import(pathToFileURL(join(P, 'recipes.js')).href);
installH3Recipes();

let submitted;
const bytes = Buffer.from('fake-mp4-bytes');
function fakeClient() {
  return {
    async objectInfo() { throw new Error('offline'); },
    async submit(workflow) { submitted = workflow; return { promptId: 'h3check-1', number: 1 }; },
    async view() { return new Response(bytes, { status: 200, headers: { 'content-type': 'video/mp4' } }); },
  };
}
const wait = async () => ({ status: 'success', files: [{ filename: 'clip_00001_.mp4', subfolder: 'dsh-h3-video', type: 'output' }] });
const hooks = { client: fakeClient(), waitForPrompt: wait, prepare: h3Prepare, validate: h3Validate };

const ok5 = await runRecipe({ recipe: 'h3-turbo480', prompt: 'a cat', duration_seconds: 5 }, hooks);
assert.equal(submitted['5'].inputs.length, 124, '5 秒应写 124 帧，实际 ' + submitted['5'].inputs.length);
assert.equal(submitted['5'].inputs.prompt, 'a cat');
assert.ok(existsSync(ok5.filePath), '产物不存在：' + ok5.filePath);
assert.ok(/outputs.videos..+\.mp4$/.test(ok5.filePath), 'MP4 没落在 outputs/videos：' + ok5.filePath);
assert.equal(createHash('sha256').update(readFileSync(ok5.filePath)).digest('hex'), ok5.sha256);
assert.equal(ok5.playbackUrl, '/api/comfy-studio/output?id=h3check-1');
assert.equal(ok5.timeoutMs, 1800000, '视频默认超时应是 1800 秒');

const ok10 = await runRecipe({ recipe: 'h3-quality768', prompt: 'p', duration_seconds: 10 }, hooks);
assert.equal(submitted['5'].inputs.length, 243, '10 秒应写 243 帧，实际 ' + submitted['5'].inputs.length);
assert.equal(submitted['5'].inputs.width, 1344);
await runRecipe({ recipe: 'h3-turbo480', prompt: 'p', seed: 7 }, hooks);
assert.equal(submitted['7'].inputs.noise_seed, 7, 'seed 没写进 RandomNoise');
assert.equal(submitted['5'].inputs.length, 124, '没给 duration 时应沿用模板默认 124 帧');

submitted = undefined;
await assert.rejects(
  () => runRecipe({ recipe: 'h3-quality768', prompt: 'p', duration_seconds: 16 }, hooks),
  (error) => error.message.includes('362') && error.message.includes(String(framesFor(16))) && error.message.includes('15'),
);
assert.equal(submitted, undefined, '越界时不该提交任何任务');

await assert.rejects(
  () => runRecipe({ recipe: 'h3-reference', prompt: 'p', duration_seconds: 5 }, hooks),
  /reference_image/,
);
assert.equal(submitted, undefined, '缺参考图时不该提交任何任务');

// 建连之前就要炸：客户端任何一次调用都视为“摸了网络”，越界参数不该走到那一步。
const tripwire = new Proxy({}, {
  get() {
    return () => { throw new Error('NETWORK_TOUCHED'); };
  },
});
await assert.rejects(
  () => runRecipe({ recipe: 'h3-quality768', prompt: 'p', duration_seconds: 16 }, { client: tripwire, validate: h3Validate, prepare: h3Prepare }),
  (error) => error.message.includes('362') && error.message.includes(String(framesFor(16))) && error.message.includes('15'),
);
await assert.rejects(
  () => runRecipe({ recipe: 'h3-reference', prompt: 'p' }, { client: tripwire, validate: h3Validate, prepare: h3Prepare }),
  /reference_image/,
);
console.log('OFFLINE_GUARD_OK');
console.log('INTEGRATION_OK');
`;
  try {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
      env: { ...process.env, DSH_HOME: sandbox },
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.equal(run.status, 0, '子进程退出 ' + run.status + '\n' + (run.stderr || '') + (run.stdout || ''));
    assert.ok(String(run.stdout).includes('INTEGRATION_OK'), '子进程没跑完：' + run.stdout);
    assert.ok(String(run.stdout).includes('OFFLINE_GUARD_OK'), '子进程的离线守卫断言没跑到：' + run.stdout);
  } finally {
    // 只删自己刚建的临时目录：路径由 mkdtempSync 生成，前缀已核对。
    if (sandbox.startsWith(tmpdir())) rmSync(sandbox, { recursive: true, force: true });
  }
});
console.log('\n[7] 建连之前的越界拒绝（客户端一碰就报错，证明没摸网络）');
const tripwire = new Proxy({}, {
  get() {
    return () => {
      throw new Error('NETWORK_TOUCHED');
    };
  },
});
await check('16 秒在离线状态下也在建连前被拒，文本含 362/396/15', async () => {
  const { runRecipe } = await import('../recipes.js');
  await assert.rejects(
    () => runRecipe({ recipe: 'h3-quality768', duration_seconds: 16 }, { client: tripwire, validate: h3Validate }),
    (error) => {
      assert.ok(!error.message.includes('NETWORK_TOUCHED'), '越界校验走到了网络上：' + error.message);
      return error.message.includes('362') && error.message.includes(String(framesFor(16))) && error.message.includes('15');
    },
  );
});
await check('reference 档缺 reference_image 在建连前被拒', async () => {
  const { runRecipe } = await import('../recipes.js');
  await assert.rejects(
    () => runRecipe({ recipe: 'h3-reference' }, { client: tripwire, validate: h3Validate }),
    (error) => {
      assert.ok(!error.message.includes('NETWORK_TOUCHED'), '参考图校验走到了网络上：' + error.message);
      return /reference_image/.test(error.message);
    },
  );
});
await check('comfy_recipe_run 已接上 prepare 钩子（静态检查）', () => {
  const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  assert.ok(/import \{ h3Prepare, h3Validate \} from '\.\/recipe-h3\.js'/.test(index), 'index.js 没 import h3Prepare/h3Validate');
  // Task 7 起两个 provider 串成一条钩子链：H3 的钩子必须在链里，Qwen 的也必须在。
  // 原来断言的是字面量 'prepare: h3Prepare'，加了第二个 provider 后这个字面量必然消失，
  // 所以改成断言「链里含 h3Prepare/h3Validate」+「调用点确实传到 runRecipe」——比原来更严。
  assert.ok(/chainRecipeHooks\(\[h3Validate, qwenValidate\]\)/.test(index), 'validate 钩子链里没有 h3Validate');
  assert.ok(/chainRecipeHooks\(\[h3Prepare, qwenPrepare\]\)/.test(index), 'prepare 钩子链里没有 h3Prepare');
  assert.ok(/\{ validate: RECIPE_VALIDATE, prepare: RECIPE_PREPARE,/.test(index), 'comfy_recipe_run 没把钩子传进 runRecipe');
  const recipes = readFileSync(new URL('../recipes.js', import.meta.url), 'utf8');
  assert.ok(/hooks\.prepare\(\{ recipe, workflow: bound\.workflow, params: input, client \}\)/.test(recipes), 'runRecipe 没调用 hooks.prepare');
  assert.ok(/hooks\.validate\(\{ recipe, params: input \}\)/.test(recipes), 'runRecipe 没调用 hooks.validate');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('recipe-h3.js'), 'package.json files 缺 recipe-h3.js');
});

console.log('');
if (failures.length > 0) {
  console.log(failures.length + ' 项失败，' + passed + ' 项通过');
  process.exitCode = 1;
} else {
  console.log(passed + ' 项全部通过');
}
