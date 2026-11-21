/**
 * 手动重取 LoRA 列表按钮（client.js 3704-3717）。
 * 绕过 60 秒缓存，并让服务端也重取节点库（GET nodes?refresh=1）：
 * 用户搬进一个新 LoRA 后不用等缓存过期，也不用整页刷新。
 */
import { h } from '../../shared/react.ts';

export interface LoraRefreshProps {
  onRefresh: any;
  busy: any;
}

export function LoraRefresh({ onRefresh, busy }: LoraRefreshProps) {
  const disabled = busy === true;
  return h('button', {
    className: 'cfs-btn',
    style: { padding: '2px 7px', fontSize: 10 },
    disabled,
    title: '重新拉取 ComfyUI 的 LoRA 列表（绕过 60 秒缓存）',
    onClick: () => { if (typeof onRefresh === 'function') onRefresh(); },
  }, disabled ? '刷新中…' : '刷新');
}
