/**
 * 右侧参数面板（client.js 2069-2127）。
 *
 * 未选中时不是空白页而是操作提示：画布的拖动/连线/缩放没有可见入口，
 * 这块文字是唯一说明它们存在的地方。
 */
import { h } from '../../shared/react.ts';
import { TYPE_COLOR } from './constants.ts';
import { measure } from './geometry.ts';
import { Widget } from './NodeCard.ts';

export interface InspectorProps {
  node: any;
  id: string;
  def: any;
  onValue: any;
  onDisconnect: any;
  onRename: any;
  onDelete: any;
  onFocus: any;
  /** 传给 Widget：jsonText 浮层编辑器 / image 图库选择 / 本机上传。 */
  onEditJson?: any;
  onOpenGallery?: any;
  onUploadFile?: any;
}

export function Inspector({node, id, def, onValue, onDisconnect, onRename, onDelete, onFocus, onEditJson, onOpenGallery, onUploadFile}: InspectorProps) {
  if (!node) {
    return h('div', {className: 'cfs-right'},
      h('div', {className: 'cfs-h'}, '参数'),
      h('div', {className: 'cfs-empty'}, '选中一个节点查看并编辑它的全部参数。', h('br'), h('br'),
        '画布：拖动节点标题移动，拖圆点连线，滚轮缩放，空白拖动平移。'));
  }
  const size = measure(node, def);
  return h('div', {className: 'cfs-right'},
    h('div', {className: 'cfs-h'}, '参数', h('span', {className: 'cfs-sp'}), h('button', {className: 'cfs-btn d', onClick: () => onDelete(id)}, '删除')),
    h('div', {className: 'cfs-scroll'},
      h('div', {className: 'cfs-insp'},
        h('div', {className: 'cfs-field'},
          h('div', {className: 'cfs-label'}, h('b', {}, '显示名'), h('i', {}, '双击标题也可改')),
          h('input', {className: 'cfs-bignum', value: (node.__ui && node.__ui.title) || '',
            placeholder: node.class_type,
            onChange: (event: any) => onRename(id, event.target.value)})),
        h('div', {className: 'cfs-field'},
          h('div', {className: 'cfs-label'}, h('b', {}, 'class_type'), h('i', {}, id)),
          h('div', {className: 'cfs-tag', style: {wordBreak: 'break-all'}}, node.class_type)),
        def ? h('div', {className: 'cfs-field'},
          h('div', {className: 'cfs-label'}, h('b', {}, def.category)),
          def.description ? h('div', {className: 'cfs-tag', style: {lineHeight: 1.5}}, def.description) : null) : h('div', {className: 'cfs-need'},
            '该节点类型不在当前节点库：ComfyUI 未运行或缺少自定义节点。'),
        size.rows.inputs.map((row) => {
          const value = node.inputs ? node.inputs[row.name] : undefined;
          const linked = Array.isArray(value);
          return h('div', {className: 'cfs-field', key: row.name},
            h('div', {className: 'cfs-label'},
              h('b', {}, row.name + (row.required ? ' *' : '')),
              h('i', {}, (row.spec.type || row.spec.kind || '') + (linked ? ' · 已连线' : ''))),
            linked
              ? h('div', {className: 'cfs-linktag'}, h('b', {}, '← ' + value[0] + ':' + (value[1] || 0)),
                  h('button', {onClick: () => onDisconnect(id, row.name)}, '断开'))
              : h(Widget, {row, value,
                onChange: (next: any) => onValue(id, row.name, next),
                onEditJson: (payload: any) => onEditJson && onEditJson(id, row.name, payload),
                onOpenGallery: () => onOpenGallery && onOpenGallery(id, row.name),
                onUploadFile: () => onUploadFile && onUploadFile(id, row.name)}));
        }),
        size.rows.outputs.length > 0 ? h('div', {className: 'cfs-field'},
          h('div', {className: 'cfs-label'}, h('b', {}, '输出')),
          h('div', {style: {display: 'flex', flexWrap: 'wrap', gap: 4}},
            size.rows.outputs.map((output, index) => h('span', {key: index, className: 'cfs-tag',
              style: {border: '1px solid var(--cfs-border)', borderRadius: 'var(--cfs-r)', padding: '1px 5px', color: TYPE_COLOR[output.type] || 'var(--cfs-text-dim)'}},
              index + ':' + output.name)))) : null,
        h('button', {className: 'cfs-btn', onClick: () => onFocus(id)}, '在画布中居中'))));
}

/** 依赖可达性：start 是否（间接）依赖 target。连线环由 seen 切断。 */
export function dependsOn(workflow: any, start: any, target: any): boolean {
  const stack = [start];
  const seen = new Set<any>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const value of Object.values((workflow[id] && workflow[id].inputs) || {}) as any[]) {
      if (Array.isArray(value) && Object.hasOwn(workflow, String(value[0]))) stack.push(String(value[0]));
    }
  }
  return false;
}
