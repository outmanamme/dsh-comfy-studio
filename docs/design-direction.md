# 设计方向：Archive Instrument（档案仪表）

> 本文件是 dsh-comfy-studio Web 面板的设计语言唯一权威记录。
> 每次 UI 改动对照末尾《七、验收清单》验收，不对照心情。

## 一、方向

把 ComfyUI 面板当作**一台档案仪表**：结构像技术图纸档案（分栏、编号、hairline 分界），
操作像专业工作站（等宽数字、单一强调色、8 小时不疲劳）。

- **三个形容词**：精确、克制、档案感
- **参考产品**：Teenage Engineering OP-1 面板、Are.na、Met 数字档案、Bloomberg Terminal 的数据面
- **产品职责**：创作工具，密度高（一屏上百数据点），情绪 register 是 technical / precise
- **眼睛第一落点**：产物缩略图 → 主操作按钮 → 当前运行状态。其余全部退到灰阶

## 二、五条非协商项

1. **只有一个强调色（暖琥珀）**，只允许出现在三处：主操作按钮、运行中/选中状态、当前激活标签。
   薄荷绿（--cfs-ok）降级为「就绪/成功」语义色，只出现状态点与成功徽标，不得用于文字强调。
2. **圆角只有两档**：交互控件 --cfs-r = 2px，纯数据区（节点卡、表格、画布、图版）0。
   圆形仅限状态点与头像。
3. **分层只靠两种手段**：1px hairline 边框 + 底层色差。渐变、彩色阴影、发光一律禁止；
   发光仅允许出现在「运行中」的节点外框。
4. **字体分族不分心**：衬线（Noto Serif SC）只用于区块标题；等宽（JetBrainsMono NF）只用于
   数值、ID、参数、日志、JSON；其余一律无衬线（Noto Sans SC）。同一条文本不得混用族。
5. **尺度硬约束**：字号只用 10/11/12/15 四档；间距只用 4/8/12/16/24；
   组件里不写裸像素色值、裸字号、裸圆角，一律引用 token。

## 三、Token 签名

### 三层结构

- **L1 primitive**：唯一允许出现 oklch() 的一层。命名族：ink-*（冷墨蓝）、paper-*（暖纸）、
  amber-*（强调）、green-*（成功）、red-*（危险）、warn-*（警告）
- **L2 semantic**：唯一允许被组件引用的一层；暗/亮两套在此分叉
- **L3 component**：按组件的决策，只引用 L2；用 color-mix() 让两套主题自动跟随

### 关键色值（最终版）

| 角色 | 暗色 | 亮色 |
|---|---|---|
| bg | ink-970 oklch(.152 .010 250) | paper-20 oklch(.972 .004 90) |
| surface | ink-940 oklch(.187 .011 250) | paper-0 oklch(.992 .002 90) |
| surface-2 | ink-925 oklch(.213 .012 250) | paper-40 oklch(.955 .005 88) |
| well（凹槽/字段） | ink-955 oklch(.166 .010 250) | paper-60 oklch(.962 .004 90) |
| border | ink-880 oklch(.268 .013 250) | paper-200 oklch(.880 .006 88) |
| border-strong（控件） | ink-800 oklch(.492 .016 250) | paper-300 oklch(.700 .010 86) |
| text | ink-100 oklch(.930 .006 250) | paper-900 oklch(.215 .012 250) |
| text-dim | ink-600 oklch(.598 .014 250) | paper-600 oklch(.520 .012 250) |
| text-faint | ink-700 oklch(.560 .014 250) | paper-500 oklch(.525 .012 250) |
| accent | amber-400 oklch(.812 .128 74) | amber-600 oklch(.555 .140 62) |
| accent-ink（琥珀上的字） | amber-ink oklch(.190 .030 70) | oklch(1 0 0) 纯白 |

### 字体

    --cfs-font-ui:    "Noto Sans SC", "Microsoft YaHei UI", "Segoe UI Variable Text", system-ui, sans-serif
    --cfs-font-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif
    --cfs-font-mono:  "JetBrainsMono NF", "Cascadia Mono", Consolas, "Noto Sans SC", monospace

本机已确认安装：Noto Serif SC（全字重）、Noto Sans SC（全字重）、JetBrainsMono NF、Cascadia Mono。
**无需打包字体文件**。原样式声明的 Instrument Sans 本机不存在，实际一直回落到系统雅黑。

### 字号 / 间距 / 圆角

字号 fs-1..4 = 10/11/12/15；行高只保留两级显式档位 lh-1 = 13px（10px 数据面）、lh-3 = 17px（根节点正文），
其余组件按需自带行高，10px 一级文字显式接 lh-1 不再继承 17px；
间距 space-1..6 = 4/8/12/16/24/32；--cfs-r = 2px、--cfs-r-flat = 0。
数字全局 font-variant-numeric: tabular-nums。

### 阴影（仅浮层两档）

暗色 0 10px 28px oklch(0 0 0 / .48)；亮色 0 10px 24px oklch(.30 .010 250 / .16)。

## 四、主题机制

根容器 .cfs 读 data-theme，由 useTheme() hook 驱动，三态循环：

    auto（跟随 prefers-color-scheme）→ dark → light → auto

- 解析后的具体值写在根节点 data-theme 上（永远是 dark 或 light，不会出现 auto）
- 用户选择存 localStorage['cfs.theme']；隐私模式下读写失败只记不住，不影响本次
- matchMedia 监听 (prefers-color-scheme: light) 变化，auto 模式下实时跟随系统
- CSS 只认 [data-theme="light"] 一套覆盖，暗色即默认

**亮色看图区例外**：.cfs-gvvid / .cfs-gvimg / .cfs-outvid / .cfs-pvid / .cfs-nout img|video
在亮色下仍用 --cfs-ink-990 暗底 —— 图片/视频色准优先于主题一致性。

## 五、实测对比度（WCAG，脚本实测）

| 组合 | 暗色 | 亮色 |
|---|---|---|
| text / surface | 15.1 | 17.1 |
| text-soft / surface | 8.7 | 9.8 |
| text-dim / surface | 4.4 | 5.4 |
| text-faint / surface | 4.0 | 5.3 |
| accent-text / surface | 12.7 | 6.7 |
| accent-ink / accent | 10.2 | 4.9 |
| danger-text / surface | 9.4 | 5.7 |
| border-strong / surface | 2.5 | 2.5 |

**已知取舍**：边框层停在 2.3–2.5（WCAG 对 UI 边界建议 3:1）。这是有意的——
hairline 是档案感的核心，且可交互字段另有 well 底色差辅助识别。若未来要提到达标，
改 --cfs-ink-800 / --cfs-paper-300 两个值即可，不动任何组件。

## 六、豁免清单（唯一允许偏离尺度的地方）

| 位置 | 偏离 | 原因 |
|---|---|---|
| .cfs-gnode | font-size: 8px | 画布缩略图里的节点文字，随图形比例缩放，不是可读正文 |
| .cfs-gscale | font-size: 8px | 同上，缩略图比例尺 |
| --cfs-accent-ink（亮色） | oklch(1 0 0) 纯白，非色阶成员 | 琥珀底上的文字需要拉满对比 |
| --cfs-radius-1/2/3 | 保留为 var(--cfs-r) 别名 | 预留：历史引用已清零，留着防未来手写 |
| --cfs-media-bg / --cfs-on-media | 两主题同值，不随 data-theme 翻转 | 图片/视频上的浮层文字永远压在深色遮罩上，跟着主题翻会变成深底深字 |
| --cfs-space-1..6 | 部分未被引用 | 预留栅格，新增间距时优先取用 |

## 七、验收清单（每次改完自查）

- [ ] CSS 块内裸 #hex 为 0
- [ ] border-radius 只出现 var(--cfs-r) / var(--cfs-r-flat) / 50%，豁免项除外
- [ ] font-size 只出现 var(--cfs-fs-*)，豁免项除外
- [ ] 所有 var(--cfs-*) 在暗色与亮色两套下都有定义
- [ ] 覆盖 data-theme="light" 时，除豁免清单外没有任何组件直接引用 L1 primitive
- [ ] 强调色仅出现在三处
- [ ] node --check 通过，CSS 花括号平衡
- [ ] 改完同步复制到 profiles/desktop/node_modules/dsh-comfy-studio/client.js（该副本是实体拷贝，非 symlink）

## 八、审查修复记录（2026-11-21，独立 reviewer）

首轮实现后派独立 reviewer 审出 3 Critical / 7 Important，已全部修复：

| 级别 | 问题 | 修法 |
|---|---|---|
| C1 | 亮色下图库浮层（gtag/gload/gdel/gsz）深底配会翻转的 L2 前景，对比 1.5–2.5:1 | 新增 --cfs-media-bg / --cfs-on-media 两主题同值层，前景改 on-media |
| C2 | 亮色下视频缩略图 ▶ 角标消失（深墨字压黑底） | 同上，角标色改 --cfs-on-media |
| C3 | 亮色下拖拽连线用硬编码旧薄荷绿，对比 1.6:1 几乎不可见 | 新增 --cfs-link-pending（暗 amber-300 / 亮 amber-700） |
| I1 | .cfs-dsec 被当标题选择器，衬线继承到参数名 dt、表格两列、空态文案 | 选择器收窄为 .cfs-dsec>h4 |
| I2 | 七处等宽仍是 ui-monospace，与 JetBrainsMono NF 混族 | 全部改为 var(--cfs-font-mono) |
| I3 | JS 内联样式仍有裸 hex 与裸圆角（槽位芯片、端口 fallback） | 全部改 token |
| I4 | 「数据区 0 圆角」未落地 | .cfs-node / .cfs-jt / .cfs-wfbox / .cfs-gview / .cfs-wftable 改 --cfs-r-flat |
| I5 | 行高档位没接上，10px 文字继承 17px 行高 | 10px 一级文字接 lh-1；删除未用的 fs-5 / lh-5 |
| I6 | 全文件无 color-scheme，暗色下 video controls / select 仍按浅色渲染 | .cfs 加 color-scheme:dark，亮色块加 light |
| I7 | setPref 的 updater 里写 localStorage（副作用进 reducer） | updater 纯化，持久化搬到 useEffect |

同时清掉：旧薄荷绿残留 3 处、裸 rgba 阴影 3 处（走 --cfs-shadow-*）、
color-mix 从 in oklch 改 in oklab（避免跨色相插值偏移）、焦点环统一 2px、
.cfs-gitem line-height:0 隐患、.cfs-detail 的 counter-reset 防御、两条亮色死规则、两个死 token。

## 九、端到端验证（tests/e2e）

真 React 18 + 真 client.js + 真浏览器（headless Edge + CDP），后端按服务端真实形状 mock。
跑法见 tests/e2e/README.md；`node run-e2e.mjs . 9345`，退出码 0 即全过。

覆盖 41 条断言：模块加载与 slot 注册、根节点渲染、节点库分类、图库格子与 facets 计数、
队列条目与进度条、运行中指示、dark→light→auto→dark 三态循环、背景亮度与 color-scheme 跟随、
网格在双主题下可见、全程零 JS 异常。

### 本轮 E2E 揪出并修掉的真实缺陷

| # | 缺陷 | 后果 | 修法 |
|---|---|---|---|
| 1 | `status.online` 为真但 `baseUrl` 缺失时直接 `.replace` | 整个面板崩成错误占位页 | `String(status.baseUrl \|\| '')` |
| 2 | `galleryFacets.kindCount[kind]` 无兜底（旁边 `linkCount` 有） | 后端少给一个 facets 键就崩面板 | 三处计数访问统一加存在性判断 |
| 3 | 主题按钮被插到 `.cfs-top` 外面（`}))` 是顶栏闭合） | 按钮独占一整行、撑满宽度 | 移进顶栏，在 `.cfs-sp` 之前 |
| 4 | 图库视频格的「加载预览」是 button 套 button | 非法 HTML、React validateDOMNesting 告警、内层点击行为不可预测 | 改 `span[role=button]` + Enter/Space 键盘支持 |

第 1、2 条属于健壮性：正常数据下不会触发，一旦后端字段缺失就整面板不可用，成本极低值得防。
第 3 条是纯视觉回归，只在真实宿主布局里暴露，手写 mock 看不出来。
第 4 条是规范问题，浏览器会拆节点。
