/**
 * 「字符串里装 JSON」的包装（client.js 1631-1667）：对外仍是字符串（ComfyUI 里这些输入定义就是 STRING），
 * 对内当树编辑。
 *
 * mode:
 *   'object' / 'array'  精确白名单：空值也给树（带 seed 骨架），但只有用户动手才写回；
 *   'auto'              名字兜底：只有当前值真能解析成对象/数组才接管，空值或普通文本
 *                       继续用文本框 —— 不劫持用户本来就想写的自由文本。
 */
import { h } from '../../shared/react.ts';
import { JsonTree } from './JsonTree.ts';
import { parseJsonText, jsonKind } from './model.ts';

export interface JsonTextTreeProps {
  text: any;
  onChange: (next: any) => void;
  mode?: string;
  seed?: any;
  arrayItem?: any;
  compact?: boolean;
  maxNodes?: number;
}

export function JsonTextTree({text, onChange, mode, seed, arrayItem, compact, maxNodes}: JsonTextTreeProps) {
  const raw = typeof text === 'string' ? text : (text === undefined || text === null ? '' : String(text));
  const exact = mode === 'object' || mode === 'array';
  const trimmed = raw.trim();
  const parsed = trimmed === '' ? null : parseJsonText(raw);
  const parsedOk = parsed !== null && parsed.ok === true;
  const parsedKind = parsed !== null && parsed.ok === true ? jsonKind(parsed.value) : '';
  const containerish = parsedOk && (parsedKind === 'object' || parsedKind === 'array');

  if (!exact && !containerish) {
    return h('input', {
      type: 'text', className: 'cfs-input', value: raw,
      onChange: (event: any) => onChange(event.target.value),
    });
  }

  if (parsed !== null && parsed.ok === false) {
    // 坏 JSON 不静默重建：那会把用户刚写的一半内容吞掉。先给错误与一条明确退路。
    const blank = seed !== undefined ? seed : (mode === 'array' ? [] : {});
    return h('div', {style: {display: 'flex', flexDirection: 'column', gap: 3}},
      h('textarea', {className: 'cfs-input cfs-textarea', value: raw,
        onChange: (event: any) => onChange(event.target.value)}),
      h('div', {className: 'cfs-jterr', role: 'alert'}, parsed.error),
      h('button', {
        className: 'cfs-jtmode', type: 'button', style: {alignSelf: 'flex-start'},
        onClick: () => onChange(JSON.stringify(blank)),
      }, '清空重建'));
  }

  const value = parsed !== null && parsed.ok === true
    ? parsed.value
    : (seed !== undefined ? seed : (mode === 'array' ? [] : {}));
  return h(JsonTree, {
    value, compact, maxNodes, arrayItem,
    rootKind: mode === 'array' ? 'array' : 'object',
    // 回写必须是字符串：节点定义是 STRING，塞对象进去 ComfyUI 会拒或语义错。
    onChange: (next: any) => onChange(JSON.stringify(next)),
  });
}
