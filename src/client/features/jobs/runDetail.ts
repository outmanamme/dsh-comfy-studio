// 运行详情的内容拼装（M4-B2）。逐字迁自 client.js 3431-3592。
// 只吃「持久化记录」一份数据，不调 live /history —— 因此是纯函数，可离线断言。
import { h } from '../../shared/react.ts';
import { NODE_FOLD_LIMIT } from '../../shared/constants.ts';
import { flattenOutputs, formatDuration, paramValue, runSourceLabel, stampText, statusBadge } from './model.ts';

/**
 * 运行详情的全部内容：头部 -> 参数 -> 工作流 -> 输出 -> 错误。
 * 纯函数（不碰 hook、不读全局），只吃「持久化记录」这一份数据 —— 不调 live /history。
 * input 可以是详情壳 {phase, record, error}，也可以直接是记录本身。
 */
export function runDetailSections(input: any, view: any) {
  const options = view && typeof view === 'object' ? view : {};
  const wrapper = input && typeof input === 'object' ? input : null;
  const phase = wrapper && typeof wrapper.phase === 'string' ? wrapper.phase : 'ready';
  // 外壳三态优先：加载中 / 拉取失败的外壳也带 promptId，不能被当成「一条记录」。
  const record = phase === 'loading' || phase === 'error'
    ? (wrapper && wrapper.record && typeof wrapper.record === 'object' ? wrapper.record : null)
    : wrapper && wrapper.record && typeof wrapper.record === 'object'
      ? wrapper.record
      : wrapper && typeof wrapper.promptId === 'string'
        ? wrapper
        : null;
  const pick = (name: any) => (typeof options[name] === 'function' ? options[name] : () => {});
  const onCopy = pick('onCopy');
  const onPreview = pick('onPreview');
  const onToggleNodes = pick('onToggleNodes');
  const onRefresh = pick('onRefresh');
  const onClose = pick('onClose');
  // 级联删除的入口：删记录会连它名下全部产物一起删（服务端 deletion.js 负责，回收站可找回）。
  const onDelete = pick('onDelete');
  // 详情不再画图：图是画布的事，这里只给一张可读的节点表 + 一个「载入画布」入口。
  const onLoadCanvas = pick('onLoadCanvas');

  if (record === null) {
    if (phase === 'loading') {
      return [h('div', {key: 'loading', className: 'cfs-empty'}, '正在读取这条运行的完整记录…')];
    }
    const failure = wrapper && typeof wrapper.error === 'string' ? wrapper.error : '';
    if (failure !== '') {
      return [h('div', {key: 'failed', className: 'cfs-callout'}, h('b', {}, '读取失败 '), failure)];
    }
    return [h('div', {key: 'none', className: 'cfs-empty'}, '没有选中的运行记录')];
  }

  const badge = statusBadge(record.status);
  const outputTable = record.outputs && typeof record.outputs === 'object' && !Array.isArray(record.outputs) ? record.outputs : {};
  const nodeList = Array.isArray(record.nodes) ? record.nodes.filter((node: any) => node && typeof node === 'object') : [];
  const expanded = options.expanded === true;
  const shownNodes = expanded ? nodeList : nodeList.slice(0, NODE_FOLD_LIMIT);
  const groups = flattenOutputs(record.outputs, record.executed, record.files);
  // 缩略图地址：优先用插件落盘的本地副本（/output?id=&w=320 出 webp，二十几 KB），
  // 没有副本（老记录没 files、副本已被删）才回退 ComfyUI 的 /view 原图。
  // 这一层分叉和图库同源：图库的缩略图一直稳，就是因为它读的是本地副本。
  const outputThumbSrc = (item: any): string => {
    const localId = item && typeof item.localId === 'string' ? item.localId : '';
    if (localId !== '') return '/api/comfy-studio/output?id=' + encodeURIComponent(localId) + '&w=320';
    const url = String(item && item.url !== undefined ? item.url : '');
    // 画布产物只有 ComfyUI 自己 output 目录里的原件，没有 DSH 本地副本：
    // /view 也认 w=，让它回一张 webp 小图 —— 原来这里拿到的是几 MB 的原图，
    // ComfyUI 采样时一张就要十几秒，浏览器等不到字节就只画一个白框。
    if (url.indexOf('/api/comfy-studio/view') >= 0) {
      return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'w=320';
    }
    return url;
  };
  const params = record.params && typeof record.params === 'object' && !Array.isArray(record.params) ? record.params : null;
  const duration = formatDuration(record.durationSec);
  const promptId = String(record.promptId === undefined || record.promptId === null ? '' : record.promptId);
  const startedAt = record.startedAt === undefined || record.startedAt === null ? record.at : record.startedAt;
  const recipe = typeof record.recipe === 'string' ? record.recipe.trim() : '';

  const head = h('div', {key: 'head', className: 'cfs-dhead'},
    h('span', {className: badge.className, title: '状态：' + badge.text}, badge.text),
    h('button', {
      key: 'pid', type: 'button', className: 'cfs-btn', style: {padding: '1px 6px'},
      title: '点击复制 promptId：' + promptId,
      onClick: () => onCopy(promptId),
    }, 'promptId ' + promptId.slice(0, 12) + '…'),
    h('span', {}, '开始 ' + stampText(startedAt)),
    h('span', {}, '结束 ' + (record.finishedAt ? stampText(record.finishedAt) : '—')),
    h('span', {}, '耗时 ' + (duration === '' ? '—' : duration)),
    h('span', {}, runSourceLabel(record)),
    recipe === '' ? null : h('span', {}, '配方 ' + recipe),
    badge.key === 'running'
      ? h('button', {
        key: 'refresh', type: 'button', className: 'cfs-btn', disabled: options.busy === true,
        onClick: () => onRefresh(promptId),
      }, '刷新')
      : null,
    record.workflow !== null && typeof record.workflow === 'object' && Object.keys(record.workflow).length > 0
      ? h('button', {
        key: 'tocanvas', type: 'button', className: 'cfs-btn p',
        title: '把这张图载入画布：在画布上看它跑到哪个节点、产出了什么',
        onClick: () => onLoadCanvas(record),
      }, '载入画布')
      // 被旧版本瘦身过的记录（workflowSlim）：图已经被清成 {}，载入画布无从做起。
      // 以前这里是静默 null → 用户只看到「没有选项」，不知道是数据没了还是按钮坏了。
      // 现在明确说清原因，且不提供点了会失败的入口。
      : record.workflowSlim === true
        ? h('span', {
          key: 'slim', className: 'cfs-tag',
          title: '这条记录的节点图在旧版本中已被精简（只剩节点表），无法载入画布；新任务不会再出现这种情况',
        }, '图已精简 · 无法载入画布')
        : null,
    h('button', {
      key: 'del', type: 'button', className: 'cfs-btn',
      style: {marginLeft: 'auto', opacity: options.busy === true ? 0.5 : 1},
      title: '删除这条记录，并删掉它名下的全部产物（含中间产物；7 天内可从回收站找回）',
      disabled: options.busy === true,
      onClick: () => onDelete(promptId),
    }, '删除记录'),
    h('button', {key: 'close', type: 'button', className: 'cfs-btn', onClick: () => onClose(promptId)}, '关闭'));

  const flatParams = params === null
    ? (record.source === 'external'
      ? '外部提交（脚本/其它客户端直接 push 给 ComfyUI），参数在工作流里'
      : '画布提交，参数在工作流里')
    : Object.keys(params).length === 0 ? '这份记录没有参数（空对象）' : null;
  const paramsSection = h('div', {key: 'params', className: 'cfs-dsec'},
    h('h4', {}, '参数'),
    flatParams === null
      ? h('dl', {className: 'cfs-kv'}, ...Object.keys(params).flatMap((key) => [
        h('dt', {key: 'k:' + key}, key),
        h('dd', {key: 'v:' + key}, paramValue(params[key])),
      ]))
      : h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}}, flatParams));

  // 参数表视图：原来的表格一字未改，只是挪进 tableNode。
  const tableNode = nodeList.length === 0
    ? h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}}, '这份记录没有工作流')
    : h('div', {className: 'cfs-wfbox'},
      h('table', {className: 'cfs-wftable'},
        h('thead', {}, h('tr', {},
          h('th', {className: 'c1'}, 'id'),
          h('th', {className: 'c2'}, 'classType'),
          h('th', {}, 'summary'))),
        h('tbody', {}, ...shownNodes.map((node: any) => {
          const id = String(node.id === undefined || node.id === null ? '' : node.id);
          const hasOutput = Object.prototype.hasOwnProperty.call(outputTable, id);
          return h('tr', {key: 'node:' + id},
            h('td', {className: 'c1 id'}, id),
            h('td', {className: 'c2'}, String(node.classType === undefined || node.classType === null ? '—' : node.classType)),
            h('td', {className: 'sum'},
              hasOutput ? h('span', {className: 'cfs-chip'}, '有输出') : null,
              String(node.summary === undefined || node.summary === null ? '' : node.summary)));
        }))));
  const foldNode = nodeList.length > NODE_FOLD_LIMIT
    ? h('button', {
      key: 'fold', type: 'button', className: 'cfs-btn', style: {alignSelf: 'flex-start'},
      onClick: () => onToggleNodes(!expanded),
    }, expanded ? '收起' : '展开全部（' + nodeList.length + ' 节点）')
    : null;

  const workflowSection = h('div', {key: 'workflow', className: 'cfs-dsec'},
    h('h4', {},
      h('span', {}, '工作流 · ' + nodeList.length + ' 节点'),
      h('span', {className: 'cfs-tag'}, '要看图就「载入画布」')),
    tableNode,
    foldNode);

  const outputsSection = h('div', {key: 'outputs', className: 'cfs-dsec'},
    h('h4', {}, '输出'),
    groups.length === 0
      ? h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}}, '这次运行没有产物')
      : h('div', {className: 'cfs-outgrid'}, ...groups.map((group) => h('div', {
        key: 'out:' + group.nodeId, className: 'cfs-outnode',
      },
        h('span', {}, '节点 ' + group.nodeId),
        group.items.length === 0
          ? h('span', {className: 'cfs-outempty'}, '该节点没有输出')
          : group.items.map((item, index) => (item.kind === 'video'
            ? h('video', {key: 'v:' + index, className: 'cfs-outvid', src: item.url, controls: true, preload: 'metadata'})
            : item.kind === 'audio'
              ? h('audio', {key: 'a:' + index, src: item.url, controls: true})
              // 不用 loading="lazy"：这张图的盒子在加载前没有固有尺寸，
              // lazy 的可见性判定会把 0 高度的元素判成「还没进视口」，
              // 结果就是停在破图状态、点开大图却正常。输出通常只有 1~4 张，
              // 立即加载的代价远小于一张永远不加载的缩略图。
              : h('img', {
                key: 'i:' + index, className: 'cfs-outimg', src: outputThumbSrc(item), alt: item.filename,
                decoding: 'async', onClick: () => onPreview(item),
                // 本地副本取不到就回退原图，只回退一次（dataset 打标防止来回抖）。
                onError: (event: any) => {
                  const el = event && event.currentTarget;
                  if (el && el.dataset && el.dataset.thumbFallback !== '1') {
                    el.dataset.thumbFallback = '1';
                    el.src = String(item.url);
                  }
                },
              })))))));

  const failure = record.error && typeof record.error === 'object' ? record.error : null;
  const errorSection = failure === null ? null : h('div', {key: 'error', className: 'cfs-callout'},
    h('b', {}, '执行失败 '),
    String(failure.message === undefined || failure.message === null || failure.message === ''
      ? '（ComfyUI 没给原因）' : failure.message),
    failure.nodeId === undefined || failure.nodeId === null || failure.nodeId === ''
      ? '' : ' · 节点 ' + String(failure.nodeId),
    failure.nodeType === undefined || failure.nodeType === null ? '' : '（' + String(failure.nodeType) + '）');

  return [head, paramsSection, workflowSection, outputsSection, errorSection].filter((item) => item !== null);
}
