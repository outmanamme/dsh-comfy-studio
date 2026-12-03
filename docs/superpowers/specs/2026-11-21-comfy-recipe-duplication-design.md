# 配方 / 工作流重复条目治理（方案 C）

- 日期：2026-11-21
- 版本：v2（吸收 builder-check 评审，推翻 v1 的「39 处参数分歧」结论）
- 状态：待批准
- 影响模块：comfy-studio 插件（服务端 comfy.js / recipes.js / index.js / 新增 signature.js；客户端 src/client/app/Page.ts 与 features/graph/model.ts）+ 一次性数据清理

## 1. 意图与为什么

在面板的「工作流 / 配方」树里，同一张图会反复出现，条目名还越长越怪（`X · 配方 · 工作流`）。用户要的是：**一个工作流只出现一次，它下面只挂真正属于它的配方**。

四条确定性机制叠出了这个现象：

**① 载入配方后绑定丢失。** `openWorkflowOnCanvas` 内部 `setLibId(undefined)`（Page.ts:1952），`openRecipeOnCanvas`（Page.ts:1984-1993）与 `applyRecipeParams`（Page.ts:652）载入后只恢复 canvasRecipe，没有恢复 libId。

**② 保存时找不到绑定就新建工作流，名字层层拼接。** `saveAsRecipe` 的 `newWorkflow()` 在 workflowId 为空时 `POST library` 新建，名字是 `label + ' · 工作流'`（Page.ts:1757-1765）；画布 label 早已被拼上 `' · 配方'`。配方 id = `sha256(kind:name)`（recipes.js:186），名字多一层就是新文件，永不自愈。服务端 `saveLibrary` 无 id 就 `wf-<时间戳>` 新建，没有任何签名或内容级去重（comfy.js:835-849）。

**③ 同签名的多个条目把同一份配方清单重复渲染。** `wfNodes.map`（Page.ts:3367）每渲染一个库条目，就挂上 `recipesBySig.get(node.signature)` 的**全量**配方（Page.ts:3372-3373）。签名只看节点类型与连线拓扑（recipes.js:56-70），同拓扑必然共签名 —— A/B/C 三个**真实不同**的单支工作流，每组都列出同一份 `A / B / C` 清单。

**④ 库条目有两种形状：完整参数版与纯形态空壳。** 浏览器端 `saveAsWorkflow` / `saveAsRecipe` 先过 `stripWorkflowParams`（Page.ts:1732、1760；`features/graph/model.ts:130-144`），**只留连线引用，标量参数全部剥掉**；工具 `comfy_workflow_save`（index.js:3709）与早期保存则是完整参数。同一张图因此存在两套互不相等的字节，看着像两个版本。

### 实测（2026-11-21，`~/.dsh/comfy-studio` 真实数据）

| 条目 | 节点 | 标量参数 | 连线 | `__ui` | 判定 |
|---|---|---|---|---|---|
| `wf-mwp06ali`（16:59，「合并后唯一本体」） | 10 | **39** | 15 | 0 | 完整本体 |
| `wf-mwqf7hyx`（21:05，「… · 工作流」） | 10 | **0** | 15 | 10 | 纯形态空壳 |
| `wf-mwqf6yj0`（21:04，「… · 配方 · 工作流」） | 10 | **0** | 15 | 10 | 纯形态空壳，与 7hyx 字节同形 |
| `wf-mwqh6z54/5k/6n`（A/B/C 单支） | 13 | 39 | 18 | 0 | 三个真实本体 |

关键证据：`wf-mwqh6z*` 的 `Krea2RegionalBuilder` 带 39 项参数；7hyx 里同一节点只剩 `{"clip":["2",0]}`，`base_prompt` / `width` / `height` 全部消失。

结论修正：v1 说的「7hyx 与本体有 39 处参数分歧，需用户决定」**不成立** —— 差异全是「B 侧无值」，7hyx 是剥参数产物，没有任何属于它的参数改动。它可以无条件并入 `wf-mwp06ali`。

签名 `bed2fa8ee01a` 下 A/B/C 三条互不相等且各自与同名配方差异为 0，是三个真实变体，**必须全留**。这条否掉了「按签名去重」的做法。

配方侧 `recipes/image` 16 个文件中：`3a196420`（`… · 配方`）与 `98ac30f0`（`…（站姿）`）都只是 `wf-mwp06ali` 的 2 处参数变体，加上 `8ca27cd0….bak-….json` 备份（被 `loadRecipes` 的 `.json` 后缀规则当成正常配方加载，recipes.js:267），是 7 条里的 3 条噪音；真变体 4 条（大头 / 半身 / 仰视 / 背后）。`wf-mwqeql6b` + `c1ff9693` 是 `test-1` 测试残留套娃。16 个 image 配方文件中 **0 个含 `workflowId`**（`saveRecipe` 载荷白名单没有该字段，recipes.js:348-361）。

## 2. 目标 / 非目标 / 反目标

**目标**

- 面板每组只渲染一次；一个工作流条目只挂 `workflowId` 指向它的配方。
- 「载入配方 → 存到库」写回原工作流，不新增条目。
- 名字不再被自动拼接 `· 配方` / `· 工作流`。
- 纯形态空壳条目自动并入参数完整本体，不产生新组头。
- 备份文件（`.bak-*`）不再被加载。
- 现存冗余一次性清理，可回滚。

**非目标**

- 不换存储（仍是文件 + studio.db，不动 schema）。
- 不改 `recipe id = sha256(kind:name)`：改名等于新配方，语义保留。
- 不改树与画布的视觉风格，只加「折叠副本 / 合并 / 待归属」入口。
- 不碰 ComfyUI 运行时，不改任何节点的实际参数。
- **不修**「`comfy_run(library_id)` 拿空壳条目提交会缺参」这个既有缺陷（见 §6 B 选项，若选 B 则该缺陷由形态统一顺带修掉）。

**反目标（技术跑通也算失败）**

- 修完后「载入配方 → 另存」仍会增长条目数。
- 清理误删 A/B/C 这类真实变体。
- 复用/合并时把参数更全的一侧洗成空壳。
- 需要用户长期记住新纪律才不出脏数据。

## 3. 约束

- Windows，12GB 显卡；插件以 `file:` 注册在 `~/.dsh/plugins/dsh-comfy-studio`，profile 下另有 node_modules 副本。**改源码后必须 `npm run build` 重建 dist，并在 profile 目录 `pnpm install` 同步副本**，否则界面不变。
- ESM。`recipes.js → submit.js → comfy.js` 已存在，**comfy.js 不得反向 import recipes.js**（成环）。新模块必须加进 `package.json` 的 `files` 白名单。
- 客户端源码在 `src/client`，另有编译产物 `client.js` / `dist/client.js`；构建走 `build.mjs`，测试 `node --test`，类型 `tsc --noEmit`。
- 不新增第三方依赖。
- 没有 git commit 推送授权：只落文件，不提交。

## 4. 方案与选择

- **A 只清数据**：产生器仍在，仓库里已有上一轮清理留下的 `_backup_20261121_dedup` 而冗余已复发，单独做没有意义。
- **B 只堵源头**：新增载荷立刻生效，但树上现存脏条目仍在，用户看不到改善。
- **C = B + 一次性清理 + 面板归属分组（已选）**：先堵产生器，再清存量，最后让可见面按「工作流 → 它的配方」正确分组。

## 5. 已定的实现决策

### D1 抽出签名模块，断开循环依赖
新增 `signature.js`：迁入 `workflowSignature`（recipes.js:56-70）与 `raceWithTimeout`。`recipes.js` 改 `export { workflowSignature } from './signature.js'`，对外 API 与现有测试不动。`comfy.js`、`index.js` 从 `signature.js` import。同步加进 `package.json files`。

### D2 保存去重：形态副本并入，真实变体照建
`comfy.js saveLibrary(entry, options)`，无 `id` 时按顺序：

1. 算签名 → 取同签名候选集。
2. 用 D7 的三级判定比每个候选：`canonical 全等` 或 `形态副本` → 命中。
3. 命中：**写盘取参数更全的一侧**（若调用方条目参数少于命中条目，则只合并形态与 `__ui`，保留命中条目的全部参数；反之用调用方参数），返回 `{reused: true, id, name}`。
4. 未命中：`wf-<时间戳>` 新建。
5. `options.newCopy === true`（工具参数 `new_copy`）跳过复用，强制新建，供「我要一条独立命名的同形态条目」用。
6. 复用命中时**不采用调用方 name**，回执带 `requestedName` 供提示。

`POST library` 与 `comfy_workflow_save` 共用这一条路径。

### D3 配方记录所属工作流
`saveRecipe` 载荷增加可选 `workflowId`（`saveRecipeCore` 签名校验通过后写入；HTTP 与工具同一实现）。历史配方无该字段，读取时回退服务端归属计算（D11）。

### D4 本体判定（只在服务端实现）
候选集按序：① 被最多配方 `workflowId` 显式指向；② 参数更全（标量参数数多者优先，空壳排后）；③ `birthtimeMs` 回退 mtime 最早；④ id 字典序最小。实现放 `signature.js`，单测覆盖判定表。

### D7（重写）三级等价判定
服务端唯一实现，D2 / D9 / D10 共用：

1. **冗余**：去 `__ui` 后 canonical 完全相等 → 直接合并。
2. **形态副本**：`class_type` 集合、连线集合、`__ui` 拓扑相同，且一侧的标量参数集是另一侧的子集（缺失项只在参数更全的一侧有值）→ 合并，方向固定为参数更全的一侧。实测 7hyx / 6yj0 对 mwp06ali 命中这一档。
3. **真实变体**：同键不同值，或互有对方没有的键 → **不自动合并**，进人工核对清单（附差异键清单）。A/B/C 命中这一档，不会被误杀。

### D9 合并动作一次调用
新增 `POST library/merge {from: string[], into: string}`：校验 `into` 存在、`from` 与 `into` 命中 D7 第 1 或第 2 档（否则 409 并列出差异键），把 `from` 上被 `workflowId` 指向的配方重绑到 `into`，再删 `from` 条目（不走 `recipes:'delete'`）。返回重绑与删除清单。工具侧新增 `comfy_workflow_merge`。

### D10 一次性清理（脚本，dry-run 优先）
落 `%TEMP%`，跑完删除：

1. 备份 `workflows/` 与 `recipes/` 到 `~/.dsh/comfy-studio/_backup_<ts>_dedup2/`。
2. **先**给每份配方补写 `workflowId`（按「参数差异最小且唯一最小」判定；并列的跳过并记录）—— 必须先于合并，否则 D4 的判据 ① 恒为空。
3. **再**按 D7 分组合并工作流条目：空壳并入完整本体，等价组只留 D4 本体。
4. `.bak-*.json` 改名为 `.bak`（内容保留，不再被加载）。
5. 输出 before/after 报告：id、名字、动作（保留/合并/改名/跳过）、理由、以及所有落入「真实变体」档的条目。

预期：`ac76346e637a` 从 3 个组头收敛为 1（`wf-mwp06ali`），配方从 7 条降到 5 条（4 个真变体 + 主版；`3a196420` 与 `98ac30f0` 之一作为 2 处参数变体保留，另一个按 D7 第 2 档并入）；`bed2fa8ee01a` 的 3 个条目与 3 份配方全部保留。具体条数以 dry-run 报告为准。

### D11 归属与本体判定改为服务端出口
`workflowList` 不返回节点图，也不返回 `birthtimeMs`（index.js:1642-1681 只有 id/name/source/origin/nodeCount/tags/classes/signature/recipeCount/recipeIds），前端无法自行做 D4 / D6 判定。新增 `GET library/attribution`（或扩 `workflowList` 载荷）一次返回：`recipeId → 归属 workflowId` 全量映射、并列待归属清单、每个签名组的主条目 id。前端 `primary.ts` 只保留纯展示期的分组与折叠，不做差异度量。

### D5 客户端保存链
- `openRecipeOnCanvas` / `applyRecipeParams`：载入后把 `libId` 设为「配方的 `workflowId`，否则归属接口给出的主条目 id；都没有才留空」。
- 画布标题不再拼 `' · 配方'`（Page.ts:652、1984），来源由 `canvasRecipe` 表达。
- `saveAsRecipe` 的 `newWorkflow()` 交给 D2 复用路径；未命中才建，名字用 `label` 本身。
- `saveAsWorkflow` 默认名用 `nameRef`；存库浮层默认名用 `canvasRecipe.label`（去掉 `' · 副本'`）。显式点「保存工作流」时传 `new_copy` 需二次确认（默认仍复用）。
- 存成功把真实 id 写回 `libIdRef`（复用分支也要写）。

### D6 面板分组键改为「归属」
- 组头 = 每个工作流条目；组内 = `workflowId === node.id` 的配方（数据来自 D11）。
- 无 `workflowId` 且归属唯一的配方：按 D11 映射挂好。归属并列：进树下「待归属」区，附「一键归属」，不挂到每一组下面。
- 删除「每个节点都挂 `recipesBySig` 全量」的渲染（Page.ts:3372-3373）。
- 同签名内被 D7 判为冗余的条目折叠为「+N 个副本」行，行内「合并」。

### D8 备份文件不加载
`loadRecipes` 与 `listLibrary` 的文件名过滤收紧为「`^[A-Za-z0-9._-]+\.json$` 且不含 `.bak`」，`attachUi` 同规则。已有 `.bak-….json` 由 D10 第 4 步改名。

### D12 保存形状函数化
在 `src/client/features/graph/model.ts` 新增 `workflowForLibrary(workflow: unknown, options?: {stripParams?: boolean}): Record<string, any>`：默认深拷贝并保留全部 inputs（B 的默认行为），`stripParams: true` 时行为等同现有 `stripWorkflowParams`。Page.ts 的两处保存改调它。`stripWorkflowParams` 与其单测保留不动。

## 6. 已定的形状决策：B（取消保存时的参数剥离）

作者 2026-11-21 选定 B。库条目一律存完整参数：

- 浏览器保存不再调 `stripWorkflowParams`，改为新函数 `workflowForLibrary(workflow, {stripParams?})`（D12），默认深拷贝保留全部输入。
- 「工作流 = 本体，配方 = 本体 + 预置参数」的语义不变：配方运行时按 bind 覆盖参数。
- UI 文案「只含节点形态，参数请存成配方」改为「带当前参数存为节点图本体；配方在它之上预置参数」。
- `comfy_run(library_id)` 因此不再拿到空参数图；历史空壳条目仍靠 D7 第 2 档并进完整本体。

`stripWorkflowParams` 作为工具函数保留（含现有单测），只是保存链不再调用它。

## 7. 验收标准（必须实际跑出来）

1. **不增条目**：载入配方 → 存到库 → `workflows/` 与 `recipes/` 文件数都不变，配方仍绑原工作流。
2. **不洗参数**：一次浏览器保存后，目标条目的标量参数数不减少（现状会从 39 掉到 0）。
3. **名字不套娃**：保存后条目名里不出现 `· 配方` / `· 工作流` 后缀。
4. **不重复渲染**：签名 `bed2fa8ee01a` 下 3 个条目各挂 1 份配方，树上不再出现 3 组相同的 3 行。
5. **备份不加载**：放一份 `x.bak-2026.json` 进 `recipes/image`，列表条数不变。
6. **只删该删的**：清理后 A/B/C 三条工作流与 4 份真实变体配方全在；`ac76346e637a` 只剩 1 个组头。
7. **测试**：现有用例全绿；新增三例（同签名二次保存不新增、bak 不被加载、D7 三级判定表）。

## 8. 留给 builder 的

- `primary.ts` 与 D11 接口的字段命名（沿用 `ComfyError` 与现有回执风格）。
- 清理脚本用 node（数据是纯 JSON，本机 node 可用）。
- 是否把 `comfy_workflow_merge` 与 `new_copy` 写进技能示例段落。
- 测试夹具怎么造（可复用 `tests/e2e/harness-mock.js`）。
