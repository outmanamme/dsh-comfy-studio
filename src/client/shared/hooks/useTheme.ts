/**
 * 主题 hook（client.js 23-45）。
 *
 * 三个细节是刻意的，别"优化"掉：
 *   1) useState(readThemePref) 传的是函数 → React 当 lazy initializer，只在首帧读一次盘；
 *      写成 useState(readThemePref()) 会变成每帧都读 localStorage。
 *   2) updater 保持纯函数（只算下一个值），写盘放到下面的 effect 里 ——
 *      否则重复渲染/严格模式下的双调用会把偏好多推进一格。
 *   3) 监听系统主题变化时同时兼容 addEventListener 与老的 addListener（旧 WebView 只有后者）。
 */
import { useCallback, useEffect, useState } from '../react.ts';
import { THEME_KEY, THEME_ORDER, readThemePref, systemTheme } from '../theme.ts';
import type { ResolvedTheme, ThemePref } from '../theme.ts';

export type UseThemeResult = [ThemePref, ResolvedTheme, () => void];

export function useTheme(): UseThemeResult {
  const [pref, setPref] = useState<ThemePref>(readThemePref);
  const [sys, setSys] = useState<ResolvedTheme>(systemTheme);

  useEffect(() => {
    let mq: MediaQueryList | undefined;
    try {
      mq = window.matchMedia('(prefers-color-scheme: light)');
    } catch {
      return undefined;
    }
    const onChange = () => setSys(systemTheme());
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else if (mq.removeListener) mq.removeListener(onChange);
    };
  }, []);

  const cycle = useCallback(() => {
    // updater 保持纯函数：只算下一个值，写盘放到下面的 effect 里。
    setPref((cur) => THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length]);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_KEY, pref);
    } catch {
      /* 隐私模式：只是记不住 */
    }
  }, [pref]);

  return [pref, pref === 'auto' ? sys : pref, cycle];
}
