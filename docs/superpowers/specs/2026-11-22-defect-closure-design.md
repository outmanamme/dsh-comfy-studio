# dsh-comfy-studio 缺陷清零与防漂门禁 — 设计

- 日期：2026-11-22（rev2，并入 builder-check 结论）
- 范围：P1–P8 全清 + 三道防漂门禁
- 用户决定：B 全清档；**P5 拍板 b（先鉴权后判方法）**
- 代码基线：`C:\Users\xuping\.dsh\plugins\dsh-comfy-studio`（下文行号均相对此目录）

## 1. 意图与为什么

上一轮架构分析列出 12 条疑点。逐条回代码核实后：**8 条成立或部分成立，4 条撤回或改判**。
真实的共同形态不是"有 8 个 bug"，而是——

> **声明了意图，没有任何机制强制它。**

对照证据：这个项目凡是有脚本守的地方（parity 逐符号对照、工具 schema 逐字基线、工具顺序断言）一处都没漂；凡是只靠注释与 schema 声明的地方（软删除、事务、FTS 增量、"16 个工具"）全部漂了。

目标分两层：**止血**（8 条修掉，每条一条断言）与**止血带**（补上"声明 → 强制"的机制）。

## 2. 事实基础（8 条实测裁定）

| # | 原判 | 实测结论 | 裁定 |
|---|---|---|---|
| P1 | 同毫秒判新用硬编码反斜杠 | `run-sync.ts:93` 用 `file.slice(file.lastIndexOf('\\') + 1)`；而 `file` 来自 `migrate.ts:106` 的完整路径（同行还要 `statSync(file)`），水位集合存纯文件名（`run-sync.ts:66`）。非 Windows 上 `lastIndexOf` 返回 -1，比对永不相等 | **成立** |
| P2 | FTS 索引不随增量同步 | 根因不是 FTS 没接线：FTS 在 media 落库后统一重建（`migrate.ts:375-378`）。真因是 `run-sync.ts:75` 同步域默认 `['runs','payloads']`，**media 域整个不进增量** | **成立**，根因不同 |
| P3 | 删除无原子性，`tx()` 是死代码 | 媒体/运行记录删除已是两阶段：tombstone 先落盘（`deletion.js:193-199`）→ 动文件 → 启动 `replayTombstones` 幂等收尾。`open.ts:47-61` 的 `tx()` 零调用是**正确选择**：DB 是派生物。真正缺 tombstone 的是工作流/配方删除（`studio-deletion.js` / `recipes.js:584-597` 直接 unlink）。**但 `replayTombstones` 不能直接复用**：`deletion.js:265-270` 用 `MEDIA_RE && insideOutputs` 双闸过滤，workflows/recipes 的清单会被过滤空后 `unlinkSync(tomb)` 并计成功——静默吞掉 | **部分成立**，修法反转且需扩契约 |
| P4 | `deleted_ms` 是死字段 | 成立且更强：DB 是派生物，写进去的值会被下次全量迁移覆盖回 null（`migrate.ts:291`）。真实软删除在文件系统（trash + tombstone）。另：`test/db/fts.test.ts:39` 与 `dao-extra.test.ts:51` 的手写 INSERT 列清单也引用了该列 | **成立**，修法是删列 |
| P5 | 405 先于鉴权 | 成立。真实成本远超预估：`test/entry/parity.test.ts:149-168` 对 **35 条 path** 用无票 DELETE/PUT/PATCH 断言 405 与逐字文案；`test/entry/entry.test.ts:139-145` 是正面契约断言；`scripts/host-smoke.mjs:347-352` 是门禁脚本；另有 `app.test.ts`、`bridge.test.ts`、`assembly.test.ts`、`monitor-stream.test.ts` 四处 | **成立，但成本翻倍** |
| P6 | `need='write'` 恒传 | `issueTicket` 默认 `scope:['read','write']`（`index.js:619`），面板票据同样（`:707`），机制本身正常，只是从未签发过只读票。另 `app.ts:32` 的 `verifyTicket` 签名只收 ticket，method/suffix 传不进去 | **改判**（用法单一） |
| P7 | `CFS_CONNECTION_PROBE_MS>0` 是陷阱 | 默认 0，`index.js:4700-4708` 已完整写明何时能打开。缺的只是打开时的运行时提醒 | **改判** |
| P8 | 注册只重试一次且 effect 嵌套 | `mount.ts:65-77` 只允许一次重试，且重试在 `effect()` 回调内部再调 `attempt`，每重试多套一层 effect | **成立** |

### 已撤回的四条

| 原判 | 实际 |
|---|---|
| 流式出口两套分流 | 不成立：`STREAMING_SUFFIXES` 单点定义（`index.js:3139`），`:3380` 与 `:3483` 都读它 |
| `apply` 不返回 disposer 会漏定时器 | 降级为风格问题：四条资源全部包了 `ctx.effect`（`index.js:4755/4763/4766/4774`） |
| 图库 DB 路径是坑 | 不是坑，是明示的未完成迁移（`index.js:2815-2838`），自报 `supported=false` 回退 |
| 注释写「16 个工具」 | 漂移存在但测试赢了（8 处断言都是 17），只需改注释 |

## 3. 目标 / 非目标 / 反目标

**目标**
1. P1–P8 全部落地修复，每条带一条失败即红的断言。
2. 三道门禁：媒体域进增量同步、事务型意图有单一实现、schema 不承诺代码没做的事。
3. 现有 parity / host-smoke / schema 基线保持全绿。

**非目标**
- 不迁 `handleXxx` 业务 handler 到 `src/server`（C 路线，月级）。
- 不切 `package.json` 的 `exports`（不退役 `index.js`）。
- 不改任何工具参数 schema、不改路由 path。
- **不新增对外签发只读票的入口**（P6 只让既有 scope 机制真的生效；外部脚本的只读票另议）。

**反目标**
- 不为了让 `tx()` "有用"而给 DB 加事务性业务写路径——那会把派生模型变成第二权威源。
- 不为了实现 `deleted_ms` 而把软删除搬进 DB。
- 不为通过 P5 而改 405 文案。

## 4. 约束

1. **权威源不可变**：JSON 是唯一写入口，SQLite 只读派生（`run-sync.ts:1-14`）。
2. **parity 契约**：新旧等价由脚本守；有意破坏必须显式记录（P5 是唯一候选）。
3. **Windows 本机 + npm 跨平台**：本机无感的也必须修。
4. **不新建插件**；脚本增量只落在现有 `scripts/` 与 `test/`。
5. SQLite 3.53.4（`node:sqlite`），支持 `ALTER TABLE DROP COLUMN`。

## 5. 方案取舍

**A 逐条补丁**：约 1 天，风险最低，但三个月后长出同型新坑。
**B 补丁 + 防漂门禁（选定）**：A 的全部加三道门禁，风险中等。
**C 一步切新架构**：排除——新侧只提供装配层，37 条 handler 仍在 `index.js`。

## 6. 逐条设计

### P1 · 跨平台水位键
- **改**：`run-sync.ts:93` 改用 `basename(file)`（`node:path` 已有 `join`，加 `basename`）。
- **不改**：水位语义、`scan`、`shouldInclude` 签名。
- **验收**：单测用 POSIX 路径（`/a/b/c.json`）断言同毫秒判定与 Windows 行为一致；Windows 行为不变。

### P2 · 媒体域进增量同步
- **改**：`RunSyncOptions.only` 联合类型加 `'media'`（`run-sync.ts:36`），默认 `['runs','payloads','media']`；`syncNow` 分两次调 `migrateFromJson`，media 域带目录签名短路。
- **短路签名（自建，不复用 `galleryDirSig`）**：`galleryDirSig`（`index.js:2718-2725`）只返回 `statSync(dir).mtimeMs`，单层；而 media 扫描覆盖 `outputs/` 下**每个任务子目录**，单层 mtime 会漏掉任务目录内新增文件，比现状更糟。故新签名 = `outputs/` 自身 mtime + 每个子目录名/mtime 的聚合（排序后哈希），签名字段在 `run-sync` 内私有。
- **不改**：FTS 重建逻辑（`migrate.ts:375-378` 已正确）。
- **验收**：新增产物后一个同步周期内 `searchMedia` 命中；签名不变时 `report.media.read === 0`。

### P3 · 把 tombstone 模式推广到工作流/配方删除
- **改（三处）**：
  1. 清单格式加 `kind: 'run' | 'workflow' | 'recipe'`（缺省视为 `'run'`，向后兼容）。
  2. `replayTombstones`（`deletion.js:261-274`）按 kind 选闸：`run` 保持 `MEDIA_RE && insideOutputs`；`workflow` 只允许 `workflows/` 根下；`recipe` 只允许 `recipes/{image,video}/` 根下。**任何 kind 下"过滤后为空"都必须报错并保留 tombstone，不得 `unlinkSync` 后计成功**。
  3. `studio-deletion.js` 与 `recipes.js` 删除前先落清单，成功后清；失败留清单由启动重放收尾。
- **连带**：`scripts/cascade-check.mjs:259-272` 断言了 tombstone 格式，需同步更新。
- **不改**：`tx()` 保持业务路径零调用，但在 `open.ts` 注释写明「派生读模型不承担文件系统原子性，文件侧见 deletion.js」。
- **验收**：注入 `unlink` 失败 → 清单存在；重放后目标文件消失、清单被清、第二次跑零动作；**空清单场景必须报错而不是静默成功**。

### P4 · 删掉 `deleted_ms`
- **改**：`schema.sql` 删列与第 2 行「软删除替代物理删除」措辞（改述为「DB 为派生读模型；删除的软语义在文件系统层 trash + tombstone」）；`dao/media.ts` 删白名单条目（`:16`）与 `deletedAt` 映射（`:120`）；`migrate.ts` 从 INSERT 列表移除（`:164`、`:291`）；`test/db/fts.test.ts:39`、`test/db/dao-extra.test.ts:51` 两处手写 INSERT 同步。
- **迁移方式（修正）**：**不升 `schema_version`**。核对事实：该键只在 `migrate.ts:409` 写死 `'1'`、**没有任何读取方**，升版本是空动作。改为幂等探测——`PRAGMA table_info(media)` 含 `deleted_ms` 才执行 `ALTER TABLE media DROP COLUMN deleted_ms`，失败则记 error 不中断迁移。
- **验收**：迁移后 `table_info(media)` 无该列；`test/db/` 全绿；图库与 FTS 测试不变。

### P5 · 405 与 401 的顺序（**已定：走 b**）
- ~~P5-a 保持现状~~（未采用）。
- **P5-b 先鉴权后判方法（已采用）**：无票 + 错方法 → 401；有票 + 错方法 → 405。真实成本：
  | 位置 | 内容 | 处理 |
  |---|---|---|
  | `test/entry/parity.test.ts:149-168` | 35 条 path 无票 DELETE/PUT/PATCH 断言 405 与逐字文案 | 受保护 path 补票；免票 path 保留 |
  | `test/entry/entry.test.ts:139-145` | 正面契约「405 优先于票据校验」 | 断言反转 + 改名 |
  | `scripts/host-smoke.mjs:347-352` | 无票 GET /cancel 断言 405 | 改带票 |
  | `test/http/app.test.ts:65-70`、`:152-157` | 405 文案 + DELETE queue | 按是否带票分类 |
  | `test/http/bridge.test.ts:106-110` | 405 文案 | 同上 |
  | `test/wiring/assembly.test.ts:140-146` | 405 文案逐字 | 同上 |
  | `test/e2e/monitor-stream.test.ts:337-345` | 405 文案 | 同上 |
  | 实现 | `index.js:3384-3391`、`app.ts:134-153` 两处 dispatch | 顺序对调 |
  | 文档 | `app.ts:7-8`、`index.js:916` 的"405 优先"注释 | 改写 |

**已采用 P5-b**。成本从"5 处"修正为"7 个测试文件 + 1 个门禁脚本 + 2 处 dispatch"，并需在 CHANGELOG 显式记录一条 parity 契约的有意破坏。判定顺序改为：命中的 path 先取 need → 验票 → 无票 401 → 有票再判方法 → 405。

### P6 · 让票据 scope 真的生效（最小方案）
- **改**：`app.ts:32` 的 `verifyTicket` 签名扩为 `(ticket?: string, need?: 'read' | 'write') => unknown`；`dispatchMiddleware` 按**该 path 实际声明的方法**取 need（GET → `'read'`，POST → `'write'`）；`index.js:3477` 的硬包改为透传；`index.js:3389`、`:3544` 的 `'write'` 改为按 method 计算。
- **不改**：签发面（`/ticket` 仍发 `['read','write']`，面板照旧）。外部只读票入非目标。
- **验收**：单测直接 `issueTicket({ scope:['read'] })` 造票 → `POST /prompt` 401、`GET /gallery` 200；既有面板票（read+write）全绿。

### P7 · probe 开关打开时出声
- **改**：`index.js:4709` 附近，`probeBudgetMs > 0` 时 `console.warn` 一行，说明「已开启重探：无 host cookie 的调用方将收到 401（见 3abcc59）」。
- **验收**：单测设 env 后断言 warn 被调用一次。

### P8 · 注册重试
- **改**：`mount.ts:61-85` 把重试移到 `effect()` 之外——`effect` 只承担「成功注册 + 返回 disposer」；重试用独立函数做最多 3 次退避（50 / 200 / 800ms），全失败才 `onWarn`。
- **验收**：mock registry 前两次抛错、第三次成功 → 只产生一个 disposer；全失败时 warn 一次。

## 7. 三道门禁

### G1 · 事务型意图必须有单一实现
`tx()` 的真实用途在**全量迁移**：`migrateFromJson` 的六域 UPSERT 目前没有事务包，中途失败会留半迁移状态。给单次迁移包一层 `tx()`，让 API 有真实调用点，同时消灭半迁移窗口。
- **验收**：注入"第 3 域抛错" → 库内行数回滚到迁移前；`tx` 存在调用点。

### G2 · 新产物必须能被检索（修正）
原方案「`COUNT(media) === COUNT(media_fts)`」**拦不住 P2**：P2 缺陷状态下 media 与 FTS 都不动，两个 COUNT 恒相等，门禁是绿的。改为行为断言：
> 写入一个新产物 → 跑一个 sync 周期 → `COUNT(media)` +1 **且** `searchMedia` 能命中它。

- **验收**：该测试在 P2 修复前为红（这就是门禁的意义）。

### G3 · schema 不许承诺代码没做的事
`schema.sql` 顶部只保留事实描述（引擎、PRAGMA、派生定位），删除「软删除/原子/强一致」类承诺词；这类语义统一写在 `docs/` 并指到实现位置。
- **验收**：人工审 `schema.sql` 头部。**不引入词表扫描脚本**（过度设计）。

## 8. 批次、顺序与回滚

| 批次 | 内容 | 风险 | 回滚 |
|---|---|---|---|
| B1 | P1、P7、P8 + 注释 16→17 | 低 | 单文件 revert |
| B2 | G1（tx 接到迁移）、P4（删列 + 幂等 DROP） | 中 | 备份 db 文件 |
| B3 | P2（media 进增量 + 子目录签名）+ **G2** | 中 | 关闭 media 同步域即回现状 |
| B4 | P3（tombstone 扩 kind + 白名单 + cascade-check） | 中 | tombstone 目录可整体删 |
| B5 | P5（依拍板）、P6（need 随方法）+ **G3** | 中高 | 两处 dispatch + 7 个测试文件 |

每批独立跑：`node scripts/selfcheck.mjs`、`scripts/host-smoke.mjs`、`scripts/client-parity.mjs --strict`、`npm test`。

## 9. 验收总表

| 条 | 断言 |
|---|---|
| P1 | POSIX 路径下同毫秒文件只同步一次 |
| P2 | 新产物一个周期内被 `searchMedia` 命中；签名不变时 media 域零读 |
| P3 | 注入失败后清单存在，重放后清零且幂等；**空过滤必须报错** |
| P4 | `table_info(media)` 无 `deleted_ms` |
| P5 | 依拍板：无票错方法 → 401；有票错方法 → 405 |
| P6 | 只读票 POST → 401，GET → 200 |
| P7 | probe>0 时 warn 一次 |
| P8 | 前两次失败第三次成功 → 一个 disposer |
| G1 | 迁移中途抛错 → 行数回滚 |
| G2 | 新产物使 media 行数 +1 且可检索 |
| G3 | `schema.sql` 头部无承诺词 |

## 10. 留给 builder 的决定

- 函数与文件命名、日志文案、测试文件放置。
- 目录签名聚合的具体字段与哈希方式。
- tombstone 清单复用是抽公共函数还是各自内联（倾向抽 `lib/tombstone.js`，先看 `deletion.js` 现有导出面）。
- 各批次提交粒度（约定：一批一提交，不混）。

## 11. 需要你拍板的一件事

**P5 走 a 还是 b**（真实成本已按 builder-check 重算）：

- **a 保持 405 优先**：零改动。坑不真关，但泄漏面是"某 path 支持哪些方法"，而路径表在源码里本就公开。
- **b 先鉴权后判方法**：真正关掉未授权枚举。代价 7 个测试文件 + 1 个门禁脚本 + 2 处 dispatch，并显式记录一条 parity 契约的破坏。

其余七条与三道门禁按本文件执行，不再回问。
