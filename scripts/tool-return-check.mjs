/**
 * 工具返回值自检：调用方要能直接拿到 id/path，不必从 message 里正则捞。
 * 不连 ComfyUI、不写真实 state（DSH_HOME 先隔离到 tmp）。
 *
 *   node scripts/tool-return-check.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-tool-return-' + process.pid);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(join(ROOT, 'comfy-studio'), { recursive: true });
process.env.DSH_HOME = ROOT;
console.log('临时目录：' + ROOT);

const { toolSet } = await import('../index.js');
const specOf = (definition) => (definition && definition.__spec ? definition.__spec : definition);
const tools = toolSet();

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

const WORKFLOW = { '1': { class_type: 'EmptyLatentImage', inputs: { width: 64, height: 64, batch_size: 1 } } };

await check('comfy_workflow_save 返回 id / name / path，且与磁盘文件名一致', async () => {
  const save = tools.find((item) => item.name === 'comfy_workflow_save');
  assert.ok(save, '工具必须存在');
  const out = await specOf(save).run({ name: 'e2e-return', workflow: WORKFLOW });
  assert.equal(out.status, 'saved');
  assert.match(String(out.id), /^wf-/, 'id 必须是 wf- 开头的库 id');
  assert.equal(out.name, 'e2e-return');
  assert.equal(basename(String(out.path)), out.id + '.json', 'path 必须指向 <id>.json');
  const onDisk = readdirSync(join(ROOT, 'comfy-studio', 'workflows')).filter((n) => n.endsWith('.json'));
  assert.ok(onDisk.includes(out.id + '.json'), '磁盘上必须有同名文件');
});

await check('comfy_workflow_save 覆盖保存时 id 不变', async () => {
  const save = tools.find((item) => item.name === 'comfy_workflow_save');
  const first = await specOf(save).run({ name: 'e2e-return-2', workflow: WORKFLOW });
  const second = await specOf(save).run({ name: 'e2e-return-2b', workflow: WORKFLOW, id: first.id });
  assert.equal(second.id, first.id);
  assert.equal(second.name, 'e2e-return-2b');
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  console.log('失败：');
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');
