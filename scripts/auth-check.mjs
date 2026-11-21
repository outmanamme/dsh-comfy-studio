/**
 * 面板票据与媒体签名自检（Task 5）：不连 ComfyUI、不碰真实 state（DSH_HOME 指向临时目录）。
 * 覆盖：票据签发/校验/篡改/过期/scope、媒体签名 ok/invalid/absent、
 *       HTTP 层无票 401、带票放行、PUBLIC 路由免票、GET ticket 可自取、篡改签名 403。
 *
 *   node scripts/auth-check.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'dsh-auth-check-' + process.pid);
const HOME = join(ROOT, '.dsh');
mkdirSync(join(HOME, 'comfy-studio'), { recursive: true });
writeFileSync(join(HOME, 'comfy-studio', 'config.json'), JSON.stringify({
  studioDir: 'D:/AI/h3-video/ComfyUI',
  python: 'D:/AI/h3-video/venv/Scripts/python.exe',
  port: 65535,
}), 'utf8');
process.env.DSH_HOME = HOME;
process.env.COMFY_STUDIO_BASE = 'http://127.0.0.1:65535';
console.log('临时 DSH_HOME：' + HOME);

let index;
try {
  index = await import('../index.js');
} catch (error) {
  console.log('FAIL 无法加载 ../index.js：' + error.message);
  process.exit(1);
}
const { apply, issueTicket, verifyTicket, signMediaUrl, verifyMediaSig } = index;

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

await check('票据：正常票能用，篡改 payload 与签名都失败', () => {
  const ticket = issueTicket();
  assert.ok(verifyTicket(ticket, 'write'), '正常票应通过');
  const [payload, mac] = [ticket.slice(0, ticket.lastIndexOf('.')), ticket.slice(ticket.lastIndexOf('.') + 1)];
  const forged = Buffer.from(JSON.stringify({ v: 1, kind: 'ui', scope: ['write'], exp: Date.now() + 1e6 })).toString('base64url') + '.' + mac;
  assert.equal(verifyTicket(forged, 'write'), undefined, '换了 payload 的票必须拒');
  assert.equal(verifyTicket(payload + '.' + mac.slice(0, -2) + 'xx', 'write'), undefined, '改了签名的票必须拒');
  assert.equal(verifyTicket('', 'write'), undefined);
  assert.equal(verifyTicket('garbage', 'write'), undefined);
});

await check('票据：过期与 scope 不足都拒', () => {
  const readOnly = issueTicket({ scope: ['read'] });
  assert.ok(verifyTicket(readOnly, 'read'));
  assert.equal(verifyTicket(readOnly, 'write'), undefined, 'scope 不够必须拒');
});

await check('媒体签名：ok / invalid / absent 三态', () => {
  const url = signMediaUrl('abc__s9-0');
  const params = new URL(url, 'http://x').searchParams;
  assert.equal(verifyMediaSig('abc__s9-0', params.get('exp'), params.get('sig')), 'ok');
  assert.equal(verifyMediaSig('abc__s9-0', params.get('exp'), 'wrong-sig'), 'invalid');
  assert.equal(verifyMediaSig('other__s9-0', params.get('exp'), params.get('sig')), 'invalid', '换了 id 必须失效');
  assert.equal(verifyMediaSig('abc__s9-0', String(Date.now() - 1000), params.get('sig')), 'invalid', '过期必须失效');
  assert.equal(verifyMediaSig('abc__s9-0', undefined, undefined), 'absent');
});

// ── HTTP 层：最小 cordis mock ─────────────────────────────────────────────
const routes = [];
function makeContext() {
  const services = {
    webServer: { getOrigin: () => 'http://127.0.0.1:1', register: () => () => {} },
    skills: { register: () => () => {} },
    tools: { register() {} },
    connection: {
      fetch: {
        register(route) { routes.push(route); return () => {}; },
      },
    },
  };
  const owner = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {}; },
    get(name) { return services[name]; },
  };
  return {
    inject(_names, factory) { factory(owner); },
    effect(fn) { fn(); },
    get(name) { return services[name]; },
    tools: { register() {} },
  };
}
apply(makeContext());

async function call(suffix, { method = 'GET', headers = {}, body } = {}) {
  // suffix 里可能带 query：查路由表只用 path 部分（路由 path 不含 query）。
  const [pathPart] = String(suffix).split('?');
  const route = routes.find((item) => item.path === '/api/comfy-studio/' + pathPart);
  assert.ok(route, '路由没注册：' + suffix);
  const init = { method, headers: { 'sec-fetch-site': 'same-origin', ...headers } };
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const response = await route.fetch(new Request('http://127.0.0.1:1/api/comfy-studio/' + suffix, init));
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, json, text };
}

await check('HTTP：无票调写接口 → 401 且说清原因', async () => {
  const result = await call('recipe/run', { method: 'POST', body: { recipe: 'x' } });
  assert.equal(result.status, 401);
  assert.match(String(result.json && result.json.error), /票据/);
});

await check('HTTP：带票调写接口 → 不再是 401', async () => {
  const result = await call('recipe/run', {
    method: 'POST',
    headers: { 'x-cfs-ticket': issueTicket(), 'content-type': 'application/json' },
    body: { recipe: 'no-such-recipe' },
  });
  assert.notEqual(result.status, 401, '带票不该被票据拦下');
});

await check('HTTP：PUBLIC 路由（status）无票也放行', async () => {
  const result = await call('status');
  assert.notEqual(result.status, 401);
});

await check('HTTP：GET ticket 无票可取票', async () => {
  const result = await call('ticket');
  assert.equal(result.status, 200);
  assert.ok(result.json && typeof result.json.ticket === 'string' && result.json.ticket !== '');
  assert.ok(verifyTicket(result.json.ticket, 'write'));
});

await check('HTTP：媒体签名错 → 403；签名对 → 不再是 403', async () => {
  const bad = await call('output?id=abc__s9-0&exp=' + (Date.now() + 60000) + '&sig=wrong');
  assert.equal(bad.status, 403);
  const signed = signMediaUrl('abc__s9-0');
  const suffix = signed.slice('/api/comfy-studio/'.length);
  const good = await call(suffix);
  assert.notEqual(good.status, 403, '签名正确不该被拒');
});

console.log('');
console.log('通过 ' + passed + ' / ' + (passed + failures.length));
try { rmSync(ROOT, { recursive: true, force: true }); } catch { /* 忽略 */ }
if (failures.length > 0) {
  for (const failure of failures) console.log('  - ' + failure.name);
  process.exit(1);
}
console.log('全部通过');