/**
 * 老画布产物 → v2「文件名编码归属」体系：幂等迁移（只复制、只新增）
 *
 * 背景：画布模式的老产物落在 outputs/<promptId>/<ComfyUI 原文件名>，而图库只扫
 * outputs/{images,videos} 这两层，所以这些文件在图库里根本不存在。v2 把归属写进
 * 文件名（outputStem(promptId, nodeId, index)），「这条产物属于哪个任务」不再需要
 * 索引表。这个脚本做的是接线：复制到 images|videos/<stem>.<ext>，再补一份 v2 侧车。
 *
 * 三条硬约束：
 *  - 只新增：不 unlink、不 rename、不移动任何现有文件，源目录原封不动；
 *  - 幂等：目标已存在就跳过，同一目录再跑一遍不产生任何新文件；
 *  - 默认 --dry-run：不写一个字节，只出报表。
 *
 *   node scripts/migrate-links.mjs                     # 预览（默认）
 *   node scripts/migrate-links.mjs --apply             # 真的复制 + 写侧车
 *   node scripts/migrate-links.mjs --root <dir>        # 指向任意 state 根（夹具用）
 *   node scripts/migrate-links.mjs --skip-pruned       # run 已被剪枝的目录只标记、不迁
 *
 * 退出码：0 正常（含「没有可迁的东西」）；1 有复制/写侧车失败。
 */
import { createHash } from 'node:crypto';
import {
  constants as FS,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isGalleryMedia, outputStem } from '../gallery.js';

/** outputs/ 下的保留目录：这三个不是老画布产物目录。 */
const RESERVED = new Set(['.meta', 'images', 'videos']);
/** 扩展名 → 落哪个子目录。白名单本身问 gallery.js 的 isGalleryMedia，这里只回答"算图还是算片"。 */
const KIND_OF_EXT = new Map([
  ['.png', 'image'],
  ['.jpg', 'image'],
  ['.webp', 'image'],
  ['.mp4', 'video'],
  ['.webm', 'video'],
]);
const SUBDIR = { image: 'images', video: 'videos' };
/** 侧车文件名允许的字符（与 gallery.js 的 SAFE_ID 同口径）：promptId 来自目录名，不能带分隔符。 */
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** 记录里 SaveImage / SaveVideo / SaveAudio 的三种写法都认。 */
const SAVE_CLASS = /^Save(?:Image|Video|Audio)/i;
/** run 找不到时的兜底节点 id：产物照样可迁，只是节点号失去了原始含义。 */
const FALLBACK_NODE = 's0';
/** 侧车版本的唯一取值。 */
const META_V = 2;

const REASON_TEXT = {
  'target-exists': '目标已存在',
  'unknown-ext': '扩展名不认识',
  'unsafe-id': '目录名不能做侧车名',
  'run-pruned': 'run 已剪枝（--skip-pruned）',
};

/** 默认 state 根：~/.dsh/comfy-studio。 */
export function defaultRoot() {
  return join(homedir(), '.dsh', 'comfy-studio');
}

/** 目录不存在、无读权限都当空目录：迁移不该因为半截状态整体失败。 */
function namesIn(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function sha256Of(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/**
 * 从一条任务记录里找 Save* 节点 id：nodes 数组（{id, classType}）优先，
 * 其次 API 格式的 workflow（{<id>: {class_type}}），再其次 workflow.nodes。
 * 找不到回空串——调用方负责兜底成 's0'。
 */
export function saveNodeIdOf(run) {
  if (run === null || typeof run !== 'object') return '';
  const classOf = (node) => String((node && (node.class_type || node.classType || node.type)) || '');
  const idOf = (node) => String((node && node.id) ?? '').trim();

  if (Array.isArray(run.nodes)) {
    for (const node of run.nodes) {
      if (SAVE_CLASS.test(classOf(node)) && idOf(node) !== '') return idOf(node);
    }
  }
  const workflow = run.workflow;
  if (workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow)) {
    if (Array.isArray(workflow.nodes)) {
      for (const node of workflow.nodes) {
        if (SAVE_CLASS.test(classOf(node)) && idOf(node) !== '') return idOf(node);
      }
    }
    // API 格式：键就是节点 id，值里带 class_type。
    for (const [key, node] of Object.entries(workflow)) {
      if (node === null || typeof node !== 'object') continue;
      if (!SAVE_CLASS.test(classOf(node))) continue;
      const id = idOf(node) || String(key).trim();
      if (id !== '') return id;
    }
  }
  return '';
}

/** 读一条任务记录。文件不存在（已被剪枝）是正常情况，回 null，绝不抛。 */
export function readRun(runsDir, promptId) {
  const file = join(runsDir, promptId + '.json');
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** v2 侧车：字段就这些，顺序固定，方便肉眼 diff。 */
export function sidecarOf({ stem, promptId, nodeId, index, kind, file, ext, bytes, sha256, createdAt }) {
  return {
    v: META_V,
    id: stem,
    promptId,
    nodeId,
    slot: { index, mid: false },
    kind,
    file,
    ext,
    bytes,
    sha256,
    state: 'ready',
    source: 'legacy',
    origin: 'migration',
    createdAt,
  };
}

/**
 * 原子写 <metaDir>/<stem>.json：tmp + rename、UTF-8、2 空格缩进、结尾换行。
 * 只写自己新建的 .tmp，不碰任何已有文件（gallery.js 的 writeMeta 要 taskId 字段，
 * 而 v2 侧车的身份字段是 id，所以这里另写一份同风格的）。
 */
function writeSidecar(metaDir, stem, payload) {
  mkdirSync(metaDir, { recursive: true });
  const file = join(metaDir, stem + '.json');
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp 已经不在了 */
    }
    throw error;
  }
  return file;
}

/**
 * 扫一遍 state 根，算出完整迁移计划（不写任何东西）。
 *
 * 每个 outputs/<promptId>/ 目录一组；组内媒体文件按「同扩展名、文件名升序」定 index，
 * 撞 stem 时同目录内避让（png 与 mp4 共用一个 nodeId 的场景），于是同一个目录再扫
 * 一次，stem 一定还是同一批。
 *
 * @param {{root?: string, includePruned?: boolean}} options
 * @returns {{root: string, outputsDir: string, runsDir: string, metaDir: string,
 *   groups: object[], totals: object}}
 */
export function buildPlan({ root = defaultRoot(), includePruned = true } = {}) {
  const home = resolve(root);
  const outputsDir = join(home, 'outputs');
  const runsDir = join(home, 'runs');
  const metaDir = join(outputsDir, '.meta');
  const groups = [];

  for (const entry of namesIn(outputsDir)) {
    if (!entry.isDirectory()) continue;
    const promptId = entry.name;
    if (RESERVED.has(promptId)) continue;
    const dir = join(outputsDir, promptId);
    const inner = namesIn(dir).filter((item) => item.isFile());
    if (inner.length === 0) continue; // 空目录不是老产物目录

    const run = readRun(runsDir, promptId);
    const runExists = run !== null;
    const runNodeId = runExists ? saveNodeIdOf(run) : '';
    const nodeId = runNodeId === '' ? FALLBACK_NODE : runNodeId;
    const nodeSource = runNodeId === '' ? 'fallback' : 'run';

    const names = inner.map((item) => item.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    // index 按「同扩展名、文件名升序」编号；不认识的扩展名不占号。
    //
    // 但同一个目录里 png 与 mp4 是共用一个 nodeId 的：各自从 0 编号就会撞成同一个
    // stem（…__s9-0），而侧车名是 <stem>.json，后写的那份会把前一份顶掉。所以撞号时
    // 沿 index 往后找第一个空位（避让），代价是混合目录里会跳号——stem 唯一比连号重要。
    // 分配只看源目录本身（名字排序 + 本目录已分配的 stem），因此同一目录重扫结果恒定。
    const cursor = new Map();
    const used = new Set();
    const items = [];
    for (const name of names) {
      const ext = extname(name).toLowerCase();
      const kind = KIND_OF_EXT.get(ext);
      const source = join(dir, name);
      if (kind === undefined || !isGalleryMedia(name)) {
        items.push({ name, ext, kind: 'other', index: -1, source, action: 'skip', reason: 'unknown-ext' });
        continue;
      }
      let index = cursor.get(ext) || 0;
      let stem = outputStem(promptId, nodeId, index);
      while (used.has(stem)) {
        index += 1;
        stem = outputStem(promptId, nodeId, index);
      }
      cursor.set(ext, index + 1);
      used.add(stem);

      const target = join(outputsDir, SUBDIR[kind], stem + ext);
      const metaPath = join(metaDir, stem + '.json');

      let action = 'copy';
      let reason = '';
      if (!SAFE_ID.test(stem)) {
        action = 'skip';
        reason = 'unsafe-id';
      } else if (existsSync(target) && existsSync(metaPath)) {
        action = 'skip';
        reason = 'target-exists';
      } else if (existsSync(target)) {
        action = 'heal'; // 产物在、侧车丢了：只补侧车，不覆盖产物
      } else if (!includePruned && !runExists) {
        action = 'skip';
        reason = 'run-pruned';
      }

      items.push({
        name,
        ext,
        kind,
        index,
        source,
        stem,
        target,
        metaPath,
        action,
        reason,
        bytes: statSync(source).size,
      });
    }

    const count = (predicate) => items.filter(predicate).length;
    groups.push({
      promptId,
      runExists,
      pruned: !runExists,
      nodeId,
      nodeSource,
      items,
      counts: {
        copy: count((item) => item.action === 'copy'),
        heal: count((item) => item.action === 'heal'),
        skip: count((item) => item.action === 'skip'),
        unknown: count((item) => item.action === 'skip' && item.reason === 'unknown-ext'),
      },
    });
  }

  const all = groups.flatMap((group) => group.items);
  const copy = all.filter((item) => item.action === 'copy').length;
  const heal = all.filter((item) => item.action === 'heal').length;
  const skipped = all.filter((item) => item.action === 'skip').length;
  const byReason = {};
  for (const item of all) {
    if (item.action !== 'skip') continue;
    byReason[item.reason] = (byReason[item.reason] || 0) + 1;
  }
  const linkedDirs = groups.filter((group) => group.runExists).length;

  return {
    root: home,
    outputsDir,
    runsDir,
    metaDir,
    groups,
    totals: {
      dirs: groups.length,
      files: all.length,
      copy,
      heal,
      skipped,
      byReason,
      linkedDirs,
      prunedDirs: groups.length - linkedDirs,
      linkedRate: groups.length === 0 ? 0 : linkedDirs / groups.length,
      copied: 0,
      healed: 0,
      failed: 0,
    },
  };
}

/**
 * 真的执行计划：复制 + 写侧车，逐条容错（一条失败不连累整批）。
 * 已存在的目标用 COPYFILE_EXCL 兜住并发，绝不会覆盖别人的文件。
 * @returns {object} 同一个 plan（items 上多了 status/error，totals 变成实际计数）
 */
export function applyPlan(plan) {
  let copied = 0;
  let healed = 0;
  let failed = 0;

  for (const group of plan.groups) {
    for (const item of group.items) {
      if (item.action === 'skip') {
        item.status = 'skipped';
        continue;
      }
      const createdAt = new Date().toISOString();
      try {
        mkdirSync(dirname(item.target), { recursive: true });
        if (item.action === 'copy') {
          const sha256 = sha256Of(item.source);
          try {
            copyFileSync(item.source, item.target, FS.COPYFILE_EXCL);
          } catch (error) {
            if (error && error.code === 'EEXIST') {
              // 上一轮已经复制过（或有人手放了一份）：按幂等规则跳过，不改目标。
              item.action = 'skip';
              item.reason = 'target-exists';
              item.status = 'skipped';
              continue;
            }
            throw error;
          }
          const sidecar = sidecarOf({
            stem: item.stem,
            promptId: group.promptId,
            nodeId: group.nodeId,
            index: item.index,
            kind: item.kind,
            file: item.target,
            ext: item.ext,
            bytes: item.bytes,
            sha256,
            createdAt,
          });
          writeSidecar(plan.metaDir, item.stem, sidecar);
          item.status = 'copied';
          item.sha256 = sha256;
          copied += 1;
        } else {
          // heal：产物已经在，只补侧车；sha256 取目标文件（就是图库里那一份）。
          const sha256 = sha256Of(item.target);
          const bytes = statSync(item.target).size;
          const sidecar = sidecarOf({
            stem: item.stem,
            promptId: group.promptId,
            nodeId: group.nodeId,
            index: item.index,
            kind: item.kind,
            file: item.target,
            ext: item.ext,
            bytes,
            sha256,
            createdAt,
          });
          writeSidecar(plan.metaDir, item.stem, sidecar);
          item.status = 'healed';
          item.sha256 = sha256;
          healed += 1;
        }
      } catch (error) {
        item.status = 'failed';
        item.error = String((error && error.message) || error);
        failed += 1;
      }
    }
  }

  plan.totals.copied = copied;
  plan.totals.healed = healed;
  plan.totals.failed = failed;
  return plan;
}

/** 扫 + 可选执行。校验脚本与 CLI 共用这一个入口。 */
export function migrate({ root = defaultRoot(), apply = false, includePruned = true } = {}) {
  const plan = buildPlan({ root, includePruned });
  return apply ? applyPlan(plan) : plan;
}

function relTarget(plan, target) {
  return target.startsWith(plan.outputsDir) ? target.slice(plan.outputsDir.length + 1) : target;
}

function tagOf(group) {
  if (!group.runExists) return 'run-pruned';
  return group.nodeSource === 'run' ? 'run' : 'run-no-save';
}

/** 中文报表：按 promptId 分组，一组一行，跳过项直接写原因。 */
export function formatReport(plan, { apply = false } = {}) {
  const totals = plan.totals;
  const lines = [];
  lines.push(apply ? '迁移报表（--apply：已复制并写侧车）' : '迁移报表（--dry-run：只预览，未写任何文件）');
  lines.push('state 根：' + plan.root);
  lines.push(
    '老目录 ' + totals.dirs + ' 个 / 文件 ' + totals.files + ' 个'
    + ' · run 存活 ' + totals.linkedDirs + ' 个 · 已剪枝 ' + totals.prunedDirs + ' 个',
  );
  lines.push('');
  for (const group of plan.groups) {
    const parts = group.items.map((item) => {
      if (item.action === 'skip') {
        return item.name + '（跳过：' + (REASON_TEXT[item.reason] || item.reason) + '）';
      }
      const verb = apply ? (item.status === 'healed' ? '补侧车' : '已复制') : (item.action === 'heal' ? '缺侧车' : '可迁');
      return item.name + ' → ' + relTarget(plan, item.target) + '（' + verb + '）';
    });
    lines.push(
      group.promptId
      + '  [' + tagOf(group) + '] s' + group.nodeId
      + '  可迁 ' + group.counts.copy + ' · 补侧车 ' + group.counts.heal + ' · 跳过 ' + group.counts.skip
      + (parts.length === 0 ? '' : '  ' + parts.join(' ; ')),
    );
  }
  lines.push('');
  lines.push('合计：老目录 ' + totals.dirs + ' 个 / 文件 ' + totals.files + ' 个');
  if (apply) {
    lines.push('  已复制 ' + totals.copied + ' · 已补侧车 ' + totals.healed + ' · 失败 ' + totals.failed);
  } else {
    lines.push('  可迁 ' + totals.copy + ' · 待补侧车 ' + totals.heal);
  }
  const reasons = Object.entries(totals.byReason)
    .map(([reason, count]) => (REASON_TEXT[reason] || reason) + ' ' + count)
    .join(' · ');
  lines.push('  跳过 ' + totals.skipped + (reasons === '' ? '' : '（' + reasons + '）'));
  // 剪枝目录默认仍然迁（s0 兜底）；只有显式加 --skip-pruned 才会整组停在原地。
  const stuck = plan.groups.filter((group) => group.pruned && group.counts.copy === 0 && group.counts.heal === 0).length;
  const prunedNote = totals.prunedDirs === 0
    ? ''
    : '（' + totals.prunedDirs + ' 个目录的 run 已剪枝，'
      + (stuck === 0 ? '仍用 s0 兜底迁移' : stuck + ' 个目录被 --skip-pruned 拦下') + '）';
  lines.push('  关联率 ' + totals.linkedDirs + '/' + totals.dirs
    + ' = ' + (totals.linkedRate * 100).toFixed(1) + '%' + prunedNote);
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { root: defaultRoot(), apply: false, includePruned: true, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.apply = false;
    else if (arg === '--skip-pruned') options.includePruned = false;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--root 需要一个目录');
      options.root = value;
      i += 1;
    } else if (arg.startsWith('--root=')) options.root = arg.slice('--root='.length);
    else throw new Error('不认识的参数：' + arg);
  }
  return options;
}

const USAGE = '用法：node scripts/migrate-links.mjs [--root <dir>] [--dry-run|--apply] [--skip-pruned]';

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(USAGE + '\n');
    return;
  }
  const plan = migrate(options);
  process.stdout.write(formatReport(plan, { apply: options.apply }) + '\n');
  if (plan.totals.failed > 0) process.exitCode = 1;
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (import.meta.url === invoked) {
  main().catch((error) => {
    process.stdout.write('FAIL ' + String((error && error.message) || error) + '\n');
    process.exitCode = 1;
  });
}
