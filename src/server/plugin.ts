/**
 * 插件装配入口（M3 进行中）。
 *
 * 目前承担：
 *   1. 导出与重构前一致的插件形状（name / inject / apply）；
 *   2. 打开 SQLite（幂等迁移）并启动 JSON→SQLite 增量同步；
 *   3. 把 storage() / sync 句柄暴露给 M3 的路由与工具层。
 *
 * 传输层仍由原来的 index.js 提供——直到 http 线与 tools 线完成后才切换装配，
 * 所以现在线上行为与 0.3.0 完全一致，回退就是不改 package.json 的 exports。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { config, stateDir as resolveStateDir } from './config.ts';
import { defaultDbFile, openDb, type DbHandle } from './db/open.ts';
import { migrateFromJson, type MigrateReport } from './db/migrate.ts';
import { countRuns } from './db/dao/runs.ts';
import { createRunSync, type RunSync, type SyncStats } from './services/run-sync.ts';

/**
 * schema 的来源有两种模式：
 *   - 构建产物（dist/server.js）：esbuild 的 define 把 __SCHEMA_SQL__ 换成字符串字面量；
 *   - 源码直跑（node --test / scripts/*.mjs）：没有这个常量，回退读同目录的 schema.sql。
 * 不用 `import x from './schema.sql'`——Node 不认识这个扩展名，源码模式会直接崩。
 */
declare const __SCHEMA_SQL__: string | undefined;
const SCHEMA_SQL: string =
  typeof __SCHEMA_SQL__ === 'string' && __SCHEMA_SQL__.trim() !== ''
    ? __SCHEMA_SQL__
    : readFileSync(join(import.meta.dirname, 'db', 'schema.sql'), 'utf8');

export const name = 'comfy-studio';
export const inject = ['tools'];

export const DATA_HOME = config.dataHome;
export const STATE_DIR = resolveStateDir();

let handle: DbHandle | null = null;
let sync: RunSync | null = null;
let lastReport: MigrateReport | null = null;

/**
 * 惰性打开数据库：第一次调用时建库、跑 schema、把 JSON 全量迁进来。
 * 返回的 report 只反映"首次打开"那一次，后续增量看 syncStats()。
 */
export function storage(dir: string = STATE_DIR): DbHandle {
  if (handle !== null) return handle;
  const db = openDb({ file: defaultDbFile(dir), schemaSql: SCHEMA_SQL });
  lastReport = migrateFromJson({ stateDir: dir, db });
  handle = db;
  return db;
}

export function storageReport(): MigrateReport | null {
  return lastReport;
}

export function syncStats(): SyncStats | null {
  return sync?.stats() ?? null;
}

export function runCount(dir: string = STATE_DIR): number {
  return countRuns(storage(dir).db);
}

/** 手动触发一次增量同步（运维 / 测试用）。 */
export function syncOnce(): MigrateReport | null {
  return sync?.syncNow() ?? null;
}

/**
 * cordis 插件入口。返回 disposer，保证重载时定时器被清掉。
 */
export function apply(_ctx: unknown): () => void {
  if (config.storageMode === 'json') {
    if (config.debug) console.log('[comfy-studio] storageMode=json，跳过 SQLite');
    return () => {};
  }

  const db = storage();
  sync = createRunSync({
    stateDir: STATE_DIR,
    db,
    intervalMs: config.syncIntervalMs,
    onError: (error) => console.warn('[comfy-studio] sync 失败：', error instanceof Error ? error.message : error),
  });
  // 打开即追平一次，再挂定时器（间隔 <= 0 时 start 内部会跳过）
  sync.syncNow();
  sync.start();

  if (config.debug) {
    console.log('[comfy-studio] storage ready mode=' + config.storageMode + ' runs=' + countRuns(db.db));
  }

  return () => {
    sync?.stop();
    sync = null;
    handle?.close();
    handle = null;
  };
}

export type { DbHandle, MigrateReport, SyncStats };

/**
 * M3-A：工具注册表随产物一起导出。index.js 用动态 import 取它来注册 16 个工具
 * （schema 单源在 src/server/tools/registry.ts），取不到时回退到 index.js 里的
 * 内联定义——宿主加载失败也不至于让工具整批消失。
 */
export { TOOL_SPECS, createToolSet } from './tools/registry.ts';
export type { RegisteredTool, ToolDeps, ToolRuntimeMap } from './tools/types.ts';

/**
 * M3-B：Koa 装配器随产物导出。index.js 在 CFS_USE_KOA=1 时用动态 import 取它，
 * 取不到就走旧 toFetchDispatch —— 传输层的切换点收敛成这一处开关。
 */
/**
 * M5-D2：图库 DB 查询（与 legacy queryGallery 同形）。CFS_GALLERY_DB=1 时 /gallery 走它，
 * 不支持的过滤组合由服务自报 supported=false，路由据此回退 legacy。
 */
export { queryGalleryFromDb } from './services/gallery-query.ts';
export type { GalleryQueryOptions, GalleryQueryResult } from './services/gallery-query.ts';

/**
 * M5-D1：图库缩略图（ffmpeg → outputs/.thumbs/*.webp）。index.js 的 /output?w= 用它；
 * 生成不出来时调用方回退原图，所以这里不抛、也不返回 500 语义。
 */
export { ensureThumb, thumbPathFor, resolveFfmpeg } from './media/thumbs.ts';
export type { EnsureThumbOptions, EnsureThumbResult, MediaKind, ThumbUnavailableReason } from './media/thumbs.ts';

/**
 * M5-B：节点 schema 缓存的持久化面。index.js 的 nodeSchema 用它把 /object_info 的结果
 * 落到 node_schema 表 —— 重启后仍命中，省一次 MB 级请求。
 */
export { NodeSchemaCache, createDbSchemaStorage } from './comfy/schema-cache.ts';
export type { NodeSchemaCacheOptions, SchemaStorage } from './comfy/schema-cache.ts';

export { createKoaFetchHandlers } from './entry.ts';
export type { KoaEntryOptions, KoaFetchRoute } from './entry.ts';
