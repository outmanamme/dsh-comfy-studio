/**
 * ingest.js 的回归测试：外部路径图必须真的写进 LoadImage，换图必须换掉输入名，
 * 落不了地必须报错。这些断言直接对应「传了外面的图却跑了上次那张」的三条成因。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { ingestMediaParams, isLocalMediaPath, REF_SUBFOLDER } from '../../ingest.js';

/** 1×1 PNG 的魔数 + 一点填充；尾部字节用来制造「不同内容」。 */
const PNG_HEAD = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const png = (tag = 0) => Buffer.concat([PNG_HEAD, Buffer.from(`tail-${tag}`, 'utf8')]);

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ingest-'));
  const make = (name, bytes) => {
    const file = join(dir, name);
    writeFileSync(file, bytes);
    return file;
  };
  return { dir, make, done: () => rmSync(dir, { recursive: true, force: true }) };
}

function fakeClient() {
  const uploads = [];
  const client = {
    async raw(path, init) {
      const file = init.body.get('image');
      const bytes = Buffer.from(await file.arrayBuffer());
      const subfolder = init.body.get('subfolder');
      uploads.push({ path, filename: file.name, subfolder, bytes });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ name: file.name, subfolder }),
      };
    },
  };
  return { client, uploads };
}

/** H3 那种接线：消费节点的输入名就是参数名，值是 [LoadImageId, 0]。 */
function h3Graph() {
  return {
    14: {
      class_type: 'MiniMaxH3AudioConditioningT8',
      inputs: {
        'ref_images.ref_image_0': ['94', 0],
        'ref_images.ref_image_1': ['95', 0],
        'ref_images.ref_image_2': ['96', 0],
      },
    },
    94: { class_type: 'LoadImage', inputs: { image: 'selflift_ref_01.png' } },
    95: { class_type: 'LoadImage', inputs: { image: 'selflift_ref_02.png' } },
    96: { class_type: 'LoadImage', inputs: { image: 'selflift_ref_03.png' } },
  };
}

test('外部路径按节点输入名接线：写进对应的 LoadImage，旧图被顶掉', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(1));
    const b = ws.make('b.png', png(2));
    const workflow = h3Graph();
    const { client, uploads } = fakeClient();

    const result = await ingestMediaParams({
      recipe: { id: 'r', bind: {} },
      workflow,
      params: { 'ref_images.ref_image_0': a, 'ref_images.ref_image_1': b },
      client,
    });

    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].subfolder, REF_SUBFOLDER);
    assert.match(uploads[0].filename, /^dsh-ref-[0-9a-f]{16}\.png$/);
    assert.equal(workflow[94].inputs.image, `${REF_SUBFOLDER}/${uploads[0].filename}`);
    assert.equal(workflow[95].inputs.image, `${REF_SUBFOLDER}/${uploads[1].filename}`);
    // 没传的那一槽保持原样——不该被顺手改掉。
    assert.equal(workflow[96].inputs.image, 'selflift_ref_03.png');
    assert.deepEqual(result.uploaded.map((item) => item.nodeId), ['94', '95']);
  } finally {
    ws.done();
  }
});

test('换图必换名：内容不同 → 上传文件名不同（ComfyUI 缓存无从命中）', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(1));
    const b = ws.make('b.png', png(2));
    const { client, uploads } = fakeClient();

    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': a }, client });
    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': b }, client });

    assert.notEqual(uploads[0].filename, uploads[1].filename);
  } finally {
    ws.done();
  }
});

test('同一张图重跑复用同一个 input 文件（幂等，不是回退）', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(7));
    const { client, uploads } = fakeClient();
    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': a }, client });
    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': a }, client });
    assert.equal(uploads[0].filename, uploads[1].filename);
  } finally {
    ws.done();
  }
});

test('bind 键多一层前缀（ref_images.ref_image_0 → bind ref_image_0）也能命中', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(3));
    const workflow = { 137: { class_type: 'LoadImage', inputs: { image: 'old.png' } }, 136: { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {} } };
    const { client } = fakeClient();
    const result = await ingestMediaParams({
      recipe: { id: 'r', bind: { ref_image_0: '137.image' } },
      workflow,
      params: { 'ref_images.ref_image_0': a },
      client,
    });
    assert.match(workflow[137].inputs.image, /^dsh-ref\/dsh-ref-[0-9a-f]{16}\.png$/);
    assert.equal(result.uploaded[0].nodeId, '137');
  } finally {
    ws.done();
  }
});

test('没有 bind 也没有接线时按槽位序号落位', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(4));
    const workflow = {
      14: { class_type: 'X', inputs: { p0: ['94', 0], p1: ['95', 0], p2: ['96', 0] } },
      94: { class_type: 'LoadImage', inputs: { image: 'r1.png' } },
      95: { class_type: 'LoadImage', inputs: { image: 'r2.png' } },
      96: { class_type: 'LoadImage', inputs: { image: 'r3.png' } },
    };
    const { client } = fakeClient();
    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow, params: { ref_image_2: a }, client });
    assert.match(workflow[96].inputs.image, /^dsh-ref\//);
    assert.equal(workflow[94].inputs.image, 'r1.png');
  } finally {
    ws.done();
  }
});

test('路径写错直接报错，不静默退回旧图', async () => {
  const ws = workspace();
  try {
    const { client } = fakeClient();
    await assert.rejects(
      () => ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': join(ws.dir, 'missing.png') }, client }),
      /参考图不存在/,
    );
  } finally {
    ws.done();
  }
});

test('工作流没有可用 LoadImage 槽位时报错点名，而不是什么都不做', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(5));
    const { client } = fakeClient();
    await assert.rejects(
      () => ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: { 1: { class_type: 'VAELoader', inputs: {} } }, params: { ref_image_0: a }, client }),
      /没有可用的 LoadImage 槽位/,
    );
  } finally {
    ws.done();
  }
});

test('纯文件名不是本地路径：维持 ComfyUI input 内名字的旧语义', async () => {
  assert.equal(isLocalMediaPath('l00-body-L00.png'), false);
  const { client, uploads } = fakeClient();
  const workflow = h3Graph();
  const result = await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow, params: { 'ref_images.ref_image_0': 'l00-body-L00.png' }, client });
  assert.equal(uploads.length, 0);
  assert.equal(result.uploaded.length, 0);
  assert.equal(workflow[94].inputs.image, 'selflift_ref_01.png');
});
test('新上传的文件名登记进 COMBO 可选值，不再冒「不在可选项内」的假 warning', async () => {
  const ws = workspace();
  try {
    const a = ws.make('a.png', png(9));
    const rawNodes = { LoadImage: { input: { required: { image: [['selflift_ref_01.png'], {}] } } } };
    const flatNodes = { LoadImage: { input: { required: { image: { kind: 'combo', type: 'COMBO', options: ['selflift_ref_02.png'] } } } } };
    const { client } = fakeClient();

    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': a }, client, nodes: rawNodes });
    const first = rawNodes.LoadImage.input.required.image[0];
    assert.equal(first.length, 2);
    assert.match(first[1], /^dsh-ref\/dsh-ref-[0-9a-f]{16}\.png$/);

    await ingestMediaParams({ recipe: { id: 'r', bind: {} }, workflow: h3Graph(), params: { 'ref_images.ref_image_0': a }, client, nodes: flatNodes });
    const options = flatNodes.LoadImage.input.required.image.options;
    assert.equal(options.length, 2);
    assert.match(options[1], /^dsh-ref\//);
  } finally {
    ws.done();
  }
});
