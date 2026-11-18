// 真实连接自检：不经过 DSH HTTP 鉴权，直接调 Host 侧 comfy.js。
// 用法：node scripts/connect-check.mjs
import {discoverBase, makeClient, requireBase, resolveConnection} from '../comfy.js';

const config = resolveConnection();
console.log('config =', JSON.stringify({
  port: config.port,
  alternatePort: config.alternatePort,
  python: config.python,
  studioDir: config.studioDir,
}));

const found = await discoverBase(true);
const base = found?.base === undefined ? undefined : requireBase(found.base);
console.log('base =', base);
if (!base) {
  console.log('FAIL 未发现 ComfyUI（候选：' + config.candidates.join(', ') + '）');
  process.exit(1);
}

const client = makeClient(base, config.apiKey);
const stats = await client.systemStats();
const devices = Array.isArray(stats?.devices) ? stats.devices : [];
console.log('comfy =', stats?.system?.comfyui_version ?? 'unknown', '| devices =', devices
  .map((d) => `${d.name} free=${Math.round((d.vram_free ?? 0) / 1048576)}MiB/total=${Math.round((d.vram_total ?? 0) / 1048576)}MiB`)
  .join('; '));

const info = await client.objectInfo();
const classes = Object.keys(info ?? {});
const h3 = classes.filter((name) => name.startsWith('MiniMaxH3'));
console.log('nodes =', classes.length, '| H3 节点 =', h3.length ? h3.join(', ') : '(无)');

const queue = await client.queue();
console.log('queue =', JSON.stringify(queue));

const problems = [];
if (classes.length < 100) problems.push('节点库过小（' + classes.length + '），ComfyUI 可能未正常加载');
if (!h3.length) problems.push('缺少 MiniMaxH3 节点，视频模型不可用');
if (!devices.length) problems.push('system_stats 无 GPU 设备信息');

if (problems.length) {
  console.log('FAIL ' + problems.join(' / '));
  process.exit(1);
}
console.log('PASS 连接正常，视频生成模型节点可用');
