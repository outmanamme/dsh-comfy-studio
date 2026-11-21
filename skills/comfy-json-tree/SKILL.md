---
name: comfy-json-tree
description: Use when a ComfyUI parameter, node input, or recipe field carries a structured value (object / array) that used to be edited as raw JSON text — 需要编辑 JSON 的参数、节点输入、配方字段、结构化参数、extra/overrides、嵌套对象、数组参数、手写 JSON 报错、[object Object]、想给 JSON 加个树编辑器、级联编辑、cascade、添加/删除子节点、白名单、JSON 文本输入、STRING 装 JSON、regions_data、caption_json、Krea2RegionalBuilder、加了白名单还是文本框。用户只发「白名单」两个字时也直接加载本技能，不要先去 grep 工作区。
---

# 级联 JSON 编辑器（ComfyUI 面板）

结构化参数不该让人手写 JSON。这个技能定义「什么时候把它做成树、树必须怎么表现、
值怎么进出」，以及在 `dsh-comfy-studio` 里接线的具体位置。

## 先判断：这个值该不该上树

| 值的形状 | 用什么 | 为什么 |
|---|---|---|
| 对象 / 数组（任意嵌套） | **级联树** | 层级就是语义，压缩成一行文本等于丢失 |
| `loras`（数组，但每项是 `{sha|name, scale}`） | 专用控件（LoraField） | 有枚举来源、有区间、有预览，树反而更笨 |
| `source_shas`（图片路径数组） | 专用控件（ImagesField） | 要缩略图与上传 |
| 一整份工作流（`nodes`/`links` 几百行） | 原始 JSON textarea | 树每层都要点开，几百节点不现实 |
| **字符串里装着整份 JSON**（§regions_data§、§caption_json§） | **级联树（白名单）** | 定义是 STRING、内容却是结构；只判「值是对象」永远命不中 |
| 纯标量（数字、字符串、布尔） | 普通 input | 树的唯一价值是层级 |
| 连线引用 `[节点id, 槽位]` | **绝不上树** | 它是引用不是数据，编辑一次就把连线打断成常量 |

判断口诀：**结构本身就是用户要表达的东西 → 树；结构只是存储细节 → 原样文本。**

## 三层结构（改任何一层都要对齐另外两层）

```
json-tree.js         值语义：类别判定、可序列化校验、计数/深度、解析与摘要（纯函数）
recipe-ui.js         schema：FIELD_TYPES 里的 json 类型、deriveUi 推导、normalizeUi 规范化、validateAgainstUi 校验
client.js            渲染：JsonTree 组件（树视图 + 原始视图）、两处落点（配方表单 / 节点卡片）
```

关键约束：**client.js 拿不到包内 ESM**（Web client 走 `window.__ModuleLoader__` 的 factory，
`require` 只解析宿主提供的包）。所以 `json-tree.js` 里的判定函数在 `client.js` 有一份内联副本。
改任何一边，另一边同步；两边的行为分别由 `scripts/json-tree-check.mjs` 与
`scripts/json-tree-ui-check.mjs` 钉住。

## 树的交互清单（少一条就是半成品）

1. **每层可加**：容器行右边有「+」。对象按键插入（键名不冲突：`key`、`key2`…），数组追加到末尾。
2. **每层可删**：非根行有「×」。**删父节点连带整棵子树** —— 数据上就是父容器换掉，
   不需要逐层递归删除；UI 上要顺手清掉该子树下所有折叠状态。
3. **键名可改**：失焦或回车提交，重名与空名拒绝并就地报错（红字在那一行下面），
   Esc 撤销。数组元素的「键」是下标，只读。
4. **类型可切**：object / array / 文本 / 数字 / 布尔 / null 六档；切换时尽量保住原值
   （object↔array 互转取值、标量转文本用 JSON 文本、转数字失败落 0）。
5. **能折叠**：容器行有箭头，`aria-expanded` 跟着变；头部有「展开 / 收起」批量操作。
6. **两种视图**：树视图（结构化编辑）与原始视图（粘贴、看全貌）。原始视图边打边解析，
   解析成功立刻同步到树，失败只报错不提交（错误要带行列，引擎不给位置就别硬编）。
7. **规模闸门**：节点数超阈值给「结构偏大」提示；嵌套超 `maxDepth` 停止展开并说明原因。
8. **值就是值**：`onChange` 回传对象/数组本身，不是字符串。上层不许再 `JSON.parse`。

## 数据契约

- 受控组件：`value` + `onChange`。组件内部只持「折叠集合 / 视图模式 / 原始文本 / 重命名错误」，
  不持有值本身 —— 否则两层状态一漂移，用户就会看到树和提交内容不一致。
- 递归行组件的回调必须**只改自己那一层的值**：父行把 `onChangeSelf` 包成
  `next => onChangeSelf(jsonWithChild(value, key, next))` 传给子行。
  不要做「跨层回调」（`onRemove(key)` 这种），否则深层删除会作用到根容器。
- 连线值保护：`isLinkRef([id, slot])` 为真时一律走原渲染，不进树。

## 值是 JSON 文本时（最容易漏的一档）

> 只想加一个白名单条目：直接看 [`reference/whitelist.md`](reference/whitelist.md)（症状 → 改哪一行 → 三档门控 → 验证命令 → 缓存坑）。

ComfyUI 有一类输入：定义里是 §STRING§，内容却是一整份 JSON —— §Krea2RegionalBuilder.regions_data§、
§Krea2RegionsFromIdeogram.caption_json§。只判断「值是对象/数组」永远命不中，因为拿到手的永远是字符串，
于是仍然是个单行文本框，JSON 还是一行行手写。处理办法是白名单 + 三档门控：

| 档 | 触发条件 | 行为 |
|---|---|---|
| 精确 | 白名单条目里的 §classType§ + §input§ | 空值也给树（带 §seed§ 骨架），只有用户动手才写回 |
| 兜底 | 输入名命中 §JSON_TEXT_NAME_HINTS§（§*_data§ / §*_json§ …） | 只有当前值能解析成对象/数组才上树；普通文本保持文本框 |
| 不命中 | 其它 STRING | 原样文本框，不劫持 |

链路四步（缺一步就是「改了没反应」）：

§§§
comfy.js      compactObjectInfo 给命中的 STRING spec 打 jsonText（+ jsonSeed / jsonArrayItem）
recipe-ui.js  jsonTextSpecFor 从 bind 的「节点id」反查 class_type，推成 json + jsonText
client.js     JsonTextTree 对外收字符串、对内用 JsonTree，回写一律 JSON.stringify
recipe-ui.js  validateAgainstUi 对 jsonText 字段先 parseJsonText，再按 rootKind 校验结构
§§§

三条硬约束：

- **回写必须是字符串**：把对象塞进 STRING 输入，ComfyUI 会拒或语义错。
- **空值不主动写**：§seed§ 只是渲染骨架，用户点「+」或改值才 §onChange§。
- **坏 JSON 不静默重建**：显示错误 + 明确的「清空重建」按钮，原文留在 textarea 里。

加一个新白名单条目只改一处数据，不用碰前端：

§§§js
// comfy.js 的 JSON_TEXT_INPUTS
{
  classType: 'SomeNode', input: 'regions_data', rootKind: 'object',
  seed: { regions: [] },
  arrayItem: { shape: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.3, rtype: 'obj', text: '', loras: [] },
}
§§§

§arrayItem§ 决定「往数组里点 + 加出来的那一项长什么样」——没有它，用户加出来的是空字符串，
还得自己补 §shape/x/y/w/h§ 五个键。

### 改完等多久生效

节点库 schema 在服务端缓存 240 秒（§nodeSchema§）。改完白名单后：刷新面板 → 若还是旧样子，
等缓存过期或点节点库刷新（客户端 §loadNodes(true)§ 带 §refresh=1§）→ 再刷新页面。

## 接线位置（dsh-comfy-studio）

| 位置 | 锚点 | 做法 |
|---|---|---|
| 配方表单字段 | `client.js` 的 `CreatorControl` | `field.type === 'json'` → `h(JsonTree, {value, onChange, rootKind, maxDepth})` |
| 画布节点输入 | `client.js` 的 `Widget` | 值是非连线对象/数组 → `h(JsonTree, {compact: true, maxNodes: 120})` |
| 值初始化 | `client.js` 的 `normalizeFieldValue` | json 字段原样返回，**不能走 `String(raw)`**（会变 `[object Object]`） |
| 兜底值 | `client.js` 的 `fieldFallback` | 按 `rootKind` 给 `{}` 或 `[]` |
| schema 推导 | `recipe-ui.js` 的 `fallbackSpec` | 对象 → `json` + `rootKind:'object'`；数组 → `json` + `rootKind:'array'` |
| 字段规范化 | `recipe-ui.js` 的 `normalizeField` | `rootKind` 缺省写 `'object'`（是约束，不是提示）；拒 `min/max/step` |
| 白名单数据 | `comfy.js` 的 `JSON_TEXT_INPUTS` | 节点类名 + 输入名 → rootKind / seed / arrayItem |
| 节点库打标 | `comfy.js` 的 `compactObjectInfo` | 命中的 STRING spec 加 `jsonText` / `jsonSeed` / `jsonArrayItem` |
| 字符串包装 | `client.js` 的 `JsonTextTree` | 对外字符串、对内树；坏 JSON 保留原文 + 清空重建 |
| 配方侧识别 | `recipe-ui.js` 的 `jsonTextSpecFor` | bind 反查 class_type，再问同一份白名单 |
| 服务端校验 | `recipe-ui.js` 的 `validateAgainstUi` | `jsonText` 字段先解析，再走 `checkJsonValue`，错误前缀带字段中文名 |

## 自检（改了就跑，全部不需要 ComfyUI）

```bash
node scripts/json-tree-check.mjs      # 值语义层：类别/校验/解析/计数（23 项）
node scripts/json-tree-ui-check.mjs   # 客户端：渲染 + 增删改移 + 白名单三档 + 落点（31 项）
node scripts/json-schema-check.mjs    # schema：推导/规范化/校验联动 + 白名单（32 项）
node scripts/ui-check.mjs             # 历史命名夹具，配方改名后会整体读不到夹具
```

`json-tree-ui-check.mjs` 不依赖真 react（本机 profile 里的 react 是空目录）：
它用最小桩执行 `client.js` 的 factory，把函数组件直接跑成 `{type, props}` 对象树，
再通过渲染出来的按钮 `props.onClick` 触发交互。所以「删父节点连带子树」这类断言
测的是真实回调链，不是纯函数。

## 扩展：再加一个落点

1. 先确认值是对象/数组，且不是连线引用。
2. 渲染 `h(JsonTree, {value, onChange, rootKind, compact?, maxNodes?})`。
3. 值经过 `normalizeFieldValue` 一类函数时要给它开一条「原样返回」分支。
4. 在 `json-tree-ui-check.mjs` 里补一条「这个落点渲染出 `cfs-jt` 根」的断言。

## 反模式

- **把对象用 textarea 存成字符串**：提交时才炸，报错指向整段文本，用户看不出是哪个键。
- **树里放 `undefined`**：`JSON.stringify` 会静默丢掉，配方落盘后值悄悄变少。
  校验层必须点名到键路径（`extra.a 是未定义`）。
- **删父节点时递归删子节点**：数据上父容器一换子树就没了；递归只用来清折叠状态。
- **原始视图每次渲染都重新格式化**：会把用户正在输入的光标顶走。只在切视图时同步一次。
- **用 `startsWith('cfs-jt')` 找树根**：`cfs-jtrow`/`cfs-jtkey` 都命中，统计会多算。
  用 `className.split(' ')[0] === 'cfs-jt'`。
