// 真实数据测试：用本机 dsh-h3-video 自带的 5 个真实 ComfyUI 工作流当样本，
// 验证 normalize / resolveRefs / 拓扑 / 引用完整性，并核对技能文档里写的节点与帧数公式是否与真实工作流一致。
// 不需要 ComfyUI 在线；不写任何用户目录。
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import {topoOrder, resolveRefs, normalizeWorkflow, validateWorkflow} from '../comfy.js';

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({name, error});
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const DATA_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const DIRS = [
  join(DATA_HOME, 'h3-video', 'workflows'),
  join(DATA_HOME, 'profiles', 'desktop', 'node_modules', 'dsh-h3-video', 'workflows'),
  join(import.meta.dirname, '..', 'workflows'),
];
const files = [];
for (const dir of DIRS) {
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    if (/\.json$/i.test(name)) files.push(join(dir, name));
  }
}

console.log('\n[0] 样本');
if (files.length === 0) {
  console.log('  SKIP 没找到真实工作流样本：' + DIRS.join(' / '));
  process.exit(0);
}
const samples = files.map((file) => {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return {file, name: file.split(/[\\/]/).pop(), raw};
});
for (const sample of samples) {
  const count = Object.values(sample.raw).filter((node) => node && typeof node.class_type === 'string').length;
  console.log('       ' + sample.name + '  ' + count + ' 节点');
}

console.log('\n[1] 结构完整性');
for (const sample of samples) {
  check(sample.name + ' 每个节点都有 class_type 与 inputs', () => {
    for (const [id, node] of Object.entries(sample.raw)) {
      assert.equal(typeof node.class_type, 'string', id + ' 缺 class_type');
      assert.ok(node.inputs && typeof node.inputs === 'object', id + ' 缺 inputs');
      assert.ok(!Array.isArray(node.inputs), id + ' 的 inputs 是数组');
    }
  });
}

console.log('\n[2] 引用完整性（不依赖 schema）');
for (const sample of samples) {
  check(sample.name + ' 所有连线都指向存在的节点与合法槽位', () => {
    for (const [id, node] of Object.entries(sample.raw)) {
      for (const [name, value] of Object.entries(node.inputs)) {
        if (!Array.isArray(value)) continue;
        assert.equal(value.length, 2, id + '.' + name + ' 引用长度不是 2');
        const [target, slot] = value;
        assert.ok(sample.raw[target], id + '.' + name + ' 指向不存在的节点 ' + target);
        assert.ok(Number.isInteger(slot) && slot >= 0, id + '.' + name + ' 槽位非法 ' + slot);
      }
    }
  });
}

console.log('\n[3] 拓扑与环');
for (const sample of samples) {
  check(sample.name + ' 能拓扑排序且无环', () => {
    const order = topoOrder(sample.raw);
    assert.equal(order.length, Object.keys(sample.raw).length, '拓扑结果节点数不符');
    const seen = new Set();
    for (const id of order) {
      for (const value of Object.values(sample.raw[id].inputs)) {
        if (Array.isArray(value) && value.length === 2 && sample.raw[value[0]]) {
          assert.ok(seen.has(value[0]), id + ' 在依赖 ' + value[0] + ' 之前就被排了');
        }
      }
      seen.add(id);
    }
  });
}

console.log('\n[4] normalize 与 resolveRefs 幂等');
for (const sample of samples) {
  check(sample.name + ' 二次 normalize 结果稳定', () => {
    const once = normalizeWorkflow(JSON.parse(JSON.stringify(sample.raw)), {});
    const twice = normalizeWorkflow(JSON.parse(JSON.stringify(once)), {});
    assert.deepEqual(Object.keys(twice).sort(), Object.keys(once).sort());
    for (const id of Object.keys(once)) {
      assert.equal(twice[id].class_type, once[id].class_type);
    }
  });
  check(sample.name + ' resolveRefs 后仍是两端引用', () => {
    const resolved = resolveRefs(JSON.parse(JSON.stringify(sample.raw)));
    for (const [id, node] of Object.entries(resolved)) {
      for (const [name, value] of Object.entries(node.inputs)) {
        if (!Array.isArray(value)) continue;
        assert.ok(sample.raw[value[0]], id + '.' + name + ' 被解析成了不存在的节点 ' + value[0]);
        assert.equal(typeof value[1], 'number', id + '.' + name + ' 槽位不是数字');
      }
    }
  });
}

console.log('\n[5] 校验器不误报（用真实节点名当 schema）');
for (const sample of samples) {
  check(sample.name + ' 无错误', () => {
    // 输出宽度按「被真实引用到的最大槽位」推导，否则会误判越界。
    const width = {};
    for (const node of Object.values(sample.raw)) {
      for (const value of Object.values(node.inputs)) {
        if (!Array.isArray(value) || value.length !== 2) continue;
        const source = sample.raw[value[0]];
        if (!source) continue;
        width[source.class_type] = Math.max(width[source.class_type] || 1, value[1] + 1);
      }
    }
    const schema = {};
    for (const node of Object.values(sample.raw)) {
      const required = {};
      for (const name of Object.keys(node.inputs)) required[name] = {kind: 'link', type: '*'};
      const slots = Math.max(width[node.class_type] || 1, 1);
      schema[node.class_type] = {
        input: {required, optional: {}},
        output: Array(slots).fill('*'),
        outputName: Array(slots).fill('*'),
        outputNode: false,
      };
    }
    const result = validateWorkflow(resolveRefs(JSON.parse(JSON.stringify(sample.raw))), schema);
    assert.deepEqual(result.errors, [], '误报：' + JSON.stringify(result.errors));
    assert.ok(result.ok);
  });
}

console.log('\n[6] 技能文档 vs 真实工作流');
const skillPath = join(import.meta.dirname, '..', 'skills', 'comfy-workflow', 'SKILL.md');
if (existsSync(skillPath)) {
  const skill = readFileSync(skillPath, 'utf8');
  const realClasses = new Set();
  for (const sample of samples) {
    for (const node of Object.values(sample.raw)) realClasses.add(node.class_type);
  }
  const H3_SKELETON = ['UNETLoader', 'CLIPLoader', 'VAELoader', 'MiniMaxH3ImageToVideo', 'BasicGuider', 'RandomNoise', 'KSamplerSelect', 'BasicScheduler', 'SamplerCustomAdvanced', 'VAEDecode', 'VAEDecodeAudio', 'CreateVideo', 'SaveVideo', 'LoraLoaderModelOnly'];
  check('技能文档写的 H3 骨架节点全部真实存在于样本中', () => {
    const missing = H3_SKELETON.filter((name) => !realClasses.has(name));
    assert.deepEqual(missing, [], '真实工作流里没有：' + missing.join(', '));
  });
  check('技能文档确实提到了全部 H3 骨架节点', () => {
    const absent = H3_SKELETON.filter((name) => !skill.includes(name));
    assert.deepEqual(absent, [], '文档漏写：' + absent.join(', '));
  });
  check('文档的帧数表符合 length = 5 + 17*ceil((s*24-5)/17)', () => {
    const frames = (seconds) => 5 + 17 * Math.ceil((seconds * 24 - 5) / 17);
    for (const [seconds, expected] of [[5, 124], [6, 158], [8, 192], [10, 243], [15, 362]]) {
      assert.equal(frames(seconds), expected, seconds + 's 算出 ' + frames(seconds));
      assert.ok(skill.includes(String(expected)), '文档里没写 ' + expected);
    }
  });
  check('文档给出了 15 节点骨架的节点编号 1..15', () => {
    for (let id = 1; id <= 15; id += 1) {
      assert.ok(new RegExp('\\b' + id + '\\b[^\\n]{0,40}[A-Z]').test(skill), '骨架表缺节点 ' + id);
    }
  });
} else {
  console.log('  SKIP 找不到 SKILL.md');
}

console.log('\n[7] H3 核心节点参数与真实样本一致');
const h3Sample = samples.find((sample) => Object.values(sample.raw).some((node) => node.class_type === 'MiniMaxH3ImageToVideo'));
if (h3Sample) {
  check('ImageToVideo 节点带 width/height/length/prompt', () => {
    const node = Object.values(h3Sample.raw).find((item) => item.class_type === 'MiniMaxH3ImageToVideo');
    for (const key of ['width', 'height', 'length', 'prompt']) {
      assert.ok(Object.hasOwn(node.inputs, key), '缺 ' + key);
    }
    assert.ok(Number.isInteger(node.inputs.length), 'length 不是整数');
  });
  check('CreateVideo 的 fps 与帧数公式同源（24）', () => {
    const node = Object.values(h3Sample.raw).find((item) => item.class_type === 'CreateVideo');
    assert.ok(node, '样本里没有 CreateVideo');
    assert.equal(node.inputs.fps, 24);
  });
  check('RandomNoise 用 noise_seed 而非 seed', () => {
    const node = Object.values(h3Sample.raw).find((item) => item.class_type === 'RandomNoise');
    assert.ok(node, '样本里没有 RandomNoise');
    assert.ok(Object.hasOwn(node.inputs, 'noise_seed'), '应是 noise_seed，实际键：' + Object.keys(node.inputs).join(','));
  });
}

const total = passed + failures.length;
console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过');
if (failures.length) process.exitCode = 1;
