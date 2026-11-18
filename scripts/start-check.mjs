// 真实启动链自检：先确保 ComfyUI 离线，再调用插件自己的 startService()
// 走「直启 python + 轮询等在线」这条路径，最后确认节点库可读。
// 用法：node scripts/start-check.mjs
// 前提：ComfyUI 当前未运行（否则 startService 会直接判定已在线）。

import { resolveConnection, startService, discoverBase, makeClient, requireBase } from '../comfy.js';

const config = resolveConnection();
console.log('config =', JSON.stringify(config));

const before = await discoverBase(true);
console.log('启动前在线 =', before.base ?? '离线');

if (before.base !== undefined) {
  console.log('ComfyUI 已在线，本脚本只验证离线启动路径，请先停止它再跑。');
  process.exit(0);
}

const started = Date.now();
const result = await startService(config, { waitMs: 180000 });
console.log('startService =', JSON.stringify(result));
console.log('耗时 =', ((Date.now() - started) / 1000).toFixed(1) + 's');

if (result.ok !== true) {
  console.log('FAIL 启动失败：' + (result.message ?? '未知原因'));
  process.exit(1);
}

const after = await discoverBase(true);
if (after.base === undefined) {
  console.log('FAIL 启动流程报成功，但探测仍然连不上');
  process.exit(1);
}

const client = makeClient(requireBase(after.base), after.config.apiKey);
const stats = await client.systemStats();
const info = await client.objectInfo();
const h3 = Object.keys(info).filter((name) => name.startsWith('MiniMaxH3'));
console.log('base =', after.base);
console.log('comfy =', stats?.system?.comfyui_version ?? '?');
console.log('nodes =', Object.keys(info).length, '| H3 =', h3.join(', '));

if (h3.length === 0) {
  console.log('FAIL 起来了但读不到 MiniMaxH3 节点');
  process.exit(1);
}
console.log('PASS 离线启动 → 在线 → 节点库可读');
