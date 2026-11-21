/**
 * LoRA 多选（client.js 3719-3782）。
 * 勾选行 + 每项权重滑杆（0–1，步 0.05，默认 0.8）。
 * 两种名字都能选：dsh/<sha>.safetensors 提交成 {sha, scale}，裸名字 / 子目录名
 * 提交成 {name, scale}（服务端按 LoraLoader.lora_name 直接吃）。
 */
import { h, useState } from '../../shared/react.ts';
import { loraBaseName, loraRefable } from './model.ts';
import { LoraRefresh } from './LoraRefresh.ts';

export interface LoraFieldProps {
  field: any;
  value: any;
  onChange: any;
  names: any;
  error: any;
  onRefresh: any;
  refreshing: any;
}

export function LoraField({ field, value, onChange, names, error, onRefresh, refreshing }: LoraFieldProps) {
  const max = Number.isInteger(field.max) && field.max > 0 ? field.max : 4;
  const rows: any[] = Array.isArray(value) ? value : [];
  const [query, setQuery] = useState('');
  const chosen = new Set(rows.map((row) => row.name));
  const needle = query.trim().toLowerCase();
  const visible = needle === '' ? names : names.filter((name: any) => name.toLowerCase().includes(needle));

  function toggle(name: any, on: any) {
    if (!on) {
      onChange(rows.filter((row) => row.name !== name));
      return;
    }
    if (rows.length >= max || rows.some((row) => row.name === name)) return;
    onChange(rows.concat([{ name, scale: 0.8 }]));
  }
  function setScale(name: any, next: any) {
    const weight = Number(next);
    const safe = Number.isFinite(weight) ? Math.round(Math.min(1, Math.max(0, weight)) * 100) / 100 : 0.8;
    onChange(rows.map((row) => (row.name === name ? { name: row.name, scale: safe } : row)));
  }

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
    h('div', { className: 'cfs-lorapick' },
      h('input', {
        className: 'cfs-search', style: { margin: 0, flex: 1, minWidth: 0 }, value: query,
        placeholder: '搜索 LoRA…', onChange: (event: any) => setQuery(event.target.value),
      }),
      h(LoraRefresh, { onRefresh, busy: refreshing === true })),
    error !== '' ? h('div', { className: 'cfs-rhint cfs-warn' }, error) : null,
    h('div', { className: 'cfs-lorabox' },
      names.length === 0
        ? h('div', { className: 'cfs-rhint', style: { padding: 4 } },
          error === '' ? 'LoRA 列表为空：ComfyUI 未运行，或 models/loras 下没有文件' : '（暂无选项）')
        : visible.length === 0
          ? h('div', { className: 'cfs-rhint', style: { padding: 4 } }, '没有匹配的 LoRA')
          : visible.map((name: any) => {
            const usable = loraRefable(name);
            const picked = chosen.has(name);
            return h('label', {
              key: name,
              className: 'cfs-lorarow',
              style: { opacity: usable ? 1 : 0.42, cursor: usable ? 'pointer' : 'default' },
              title: usable ? name : name + '：名字含 .. 或绝对路径，服务端会拒',
            },
            h('input', {
              type: 'checkbox', checked: picked,
              disabled: !usable || (!picked && rows.length >= max),
              onChange: (event: any) => toggle(name, event.target.checked),
            }),
            h('b', {}, loraBaseName(name)));
          })),
    rows.length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
      rows.map((row) => h('div', { key: 'w:' + row.name, className: 'cfs-lorarow' },
        h('b', { title: row.name }, loraBaseName(row.name)),
        h('input', {
          type: 'range', min: 0, max: 1, step: 0.05, value: row.scale,
          onChange: (event: any) => setScale(row.name, event.target.value),
        }),
        h('span', { className: 'cfs-tag', style: { width: 30, textAlign: 'right' } },
          Number(row.scale === undefined ? 0.8 : row.scale).toFixed(2)),
        h('button', { className: 'cfs-mini', title: '移除', onClick: () => toggle(row.name, false) }, '×')))),
    h('div', { className: 'cfs-rhint' },
      '已选 ' + rows.length + '/' + max + ' · 权重 0–1 步 0.05 · 默认 0.8'));
}
