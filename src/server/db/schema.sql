-- dsh-comfy-studio storage schema v1
-- 设计原则：热字段与冷对象分表；所有列表查询有索引可用。
-- 本库是**派生读模型**：权威源是 ~/.dsh/comfy-studio 下的 JSON 与文件本身。
-- 删除的软语义在文件系统层表达（outputs/.trash 回收站 + runs/.tombstone 清单重放），
-- 不在表里放 deleted_* 之类的列——任何写进这里的值都会被下一次全量迁移覆盖回 null。
-- 驱动：node:sqlite (SQLite 3.53.4, 宿主内置)

PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
) STRICT;

-- 运行记录：只放可过滤 / 排序 / 统计的字段
CREATE TABLE IF NOT EXISTS runs (
  prompt_id     TEXT PRIMARY KEY,
  at_ms         INTEGER NOT NULL,
  started_ms    INTEGER,
  finished_ms   INTEGER,
  duration_sec  REAL,
  status        TEXT NOT NULL,
  source        TEXT,
  kind          TEXT,
  recipe        TEXT,
  origin        TEXT,
  request_id    TEXT,
  client_id     TEXT,
  node_count    INTEGER NOT NULL DEFAULT 0,
  workflow_slim INTEGER NOT NULL DEFAULT 0,
  error_msg     TEXT,
  lost_reason   TEXT,
  updated_ms    INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS runs_at        ON runs(at_ms DESC);
CREATE INDEX IF NOT EXISTS runs_status_at ON runs(status, at_ms DESC);
CREATE INDEX IF NOT EXISTS runs_recipe_at ON runs(recipe, at_ms DESC);
CREATE INDEX IF NOT EXISTS runs_kind_at   ON runs(kind, at_ms DESC);

-- 大对象侧表：列表查询永不触碰
CREATE TABLE IF NOT EXISTS run_payloads (
  prompt_id    TEXT PRIMARY KEY REFERENCES runs(prompt_id) ON DELETE CASCADE,
  workflow     TEXT,
  nodes        TEXT,
  outputs      TEXT,
  params       TEXT,
  executed     TEXT,
  output_slots TEXT
) STRICT;

-- 媒体（图库）：路径 / 尺寸 / 缩略图 / 校验和
CREATE TABLE IF NOT EXISTS media (
  id           TEXT PRIMARY KEY,
  prompt_id    TEXT,
  node_id      TEXT,
  slot_index   INTEGER,
  slot_mid     INTEGER NOT NULL DEFAULT 0,
  kind         TEXT NOT NULL,
  source       TEXT NOT NULL,
  abs_path     TEXT NOT NULL,
  rel_dir      TEXT,
  filename     TEXT NOT NULL,
  ext          TEXT,
  bytes        INTEGER NOT NULL DEFAULT 0,
  sha256       TEXT,
  state        TEXT,
  origin       TEXT,
  created_ms   INTEGER NOT NULL,
  mtime_ms     INTEGER NOT NULL,
  width        INTEGER,
  height       INTEGER,
  duration_ms  INTEGER,
  thumb_path   TEXT,
  thumb_state  INTEGER NOT NULL DEFAULT 0,
  raw          TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS media_created      ON media(created_ms DESC);
CREATE INDEX IF NOT EXISTS media_kind_created ON media(kind, created_ms DESC);
CREATE INDEX IF NOT EXISTS media_prompt       ON media(prompt_id);
CREATE INDEX IF NOT EXISTS media_thumb_todo   ON media(thumb_state) WHERE thumb_state = 0;

-- 工作流库
CREATE TABLE IF NOT EXISTS workflows (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  tags       TEXT,
  source     TEXT NOT NULL DEFAULT 'user',
  node_count INTEGER NOT NULL DEFAULT 0,
  updated_ms INTEGER NOT NULL,
  graph      TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS workflows_updated ON workflows(updated_ms DESC);

-- 参数束（2026-11-24 重构后：束 = 某条工作流 + 一组结构性参数）
-- workflow_sig / base_id / bind / ui 是旧「配方」模型的列，保留以兼容历史库快照；
-- 新模型只填 workflow_id / params / defaults / pinned / aliases。
CREATE TABLE IF NOT EXISTS recipes (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  name         TEXT NOT NULL,
  label        TEXT,
  workflow_id  TEXT,
  workflow_sig TEXT,
  base_id      TEXT,
  bind         TEXT,
  params       TEXT,
  defaults     TEXT,
  pinned       INTEGER NOT NULL DEFAULT 0,
  aliases      TEXT,
  ui           TEXT,
  output       TEXT,
  updated_ms   INTEGER NOT NULL,
  raw          TEXT NOT NULL
) STRICT;

-- 索引只留历史就有的那一条：新列（workflow_id / name 组合）上的索引必须在
-- ensureColumns 补完列之后建，否则老库执行本文件时会 no such column。
CREATE INDEX IF NOT EXISTS recipes_kind ON recipes(kind);

-- 任务（替代 jobs.json）
CREATE TABLE IF NOT EXISTS jobs (
  prompt_id TEXT PRIMARY KEY,
  at_ms     INTEGER NOT NULL,
  status    TEXT,
  recipe    TEXT,
  kind      TEXT,
  file      TEXT,
  note      TEXT,
  payload   TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS jobs_at ON jobs(at_ms DESC);

-- 节点 schema 缓存
CREATE TABLE IF NOT EXISTS node_schema (
  base_url   TEXT PRIMARY KEY,
  fetched_ms INTEGER NOT NULL,
  payload    TEXT NOT NULL
) STRICT;

-- 图库全文搜索（FTS5）。虚表不是 STRICT 表，不能套 STRICT 修饰。
-- haystack 由 dao/media.ts 的 mediaHaystack 生成：filename / rel_dir / prompt_id / kind / 尺寸，
-- 并且对 CJK 做字级空格切分——unicode61 把连续汉字当成一个整词，不切的话
-- "雪山" 搜不到 "雪山日出"（实测）。查询侧由 ftsMatchQuery 做同一变换，两侧同构才等价于子串搜索。
-- id UNINDEXED：只用于回连 media，不参与匹配。
CREATE VIRTUAL TABLE IF NOT EXISTS media_fts USING fts5(
  id       UNINDEXED,
  haystack,
  tokenize = 'unicode61'
);
