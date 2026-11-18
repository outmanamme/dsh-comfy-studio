/**
 * 图库扫描自检：不连 ComfyUI，也不碰真实的 ~/.dsh/comfy-studio/outputs。
 * 夹具全部造在系统临时目录里，覆盖排序、kind 过滤、limit、坏侧车容错、
 * taskId 提取规则与 writeMeta 的原子落盘。
 *
 *   node scripts/gallery-check.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-gallery-check-' + process.pid);
console.log('临时目录：' + ROOT);

let gallery;
try {
  gallery = await import('../gallery.js');
} catch (error) {
  console.log('FAIL 无法加载 ../gallery.js：' + error.message);
  process.exit(1);
}
const { scanGallery, writeMeta } = gallery;

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

// ── 夹具 ────────────────────────────────────────────────────────────────────
const OUTPUTS = join(ROOT, 'outputs');
const IMAGES = join(OUTPUTS, 'images');
const VIDEOS = join(OUTPUTS, 'videos');
const META = join(ROOT, 'meta');
for (const dir of [IMAGES, VIDEOS, META]) mkdirSync(dir, { recursive: true });

const UUID_A = '11111111-1111-4111-8111-111111111111'; // 图像 png，有正常侧车
const UUID_B = '22222222-2222-4222-8222-222222222222'; // 图像 webp，侧车是坏 JSON
const UUID_C = '33333333-3333-4333-8333-333333333333'; // 视频 mp4，侧车缺 taskId
const UUID_D = '44444444-4444-4444-8444-444444444444'; // 视频 webm，无侧车
const UUID_E = '55555555-5555-4555-8555-555555555555'; // 图像 jpg，无侧车
const NON_UUID = 'holiday-photo'; // 图像 png，非 runner 命名，无侧车

/** mtime 越晚越靠前；用固定时间戳保证断言稳定。 */
const FIXTURES = [
  [join(IMAGES, UUID_A + '.png'), '2026-11-16T10:00:00Z'],
  [join(VIDEOS, UUID_C + '.mp4'), '2026-11-16T09:00:00Z'],
  [join(IMAGES, NON_UUID + '.png'), '2026-11-16T08:00:00Z'],
  [join(IMAGES, UUID_B + '.webp'), '2026-11-16T07:00:00Z'],
  [join(IMAGES, UUID_E + '.jpg'), '2026-11-16T06:00:00Z'],
  [join(VIDEOS, UUID_D + '.webm'), '2026-11-16T05:00:00Z'],
  [join(VIDEOS, 'README.md'), '2026-11-16T11:00:00Z'], // 非媒体，必须被忽略
  [join(IMAGES, 'notes.txt'), '2026-11-16T11:30:00Z'], // 同上，且最新：若被收进来排序断言就崩
];
for (const [file, when] of FIXTURES) {
  writeFileSync(file, 'fixture-bytes');
  const date = new Date(when);
  utimesSync(file, date, date);
}

writeFileSync(join(META, UUID_A + '.json'), JSON.stringify({
  taskId: UUID_A,
  recipe: 'qwen-turbo',
  kind: 'image',
  params: { prompt: 'a red cube on a table', width: 1024, height: 1024, seed: 12345 },
  files: [UUID_A + '.png'],
  startedAt: '2026-11-16T09:59:00Z',
  elapsed: 12.5,
}));
writeFileSync(join(META, UUID_B + '.json'), '{"taskId": "22222222-2222-4'); // 故意截断
writeFileSync(join(META, UUID_C + '.json'), JSON.stringify({
  recipe: 'h3-turbo480',
  kind: 'video',
  params: { prompt: 'slow pan', duration_seconds: 5 },
}));

const ORDER = [UUID_A, UUID_C, NON_UUID + '.png', UUID_B, UUID_E, UUID_D];

function scan(options) {
  return scanGallery({ outputsDir: OUTPUTS, metaDir: META, ...options });
}

// ── 断言 ────────────────────────────────────────────────────────────────────
check('只收 images/.png|.jpg|.webp 与 videos/.mp4|.webm，非媒体文件被忽略', () => {
  assert.equal(scan().items.length, 6);
});

check('全部条目按 mtime 倒序', () => {
  assert.deepEqual(scan().items.map((item) => item.taskId), ORDER);
});

check('最新的产物排在第一项', () => {
  assert.equal(scan().items[0].taskId, UUID_A);
});

check('mtime 是可解析的 ISO 字符串', () => {
  const item = scan().items[0];
  assert.equal(typeof item.mtime, 'string');
  assert.equal(Number.isNaN(Date.parse(item.mtime)), false);
});

check('kind=image 只返回图像（4 项）', () => {
  const items = scan({ kind: 'image' }).items;
  assert.equal(items.length, 4);
  assert.deepEqual(items.map((item) => item.kind), ['image', 'image', 'image', 'image']);
});

check('kind=video 只返回视频（2 项）', () => {
  const items = scan({ kind: 'video' }).items;
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.taskId), [UUID_C, UUID_D]);
});

check('limit 截断到最新的 N 项', () => {
  assert.deepEqual(scan({ limit: 2 }).items.map((item) => item.taskId), [UUID_A, UUID_C]);
});

check('kind 与 limit 叠加生效', () => {
  assert.deepEqual(scan({ kind: 'video', limit: 1 }).items.map((item) => item.taskId), [UUID_C]);
});

check('limit=0 返回空列表', () => {
  assert.deepEqual(scan({ limit: 0 }).items, []);
});

check('未知 kind 按不筛选处理', () => {
  assert.equal(scan({ kind: 'audio' }).items.length, 6);
});

check('损坏侧车不抛异常，meta 置 null，文件仍出现在图库里', () => {
  const item = scan().items.find((entry) => entry.taskId === UUID_B);
  assert.equal(item === undefined, false);
  assert.equal(item.meta, null);
});

check('缺 taskId 的侧车仍被读回，只是不带 taskId', () => {
  const item = scan().items.find((entry) => entry.taskId === UUID_C);
  assert.equal(item.meta.recipe, 'h3-turbo480');
  assert.deepEqual(item.meta.params, { prompt: 'slow pan', duration_seconds: 5 });
  assert.equal(item.meta.taskId, undefined);
});

check('正常侧车的 params 原样带出（尺寸/种子/提示词）', () => {
  const item = scan().items.find((entry) => entry.taskId === UUID_A);
  assert.equal(item.meta.recipe, 'qwen-turbo');
  assert.equal(item.meta.params.width, 1024);
  assert.equal(item.meta.params.seed, 12345);
});

check('无侧车的产物 meta 为 null', () => {
  assert.equal(scan().items.find((entry) => entry.taskId === UUID_E).meta, null);
});

check('uuid 命名的文件 taskId 取去掉扩展名的 stem', () => {
  const item = scan().items.find((entry) => entry.taskId === UUID_D);
  assert.equal(item.kind, 'video');
  assert.equal(item.file.endsWith(UUID_D + '.webm'), true);
});

check('非 uuid 命名的文件 taskId 保留原 basename', () => {
  const item = scan().items.find((entry) => entry.file.endsWith('holiday-photo.png'));
  assert.equal(item.taskId, 'holiday-photo.png');
});

check('图像 url 形如 /api/comfy-studio/output?id=<taskId>', () => {
  const item = scan().items.find((entry) => entry.taskId === UUID_A);
  assert.equal(item.url, '/api/comfy-studio/output?id=' + UUID_A);
});

check('视频 url 用同一个 id 形状', () => {
  const item = scan({ kind: 'video' }).items[0];
  assert.equal(item.url, '/api/comfy-studio/output?id=' + UUID_C);
});

check('file 是绝对路径且真实存在', () => {
  for (const item of scan().items) {
    assert.equal(isAbsolute(item.file), true);
    assert.equal(existsSync(item.file), true);
  }
});

check('条目字段就这七个：taskId/kind/file/url/mtime/meta/size', () => {
  const item = scan().items[0];
  assert.deepEqual(Object.keys(item).sort(), ['file', 'kind', 'meta', 'mtime', 'size', 'taskId', 'url']);
  assert.equal(typeof item.size, 'number', 'size 应是数字（来自 statSync）');
  assert.equal(item.size > 0, true, '夹具写了 fixture-bytes，size 应大于 0：' + item.size);
});

check('画布条目的 size 也带上（自扫 ComfyUI output 时同一条路径）', () => {
  const canvasRoot = join(ROOT, 'canvas-output');
  mkdirSync(join(canvasRoot, 'sub'), { recursive: true });
  const file = join(canvasRoot, 'sub', 'canvas-1.png');
  writeFileSync(file, 'canvas-bytes');
  const items = scanGallery({ outputsDir: OUTPUTS, metaDir: META, canvasDir: canvasRoot }).items;
  const canvasItem = items.find((entry) => entry.source === 'canvas');
  assert.ok(canvasItem, '画布条目没被扫出来');
  assert.equal(canvasItem.size, 12, '画布条目 size 应为 canvas-bytes 的 12 字节，实际 ' + canvasItem.size);
  rmSync(canvasRoot, { recursive: true, force: true });
});

check('outputsDir 不存在时返回空列表而不抛', () => {
  assert.deepEqual(scanGallery({ outputsDir: join(ROOT, 'nope'), metaDir: META }), { items: [] });
});

check('缺 videos 子目录时仍能扫出图像', () => {
  const only = join(ROOT, 'only-images');
  mkdirSync(join(only, 'images'), { recursive: true });
  writeFileSync(join(only, 'images', UUID_A + '.png'), 'x');
  const result = scanGallery({ outputsDir: only, metaDir: join(ROOT, 'no-meta') });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].meta, null);
});

check('metaDir 不存在时 meta 全为 null 而不抛', () => {
  const items = scanGallery({ outputsDir: OUTPUTS, metaDir: join(ROOT, 'ghost-meta') }).items;
  assert.equal(items.length, 6);
  assert.deepEqual(items.map((item) => item.meta), [null, null, null, null, null, null]);
});

// ── writeMeta ───────────────────────────────────────────────────────────────
const WRITE_META = join(ROOT, 'write-meta');
const META_PAYLOAD = {
  taskId: UUID_E,
  recipe: 'qwen-turbo',
  kind: 'image',
  params: { prompt: '海边日落', width: 768, height: 768, seed: -1 },
  files: [UUID_E + '.jpg'],
  startedAt: '2026-11-16T12:00:00Z',
  elapsed: 8,
};

check('writeMeta 返回绝对路径并真的落盘', () => {
  const file = writeMeta(WRITE_META, META_PAYLOAD);
  assert.equal(isAbsolute(file), true);
  assert.equal(file, join(WRITE_META, UUID_E + '.json'));
  assert.equal(existsSync(file), true);
});

check('writeMeta 写 2 空格缩进的 UTF-8 JSON（结尾换行，中文不转义）', () => {
  const raw = readFileSync(join(WRITE_META, UUID_E + '.json'), 'utf8');
  assert.equal(raw.startsWith('{\n  "taskId"'), true);
  assert.equal(raw.endsWith('\n'), true);
  assert.equal(raw.includes('海边日落'), true);
  assert.deepEqual(JSON.parse(raw), META_PAYLOAD);
});

check('writeMeta 用 tmp+rename，目录里不留 .tmp 残渣', () => {
  const leftovers = readdirSync(WRITE_META).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

check('writeMeta 自动创建不存在的 metaDir', () => {
  const deep = join(ROOT, 'deep', 'a', 'b');
  const file = writeMeta(deep, { ...META_PAYLOAD, taskId: 'ffffffffffffffff' });
  assert.equal(existsSync(file), true);
});

check('writeMeta 拒绝没有 taskId 的 meta（中文报错）', () => {
  assert.throws(() => writeMeta(WRITE_META, { recipe: 'x' }), /taskId/);
});

check('writeMeta 拒绝会跳出 metaDir 的 taskId', () => {
  assert.throws(() => writeMeta(WRITE_META, { ...META_PAYLOAD, taskId: '../escape' }), /taskId/);
});

check('writeMeta 写的侧车能被 scanGallery 读回（端到端串联）', () => {
  const file = writeMeta(META, { ...META_PAYLOAD, taskId: UUID_E });
  assert.equal(existsSync(file), true);
  const item = scan().items.find((entry) => entry.taskId === UUID_E);
  assert.equal(item.meta.params.prompt, '海边日落');
});

console.log('\n' + passed + ' 项通过，' + failures.length + ' 项失败');
try {
  rmSync(ROOT, { recursive: true, force: true });
} catch {
  /* 临时目录清不掉不影响结论 */
}
if (failures.length > 0) process.exit(1);
