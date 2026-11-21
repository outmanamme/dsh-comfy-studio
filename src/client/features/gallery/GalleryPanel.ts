// 图库详情面板（M4-B2）。逐字迁自 client.js 4512-4565。
import { h } from '../../shared/react.ts';

/**
 * 图库详情面板：有侧车就回填参数；没有侧车（创作台之前的产物）就诚实地说没记录，
 * 并给「用当前配方的默认值生成」——切到创作台、选中该 kind 最接近的配方，参数是
 * 配方默认值，不假装恢复了这条产物的参数。
 */
export function GalleryPanel({pick, meta, onReuse, onDefaults, onOpenViewer, onRecover, recovering, recovery}: any) {
  const kind = pick && pick.kind === 'video' ? 'video' : 'image';
  const taskId = String((pick && pick.taskId) || '');
  const canvasSource = Boolean(pick && pick.source === 'canvas');
  const recipeId = meta && typeof meta.recipe === 'string' && meta.recipe !== ''
    ? meta.recipe
    : (canvasSource ? '画布产物' : '未记录配方');
  const elapsed = meta && Number.isFinite(Number(meta.elapsed)) ? Number(meta.elapsed) : undefined;
  return h('div', {className: 'cfs-gpanel'},
    h('div', {className: 'cfs-glabelrow'},
      h('div', {className: 'cfs-glabeltxt'},
        h('div', {className: 'cfs-label'},
          h('b', {}, recipeId + ' · ' + taskId.slice(0, 8)),
          h('i', {}, String((pick && pick.mtime) || '').slice(0, 19).replace('T', ' ')))),
      h('button', {className: 'cfs-btn', disabled: !onOpenViewer,
        title: '用大图/播放器看这条产物（← → 翻页，Esc 关闭）',
        onClick: () => { if (onOpenViewer) onOpenViewer(pick); }}, '放大预览')),
    // 面板里给一条真正看得见的预览：原来只渲染参数 JSON，看不到产物本身。
    kind === 'video'
      ? h('video', {className: 'cfs-gpv', src: pick && pick.url, muted: true, playsInline: true, preload: 'metadata'})
      : h('img', {className: 'cfs-gpv', src: pick && pick.url, alt: taskId, loading: 'lazy'}),
    meta === null
      ? h('div', {},
        h('div', {className: 'cfs-rhint cfs-warn'},
          canvasSource
            ? '画布产物没有参数侧车（ComfyUI 直接落盘）：可从运行记录或 PNG 内嵌的 prompt 反查。'
            : '该产物生成于创作台之前，没有记录参数：可从运行记录或 PNG 内嵌的 prompt 反查。'),
        recovery === null || recovery === undefined
          ? null
          : h('div', {className: 'cfs-rhint' + (recovery.ok ? '' : ' cfs-warn')},
            (recovery.ok ? '✓ ' : '× ') + String(recovery.note || '')
              + (recovery.ok && recovery.workflow ? ' · ' + Object.keys(recovery.workflow).length + ' 节点' : '')
              + (recovery.ok && recovery.recipe ? ' · 配方 ' + recovery.recipe : '')))
      : h('pre', {className: 'cfs-params'}, JSON.stringify(meta.params, null, 2)),
    h('div', {style: {display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap'}},
      meta === null
        ? h('button', {className: 'cfs-btn p', disabled: recovering,
          title: '按运行记录 → PNG 内嵌 prompt → 参数侧车的顺序找回这条产物的节点图',
          onClick: () => { if (onRecover) onRecover(pick); }},
          recovering ? '反查中…' : '从产物反查工作流')
        : h('button', {className: 'cfs-btn p', onClick: () => onReuse(pick)}, '用这些参数再生成'),
      meta === null
        ? h('button', {className: 'cfs-btn', onClick: () => onDefaults(kind)}, '用当前配方的默认值生成')
        : null,
      h('a', {className: 'cfs-btn', href: (pick && pick.url) || '#', target: '_blank', rel: 'noreferrer'}, '打开原文件'),
      elapsed === undefined
        ? null
        : h('span', {className: 'cfs-tag'}, '耗时 ' + elapsed.toFixed(1) + ' 秒')));
}
