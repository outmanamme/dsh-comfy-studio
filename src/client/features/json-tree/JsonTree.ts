/**
 * 受控级联编辑器（client.js 1530-1619）。value 是值本身（对象 / 数组 / 标量），
 * onChange 回传新的值，上层不需要再 JSON.parse / stringify 一次。
 *
 * 两种视图：树视图（结构化编辑）与原始视图（粘贴、看全貌）。原始视图边打边解析，
 * 解析失败只报错不提交，切回树视图不会丢正在编辑的结构。
 */
import { h, useState, useCallback } from '../../shared/react.ts';
import { JsonTreeRow } from './JsonTreeRow.ts';
import {
  jsonKind, kindLabel, jsonDepth, countJsonNodes, parseJsonText, stringifyJson, jsonCollapsiblePaths,
} from './model.ts';

export interface JsonTreeProps {
  value?: any;
  onChange: (next: any) => void;
  rootKind?: string;
  maxDepth?: number;
  compact?: boolean;
  maxNodes?: number;
  arrayItem?: any;
}

export function JsonTree({value, onChange, rootKind, maxDepth, compact, maxNodes, arrayItem}: JsonTreeProps) {
  const fallback = rootKind === 'array' ? [] : {};
  const current = value === undefined ? fallback : value;
  const limit = Number.isInteger(maxDepth) && (maxDepth as number) > 0 ? (maxDepth as number) : 24;
  const nodeBudget = Number.isInteger(maxNodes) && (maxNodes as number) > 0 ? (maxNodes as number) : 400;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState('tree');
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState('');
  const [renameError, setRenameError] = useState<{ path: string; message: string }>({path: '', message: ''});

  const toggle = useCallback((path: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const reportRenameError = useCallback((path: string, message: string) => {
    setRenameError({path: path || '', message});
  }, []);

  const changeRoot = useCallback((next: any) => {
    setRenameError({path: '', message: ''});
    onChange(next);
  }, [onChange]);

  const total = countJsonNodes(current);

  const tree = h('div', {className: 'cfs-jtbody', role: 'tree', 'aria-label': 'JSON 结构'},
    h(JsonTreeRow, {
      value: current, name: '', parentPath: '', isRoot: true, parentKind: 'root', depth: 0,
      limit, collapsedSet: collapsed, onToggle: toggle, renameError, reportRenameError, arrayItem,
      onChangeSelf: changeRoot,
      onRemoveSelf: () => {},
      onRenameSelf: () => {},
      onMoveSelf: () => {},
    }));

  const raw = h('div', {style: {display: 'flex', flexDirection: 'column', gap: 3}},
    h('textarea', {
      className: 'cfs-jtraw', value: rawText, spellCheck: false, 'aria-label': '原始 JSON',
      onChange: (event: any) => {
        const text = event.target.value;
        setRawText(text);
        const parsed = parseJsonText(text);
        if (parsed.ok) {
          setRawError('');
          onChange(parsed.value);
        } else {
          setRawError(parsed.error as string);
        }
      },
    }),
    rawError === ''
      ? h('div', {className: 'cfs-rhint'}, '边打边解析：合法就立刻同步到树视图')
      : h('div', {className: 'cfs-jterr', role: 'alert'}, rawError));

  const head = h('div', {className: 'cfs-jthead'},
    h('span', {className: 'cfs-jttitle'},
      kindLabel(jsonKind(current)) + ' · ' + total + ' 节点 · 深度 ' + jsonDepth(current)),
    total > nodeBudget ? h('span', {className: 'cfs-warn'}, '结构偏大') : null,
    h('div', {className: 'cfs-jtmodes'},
      h('button', {
        className: 'cfs-jtmode' + (mode === 'tree' ? ' on' : ''), type: 'button',
        onClick: () => setMode('tree'),
      }, '树'),
      h('button', {
        className: 'cfs-jtmode' + (mode === 'raw' ? ' on' : ''), type: 'button',
        onClick: () => {
          setRawText(stringifyJson(current));
          setRawError('');
          setMode('raw');
        },
      }, '原始'),
      h('button', {
        className: 'cfs-jtmode', type: 'button', title: '全部展开', 'aria-label': '全部展开',
        onClick: () => setCollapsed(new Set()),
      }, '展开'),
      h('button', {
        className: 'cfs-jtmode', type: 'button', title: '全部收起', 'aria-label': '全部收起',
        onClick: () => setCollapsed(new Set(jsonCollapsiblePaths(current, '', [], 0))),
      }, '收起')));

  return h('div', {className: 'cfs-jt' + (compact ? ' compact' : '')},
    head,
    mode === 'tree' ? tree : raw);
}
