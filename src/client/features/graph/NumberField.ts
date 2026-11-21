/**
 * 数字输入框（client.js 1754-1773）。
 *
 * 必须自己持有文本态：受控 number 输入每次按键都 parseFloat 再写回，
 * 会让「7.」被 React 改回「7」，小数点被吃掉，结果是 75；负数同理。
 *
 * 文件位置说明：M4-PLAN §1 把 NumberField 归在 NodeCard.tsx；这里单独成一文件，
 * 因为 JsonTreeRow(1405) 也要用它 —— 留在 NodeCard 里会形成
 * NodeCard → JsonTree → JsonTreeRow → NodeCard 的循环 import。单独成文件后依赖是单向的，
 * 导出名与调用点不受影响。
 */
import { h, useState, useRef, useEffect } from '../../shared/react.ts';

export interface NumberFieldProps {
  kind: any;
  value: any;
  step?: any;
  min?: any;
  max?: any;
  onChange: (next: any) => void;
}

export function NumberField({kind, value, step, min, max, onChange}: NumberFieldProps) {
  const [text, setText] = useState<string>(() => String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);
  const commit = (raw: string) => {
    if (raw.trim() === '' || raw === '-' || raw === '.' || raw === '-.') return;
    const parsed = kind === 'int' ? parseInt(raw, 10) : parseFloat(raw);
    if (Number.isFinite(parsed) && parsed !== value) onChange(parsed);
  };
  return h('input', {type: 'number', className: 'cfs-input', value: text, step, min, max,
    onFocus: () => { focused.current = true; },
    onBlur: () => { focused.current = false; commit(text); setText(String(value)); },
    onChange: (event: any) => { setText(event.target.value); commit(event.target.value); },
    onKeyDown: (event: any) => {
      if (event.key === 'Enter') { commit(text); event.currentTarget.blur(); }
      if (event.key === 'Escape') { setText(String(value)); event.currentTarget.blur(); }
    }});
}
