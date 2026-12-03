# dsh-comfy-studio

在 DSH 里直接编辑、运行 ComfyUI 工作流的插件。侧边栏多一个 **ComfyUI** 面板：只有一个节点画布（参数束 = 某条工作流 + 一组结构性参数，点一下载入画布就能改参数、运行）。底部四个 tab：队列 / 任务记录 / 工作流（含参数束）/ 图库。同时注册两个技能：`comfy-workflow`（一段描述 → 镜头表 → 拼出完整工作流并跑起来）与 `comfy-json-tree`（结构化参数怎么用级联树编辑，而不是手写 JSON）。

## 装了会多出什么

| 位置 | 内容 |
| --- | --- |
| 侧边栏 → ComfyUI | 可视化工作流编辑器（拖动节点、拉线、改参数、运行） |
| 工具 | `comfy_status` `comfy_monitor`（带 `prompt_id` 查单个任务） `comfy_start_service` `comfy_release` `comfy_free` `comfy_nodes` `comfy_build` `comfy_run` `comfy_cancel` `comfy_workflow_list`（带 `id` 取节点图） `comfy_workflow_save` `comfy_workflow_delete`（默认连配方一起删，`recipes:"keep"` 只删本体） `comfy_recipe_list` `comfy_recipe_save` `comfy_recipe_run` `comfy_recipe_delete` |
| HTTP | `/api/comfy-studio/*` 共 36 条路由（含参数束 `GET recipes`（`name` 模糊查）/ `POST recipe` / `POST recipe/run` / `POST recipe/save` / `POST recipe/pin` / `POST recipe/delete`、图库 `GET gallery` / `POST gallery/delete`、工作流 `GET workflows` / `POST library/delete`（默认连参数束一起删）/ `POST template/delete`，以及面板顶栏实时进度用的 `GET monitor`） |
| 技能 | `comfy-workflow`（自然语言 → 镜头分解 → 节点组装 → 校验执行）· `comfy-json-tree`（对象/数组参数 → 级联树编辑器） |
| 数据 | `~/.dsh/comfy-studio/`（`config.json`、`workflows/`、`jobs.json`、`outputs/`） |

## 面板能做什么

- **节点库**：读 ComfyUI 的 `/object_info`，按分类折叠，支持搜索。点一下就在画布中央落一个节点，默认值来自节点定义。
- **画布**：拖动节点、拖端口拉线（松手时吸附最近的端口，缩放后也连得上）、空白拖动框选（`Shift` 追加选择）、`Alt` 拖动或中键拖动平移、滚轮缩放、右下角拖宽度。删节点会顺带清掉指向它的连线。`Ctrl+Z/Y` 撤销重做（改参数与改名会合并成一个撤销点），`Ctrl+A` 全选、`Ctrl+D` 复制、`Ctrl+C/V` 复制粘贴、`Delete` 删除、`Ctrl+S` 存库；在输入框里时只有 `Ctrl+S` 生效，其余快捷键留给浏览器（文字复制、文字撤销不会被节点操作抢走）。
- **结构化参数用级联树**：节点输入或配方参数的值是对象/数组时，不再塞进单行 input（以前会显示成 `[object Object]`），而是渲染成一棵可点的树：每层都能加子节点（对象自动起不冲突的键名、数组追加到末尾）、能删（**删父节点连带整棵子树**）、能改键名、能在「对象/数组/文本/数字/布尔/null」之间切类型、能折叠；头部还带「原始 JSON」视图，边打边解析，写错就红字标行号且不提交。连线引用 `[节点id, 槽位]` 会被认出来并排除，绝不把连线当数组编辑。**字符串里装着 JSON 的输入**（`Krea2RegionalBuilder.regions_data`、`Krea2RegionsFromIdeogram.caption_json` 这类定义是 `STRING` 的）走白名单：`regions_data` 空值也直接给树（带 `{"regions":[]}` 骨架，点「+」加出来的是一条完整的 rect 区域），回写时序列化回字符串；名字像 `*_data`/`*_json` 的输入按「值能解析成对象才接管」处理，普通文本仍用文本框。
- **全部参数类型**：`INT` / `FLOAT` / `STRING`（多行自动变 textarea）/ `BOOLEAN` / `COMBO`（下拉）。名字里带 seed 的参数带 🎲 随机和 +1 递增按钮。已经被连线占用的输入会置灰并显示来源，点 ✕ 可以断开。
- **槽位媒体预览**：凡是有 `IMAGE` / `VIDEO` 输入或输出的节点，行内都带一个小缩略图（视频是首帧 + ▶，点开走大预览）。输入槽会向上游追：先取上游这次运行的产物，再退回上游自己填的文件名（所以 `SaveImage` 的 `images` 输入能直接看到要存的那张图），最多三跳；输出槽按类型把本次产物依次对上，没跑过时回退到节点自己选中的媒体（`LoadImage` 载入哪张就显示哪张）。加载失败（input 目录里没有、ComfyUI 离线、产物被清）自动隐藏、不留破图。节点下方原有的 64px 大图贴条保持不变。
- **连线校验**：拒绝自连，拒绝成环（会顺着上游算出是否回到自己）。
- **模板库**：自动扫描 `~/.dsh/comfy-studio/workflows/`（**递归**，`h3/` 子目录也算）与本包 `workflows/`（存在时），一键载入。H3 模板带 `h3` 标签；已卸载的 `~/.dsh/h3-video/workflows/` 不再作为来源。
- **导入 / 导出**：导出是纯 API 格式（可再导入），也支持把 ComfyUI 前端导出的 UI 格式（`nodes`/`links`/`widgets_values`）转成 API 格式，`widgets_values` 按定义的控件顺序按位映射。
- **运行**：先本地跑一遍校验（类名存在、必填齐、引用有效、无环），再提交 `/prompt`。结果按图片 / 视频 / 音频分类预览，`/api/comfy-studio/view` 做二进制代理，不带 ComfyUI 的跨域问题。
- **队列 / 中断 / 清空**、任务记录（保留最近 80 条，含 prompt_id、工作流名、状态、耗时）。
- **创作台**（顶栏切到「创作」）：左 220px 参数束列表（按图像/视频分组 + 服务端名称搜索 + pin 标记），右侧表单由束的 `bind`（参数名 → `节点id.输入名`）+ `params` 派生（响应带 `ui` 时优先用它），改的是参数、不是节点图。结构性参数撞上已有组合会提示「已复用」并把新名字记成别名；生成走 `POST recipe/run`，成功后自动切到「结果」。
- **LoRA 多选**：选项来自 `GET nodes` 的 `LoraLoader.lora_name`（本机 44 项），可搜索、按 `field.max`（默认 4）限个数，每项带 0–1 / 步 0.05 的权重滑杆（默认 0.8）。提交形状两种：名字形如 `dsh/<64位sha>.safetensors` 的提交成 `{sha, scale}`（配方 graph 里正是这么拼的），其它合法文件名（裸名、`cnface\` 子目录）提交成 `{name, scale}`，直接当 `LoraLoader.lora_name` 用。只有含 `..` 或绝对路径的名字会被拒。
- **参考图**：点选或拖入图片 → 算 sha256 → 以 `<sha>.png` 上传到 ComfyUI 的 `input/dsh/` → 显示缩略图、可逐张移除，最多 8 张。提交时 1 张写 `source_sha` 走单图参考；2–8 张写 `source_shas` 并自动带 `reference_mode: 'edit'`（服务端这两组键互斥）。多图编辑有两条硬约束——宽高必须是 32 的倍数、采样器固定 `linear`——控件里有常显提示，提交前不满足的值会被收敛并在 toast 里说明。
- **视频时长守卫**：`duration_seconds` 限制 1–15 秒，字段下方常显帧网格（1 秒 = 39、5 秒 = 124、10 秒 = 243、15 秒 = 362 帧）。超过 15 秒**不会**被静默截断：提示标红并给出换算出的帧数，点「生成」直接中文报错并中止。
- **种子**：`seed` 填 -1 表示随机，控件显示「随机」；提交前解析成 `[0, 2147483647]` 的随机整数，生成的 toast 里会写明本次种子。
- **图库**：底部第五个 tab（首屏就预取，tab 上的计数不是假的 0；默认一次取 200 项），缩略图按时间倒序，可按 全部 / 图像 / 视频 筛选并刷新。点开一条显示它的生成参数（`.meta/<taskId>.json`）与「用这些参数再生成」——一键切回创作模式、选中原配方并回填全部参数（含 LoRA 与参考图）。
- **图库批量删除**：工具条上的「批量删除」进入选择模式（格子左下角出现勾选框，点格子即勾选），可「全选筛选结果」一次勾完当前筛选后的全部条目。操作条显示已选数量，「删除选中 N 条」一次提交给 `POST gallery/delete` 的 `files` 数组，后端逐条走与单删逐字相同的安全校验（必须落在图库目录内、必须是媒体扩展名），一条失败不连累其余，结果按成功 / 失败条数如实提示。删掉产物时它的参数侧车一起删。
- **反查工作流（画布产物也能读回配方）**：没有参数侧车的条目（画布提交的产物、创作台之前的旧产物）不再只是「无从回填」。点「从产物反查工作流」按三级顺序找：运行记录 `runs/<promptId>.json`（画布任务也在里面，带完整 API 图）→ 产物自身内嵌的 prompt（png 在 `tEXt`/`iTXt`，mp4/webm 在 `udta`；本机 204 个产物实测全部可反查，含 21 个视频与 183 张图）→ 侧车的配方与参数。拿到节点图直接载入画布；只有配方与参数时按配方回填。全无来源时如实回一句原因，不编造工作流。

## 配置

只读 `~/.dsh/comfy-studio/config.json`，不再回落到 `~/.dsh/h3-video/connection.json`（那份文件里的 `worker.*` 已与插件无关）。

```json
{
  "studioDir": "D:\\AI\\h3-video\\ComfyUI",
  "python": "D:\\AI\\h3-video\\venv\\Scripts\\python.exe",
  "port": 8188,
  "gatewayPort": 19488,
  "baseUrl": "http://127.0.0.1:8188",
  "apiKey": ""
}
```

- `studioDir` / `python` 必填；缺任一项 `resolveConnection()` 直接抛出带修复指引的错误（文案指向本配置文件）。
- `candidates` 会依次试 `baseUrl` → `127.0.0.1:port` → `[::1]:port`，命中后缓存 15 秒。`alternatePort` 已退役：旧默认值 8189 不再进候选，只有显式写进配置才试。
- 面板显示离线时，点工具栏的「启动 ComfyUI」会**直接拉起** `python -s main.py --listen 127.0.0.1 --port <port> --reserve-vram 0.6 --disable-auto-launch --preview-method none --offline`（工作目录取 `studioDir`），然后轮询 `/system_stats` 等它上线（默认 120s）。
- 启动失败时接口返回 `offline` 状态，带上尝试记录与显存读数；显存低于 3GB 会提示先 `POST /v1/qwen/free` 卸载已载模型再重试。
- 想固定连远程 ComfyUI：设环境变量 `COMFY_STUDIO_BASE=http://host:port`，此时只探测这一个地址，不再扫本地端口。
- 聊天里跑 ComfyUI 会占满显存，视频生成时不要再同时提交别的任务。

## 统一实例（一套 ComfyUI 同时服务图像与视频）

这台机器只有一张 12GB 卡。不再维护两套 ComfyUI：`8188` 是**唯一**的实例，`extra_model_paths.yaml` 把 Qwen 权重挂进同一棵树、`custom_nodes/dsh_qwen` 提供 LoRA 节点，H3 视频与 Qwen 图像共用它；`19488` 是 qwen 网关。`19489` 与 `8189` 不再监听。

启动链只剩两步：

1. **探活复用**：`8188` 已经在线就直接复用，返回 `via: "existing"`，绝不重复起第二个进程。
2. **直启**：`spawnStudio()` 拉起 `python main.py`，记下 `portPid`，再轮询 `/system_stats` 到在线。

排队令牌 `.h3-request`、`gpu-switch.ps1` 显存协商、`schtasks` 计划任务兜底都已退役。想换载（腾显存但不杀进程）交给网关：`POST /v1/qwen/free` 卸载已载模型，`GET /v1/qwen/state` 读进程与显存状态。

面板工具栏的三个小灯是 **视频 / 图像 / 网关**：前两盏取 8188 的同一个监听判据（同亮同灭，悬停看端口与 PID），不再有「排队中」标签。在线时多一个「停止视频实例」按钮，等价于 `comfy_release`：只结束**所有权记录在案**的 pid（本插件 `started.json`，或网关 `instance.json` 里命令行确为 `main.py` 且端口吻合的 pid），并杀**整棵进程树**（venv 的 python 会再拉起一个系统 Python 子进程真正占端口，只杀父会留孤儿），成功后清掉 `started.json`。端口上认不出来的进程一律拒绝并点名，交给你自己停——所有权绝不从「谁在监听 8188」推断。它不碰 19488 网关。


## 技能怎么用

**结构化参数**：说「这个参数是嵌套对象，给我个能加子节点的树编辑器」时，agent 会加载 `comfy-json-tree`，按里面的判断表确认该上树（对象/数组）还是该留原样（整份工作流、LoRA、参考图、连线引用），再落到 `CreatorControl`（配方表单）或 `Widget`（节点卡片）两处之一。

**工作流编排**：直接说需求即可，例如「用 H3 做一个 3 个镜头的短片，8 秒一镜，第一个镜头推近，第二个侧移，第三个拉远」。agent 会加载 `comfy-workflow` 技能，按里面的流程：先 `comfy_status` 确认在线 → 拆镜头表（一镜一动作一机位）→ 用 `comfy_build` 拼工作流（H3 骨架 15 节点，`length = 5 + 17*ceil((seconds*24-5)/17)`）→ 每镜换 seed 与 prompt → `comfy_run` 跑并取回产物。

## 安装

包已经放在 `~/.dsh/plugins/dsh-comfy-studio`，并在 profile 里登记为 `file:` 依赖 + bundle。装完重启 DSH，侧边栏就会出现 **ComfyUI**。

## 行为约定

- `comfy_build` 在 ComfyUI 离线时返回 `status: "unverified"`（不是 `valid`）：拿不到节点库，必填与类型都没校验过，`warnings` 里会写明。
- `/api/comfy-studio/view` 转发 `Range`，视频能拖进度；`content-length` 只在未压缩响应上照搬，避免截断。
- 状态探测失败也会进 15 秒缓存，离线时面板不会每个请求都干等 7.5 秒。

## 自测（不需要 ComfyUI 在线）

```bash
node scripts/json-tree-check.mjs    # 23 项：级联树的值语义层（类别、可序列化校验、解析行列、计数/深度）
node scripts/json-schema-check.mjs  # 32 项：json 字段推导 / 规范化 / 校验联动 + JSON 文本白名单
node scripts/json-tree-ui-check.mjs # 31 项：级联树渲染 / 增删改移 / 白名单三档（自建 react 桩）
node scripts/selfcheck.mjs    # 44 项：spec 归一、object_info 精简、引用解析、环检测、UI 格式转换、布局、spec 生成、媒体识别、库读写、启动参数
node scripts/host-smoke.mjs   # 68 项：mock Cordis 上下文，验证 22 条路由、18 个工具（含 comfy_recipe_save 带 ui）、图库默认 200、两个技能注册、离线响应
node scripts/client-smoke.mjs # 23 项：mock 模块加载器 + react-dom/server，验证槽位注册、首屏渲染、样式前缀、布局几何、框选命中、根容器不脱离文档流
node scripts/recipe-check.mjs # 29 项：配方读写、slim 视图、ui 校验前置、保存不改 workflow
node scripts/ui-check.mjs     # 58 项：deriveUi / normalizeUi / validateAgainstUi 纯函数，含 59 份配方 ui 与 provider 约束一致性
node scripts/gallery-check.mjs # 31 项：图库扫描、侧车读取、损坏侧车跳过、limit/kind
node scripts/gallery-batch-check.mjs # 8 项：批量删除的逐条汇总、越界路径与非媒体扩展名拒绝、超限整批拒绝、空输入、单删回归
node scripts/recover-check.mjs       # 20 项：PNG tEXt/iTXt 解析、mp4 容器内嵌扫描、runs 反查、同名不串号、三级优先级与降级
node scripts/template-check.mjs # 5 项：模板来源与 h3 子树识别
node scripts/free-check.mjs   # 19 项：换载/释放判定
node scripts/realdata.mjs     # 49 项：拿真实的 H3 工作流跑结构/引用/拓扑/幂等/参数校验
node scripts/connect-check.mjs # 真连 ComfyUI，验证基址发现与节点库（需要服务在线）
node scripts/start-check.mjs   # 真实启动链：离线 → startService 直启 → 在线 → 节点库可读（需先停掉 ComfyUI）
node scripts/instance-check.mjs                 # 离线断言：配置写实、两灯同端口、启动参数、退役键与函数不再存在
node scripts/instance-check.mjs --live --keep   # 真机验证：释放 → 直启 → 幂等复用三件事（会动到真实进程）
```

`client-smoke` 需要 profile 里的 react，可用 `COMFY_STUDIO_PROFILE=/path/to/profile` 指定。
