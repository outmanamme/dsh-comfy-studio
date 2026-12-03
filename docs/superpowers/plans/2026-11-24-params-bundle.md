# 配方 → 参数束 重构实施计划

**Goal:** 把「配方 = 内嵌节点图 + bind + ui + 参数」退化为「参数束 = 某个工作流的参数组合」，参数组合唯一、撞键自动复用；bind 下沉到工作流；工具接口支持按名称模糊查束。

**Tech Stack:** Node 24 ESM、node:sqlite（派生读模型）、esbuild 打 dist/server.js、React 客户端产物 dist/client.js。

## 用户裁决（不可更改的前提）

1. bind 放工作流条目；工具读束时必须回显 bind，方便直接运行。
2. 工作流不允许覆盖：同一 id 的节点与连线不允许增删；要改结构必须新建。
3. 唯一键进键 = 结构性参数（lora 名/强度、尺寸、时长、步数、cfg、sampler、模型名）；不进键 = prompt / negative / seed / 参考图。
4. 束名与参数一对一：撞键时返回既有那条（matched:true），不覆盖其名字；改名只改标签，id 不变。
5. 撞键时用户给的新名字进 aliases，模糊查能命中。
6. 旧 id → 新 id 别名表落盘 `recipes/_migration.json`；run 认旧 id。
7. ui 不再单独落盘，改为从工作流 bind + 节点 widget 派生；保留 `uiOverride` 给显式改过的工作流。
8. run 允许白名单临时覆盖（prompt / negative / seed / 参考图 / wait_seconds），其他键报错并指向新建束。
9. 束带 `pinned`；非 pinned 且 30 天无 run 的归档到 `_trash`（不删产物），前端要显示 pin 状态。
10. 前端一起改（显示、pin、名称搜索、撞键提示）。
11. `comfy_recipe_list` 形状 `{ name?, workflowId?, kind?, params?, exact?, pinned?, limit?, offset? }`。
12. 模糊查一律返回集合 + total；只有 exact:true 时要求唯一命中。

## 数据模型

### 工作流 `~/.dsh/comfy-studio/workflows/<id>.json`（新增 bind）

```json
{
  "id": "wf-mwolnj2f", "name": "...", "note": "", "tags": [], "source": "user",
  "updatedAt": "ISO", "workflow": { "1": { "class_type": "...", "inputs": {} } },
  "bind": { "width": "12.width", "lora_1_name": "20.lora_name" }
}
```

### 参数束 `~/.dsh/comfy-studio/recipes/<kind>/<id>.json`

```json
{
  "id": "b3f9c1d2a4e5f607", "kind": "image",
  "workflowId": "wf-mwolnj2f", "workflowSig": "mwolnj2f0000",
  "name": "krea2 1080x1536 lora0.8", "label": "…", "aliases": ["旧名字"],
  "params": { "width": 1080, "height": 1536, "lora_1_strength": 0.8 },
  "output": { "type": "image" },
  "pinned": false, "uiOverride": null,
  "updatedAt": "ISO"
}
```

- 束不存 workflow、不存 bind。
- `id = sha256(kind + ":" + workflowId + ":" + canonicalKey(params))` 前 16 位。
- `canonicalKey`：剔除不进键的键 → 键排序 → 数值归一（Number 后 `toFixed(6)` 去尾零）→ 字符串 trim → 数组元素稳定串排序去顺序差异 → 对象递归排序。

## 接口契约

### 工具 / HTTP

| 入口 | 入参 | 出参要点 |
|---|---|---|
| `comfy_recipe_list` / `GET recipes` | `{name?, workflowId?, kind?, params?, exact?, pinned?, limit?, offset?}` | `{items:[{id,kind,name,label,aliases,workflowId,workflowSig,params,bind,output,pinned,stale,updatedAt}],total}`；`q`/`name` 命中 id/name/label/aliases |
| `comfy_recipe_save` / `POST recipe/save` | `{kind,name,params,workflowId?,workflow?,bind?,output?,pinned?,ui?,label?}` | `{matched, id, kind, name, workflowId, workflowCreated?, path, ui, warnings[]}`；传 `workflow` 时先走 `saveLibrary`（不可覆盖） |
| `comfy_recipe_run` / `POST recipe/run` | `{recipe: id\|name, params, wait_seconds}` | 与现有一致；另返回 `bundle:{id,name}` |
| `POST recipe/pin` | `{id,pinned}` | `{id,pinned}` |
| `comfy_recipe_delete` / `POST recipe/delete` | `{id}` | 删束，不动工作流 |
| `comfy_workflow_save` | 加 `bind` | 拓扑变化且同 id → 400 |

### 运行时解析

1. `recipe` 为 id 或 name（name 精确优先，其次唯一模糊命中，多命中报 400 列出候选）。
2. 读束 → 读工作流；缺失 → 404「工作流已删除，束 stale」。
3. `workflowSig` 不一致 → 400 stale（工作流不允许覆盖后正常不会发生）。
4. bind = 工作流 bind；缺失/空 → 自动推导（遍历节点 widget 输入，参数名 `nodeId.inputName`）。
5. 参数 = 束 params ∪ 白名单覆盖；非白名单键 → 400「要固化请新建参数束」。

## 任务

- [x] T1 `params-bundle.js` + `test/recipes/params-bundle.test.mjs`（12 条：归一化、id 稳定、白名单、别名解析）
- [x] T2 `recipes.js` 重写（listRecipes / readRecipe / resolveRecipeRef / saveRecipe / deleteRecipe / setRecipePinned / runRecipe 接工作流 bind）
- [x] T3 `comfy.js`（`saveLibrary` bind + 结构冻结；`bindOf` / `deriveBind` / `topologyDiff` / `assertTopologyUnchanged` / `findWorkflowByTopology`）
- [x] T4 `index.js`（saveRecipeCore、GET recipes 带 bind+ui、recipe/pin、工具 schema、旧 id 别名、recipeRebinder 换 id + 合并 bind）
- [x] T5 `src/server/tools/registry.ts` + `schema.sql` + `migrate.ts` + `open.ts`（ensureColumns）+ `dao/recipes.ts`
- [x] T6 `scripts/migrate-bundles.mjs`（真实 27 份旧配方迁移 + `_legacy` 备份 + `_migration.json`）
- [x] T7 前端（列表 pin/名称搜索、保存撞键提示、创作台表单来自 bind；另一 agent 交付 26 条新测试）
- [x] T8 构建 + 真调用验证 + 独立审查（task-2）

## 实际执行结果（2026-11-24）

- 迁移：27 份旧配方 → 19 条束（12 image / 7 video），别名表 27 条，旧文件 27 个全部在 `recipes/_legacy/`。19 条束的结构性参数 100% 能落到 bind（`params` 键 ⊆ `bind` 键）。
- 结构冻结：同 id 改参数允许、加一个节点被 400 点名「新增节点 3」并提示新建。
- 工具真调用（真实库，非 mock）：
  - `comfy_recipe_list {name:'eros'}` → 5 条（含别名命中），每条带 bind 与派生 ui（79 字段）
  - `comfy_recipe_save` 同参数二次保存 → `matched:true`、同 id、别名记录
  - `comfy_recipe_run` 传 `width` → 400「结构性参数，不能单次覆盖」（建连之前拒绝）
  - `comfy_recipe_run {recipe:'eros'}` → 400 列出 5 条候选
- 测试：`node --test --test-concurrency=1` 后端 161 + e2e 25 + 客户端 283 全绿；`npx tsc --noEmit`（服务端与 client 两个 tsconfig）零错误；`dist/server.js` 819KB、`dist/client.js` 280KB 构建通过。
- 已知：后端测试文件并发跑会互相干扰（多个文件共用真实 `~/.dsh` 且 index.js 打开 studio.db），串行全绿；这是既有测试设计问题，本次未动。

## 验收

1. `node --test` 全绿（新增参数束用例）。
2. 真机执行：`comfy_recipe_list` 返回带 bind 的束、`name` 模糊查命中、`comfy_recipe_save` 同参数二次保存返回 `matched:true` 且只有一个文件、`comfy_recipe_run` 用旧 id 也能跑。
3. 工作流同 id 改拓扑被 400 拒绝并提示新建。
4. 面板刷新后列表显示 pin 与参数束名称，名称搜索可用。
