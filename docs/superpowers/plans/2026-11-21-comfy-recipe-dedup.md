# 配方 / 工作流重复条目治理 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 comfy-studio 的资源树里「一个工作流只出现一次、只挂属于自己的配方」，并让保存动作不再制造重复条目。

**Architecture:** 先把「结构签名 / 内容等价 / 本体判定」抽成一个无依赖的内核模块（`signature.js`），服务端保存、归属计算、合并、面板分组全部复用同一套判定；再把客户端的保存链从「找不到绑定就新建」改成「按归属写回」，最后跑一次性脚本清理存量。

**Tech Stack:** Node 22 ESM、esbuild（`build.mjs`）、node:test、TypeScript 类型检查（`tsc --noEmit`）、Koa 路由（index.js）、无新增依赖。

**Spec:** `docs/superpowers/specs/2026-11-21-comfy-recipe-duplication-design.md`

## Global Constraints

- Node >= 22，纯 ESM；不新增任何第三方依赖。
- `comfy.js` 不得 import `recipes.js`（`recipes.js → submit.js → comfy.js` 已成链，反向 import 会成环）。判定内核只放 `signature.js`。
- 新增顶层源文件必须加进 `package.json` 的 `files` 数组，否则打包缺文件。
- 改任何 `src/client` 源码后必须 `npm run build` 重建 `dist/`，并在 `~/.dsh/profiles/desktop` 重跑 `pnpm install` 同步副本，否则界面看不到变化。
- 工具 schema 一旦增删参数，必须同步更新 `test/fixtures/tool-schema-baseline.json`，否则 `test/tools/schema.test.ts` 必挂。
- **不执行 `git commit` / `git push`**：本工作区未获提交授权。每个任务以「测试通过 + 更新 CHANGELOG」收尾，提交由用户决定。
- 清理脚本是临时产物，落 `%TEMP%`，跑完删除；仓库里不留。

## Review Focus

以下五类输入/状态没有单独的任务测试会漏掉，但最可能让用户踩坑。每行末尾括号指向负责加测试的任务。

1. **手工改过参数的库条目再次保存** —— 用户的改动不能被旧参数覆盖（Task 2）。
2. **`comfy_run(library_id)` 指向历史空壳条目** —— 应明确报「这份工作流没有参数」，而不是把空参提交进 ComfyUI 队列（Task 2、Task 10）。
3. **用户刻意要两条同形态不同名的条目** —— `new_copy: true` 必须真的建出第二条，不能被静默并掉（Task 2）。
4. **文件名含中文/空格/大写的历史配方** —— 收紧后的过滤规则不能把它们从列表里吞掉（Task 4）。
5. **清理脚本运行时面板正在保存** —— 脚本以启动时快照为准，发现文件变动就中止并报告（Task 9）。

---

### Task 1: 判定内核 `signature.js`

**Files:**
- Create: `signature.js`
- Modify: `recipes.js:11`（import 行）、`recipes.js:42-70`（迁出 `workflowSignature` / `raceWithTimeout`，改 re-export）
- Modify: `package.json`（`files` 数组加 `"signature.js"`）
- Test: `test/signature/core.test.mjs`

**Interfaces:**
- Produces:
  - `workflowSignature(workflow: object): string` —— 原实现逐字迁移（节点 class_type 排序 + 连线边 sha1 前 12 位）
  - `raceWithTimeout(promise: Promise<any>, timeoutMs: number): Promise<any>` —— 原实现迁移
  - `isLinkRef(value: unknown, graph?: object): boolean` —— `[string, number]` 且首元素指向图内节点
  - `canonicalWorkflow(workflow: object): string` —— 去 `__ui`、按 node id 排序、inputs 按 key 排序后的稳定串
  - `compareWorkflows(a: object, b: object): {kind: 'equal'|'shape-copy'|'variant', richer: 'a'|'b'|'same'}`
  - `workflowDistance(a: object, b: object): number` —— 逐 key 比对，class_type 不同计 5，参数值不同计 1，单侧缺失计 1
  - `pickPrimary(candidates: Array<{id: string, workflow: object, slotParams: number, pointerCount: number, createdAt: number}>): string`

- [ ] **Step 1: 写失败测试**

```js
// test/signature/core.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalWorkflow, compareWorkflows, pickPrimary, workflowDistance } from '../../signature.js';

const full = {
  1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 768, height: 1152, base_prompt: 'x'}},
  2: {class_type: 'UNETLoader', inputs: {unet_name: 'a.safetensors'}},
};
// 浏览器历史保存的空壳：只剩连线
const shell = {
  1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0]}, __ui: {x: 10}},
  2: {class_type: 'UNETLoader', inputs: {}},
};

test('空壳与完整版互为形态副本，方向指向参数更全的一侧', () => {
  assert.deepEqual(compareWorkflows(shell, full), {kind: 'shape-copy', richer: 'b'});
  assert.deepEqual(compareWorkflows(full, shell), {kind: 'shape-copy', richer: 'a'});
});
test('同键不同值是真实变体，不做合并', () => {
  const other = {...full, 1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 832, height: 1216, base_prompt: 'y'}}};
  assert.equal(compareWorkflows(full, other).kind, 'variant');
});
test('互有对方没有的键也算变体', () => {
  const mixed = {...full, 2: {class_type: 'UNETLoader', inputs: {unet_name: 'b.safetensors', weight_dtype: 'fp8'}}};
  assert.equal(compareWorkflows(full, mixed).kind, 'variant');
});
test('canonical 忽略 __ui 与 key 顺序', () => {
  assert.equal(canonicalWorkflow(full), canonicalWorkflow(JSON.parse(JSON.stringify(full))));
  assert.equal(canonicalWorkflow(shell), canonicalWorkflow({...shell, 1: {...shell[1], __ui: {x: 999}}}));
});
test('workflowDistance 对空壳 vs 完整逐键计数', () => {
  // 节点 1 少 width/height/base_prompt，节点 2 少 unet_name → 4
  assert.equal(workflowDistance(shell, full), 4);
});
test('pickPrimary 先看被配方指向次数，再看参数数，最后看创建时间', () => {
  const base = {workflow: full, slotParams: 3, pointerCount: 0, createdAt: 100};
  assert.equal(pickPrimary([{...base, id: 'a', pointerCount: 0}, {...base, id: 'b', pointerCount: 2}]), 'b');
  assert.equal(pickPrimary([{...base, id: 'a', pointerCount: 1, slotParams: 0}, {...base, id: 'b', pointerCount: 1}]), 'b');
  assert.equal(pickPrimary([{...base, id: 'a', createdAt: 200}, {...base, id: 'b', createdAt: 100}]), 'b');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/signature/core.test.mjs`
Expected: FAIL，`Cannot find module '../../signature.js'`

- [ ] **Step 3: 实现 `signature.js`**

实现要点（不在计划里贴函数体，签名与测试已固定行为）：
- `compareWorkflows` 必须把「同 id 节点 class_type 不同」「节点 id 集合不同」「连线 key 集合不同」直接判 `variant`；再看参数键集合。
- 参数 = 非 `isLinkRef` 的输入。`isLinkRef` 要求首元素是该图里存在的 node id，否则当过大的数组参数处理。
- `slotParams` 计数口径与 `compareWorkflows` 的参数判定保持一致，否则 D4 排序与 D7 判定会打架。

- [ ] **Step 4: 改 `recipes.js` 为 re-export 并确认旧调用不变**

```js
export { workflowSignature, raceWithTimeout } from './signature.js';
```
删掉 `recipes.js` 内原两个函数体，保留文件内其余使用处的 import（改为从 `./signature.js` 引入）。

- [ ] **Step 5: 跑全量测试确认没有回归**

Run: `node --test`
Expected: 与改动前同样的通过集合（本次新增 6 例通过，无新增失败）。

- [ ] **Step 6: 记 CHANGELOG**

在 `CHANGELOG.md` 顶部加一行：`- 抽出 signature.js：结构签名 / 三级等价判定 / 本体判定内核`。

---

### Task 2: 服务端保存去重与 `new_copy`

**Files:**
- Modify: `comfy.js:835-849`（`saveLibrary`）
- Modify: `index.js:1482-1488`（`handleLibrarySave` 透传 `newCopy`）
- Modify: `index.js:3699-3720`（工具 `comfy_workflow_save` 加 `new_copy`）
- Modify: `test/fixtures/tool-schema-baseline.json`
- Test: `test/library/dedupe.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `compareWorkflows`、`pickPrimary`、`workflowSignature`
- Produces: `saveLibrary(entry: {id?: string, name?: string, note?: string, tags?: string[], workflow: object}, options?: {newCopy?: boolean}): {id: string, name: string, path: string, updatedAt: string, reused: boolean, requestedName?: string}`

- [ ] **Step 1: 写失败测试**

文件落 `test/library/dedupe.test.ts`，用临时 `STATE_DIR`（参考 `test/http/helpers.ts` 的环境变量做法）隔离，不碰真实库。

```ts
test('空壳保存并进完整本体，且本体参数一个不少', () => {
  const full = mkEntry('wf-full', fullGraph, {width: 768, base_prompt: 'keep-me'});
  saveLibrary(full);
  const out = saveLibrary({name: '派生名', workflow: shellGraph});
  assert.equal(out.reused, true);
  assert.equal(out.id, 'wf-full');
  assert.equal(out.requestedName, '派生名');
  const back = readLibrary('wf-full');
  assert.equal((back.workflow['1'] as any).inputs.width, 768);
  assert.equal(back.name, 'wf-full 的名字');
});
test('同形态同内容二次保存不新增文件', () => { /* saveLibrary 两次，readdir 计数不变 */ });
test('同签名不同参数照建新条目', () => { /* 断言 reused === false 且目录多一个文件 */ });
test('new_copy 强制建第二条', () => { /* options {newCopy:true} 时 reused === false，文件数 +1 */ });
test('手工改过参数的条目再保存不被旧值覆盖', () => {
  // 已有 full（width 768）；调用方给 width 1024 的完整图 → 应新建变体，不能把 768 改回或把 1024 洗掉
});
test('comfy_run 拿空壳条目时报明确错误', () => {
  // 直接构造一份只有连线的条目，断言 runAndCollect 之前就抛出「这份工作流没有参数」
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/library/dedupe.test.ts`
Expected: FAIL，`saveLibrary` 不接受 `options`，且第二次保存会多出文件。

- [ ] **Step 3: 实现去重分支**

`saveLibrary` 内无 `id` 且 `options.newCopy !== true` 时：`listLibrary()` 取同签名候选 → `compareWorkflows` 找 `equal` 或 `shape-copy` → 命中则目标 id 锁定，写盘时 **`workflow` 取 richer 一侧**、`name`/`note`/`tags` 保留既有值，回执 `reused: true` 且带 `requestedName`；未命中走原 `wf-<Date.now>` 新建。
`comfy_run` 的 `library_id` 分支（`index.js:3639-3643`）在提交前检查 `entry.workflow` 是否有任何标量输入，没有就抛 `ComfyError('这份工作流没有参数：请先在画布上填参数再保存，或改用配方运行', 400)`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/library/dedupe.test.ts`
Expected: 6 例全 PASS。

- [ ] **Step 5: 同步工具 schema 与基线**

给 `comfy_workflow_save` 加 `new_copy: {type:'boolean'}`，更新 `test/fixtures/tool-schema-baseline.json`。
Run: `node --test test/tools/schema.test.ts`
Expected: PASS。

- [ ] **Step 6: 记 CHANGELOG**

---

### Task 3: 保存形状函数化（落地决策 B）

**Files:**
- Modify: `src/client/features/graph/model.ts:125-144`（新增 `workflowForLibrary`，保留 `stripWorkflowParams`）
- Modify: `src/client/app/Page.ts:1732`、`:1760`
- Test: `test/client/library-shape.test.ts`

**Interfaces:**
- Produces: `workflowForLibrary(workflow: unknown, options?: {stripParams?: boolean}): Record<string, any>`
- Consumes: 现有 `stripWorkflowParams`（`stripParams: true` 时直接委托）

- [ ] **Step 1: 写失败测试**

```ts
test('默认保留全部标量参数，只补 inputs 与深拷贝', () => {
  const wf = {1: {class_type: 'Krea2RegionalBuilder', inputs: {clip: ['2', 0], width: 768, base_prompt: 'x'}}};
  const out = workflowForLibrary(wf);
  assert.deepEqual(out['1'].inputs, {clip: ['2', 0], width: 768, base_prompt: 'x'});
  assert.notEqual(out['1'].inputs, wf['1'].inputs);
});
test('stripParams 与 stripWorkflowParams 结果一致', () => {
  assert.deepEqual(workflowForLibrary(wf, {stripParams: true}), stripWorkflowParams(wf));
});
test('非对象输入退化成空图', () => { assert.deepEqual(workflowForLibrary(null), {}); });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/client/library-shape.test.ts`
Expected: FAIL，`workflowForLibrary is not a function`

- [ ] **Step 3: 实现并替换两处调用**

`Page.ts:1732` 与 `:1760` 的 `stripWorkflowParams(wfRef.current)` 改成 `workflowForLibrary(wfRef.current)`；`saveAsWorkflow` 的 notify 文案改为「已存为工作流「X」：含当前参数，配方可在它之上预置参数」。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/client/library-shape.test.ts` 与 `node --test test/client/library-save.test.ts`
Expected: 全 PASS（后者测的是 `stripWorkflowParams` 函数本身，语义未变，必须保持绿）。

- [ ] **Step 5: 记 CHANGELOG**

---

### Task 4: 配方落 `workflowId` + 备份文件过滤

**Files:**
- Modify: `recipes.js:335-365`（`saveRecipe` payload 加 `workflowId`）
- Modify: `index.js:2164-2206`（`saveRecipeCore` 把校验通过的 `workflowId` 传下去）
- Modify: `recipes.js:266-267`（`loadRecipes` 文件名过滤）
- Modify: `comfy.js:807-808`（`listLibrary` 同规则）
- Test: `test/recipes/workflow-id.test.mjs`、`test/recipes/bak-filter.test.mjs`

**Interfaces:**
- Produces: 配方落盘含 `workflowId: string`（可缺省）；`isLoadableJsonFile(name: string): boolean` 导出供两处共用
- Consumes: Task 1 无依赖

- [ ] **Step 1: 写失败测试**

```js
test('saveRecipe 落盘带 workflowId，读回仍在', () => {
  saveRecipe({kind: 'image', name: 'r1', workflow: shellGraph, workflowId: 'wf-a'});
  assert.equal(readRecipe(recipeId('image', 'r1')).workflowId, 'wf-a');
});
test('bak 后缀文件不被加载', () => {
  writeFileSync(join(recipeDir('image'), 'ab12.bak-2026-01-01.json'), JSON.stringify({kind:'image',workflow:shellGraph}));
  assert.equal(loadRecipes({kind: 'image'}).some((r) => r.id.startsWith('ab12.bak')), false);
});
test('中文文件名仍被加载，不因收紧规则丢失', () => {
  writeFileSync(join(recipeDir('image'), '旧配方.json'), JSON.stringify({kind:'image',name:'旧配方',workflow:shellGraph}));
  assert.equal(loadRecipes({kind: 'image'}).some((r) => r.id === '旧配方'), true);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipes/`
Expected: 三个用例分别因缺字段、多出 bak 条目、过滤规则不存在而失败。

- [ ] **Step 3: 实现**

`isLoadableJsonFile` 规则：`.json` 结尾 **且** 文件名不含 `.bak`（大小写不敏感），**不限制字符集**（中文文件名的历史配方必须继续可读）。两处加载器都调它。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/recipes/`
Expected: PASS。

- [ ] **Step 5: 记 CHANGELOG**

---

### Task 5: 归属计算与 `GET library/attribution`

**Files:**
- Create: `attribution.js`
- Modify: `index.js:2861-2872`（路由表注册）
- Test: `test/library/attribution.test.ts`

**Interfaces:**
- Consumes: Task 1 `workflowSignature` / `workflowDistance` / `pickPrimary`；Task 4 的 `workflowId` 字段
- Produces:
  - `computeAttribution(input: {library: object[], recipes: object[]}): {map: Record<string,string>, pending: Array<{recipeId: string, candidates: string[]}>, primaries: Record<string,string>}`
  - HTTP `GET library/attribution` 返回同一形状

- [ ] **Step 1: 写失败测试**

```ts
test('有 workflowId 且目标存在时直接采用', () => { /* map[r1] === 'wf-a' */ });
test('无 workflowId 时按唯一最小差异归属', () => { /* A/B/C 三条目，A 配方差异 0 → map 指向 A */ });
test('差异并列时进 pending 而不是乱挂', () => { /* 两份同距候选 → pending[0].candidates.length === 2 */ });
test('primaries 给出每个签名组的主条目', () => { /* 三个同签名条目 → primaries[sig] 唯一 */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/library/attribution.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现 `computeAttribution` 并接路由**

归属流程：先读 `recipe.workflowId` → 目标条目在库中存在则直接用；否则在同签名条目上算 `workflowDistance`，取唯一最小；并列或无候选 → `pending`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/library/attribution.test.ts`
Expected: PASS。

- [ ] **Step 5: 记 CHANGELOG**

---

### Task 6: `POST library/merge` 与 `comfy_workflow_merge`

**Files:**
- Modify: `comfy.js`（新增 `mergeLibraryEntries(from: string[], into: string): {moved: Array<{recipeId: string, from: string}>, deleted: string[]}`）
- Modify: `index.js`（路由 `POST library/merge`；工具 `comfy_workflow_merge`）
- Modify: `test/fixtures/tool-schema-baseline.json`
- Test: `test/library/merge.test.ts`

**Interfaces:**
- Consumes: Task 1 `compareWorkflows`；Task 5 `computeAttribution`
- Produces: `mergeLibraryEntries` 如上；HTTP 回执 `{ok: true, moved, deleted}`

- [ ] **Step 1: 写失败测试**

```ts
test('形态副本可合并：配方重绑到 into，from 被删', () => { /* moved 长度 1，readLibrary(from) 抛 404 */ });
test('真实变体拒绝合并并列出差异 409', () => { /* 断言 error.status === 409 且 message 含差异键 */ });
test('合并不会删掉 into 之外的配方', () => { /* 合并后配方文件数不变 */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/library/merge.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现合并**

对每个 `from`：`compareWorkflows(from.workflow, into.workflow).kind` 必须是 `equal` 或 `shape-copy`，否则整批 409 且不做任何写入。通过后把所有 `attribution.map[recipeId] === from` 的配方 `workflowId` 改成 `into`，再 `deleteLibrary(from)`（不传 `recipes:'delete'`）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/library/merge.test.ts` 与 `node --test test/tools/schema.test.ts`
Expected: PASS（schema 基线已同步）。

- [ ] **Step 5: 记 CHANGELOG**

---

### Task 7: 客户端保存链

**Files:**
- Create: `src/client/features/recipes/save-plan.ts`
- Modify: `src/client/app/Page.ts:652`、`:1713-1723`、`:1726-1744`、`:1750-1789`、`:1952`、`:1978-1997`
- Test: `test/client/save-plan.test.ts`

**Interfaces:**
- Consumes: Task 3 `workflowForLibrary`；Task 5 的 attribution 形状
- Produces:
  - `planSaveTarget(input: {canvasRecipe: object|null, libId: string|undefined, attribution: {map: Record<string,string>}, libraryName: Map<string,string>}): {workflowId?: string, defaultName: string, suffix: ''}`
  - `canvasLabel(recipe: {label?: string, name?: string, id?: string}): string` —— 只返回名字本身，不带 `· 配方`

- [ ] **Step 1: 写失败测试**

```ts
test('载入配方后默认写回它绑定的工作流', () => {
  const out = planSaveTarget({canvasRecipe: {id: 'r1'}, libId: undefined, attribution: {map: {r1: 'wf-a'}}, libraryName: new Map()});
  assert.equal(out.workflowId, 'wf-a');
  assert.equal(out.defaultName, 'r1 的 label');
  assert.equal(out.suffix, '');
});
test('画布标签不再拼配方后缀', () => { assert.equal(canvasLabel({label: 'Krea2 分区'}), 'Krea2 分区'); });
test('没有归属时 workflowId 为空，交给服务端去重', () => { /* planSaveTarget(...).workflowId === undefined */ });
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/client/save-plan.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现并改 Page.ts 六处**

- `openRecipeOnCanvas` / `applyRecipeParams`：`openWorkflowOnCanvas` 之后按 `planSaveTarget` 恢复 `setLibId`。
- `saveAsRecipe` 的 `newWorkflow()`：名字用 `label`，不拼 `' · 工作流'`；成功后写回 `libIdRef`（复用分支也写）。
- `saveAsWorkflow`：默认名用 `nameRef`；点「保存工作流」时若命中去重，提示「已并入「X」，参数沿用本体」。
- 存库浮层默认名去掉 `' · 副本'`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/client/`
Expected: 全 PASS。

- [ ] **Step 5: 记 CHANGELOG**

---

### Task 8: 面板归属分组

**Files:**
- Create: `src/client/features/library/groups.ts`
- Modify: `src/client/app/Page.ts:2946-2985`（索引）、`:3367-3406`（渲染）
- Test: `test/client/library-groups.test.ts`

**Interfaces:**
- Consumes: Task 5 attribution 形状
- Produces: `buildLibraryTree(input: {library: object[], recipes: object[], attribution: {map: Record<string,string>, pending: Array<{recipeId: string, candidates: string[]}>}, needle: string}): {groups: Array<{workflowId: string, name: string, recipes: object[], duplicateIds: string[], open: boolean}>, pending: Array<{recipeId: string, candidates: string[]}>}`

- [ ] **Step 1: 写失败测试**

```ts
test('同一签名三条、各挂一份配方时只出三组各一行，不重复渲染', () => {
  const tree = buildLibraryTree({library: [A, B, C], recipes: [rA, rB, rC], attribution: {map: {rA: 'A', rB: 'B', rC: 'C'}, pending: []}, needle: ''});
  assert.deepEqual(tree.groups.map((g) => g.recipes.length), [1, 1, 1]);
});
test('冗余条目进 duplicateIds 而不是独立组', () => { /* 两条形态副本 → 一组，duplicateIds 长度 1 */ });
test('找不到归属的配方进 pending，不挂到每组', () => {
  const tree = buildLibraryTree({...fixtures, attribution: {map: {}, pending: [{recipeId: 'rX', candidates: ['A', 'B']}]}});
  assert.equal(tree.groups.every((g) => g.recipes.every((r) => r.id !== 'rX')), true);
  assert.equal(tree.pending.length, 1);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/client/library-groups.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现渲染替换**

删掉 `recipesBySig` 的「每节点挂全量」用法（`Page.ts:3372-3373`），组内只取 `workflowId === node.id` 的配方；`duplicateIds` 非空时渲染「+N 个副本」折叠行并给「合并」按钮（调 `POST library/merge`）；`pending` 渲染在树底部「待归属」区，带「一键归属」。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/client/`
Expected: 全 PASS。

- [ ] **Step 5: 记 CHANGELOG**

---

### Task 9: 一次性数据清理

**Files:**
- Create: `%TEMP%\comfy-dedup-<yyyyMMdd>.mjs`（临时脚本，跑完删）
- 产物：`~/.dsh/comfy-studio/_backup_<ts>_dedup2/`（备份 + `report.json`）

**Interfaces:**
- Consumes: 仓库内的 `signature.js`、`attribution.js`、`comfy.js`（直接 import，不走 HTTP）

- [ ] **Step 1: 写脚本（默认 dry-run）**

参数：`--apply` 才写盘，否则只出报告。步骤固定为：快照 → 备份 → **先补 workflowId** → 按 D7 合并 → `.bak-*.json` 改名 → 出报告。启动时记录 `workflows/` 与 `recipes/` 的文件 mtime 表，结束前重读比对，任何变动即中止并报告「清理期间有写入」。

- [ ] **Step 2: 跑 dry-run 并核对**

Run: `node %TEMP%\comfy-dedup-<date>.mjs`
Expected：报告里 `ac76346e637a` 组收敛为 1 个本体（`wf-mwp06ali`），`wf-mwqf7hyx` / `wf-mwqf6yj0` 判为 shape-copy；`bed2fa8ee01a` 的 A/B/C 三条全部标为 variant（不合并）；3 个 `.bak` 类文件进改名清单；配方数、条数 before/after 列出。

- [ ] **Step 3: 人工核对报告**

把报告给用户看，确认「variant 档没有该删的」。这一条不通过就不执行 `--apply`。

- [ ] **Step 4: 执行 `--apply` 并验证**

Run: `node %TEMP%\comfy-dedup-<date>.mjs --apply`
Expected: `workflows/` 由 12 个减到 10（删 2 个空壳），`recipes/image` 里 `.bak` 文件不再以 `.json` 结尾，A/B/C 三条仍在，4 份真实变体配方仍在。回滚方式：把 `_backup_<ts>_dedup2/` 的内容拷回。

- [ ] **Step 5: 删除临时脚本**

确认没有进程还在读它，然后删除。

---

### Task 10: 构建、类型、全量测试与手工验收

**Files:**
- Modify: `dist/server.js`、`dist/client.js`（构建产物）
- Modify: `~/.dsh/profiles/desktop/node_modules/dsh-comfy-studio`（pnpm 同步）

**Interfaces:** 无新增。

- [ ] **Step 1: 类型检查**

Run: `npm run typecheck`
Expected: 0 error。

- [ ] **Step 2: 全量测试**

Run: `node --test`
Expected: 全绿，含本计划新增的全部用例。

- [ ] **Step 3: 构建并同步副本**

Run: `npm run build`，然后 `cd ~/.dsh/profiles/desktop && pnpm install`
Expected: `dist/server.js` 与 `dist/client.js` 时间戳更新；profile 副本同步。

- [ ] **Step 4: 手工验收（面板）**

刷新 `http://127.0.0.1:51562`，逐条核对 spec §7 的 7 条验收：不增条目、不洗参数、名字不套娃、不重复渲染、bak 不加载、只删该删的、测试全绿。

- [ ] **Step 5: 回归确认 `comfy_run(library_id)`**

对清理后的 `wf-mwp06ali` 调一次 `comfy_run({library_id: 'wf-mwp06ali', wait_seconds: 0})`，只提交不等待；确认不再因缺参被拒。对一份历史空壳条目调用，确认报「这份工作流没有参数」。

- [ ] **Step 6: 给用户交付说明**

列出：改了什么、清理前后条数、回滚路径、遗留项（若有 variant 档未处理）。
