/**
 * M5-D1 缩略图流水线单测（纯后端）。
 *
 * 假 ffmpeg 脚本（FAKE_FFMPEG_SOURCE）在每个用例的 %TEMP% 目录里现写现用：既避免依赖本机装没装 ffmpeg，
 * 也不会像 test/ 下的固定 fixture 那样被 `node --test` 当成测试文件扫进去。
 * 所有产物落 %TEMP%，绝不写 ~/.dsh/comfy-studio/outputs/。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  statSync,
  utimesSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';

import {
  ensureThumb,
  resolveFfmpeg,
  sanitizeThumbId,
  thumbInflightCount,
  thumbPathFor,
  thumbsDir,
} from '../../src/server/media/thumbs.ts';

/**
 * 假 ffmpeg：把 -i 指定的输入原样复制到「最后一个参数」= 输出路径。
 * 行为由环境变量注入，避免测试依赖真 ffmpeg：
 *   FAKE_FFMPEG_COUNT     每被 spawn 一次就往这个文件追加一行 JSON（out/input/argv）
 *   FAKE_FFMPEG_SLEEP_MS  先睡这么久再干活（超时 kill 用例）
 *   FAKE_FFMPEG_PARTIAL=1 写半截输出后 exit 1（"不留半截文件"用例）
 *   FAKE_FFMPEG_FAIL=1    直接 exit 1（生成失败用例）
 */
const FAKE_FFMPEG_SOURCE = [
  "import { appendFileSync, copyFileSync, existsSync, writeFileSync } from 'node:fs';",
  '',
  'const argv = process.argv.slice(2);',
  'const out = argv[argv.length - 1];',
  "const iIdx = argv.indexOf('-i');",
  'const input = iIdx >= 0 ? argv[iIdx + 1] : null;',
  '',
  'const countFile = process.env.FAKE_FFMPEG_COUNT;',
  'if (countFile) {',
  "  appendFileSync(countFile, JSON.stringify({ out, input, argv }) + '\\n', 'utf8');",
  '}',
  '',
  "const sleepMs = Number(process.env.FAKE_FFMPEG_SLEEP_MS || 0);",
  'if (sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));',
  '',
  "if (process.env.FAKE_FFMPEG_PARTIAL === '1') {",
  "  writeFileSync(out, 'half-written');",
  '  process.exit(1);',
  '}',
  "if (process.env.FAKE_FFMPEG_FAIL === '1') process.exit(1);",
  '',
  'if (!out) process.exit(2);',
  'if (input && existsSync(input)) copyFileSync(input, out);',
  "else writeFileSync(out, 'no-input');",
  'process.exit(0);',
  '',
].join('\n');

/** 本机真 ffmpeg（有就跑一次真实链路，没有就 skip）。 */
const REAL_FFMPEG = resolveFfmpeg();

function tmpRoot(tag: string): string {
  return mkdtempSync(join(tmpdir(), 'cfs-thumb-' + tag + '-'));
}

/** 把假 ffmpeg 写进这个用例自己的临时目录，返回它的路径。 */
function fakeFfmpeg(root: string): string {
  const file = join(root, 'fake-ffmpeg.mjs');
  writeFileSync(file, FAKE_FFMPEG_SOURCE, 'utf8');
  return file;
}

/** 句柄/临时文件没释放会 EPERM，重试几轮，免得把断言错误盖成删除失败。 */
function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function mkSource(root: string, name: string, bytes = 4096): string {
  const file = join(root, name);
  writeFileSync(file, Buffer.alloc(bytes, 9));
  return file;
}

/** 把源文件 mtime 拨到过去，避免"刚写盘就生成"时 target/source mtime 打平导致缓存判定不稳。 */
function ageFile(file: string, seconds: number): void {
  const t = Date.now() / 1000 + seconds;
  utimesSync(file, t, t);
}

function spawnLog(file: string): Array<{ out: string; input: string | null; argv: string[] }> {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function fakeEnv(countFile: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAKE_FFMPEG_COUNT: countFile,
    FAKE_FFMPEG_SLEEP_MS: '0',
    FAKE_FFMPEG_PARTIAL: '0',
    FAKE_FFMPEG_FAIL: '0',
  };
  for (const [k, v] of Object.entries(extra)) env[k] = v;
  return env;
}

/** 保证 resolveFfmpeg 一定找不到任何 ffmpeg 的探测环境。 */
function noFfmpegProbe(root: string): Record<string, unknown> {
  const empty = join(root, 'empty-bin');
  mkdirSync(empty, { recursive: true });
  return { env: { PATH: empty }, stateDir: join(root, 'state'), knownDirs: [] };
}

/* ------------------------------------------------------------ 路径清洗 */

test('thumbPathFor keeps every thumb inside <stateDir>/outputs/.thumbs', () => {
  const stateDir = join('C:', 'state-root');
  const wantDir = thumbsDir(stateDir);
  const evil = [
    '../escape',
    '..\\escape',
    '../../windows/system32/evil',
    'a/b',
    'a\\b',
    'C:/Windows/evil',
    '..',
    '.',
    '....',
    'x/../../y',
  ];
  for (const id of evil) {
    const target = thumbPathFor(stateDir, id);
    assert.equal(dirname(target), wantDir, 'id=' + id + ' 必须落在 .thumbs 内');
    assert.ok(!basename(target).includes('..'), 'id=' + id + ' 的 basename 不能含 ..');
    assert.ok(!/[\\/]/.test(basename(target)), 'id=' + id + ' 的 basename 不能含分隔符');
    assert.ok(target.endsWith('.webp'), 'id=' + id + ' 必须产出 .webp');
  }
});

test('thumbPathFor keeps CJK ids readable and truncates oversized ones by bytes', () => {
  const stateDir = join('C:', 'state-root');
  const cjk = thumbPathFor(stateDir, '雪山日出_00001_.png');
  assert.ok(basename(cjk).includes('雪山日出'), '中文 id 应保留，实际 ' + basename(cjk));

  const long = thumbPathFor(stateDir, '长'.repeat(400));
  const longName = basename(long);
  assert.ok(Buffer.byteLength(longName, 'utf8') <= 200, '文件名过长：' + Buffer.byteLength(longName, 'utf8') + ' 字节');
  assert.ok(longName.endsWith('.webp'));
  // 不能截出半个多字节字符
  assert.equal(Buffer.from(longName, 'utf8').toString('utf8'), longName);
});

test('sanitizeThumbId never yields an empty or dotted basename', () => {
  for (const raw of ['', '   ', '..', '.', '\u0000\u0001', '/', '\\']) {
    const safe = sanitizeThumbId(raw);
    assert.ok(safe.length > 0, JSON.stringify(raw) + ' 清洗后不能为空');
    assert.ok(!safe.includes('..'), JSON.stringify(raw) + ' 清洗后不能含 ..');
    assert.ok(!/[\\/:*?"<>|]/.test(safe), JSON.stringify(raw) + ' 清洗后不能含非法字符');
    assert.ok(!/[. ]$/.test(safe), JSON.stringify(raw) + ' 尾部不能是点或空格（Windows 会吞掉）');
  }
});

/* ------------------------------------------------------------ ffmpeg 探测 */

test('resolveFfmpeg prefers explicit -> CFS_FFMPEG -> PATH -> known dirs', () => {
  const root = tmpRoot('ff-order');
  try {
    const explicit = join(root, 'explicit.mjs');
    writeFileSync(explicit, '');
    const fromEnv = join(root, 'env-ffmpeg.mjs');
    writeFileSync(fromEnv, '');

    const probe = { env: { PATH: '', CFS_FFMPEG: fromEnv }, stateDir: join(root, 'state'), knownDirs: [] };
    assert.equal(resolveFfmpeg(explicit, probe), explicit, '显式配置优先');
    assert.equal(resolveFfmpeg(undefined, probe), fromEnv, '其次 CFS_FFMPEG');
    // 显式给了但文件不存在：继续往下一档，不返回不存在的路径
    assert.equal(resolveFfmpeg(join(root, 'nope.mjs'), probe), fromEnv);
  } finally {
    cleanup(root);
  }
});

test('resolveFfmpeg finds ffmpeg on PATH', () => {
  const root = tmpRoot('ff-path');
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    const fake = join(bin, 'fake-ffmpeg.mjs');
    writeFileSync(fake, '');
    const found = resolveFfmpeg(undefined, {
      env: { PATH: bin },
      stateDir: join(root, 'state'),
      knownDirs: [],
      names: ['fake-ffmpeg.mjs'],
    });
    assert.equal(found, fake);
  } finally {
    cleanup(root);
  }
});

test('resolveFfmpeg falls back to <stateDir>/bin', () => {
  const root = tmpRoot('ff-known');
  try {
    const bin = join(root, 'state', 'bin');
    mkdirSync(bin, { recursive: true });
    const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const fake = join(bin, name);
    writeFileSync(fake, '');
    const found = resolveFfmpeg(undefined, {
      env: { PATH: '' },
      stateDir: join(root, 'state'),
      knownDirs: [bin],
    });
    assert.equal(found, fake);
  } finally {
    cleanup(root);
  }
});

test('resolveFfmpeg returns null when nothing is found', () => {
  const root = tmpRoot('ff-none');
  try {
    assert.equal(resolveFfmpeg(undefined, noFfmpegProbe(root) as never), null);
  } finally {
    cleanup(root);
  }
});

/* ------------------------------------------------------------ 缓存 */

test('a fresh thumb is reused without spawning ffmpeg again', async () => {
  const root = tmpRoot('cache');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'src.png', 2048);
    ageFile(src, -120);

    const first = await ensureThumb({ stateDir, id: 'm1', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(first.kind, 'ready');
    if (first.kind !== 'ready') return;
    assert.equal(first.cached, false, '第一次必须是真生成');
    assert.equal(first.bytes, 2048, '假 ffmpeg 是复制，字节应与源一致');
    assert.ok(existsSync(first.path));

    const second = await ensureThumb({ stateDir, id: 'm1', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(second.kind, 'ready');
    if (second.kind !== 'ready') return;
    assert.equal(second.cached, true, '新鲜缩略图必须直接复用');
    assert.equal(spawnLog(countFile).length, 1, '命中缓存不许再 spawn');

    // 源文件变更（mtime 变新）→ 缓存失效，重新生成
    utimesSync(src, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    const third = await ensureThumb({ stateDir, id: 'm1', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(third.kind, 'ready');
    if (third.kind !== 'ready') return;
    assert.equal(third.cached, false, '源比缩略图新必须重新生成');
    assert.equal(spawnLog(countFile).length, 2);
  } finally {
    cleanup(root);
  }
});

test('force regenerates even when the cached thumb looks fresh', async () => {
  const root = tmpRoot('force');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'src.png');
    ageFile(src, -120);

    await ensureThumb({ stateDir, id: 'm-force', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(spawnLog(countFile).length, 1);

    const forced = await ensureThumb({ stateDir, id: 'm-force', sourcePath: src, force: true, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(forced.kind, 'ready');
    if (forced.kind !== 'ready') return;
    assert.equal(forced.cached, false);
    assert.equal(spawnLog(countFile).length, 2, 'force 必须重新 spawn');
  } finally {
    cleanup(root);
  }
});

/* ------------------------------------------------------------ 失败与残留 */

test('a failing ffmpeg leaves neither a thumb nor a temp file behind', async () => {
  const root = tmpRoot('partial');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'src.png');
    ageFile(src, -120);

    const result = await ensureThumb({
      stateDir,
      id: 'm-bad',
      sourcePath: src,
      ffmpeg: fake,
      env: fakeEnv(countFile, { FAKE_FFMPEG_PARTIAL: '1' }),
    });
    assert.equal(result.kind, 'failed');
    assert.equal(spawnLog(countFile).length, 1, '失败也说明 ffmpeg 被调用过');

    const target = thumbPathFor(stateDir, 'm-bad');
    assert.equal(existsSync(target), false, '失败不许留下缩略图');
    const leftovers = existsSync(thumbsDir(stateDir))
      ? readdirSync(thumbsDir(stateDir)).filter((name) => name.includes('.tmp'))
      : [];
    assert.deepEqual(leftovers, [], '失败不许留下临时文件，实际 ' + JSON.stringify(leftovers));
  } finally {
    cleanup(root);
  }
});

test('a hanging ffmpeg is killed at the timeout instead of hanging the request', async () => {
  const root = tmpRoot('timeout');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'src.png');
    ageFile(src, -120);

    const started = Date.now();
    const result = await ensureThumb({
      stateDir,
      id: 'm-slow',
      sourcePath: src,
      timeoutMs: 400,
      ffmpeg: fake,
      env: fakeEnv(countFile, { FAKE_FFMPEG_SLEEP_MS: '5000' }),
    });
    const elapsed = Date.now() - started;

    assert.equal(result.kind, 'failed');
    if (result.kind === 'failed') assert.match(result.reason, /timeout/i, 'reason 应说明超时，实际 ' + result.reason);
    assert.ok(elapsed < 3000, '超时必须真的中断子进程，实际耗时 ' + elapsed + 'ms');

    assert.equal(existsSync(thumbPathFor(stateDir, 'm-slow')), false);
    const leftovers = existsSync(thumbsDir(stateDir))
      ? readdirSync(thumbsDir(stateDir)).filter((name) => name.includes('.tmp'))
      : [];
    assert.deepEqual(leftovers, [], '超时后不许留下临时文件');
  } finally {
    cleanup(root);
  }
});

/* ------------------------------------------------------------ 并发去重 */

test('three concurrent requests for one id share a single ffmpeg spawn', async () => {
  const root = tmpRoot('dedupe');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'src.png', 1024);
    ageFile(src, -120);

    const options = { stateDir, id: 'm-race', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) };
    const pending = [ensureThumb({ ...options }), ensureThumb({ ...options }), ensureThumb({ ...options })];
    assert.equal(thumbInflightCount(), 1, '三个并发请求只应占一个在飞槽位');
    const results = await Promise.all(pending);
    assert.equal(thumbInflightCount(), 0, '完成后在飞表必须清空，否则会泄漏 Promise');

    for (const [index, result] of results.entries()) {
      assert.equal(result.kind, 'ready', '第 ' + index + ' 个并发请求应拿到 ready');
    }
    const paths = new Set(results.map((r) => (r.kind === 'ready' ? r.path : '')));
    assert.equal(paths.size, 1, '三个请求必须指向同一个文件');
    assert.equal(spawnLog(countFile).length, 1, '并发必须只 spawn 一次，实际 ' + spawnLog(countFile).length);
  } finally {
    cleanup(root);
  }
});

/* ------------------------------------------------------------ 不可用三态 */

test('missing source file is unavailable, not an error', async () => {
  const root = tmpRoot('no-source');
  try {
    const result = await ensureThumb({
      stateDir: join(root, 'state'),
      id: 'm-gone',
      sourcePath: join(root, 'not-there.png'),
      ffmpeg: fakeFfmpeg(root),
      env: fakeEnv(join(root, 'spawns.log')),
    });
    assert.equal(result.kind, 'unavailable');
    if (result.kind === 'unavailable') assert.equal(result.reason, 'source-missing');
  } finally {
    cleanup(root);
  }
});

test('a source that is neither image nor video is unavailable', async () => {
  const root = tmpRoot('bad-type');
  try {
    const src = join(root, 'notes.txt');
    writeFileSync(src, 'just text');
    const result = await ensureThumb({
      stateDir: join(root, 'state'),
      id: 'm-txt',
      sourcePath: src,
      ffmpeg: fakeFfmpeg(root),
      env: fakeEnv(join(root, 'spawns.log')),
    });
    assert.equal(result.kind, 'unavailable');
    if (result.kind === 'unavailable') assert.equal(result.reason, 'unsupported-type');
  } finally {
    cleanup(root);
  }
});

test('a missing ffmpeg binary is unavailable, not a throw', async () => {
  const root = tmpRoot('no-ffmpeg');
  try {
    const src = mkSource(root, 'src.png');
    ageFile(src, -120);
    const result = await ensureThumb({
      stateDir: join(root, 'state'),
      id: 'm-noff',
      sourcePath: src,
      env: fakeEnv(join(root, 'spawns.log')),
      probe: noFfmpegProbe(root) as never,
    });
    assert.equal(result.kind, 'unavailable');
    if (result.kind === 'unavailable') assert.equal(result.reason, 'ffmpeg-missing');
  } finally {
    cleanup(root);
  }
});

/* ------------------------------------------------------------ 视频取首帧 */

test('video sources are reduced to a first frame before being scaled', async () => {
  const root = tmpRoot('video');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'clip.mp4', 32_768);
    ageFile(src, -120);

    const result = await ensureThumb({ stateDir, id: 'm-video', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(result.kind, 'ready');
    if (result.kind !== 'ready') return;

    const calls = spawnLog(countFile);
    assert.equal(calls.length, 2, '视频必须两步：先取首帧，再缩放为 webp');
    assert.ok(calls[0].argv.includes('-frames:v'), '第一步要有 -frames:v 1，实际 ' + JSON.stringify(calls[0].argv));
    assert.equal(calls[0].argv[calls[0].argv.indexOf('-frames:v') + 1], '1');
    assert.ok(calls[0].argv.includes('-ss'), '第一步要从 0 取帧');
    assert.ok(calls[1].argv.some((a) => a.startsWith('scale=')), '第二步要缩放，实际 ' + JSON.stringify(calls[1].argv));
    assert.ok(calls[1].argv.includes('libwebp'), '第二步要输出 webp');
    assert.equal(calls[1].input, calls[0].out, '第二步的输入必须是第一步取到的首帧');
  } finally {
    cleanup(root);
  }
});

test('the default width is 320 and a custom width lands in the ffmpeg filter', async () => {
  const root = tmpRoot('width');
  try {
    const fake = fakeFfmpeg(root);
    const stateDir = join(root, 'state');
    const countFile = join(root, 'spawns.log');
    const src = mkSource(root, 'src.png');
    ageFile(src, -120);

    await ensureThumb({ stateDir, id: 'm-default', sourcePath: src, ffmpeg: fake, env: fakeEnv(countFile) });
    const [firstCall] = spawnLog(countFile);
    assert.ok(firstCall.argv.includes('scale=320:-1'), '默认宽度 320，实际 ' + JSON.stringify(firstCall.argv));

    const custom = await ensureThumb({ stateDir, id: 'm-custom', sourcePath: src, width: 640, ffmpeg: fake, env: fakeEnv(countFile) });
    assert.equal(custom.kind, 'ready');
    const calls = spawnLog(countFile);
    assert.ok(calls[1].argv.includes('scale=640:-1'), '自定义宽度要生效，实际 ' + JSON.stringify(calls[1].argv));
  } finally {
    cleanup(root);
  }
});

/* ------------------------------------------------------------ 真 ffmpeg（条件） */

test('real ffmpeg shrinks a real image into a webp thumb', { skip: REAL_FFMPEG ? false : '本机没有 ffmpeg，跳过真实链路用例' }, async () => {
  const root = tmpRoot('real');
  try {
    const stateDir = join(root, 'state');
    const src = join(root, 'real-source.png');
    const made = spawnSync(REAL_FFMPEG as string, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=1',
      '-frames:v', '1', src,
    ]);
    assert.equal(made.status, 0, '生成测试图失败：' + String(made.stderr));
    const sourceBytes = statSync(src).size;
    const started = Date.now();

    const result = await ensureThumb({ stateDir, id: 'm-real', sourcePath: src, ffmpeg: REAL_FFMPEG as string });
    const elapsed = Date.now() - started;

    assert.equal(result.kind, 'ready');
    if (result.kind !== 'ready') return;
    assert.equal(result.cached, false);
    assert.ok(result.bytes > 0, '缩略图不能是空文件');
    assert.ok(result.bytes < sourceBytes, '缩略图 ' + result.bytes + ' 应小于原图 ' + sourceBytes);
    const magic = readFileSync(result.path).subarray(0, 12).toString('latin1');
    assert.ok(magic.startsWith('RIFF') && magic.includes('WEBP'), '产物必须是 webp，头 ' + JSON.stringify(magic));
    console.log('[real] 原图 ' + sourceBytes + 'B -> 缩略图 ' + result.bytes + 'B，耗时 ' + elapsed + 'ms');
  } finally {
    cleanup(root);
  }
});
