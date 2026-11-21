/**
 * 左侧节点库（client.js 2032-2065）：按 class_type / category 搜索，按一级分类分组折叠。
 * 搜索时强制展开——搜出来的条目再折起来等于搜不到。
 */
import { h, useState, useMemo } from '../../shared/react.ts';

export interface PaletteProps {
  nodes: any;
  categories?: any;
  onAdd: (cls: string) => void;
  onReload: () => void;
}

export function Palette({nodes, categories, onAdd, onReload}: PaletteProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Record<string, any>>({});
  const groups = useMemo(() => {
    const search = query.trim().toLowerCase();
    const map = new Map<string, any[]>();
    for (const [cls, def] of Object.entries(nodes || {}) as Array<[string, any]>) {
      if (search !== '' && !cls.toLowerCase().includes(search) && !(def.category || '').toLowerCase().includes(search)) continue;
      const key = (def.category || 'other').split('/')[0] || 'other';
      if (!map.has(key)) map.set(key, []);
      (map.get(key) as any[]).push([cls, def]);
    }
    for (const list of map.values()) list.sort((a, b) => a[0].localeCompare(b[0]));
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [nodes, query]);

  return h('div', {className: 'cfs-left'},
    h('div', {className: 'cfs-h'}, '节点库',
      h('span', {className: 'cfs-sp'}),
      h('button', {className: 'cfs-btn', style: {padding: '1px 6px'}, onClick: onReload, title: '重新拉取节点库'}, '刷新')),
    h('input', {className: 'cfs-search', placeholder: '搜索节点类名或分类…', value: query,
      onChange: (event: any) => setQuery(event.target.value)}),
    h('div', {className: 'cfs-scroll'},
      groups.length === 0
        ? h('div', {className: 'cfs-empty'}, Object.keys(nodes || {}).length === 0 ? '节点库为空：ComfyUI 未运行。启动后点刷新。' : '没有匹配的节点')
        : groups.map(([category, list]) => {
            const expanded = query.trim() !== '' || open[category] !== false;
            return h('div', {key: category},
              h('div', {className: 'cfs-cat', style: {cursor: 'pointer'}, onClick: () => setOpen({...open, [category]: open[category] === false})},
                expanded ? '▾ ' : '▸ ', category, ' (' + list.length + ')'),
              expanded ? list.map(([cls, def]) => h('div', {key: cls, className: 'cfs-item', title: (def.description || '') + '\n' + def.category,
                onClick: () => onAdd(cls)}, h('span', {}, cls), h('i', {}, String((def.output || []).length)))) : null);
          })));
}
