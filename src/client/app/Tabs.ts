/**
 * 底部面板的 tab 头（M4-B4）。逐字迁自 client.js 7378-7388。
 *
 * 四个按钮的标签由 Page 算好传进来（''队列 3'' 这类数字要读状态），
 * 这里只负责 class 拼接与 on/收起 的语义 —— 与旧实现的 h 树同形：
 * 4 个 button + 一个 cfs-sp + 收起按钮，顺序不变。
 *
 * 不做 map：旧实现是 4 个显式 h()，用 map 生成的数组 children 会给每个节点加 key，
 * parity 的树对照会因此多出 props.key（React 不渲染它，但树不等价）。
 */
import { h } from '../shared/react.ts';

export interface TabStripParts {
  /** 当前激活的 tab：queue / jobs / library / gallery。 */
  active: any;
  /** 底部面板是否收起（决定按钮文案与 ''on'' 之外的 class 都不变）。 */
  collapsed: boolean;
  /** 四个 tab 的文案（数字由 Page 拼好）。 */
  labels: {queue: any; jobs: any; library: any; gallery: any};
  /** 点某个 tab：Page 负责 setTab + 展开 + 各自的懒加载。 */
  onPick: (id: string) => void;
  /** 「收起 / 展开」按钮。 */
  onToggle: () => void;
}

export function tabStrip({active, collapsed, labels, onPick, onToggle}: TabStripParts) {
  return h('div', {className: 'cfs-tabs'},
    h('button', {className: 'cfs-tab' + (active === 'queue' ? ' on' : ''), onClick: () => onPick('queue')},
      labels.queue),
    h('button', {className: 'cfs-tab' + (active === 'jobs' ? ' on' : ''), onClick: () => onPick('jobs')}, labels.jobs),
    h('button', {className: 'cfs-tab' + (active === 'library' ? ' on' : ''), onClick: () => onPick('library')},
      labels.library),
    h('button', {className: 'cfs-tab' + (active === 'gallery' ? ' on' : ''),
      onClick: () => onPick('gallery')},
      labels.gallery),
    h('span', {className: 'cfs-sp'}),
    h('button', {className: 'cfs-btn', style: {padding: '1px 7px'}, onClick: onToggle},
      collapsed ? '展开' : '收起'));
}
