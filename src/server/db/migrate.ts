/**
 * JSON → SQLite 一次性迁移（幂等，可重复执行）。
 *
 * 只读 JSON / 媒体文件的元数据，不移动、不改写任何媒体文件。
 * 每类实体各自计数，损坏的单条进 errors 不中断整批。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

import type { DbHandle } from './open.ts';
import { rebuildMediaFts } from './dao/media.ts';

export interface MigrateCount {
  read: number;
  written: number;
  skipped: number;
}

export interface MigrateReport {
  runs: MigrateCount;
  payloads: MigrateCount;
  workflows: MigrateCount;
  recipes: MigrateCount;
  media: MigrateCount;
  jobs: MigrateCount;
  /** media_fts 索引：read = 扫过的 media 行，written = 写进 fts 的行。 */
  fts: MigrateCount;
  errors: string[];
}

export interface MigrateOptions {
  stateDir: string;
  db: DbHandle;
  /** 只迁移指定域（调试 / 单测用）。fts 不是源域，跟着 media 走，故不在可选项里。 */
  only?: Array<keyof Omit<MigrateReport, 'errors' | 'fts'>>;
  /** 增量水位：只处理 mtime 严格大于它的文件（双写同步用；不带则全量）。 */
  sinceMs?: number;
  /** 更精确的增量判定（同步器用：水位相同时靠文件名集合去重）。优先于 sinceMs。 */
  shouldInclude?: (file: string, mtimeMs: number) => boolean;
}

const zero = (): MigrateCount => ({ read: 0, written: 0, skipped: 0 });

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function readDirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function msOf(value: unknown): number | null {
  // 一律取整：Date.parse 是整数，但外部传进来的 timestamp 可能是浮点，
  // 而 STRICT 表的 INTEGER 列对 REAL 是直接拒绝的（不是截断）。
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string' && value !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : null;
  }
  return null;
}

function strOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function jsonOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 与 gallery.js 的 taskIdOf 保持一致：产物 id 的形状决定侧车与图库条目能否对上。 */
const OUTPUT_ID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})__s([A-Za-z0-9_]+)-(\d+)(\.mid)?$/i;
const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,64})$/i;
const MEDIA_EXT: Record<string, string> = {
  '.png': 'image', '.jpg': 'image', '.webp': 'image',
  '.mp4': 'video', '.webm': 'video',
};

function taskIdOf(filename: string): string {
  const stem = filename.slice(0, filename.length - extname(filename).length);
  if (OUTPUT_ID_RE.test(stem)) return stem;
  return ID_LIKE.test(stem) ? stem : filename;
}

export function migrateFromJson(options: MigrateOptions): MigrateReport {
  const { stateDir, db, sinceMs, shouldInclude } = options;
  /** 增量模式：不满足条件的文件直接跳过（判定失败的按"不处理"处理，不打断整批）。 */
  const isFresh = (file: string): boolean => {
    if (shouldInclude !== undefined) {
      try {
        return shouldInclude(file, statSync(file).mtimeMs);
      } catch {
        return false;
      }
    }
    if (sinceMs === undefined) return true;
    try {
      return statSync(file).mtimeMs > sinceMs;
    } catch {
      return false;
    }
  };
  const only = new Set<string>(options.only ?? ['runs', 'payloads', 'workflows', 'recipes', 'media', 'jobs']);
  const report: MigrateReport = {
    runs: zero(), payloads: zero(), workflows: zero(), recipes: zero(), media: zero(), jobs: zero(),
    fts: zero(),
    errors: [],
  };

  // 六个域的 UPSERT 包在同一个事务里：中途抛错就整体回滚，不会留下
  // 「runs 是新的、media 还是旧的」这种半迁移状态。tx 是嵌套感知的，
  // 调用方（迁移脚本 / 单测）再包一层也不会重复 BEGIN。
  return db.tx(() => {

  const upsertRun = db.db.prepare(`
    INSERT INTO runs (
      prompt_id, at_ms, started_ms, finished_ms, duration_sec, status, source, kind, recipe,
      origin, request_id, client_id, node_count, workflow_slim, error_msg, lost_reason, updated_ms
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(prompt_id) DO UPDATE SET
      at_ms=excluded.at_ms, started_ms=excluded.started_ms, finished_ms=excluded.finished_ms,
      duration_sec=excluded.duration_sec, status=excluded.status, source=excluded.source,
      kind=excluded.kind, recipe=excluded.recipe, origin=excluded.origin,
      request_id=excluded.request_id, client_id=excluded.client_id, node_count=excluded.node_count,
      workflow_slim=excluded.workflow_slim, error_msg=excluded.error_msg,
      lost_reason=excluded.lost_reason, updated_ms=excluded.updated_ms
  `);
  const upsertPayload = db.db.prepare(`
    INSERT INTO run_payloads (prompt_id, workflow, nodes, outputs, params, executed, output_slots)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(prompt_id) DO UPDATE SET
      workflow=excluded.workflow, nodes=excluded.nodes, outputs=excluded.outputs,
      params=excluded.params, executed=excluded.executed, output_slots=excluded.output_slots
  `);
  const upsertWorkflow = db.db.prepare(`
    INSERT INTO workflows (id, name, note, tags, source, node_count, updated_ms, graph)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, note=excluded.note, tags=excluded.tags, source=excluded.source,
      node_count=excluded.node_count, updated_ms=excluded.updated_ms, graph=excluded.graph
  `);
  const upsertRecipe = db.db.prepare(`
    INSERT INTO recipes (id, kind, name, label, workflow_id, workflow_sig, base_id, bind, params, defaults, pinned, aliases, ui, output, updated_ms, raw)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      kind=excluded.kind, name=excluded.name, label=excluded.label, workflow_id=excluded.workflow_id,
      workflow_sig=excluded.workflow_sig, base_id=excluded.base_id, bind=excluded.bind,
      params=excluded.params, defaults=excluded.defaults, pinned=excluded.pinned, aliases=excluded.aliases,
      ui=excluded.ui, output=excluded.output, updated_ms=excluded.updated_ms, raw=excluded.raw
  `);
  const upsertMedia = db.db.prepare(`
    INSERT INTO media (
      id, prompt_id, node_id, slot_index, slot_mid, kind, source, abs_path, rel_dir, filename, ext,
      bytes, sha256, state, origin, created_ms, mtime_ms, width, height, duration_ms,
      thumb_path, thumb_state, raw
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      prompt_id=excluded.prompt_id, node_id=excluded.node_id, slot_index=excluded.slot_index,
      slot_mid=excluded.slot_mid, kind=excluded.kind, source=excluded.source, abs_path=excluded.abs_path,
      rel_dir=excluded.rel_dir, filename=excluded.filename, ext=excluded.ext, bytes=excluded.bytes,
      sha256=excluded.sha256, state=excluded.state, origin=excluded.origin,
      created_ms=excluded.created_ms, mtime_ms=excluded.mtime_ms, raw=excluded.raw
  `);
  const upsertJob = db.db.prepare(`
    INSERT INTO jobs (prompt_id, at_ms, status, recipe, kind, file, note, payload)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(prompt_id) DO UPDATE SET
      at_ms=excluded.at_ms, status=excluded.status, recipe=excluded.recipe, kind=excluded.kind,
      file=excluded.file, note=excluded.note, payload=excluded.payload
  `);

  // ---- runs + payloads ----
  if (only.has('runs')) {
    const dir = join(stateDir, 'runs');
    for (const name of readDirSafe(dir)) {
      if (!name.endsWith('.json')) continue;
      if (!isFresh(join(dir, name))) continue;
      report.runs.read += 1;
      if (only.has('payloads')) report.payloads.read += 1;
      try {
        const raw = asRecord(readJson(join(dir, name)));
        const promptId = strOf(raw.promptId) ?? basename(name, '.json');
        const atMs = msOf(raw.at) ?? msOf(raw.startedAt) ?? msOf(raw.updatedAt) ?? 0;
        const error = asRecord(raw.error);
        upsertRun.run(
          promptId, atMs, msOf(raw.startedAt), msOf(raw.finishedAt),
          typeof raw.durationSec === 'number' ? raw.durationSec : null,
          strOf(raw.status) ?? 'unknown', strOf(raw.source), strOf(raw.kind), strOf(raw.recipe),
          strOf(raw.origin), strOf(raw.requestId), strOf(raw.clientId),
          typeof raw.nodeCount === 'number' ? raw.nodeCount : Array.isArray(raw.nodes) ? raw.nodes.length : 0,
          raw.workflowSlim === true ? 1 : 0, strOf(error.message), strOf(raw.lostReason),
          msOf(raw.updatedAt) ?? atMs,
        );
        report.runs.written += 1;

        if (only.has('payloads')) {
          upsertPayload.run(
            promptId, jsonOf(raw.workflow), jsonOf(raw.nodes), jsonOf(raw.outputs),
            jsonOf(raw.params), jsonOf(raw.executed), jsonOf(raw.outputSlots),
          );
          report.payloads.written += 1;
        }
      } catch (error) {
        report.runs.skipped += 1;
        report.errors.push(name + ': ' + (error instanceof Error ? error.message : String(error)));
      }
    }
  }

  // ---- workflows ----
  if (only.has('workflows')) {
    const dir = join(stateDir, 'workflows');
    for (const name of readDirSafe(dir)) {
      if (!name.endsWith('.json')) continue;
      report.workflows.read += 1;
      try {
        const raw = asRecord(readJson(join(dir, name)));
        const id = strOf(raw.id) ?? basename(name, '.json');
        const graph = asRecord(raw.workflow);
        upsertWorkflow.run(
          id, strOf(raw.name) ?? id, typeof raw.note === 'string' ? raw.note : '',
          jsonOf(Array.isArray(raw.tags) ? raw.tags : []), strOf(raw.source) ?? 'user',
          Object.keys(graph).length, msOf(raw.updatedAt) ?? 0, jsonOf(graph) ?? '{}',
        );
        report.workflows.written += 1;
      } catch (error) {
        report.workflows.skipped += 1;
        report.errors.push(name + ': ' + (error instanceof Error ? error.message : String(error)));
      }
    }
  }

  // ---- recipes（按 kind 分目录） ----
  if (only.has('recipes')) {
    for (const kind of ['image', 'video']) {
      const dir = join(stateDir, 'recipes', kind);
      for (const name of readDirSafe(dir)) {
        if (!name.endsWith('.json')) continue;
        report.recipes.read += 1;
        try {
          const raw = asRecord(readJson(join(dir, name)));
          const id = basename(name, '.json');
          // 参数束（新模型）：workflow_id / defaults / pinned / aliases 是权威字段；
          // 旧配方文件没有这些键时逐项退到 null / 0，不做形状判断（DB 只是读模型）。
          upsertRecipe.run(
            id, kind, strOf(raw.name) ?? id, strOf(raw.label), strOf(raw.workflowId), strOf(raw.workflowSig),
            strOf(raw.baseId), jsonOf(raw.bind), jsonOf(raw.params), jsonOf(raw.defaults),
            raw.pinned === true ? 1 : 0, jsonOf(raw.aliases), jsonOf(raw.ui), jsonOf(raw.output),
            msOf(raw.updatedAt) ?? 0, JSON.stringify(raw),
          );
          report.recipes.written += 1;
        } catch (error) {
          report.recipes.skipped += 1;
          report.errors.push(kind + '/' + name + ': ' + (error instanceof Error ? error.message : String(error)));
        }
      }
    }
  }

  // ---- media：侧车优先，再补目录里没有侧车的文件 ----
  if (only.has('media')) {
    const outputs = join(stateDir, 'outputs');
    const metaDir = join(outputs, '.meta');
    const seen = new Set<string>();
    // 侧车按绝对路径认领：同一份文件绝不能被目录扫描再登记成第二条。
    const ownedByMeta = new Set<string>();

    // STRICT 表的 INTEGER 列不接受浮点：mtimeMs 是带小数的，统一四舍五入后再写。
    const intOf = (value: number | null | undefined): number =>
      typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;

    const put = (row: {
      id: string; promptId: string | null; nodeId: string | null; slotIndex: number | null; slotMid: number;
      kind: string; source: string; absPath: string; relDir: string | null; filename: string; ext: string;
      bytes: number; sha256: string | null; state: string | null; origin: string | null;
      createdMs: number; mtimeMs: number; raw: unknown;
    }): void => {
      if (seen.has(row.id)) return;
      seen.add(row.id);
      upsertMedia.run(
        row.id, row.promptId, row.nodeId, row.slotIndex === null ? null : intOf(row.slotIndex),
        intOf(row.slotMid), row.kind, row.source, row.absPath,
        row.relDir, row.filename, row.ext, intOf(row.bytes), row.sha256, row.state, row.origin,
        intOf(row.createdMs), intOf(row.mtimeMs), null, null, null, null, 0, jsonOf(row.raw),
      );
      report.media.written += 1;
    };

    for (const name of readDirSafe(metaDir)) {
      if (!name.endsWith('.json')) continue;
      report.media.read += 1;
      try {
        const raw = asRecord(readJson(join(metaDir, name)));
        const slot = asRecord(raw.slot);
        const file = strOf(raw.file) ?? '';
        if (file === '') { report.media.skipped += 1; continue; }
        const ext = strOf(raw.ext) ?? extname(file).toLowerCase();
        ownedByMeta.add(file);
        put({
          id: strOf(raw.id) ?? basename(name, '.json'),
          promptId: strOf(raw.promptId), nodeId: strOf(raw.nodeId),
          slotIndex: typeof slot.index === 'number' ? slot.index : null,
          slotMid: slot.mid === true ? 1 : 0,
          kind: strOf(raw.kind) ?? MEDIA_EXT[ext] ?? 'image',
          source: strOf(raw.source) ?? 'studio',
          absPath: file, relDir: null, filename: basename(file), ext,
          bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
          sha256: strOf(raw.sha256), state: strOf(raw.state), origin: strOf(raw.origin),
          createdMs: msOf(raw.createdAt) ?? 0, mtimeMs: 0, raw,
        });
      } catch (error) {
        report.media.skipped += 1;
        report.errors.push('.meta/' + name + ': ' + (error instanceof Error ? error.message : String(error)));
      }
    }

    /**
     * @param relDir 相对 outputs 的目录名，入库时作为归属信息
     * @param prefixId 任务子目录里同名文件必须带目录前缀；images/ 与 videos/ 顶层不带，
     *   否则 id 与侧车、与 /output?id= 的契约对不上（前端会拿不到图）。
     */
    const scanDir = (dir: string, relDir: string | null, prefixId: boolean): void => {
      for (const name of readDirSafe(dir)) {
        const ext = extname(name).toLowerCase();
        const kind = MEDIA_EXT[ext];
        if (kind === undefined) continue;
        report.media.read += 1;
        const file = join(dir, name);
        if (ownedByMeta.has(file)) continue;
        // 顶层 images/ videos/ 沿用与侧车一致的 id 规则；
        // 任务子目录里的同名文件（例如每个任务各有一份 sdvr_src_124f.mp4）
        // 必须带目录前缀，否则会互相覆盖——这是真实数据里已经发生过的事。
        const stem = name.slice(0, name.length - ext.length);
        const id = prefixId && relDir !== null ? relDir + '/' + stem : taskIdOf(name);
        if (seen.has(id)) continue;
        let stat: { size: number; mtimeMs: number };
        try {
          const s = statSync(file);
          if (!s.isFile()) continue;
          stat = { size: s.size, mtimeMs: s.mtimeMs };
        } catch (error) {
          report.media.skipped += 1;
          report.errors.push(file + ': ' + (error instanceof Error ? error.message : String(error)));
          continue;
        }
        const match = OUTPUT_ID_RE.exec(id);
        put({
          id, promptId: match ? match[1] ?? null : null, nodeId: match ? match[2] ?? null : null,
          slotIndex: match ? Number(match[3]) : null, slotMid: match && match[4] ? 1 : 0,
          kind, source: 'studio', absPath: file, relDir, filename: name, ext,
          bytes: stat.size, sha256: null, state: 'ready', origin: 'scan',
          createdMs: stat.mtimeMs, mtimeMs: stat.mtimeMs, raw: null,
        });
      }
    };

    scanDir(join(outputs, 'images'), 'images', false);
    scanDir(join(outputs, 'videos'), 'videos', false);
    for (const name of readDirSafe(outputs)) {
      if (name === 'images' || name === 'videos' || name === '.meta' || name === '.thumbs') continue;
      const dir = join(outputs, name);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch { continue; }
      scanDir(dir, name, true);
    }

    // 全文索引在 media 落库后统一重建：先清后建，幂等（重复迁移不会重复插入，
    // 也不会留下已改名 / 已改尺寸行的旧索引）。index 与 media 只有这一条同步路径。
    report.fts.read = Number(
      (db.db.prepare('SELECT COUNT(*) AS c FROM media').get() as { c: number }).c ?? 0,
    );
    report.fts.written = rebuildMediaFts(db.db);
  }

  // ---- jobs ----
  if (only.has('jobs')) {
    const file = join(stateDir, 'jobs.json');
    if (existsSync(file)) {
      try {
        const list = readJson(file);
        if (Array.isArray(list)) {
          for (const item of list) {
            report.jobs.read += 1;
            const raw = asRecord(item);
            const promptId = strOf(raw.promptId);
            if (promptId === null) { report.jobs.skipped += 1; continue; }
            upsertJob.run(
              promptId, msOf(raw.at) ?? 0, strOf(raw.status), strOf(raw.recipe), strOf(raw.kind),
              strOf(raw.file), strOf(raw.note), JSON.stringify(raw),
            );
            report.jobs.written += 1;
          }
        }
      } catch (error) {
        report.errors.push('jobs.json: ' + (error instanceof Error ? error.message : String(error)));
      }
    }
  }

  db.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v')
    .run('schema_version', '1');
  db.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v')
    .run('migrated_at', new Date().toISOString());

  return report;
  });
}
