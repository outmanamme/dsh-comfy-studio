/**
 * 画布工具条（client.js 4410-4426）。mode !== 'graph' 时整条隐藏：
 * 其它模式（创作台 / 图库 / 任务）有自己的操作区。
 */
import { h } from '../../shared/react.ts';

export interface GraphBarProps {
  mode: any;
  busy: any;
  online: any;
  name: any;
  onName: any;
  onNew: any;
  onLibrary: any;
  onImport: any;
  onExport: any;
  onSave: any;
  onValidate: any;
  onArrange: any;
  onInterrupt: any;
  onRun: any;
  fileRef: any;
  onFile: any;
}

export function GraphBar({mode, busy, online, name, onName, onNew, onLibrary, onImport, onExport,
  onSave, onValidate, onArrange, onInterrupt, onRun, fileRef, onFile}: GraphBarProps) {
  if (mode !== 'graph') return null;
  return h('span', {style: {display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap'}},
    h('input', {className: 'cfs-name', value: name === undefined || name === null ? '' : name,
      onChange: (event: any) => onName(event.target.value)}),
    h('button', {className: 'cfs-btn', onClick: onNew, title: '清空画布'}, '新建'),
    h('button', {className: 'cfs-btn', onClick: onLibrary}, '模板/库'),
    h('button', {className: 'cfs-btn', onClick: onImport}, '导入'),
    h('button', {className: 'cfs-btn', onClick: onExport}, '导出'),
    h('button', {className: 'cfs-btn', onClick: onSave, disabled: busy !== ''}, '存库'),
    h('button', {className: 'cfs-btn', onClick: onValidate, disabled: busy !== '' || !online}, '校验'),
    h('button', {className: 'cfs-btn', onClick: onArrange}, '自动排列'),
    h('button', {className: 'cfs-btn d', onClick: onInterrupt, disabled: !online}, '中断/清队'),
    h('button', {className: 'cfs-btn p', onClick: onRun, disabled: busy !== '' || !online}, busy || '运行'),
    h('input', {type: 'file', accept: 'application/json,.json', style: {display: 'none'}, ref: fileRef, onChange: onFile}));
}
