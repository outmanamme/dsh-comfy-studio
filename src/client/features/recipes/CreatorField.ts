/**
 * 一行字段（client.js 3914-3924）：label（必填带 *）+ 控件 + 类型专属提示（视频时长的帧网格）。
 * props 与 CreatorControl 同形并整体透传 —— 两者由 CreatorPane 一次传九个同名 props。
 */
import { h } from '../../shared/react.ts';
import { durationHint } from '../creator/duration.ts';
import { CreatorControl } from './CreatorControl.ts';

export interface CreatorFieldProps {
  field: any;
  value: any;
  onChange: any;
  loraNames?: any;
  loraError?: any;
  onUpload?: any;
  uploading?: any;
  loraRefresh?: any;
  loraRefreshing?: any;
}

export function CreatorField({ field, value, onChange, loraNames, loraError, onUpload, uploading, loraRefresh, loraRefreshing }: CreatorFieldProps) {
  const label = field.label || field.key;
  const hint = field.key === 'duration_seconds' ? durationHint(value) : null;
  return h('div', { className: 'cfs-field' },
    h('div', { className: 'cfs-label' },
      h('b', {}, label + (field.required ? ' *' : '')),
      field.bind ? h('i', {}, field.bind) : null),
    h(CreatorControl, { field, value, onChange, loraNames, loraError, onUpload, uploading, loraRefresh, loraRefreshing }),
    hint === null ? null : h('div', { className: 'cfs-rhint' + (hint.bad ? ' cfs-warn' : '') }, hint.text));
}
