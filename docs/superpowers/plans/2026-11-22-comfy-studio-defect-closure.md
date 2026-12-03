# Comfy Studio 缺陷清零与防漂门禁 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 关掉 P1–P8 八条已核实缺陷，并把「声明了意图却没有机制强制」这条根因用三道门禁堵住。

**Architecture:** 不改 `package.json` 的 `exports`、不迁业务 handler、不动工具 schema。修法沿用项目既有模式：文件系统的原子性用 tombstone（不是 SQLite 事务），DB 保持派生读模型，鉴权收敛到「先验票再判方法」。

**Tech Stack:** Node ≥22（`node:sqlite`、`node --test`）、Koa（仅装配层）、纯 ESM 根目录模块 + `src/` TS。

**Spec:** `docs/superpowers/specs/2026-11-22-defect-closure-design.md`

## Global Constraints

- **权威源**：JSON 文件唯一写入口，SQLite 只读派生（`src/server/services/run-sync.ts:1-14`）。任何任务都不得让 DB 承担业务写。
- **不新增路由 path**，不改任何工具参数 schema。
- **405 文案**必须保持 `'只支持 ' + 方法 join(' / ')` 的逐字形态（`src/server/http/app.ts:19-21`）。
- **跨平台**：所有路径处理必须同时通过 Windows 与 POSIX 形态（P1 的根因就在这里）。
- **测试跑法**：`node --test <file>`；全量 `npm test`。
- **回归门禁**（每任务收尾都跑）：`node scripts/selfcheck.mjs`、`node scripts/host-smoke.mjs`、`node scripts/client-parity.mjs --strict`。
- **提交**：一个任务一次提交，前缀 `fix(comfy-studio):` 或 `feat(comfy-studio):`，不混批次。

## Review Focus

这些是 spec 隐含、但任何任务的测试都不会自动覆盖的输入类。每一条都要落到它所属任务的断言里。

1. **POSIX 路径**：水位键用 `lastIndexOf('\\')` 在非 Windows 上退化为整串 → 同毫秒文件每轮重复 UPSERT（Task 1）。
2. **空删除清单**：`replayTombstones` 过滤后为空仍 `unlinkSync(tomb)` 并计成功 → 清单被静默吞掉、文件永久留下（Task 7）。
3. **同 path 多方法时的 need**：`queue`、`library` 同时有 GET 与 POST，按 path 取 need 会取错（Task 8）。
4. **老库带 `deleted_ms` 列**：新 schema 建库不带列、老库带列，两条路径都必须能跑（Task 5）。
5. **深层新增文件**：media 扫描覆盖 `outputs/<promptId>/` 子目录，单层目录 mtime 签名会漏掉它们（Task 6）。

---

## Task 1: P1 — 水位键改 basename

**Files:**
- Modify: `src/server/services/run-sync.ts:16`（import）、`:88-94`（`shouldInclude`）
- Test: `test/services/sync.test.ts`

**Interfaces:**
- Consumes: `createRunSync({ stateDir, db, intervalMs, only?, onError? })`（不变）
- Produces: 无新导出；`shouldInclude(file, mtimeMs)` 的语义改为「file 可为完整路径，内部按 basename 比对」

- [ ] **Step 1: 在 `test/services/sync.test.ts` 追加失败测试**——用 POSIX 形态的完整路径断言同毫秒判定：

```ts
test('水位键跨平台：POSIX 完整路径与同名文件判等', () => {
  // 目标：同一毫秒下，已在水位集合里的文件不再算"新"
  // 用一个临时 stateDir 与两个 mtime 相同的 runs/*.json 构造
});
```
断言要点：第二次 `syncNow()` 的 `report.runs.written === 0`（现状在 POSIX 路径下会是 2）。

- [ ] **Step 2: 运行确认失败**：`node --test test/services/sync.test.ts` → 期望红。
- [ ] **Step 3: 实现**：`import { basename, join } from 'node:path'`；把

```ts
return !atWatermark.has(file.slice(file.lastIndexOf('\\') + 1));
```
改为
```ts
return !atWatermark.has(basename(file));
```

- [ ] **Step 4: 跑通**：`node --test test/services/sync.test.ts` → 绿；再跑 `node --test test/services/`。
- [ ] **Step 5: 提交**：`git commit -m "fix(comfy-studio): 水位键改用 basename，修复非 Windows 上同毫秒文件重复同步"`

---

## Task 2: P8 — 注册重试移出 effect

**Files:**
- Modify: `src/server/http/mount.ts:56-88`
- Test: 新建 `test/http/mount-retry.test.ts`

**Interfaces:**
- Consumes: `mountOnConnection(registry: FetchRouteRegistry, options: MountOptions): MountedRoute[]`（签名不变）
- Produces: `MountOptions` 新增可选 `maxAttempts?: number`（默认 3）与 `retryDelaysMs?: readonly number[]`（默认 `[50, 200, 800]`）；返回的 `MountedRoute[]` 形状不变

- [ ] **Step 1: 写失败测试**：mock registry 前两次 `register` 抛错、第三次成功；断言
  - `mountOnConnection` 返回该 path；
  - `effect` 回调只被调用 **1 次**（现状会累积多层）；
  - `onWarn` 未被调用。
  再加一条：三次全失败 → `onWarn` 恰好 1 次。

- [ ] **Step 2: 确认失败**：`node --test test/http/mount-retry.test.ts` → 红（effect 调用次数与 warn 次数对不上）。
- [ ] **Step 3: 实现**：把重试循环移到 `effect()` 外层——

```ts
const attempt = (index: number): void => {
  let failed: unknown;
  effect(() => {
    try { registry.register({ path, methods, requestBody: 'buffered', fetch: handler }); }
    catch (error) { failed = error; }
    return () => {};
  }, 'comfy-studio route ' + path);
  if (failed === undefined) return;
  if (index + 1 >= maxAttempts) { onWarn?.('register ' + path, failed); return; }
  const timer = setTimeout(() => attempt(index + 1), delays[index] ?? delays[delays.length - 1]);
  timer?.unref?.();
};
attempt(0);
```
注意：每次 `attempt` 只在**失败**时才多注册一层空 effect，成功即停；`retried` 布尔删除。

- [ ] **Step 4: 跑通**：`node --test test/http/mount-retry.test.ts` 与 `node --test test/http/`。
- [ ] **Step 5: 提交**：`git commit -m "fix(comfy-studio): 路由注册重试移出 effect，改为三次退避"`

---

## Task 3: P7 — probe 开关打开时告警 + 注释 16→17

**Files:**
- Modify: `index.js:4709-4711`（warn）、`:72`、`:4580`（注释）、`src/server/plugin.ts:107`、`src/server/tools/registry.ts:337`
- Test: 新建 `test/wiring/probe-warning.test.ts`

**Interfaces:**
- Produces: `index.js` 新增导出 `connectionProbeWarning(budgetMs: number): string | null`——`budgetMs > 0` 时返回告警文案，否则 `null`（纯函数，便于单测）

- [ ] **Step 1: 写失败测试**：`connectionProbeWarning(0) === null`；`connectionProbeWarning(500)` 含 `'401'` 与 `'3abcc59'`。
- [ ] **Step 2: 确认失败**：`node --test test/wiring/probe-warning.test.ts` → 红（导出不存在）。
- [ ] **Step 3: 实现**：加纯函数并在 `probeBudgetMs > 0` 时 `console.warn(...)` 一次；同一次提交里把四处「16 个工具」注释改为 17。
- [ ] **Step 4: 跑通** + `node scripts/host-smoke.mjs`（它加载 `index.js`，能抓出语法/导出问题）。
- [ ] **Step 5: 提交**：`git commit -m "fix(comfy-studio): probe 重探开启时告警；注释工具数订正为 17"`

---

## Task 4: G1 — tx 接到全量迁移

**Files:**
- Modify: `src/server/db/migrate.ts:100-182`（包一层 `db.tx`）、`src/server/db/open.ts:44-47`（注释写明用途边界）
- Test: 新建 `test/db/migrate-tx.test.ts`

**Interfaces:**
- Consumes: `DbHandle.tx<T>(fn: () => T): T`（已存在，零调用）
- Produces: `migrateFromJson` 内部改为 `return db.tx(() => { …六个域… })`；返回的 `MigrateReport` 形状不变

- [ ] **Step 1: 写失败测试**：
  - (a) `handle.tx(() => { INSERT …; throw new Error('boom') })` → 该行不存在（验证回滚语义）；
  - (b) 传一个包装过的 `DbHandle`（`tx` 计数），调 `migrateFromJson`，断言 `txCalls === 1`（现状 0）。
- [ ] **Step 2: 确认失败**：(b) 红。
- [ ] **Step 3: 实现**：`migrateFromJson` 主体包进 `db.tx(() => {...})`；`open.ts` 的 `tx` 注释补一句「业务写路径不在此处：文件系统原子性见 deletion.js 的 tombstone」。
- [ ] **Step 4: 跑通**：`node --test test/db/` + `node scripts/selfcheck.mjs`。
- [ ] **Step 5: 提交**：`git commit -m "feat(comfy-studio): 全量迁移包进 db.tx，消除半迁移窗口"`

---

## Task 5: P4 + G3 — 删掉 deleted_ms，schema 只陈述事实

**Files:**
- Modify: `src/server/db/schema.sql:2`（措辞）、`:51`（列）、`src/server/db/dao/media.ts:16`、`:120`、`MediaFull` 类型、`src/server/db/migrate.ts:161-170`（INSERT 列）、`:291`（值）
- Modify（测试联动）: `test/db/fts.test.ts:39`、`test/db/dao-extra.test.ts:51`
- Test: 新建 `test/db/drop-deleted-ms.test.ts`

**Interfaces:**
- Produces: `media` 表不再有 `deleted_ms`；`MediaFull` 不再有 `deletedAt`；新增内部函数 `dropLegacyColumns(db): string[]`（在 `open.ts` 或 `migrate.ts`，返回实际删掉的列名，供日志/断言）

- [ ] **Step 1: 写失败测试**：
  - 建一个旧库（含 `deleted_ms` 列），跑迁移 → `PRAGMA table_info(media)` 不含该列，且原有行仍在；
  - 新库跑迁移 → 不报错、`dropLegacyColumns` 返回 `[]`。
- [ ] **Step 2: 确认失败**：`node --test test/db/drop-deleted-ms.test.ts` → 红。
- [ ] **Step 3: 实现**：
  - `schema.sql` 删列；第 2 行改为「DB 为派生读模型；删除的软语义在文件系统层（trash + tombstone）」；
  - `openDb` 建表后调用 `dropLegacyColumns`：`PRAGMA table_info(media)` 命中 `deleted_ms` 才 `ALTER TABLE media DROP COLUMN deleted_ms`，失败记 error 不中断；
  - `dao/media.ts` 删白名单与 `deletedAt` 映射；`migrate.ts` 删 INSERT 列与取值；两处测试的手写 INSERT 同步。
  - **不升 `schema_version`**（该键只写不读，见 spec §6 P4）。
- [ ] **Step 4: 跑通**：`node --test test/db/` + `node scripts/selfcheck.mjs`。
- [ ] **Step 5: 提交**：`git commit -m "refactor(comfy-studio): 移除 media.deleted_ms 死列，schema 只陈述事实"`

---

## Task 6: P2 + G2 — media 进增量同步

**Files:**
- Modify: `src/server/services/run-sync.ts:31-46`（`only` 类型与默认）、`:96-120`（`syncNow` 分域）、新增目录签名函数
- Test: `test/services/sync.test.ts`（扩展）+ 新建 `test/services/media-sync.test.ts`

**Interfaces:**
- Produces: `RunSyncOptions.only?: Array<'runs' | 'payloads' | 'media'>`，默认 `['runs','payloads','media']`；内部 `outputsSignature(stateDir): string`
- Consumes: `migrateFromJson({ stateDir, db, shouldInclude, only })`（`only` 已是 `keyof MigrateReport` 子集，media 已支持，无需改 `migrate.ts`）

- [ ] **Step 1: 写失败测试（这就是 G2 门禁）**：
  - 造一个 `outputs/.meta/` 侧车 → `syncNow()` → `COUNT(media)` +1 **且** `searchMedia(db,'<文件名片段>')` 命中；
  - 连续两次 `syncNow()` 且目录未变 → 第二次 `report.media.read === 0`；
  - 在 `outputs/<promptId>/` 子目录里新增一个文件 → 签名变化，第三次同步能看见它。
- [ ] **Step 2: 确认失败**：`node --test test/services/media-sync.test.ts` → 红（media 域从未进增量）。
- [ ] **Step 3: 实现**：
  - `outputsSignature`：`outputs/` 自身 mtime + 每个一级子目录名与 mtime 排序后哈希（**不用 `galleryDirSig`，它只有单层 mtime**）；
  - `syncNow` 分两次调 `migrateFromJson`：先 `['runs','payloads']`（每 tick），再在签名变化时跑 `['media']`；
  - 签名按实例存字段 `lastOutputsSig`。
- [ ] **Step 4: 跑通**：`node --test test/services/` + `node scripts/selfcheck.mjs`。
- [ ] **Step 5: 提交**：`git commit -m "feat(comfy-studio): 媒体域进增量同步，新增产物一个周期内可检索"`

---

## Task 7: P3 — tombstone 扩 kind，空清单必须报错

**Files:**
- Modify: `deletion.js:239-277`（`replayTombstones` 按 kind 分闸 + 空清单报错）、`:148-153`（`writeLedger` 保持不变）
- Modify: `studio-deletion.js:28-118`（`deleteWorkflowWithRecipes` 落清单）、`:139`（`deleteOneRecipe`）
- Modify: `recipes.js:549`（`deleteRecipe`）、`:584`（`deleteRecipesBySignature`）
- Modify: `scripts/cascade-check.mjs:259-273`（断言新格式）
- Test: 新建 `test/services/tombstone-kinds.test.ts`

**Interfaces:**
- Produces: tombstone 清单形状 `{ kind: 'run' | 'workflow' | 'recipe', id, files, slots, at }`（`kind` 缺省视为 `'run'`，向后兼容）
- Produces: `replayTombstones` 新增返回值字段 `skipped`（被跳过的清单数）
- Consumes: `deletion.js` 现有的 `removeMedia` / `trashTarget` / `insideOutputs`

- [ ] **Step 1: 写失败测试**：
  - 清单 `{kind:'workflow', files:['<workflows>/x.json']}` → 重放后文件消失；
  - 清单 `{kind:'workflow', files:['<outputs>/a.png']}`（越界）→ **不删任何东西且清单保留、`skipped` 计数 +1**；
  - 清单 `{kind:'recipe', files:[]}` → **报错/计 skipped，不得 `unlinkSync(tomb)`**；
  - 旧格式（无 `kind`）→ 行为与今天一致。
- [ ] **Step 2: 确认失败**：`node --test test/services/tombstone-kinds.test.ts` → 红（今天会被静默吞掉）。
- [ ] **Step 3: 实现**：`replayTombstones` 里按 `plan.kind` 选闸（`workflows/` 前缀、`recipes/{image,video}/` 前缀、或原有 `MEDIA_RE && insideOutputs`）；过滤后为空则 `skipped += 1; continue`（保留清单）；`studio-deletion` 与 `recipes` 的删除前先写清单、成功后删清单。
- [ ] **Step 4: 跑通**：`node --test test/services/` + `node scripts/cascade-check.mjs`。
- [ ] **Step 5: 提交**：`git commit -m "fix(comfy-studio): tombstone 支持工作流/配方删除，空清单不再静默成功"`

---

## Task 8: P6 — need 随方法生效

**Files:**
- Modify: `src/server/http/app.ts:32`（签名）、`:134-160`（`dispatchMiddleware` 取 need）
- Modify: `index.js:3389`、`:3477`、`:3544`
- Modify: `src/server/http/types.ts`（`VerifyTicket` 类型）
- Test: 新建 `test/http/ticket-scope.test.ts`

**Interfaces:**
- Produces: `verifyTicket?: (ticket?: string, need?: 'read' | 'write') => unknown`
- Produces: need 推导规则——**按该 path 上本次请求的实际方法**：`GET` → `'read'`，`POST` → `'write'`。`queue` / `library` 这类同 path 双方法必须在方法确定后再取 need。

- [ ] **Step 1: 写失败测试**（这正是 Review Focus #3）：
  - 只读票 `GET /library` → 200；
  - 只读票 `POST /library` → 401；
  - 读写票两者皆 200；
  - `/status` 免票仍然 200。
- [ ] **Step 2: 确认失败**：`node --test test/http/ticket-scope.test.ts` → 红（只读票打 POST 目前是 200）。
- [ ] **Step 3: 实现**：`dispatchMiddleware` 先算 `method = ctx.method.toUpperCase()`，再 `need = method === 'GET' ? 'read' : 'write'`，然后 `verifyTicket(ticket, need)`；`index.js` 三处同步。
- [ ] **Step 4: 跑通**：`node --test test/http/` + `node scripts/host-smoke.mjs`。
- [ ] **Step 5: 提交**：`git commit -m "feat(comfy-studio): 票据 scope 按请求方法生效"`

---

## Task 9: P5-b — 先鉴权，再判方法

**Files:**
- Modify: `index.js:3384-3391`（`toFetchRoute` 的判定顺序）、`:916`（注释）、`:3521-3563`（webServer 分支同改）
- Modify: `src/server/http/app.ts:7-8`（注释）、`:134-160`（顺序）
- Modify（断言）: `test/entry/parity.test.ts:149-168`、`test/entry/entry.test.ts:139-145`、`test/http/app.test.ts:65-70` 与 `:152-157`、`test/http/bridge.test.ts:106-110`、`test/wiring/assembly.test.ts:140-146`、`test/e2e/monitor-stream.test.ts:337-345`、`scripts/host-smoke.mjs:347-352`
- Modify: `CHANGELOG.md`（记录有意破坏的 parity 契约）

**Interfaces:**
- Produces: 判定顺序成为「确定 path → 取 need → 验票（失败 401）→ 判方法（失败 405）→ handler」。免票 path（`status/output/view/ticket`）不受影响。

- [ ] **Step 1: 改测试先行（把契约钉住）**：
  - `entry.test.ts:139-145` 改名并反转：「先验票再判方法：无票 + 错方法 → 401」；
  - `parity.test.ts:149-168`：循环内按 `PUBLIC_SUFFIXES` 分流——免票 path 仍断言 405 + 文案；受保护 path 断言 401；
  - `app.test.ts`、`bridge.test.ts`、`assembly.test.ts`、`monitor-stream.test.ts`：给"错方法"用例补 `x-cfs-ticket`（有票时仍 405 且文案逐字）；
  - `host-smoke.mjs:347-352`：`/cancel` 的 GET 改为带票（或改成断言 401 并另加一条带票 405）。
- [ ] **Step 2: 跑一遍确认全红**（此时实现还是旧顺序）。
- [ ] **Step 3: 实现**：两处 dispatch 把票据校验提到方法判定之前；注释与 CHANGELOG 同步。
- [ ] **Step 4: 跑通**：`node --test test/` + 三个门禁脚本（`selfcheck` / `host-smoke` / `client-parity --strict`）。
- [ ] **Step 5: 提交**：`git commit -m "feat(comfy-studio)!: 先验票再判方法，关闭未授权方法枚举"`
  提交体里写清：这是有意的 parity 契约变更，免票 path 行为不变。

---

## 收尾验收（全部任务完成后）

- [ ] `npm test` 全绿
- [ ] `node scripts/selfcheck.mjs`、`node scripts/host-smoke.mjs`、`node scripts/client-parity.mjs --strict` 全绿
- [ ] `node scripts/cascade-check.mjs` 全绿（tombstone 新格式）
- [ ] 用真实库跑一次 `node scripts/db-migrate.mjs`，确认 `PRAGMA table_info(media)` 无 `deleted_ms` 且行数不变
- [ ] 面板手动过一遍：打开 → 队列 → 图库搜一个刚生成的产物 → 删除一条工作流
