---
name: comfy-workflow
description: 用 ComfyUI 从一句描述搭出可运行的工作流——先拆镜头表，再按真实节点类名组装节点图，校验后提交队列并取回媒体。
whenToUse: 用户要求用 ComfyUI 出图/出视频、拆分多镜头、把手写工作流跑起来、改工作流参数、查队列或修工作流报错时使用；也用于在 DSH 的 ComfyUI 面板里规划节点图。
---

# ComfyUI 工作流：从描述到成片

这个技能把「一句话需求」变成能提交的工作流。核心是四步：**分解 → 组图 → 校验 → 执行**。不要跳过校验，也不要凭记忆写节点类名。

## 0. 工具与边界

| 工具 | 用途 |
| --- | --- |
| `comfy_status` | 是否在线、端口、显卡空闲显存、队列长度、三实例灯（视频 / 图像 / 网关） |
| `comfy_start_service` | 两步启动：已在线直接复用 → 否则直启 `python main.py` 并轮询到在线（8188 统一实例） |
| `comfy_release` | 停掉视频实例（按端口主人 + 启动器父进程杀整棵树），不碰 19488（网关） |
| `comfy_nodes` | **权威**节点库：类名、分类、每个输入的类型/默认值/范围/可选项、输出槽位 |
| `comfy_build` | 装配/规范化/校验，返回校验后的 API 工作流 |
| `comfy_run` | 提交并等待，返回产物本地路径与预览链接 |
| `comfy_monitor` | 实时快照；带 `prompt_id` 则查该任务的最终状态与产物 |
| `comfy_cancel` | 取消单个任务或清空等待队列 |
| `comfy_workflow_save` / `_list` / `_delete` | 工作流库存取；`_list` 同时列模板（含 H3 自带的 5 个工作流），传 `id` 直接取节点图。`_delete` 默认连挂在上面的配方一起删，传 `recipes:"keep"` 只删本体 |
| `comfy_recipe_list` / `_save` / `_run` / `_delete` | 配方（= 工作流 + 预置参数）的列 / 存 / 跑 / 删单份 |

## 0.1 工作流与配方是两级，不是两种东西

- **工作流 = 节点图本体**（API 格式的节点 + 连线）。参数要手填，改图也改它。
- **配方 = 某个工作流 + 预置参数**（`bid` 参数映射 + `ui` 表单 + 默认 `params`）。它**不复制节点图**：`baseSig` 就是背后工作流的结构签名，渲染时才排在那个工作流下一级。
- 因此：同一个工作流可以挂几十份配方（不同尺寸 / 步数 / LoRA / 姿势）；配方不能脱离工作流存在。
- 删除口径：`comfy_workflow_delete` 默认连坐删除挂在该签名下的全部配方（本体没了，配方只剩孤儿）；要留配方就传 `recipes:"keep"`。只存在于配方里的图（`comfy_workflow_list` 里 source=`recipe-base`，id 形如 `wf-<签名>`）没有独立 .json，删它就是删那组配方。删单份配方用 `comfy_recipe_delete`。都被删的只有工作流 / 配方文件，已生成的媒体不动。
- 选工具的判据：**要改图 → `comfy_run`（提交本体）**；**要按预置参数出一张/一段 → `comfy_recipe_run`**；**要看有哪些图/参数 → `comfy_workflow_list`（传 id 取图）/ `comfy_recipe_list`**。

面板侧（人在 DSH 界面里操作）：左侧节点库可搜索并拖入画布，中间画布拖节点、拉端口连线、滚轮缩放、左键拖动平移，右侧改全部参数，顶部运行/中断/队列/导入导出/模板/存库。面板里存的工作流与 `comfy_workflow_*` 是同一份库（`~/.dsh/comfy-studio/workflows`）。

面板只有一个画布模式（原来的「创作台」表单已下线）：工作流树里点任意配方，会把它的节点图连同预置参数载入画布，改完点「运行」走的还是 `POST prompt`；底部四个 tab 是 队列 / 任务记录 / 工作流（含配方）/ 图库。图库按时间回看产物，点开能看当时参数并「用这些参数再生成」（回填到节点后再载入画布）。给 agent 的任务里如果只是「按某份配方出一张图/一段视频」，优先用 `comfy_recipe_run` + 配方 id，不必手工组图。

## 1. 先确认环境，再动手

1. `comfy_status` → 若 `offline`，`comfy_start_service`，等 30–60 秒再 `comfy_status {refresh:true}` 直到 `online`。
   - 返回里的 `instances` 是两盏灯加网关：`video` 与 `image` 都指向统一的 8188 实例（一套 ComfyUI 同时承载 H3 视频与 Qwen 图像），`gateway` 是 19488 的 qwen 网关；两灯取同一个监听判据，同亮同灭。
   - 启动链只有两步：已在跑就复用（`via: "existing"`），否则直启 `python main.py`（`via: "spawn"`）。没有排队令牌、没有 gpu-switch 显存协商、没有计划任务兜底。
   - 想在图像与视频之间换载（腾显存但不杀进程）：`POST http://127.0.0.1:19488/v1/qwen/free`，状态看 `GET /v1/qwen/state`；`comfy_release` 才是真正停掉 8188 上的实例。
2. 拿不准类名、参数名、可选模型文件名时，**必须** `comfy_nodes` 查。模型名是 Combobox 的可选项，猜错一定 400。
3. 想看现成结构：`comfy_workflow_list` 列清单 → 同一工具传 `{id, source:"template"}` 取节点图。

## 2. 工作流的数据形状（API 格式）

```json
{
  "3": { "class_type": "KSampler", "inputs": { "seed": 42, "steps": 20, "model": ["4", 0] } },
  "4": { "class_type": "CheckpointLoaderSimple", "inputs": { "ckpt_name": "sd_xl_base_1.0.safetensors" } }
}
```

- 键是节点 id（字符串，保持 `"1"`…`"15"` 这类稳定顺序，便于多镜复用）。
- `class_type` 必须是 `comfy_nodes` 里真实存在的类名。
- 输入分两种：**参数值**（数字/字符串/布尔/下拉）和**连线** `["源节点id", 输出槽位序号]`。槽位序号从 0 开始，看 `comfy_nodes` 返回的 `output` 数组。
- 必填输入一个都不能少；缺了会在 `/prompt` 阶段被拒。
- 编辑器布局写在 `__ui`（`{x,y,w,title}`），提交前会被剥掉，随便写。

`comfy_build` 也接受更省事的 `spec`：

```json
{ "nodes": [{ "id": "1", "class_type": "UNETLoader", "inputs": {...} },
            { "id": "5", "class_type": "MiniMaxH3ImageToVideo", "inputs": {"prompt": "..."} }],
  "links": [{ "from": "1:0", "to": "10.model" }] }
```

## 3. 镜头分解（多镜头必做这一步）

在写任何节点之前，先把需求拆成镜头表。每个镜头一行，字段固定：

| 字段 | 说明 |
| --- | --- |
| `shot` | 镜号，`S01`、`S02`…，与工作流 id 一一对应 |
| `seconds` | 目标时长；**单镜 ≤17 秒**，H3 单次 1–17 秒（官方训练范围只到 15 秒 = 362 帧，362 以上未验证，结尾稳定性要实测） |
| `subject` | 主体 + 外观锚点（年龄、发型、服装颜色、材质） |
| `action` | 一个镜头只写一个连续动作，不要写「先…然后…再…」 |
| `camera` | 机位与运动：`中景固定`、`低角度缓推`、`手持跟随`、`俯拍环绕` |
| `lighting` | 光源与色温：`窗侧硬光 5600K`、`霓虹逆光`、`阴天平光` |
| `audio` | 环境声与对白（H3 出带声视频，必须写） |
| `continuity` | 与前一镜共享的元素：人物、服装、场景、运动方向、色板 |

拆分规则：

- **一镜一动作一机位**。动作换向、机位切换、时间跳跃都要拆镜。
- 总时长先粗排：30 秒 ≈ 3 个 10 秒镜；2 分钟 ≈ 12 个 10 秒镜。
- **先便宜后贵**：全部镜头先跑最低档（H3 用 `turbo480`-等价模板）验证构图与节奏，定稿镜头再按目标质量重跑。不要一上来全用最贵档。
- **一致性靠锚点不靠运气**：同一镜组固定同一套 prompt 前缀（主体 + 外观锚点 + 场景 + 光位），只改动作与机位；seed 用「基值 + 镜号」（`1000, 1001, 1002`），既可控又能回溯。
- 跨镜延续：把上一镜的产物（首帧图/最后一帧）作为下一镜的 `LoadImage` 输入，比纯文本续接稳定得多。

输出一张表再动手，一句话示例：用户说「拍一条 20 秒的雨夜街角，女孩撑伞等车」→ `S01` 6s 建立镜（全景缓推，雨帘，远处车灯）→ `S02` 8s 中景（女孩撑伞，雨滴打伞面，侧光）→ `S03` 6s 特写（伞沿滴水，眼神望向路口，环境声：雨+远处引擎）。

## 4. 组图：视频（MiniMax H3）模板

H3 走的是 `SamplerCustomAdvanced` 分支，不是 `KSampler`。稳定骨架（15 节点，照此顺序建 id）：

| id | class_type | 关键参数 |
| --- | --- | --- |
| 1 | `UNETLoader` | `unet_name`（用 `comfy_nodes` 查真实文件名）、`weight_dtype` |
| 2 | `CLIPLoader` | `clip_name`（qwen3vl 系列）、`type: "minimax"` |
| 3 | `VAELoader` | `vae_name` 视频 VAE |
| 4 | `VAELoader` | `vae_name` 音频 VAE |
| 5 | `MiniMaxH3ImageToVideo` | `width`、`height`、`length`（帧数）、`prompt` |
| 6 | `BasicGuider` | `model ← 15`、`conditioning ← 5` |
| 7 | `RandomNoise` | `noise_seed` |
| 8 | `KSamplerSelect` | `sampler_name`（如 `res_multistep`） |
| 9 | `BasicScheduler` | `scheduler`（`simple`）、`steps`、`denoise: 1.0` |
| 10 | `SamplerCustomAdvanced` | `noise←7`、`guider←6`、`sampler←8`、`sigmas←9`、`latent_image←5` |
| 11 | `VAEDecode` | `samples←10`、`vae←3` |
| 12 | `VAEDecodeAudio` | `samples←10`、`vae←4` |
| 13 | `CreateVideo` | `images←11`、`audio←12`、`fps: 24` |
| 14 | `SaveVideo` | `video←13`、`filename_prefix`、`format: "auto"` |
| 15 | `LoraLoaderModelOnly` | `model←1`、`lora_name`、`strength_model`（Turbo 档才挂；`6.model ← 15`） |

- 图生视频：`MiniMaxH3ImageToVideo` 还有 `start_image` 槽位（`LoadImage` 接进来）；带参考图改用 `MiniMaxH3ReferenceToVideo` 模板。
- **帧数换算**：`length = 5 + 17 * ceil((seconds * 24 - 5) / 17)`。常用值：5s=124、6s=158、8s=192、10s=243、15s=362、**17s=413**。注意 413 帧实际成片 17.2 秒（17 秒不在 17k+5 栅格上，只能向上吸附）；362 帧以上是官方未验证区间。
- Turbo 档用 8 步；质量档 20 步。`denoise` 保持 1.0。
- 分辨率：480 档 `864×480`，768 档 `1344×768`。长宽都必须是 8 的倍数。

```json
{"1":{"class_type":"UNETLoader","inputs":{"unet_name":"<用 comfy_nodes 查>","weight_dtype":"default"}},
 "5":{"class_type":"MiniMaxH3ImageToVideo","inputs":{"width":864,"height":480,"length":124,"prompt":"雨夜街角，女孩撑伞…"}},
 "7":{"class_type":"RandomNoise","inputs":{"noise_seed":1000}},
 "9":{"class_type":"BasicScheduler","inputs":{"scheduler":"simple","steps":8,"denoise":1.0}},
 "14":{"class_type":"SaveVideo","inputs":{"video":["13",0],"filename_prefix":"comfy-studio/S01","format":"auto"}}}
```

（示例只列改动点；完整图用 `comfy_workflow_list {id}` 拉模板再改，比从零手写快且不会漏必填项。）

## 5. 组图：图片模板（Flux / SDXL）

`CheckpointLoaderSimple` → `CLIPTextEncode`（正/负）→ `EmptyLatentImage` → `KSampler` → `VAEDecode` → `SaveImage`。Flux 用 `UNETLoader` + `DualCLIPLoader` + `CLIPTextEncodeFlux`（`guidance` 内嵌）+ `EmptyFluxLatentImage`，不需要负向提示。SDXL 尺寸用 `1024×1024` / `896×1152` / `1152×896`。图生图把 `EmptyLatentImage` 换成 `VAEEncode`，`denoise` 0.45–0.7。

## 6. 参数怎么选

| 参数 | 取值建议 |
| --- | --- |
| `steps` | 预览 8（Turbo）/ 15–20（常规）/ 25–30（定稿） |
| `denoise` | 文生图 1.0；图生图 0.45–0.7；局部重绘 0.6–0.85 |
| `cfg` | SDXL 5–7；Flux 走 `guidance` 3.0–3.5 |
| `sampler_name` | 通用 `euler` / `dpmpp_2m`；H3 用 `res_multistep` |
| `scheduler` | 通用 `normal`/`karras`；H3 用 `simple` |
| `noise_seed` / `seed` | 0–2^31-1；同镜组用「基值+镜号」，复现必须带回同一 seed |
| `fps` | H3 固定 24；输出播放器按此解释时长 |

## 7. 提示词结构（六段式）

`主体与外观锚点` + `动作（一个）` + `机位与镜头焦段` + `光线与色温` + `环境与天气` + `风格与质感`，最后补 `声音`（H3 必写）。多镜之间复用前四段，只改动作与机位。负向提示只写确实要规避的：`模糊、多余手指、文字水印、闪烁`。避免在正向里写「不要…」（会反向生效）。

## 8. 校验 → 执行 → 取回

1. `comfy_build {workflow}` → `status: "valid"` 才继续；`invalid` 按 `errors` 逐条修（缺必填、类名不存在、槽位越界、环）。若返回 `status: "unverified"`，说明 ComfyUI 离线、没对照节点库校验，先 `comfy_status` 确认在线再重跑 `comfy_build`。
2. `comfy_run {workflow, name:"S01", wait_seconds:0}` 先确认入队（`status: "queued"`，拿到 `prompt_id`），再用 `comfy_monitor {prompt_id}` 轮询。视频类任务通常几分钟，不要在前端长阻塞。
3. 完成后把返回的 `files` 原样贴进回复：图片是 `![name](url)`，视频是 `[name](url)`，再加上本地路径（`~/.dsh/comfy-studio/outputs/<prompt_id>/`）。
4. 多镜就让每镜一个 `prompt_id`，命名 `S01`…，全部跑完按镜号汇报：镜号 / 时长 / seed / 状态 / 链接。

## 9. 失败恢复表

| 症状 | 对策 |
| --- | --- |
| `ComfyUI 未运行` / 503 | `comfy_start_service` → `comfy_status` 轮询；仍失败则查 `~/.dsh/comfy-studio/config.json` 与计划任务 |
| 类名不存在 | 自定义节点没装或名字写错，`comfy_nodes {query}` 找真实类名 |
| 模型/文件名 400 | `comfy_nodes` 看该输入的 `options`，必须逐字一致（含 `.safetensors`） |
| 必填输入缺失 | `comfy_nodes` 对照 `input.required` 补齐 |
| 槽位越界 | 源节点 `output` 数组长度不够，检查接的是第几路输出 |
| 环形依赖 | 检查是否把下游结果又接回上游 |
| 任务排队不动 | `comfy_status` 看显存；显存被别的任务占住就等或 `comfy_cancel {clear:true}` |
| 出片黑屏/静音 | H3 确认 `VAEDecodeAudio` 与 `CreateVideo.audio` 都接了；`length` 是否 ≥ 5 |
| 结果丢文件 | `SaveVideo`/`SaveImage` 的 `filename_prefix` 别带绝对路径，用 `comfy-studio/xxx` |

## 10. 交付格式

跑完这样汇报，别堆 JSON：

```
S01 6s turbo480 seed=1000 完成 → [S01.mp4](/api/comfy-studio/view?filename=S01_00001.mp4&subfolder=comfy-studio&type=output)
本地：C:\Users\<user>\.dsh\comfy-studio\outputs\<prompt_id>\S01_00001.mp4
```

同时把定稿工作流 `comfy_workflow_save` 存库（id 用 `S01-<模板名>`），这样重跑、改参数、给别人复现都只需要一个 id。
