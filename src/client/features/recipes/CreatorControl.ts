/**
 * 一个字段的控件本体（client.js 3842-3912）。9 种字段类型全覆盖（loras / images 走专用组件）。
 *
 * ⚠ props 形状是外部契约：scripts/json-tree-ui-check.mjs 292-296 以对象字面量
 * {field, value, onChange} 直接调用它（不经过 React），断言 json 字段渲成 JsonTree。
 * 名字、参数位置、默认值都不能改；缺省参数一律按「未传 = 空」处理。
 */
import { h } from '../../shared/react.ts';
import { MAX_SEED } from '../../shared/constants.ts';
import { NumberField } from '../graph/NumberField.ts';
import { JsonTree } from '../json-tree/JsonTree.ts';
import { JsonTextTree } from '../json-tree/JsonTextTree.ts';
import { LoraField } from './LoraField.ts';
import { ImagesField } from './ImagesField.ts';

export interface CreatorControlProps {
  field: any;
  value: any;
  onChange: any;
  loraNames?: any;
  loraError?: any;
  onUpload?: any;
  uploading?: any;
  loraRefresh?: any;
  loraRefreshing?: any;
}

export function CreatorControl({ field, value, onChange, loraNames, loraError, onUpload, uploading, loraRefresh, loraRefreshing }: CreatorControlProps) {
  if (field.type === 'textarea') {
    const rows = Number.isInteger(field.rows) && field.rows > 0 ? field.rows : 4;
    return h('textarea', {
      className: 'cfs-bignum cfs-textarea', style: { height: Math.max(58, rows * 18) },
      value: typeof value === 'string' ? value : '',
      onChange: (event: any) => onChange(event.target.value),
    });
  }
  if (field.type === 'text') {
    return h('input', {
      className: 'cfs-bignum', value: typeof value === 'string' ? value : '',
      onChange: (event: any) => onChange(event.target.value),
    });
  }
  if (field.type === 'int' || field.type === 'float' || field.type === 'seed') {
    const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0;
    return h('div', { style: { display: 'flex', alignItems: 'center', gap: 5 } },
      h(NumberField, {
        kind: field.type === 'float' ? 'float' : 'int',
        value: numeric,
        step: field.step !== undefined ? field.step : field.type === 'float' ? 0.01 : 1,
        min: Number.isFinite(field.min) ? field.min : undefined,
        max: Number.isFinite(field.max) ? field.max : undefined,
        onChange,
      }),
      field.type === 'seed'
        ? h('button', {
          className: 'cfs-mini', style: { width: 'auto', padding: '0 6px' }, title: '写入一个随机种子',
          onClick: () => onChange(Math.floor(Math.random() * MAX_SEED)),
        }, '随机')
        : null,
      field.type === 'seed'
        ? h('span', {
          className: 'cfs-tag', title: '-1 表示每次生成都随机；-1 之外是固定种子',
        }, value === -1 ? '随机' : '固定')
        : null);
  }
  if (field.type === 'bool') {
    return h('label', { className: 'cfs-rcheck' },
      h('input', {
        type: 'checkbox', checked: value === true,
        onChange: (event: any) => onChange(event.target.checked),
      }),
      h('span', { className: 'cfs-tag' }, value === true ? '开' : '关'));
  }
  if (field.type === 'select') {
    const options = Array.isArray(field.options) ? field.options.map(String) : [];
    return h('select', {
      className: 'cfs-bignum', value: value === undefined || value === null ? '' : String(value),
      onChange: (event: any) => onChange(event.target.value),
    },
    options.length === 0 ? h('option', { value: '' }, '（无选项）') : null,
    options.map((option: any) => h('option', { key: option, value: option }, option)));
  }
  if (field.type === 'json' && field.jsonText !== undefined) {
    // 值是 JSON 文本的字段（regions_data 这类）：树编辑，提交形状仍是字符串。
    return h(JsonTextTree, {
      text: value, onChange, mode: field.jsonText,
      maxNodes: 600,
    });
  }
  if (field.type === 'json') {
    // 结构化参数：级联树直接编辑 / 原始 JSON 双视图，值原样交给提交层。
    return h(JsonTree, {
      value, onChange,
      rootKind: field.rootKind === 'array' ? 'array' : 'object',
      maxDepth: Number.isInteger(field.maxDepth) && field.maxDepth > 0 ? field.maxDepth : undefined,
      maxNodes: 600,
    });
  }
  if (field.type === 'loras') {
    return h(LoraField, {
      field, value, onChange,
      names: Array.isArray(loraNames) ? loraNames : [], error: loraError || '',
      onRefresh: loraRefresh, refreshing: loraRefreshing === true,
    });
  }
  if (field.type === 'images') {
    return h(ImagesField, { field, value, onChange, onUpload, uploading: uploading === true });
  }
  return null;
}
