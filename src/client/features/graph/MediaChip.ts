/**
 * 行内媒体预览（client.js 1782-1812）：28×18 的缩略图（视频取首帧 + ▶），
 * 点开走既有的大预览遮罩。加载失败（input 目录里没有、ComfyUI 离线、老产物被清）
 * 就自动隐藏，绝不留一个破图占着行宽。
 */
import { h, useState, useEffect } from '../../shared/react.ts';

export interface MediaChipProps {
  item: any;
  onPreview?: (item: any) => void;
}

export function MediaChip({item, onPreview}: MediaChipProps) {
  // 计数而不是布尔：加载失败一次不能把入口永久干掉（ComfyUI 重启、产物被清都会失败一次）。
  const [failed, setFailed] = useState(0);
  const url = item && typeof item.url === 'string' ? item.url : '';
  useEffect(() => { setFailed(0); }, [url]);
  if (url === '') return null;
  const video = item.kind === 'video';
  const label = (item && item.filename) || (video ? '输出视频' : '输出图像');
  if (failed > 0) {
    return h('span', {
      className: 'cfs-mchip off',
      title: label + ' · 缩略图没加载出来，点击重试',
      onPointerDown: (event: any) => event.stopPropagation(),
      onClick: (event: any) => {
        event.stopPropagation();
        setFailed(0);
      },
    }, '▧');
  }
  return h('span', {
    className: 'cfs-mchip' + (video ? ' v' : ''),
    title: label + ' · 点击预览',
    onPointerDown: (event: any) => event.stopPropagation(),
    onClick: (event: any) => {
      event.stopPropagation();
      if (onPreview) onPreview(item);
    },
  }, video
    ? h('video', {src: url, muted: true, playsInline: true, preload: 'metadata', onError: () => setFailed((n) => n + 1)})
    : h('img', {src: url, alt: '', loading: 'lazy', onError: () => setFailed((n) => n + 1)}));
}
