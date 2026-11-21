/**
 * 配方运行只允许有一个收集者（C1 回归）：submitTracked 的后台链与 runRecipe 自己的
 * wait/view/write 撞车时，同一个产物会被下载两次、落两个文件（一个 v1 无侧车、一个 v2 有侧车）。
 * 离线跑，不连 ComfyUI、不写真实 state。
 *
 *   node scripts/recipe-collect-once-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-collect-once-' + process.pid);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'comfy-studio'), { recursive: true });
process.env.DSH_HOME = ROOT;
console.log('临时目录：' + ROOT);

const { runRecipe } = await import('../recipes.js');

const RECIPE = {
  id: 'collect-once',
  name: 'collect-once',
  kind: 'image',
  output: { type: 'image' },
  params: {},
  bind: {},
  ui: { version: 1, fields: [] },
  workflow: {
    '4': { class_type: 'EmptyImage', inputs: { width: 8, height: 8, batch_size: 1, color: 0 } },
    '5': { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: 'once' } },
  },
};

let viewCalls = 0;
const client = {
  async objectInfo() { throw new Error('拿不到 schema 时跳过类型校验'); },
  async submit() { return { promptId: 'target', number: 1 }; },
  async queue() { return { queue_running: [], queue_pending: [[1, 'target', {}, {}]] }; },
  async history() { return { status: { status_str: 'success', completed: true } }; },
  async outputs() {
    return {
      status: 'done',
      files: [{ nodeId: '5', key: 'images', filename: 'once_00001_.png', subfolder: '', type: 'output', kind: 'image' }],
    };
  },
  async view() {
    viewCalls += 1;
    return { ok: true, status: 200, body: {}, async arrayBuffer() { return Buffer.from('bytes'); } };
  },
};

const out = await runRecipe({ recipe: RECIPE, wait_seconds: 60 }, { client });

assert.equal(viewCalls, 1, '产物只应下载一次，实际 ' + viewCalls + ' 次（双链会下两次）');
const imagesDir = join(ROOT, 'comfy-studio', 'outputs', 'images');
const files = existsSync(imagesDir) ? readdirSync(imagesDir) : [];
assert.equal(files.length, 1, '同一任务只应落一个文件，实际：' + JSON.stringify(files));
assert.ok(files[0].includes('__s5-0'), '应是带槽位后缀的 v2 命名：' + files[0]);
assert.ok(existsSync(out.filePath), 'filePath 必须存在：' + out.filePath);
assert.match(out.filePath, /__s5-0\.png$/, 'filePath 应指向 v2 落盘文件：' + out.filePath);
assert.ok(
  existsSync(join(ROOT, 'comfy-studio', 'outputs', '.meta', 'target__s5-0.json')),
  '侧车必须写：图库要靠它回看参数',
);
assert.equal(typeof out.sha256, 'string');
assert.equal(out.sha256.length, 64);

console.log('PASS recipe-collect-once');
