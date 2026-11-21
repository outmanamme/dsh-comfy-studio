/**
 * 16 个 comfy_* 工具的 schema 单源（M3-A）。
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
      prompt_id: { type: 'string', description: '传了就查这个任务的最终状态与产物（含图/视频链接）；不传则看实时快照。' }
    },
    required: [],
    timeoutMs: 30000,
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
    description: '启动本机统一 ComfyUI（8188，一套实例同时服务 Qwen 图像与 H3 视频）。流程：已在线就直接复用 → 否则直启 python main.py → 轮询到在线。',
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
    description: "装配并校验工作流。传 workflow 直接规范化（把 \"3\" 这类引用转成 [\"3\",0]，自动补布局）；传 spec 则按 {\"nodes\":[{id,class_type,inputs}],\"links\":[{\"from\":\"3:0\",\"to\":\"5.prompt\"}]} 组装。返回校验后的 API 格式工作流与错误/提示清单。产物是「工作流」本体：要长期复用就 comfy_workflow_save，要预置参数就基于它 comfy_recipe_save。",
    properties: {
      workflow: { type: 'object', description: 'API 格式工作流对象（节点 id → {class_type, inputs}）。' },
      spec: { type: 'object', description: '简化装配描述：nodes + links。' },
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
    description: '把工作流存进 DSH 的工作流库（~/.dsh/comfy-studio/workflows），之后面板里能直接用 library_id 打开与运行。存的是「工作流本体」；要带预置参数的版本，用 comfy_recipe_save 基于它创建配方（一个工作流可以有多个配方）。',
    properties: {
      name: { type: 'string' },
      workflow: { type: 'object' },
      id: { type: 'string', description: '覆盖已有工作流时给 id。' },
      note: { type: 'string' },
      tags: {
        type: 'array',
        items: { type: 'string' }
      }
    },
    required: ['name', 'workflow'],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_workflow_list',
    description: '列出工作流（节点图本体）：模板（磁盘上的历史工作流）、工作流库（用 workflow_save 存的）、以及只存在于配方里的 base 工作流。每个工作流带 recipeCount / recipeIds —— 配方是它的下一级：基于它 + 预置参数，不复制节点图，也不能脱离它存在。要图就用本工具（传 id），要参数就用 comfy_recipe_list。',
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
      siblingsRemaining: { type: 'integer' }
    },
  },
  {
    name: 'comfy_recipe_list',
    description: '列出配方。配方 = 「某个工作流 + 预置参数」的下一级版本，不复制节点图：baseSig/workflowSig 就是它的工作流结构签名，与 comfy_workflow_list 的 signature 对应。可按 kind 过滤，也可用 workflowId 只看某个工作流下面的配方。',
    properties: {
      kind: {
        type: 'string',
        enum: ['image', 'video'],
        description: '只看图像配方或视频配方，默认两类都列。'
      },
      workflowId: { type: 'string', description: '只看挂在某个工作流下面的配方：传 wf-<签名> 或签名本身。' }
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
    description: '把一份配方存进配方库：工作流 + bind 参数映射 + 产物类型，并可带 ui（表单 schema）、params（默认参数）与 label（显示名）——不带 ui 的配方在创作台里没有表单定义，只能当纯工作流用。id 恒由 sha256(kind:name) 前 16 位派生（同名同类型直接覆盖）；bind 的参数名不能用保留名 recipe / wait_seconds。必须指向一个已存在的工作流（workflowId，或用内联 workflow 算出同一结构签名）；同一工作流可以有多个配方。',
    properties: {
      kind: {
        type: 'string',
        enum: ['image', 'video'],
        description: '配方类型：image 出图，video 出视频。'
      },
      name: { type: 'string', description: '配方名，例如 h3-turbo480。' },
      workflow: { type: 'object', description: 'API 格式工作流（节点 id → {class_type, inputs}）。' },
      bind: { type: 'object', description: "{ 参数名: \"节点id.输入名\" }，运行时按参数写进对应节点；recipe 与 wait_seconds 是保留名。" },
      label: { type: 'string', description: '显示名（创作台配方列表里显示的名字）；不传就用 name。' },
      params: { type: 'object', description: '参数默认值，键名与 bind 一致；创作台一打开就填这些值。' },
      ui: { type: 'object', description: '表单 schema（{version:1, fields:[...]}），与 POST recipe/save 的 ui 同形状；非法 ui 在写盘前就以 400 失败。' },
      output: { type: 'object', description: "{type:\"image\"|\"video\"}，决定产物落 images 还是 videos。" }
    },
    required: ['kind', 'name', 'workflow'],
    timeoutMs: 120000,
    outputProperties: {},
  },
  {
    name: 'comfy_recipe_run',
    description: '用户要出图、画图、生成图片、出片、生成视频时用我（首选入口）。按配方出图或出视频：把 params 里每个参数按 bind 写进工作流对应节点的 inputs，提交 /prompt、轮询 /history，再用 /view 取回产物存到 ~/.dsh/comfy-studio/outputs/{images,videos}/<taskId>.<ext>。返回 taskId、本地路径、sha256 与 /api/comfy-studio/output?id=<taskId> 播放地址。注意：真正提交的是配方背后的那个工作流（bind 只是把参数写进它的节点）；要临时改图或拼新图，用 comfy_run。',
    properties: {
      recipe: { type: 'string', description: '配方 id；也可以把配方对象 JSON.stringify 后传进来。' },
      workflowId: { type: 'string', description: '可选：断言这份配方确实基于该工作流（wf-<签名> 或签名），不匹配直接报错。' },
      params: { type: 'object', description: '要写进工作流的参数，键名对应配方的 bind；没传的参数沿用工作流默认值。wait_seconds 也可以放在这里。' },
      wait_seconds: { type: 'integer', description: '等待结果的秒数，默认图像 600、视频 1800。只对「已经在跑 / 排在队首」的任务生效：前面还有别的任务时立即返回 status=queued + queue_position，不占用会话空等。' }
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
 * 注册表出口：16 条 schema + 注入的 runtime。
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
