// comfy_workflow_list 的 id + source 组合：source 只是「先查哪一路」的提示，不能排除其他来源。
// 以前 source:"all" 让 template/library 两个互斥分支都不进入，直接 404（D-08）。
import { resolveReadOrder } from '../index.js';

const all = resolveReadOrder('all');
if (all.join() !== 'template,library,recipe-base') throw new Error('all 的顺序不对: ' + all.join());
// 缺省（未传 source）与 all 同序
if (resolveReadOrder(undefined).join() !== all.join()) throw new Error('缺省应与 all 同序: ' + resolveReadOrder(undefined).join());
if (resolveReadOrder('').join() !== all.join()) throw new Error('空串应与 all 同序');

const t = resolveReadOrder('template');
if (t[0] !== 'template') throw new Error('template 应优先: ' + t.join());
if (t.length !== 3) throw new Error('source 不得排除其他来源: ' + t.join());

const lib = resolveReadOrder('library');
if (lib[0] !== 'library' || lib.length !== 3) throw new Error('library 顺序不对: ' + lib.join());

const base = resolveReadOrder('recipe-base');
if (base[0] !== 'recipe-base' || base.length !== 3) throw new Error('recipe-base 顺序不对: ' + base.join());

console.log('PASS workflow-read-check');
