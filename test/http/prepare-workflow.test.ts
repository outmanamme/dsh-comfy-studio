import { test } from 'node:test';
import assert from 'node:assert/strict';

import { prepareWorkflow } from '../../index.js';

const cases: Array<[string, unknown]> = [
  ['缺 workflow', undefined],
  ['空对象', {}],
  ['空数组', []],
  ['字符串', 'abc'],
  ['数字 0', 0],
];

for (const [name, workflow] of cases) {
  test('空/非法 workflow 返回 400：' + name, async () => {
    await assert.rejects(
      () => prepareWorkflow({ workflow }, undefined),
      (err: any) => err.status === 400,
    );
  });
}
