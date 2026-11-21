/**
 * M4-B1 的聚合 barrel：graph + json-tree 两个域。
 *
 * 为什么有一层聚合：验收命令只接受一个 --src 入口
 *（node scripts/client-parity.mjs --src src/client/features/index.ts --strict），
 * 而 B1 的两个域各自有独立 barrel（域内 import 走具体文件，不走这里）。
 *
 * 后续批次不要往本文件追加导出：B2 起的域请各自建 features/<域>/index.ts，
 * 到 B5 由 entry 统一装配。多批同时改这一个文件会互相覆盖。
 */
export * from './graph/index.ts';
export * from './json-tree/index.ts';
