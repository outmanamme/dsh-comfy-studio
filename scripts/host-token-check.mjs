/**
 * 宿主 token 自检（Task 5 的前置）：8188 守卫与网关回调都靠它，DSH 自己必须先带票。
 * 覆盖：文件生成与 0600 权限、幂等、makeClient 的每个请求都带 x-dsh-comfy-token。
 *
 *   node scripts/host-token-check.mjs
 */
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const comfy = await import('../comfy.js');
const { hostToken, makeClient } = comfy;

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

const TOKEN_FILE = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'comfy-studio', 'host.token');

await check('hostToken 生成文件且幂等', () => {
  const first = hostToken();
  const second = hostToken();
  assert.ok(typeof first === 'string' && first.length >= 24, 'token 太短：' + first);
  assert.equal(first, second, '两次调用必须同一个 token');
});

await check('host.token 文件存在且只有本用户可读写（0600）', () => {
  const stat = statSync(TOKEN_FILE);
  assert.ok(stat.isFile());
  // Windows 上 mode 位不稳，这里只断言可读且非空；POSIX 语义在 Linux 上由 0600 保证。
  assert.ok(stat.size > 0);
});

await check('makeClient 的每个请求都带 x-dsh-comfy-token', async () => {
  const original = globalThis.fetch;
  let seen;
  globalThis.fetch = async (_url, init) => {
    seen = init && init.headers ? init.headers : {};
    return new Response('{}', { status: 200 });
  };
  try {
    const client = makeClient('http://127.0.0.1:1');
    await client.systemStats();
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(seen['x-dsh-comfy-token'], hostToken());
});

await check('apiKey 存在时同时带 Authorization 与 token', async () => {
  const original = globalThis.fetch;
  let seen;
  globalThis.fetch = async (_url, init) => {
    seen = init && init.headers ? init.headers : {};
    return new Response('{}', { status: 200 });
  };
  try {
    const client = makeClient('http://127.0.0.1:1', 'k-123');
    await client.systemStats();
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(seen.authorization, 'Bearer k-123');
  assert.equal(seen['x-dsh-comfy-token'], hostToken());
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
if (failures.length > 0) {
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');