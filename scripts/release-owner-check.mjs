// comfy_release 的所有权判定：started.json 的 pid 以前只校验端口就杀整棵树，
// pid 被系统复用就会误杀无关进程（D-06）。命令行不是 main.py 时必须拒绝并点名。
// 只调用 releaseTargets（纯名单计算），绝不调用 releaseService —— 它真的会 kill。
import { ownedPid, releaseTargets } from '../comfy.js';

// 1) 合法实例
const ok = ownedPid({ pid: 1234, commandLine: 'python main.py --port 8188', port: 8188, expectedPort: 8188, requireMainPy: true });
if (ok.owned !== true) throw new Error('合法实例应判 owned：' + JSON.stringify(ok));

// 2) 命令行不是 main.py
const bad = ownedPid({ pid: 4321, commandLine: 'node server.js --port 8188', port: 8188, expectedPort: 8188, requireMainPy: true });
if (bad.owned !== false) throw new Error('非 main.py 进程不得判 owned');
if (!String(bad.reason).includes('main.py')) throw new Error('拒绝理由要点名 main.py：' + JSON.stringify(bad));

// 3) 读不到命令行：宁可拒绝，不能因为端口对就杀
const blind = ownedPid({ pid: 555, commandLine: undefined, port: 8188, expectedPort: 8188, requireMainPy: true });
if (blind.owned !== false) throw new Error('读不到命令行不得判 owned');
if (!String(blind.reason).includes('命令行')) throw new Error('读不到命令行的理由要说明：' + JSON.stringify(blind));

// 4) 端口不符
if (ownedPid({ pid: 1, commandLine: 'python main.py', port: 9999, expectedPort: 8188, requireMainPy: true }).owned !== false) {
  throw new Error('端口不符应拒绝');
}
// 5) requireMainPy=false 时只看端口（instance.json 之外的旧调用路径）
if (ownedPid({ pid: 1, commandLine: undefined, port: 8188, expectedPort: 8188, requireMainPy: false }).owned !== true) {
  throw new Error('requireMainPy=false 时端口一致应放行');
}
// 6) 非法 pid
if (ownedPid({ pid: 0, commandLine: 'python main.py', port: 8188, expectedPort: 8188, requireMainPy: true }).owned !== false) {
  throw new Error('pid=0 应拒绝');
}

// 7) releaseTargets 集成：started.json 的 pid 是活着的非 main.py 进程 → 不进 targets、进 refused
const self = process.pid;
const r = releaseTargets({ port: 8188 }, {
  readStarted: () => ({ pid: self, port: 8188, portPid: undefined }),
  readInstance: () => undefined,
  commandLine: () => 'node.exe scripts/release-owner-check.mjs',
});
if (r.targets.includes(self)) throw new Error('started 分支仍把非 main.py pid 当目标：' + JSON.stringify(r));
if (!r.refused.some((item) => item.pid === self)) throw new Error('非 main.py 的 pid 必须进 refused 并点名：' + JSON.stringify(r));

// 8) 集成：started.json 的 pid 命令行是 main.py → 仍是目标
const good = releaseTargets({ port: 8188 }, {
  readStarted: () => ({ pid: 4321, port: 8188 }),
  readInstance: () => undefined,
  commandLine: () => 'D:/AI/h3-video/venv/Scripts/python.exe -u main.py --port 8188',
});
if (!good.targets.includes(4321)) throw new Error('合法 main.py 实例应仍可释放：' + JSON.stringify(good));

// 9) 集成：端口不符的陈旧记录不产生目标
const stale = releaseTargets({ port: 8188 }, {
  readStarted: () => ({ pid: 9999, port: 9000 }),
  readInstance: () => undefined,
  commandLine: () => 'python main.py',
});
if (stale.targets.length !== 0) throw new Error('端口不符的陈旧记录不该成为目标：' + JSON.stringify(stale));

console.log('PASS release-owner-check');
