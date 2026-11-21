/**
 * 参考图字段（client.js 3784-3840）。
 * 点选区或拖入图片 → 上传到 ComfyUI input/dsh/<sha>.png → 缩略图 + 可移除。
 * 上限取字段 max（默认 8）。1 张提交成 source_sha，2 张以上提交成 source_shas。
 */
import { h, useRef, useState } from '../../shared/react.ts';
import { EDIT_DIMENSION_STEP, EDIT_SCHEDULER } from '../../shared/constants.ts';
import { referenceUrl } from './form.ts';

export interface ImagesFieldProps {
  field: any;
  value: any;
  onChange: any;
  onUpload: any;
  uploading: any;
}

export function ImagesField({ field, value, onChange, onUpload, uploading }: ImagesFieldProps) {
  const max = Number.isInteger(field.max) && field.max > 0 ? field.max : 8;
  const shas: any[] = Array.isArray(value) ? value : [];
  const fileRef = useRef<any>(null);
  const [drag, setDrag] = useState(false);

  function pick(files: any) {
    if (!files || files.length === 0) return;
    Promise.resolve(onUpload(files, field, shas)).catch(() => { /* 已用 toast 报过 */ });
  }

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
    h('div', {
      className: 'cfs-drop' + (drag ? ' on' : ''),
      onClick: () => {
        if (!uploading && shas.length < max && fileRef.current) fileRef.current.click();
      },
      onDragOver: (event: any) => { event.preventDefault(); setDrag(true); },
      onDragLeave: () => setDrag(false),
      onDrop: (event: any) => {
        event.preventDefault();
        setDrag(false);
        if (uploading) return;
        pick(Array.from(event.dataTransfer ? event.dataTransfer.files : []));
      },
    }, uploading
      ? '上传中…'
      : shas.length >= max
        ? '已达上限 ' + max + ' 张'
        : '点这里选图，或把图片拖进来（最多 ' + max + ' 张）'),
    h('input', {
      type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true,
      style: { display: 'none' }, ref: fileRef,
      onChange: (event: any) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        pick(files);
      },
    }),
    shas.length === 0 ? null : h('div', { className: 'cfs-thumbs' },
      shas.map((sha) => h('div', { key: 'v:' + sha, className: 'cfs-thumbw', title: sha },
        h('img', { src: referenceUrl(sha), alt: sha.slice(0, 8) }),
        h('button', {
          title: '移除这张参考图',
          onClick: () => onChange(shas.filter((item) => item !== sha)),
        }, '×')))),
    h('div', { className: 'cfs-rhint' },
      shas.length === 0
        ? '未选参考图 · 1 张 = 单图参考，2–8 张 = 多图编辑'
        : '已选 ' + shas.length + '/' + max + ' 张 · '
          + (shas.length === 1 ? '按 source_sha 提交' : '按 source_shas + reference_mode=edit 提交')),
    shas.length < 2
      ? null
      : h('div', { className: 'cfs-rhint' },
        '多图编辑约束：宽高须为 ' + EDIT_DIMENSION_STEP + ' 的倍数（如 1024×1024），'
        + '采样器固定 ' + EDIT_SCHEDULER + '；不符合的值提交时会自动收敛并提示'));
}
