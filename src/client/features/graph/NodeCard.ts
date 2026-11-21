/**
 * 画布节点卡片（client.js 1671-1948）：Widget（参数控件）、NodeCard（整张卡片）。
 *
 * NumberField 与 MediaChip 拆成同目录的独立文件（见 NumberField.ts 顶部说明与 plan 的取舍）。
 * 组件全部用 h(...) 而不是 JSX：宿主 React 经 shared/react.ts 转发，全链路只有一份实例
 *（M4-PLAN §6 R6），而且 .tsx 无法被 node 的 type-stripping 直接装载，
 * scripts/client-parity.mjs --src 与 node --test 都要能直接 import 本文件。
 */
import { h, useState } from '../../shared/react.ts';
import { ROW, HEADER, MAX_SEED } from '../../shared/constants.ts';
import { rowHeight } from '../../shared/format.ts';
import { TYPE_COLOR } from './constants.ts';
import { measure } from './geometry.ts';
import { isLinkRef } from '../json-tree/model.ts';
import { JsonTree } from '../json-tree/JsonTree.ts';
import { JsonTextTree } from '../json-tree/JsonTextTree.ts';
import { NumberField } from './NumberField.ts';
import { MediaChip } from './MediaChip.ts';
import { slotMediaKind, mediaNameItem, ownMediaItem } from './mediaPorts.ts';

export interface WidgetProps {
  row: any;
  value?: any;
  onChange: (next: any) => void;
  /** jsonText 输入：不内联铺树，交给 Page 的浮层编辑器。 */
  onEditJson?: any;
  /** image 类输入（spec.imageUpload）：从图库挑一张。 */
  onOpenGallery?: any;
  /** image 类输入：从本机选文件上传。 */
  onUploadFile?: any;
}

/** jsonText 的紧凑摘要：节点卡片只有 270px，整棵树铺开会把卡片撑到 800px。 */
export function jsonBriefText(text: any): string {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (raw === '') return '空';
  const size = raw.length < 1024 ? raw.length + ' 字符' : (raw.length / 1024).toFixed(1) + ' KB';
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return '数组 · ' + parsed.length + ' 项 · ' + size;
    if (parsed !== null && typeof parsed === 'object') return '对象 · ' + Object.keys(parsed).length + ' 键 · ' + size;
    return typeof parsed + ' · ' + size;
  } catch {
    return 'JSON 文本 · ' + size + '（待修正）';
  }
}

export function Widget({row, value, onChange, onEditJson, onOpenGallery, onUploadFile}: WidgetProps) {
  const spec = row.spec || {};
  const seed = /seed/i.test(row.name);

  // 结构化常量（对象 / 数组）不让它挤进单行 input —— 以前显示成 "[object Object]"
  // 或者一整行 JSON，既看不全也改不动。这里换成级联树的紧凑形态：
  // 默认只看根，点开往下延，每层都能加删。连线值 [id, slot] 明确排除。
  if (value !== null && typeof value === 'object' && !isLinkRef(value)) {
    return h('div', {className: 'fill', style: {alignItems: 'stretch'}},
      h(JsonTree, {value, onChange, compact: true, maxNodes: 120}));
  }

  // 白名单里「值是 JSON 文本」的输入（regions_data / caption_json …）：
  // 节点定义里是 STRING，内容是整份结构，塞进单行 input 等于让人手写 JSON。
  const jsonTextMode = typeof spec.jsonText === 'string' ? spec.jsonText : '';
  if (jsonTextMode !== '' && (value === undefined || value === null || typeof value === 'string')) {
    return h('div', {className: 'cfs-jsonchip'},
      h('span', {className: 'cfs-jsonchip-brief', title: '在浮层里编辑（' + jsonTextMode + '）'}, jsonBriefText(value)),
      h('button', {type: 'button', className: 'cfs-mini', title: '打开 JSON 编辑器',
        onClick: () => onEditJson && onEditJson({text: value, mode: jsonTextMode,
          seed: spec.jsonSeed, arrayItem: spec.jsonArrayItem})}, '编辑'));
  }
  if (spec.kind === 'combo') {
    const options = spec.options || [];
    const current = value === undefined || value === null ? '' : String(value);
    // image 类输入：不再让人去翻 ComfyUI input 目录的下拉，给两个入口（图库 / 本机上传）。
    if (spec.imageUpload === true) {
      return h('div', {className: 'cfs-imgsrc'},
        h('button', {type: 'button', className: 'cfs-mini',
          title: '从图库选一张（会复制进 ComfyUI 的 input 目录）',
          onClick: () => onOpenGallery && onOpenGallery()}, '图库'),
        h('button', {type: 'button', className: 'cfs-mini',
          title: '从本机选文件上传',
          onClick: () => onUploadFile && onUploadFile()}, '上传'),
        h('select', {className: 'cfs-input', value: current, title: current,
          onChange: (event: any) => onChange(event.target.value)},
          options.length === 0 ? h('option', {value: ''}, '（无选项）') : null,
          options.map((option: any) => h('option', {key: String(option), value: String(option)}, String(option)))));
    }
    return h('div', {className: 'fill'},
      h('select', {className: 'cfs-input', value: current, onChange: (event: any) => onChange(event.target.value)},
        options.length === 0 ? h('option', {value: ''}, '（无选项）') : null,
        options.map((option: any) => h('option', {key: String(option), value: String(option)}, String(option)))),
    );
  }
  if (spec.kind === 'boolean') {
    return h('div', {className: 'fill'},
      h('input', {type: 'checkbox', checked: value === true, onChange: (event: any) => onChange(event.target.checked)}),
      h('span', {className: 'cfs-tag'}, value === true ? 'true' : 'false'));
  }
  if (spec.kind === 'string') {
    const long = spec.multiline || row.name === 'prompt' || row.name === 'text' || row.name === 'text_g';
    if (long) {
      return h('div', {className: 'fill', style: {alignItems: 'stretch'}},
        h('textarea', {className: 'cfs-input cfs-textarea', value: value === undefined || value === null ? '' : value,
          onChange: (event: any) => onChange(event.target.value)}));
    }
    return h('div', {className: 'fill'},
      h('input', {type: 'text', className: 'cfs-input', value: value === undefined || value === null ? '' : value,
        onChange: (event: any) => onChange(event.target.value)}));
  }
  if (spec.kind === 'int' || spec.kind === 'float') {
    const step = spec.step !== undefined ? spec.step : spec.kind === 'int' ? 1 : 0.01;
    const numeric = typeof value === 'number' && Number.isFinite(value) ? value : (Number.isFinite(spec.default) ? spec.default : 0);
    return h('div', {className: 'fill'},
      h(NumberField, {kind: spec.kind, value: numeric, step,
        min: Number.isFinite(spec.min) ? spec.min : undefined,
        max: Number.isFinite(spec.max) ? spec.max : undefined,
        onChange}),
      seed ? h('button', {className: 'cfs-mini', title: '随机种子', onClick: () => onChange(Math.floor(Math.random() * MAX_SEED))}, '🎲') : null,
      seed ? h('button', {className: 'cfs-mini', title: '种子 +1', onClick: () => onChange((numeric + 1) % MAX_SEED)}, '+1') : null);
  }
  if (spec.kind === 'literal') {
    // 节点库还没加载时导入的工作流：值照原样显示并允许编辑，不能变成「需连线」。
    const text = typeof value === 'string' ? value : JSON.stringify(value === undefined ? '' : value);
    return h('div', {className: 'fill'},
      h('input', {type: 'text', className: 'cfs-input', value: text,
        onChange: (event: any) => {
          const next = event.target.value;
          if (typeof value === 'number') {
            const parsed = Number(next);
            onChange(Number.isFinite(parsed) ? parsed : next);
          } else if (typeof value === 'boolean') {
            onChange(/^(true|1)$/i.test(next.trim()));
          } else {
            onChange(next);
          }
        }}));
  }
  return h('span', {className: 'cfs-need'}, '需连线');
}

export interface NodeCardProps {
  id: string;
  node: any;
  def: any;
  selected: boolean;
  running: boolean;
  progress?: any;
  outputs?: any;
  mediaOf?: any;
  onPreview?: any;
  onSelect: any;
  onDragStart: any;
  onPortDown: any;
  onValue: any;
  onDisconnect: any;
  onRename: any;
  onResize: any;
  /** jsonText 输入 → Page 打开浮层编辑器；image 输入 → 图库选择 / 本机上传。 */
  onEditJson?: any;
  onOpenGallery?: any;
  onUploadFile?: any;
}

export function NodeCard({id, node, def, selected, running, progress, outputs, mediaOf, onPreview, onSelect, onDragStart, onPortDown, onValue, onDisconnect, onRename, onResize, onEditJson, onOpenGallery, onUploadFile}: NodeCardProps) {
  const [editing, setEditing] = useState(false);
  const size = measure(node, def);
  const title = (node.__ui && node.__ui.title) || (def ? id + ' · ' + node.class_type : node.class_type);
  let cursor = HEADER;
  const rows: Array<{ row: any; height: number; value: any; linked: boolean; top: number }> = [];
  for (const row of size.rows.inputs) {
    const height = rowHeight(row, node);
    const value = node.inputs ? node.inputs[row.name] : undefined;
    const linked = Array.isArray(value);
    rows.push({row, height, value, linked, top: cursor});
    cursor += height;
  }
  const outRows = size.rows.outputs.map((output, index) => ({output, index, top: cursor + index * ROW}));

  const media = Array.isArray(outputs) ? outputs.filter((item) => item && typeof item.url === 'string' && item.url !== '') : [];
  const percent = Number.isFinite(Number(progress)) ? Math.max(0, Math.min(100, Number(progress))) : 0;

  // 输入槽预览：媒体槽走 mediaOf（连了线就追上游）；非媒体槽但值本身是媒体文件名
  // （LoadImage.image、VHS 的 video）也算——那正是最常见的「img/video 输入」。
  const inMedia = (row: any, value: any, linked: boolean): any => {
    const kind = slotMediaKind(row && row.spec && row.spec.type);
    if (!linked) {
      const direct = mediaNameItem(value, kind === '' ? undefined : kind);
      if (direct) return direct;
    }
    if (kind === '' || !mediaOf) return null;
    return mediaOf(id, row.name, kind);
  };
  const inChips = rows.map(({row, value, linked}) => inMedia(row, value, linked));

  // 媒体输出槽 → 本次运行的产物（同 kind 按出现顺序对号）。没有产物就退回节点自身
  // 填的媒体文件名：LoadImage 只「加载」，跑没跑过都该显示它选了哪张图。
  const usedMedia = new Set<any>();
  const outMedia = outRows.map(({output}) => {
    const kind = slotMediaKind(output && output.type);
    if (kind === '') return null;
    const hit = media.find((item: any) => item.kind === kind && !usedMedia.has(item)) || null;
    if (hit) {
      usedMedia.add(hit);
      return hit;
    }
    const own = ownMediaItem(node, def, kind);
    // 同一张图已经在输入行显示过（LoadImage：选的和出的是同一份）就别再挂一次。
    if (own && inChips.some((chip) => chip && chip.url === own.url)) return null;
    return own;
  });
  // 底部贴条照旧显示这一次产出的全部媒体：它是「跑完一眼看到」的既有入口
  // （64px 大图、点开预览），不该因为槽位有了小缩略图就缩小或消失。
  // usedMedia 只用来把产物按顺序配到输出槽上，不影响贴条。
  const strip = media.filter((item: any) => item.kind === 'image' || item.kind === 'video');

  return h('div', {
    className: 'cfs-node' + (selected ? ' sel' : '') + (def ? '' : ' miss') + (running ? ' running' : ''),
    style: {left: node.__ui.x, top: node.__ui.y, width: size.width, height: size.height},
    onPointerDown: (event: any) => {
      event.stopPropagation();
      if (!selected) onSelect(id, event.shiftKey);
      // 节点本体也能拖：表单控件 / 端口 / 缩放手柄自己处理指针，别抢它们的按下。
      const target = event.target;
      if (target && target.closest && target.closest('input,textarea,select,button,a,img,video,[data-port],.cfs-resize')) return;
      onDragStart(event, id);
    },
  },
    running
      ? h('div', {className: 'cfs-nrun', title: '正在执行这个节点'},
        h('i', {style: {width: Math.max(3, percent) + '%'}}))
      : null,
    h('div', {className: 'cfs-head', onPointerDown: (event: any) => {
      event.stopPropagation();
      if (!selected) onSelect(id, event.shiftKey);
      // 改名输入框自己处理指针：在标题里拖文字不该把节点拖走。
      const target = event.target;
      if (target && target.closest && target.closest('input')) return;
      onDragStart(event, id);
    }, onDoubleClick: () => setEditing(true)},
      editing
        ? h('input', {autoFocus: true, defaultValue: (node.__ui && node.__ui.title) || node.class_type,
            onBlur: (event: any) => { onRename(id, event.target.value.trim()); setEditing(false); },
            onKeyDown: (event: any) => { if (event.key === 'Enter') event.target.blur(); if (event.key === 'Escape') setEditing(false); }})
        : h('span', {className: 't'}, title),
      editing ? null : h('span', {className: 'c', title: node.class_type}, def ? String(def.category || '其他').split('/')[0] : '未安装')),
    h('div', {className: 'cfs-rows'},
      rows.map(({row, height, value, linked, top}, rowIndex) => h('div', {key: row.name, className: 'cfs-row', style: {height}},
        h('span', {
          className: 'cfs-port in' + (linked ? ' on' : ''),
          'data-port': 'in:' + id + ':' + row.name,
          title: linked ? '已连线 ' + value[0] + '，点按可断开' : (row.spec.kind === 'link' ? '需要连线' : '可连线覆盖参数'),
          onPointerDown: (event: any) => onPortDown(event, 'in', id, row.name),
        }),
        h('span', {className: 'cfs-iname' + (row.required ? ' req' : ''), title: row.name + (row.spec.tooltip ? ' — ' + row.spec.tooltip : '')}, row.name),
        h(MediaChip, {item: inChips[rowIndex], onPreview}),
        linked
          ? h('div', {className: 'cfs-linktag'},
              h('b', {}, '← ' + value[0] + (Number(value[1]) > 0 ? ':' + value[1] : '')),
              h('button', {title: '断开连线', onPointerDown: (event: any) => event.stopPropagation(),
                onClick: () => onDisconnect(id, row.name)}, '✕'))
          : h(Widget, {row, value,
            onChange: (next: any) => onValue(id, row.name, next),
            onEditJson: (payload: any) => onEditJson && onEditJson(id, row.name, payload),
            onOpenGallery: () => onOpenGallery && onOpenGallery(id, row.name),
            onUploadFile: () => onUploadFile && onUploadFile(id, row.name)}))),
      outRows.map(({output, index, top}) => h('div', {key: 'out' + index, className: 'cfs-row', style: {height: ROW}},
        h('span', {className: 'cfs-oname', style: {color: TYPE_COLOR[output.type] || 'var(--cfs-text-dim)'}, title: output.type + ' · 槽位 ' + index}, output.name),
        h(MediaChip, {item: outMedia[index], onPreview}),
        h('span', {
          className: 'cfs-port out on',
          'data-port': 'out:' + id + ':' + index,
          style: {background: TYPE_COLOR[output.type] || 'var(--cfs-border-strong)'},
          title: '输出 ' + index + '：' + output.type,
          onPointerDown: (event: any) => onPortDown(event, 'out', id, String(index)),
        })))),
    // 这个节点产出的图/视频：贴在节点下方，跑完一眼看得到（与行内小缩略图并存，
    // 这里是大图入口，行内那个是「槽位 ↔ 媒体」的对应）。
    strip.length > 0
      ? h('div', {className: 'cfs-nout'},
        strip.slice(0, 4).map((item: any, index: number) => (item.kind === 'video'
          ? h('video', {key: 'o' + index, src: item.url, muted: true, preload: 'metadata',
            title: '点击查看：' + (item.filename || '输出视频'),
            onClick: () => onPreview && onPreview(item)})
          : h('img', {key: 'o' + index, src: item.url, alt: item.filename || '输出图像', loading: 'lazy',
            title: '点击查看：' + (item.filename || '输出图像'),
            onClick: () => onPreview && onPreview(item)}))))
      : null,
    h('span', {className: 'cfs-resize', title: '拖动改宽度', onPointerDown: (event: any) => {
      event.stopPropagation();
      onResize(event, id);
    }}));
}
