#!/usr/bin/env node
/**
 * 迁移 comfy-studio 配方：补 bind.prompt（功能修复）+ 写入 ui 段（表单 schema）。
 *
 * 背景（plan Task 5 / spec §3 D2、§5）：
 * - 52 条迁移配方的 bind 里没有 prompt，创作台改了 prompt 也写不进工作流（静默无效）。
 *   这 52 条的文本编码节点统一是 4（TextEncodeQwenImage21，含 prompt 输入），
 *   补 bind.prompt = '4.prompt' 后用户改动才生效；params.prompt 仍是表单默认值。
 * - 每条配方再用 deriveUi 推一份 ui（version 1 + fields）；已有 ui 的直接跳过（幂等）。
 *
 * 写入方式：不做「整份 JSON 重写」，只在原文里替换 bind 这一段、在根对象末尾追加 ui，
 * 其余字节（workflow / params / notes / updatedAt 的缩进与数字写法）原样保留。
 * 写盘前自检：重新解析后 workflow / params 的序列化必须与迁移前逐字节相同，
 * bind 的差异必须只有新增的 prompt 一个键，除 bind / ui 外其余根成员不得变化。
 *
 * 用法：
 *   node scripts/migrate-ui.mjs --pre      # 只记录迁移前哈希并备份，不动配方
 *   node scripts/migrate-ui.mjs            # 执行迁移（可重复跑，幂等；已有 ui 的直接跳过）
 *   node scripts/migrate-ui.mjs --dry      # 只报告将要做的事，不写盘
 *   node scripts/migrate-ui.mjs --refresh  # 重写「已有 ui」的配方：按当前 deriveUi 重新推导
 *
 * --refresh 只替换根级 ui 那一段值，workflow / params / bind / 其它根成员逐字节保留，
 * 写盘前同样自检（解析回来除 ui 外全部相同）。默认模式仍然是「没有 ui 才写」，幂等不变。
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { deriveUi, normalizeUi } from '../recipe-ui.js';

const DATA_HOME = process.env.DSH_HOME || join(homedir(), '.dsh');
const RECIPES_DIR = join(DATA_HOME, 'comfy-studio', 'recipes');
const MIGRATION_DIR = join(DATA_HOME, 'comfy-studio', 'migration');
const PRE_HASH_FILE = join(MIGRATION_DIR, 'ui-pre-hash.json');
const KINDS = ['image', 'video'];

const args = new Set(process.argv.slice(2));
const PRE_ONLY = args.has('--pre');
const DRY_RUN = args.has('--dry');
const FORCE = args.has('--force');
const REFRESH = args.has('--refresh');

/** 计数器：与最终 summary 行一一对应。 */
const counters = { migrated: 0, promptBound: 0, skipped: 0, refreshed: 0, unchanged: 0, errors: 0 };
/** 非致命但值得写进报告的观察（多候选节点、推导异常等）。 */
const notes = [];

/** 本机时间戳：yyyyMMdd-HHmmss（备份目录名用）。 */
function stamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return (
    String(date.getFullYear()) +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    '-' +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

/** 列出全部配方文件，返回 { rel, file, kind }；rel 形如 image/xxx.json。 */
function listRecipes() {
  const rows = [];
  for (const kind of KINDS) {
    const dir = join(RECIPES_DIR, kind);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      rows.push({ rel: kind + '/' + name, file: join(dir, name), kind });
    }
  }
  rows.sort((a, b) => a.rel.localeCompare(b.rel));
  return rows;
}

/** 一段值的稳定哈希：JSON.stringify 后取 sha256；undefined 记 null（h3 没有 params）。 */
function valueHash(value) {
  return value === undefined ? null : createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

/** 读配方原文：统一 UTF-8，剥掉可能存在的 BOM。 */
function readText(file) {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

// ── JSON 原文扫描（只用来定位成员，不重排任何字节） ─────────────────────────

/** 跳过一段字符串字面量（含转义），返回值之后的下标。 */
function skipJsonString(text, start) {
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '"') return index + 1;
    index += 1;
  }
  throw new Error('配方文件里的字符串没有闭合');
}

/** 跳过一段 JSON 值（对象 / 数组 / 字符串 / 数字 / 字面量），返回值之后的下标。 */
function skipJsonValue(text, start) {
  const first = text[start];
  if (first === '"') return skipJsonString(text, start);
  if (first === '{' || first === '[') {
    let depth = 0;
    let index = start;
    while (index < text.length) {
      const ch = text[index];
      if (ch === '"') {
        index = skipJsonString(text, index);
        continue;
      }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) return index + 1;
      }
      index += 1;
    }
    throw new Error('配方文件里的对象或数组没有闭合');
  }
  let index = start;
  while (index < text.length && !/[,\]}]/.test(text[index]) && !/\s/.test(text[index])) index += 1;
  return index;
}

/** 在根对象原文里定位某个成员「值」的字符区间 {start, end}。 */
function findRootMemberValue(text, key) {
  let index = text.indexOf('{');
  if (index < 0) throw new Error('配方文件不是 JSON 对象');
  index += 1;
  let expectKey = true;
  while (index < text.length) {
    const ch = text[index];
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === ',') {
      expectKey = true;
      index += 1;
      continue;
    }
    if (ch === '}') return undefined;
    if (!expectKey || ch !== '"') {
      index += 1;
      continue;
    }
    const keyStart = index;
    index = skipJsonString(text, index);
    const name = JSON.parse(text.slice(keyStart, index));
    while (index < text.length && /\s/.test(text[index])) index += 1;
    if (text[index] !== ':') {
      index += 1;
      continue;
    }
    index += 1;
    while (index < text.length && /\s/.test(text[index])) index += 1;
    const start = index;
    const end = skipJsonValue(text, index);
    if (name === key) return { start, end };
    index = end;
    expectKey = false;
  }
  return undefined;
}

/** 在对象原文里追加一个键值（保留原缩进，追加到最后一项之后）。 */
function appendObjectMember(objectText, key, valueJson) {
  const close = objectText.lastIndexOf('}');
  if (close < 0) throw new Error('要追加键的对象没有闭合');
  const beforeClose = objectText.slice(0, close);
  let insertAt = close;
  while (insertAt > 0 && /\s/.test(objectText[insertAt - 1])) insertAt -= 1;
  const body = objectText.slice(0, insertAt).trim();
  if (body === '{') {
    // 空对象：直接写一行，不补逗号。
    const newline = beforeClose.lastIndexOf('\n');
    const closingIndent = newline >= 0 ? beforeClose.slice(newline + 1) : '';
    return objectText.slice(0, insertAt) + '\n' + closingIndent + '  "' + key + '": ' + valueJson + objectText.slice(insertAt);
  }
  const newline = beforeClose.lastIndexOf('\n');
  const closingIndent = newline >= 0 ? beforeClose.slice(newline + 1) : '';
  const innerIndent = closingIndent + '  ';
  return objectText.slice(0, insertAt) + ',\n' + innerIndent + '"' + key + '": ' + valueJson + objectText.slice(insertAt);
}

/** 某个值的起始列缩进（它前面那一行的前导空白）。 */
function memberIndent(text, start) {
  const newline = text.lastIndexOf('\n', start - 1);
  const lineStart = newline < 0 ? 0 : newline + 1;
  const matched = /^[ \t]*/.exec(text.slice(lineStart, start));
  return matched ? matched[0] : '';
}

/** 把一段值按它所在成员的缩进序列化，用于就地替换 ui。 */
function formatMemberValue(text, start, value) {
  return JSON.stringify(value, null, 2).replace(/\n/g, '\n' + memberIndent(text, start));
}

/** 在根对象原文里追加一个成员（值对象按 2 空格缩进，整体再右移 2 格）。 */
function appendRootMember(text, key, value) {
  const close = text.lastIndexOf('}');
  if (close < 0) throw new Error('配方文件不是 JSON 对象');
  let insertAt = close;
  while (insertAt > 0 && /\s/.test(text[insertAt - 1])) insertAt -= 1;
  const head = text.slice(0, insertAt);
  const body = JSON.stringify(value, null, 2).replace(/\n/g, '\n  ');
  const separator = head.trim() === '{' ? '' : ',';
  return head + separator + '\n  "' + key + '": ' + body + text.slice(insertAt);
}

// ── 推导与迁移 ────────────────────────────────────────────────────────────

/** 找承载 prompt 的文本编码节点：class_type 匹配 /TextEncode/i 且 inputs 含 prompt。 */
function findPromptNode(workflow, params) {
  const candidates = Object.entries(workflow ?? {})
    .filter(([, node]) => node && typeof node === 'object' && /TextEncode/i.test(String(node.class_type ?? '')))
    .filter(([, node]) => node.inputs && typeof node.inputs === 'object' && Object.hasOwn(node.inputs, 'prompt'))
    .map(([id, node]) => ({ id, value: node.inputs.prompt }));
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0].id;
  // 多个候选：优先取 prompt 与配方 params.prompt 一致的那个，其次按数字节点 id。
  const rawPrompt = params?.prompt;
  const matching = typeof rawPrompt === 'string' ? candidates.filter((row) => row.value === rawPrompt) : [];
  const pool = matching.length > 0 ? matching : candidates;
  pool.sort((a, b) => {
    const na = Number(a.id);
    const nb = Number(b.id);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a.id.localeCompare(b.id);
  });
  return pool[0].id;
}

/** 迁移一个配方文件；返回是否改动了磁盘。 */
function migrateOne(row) {
  const raw = readText(row.file);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error('文件不是合法 JSON：' + (error instanceof Error ? error.message : String(error)));
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('文件不是 JSON 对象');

  if (data.ui !== undefined) {
    counters.skipped += 1;
    return false;
  }

  const bind = data.bind && typeof data.bind === 'object' && !Array.isArray(data.bind) ? data.bind : undefined;
  let bindTarget;
  let nextBind;
  if (bind && !Object.hasOwn(bind, 'prompt')) {
    const nodeId = findPromptNode(data.workflow, data.params);
    if (!nodeId) {
      throw new Error('bind 缺 prompt，但工作流里找不到带 prompt 输入的 TextEncode 节点');
    }
    bindTarget = nodeId + '.prompt';
    nextBind = { ...bind, prompt: bindTarget };
  } else if (bind) {
    nextBind = bind;
  }

  // ui 由「补好 bind.prompt 之后」的配方推导：这样 prompt 字段自带 field 级 bind 覆盖。
  const preview = { ...data };
  if (nextBind && nextBind !== bind) preview.bind = nextBind;
  const derived = normalizeUi(deriveUi(preview));

  if (DRY_RUN) {
    console.log('  dry  ' + row.rel + '  字段 ' + derived.fields.length + (bindTarget ? '  bind.prompt=' + bindTarget : ''));
    counters.migrated += 1;
    if (bindTarget) counters.promptBound += 1;
    return false;
  }

  // 文本级改写：先补 bind 内的键，再追加根级 ui。
  let next = raw;
  if (bindTarget) {
    const span = findRootMemberValue(next, 'bind');
    if (!span) throw new Error('bind 不是根级成员，放弃改写');
    const bindText = next.slice(span.start, span.end);
    const patched = appendObjectMember(bindText, 'prompt', JSON.stringify(bindTarget));
    next = next.slice(0, span.start) + patched + next.slice(span.end);
  }
  if (findRootMemberValue(next, 'ui')) throw new Error('根里已有 ui，却走到新增分支，放弃改写');
  next = appendRootMember(next, 'ui', derived);

  // 写前自检：解析回来逐项对齐，任何一项不符就不写。
  const check = JSON.parse(next);
  if (JSON.stringify(check.workflow) !== JSON.stringify(data.workflow)) throw new Error('改写会动到 workflow，放弃写入');
  if (JSON.stringify(check.params) !== JSON.stringify(data.params)) throw new Error('改写会动到 params，放弃写入');
  const expectedBind = nextBind ?? data.bind;
  if (JSON.stringify(check.bind) !== JSON.stringify(expectedBind)) throw new Error('改写后 bind 与预期不符，放弃写入');
  if (JSON.stringify(check.ui) !== JSON.stringify(derived)) throw new Error('改写后 ui 与推导结果不符，放弃写入');
  const beforeKeys = Object.keys(data);
  const afterKeys = Object.keys(check);
  const expectedKeys = beforeKeys.includes('ui') ? beforeKeys : [...beforeKeys, 'ui'];
  if (JSON.stringify(afterKeys) !== JSON.stringify(expectedKeys)) throw new Error('改写后根成员顺序/数量变了，放弃写入');
  for (const key of beforeKeys) {
    if (key === 'bind' || key === 'ui') continue;
    if (JSON.stringify(check[key]) !== JSON.stringify(data[key])) throw new Error('改写动到了「' + key + '」，放弃写入');
  }

  // 原子落盘：先写同目录临时文件再改名，避免写一半留下坏配方。
  const tmp = row.file + '.tmp-' + process.pid;
  writeFileSync(tmp, Buffer.from(next, 'utf8'));
  renameSync(tmp, row.file);

  counters.migrated += 1;
  if (bindTarget) counters.promptBound += 1;
  if (bindTarget && bindTarget !== '4.prompt') notes.push(row.rel + ' → bind.prompt=' + bindTarget + '（不是 4，请注意）');
  return true;
}

/**
 * --refresh：把已有 ui 的配方按当前 deriveUi 重新推导并就地替换那一段值。
 * 只动 ui：其余根成员的字节、顺序一律不变，写盘前解析回来逐项对齐。
 */
function refreshOne(row) {
  const raw = readText(row.file);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error('文件不是合法 JSON：' + (error instanceof Error ? error.message : String(error)));
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('文件不是 JSON 对象');
  if (data.ui === undefined) throw new Error('这份配方还没有 ui：--refresh 不负责新增，请用默认模式');
  const derived = normalizeUi(deriveUi(data));
  if (JSON.stringify(derived) === JSON.stringify(data.ui)) {
    counters.unchanged += 1;
    if (DRY_RUN) console.log('  same ' + row.rel);
    return false;
  }
  if (DRY_RUN) {
    console.log('  dry  ' + row.rel + '  字段 ' + derived.fields.length + '（ui 将重写）');
    counters.refreshed += 1;
    return false;
  }

  const span = findRootMemberValue(raw, 'ui');
  if (!span) throw new Error('ui 不是根级成员，放弃改写');
  const next = raw.slice(0, span.start) + formatMemberValue(raw, span.start, derived) + raw.slice(span.end);

  // 写前自检：解析回来除 ui 之外必须逐项相同，键序不许变。
  const check = JSON.parse(next);
  if (JSON.stringify(check.workflow) !== JSON.stringify(data.workflow)) throw new Error('刷新会动到 workflow，放弃写入');
  if (JSON.stringify(check.params) !== JSON.stringify(data.params)) throw new Error('刷新会动到 params，放弃写入');
  if (JSON.stringify(check.bind) !== JSON.stringify(data.bind)) throw new Error('刷新会动到 bind，放弃写入');
  if (JSON.stringify(check.ui) !== JSON.stringify(derived)) throw new Error('刷新后 ui 与推导结果不符，放弃写入');
  const beforeKeys = Object.keys(data);
  if (JSON.stringify(Object.keys(check)) !== JSON.stringify(beforeKeys)) throw new Error('刷新后根成员顺序/数量变了，放弃写入');
  for (const key of beforeKeys) {
    if (key === 'ui') continue;
    if (JSON.stringify(check[key]) !== JSON.stringify(data[key])) throw new Error('刷新动到了「' + key + '」，放弃写入');
  }

  const tmp = row.file + '.tmp-' + process.pid;
  writeFileSync(tmp, Buffer.from(next, 'utf8'));
  renameSync(tmp, row.file);

  counters.refreshed += 1;
  return true;
}

/** --pre：记录迁移前 workflow / params 的哈希，并把每个文件备份到 migration/ui-backup-<ts>/。 */
function snapshotPre() {
  const recipes = listRecipes();
  if (recipes.length === 0) throw new Error('配方目录为空：' + RECIPES_DIR);
  mkdirSync(MIGRATION_DIR, { recursive: true });
  if (existsSync(PRE_HASH_FILE) && !FORCE) {
    console.log('已有迁移前哈希，保持不变：' + PRE_HASH_FILE + '（要覆盖请加 --force）');
  } else {
    const payload = {
      generatedAt: new Date().toISOString(),
      recipesDir: RECIPES_DIR,
      count: recipes.length,
      recipes: {},
    };
    for (const row of recipes) {
      const data = JSON.parse(readText(row.file));
      payload.recipes[row.rel] = { workflow: valueHash(data.workflow), params: valueHash(data.params) };
    }
    writeFileSync(PRE_HASH_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    console.log('迁移前哈希：' + recipes.length + ' 个配方 → ' + PRE_HASH_FILE);
  }

  const backupDir = join(MIGRATION_DIR, 'ui-backup-' + stamp());
  for (const row of recipes) {
    const target = join(backupDir, row.rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(row.file, target);
  }
  console.log('备份目录：' + backupDir + '（' + recipes.length + ' 个文件，保留相对路径）');
}

function main() {
  if (PRE_ONLY) {
    snapshotPre();
    return;
  }
  const recipes = listRecipes();
  if (recipes.length === 0) throw new Error('配方目录为空：' + RECIPES_DIR);
  if (REFRESH) {
    for (const row of recipes) {
      try {
        refreshOne(row);
      } catch (error) {
        counters.errors += 1;
        const message = error instanceof Error ? error.message : String(error);
        console.log('  ERR  ' + row.rel + '  ' + message);
      }
    }
    console.log(
      'refreshed=' + counters.refreshed +
        ' unchanged=' + counters.unchanged +
        ' errors=' + counters.errors,
    );
    if (counters.errors > 0) process.exitCode = 1;
    return;
  }
  for (const row of recipes) {
    try {
      migrateOne(row);
    } catch (error) {
      counters.errors += 1;
      const message = error instanceof Error ? error.message : String(error);
      console.log('  ERR  ' + row.rel + '  ' + message);
    }
  }
  for (const note of notes) console.log('  note ' + note);
  console.log(
    'migrated=' + counters.migrated +
      ' promptBound=' + counters.promptBound +
      ' skipped=' + counters.skipped +
      ' errors=' + counters.errors,
  );
  if (counters.errors > 0) process.exitCode = 1;
}

main();
