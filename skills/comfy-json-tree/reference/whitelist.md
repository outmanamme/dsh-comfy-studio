# 白名单速查：值是 STRING、内容却是 JSON 的输入

要不要加条目、加在哪、改完怎么验 —— 一页看完。完整背景见 `.diag/40-plan-json-tree-editor.md` 第 9 节，
判断逻辑见 `../SKILL.md`。

## 症状

节点输入在面板里仍然是一行文本框，里面塞着 `{"regions":[{"shape":"rect"…` 这种 JSON 文本，
点进去只能整段手写。这类输入在 ComfyUI 的 `INPUT_TYPES` 里是 `("STRING", …)`，
所以「值是对象才上树」的判断永远命不中 —— 必须走白名单。

## 加一个条目（唯一需要改的地方）

```js
// comfy.js
export const JSON_TEXT_INPUTS = [
  {
    classType: 'Krea2RegionalBuilder',   // 节点类名，等于 /object_info 的键
    input: 'regions_data',               // 输入名，等于 INPUT_TYPES 里的键
    rootKind: 'object',                  // 'object' | 'array'
    seed: { regions: [] },               // 可选：空值时先摆出来的骨架（不主动写回）
    arrayItem: {                         // 可选：往数组里点「+」加出来的那一项
      shape: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.3,
      rtype: 'obj', text: '', loras: [],
    },
  },
];
```

不用碰前端：`compactObjectInfo` 会给命中的 `kind === 'string'` spec 打
`jsonText` / `jsonSeed` / `jsonArrayItem`，两个落点（画布节点 `Widget`、配方表单
`CreatorControl`）都读这套标记。

名字像 `*_data` / `*_json` 的输入自动进「兜底档」（值能解析成对象才接管）；
想让它一定上树，就写精确条目。

## 三档门控

| 档 | 触发 | 行为 |
|---|---|---|
| 精确 | `classType` + `input` 都对上 | 空值也给树，带 `seed` 骨架；只有用户动手才写回 |
| 兜底 | 输入名在 `JSON_TEXT_NAME_HINTS` | 值能解析成对象/数组才上树；普通文本保持文本框 |
| 不命中 | 其它 STRING | 原样文本框 |

## 数据流（出问题时按这个顺序查）

```
comfy.js        jsonTextRule(classType, input) → mode / seed / arrayItem
                 └ compactObjectInfo 打标（只给 kind==='string'）
recipe-ui.js    jsonTextSpecFor：bind「节点id.输入名」→ workflow[id].class_type → 同一份规则
                 └ validateAgainstUi：jsonText 字段先 parseJsonText，再 checkJsonValue
client.js       JsonTextTree：对外字符串、对内 JsonTree，onChange 一律 JSON.stringify
```

## 三条硬约束

1. **回写必须是字符串**。把对象塞进 STRING 输入，ComfyUI 会拒或语义错。
2. **空值不主动写**。`seed` 只用于渲染；用户点「+」或改值才 `onChange`。
3. **坏 JSON 不静默重建**。显示错误 +「清空重建」按钮，原文留在 textarea 里。

## 改完怎么验

```bash
cd ~/.dsh/plugins/dsh-comfy-studio

# 1. 规则本身
node --input-type=module -e "import('./comfy.js').then(m=>console.log(m.jsonTextRule('你的节点','你的输入')))"

# 2. 打标 + 三档门控
node scripts/selfcheck.mjs          # 44 项，含 compactObjectInfo 打标
node scripts/json-schema-check.mjs  # 32 项，含 deriveUi 反查与字符串校验
node scripts/json-tree-ui-check.mjs # 31 项，含 JsonTextTree 三档与回写形状
node scripts/host-smoke.mjs         # 68 项，全量宿主

# 3. 真实节点库（ComfyUI 在线时）
node --input-type=module -e "
import {compactObjectInfo} from './comfy.js';
const raw = await (await fetch('http://127.0.0.1:8188/object_info')).json();
const n = compactObjectInfo({YOUR_NODE: raw.YOUR_NODE});
const s = n.YOUR_NODE.input.required.YOUR_INPUT;
console.log(s.jsonText, s.jsonSeed, s.jsonArrayItem);
"
```

## 改完看不到效果

节点库 schema 在 `index.js` 的 `nodeSchema` 缓存 **240 秒**。顺序：

1. 刷新面板页面；
2. 还不行 → 节点库点刷新（客户端 `loadNodes(true)` 带 `refresh=1`），或等 4 分钟；
3. 仍不行 → 宿主还持着旧 `client.js`，需要重启 DSH。

## 已知的两个坑

- **`client.js` 拿不到包内 ESM**（只能 `require('react')` 这类宿主包），所以它的判定函数是
  `json-tree.js` 的内联副本 —— 改一边要同步另一边，两边各有测试钉住。
- **只给 `kind === 'string'` 打标**：同名 INT/COMBO 输入不会被误当 JSON。
