// 任务记录块（M4-B2）。逐字迁自 client.js 4567-4587。
import { h } from '../../shared/react.ts';
import { jobLabel, jobThumbKind, jobThumbUrl, relativeTime } from './model.ts';

/**
 * 任务记录块：「查看」永远不空白的那一半——时间 / promptId / 配方 / 节点数全部来自
 * 记录本身，不依赖 ComfyUI 的 /history；带 files 的记录再给一张缩略图。
 */
export function jobRecordNodes(job: any) {
  if (!job || typeof job !== 'object') return null;
  const url = jobThumbUrl(job);
  return h('div', {className: 'cfs-jrec'},
    url === ''
      ? null
      : h('a', {href: url, target: '_blank', rel: 'noreferrer'},
        jobThumbKind(job) === 'video'
          ? h('video', {className: 'cfs-jthumb', src: url, muted: true, preload: 'metadata'})
          : h('img', {className: 'cfs-jthumb', src: url, alt: String(job.promptId ?? '').slice(0, 8), loading: 'lazy'})),
    h('div', {},
      h('div', {}, '时间 ' + relativeTime(job.at)),
      h('div', {}, 'promptId ' + String(job.promptId ?? '')),
      h('div', {}, jobLabel(job) + ' · ' + (Number(job.nodeCount) || 0) + ' 节点'),
      h('div', {className: 'cfs-tag'},
        job.kind === 'recipe' ? '类别 配方' : job.kind === 'canvas' ? '类别 画布' : '类别 未记录')));
}
