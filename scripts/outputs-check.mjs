/**
 * 产物注册表自检（Task 2）：夹具全在系统临时目录，不连 ComfyUI、不碰真实 outputs。
 * 覆盖：planned → ready 状态迁移、幂等、未 plan 的容错、按 promptId 列举、删除幂等、路径与 stem 一致。
 *
 *   node scripts/outputs-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-outputs-check-' + process.pid);
mkdirSync(ROOT, { recursive: true });
console.log('临时目录：' + ROOT);

let outputs;
try {
  outputs = await import('../outputs.js');
} catch (error) {
  console.log('FAIL 无法加载 ../outputs.js：' + error.message);
  process.exit(1);
}
const { planOutputs, finalizeOutput, listOutputs, dropOutputs, outputFilePath } = outputs;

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

const PID = '11111111-1111-4111-8111-111111111111';
const PLAN = [
  { nodeId: '9', index: 0, kind: 'image' },
  { nodeId: '9', index: 1, kind: 'image' },
  { nodeId: '12', index: 0, kind: 'video' },
];

check('planOutputs 为每个槽位写 planned 侧车', () => {
  const slots = planOutputs(ROOT, PID, PLAN, { source: 'recipe', recipe: 'krea2-turbo' });
  assert.equal(slots.length, 3);
  const meta = JSON.parse(readFileSync(join(ROOT, 'outputs', '.meta', PID + '__s9-0.json'), 'utf8'));
  assert.equal(meta.v, 2);
  assert.equal(meta.promptId, PID);
  assert.equal(meta.nodeId, '9');
  assert.deepEqual(meta.slot, { index: 0, mid: false });
  assert.equal(meta.state, 'planned');
  assert.equal(meta.source, 'recipe');
  assert.equal(meta.recipe, 'krea2-turbo');
  assert.equal(meta.kind, 'image');
});

check('outputFilePath 与 stem 一致，落 images/videos 两个目录', () => {
  assert.equal(outputFilePath(ROOT, PID, '9', 0, 'png'), join(ROOT, 'outputs', 'images', PID + '__s9-0.png'));
  assert.equal(outputFilePath(ROOT, PID, '12', 0, 'mp4'), join(ROOT, 'outputs', 'videos', PID + '__s12-0.mp4'));
});

check('finalizeOutput 把 planned 转 ready 并写 bytes/sha256', () => {
  const file = outputFilePath(ROOT, PID, '9', 0, 'png');
  mkdirSync(join(ROOT, 'outputs', 'images'), { recursive: true });
  writeFileSync(file, 'fakepng-bytes', 'utf8');
  const meta = finalizeOutput(ROOT, PID, { nodeId: '9', index: 0, kind: 'image' }, { file });
  assert.equal(meta.state, 'ready');
  assert.equal(meta.ext, 'png');
  assert.ok(meta.bytes > 0);
  assert.match(meta.sha256, /^[0-9a-f]{64}$/);
  assert.ok(typeof meta.completedAt === 'string' && meta.completedAt !== '');
});

check('planOutputs 幂等：不把 ready 退回 planned', () => {
  planOutputs(ROOT, PID, PLAN, { source: 'recipe' });
  const meta = JSON.parse(readFileSync(join(ROOT, 'outputs', '.meta', PID + '__s9-0.json'), 'utf8'));
  assert.equal(meta.state, 'ready');
});

check('finalizeOutput 对未 plan 的槽位容错（直接建 ready）', () => {
  const file = outputFilePath(ROOT, PID, '12', 0, 'mp4');
  mkdirSync(join(ROOT, 'outputs', 'videos'), { recursive: true });
  writeFileSync(file, 'fakevideo', 'utf8');
  const meta = finalizeOutput(ROOT, PID, { nodeId: '12', index: 0, kind: 'video' }, { file });
  assert.equal(meta.state, 'ready');
  assert.equal(meta.kind, 'video');
});

check('listOutputs 只列该 promptId，按 nodeId/index 排序', () => {
  const list = listOutputs(ROOT, PID);
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((m) => m.nodeId + ':' + m.slot.index), ['12:0', '9:0', '9:1']);
});

check('listOutputs 对不存在的 promptId 回空数组', () => {
  assert.deepEqual(listOutputs(ROOT, '22222222-2222-4222-8222-222222222222'), []);
});

check('dropOutputs 删侧车并报告 missing', () => {
  const result = dropOutputs(ROOT, PID, [PID + '__s9-0', PID + '__s9-1', PID + '__s9-9']);
  assert.deepEqual(result.removed.sort(), [PID + '__s9-0', PID + '__s9-1']);
  assert.deepEqual(result.missing, [PID + '__s9-9']);
  assert.deepEqual(listOutputs(ROOT, PID).map((m) => m.nodeId + ':' + m.slot.index), ['12:0']);
});

check('dropOutputs 幂等：再删一次只报 missing', () => {
  const again = dropOutputs(ROOT, PID, [PID + '__s9-0']);
  assert.deepEqual(again.removed, []);
  assert.deepEqual(again.missing, [PID + '__s9-0']);
});

check('侧车损坏不影响 listOutputs（跳过而不抛）', () => {
  writeFileSync(join(ROOT, 'outputs', '.meta', 'broken__s1-0.json'), '{not json', 'utf8');
  const list = listOutputs(ROOT, PID);
  assert.equal(list.length, 1);
});

check('promptIdsWithOutputs 收集去重的 promptId（剪枝保护用）', () => {
  const set = outputs.promptIdsWithOutputs(ROOT);
  assert.deepEqual([...set], [PID]);
  assert.deepEqual([...(outputs.promptIdsWithOutputs(join(ROOT, 'nope')) ?? [])], []);
});

check('E1：outputFilePath 的 mid 是显式参数（不是 arguments 猜的）', () => {
  assert.equal(outputFilePath(ROOT, PID, '9', 0, 'mp4', true), join(ROOT, 'outputs', 'videos', PID + '__s9-0.mid.mp4'));
  assert.equal(outputFilePath(ROOT, PID, '9', 0, 'mp4', false), join(ROOT, 'outputs', 'videos', PID + '__s9-0.mp4'));
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
rmSync(ROOT, { recursive: true, force: true });
if (failures.length > 0) {
  console.log('失败：');
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');