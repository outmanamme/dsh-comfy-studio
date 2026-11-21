// 图库格子（M4-B2）。逐字迁自 client.js 4433-4510，h 一律来自 shared/react.ts。
//
// 为什么这里没有 memo(...)：模块顶层执行一定早于 entry 的 bindReact(require('react'))，
// 顶层调 memo 会在 parity / SSR 这类「未绑宿主」的装载里直接抛（实测：宿主 React 未绑定）。
// 旧实现的记忆化在宿主 stub 下本就是恒等（scripts/client-parity.mjs 的 memo(fn) => fn），
// 组件形态与基线一致；真宿主的 memo 由 B5 的 entry 装配层统一施加（或在渲染处包一次）。
import { h, useEffect, useRef, useState } from '../../shared/react.ts';
import { formatBytes } from './model.ts';

export function GalleryCell({item, selected, checked, selectMode, onOpen, onDelete, onCheck}: any) {
  const boxRef = useRef(null);
  const [near, setNear] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  useEffect(() => {
    const node = boxRef.current;
    if (!node || typeof IntersectionObserver !== 'function') { setNear(true); return undefined; }
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) { setNear(true); io.disconnect(); }
      }
    }, {root: null, rootMargin: '240px'});
    io.observe(node);
    return () => io.disconnect();
  }, []);
  const isVideo = item.kind === 'video';
  const sizeText = formatBytes(item.size);
  const when = String(item.mtime || '').slice(0, 19).replace('T', ' ');
  return h('div', {
    ref: boxRef,
    className: 'cfs-gitem' + (selected ? ' on' : '') + (checked ? ' checked' : '') + (selectMode ? ' picking' : ''),
    role: 'listitem',
  },
    // 打开预览是一个真正的 <button>：Tab 能到，Enter / Space 能开（原来整格是 div+onClick）。
    // 选择模式下它变成「选它」：整格任意位置点击都只切选中，绝不打开预览。
    h('button', {
      type: 'button',
      className: 'cfs-gopen',
      title: selectMode
        ? (checked ? '已选中：点一下取消（Shift 连选）' : '点一下选中（Shift 连选）')
        : item.taskId + ' · ' + when + (sizeText ? ' · ' + sizeText : '') + '（Enter 打开预览）',
      'aria-label': (selectMode ? '选择 ' : '') + (isVideo ? '视频 ' : '图像 ') + item.taskId + ' ' + when + (checked ? '（已选中）' : ''),
      onClick: (event: any) => (selectMode ? onCheck(item, event) : onOpen(item)),
    },
      isVideo
        ? (videoReady
          ? h('video', {key: 'v', className: 'cfs-gthumb', src: item.url, muted: true, playsInline: true, preload: 'metadata'})
          : h('div', {key: 'p', className: 'cfs-gph'},
            h('span', {key: 'pl', className: 'cfs-gplay'}, '▶'),
            h('span', {key: 'b', role: 'button', tabIndex: 0, className: 'cfs-gload',
              title: selectMode ? '选择模式下点这里也算选中' : '加载视频预览',
              // 外层 .cfs-gopen 本身是 <button>：<button> 里再嵌 <button> 是非法 HTML，
              // 浏览器会拆节点、React 会告警，内层点击行为也不可预测。这里用 span 模拟按钮。
              onClick: (event: any) => {
                event.stopPropagation();
                // 选择模式里这个按钮不抢点击：仍然只切选中。
                if (selectMode) onCheck(item, event);
                else setVideoReady(true);
              },
              onKeyDown: (event: any) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                if (selectMode) onCheck(item, event);
                else setVideoReady(true);
              }}, selectMode ? '选择' : '加载预览')))
        : (near
          // item.thumbUrl 是后端下发的 webp 缩略图地址（M5-D1）；没有就退回原图，
        // 因此「后端没装 ffmpeg」与「旧版后端」两种情况下渲染结果与以前逐字节相同。
        ? h('img', {key: 'i', className: 'cfs-gthumb', src: item.thumbUrl || item.url, alt: '', loading: 'lazy', decoding: 'async'})
          : h('div', {key: 'p', className: 'cfs-gph'}))),
    item.source === 'canvas' ? h('span', {key: 'tag', className: 'cfs-gtag'}, '画布') : null,
    sizeText ? h('span', {key: 'sz', className: 'cfs-gsz'}, sizeText) : null,
    // 勾选框只在选择模式下出现（进入方式：点工具条上的「全选」）。
    selectMode
      ? h('button', {key: 'chk', type: 'button',
        className: 'cfs-gcheck' + (checked ? ' on' : ''),
        title: checked ? '取消选择（Shift 连选）' : '选择这条（Shift 连选）',
        'aria-pressed': checked,
        'aria-label': (checked ? '取消选择 ' : '选择 ') + item.taskId,
        onClick: (event: any) => { event.stopPropagation(); onCheck(item, event); }}, checked ? '✓' : '')
      : null,
    // 单条删除按钮不在选择模式里出现：那会儿点哪儿都只该改选中，避免误删。
    !selectMode && onDelete
      ? h('button', {key: 'del', type: 'button', className: 'cfs-gdel',
        title: '删除这条产物（文件与参数侧车），5 秒内可撤销',
        'aria-label': '删除 ' + item.taskId,
        onClick: (event: any) => { event.stopPropagation(); onDelete(item); }}, '✕')
      : null);
}
