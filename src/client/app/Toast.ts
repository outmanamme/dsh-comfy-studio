/**
 * 提示条（M4-B4）。逐字迁自 client.js 7537-7555 的渲染段。
 *
 * role / aria-live 跟着 kind 走（错误读屏要打断，删除后的撤销只需礼貌播报），
 * 撤销按钮的 onClick 由 Page 传入 —— 那段要清定时器、清 toast 状态，属于 Page 的闭包。
 *
 * 返回 null 是正常路径：没有 toast 时什么都不渲染（首屏就是这个分支）。
 */
import { h } from '../shared/react.ts';

export function toastNode({toast, onAction}: {toast: any; onAction: (action: any) => void}) {
  return toast ? h('div', {
    key: 'toast',
    className: 'cfs-toast' + (toast.kind === 'err' ? ' err' : '') + (toast.kind === 'undo' ? ' undo' : ''),
    role: toast.kind === 'err' ? 'alert' : 'status',
    'aria-live': toast.kind === 'err' ? 'assertive' : 'polite',
  },
    h('span', {key: 'm'}, toast.message),
    toast.action === undefined ? null : h('button', {
      key: 'a',
      type: 'button',
      className: 'cfs-btn',
      onClick: () => {
        const action = toast.action;
        onAction(action);
      },
    }, toast.action.label)) : null;
}
