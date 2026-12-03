#!/usr/bin/env node
/**
 * 用途：把旧的「配方」目录（内嵌节点图 + bind + ui）迁移成「参数束」
 *（= 工作流引用 + 结构性参数 + 运行时默认值），并写旧 id → 新 id 的别名表。
 * 产生它的任务：2026-11-24 参数束重构（docs/superpowers/plans/2026-11-24-params-bundle.md）。
 *
 * 跑法：
 *   node scripts/migrate-bundles.mjs            # 预演：只算映射，不创建束、不搬文件
 *   node scripts/migrate-bundles.mjs --apply    # 真迁移：建束 + 旧文件搬到 recipes/_legacy/ + 写别名表
 *
 * 幂等：束按「工作流 + 参数」派生 id，重复跑得到同一个 id；已存在的束直接复用，
 * 不会覆盖它的名字、默认值与 pin。旧文件搬走后再跑就没有可迁的内容了。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const apply = process.argv.includes('--apply');
const fromLegacy = process.argv.includes('--from-legacy');
const { STATE_DIR, readLibrary, readWorkflow, findWorkflowByTopology, saveLibrary } = await import('../comfy.js');
const recipes = await import('../recipes.js');
const { bundleId } = await import('../params-bundle.js');

const RECIPES_DIR = join(STATE_DIR, 'recipes');
const LEGACY_DIR = join(RECIPES_DIR, '_legacy');
const MIGRATION_FILE = join(RECIPES_DIR, '_migration.json');
const KINDS = ['image', 'video'];
/** --from-legacy：源目录改成 _legacy（补写 bind / 别名时重放），不搬文件。 */
const SOURCE_ROOT = fromLegacy ? LEGACY_DIR : RECIPES_DIR;

const report = {
  mode: apply ? 'apply' : 'dry-run',
  migrated: 0,
  reused: 0,
  skipped: 0,
  failed: [],
  warnings: [],
  rows: [],
};
const map = {};

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const trim = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * 把当前 map 并进别名表并原子落盘（tmp + rename）。
 * 每迁一条就写一次而不是循环结束再写：中途被杀时，已经搬进 _legacy 的那些旧 id
 * 必须仍然能解析，否则它们的产物与历史记录就永久失联。
 */
function writeAliasTable() {
  if (!apply || Object.keys(map).length === 0) return;
  const previous = readJson(MIGRATION_FILE);
  const previousMap = previous !== null && typeof previous === 'object'
    ? (previous.map !== null && typeof previous.map === 'object' ? previous.map : previous)
    : {};
  const merged = { ...previousMap, ...map };
  const payload = {
    version: 2,
    at: new Date().toISOString(),
    note: '旧配方 id → 参数束 id。readRecipe / resolveRecipeRef 按这张表解析旧 id。',
    stats: { migrated: report.migrated, reused: report.reused, failed: report.failed.length },
    map: merged,
  };
  const tmp = MIGRATION_FILE + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  renameSync(tmp, MIGRATION_FILE);
  report.mapSize = Object.keys(merged).length;
  report.migrationFile = MIGRATION_FILE;
}

/** --strip-empty-ui：把历史上被固化成「空表单」的 uiOverride 删掉，让派生表单生效。 */
function stripEmptyUi() {
  const stripped = [];
  for (const kind of KINDS) {
    const dir = join(RECIPES_DIR, kind);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const file = join(dir, name);
      const data = readJson(file);
      if (data === null || typeof data !== 'object') continue;
      if (!data.uiOverride || !Array.isArray(data.uiOverride.fields) || data.uiOverride.fields.length > 0) continue;
      const next = { ...data };
      delete next.uiOverride;
      next.updatedAt = new Date().toISOString();
      if (apply) writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
      stripped.push(name);
    }
  }
  report.strippedUi = stripped.length;
  report.strippedFiles = stripped;
}

/** 旧配方 = 内嵌节点图；参数束没有 workflow 字段。 */
function isLegacyRecipe(data) {
  return data !== null && typeof data === 'object' && data.workflow !== null && typeof data.workflow === 'object';
}

/** 旧配方该挂哪条工作流：显式 id 优先（解析成库 id），否则按拓扑找，找不到留空。 */
function resolveWorkflowId(data) {
  const raw = trim(data.workflowId);
  if (raw !== '') {
    try {
      const found = readWorkflow(raw);
      const id = trim(found?.id);
      if (id !== '') return id;
    } catch {
      /* 指向的工作流已删：退到按拓扑找 */
    }
  }
  return trim(findWorkflowByTopology(data.workflow));
}

if (!existsSync(RECIPES_DIR)) {
  console.log(JSON.stringify({ ...report, message: '没有 recipes 目录，无需迁移' }, null, 2));
  process.exit(0);
}

for (const kind of KINDS) {
  const dir = join(SOURCE_ROOT, kind);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const file = join(dir, name);
    const oldId = basename(name, '.json');
    const data = readJson(file);
    if (data === null) {
      report.failed.push({ file, error: '读不出 JSON' });
      continue;
    }
    if (!isLegacyRecipe(data)) {
      report.skipped += 1;
      continue;
    }
    try {
      const params = data.params !== null && typeof data.params === 'object' ? data.params : {};
      const workflowId = resolveWorkflowId(data);
      const oldBind = data.bind !== null && typeof data.bind === 'object' ? data.bind : undefined;
      // bind 必须跟着工作流走：撞键复用分支也要补写，否则旧参数名（width）与新束的参数
      // 永远对不上工作流的落点（推导出来叫 12.width），束能列出但跑不了。
      if (workflowId !== '' && oldBind !== undefined && apply) {
        const lib = readLibrary(workflowId);
        saveLibrary({
          id: workflowId,
          name: lib.name,
          note: lib.note ?? '',
          tags: lib.tags ?? [],
          workflow: lib.workflow ?? {},
          bind: oldBind,
        });
      }
      // 先把「旧 id → 新 id」算出来：即使束已经存在（上一次跑过），别名表也要补齐。
      let targetId = workflowId === '' ? '' : bundleId(kind, workflowId, params);
      if (targetId !== '' && existsSync(recipes.recipeFile(kind, targetId))) {
        map[oldId] = targetId;
        report.reused += 1;
        report.rows.push({ from: oldId, to: targetId, workflowId, action: fromLegacy ? 'bind-merged' : 'reused' });
        if (apply && !fromLegacy) {
          mkdirSync(join(LEGACY_DIR, kind), { recursive: true });
          renameSync(file, join(LEGACY_DIR, kind, name));
        }
        continue;
      }
      if (!apply) {
        // 预演：目标还不存在时只能估算 —— 走一遍 saveRecipe 的真实归属规则会写盘，这里不写。
        const estimate = workflowId === '' ? '(将新建工作流)' : targetId;
        report.migrated += 1;
        report.rows.push({ from: oldId, to: estimate, workflowId, action: 'create' });
        continue;
      }
      const saved = recipes.saveRecipe({
        kind,
        name: trim(data.name) || oldId,
        label: trim(data.label) || undefined,
        params,
        workflow: data.workflow,
        ...(workflowId === '' ? {} : { workflowId }),
        bind: oldBind,
        output: data.output !== null && typeof data.output === 'object' ? data.output : undefined,
        // 空表单不固化：旧 ui 的 fields 为空时存成 uiOverride，会让「按 bind 派生」永久失效，
        // 创作台对这条束就是一片空白。只有真写了字段的表单才值得保留。
        ui: data.ui !== null && typeof data.ui === 'object' && Array.isArray(data.ui.fields) && data.ui.fields.length > 0
          ? data.ui
          : undefined,
        h3: data.h3 !== null && typeof data.h3 === 'object' ? data.h3 : undefined,
        qwen: data.qwen !== null && typeof data.qwen === 'object' ? data.qwen : undefined,
      });
      map[oldId] = saved.id;
      report.migrated += 1;
      report.rows.push({ from: oldId, to: saved.id, workflowId: saved.workflowId, action: saved.matched ? 'matched' : 'created' });
      if (saved.warnings.length > 0) report.warnings.push({ file, messages: saved.warnings });
      if (!fromLegacy) {
        // 先写别名表再搬文件：反过来的话，搬家成功后进程被杀就丢了旧 id 的解析能力。
        writeAliasTable();
        mkdirSync(join(LEGACY_DIR, kind), { recursive: true });
        renameSync(file, join(LEGACY_DIR, kind, name));
      }
    } catch (error) {
      report.failed.push({ file, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

if (apply && Object.keys(map).length > 0) {
  writeAliasTable();
}

if (process.argv.includes('--strip-empty-ui')) {
  stripEmptyUi();
}

console.log(JSON.stringify(report, null, 2));
