/**
 * 构建管线（M1）。
 *
 * 产物：dist/server.js —— ESM bundle，内置依赖打平，schema.sql 内联为字符串，
 * 运行时不依赖插件目录下的 src/ 或任何 node_modules。
 *
 * 现在不动 package.json 的 exports：M3 才会把 "." 指向 dist/server.js。
 * 这样 M1/M2 阶段插件行为与重构前逐字一致，随时可回退。
 */
import { build } from 'esbuild';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// schema.sql 以常量形式注入产物：运行时不需要源文件路径，也不依赖 .sql loader。
const SCHEMA_SQL = readFileSync('src/server/db/schema.sql', 'utf8');

const watch = process.argv.includes('--watch');

rmSync('dist', { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  logLevel: 'info',
  // 宿主内置模块不打包；node: 前缀的由 platform:node 自动外置
  external: ['node:sqlite'],
  // Koa 及其依赖是 CJS：esbuild 内联后会用 __require shim 做动态 require，而 ESM 产物里
  // 没有 require 这个标识符，运行到 koa/lib/application.js 就会抛
  // 「Dynamic require of "node:util" is not supported」——插件加载随即失败。
  // 这里在产物顶部用 createRequire 造一个真的 require，shim 的 typeof require !== 'undefined'
  // 分支就成立，CJS 依赖里的 node: 内置引用全部能解析。不是 workaround 的 workaround：
  // 这是 ESM 里运行 CJS 的官方方式（node:module 的 createRequire）。
  banner: {
    js: "import { createRequire as __cfsCreateRequire } from 'node:module';\nconst require = __cfsCreateRequire(import.meta.url);",
  },
  define: {
    'process.env.NODE_ENV': '"production"',
    __SCHEMA_SQL__: JSON.stringify(SCHEMA_SQL),
  },
};

/**
 * client 产物（M4-B5）：dist/client.js。
 *
 * 宿主契约固定为 `window.__ModuleLoader__.load({id, factory(require)})`，而 React 必须
 * 由宿主提供（自带副本 = hooks 双实例 = 面板直接崩）。
 *
 * 做法：先用 esbuild 打成 **CJS**（不是 iife），再用包壳把它塞进 factory：
 *   - CJS 产物里的 `require("react")` 在 factory 作用域内正好解析到宿主传入的 require；
 *   - iife 做不到这一点：iife 是独立函数作用域，拿不到 factory 的参数。
 * 包壳还给 CJS 产物补齐 module/exports，并把它写出的 module.exports 交还宿主。
 *
 * 没有 entry 就先跳过：M4 分批施工期间 dist/server.js 必须一直可构建。
 */
const CLIENT_ENTRY = 'src/client/entry.ts';
const CLIENT_MODULE_ID = 'dsh-comfy-studio';

/** 纪律检查：src/client/** 不许直接 import 'react'（必须经 shared/react.ts 的 bindReact）。 */
function assertNoDirectReactImport() {
  const offenders = [];
  const walk = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, item.name);
      if (item.isDirectory()) { walk(full); continue; }
      if (!/\.(ts|tsx)$/.test(item.name)) continue;
      const text = readFileSync(full, 'utf8');
      if (/from\s+['"]react(-dom)?(\/[^'"]*)?['"]/.test(text)) offenders.push(full);
    }
  };
  walk('src/client');
  if (offenders.length > 0) {
    throw new Error(
      'src/client 下不允许直接 import react（会引入第二份 React，hooks 双实例）：\n  '
      + offenders.join('\n  ')
      + '\n改用 src/client/shared/react.ts 的 h / bindReact。',
    );
  }
}

async function buildClient() {
  if (!existsSync(CLIENT_ENTRY)) {
    console.log('[build] 跳过 client：还没到 B5（' + CLIENT_ENTRY + ' 不存在）');
    return;
  }
  assertNoDirectReactImport();
  const started = performance.now();
  const outfile = 'dist/client.bundle.cjs';
  await build({
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'chrome152',
    // 体积是方案 §3.8 的硬指标（旧 client.js 404KB → 目标 ≤180KB）。
    // 只压 client：服务端产物保留可读栈，排障时不必先 sourcemap 还原。
    minify: true,
    // 保留 sourcemap 但**不**内联注释：dist/client.js 里不留 //# sourceMappingURL，
    // 避免浏览器为一份没发布的 map 发请求（map 仍留在 dist/ 供排障）。
    sourcemap: 'external',
    logLevel: 'info',
    entryPoints: [CLIENT_ENTRY],
    outfile,
    // React 只由宿主提供；external 是双保险（正常路径根本不 import，走 factory 的 require 参数）。
    external: ['react', 'react-dom', 'react-dom/server'],
    jsx: 'transform',
    jsxFactory: 'h',
    // CSS 从 JS 模板字符串抽成独立文件后，用 text loader 在构建期读成字符串：
    // 运行时仍然只有一次 <style> 注入（与旧实现同一条路径），不额外请求 .css。
    loader: { '.css': 'text' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const bundle = readFileSync(outfile, 'utf8');
  const wrapped = [
    '/* dsh-comfy-studio client bundle — 由 build.mjs 生成，勿手改 */',
    'window.__ModuleLoader__.load({',
    "  id: '" + CLIENT_MODULE_ID + "',",
    '  factory(require) {',
    '    var module = { exports: {} };',
    '    var exports = module.exports;',
    bundle,
    '    return module.exports;',
    '  },',
    '});',
    '',
  ].join('\n');
  writeFileSync('dist/client.js', wrapped, 'utf8');
  rmSync(outfile, { force: true });
  console.log('[build] dist/client.js in ' + Math.round(performance.now() - started) + 'ms（' + Math.round(wrapped.length / 1024) + ' KB）');
}

if (watch) {
  const { context } = await import('esbuild');
  const ctx = await context({ ...common, entryPoints: ['src/server/plugin.ts'], outfile: 'dist/server.js' });
  await ctx.watch();
  console.log('[build] watching src/server/plugin.ts');
} else {
  const started = performance.now();
  await build({ ...common, entryPoints: ['src/server/plugin.ts'], outfile: 'dist/server.js' });
  console.log('[build] dist/server.js in ' + Math.round(performance.now() - started) + 'ms');
  await buildClient();
}
