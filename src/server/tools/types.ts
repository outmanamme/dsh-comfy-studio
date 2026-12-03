/**
 * 工具层的类型契约（M3-A）。
 *
 * 把三件事拆开：宿主看到的「注册定义」、注册表收到的「依赖」、每个工具真正的
 * 「执行体」。拆开的理由很实际——registry 只负责形状（17 条 schema 不重复），
 * M3-B 只负责把 17 个 run 接进 runtime，两边都能单独测试，业务逻辑也不会被
 * 类型文件拖进来。
 */

/**
 * 工具参数与输出只用到 JSON Schema 的一个子集；不认识的关键字原样透传，
 * 这样 index.js 里以后新增 minimum / oneOf 之类也不必先改类型。
 */
export interface JsonSchemaNode {
  type?: string;
  description?: string;
  enum?: readonly string[];
  items?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  required?: readonly string[];
  additionalProperties?: boolean;
  [keyword: string]: unknown;
}

/**
 * index.js 里 tool() 解构出的那份裸定义，去掉 run。
 * properties / required / timeoutMs / outputProperties 的取值必须与源码逐字一致：
 * 模型看到的就是这几个字段，改一个标点都可能让参数校验失败。
 */
export interface ToolSchemaSpec {
  /** 收窄到 ToolName（见本文件末尾）：runtime 查表时不会落到 string 索引上。 */
  name: ToolName;
  description: string;
  properties: Record<string, JsonSchemaNode>;
  required: readonly string[];
  timeoutMs: number;
  outputProperties: Record<string, JsonSchemaNode>;
}

/** 宿主传给 execute 的第二个参数里，本层真正读取的只有取消信号。 */
export interface ToolExec {
  signal?: AbortSignal;
  [extra: string]: unknown;
}

/** 工具入参：形状由各工具的 properties 决定，这里不做静态约束（否则就和 schema 重复了）。 */
export type ToolArgs = Record<string, unknown>;

/** 工具返回值：宿主只保证它是 lossless JSON，每个工具的字段形状各不相同。 */
export type ToolResult = Record<string, unknown>;

/** 单个工具的执行体：返回值原样交给 lossless 净化，不做形状假设。 */
export type ToolRuntime = (args: ToolArgs, exec?: ToolExec) => Promise<unknown>;

/** 17 个工具名，顺序与 index.js toolSet() 的声明顺序一致。 */
export type ToolName =
  | 'comfy_status'
  | 'comfy_monitor'
  | 'comfy_start_service'
  | 'comfy_release'
  | 'comfy_free'
  | 'comfy_nodes'
  | 'comfy_build'
  | 'comfy_run'
  | 'comfy_cancel'
  | 'comfy_workflow_save'
  | 'comfy_workflow_bind'
  | 'comfy_workflow_list'
  | 'comfy_workflow_delete'
  | 'comfy_workflow_merge'
  | 'comfy_recipe_list'
  | 'comfy_recipe_delete'
  | 'comfy_recipe_save'
  | 'comfy_recipe_run';

/** runtime 允许缺项：缺哪个，createToolSet 就指名报哪个（见 registry.ts）。 */
export type ToolRuntimeMap = Partial<Record<ToolName, ToolRuntime>>;

/** /queue 的形状：两段数组，元素是 [number, promptId, prompt, extra, outputs]。 */
export interface ComfyQueueShape {
  queue_running?: readonly unknown[];
  queue_pending?: readonly unknown[];
  [key: string]: unknown;
}

/** /history/<id> 与产物列表里的单个文件。 */
export interface ComfyFileShape {
  filename: string;
  subfolder?: string;
  type?: string;
  kind?: string;
  [key: string]: unknown;
}

/** 一次提交的产物：状态、文件、错误三件套。 */
export interface ComfyOutputsShape {
  status?: string;
  files?: readonly ComfyFileShape[];
  error?: string;
  [key: string]: unknown;
}

/**
 * ComfyUI 侧端口：工具执行体唯一允许依赖的客户端面，方法名取自重构前 index.js
 * 里 client 的实际用法（systemStats / queue / history / outputs / view / cancel ...）。
 *
 * 注册表本身不调用这些方法——它只把 deps 交给 M3-B 的 runtime 工厂。把端口单独
 * 声明出来，是为了让 runtime 的依赖有单一出处，而不是在 16 个 run 里各自 import
 * 传输层；参数细节以旧 client 为准，适配时按实际签名收窄。
 */
export interface ComfyPort {
  readonly baseUrl: string;
  systemStats(): Promise<Record<string, unknown> | undefined>;
  queue(): Promise<ComfyQueueShape | undefined>;
  history(promptId: string): Promise<Record<string, unknown> | undefined>;
  recentHistory(): Promise<Record<string, unknown> | undefined>;
  outputs(promptId: string): Promise<ComfyOutputsShape>;
  objectInfo(): Promise<Record<string, unknown>>;
  view(query: { filename: string; subfolder?: string; type?: string }): Promise<Response>;
  cancel(promptId: string, options?: unknown): Promise<unknown>;
  interrupt(promptId: string): Promise<unknown>;
  clearQueue(): Promise<unknown>;
  deleteQueueItems(promptIds: readonly string[]): Promise<unknown>;
  free(): Promise<unknown>;
}

/** 注册表收到的依赖：runtime 必填，ComfyUI 端口由 M3-B 的 runtime 工厂消费。 */
export interface ToolDeps {
  runtime: ToolRuntimeMap;
  comfy?: ComfyPort;
}

/** presentationMeta 的返回值：宿主面板上显示的那一小撮字段。 */
export interface ToolPresentation {
  status: unknown;
  message: unknown;
  prompt_id: unknown;
}

export type ToolPresentationMeta = (args: ToolArgs, result: ToolResult) => ToolPresentation;

export type ToolRender = (args: ToolArgs, result: ToolResult) => { type: 'text'; text: string }[];

/**
 * 注册给宿主的形状，与 index.js tool() 的返回值逐字对应。
 * 这里不 import 宿主的类型：插件包不依赖 dsh 内部包，靠结构匹配即可。
 */
export interface RegisteredTool {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, JsonSchemaNode>;
    required: readonly string[];
    additionalProperties: false;
  };
  timeoutMs: number;
  output: {
    schema: {
      type: 'object';
      properties: Record<string, JsonSchemaNode>;
      required: readonly string[];
    };
    presentationMeta: ToolPresentationMeta;
    render: ToolRender;
  };
  execute: (args: ToolArgs, exec?: ToolExec) => Promise<unknown>;
}
