/**
 * 一个节点 + 它下面的子树（client.js 1405-1521）。
 *
 * 每层只改「自己的值」：子行要改值时，父行把 onChangeSelf 包成
 * 「next => onChangeSelf(jsonWithChild(value, key, next))」传下去。
 * 因此不需要任何跨层回调，删父节点也就等价于父行把自己整棵子树换掉。
 */
import { h } from '../../shared/react.ts';
import { NumberField } from '../graph/NumberField.ts';
import {
  jsonKind, kindLabel, jsonPathKey, jsonConvertKind, jsonAppendChild,
  jsonWithChild, jsonWithoutChild, jsonRenameChild, jsonMoveChild,
} from './model.ts';
import { JsonKeyName } from './JsonKeyName.ts';

export interface JsonTreeRowProps {
  value: any;
  name: string;
  parentPath: string;
  isRoot: boolean;
  parentKind: string;
  depth: number;
  limit: number;
  collapsedSet: Set<string>;
  onToggle: (path: string) => void;
  renameError: { path: string; message: string };
  reportRenameError: (path: string, message: string) => void;
  arrayItem?: any;
  onChangeSelf: (next: any) => void;
  onRemoveSelf: () => void;
  onRenameSelf: (next: string) => void;
  onMoveSelf: (delta: number) => void;
}

export function JsonTreeRow(props: JsonTreeRowProps) {
  const {value, name, parentPath, isRoot, parentKind, depth, limit, collapsedSet, onToggle,
    renameError, reportRenameError, arrayItem, onChangeSelf, onRemoveSelf, onRenameSelf, onMoveSelf} = props;
  const kind = jsonKind(value);
  const path = isRoot ? '' : jsonPathKey(parentPath, name);
  const isContainer = kind === 'object' || kind === 'array';
  const collapsed = collapsedSet.has(path);
  const atLimit = depth >= limit;
  const size = isContainer ? (Array.isArray(value) ? value.length : Object.keys(value).length) : 0;

  const caret = isContainer
    ? h('button', {
      className: 'cfs-jtcaret', type: 'button', title: collapsed ? '展开' : '收起',
      'aria-label': (collapsed ? '展开' : '收起') + '「' + (isRoot ? '根' : name) + '」',
      'aria-expanded': collapsed ? 'false' : 'true',
      onClick: () => onToggle(path),
    }, collapsed ? '\u25b8' : '\u25be')
    : h('span', {className: 'cfs-jtgutter', 'aria-hidden': 'true'});

  const nameCell = isRoot
    ? h('span', {className: 'cfs-jtidx', title: '根节点'}, '根')
    : (parentKind === 'array'
      ? h('span', {className: 'cfs-jtidx', title: '数组下标'}, '#' + name)
      : h(JsonKeyName, {name, onCommit: onRenameSelf}));

  const valueCell = (() => {
    if (isContainer) {
      return h('span', {className: 'cfs-jtsum'},
        kind === 'array'
          ? (size === 0 ? '空数组' : '[' + size + ' 项]')
          : (size === 0 ? '空对象' : '{' + size + ' 键}'),
        atLimit ? ' · 已到深度上限，不再展开' : '');
    }
    if (kind === 'boolean') {
      return h('div', {style: {display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0}},
        h('input', {type: 'checkbox', checked: value === true, 'aria-label': '布尔值',
          onChange: (event: any) => onChangeSelf(event.target.checked)}),
        h('span', {className: 'cfs-tag'}, value === true ? 'true' : 'false'));
    }
    if (kind === 'null') return h('span', {className: 'cfs-jtnull'}, 'null');
    if (kind === 'number') {
      return h('div', {style: {display: 'flex', flex: 1, minWidth: 0}},
        h(NumberField, {kind: 'float', value: Number.isFinite(value) ? value : 0, step: 1,
          onChange: onChangeSelf}));
    }
    return h('input', {
      className: 'cfs-jtval', value: typeof value === 'string' ? value : String(value ?? ''),
      spellCheck: false, 'aria-label': '值',
      onChange: (event: any) => onChangeSelf(event.target.value),
    });
  })();

  const actions = h('div', {className: 'cfs-jtact'},
    isContainer ? h('button', {
      className: 'cfs-jtbtn', type: 'button', title: '加一个子节点', 'aria-label': '添加子节点',
      onClick: () => {
        // 加完把自己展开：否则新节点藏在折叠里，像是什么都没发生。
        if (collapsed) onToggle(path);
        onChangeSelf(jsonAppendChild(value, arrayItem).container);
      },
    }, '+') : null,
    isRoot ? null : h('button', {
      className: 'cfs-jtbtn', type: 'button', title: '上移', 'aria-label': '上移',
      onClick: () => onMoveSelf(-1),
    }, '\u2191'),
    isRoot ? null : h('button', {
      className: 'cfs-jtbtn', type: 'button', title: '下移', 'aria-label': '下移',
      onClick: () => onMoveSelf(1),
    }, '\u2193'),
    isRoot ? null : h('button', {
      className: 'cfs-jtbtn del', type: 'button',
      title: isContainer ? '删除这个节点（连同它下面的全部子节点）' : '删除这个节点',
      'aria-label': '删除节点',
      onClick: onRemoveSelf,
    }, '\u00d7'));

  const row = h('div', {
    className: 'cfs-jtrow', role: 'treeitem', 'aria-level': depth + 1,
    style: {paddingInlineStart: isRoot ? 0 : 12},
  }, caret, nameCell,
    h('select', {
      className: 'cfs-jttype', value: kind, 'aria-label': '值类型', title: '切换这个节点的类型',
      onChange: (event: any) => onChangeSelf(jsonConvertKind(event.target.value, value)),
    }, ['object', 'array', 'string', 'number', 'boolean', 'null'].map((option) =>
      h('option', {key: option, value: option}, kindLabel(option)))),
    valueCell, actions);

  const errorLine = renameError && renameError.path === path && renameError.message !== ''
    ? h('div', {className: 'cfs-jterr', role: 'alert', style: {paddingInlineStart: 12}}, renameError.message)
    : null;

  if (!isContainer || atLimit) return h('div', {className: 'cfs-jtgroup'}, row, errorLine);

  const children: Array<{ key: string; value: any }> = kind === 'array'
    ? value.map((item: any, index: number) => ({key: String(index), value: item}))
    : Object.keys(value).map((key) => ({key, value: value[key]}));

  const body = collapsed ? null : h('div', {
    role: 'group', style: {paddingInlineStart: 12, borderInlineStart: '1px solid var(--cfs-border)'},
  }, children.length === 0
    ? h('div', {className: 'cfs-jtempty'}, kind === 'array' ? '空数组 · 点 + 加一项' : '空对象 · 点 + 加一个键')
    : children.map((child) => h(JsonTreeRow, {
      key: child.key, value: child.value, name: child.key, parentPath: path, isRoot: false,
      parentKind: kind, depth: depth + 1, limit, collapsedSet, onToggle, renameError, reportRenameError, arrayItem,
      onChangeSelf: (next: any) => onChangeSelf(jsonWithChild(value, child.key, next)),
      // 删的就是这一行自己的键：父容器直接换掉，子树跟着消失。
      onRemoveSelf: () => onChangeSelf(jsonWithoutChild(value, child.key)),
      onRenameSelf: (nextKey: string) => {
        const result = jsonRenameChild(value, child.key, nextKey);
        if (result.error !== '') reportRenameError(path, result.error);
        else if (result.container !== value) onChangeSelf(result.container);
      },
      onMoveSelf: (delta: number) => onChangeSelf(jsonMoveChild(value, child.key, delta)),
    })));

  return h('div', {className: 'cfs-jtgroup'}, row, errorLine, body);
}
