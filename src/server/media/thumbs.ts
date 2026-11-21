/**
 * 图库缩略图流水线（M5-D1 / 方案 R7）。
 *
 * 图库原先 847MB 原图直出，首屏带宽是感知性能的头号杀手。这里把「任意媒体 → 320px webp」
 * 收敛成一条可复用流水线，供 `GET /output?id=x&w=320` 调用：
 *
 *   - resolveFfmpeg  探测 ffmpeg（显式配置 → CFS_FFMPEG → PATH → 已知目录），找不到返回 null，
 *                    绝不抛错——调用方据此回退原图。
 *   - thumbPathFor   `<stateDir>/outputs/.thumbs/<安全化的 id>.webp`。id 来自 URL，必须清洗
 *                    （路径分隔符 / .. / 非法字符 / 超长），否则就是可写的目录穿越。
 *   - ensureThumb    幂等 + 并发去重 + 超时 kill + 先写 .tmp 再 rename（失败不留半截文件）。
 *
 * 三种返回语义（调用方只做两件事：ready 就发这个文件，其余回退原图）：
 *   ready        缩略图可用（cached 表示直接复用了已有的新鲜文件）
 *   unavailable  源文件不存在 / 不是图片视频 / 没有 ffmpeg —— 不是错误，回退原图
 *   failed       真的生成失败了（ffmpeg 非零退出、超时）—— 也回退原图，但值得记日志
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, join } from 'node:path';

import { stateDir as defaultStateDir } from '../config.ts';

/** 默认缩略宽度（对齐 `/output?id=x&w=320`）。 */
export const THUMB_WIDTH_DEFAULT = 320;
/** libwebp 质量；78 是"列表页够看、体积明显低于原图"的经验值。 */
export const THUMB_QUALITY = 78;
/** 单次 ffmpeg 的默认超时；超时必须 kill，不能让 HTTP 请求挂在子进程上。 */
export const THUMB_TIMEOUT_MS_DEFAULT = 20_000;
/** 缩略图目录名（相对 outputs）。 */
export const THUMBS_DIRNAME = '.thumbs';
/** 清洗后 id 的字节上限：给 .webp 与 .<token>.tmp.webp 留出余量，远离 Windows 的 255 字节文件名上限。 */
const MAX_ID_BYTES = 180;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif', '.heic']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.mov', '.mkv', '.avi', '.mpg', '.mpeg', '.flv', '.wmv', '.ts']);

export type MediaKind = 'image' | 'video';

export interface FfmpegProbeOptions {
  /** 探测用的环境变量；默认 process.env。CFS_FFMPEG 从这里读。 */
  env?: NodeJS.ProcessEnv;
  /** `<stateDir>/bin` 的依据；默认 config 的 stateDir()。 */
  stateDir?: string;
  /** 完全覆盖"已知目录"列表；传 [] 表示不探测已知目录（测试用）。 */
  knownDirs?: string[];
  /** PATH 里的候选文件名；默认按平台（win32 带 .exe/.cmd/.bat）。 */
  names?: string[];
}

export type ThumbUnavailableReason = 'source-missing' | 'unsupported-type' | 'ffmpeg-missing';

export type EnsureThumbResult =
  | { kind: 'ready'; path: string; bytes: number; cached: boolean; width: number; generatedMs?: number }
  | { kind: 'unavailable'; reason: ThumbUnavailableReason; detail?: string }
  | { kind: 'failed'; reason: string; detail?: string };

export interface EnsureThumbOptions {
  /** 状态目录（`~/.dsh/comfy-studio`）；缩略图落在 <stateDir>/outputs/.thumbs。 */
  stateDir: string;
  /** 媒体 id（来自 URL，未经信任）。 */
  id: string;
  /** 源媒体绝对路径。 */
  sourcePath: string;
  /** 目标宽度，默认 320，夹在 [16, 4096]。 */
  width?: number;
  /** 无视已有缓存强制重生成。 */
  force?: boolean;
  /** 显式 ffmpeg 路径（配置项）；空则走探测链。 */
  ffmpeg?: string;
  /** ffmpeg 超时，默认 20s。 */
  timeoutMs?: number;
  /** 子进程环境；不传则继承 process.env。 */
  env?: NodeJS.ProcessEnv;
  /** 覆盖 ffmpeg 探测环境（测试用）；不传时若有 env 就用它。 */
  probe?: FfmpegProbeOptions;
}

/* ------------------------------------------------------------------ 路径清洗 */

const CONTROL_RE = /[\u0000-\u001f\u007f]/g;
const ILLEGAL_RE = /[\\/:*?"<>|]/g;
const DOT_RUN_RE = /\.{2,}/g;
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** 按 UTF-8 字节截断，按码点迭代，绝不切出半个字符。 */
function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out || 'thumb';
}

/**
 * 把任意 id 变成安全的单层文件名（不含扩展名）。
 *
 * 顺序很重要：先干掉控制字符与非法字符，再把连续点压成下划线（`..` 是穿越的来源，
 * 也顺手处理了 Windows 会给 '.' 结尾文件名捣乱的问题），最后按字节截断。
 */
export function sanitizeThumbId(id: string): string {
  let raw = String(id ?? '');
  raw = raw.replace(CONTROL_RE, '');
  raw = raw.replace(ILLEGAL_RE, '_');
  raw = raw.replace(DOT_RUN_RE, '_');
  raw = raw.replace(/\s+/g, ' ').trim();
  raw = raw.replace(/^[. ]+|[. ]+$/g, '');
  if (!raw) raw = 'thumb';
  if (RESERVED_RE.test(raw)) raw = '_' + raw;
  return truncateUtf8(raw, MAX_ID_BYTES);
}

/** `<stateDir>/outputs/.thumbs`。 */
export function thumbsDir(stateDir: string): string {
  return join(stateDir, 'outputs', THUMBS_DIRNAME);
}

/** 某个 id 对应的缩略图绝对路径。调用方不得绕过它拼路径。 */
export function thumbPathFor(stateDir: string, id: string): string {
  return join(thumbsDir(stateDir), sanitizeThumbId(id) + '.webp');
}

/** 按扩展名判定能不能缩略图；判不出来就是 null（→ unavailable，回退原图）。 */
export function mediaKindOf(file: string): MediaKind | null {
  const ext = extname(file).toLowerCase();
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  return null;
}

/* ------------------------------------------------------------------ ffmpeg 探测 */

function defaultNames(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg.cmd', 'ffmpeg.bat', 'ffmpeg'] : ['ffmpeg'];
}

function defaultKnownDirs(stateDir: string): string[] {
  // 第二个是历史上 douyin 插件装 ffmpeg 的位置：本机实测就在那里。
  return [join(stateDir, 'bin'), join(homedir(), '.dsh', 'comfy-studio', 'bin')];
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * ffmpeg 探测：显式配置 → CFS_FFMPEG → PATH → 已知目录。
 *
 * 任何一环给了路径但文件不存在，就继续往下一档（而不是返回一个跑不起来的路径）。
 * 全程返回 null 表示"没有 ffmpeg"，由调用方回退原图——这里不抛。
 */
export function resolveFfmpeg(explicit?: string, probe: FfmpegProbeOptions = {}): string | null {
  const env = probe.env ?? process.env;
  const platform = process.platform;
  const names = probe.names ?? defaultNames(platform);
  const knownDirs = probe.knownDirs ?? defaultKnownDirs(probe.stateDir ?? defaultStateDir());

  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  const fromEnv = env.CFS_FFMPEG?.trim();
  if (fromEnv) candidates.push(fromEnv);
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (!trimmed) continue;
    for (const name of names) candidates.push(join(trimmed, name));
  }
  for (const dir of knownDirs) {
    if (!dir) continue;
    for (const name of names) candidates.push(join(dir, name));
  }

  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/* ------------------------------------------------------------------ 子进程执行 */

interface RunOutcome {
  ok: boolean;
  code: number | null;
  stderr: string;
  timedOut: boolean;
}

const STDERR_LIMIT = 8192;

function isScriptBinary(bin: string): boolean {
  // 测试替身是 .mjs：Windows 上没有可执行位，直接 spawn 会 ENOENT/EINVAL，
  // 所以脚本类 ffmpeg 一律用当前 node 解释器带起来。
  return /\.(mjs|cjs|js)$/i.test(bin);
}

function runFfmpeg(bin: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<RunOutcome> {
  return new Promise((resolve) => {
    const command = isScriptBinary(bin) ? process.execPath : bin;
    const argv = isScriptBinary(bin) ? [bin, ...args] : args;

    let child: ChildProcess;
    try {
      child = spawn(command, argv, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env });
    } catch (error) {
      resolve({ ok: false, code: null, stderr: String(error), timedOut: false });
      return;
    }

    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    let guardTimer: NodeJS.Timeout | undefined;

    const finish = (outcome: RunOutcome): void => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (guardTimer) clearTimeout(guardTimer);
      resolve(outcome);
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length >= STDERR_LIMIT) return;
      stderr += chunk.toString('utf8').slice(0, STDERR_LIMIT - stderr.length);
    });

    child.on('error', (error: Error) => {
      finish({ ok: false, code: null, stderr: stderr || error.message, timedOut });
    });

    child.on('close', (code: number | null) => {
      finish({ ok: code === 0 && !timedOut, code, stderr, timedOut });
    });

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      killTimer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          /* 已经退出 */
        }
        // 子进程万一不理会 SIGKILL（Windows 上偶发句柄占用），也不能让请求挂住。
        guardTimer = setTimeout(() => {
          finish({ ok: false, code: null, stderr, timedOut: true });
        }, 500);
        guardTimer.unref?.();
      }, timeoutMs);
      killTimer.unref?.();
    }
  });
}

/* ------------------------------------------------------------------ 生成 */

function normalizeWidth(width?: number): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return THUMB_WIDTH_DEFAULT;
  const rounded = Math.round(width);
  if (rounded <= 0) return THUMB_WIDTH_DEFAULT;
  return Math.min(Math.max(rounded, 16), 4096);
}

function imageArgs(source: string, target: string, width: number): string[] {
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', source,
    '-vf', 'scale=' + width + ':-1',
    '-c:v', 'libwebp',
    '-quality', String(THUMB_QUALITY),
    target,
  ];
}

function firstFrameArgs(source: string, target: string): string[] {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '0', '-i', source, '-frames:v', '1', '-y', target];
}

function safeUnlink(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    /* 不存在就无所谓 */
  }
}

let tmpSeq = 0;

function tmpToken(): string {
  tmpSeq = (tmpSeq + 1) % 1_000_000;
  return process.pid + '-' + Date.now().toString(36) + '-' + tmpSeq;
}

interface GenerateInput {
  target: string;
  sourcePath: string;
  kind: MediaKind;
  width: number;
  ffmpeg: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * 真正的生成步骤。约定：所有写入都落 `*.tmp.*`，成功才 rename 到最终路径，
 * 失败/超时在 finally 里清干净——图库目录里不会出现半截 webp 被浏览器缓存。
 */
async function generate(input: GenerateInput): Promise<EnsureThumbResult> {
  const started = Date.now();
  const dir = dirname(input.target);
  const base = input.target.slice(dir.length + 1).replace(/\.webp$/i, '');
  const token = tmpToken();
  const outTmp = join(dir, base + '.' + token + '.tmp.webp');
  const frameTmp = join(dir, base + '.' + token + '.tmp.png');

  mkdirSync(dir, { recursive: true });

  try {
    if (input.kind === 'video') {
      const frame = await runFfmpeg(input.ffmpeg, firstFrameArgs(input.sourcePath, frameTmp), input.timeoutMs, input.env);
      if (!frame.ok) {
        return {
          kind: 'failed',
          reason: frame.timedOut ? 'timeout' : 'ffmpeg-exit',
          detail: 'first frame: ' + (frame.stderr.trim() || 'exit ' + frame.code),
        };
      }
      const scaled = await runFfmpeg(input.ffmpeg, imageArgs(frameTmp, outTmp, input.width), input.timeoutMs, input.env);
      if (!scaled.ok) {
        return {
          kind: 'failed',
          reason: scaled.timedOut ? 'timeout' : 'ffmpeg-exit',
          detail: 'scale: ' + (scaled.stderr.trim() || 'exit ' + scaled.code),
        };
      }
    } else {
      const run = await runFfmpeg(input.ffmpeg, imageArgs(input.sourcePath, outTmp, input.width), input.timeoutMs, input.env);
      if (!run.ok) {
        return {
          kind: 'failed',
          reason: run.timedOut ? 'timeout' : 'ffmpeg-exit',
          detail: run.stderr.trim() || 'exit ' + run.code,
        };
      }
    }

    const made = safeStat(outTmp);
    if (!made || made.size <= 0) {
      return { kind: 'failed', reason: 'empty-output', detail: 'ffmpeg 退出码为 0 但没有产物' };
    }

    // Windows 上 rename 覆盖已存在文件不稳（目标被浏览器占用时 EPERM），先删再搬。
    safeUnlink(input.target);
    renameSync(outTmp, input.target);

    const finalStat = safeStat(input.target);
    return {
      kind: 'ready',
      path: input.target,
      bytes: finalStat ? finalStat.size : made.size,
      cached: false,
      width: input.width,
      generatedMs: Date.now() - started,
    };
  } catch (error) {
    return { kind: 'failed', reason: 'spawn-error', detail: String(error) };
  } finally {
    safeUnlink(outTmp);
    safeUnlink(frameTmp);
  }
}

function safeStat(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 公共入口 */

/** 同一 id 的并发请求共享一个生成任务：3 个请求只 spawn 一次。 */
const inflight = new Map<string, Promise<EnsureThumbResult>>();

/** 测试/诊断用：当前在飞的生成数。 */
export function thumbInflightCount(): number {
  return inflight.size;
}

/** 测试用：清空在飞表（正常流程不需要调用）。 */
export function resetThumbInflight(): void {
  inflight.clear();
}

function freshThumb(target: string, sourceMtimeMs: number): { fresh: boolean; bytes: number } {
  const stat = safeStat(target);
  if (!stat || !stat.isFile() || stat.size <= 0) return { fresh: false, bytes: 0 };
  // mtime 相等也算新鲜：同一次扫描里刚生成完、秒级精度打平的时候不该反复重生成。
  return { fresh: stat.mtimeMs >= sourceMtimeMs, bytes: stat.size };
}

/**
 * 确保某条媒体有一张 `width` 宽的 webp 缩略图。
 *
 * 幂等：目标文件比源文件新就直接复用（`cached: true`），不 spawn。
 * 并发安全：同一 id 的并发调用共享一个 Promise。
 * 宽度槽位按 id 唯一（thumbPathFor 只认 id）：换了宽度就 force 重生成，或者用不同 id。
 * 绝不因 ffmpeg 不可用而抛错：那三种情况返回 `unavailable`，调用方回退原图。
 */
export async function ensureThumb(options: EnsureThumbOptions): Promise<EnsureThumbResult> {
  const target = thumbPathFor(options.stateDir, options.id);

  const sourceStat = safeStat(options.sourcePath);
  if (!sourceStat || !sourceStat.isFile()) {
    return { kind: 'unavailable', reason: 'source-missing', detail: options.sourcePath };
  }

  if (!options.force) {
    const cached = freshThumb(target, sourceStat.mtimeMs);
    if (cached.fresh) {
      return { kind: 'ready', path: target, bytes: cached.bytes, cached: true, width: normalizeWidth(options.width) };
    }
  }

  const kind = mediaKindOf(options.sourcePath);
  if (!kind) {
    return { kind: 'unavailable', reason: 'unsupported-type', detail: extname(options.sourcePath) || '(no ext)' };
  }

  const probe: FfmpegProbeOptions | undefined = options.probe ?? (options.env ? { env: options.env } : undefined);
  const ffmpeg = resolveFfmpeg(options.ffmpeg, probe);
  if (!ffmpeg) {
    return { kind: 'unavailable', reason: 'ffmpeg-missing' };
  }

  const running = inflight.get(target);
  if (running) return running;

  const task = generate({
    target,
    sourcePath: options.sourcePath,
    kind,
    width: normalizeWidth(options.width),
    ffmpeg,
    timeoutMs: typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : THUMB_TIMEOUT_MS_DEFAULT,
    env: options.env,
  })
    .catch((error: unknown): EnsureThumbResult => ({ kind: 'failed', reason: 'spawn-error', detail: String(error) }))
    .finally(() => {
      inflight.delete(target);
    });

  inflight.set(target, task);
  return task;
}
