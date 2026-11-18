// 统一实例自检。
// 用法：node scripts/instance-check.mjs [--live] [--keep]
//   默认：只跑离线断言（配置 → 连接解析 → 两灯 → 启动参数），不启动也不停止任何进程。
//   --live：额外跑「释放 → 直启 → 幂等」三段，会真的起停 8188 上的实例。
// 前提（仅 --live 需要）：机器上有 D:\AI\h3-video\ComfyUI 与对应 venv。

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  STATE_DIR,
  discoverBase,
  instances,
  releaseService,
  resolveConnection,
  startService,
  studioArgs,
} from '../comfy.js';
import * as comfy from '../comfy.js';

const live = process.argv.includes('--live');
const keep = process.argv.includes('--keep');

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

const show = (label, value) => console.log(label, JSON.stringify(value));

// resolveConnection() 的 STATE_DIR 是模块加载期常量，隔离只能在子进程里做：
// 真实 ~/.dsh/h3-video/connection.json 一律不碰（不改名、不复制、不留 parked 文件）。
const comfyUrl = new URL('../comfy.js', import.meta.url).href;

function resolveInTempHome(seed) {
  const home = mkdtempSync(join(tmpdir(), 'cfs-instance-check-'));
  const stateDir = join(home, 'comfy-studio');
  mkdirSync(stateDir, { recursive: true });
  try {
    seed(stateDir, join(home, 'h3-video'));
    const script = [
      'import { resolveConnection } from ' + JSON.stringify(comfyUrl) + ';',
      'try {',
      '  const config = resolveConnection();',
      '  process.stdout.write(JSON.stringify({ threw: false, config }));',
      '} catch (error) {',
      '  process.stdout.write(JSON.stringify({ threw: true, name: error.name, message: error.message }));',
      '}',
    ].join('\n');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, DSH_HOME: home, COMFY_STUDIO_BASE: '' },
    });
    if (run.status !== 0) {
      throw new Error('隔离子进程失败（status ' + String(run.status) + '）：' + String(run.stderr || '').trim());
    }
    return { result: JSON.parse(String(run.stdout)), configPath: join(stateDir, 'config.json') };
  } finally {
    try { rmSync(home, { recursive: true, force: true }); } catch { /* 临时目录残留不影响断言 */ }
  }
}

console.log('== 配置（离线）');
const config = resolveConnection();
show('config =', {
  port: config.port,
  gatewayPort: config.gatewayPort,
  studioDir: config.studioDir,
  python: config.python,
  candidates: config.candidates,
});

check('studioDir 指向统一宿主树 D:\\AI\\h3-video\\ComfyUI', () => {
  assert.equal(config.studioDir, 'D:\\AI\\h3-video\\ComfyUI');
});
check('python 指向 h3-video venv', () => {
  assert.match(String(config.python), /venv[\\/]Scripts[\\/]python\.exe$/i);
});
check('只认 8188 统一端口', () => {
  assert.equal(config.port, 8188);
  assert.equal(config.gatewayPort, 19488);
});
check('8189 不再进候选（8189 不得监听）', () => {
  assert.equal(config.alternatePort, undefined, 'alternatePort 仍被解析：' + String(config.alternatePort));
  assert.ok(!config.candidates.some((url) => url.includes(':8189')), '候选里还有 8189：' + config.candidates.join(','));
  assert.ok(!config.candidates.some((url) => url.includes(':19489')), '候选里还有 19489：' + config.candidates.join(','));
});
check('已退役的三键不再产出', () => {
  assert.equal(config.imagePort, undefined, 'imagePort 还在：' + String(config.imagePort));
  assert.equal(config.switchScript, undefined, 'switchScript 还在：' + String(config.switchScript));
  assert.equal(config.h3Flag, undefined, 'h3Flag 还在：' + String(config.h3Flag));
});
check('不依赖 ~/.dsh/h3-video/connection.json（临时目录放诱饵，真实文件不动）', () => {
  const { result } = resolveInTempHome((stateDir, h3Dir) => {
    writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
      studioDir: 'X:\\unified\\ComfyUI',
      python: 'X:\\unified\\venv\\Scripts\\python.exe',
      port: 8123,
    }), 'utf8');
    mkdirSync(h3Dir, { recursive: true });
    writeFileSync(join(h3Dir, 'connection.json'), JSON.stringify({
      worker: { port: 9999, startupTask: 'decoy-task' },
      studioDir: 'Y:\\decoy\\ComfyUI',
      python: 'Y:\\decoy\\venv\\Scripts\\python.exe',
    }), 'utf8');
  });
  assert.equal(result.threw, false, '隔离环境里解析抛错了：' + String(result.message));
  assert.equal(result.config.studioDir, 'X:\\unified\\ComfyUI', 'studioDir 被 h3 诱饵覆盖：' + String(result.config.studioDir));
  assert.equal(result.config.python, 'X:\\unified\\venv\\Scripts\\python.exe');
  assert.equal(result.config.port, 8123, '端口被 h3 诱饵覆盖：' + String(result.config.port));
});
check('缺 studioDir/python 时 resolveConnection() 抛错并指向 comfy-studio\\config.json', () => {
  const { result, configPath } = resolveInTempHome((stateDir) => {
    writeFileSync(join(stateDir, 'config.json'), JSON.stringify({ port: 8188 }), 'utf8');
  });
  assert.equal(result.threw, true, '缺 studioDir/python 时没有抛错');
  const message = String(result.message);
  // 文案里的路径是 <DATA_HOME>\comfy-studio\config.json；默认 DATA_HOME 就是 ~/.dsh。
  assert.ok(message.includes(configPath), '错误文案没指向 ' + configPath + '：' + message);
  assert.match(message, /studioDir/);
  assert.match(message, /python/);
});

console.log('\n== 单一实例（离线）');
check('video 与 image 指向同一个 8188 实例', () => {
  const lamps = instances(config);
  assert.equal(lamps.video.port, 8188);
  assert.equal(lamps.image.port, 8188);
  assert.equal(lamps.gateway.port, 19488);
});
check('视频/图像两灯的在线状态来自同一端口的同一判据', () => {
  const lamps = instances(config);
  assert.equal(lamps.image.online, lamps.video.online);
});

console.log('\n== 启动链（离线）');
check('已删除 gpu-switch / 排队令牌的实现', () => {
  assert.equal(comfy.runGpuSwitch, undefined, 'runGpuSwitch 仍在导出');
  assert.equal(comfy.videoRequestPending, undefined, 'videoRequestPending 仍在导出');
});
check('直启参数与 Global Constraints 一致', () => {
  const args = studioArgs(config);
  assert.deepEqual(args, [
    '-s', 'main.py',
    '--listen', '127.0.0.1',
    '--port', '8188',
    '--reserve-vram', '0.6',
    '--disable-auto-launch',
    '--preview-method', 'none',
    '--offline',
  ]);
  assert.ok(!args.includes('--cache-none'), '不得带 --cache-none');
  assert.ok(!args.includes('--disable-all-custom-nodes'), '不得带自定义节点白名单开关');
});
check('config.json 已写实（startupTask 退役）', () => {
  const onDisk = JSON.parse(readFileSync(join(STATE_DIR, 'config.json'), 'utf8'));
  assert.equal(onDisk.port, 8188);
  assert.equal(onDisk.gatewayPort, 19488);
  assert.equal(onDisk.studioDir, 'D:\\AI\\h3-video\\ComfyUI');
  assert.equal(onDisk.startupTask, null);
  assert.equal(onDisk.imagePort, undefined);
  assert.equal(onDisk.switchScript, undefined);
  assert.equal(onDisk.h3Flag, undefined);
});

if (!live) {
  const lampNow = instances(config);
  console.log('\n== 当前灯态（只读，不动进程）');
  show('instances =', lampNow);
  const total = passed + failures.length;
  console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过（离线断言；加 --live 才跑起停流程）');
  if (failures.length > 0) process.exitCode = 1;
  process.exit(process.exitCode ?? 0);
}

console.log('\n== 初始状态');
show('instances =', instances(config));

const before = await discoverBase(true);
console.log('探测 =', before.base ?? '离线');

console.log('\n== 释放统一实例（按端口主人 + 启动器父进程杀树）');
const released = releaseService(config);
show('release =', released);
if (!released.ok) {
  console.log('FAIL 释放后端口仍被占用：' + released.remaining.join('、'));
  process.exit(1);
}

console.log('\n== 重新启动（探活复用 → 直启 → 轮询）');
const started = await startService(config, { waitMs: 180_000 });
show('start =', started);
if (started.ok !== true) {
  console.log('FAIL 启动失败');
  process.exit(1);
}

console.log('\n== 幂等：再启动一次应直接复用，不重复起进程');
const again = await startService(config, { waitMs: 30_000 });
show('start#2 =', again);
if (again.via !== 'existing') {
  console.log('FAIL 第二次启动没有走 existing（实际 ' + again.via + '），可能重复起进程');
  process.exit(1);
}

const finalLamps = instances(config);
show('\ninstances =', finalLamps);
if (!finalLamps.video.online) {
  console.log('FAIL 启动后统一实例端口不在线');
  process.exit(1);
}
if (finalLamps.video.port !== 8188 || finalLamps.image.port !== 8188) {
  console.log('FAIL 两灯没有都指向 8188');
  process.exit(1);
}

if (!keep) {
  console.log('\n== 清理：停掉统一实例');
  show('release =', releaseService(config));
}

console.log('\nPASS 配置 / 释放 / 直启 / 幂等 全部成立');
