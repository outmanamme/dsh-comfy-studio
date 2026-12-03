import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { replayTombstones } from '../../deletion.js';

function makeState(): string {
  const root = mkdtempSync(join(tmpdir(), 'cfs-tomb-'));
  for (const dir of ['runs/.tombstone', 'workflows', 'recipes/image', 'outputs/images']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  return root;
}

function tomb(state: string, name: string, plan: unknown): string {
  const file = join(state, 'runs', '.tombstone', name + '.json');
  writeFileSync(file, JSON.stringify(plan), 'utf8');
  return file;
}

test('kind=workflow：清单里的库文件被删掉，清单收尾后消失', async () => {
  const state = makeState();
  try {
    const target = join(state, 'workflows', 'wf-abc.json');
    writeFileSync(target, '{}', 'utf8');
    const t = tomb(state, 'wf-abc', { kind: 'workflow', id: 'wf-abc', files: [target], slots: [], at: new Date().toISOString() });

    const result = await replayTombstones({ stateDir: state, trashDays: 0 });
    assert.equal(result.done, 1);
    assert.equal(result.skipped, 0);
    assert.equal(existsSync(target), false, '库文件应被删掉');
    assert.equal(existsSync(t), false, '成功的清单应被清掉');
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('kind=workflow 越界：不删任何东西，清单保留并计 skipped', async () => {
  const state = makeState();
  try {
    const outside = join(state, 'outputs', 'images', 'a.png');
    writeFileSync(outside, 'x', 'utf8');
    const t = tomb(state, 'wf-bad', { kind: 'workflow', id: 'wf-bad', files: [outside], slots: [], at: new Date().toISOString() });

    const result = await replayTombstones({ stateDir: state, trashDays: 0 });
    assert.equal(result.done, 0);
    assert.equal(result.skipped, 1, '越界清单必须计 skipped');
    assert.equal(existsSync(outside), true, '越界文件不得被删');
    assert.equal(existsSync(t), true, '跳过时清单必须保留，别静默吞掉');
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('本来就没有内容的清单：视为已完成并收尾（不是"被滤掉"）', async () => {
  const state = makeState();
  try {
    const t = tomb(state, 'wf-empty', { kind: 'recipe', id: 'rc-1', files: [], slots: [], at: new Date().toISOString() });
    const result = await replayTombstones({ stateDir: state, trashDays: 0 });
    assert.equal(result.done, 1, '空写清单没有可删的东西，直接收尾');
    assert.equal(result.skipped, 0);
    assert.equal(existsSync(t), false, '收尾后清单不该继续堆在目录里');
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('未知 kind：跳过并保留清单（fail-closed）', async () => {
  const state = makeState();
  try {
    const t = tomb(state, 'wf-unknown', { kind: 'template', id: 'wf-unknown', files: [join(state, 'workflows', 'x.json')], slots: [] });
    const result = await replayTombstones({ stateDir: state, trashDays: 0 });
    assert.equal(result.skipped, 1);
    assert.equal(existsSync(t), true, '不认识的 kind 不能猜着执行');
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('workflow 清单不许动 outputs（slots 只对 run 生效）', async () => {
  const state = makeState();
  try {
    const media = join(state, 'outputs', 'images', 'keep.png');
    const slotFile = join(state, 'outputs', 'images', 'keep__s1-0.png');
    writeFileSync(media, 'x', 'utf8');
    writeFileSync(slotFile, 'x', 'utf8');
    const lib = join(state, 'workflows', 'wf-mix.json');
    writeFileSync(lib, '{}', 'utf8');
    const t = tomb(state, 'wf-mix', {
      kind: 'workflow', id: 'wf-mix', files: [lib], slots: ['keep__s1-0'],
    });
    const result = await replayTombstones({ stateDir: state, trashDays: 0 });
    assert.equal(result.done, 1);
    assert.equal(existsSync(lib), false);
    assert.equal(existsSync(slotFile), true, '工作流清单里的 slots 不得触发 dropOutputs');
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('旧格式（无 kind）保持 run 语义：outputs 下的媒体照旧收尾', async () => {
  const state = makeState();
  try {
    const media = join(state, 'outputs', 'images', 'p-1__s9-0.png');
    writeFileSync(media, 'x', 'utf8');
    const t = tomb(state, 'p-1', { promptId: 'p-1', files: [media], slots: [], at: new Date().toISOString() });

    const result = await replayTombstones({ stateDir: state, trashDays: 0 });
    assert.equal(result.done, 1);
    assert.equal(existsSync(media), false);
    assert.equal(existsSync(t), false);
    const raw = JSON.parse(readFileSync(join(state, 'runs', '.tombstone', 'p-1.json'), 'utf8'));
    assert.ok(raw, '占位：清单已删，这里只是确保没有抛错');
  } catch (error) {
    // 清单已被删除时 readFileSync 会抛：这条用例只关心删除结果
    assert.match(String(error), /ENOENT/);
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
