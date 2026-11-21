// 字符串型 localStorage 设置的读写（M4-B3）。逐字迁自 client.js 2674-2691。
//
// 为什么要单起一对：readFlag 只认 '1'/'0'、readSize 只认正数，都存不下 'sizeDesc'
// 这种键值。坏值一律退回 fallback，异常一律吞掉（记不住只影响下次打开）。
//
// 落点说明：这对函数的最终家是 shared/persist.ts，但 shared 目录在 B0 已封版，
// B3 不能动它；先放在 creator 域内（CreatorPane 的 kind 筛选与草稿读取都走它），
// B4 的 Page 直接从这里取，避免出现第二份实现。B5 若搬进 shared，改 import 即可。
export function readText(key: string, fallback: any) {
  try {
    const box = typeof window === 'undefined' ? undefined : window.localStorage;
    const value = box ? box.getItem(key) : null;
    if (typeof value === 'string' && value !== '') return value;
  } catch { /* 记不住只影响下次打开，不影响本次渲染 */ }
  return fallback;
}

export function writeText(key: string, value: any) {
  try {
    const box = typeof window === 'undefined' ? undefined : window.localStorage;
    if (box) box.setItem(key, String(value));
  } catch { /* 同上 */ }
}
