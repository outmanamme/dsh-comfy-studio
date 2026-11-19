// comfy_build 的校验必须真的拦住坏图（D-07 + D-10），而不是静默通过或只给 warning。
// 关键：base 的连线必须指向**真实存在**的节点，否则「缺必填/悬空链接」之外的报错会掩盖
// 本用例的断言（计划原文用 ["9",0] 指向不存在的 9，导致 model:"1" 那条假通过）。
import { convertUiWorkflow, validateWorkflow } from '../comfy.js';

const nodes = {
  KSampler: {
    input: {
      required: {
        model: ['MODEL'], seed: ['INT', {}], steps: ['INT', {}], cfg: ['FLOAT', {}],
        sampler_name: [['euler']], scheduler: [['normal']],
        positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'],
      },
    },
    output: ['LATENT'],
  },
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [['a.safetensors']] } },
    output: ['MODEL', 'CLIP', 'VAE'],
  },
};
// 节点 9 是真实存在的 CheckpointLoader，所以 base 自身不产生任何 error。
const wf = (inputs) => ({
  1: { class_type: 'KSampler', inputs },
  9: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
});
const base = { seed: 1, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'normal', positive: ['9', 0], negative: ['9', 0], latent_image: ['9', 0] };
const errorsOf = (inputs) => (validateWorkflow(wf(inputs), nodes).errors ?? []);
const mentionsModel = (list) => list.some((e) => /model/i.test(e));

// 0) 合法图不该有 error（防止过度校验把正常工作流拒了）
const ok = errorsOf({ ...base, model: ['9', 0] });
if (ok.length !== 0) throw new Error('合法工作流被误判：' + JSON.stringify(ok));

// 1) 字符串字面值：必填的连线型输入给了 "1"，必须 error（现在只有 warning）
const r1 = errorsOf({ ...base, model: '1' });
if (!mentionsModel(r1)) throw new Error('字符串字面值 model 未被拒绝：' + JSON.stringify(r1));

// 2) 数字字面值同理
const r1b = errorsOf({ ...base, model: 1 });
if (!mentionsModel(r1b)) throw new Error('数字字面值 model 未被拒绝：' + JSON.stringify(r1b));

// 3) 链接元组元素数不是 2：["1",0,0] 必须报长度错（现在只报环形依赖）
const r2 = errorsOf({ ...base, model: ['1', 0, 0] });
if (!mentionsModel(r2)) throw new Error('三元素链接未被拒绝：' + JSON.stringify(r2));

// 4) 悬空链接：指向不存在的节点必须 error（基线已有，作为回归守卫）
const r3 = errorsOf({ ...base, model: ['404', 0] });
if (!r3.some((e) => /404/.test(e))) throw new Error('指向不存在节点的链接未被拒绝：' + JSON.stringify(r3));

// 5) 空图文案：UI 格式有 nodes 但为空 vs 根本没有 nodes 字段，两种文案要分开
const msg = (raw) => {
  try { convertUiWorkflow(raw, nodes); return ''; } catch (e) { return String(e.message ?? e); }
};
const emptyNodes = msg({ nodes: [], links: [] });
if (!emptyNodes.includes('工作流里没有节点')) throw new Error('空 nodes 文案不对：' + emptyNodes);
if (emptyNodes.includes('UI 格式')) throw new Error('空 nodes 还在说 UI 格式：' + emptyNodes);
const noField = msg({ links: [] });
if (!noField.includes('没有 nodes')) throw new Error('缺 nodes 字段的文案不对：' + noField);

// 6) 没有 schema（离线 / validate:false）：不依赖节点库的结构错误仍要拦。
// 只依赖工作流本身的两条 —— 链接元组形状、目标节点存在性 —— 不能因为「没取 nodes」就整段跳过。
const noSchema = validateWorkflow({ 1: { class_type: 'KSampler', inputs: { model: ['404', 0] } } }, undefined);
if (!(noSchema.errors ?? []).some((e) => e.includes('404'))) {
  throw new Error('无 schema 时悬空链接未被拦：' + JSON.stringify(noSchema.errors));
}
const badShape = validateWorkflow({ 1: { class_type: 'KSampler', inputs: { model: ['1', 0, 0] } } }, undefined);
if (!(badShape.errors ?? []).some((e) => /链接格式|两元素/.test(e))) {
  throw new Error('无 schema 时三元素元组未被拦：' + JSON.stringify(badShape.errors));
}
// 合法图在没有 schema 时不该被误判
const cleanNoSchema = validateWorkflow({ 1: { class_type: 'KSampler', inputs: { model: ['9', 0], seed: 1 } }, 9: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a' } } }, undefined);
if ((cleanNoSchema.errors ?? []).length !== 0) {
  throw new Error('无 schema 时合法图被误判：' + JSON.stringify(cleanNoSchema.errors));
}

console.log('PASS build-strict-check');
