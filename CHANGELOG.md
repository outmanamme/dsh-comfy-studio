# CHANGELOG

## 1.0.0 — 2026-11-21

### 修复：E2E 全量测试发现的两处

- **点击缺少节点图的运行记录会抛异常**：`record.workflow` 为 `{}` 的记录（旧版瘦身 / 运行中占位）点开时，`openWorkflowOnCanvas` 先 `normalize({})` 再判空，异常直接冒到 click handler——控制台报「无法识别的格式」，画布不变、也没有提示。现在空图在 `normalize` 之前用 `isEmptyGraph()` 拦下，落到既有的「这条记录没有可用的节点图」提示。
- **空画布点「校验」换回 500**：前端把空对象发给 `POST prompt`，服务端 `prepareWorkflow` 只判 `!raw`，`{}` 是 truthy，于是 `normalizeWorkflow` 抛普通 Error 被当成 500，面板把技术文案原样弹给用户。现在前端空画布本地拦截（提示先加节点或载入模板），服务端对 `{}` / `[]` / 标量一律 400「缺少 workflow」。

架构重构（M0–M6）。**Agent 调用面与 HTTP 契约零变化**：16 个 `comfy_*` 工具的名字/参数/schema 逐字不变，33 条路由的路径/方法/响应字段逐条对齐。

### 存储层：文件系统 → SQLite

- `node:sqlite`（宿主内置 SQLite 3.53，零 native 依赖）建库 `~/.dsh/comfy-studio/studio.db`，DDL 含 runs / run_payloads / media / workflows / recipes / jobs / node_schema / media_fts 与 12 个索引。
- 全量迁移真实数据并对账：510 runs / 284 media / 22 workflows / 31 recipes / 80 jobs，**逐条 zero diff**。
- `listRuns(limit=20)`：**38.8ms → 0.07ms（521×）**；5000 条时不再线性劣化。
- 热字段与冷对象分表（`run_payloads`），列表查询不再触碰 `workflow/nodes/outputs`。
- 双写策略：JSON 仍为准，增量同步（水位 + 同水位文件名集合）追平 SQLite，避免「写一半」的中间态。
- FTS5 图库搜索（`media_fts`），查询串走短语转义（`-` 等 FTS5 运算符不再炸）。

### 传输层：单文件路由 → Koa（开关式）

- `src/server/http/`：`createApp`（Koa 3）+ Fetch↔Node 桥 + 按 path 合并注册。
- `src/server/entry.ts`：ROUTES → 31 条 `{path, methods, fetch}`，405/401 文案与旧实现逐字一致。
- 开关 `CFS_USE_KOA=1` 才走 Koa，默认仍是旧 `toFetchDispatch`；装配器缺失/抛错时静默回退，面板不会整片 401。
- 新增 `runtimeDiagnostics()`：回报 `http: koa|dispatch`、`tools: registry|inline`，排障不用猜。
- 新增**流式出口** `toStreamingFetchHandler`：真 ReadableStream，SSE 前置条件（默认关闭，现有路由零变化）。

### 工具层：schema 单源

- 16 个工具的定义搬进 `src/server/tools/registry.ts`（`TOOL_SPECS`），执行体仍只有一份（`legacyRunMap()` 注入 runtime）——工具层保持薄封装。
- `src/server/tools/execute.ts`：`toLosslessJson` / `withToolCancellation` 与旧实现逐字等价（含「调用前已 abort 则照常跑完」的既有语义）。

### 前端：404KB 单文件 → 模块化 TS

- 7610 行 `client.js` 拆成 `src/client/{shared,features/{graph,json-tree,gallery,jobs,recipes,creator},app,styles}`，12 个 CSS 从 JS 模板串抽离（51,462 字符，级联顺序逐字节可验）。
- 组件沿用 `h()`（不写 JSX）：Node 24 的 type-stripping 不支持 `.tsx`，而验收依赖源码直跑。
- **React 保持 external**：`require('react')` 由宿主提供，构建期有「禁止直接 import react」门禁。
- 产物 `dist/client.js`（360KB，旧 395KB）：`window.__ModuleLoader__.load({id, factory(require)})` 形态不变。
- 逐符号等价：`scripts/client-parity.mjs` 装载旧实现做基线，**178 个符号全等**（132 个函数有按值样本、19 个组件有渲染树样本），首屏 30 种 class 逐一相同。

### 工程化

- TypeScript 5.9（`tsc --noEmit` 双配置）+ esbuild 0.28（`node build.mjs` 亚秒构建）。
- 测试 **309 例**（从 4 例起步），含 red-green 验证；离线脚本全绿。
- 修掉 M0 基线里唯一的红：`template-check` —— 5 份 H3 出厂模板归位到 `workflows/h3/`，断言改为「出厂是硬要求、用户迁移的 override 可选」。
- 清理 70 个 `.bak`（5.63MB），清单留档；M0 快照内的 36 个不动。

### 已知限制

- 未在真实宿主进程内验证（重启会中断会话）。Koa 装配的离线证据：31 path / 401 / 405 文案逐字对齐 + 假宿主 host-smoke 两态 72/72。
- Koa 桥的 SSE 已具备流式出口，但 `/monitor` 仍是轮询（前端切换需要浏览器验证）。
- `dist/client.js` 未 minify；180KB 目标留给下一轮性能专项。
