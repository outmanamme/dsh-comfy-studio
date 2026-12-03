/**
 * /object_info 的节点 schema 缓存 —— M3-c。
 *
 * 两件事：
 *  1. compactNodeSchema：把 ComfyUI 的原始 /object_info 压成编辑器需要的形状。
 *     语义与 comfy.js 的 compactObjectInfo / compactTypeSpec / jsonTextRule 逐条对齐
 *     （那三个函数在 M5 迁移时删掉，这里成为唯一实现）。
 *  2. NodeSchemaCache：带 TTL 的内存 + 可注入持久化缓存。
 *     SQLite 由 createDbSchemaStorage 充当 SchemaStorage：它只做值导入
 *     （DAO），node:sqlite 仅以类型出现，所以本文件不绑定运行时驱动。
 *
 * 缓存键就是 baseUrl（去掉尾斜杠）：同一台机器换端口就是换实例，
 * 不同实例的节点清单不同，不能混。
 */

import type { DatabaseSync } from 'node:sqlite';
import { deleteNodeSchema, getNodeSchema, putNodeSchema } from '../db/dao/node-schema.ts';

const CACHE_VERSION = 1;
const DEFAULT_TTL_MS = 5 * 60_000;

/** 精确白名单：这两个节点的文本输入整份都是 JSON（空值也要给树）。 */
export const JSON_TEXT_INPUTS: ReadonlyArray<{
  classType: string;
  input: string;
  rootKind: 'object' | 'array';
  seed?: unknown;
  arrayItem?: unknown;
}> = [
  {
    classType: 'Krea2RegionalBuilder',
    input: 'regions_data',
    rootKind: 'object',
    seed: { regions: [] },
    arrayItem: {
      shape: 'rect', x: 0.1, y: 0.1, w: 0.3, h: 0.3,
      rtype: 'obj', text: '', loras: [],
    },
  },
  { classType: 'Krea2RegionsFromIdeogram', input: 'caption_json', rootKind: 'object' },
  {
    classType: 'MiniMaxH3AttachLoRAWindowsT8',
    input: 'windows_json',
    rootKind: 'array',
    seed: [],
    arrayItem: {
      name: '', strength: 1, start_percent: 0, end_percent: 1, enabled: true,
    },
  },
];

/** 名字兜底档：命中时按 'auto' 处理，只有当前值真能解析成对象/数组才上树。 */
export const JSON_TEXT_NAME_HINTS: readonly string[] = [
  'regions_data', 'region_data', 'builder_state', 'state_data', 'caption_json',
  'config_json', 'json_data', 'params_json', 'kv_data',
];

export interface JsonTextRule {
  mode: 'object' | 'array' | 'auto';
  matched: 'exact' | 'name';
  seed?: unknown;
  arrayItem?: unknown;
}

/** 查一条输入该不该按 JSON 文本编辑；语义等同 comfy.js jsonTextRule。 */
export function jsonTextRule(classType: string, inputName: string): JsonTextRule | undefined {
  const owner = String(classType ?? '');
  const name = String(inputName ?? '');
  for (const rule of JSON_TEXT_INPUTS) {
    if (rule.classType === owner && rule.input === name) {
      const out: JsonTextRule = {
        mode: rule.rootKind === 'array' ? 'array' : 'object',
        matched: 'exact',
      };
      if (rule.seed !== undefined) out.seed = rule.seed;
      if (rule.arrayItem !== undefined) out.arrayItem = rule.arrayItem;
      return out;
    }
  }
  if (JSON_TEXT_NAME_HINTS.includes(name)) return { mode: 'auto', matched: 'name' };
  return undefined;
}

export interface CompactTypeSpec {
  kind: string;
  type: string;
  [key: string]: unknown;
}

/**
 * 把 ComfyUI 的位置参数压成扁平、JSON 安全的对象：
 * ['INT', {default: 5, min: 1}] → {kind:'int', type:'INT', default:5, min:1}
 * [['a','b'], {}] → {kind:'combo', type:'COMBO', options:['a','b']}
 */
export function compactTypeSpec(spec: unknown): CompactTypeSpec {
  if (spec !== null && typeof spec === 'object' && !Array.isArray(spec)
    && typeof (spec as { kind?: unknown }).kind === 'string') {
    return spec as CompactTypeSpec;
  }
  const raw = Array.isArray(spec) ? spec : [spec];
  const head = raw[0];
  const metaRaw = raw.length > 1 && raw[1] !== null && typeof raw[1] === 'object' ? raw[1] : {};
  const meta = metaRaw as Record<string, unknown>;
  const out: CompactTypeSpec = { kind: 'link', type: 'LINK' };

  if (Array.isArray(head)) {
    out.kind = 'combo';
    out.type = 'COMBO';
    out.options = head.slice();
  } else if (typeof head === 'string') {
    const upper = head.toUpperCase();
    if (upper === 'COMBO') {
      out.kind = 'combo';
      out.type = 'COMBO';
      out.options = Array.isArray(meta.options) ? meta.options.slice() : [];
    } else if (upper === 'INT' || upper === 'FLOAT' || upper === 'STRING' || upper === 'BOOLEAN') {
      out.kind = upper.toLowerCase();
      out.type = upper;
    } else {
      out.kind = 'link';
      out.type = head;
    }
  }

  if (!Array.isArray(meta.options)) {
    if ('default' in meta) out.default = meta.default;
    if ('min' in meta) out.min = meta.min;
    if ('max' in meta) out.max = meta.max;
    if ('step' in meta) out.step = meta.step;
    if (meta.multiline === true) out.multiline = true;
    if (typeof meta.tooltip === 'string') out.tooltip = meta.tooltip;
    if (meta.dynamicPrompts === true) out.dynamicPrompts = true;
    if (meta.control_after_generate === true || typeof meta.control_after_generate === 'string') {
      out.controlAfterGenerate = meta.control_after_generate;
    }
    if (meta.image_upload === true) out.imageUpload = true;
  } else {
    out.options = meta.options.slice();
  }

  // 自动增长组（COMFY_AUTOGROW）的 template 必须一起带过来：压缩之后
  // 校验层只能看到这个对象，丢了就分不清「min=0 可省略」和「真的缺必填」。
  if (typeof head === 'string' && /^COMFY_AUTOGROW/i.test(head)) {
    const template = (meta.template ?? undefined) as { names?: unknown; min?: unknown } | undefined;
    out.autogrow = {
      names: Array.isArray(template?.names) ? template.names.map(String) : [],
      min: Number.isFinite(Number(template?.min)) ? Number(template?.min) : 1,
    };
  }

  if (out.kind === 'combo') {
    const options = Array.isArray(out.options) ? out.options : [];
    if (out.default === undefined && options.length > 0) out.default = options[0];
  }
  if (out.default === undefined && out.kind === 'string') out.default = '';
  if (out.default === undefined && out.kind === 'boolean') out.default = false;
  return out;
}

export interface CompactNodeDef {
  category: string;
  description: string;
  output: string[];
  outputName: string[];
  outputNode: boolean;
  outputIsList: boolean[];
  deprecated: boolean;
  experimental: boolean;
  order: { required: string[]; optional: string[] };
  input: { required: Record<string, CompactTypeSpec>; optional: Record<string, CompactTypeSpec> };
}

export type NodeSchemaMap = Record<string, CompactNodeDef>;

/** /object_info 原始体 → 编辑器用的节点表；语义等同 comfy.js compactObjectInfo。 */
export function compactNodeSchema(raw: unknown): NodeSchemaMap {
  const source = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const nodes: NodeSchemaMap = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === null || typeof value !== 'object') continue;
    const def = value as Record<string, unknown>;
    const inputSpec = (def.input !== null && typeof def.input === 'object' ? def.input : {}) as Record<string, unknown>;
    const required = (inputSpec.required !== null && typeof inputSpec.required === 'object'
      ? inputSpec.required
      : {}) as Record<string, unknown>;
    const optional = (inputSpec.optional !== null && typeof inputSpec.optional === 'object'
      ? inputSpec.optional
      : {}) as Record<string, unknown>;

    const make = (map: Record<string, unknown>): Record<string, CompactTypeSpec> => {
      const out: Record<string, CompactTypeSpec> = {};
      for (const [key, spec] of Object.entries(map)) {
        const compact = compactTypeSpec(spec);
        out[key] = compact;
        // 只给 STRING 输入打标：同名的 INT / COMBO 不该被当成 JSON 文本。
        if (compact.kind !== 'string') continue;
        const rule = jsonTextRule(name, key);
        if (rule === undefined) continue;
        compact.jsonText = rule.mode;
        if (rule.seed !== undefined) compact.jsonSeed = rule.seed;
        if (rule.arrayItem !== undefined) compact.jsonArrayItem = rule.arrayItem;
      }
      return out;
    };

    const outputs = Array.isArray(def.output)
      ? def.output.map((type) => (Array.isArray(type) ? 'COMBO' : String(type)))
      : def.output ? [String(def.output)] : [];
    const outputNames = Array.isArray(def.output_name) ? def.output_name.map(String) : outputs.slice();

    nodes[name] = {
      category: typeof def.category === 'string' ? def.category : 'other',
      description: typeof def.description === 'string' ? def.description : '',
      output: outputs,
      outputName: outputNames.length === outputs.length ? outputNames : outputs,
      outputNode: def.output_node === true,
      outputIsList: Array.isArray(def.output_is_list) ? def.output_is_list.map(Boolean) : [],
      deprecated: def.deprecated === true,
      experimental: def.experimental === true,
      order: { required: Object.keys(required), optional: Object.keys(optional) },
      input: { required: make(required), optional: make(optional) },
    };
  }
  return nodes;
}

/** 持久化接口：（M5-B 起由 createDbSchemaStorage 实现成 SQLite），本层不关心介质。 */
export interface SchemaStorage {
  get(baseUrl: string): string | null;
  set(baseUrl: string, json: string): void;
}

/** 从记录里取 fetchedAt 当 fetched_ms：两处时间戳必须同源，否则 TTL 审计会自相矛盾。 */
function fetchedAtOf(json: string): number {
  try {
    const parsed = JSON.parse(json) as { fetchedAt?: unknown };
    if (typeof parsed?.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)) return parsed.fetchedAt;
  } catch { /* 落库前不校验：坏文本由读路径的 corrupt 分支报告 */ }
  return Date.now();
}

/**
 * SQLite 适配器（M5-B）：payload 就是 StoredRecord 的整份 JSON 文本。
 *
 * 两条与 NodeSchemaCache 既有语义咬合的约定：
 *  - set(baseUrl, '') 是 invalidate 的写法，等价于删行——空串绝不能存进去，
 *    否则「清掉的旧表」会被当成一条空记录读回来。
 *  - 损坏的记录读成 null（未命中），让缓存层重取并覆盖那行；错误不向外抛，
 *    存储坏了不该让节点面板整体挂掉。
 */
export function createDbSchemaStorage(db: DatabaseSync): SchemaStorage {
  return {
    get(baseUrl: string): string | null {
      try {
        const found = getNodeSchema(db, baseUrl);
        return found.kind === 'ok' ? found.text : null;
      } catch {
        return null; // 库不可用 / 表缺失 / baseUrl 非法：一律当未命中
      }
    },
    set(baseUrl: string, json: string): void {
      try {
        if (typeof json !== 'string' || json === '') {
          deleteNodeSchema(db, baseUrl);
          return;
        }
        putNodeSchema(db, baseUrl, json, fetchedAtOf(json));
      } catch {
        // 持久化失败不影响本次返回；下次走内存或重取。
      }
    },
  };
}

export interface NodeSchemaCacheOptions {
  /** 内存与持久化记录的存活时间，默认 5 分钟。 */
  ttlMs?: number;
  storage?: SchemaStorage;
  /** 时钟注入：TTL 测试不 sleep。 */
  now?: () => number;
  /** 压缩函数注入：默认 compactNodeSchema。 */
  compact?: (raw: unknown) => NodeSchemaMap;
}

interface StoredRecord {
  version: number;
  baseUrl: string;
  fetchedAt: number;
  nodes: NodeSchemaMap;
}

type MemoryEntry =
  | { kind: 'fresh'; nodes: NodeSchemaMap; fetchedAt: number }
  | { kind: 'voided' };

function normalizeBaseUrl(baseUrl: string): string {
  return String(baseUrl ?? '').replace(/\/+$/, '');
}

/**
 * 节点 schema 缓存。命中顺序：内存 → 持久化 → fetcher。
 * 并发 get 共用同一次抓取（/object_info 有几 MB，同时下两遍纯属浪费）。
 */
export class NodeSchemaCache {
  readonly #ttlMs: number;
  readonly #storage: SchemaStorage | undefined;
  readonly #now: () => number;
  readonly #compact: (raw: unknown) => NodeSchemaMap;
  readonly #entries = new Map<string, MemoryEntry>();
  readonly #inflight = new Map<string, Promise<NodeSchemaMap>>();

  constructor(options: NodeSchemaCacheOptions = {}) {
    this.#ttlMs = Number.isFinite(options.ttlMs) && Number(options.ttlMs) > 0
      ? Number(options.ttlMs)
      : DEFAULT_TTL_MS;
    this.#storage = options.storage;
    this.#now = options.now ?? Date.now;
    this.#compact = options.compact ?? compactNodeSchema;
  }

  async get(baseUrl: string, fetcher: (baseUrl: string) => Promise<unknown>): Promise<NodeSchemaMap> {
    const key = normalizeBaseUrl(baseUrl);
    const entry = this.#entries.get(key);
    if (entry !== undefined && entry.kind === 'fresh' && !this.#expired(entry.fetchedAt)) {
      return entry.nodes;
    }
    // invalidate 之后必须跳过持久化：否则刚清掉的旧表会被立即读回来。
    if (entry === undefined || entry.kind === 'fresh') {
      const stored = this.#readStorage(key);
      if (stored !== undefined) {
        this.#entries.set(key, { kind: 'fresh', nodes: stored.nodes, fetchedAt: stored.fetchedAt });
        return stored.nodes;
      }
    }
    const running = this.#inflight.get(key);
    if (running !== undefined) return running;

    const pending = (async (): Promise<NodeSchemaMap> => {
      const raw = await fetcher(key);
      const nodes = this.#compact(raw);
      const fetchedAt = this.#now();
      this.#entries.set(key, { kind: 'fresh', nodes, fetchedAt });
      this.#writeStorage(key, fetchedAt, nodes);
      return nodes;
    })();
    this.#inflight.set(key, pending);
    try {
      return await pending;
    } finally {
      this.#inflight.delete(key);
    }
  }

  /** 丢掉一个 baseUrl 的缓存（内存 + 持久化）；下次 get 必然重取。 */
  invalidate(baseUrl: string): void {
    const key = normalizeBaseUrl(baseUrl);
    this.#entries.set(key, { kind: 'voided' });
    this.#inflight.delete(key);
    this.#storage?.set(key, '');
  }

  #expired(fetchedAt: number): boolean {
    return this.#now() - fetchedAt >= this.#ttlMs;
  }

  #readStorage(key: string): { nodes: NodeSchemaMap; fetchedAt: number } | undefined {
    const storage = this.#storage;
    if (storage === undefined) return undefined;
    let text: string | null;
    try {
      text = storage.get(key);
    } catch {
      return undefined; // 存储坏了不该让节点面板整体挂掉
    }
    if (typeof text !== 'string' || text === '') return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (parsed === null || typeof parsed !== 'object') return undefined;
    const record = parsed as Partial<StoredRecord>;
    if (record.version !== CACHE_VERSION) return undefined;
    if (typeof record.fetchedAt !== 'number' || !Number.isFinite(record.fetchedAt)) return undefined;
    if (record.nodes === null || typeof record.nodes !== 'object') return undefined;
    if (this.#expired(record.fetchedAt)) return undefined;
    return { nodes: record.nodes as NodeSchemaMap, fetchedAt: record.fetchedAt };
  }

  #writeStorage(key: string, fetchedAt: number, nodes: NodeSchemaMap): void {
    const storage = this.#storage;
    if (storage === undefined) return;
    const record: StoredRecord = { version: CACHE_VERSION, baseUrl: key, fetchedAt, nodes };
    try {
      storage.set(key, JSON.stringify(record));
    } catch {
      // 持久化失败不影响本次返回；下次走内存或重取。
    }
  }
}
