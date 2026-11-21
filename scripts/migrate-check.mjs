/**
 * 迁移脚本自检：不碰真实的 ~/.dsh/comfy-studio，全部夹具造在系统临时目录里。
 * 覆盖四件事：dry-run 一个字节都不写、apply 后产物与 v2 侧车都对、同一目录再跑一遍
 * 不产生新文件、没有 run 的目录被标 run-pruned（且仍然迁得走）。
 *
 *   node scripts/migrate-check.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-migrate-check-' + process.pid);
console.log('临时目录：' + ROOT);

let migrateModule;
let gallery;
try {
  migrateModule = await import('./migrate-links.mjs');
  gallery = await import('../gallery.js');
} catch (error) {
  console.log('FAIL 无法加载 migrate-links.mjs / gallery.js：' + error.message);
  process.exit(1);
}
const { buildPlan, migrate, formatReport } = migrateModule;
const { parseOutputId } = gallery;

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

// ── 夹具 ────────────────────────────────────────────────────────────────────
const OUTPUTS = join(ROOT, 'outputs');
const IMAGES = join(OUTPUTS, 'images');
const VIDEOS = join(OUTPUTS, 'videos');
const META = join(OUTPUTS, '.meta');
const RUNS = join(ROOT, 'runs');
for (const dir of [IMAGES, VIDEOS, META, RUNS]) mkdirSync(dir, { recursive: true });

const A = '11111111-1111-4111-8111-111111111111'; // 两个 png，run 里 nodes[].classType=SaveImage
const B = '22222222-2222-4222-8222-222222222222'; // 一个 mp4 + 一个 txt，run 里 workflow 的 SaveVideo
const C = '33333333-3333-4333-8333-333333333333'; // 目标已存在（产物 + 侧车都在）：必须跳过且不覆盖
const D = '44444444-4444-4444-8444-444444444444'; // 没有 run：标 run-pruned，仍用 s0 兜底迁移
const E = '55555555-5555-4555-8555-555555555555'; // 产物在、侧车丢：只补侧车，不覆盖产物
const F = '66666666-6666-4666-8666-666666666666'; // png 与 mp4 同目录共用 nodeId：stem 必须避让，侧车不能互撞

/** 老画布目录：目录名本身就是 promptId。 */
for (const [id, files] of [
  [A, { 'krea_00001_.png': 'alpha-pixels', 'krea_00002_.png': 'beta-pixels' }],
  [B, { 'clip_00001_.mp4': 'mp4-bytes', 'notes.txt': 'ignore-me' }],
  [C, { 'already.png': 'source-already' }],
  [D, { 'orphan.png': 'orphan-pixels' }],
  [E, { 'half.png': 'source-half' }],
  [F, { 'a_first.mp4': 'mixed-mp4', 'b_second.png': 'mixed-png' }],
]) {
  mkdirSync(join(OUTPUTS, id), { recursive: true });
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(OUTPUTS, id, name), bytes);
}

writeFileSync(join(RUNS, A + '.json'), JSON.stringify({
  promptId: A,
  kind: 'image',
  nodes: [{ id: '1', classType: 'UNETLoader' }, { id: '9', classType: 'SaveImage' }],
  status: 'done',
}));
writeFileSync(join(RUNS, B + '.json'), JSON.stringify({
  promptId: B,
  kind: 'video',
  workflow: { '1': { class_type: 'LoadVideo' }, '57': { class_type: 'SaveVideo' } },
  status: 'done',
}));
writeFileSync(join(RUNS, C + '.json'), JSON.stringify({
  promptId: C,
  nodes: [{ id: '5', classType: 'SaveImage' }],
}));
writeFileSync(join(RUNS, E + '.json'), JSON.stringify({
  promptId: E,
  nodes: [{ id: '9', classType: 'SaveImage' }],
}));
writeFileSync(join(RUNS, F + '.json'), JSON.stringify({
  promptId: F,
  nodes: [{ id: '9', classType: 'SaveImage' }],
}));
// D 故意没有 runs/<D>.json：模拟已被剪枝

// C：上一轮已经迁完（产物 + 侧车都在），两个文件都要保持原样
const C_STEM = C + '__s5-0';
writeFileSync(join(IMAGES, C_STEM + '.png'), 'already-migrated-pixels');
writeFileSync(join(META, C_STEM + '.json'), JSON.stringify({ v: 2, id: C_STEM, sentinel: 'must-not-be-rewritten' }));
// E：产物在、侧车丢了
const E_STEM = E + '__s9-0';
writeFileSync(join(IMAGES, E_STEM + '.png'), 'half-migrated-pixels');

/** 递归快照：路径 → 内容哈希（用来断言「一个字节都没动」）。 */
function snapshot() {
  const out = new Map();
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else out.set(file, createHash('sha256').update(readFileSync(file)).digest('hex'));
    }
  };
  walk(ROOT);
  return out;
}

function sha256Of(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function groupOf(plan, promptId) {
  const found = plan.groups.find((group) => group.promptId === promptId);
  assert.ok(found, '计划里没有 ' + promptId + ' 这一组');
  return found;
}

function readSidecar(stem) {
  const file = join(META, stem + '.json');
  assert.equal(existsSync(file), true, '侧车不存在：' + file);
  return JSON.parse(readFileSync(file, 'utf8'));
}

// ── dry-run：只出报表，一个字节都不写 ────────────────────────────────────────
const before = snapshot();
const dry = migrate({ root: ROOT, apply: false });
const afterDry = snapshot();

check('dry-run 不写任何文件（哈希快照前后完全一致）', () => {
  assert.deepEqual([...afterDry.keys()].sort(), [...before.keys()].sort());
  for (const [file, hash] of before) assert.equal(afterDry.get(file), hash, '文件被改动了：' + file);
});

check('dry-run 不建 images/videos 下的新产物', () => {
  assert.equal(existsSync(join(IMAGES, A + '__s9-0.png')), false);
  assert.equal(existsSync(join(VIDEOS, B + '__s57-0.mp4')), false);
});

check('计划里 A 的两个 png 按文件名升序拿到 index 0 / 1', () => {
  const group = groupOf(dry, A);
  assert.equal(group.nodeId, '9');
  assert.equal(group.nodeSource, 'run');
  assert.deepEqual(group.items.map((item) => item.index), [0, 1]);
  assert.deepEqual(group.items.map((item) => item.stem), [A + '__s9-0', A + '__s9-1']);
});

check('计划里 B 的 nodeId 来自 workflow 的 SaveVideo（57），txt 被标扩展名不认识', () => {
  const group = groupOf(dry, B);
  assert.equal(group.nodeId, '57');
  assert.equal(group.counts.copy, 1);
  const txt = group.items.find((item) => item.name === 'notes.txt');
  assert.equal(txt.action, 'skip');
  assert.equal(txt.reason, 'unknown-ext');
  assert.equal(group.items.find((item) => item.name === 'clip_00001_.mp4').kind, 'video');
});

check('已存在的目标被标 target-exists（不覆盖）', () => {
  const group = groupOf(dry, C);
  assert.equal(group.counts.copy, 0);
  assert.equal(group.counts.skip, 1);
  assert.equal(group.items[0].reason, 'target-exists');
});

check('没有 run 的目录被标 run-pruned，且仍然可迁（s0 兜底）', () => {
  const group = groupOf(dry, D);
  assert.equal(group.runExists, false);
  assert.equal(group.pruned, true);
  assert.equal(group.nodeSource, 'fallback');
  assert.equal(group.nodeId, 's0');
  assert.equal(group.counts.copy, 1, 'run 剪枝不该吞掉产物');
  assert.equal(group.items[0].stem, D + '__ss0-0');
});

check('产物在、侧车缺的条目走补侧车而不是重新复制', () => {
  const group = groupOf(dry, E);
  assert.equal(group.counts.copy, 0);
  assert.equal(group.counts.heal, 1);
  assert.equal(group.items[0].action, 'heal');
});

check('dry-run 报表是中文，含分组标题与关联率', () => {
  const text = formatReport(dry, { apply: false });
  assert.equal(text.includes('dry-run'), true);
  assert.equal(text.includes('关联率'), true);
  // 报表里的节点号写成 s<nodeId>，兜底 nodeId 本身就是 s0，于是显示 ss0 —— 与 stem 里的 __ss0-0 同形。
  assert.equal(text.includes(D + '  [run-pruned] ss0'), true);
  assert.equal(text.includes('跳过'), true);
});

check('计划合计：9 个文件，可迁 6 / 补侧车 1 / 跳过 2', () => {
  assert.equal(dry.totals.files, 9);
  assert.equal(dry.totals.copy, 6);
  assert.equal(dry.totals.heal, 1);
  assert.equal(dry.totals.skipped, 2);
  assert.deepEqual(dry.totals.byReason, { 'unknown-ext': 1, 'target-exists': 1 });
  assert.equal(dry.totals.dirs, 6);
  // A/B/C/E/F 有 run，D 没有（剪枝）：关联率 5/6。
  assert.equal(dry.totals.linkedDirs, 5);
  assert.equal(dry.totals.prunedDirs, 1);
});

check('--skip-pruned 把没有 run 的目录整组拦下', () => {
  const plan = buildPlan({ root: ROOT, includePruned: false });
  const group = groupOf(plan, D);
  assert.equal(group.counts.copy, 0);
  assert.equal(group.items[0].reason, 'run-pruned');
  assert.equal(plan.totals.copy, 5);
});

// ── apply：真的复制 + 写侧车 ────────────────────────────────────────────────
const applied = migrate({ root: ROOT, apply: true });

check('apply 后 A 的两个产物都落到了 images/', () => {
  for (const [index, bytes] of [[0, 'alpha-pixels'], [1, 'beta-pixels']]) {
    const file = join(IMAGES, A + '__s9-' + index + '.png');
    assert.equal(existsSync(file), true, '缺少产物：' + file);
    assert.equal(readFileSync(file, 'utf8'), bytes, '复制内容是错的：' + file);
  }
});

check('apply 后视频落到 videos/（不混进 images）', () => {
  assert.equal(existsSync(join(VIDEOS, B + '__s57-0.mp4')), true);
  assert.equal(existsSync(join(IMAGES, B + '__s57-0.mp4')), false);
});

check('侧车是 v2 且字段齐全', () => {
  const stem = A + '__s9-1';
  const meta = readSidecar(stem);
  assert.equal(meta.v, 2);
  assert.equal(meta.id, stem);
  assert.equal(meta.promptId, A);
  assert.equal(meta.nodeId, '9');
  assert.deepEqual(meta.slot, { index: 1, mid: false });
  assert.equal(meta.kind, 'image');
  assert.equal(meta.ext, '.png');
  assert.equal(meta.state, 'ready');
  assert.equal(meta.source, 'legacy');
  assert.equal(meta.origin, 'migration');
  assert.equal(typeof meta.createdAt, 'string');
  assert.equal(Date.parse(meta.createdAt) > 0, true);
  assert.deepEqual(
    Object.keys(meta),
    ['v', 'id', 'promptId', 'nodeId', 'slot', 'kind', 'file', 'ext', 'bytes', 'sha256', 'state', 'source', 'origin', 'createdAt'],
  );
});

check('侧车的 bytes / sha256 / file 与磁盘上的产物一致', () => {
  const stem = A + '__s9-0';
  const meta = readSidecar(stem);
  const file = join(IMAGES, stem + '.png');
  assert.equal(meta.file, file);
  assert.equal(meta.bytes, 12, 'alpha-pixels 应为 12 字节，实际 ' + meta.bytes);
  assert.equal(meta.sha256, sha256Of(file));
});

check('侧车 id 能被 gallery.parseOutputId 解回同一个 promptId', () => {
  for (const stem of [A + '__s9-0', A + '__s9-1', B + '__s57-0', D + '__ss0-0']) {
    const parsed = parseOutputId(readSidecar(stem).id);
    assert.ok(parsed, 'parseOutputId 解不了 ' + stem);
    assert.equal(stem, parsed.id);
    assert.equal(parsed.index >= 0, true);
  }
  assert.equal(parseOutputId(readSidecar(D + '__ss0-0').id).promptId, D);
});

check('没有 run 的目录照样产出 v2 侧车，nodeId 记 s0', () => {
  const meta = readSidecar(D + '__ss0-0');
  assert.equal(meta.promptId, D);
  assert.equal(meta.nodeId, 's0');
  assert.deepEqual(meta.slot, { index: 0, mid: false });
});

check('已存在的目标没被覆盖，侧车也没被改写', () => {
  assert.equal(readFileSync(join(IMAGES, C_STEM + '.png'), 'utf8'), 'already-migrated-pixels');
  assert.equal(readSidecar(C_STEM).sentinel, 'must-not-be-rewritten');
});

check('只补侧车的条目没覆盖产物', () => {
  assert.equal(readFileSync(join(IMAGES, E_STEM + '.png'), 'utf8'), 'half-migrated-pixels');
  const meta = readSidecar(E_STEM);
  assert.equal(meta.sha256, sha256Of(join(IMAGES, E_STEM + '.png')));
  assert.equal(meta.bytes, readFileSync(join(IMAGES, E_STEM + '.png')).length);
});

check('源目录一个文件都没少、内容一字未变（只新增不移动）', () => {
  const sources = {
    [A]: { 'krea_00001_.png': 'alpha-pixels', 'krea_00002_.png': 'beta-pixels' },
    [B]: { 'clip_00001_.mp4': 'mp4-bytes', 'notes.txt': 'ignore-me' },
    [C]: { 'already.png': 'source-already' },
    [D]: { 'orphan.png': 'orphan-pixels' },
    [E]: { 'half.png': 'source-half' },
    [F]: { 'a_first.mp4': 'mixed-mp4', 'b_second.png': 'mixed-png' },
  };
  for (const [id, files] of Object.entries(sources)) {
    for (const [name, bytes] of Object.entries(files)) {
      const file = join(OUTPUTS, id, name);
      assert.equal(existsSync(file), true, '源文件不见了：' + file);
      assert.equal(readFileSync(file, 'utf8'), bytes, '源文件被改了：' + file);
    }
  }
});

check('png 与 mp4 同目录时 stem 避让，两个侧车互不覆盖', () => {
  const group = groupOf(dry, F);
  assert.equal(group.nodeId, '9');
  const stems = group.items.map((item) => item.stem);
  assert.equal(new Set(stems).size, stems.length, '同目录的 stem 撞了：' + stems.join(','));
  // 名字排序后 a_first.mp4 先拿 index 0，b_second.png 的 0 被占 → 避让到 1。
  assert.equal(group.items.find((item) => item.name === 'a_first.mp4').stem, F + '__s9-0');
  assert.equal(group.items.find((item) => item.name === 'b_second.png').stem, F + '__s9-1');
  assert.equal(group.items.find((item) => item.name === 'b_second.png').index, 1);
});

check('apply 计数：复制 6 / 补侧车 1 / 失败 0', () => {
  assert.equal(applied.totals.copied, 6);
  assert.equal(applied.totals.healed, 1);
  assert.equal(applied.totals.failed, 0);
});

check('apply 报表走 --apply 口径', () => {
  const text = formatReport(applied, { apply: true });
  assert.equal(text.includes('--apply'), true);
  assert.equal(text.includes('已复制 6'), true);
});

check('侧车是原子写：metaDir 里不留 .tmp 残渣', () => {
  const leftovers = readdirSync(META).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

// ── 幂等：再跑一遍不产生任何新文件 ─────────────────────────────────────────
const beforeSecond = snapshot();
const second = migrate({ root: ROOT, apply: true });
const afterSecond = snapshot();

check('第二遍 --apply 不新增、不改动任何文件', () => {
  assert.deepEqual([...afterSecond.keys()].sort(), [...beforeSecond.keys()].sort());
  for (const [file, hash] of beforeSecond) assert.equal(afterSecond.get(file), hash, '文件被改动了：' + file);
});

check('第二遍 --apply 计数：复制 0 / 补侧车 0 / 跳过 9', () => {
  assert.equal(second.totals.copied, 0);
  assert.equal(second.totals.healed, 0);
  assert.equal(second.totals.copy, 0);
  assert.equal(second.totals.heal, 0);
  assert.equal(second.totals.skipped, 9);
});

check('第二遍的跳过原因只有「目标已存在」与「扩展名不认识」', () => {
  const reasons = second.groups
    .flatMap((group) => group.items)
    .filter((item) => item.action === 'skip')
    .map((item) => item.reason);
  // notes.txt 本来就不在媒体白名单里，第二轮仍按扩展名不认识跳过；其余全是幂等跳过。
  assert.equal(reasons.filter((reason) => reason === 'target-exists').length, 8);
  assert.equal(reasons.filter((reason) => reason === 'unknown-ext').length, 1);
  assert.deepEqual([...new Set(reasons)].sort(), ['target-exists', 'unknown-ext']);
});

check('同一目录两次 dry-run 的计划逐字段相同（stem 稳定）', () => {
  const one = buildPlan({ root: ROOT });
  const two = buildPlan({ root: ROOT });
  const strip = (plan) => plan.groups.map((group) => ({
    promptId: group.promptId,
    nodeId: group.nodeId,
    items: group.items.map((item) => [item.name, item.stem, item.action, item.reason]),
  }));
  assert.deepEqual(strip(one), strip(two));
});

check('迁完之后文件确实进了图库的两层扫描范围', () => {
  const { scanGallery } = gallery;
  const items = scanGallery({ outputsDir: OUTPUTS, metaDir: META }).items;
  const migrated = items.find((item) => item.file === join(IMAGES, A + '__s9-0.png'));
  assert.ok(migrated, '图库没扫到迁移后的产物（images/ 两层扫描没覆盖到）');
  assert.equal(migrated.kind, 'image');
  assert.equal(migrated.size > 0, true);
});

/**
 * 接线验收（原「现状快照」断言已翻面）：gallery.js 的 taskIdOf() 现在认 v2 命名，
 * taskId 就是 stem（不带扩展名），迁移写下的 v2 侧车能被读回来。
 * 这一条与 link-check 的「scanGallery 认 v2 命名」互为双保险：
 * 那边测纯逻辑，这边测迁移产物真的进了图库且带参数。
 */
check('图库扫描端已认 v2 命名：taskId 是 stem，侧车读得到', () => {
  const { scanGallery } = gallery;
  const items = scanGallery({ outputsDir: OUTPUTS, metaDir: META }).items;
  const migrated = items.find((item) => item.file === join(IMAGES, A + '__s9-0.png'));
  assert.ok(migrated, '迁移后的产物没被图库扫到');
  assert.equal(migrated.taskId, A + '__s9-0');
  assert.ok(migrated.meta !== null, 'v2 侧车必须能被读回来');
  assert.equal(migrated.meta.v, 2);
  assert.equal(migrated.meta.promptId, A);
});

console.log('\n' + passed + ' 项通过，' + failures.length + ' 项失败');
try {
  rmSync(ROOT, { recursive: true, force: true });
} catch {
  /* 临时目录清不掉不影响结论 */
}
if (failures.length > 0) process.exit(1);
