/**
 * 17 个 comfy_* 工具的 schema 单源（M3-A）。
 *
 * 下面的常量是 index.js toolSpecs() 里每条 tool({...}) 实参的值：描述、参数
 * properties、required 顺序、timeoutMs、outputProperties 一律不动。模型看到的
 * 就是这些字面量，改一个标点都可能让参数校验对不上，所以这一段不要随手格式化。
 *
 * 本文件只管形状：执行体由 createToolSet(deps) 注入（M3-B 的 runtime 表），
 * registry 不 import 业务模块，也不 import index.js。
 */
import type {
  JsonSchemaNode,
  RegisteredTool,
  ToolArgs,
  ToolDeps,
  ToolExec,
  ToolSchemaSpec,
} from './types.ts';
import { toLosslessJson, withToolCancellation } from './execute.ts';

/** 所有工具共享的输出字段。 */
const SHARED_OUTPUT_PROPERTIES: Record<string, JsonSchemaNode> = {
  status: { type: 'string' },
  message: { type: 'string' },
  online: { type: 'boolean' },
  baseUrl: { type: 'string' },
  prompt_id: { type: 'string' },
  files: {
    type: 'array',
    items: { type: 'string' }
  },
  workflow: { type: 'object' },
  nodes: { type: 'object' },
  errors: {
    type: 'array',
    items: { type: 'string' }
  },
  warnings: {
    type: 'array',
    items: { type: 'string' }
  },
  items: {
    type: 'array',
    items: { type: 'object' }
  }
};

/**
 * 共享 schema 只声明「每个工具都会返回的字段」。专属字段放各自的 outputProperties，
 * 否则等于向模型承诺一个假契约（comfy_free 的 unloaded 三键就是这么漏出去的）。
 */
export const TOOL_SPECS: readonly ToolSchemaSpec[] = [
  {
    name: 'comfy_status',
    description: '查询本机 ComfyUI 是否在线、端口、版本、显卡显存、队列长度。工作流编辑与提交前先用它确认服务状态。',
    properties: {
      refresh: { type: 'boolean', description: '强制重新探测端口，默认 false。' }
    },
    required: [],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_monitor',
    description: '一眼看全生成进度：当前节点 / 步数 / 百分比 / 预计剩余时间、显存与内存占用、队列剩余、GPU 利用率与温度、最近一次模型加载 / 中断 / 报错。用户问「生成到哪一步了 / 进度 / 显存 / 内存 / 卡住了吗 / 还要多久」时用我。',
    properties: {
      sample_ms: { type: 'integer', description: '先等这么久（毫秒）再取快照，让新的 tqdm 进度行落盘；默认 0 表示立刻返回缓存快照；上限 5000。' },
      watch_hint: { type: 'boolean', description: 'true 时追加一句中文建议，例如「队列还有 2 个任务」。' },
      prompt_id: { type: 'string', description: '传了就查这个任务的最终状态与产物（含图/视频链接）；不传则看实时快照。' },
      wait_seconds: { type: 'integer', description: '配合 prompt_id 用：最多等这么多秒，每 2 秒查一次，任务跑完（或失败/查不到）就立刻返回。默认 0 = 只查一次。用它替代自己 sleep：在短超时的执行环境里硬等会把整段代码拖超时。' }
    },
    required: [],
    timeoutMs: 900000,
    outputProperties: {
      summary: { type: 'string' },
      hint: { type: 'string' },
      compact: { type: 'string' },
      current: { type: 'object' },
      queue: { type: 'object' },
      vram: { type: 'object' },
      ram: { type: 'object' },
      gpu: { type: 'object' },
      recent: { type: 'object' },
      sampledAt: { type: 'string' },
      logPath: { type: 'string' }
    },
  },
  {
    name: 'comfy_start_service',
    description: '启动本机统一 ComfyUI（8188，一套实例同时服务 Qwen 图像与 H3 视频）。这是唯一允许的启动入口：已在线就直接复用 → 否则让 19488 网关 spawn 实例；网关没在跑会先把它拉起来。不会再直启 python main.py——那样出来的实例没有归属记录（网关接管不了、显存回收不了），ComfyUI 入口守卫也会拒绝。失败回执带 howTo：该看哪个日志、端口被外来进程占了怎么处理。',
    properties: {},
    required: [],
    timeoutMs: 30000,
    outputProperties: {},
  },
  {
    name: 'comfy_release',
    description: '停止统一 ComfyUI（8188）：只结束所有权记录在案的 pid（插件 started.json，或网关 instance.json 里命令行确为 main.py 的 pid），并杀掉整棵进程树；端口上认不出来的进程一律拒绝并点名，不按监听者推断归属。不碰 19488（网关）。',
    properties: {},
    required: [],
    timeoutMs: 30000,
    outputProperties: {},
  },
  {
    name: 'comfy_free',
    description: '清空已载权重腾显存，进程保留：向 8188 的 ComfyUI 直发 POST /free（unload_models + free_memory），再按每秒一次的 /system_stats 读数确认显存真的被释放。unloaded 只在实测释放量连续两次达到阈值（config 的 free_min_release_mib，默认 512 MiB）时为 true；超时返回 false 并说明实测等了多少秒。实例本来就空（used ≤ floor 或 free ≥ total − floor，网关 120 秒空闲后是常态）时立即返回 unloaded:true 并说明「本来就是空的」，不再等满上限。还有任务在跑/排队时拒绝换载（status=busy），读不到实例时如实报不可达（status=unreachable），不返回 0/0 假读数。不经 19488 网关，网关挂了照样能换载。',
    properties: {
      floor_mib: { type: 'integer', description: '判为成功的最小实测释放量（MiB）。不传就读 config 的 free_min_release_mib，默认 512。' },
      wait_seconds: { type: 'integer', description: '最长等待秒数。不传就读 config 的 gpu_wait_seconds，默认 600。' }
    },
    required: [],
    timeoutMs: 900000,
    outputProperties: {
      unloaded: { type: 'boolean' },
      vram_used: { type: 'integer' },
      vram_free: { type: 'integer' }
    },
  },
  {
    name: 'comfy_nodes',
    description: '按关键字或分类检索 ComfyUI 节点库，返回节点类名、分类、输入参数（类型/默认值/范围/可选项）、输出槽位。搭建工作流前必须用它核对真实类名与参数名，不要凭记忆写节点。搭出来的是「工作流」（节点图本体）；要复用就先 comfy_workflow_save，再基于它用 comfy_recipe_save 建配方。',
    properties: {
      query: { type: 'string', description: '类名或分类关键字，例如 KSampler、MiniMaxH3、video、image。' },
      category: { type: 'string', description: "按分类前缀过滤，例如 \"image\" 或 \"MiniMax H3\"。" },
      limit: { type: 'integer', description: '最多返回多少个节点，默认 40。' }
    },
    required: [],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_build',
    description: "装配并校验工作流。传 workflow 直接规范化（把 \"3\" 这类引用转成 [\"3\",0]，自动补布局）；传 spec 则按 {\"nodes\":[{id,class_type,inputs,ui}],\"links\":[{\"from\":\"3:0\",\"to\":\"5.prompt\"}]} 组装。返回校验后的 API 格式工作流与错误/提示清单。产物是「工作流」本体：要长期复用就 comfy_workflow_save，要预置参数就基于它 comfy_recipe_save。【节点命名是硬要求】给每个节点的 __ui.title 写这个节点在本图里的用途（如「风格化lora」「人物lora」「正向提示词」「首帧参考」「尺寸控制」），不许留空、不许照抄 class_type：同名 class_type 在一张图里常常有好几个（两条 LoraLoaderModelOnly、三四个 CLIPTextEncode），不写用途，图存下来之后人和 agent 都分不清哪个是哪个。spec 形式把同一对象放在 nodes[].ui。",
    properties: {
      workflow: { type: 'object', description: 'API 格式工作流对象（节点 id → {class_type, inputs, __ui}）。__ui 写 {title, x, y}：title 是节点用途名，必须每个节点都给。' },
      spec: { type: 'object', description: '简化装配描述：nodes + links。nodes[].ui 与 workflow 的 __ui 同形（{title,x,y}），按用途命名。' },
      validate: { type: 'boolean', description: '是否对照在线节点库强校验，默认 true。' }
    },
    required: [],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_run',
    description: '提交工作流到 ComfyUI 队列并取回结果。可用 workflow 直接提交，或用 library_id 提交已保存的工作流。返回 prompt_id、状态与产物（本地路径 + 预览链接）。只有任务已经在跑或排在队首时才等 wait_seconds；前面还有别的任务时立即返回 status=queued + queue_position（长队列里干等几十分钟没有意义，凭 prompt_id 用 comfy_monitor 追）。这里提交的是「工作流本体」（临时改图/调试用）；常规出图出片优先 comfy_recipe_run —— 配方 = 某个工作流 + 预置参数。',
    properties: {
      workflow: { type: 'object', description: 'API 格式工作流。' },
      library_id: { type: 'string', description: '已保存工作流的 id，二选一。' },
      name: { type: 'string', description: '本次运行的名字，写进任务记录。' },
      wait_seconds: { type: 'integer', description: '只对「已经在跑 / 排在队首」的任务生效的等待秒数，0 表示只提交不等待，默认 90；任务排在别人后面时不等待，直接返回 prompt_id 与队列位置。' }
    },
    required: [],
    timeoutMs: 300000,
    outputProperties: {},
  },
  {
    name: 'comfy_cancel',
    description: '取消一个排队/运行中的任务（prompt_id），或 clear:true 清空整个等待队列。运行中的任务会被 interrupt。',
    properties: {
      prompt_id: { type: 'string' },
      clear: { type: 'boolean' }
    },
    required: [],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_workflow_save',
    description: '把工作流存进 DSH 的工作流库（~/.dsh/comfy-studio/workflows），之后面板里能直接用 library_id 打开与运行。存的是「工作流本体」：节点与连线一经保存就冻结，参数值可以改，结构不能改 —— 要改结构请新建一条（不传 id 或 new_copy:true）。bind 是「参数名 → 节点id.输入名」的映射，属于工作流；参数束只带参数值。要建参数束用 comfy_recipe_save。【保存前给每个节点写 __ui.title】按用途命名（「风格化lora」「人物lora」「正向提示词」「参考图」…），这是面板与后续读取唯一能认出节点的东西；缺了它，以后打开这张图只能看到一片 class_type。title 不参与结构签名，改名不会把图判成变体，也不会影响已有配方。',
    properties: {
      name: { type: 'string' },
      workflow: { type: 'object', description: 'API 格式工作流（节点 id → {class_type, inputs, __ui:{title,x,y}}）。__ui.title 按用途命名，每个节点都要有。' },
      id: { type: 'string', description: '同一条工作流重存时给 id（只允许改参数值，结构变了会 400）。' },
      note: { type: 'string' },
      tags: {
        type: 'array',
        items: { type: 'string' }
      },
      bind: { type: 'object', description: '{ 参数名: "节点id.输入名" }：参数束按这张表把参数写进节点。不传则沿用既有映射；传 {} 清空。' },
      new_copy: { type: 'boolean', description: 'true 时跳过复用，强制新建一条同形态条目（用户要独立命名的副本时用）。' }
    },
    required: ['name', 'workflow'],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_workflow_bind',
    description: '只改一条工作流的 bind（参数名 → "节点id.输入名" 的映射），不动节点图、不动任何参数束。参数束只存参数值，落点全靠这张表：bind 少一个键，对应参数在运行时就没有落点（会被拒绝，而不是静默用节点默认值）。mode=merge（默认）逐键覆盖、未提到的键沿用；mode=replace 整表替换。每个目标节点的 nodeId 必须真的存在于这条工作流里，否则 400 点名——写错 nodeId 的后果是「参数看着有、跑起来不生效」。',
    properties: {
      id: { type: 'string', description: '工作流 id（库 id / wf-<签名>）。' },
      bind: { type: 'object', description: '{ 参数名: "节点id.输入名" }；参数名不能用保留名 recipe / wait_seconds。' },
      mode: {
        type: 'string',
        enum: ['merge', 'replace'],
        description: 'merge（默认）逐键覆盖；replace 整表替换。'
      }
    },
    required: ['id', 'bind'],
    timeoutMs: 120000,
    outputProperties: {
      id: { type: 'string' },
      bindCount: { type: 'integer' },
      added: { type: 'array', items: { type: 'string' } },
      removed: { type: 'array', items: { type: 'string' } }
    },
  },
  {
    name: 'comfy_workflow_list',
    description: '列出工作流（节点图本体）：模板（磁盘上的历史工作流）、工作流库（用 workflow_save 存的）、以及只存在于配方里的 base 工作流。每个工作流带 recipeCount / recipeIds —— 配方是它的下一级：基于它 + 预置参数，不复制节点图，也不能脱离它存在。要图就用本工具（传 id），要参数就用 comfy_recipe_list。读图先看每个节点的 __ui.title：那是保存时写的用途名（「风格化lora」「正向提示词」…），没有 title 才退回去看 class_type。',
    properties: {
      source: {
        type: 'string',
        enum: ['all', 'template', 'library', 'recipe-base'],
        description: '只看某一类来源，默认全部；传 id 时作为读取来源提示（不传则依次尝试三种）。'
      },
      withRecipes: { type: 'boolean', description: 'true 时附带每个工作流下面的配方清单（id / name / label / kind / outputs）。' },
      id: { type: 'string', description: '传了就只返回这个工作流的完整节点图（模板 id / 库 id / wf-<签名>）；不传则列清单。' }
    },
    required: [],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_workflow_delete',
    description: "删除一个工作流，并默认把挂在它下面的配方一起删掉（配方是它的下一级，本体没了就成孤儿）。id 用 comfy_workflow_list 返回的 id：库条目连库文件一起删；recipe-base（id 形如 wf-<签名>，图只存在于配方里）删的就是那组配方。传 recipes:\"keep\" 时只删工作流本体、配方留在磁盘上（失去归属但仍能直接运行）。只删工作流与配方文件，已生成的图片/视频不受影响；模板来源的 .json 不在这里删（走模板删除）。",
    properties: {
      id: { type: 'string', description: '工作流 id：库条目 id，或 wf-<签名> / 裸签名。' },
      recipes: {
        type: 'string',
        enum: ['delete', 'keep'],
        description: 'delete（默认）连配方一起删；keep 只删工作流本体。'
      }
    },
    required: ['id'],
    timeoutMs: 120000,
    outputProperties: {
      id: { type: 'string' },
      signature: { type: 'string' },
      workflowDeleted: { type: 'boolean' },
      partial: { type: 'boolean' },
      recipes: { type: 'object' },
      siblingsRemaining: { type: 'integer' },
      sharedWith: { type: 'array', description: '同签名下的其他库条目（它们的配方也在这批里）' },
      recipeNames: { type: 'array', description: '本次真删掉的配方名' }
    },
  },
  {
    name: 'comfy_workflow_merge',
    description: '把几条重复的工作流合并成一条：from 里的形态副本（equal / shape-copy）并入 into，挂在副本下的配方改归属到 into，副本条目删除。任一条是真实变体就整批 409 且一个字节都不写（先全量校验再执行写）。合并只换归属，不删任何配方。面板与清理脚本共用这条能力。',
    properties: {
      from: { type: 'array', items: { type: 'string' }, description: '要合并掉的工作流 id 数组（只接受与 into 等价的形态副本；id 来自 comfy_workflow_list）。' },
      into: { type: 'string', description: '保留的工作流 id：name / note / tags / 节点图一律保持原样。' }
    },
    required: ['from', 'into'],
    timeoutMs: 120000,
    outputProperties: {
      moved: { type: 'array', items: { type: 'object' }, description: '被重绑的配方：[{recipeId, from}]' },
      deleted: { type: 'array', items: { type: 'string' }, description: '被合并掉的（已删除的）工作流 id' }
    },
  },
  {
    name: 'comfy_recipe_list',
    description: '列出参数束。参数束 = 「某条工作流 + 一组结构性参数」：不复制节点图、不存 bind；同一工作流下参数组合唯一，填一样的参数就是同一条束（撞键自动复用）。每条回执都带 bind（{参数名:"节点id.输入名"}）与 params，拿到就能直接 comfy_recipe_run。name 对 id / 名称 / label / 别名做模糊匹配，一律返回集合；exact:true 时要求唯一命中。',
    properties: {
      kind: {
        type: 'string',
        enum: ['image', 'video'],
        description: '只看图像束或视频束，默认两类都列。'
      },
      name: { type: 'string', description: '按名称模糊查（同时匹配 id / 名称 / label / 别名）。' },
      workflowId: { type: 'string', description: '只看挂在某条工作流下的束（库 id / wf-<签名> / 模板 id 都认）。' },
      params: { type: 'object', description: '按结构性参数精确筛选：只返回参数与这几项完全相同的束。' },
      exact: { type: 'boolean', description: 'true 时名称必须精确命中一条，多命中直接报错。' },
      pinned: { type: 'boolean', description: 'true 只看已固定；false 只看未固定。' },
      limit: { type: 'integer', description: '最多返回多少条，默认 50。' },
      offset: { type: 'integer', description: '跳过前 N 条，默认 0。' }
    },
    required: [],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_recipe_delete',
    description: '删除单份配方（image / video 两个目录都会找；id 来自 comfy_recipe_list，不是配方名）。配方文件与它自带的 ui 一起消失，已生成的媒体不受影响。要把一张图下面的配方全部清掉（连工作流本体）就用 comfy_workflow_delete。',
    properties: {
      id: { type: 'string', description: '配方 id（comfy_recipe_list 返回的 id）。' }
    },
    required: ['id'],
    timeoutMs: 120000,
    outputProperties: {
      id: { type: 'string' },
      kind: { type: 'string' },
      deleted: { type: 'boolean' },
      path: { type: 'string' }
    },
  },
  {
    name: 'comfy_recipe_save',
    description: '保存参数束：某条工作流 + 一组结构性参数（模型/lora 名与强度、尺寸/画幅、时长、步数、cfg、sampler）。束不存节点图、不存 bind：图与 bind 都在工作流上。唯一性：同一工作流下参数组合相同就是同一条束 —— 撞键时不新建，直接返回既有那条（matched:true），你给的新名字记进别名。prompt / negative / seed / 参考图不是结构性参数，不参与唯一性（运行时临时覆盖即可），作为束的运行时默认值保存。只传 workflowId 表示挂到已有工作流；同时传 workflow 图会先按「结构冻结」规则存成/复用一条工作流（结构变了会新建）。',
    properties: {
      kind: {
        type: 'string',
        enum: ['image', 'video'],
        description: '束类型：image 出图，video 出视频。'
      },
      name: { type: 'string', description: '束名（标签）。撞键时既有名字优先，这里给的名字进 aliases。' },
      params: { type: 'object', description: '结构性参数。键名对应工作流 bind（如 width/lora_strength）；提示词、种子、参考图也可放进来，它们不进唯一键。' },
      workflowId: { type: 'string', description: '挂到哪条工作流（库 id / wf-<签名> / 模板 id）。推荐：先 comfy_workflow_save，再只传 workflowId。' },
      workflow: { type: 'object', description: '可选：API 格式节点图。不传 workflowId 时先用它存成一条工作流；工作流结构一经保存不可覆盖。同样给每个节点带 __ui.title 按用途命名。' },
      workflowName: { type: 'string', description: '同时传 workflow 时，新建工作流用的名字；不传就用 label 或 name。' },
      bind: { type: 'object', description: '可选：{ 参数名: "节点id.输入名" }，写进工作流（首个束建立映射时用）。' },
      label: { type: 'string', description: '显示名（面板里显示的名字）。' },
      output: { type: 'object', description: '{type:"image"|"video"}；不传就按工作流里的输出节点推断。' },
      pinned: { type: 'boolean', description: 'true 固定这条束（未固定且 30 天不用会被归档）。' },
      ui: { type: 'object', description: '可选表单 schema（{version:1, fields:[...]}）。不传就按工作流 bind + 参数自动推导。' }
    },
    required: ['kind', 'params'],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_recipe_run',
    description: '用户要出图、画图、生成图片、出片、生成视频时用我（首选入口）。按参数束出图或出视频：束只带参数，图与 bind 取自它所属的工作流；params 按 bind 写进节点，提交 /prompt、轮询 /history，再用 /view 取回产物存到 ~/.dsh/comfy-studio/outputs/{images,videos}/<taskId>.<ext>。返回 taskId、本地路径、sha256 与 /api/comfy-studio/output?id=<taskId> 播放地址。recipe 可传束 id 或束名（唯一模糊命中即可）。params 只放行运行时覆盖：prompt / negative / seed / 参考图 / wait_seconds —— 结构性参数（尺寸、lora 强度、时长、步数）要改就新建一条束，否则跑出来的东西没有对应的束。要临时改图或拼新图，用 comfy_run。时长上限 17 秒（17 秒 = 413 帧，17.2 秒以上不接受）；「时长必须在 1 到 15 之间」是旧版本的报错，已经放开到 17，看到它说明你在跟旧数据/旧会话对话，不要据此把镜头降到 15 秒。',
    properties: {
      recipe: { type: 'string', description: '参数束：id 或名称（名称多命中会列出候选并报错）；也可以把束对象 JSON.stringify 后传进来。' },
      workflowId: { type: 'string', description: '可选断言：这条束必须属于该工作流（库 id / wf-<签名>），不匹配直接报错。' },
      params: { type: 'object', description: '运行时覆盖，放行 prompt / negative / seed / 参考图路径 / wait_seconds / duration_seconds。**duration_seconds 可单次覆盖**（1–17 秒，17 秒 = 413 帧）：想跑 17 秒就直接传，不必新建束；遇到「时长」相关报错时先确认上限是 17，不要自己降到 15。值为本地图片路径（绝对或相对）时先上传到 ComfyUI input 的 dsh-ref/，文件名取内容 sha256：换图必换名，不受节点缓存影响；路径写错或落不到 LoadImage 槽位会直接报错。' },
      wait_seconds: { type: 'integer', description: '等待结果的秒数，默认图像 600、视频 1800。只对「已经在跑 / 排在队首」的任务生效：前面还有别的任务时立即返回 status=queued + queue_position，不占用会话空等。' },
      dry_run: { type: 'boolean', description: 'true 时只做预检：把你给的 params 按 bind 试写一遍，报出「哪些参数没有落点 / bind 指向不存在的节点 / 工作流已失效」，不提交任何任务。调参数时先用它，别靠跑实验试。' }
    },
    required: ['recipe'],
    timeoutMs: 1800000,
    outputProperties: {},
  },
];

/**
 * 把一条裸定义包成宿主认得的花括号形状。
 * presentationMeta / render 在所有工具间共享——面板只显示状态、消息与文件列表。
 */
function buildOutput(spec: ToolSchemaSpec): RegisteredTool['output'] {
  return {
    schema: {
      type: 'object',
      properties: { ...SHARED_OUTPUT_PROPERTIES, ...spec.outputProperties },
      required: ['status'],
    },
    presentationMeta: (_args, result) => ({
      status: result.status,
      message: result.message ?? '',
      prompt_id: result.prompt_id ?? '',
    }),
    render: (_args, result) => {
      const lines: string[] = [];
      if (result.message) lines.push(String(result.message));
      if (Array.isArray(result.files)) {
        for (const file of result.files) lines.push(String(file));
      }
      if (Array.isArray(result.errors) && result.errors.length > 0) lines.push(`错误：${result.errors.join('；')}`);
      if (Array.isArray(result.warnings) && result.warnings.length > 0) lines.push(`提示：${result.warnings.join('；')}`);
      // 什么都没匹配到也要给一段可见文本：render 返回空数组时宿主面板会是一片空白。
      if (lines.length === 0) lines.push(JSON.stringify(result));
      return [{ type: 'text', text: lines.join('\n') }];
    },
  };
}

/**
 * 注册表出口：18 条 schema + 注入的 runtime。
 *
 * 缺执行体时在构建阶段就指名报错，而不是等到某次工具调用才发现——一半工具静默
 * 注册成功、调用时报 "run is not a function"，排查成本高得多。
 */
export function createToolSet(deps: ToolDeps): RegisteredTool[] {
  return TOOL_SPECS.map((spec): RegisteredTool => {
    const run = deps.runtime[spec.name];
    if (typeof run !== 'function') {
      throw new Error(`工具 ${spec.name} 缺少执行体：createToolSet 需要 deps.runtime['${spec.name}'] 是一个函数。`);
    }
    // 出口统一净化：见 execute.ts 的 toLosslessJson 注释。取消收口的 cancelled 结果
    // 也一并过一遍，免得以后往返回值里加一个可选字段就整次调用失败。
    return {
      name: spec.name,
      description: spec.description,
      parameters: {
        type: 'object',
        properties: spec.properties,
        required: spec.required,
        additionalProperties: false,
      },
      timeoutMs: spec.timeoutMs,
      output: buildOutput(spec),
      execute: (args: ToolArgs, exec?: ToolExec) => Promise.resolve(withToolCancellation(spec.name, run, args, exec))
        .then((result) => (result === undefined ? result : toLosslessJson(result))),
    };
  });
}
