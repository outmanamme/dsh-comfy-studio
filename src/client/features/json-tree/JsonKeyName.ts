/**
 * 键名输入（client.js 1382-1396）：自己持文本态。
 * 受控直连会在每敲一个字时重命名，中途撞上已有键就报错、还会把光标位置弄丢，
 * 所以失焦/回车才提交。
 */
import { h, useState, useEffect } from '../../shared/react.ts';

export interface JsonKeyNameProps {
  name: string;
  onCommit: (next: string) => void;
  disabled?: boolean;
}

export function JsonKeyName({name, onCommit, disabled}: JsonKeyNameProps) {
  const [text, setText] = useState(name);
  useEffect(() => { setText(name); }, [name]);
  return h('input', {
    className: 'cfs-jtkey', value: text, spellCheck: false, readOnly: disabled === true,
    title: disabled === true ? '数组元素的键就是下标，不能改名' : '键名（回车提交，Esc 撤销）',
    onFocus: (event: any) => event.target.select(),
    onChange: (event: any) => setText(event.target.value),
    onBlur: () => { if (text !== name) onCommit(text); },
    onKeyDown: (event: any) => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') { setText(name); event.currentTarget.blur(); }
    },
  });
}
