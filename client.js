window.__ModuleLoader__.load({id:'dsh-comfy-studio', factory(require) {
  const {createElement:h,useState,useEffect,useRef,useMemo,useCallback,memo,Component} = require('react');

  const ROW = 26, HEADER = 30, PAD = 6, DEF_W = 270, MIN_W = 210;
  // 顶栏实时进度的轮询间隔：3 秒够跟上 tqdm 的刷新，又不会把 8188 读成压力。
  const MONITOR_POLL_MS = 3000;
  const MAX_SEED = 2147483647;

  /* ---- 主题：auto（跟随系统）/ dark / light，偏好存 localStorage ---- */
  const THEME_KEY = 'cfs.theme';
  const THEME_ORDER = ['auto', 'dark', 'light'];
  function readThemePref() {
    try {
      const v = window.localStorage.getItem(THEME_KEY);
      return THEME_ORDER.indexOf(v) >= 0 ? v : 'auto';
    } catch { return 'auto'; }
  }
  function systemTheme() {
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch { return 'dark'; }
  }
  function useTheme() {
    const [pref, setPref] = useState(readThemePref);
    const [sys, setSys] = useState(systemTheme);
    useEffect(() => {
      let mq;
      try { mq = window.matchMedia('(prefers-color-scheme: light)'); } catch { return undefined; }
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
      try { window.localStorage.setItem(THEME_KEY, pref); } catch { /* 隐私模式：只是记不住 */ }
    }, [pref]);
    return [pref, pref === 'auto' ? sys : pref, cycle];
  }


  const TYPE_COLOR = {
    MODEL:'var(--cfs-type-model)', CLIP:'var(--cfs-type-clip)', VAE:'var(--cfs-type-vae)',
    CLIP_VISION:'var(--cfs-type-clip-vision)', CONDITIONING:'var(--cfs-type-conditioning)',
    LATENT:'var(--cfs-type-latent)', IMAGE:'var(--cfs-type-image)', MASK:'var(--cfs-type-mask)',
    CONTROL_NET:'var(--cfs-type-control-net)', AUDIO:'var(--cfs-type-audio)', VIDEO:'var(--cfs-type-video)',
    NOISE:'var(--cfs-type-noise)', GUIDER:'var(--cfs-type-guider)', SAMPLER:'var(--cfs-type-sampler)',
    SIGMAS:'var(--cfs-type-sigmas)',
  };

  const css = `
.cfs{
  /* ===================== design tokens · Archive Instrument =====================
     三层结构：L1 primitive（唯一出现 oklch 的地方）→ L2 semantic（暗/亮在此分叉）
     → L3 component（只引用 L2）。组件里不许写裸色值、裸 px 字号、裸圆角。 */

  /* ---- L1 primitive · ink：冷墨蓝中性阶（暗色主题的中性骨架） ---- */
  --cfs-ink-990: oklch(0.140 0.009 250);
  --cfs-ink-970: oklch(0.152 0.010 250);
  --cfs-ink-955: oklch(0.166 0.010 250);
  --cfs-ink-940: oklch(0.187 0.011 250);
  --cfs-ink-925: oklch(0.213 0.012 250);
  --cfs-ink-905: oklch(0.232 0.012 250);
  --cfs-ink-880: oklch(0.268 0.013 250);
  --cfs-ink-800: oklch(0.492 0.016 250);
  --cfs-ink-700: oklch(0.560 0.014 250);
  --cfs-ink-600: oklch(0.598 0.014 250);
  --cfs-ink-400: oklch(0.760 0.011 250);
  --cfs-ink-100: oklch(0.930 0.006 250);

  /* ---- L1 primitive · paper：暖纸阶（亮色主题的中性骨架） ---- */
  --cfs-paper-0:   oklch(0.992 0.002 90);
  --cfs-paper-20:  oklch(0.972 0.004 90);
  --cfs-paper-40:  oklch(0.955 0.005 88);
  --cfs-paper-60:  oklch(0.962 0.004 90);
  --cfs-paper-100: oklch(0.930 0.005 88);
  --cfs-paper-200: oklch(0.880 0.006 88);
  --cfs-paper-300: oklch(0.700 0.010 86);
  --cfs-paper-500: oklch(0.525 0.012 250);
  --cfs-paper-600: oklch(0.520 0.012 250);
  --cfs-paper-700: oklch(0.380 0.012 250);
  --cfs-paper-900: oklch(0.215 0.012 250);

  /* ---- L1 primitive · amber：唯一强调色 ---- */
  --cfs-amber-300: oklch(0.878 0.115 78);
  --cfs-amber-400: oklch(0.812 0.128 74);
  --cfs-amber-500: oklch(0.700 0.125 70);
  --cfs-amber-600: oklch(0.555 0.140 62);
  --cfs-amber-700: oklch(0.478 0.135 58);
  --cfs-amber-50:  oklch(0.968 0.022 82);
  --cfs-amber-950: oklch(0.238 0.045 68);
  --cfs-amber-ink: oklch(0.190 0.030 70);

  /* ---- L1 primitive · 语义色（成功绿降级为状态色，不参与文字强调） ---- */
  --cfs-green-400: oklch(0.760 0.105 165);
  --cfs-green-600: oklch(0.512 0.105 165);
  --cfs-red-50:    oklch(0.958 0.024 26);
  --cfs-red-300:   oklch(0.795 0.110 26);
  --cfs-red-500:   oklch(0.620 0.150 25);
  --cfs-red-600:   oklch(0.530 0.180 27);
  --cfs-red-950:   oklch(0.248 0.055 24);
  --cfs-warn-300:  oklch(0.858 0.093 72);
  --cfs-warn-400:  oklch(0.800 0.115 70);
  --cfs-warn-600:  oklch(0.556 0.130 60);
  --cfs-warn-50:   oklch(0.966 0.030 75);
  --cfs-warn-950:  oklch(0.256 0.045 60);

  /* ---- L2 semantic · 暗色（默认） ---- */
  --cfs-bg: var(--cfs-ink-970);
  --cfs-bg-deep: var(--cfs-ink-990);
  --cfs-surface: var(--cfs-ink-940);
  --cfs-surface-2: var(--cfs-ink-925);
  --cfs-well: var(--cfs-ink-955);
  --cfs-hover-bg: var(--cfs-ink-905);
  --cfs-border: var(--cfs-ink-880);
  --cfs-border-strong: var(--cfs-ink-800);
  --cfs-text: var(--cfs-ink-100);
  --cfs-text-soft: var(--cfs-ink-400);
  --cfs-text-dim: var(--cfs-ink-600);
  --cfs-text-faint: var(--cfs-ink-700);
  --cfs-accent: var(--cfs-amber-400);
  --cfs-accent-strong: var(--cfs-amber-300);
  --cfs-accent-dim: var(--cfs-amber-500);
  --cfs-accent-text: var(--cfs-amber-300);
  --cfs-accent-wash: var(--cfs-amber-950);
  --cfs-accent-ink: var(--cfs-amber-ink);
  --cfs-ok: var(--cfs-green-400);
  --cfs-danger: var(--cfs-red-500);
  --cfs-danger-text: var(--cfs-red-300);
  --cfs-danger-wash: var(--cfs-red-950);
  --cfs-warn: var(--cfs-warn-400);
  --cfs-warn-text: var(--cfs-warn-300);
  --cfs-warn-wash: var(--cfs-warn-950);
  --cfs-focus: var(--cfs-amber-500);
  --cfs-grid: oklch(0.245 0.013 250 / 0.55);
  --cfs-scrim: oklch(0.080 0.006 250 / 0.82);
  --cfs-shadow-1: 0 2px 8px oklch(0 0 0 / 0.38);
  --cfs-shadow-2: 0 10px 28px oklch(0 0 0 / 0.48);

  /* 媒体浮层：图片/视频上的文字永远压在深色遮罩上，因此不随主题翻转 */
  --cfs-media-bg: oklch(0.140 0.009 250 / 0.86);
  --cfs-on-media: oklch(0.945 0.006 250);
  --cfs-link-pending: var(--cfs-amber-300);

  /* ---- L3 component（只引用 L2；color-mix 让两套主题自动跟随） ---- */
  --cfs-btn-bg: color-mix(in oklab, var(--cfs-surface-2) 88%, var(--cfs-text) 12%);
  --cfs-btn-hover: color-mix(in oklab, var(--cfs-surface-2) 74%, var(--cfs-text) 26%);
  --cfs-field-bg: var(--cfs-well);
  --cfs-tab-on-bg: var(--cfs-accent-wash);

  /* ---- 尺度：字号 5 档 / 间距 4 栅格 / 圆角 1 档（数据区 0） ---- */
  --cfs-font-ui: "Noto Sans SC", "Microsoft YaHei UI", "Segoe UI Variable Text", system-ui, sans-serif;
  --cfs-font-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif;
  --cfs-font-mono: "JetBrainsMono NF", "Cascadia Mono", Consolas, "Noto Sans SC", monospace;
  --cfs-fs-1: 10px; --cfs-lh-1: 13px;
  --cfs-fs-2: 11px;
  --cfs-fs-3: 12px; --cfs-lh-3: 17px;
  --cfs-fs-4: 15px;
  --cfs-space-1: 4px; --cfs-space-2: 8px; --cfs-space-3: 12px;
  --cfs-space-4: 16px; --cfs-space-5: 24px; --cfs-space-6: 32px;
  --cfs-r: 2px; --cfs-r-flat: 0;
  /* 行高只保留两级显式档位：lh-1 用于 10px 数据面，lh-3 是根节点正文；其余组件按需自带行高 */
  /* 旧名保留为别名，历史引用自动归一 */
  --cfs-radius-1: var(--cfs-r); --cfs-radius-2: var(--cfs-r); --cfs-radius-3: var(--cfs-r);
  --cfs-motion: 120ms cubic-bezier(0.2, 0, 0, 1);

  position:relative;height:100%;min-height:0;display:flex;flex-direction:column;
  background:var(--cfs-bg);color:var(--cfs-text);
  font-family:var(--cfs-font-ui);font-size:var(--cfs-fs-3);line-height:var(--cfs-lh-3);
  font-variant-numeric:tabular-nums;color-scheme:dark;overflow:hidden}

/* ---- L2 semantic · 亮色主题：只覆盖语义层，L3 自动跟随 ---- */
.cfs[data-theme="light"]{
  color-scheme:light;
  --cfs-bg: var(--cfs-paper-20);
  --cfs-bg-deep: var(--cfs-paper-100);
  --cfs-surface: var(--cfs-paper-0);
  --cfs-surface-2: var(--cfs-paper-40);
  --cfs-well: var(--cfs-paper-60);
  --cfs-hover-bg: var(--cfs-paper-100);
  --cfs-border: var(--cfs-paper-200);
  --cfs-border-strong: var(--cfs-paper-300);
  --cfs-text: var(--cfs-paper-900);
  --cfs-text-soft: var(--cfs-paper-700);
  --cfs-text-dim: var(--cfs-paper-600);
  --cfs-text-faint: var(--cfs-paper-500);
  --cfs-accent: var(--cfs-amber-600);
  --cfs-accent-strong: var(--cfs-amber-700);
  --cfs-accent-dim: var(--cfs-amber-500);
  --cfs-accent-text: var(--cfs-amber-700);
  --cfs-accent-wash: var(--cfs-amber-50);
  --cfs-accent-ink: oklch(1 0 0);
  --cfs-ok: var(--cfs-green-600);
  --cfs-danger: var(--cfs-red-600);
  --cfs-danger-text: var(--cfs-red-600);
  --cfs-danger-wash: var(--cfs-red-50);
  --cfs-warn: var(--cfs-warn-600);
  --cfs-warn-text: var(--cfs-warn-600);
  --cfs-warn-wash: var(--cfs-warn-50);
  --cfs-focus: var(--cfs-amber-600);
  --cfs-grid: oklch(0.850 0.008 88 / 0.9);
  --cfs-scrim: oklch(0.200 0.010 250 / 0.42);
  --cfs-link-pending: var(--cfs-amber-700);
  --cfs-shadow-1: 0 2px 8px oklch(0.30 0.010 250 / 0.10);
  --cfs-shadow-2: 0 10px 24px oklch(0.30 0.010 250 / 0.16);
}
.cfs *{box-sizing:border-box}
.cfs-top{display:flex;align-items:center;gap:6px;padding:7px 10px;background:var(--cfs-surface);border-bottom:1px solid var(--cfs-border);flex:none;flex-wrap:wrap}
.cfs-dot{width:8px;height:8px;border-radius:50%;background:var(--cfs-danger);flex:none}
.cfs-dot.on{background:var(--cfs-ok);box-shadow:0 0 8px var(--cfs-ok)}
.cfs-inst{display:inline-flex;align-items:center;gap:4px}
.cfs-tag.off{opacity:.42}
.cfs-name{background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);color:var(--cfs-text);font:inherit;
  font-weight:600;padding:4px 7px;width:190px}
.cfs-btn{background:var(--cfs-btn-bg);border:1px solid var(--cfs-border-strong);color:var(--cfs-text-soft);border-radius:var(--cfs-r);padding:4px 9px;
  font:inherit;font-size:var(--cfs-fs-2);cursor:pointer;white-space:nowrap}
.cfs-btn:hover{background:var(--cfs-btn-hover);border-color:var(--cfs-border-strong);color:var(--cfs-accent-strong)}
.cfs-btn.p{background:var(--cfs-accent-strong);border-color:var(--cfs-accent-strong);color:var(--cfs-accent-ink);font-weight:700}
.cfs-btn.p:hover{background:var(--cfs-accent-strong)}
.cfs-btn.d{color:var(--cfs-danger-text);border-color:var(--cfs-danger)}
.cfs-btn[disabled]{opacity:.45;cursor:default}
.cfs-sp{flex:1}
.cfs-tag{font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);font-variant-numeric:tabular-nums}
/* 网关离线时这一格是按钮：点它拉起常驻网关（19488），点不动就等于没有自救入口。 */
.cfs-tag.cfs-gwgo{cursor:pointer;color:var(--cfs-danger);border:1px solid var(--cfs-danger);border-radius:var(--cfs-r);
  padding:1px 7px;background:transparent;font-family:inherit}
.cfs-tag.cfs-gwgo:hover:not(:disabled){background:var(--cfs-border-strong);color:var(--cfs-text)}
.cfs-tag.cfs-gwgo:disabled{opacity:.55;cursor:default}
/* 顶栏实时进度：只在有任务在跑时出现，空闲时整块不渲染（不动原布局） */
.cfs-live{display:inline-flex;align-items:center;gap:5px;flex:none;background:none;border:none;
  padding:2px 5px;border-radius:var(--cfs-r);cursor:pointer;font:inherit}
.cfs-live:hover{background:var(--cfs-btn-hover)}
.cfs-live .cfs-tag{color:var(--cfs-accent-strong)}
.cfs-main{flex:1;display:flex;min-height:0}
.cfs-left{width:228px;flex:none;border-right:1px solid var(--cfs-border);background:var(--cfs-surface-2);display:flex;flex-direction:column;min-height:0}
.cfs-right{width:290px;flex:none;border-left:1px solid var(--cfs-border);background:var(--cfs-surface-2);display:flex;flex-direction:column;min-height:0}
.cfs-h{display:flex;align-items:center;gap:6px;padding:7px 9px;font-size:var(--cfs-fs-1);letter-spacing:.09em;
  text-transform:uppercase;color:var(--cfs-text-dim);border-bottom:1px solid var(--cfs-surface-2);flex:none}
.cfs-scroll{overflow:auto;flex:1;min-height:0}
.cfs-search{margin:7px;padding:5px 7px;background:var(--cfs-field-bg);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  color:var(--cfs-text);font:inherit;font-size:var(--cfs-fs-2)}
.cfs-cat{padding:3px 9px;font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);background:var(--cfs-well);position:sticky;top:0;z-index:1}
.cfs-item{padding:4px 9px;cursor:grab;display:flex;justify-content:space-between;gap:6px;
  border-left:2px solid transparent;font-size:var(--cfs-fs-2)}
.cfs-item:hover{background:var(--cfs-surface-2);border-left-color:var(--cfs-accent-strong)}
.cfs-item span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-item i{color:var(--cfs-text-faint);font-style:normal;font-size:var(--cfs-fs-1);flex:none}
.cfs-canvas{flex:1;position:relative;overflow:hidden;background-color:var(--cfs-bg-deep);
  background-image:radial-gradient(circle,var(--cfs-grid) 1px,transparent 1px);cursor:grab}
.cfs-canvas.panning{cursor:grabbing}
.cfs-world{position:absolute;left:0;top:0;transform-origin:0 0}
.cfs-marquee{position:absolute;border:1px solid var(--cfs-accent-strong);background:color-mix(in oklab, var(--cfs-accent) 12%, transparent);pointer-events:none;border-radius:var(--cfs-r)}
.cfs-links{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.cfs-node{position:absolute;background:var(--cfs-surface);border:1px solid var(--cfs-border);border-radius:var(--cfs-r-flat);
  box-shadow:var(--cfs-shadow-1);user-select:none}
.cfs-node.sel{border-color:var(--cfs-accent-strong);box-shadow:0 0 0 1px var(--cfs-accent-strong),var(--cfs-shadow-2)}
.cfs-node.miss{border-color:var(--cfs-warn)}
/* 运行中的节点：外框发光 + 顶部进度；完成的节点在下方挂产物缩略图 */
.cfs-node.running{border-color:var(--cfs-accent-strong);
  box-shadow:0 0 0 1px var(--cfs-accent-strong),0 0 18px color-mix(in oklab, var(--cfs-accent) 45%, transparent),var(--cfs-shadow-2)}
.cfs-nrun{position:absolute;left:0;right:0;top:0;height:3px;border-radius:var(--cfs-r) var(--cfs-r) 0 0;
  background:var(--cfs-surface-2);overflow:hidden;z-index:2}
.cfs-nrun i{display:block;height:100%;background:var(--cfs-accent-strong);transition:width .35s linear}
.cfs-nout{position:absolute;right:0;top:calc(100% + 4px);display:flex;gap:4px;flex-wrap:wrap;
  justify-content:flex-end;max-width:288px;z-index:2}
.cfs-nout img,.cfs-nout video{width:64px;height:64px;object-fit:cover;border-radius:var(--cfs-r);
  border:1px solid var(--cfs-border-strong);background:var(--cfs-bg-deep);display:block;
  box-shadow:0 4px 14px rgba(0,0,0,.65);cursor:zoom-in;transition:transform .12s ease,border-color .12s ease}
.cfs-nout img:hover,.cfs-nout video:hover{transform:scale(1.25);transform-origin:right top;
  border-color:var(--cfs-accent-strong);z-index:3}
/* 槽位级媒体预览：凡是有 IMAGE/VIDEO 输入输出的节点，行内直接看得到图 / 视频首帧。 */
.cfs-mchip{position:relative;flex:none;width:24px;height:18px;border-radius:var(--cfs-r);overflow:hidden;
  border:1px solid var(--cfs-border-strong);background:var(--cfs-bg-deep);cursor:zoom-in;
  transition:border-color .12s ease,transform .12s ease}
.cfs-mchip img,.cfs-mchip video{width:100%;height:100%;object-fit:cover;display:block}
.cfs-mchip:hover{border-color:var(--cfs-accent-strong);transform:scale(1.35);z-index:4}
/* 视频：不给 controls，用一个 ▶ 角标说明「点开才播」。 */
.cfs-mchip.v::after{content:'▶';position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);
  font-size:var(--cfs-fs-1);line-height:1;color:var(--cfs-on-media);text-shadow:0 1px 3px rgba(0,0,0,.9);pointer-events:none}
/* 缩略图没加载出来：留个可点的占位，别让预览入口凭空消失。 */
.cfs-mchip.off{display:flex;align-items:center;justify-content:center;font-size:var(--cfs-fs-1);
  color:var(--cfs-text-faint);border-style:dashed;cursor:pointer}
.cfs-head{height:30px;display:flex;align-items:center;gap:6px;padding:0 8px;background:var(--cfs-surface-2);
  border-radius:var(--cfs-r) var(--cfs-r) 0 0;cursor:grab;font-size:var(--cfs-fs-2);font-weight:700;letter-spacing:.02em}
.cfs-head .t{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-head .c{font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);font-weight:400;flex:none;max-width:96px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-head input{background:var(--cfs-well);border:1px solid var(--cfs-border-strong);border-radius:var(--cfs-r);color:var(--cfs-text);
  font:inherit;width:100%;padding:1px 4px}
.cfs-rows{position:relative}
.cfs-row{display:flex;align-items:center;gap:6px;padding:0 8px;position:relative;min-height:26px}
.cfs-port{position:absolute;width:10px;height:10px;border-radius:50%;background:var(--cfs-border-strong);
  border:1px solid var(--cfs-bg-deep);cursor:crosshair;z-index:2}
.cfs-port:hover{transform:scale(1.35)}
.cfs-port.in{left:-5px}
.cfs-port.out{right:-5px}
.cfs-port.on{box-shadow:0 0 6px color-mix(in oklab, var(--cfs-accent) 70%, transparent)}
.cfs-iname{font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);flex:none;max-width:80px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-iname.req::after{content:"*";color:var(--cfs-danger-text)}
.cfs-row .fill{flex:1;min-width:0;display:flex;align-items:center;gap:3px}
.cfs-input{flex:1;min-width:0;background:var(--cfs-well);border:1px solid var(--cfs-border-strong);border-radius:var(--cfs-r);
  color:var(--cfs-text);font:inherit;font-size:var(--cfs-fs-1);padding:2px 5px}
.cfs-input:focus{outline:1px solid var(--cfs-focus);border-color:var(--cfs-focus)}
.cfs-textarea{height:58px;resize:none;line-height:1.35;font-family:var(--cfs-font-mono)}
.cfs-mini{background:var(--cfs-btn-bg);border:1px solid var(--cfs-border);color:var(--cfs-text-soft);border-radius:var(--cfs-r);
  width:20px;height:19px;font-size:var(--cfs-fs-1);cursor:pointer;padding:0;flex:none}
.cfs-mini:hover{background:var(--cfs-btn-hover);color:var(--cfs-text)}
.cfs-linktag{flex:1;display:flex;align-items:center;gap:4px;font-size:var(--cfs-fs-1);color:var(--cfs-accent-strong);
  background:var(--cfs-accent-wash);border:1px dashed var(--cfs-accent-dim);border-radius:var(--cfs-r);padding:1px 5px;min-width:0}
.cfs-linktag b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-linktag button{margin-left:auto;background:none;border:none;color:var(--cfs-accent-dim);cursor:pointer;
  font-size:var(--cfs-fs-1);padding:0 1px}
.cfs-need{flex:1;font-size:var(--cfs-fs-1);color:var(--cfs-warn-text);background:var(--cfs-warn-wash);border:1px solid var(--cfs-warn);
  border-radius:var(--cfs-r);padding:1px 5px;text-align:center}
.cfs-oname{flex:1;font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);text-align:right;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-resize{position:absolute;right:0;bottom:0;width:12px;height:12px;cursor:nwse-resize;
  background:linear-gradient(135deg,transparent 50%,var(--cfs-border-strong) 50%);border-radius:0 0 var(--cfs-r) 0}
.cfs-insp{padding:9px;display:flex;flex-direction:column;gap:8px}
.cfs-field{display:flex;flex-direction:column;gap:3px}
/* ---- json 级联树（JsonTree）：树状往下延，每层自带加/删 ---- */
.cfs-jt{display:flex;flex-direction:column;gap:3px;min-width:0;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r);background:var(--cfs-well);padding:4px 5px}
.cfs-jt.compact{padding:2px 3px;border-radius:var(--cfs-r)}
.cfs-jthead{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:var(--cfs-fs-1);
  color:var(--cfs-text-dim);border-bottom:1px solid var(--cfs-border);padding-bottom:2px}
.cfs-jttitle{color:var(--cfs-text-soft);font-variant-numeric:tabular-nums}
.cfs-jtmodes{margin-inline-start:auto;display:flex;gap:2px}
.cfs-jtmode{background:var(--cfs-btn-bg);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);color:var(--cfs-text-soft);
  font:inherit;font-size:var(--cfs-fs-1);line-height:1.5;padding:0 5px;cursor:pointer}
.cfs-jtmode:hover{background:var(--cfs-btn-hover);color:var(--cfs-text);border-color:var(--cfs-border-strong)}
.cfs-jtmode:focus-visible{outline:1px solid var(--cfs-accent-strong);outline-offset:1px}
.cfs-jtmode.on{background:var(--cfs-accent-wash);border-color:var(--cfs-accent-strong);color:var(--cfs-accent-strong)}
.cfs-jtbody{display:flex;flex-direction:column;gap:1px;max-height:320px;overflow:auto}
.cfs-jtgroup{min-width:0}
.cfs-jtrow{display:flex;align-items:center;gap:3px;min-width:0;padding-block:1px;border-radius:var(--cfs-r)}
.cfs-jtrow:hover{background:var(--cfs-hover-bg)}
.cfs-jtrow:focus-within{background:var(--cfs-hover-bg);box-shadow:inset 0 0 0 1px var(--cfs-focus)}
.cfs-jtcaret{width:13px;height:13px;flex:none;background:none;border:none;color:var(--cfs-text-dim);
  cursor:pointer;padding:0;font-size:var(--cfs-fs-1);line-height:1;border-radius:var(--cfs-r)}
.cfs-jtcaret:hover{color:var(--cfs-accent-strong)}
.cfs-jtcaret:focus-visible{outline:1px solid var(--cfs-accent-strong)}
.cfs-jtgutter{flex:none;width:13px}
.cfs-jtkey{flex:none;width:86px;min-width:40px;background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  color:var(--cfs-text-soft);font:inherit;font-size:var(--cfs-fs-1);padding:1px 4px}
.cfs-jtkey:focus-visible{outline:1px solid var(--cfs-focus);border-color:var(--cfs-focus)}
.cfs-jtidx{flex:none;min-width:24px;text-align:right;color:var(--cfs-text-faint);font-size:var(--cfs-fs-1);
  font-variant-numeric:tabular-nums}
.cfs-jttype{flex:none;background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);color:var(--cfs-text-soft);
  font:inherit;font-size:var(--cfs-fs-1);padding:0 1px;cursor:pointer}
.cfs-jttype:focus-visible{outline:1px solid var(--cfs-focus)}
.cfs-jtval{flex:1;min-width:0;background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);color:var(--cfs-text);
  font:inherit;font-size:var(--cfs-fs-1);padding:1px 5px}
.cfs-jtval:focus-visible{outline:1px solid var(--cfs-focus);border-color:var(--cfs-focus)}
.cfs-jtsum{flex:1;min-width:0;color:var(--cfs-text-dim);font-size:var(--cfs-fs-1);font-variant-numeric:tabular-nums;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-jtnull{flex:1;color:var(--cfs-text-faint);font-size:var(--cfs-fs-1);font-style:italic}
.cfs-jtact{flex:none;display:flex;gap:1px;opacity:.5}
.cfs-jtrow:hover .cfs-jtact,.cfs-jtrow:focus-within .cfs-jtact{opacity:1}
.cfs-jtbtn{width:16px;height:16px;flex:none;background:var(--cfs-btn-bg);border:1px solid var(--cfs-border);color:var(--cfs-text-soft);
  border-radius:var(--cfs-r);font:inherit;font-size:var(--cfs-fs-1);line-height:1;padding:0;cursor:pointer}
.cfs-jtbtn:hover{background:var(--cfs-btn-hover);color:var(--cfs-text)}
.cfs-jtbtn:focus-visible{outline:1px solid var(--cfs-accent-strong)}
.cfs-jtbtn.del:hover{background:var(--cfs-danger-wash);border-color:var(--cfs-danger);color:var(--cfs-danger-text)}
.cfs-jtempty{color:var(--cfs-text-faint);font-size:var(--cfs-fs-1);padding-inline-start:13px}
.cfs-jterr{color:var(--cfs-danger-text);font-size:var(--cfs-fs-1);overflow-wrap:anywhere;padding-inline-start:13px}
.cfs-jtraw{width:100%;min-height:88px;resize:vertical;background:var(--cfs-well);border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r);color:var(--cfs-text);font-family:var(--cfs-font-mono);font-size:var(--cfs-fs-1);
  line-height:1.4;padding:4px 6px}
.cfs-jtraw:focus-visible{outline:1px solid var(--cfs-focus);border-color:var(--cfs-focus)}
@media (prefers-reduced-motion:reduce){.cfs-jt *{transition:none}}
.cfs-label{font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);display:flex;justify-content:space-between;gap:6px;align-items:center}
.cfs-label b{color:var(--cfs-text-soft);font-weight:600;font-size:var(--cfs-fs-1)}
.cfs-label i{font-style:normal;color:var(--cfs-text-faint);font-size:var(--cfs-fs-1)}
.cfs-bignum{background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);color:var(--cfs-text);
  font:inherit;font-size:var(--cfs-fs-2);padding:3px 6px;width:100%}
.cfs-bottom{height:180px;flex:none;border-top:1px solid var(--cfs-border);background:var(--cfs-well);
  display:flex;flex-direction:column;min-height:0}
.cfs-bottom.closed{height:auto}
.cfs-hsplit{height:5px;flex:none;cursor:row-resize;background:transparent;z-index:4}
.cfs-hsplit:hover{background:var(--cfs-accent-dim)}
.cfs-tabs{display:flex;gap:2px;padding:5px 8px 0;flex:none;align-items:center}
.cfs-tab{padding:4px 10px;font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);background:none;border:1px solid transparent;
  border-radius:var(--cfs-r) var(--cfs-r) 0 0;cursor:pointer;font-family:inherit}
.cfs-tab.on{color:var(--cfs-accent);background:var(--cfs-tab-on-bg);border-color:var(--cfs-border);border-bottom-color:transparent}
.cfs-body{flex:1;overflow:auto;padding:6px 9px;display:flex;gap:10px;align-items:flex-start;
  align-content:flex-start;flex-wrap:wrap}
.cfs-job{display:flex;gap:8px;align-items:center;padding:3px 8px;background:var(--cfs-surface);
  border:1px solid var(--cfs-border);border-radius:var(--cfs-r);font-size:var(--cfs-fs-1)}
.cfs-job b{color:var(--cfs-accent-strong);font-weight:600}
/* 队列：每条任务一块，进度跟着自己那条走（不再挂在顶栏） */
.cfs-qhead{display:flex;align-items:center;gap:8px;width:100%;flex-wrap:wrap;padding:0 2px 4px}
.cfs-qgroup{width:100%;font-size:var(--cfs-fs-1);letter-spacing:.08em;text-transform:uppercase;
  color:var(--cfs-text-faint);padding:4px 2px 1px}
/* 配方类型筛选：一份清单，图像/视频只是过滤条件 */
.cfs-kfilter{display:flex;gap:4px;padding:0 7px 5px;flex-wrap:wrap;flex:none}
/* 配方的渲染器切换：同一条数据，两种呈现 */
.cfs-rview{display:flex;align-items:center;gap:5px;padding:4px 9px;flex:none;
  border-bottom:1px solid var(--cfs-surface-2);flex-wrap:wrap}
.cfs-rgraph{display:flex;flex-direction:column;gap:5px;width:100%}
/* 工作流 → 配方 两级 */
.cfs-wgroup{width:100%;display:flex;flex-direction:column;gap:3px;padding:4px 6px;
  border:1px solid var(--cfs-border);border-radius:var(--cfs-r);background:var(--cfs-surface-2)}
.cfs-whead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.cfs-wtitle{color:var(--cfs-accent-strong);font-weight:600;font-size:var(--cfs-fs-2)}
.cfs-wchild{margin-left:14px;width:calc(100% - 14px)}
.cfs-qhint{flex:1 1 240px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--cfs-text-faint)}
.cfs-qrow{width:100%;display:flex;flex-direction:column;gap:4px;padding:6px 9px;
  background:var(--cfs-surface-2);border:1px solid var(--cfs-border);border-radius:var(--cfs-r)}
.cfs-qrow.running{border-color:var(--cfs-border-strong);background:var(--cfs-surface-2)}
.cfs-qline1{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.cfs-qnum{color:var(--cfs-text-faint);font-variant-numeric:tabular-nums}
.cfs-qname{color:var(--cfs-accent-strong);font-weight:600;max-width:40%;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-qname.dim{color:var(--cfs-text-faint);font-weight:400}
.cfs-qbits{color:var(--cfs-text-dim);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-qline2{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cfs-qbar{flex:1 1 200px;min-width:120px;height:5px;border-radius:var(--cfs-r);background:var(--cfs-surface-2);overflow:hidden}
.cfs-qbar i{display:block;height:100%;background:var(--cfs-accent);transition:width .35s linear}
.cfs-qbar.idle i{width:100%;background:repeating-linear-gradient(90deg,var(--cfs-border-strong) 0 6px,var(--cfs-border) 6px 12px)}
.cfs-qprog{color:var(--cfs-accent-strong);font-variant-numeric:tabular-nums;font-weight:600}
.cfs-qtext{color:var(--cfs-text-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-qfoot{display:flex;gap:12px;flex-wrap:wrap}
/* 渲染兜底：面板崩了也不把 main slot 打成白屏 */
.cfs-crash{padding:18px;align-items:flex-start;justify-content:flex-start}
.cfs-crashbox{display:flex;flex-direction:column;gap:7px;max-width:620px;padding:14px;
  border:1px solid var(--cfs-warn);border-radius:var(--cfs-r);background:var(--cfs-surface-2)}
.cfs-crashbox b{color:var(--cfs-warn)}
.cfs-crashmsg{font-family:var(--cfs-font-mono);font-size:var(--cfs-fs-2);color:var(--cfs-text-soft);
  word-break:break-word;white-space:pre-wrap;max-height:30vh;overflow:auto}
.cfs-thumb{max-width:min(360px,100%);max-height:260px;border-radius:var(--cfs-r);border:1px solid var(--cfs-border-strong);display:block}
/* 视频按宽高比给足宽度：框太小的时候，原生 controls 会占掉大半个画面 */
.cfs-vid{width:min(560px,100%);height:auto;min-width:280px;border-radius:var(--cfs-r);background:var(--cfs-bg-deep)}
.cfs-toast{position:absolute;left:50%;bottom:var(--cfs-space-5);transform:translateX(-50%);background:var(--cfs-surface-2);
  border:1px solid var(--cfs-accent-dim);color:var(--cfs-accent-text);padding:7px 14px;border-radius:var(--cfs-r);font-size:var(--cfs-fs-2);
  box-shadow:0 8px 24px rgba(0,0,0,.6);max-width:min(70%,640px);z-index:20;white-space:pre-wrap;
  display:flex;align-items:center;gap:8px}
/* 删除后的撤销按钮：小、贴右、不抢文案 */
.cfs-toast .cfs-btn{flex:none;padding:2px 8px;font-size:var(--cfs-fs-1);border-radius:var(--cfs-r)}
.cfs-toast.undo{border-color:var(--cfs-accent-strong)}
.cfs-toast.err{border-color:var(--cfs-danger);color:var(--cfs-danger-text);background:var(--cfs-danger-wash)}
.cfs-empty{padding:14px;text-align:center;color:var(--cfs-text-faint);font-size:var(--cfs-fs-2);line-height:1.6}
.cfs-zoom{position:absolute;right:10px;bottom:10px;display:flex;gap:4px;z-index:5}
.cfs-hint{position:absolute;left:12px;top:10px;font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);z-index:3;
  pointer-events:none;line-height:1.6}
.cfs-mode{display:inline-flex;gap:2px;padding:2px;background:var(--cfs-well);border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r);flex:none}
.cfs-mode button{background:none;border:none;color:var(--cfs-text-dim);font:inherit;font-size:var(--cfs-fs-2);
  padding:3px 10px;border-radius:var(--cfs-r);cursor:pointer;font-family:inherit}
.cfs-mode button:hover{color:var(--cfs-accent-strong)}
.cfs-mode button.on{background:var(--cfs-accent-wash);color:var(--cfs-accent);font-weight:600}
.cfs-creator{flex:1;display:flex;min-height:0}
.cfs-rlist{width:220px;flex:none;border-right:1px solid var(--cfs-border);background:var(--cfs-surface-2);
  display:flex;flex-direction:column;min-height:0;position:relative}
.cfs-vsplit{position:absolute;top:0;right:-3px;width:6px;height:100%;z-index:4;cursor:col-resize;
  background:transparent}
.cfs-vsplit:hover{background:var(--cfs-accent-dim)}
.cfs-item.on{background:var(--cfs-accent-wash);border-left-color:var(--cfs-accent-strong);color:var(--cfs-accent-text);font-weight:600}
.cfs-rform{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.cfs-rbody{flex:1;overflow:auto;min-height:0;padding:10px 12px;display:flex;flex-direction:column;gap:9px}
.cfs-rfoot{border-top:1px solid var(--cfs-surface-2);padding:8px 12px;display:flex;align-items:center;
  gap:8px;flex:none}
.cfs-rhint{font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);line-height:1.5}
.cfs-rcheck{display:flex;align-items:center;gap:6px;cursor:pointer}
.cfs-lorabox{max-height:152px;overflow:auto;border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  background:var(--cfs-well);padding:3px}
.cfs-lorarow{display:flex;align-items:center;gap:6px;padding:1px 4px;font-size:var(--cfs-fs-1);
  color:var(--cfs-text-soft);cursor:pointer;border-radius:var(--cfs-r)}
.cfs-lorarow:hover{background:var(--cfs-hover-bg)}
.cfs-lorarow b{font-weight:400;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap}
.cfs-lorarow input[type=range]{flex:1;min-width:0;height:13px;accent-color:var(--cfs-accent-strong);cursor:pointer}
.cfs-lorapick{display:flex;align-items:center;gap:5px}
.cfs-drop{border:1px dashed var(--cfs-accent-dim);border-radius:var(--cfs-r);padding:7px 8px;text-align:center;
  font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);cursor:pointer;background:var(--cfs-well);line-height:1.5}
.cfs-drop:hover{border-color:var(--cfs-focus);color:var(--cfs-text-soft)}
.cfs-drop.on{border-color:var(--cfs-accent-strong);background:var(--cfs-accent-wash);color:var(--cfs-accent)}
.cfs-thumbs{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.cfs-thumbw{position:relative;width:54px;height:54px;border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  overflow:hidden;background:var(--cfs-well);flex:none}
.cfs-thumbw img{width:100%;height:100%;object-fit:cover;display:block}
.cfs-thumbw button{position:absolute;right:0;top:0;width:15px;height:15px;border:none;padding:0;
  border-radius:0 0 0 var(--cfs-r);background:var(--cfs-media-bg);color:var(--cfs-danger-text);cursor:pointer;
  font-size:var(--cfs-fs-1);line-height:1}
.cfs-warn{color:var(--cfs-warn)}
/* 网格用 auto-fill：无论面板多宽都排成整齐的正方格，不再靠 flex-wrap 挤成一条 */
.cfs-ggrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:8px;width:100%}
/* 格子是 <button>：键盘可聚焦、Enter/Space 打开（不是 div+onClick）。
   content-visibility 让屏外格子跳过绘制，几百条时滚动不掉帧；
   contain-intrinsic-size 提供占位高度，滚动条不会来回跳。 */
.cfs-gitem{position:relative;cursor:pointer;border:1px solid var(--cfs-border-strong);border-radius:var(--cfs-r);
  overflow:hidden;background:var(--cfs-well);line-height:1.2;aspect-ratio:1;
  content-visibility:auto;contain-intrinsic-size:auto 148px;
  transition:border-color .12s ease,transform .12s ease,box-shadow .12s ease}
.cfs-gitem:hover{border-color:var(--cfs-text-dim);transform:translateY(-1px)}
.cfs-gitem:active{transform:translateY(0) scale(.988)}
/* 整格的打开动作是一个铺满的 <button>：焦点环画在格子边框上，视觉与整格一致。 */
.cfs-gopen{display:block;width:100%;height:100%;padding:0;margin:0;border:0;background:transparent;
  color:inherit;font:inherit;line-height:0;text-align:left;cursor:pointer;appearance:none}
.cfs-gopen:focus-visible{outline:none}
.cfs-gitem:focus-within{border-color:var(--cfs-accent-strong);box-shadow:0 0 0 1px var(--cfs-accent-strong)}
.cfs-gitem.on{border-color:var(--cfs-accent-strong);box-shadow:0 0 0 1px var(--cfs-accent-strong)}
.cfs-gthumb{width:100%;height:100%;object-fit:cover;display:block;background:var(--cfs-well)}
.cfs-drawer{width:100%;display:flex;align-items:center;gap:6px;text-align:left;background:var(--cfs-surface-2);
  border:1px solid var(--cfs-border);border-radius:var(--cfs-r);padding:5px 9px;color:var(--cfs-text-soft);font:inherit;
  font-size:var(--cfs-fs-2);cursor:pointer}
.cfs-drawer:hover{background:var(--cfs-hover-bg);color:var(--cfs-accent-text)}
.cfs-gsearch{margin:0;width:196px;flex:none}
.cfs-gtools{width:100%;display:flex;flex-direction:column;gap:6px}
.cfs-grow{display:flex;gap:6px;align-items:center;flex-wrap:wrap;width:100%}
.cfs-gtaglbl{font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);letter-spacing:.4px;margin-left:2px}
/* 主行：类型分段控件（一个整体，不散成一堆按钮） */
.cfs-gseg{display:inline-flex;flex:none;border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  overflow:hidden;background:var(--cfs-well)}
.cfs-gseg button{border:none;background:transparent;color:var(--cfs-text-soft);font:inherit;
  font-size:var(--cfs-fs-1);padding:3px 10px;cursor:pointer;line-height:16px}
.cfs-gseg button + button{border-left:1px solid var(--cfs-border)}
.cfs-gseg button:hover{background:var(--cfs-surface-2);color:var(--cfs-text)}
.cfs-gseg button.on{background:var(--cfs-accent-strong);color:var(--cfs-accent-ink);font-weight:600}
/* 低频筛选抽屉：只在点开时出现，带一层底色与主行分开 */
.cfs-gfilters{width:100%;display:flex;gap:6px;align-items:center;flex-wrap:wrap;
  padding:6px 8px;background:var(--cfs-surface-2);border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r)}
.cfs-gsep{width:1px;height:16px;background:var(--cfs-border);flex:none;margin:0 2px}
.cfs-gn{margin-left:4px;font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);font-variant-numeric:tabular-nums}
.cfs-btn:disabled{opacity:.38;cursor:not-allowed}
.cfs-gemptyhint{font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);margin-top:2px}
.cfs-select{font:inherit;font-size:var(--cfs-fs-1);padding:3px 6px;border-radius:var(--cfs-r);
  border:1px solid var(--cfs-border);background:var(--cfs-well);color:var(--cfs-text-soft);cursor:pointer}
.cfs-select:hover{color:var(--cfs-text)}
.cfs-gpanel{width:100%;border-top:1px solid var(--cfs-surface-2);padding-top:6px;display:flex;
  flex-direction:column;gap:6px}
.cfs-glabelrow{display:flex;align-items:center;gap:8px;width:100%}
.cfs-glabeltxt{flex:1;min-width:0}
.cfs-gpv{width:100%;height:150px;object-fit:contain;background:var(--cfs-well);
  border:1px solid var(--cfs-border);border-radius:var(--cfs-r);display:block}
.cfs-params{margin:0;padding:6px 8px;background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  font-family:var(--cfs-font-mono);font-size:var(--cfs-fs-1);color:var(--cfs-text-soft);white-space:pre-wrap;
  max-height:104px;overflow:auto;line-height:1.45}
/* Task 10：任务记录的缩略图 / 记录块 / 丢失详情的说明；图库里的「画布」角标。 */
.cfs-jthumb{width:26px;height:26px;flex:none;border-radius:var(--cfs-r);border:1px solid var(--cfs-border-strong);
  object-fit:cover;background:var(--cfs-well);display:block}
.cfs-jrec{display:flex;gap:8px;align-items:flex-start;padding:6px 8px;background:var(--cfs-surface-2);
  border:1px solid var(--cfs-border);border-radius:var(--cfs-r);font-size:var(--cfs-fs-1);color:var(--cfs-text-soft);line-height:1.7;
  max-width:100%}
.cfs-jrec .cfs-jthumb{width:64px;height:64px}
.cfs-jrec b{color:var(--cfs-accent-strong);font-weight:600}
.cfs-lost{width:100%;padding:7px 9px;border:1px solid var(--cfs-warn);border-radius:var(--cfs-r);
  background:var(--cfs-warn-wash);color:var(--cfs-warn);font-size:var(--cfs-fs-1);line-height:1.7}
.cfs-gitem{position:relative}
.cfs-gtag{position:absolute;left:3px;top:3px;padding:0 4px;border-radius:var(--cfs-r);
  background:var(--cfs-media-bg);color:var(--cfs-on-media);font-size:var(--cfs-fs-1);line-height:var(--cfs-lh-1)}
.cfs-gwrap{width:100%;display:flex;flex-direction:column;gap:6px}
.cfs-gbucket{display:flex;flex-direction:column;gap:4px}
.cfs-gbhead{font-size:var(--cfs-fs-1);color:var(--cfs-text-dim);letter-spacing:.4px}
.cfs-gph{width:100%;height:100%;display:flex;align-items:center;justify-content:center;
  position:relative;background:var(--cfs-well);color:var(--cfs-text-dim);font-size:var(--cfs-fs-1);line-height:1.2}
.cfs-gplay{font-size:var(--cfs-fs-4);color:var(--cfs-accent-strong);line-height:1}
.cfs-gload{position:absolute;left:0;right:0;bottom:0;border:none;padding:1px 0;font:inherit;
  font-size:var(--cfs-fs-1);line-height:var(--cfs-lh-1);background:var(--cfs-media-bg);color:var(--cfs-on-media);
  cursor:pointer}
.cfs-gdel{position:absolute;right:4px;top:4px;width:20px;height:20px;padding:0;border-radius:var(--cfs-r);
  border:1px solid var(--cfs-border-strong);background:var(--cfs-media-bg);color:var(--cfs-on-media);
  font:inherit;font-size:var(--cfs-fs-2);line-height:18px;cursor:pointer;opacity:0;transition:opacity .12s ease,color .12s ease}
.cfs-gitem:hover .cfs-gdel{opacity:1}
.cfs-gdel:hover{color:var(--cfs-danger-text);border-color:var(--cfs-danger)}
.cfs-danger:hover{color:var(--cfs-danger-text);border-color:var(--cfs-danger)}
.cfs-gsz{position:absolute;right:4px;bottom:4px;padding:0 4px;border-radius:var(--cfs-r);font-size:var(--cfs-fs-1);
  line-height:var(--cfs-lh-1);background:var(--cfs-media-bg);color:var(--cfs-on-media);
  opacity:0;transition:opacity .12s ease}
.cfs-gitem:hover .cfs-gsz{opacity:1}
.cfs-gmore{align-self:center}
/* 选择模式：只有点了「全选」才进得来，进来之后格子才长勾选框，
   且整格点击只改选中、不打开预览（见 GalleryCell 的 selectMode 分支）。 */
.cfs-gcheck{position:absolute;left:4px;bottom:4px;width:18px;height:18px;padding:0;border-radius:var(--cfs-r);
  border:1px solid var(--cfs-border-strong);background:var(--cfs-media-bg);color:transparent;
  font:inherit;font-size:var(--cfs-fs-2);line-height:16px;text-align:center;cursor:pointer;
  opacity:1;transition:opacity .12s ease}
.cfs-gcheck:focus-visible{outline:2px solid var(--cfs-accent-strong);outline-offset:1px}
.cfs-gcheck.on{background:var(--cfs-accent-strong);border-color:var(--cfs-accent-strong);color:var(--cfs-accent-ink)}
/* 选择模式下整格是「选它」，光标与悬停提示都跟着变 */
.cfs-gitem.picking .cfs-gopen{cursor:cell}
.cfs-gitem.picking:hover{border-color:var(--cfs-accent-strong)}
.cfs-gitem.checked{border-color:var(--cfs-accent-strong);box-shadow:0 0 0 1px var(--cfs-accent-strong)}
/* 批量操作条：贴住网格底部，有选中才出现，不占常驻空间 */
.cfs-gbatch{position:sticky;bottom:6px;z-index:5;display:flex;flex-wrap:wrap;align-items:center;gap:6px;
  width:100%;padding:6px 9px;border:1px solid var(--cfs-accent-strong);border-radius:var(--cfs-r);
  background:var(--cfs-surface-2);font-size:var(--cfs-fs-1);box-shadow:var(--cfs-shadow-2)}
.cfs-gbatch .cfs-sp{flex:1}
.cfs-gbatch b{color:var(--cfs-accent-strong);font-variant-numeric:tabular-nums}
/* 首次加载骨架：先给网格的形状，而不是一行「正在读图库…」 */
.cfs-gskel{border:1px solid var(--cfs-border);border-radius:var(--cfs-r);aspect-ratio:1;
  background:linear-gradient(100deg,var(--cfs-well) 30%,var(--cfs-surface-2) 50%,var(--cfs-well) 70%);
  background-size:220% 100%;animation:cfs-skel 1.15s ease-in-out infinite}
@keyframes cfs-skel{0%{background-position:120% 0}100%{background-position:-40% 0}}
/* 刷新时不断行：顶部一条细进度，内容留在原位 */
.cfs-gbar{position:relative;width:100%;height:2px;border-radius:var(--cfs-r);overflow:hidden;background:var(--cfs-border)}
.cfs-gbar::after{content:'';position:absolute;inset:0;width:35%;background:var(--cfs-accent-strong);
  animation:cfs-bar 1.05s ease-in-out infinite}
@keyframes cfs-bar{0%{transform:translateX(-100%)}100%{transform:translateX(320%)}}
/* 搜索框：清除按钮贴在框内，一次点击回到全量 */
.cfs-gsearchwrap{position:relative;flex:none;display:flex;align-items:center}
.cfs-gsearchwrap .cfs-gsearch{padding-right:22px}
.cfs-gclear{position:absolute;right:2px;width:18px;height:18px;padding:0;border:none;border-radius:var(--cfs-r);
  background:transparent;color:var(--cfs-text-dim);font:inherit;font-size:var(--cfs-fs-3);line-height:1;cursor:pointer}
.cfs-gclear:hover{color:var(--cfs-text);background:var(--cfs-btn-hover)}
.cfs-gclear:focus-visible{outline:2px solid var(--cfs-accent-strong);outline-offset:1px}
/* 无限滚动哨兵：只被观察，不占视觉空间 */
.cfs-gsentinel{width:100%;height:1px}
/* 分页条：整条居中（图库与运行记录共用同一套手感） */
.cfs-pager{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;width:100%;padding:6px 0}
.cfs-pager .cfs-sp{display:none}
.cfs-pager .cfs-btn{flex:none}
.cfs-pager .cfs-tag{display:inline-flex;align-items:center;gap:4px}
/* 空态里给「移除这一个筛选」的 chip，比一句笼统的「重置筛选」精确 */
.cfs-gchips{display:flex;flex-wrap:wrap;gap:4px;justify-content:center;margin-top:6px}
.cfs-toast .cfs-btn{margin-left:8px}
@media (prefers-reduced-motion: reduce){
  .cfs-gitem{transition:none}
  .cfs-gitem:hover{transform:none}
  .cfs-gskel,.cfs-gbar::after{animation:none}
}

/* Task 15：运行记录列表行 / 状态徽标 / 运行详情 / 输出预览遮罩（颜色全部走令牌，无裸 hex） */
.cfs-run{display:flex;flex-wrap:wrap;align-items:center;gap:3px 7px;width:100%;max-width:100%;text-align:left;
  background:var(--cfs-surface-2);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  padding:4px 8px;font:inherit;font-size:var(--cfs-fs-1);color:var(--cfs-text-soft);cursor:pointer;line-height:1.5}
.cfs-run:hover{background:var(--cfs-btn-hover);color:var(--cfs-text)}
.cfs-run.on{border-color:var(--cfs-accent-strong);background:var(--cfs-tab-on-bg)}
.cfs-run:focus-visible{outline:2px solid var(--cfs-accent-strong);outline-offset:1px}
.cfs-run .when{flex:none;color:var(--cfs-text-dim);font-variant-numeric:tabular-nums}
.cfs-run .pid{flex:none;color:var(--cfs-accent-strong);font-family:var(--cfs-font-mono)}
.cfs-run .what{flex:1 1 100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-badge{flex:none;padding:0 5px;border-radius:var(--cfs-r);border:1px solid var(--cfs-border-strong);
  font-size:var(--cfs-fs-1);line-height:14px;white-space:nowrap}
.cfs-badge.ok{color:var(--cfs-ok);border-color:var(--cfs-ok)}
.cfs-badge.danger{color:var(--cfs-danger);border-color:var(--cfs-danger)}
.cfs-badge.warn{color:var(--cfs-warn);border-color:var(--cfs-warn)}
.cfs-badge.dim{color:var(--cfs-text-dim);border-color:var(--cfs-border)}
.cfs-detail{width:100%;max-width:100%;display:flex;flex-direction:column;gap:6px;
  border:1px solid var(--cfs-border-strong);border-radius:var(--cfs-r);
  background:var(--cfs-surface-2);padding:7px 9px}
.cfs-dhead{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font-size:var(--cfs-fs-1);color:var(--cfs-text-soft)}
.cfs-dhead b{color:var(--cfs-accent-strong);font-weight:600}
.cfs-dsec{display:flex;flex-direction:column;gap:3px;min-width:0}
.cfs-dsec>h4{margin:0;font-size:var(--cfs-fs-1);letter-spacing:.08em;text-transform:uppercase;
  color:var(--cfs-text-dim);font-weight:600}
.cfs-dsec .cfs-empty{padding:0;text-align:left}
.cfs-kv{display:grid;grid-template-columns:minmax(60px,auto) 1fr;gap:2px 8px;margin:0;font-size:var(--cfs-fs-1)}
.cfs-kv dt{color:var(--cfs-text-dim);overflow-wrap:anywhere}
.cfs-kv dd{margin:0;color:var(--cfs-text-soft);overflow-wrap:anywhere}
.cfs-wfbox{max-height:132px;overflow:auto;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r);background:var(--cfs-well)}
.cfs-wftable{table-layout:fixed;width:100%;border-collapse:collapse;font-size:var(--cfs-fs-1)}
.cfs-wftable th{position:sticky;top:0;background:var(--cfs-tab-on-bg);color:var(--cfs-text-dim);
  font-weight:600;text-align:left;padding:2px 6px;border-bottom:1px solid var(--cfs-border)}
.cfs-wftable td{padding:2px 6px;border-bottom:1px solid var(--cfs-border);
  color:var(--cfs-text-soft);vertical-align:top}
.cfs-wftable th.c1{width:52px}
.cfs-wftable th.c2{width:38%}
.cfs-wftable td.id{color:var(--cfs-accent-strong);font-family:var(--cfs-font-mono);overflow-wrap:anywhere}
.cfs-wftable td.sum{word-break:break-all}
/* ---- 运行详情：只读缩略节点图 ---- */
.cfs-gview{position:relative;overflow:auto;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r);background:var(--cfs-well);width:100%}
.cfs-gfit{position:relative;margin:0 auto}
.cfs-gworld{position:absolute;left:0;top:0;transform-origin:top left}
.cfs-glinks{position:absolute;left:0;top:0;overflow:visible}
.cfs-gnode{position:absolute;box-sizing:border-box;border:1px solid var(--cfs-border-strong);
  border-radius:var(--cfs-r);background:var(--cfs-surface);padding:2px 5px;overflow:hidden;
  display:flex;flex-direction:column;gap:1px;font-size:8px;line-height:1.35;color:var(--cfs-text-soft)}
.cfs-ghead{font-size:var(--cfs-fs-1);font-weight:600;color:var(--cfs-accent-strong);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cfs-gline{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--cfs-text-faint)}
.cfs-gscale{position:absolute;right:4px;bottom:3px;font-size:8px;color:var(--cfs-text-faint);
  background:var(--cfs-well);padding:0 3px;border-radius:var(--cfs-r);pointer-events:none}
.cfs-dswitch{display:inline-flex;gap:4px;margin-left:auto}
.cfs-btn.on{background:var(--cfs-tab-on-bg);border-color:var(--cfs-accent-strong);color:var(--cfs-accent)}
.cfs-dsec h4{display:flex;align-items:center;gap:8px;width:100%}
.cfs-chip{display:inline-block;margin-right:4px;padding:0 4px;border-radius:var(--cfs-r);
  background:var(--cfs-tab-on-bg);color:var(--cfs-ok);font-size:var(--cfs-fs-1);line-height:13px}
.cfs-outgrid{display:flex;flex-wrap:wrap;gap:6px}
.cfs-outnode{display:flex;flex-direction:column;gap:3px;min-width:0;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-r);padding:3px 5px;background:var(--cfs-well)}
.cfs-outnode>span{font-size:var(--cfs-fs-1);color:var(--cfs-text-faint)}
.cfs-outimg{max-width:min(240px,100%);max-height:180px;border-radius:var(--cfs-r);
  border:1px solid var(--cfs-border-strong);display:block;cursor:zoom-in;background:var(--cfs-well)}
.cfs-outvid{width:min(420px,100%);height:auto;min-width:240px;border-radius:var(--cfs-r);background:var(--cfs-bg-deep)}
.cfs-outempty{font-size:var(--cfs-fs-1);color:var(--cfs-text-faint)}
.cfs-callout{width:100%;max-width:100%;border:1px solid var(--cfs-danger);border-radius:var(--cfs-r);
  background:var(--cfs-well);color:var(--cfs-danger);padding:5px 8px;font-size:var(--cfs-fs-1);line-height:1.6;
  overflow-wrap:anywhere}
.cfs-callout b{color:var(--cfs-danger);font-weight:600}
.cfs-overlay{position:fixed;left:0;top:0;right:0;bottom:0;z-index:40;background:rgba(0,0,0,.72);
  display:flex;align-items:center;justify-content:center;padding:16px}
.cfs-overlay img{max-width:90vw;max-height:84vh;border-radius:var(--cfs-r);
  border:1px solid var(--cfs-border-strong);background:var(--cfs-bg)}
.cfs-overlay .cfs-pvid{max-width:90vw;max-height:84vh;border-radius:var(--cfs-r);
  background:var(--cfs-scrim);border:1px solid var(--cfs-border-strong)}
/* 图库预览：容器给足宽度，原生 controls 才有得排（86px 格子里进度条会占掉大半）。 */
.cfs-gvmask{align-items:flex-end;justify-content:center;padding:10px 10px 8vh}
.cfs-gvbox{display:flex;flex-direction:column;gap:6px;width:min(94vw,1500px);
  /* 默认落在视口中下部：离底 8vh 留给 DSH 自己的输入区，高度上限跟着收。 */
  max-height:calc(100vh - 8vh - 20px);
  background:var(--cfs-surface);border:1px solid var(--cfs-border-strong);
  border-radius:var(--cfs-r);padding:8px 10px;min-height:0}
.cfs-gvhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;
  font-size:var(--cfs-fs-2);color:var(--cfs-text-soft)}
.cfs-gvhead.cfs-gvdrag{cursor:grab;touch-action:none;user-select:none}
.cfs-gvhead.cfs-gvdrag:active{cursor:grabbing}
.cfs-gvhead b{color:var(--cfs-accent-strong);font-weight:600}
.cfs-gvbody{display:flex;gap:10px;min-height:0;align-items:flex-start;flex:1}
.cfs-gvimg{flex:1;min-width:0;max-width:100%;max-height:80vh;object-fit:contain;display:block;
  border-radius:var(--cfs-r);background:var(--cfs-bg)}
.cfs-gvvid{flex:1;min-width:0;width:100%;aspect-ratio:16/9;max-height:80vh;display:block;
  background:var(--cfs-scrim);border-radius:var(--cfs-r)}
.cfs-gvparams{width:300px;flex:none;max-height:80vh;overflow:auto;margin:0;padding:6px 8px;
  background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:var(--cfs-r);
  font-family:var(--cfs-font-mono);font-size:var(--cfs-fs-1);color:var(--cfs-text-soft);white-space:pre-wrap}
@media (max-width: 900px){
  .cfs-gvbody{flex-direction:column}
  .cfs-gvparams{width:100%;max-height:18vh}
}
/* ===================== 档案层 · Archive Instrument 视觉细化 ===================== */
.cfs{counter-reset:cfs-fig}

/* 1. 焦点环：单色，只用琥珀，不使用浏览器默认蓝 */
.cfs :focus-visible{outline:2px solid var(--cfs-focus);outline-offset:1px}

/* 2. 过渡：只给颜色与边框，不给尺寸，避免布局抖动 */
.cfs button,.cfs .cfs-tab,.cfs .cfs-item,.cfs .cfs-gitem,.cfs .cfs-jtrow,.cfs .cfs-drawer{transition:background var(--cfs-motion),border-color var(--cfs-motion),color var(--cfs-motion)}

/* 3. 方角细滚动条 */
.cfs ::-webkit-scrollbar{width:9px;height:9px}
.cfs ::-webkit-scrollbar-track{background:transparent}
.cfs ::-webkit-scrollbar-thumb{background:var(--cfs-border-strong);border:2px solid transparent;background-clip:content-box}
.cfs ::-webkit-scrollbar-thumb:hover{background:var(--cfs-text-faint);border:2px solid transparent;background-clip:content-box}
.cfs ::-webkit-scrollbar-corner{background:transparent}

/* 4b. 行高接入：10px 一级文字用 lh-1，避免继承 17px 变稀 */
.cfs-iname,.cfs-oname,.cfs-badge,.cfs-jtkey,.cfs-jtval,.cfs-jttype,.cfs-jtidx,.cfs-gsz,.cfs-gtag,.cfs-qbits{line-height:var(--cfs-lh-1)}

/* 4. 数据面等宽：数值 / ID / 参数 / 日志一律 mono + 等宽数字 */
.cfs-bignum,.cfs-kv dd,.cfs-qnum,.cfs-qprog,.cfs-qbits,.cfs-gsz,.cfs-jtkey,.cfs-jtval,.cfs-jttype,.cfs-jtidx,.cfs-hint,.cfs-mini,.cfs-gn{font-family:var(--cfs-font-mono);font-variant-numeric:tabular-nums}

/* 5. 区块标题：衬线族 + 档案编号（衬线只出现在标题与 ≥15px 数字） */
.cfs-dsec>h4,.cfs-gbhead,.cfs-qhead,.cfs-wtitle{font-family:var(--cfs-font-serif);letter-spacing:0.01em}
.cfs-detail{counter-reset:cfs-fig}
.cfs-dsec>h4{counter-increment:cfs-fig}
.cfs-dsec>h4::before{content:counter(cfs-fig,decimal-leading-zero);font-family:var(--cfs-font-mono);font-size:var(--cfs-fs-1);color:var(--cfs-text-faint);margin-right:6px;letter-spacing:0;font-weight:400}

/* 6. 图纸网格：只铺在画布背板，24px 栅格 */
.cfs-canvas{background-image:linear-gradient(var(--cfs-grid) 1px,transparent 1px),linear-gradient(90deg,var(--cfs-grid) 1px,transparent 1px);background-size:24px 24px,24px 24px;background-position:center}

/* 7. 强调色收敛：主操作 / 运行中 / 选中 三处之外一律不用琥珀 */
.cfs-btn.p{background:var(--cfs-accent);color:var(--cfs-accent-ink);border:1px solid var(--cfs-accent)}
.cfs-btn.p:hover:not(:disabled){background:var(--cfs-accent-strong);border-color:var(--cfs-accent-strong)}
.cfs-item.on{box-shadow:inset 2px 0 0 var(--cfs-accent)}

/* 8. 亮色主题细则：看图区保持暗底（图片/视频色准优先于主题一致性） */
.cfs[data-theme="light"] .cfs-gvvid,.cfs[data-theme="light"] .cfs-gvimg,
.cfs[data-theme="light"] .cfs-outvid,.cfs[data-theme="light"] .cfs-pvid,
.cfs[data-theme="light"] .cfs-nout img,.cfs[data-theme="light"] .cfs-nout video{background:var(--cfs-ink-990)}
.cfs[data-theme="light"] .cfs-toast,.cfs[data-theme="light"] .cfs-drawer,.cfs[data-theme="light"] .cfs-gpanel{box-shadow:var(--cfs-shadow-2)}

/* 8b. 边界补强：数据容器在亮色下也要有可见分界 */
.cfs-jt,.cfs-wfbox,.cfs-gview,.cfs-wftable{border-radius:var(--cfs-r-flat)}
.cfs-jt,.cfs-gitem,.cfs-lorabox{border-color:var(--cfs-border-strong)}
.cfs[data-theme="light"] .cfs-head,.cfs[data-theme="light"] .cfs-bottom{background:var(--cfs-surface-2)}

/* 9. 顶栏主题开关 */
.cfs-theme{font-family:var(--cfs-font-mono);font-size:var(--cfs-fs-1);letter-spacing:0.06em;padding:2px 8px}

/* 10. 节点端口色随主题：16 个类型色降饱和后统一明度，图谱不再彩虹 */
.cfs{--cfs-type-model: oklch(0.740 0.100 292);--cfs-type-clip: oklch(0.740 0.100 55);--cfs-type-vae: oklch(0.740 0.100 25);--cfs-type-clip-vision: oklch(0.740 0.100 42);--cfs-type-conditioning: oklch(0.740 0.100 88);--cfs-type-latent: oklch(0.740 0.100 340);--cfs-type-image: oklch(0.740 0.100 225);--cfs-type-mask: oklch(0.740 0.100 200);--cfs-type-control-net: oklch(0.740 0.100 275);--cfs-type-audio: oklch(0.740 0.100 160);--cfs-type-video: oklch(0.740 0.100 248);--cfs-type-noise: oklch(0.740 0.100 250);--cfs-type-guider: oklch(0.740 0.100 315);--cfs-type-sampler: oklch(0.740 0.100 70);--cfs-type-sigmas: oklch(0.740 0.100 130);}
.cfs[data-theme="light"]{--cfs-type-model: oklch(0.545 0.135 292);--cfs-type-clip: oklch(0.545 0.135 45);--cfs-type-vae: oklch(0.545 0.135 27);--cfs-type-clip-vision: oklch(0.545 0.135 35);--cfs-type-conditioning: oklch(0.545 0.135 80);--cfs-type-latent: oklch(0.545 0.135 335);--cfs-type-image: oklch(0.545 0.135 235);--cfs-type-mask: oklch(0.545 0.135 205);--cfs-type-control-net: oklch(0.545 0.135 280);--cfs-type-audio: oklch(0.545 0.135 158);--cfs-type-video: oklch(0.545 0.135 250);--cfs-type-noise: oklch(0.545 0.135 250);--cfs-type-guider: oklch(0.545 0.135 310);--cfs-type-sampler: oklch(0.545 0.135 62);--cfs-type-sigmas: oklch(0.545 0.135 128);}

`;

  /* --------------------------- helpers --------------------------- */

  /**
   * 面板票据：优先用宿主注入的 window.__CFS_TICKET__（经已认证的 index 页面下发），
   * 没有就向 /ticket 取一张并缓存 6 小时。取不到时带空票继续——
   * 服务端会明确回 401 并说清原因，比前端静默失败好排障。
   */
  const TICKET_CACHE = {value: '', at: 0};
  async function panelTicket() {
    const injected = typeof window === 'undefined' ? undefined : window.__CFS_TICKET__;
    if (typeof injected === 'string' && injected !== '') return injected;
    if (TICKET_CACHE.value !== '' && Date.now() - TICKET_CACHE.at < 6 * 3600 * 1000) return TICKET_CACHE.value;
    try {
      const response = await fetch('/api/comfy-studio/ticket');
      const data = await response.json();
      if (data && typeof data.ticket === 'string') {
        TICKET_CACHE.value = data.ticket;
        TICKET_CACHE.at = Date.now();
      }
    } catch { /* 取不到就带空票 */ }
    return TICKET_CACHE.value;
  }

  async function api(method, path, body, retried, timeoutMs) {
    const init = {method, headers: {}};
    const ticket = await panelTicket();
    if (ticket !== '') init.headers['x-cfs-ticket'] = ticket;
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    // 慢链路必须有上限：拉起 ComfyUI 要等网关 spawn + 冷启动，没上限时面板会一直停在「启动中…」。
    if (timeoutMs !== undefined && timeoutMs > 0) init.signal = AbortSignal.timeout(timeoutMs);
    const response = await fetch('/api/comfy-studio/' + path, init);
    // 票据过期（TTL 12h）不该让面板"点了报缺票"直到刷新页面：清缓存、重取一次、再试一次。
    if (response.status === 401 && retried !== true) {
      TICKET_CACHE.value = '';
      TICKET_CACHE.at = 0;
      return api(method, path, body, true, timeoutMs);
    }
    const text = await response.text();
    let data;
    try { data = text === '' ? undefined : JSON.parse(text); } catch { data = undefined; }
    if (!response.ok) {
      const error = new Error(data && data.error ? data.error : `HTTP ${response.status}`);
      if (data && data.report) error.report = data.report;
      if (data && typeof data.hint === 'string') error.hint = data.hint;
      if (data && Array.isArray(data.attempts) && data.attempts.length) error.attempts = data.attempts;
      throw error;
    }
    return data;
  }

  function nextId(workflow) {
    let index = 1;
    while (Object.hasOwn(workflow, String(index))) index += 1;
    return String(index);
  }

  function isWidget(spec) {
    return spec && ['int','float','string','boolean','combo'].includes(spec.kind);
  }

  function rowHeight(row, node) {
    const value = node.inputs ? node.inputs[row.name] : undefined;
    if (Array.isArray(value)) return ROW;
    const spec = row.spec || {};
    if (!isWidget(spec)) return ROW;
    if (spec.kind === 'string' && (spec.multiline || row.name === 'prompt' || row.name === 'text' || row.name === 'text_g')) return 64;
    return ROW;
  }

  function nodeRows(node, def) {
    const inputs = [];
    const outputs = [];
    if (def) {
      // def 缺 input 的节点（老工作流 / 自定义节点）不能让画布抛错：整块面板会被
      // PanelBoundary 换成错误页，比少画两行严重得多。
      const required = (def.input && def.input.required) || {};
      const optional = (def.input && def.input.optional) || {};
      for (const [name, spec] of Object.entries(required)) inputs.push({name, spec, required: true});
      for (const [name, spec] of Object.entries(optional)) inputs.push({name, spec, required: false});
      const names = def.outputName || def.output || [];
      for (let index = 0; index < (def.output || []).length; index += 1) {
        outputs.push({type: def.output[index], name: names[index] || def.output[index]});
      }
    } else {
      for (const [name, value] of Object.entries((node && node.inputs) || {})) {
        inputs.push({name, spec: {kind: Array.isArray(value) ? 'link' : 'literal'}, required: false});
      }
    }
    return {inputs, outputs};
  }

  function measure(node, def) {
    const rows = nodeRows(node, def);
    // 节点有 1px 边框（border-box），内容从边框内侧才开始，否则连线端点比端口中心高 1px。
    let cursor = HEADER + 1;
    const inside = {};
    for (const row of rows.inputs) {
      const height = rowHeight(row, node);
      inside[row.name] = cursor + height / 2;
      cursor += height;
    }
    const out = [];
    for (const _row of rows.outputs) { out.push(cursor + ROW / 2); cursor += ROW; }
    return {rows, inside, out, height: cursor + PAD, width: Math.max(MIN_W, (node.__ui && node.__ui.w) || DEF_W)};
  }

  function portPoint(node, def, kind, key) {
    if (!node) return {x: 0, y: 0};
    const size = measure(node, def);
    const ui = node.__ui || {x: 0, y: 0};
    if (kind === 'in') return {x: ui.x, y: ui.y + (size.inside[key] || HEADER)};
    const index = Number(key);
    return {x: ui.x + size.width, y: ui.y + (size.out[index] || HEADER)};
  }

  /** 框选：返回与矩形相交的节点 id（矩形用世界坐标）。 */
  function hitsInBox(workflow, nodes, box) {
    const hit = [];
    for (const [id, node] of Object.entries(workflow || {})) {
      const ui = node.__ui || {x: 0, y: 0};
      const size = measure(node, (nodes || {})[node.class_type]);
      if (ui.x < box.x + box.w && ui.x + size.width > box.x && ui.y < box.y + box.h && ui.y + size.height > box.y) hit.push(id);
    }
    return hit;
  }

  function linkPath(from, to) {    const dx = Math.max(40, Math.abs(to.x - from.x) * 0.5);
    return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
  }

  /* --------- 运行详情里的只读图：归一化纯函数（离线可断言） --------- */

  /**
   * 连接引用归一：["6",0] / ["6"] / "6" / "6:0" 都认成 {id, slot}；指向不存在的节点返回 null。
   * 不直接复用 normalize()：它对不认识的格式会抛，详情页不该因为一条脏记录整块白屏。
   */
  function linkRef(value, nodes) {
    const table = nodes !== null && typeof nodes === 'object' ? nodes : {};
    if (Array.isArray(value)) {
      if (value.length === 0) return null;
      const id = String(value[0]);
      if (!Object.hasOwn(table, id)) return null;
      return {id, slot: Number(value[1]) || 0};
    }
    if (typeof value === 'string') {
      const match = /^(\d+)(?::(\d+))?$/.exec(value.trim());
      if (match === null || !Object.hasOwn(table, match[1])) return null;
      return {id: match[1], slot: Number(match[2] || 0)};
    }
    return null;
  }

  /**
   * 记录里的 workflow（API 格式 {id:{class_type,inputs}}）-> 可画的图。
   * 先把连线归一成数组再交给 layout：layout 的依赖判定只看 Array.isArray，
   * 不归一化的话字符串引用会被当成「没有上游」，所有节点都挤在第 0 列。
   */
  function previewGraph(workflow, defs) {
    const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : {};
    const nodes = {};
    for (const [id, raw] of Object.entries(graph)) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
      nodes[id] = {
        class_type: typeof raw.class_type === 'string' ? raw.class_type : 'unknown',
        inputs: raw.inputs !== null && typeof raw.inputs === 'object' && !Array.isArray(raw.inputs) ? {...raw.inputs} : {},
        // 故意不复制 __ui：画布坐标动辄跨几千像素，沿用会把整张图缩成一条线（实测 8%）。
        // 详情预览一律交给 layout() 按依赖深度重新排。
      };
    }
    const links = [];
    for (const [id, node] of Object.entries(nodes)) {
      for (const [name, value] of Object.entries(node.inputs)) {
        const ref = linkRef(value, nodes);
        if (ref === null) continue;
        node.inputs[name] = [ref.id, ref.slot];
        links.push({key: id + '.' + name, id, name, from: ref.id, slot: ref.slot});
      }
    }
    return {workflow: layout(nodes), links};
  }

  /** 缩略节点上能塞下的短文本。 */
  function previewText(value, max) {
    const flat = String(value).replace(/\s+/g, ' ').trim();
    return flat.length > max ? flat.slice(0, max) + '…' : flat;
  }

  /** 节点卡片上标哪几个 widget：先按白名单找，找不到再退回输入顺序。 */
  const PREVIEW_KEYS = ['prompt', 'text', 'text_g', 'model', 'unet_name', 'ckpt_name', 'lora_name',
    'width', 'height', 'steps', 'cfg', 'guidance', 'seed', 'noise_seed', 'length', 'fps',
    'sampler_name', 'filename_prefix'];

  function previewLines(node) {
    const inputs = (node && node.inputs) || {};
    const out = [];
    for (const name of PREVIEW_KEYS) {
      if (!Object.hasOwn(inputs, name)) continue;
      const value = inputs[name];
      if (Array.isArray(value) || value === null || value === undefined || typeof value === 'object') continue;
      out.push(name + '=' + previewText(value, 18));
      if (out.length >= 3) break;
    }
    if (out.length === 0) {
      for (const [name, value] of Object.entries(inputs)) {
        if (Array.isArray(value) || value === null || value === undefined || typeof value === 'object') continue;
        out.push(name + '=' + previewText(value, 18));
        if (out.length >= 2) break;
      }
    }
    return out;
  }

  /** 出端口坐标：有节点定义走精确的 measure/portPoint，没有就按行高估算。 */
  function previewOutPoint(node, def, slot) {
    if (def && Array.isArray(def.output) && def.output[slot] !== undefined) return portPoint(node, def, 'out', String(slot));
    const size = measure(node, def);
    const ui = node.__ui || {x: 0, y: 0};
    return {x: ui.x + size.width, y: ui.y + HEADER + 1 + slot * ROW + ROW / 2};
  }

  /** Lay out nodes that have no position yet: columns by dependency depth. */
  function layout(workflow) {
    const ids = Object.keys(workflow);
    const depth = new Map();
    const deps = (id) => Object.values(workflow[id].inputs || {})
      .filter((value) => Array.isArray(value) && Object.hasOwn(workflow, String(value[0])))
      .map((value) => String(value[0]));
    const visit = (id, guard) => {
      if (depth.has(id)) return depth.get(id);
      if (guard.has(id)) return 0;
      guard.add(id);
      const list = deps(id);
      const value = list.length === 0 ? 0 : Math.max(...list.map((dep) => visit(dep, guard))) + 1;
      depth.set(id, value);
      return value;
    };
    for (const id of ids) visit(id, new Set());
    const rows = new Map();
    const out = {};
    for (const id of ids) {
      const old = workflow[id].__ui || {};
      const column = depth.get(id) || 0;
      const row = rows.get(column) || 0;
      rows.set(column, row + 1);
      out[id] = {
        ...workflow[id],
        __ui: {
          ...old,
          x: Number.isFinite(old.x) ? old.x : 50 + column * 320,
          y: Number.isFinite(old.y) ? old.y : 40 + row * 240,
          w: Number.isFinite(old.w) ? old.w : DEF_W,
        },
      };
    }
    return out;
  }

  function normalize(raw, nodes) {
    if (!raw || typeof raw !== 'object') throw new Error('不是合法的工作流 JSON');
    const isApi = Object.values(raw).some((value) => value && typeof value === 'object' && typeof value.class_type === 'string');
    let workflow;
    if (isApi) {
      workflow = {};
      for (const [id, node] of Object.entries(raw)) {
        if (!node || typeof node !== 'object' || typeof node.class_type !== 'string') continue;
        workflow[id] = {class_type: node.class_type, inputs: {...(node.inputs || {})}, ...(node.__ui ? {__ui: node.__ui} : {})};
      }
      for (const node of Object.values(workflow)) {
        const def = nodes[node.class_type];
        for (const [name, value] of Object.entries(node.inputs)) {
          if (typeof value !== 'string') continue;
          const ref = /^(\d+)(?::(\d+))?$/.exec(value.trim());
          if (!ref || !workflow[ref[1]]) continue;
          const spec = def ? (def.input.required?.[name] || def.input.optional?.[name]) : null;
          if (spec && isWidget(spec)) continue;
          if (!spec && ref[2] === undefined) continue;
          node.inputs[name] = [ref[1], Number(ref[2] || 0)];
        }
      }
    } else if (Array.isArray(raw.nodes)) {
      const table = new Map();
      for (const link of raw.links || []) {
        if (Array.isArray(link)) table.set(link[0], {origin: String(link[1]), slot: Number(link[2] || 0)});
      }
      workflow = {};
      for (const node of raw.nodes) {
        if (!node || node.mode === 4 || node.mode === 2) continue;
        const def = nodes[node.type];
        const inputs = {};
        if (def) {
          const values = Array.isArray(node.widgets_values) ? node.widgets_values : [];
          let index = 0;
          const rows = [...Object.entries(def.input.required || {}), ...Object.entries(def.input.optional || {})];
          for (const [name, spec] of rows) {
            if (!isWidget(spec)) continue;
            if (index < values.length) inputs[name] = values[index];
            index += 1;
            // seed 类控件在 UI 格式里还跟一个 fixed/randomize 值，跳过它，否则后面全部错位。
            if (spec && spec.controlAfterGenerate) {
              const next = values[index];
              if (typeof next === 'string' && /^(fixed|increment|decrement|randomize)$/i.test(next)) index += 1;
            }
          }
        }
        for (const port of node.inputs || []) {
          if (port.link === undefined || port.link === null) continue;
          const link = table.get(port.link);
          if (link) inputs[port.name] = [link.origin, link.slot];
        }
        workflow[String(node.id)] = {
          class_type: node.type,
          inputs,
          __ui: {
            ...(Array.isArray(node.pos) ? {x: node.pos[0], y: node.pos[1]} : {}),
            ...(Array.isArray(node.size) ? {w: node.size[0]} : {}),
            ...(node.title && node.title !== node.type ? {title: node.title} : {}),
          },
        };
      }
    } else {
      throw new Error('无法识别的格式：既不是 API 格式也不是 UI 格式');
    }
    return layout(workflow);
  }

  /* --------------------------- json tree（级联编辑器） --------------------------- */

  /**
   * 级联 JSON 编辑器：树状往下延，每层都能加/删子节点，删父节点连带整棵子树。
   *
   * 为什么不用一个 textarea 让人手写 JSON：
   *   - 手写时一个逗号写错要等提交才被拒，报错还指向整段；
   *   - 层级靠脑补，深两层就得数花括号；
   *   - loras / images 这类数组已有专属控件，剩下的结构化参数（节点覆盖、
   *     reference 配置、自定义 extra）原先只能当文本改，改了也不一定是 JSON。
   * 这里把结构做成能点的树，值原样回给上层（是对象/数组本身，不是字符串），
   * 所以配方表单与节点输入都不必各自再 JSON.parse 一次。
   */

  /* --- 树工具的客户端内联副本 ---
   * 服务端权威实现是 json-tree.js（recipe-ui.js 用 checkJsonValue 校验字段）。
   * Web client 走 window.__ModuleLoader__ 的 factory，只能拿到宿主提供的包（react），
   * 取不到包内 ESM，所以这几个判定函数在这里内联一份。
   * 语义必须与 json-tree.js 对齐：scripts/json-tree-check.mjs 钉服务端那份，
   * scripts/client-smoke.mjs 钉这份渲染出来的树。
   */

  const JSON_KIND_LABELS = {
    object: '对象', array: '数组', string: '文本', number: '数字', boolean: '布尔', null: 'null',
    undefined: '未定义', function: '函数', symbol: '符号', bigint: '大整数', unknown: '未知',
  };

  function kindLabel(kind) {
    return JSON_KIND_LABELS[kind] || String(kind);
  }

  /** 值的 JSON 类别：与 JSON.stringify 的口径一致（非法类型原样报出来）。 */
  function jsonKind(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    const type = typeof value;
    if (type === 'object' || type === 'string' || type === 'number' || type === 'boolean') return type;
    if (type === 'undefined' || type === 'function' || type === 'symbol' || type === 'bigint') return type;
    return 'unknown';
  }

  /** 切类别时的空值。 */
  function emptyValueOf(kind) {
    switch (kind) {
      case 'object': return {};
      case 'array': return [];
      case 'string': return '';
      case 'number': return 0;
      case 'boolean': return false;
      case 'null': return null;
      default: return undefined;
    }
  }

  function stringifyJson(value) {
    try {
      const text = JSON.stringify(value, null, 2);
      return text === undefined ? String(value) : text;
    } catch {
      return String(value);
    }
  }

  /** 文本 → 值：空文本单独报，语法错误带上行列（只认 message 里的 position）。 */
  function parseJsonText(text) {
    const raw = typeof text === 'string' ? text : String(text ?? '');
    if (raw.trim() === '') return {ok: false, error: '内容是空的'};
    try {
      return {ok: true, value: JSON.parse(raw)};
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      const shortened = message.length > 220 ? message.slice(0, 220) + '…' : message;
      const lineColumn = /\(line\s+(\d+)\s+column\s+(\d+)\)/i.exec(message);
      if (lineColumn) {
        return {ok: false, error: '不是合法的 JSON：第 ' + lineColumn[1] + ' 行第 ' + lineColumn[2] + ' 列附近，' + shortened};
      }
      const match = /position\s+(\d+)/i.exec(message);
      if (!match) return {ok: false, error: '不是合法的 JSON：' + shortened};
      const position = Math.min(Number(match[1]), raw.length);
      const before = raw.slice(0, position);
      return {
        ok: false,
        error: '不是合法的 JSON：第 ' + before.split('\n').length + ' 行第 '
          + (position - before.lastIndexOf('\n')) + ' 列附近，' + shortened,
      };
    }
  }

  /** 节点总数（含自身）。 */
  function countJsonNodes(value, seen) {
    const stack = seen instanceof Set ? seen : new Set();
    const kind = jsonKind(value);
    if (kind === 'object' || kind === 'array') {
      if (stack.has(value)) return 1;
      stack.add(value);
      let total = 1;
      if (kind === 'object') for (const key of Object.keys(value)) total += countJsonNodes(value[key], stack);
      else for (const item of value) total += countJsonNodes(item, stack);
      stack.delete(value);
      return total;
    }
    return 1;
  }

  /** 最大嵌套深度（标量 1，{a:1} 2）；按访问栈切断循环引用。 */
  function jsonDepth(value, seen) {
    const stack = seen instanceof Set ? seen : new Set();
    const kind = jsonKind(value);
    if (kind !== 'object' && kind !== 'array') return 1;
    if (stack.has(value)) return 1;
    stack.add(value);
    let deepest = 0;
    const children = kind === 'array' ? value : Object.keys(value).map((key) => value[key]);
    for (const child of children) deepest = Math.max(deepest, jsonDepth(child, stack));
    stack.delete(value);
    return deepest + 1;
  }

  /**
   * 连线值长这样：[节点id, 槽位]。它是引用不是数据 —— 绝不能当数组去编辑，
   * 否则一次「删掉第 0 项」就把连线打断成普通常量。
   */
  function isLinkRef(value) {
    return Array.isArray(value) && value.length === 2
      && (typeof value[0] === 'string' || typeof value[0] === 'number')
      && Number.isFinite(Number(value[1]));
  }

  /** 树上路径：根是空串，子节点是 key（数组用下标）。只做折叠状态与 React key。 */
  function jsonPathKey(parentPath, key) {
    return parentPath === '' ? String(key) : parentPath + '\u203a' + String(key);
  }

  /** 容器换一个子节点的值（不可变）：数组按下标、对象按键。 */
  function jsonWithChild(container, key, next) {
    if (Array.isArray(container)) {
      const copy = container.slice();
      copy[Number(key)] = next;
      return copy;
    }
    return Object.assign({}, container, {[key]: next});
  }

  /** 删子节点：父节点一删，子树跟着没了 —— 数据上就是这一句。 */
  function jsonWithoutChild(container, key) {
    if (Array.isArray(container)) return container.filter((_, index) => index !== Number(key));
    const copy = Object.assign({}, container);
    delete copy[key];
    return copy;
  }

  /** 对象里下一个不冲突的键名：key、key2、key3…… */
  function jsonUniqueKey(container, base) {
    const prefix = base || 'key';
    if (Object.hasOwn(container, prefix) === false) return prefix;
    let index = 2;
    while (Object.hasOwn(container, prefix + index)) index += 1;
    return prefix + index;
  }

  /** 深拷贝一份 JSON 值：数组加子节点时每个新元素都要独立，不能共享同一个模板引用。 */
  function cloneJson(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(cloneJson);
    const out = {};
    for (const key of Object.keys(value)) out[key] = cloneJson(value[key]);
    return out;
  }

  /**
   * 加子节点：对象给一个不冲突的 key，数组追加一项。
   * itemSeed 是白名单给的「数组元素模板」（如 regions 的那条 rect 区域），没给就追加空文本 ——
   * 树本身不认识业务结构，模板由调用方决定。返回 {container, key}。
   */
  function jsonAppendChild(container, itemSeed) {
    if (Array.isArray(container)) {
      const item = itemSeed === undefined ? '' : cloneJson(itemSeed);
      return {container: container.concat([item]), key: String(container.length)};
    }
    const key = jsonUniqueKey(container, 'key');
    return {container: Object.assign({}, container, {[key]: ''}), key};
  }

  /** 重命名键：重名或空名直接拒，不偷偷覆盖旁边的键。 */
  function jsonRenameChild(container, from, to) {
    const next = String(to == null ? '' : to).trim();
    if (next === '') return {container, error: '键名不能为空'};
    if (next === from) return {container, error: ''};
    if (Object.hasOwn(container, next)) return {container, error: '已经有「' + next + '」了'};
    const out = {};
    for (const key of Object.keys(container)) {
      const value = key === from ? container[key] : container[key];
      out[key === from ? next : key] = value;
    }
    return {container: out, error: ''};
  }

  /** 上下移动（数组重排、对象保插入顺序）。delta 为 -1 / +1。 */
  function jsonMoveChild(container, key, delta) {
    if (Array.isArray(container)) {
      const from = Number(key);
      const to = from + delta;
      if (to < 0 || to >= container.length) return container;
      const copy = container.slice();
      const [item] = copy.splice(from, 1);
      copy.splice(to, 0, item);
      return copy;
    }
    const keys = Object.keys(container);
    const from = keys.indexOf(key);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= keys.length) return container;
    const reordered = keys.slice();
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    const out = {};
    for (const name of reordered) out[name] = container[name];
    return out;
  }

  /** 切换类别时尽量保住现有值：能转的转，转不了的落空值。 */
  function jsonConvertKind(kind, value) {
    const current = jsonKind(value);
    if (current === kind) return value;
    if (kind === 'string') {
      if (current === 'object' || current === 'array') return stringifyJson(value);
      return value === null || value === undefined ? '' : String(value);
    }
    if (kind === 'number') {
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : 0;
    }
    if (kind === 'boolean') return value === true || value === 'true' || Number(value) === 1;
    if (kind === 'null') return null;
    if (kind === 'object') {
      if (Array.isArray(value)) {
        const out = {};
        value.forEach((item, index) => { out[String(index)] = item; });
        return out;
      }
      return {};
    }
    if (kind === 'array') {
      if (current === 'object') return Object.keys(value).map((key) => value[key]);
      return value === undefined || value === null ? [] : [value];
    }
    return emptyValueOf(kind);
  }

  /** 整棵树上所有能折叠的容器路径：全部收起用。 */
  function jsonCollapsiblePaths(value, path, out, guard) {
    const kind = jsonKind(value);
    const list = out || [];
    const depth = guard || 0;
    if (depth > 24) return list;
    if (kind === 'object') {
      if (path !== '') list.push(path);
      for (const name of Object.keys(value)) jsonCollapsiblePaths(value[name], jsonPathKey(path, name), list, depth + 1);
    } else if (kind === 'array') {
      if (path !== '') list.push(path);
      value.forEach((item, index) => jsonCollapsiblePaths(item, jsonPathKey(path, index), list, depth + 1));
    }
    return list;
  }

  /**
   * 键名输入：自己持文本态。受控直连会在每敲一个字时重命名，
   * 中途撞上已有键就报错、还会把光标位置弄丢，所以失焦/回车才提交。
   */
  function JsonKeyName({name, onCommit, disabled}) {
    const [text, setText] = useState(name);
    useEffect(() => { setText(name); }, [name]);
    return h('input', {
      className: 'cfs-jtkey', value: text, spellCheck: false, readOnly: disabled === true,
      title: disabled === true ? '数组元素的键就是下标，不能改名' : '键名（回车提交，Esc 撤销）',
      onFocus: (event) => event.target.select(),
      onChange: (event) => setText(event.target.value),
      onBlur: () => { if (text !== name) onCommit(text); },
      onKeyDown: (event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') { setText(name); event.currentTarget.blur(); }
      },
    });
  }

  /**
   * 一个节点 + 它下面的子树。
   *
   * 每层只改「自己的值」：子行要改值时，父行把 onChangeSelf 包成
   * 「next => onChangeSelf(jsonWithChild(value, key, next))」传下去。
   * 因此不需要任何跨层回调，删父节点也就等价于父行把自己整棵子树换掉。
   */
  function JsonTreeRow(props) {
    const {value, name, parentPath, isRoot, parentKind, depth, limit, collapsedSet, onToggle,
      renameError, reportRenameError, arrayItem, onChangeSelf, onRemoveSelf, onRenameSelf, onMoveSelf} = props;
    const kind = jsonKind(value);
    const path = isRoot ? '' : jsonPathKey(parentPath, name);
    const isContainer = kind === 'object' || kind === 'array';
    const collapsed = collapsedSet.has(path);
    const atLimit = depth >= limit;
    const size = isContainer ? (Array.isArray(value) ? value.length : Object.keys(value).length) : 0;

    const caret = isContainer
      ? h('button', {
        className: 'cfs-jtcaret', type: 'button', title: collapsed ? '展开' : '收起',
        'aria-label': (collapsed ? '展开' : '收起') + '「' + (isRoot ? '根' : name) + '」',
        'aria-expanded': collapsed ? 'false' : 'true',
        onClick: () => onToggle(path),
      }, collapsed ? '\u25b8' : '\u25be')
      : h('span', {className: 'cfs-jtgutter', 'aria-hidden': 'true'});

    const nameCell = isRoot
      ? h('span', {className: 'cfs-jtidx', title: '根节点'}, '根')
      : (parentKind === 'array'
        ? h('span', {className: 'cfs-jtidx', title: '数组下标'}, '#' + name)
        : h(JsonKeyName, {name, onCommit: onRenameSelf}));

    const valueCell = (() => {
      if (isContainer) {
        return h('span', {className: 'cfs-jtsum'},
          kind === 'array'
            ? (size === 0 ? '空数组' : '[' + size + ' 项]')
            : (size === 0 ? '空对象' : '{' + size + ' 键}'),
          atLimit ? ' · 已到深度上限，不再展开' : '');
      }
      if (kind === 'boolean') {
        return h('div', {style: {display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0}},
          h('input', {type: 'checkbox', checked: value === true, 'aria-label': '布尔值',
            onChange: (event) => onChangeSelf(event.target.checked)}),
          h('span', {className: 'cfs-tag'}, value === true ? 'true' : 'false'));
      }
      if (kind === 'null') return h('span', {className: 'cfs-jtnull'}, 'null');
      if (kind === 'number') {
        return h('div', {style: {display: 'flex', flex: 1, minWidth: 0}},
          h(NumberField, {kind: 'float', value: Number.isFinite(value) ? value : 0, step: 1,
            onChange: onChangeSelf}));
      }
      return h('input', {
        className: 'cfs-jtval', value: typeof value === 'string' ? value : String(value ?? ''),
        spellCheck: false, 'aria-label': '值',
        onChange: (event) => onChangeSelf(event.target.value),
      });
    })();

    const actions = h('div', {className: 'cfs-jtact'},
      isContainer ? h('button', {
        className: 'cfs-jtbtn', type: 'button', title: '加一个子节点', 'aria-label': '添加子节点',
        onClick: () => {
          // 加完把自己展开：否则新节点藏在折叠里，像是什么都没发生。
          if (collapsed) onToggle(path);
          onChangeSelf(jsonAppendChild(value, arrayItem).container);
        },
      }, '+') : null,
      isRoot ? null : h('button', {
        className: 'cfs-jtbtn', type: 'button', title: '上移', 'aria-label': '上移',
        onClick: () => onMoveSelf(-1),
      }, '\u2191'),
      isRoot ? null : h('button', {
        className: 'cfs-jtbtn', type: 'button', title: '下移', 'aria-label': '下移',
        onClick: () => onMoveSelf(1),
      }, '\u2193'),
      isRoot ? null : h('button', {
        className: 'cfs-jtbtn del', type: 'button',
        title: isContainer ? '删除这个节点（连同它下面的全部子节点）' : '删除这个节点',
        'aria-label': '删除节点',
        onClick: onRemoveSelf,
      }, '\u00d7'));

    const row = h('div', {
      className: 'cfs-jtrow', role: 'treeitem', 'aria-level': depth + 1,
      style: {paddingInlineStart: isRoot ? 0 : 12},
    }, caret, nameCell,
      h('select', {
        className: 'cfs-jttype', value: kind, 'aria-label': '值类型', title: '切换这个节点的类型',
        onChange: (event) => onChangeSelf(jsonConvertKind(event.target.value, value)),
      }, ['object', 'array', 'string', 'number', 'boolean', 'null'].map((option) =>
        h('option', {key: option, value: option}, kindLabel(option)))),
      valueCell, actions);

    const errorLine = renameError && renameError.path === path && renameError.message !== ''
      ? h('div', {className: 'cfs-jterr', role: 'alert', style: {paddingInlineStart: 12}}, renameError.message)
      : null;

    if (!isContainer || atLimit) return h('div', {className: 'cfs-jtgroup'}, row, errorLine);

    const children = kind === 'array'
      ? value.map((item, index) => ({key: String(index), value: item}))
      : Object.keys(value).map((key) => ({key, value: value[key]}));

    const body = collapsed ? null : h('div', {
      role: 'group', style: {paddingInlineStart: 12, borderInlineStart: '1px solid var(--cfs-border)'},
    }, children.length === 0
      ? h('div', {className: 'cfs-jtempty'}, kind === 'array' ? '空数组 · 点 + 加一项' : '空对象 · 点 + 加一个键')
      : children.map((child) => h(JsonTreeRow, {
        key: child.key, value: child.value, name: child.key, parentPath: path, isRoot: false,
        parentKind: kind, depth: depth + 1, limit, collapsedSet, onToggle, renameError, reportRenameError, arrayItem,
        onChangeSelf: (next) => onChangeSelf(jsonWithChild(value, child.key, next)),
        // 删的就是这一行自己的键：父容器直接换掉，子树跟着消失。
        onRemoveSelf: () => onChangeSelf(jsonWithoutChild(value, child.key)),
        onRenameSelf: (nextKey) => {
          const result = jsonRenameChild(value, child.key, nextKey);
          if (result.error !== '') reportRenameError(path, result.error);
          else if (result.container !== value) onChangeSelf(result.container);
        },
        onMoveSelf: (delta) => onChangeSelf(jsonMoveChild(value, child.key, delta)),
      })));

    return h('div', {className: 'cfs-jtgroup'}, row, errorLine, body);
  }

  /**
   * 受控级联编辑器。value 是值本身（对象 / 数组 / 标量），onChange 回传新的值，
   * 上层不需要再 JSON.parse / stringify 一次。
   *
   * 两种视图：树视图（结构化编辑）与原始视图（粘贴、看全貌）。原始视图边打边解析，
   * 解析失败只报错不提交，切回树视图不会丢正在编辑的结构。
   */
  function JsonTree({value, onChange, rootKind, maxDepth, compact, maxNodes, arrayItem}) {
    const fallback = rootKind === 'array' ? [] : {};
    const current = value === undefined ? fallback : value;
    const limit = Number.isInteger(maxDepth) && maxDepth > 0 ? maxDepth : 24;
    const nodeBudget = Number.isInteger(maxNodes) && maxNodes > 0 ? maxNodes : 400;
    const [collapsed, setCollapsed] = useState(() => new Set());
    const [mode, setMode] = useState('tree');
    const [rawText, setRawText] = useState('');
    const [rawError, setRawError] = useState('');
    const [renameError, setRenameError] = useState({path: '', message: ''});

    const toggle = useCallback((path) => {
      setCollapsed((previous) => {
        const next = new Set(previous);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
    }, []);

    const reportRenameError = useCallback((path, message) => {
      setRenameError({path: path || '', message});
    }, []);

    const changeRoot = useCallback((next) => {
      setRenameError({path: '', message: ''});
      onChange(next);
    }, [onChange]);

    const total = countJsonNodes(current);

    const tree = h('div', {className: 'cfs-jtbody', role: 'tree', 'aria-label': 'JSON 结构'},
      h(JsonTreeRow, {
        value: current, name: '', parentPath: '', isRoot: true, parentKind: 'root', depth: 0,
        limit, collapsedSet: collapsed, onToggle: toggle, renameError, reportRenameError, arrayItem,
        onChangeSelf: changeRoot,
        onRemoveSelf: () => {},
        onRenameSelf: () => {},
        onMoveSelf: () => {},
      }));

    const raw = h('div', {style: {display: 'flex', flexDirection: 'column', gap: 3}},
      h('textarea', {
        className: 'cfs-jtraw', value: rawText, spellCheck: false, 'aria-label': '原始 JSON',
        onChange: (event) => {
          const text = event.target.value;
          setRawText(text);
          const parsed = parseJsonText(text);
          if (parsed.ok) {
            setRawError('');
            onChange(parsed.value);
          } else {
            setRawError(parsed.error);
          }
        },
      }),
      rawError === ''
        ? h('div', {className: 'cfs-rhint'}, '边打边解析：合法就立刻同步到树视图')
        : h('div', {className: 'cfs-jterr', role: 'alert'}, rawError));

    const head = h('div', {className: 'cfs-jthead'},
      h('span', {className: 'cfs-jttitle'},
        kindLabel(jsonKind(current)) + ' · ' + total + ' 节点 · 深度 ' + jsonDepth(current)),
      total > nodeBudget ? h('span', {className: 'cfs-warn'}, '结构偏大') : null,
      h('div', {className: 'cfs-jtmodes'},
        h('button', {
          className: 'cfs-jtmode' + (mode === 'tree' ? ' on' : ''), type: 'button',
          onClick: () => setMode('tree'),
        }, '树'),
        h('button', {
          className: 'cfs-jtmode' + (mode === 'raw' ? ' on' : ''), type: 'button',
          onClick: () => {
            setRawText(stringifyJson(current));
            setRawError('');
            setMode('raw');
          },
        }, '原始'),
        h('button', {
          className: 'cfs-jtmode', type: 'button', title: '全部展开', 'aria-label': '全部展开',
          onClick: () => setCollapsed(new Set()),
        }, '展开'),
        h('button', {
          className: 'cfs-jtmode', type: 'button', title: '全部收起', 'aria-label': '全部收起',
          onClick: () => setCollapsed(new Set(jsonCollapsiblePaths(current, '', [], 0))),
        }, '收起')));

    return h('div', {className: 'cfs-jt' + (compact ? ' compact' : '')},
      head,
      mode === 'tree' ? tree : raw);
  }


  /**
   * 「字符串里装 JSON」的包装：对外仍是字符串（ComfyUI 里这些输入定义就是 STRING），
   * 对内当树编辑。
   *
   * mode:
   *   'object' / 'array'  精确白名单：空值也给树（带 seed 骨架），但只有用户动手才写回；
   *   'auto'              名字兜底：只有当前值真能解析成对象/数组才接管，空值或普通文本
   *                       继续用文本框 —— 不劫持用户本来就想写的自由文本。
   */
  function JsonTextTree({text, onChange, mode, seed, arrayItem, compact, maxNodes}) {
    const raw = typeof text === 'string' ? text : (text === undefined || text === null ? '' : String(text));
    const exact = mode === 'object' || mode === 'array';
    const trimmed = raw.trim();
    const parsed = trimmed === '' ? null : parseJsonText(raw);
    const parsedOk = parsed !== null && parsed.ok === true;
    const parsedKind = parsedOk ? jsonKind(parsed.value) : '';
    const containerish = parsedOk && (parsedKind === 'object' || parsedKind === 'array');

    if (!exact && !containerish) {
      return h('input', {
        type: 'text', className: 'cfs-input', value: raw,
        onChange: (event) => onChange(event.target.value),
      });
    }

    if (parsed !== null && parsed.ok === false) {
      // 坏 JSON 不静默重建：那会把用户刚写的一半内容吞掉。先给错误与一条明确退路。
      const blank = seed !== undefined ? seed : (mode === 'array' ? [] : {});
      return h('div', {style: {display: 'flex', flexDirection: 'column', gap: 3}},
        h('textarea', {className: 'cfs-input cfs-textarea', value: raw,
          onChange: (event) => onChange(event.target.value)}),
        h('div', {className: 'cfs-jterr', role: 'alert'}, parsed.error),
        h('button', {
          className: 'cfs-jtmode', type: 'button', style: {alignSelf: 'flex-start'},
          onClick: () => onChange(JSON.stringify(blank)),
        }, '清空重建'));
    }

    const value = parsedOk ? parsed.value : (seed !== undefined ? seed : (mode === 'array' ? [] : {}));
    return h(JsonTree, {
      value, compact, maxNodes, arrayItem,
      rootKind: mode === 'array' ? 'array' : 'object',
      // 回写必须是字符串：节点定义是 STRING，塞对象进去 ComfyUI 会拒或语义错。
      onChange: (next) => onChange(JSON.stringify(next)),
    });
  }

  /* --------------------------- widgets --------------------------- */

  function Widget({row, value, onChange}) {
    const spec = row.spec || {};
    const seed = /seed/i.test(row.name);

    // 结构化常量（对象 / 数组）不让它挤进单行 input —— 以前显示成 "[object Object]"
    // 或者一整行 JSON，既看不全也改不动。这里换成级联树的紧凑形态：
    // 默认只看根，点开往下延，每层都能加删。连线值 [id, slot] 明确排除。
    if (value !== null && typeof value === 'object' && !isLinkRef(value)) {
      return h('div', {className: 'fill', style: {alignItems: 'stretch'}},
        h(JsonTree, {value, onChange, compact: true, maxNodes: 120}));
    }

    // 白名单里「值是 JSON 文本」的输入（regions_data / caption_json …）：
    // 节点定义里是 STRING，内容是整份结构，塞进单行 input 等于让人手写 JSON。
    const jsonTextMode = typeof spec.jsonText === 'string' ? spec.jsonText : '';
    if (jsonTextMode !== '' && (value === undefined || value === null || typeof value === 'string')) {
      return h('div', {className: 'fill', style: {alignItems: 'stretch'}},
        h(JsonTextTree, {
          text: value, onChange, mode: jsonTextMode,
          seed: spec.jsonSeed, arrayItem: spec.jsonArrayItem,
          compact: true, maxNodes: 200,
        }));
    }
    if (spec.kind === 'combo') {
      const options = spec.options || [];
      const current = value === undefined || value === null ? '' : String(value);
      return h('div', {className: 'fill'},
        h('select', {className: 'cfs-input', value: current, onChange: (event) => onChange(event.target.value)},
          options.length === 0 ? h('option', {value: ''}, '（无选项）') : null,
          options.map((option) => h('option', {key: String(option), value: String(option)}, String(option)))),
      );
    }
    if (spec.kind === 'boolean') {
      return h('div', {className: 'fill'},
        h('input', {type: 'checkbox', checked: value === true, onChange: (event) => onChange(event.target.checked)}),
        h('span', {className: 'cfs-tag'}, value === true ? 'true' : 'false'));
    }
    if (spec.kind === 'string') {
      const long = spec.multiline || row.name === 'prompt' || row.name === 'text' || row.name === 'text_g';
      if (long) {
        return h('div', {className: 'fill', style: {alignItems: 'stretch'}},
          h('textarea', {className: 'cfs-input cfs-textarea', value: value === undefined || value === null ? '' : value,
            onChange: (event) => onChange(event.target.value)}));
      }
      return h('div', {className: 'fill'},
        h('input', {type: 'text', className: 'cfs-input', value: value === undefined || value === null ? '' : value,
          onChange: (event) => onChange(event.target.value)}));
    }
    if (spec.kind === 'int' || spec.kind === 'float') {
      const step = spec.step !== undefined ? spec.step : spec.kind === 'int' ? 1 : 0.01;
      const numeric = typeof value === 'number' && Number.isFinite(value) ? value : (Number.isFinite(spec.default) ? spec.default : 0);
      return h('div', {className: 'fill'},
        h(NumberField, {kind: spec.kind, value: numeric, step,
          min: Number.isFinite(spec.min) ? spec.min : undefined,
          max: Number.isFinite(spec.max) ? spec.max : undefined,
          onChange}),
        seed ? h('button', {className: 'cfs-mini', title: '随机种子', onClick: () => onChange(Math.floor(Math.random() * MAX_SEED))}, '🎲') : null,
        seed ? h('button', {className: 'cfs-mini', title: '种子 +1', onClick: () => onChange((numeric + 1) % MAX_SEED)}, '+1') : null);
    }
    if (spec.kind === 'literal') {
      // 节点库还没加载时导入的工作流：值照原样显示并允许编辑，不能变成「需连线」。
      const text = typeof value === 'string' ? value : JSON.stringify(value === undefined ? '' : value);
      return h('div', {className: 'fill'},
        h('input', {type: 'text', className: 'cfs-input', value: text,
          onChange: (event) => {
            const next = event.target.value;
            if (typeof value === 'number') {
              const parsed = Number(next);
              onChange(Number.isFinite(parsed) ? parsed : next);
            } else if (typeof value === 'boolean') {
              onChange(/^(true|1)$/i.test(next.trim()));
            } else {
              onChange(next);
            }
          }}));
    }
    return h('span', {className: 'cfs-need'}, '需连线');
  }

  /**
   * 数字输入框必须自己持有文本态：受控 number 输入每次按键都 parseFloat 再写回，
   * 会让「7.」被 React 改回「7」，小数点被吃掉，结果是 75；负数同理。
   */
  function NumberField({kind, value, step, min, max, onChange}) {
    const [text, setText] = useState(() => String(value));
    const focused = useRef(false);
    useEffect(() => {
      if (!focused.current) setText(String(value));
    }, [value]);
    const commit = (raw) => {
      if (raw.trim() === '' || raw === '-' || raw === '.' || raw === '-.') return;
      const parsed = kind === 'int' ? parseInt(raw, 10) : parseFloat(raw);
      if (Number.isFinite(parsed) && parsed !== value) onChange(parsed);
    };
    return h('input', {type: 'number', className: 'cfs-input', value: text, step, min, max,
      onFocus: () => { focused.current = true; },
      onBlur: () => { focused.current = false; commit(text); setText(String(value)); },
      onChange: (event) => { setText(event.target.value); commit(event.target.value); },
      onKeyDown: (event) => {
        if (event.key === 'Enter') { commit(text); event.currentTarget.blur(); }
        if (event.key === 'Escape') { setText(String(value)); event.currentTarget.blur(); }
      }});
  }

  /* --------------------------- node card --------------------------- */

  /**
   * 行内媒体预览：28×18 的缩略图（视频取首帧 + ▶），点开走既有的大预览遮罩。
   * 加载失败（input 目录里没有、ComfyUI 离线、老产物被清）就自动隐藏，
   * 绝不留一个破图占着行宽。
   */
  function MediaChip({item, onPreview}) {
    // 计数而不是布尔：加载失败一次不能把入口永久干掉（ComfyUI 重启、产物被清都会失败一次）。
    const [failed, setFailed] = useState(0);
    const url = item && typeof item.url === 'string' ? item.url : '';
    useEffect(() => { setFailed(0); }, [url]);
    if (url === '') return null;
    const video = item.kind === 'video';
    const label = (item && item.filename) || (video ? '输出视频' : '输出图像');
    if (failed > 0) {
      return h('span', {
        className: 'cfs-mchip off',
        title: label + ' · 缩略图没加载出来，点击重试',
        onPointerDown: (event) => event.stopPropagation(),
        onClick: (event) => {
          event.stopPropagation();
          setFailed(0);
        },
      }, '▧');
    }
    return h('span', {
      className: 'cfs-mchip' + (video ? ' v' : ''),
      title: label + ' · 点击预览',
      onPointerDown: (event) => event.stopPropagation(),
      onClick: (event) => {
        event.stopPropagation();
        if (onPreview) onPreview(item);
      },
    }, video
      ? h('video', {src: url, muted: true, playsInline: true, preload: 'metadata', onError: () => setFailed((n) => n + 1)})
      : h('img', {src: url, alt: '', loading: 'lazy', onError: () => setFailed((n) => n + 1)}));
  }

  function NodeCard({id, node, def, selected, running, progress, outputs, mediaOf, onPreview, onSelect, onDragStart, onPortDown, onValue, onDisconnect, onRename, onResize}) {
    const [editing, setEditing] = useState(false);
    const size = measure(node, def);
    const title = (node.__ui && node.__ui.title) || (def ? id + ' · ' + node.class_type : node.class_type);
    let cursor = HEADER;
    const rows = [];
    for (const row of size.rows.inputs) {
      const height = rowHeight(row, node);
      const value = node.inputs ? node.inputs[row.name] : undefined;
      const linked = Array.isArray(value);
      rows.push({row, height, value, linked, top: cursor});
      cursor += height;
    }
    const outRows = size.rows.outputs.map((output, index) => ({output, index, top: cursor + index * ROW}));

    const media = Array.isArray(outputs) ? outputs.filter((item) => item && typeof item.url === 'string' && item.url !== '') : [];
    const percent = Number.isFinite(Number(progress)) ? Math.max(0, Math.min(100, Number(progress))) : 0;

    // 输入槽预览：媒体槽走 mediaOf（连了线就追上游）；非媒体槽但值本身是媒体文件名
    // （LoadImage.image、VHS 的 video）也算——那正是最常见的「img/video 输入」。
    const inMedia = (row, value, linked) => {
      const kind = slotMediaKind(row && row.spec && row.spec.type);
      if (!linked) {
        const direct = mediaNameItem(value, kind === '' ? undefined : kind);
        if (direct) return direct;
      }
      if (kind === '' || !mediaOf) return null;
      return mediaOf(id, row.name, kind);
    };
    const inChips = rows.map(({row, value, linked}) => inMedia(row, value, linked));

    // 媒体输出槽 → 本次运行的产物（同 kind 按出现顺序对号）。没有产物就退回节点自身
    // 填的媒体文件名：LoadImage 只「加载」，跑没跑过都该显示它选了哪张图。
    const usedMedia = new Set();
    const outMedia = outRows.map(({output}) => {
      const kind = slotMediaKind(output && output.type);
      if (kind === '') return null;
      const hit = media.find((item) => item.kind === kind && !usedMedia.has(item)) || null;
      if (hit) {
        usedMedia.add(hit);
        return hit;
      }
      const own = ownMediaItem(node, def, kind);
      // 同一张图已经在输入行显示过（LoadImage：选的和出的是同一份）就别再挂一次。
      if (own && inChips.some((chip) => chip && chip.url === own.url)) return null;
      return own;
    });
    // 底部贴条照旧显示这一次产出的全部媒体：它是「跑完一眼看到」的既有入口
    // （64px 大图、点开预览），不该因为槽位有了小缩略图就缩小或消失。
    // usedMedia 只用来把产物按顺序配到输出槽上，不影响贴条。
    const strip = media.filter((item) => item.kind === 'image' || item.kind === 'video');

    return h('div', {
      className: 'cfs-node' + (selected ? ' sel' : '') + (def ? '' : ' miss') + (running ? ' running' : ''),
      style: {left: node.__ui.x, top: node.__ui.y, width: size.width, height: size.height},
      onPointerDown: (event) => {
        event.stopPropagation();
        if (!selected) onSelect(id, event.shiftKey);
        // 节点本体也能拖：表单控件 / 端口 / 缩放手柄自己处理指针，别抢它们的按下。
        const target = event.target;
        if (target && target.closest && target.closest('input,textarea,select,button,a,img,video,[data-port],.cfs-resize')) return;
        onDragStart(event, id);
      },
    },
      running
        ? h('div', {className: 'cfs-nrun', title: '正在执行这个节点'},
          h('i', {style: {width: Math.max(3, percent) + '%'}}))
        : null,
      h('div', {className: 'cfs-head', onPointerDown: (event) => {
        event.stopPropagation();
        if (!selected) onSelect(id, event.shiftKey);
        // 改名输入框自己处理指针：在标题里拖文字不该把节点拖走。
        const target = event.target;
        if (target && target.closest && target.closest('input')) return;
        onDragStart(event, id);
      }, onDoubleClick: () => setEditing(true)},
        editing
          ? h('input', {autoFocus: true, defaultValue: (node.__ui && node.__ui.title) || node.class_type,
              onBlur: (event) => { onRename(id, event.target.value.trim()); setEditing(false); },
              onKeyDown: (event) => { if (event.key === 'Enter') event.target.blur(); if (event.key === 'Escape') setEditing(false); }})
          : h('span', {className: 't'}, title),
        editing ? null : h('span', {className: 'c', title: node.class_type}, def ? String(def.category || '其他').split('/')[0] : '未安装')),
      h('div', {className: 'cfs-rows'},
        rows.map(({row, height, value, linked, top}, rowIndex) => h('div', {key: row.name, className: 'cfs-row', style: {height}},
          h('span', {
            className: 'cfs-port in' + (linked ? ' on' : ''),
            'data-port': 'in:' + id + ':' + row.name,
            title: linked ? '已连线 ' + value[0] + '，点按可断开' : (row.spec.kind === 'link' ? '需要连线' : '可连线覆盖参数'),
            onPointerDown: (event) => onPortDown(event, 'in', id, row.name),
          }),
          h('span', {className: 'cfs-iname' + (row.required ? ' req' : ''), title: row.name + (row.spec.tooltip ? ' — ' + row.spec.tooltip : '')}, row.name),
          h(MediaChip, {item: inChips[rowIndex], onPreview}),
          linked
            ? h('div', {className: 'cfs-linktag'},
                h('b', {}, '← ' + value[0] + (Number(value[1]) > 0 ? ':' + value[1] : '')),
                h('button', {title: '断开连线', onPointerDown: (event) => event.stopPropagation(),
                  onClick: () => onDisconnect(id, row.name)}, '✕'))
            : h(Widget, {row, value, onChange: (next) => onValue(id, row.name, next)}))),
        outRows.map(({output, index, top}) => h('div', {key: 'out' + index, className: 'cfs-row', style: {height: ROW}},
          h('span', {className: 'cfs-oname', style: {color: TYPE_COLOR[output.type] || 'var(--cfs-text-dim)'}, title: output.type + ' · 槽位 ' + index}, output.name),
          h(MediaChip, {item: outMedia[index], onPreview}),
          h('span', {
            className: 'cfs-port out on',
            'data-port': 'out:' + id + ':' + index,
            style: {background: TYPE_COLOR[output.type] || 'var(--cfs-border-strong)'},
            title: '输出 ' + index + '：' + output.type,
            onPointerDown: (event) => onPortDown(event, 'out', id, String(index)),
          })))),
      // 这个节点产出的图/视频：贴在节点下方，跑完一眼看得到（与行内小缩略图并存，
      // 这里是大图入口，行内那个是「槽位 ↔ 媒体」的对应）。
      strip.length > 0
        ? h('div', {className: 'cfs-nout'},
          strip.slice(0, 4).map((item, index) => (item.kind === 'video'
            ? h('video', {key: 'o' + index, src: item.url, muted: true, preload: 'metadata',
              title: '点击查看：' + (item.filename || '输出视频'),
              onClick: () => onPreview && onPreview(item)})
            : h('img', {key: 'o' + index, src: item.url, alt: item.filename || '输出图像', loading: 'lazy',
              title: '点击查看：' + (item.filename || '输出图像'),
              onClick: () => onPreview && onPreview(item)}))))
        : null,
      h('span', {className: 'cfs-resize', title: '拖动改宽度', onPointerDown: (event) => {
        event.stopPropagation();
        onResize(event, id);
      }}));
  }

  /**
   * 运行详情里的只读缩略节点图：无交互、自动 fit、节点标题按类型着色、连线按槽位类型着色。
   * 复用模块级 layout / measure / portPoint / linkPath / TYPE_COLOR（纯函数）。
   * workflow 传 record.workflow（API 格式）；defs 传页面的 nodes（可缺省）。
   */
  function GraphPreview({workflow, defs, height}) {
    const hostRef = useRef(null);
    const [viewW, setViewW] = useState(720);
    useEffect(() => {
      const el = hostRef.current;
      if (!el) return undefined;
      setViewW(el.clientWidth || 720);
      if (typeof ResizeObserver !== 'function') return undefined;
      const ro = new ResizeObserver(() => setViewW(el.clientWidth || 720));
      ro.observe(el);
      return () => ro.disconnect();
    }, []);
    const box = useMemo(() => {
      const built = previewGraph(workflow, defs);
      const ids = Object.keys(built.workflow);
      if (ids.length === 0) return null;
      const defOf = (node) => (defs && node ? defs[node.class_type] : undefined);
      // 脏记录里出现过 1e6 级坐标：夹一下，别让整张图缩成一条线。
      const clampCoord = (value) => (Number.isFinite(value) ? Math.max(-20000, Math.min(20000, value)) : 0);
      const cards = [];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const id of ids) {
        const node = built.workflow[id];
        const def = defOf(node);
        const size = measure(node, def);
        const raw = node.__ui || {};
        const ui = {x: clampCoord(raw.x), y: clampCoord(raw.y)};
        minX = Math.min(minX, ui.x);
        minY = Math.min(minY, ui.y);
        maxX = Math.max(maxX, ui.x + size.width);
        maxY = Math.max(maxY, ui.y + size.height);
        cards.push({id, node, def, size, ui,
          title: (node.__ui && node.__ui.title) || node.class_type,
          lines: previewLines(node)});
      }
      const pad = 14;
      const width = Math.max(1, maxX - minX + pad * 2);
      const full = Math.max(1, maxY - minY + pad * 2);
      const viewH = Number.isFinite(height) && height > 0 ? height : 190;
      // 同时卡宽度与高度：只按高度缩会把宽图压成一根竖条。
      const k = Math.max(0.02, Math.min(1, viewH / full, (Number.isFinite(viewW) && viewW > 0 ? viewW : 720) / width));
      const paths = [];
      for (const link of built.links) {
        const src = built.workflow[link.from];
        const dst = built.workflow[link.id];
        if (!src || !dst) continue;
        const srcDef = defOf(src);
        const type = srcDef && Array.isArray(srcDef.output) ? srcDef.output[link.slot] : undefined;
        paths.push({key: link.key,
          d: linkPath(previewOutPoint(src, srcDef, link.slot), portPoint(dst, defOf(dst), 'in', link.name)),
          color: TYPE_COLOR[type] || 'var(--cfs-border-strong)'});
      }
      return {cards, paths, width, full, k, minX, minY, viewH};
    }, [workflow, defs, height, viewW]);
    if (box === null) {
      return h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}},
        '这份记录里没有可画的工作流（老记录或别处提交的任务）');
    }
    return h('div', {className: 'cfs-gview', ref: hostRef, style: {height: box.viewH}},
      h('div', {className: 'cfs-gfit',
        style: {width: Math.round(box.width * box.k), height: Math.round(box.full * box.k)}},
        h('div', {className: 'cfs-gworld',
          style: {width: box.width, height: box.full, transform: 'scale(' + box.k + ')'}},
          h('svg', {className: 'cfs-glinks', width: box.width, height: box.full},
            box.paths.map((path) => h('path', {key: path.key, d: path.d, fill: 'none',
              stroke: path.color, strokeWidth: 1.6 / box.k, opacity: 0.85}))),
          box.cards.map((card) => h('div', {
            key: card.id,
            className: 'cfs-gnode',
            title: card.id + ' · ' + card.node.class_type,
            style: {
              left: card.ui.x - box.minX + 14,
              top: card.ui.y - box.minY + 14,
              width: card.size.width,
              height: card.size.height,
            },
          },
            h('span', {className: 'cfs-ghead', title: card.title}, card.title),
            card.lines.map((line, index) => h('span', {key: 'l' + index, className: 'cfs-gline'}, line)))))),
      h('span', {className: 'cfs-gscale'}, Math.round(box.k * 100) + '%'));
  }

  /* --------------------------- palette --------------------------- */

  function Palette({nodes, categories, onAdd, onReload}) {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState({});
    const groups = useMemo(() => {
      const search = query.trim().toLowerCase();
      const map = new Map();
      for (const [cls, def] of Object.entries(nodes || {})) {
        if (search !== '' && !cls.toLowerCase().includes(search) && !(def.category || '').toLowerCase().includes(search)) continue;
        const key = (def.category || 'other').split('/')[0] || 'other';
        if (!map.has(key)) map.set(key, []);
        map.get(key).push([cls, def]);
      }
      for (const list of map.values()) list.sort((a, b) => a[0].localeCompare(b[0]));
      return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }, [nodes, query]);

    return h('div', {className: 'cfs-left'},
      h('div', {className: 'cfs-h'}, '节点库',
        h('span', {className: 'cfs-sp'}),
        h('button', {className: 'cfs-btn', style: {padding: '1px 6px'}, onClick: onReload, title: '重新拉取节点库'}, '刷新')),
      h('input', {className: 'cfs-search', placeholder: '搜索节点类名或分类…', value: query,
        onChange: (event) => setQuery(event.target.value)}),
      h('div', {className: 'cfs-scroll'},
        groups.length === 0
          ? h('div', {className: 'cfs-empty'}, Object.keys(nodes || {}).length === 0 ? '节点库为空：ComfyUI 未运行。启动后点刷新。' : '没有匹配的节点')
          : groups.map(([category, list]) => {
              const expanded = query.trim() !== '' || open[category] !== false;
              return h('div', {key: category},
                h('div', {className: 'cfs-cat', style: {cursor: 'pointer'}, onClick: () => setOpen({...open, [category]: open[category] === false})},
                  expanded ? '▾ ' : '▸ ', category, ' (' + list.length + ')'),
                expanded ? list.map(([cls, def]) => h('div', {key: cls, className: 'cfs-item', title: (def.description || '') + '\n' + def.category,
                  onClick: () => onAdd(cls)}, h('span', {}, cls), h('i', {}, String((def.output || []).length)))) : null);
            })));
  }

  /* --------------------------- inspector --------------------------- */

  function Inspector({node, id, def, onValue, onDisconnect, onRename, onDelete, onFocus}) {
    if (!node) {
      return h('div', {className: 'cfs-right'},
        h('div', {className: 'cfs-h'}, '参数'),
        h('div', {className: 'cfs-empty'}, '选中一个节点查看并编辑它的全部参数。', h('br'), h('br'),
          '画布：拖动节点标题移动，拖圆点连线，滚轮缩放，空白拖动平移。'));
    }
    const size = measure(node, def);
    return h('div', {className: 'cfs-right'},
      h('div', {className: 'cfs-h'}, '参数', h('span', {className: 'cfs-sp'}), h('button', {className: 'cfs-btn d', onClick: () => onDelete(id)}, '删除')),
      h('div', {className: 'cfs-scroll'},
        h('div', {className: 'cfs-insp'},
          h('div', {className: 'cfs-field'},
            h('div', {className: 'cfs-label'}, h('b', {}, '显示名'), h('i', {}, '双击标题也可改')),
            h('input', {className: 'cfs-bignum', value: (node.__ui && node.__ui.title) || '',
              placeholder: node.class_type,
              onChange: (event) => onRename(id, event.target.value)})),
          h('div', {className: 'cfs-field'},
            h('div', {className: 'cfs-label'}, h('b', {}, 'class_type'), h('i', {}, id)),
            h('div', {className: 'cfs-tag', style: {wordBreak: 'break-all'}}, node.class_type)),
          def ? h('div', {className: 'cfs-field'},
            h('div', {className: 'cfs-label'}, h('b', {}, def.category)),
            def.description ? h('div', {className: 'cfs-tag', style: {lineHeight: 1.5}}, def.description) : null) : h('div', {className: 'cfs-need'},
              '该节点类型不在当前节点库：ComfyUI 未运行或缺少自定义节点。'),
          size.rows.inputs.map((row) => {
            const value = node.inputs ? node.inputs[row.name] : undefined;
            const linked = Array.isArray(value);
            return h('div', {className: 'cfs-field', key: row.name},
              h('div', {className: 'cfs-label'},
                h('b', {}, row.name + (row.required ? ' *' : '')),
                h('i', {}, (row.spec.type || row.spec.kind || '') + (linked ? ' · 已连线' : ''))),
              linked
                ? h('div', {className: 'cfs-linktag'}, h('b', {}, '← ' + value[0] + ':' + (value[1] || 0)),
                    h('button', {onClick: () => onDisconnect(id, row.name)}, '断开'))
                : h(Widget, {row, value, onChange: (next) => onValue(id, row.name, next)}));
          }),
          size.rows.outputs.length > 0 ? h('div', {className: 'cfs-field'},
            h('div', {className: 'cfs-label'}, h('b', {}, '输出')),
            h('div', {style: {display: 'flex', flexWrap: 'wrap', gap: 4}},
              size.rows.outputs.map((output, index) => h('span', {key: index, className: 'cfs-tag',
                style: {border: '1px solid var(--cfs-border)', borderRadius: 'var(--cfs-r)', padding: '1px 5px', color: TYPE_COLOR[output.type] || 'var(--cfs-text-dim)'}},
                index + ':' + output.name)))) : null,
          h('button', {className: 'cfs-btn', onClick: () => onFocus(id)}, '在画布中居中'))));
  }

  function dependsOn(workflow, start, target) {
    const stack = [start];
    const seen = new Set();
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const value of Object.values((workflow[id] && workflow[id].inputs) || {})) {
        if (Array.isArray(value) && Object.hasOwn(workflow, String(value[0]))) stack.push(String(value[0]));
      }
    }
    return false;
  }

  /* --------------------------- creator pane --------------------------- */

  const RECIPE_KIND_LABEL = {image: '图像', video: '视频', audio: '音频'};

  /**
   * 旧 host（没有 GET workflows 路由）时的降级树：模板 + 库 + 配方 base 在客户端拼。
   * 只用于「宿主还没重启」这一种情况，字段与新接口保持一致，UI 不必分叉。
   */
  /**
   * 与 host 的 baseWorkflowName 同一套规则：配方内嵌图没有文件名，用组内配方名推标题，
   * 不再显示「工作流 3cb3dd」。
   */
  function baseWorkflowName(recipes, nodeCount) {
    const list = Array.isArray(recipes) ? recipes : [];
    const labels = list.map((item) => (item && typeof item.label === 'string' ? item.label : '').trim())
      .filter((text) => text !== '');
    const count = list.length;
    const nodes = Number(nodeCount) || 0;
    if (labels.length === 0) {
    // 没有 label 的配方（早期 hash 文件名）还有 name：用它兜底，比「配方图 · N 节点」可读。
    const named = list.map((item) => (item && typeof item.name === 'string' ? item.name.trim() : ''))
      .filter((text) => text !== '');
    if (named.length > 0) return named[0] + (count > 1 ? ' 等 ' + count + ' 份配方' : '');
    return '配方图 · ' + nodes + ' 节点';
  }
    const sorted = labels.slice().sort((a, b) => a.localeCompare(b, 'zh'));
    // 只有一份配方：它的名字就是这张图的名字，不截断也不加「1 份配方」。
    if (labels.length === 1) return sorted[0];
    let prefix = sorted[0];
    for (const label of sorted) {
      while (prefix !== '' && !label.startsWith(prefix)) prefix = prefix.slice(0, -1);
      if (prefix === '') break;
    }
    const cut = Math.max(prefix.lastIndexOf(' '), prefix.lastIndexOf('·'), prefix.lastIndexOf('-'), prefix.lastIndexOf('_'));
    const head = (cut >= 3 ? prefix.slice(0, cut) : prefix).trim();
    // 阈值 6：太短的前缀（「V2 裸」）比配方名本身更难认。
    if (head.length >= 6) return head + ' · ' + count + ' 份配方';
    const first = sorted[0];
    const short = first.length > 24 ? first.slice(0, 24) + '…' : first;
    return short + ' 等 ' + count + ' 份配方';
  }

  function composeWorkflowFallback(library, templates, recipes) {
    const items = [];
    const bySig = new Map();
    for (const tpl of Array.isArray(templates) ? templates : []) {
      const item = {
        id: tpl.id, name: tpl.name, source: 'template', origin: tpl.origin,
        nodeCount: tpl.nodeCount, tags: tpl.tags, signature: '',
        recipeCount: 0, recipeIds: [],
      };
      items.push(item);
    }
    for (const entry of Array.isArray(library) ? library : []) {
      items.push({
        id: entry.id, name: entry.name, source: 'library', origin: 'library',
        nodeCount: entry.nodeCount, tags: entry.tags, signature: '',
        recipeCount: 0, recipeIds: [],
      });
    }
    // 先按签名分组：名字要看整组配方才能推出来（单个配方只能看到签名）。
    const baseGroups = new Map();
    for (const recipe of Array.isArray(recipes) ? recipes : []) {
      const sig = typeof recipe.workflowSig === 'string' ? recipe.workflowSig : '';
      if (sig === '') continue;
      if (!baseGroups.has(sig)) baseGroups.set(sig, []);
      baseGroups.get(sig).push(recipe);
    }
    for (const [sig, group] of baseGroups) {
      const head = group[0] || {};
      items.push({
        id: 'wf-' + sig,
        name: baseWorkflowName(group, head.nodeCount),
        source: 'recipe-base',
        origin: 'recipes',
        nodeCount: head.nodeCount,
        tags: head.outputs,
        signature: sig,
        recipeCount: group.length,
        recipeIds: group.map((recipe) => recipe.id),
      });
    }
    return items;
  }

  /**
   * 配方的产物标签：以节点图推断的 outputs 为准（一张图可能同时出图和视频），
   * 没有 outputs 的旧数据退回目录 kind。这样列表不会再「按目录撒谎」。
   */
  function recipeOutputLabel(item) {
    const raw = item && Array.isArray(item.outputs) && item.outputs.length > 0 ? item.outputs : [item && item.kind];
    const labels = raw.filter((kind) => typeof kind === 'string' && kind !== '')
      .map((kind) => RECIPE_KIND_LABEL[kind] || kind);
    return labels.length > 0 ? labels.join('+') : '配方';
  }

  /** 筛选判据：同样优先用 outputs。 */
  function recipeMatchesKind(item, wanted) {
    if (wanted !== 'image' && wanted !== 'video') return true;
    const raw = item && Array.isArray(item.outputs) && item.outputs.length > 0 ? item.outputs : [item && item.kind];
    return raw.includes(wanted);
  }

  /**
   * LoRA 提交形状由服务端钉死（recipe-qwen.js 第 196–205 行）：params.loras 只吃
   * {sha: <64 hex>, scale: 0–2}，graph 里拼成 dsh/<sha>.safetensors。
   * 所以只有名字恰好是 dsh[\\/]<64 hex>.safetensors 的 LoRA 能提交；别的名字
   * （裸文件名、cnface 子目录）在 ComfyUI 里存在但配方引用不到，控件里灰掉并说明原因。
   * H3 配方不消费 loras（recipe-h3.js 全文没有这个参数），这里仍按同样的两条形状
   * 序列化，未来加进去不用改客户端。
   */
  const LORA_SHA = /^dsh[\\/]([0-9a-f]{64})\.safetensors$/i;
  const REFERENCE_SHA = /^[0-9a-f]{64}$/i;
  /**
   * Fix2 的四个节奏/基准常数：
   * - LoRA 选项缓存 60 秒（原来 4 分钟：用户搬进一个新 LoRA 要等 4 分钟才看得见）；
   * - 打开面板时 ComfyUI 还没起来 → 8 秒后自动重试一次；
   * - 生成中每 2 秒看一次队列，按钮上给「已排队 / 生成中 · N 秒」；
   * - 默认配方钉 qwen-turbo：recipes.js 按 updatedAt 倒序，第一行是最慢的 qwen-quality。
   */
  const LORA_CACHE_TTL_MS = 60_000;
  const LORA_RETRY_MS = 8_000;
  const GENERATE_POLL_MS = 2_000;
  const DEFAULT_RECIPE_BY_KIND = {image: 'qwen-turbo', video: 'h3-turbo480'};
  const RECIPE_STORE_KEY = 'dsh-comfy-studio:last-recipe';
  /** 创作台草稿：{配方id: 表单值}，重挂/刷新都不丢。 */
  const DRAFTS_KEY = 'dsh-comfy-studio:creator-drafts';

  /* ---------------- UX pass：图库搜索 / 面板尺寸拖拽 ---------------- */

  const SIDEBAR_DEFAULT = 220, SIDEBAR_MIN = 160, SIDEBAR_MAX = 520;
  const BOTTOM_DEFAULT = 180, BOTTOM_MIN = 100, BOTTOM_MAX = 560;
  const SIDEBAR_STORE_KEY = 'dsh-comfy-studio:sidebar-width';
  const BOTTOM_STORE_KEY = 'dsh-comfy-studio:bottom-height';
  const GALLERY_FOLD_KEY = 'dsh-comfy-studio:gallery-folded';

  /* --------- Task 10：任务记录的可导航性 + 图库的画布产物开关 --------- */

  /** 任务记录一屏多少条（「显示更多」按这个步长放行）。 */
  const JOB_PAGE_SIZE = 20;
  const JOB_RECIPE_FOLD_KEY = 'dsh-comfy-studio:jobs-recipe-folded';
  /** 「运行记录」是唯一的分组（配方只是预载参数的画布任务），折叠状态单独记。 */
  const JOB_ALL_FOLD_KEY = 'dsh-comfy-studio:runs-all-folded';
  const JOB_CANVAS_FOLD_KEY = 'dsh-comfy-studio:jobs-canvas-folded';
  /** 图库「包含画布产物」开关：默认关，开了才让服务端多扫 ComfyUI 的 output 目录。 */
  const GALLERY_CANVAS_KEY = 'dsh-comfy-studio:gallery-canvas';

  /* --------- Task 15：运行记录（GET runs）与运行详情（GET run） --------- */

  /** 第三组（来源未知）的折叠状态；配方/画布沿用 Task 10 的键，不另起一套。 */
  const JOB_UNKNOWN_FOLD_KEY = 'dsh-comfy-studio:runs-unknown-folded';
  /** 列表一次要多少条轻量记录（服务端不分页，前端自己按组显示 20 条）。 */
  const RUN_LIST_LIMIT = 200;
  /** 详情里的工作流表先显示几行（超过就出「展开全部」）。 */
  const NODE_FOLD_LIMIT = 8;
  /** 运行详情「图 / 参数表」的选择：记在 localStorage，别每次打开都重置。 */
  const DETAIL_GRAPH_KEY = 'cfs.detail.graph';
  /** runs 为空但 jobs 有货时的原话：说清这批记录为什么没有工作流与输出。 */
  const RUN_LEGACY_NOTICE = '这些是旧记录，没有工作流与输出（新的运行会带完整记录）。';
  /** 详情丢失时的原话（ComfyUI 重启过）：说清发生了什么，别让人对着空面板猜。 */
  const JOB_LOST_DETAIL = '这次运行的详情已不在 ComfyUI 内存里（它重启过），只能看到记录本身';
  /** 多图编辑的硬约束（与 recipe-qwen.js QWEN_SPEC.referenceEdit 同一组值）。 */
  const EDIT_DIMENSION_STEP = 32;
  const EDIT_MAX_DIMENSION = 2048;
  const EDIT_MIN_DIMENSION = 512;
  const EDIT_SCHEDULER = 'linear';
  /** 视频时长栅格：与 recipe-h3.js 的 framesFor 同一公式（5 + 17k，24 fps）。 */
  const H3_FPS = 24;
  const H3_GRID_BASE = 5;
  const H3_GRID_STEP = 17;
  const H3_MIN_SECONDS = 1;
  const H3_MAX_SECONDS = 17;
  const H3_MAX_FRAMES = 413;
  const DURATION_GRID_HINT = '帧网格 1 秒 = 39 · 5 秒 = 124 · 10 秒 = 243 · 15 秒 = 362 帧（24 fps，17k+5 取整）';

  /** 秒 → 帧数，与 recipe-h3.js framesFor 逐字同式。 */
  function framesForSeconds(seconds) {
    const value = Number(seconds);
    if (!Number.isFinite(value)) return 0;
    return H3_GRID_BASE + H3_GRID_STEP * Math.ceil((value * H3_FPS - H3_GRID_BASE) / H3_GRID_STEP);
  }

  /** duration_seconds 的即时提示：常显帧网格；越界（<1 或 >15）标红并说明不会被自动截断。 */
  function durationHint(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) return {text: DURATION_GRID_HINT, bad: false};
    if (seconds < H3_MIN_SECONDS) {
      return {text: '当前 ' + seconds + ' 秒低于 ' + H3_MIN_SECONDS + ' 秒下限，改到 1–15 秒；' + DURATION_GRID_HINT, bad: true};
    }
    const frames = framesForSeconds(seconds);
    if (seconds > H3_MAX_SECONDS || frames > H3_MAX_FRAMES) {
      return {
        text: '当前 ' + seconds + ' 秒 = ' + frames + ' 帧，超过 ' + H3_MAX_SECONDS + ' 秒 / ' + H3_MAX_FRAMES
          + ' 帧上限：不会自动截断，请改小或拆分镜头。' + DURATION_GRID_HINT,
        bad: true,
      };
    }
    return {text: '当前 ' + seconds + ' 秒 = ' + frames + ' 帧 · ' + DURATION_GRID_HINT, bad: false};
  }

  /**
   * GET nodes 的 lora_name 有两种形状：ComfyUI 原始 /object_info 是 [options, meta]，
   * 而 /api/comfy-studio/nodes 过了一层 compactTypeSpec，变成 {kind:'combo', options}。
   * 两种都认，免得换个端点就哑掉。
   */
  function loraNamesFromNodes(nodes) {
    const def = nodes && nodes.LoraLoader;
    const spec = def && def.input && def.input.required ? def.input.required.lora_name : undefined;
    if (spec === undefined || spec === null) return [];
    if (Array.isArray(spec)) {
      return Array.isArray(spec[0]) ? spec[0].map(String) : spec.map(String);
    }
    if (Array.isArray(spec.options)) return spec.options.map(String);
    return [];
  }

  /**
   * 名字能不能被勾选。服务端两种形状都收（recipe-qwen.js 的 loras 校验）：
   * dsh/<64hex>.safetensors 走 {sha, scale}，其余合法文件名走 {name, scale}。
   * 只有目录穿越与绝对路径会被服务端拒（Invalid LoRA name），控件也照样拒。
   */
  function loraRefable(name) {
    const text = String(name ?? '').trim();
    if (text === '') return false;
    if (text.includes('..')) return false;
    return !/^(?:[\\/]|[a-zA-Z]:)/.test(text);
  }

  function loraBaseName(name) {
    const parts = String(name ?? '').split(/[\\/]/);
    return parts[parts.length - 1] || String(name ?? '');
  }

  /** 单条 LoRA → params.loras 的一项：能取到 sha 用 {sha,scale}，否则退回 {name,scale}。 */
  function loraRefOf(name, scale) {
    const weight = Number(scale);
    const bounded = Number.isFinite(weight) ? Math.round(Math.min(1, Math.max(0, weight)) * 100) / 100 : 0.8;
    const match = LORA_SHA.exec(String(name ?? ''));
    return match ? {sha: match[1].toLowerCase(), scale: bounded} : {name: String(name ?? ''), scale: bounded};
  }

  /** 控件里的行 [{name, scale}] → 提交用的 [{sha|name, scale}]，去重并夹 0–1。 */
  function serializeLoras(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const out = [];
    const seen = new Set();
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const name = String(row.name ?? '');
      if (name === '' || seen.has(name)) continue;
      seen.add(name);
      out.push(loraRefOf(name, row.scale));
    }
    return out;
  }

  /** params.loras（{sha|name, scale}）→ 控件的行；sha 反推回 ComfyUI 的文件名。 */
  function loraRowsFromParams(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const rows = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      let name = '';
      if (typeof item.name === 'string' && item.name !== '') name = item.name;
      else if (typeof item.sha === 'string' && item.sha !== '') name = 'dsh\\' + item.sha + '.safetensors';
      if (name === '') continue;
      const scale = Number(item.scale);
      rows.push({name, scale: Number.isFinite(scale) ? Math.round(Math.min(1, Math.max(0, scale)) * 100) / 100 : 0.8});
    }
    return rows;
  }

  /** 侧车里的 params → 参考图 sha 列表。单张（source_sha）与多张（source_shas）都认。 */
  function referenceShasFromParams(params) {
    const data = params && typeof params === 'object' ? params : {};
    if (Array.isArray(data.source_shas)) return data.source_shas.filter((sha) => REFERENCE_SHA.test(String(sha)));
    if (typeof data.source_sha === 'string' && REFERENCE_SHA.test(data.source_sha)) return [data.source_sha];
    return [];
  }

  /** 追加一张参考图：去重、夹上限；返回新数组，不原地改。 */
  function appendReference(shas, sha, max) {
    const cap = Number.isInteger(max) && max > 0 ? max : 8;
    const list = (Array.isArray(shas) ? shas : []).filter((item) => REFERENCE_SHA.test(String(item)));
    const add = String(sha ?? '');
    if (!REFERENCE_SHA.test(add) || list.includes(add) || list.length >= cap) return list;
    return list.concat([add]);
  }

  /**
   * sha 列表 → 提交参数。服务端 qwenNormalize 的规则（recipe-qwen.js 161–193 行）：
   * 1 张写 source_sha（单图参考，走 change_strength）；2–8 张写 source_shas
   * 并且必须带 reference_mode:'edit'，否则 400「Multiple source images require
   * reference_mode=edit」——这正是「选了 2 张图点生成永远失败」的原因。
   */
  function serializeReferences(shas) {
    const list = (Array.isArray(shas) ? shas : []).filter((sha) => REFERENCE_SHA.test(String(sha)));
    if (list.length === 0) return {};
    if (list.length === 1) return {source_sha: list[0]};
    return {source_shas: list.slice(), reference_mode: 'edit'};
  }

  /**
   * 多图 / 原生参考编辑（reference_mode='edit'）的硬约束，逐条对应
   * recipe-qwen.js:188：宽高必须是 32 的倍数、scheduler 必须是 linear。
   * 不满足就直接 400「Native reference edit requires source, linear and multiples of32」，
   * 所以提交前先收敛，并把收敛过的事告诉用户（不静默改参数）。
   */
  function editModeAdjust(params) {
    const notes = [];
    const shas = Array.isArray(params.source_shas) ? params.source_shas : [];
    if (shas.length < 2) return notes;
    if (params.scheduler !== undefined && params.scheduler !== EDIT_SCHEDULER) {
      notes.push('采样器改为 ' + EDIT_SCHEDULER + '（原有 ' + String(params.scheduler) + '）');
      params.scheduler = EDIT_SCHEDULER;
    }
    for (const key of ['width', 'height']) {
      const value = Number(params[key]);
      if (!Number.isFinite(value)) continue;
      // 先吸附到 32 的倍数，再夹进 [512, 2048]：只吸附不夹上限时，图库重跑带来的
      // 3072 这类越界值会原样送到服务端，拿到 Invalid width。
      let snapped = Math.floor(value / EDIT_DIMENSION_STEP) * EDIT_DIMENSION_STEP;
      if (snapped > EDIT_MAX_DIMENSION) snapped = EDIT_MAX_DIMENSION;
      if (snapped < EDIT_MIN_DIMENSION) snapped = EDIT_MIN_DIMENSION;
      if (snapped === value) continue;
      notes.push((key === 'width' ? '宽' : '高') + ' ' + value + ' → ' + snapped + '（32 的倍数，512-2048）');
      params[key] = snapped;
    }
    return notes;
  }

  /**
   * seed 提交前收敛：-1 / 负数 / 非数字一律换成 [0, MAX_SEED] 的随机整数，
   * 服务端 params 永远拿不到 -1 被当成字面种子。
   */
  function resolveSeed(value) {
    const seed = typeof value === 'number' ? value : Number(String(value ?? '').trim());
    if (Number.isFinite(seed) && seed >= 0) return Math.trunc(seed);
    return Math.floor(Math.random() * MAX_SEED);
  }

  function toHex(buffer) {
    const bytes = new Uint8Array(buffer);
    let out = '';
    for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
    return out;
  }

  /** 参考图的 sha256：上传前先算，文件名就用它，服务端 graph 按 dsh/<sha>.png 引用。 */
  async function sha256Hex(buffer) {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      throw new Error('当前页面不是安全上下文，浏览器不给 SHA-256（请用 127.0.0.1 打开）');
    }
    return toHex(await crypto.subtle.digest('SHA-256', buffer));
  }

  /**
   * 上传参考图到 ComfyUI 的 input/dsh/，文件名直接是 <sha>.png：handleUpload 只是把
   * multipart 原样转发给 /upload/image，所以 filename / subfolder 字段照样生效。
   * 返回 sha，写进 params.source_sha / source_shas。
   */
  async function uploadReference(file) {
    const bytes = await file.arrayBuffer();
    const sha = await sha256Hex(bytes);
    const form = new FormData();
    form.append('image', new Blob([bytes], {type: file.type || 'image/png'}), sha + '.png');
    form.append('subfolder', 'dsh');
    form.append('type', 'input');
    form.append('overwrite', 'true');
    const uploadTicket = await panelTicket();
    const response = await fetch('/api/comfy-studio/upload', {
      method: 'POST',
      body: form,
      headers: uploadTicket === '' ? {} : {'x-cfs-ticket': uploadTicket},
    });
    const text = await response.text();
    if (!response.ok) {
      let message = 'HTTP ' + response.status;
      try {
        const data = JSON.parse(text);
        if (data && typeof data.error === 'string' && data.error !== '') message = data.error;
      } catch { /* 非 JSON 就保留状态码 */ }
      throw new Error(message);
    }
    return sha;
  }

  /**
   * LoRA 选项（进程内缓存 60 秒）。force=true 绕过缓存，并且让服务端也重取一次
   * （GET nodes?refresh=1 是 index.js 本来就认的参数，服务端不用改）。
   */
  let loraListCache = null;
  async function loadLoraList(force) {
    if (!force && loraListCache !== null && Date.now() - loraListCache.at < LORA_CACHE_TTL_MS) return loraListCache;
    try {
      const data = await api('GET', 'nodes' + (force ? '?refresh=1' : ''));
      const names = loraNamesFromNodes(data && data.nodes);
      loraListCache = {at: Date.now(), names, online: Boolean(data && data.online !== false), error: ''};
      return loraListCache;
    } catch (error) {
      // 失败不留脏缓存：下一次（或用户点「刷新」）要能真的重试。
      loraListCache = null;
      throw error;
    }
  }

  /** ui 字段没给 default 时的类型兜底值（select 取第一个选项）。 */
  function fieldFallback(field) {
    if (field.type === 'json') return field.rootKind === 'array' ? [] : {};
    if (field.type === 'select') {
      return Array.isArray(field.options) && field.options.length > 0 ? field.options[0] : '';
    }
    if (field.type === 'bool') return false;
    if (field.type === 'int' || field.type === 'float' || field.type === 'seed') {
      return Number.isFinite(field.min) ? field.min : 0;
    }
    return '';
  }

  /** 把 params / default 里的原始值收成控件能直接吃的类型（"5.5" → 5.5，越界不管，交给服务端校验）。 */
  function normalizeFieldValue(field, raw) {
    if (raw === undefined || raw === null) return fieldFallback(field);
    // json 字段原样返回：走下面那条 String(raw) 会把对象变成 "[object Object]"，
    // 树编辑器拿到的必须是对象本身。
    if (field.type === 'json') return raw;
    if (field.type === 'int' || field.type === 'seed') {
      const number = typeof raw === 'number' ? raw : Number(String(raw).trim());
      return Number.isFinite(number) ? Math.trunc(number) : fieldFallback(field);
    }
    if (field.type === 'float') {
      const number = typeof raw === 'number' ? raw : Number(String(raw).trim());
      return Number.isFinite(number) ? number : fieldFallback(field);
    }
    if (field.type === 'bool') return raw === true || raw === 1 || String(raw).toLowerCase() === 'true';
    if (field.type === 'select') {
      const options = Array.isArray(field.options) ? field.options.map(String) : [];
      const text = String(raw);
      if (options.length === 0) return text;
      return options.includes(text) ? text : options[0];
    }
    return typeof raw === 'string' ? raw : String(raw);
  }

  /**
   * 一份配方的初始表单值：配方 params 优先，其次 ui 字段的 default，最后按类型兜底。
   * 只收 ui.fields 里声明的键，绝不往 params 里塞 ui 没声明的键（服务端会按 ui 校验）。
   */
  function recipeFormValues(recipe, fields) {
    const params = recipe && recipe.params && typeof recipe.params === 'object' ? recipe.params : {};
    const values = {};
    for (const field of fields) {
      if (field.type === 'loras') {
        values[field.key] = loraRowsFromParams(params[field.key]);
        continue;
      }
      if (field.type === 'images') {
        // 参考图在配方里是两个键：单张 source_sha、多张 source_shas，表单里合成一个列表。
        values[field.key] = referenceShasFromParams(params);
        continue;
      }
      values[field.key] = normalizeFieldValue(field, Object.hasOwn(params, field.key) ? params[field.key] : field.default);
    }
    return values;
  }

  /** 参考图缩略图地址：ComfyUI input/dsh/ 下的 <sha>.png，复用既有 view 路由。 */
  function referenceUrl(sha) {
    return '/api/comfy-studio/view?filename=' + encodeURIComponent(String(sha) + '.png')
      + '&subfolder=dsh&type=input';
  }

  /* ---------------- 草稿 / 默认配方 / 图库兜底 / 生成进度（Fix2） ---------------- */

  /** 上次选过的配方 id。localStorage 不可用（隐私模式、无 localStorage、SSR）就当没记住。 */
  function readStoredRecipe() {
    try {
      const store = typeof window === 'undefined' ? undefined : window.localStorage;
      const value = store ? store.getItem(RECIPE_STORE_KEY) : null;
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  }

  function rememberRecipe(id) {
    if (typeof id !== 'string' || id === '') return;
    try {
      const store = typeof window === 'undefined' ? undefined : window.localStorage;
      if (store) store.setItem(RECIPE_STORE_KEY, id);
    } catch { /* 隐私模式 / localStorage 被禁：只是记不住，不影响本次选择 */ }
  }

  /**
   * 像素尺寸夹取：坏输入（空串 / NaN / 负数 / Infinity）一律退回 fallback，
   * 合法值再夹到 [min,max]——面板尺寸永远不会变成 NaNpx。
   */
  function clampSize(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
  }

  const clampSidebarWidth = (value) => clampSize(value, SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT);
  const clampBottomHeight = (value) => clampSize(value, BOTTOM_MIN, BOTTOM_MAX, BOTTOM_DEFAULT);

  /**
   * 读一个存下来的像素尺寸：localStorage 可能整个不可用（隐私模式 / SSR）、键不存在、
   * 值是 'abc'——都退回 fallback。夹取放在调用方，越界的历史值照样能救回来。
   */
  function readSize(key, fallback, store) {
    let raw = null;
    try {
      const box = store !== undefined ? store : (typeof window === 'undefined' ? undefined : window.localStorage);
      raw = box ? box.getItem(key) : null;
    } catch { raw = null; }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  function writeSize(key, value) {
    try {
      const box = typeof window === 'undefined' ? undefined : window.localStorage;
      if (box) box.setItem(key, String(value));
    } catch { /* 记不住只影响下次打开，不影响这次拖拽 */ }
  }

  /** 布尔开关（图库抽屉折叠）：只认 '1' / '0'，其余值用 fallback。 */
  function readFlag(key, fallback) {
    try {
      const box = typeof window === 'undefined' ? undefined : window.localStorage;
      const value = box ? box.getItem(key) : null;
      if (value === '1') return true;
      if (value === '0') return false;
    } catch { /* 同上：记不住不影响本次渲染 */ }
    return fallback === true;
  }

  function writeFlag(key, on) {
    try {
      const box = typeof window === 'undefined' ? undefined : window.localStorage;
      if (box) box.setItem(key, on ? '1' : '0');
    } catch { /* 同上 */ }
  }

  /**
   * 字符串型设置（图库排序 / 时间范围 / 来源）：readFlag 只认 '1'/'0'，readSize 只认正数，
   * 都存不下 'sizeDesc' 这种键值，另给一对纯字符串读写（坏值一律退回 fallback）。
   */
  function readText(key, fallback) {
    try {
      const box = typeof window === 'undefined' ? undefined : window.localStorage;
      const value = box ? box.getItem(key) : null;
      if (typeof value === 'string' && value !== '') return value;
    } catch { /* 记不住只影响下次打开，不影响本次渲染 */ }
    return fallback;
  }

  function writeText(key, value) {
    try {
      const box = typeof window === 'undefined' ? undefined : window.localStorage;
      if (box) box.setItem(key, String(value));
    } catch { /* 同上 */ }
  }

  /** 把 meta 里所有字符串收进搜索袋（params 可能嵌对象 / 数组，深度封顶 4）。 */
  function collectStrings(value, bag, depth) {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === 'string') { if (value !== '') bag.push(value.toLowerCase()); return; }
    if (Array.isArray(value)) { for (const item of value) collectStrings(item, bag, depth + 1); return; }
    if (typeof value === 'object') { for (const item of Object.values(value)) collectStrings(item, bag, depth + 1); }
  }

  /** 一条产物的可搜文本：taskId / 文件名 / 侧车里的 recipe、name 与 params 字符串。 */
  function galleryHaystack(item) {
    const bag = [];
    if (!item || typeof item !== 'object') return bag;
    for (const value of [item.taskId, item.file, item.kind, item.name]) {
      if (typeof value === 'string' && value !== '') bag.push(value.toLowerCase());
    }
    const meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
    if (meta) {
      for (const value of [meta.recipe, meta.name, meta.label, meta.kind]) {
        if (typeof value === 'string' && value !== '') bag.push(value.toLowerCase());
      }
      collectStrings(meta.params, bag, 0);
    }
    return bag;
  }

  /**
   * 图库搜索：空查询 = 全部（只受 kind 管）；kind 与查询是交集。
   * 服务器已经按 kind 取过一份，这里再按同一规则过一遍，刷新前后行为才一致。
   */
  function filterGalleryItems(items, query, kind) {
    const list = Array.isArray(items) ? items : [];
    const wanted = kind === 'image' || kind === 'video' ? kind : 'all';
    const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
    return list.filter((item) => {
      if (wanted !== 'all' && (!item || item.kind !== wanted)) return false;
      if (needle === '') return true;
      return galleryHaystack(item).some((text) => text.includes(needle));
    });
  }

  /* ---------- 图库：排序 / 时间范围 / 来源 / 分组 / 分页 / 大小格式化（纯函数，离线可断言） ---------- */

  /** 图库一屏多少条（与任务记录的 JOB_PAGE_SIZE 同一套分页手感）。 */
  const GALLERY_PAGE_SIZE = 60;
  const GALLERY_SORT_KEY = 'dsh-comfy-studio:gallery-sort';
  const GALLERY_RANGE_KEY = 'dsh-comfy-studio:gallery-range';
  const GALLERY_SOURCE_KEY = 'dsh-comfy-studio:gallery-source';
/** 关联状态筛选：未关联栏就是 link=unlinked 的一次查询（服务端 facets 里带原因计数）。 */
const GALLERY_LINK_KEY = 'dsh-comfy-studio:gallery-link';
const GALLERY_LINKS = ['all', 'linked', 'unlinked'];
const GALLERY_LINK_LABEL = {all: '全部', linked: '已关联', unlinked: '未关联'};
  const GALLERY_GROUP_KEY = 'dsh-comfy-studio:gallery-group';
  const GALLERY_SORTS = ['new', 'old', 'sizeDesc', 'sizeAsc'];
  const GALLERY_RANGES = ['all', 'today', '7d', '30d'];
  const GALLERY_SOURCES = ['all', 'recipe', 'canvas', 'nometa'];
  const GALLERY_SORT_LABEL = {new: '最新优先', old: '最旧优先', sizeDesc: '大文件优先', sizeAsc: '小文件优先'};
  const GALLERY_RANGE_LABEL = {all: '全部时间', today: '今天', '7d': '7 天内', '30d': '30 天内'};
  const GALLERY_SOURCE_LABEL = {all: '全部来源', recipe: '配方产物', canvas: '画布产物', nometa: '无参数'};

  function galleryMs(item) {
    const at = Date.parse(String((item && item.mtime) || ''));
    return Number.isFinite(at) ? at : 0;
  }

  function gallerySizeOf(item) {
    const n = Number(item && item.size);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** 排序：时间/大小各两向；同值时按时间倒序兜底，顺序稳定，不会每次 render 抖动。 */
  function sortGalleryItems(items, sort) {
    const list = Array.isArray(items) ? items.slice() : [];
    const byTime = (a, b) => galleryMs(b) - galleryMs(a);
    if (sort === 'sizeDesc') return list.sort((a, b) => (gallerySizeOf(b) - gallerySizeOf(a)) || byTime(a, b));
    if (sort === 'sizeAsc') return list.sort((a, b) => (gallerySizeOf(a) - gallerySizeOf(b)) || byTime(a, b));
    if (sort === 'old') return list.sort((a, b) => -byTime(a, b));
    return list.sort(byTime);
  }

  /** 时间范围：今天按本地 0 点算，7d/30d 按滚动窗口算；其它值一律不筛。 */
  function galleryRangeFilter(items, range) {
    const list = Array.isArray(items) ? items : [];
    if (range !== 'today' && range !== '7d' && range !== '30d') return list;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const floor = range === 'today'
      ? startOfToday.getTime()
      : Date.now() - (range === '7d' ? 7 : 30) * 86400000;
    return list.filter((item) => galleryMs(item) >= floor);
  }

  /** 本地 0 点：图库的「今天」按用户时区算。 */
  function startOfTodayMs() {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  /** 一条产物落在哪个时间桶——与 groupGalleryByTime 的分组口径逐字一致。 */
  function galleryRangeBucket(at) {
    const t0 = startOfTodayMs();
    if (!Number.isFinite(at) || at <= 0) return 'older';
    if (at >= t0) return 'today';
    if (at >= t0 - 6 * 86400000) return '7d';
    if (at >= t0 - 29 * 86400000) return '30d';
    return 'older';
  }

  /** 时间范围筛选：7d 含今天，30d 含今天与 7d（与桶口径一致，不再用另一套滚动窗口）。 */
  function rangeInRange(bucket, range) {
    if (range === 'all') return true;
    if (range === 'today') return bucket === 'today';
    if (range === '7d') return bucket === 'today' || bucket === '7d';
    return bucket !== 'older';
  }

  /** 来源：画布产物的侧车恒为 null，配方产物靠 meta.recipe 识别。 */
  function gallerySourceFilter(items, source) {
    const list = Array.isArray(items) ? items : [];
    const hasMeta = (item) => Boolean(item && item.meta && typeof item.meta === 'object');
    if (source === 'canvas') return list.filter((item) => item && item.source === 'canvas');
    if (source === 'recipe') {
      return list.filter((item) => item && item.source !== 'canvas' && hasMeta(item)
        && typeof item.meta.recipe === 'string' && item.meta.recipe !== '');
    }
    if (source === 'nometa') return list.filter((item) => !hasMeta(item));
    return list;
  }

  /** 时间分组：今天 / 最近 7 天 / 最近 30 天 / 更早，只产出非空组。 */
  function groupGalleryByTime(items) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const t0 = startOfToday.getTime();
    const buckets = [
      {key: 'today', label: '今天', items: []},
      {key: '7d', label: '最近 7 天', items: []},
      {key: '30d', label: '最近 30 天', items: []},
      {key: 'older', label: '更早', items: []},
    ];
    for (const item of Array.isArray(items) ? items : []) {
      const at = galleryMs(item);
      const index = at >= t0 ? 0 : at >= t0 - 6 * 86400000 ? 1 : at >= t0 - 29 * 86400000 ? 2 : 3;
      buckets[index].items.push(item);
    }
    return buckets.filter((bucket) => bucket.items.length > 0);
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  /* --------------- Task 10：任务记录的纯函数（离线可断言） --------------- */

  const pad2 = (value) => String(value).padStart(2, '0');

  /** 配方任务的识别口径：workflowName 以 recipe: 开头（老记录没有 kind 字段）。 */
  function jobIsRecipe(job) {
    return Boolean(job) && typeof job === 'object' && /^recipe:/.test(String(job.workflowName ?? ''));
  }

  function jobGroupOf(job) {
    return jobIsRecipe(job) ? 'recipe' : 'canvas';
  }

  /** recipe:qwen-turbo -> 配方 · qwen-turbo；画布任务保留原名，空名给可读占位（不出现裸 known 之类）。 */
  function jobLabel(job) {
    const name = job && typeof job === 'object' ? String(job.workflowName ?? '').trim() : '';
    if (name === '') return '未命名工作流';
    const match = /^recipe:(.*)$/.exec(name);
    if (match === null) return name;
    const rest = match[1].trim();
    return '配方 · ' + (rest === '' ? '未命名' : rest);
  }

  /** 配方 id：落盘记录的 recipe → workflowName 前缀 → params.recipe 三路兜底。 */
  function jobRecipeId(job) {
    if (!job || typeof job !== 'object') return '';
    const direct = typeof job.recipe === 'string' ? job.recipe.trim() : '';
    if (direct !== '') return direct;
    const match = /^recipe:(.*)$/.exec(String(job.workflowName ?? '').trim());
    if (match !== null) {
      const id = match[1].trim();
      if (id !== '') return id;
    }
    const params = job.params && typeof job.params === 'object' && !Array.isArray(job.params) ? job.params : null;
    return params && typeof params.recipe === 'string' ? params.recipe.trim() : '';
  }

  /** 没有配方 id 时的替代品：从节点摘要里抄出可复现的关键参数（不假装有配方）。 */
  function jobKeyFacts(job) {
    const nodes = job && Array.isArray(job.nodes) ? job.nodes : [];
    const text = nodes.map((node) => String(node && node.summary ? node.summary : '')).join('；');
    const facts = [];
    const push = (label, re) => {
      const found = re.exec(text);
      if (found !== null) facts.push(label + ' ' + found[1]);
    };
    push('seed', /seed:\s*(\d+)/);
    push('steps', /steps:\s*(\d+)/);
    push('cfg', /cfg:\s*([\d.]+)/);
    push('尺寸', /(\d+×\d+)/);
    push('帧数', /frames:\s*(\d+)/);
    const prefix = /→\s*([^；]+)/.exec(text);
    if (prefix !== null) facts.push('前缀 ' + prefix[1].trim());
    return facts.slice(0, 6).join(' · ');
  }

  /** 分组：两桶各自保持输入的先后（服务端给的就是新→旧，不在这里重排）。 */
  function groupJobs(list) {
    const buckets = {recipe: [], canvas: []};
    if (!Array.isArray(list)) return buckets;
    for (const job of list) {
      if (!job || typeof job !== 'object') continue;
      (jobIsRecipe(job) ? buckets.recipe : buckets.canvas).push(job);
    }
    return buckets;
  }

  /**
   * 相对时间：刚刚 / N 分钟前 / 今天 HH:MM / 昨天 HH:MM / M月D日 HH:MM / YYYY-MM-DD。
   * now 可传入——纯函数才好用固定时间戳离线断言。
   */
  function relativeTime(at, nowMs) {
    const stamp = Date.parse(String(at ?? ''));
    if (!Number.isFinite(stamp)) return '时间未知';
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const diff = now - stamp;
    if (diff >= 0 && diff < 60 * 1000) return '刚刚';
    if (diff >= 0 && diff < 60 * 60 * 1000) return Math.floor(diff / (60 * 1000)) + ' 分钟前';
    const when = new Date(stamp);
    const today = new Date(now);
    const clock = pad2(when.getHours()) + ':' + pad2(when.getMinutes());
    const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (sameDay(when, today)) return '今天 ' + clock;
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (sameDay(when, yesterday)) return '昨天 ' + clock;
    if (when.getFullYear() === today.getFullYear()) return (when.getMonth() + 1) + '月' + when.getDate() + '日 ' + clock;
    return when.getFullYear() + '-' + pad2(when.getMonth() + 1) + '-' + pad2(when.getDate());
  }

  /** 一条记录的可搜日期串（本地时区）：2026-11-16 / 11-16 / 16:46。 */
  function jobDateTexts(job) {
    const stamp = Date.parse(String((job && job.at) ?? ''));
    if (!Number.isFinite(stamp)) return [];
    const when = new Date(stamp);
    const month = pad2(when.getMonth() + 1);
    const day = pad2(when.getDate());
    return [
      when.getFullYear() + '-' + month + '-' + day,
      month + '-' + day,
      pad2(when.getHours()) + ':' + pad2(when.getMinutes()),
    ];
  }

  /** 搜索：配方名 / 人类化标签包含、promptId 前缀、日期包含；空查询返回全部。 */
  function filterJobs(list, query) {
    const items = Array.isArray(list) ? list.filter((job) => job && typeof job === 'object') : [];
    const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
    if (needle === '') return items;
    return items.filter((job) => {
      const promptId = String(job.promptId ?? '').toLowerCase();
      if (promptId.startsWith(needle)) return true;
      if ([String(job.workflowName ?? ''), jobLabel(job)].some((text) => text.toLowerCase().includes(needle))) return true;
      return jobDateTexts(job).some((text) => text.includes(needle));
    });
  }

  /** 分页：只放行前 shown 条（坏值当 0，不退回全量）。 */
  function jobsPage(list, shown) {
    const items = Array.isArray(list) ? list : [];
    const count = Number.isFinite(Number(shown)) ? Math.max(0, Math.trunc(Number(shown))) : 0;
    return items.slice(0, count);
  }

  /**
   * 状态映射：绝不把裸 unknown 交给用户，也不再把「查不到」冒充成「详情已丢失」——
   * 查不到只是没记录状态，真丢了由结果 tab 单独说明。
   */
  function jobStatusText(status) {
    const raw = typeof status === 'string' ? status.trim() : '';
    if (raw === '' || raw.toLowerCase() === 'unknown') return '状态未记录';
    const known = {
      success: '完成', done: '完成', completed: '完成',
      error: '失败', failed: '失败',
      queued: '排队中', pending: '排队中', running: '生成中',
      cancelled: '已取消', canceled: '已取消',
      external: '外部提交', lost: '记录已丢失',
    };
    return known[raw.toLowerCase()] || raw;
  }

  /** 记录里已知的产物路径（老记录没有 files 字段，返回空数组）。 */
  function jobFiles(job) {
    const list = job && Array.isArray(job.files) ? job.files : [];
    return list.filter((path) => typeof path === 'string' && path.trim() !== '');
  }

  /** 缩略图地址：优先用 /api/… 播放地址，绝对路径按 stem 走 /output?id=；没有就返回空串（隐藏缩略图）。 */
  function jobThumbUrl(job) {
    for (const path of jobFiles(job)) {
      const text = path.trim();
      if (/^\/api\/comfy-studio\/(output|view)\?/.test(text)) return text;
      if (/^https?:\/\//i.test(text)) return text;
      const name = text.split(/[\\/]/).pop() || '';
      const stem = name.replace(/\.[^.]+$/, '');
      if (/^[A-Za-z0-9_-]{1,64}$/.test(stem)) return '/api/comfy-studio/output?id=' + encodeURIComponent(stem);
    }
    return '';
  }

  function jobThumbKind(job) {
    for (const path of jobFiles(job)) {
      if (/\.(mp4|webm|mkv|mov)$/i.test(path.trim())) return 'video';
    }
    return 'image';
  }

  /* --------------- 队列条目的可读化（纯函数，离线可断言） --------------- */

  const QUEUE_TEXT_KEYS = ['prompt', 'text'];
  const QUEUE_MODEL_KEYS = ['unet_name', 'ckpt_name', 'clip_name', 'vae_name', 'lora_name', 'image', 'video', 'filename'];
  const QUEUE_SEED_KEYS = ['seed', 'noise_seed'];
  const QUEUE_FRAME_KEYS = ['length', 'num_frames', 'frames'];

  /**
   * /queue 的 prompt 是 API 格式的节点图。队列条目原来只显示 promptId 前 8 位，
   * 用户根本认不出这是哪次任务；这里只摘「一眼能认出来」的那几个字段，
   * 不重建整张图（那件事由「查看」里的工作流详情负责）。
   */
  function queuePromptInfo(prompt) {
    const graph = prompt !== null && typeof prompt === 'object' && !Array.isArray(prompt) ? prompt : {};
    const ids = Object.keys(graph);
    const info = {
      nodeCount: ids.length, kind: '', text: '', model: '',
      steps: undefined, size: '', frames: undefined, fps: undefined, sampler: '', seed: undefined,
    };
    for (const id of ids) {
      const node = graph[id];
      const inputs = node !== null && typeof node === 'object' && node.inputs !== null && typeof node.inputs === 'object'
        ? node.inputs : {};
      const cls = node !== null && typeof node === 'object' && typeof node.class_type === 'string' ? node.class_type : '';
      const lower = cls.toLowerCase();
      if (info.kind !== 'video' && (lower.includes('savevideo') || lower.includes('createvideo'))) info.kind = 'video';
      if (info.kind === '' && lower.includes('saveimage')) info.kind = 'image';
      if (info.text === '') {
        for (const key of QUEUE_TEXT_KEYS) {
          if (typeof inputs[key] === 'string' && inputs[key].trim() !== '') { info.text = inputs[key].trim(); break; }
        }
      }
      if (info.steps === undefined && Number.isFinite(inputs.steps)) info.steps = inputs.steps;
      if (info.size === '' && Number.isFinite(inputs.width) && Number.isFinite(inputs.height)) {
        info.size = inputs.width + '×' + inputs.height;
      }
      if (info.frames === undefined) {
        for (const key of QUEUE_FRAME_KEYS) {
          if (Number.isFinite(inputs[key])) { info.frames = inputs[key]; break; }
        }
      }
      if (info.fps === undefined && Number.isFinite(inputs.fps)) info.fps = inputs.fps;
      if (info.sampler === '' && typeof inputs.sampler_name === 'string') info.sampler = inputs.sampler_name;
      if (info.seed === undefined) {
        for (const key of QUEUE_SEED_KEYS) {
          if (Number.isFinite(inputs[key])) { info.seed = inputs[key]; break; }
        }
      }
      if (info.model === '') {
        for (const key of QUEUE_MODEL_KEYS) {
          if (typeof inputs[key] === 'string' && inputs[key].trim() !== '') { info.model = inputs[key].trim(); break; }
        }
      }
    }
    return info;
  }

  /** 队列条目的参数摘要：只有真有值才出现，不往 UI 里写「—」凑数。 */
  function queueInfoBits(info) {
    const source = info !== null && typeof info === 'object' ? info : {};
    const bits = [];
    if (source.kind === 'video') bits.push('视频');
    else if (source.kind === 'image') bits.push('图像');
    if (Number.isFinite(source.nodeCount) && source.nodeCount > 0) bits.push(source.nodeCount + ' 节点');
    if (typeof source.size === 'string' && source.size !== '') bits.push(source.size);
    if (Number.isFinite(source.frames)) bits.push(source.frames + ' 帧');
    if (Number.isFinite(source.fps)) bits.push(source.fps + 'fps');
    if (Number.isFinite(source.steps)) bits.push(source.steps + ' 步');
    if (typeof source.sampler === 'string' && source.sampler !== '') bits.push(source.sampler);
    return bits;
  }

  /** 提示词片段：队列里最有用的一眼信息，压成一行，超长才截。 */
  function queueTextBrief(info, max) {
    const text = info !== null && typeof info === 'object' && typeof info.text === 'string'
      ? info.text.replace(/\s+/g, ' ').trim() : '';
    const cap = Number.isFinite(Number(max)) ? Math.max(0, Math.trunc(Number(max))) : 60;
    if (text === '') return '';
    return text.length > cap ? text.slice(0, cap) + '…' : text;
  }

  /** 进度文案：步数优先，退到百分比，再退到阶段词——三层都空也还有一句「进行中」。 */
  function queueProgressText(current) {
    const now = current !== null && typeof current === 'object' ? current : {};
    if (Number.isFinite(now.step) && Number.isFinite(now.totalSteps) && now.totalSteps > 0) {
      const percent = Number.isFinite(now.percent) ? Math.round(now.percent) : Math.round((now.step / now.totalSteps) * 100);
      return now.step + '/' + now.totalSteps + ' 步 ' + percent + '%';
    }
    if (Number.isFinite(now.percent)) return Math.round(now.percent) + '%';
    // 加载 / 解码阶段没有步数：这时候最有用的是「正在加载哪个模型、已经多久」，
    // 而不是一句「加载模型」。phaseText 由后端按日志算好（含已加载秒数）。
    if (typeof now.phaseText === 'string' && now.phaseText !== '') return now.phaseText;
    if (now.stage === 'loading') return '加载模型';
    return '进行中';
  }

  /* --------------- Task 15：运行记录的纯函数（离线可断言） --------------- */

  /** 时间点：MM-DD HH:MM:SS；解析不出来给 —（调用方不用自己判空）。 */
  function stampText(value) {
    const stamp = Date.parse(String(value === undefined || value === null ? '' : value));
    if (!Number.isFinite(stamp)) return '—';
    const when = new Date(stamp);
    return pad2(when.getMonth() + 1) + '-' + pad2(when.getDate()) + ' '
      + pad2(when.getHours()) + ':' + pad2(when.getMinutes()) + ':' + pad2(when.getSeconds());
  }

  /** 耗时：<1 秒 / 12 秒 / 1 分 15 秒 / 1 小时 05 分；没有值给空串（渲染层给 —）。 */
  function formatDuration(seconds) {
    if (seconds === null || seconds === undefined) return '';
    const value = Number(seconds);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value < 1) return '<1 秒';
    const total = Math.round(value);
    if (total < 60) return total + ' 秒';
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    if (minutes < 60) return minutes + ' 分 ' + pad2(rest) + ' 秒';
    return Math.floor(minutes / 60) + ' 小时 ' + pad2(minutes % 60) + ' 分';
  }

  /** 状态徽标：五态固定文案 + 语义令牌，绝不把裸 unknown 交给用户。 */
  function statusBadge(status) {
    const raw = typeof status === 'string' ? status.trim().toLowerCase() : '';
    if (raw === 'done' || raw === 'success' || raw === 'completed' || raw === 'complete') {
      return {key: 'done', text: '完成', className: 'cfs-badge ok', token: 'var(--cfs-ok)'};
    }
    if (raw === 'error' || raw === 'failed' || raw === 'failure') {
      return {key: 'error', text: '失败', className: 'cfs-badge danger', token: 'var(--cfs-danger)'};
    }
    if (raw === 'running' || raw === 'executing') {
      return {key: 'running', text: '运行中', className: 'cfs-badge warn', token: 'var(--cfs-warn)'};
    }
    if (raw === 'queued' || raw === 'pending' || raw === 'waiting') {
      return {key: 'queued', text: '排队', className: 'cfs-badge dim', token: 'var(--cfs-text-dim)'};
    }
    // 已失效：ComfyUI 重启或队列被清空后，这条任务既不在队列里、历史里也没有条目。
    // 它不是「失败」，所以单列一档，别再显示成「排队」让人以为还在等。
    if (raw === 'lost' || raw === 'orphan' || raw === 'stale') {
      return {key: 'lost', text: '已失效', className: 'cfs-badge danger', token: 'var(--cfs-danger)'};
    }
    return {key: 'unknown', text: '未知', className: 'cfs-badge dim', token: 'var(--cfs-text-dim)'};
  }

  /** 一次运行的来源：配方 · <id> / 画布 / 来源未知（缺字段一律归到最后一档）。 */
  function runSourceLabel(run) {
    const item = run && typeof run === 'object' ? run : {};
    const source = typeof item.source === 'string' ? item.source : '';
    if (source === 'recipe') {
      const recipe = typeof item.recipe === 'string' ? item.recipe.trim() : '';
      return '配方 · ' + (recipe === '' ? '未记录' : recipe);
    }
    if (source === 'canvas') return '画布';
    if (source === 'external') return '外部提交';
    return '来源未知';
  }

  /** 列表行的摘要：来源 · N 节点 · 已结束才带耗时。 */
  function runSummaryLine(run) {
    const item = run && typeof run === 'object' ? run : {};
    const pieces = [runSourceLabel(item)];
    const count = Number(item.nodeCount);
    if (Number.isFinite(count) && count > 0) pieces.push(Math.trunc(count) + ' 节点');
    const state = statusBadge(item.status).key;
    if (state === 'done' || state === 'error') {
      const duration = formatDuration(item.durationSec);
      if (duration !== '') pieces.push(duration);
    }
    return pieces.join(' · ');
  }

  /** 按 source 分三桶；缺字段 / 没见过的值一律进 unknown（顺序原样保留）。 */
  function groupRuns(list) {
    const buckets = {recipe: [], canvas: [], unknown: []};
    if (!Array.isArray(list)) return buckets;
    for (const run of list) {
      if (!run || typeof run !== 'object') continue;
      const source = run.source === 'recipe' ? 'recipe' : run.source === 'canvas' ? 'canvas' : 'unknown';
      buckets[source].push(run);
    }
    return buckets;
  }

  /** 产物地址：ComfyUI 侧的 /view（filename + subfolder + type，一律编码）。 */
  function outputUrl(filename, subfolder, type) {
    const name = String(filename === undefined || filename === null ? '' : filename);
    const folder = String(subfolder === undefined || subfolder === null ? '' : subfolder);
    const kind = String(type === undefined || type === null || type === '' ? 'output' : type);
    return '/api/comfy-studio/view?filename=' + encodeURIComponent(name)
      + '&subfolder=' + encodeURIComponent(folder) + '&type=' + encodeURIComponent(kind);
  }

  /** ComfyUI 的产物字段名（不同节点各用各的）。 */
  const OUTPUT_FIELDS = ['images', 'gifs', 'videos', 'video', 'audio', 'files'];
  const VIDEO_EXT = /\.(mp4|webm|mkv|mov|avi)$/i;
  const AUDIO_EXT = /\.(mp3|wav|flac|ogg|m4a)$/i;

  /** 产物类型：先看扩展名，再看服务端给的 type（不是所有节点都把视频放进 videos）。 */
  function outputKind(filename, type) {
    const name = String(filename === undefined || filename === null ? '' : filename);
    const hint = String(type === undefined || type === null ? '' : type);
    if (VIDEO_EXT.test(name) || VIDEO_EXT.test(hint)) return 'video';
    if (AUDIO_EXT.test(name)) return 'audio';
    return 'image';
  }

  /* ---------------------- 槽位级媒体预览 ----------------------
   * 画布上凡是有 IMAGE / VIDEO 输入输出的节点，都该直接看得到那张图 / 那段视频；
   * 不再只依赖「跑完贴在节点下面的结果贴条」。三个来源，按可信度排序：
   *   1) 槽位是媒体，节点自己填了文件名（LoadImage.image、VHS 的 video…）；
   *   2) 槽位是媒体且连了线：取上游这次运行的产物，取不到再退回上游自己的媒体文件名；
   *   3) 媒体输出槽：把本次运行的产物按 kind 顺序对到槽位上。
   */
  const MEDIA_FILE_EXT = /\.(png|jpe?g|webp|bmp|gif|avif|mp4|webm|mkv|mov|avi|m4v)$/i;

  /** 槽位类型 → 'image' | 'video'。IMAGE/MASK 这类逗号组合只看第一段。 */
  function slotMediaKind(type) {
    const raw = Array.isArray(type) ? type[0] : type;
    const head = String(raw === undefined || raw === null ? '' : raw).toUpperCase().split(/[,|]/)[0].trim();
    if (head === 'IMAGE') return 'image';
    if (head === 'VIDEO') return 'video';
    return '';
  }

  /** widget 值当媒体文件名：ComfyUI 的 /view 只认 input 目录内的相对名，'子目录/名' 要拆开。 */
  function mediaNameItem(value, kindWanted) {
    if (typeof value !== 'string') return null;
    const text = value.trim().replace(/^["']|["']$/g, '');
    if (text === '' || text.length > 512 || !MEDIA_FILE_EXT.test(text)) return null;
    const flat = text.replace(/\\/g, '/');
    const cut = flat.lastIndexOf('/');
    const filename = cut < 0 ? flat : flat.slice(cut + 1);
    const subfolder = cut < 0 ? '' : flat.slice(0, cut);
    // 绝对路径（C:/… 或 /home/…）不在 input 目录里，硬走 /view 只会 404。
    if (filename === '' || /^[A-Za-z]:/.test(subfolder) || subfolder.startsWith('/')) return null;
    const kind = outputKind(filename, '');
    if (kind !== 'image' && kind !== 'video') return null;
    if (kindWanted !== undefined && kindWanted !== null && kindWanted !== '' && kindWanted !== kind) return null;
    return {kind, url: outputUrl(filename, subfolder, 'input'), filename: text, subfolder, type: 'input'};
  }

  /** 节点自己填的媒体文件名：加载类节点没有产物，这个值就是唯一预览源。 */
  function ownMediaItem(node, def, kindWanted) {
    const inputs = (node && node.inputs) || {};
    // def 存在但缺 input 的节点（老工作流 / 自定义节点）不能让这里抛 TypeError：
    // PanelBoundary 一旦接住，整块 ComfyUI 面板会变成错误页。
    const hasSchema = Boolean(def && def.input);
    const specs = hasSchema ? {...(def.input.required || {}), ...(def.input.optional || {})} : {};
    const names = hasSchema ? Object.keys(specs) : Object.keys(inputs);
    // 有媒体输入槽的节点是「消费者」（ImageScale / SaveImage）：它的输出不该拿输入的
    // 文件名顶替。只有加载类节点（LoadImage / LoadVideo：媒体值就是文件名控件）才回退。
    const consumer = Object.keys(specs).some((name) => slotMediaKind(specs[name] && specs[name].type) !== '');
    if (consumer) return null;
    for (const name of names) {
      if (Array.isArray(inputs[name])) continue;
      const hit = mediaNameItem(inputs[name], kindWanted);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * 槽位级媒体解析：给定节点的某个输入槽，找出它此刻代表的图 / 视频。
   * env = {workflow, nodes: 节点定义表, outputs: Map(节点 id → 产物数组)}。
   * 连了线时按「上游本次产物 → 上游自身媒体文件名 → 再往上一跳（上限 3 跳）」找，
   * 于是 SaveImage 这种纯下游节点也能直接显示上游加载 / 生成的是哪张图。
   * 抽成纯函数：可单测，也不必在每次拖拽重渲染时重建闭包。
   */
  function slotMediaOf(env, nodeId, slotName, kindWanted) {
    const workflow = (env && env.workflow) || {};
    const defs = (env && env.nodes) || {};
    const produced = env && env.outputs instanceof Map ? env.outputs : new Map();
    const seen = new Set();
    // depth 是「跳数」，不是「访问过的节点数」：同一层的旁支不该把另一支的名额吃掉。
    const visit = (id, name, wanted, depth) => {
      const current = workflow[id];
      if (!current || !current.inputs) return null;
      const value = current.inputs[name];
      if (!Array.isArray(value)) return mediaNameItem(value, wanted);
      const fromId = String(value[0]);
      // 自连与成环都要挡住，否则画布上一条非法线就能把渲染拖进死循环。
      if (fromId === String(id) || seen.has(fromId)) return null;
      if (depth >= 3) return null;
      seen.add(fromId);
      try {
        const up = workflow[fromId];
        if (!up) return null;
        const upDef = defs[up.class_type];
        // 被引用的那个输出槽必须是媒体：LoadImage 有两个输出（IMAGE / MASK），
        // 一根接到 MASK 的线不该把那张图冒充成这个输入槽的内容。
        const slotIndex = Number(value[1]) || 0;
        const upOuts = upDef && Array.isArray(upDef.output) ? upDef.output : null;
        const outKind = upOuts ? slotMediaKind(upOuts[slotIndex]) : '';
        if (upOuts && upOuts.length > 0 && outKind === '') return null;
        const items = produced.get(fromId) || [];
        const hit = wanted ? items.find((item) => item && item.kind === wanted) : items[0];
        if (hit) return hit;
        const own = ownMediaItem(up, upDef, wanted || outKind);
        if (own) return own;
        const specs = upDef ? {...(upDef.input.required || {}), ...(upDef.input.optional || {})} : {};
        for (const upName of Object.keys(specs)) {
          if (!Array.isArray(up.inputs ? up.inputs[upName] : undefined)) continue;
          const deeper = visit(fromId, upName, wanted, depth + 1);
          if (deeper) return deeper;
        }
        return null;
      } finally {
        // 回溯时释放，兄弟分支才能各自走满自己的三跳。
        seen.delete(fromId);
      }
    };
    return visit(nodeId, slotName, kindWanted, 0);
  }

  /**
   * outputs -> 按节点分组的 [{nodeId, items, empty}]。
   * executed 里出现过、却没有产物的节点也会有一组（empty=true），渲染层据此说
   * 「该节点没有输出」——不让人以为面板漏画了一块。
   */
  function flattenOutputs(outputs, executed) {
    const groups = [];
    const seen = new Set();
    const table = outputs && typeof outputs === 'object' && !Array.isArray(outputs) ? outputs : {};
    for (const nodeId of Object.keys(table)) {
      const key = String(nodeId);
      seen.add(key);
      const value = table[nodeId];
      const items = [];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const field of OUTPUT_FIELDS) {
          const list = value[field];
          if (!Array.isArray(list)) continue;
          for (const entry of list) {
            if (!entry || typeof entry !== 'object') continue;
            const filename = typeof entry.filename === 'string' ? entry.filename.trim() : '';
            if (filename === '') continue;
            const subfolder = typeof entry.subfolder === 'string' ? entry.subfolder.trim() : '';
            const type = typeof entry.type === 'string' && entry.type.trim() !== '' ? entry.type.trim() : 'output';
            items.push({kind: outputKind(filename, type), url: outputUrl(filename, subfolder, type), filename, subfolder, type});
          }
        }
      }
      groups.push({nodeId: key, items, empty: items.length === 0});
    }
    const list = Array.isArray(executed) ? executed : executed && typeof executed === 'object' ? Object.keys(executed) : [];
    for (const raw of list) {
      const key = String(raw);
      if (seen.has(key)) continue;
      seen.add(key);
      groups.push({nodeId: key, items: [], empty: true});
    }
    return groups;
  }

  /** 参数值：字符串原样、数字/布尔转字符串、对象压一行 JSON（渲染层负责截断）。 */
  function paramValue(value) {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'string') return value === '' ? '（空）' : value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.length === 0 ? '（空）' : JSON.stringify(value);
    if (typeof value === 'object') {
      const text = JSON.stringify(value);
      return text === undefined ? '—' : text;
    }
    return String(value);
  }

  /** 搜索：配方 id / promptId 前缀 / 来源标签 / 日期；空查询返回全部。 */
  function filterRuns(list, query) {
    const items = Array.isArray(list) ? list.filter((run) => run && typeof run === 'object') : [];
    const needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase();
    if (needle === '') return items;
    return items.filter((run) => {
      const promptId = String(run.promptId === undefined || run.promptId === null ? '' : run.promptId).toLowerCase();
      if (promptId.startsWith(needle)) return true;
      const recipe = String(run.recipe === undefined || run.recipe === null ? '' : run.recipe).toLowerCase();
      if (recipe !== '' && recipe.includes(needle)) return true;
      if (runSourceLabel(run).toLowerCase().includes(needle)) return true;
      return jobDateTexts(run).some((text) => text.includes(needle));
    });
  }

  /** 老 job 记录 -> run 形状；legacy 标记让详情继续走旧的 /history 路径。 */
  function legacyToRun(job) {
    if (!job || typeof job !== 'object') return null;
    const recipe = jobRecipeId(job);
    const raw = typeof job.status === 'string' ? job.status.trim().toLowerCase() : '';
    const status = raw === 'success' || raw === 'done' || raw === 'completed'
      ? 'done'
      : raw === 'error' || raw === 'failed'
        ? 'error'
        : raw === 'queued' || raw === 'pending'
          ? 'queued'
          : raw === 'running'
            ? 'running'
            : 'unknown';
    return {
      promptId: String(job.promptId === undefined || job.promptId === null ? '' : job.promptId),
      at: job.at,
      source: jobGroupOf(job),
      kind: 'unknown',
      recipe: recipe === '' ? null : recipe,
      nodeCount: Number(job.nodeCount) || 0,
      status,
      startedAt: job.at,
      finishedAt: null,
      durationSec: null,
      executed: [],
      error: null,
      updatedAt: job.at,
      legacy: true,
      files: jobFiles(job),
    };
  }

  /**
   * 运行详情的全部内容：头部 -> 参数 -> 工作流 -> 输出 -> 错误。
   * 纯函数（不碰 hook、不读全局），只吃「持久化记录」这一份数据 —— 不调 live /history。
   * input 可以是详情壳 {phase, record, error}，也可以直接是记录本身。
   */
  function runDetailSections(input, view) {
    const options = view && typeof view === 'object' ? view : {};
    const wrapper = input && typeof input === 'object' ? input : null;
    const phase = wrapper && typeof wrapper.phase === 'string' ? wrapper.phase : 'ready';
    // 外壳三态优先：加载中 / 拉取失败的外壳也带 promptId，不能被当成「一条记录」。
    const record = phase === 'loading' || phase === 'error'
      ? (wrapper && wrapper.record && typeof wrapper.record === 'object' ? wrapper.record : null)
      : wrapper && wrapper.record && typeof wrapper.record === 'object'
        ? wrapper.record
        : wrapper && typeof wrapper.promptId === 'string'
          ? wrapper
          : null;
    const pick = (name) => (typeof options[name] === 'function' ? options[name] : () => {});
    const onCopy = pick('onCopy');
    const onPreview = pick('onPreview');
    const onToggleNodes = pick('onToggleNodes');
    const onRefresh = pick('onRefresh');
    const onClose = pick('onClose');
    // 级联删除的入口：删记录会连它名下全部产物一起删（服务端 deletion.js 负责，回收站可找回）。
    const onDelete = pick('onDelete');
    // 详情不再画图：图是画布的事，这里只给一张可读的节点表 + 一个「载入画布」入口。
    const onLoadCanvas = pick('onLoadCanvas');

    if (record === null) {
      if (phase === 'loading') {
        return [h('div', {key: 'loading', className: 'cfs-empty'}, '正在读取这条运行的完整记录…')];
      }
      const failure = wrapper && typeof wrapper.error === 'string' ? wrapper.error : '';
      if (failure !== '') {
        return [h('div', {key: 'failed', className: 'cfs-callout'}, h('b', {}, '读取失败 '), failure)];
      }
      return [h('div', {key: 'none', className: 'cfs-empty'}, '没有选中的运行记录')];
    }

    const badge = statusBadge(record.status);
    const outputTable = record.outputs && typeof record.outputs === 'object' && !Array.isArray(record.outputs) ? record.outputs : {};
    const nodeList = Array.isArray(record.nodes) ? record.nodes.filter((node) => node && typeof node === 'object') : [];
    const expanded = options.expanded === true;
    const shownNodes = expanded ? nodeList : nodeList.slice(0, NODE_FOLD_LIMIT);
    const groups = flattenOutputs(record.outputs, record.executed);
    const params = record.params && typeof record.params === 'object' && !Array.isArray(record.params) ? record.params : null;
    const duration = formatDuration(record.durationSec);
    const promptId = String(record.promptId === undefined || record.promptId === null ? '' : record.promptId);
    const startedAt = record.startedAt === undefined || record.startedAt === null ? record.at : record.startedAt;
    const recipe = typeof record.recipe === 'string' ? record.recipe.trim() : '';

    const head = h('div', {key: 'head', className: 'cfs-dhead'},
      h('span', {className: badge.className, title: '状态：' + badge.text}, badge.text),
      h('button', {
        key: 'pid', type: 'button', className: 'cfs-btn', style: {padding: '1px 6px'},
        title: '点击复制 promptId：' + promptId,
        onClick: () => onCopy(promptId),
      }, 'promptId ' + promptId.slice(0, 12) + '…'),
      h('span', {}, '开始 ' + stampText(startedAt)),
      h('span', {}, '结束 ' + (record.finishedAt ? stampText(record.finishedAt) : '—')),
      h('span', {}, '耗时 ' + (duration === '' ? '—' : duration)),
      h('span', {}, runSourceLabel(record)),
      recipe === '' ? null : h('span', {}, '配方 ' + recipe),
      badge.key === 'running'
        ? h('button', {
          key: 'refresh', type: 'button', className: 'cfs-btn', disabled: options.busy === true,
          onClick: () => onRefresh(promptId),
        }, '刷新')
        : null,
      record.workflow !== null && typeof record.workflow === 'object' && Object.keys(record.workflow).length > 0
        ? h('button', {
          key: 'tocanvas', type: 'button', className: 'cfs-btn p',
          title: '把这张图载入画布：在画布上看它跑到哪个节点、产出了什么',
          onClick: () => onLoadCanvas(record),
        }, '载入画布')
        : null,
      h('button', {
        key: 'del', type: 'button', className: 'cfs-btn',
        style: {marginLeft: 'auto', opacity: options.busy === true ? 0.5 : 1},
        title: '删除这条记录，并删掉它名下的全部产物（含中间产物；7 天内可从回收站找回）',
        disabled: options.busy === true,
        onClick: () => onDelete(promptId),
      }, '删除记录'),
      h('button', {key: 'close', type: 'button', className: 'cfs-btn', onClick: () => onClose(promptId)}, '关闭'));

    const flatParams = params === null
      ? (record.source === 'external'
        ? '外部提交（脚本/其它客户端直接 push 给 ComfyUI），参数在工作流里'
        : '画布提交，参数在工作流里')
      : Object.keys(params).length === 0 ? '这份记录没有参数（空对象）' : null;
    const paramsSection = h('div', {key: 'params', className: 'cfs-dsec'},
      h('h4', {}, '参数'),
      flatParams === null
        ? h('dl', {className: 'cfs-kv'}, ...Object.keys(params).flatMap((key) => [
          h('dt', {key: 'k:' + key}, key),
          h('dd', {key: 'v:' + key}, paramValue(params[key])),
        ]))
        : h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}}, flatParams));

    // 参数表视图：原来的表格一字未改，只是挪进 tableNode。
    const tableNode = nodeList.length === 0
      ? h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}}, '这份记录没有工作流')
      : h('div', {className: 'cfs-wfbox'},
        h('table', {className: 'cfs-wftable'},
          h('thead', {}, h('tr', {},
            h('th', {className: 'c1'}, 'id'),
            h('th', {className: 'c2'}, 'classType'),
            h('th', {}, 'summary'))),
          h('tbody', {}, ...shownNodes.map((node) => {
            const id = String(node.id === undefined || node.id === null ? '' : node.id);
            const hasOutput = Object.prototype.hasOwnProperty.call(outputTable, id);
            return h('tr', {key: 'node:' + id},
              h('td', {className: 'c1 id'}, id),
              h('td', {className: 'c2'}, String(node.classType === undefined || node.classType === null ? '—' : node.classType)),
              h('td', {className: 'sum'},
                hasOutput ? h('span', {className: 'cfs-chip'}, '有输出') : null,
                String(node.summary === undefined || node.summary === null ? '' : node.summary)));
          }))));
    const foldNode = nodeList.length > NODE_FOLD_LIMIT
      ? h('button', {
        key: 'fold', type: 'button', className: 'cfs-btn', style: {alignSelf: 'flex-start'},
        onClick: () => onToggleNodes(!expanded),
      }, expanded ? '收起' : '展开全部（' + nodeList.length + ' 节点）')
      : null;

    const workflowSection = h('div', {key: 'workflow', className: 'cfs-dsec'},
      h('h4', {},
        h('span', {}, '工作流 · ' + nodeList.length + ' 节点'),
        h('span', {className: 'cfs-tag'}, '要看图就「载入画布」')),
      tableNode,
      foldNode);

    const outputsSection = h('div', {key: 'outputs', className: 'cfs-dsec'},
      h('h4', {}, '输出'),
      groups.length === 0
        ? h('div', {className: 'cfs-empty', style: {padding: '2px 0', textAlign: 'left'}}, '这次运行没有产物')
        : h('div', {className: 'cfs-outgrid'}, ...groups.map((group) => h('div', {
          key: 'out:' + group.nodeId, className: 'cfs-outnode',
        },
          h('span', {}, '节点 ' + group.nodeId),
          group.items.length === 0
            ? h('span', {className: 'cfs-outempty'}, '该节点没有输出')
            : group.items.map((item, index) => (item.kind === 'video'
              ? h('video', {key: 'v:' + index, className: 'cfs-outvid', src: item.url, controls: true, preload: 'metadata'})
              : item.kind === 'audio'
                ? h('audio', {key: 'a:' + index, src: item.url, controls: true})
                : h('img', {
                  key: 'i:' + index, className: 'cfs-outimg', src: item.url, alt: item.filename,
                  loading: 'lazy', onClick: () => onPreview(item),
                })))))));

    const failure = record.error && typeof record.error === 'object' ? record.error : null;
    const errorSection = failure === null ? null : h('div', {key: 'error', className: 'cfs-callout'},
      h('b', {}, '执行失败 '),
      String(failure.message === undefined || failure.message === null || failure.message === ''
        ? '（ComfyUI 没给原因）' : failure.message),
      failure.nodeId === undefined || failure.nodeId === null || failure.nodeId === ''
        ? '' : ' · 节点 ' + String(failure.nodeId),
      failure.nodeType === undefined || failure.nodeType === null ? '' : '（' + String(failure.nodeType) + '）');

    return [head, paramsSection, workflowSection, outputsSection, errorSection].filter((item) => item !== null);
  }

  /**
   * 拖动节点：按「按下时的坐标 + 位移」算出新位置，返回新的工作流对象。
   * 抽成纯函数才能离线证明拖动真的落到了 __ui 上（不是只动了 ref）。
   */
  function dragNodes(workflow, base, dx, dy) {
    const next = {...workflow};
    if (!base || typeof base !== 'object') return next;
    for (const [id, start] of Object.entries(base)) {
      const node = next[id];
      if (!node || !start) continue;
      next[id] = {...node, __ui: {...node.__ui, x: start.x + dx, y: start.y + dy}};
    }
    return next;
  }

  /**
   * 指针拖拽：按下后把 pointermove / pointerup 挂到 window（capture 阶段，画布和
   * 表单控件抢不到），松手 / 取消 / 失焦时一并摘掉，不泄漏监听。preventDefault
   * 让拖动过程中不顺手选中页面文字。
   */
  function trackPointer(event, onMove, onEnd) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof window === 'undefined' || !window || typeof window.addEventListener !== 'function') {
      return () => {};
    }
    let done = false;
    const move = (next) => { if (!done) onMove(next); };
    const stop = () => {
      if (done) return;
      done = true;
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', stop, true);
      window.removeEventListener('pointercancel', stop, true);
      window.removeEventListener('blur', stop, true);
      if (typeof onEnd === 'function') onEnd();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', stop, true);
    window.addEventListener('pointercancel', stop, true);
    window.addEventListener('blur', stop, true);
    return stop;
  }

  /**
   * 什么都没记住时选中哪份配方：钉 qwen-turbo（最快），不是列表第一行 qwen-quality。
   * 记住过且还在库里就用记住的那份；偏好 id 不在库里就退回同 kind 第一份。
   */
  function pickDefaultRecipeId(items, storedId) {
    const list = Array.isArray(items) ? items : [];
    const stored = String(storedId === undefined || storedId === null ? '' : storedId);
    if (stored !== '' && list.some((item) => item.id === stored)) return stored;
    const preferred = list.find((item) => item.id === DEFAULT_RECIPE_BY_KIND.image);
    if (preferred) return preferred.id;
    const first = list.find((item) => item.kind === 'image') || list[0];
    return first ? first.id : '';
  }

  /**
   * 图库里没有侧车的产物点「用当前配方的默认值生成」时该选哪份配方：
   * image → 上次用的图像配方，否则 qwen-turbo；video → h3-turbo480。
   * 记住的是别的 kind 不算数；偏好 id 不在库里就退回同 kind 第一份。
   */
  function fallbackRecipeFor(kind, items, remembered) {
    const list = Array.isArray(items) ? items : [];
    const wanted = kind === 'video' ? 'video' : 'image';
    const kindOf = (item) => (item && item.kind === 'video' ? 'video' : 'image');
    const same = list.filter((item) => kindOf(item) === wanted);
    const saved = String(remembered === undefined || remembered === null ? '' : remembered);
    if (wanted === 'image' && saved !== '' && same.some((item) => item.id === saved)) return saved;
    const preferred = same.find((item) => item.id === DEFAULT_RECIPE_BY_KIND[wanted]);
    if (preferred) return preferred.id;
    if (same.length > 0) return same[0].id;
    return list.length > 0 ? list[0].id : '';
  }

  /** 每份配方一份草稿：{recipeId: values}。纯函数，切配方与离线探针走同一段逻辑。 */
  function draftStore(store, recipeId, values) {
    const next = {...(store && typeof store === 'object' ? store : {})};
    if (typeof recipeId !== 'string' || recipeId === '') return next;
    next[recipeId] = {...(values && typeof values === 'object' ? values : {})};
    return next;
  }

  /** 读某份配方的草稿；没改过就返回 undefined（= 用配方默认值）。 */
  function draftOf(store, recipeId) {
    if (!store || typeof store !== 'object') return undefined;
    if (typeof recipeId !== 'string' || recipeId === '' || !Object.hasOwn(store, recipeId)) return undefined;
    return {...store[recipeId]};
  }

  /** 生成成功后清掉该配方的草稿：再切回来看到的是配方默认值，不是上次那套参数。 */
  function dropDraft(store, recipeId) {
    const next = {...(store && typeof store === 'object' ? store : {})};
    if (typeof recipeId === 'string' && recipeId !== '') delete next[recipeId];
    return next;
  }

  /**
   * 生成中的按钮文案。recipe/run 是一次阻塞的 POST，拿不到 promptId 可跟，
   * 所以按队列快照说：有任务在跑 →「生成中 · N 秒」；只有排队 →「已排队 · N 秒」。
   */
  function generateStatusText(elapsedSeconds, snapshot) {
    const seconds = Math.max(0, Math.floor(Number(elapsedSeconds)) || 0);
    const running = snapshot && Array.isArray(snapshot.running) ? snapshot.running.length : 0;
    const pending = snapshot && Array.isArray(snapshot.pending) ? snapshot.pending.length : 0;
    if (running > 0) return '生成中 · ' + seconds + ' 秒';
    if (pending > 0) return '已排队 · ' + seconds + ' 秒';
    return seconds > 0 ? '生成中 · ' + seconds + ' 秒' : '已排队…';
  }

  /**
   * 手动重取 LoRA 列表：绕过 60 秒缓存，并让服务端也重取节点库（GET nodes?refresh=1）。
   * 用户搬进一个新 LoRA 后不用等缓存过期，也不用整页刷新。
   */
  function LoraRefresh({onRefresh, busy}) {
    const disabled = busy === true;
    return h('button', {
      className: 'cfs-btn',
      style: {padding: '2px 7px', fontSize: 10},
      disabled,
      title: '重新拉取 ComfyUI 的 LoRA 列表（绕过 60 秒缓存）',
      onClick: () => { if (typeof onRefresh === 'function') onRefresh(); },
    }, disabled ? '刷新中…' : '刷新');
  }

  /**
   * LoRA 多选：勾选行 + 每项权重滑杆（0–1，步 0.05，默认 0.8）。
   * 两种名字都能选：dsh/<sha>.safetensors 提交成 {sha, scale}，裸名字 / 子目录名
   * 提交成 {name, scale}（服务端按 LoraLoader.lora_name 直接吃）。
   */
  function LoraField({field, value, onChange, names, error, onRefresh, refreshing}) {
    const max = Number.isInteger(field.max) && field.max > 0 ? field.max : 4;
    const rows = Array.isArray(value) ? value : [];
    const [query, setQuery] = useState('');
    const chosen = new Set(rows.map((row) => row.name));
    const needle = query.trim().toLowerCase();
    const visible = needle === '' ? names : names.filter((name) => name.toLowerCase().includes(needle));

    function toggle(name, on) {
      if (!on) {
        onChange(rows.filter((row) => row.name !== name));
        return;
      }
      if (rows.length >= max || rows.some((row) => row.name === name)) return;
      onChange(rows.concat([{name, scale: 0.8}]));
    }
    function setScale(name, next) {
      const weight = Number(next);
      const safe = Number.isFinite(weight) ? Math.round(Math.min(1, Math.max(0, weight)) * 100) / 100 : 0.8;
      onChange(rows.map((row) => (row.name === name ? {name: row.name, scale: safe} : row)));
    }

    return h('div', {style: {display: 'flex', flexDirection: 'column', gap: 5}},
      h('div', {className: 'cfs-lorapick'},
        h('input', {className: 'cfs-search', style: {margin: 0, flex: 1, minWidth: 0}, value: query,
          placeholder: '搜索 LoRA…', onChange: (event) => setQuery(event.target.value)}),
        h(LoraRefresh, {onRefresh, busy: refreshing === true})),
      error !== '' ? h('div', {className: 'cfs-rhint cfs-warn'}, error) : null,
      h('div', {className: 'cfs-lorabox'},
        names.length === 0
          ? h('div', {className: 'cfs-rhint', style: {padding: 4}},
            error === '' ? 'LoRA 列表为空：ComfyUI 未运行，或 models/loras 下没有文件' : '（暂无选项）')
          : visible.length === 0
            ? h('div', {className: 'cfs-rhint', style: {padding: 4}}, '没有匹配的 LoRA')
            : visible.map((name) => {
              const usable = loraRefable(name);
              const picked = chosen.has(name);
              return h('label', {
                key: name,
                className: 'cfs-lorarow',
                style: {opacity: usable ? 1 : 0.42, cursor: usable ? 'pointer' : 'default'},
                title: usable ? name : name + '：名字含 .. 或绝对路径，服务端会拒',
              },
                h('input', {type: 'checkbox', checked: picked,
                  disabled: !usable || (!picked && rows.length >= max),
                  onChange: (event) => toggle(name, event.target.checked)}),
                h('b', {}, loraBaseName(name)));
            })),
      rows.length === 0 ? null : h('div', {style: {display: 'flex', flexDirection: 'column', gap: 4}},
        rows.map((row) => h('div', {key: 'w:' + row.name, className: 'cfs-lorarow'},
          h('b', {title: row.name}, loraBaseName(row.name)),
          h('input', {type: 'range', min: 0, max: 1, step: 0.05, value: row.scale,
            onChange: (event) => setScale(row.name, event.target.value)}),
          h('span', {className: 'cfs-tag', style: {width: 30, textAlign: 'right'}},
            Number(row.scale === undefined ? 0.8 : row.scale).toFixed(2)),
          h('button', {className: 'cfs-mini', title: '移除', onClick: () => toggle(row.name, false)}, '×')))),
      h('div', {className: 'cfs-rhint'},
        '已选 ' + rows.length + '/' + max + ' · 权重 0–1 步 0.05 · 默认 0.8'));
  }

  /**
   * 参考图：点选区或拖入图片 → 上传到 ComfyUI input/dsh/<sha>.png → 缩略图 + 可移除。
   * 上限取字段 max（默认 8）。1 张提交成 source_sha，2 张以上提交成 source_shas。
   */
  function ImagesField({field, value, onChange, onUpload, uploading}) {
    const max = Number.isInteger(field.max) && field.max > 0 ? field.max : 8;
    const shas = Array.isArray(value) ? value : [];
    const fileRef = useRef(null);
    const [drag, setDrag] = useState(false);

    function pick(files) {
      if (!files || files.length === 0) return;
      Promise.resolve(onUpload(files, field, shas)).catch(() => { /* 已用 toast 报过 */ });
    }

    return h('div', {style: {display: 'flex', flexDirection: 'column', gap: 5}},
      h('div', {
        className: 'cfs-drop' + (drag ? ' on' : ''),
        onClick: () => {
          if (!uploading && shas.length < max && fileRef.current) fileRef.current.click();
        },
        onDragOver: (event) => { event.preventDefault(); setDrag(true); },
        onDragLeave: () => setDrag(false),
        onDrop: (event) => {
          event.preventDefault();
          setDrag(false);
          if (uploading) return;
          pick(Array.from(event.dataTransfer ? event.dataTransfer.files : []));
        },
      }, uploading
        ? '上传中…'
        : shas.length >= max
          ? '已达上限 ' + max + ' 张'
          : '点这里选图，或把图片拖进来（最多 ' + max + ' 张）'),
      h('input', {type: 'file', accept: 'image/png,image/jpeg,image/webp', multiple: true,
        style: {display: 'none'}, ref: fileRef,
        onChange: (event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = '';
          pick(files);
        }}),
      shas.length === 0 ? null : h('div', {className: 'cfs-thumbs'},
        shas.map((sha) => h('div', {key: 'v:' + sha, className: 'cfs-thumbw', title: sha},
          h('img', {src: referenceUrl(sha), alt: sha.slice(0, 8)}),
          h('button', {title: '移除这张参考图',
            onClick: () => onChange(shas.filter((item) => item !== sha))}, '×')))),
      h('div', {className: 'cfs-rhint'},
        shas.length === 0
          ? '未选参考图 · 1 张 = 单图参考，2–8 张 = 多图编辑'
          : '已选 ' + shas.length + '/' + max + ' 张 · '
            + (shas.length === 1 ? '按 source_sha 提交' : '按 source_shas + reference_mode=edit 提交')),
      shas.length < 2
        ? null
        : h('div', {className: 'cfs-rhint'},
          '多图编辑约束：宽高须为 ' + EDIT_DIMENSION_STEP + ' 的倍数（如 1024×1024），'
          + '采样器固定 ' + EDIT_SCHEDULER + '；不符合的值提交时会自动收敛并提示'));
  }

  /** 一个字段的控件本体：9 种字段类型全覆盖（loras / images 走专用组件）。 */
  function CreatorControl({field, value, onChange, loraNames, loraError, onUpload, uploading, loraRefresh, loraRefreshing}) {
    if (field.type === 'textarea') {
      const rows = Number.isInteger(field.rows) && field.rows > 0 ? field.rows : 4;
      return h('textarea', {className: 'cfs-bignum cfs-textarea', style: {height: Math.max(58, rows * 18)},
        value: typeof value === 'string' ? value : '',
        onChange: (event) => onChange(event.target.value)});
    }
    if (field.type === 'text') {
      return h('input', {className: 'cfs-bignum', value: typeof value === 'string' ? value : '',
        onChange: (event) => onChange(event.target.value)});
    }
    if (field.type === 'int' || field.type === 'float' || field.type === 'seed') {
      const numeric = typeof value === 'number' && Number.isFinite(value) ? value : 0;
      return h('div', {style: {display: 'flex', alignItems: 'center', gap: 5}},
        h(NumberField, {
          kind: field.type === 'float' ? 'float' : 'int',
          value: numeric,
          step: field.step !== undefined ? field.step : field.type === 'float' ? 0.01 : 1,
          min: Number.isFinite(field.min) ? field.min : undefined,
          max: Number.isFinite(field.max) ? field.max : undefined,
          onChange,
        }),
        field.type === 'seed'
          ? h('button', {className: 'cfs-mini', style: {width: 'auto', padding: '0 6px'}, title: '写入一个随机种子',
              onClick: () => onChange(Math.floor(Math.random() * MAX_SEED))}, '随机')
          : null,
        field.type === 'seed'
          ? h('span', {className: 'cfs-tag', title: '-1 表示每次生成都随机；-1 之外是固定种子'},
              value === -1 ? '随机' : '固定')
          : null);
    }
    if (field.type === 'bool') {
      return h('label', {className: 'cfs-rcheck'},
        h('input', {type: 'checkbox', checked: value === true,
          onChange: (event) => onChange(event.target.checked)}),
        h('span', {className: 'cfs-tag'}, value === true ? '开' : '关'));
    }
    if (field.type === 'select') {
      const options = Array.isArray(field.options) ? field.options.map(String) : [];
      return h('select', {className: 'cfs-bignum', value: value === undefined || value === null ? '' : String(value),
        onChange: (event) => onChange(event.target.value)},
        options.length === 0 ? h('option', {value: ''}, '（无选项）') : null,
        options.map((option) => h('option', {key: option, value: option}, option)));
    }
    if (field.type === 'json' && field.jsonText !== undefined) {
      // 值是 JSON 文本的字段（regions_data 这类）：树编辑，提交形状仍是字符串。
      return h(JsonTextTree, {
        text: value, onChange, mode: field.jsonText,
        maxNodes: 600,
      });
    }
    if (field.type === 'json') {
      // 结构化参数：级联树直接编辑 / 原始 JSON 双视图，值原样交给提交层。
      return h(JsonTree, {
        value, onChange,
        rootKind: field.rootKind === 'array' ? 'array' : 'object',
        maxDepth: Number.isInteger(field.maxDepth) && field.maxDepth > 0 ? field.maxDepth : undefined,
        maxNodes: 600,
      });
    }
    if (field.type === 'loras') {
      return h(LoraField, {field, value, onChange,
        names: Array.isArray(loraNames) ? loraNames : [], error: loraError || '',
        onRefresh: loraRefresh, refreshing: loraRefreshing === true});
    }
    if (field.type === 'images') {
      return h(ImagesField, {field, value, onChange, onUpload, uploading: uploading === true});
    }
    return null;
  }

  /** 一行字段：label（必填带 *）+ 控件 + 类型专属提示（视频时长的帧网格）。 */
  function CreatorField({field, value, onChange, loraNames, loraError, onUpload, uploading, loraRefresh, loraRefreshing}) {
    const label = field.label || field.key;
    const hint = field.key === 'duration_seconds' ? durationHint(value) : null;
    return h('div', {className: 'cfs-field'},
      h('div', {className: 'cfs-label'},
        h('b', {}, label + (field.required ? ' *' : '')),
        field.bind ? h('i', {}, field.bind) : null),
      h(CreatorControl, {field, value, onChange, loraNames, loraError, onUpload, uploading, loraRefresh, loraRefreshing}),
      hint === null ? null : h('div', {className: 'cfs-rhint' + (hint.bad ? ' cfs-warn' : '')}, hint.text));
  }

  /**
   * 创作台：左 220px 配方列表（按 图像/视频 分组 + 搜索），右侧由 ui.fields 驱动的表单。
   * 自身一直挂载（切到工作流模式只 display:none），所以表单里改了一半的值切走再回来还在。
   */
  function CreatorPane({mode, onNotify, onGenerated, prefill, defaultsReq, sidebarWidth, onSidebarDrag, onSidebarReset}) {
    const [recipes, setRecipes] = useState([]);
    const [listError, setListError] = useState('');
    const [query, setQuery] = useState('');
    // 一份清单 + 类型筛选：图像与视频共用同一个入口，只是模型/节点图不同。
    const [kindFilter, setKindFilter] = useState(() => readText('dsh-comfy-studio:recipe-kind', 'all'));
    const [recipeId, setRecipeId] = useState('');
    const [fields, setFields] = useState([]);
    const [values, setValues] = useState({});
    const [generating, setGenerating] = useState(false);
    const [loraNames, setLoraNames] = useState([]);
    const [loraError, setLoraError] = useState('');
    const [uploading, setUploading] = useState(false);
    // 草稿落 localStorage：从工作流树点配方会重挂创作台，不能把没提交的表单改动丢掉。
    const [drafts, setDrafts] = useState(() => {
      try {
        const raw = readText(DRAFTS_KEY, '');
        if (raw === '') return {};
        const parsed = JSON.parse(raw);
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch { return {}; }
    });
    const [elapsed, setElapsed] = useState(0);
    const [queueInfo, setQueueInfo] = useState({running: [], pending: []});
    const [loraTick, setLoraTick] = useState(0);
    const [loraBusy, setLoraBusy] = useState(false);
    const appliedRef = useRef('');
    const prefillRef = useRef('');
    const defaultsRef = useRef('');
    const draftsRef = useRef({});
    // 刚在这份配方上生成成功：切走时不要把它重新存成草稿（否则「清空草稿」等于没清）。
    const cleanRef = useRef('');
    // 草稿读在副作用里，用 ref 镜像当前值，免得把 drafts 塞进 effect 依赖造成重复套用。
    draftsRef.current = drafts;

    useEffect(() => {
      try { writeText(DRAFTS_KEY, JSON.stringify(drafts)); } catch { /* 存不下不影响使用 */ }
    }, [drafts]);

    async function loadRecipeList() {
      try {
        const data = await api('GET', 'recipes');
        const items = data && Array.isArray(data.items) ? data.items : [];
        setRecipes(items);
        setListError(items.length === 0 ? '配方库是空的：~/.dsh/comfy-studio/recipes 下没有可读配方' : '');
        setRecipeId((current) => {
          if (current !== '' && items.some((item) => item.id === current)) return current;
          // 默认选 qwen-turbo（快的那个），并沿用用户上次选过的配方。
          return pickDefaultRecipeId(items, readStoredRecipe());
        });
      } catch (error) {
        setListError('配方列表加载失败：' + error.message);
        onNotify('配方列表加载失败：' + error.message, 'err');
      }
    }

    // 挂载时拉一次；每次切进创作模式再拉一次（配方可能刚被别的标签页改过）。
    useEffect(() => { loadRecipeList(); }, [mode]);

    /**
     * LoRA 选项只在表单里真有 loras 字段时才拉（GET nodes，模块内缓存 60 秒）。
     * - 打开面板时 ComfyUI 还没起来（names 空 / 请求失败）→ 8 秒后自动重试一次；
     * - 点「刷新」按钮 → loraTick 变化，重跑本 effect 并强制绕过缓存。
     * 离线时 nodes 为空，控件给「ComfyUI 未运行」而不是静默没有选项。
     */
    const wantLoras = fields.some((field) => field.type === 'loras');
    useEffect(() => {
      if (!wantLoras) return undefined;
      let alive = true;
      let retry = 0;
      const apply = (cache) => {
        setLoraNames(Array.isArray(cache.names) ? cache.names : []);
        setLoraError(cache.names.length === 0
          ? (cache.online ? 'LoRA 列表为空：ComfyUI 的 models/loras 下没有文件' : 'ComfyUI 未运行，LoRA 列表不可用')
          : '');
      };
      const run = (force, retryOnce) => {
        if (force) setLoraBusy(true);
        loadLoraList(force)
          .then((cache) => {
            if (!alive) return;
            apply(cache);
            // ComfyUI 是面板打开之后才起来的：只自动重试一次，别无限打服务端。
            if (retryOnce && cache.names.length === 0) {
              retry = setTimeout(() => { if (alive) run(true, false); }, LORA_RETRY_MS);
            }
          })
          .catch((error) => {
            if (!alive) return;
            setLoraError('LoRA 列表加载失败：' + error.message);
            if (retryOnce) retry = setTimeout(() => { if (alive) run(true, false); }, LORA_RETRY_MS);
          })
          .finally(() => { if (alive) setLoraBusy(false); });
      };
      run(loraTick > 0, true);
      return () => { alive = false; clearTimeout(retry); };
    }, [wantLoras, loraTick]);

    const selected = useMemo(() => recipes.find((item) => item.id === recipeId), [recipes, recipeId]);

    /**
     * 切到另一份配方前，把当前表单值按配方 id 存成草稿。切回来时（下面的 effect）
     * 优先读草稿，prompt / 尺寸这些用户打过的字不会被配方默认值冲掉。
     */
    function stashDraft() {
      if (recipeId === '') return;
      if (cleanRef.current === recipeId) return;
      setDrafts((store) => draftStore(store, recipeId, values));
    }

    function pickRecipe(id) {
      if (id === recipeId) return;
      stashDraft();
      cleanRef.current = '';
      rememberRecipe(id);
      setRecipeId(id);
    }

    /* ---------- 渲染器：配方 = 工作流 + 渲染方式 ---------- */

    // null = 跟随配方自带的 render（视频→节点图，图像→表单）；用户点切换后临时覆盖。
    const [viewOverride, setViewOverride] = useState(null);
    // 节点图需要 recipe.workflow，而列表是 slim 的（不带 workflow），所以选中后再拉一份全量。
    const [recipeFull, setRecipeFull] = useState(null);

    const selectedId = selected ? selected.id : '';
    const defaultView = selected && selected.render === 'graph' ? 'graph' : 'form';
    const activeView = viewOverride === 'graph' || viewOverride === 'form' ? viewOverride : defaultView;

    useEffect(() => { setViewOverride(null); }, [selectedId]);

    useEffect(() => {
      // 先清空：切配方/切视图时，上一份的节点图绝不能顶着新配方的名字继续显示。
      setRecipeFull(null);
      if (selectedId === '' || activeView !== 'graph') return undefined;
      let alive = true;
      (async () => {
        try {
          const data = await api('POST', 'recipe', {id: selectedId});
          if (!alive) return;
          if (data && data.workflow !== null && typeof data.workflow === 'object') setRecipeFull(data);
          else onNotify('这份配方没有可画的节点图，已停在参数视图', 'err');
        } catch (error) {
          // 失败不能静默：否则用户会以为看到的是新配方的图。
          if (alive) onNotify('读取节点图失败：' + error.message, 'err');
        }
      })();
      return () => { alive = false; };
    }, [selectedId, activeView]);

    useEffect(() => {
      if (!selected) return;
      // 列表重载会换掉对象身份，但同一份配方不该把用户改过的值冲掉。
      if (appliedRef.current === selected.id) return;
      appliedRef.current = selected.id;
      const list = selected.ui && Array.isArray(selected.ui.fields) ? selected.ui.fields : [];
      setFields(list);
      const draft = draftOf(draftsRef.current, selected.id);
      setValues(draft === undefined ? recipeFormValues(selected, list) : draft);
    }, [selected]);

    /**
     * 图库「用这些参数再生成」：Page 递进来 {token, recipe, params}。
     * 配方列表可能还没拉到，所以 recipes 变化时也重试；token 相同不重复套用。
     */
    useEffect(() => {
      if (!prefill || typeof prefill !== 'object') return;
      if (!prefill.recipe || prefill.token === prefillRef.current) return;
      const recipe = recipes.find((item) => item.id === prefill.recipe);
      if (!recipe) {
        if (recipes.length === 0) return; // 等配方列表回来再试
        prefillRef.current = prefill.token;
        onNotify('图库里记录的配方不在配方库：' + prefill.recipe, 'err');
        return;
      }
      prefillRef.current = prefill.token;
      const list = recipe.ui && Array.isArray(recipe.ui.fields) ? recipe.ui.fields : [];
      const params = prefill.params && typeof prefill.params === 'object' ? prefill.params : {};
      const next = recipeFormValues(recipe, list);
      for (const field of list) {
        if (field.type === 'loras') {
          next[field.key] = loraRowsFromParams(params[field.key]);
          continue;
        }
        if (field.type === 'images') {
          next[field.key] = referenceShasFromParams(params);
          continue;
        }
        if (Object.hasOwn(params, field.key)) next[field.key] = normalizeFieldValue(field, params[field.key]);
      }
      stashDraft();
      appliedRef.current = recipe.id;
      rememberRecipe(recipe.id);
      setRecipeId(recipe.id);
      setFields(list);
      setValues(next);
      onNotify('已回填「' + (recipe.label || recipe.name || recipe.id) + '」，确认参数后点生成');
    }, [prefill, recipes]);

    /**
     * 图库无侧车产物的「用当前配方的默认值生成」：Page 只给 kind，配方列表在这里，
     * 所以由创作台按 kind 选配方（image → 上次的图像配方或 qwen-turbo；video → h3-turbo480），
     * 填该配方的默认值，并清掉这份配方的草稿——不假装恢复那条产物的参数。
     */
    useEffect(() => {
      if (!defaultsReq || typeof defaultsReq !== 'object') return;
      if (!defaultsReq.token || defaultsReq.token === defaultsRef.current) return;
      if (recipes.length === 0) return; // 等配方列表回来再试
      defaultsRef.current = defaultsReq.token;
      const wanted = defaultsReq.kind === 'video' ? 'video' : 'image';
      const id = fallbackRecipeFor(wanted, recipes, readStoredRecipe());
      const recipe = recipes.find((item) => item.id === id);
      if (!recipe) {
        onNotify('配方库里没有可用的' + (wanted === 'video' ? '视频' : '图像') + '配方', 'err');
        return;
      }
      const list = recipe.ui && Array.isArray(recipe.ui.fields) ? recipe.ui.fields : [];
      appliedRef.current = recipe.id;
      setDrafts((store) => dropDraft(store, recipe.id));
      cleanRef.current = recipe.id;
      rememberRecipe(recipe.id);
      setRecipeId(recipe.id);
      setFields(list);
      setValues(recipeFormValues(recipe, list));
      onNotify('已选中「' + (recipe.label || recipe.name || recipe.id) + '」：参数是配方默认值，不是这条产物的参数');
    }, [defaultsReq, recipes]);

    const visible = useMemo(() => {
      const needle = query.trim().toLowerCase();
      const wanted = kindFilter === 'image' || kindFilter === 'video' ? kindFilter : 'all';
      return recipes.filter((item) => {
        if (!recipeMatchesKind(item, wanted)) return false;
        if (needle === '') return true;
        return (String(item.label || '') + ' ' + String(item.name || '') + ' ' + String(item.id || '')).toLowerCase().includes(needle);
      });
    }, [recipes, query, kindFilter]);

    // 计数按「产物」算：双输出配方会同时进图像和视频两档，加起来可能大于总数。
    const kindCounts = useMemo(() => {
      const bag = {all: recipes.length, image: 0, video: 0};
      for (const item of recipes) {
        if (recipeMatchesKind(item, 'image')) bag.image += 1;
        if (recipeMatchesKind(item, 'video')) bag.video += 1;
      }
      return bag;
    }, [recipes]);

    const grouped = useMemo(() => {
      const buckets = {image: [], video: []};
      for (const item of visible) (item.kind === 'video' ? buckets.video : buckets.image).push(item);
      return buckets;
    }, [visible]);

    function setFieldValue(key, next) {
      // 用户又动手改了：这份配方重新变成「有未保存的改动」，值得留草稿。
      cleanRef.current = '';
      setValues((current) => ({...current, [key]: next}));
    }

    /**
     * 参考图上传：每张先算 sha256，再以 <sha>.png 落到 ComfyUI 的 input/dsh/。
     * 逐张累加，到上限就停并提示；返回最新的 sha 列表。
     */
    async function uploadImages(files, field, current) {
      const max = Number.isInteger(field.max) && field.max > 0 ? field.max : 8;
      let list = Array.isArray(current) ? current.slice() : [];
      setUploading(true);
      try {
        for (const file of Array.from(files || [])) {
          if (list.length >= max) { onNotify('参考图最多 ' + max + ' 张', 'err'); break; }
          if (!/^image\//.test(String(file.type || ''))) { onNotify('只支持图片文件：' + file.name, 'err'); continue; }
          const sha = await uploadReference(file);
          const next = appendReference(list, sha, max);
          if (next.length === list.length) { onNotify('这张已经加过了：' + file.name); continue; }
          list = next;
          setFieldValue(field.key, list);
        }
        if (list.length > 0) onNotify('参考图已上传：' + list.length + ' 张');
      } catch (error) {
        onNotify('参考图上传失败：' + error.message, 'err');
      } finally {
        setUploading(false);
      }
      return list;
    }

    /**
     * 提交：逐字段序列化。
     * - loras → [{sha|name, scale}]（能取 sha 就取，服务端只吃 sha）
     * - images → 1 张写 source_sha，2–8 张写 source_shas（两者不能并存）
     * - seed 为 -1 → 换成随机非负 int32，服务端永远收不到 -1
     * - duration_seconds 越界 → 中文报错并中止，不静默截断
     */
    async function generate() {
      if (generating) return;
      if (recipeId === '') { onNotify('先选一份配方', 'err'); return; }
      const params = {};
      const missing = [];
      let randomSeed;
      for (const field of fields) {
        const raw = values[field.key];
        if (field.type === 'loras') {
          const refs = serializeLoras(raw);
          if (refs.length > 0) params[field.key] = refs;
          continue;
        }
        if (field.type === 'images') {
          Object.assign(params, serializeReferences(Array.isArray(raw) ? raw : []));
          continue;
        }
        if (raw === undefined || raw === null) continue;
        if (field.required && String(raw).trim() === '') {
          missing.push(field.label || field.key);
          continue;
        }
        if (field.type === 'seed') {
          const seed = resolveSeed(raw);
          if (Number(raw) < 0) randomSeed = seed;
          params[field.key] = seed;
          continue;
        }
        if (field.key === 'duration_seconds') {
          const seconds = Number(raw);
          if (!Number.isFinite(seconds) || seconds < H3_MIN_SECONDS || seconds > H3_MAX_SECONDS) {
            onNotify('视频时长必须在 ' + H3_MIN_SECONDS + '–' + H3_MAX_SECONDS + ' 秒之间（'
              + H3_MAX_SECONDS + ' 秒 = ' + H3_MAX_FRAMES + ' 帧上限），当前 ' + String(raw)
              + ' 秒会换算成 ' + framesForSeconds(raw) + ' 帧：不会自动截断，请改小或拆分镜头。', 'err');
            return;
          }
          params[field.key] = seconds;
          continue;
        }
        params[field.key] = raw;
      }
      if (missing.length > 0) { onNotify('请填写：' + missing.join('、'), 'err'); return; }
      // 2 张以上参考图走 reference_mode=edit：先收敛它那两条硬约束，再提交。
      // 图库「用这些参数再生成」也走这条路，所以多图任务的重跑同样不会再 400。
      const editNotes = editModeAdjust(params);
      if (editNotes.length > 0) onNotify('多图编辑约束已收敛：' + editNotes.join('；'));
      setElapsed(0);
      setQueueInfo({running: [], pending: []});
      setGenerating(true);
      try {
        const data = await api('POST', 'recipe/run', {recipe: recipeId, params});
        // files 是 [落盘路径, 播放地址] 两条指向同一个产物：只数落盘路径才是「几个文件」。
        const produced = Array.isArray(data.files)
          ? data.files.filter((item) => typeof item === 'string' && !item.startsWith('/api/')).length
          : (data.url ? 1 : 0);
        onNotify('生成完成 · ' + Number(data.elapsed_seconds || 0).toFixed(1) + ' 秒 · ' + produced + ' 个文件'
          + (randomSeed === undefined ? '' : ' · 种子 ' + randomSeed));
        if (Array.isArray(data.warnings) && data.warnings.length > 0) onNotify(data.warnings.slice(0, 3).join('\n'), 'err');
        // 生成成功就把这份配方的草稿清掉：再切回来看到的是配方默认值，不是刚才那套。
        // cleanRef 一起记上，免得切走时 stashDraft 又把它存回去。
        setDrafts((store) => dropDraft(store, recipeId));
        cleanRef.current = recipeId;
        onGenerated(data);
      } catch (error) {
        onNotify(error.message, 'err');
      } finally {
        setGenerating(false);
      }
    }

    /**
     * 生成中每 2 秒看一次队列：按钮从静态「生成中…」变成「已排队 / 生成中 · N 秒」。
     * 失败也只保留上一次状态，不打断这次生成；generating 变 false（完成或报错）时
     * effect 清理会停掉轮询，组件卸载时同样停。
     */
    useEffect(() => {
      if (!generating) return undefined;
      let alive = true;
      const startedAt = Date.now();
      const tick = async () => {
        try {
          const data = await api('GET', 'queue');
          if (!alive) return;
          setQueueInfo({
            running: data && Array.isArray(data.running) ? data.running : [],
            pending: data && Array.isArray(data.pending) ? data.pending : [],
          });
        } catch { /* 队列读不到就沿用上一份快照，别把生成中的提示变成报错 */ }
        if (alive) setElapsed(Math.floor((Date.now() - startedAt) / 1000));
      };
      tick();
      const timer = setInterval(tick, GENERATE_POLL_MS);
      return () => { alive = false; clearInterval(timer); };
    }, [generating]);

    const rowOf = (item) => h('div', {
      key: item.kind + ':' + item.id,
      className: 'cfs-item' + (item.id === recipeId ? ' on' : ''),
      onClick: () => pickRecipe(item.id),
    },
      h('span', {}, item.label || item.name || item.id),
      h('i', {}, recipeOutputLabel(item)));

    return h('div', {className: 'cfs-creator', style: mode === 'graph' ? {display: 'none'} : undefined},
      h('div', {className: 'cfs-rlist', style: {width: (sidebarWidth || SIDEBAR_DEFAULT) + 'px'}},
        h('span', {className: 'cfs-vsplit', title: '拖动改宽度 · 双击恢复 220px',
          onPointerDown: onSidebarDrag, onDoubleClick: onSidebarReset}),
        h('input', {className: 'cfs-search', value: query, placeholder: '搜索配方…',
          onChange: (event) => setQuery(event.target.value)}),
        h('div', {className: 'cfs-kfilter'},
          ...['all', 'image', 'video'].map((kind) => h('button', {
            key: kind,
            className: 'cfs-btn' + (kindFilter === kind ? ' p' : ''),
            style: {padding: '1px 7px'},
            onClick: () => { setKindFilter(kind); writeText('dsh-comfy-studio:recipe-kind', kind); },
          }, kind === 'all' ? '全部 ' + kindCounts.all : kind === 'image' ? '图像 ' + kindCounts.image : '视频 ' + kindCounts.video))),
        h('div', {className: 'cfs-scroll'},
          listError !== '' ? h('div', {className: 'cfs-empty'}, listError) : null,
          visible.length === 0 && listError === '' ? h('div', {className: 'cfs-empty'}, '没有匹配的配方') : null,
          grouped.image.length > 0
            ? h('div', {className: 'cfs-cat'}, RECIPE_KIND_LABEL.image + '（' + grouped.image.length + '）')
            : null,
          ...grouped.image.map(rowOf),
          grouped.video.length > 0
            ? h('div', {className: 'cfs-cat'}, RECIPE_KIND_LABEL.video + '（' + grouped.video.length + '）')
            : null,
          ...grouped.video.map(rowOf))),
      h('div', {className: 'cfs-rform'},
        h('div', {className: 'cfs-h'}, selected ? (selected.label || selected.name || selected.id) : '创作台'),
        selected === undefined ? null : h('div', {className: 'cfs-rview'},
          h('button', {className: 'cfs-btn' + (activeView === 'form' ? ' on' : ''), onClick: () => setViewOverride('form')}, '表单'),
          h('button', {className: 'cfs-btn' + (activeView === 'graph' ? ' on' : ''), onClick: () => setViewOverride('graph')}, '节点图'),
          h('span', {className: 'cfs-tag'},
            '默认 ' + (defaultView === 'graph' ? '节点图（视频配方）' : '表单（图像配方）')
            + (fields.length > 0 ? ' · ' + fields.length + ' 个可调参数' : ''))),
        h('div', {className: 'cfs-rbody'},
          selected === undefined
            ? h('div', {className: 'cfs-empty'}, '左栏选一份配方，这里就会出现它的表单。')
            : (activeView === 'graph'
              ? [
                h('div', {key: 'gview', className: 'cfs-rgraph'},
                  recipeFull
                    ? h(GraphPreview, {key: 'gp', workflow: recipeFull.workflow, defs: null, height: 320})
                    : h('div', {className: 'cfs-empty'}, '正在读取这张配方的节点图…'),
                  h('div', {className: 'cfs-tag'},
                    recipeFull
                      ? '配方本体：' + Object.keys(recipeFull.workflow || {}).length + ' 个节点（只读预览，连线与参数都在图上）'
                      : '')),
                ...fields.map((field) => h(CreatorField, {
                  key: field.key, field,
                  value: values[field.key],
                  onChange: (next) => setFieldValue(field.key, next),
                  loraNames,
                  loraError,
                  onUpload: uploadImages,
                  uploading,
                  loraRefresh: () => setLoraTick((count) => count + 1),
                  loraRefreshing: loraBusy,
                })),
              ]
              : (fields.length === 0
                ? h('div', {className: 'cfs-empty'}, '这份配方没有可编辑字段。')
                : fields.map((field) => h(CreatorField, {
                  key: field.key, field,
                  value: values[field.key],
                  onChange: (next) => setFieldValue(field.key, next),
                  loraNames,
                  loraError,
                  onUpload: uploadImages,
                  uploading,
                  loraRefresh: () => setLoraTick((count) => count + 1),
                  loraRefreshing: loraBusy,
                }))))),
        h('div', {className: 'cfs-rfoot'},
          h('button', {className: 'cfs-btn p', disabled: generating || uploading || recipeId === '', onClick: generate},
            generating ? generateStatusText(elapsed, queueInfo) : uploading ? '上传中…' : '生成'),
          h('span', {className: 'cfs-rhint'},
            selected && selected.output && selected.output.type
              ? '产物：' + (selected.output.type === 'video' ? '视频' : '图片') + ' · 生成后自动切到「结果」'
              : '')),
      ));
  }

  /**
   * 工作流工具条：只在工作流模式渲染。创作模式下画布是 display:none，但「运行」照样会把
   * 看不见的节点图提交出去（Fix2 之前就是这样），所以整排按钮在创作模式直接不渲染。
   */
  function GraphBar({mode, busy, online, name, onName, onNew, onLibrary, onImport, onExport,
    onSave, onValidate, onArrange, onInterrupt, onRun, fileRef, onFile}) {
    if (mode !== 'graph') return null;
    return h('span', {style: {display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap'}},
      h('input', {className: 'cfs-name', value: name === undefined || name === null ? '' : name,
        onChange: (event) => onName(event.target.value)}),
      h('button', {className: 'cfs-btn', onClick: onNew, title: '清空画布'}, '新建'),
      h('button', {className: 'cfs-btn', onClick: onLibrary}, '模板/库'),
      h('button', {className: 'cfs-btn', onClick: onImport}, '导入'),
      h('button', {className: 'cfs-btn', onClick: onExport}, '导出'),
      h('button', {className: 'cfs-btn', onClick: onSave, disabled: busy !== ''}, '存库'),
      h('button', {className: 'cfs-btn', onClick: onValidate, disabled: busy !== '' || !online}, '校验'),
      h('button', {className: 'cfs-btn', onClick: onArrange}, '自动排列'),
      h('button', {className: 'cfs-btn d', onClick: onInterrupt, disabled: !online}, '中断/清队'),
      h('button', {className: 'cfs-btn p', onClick: onRun, disabled: busy !== '' || !online}, busy || '运行'),
      h('input', {type: 'file', accept: 'application/json,.json', style: {display: 'none'}, ref: fileRef, onChange: onFile}));
  }

  /**
   * 图库格子：进入视口后才建真实媒体节点；视频在点「加载预览」之前连 <video> 都不建。
   * 原实现是每个视频格子都用一个 src 直指原文件的 <video>，一开图库就是几百个并发请求
   * 去拉几十 MB 的 mp4（preload=metadata 也会真发请求）。
   */
  const GalleryCell = memo(function GalleryCell({item, selected, checked, selectMode, onOpen, onDelete, onCheck}) {
    const boxRef = useRef(null);
    const [near, setNear] = useState(false);
    const [videoReady, setVideoReady] = useState(false);
    useEffect(() => {
      const node = boxRef.current;
      if (!node || typeof IntersectionObserver !== 'function') { setNear(true); return undefined; }
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) { setNear(true); io.disconnect(); }
        }
      }, {root: null, rootMargin: '240px'});
      io.observe(node);
      return () => io.disconnect();
    }, []);
    const isVideo = item.kind === 'video';
    const sizeText = formatBytes(item.size);
    const when = String(item.mtime || '').slice(0, 19).replace('T', ' ');
    return h('div', {
      ref: boxRef,
      className: 'cfs-gitem' + (selected ? ' on' : '') + (checked ? ' checked' : '') + (selectMode ? ' picking' : ''),
      role: 'listitem',
    },
      // 打开预览是一个真正的 <button>：Tab 能到，Enter / Space 能开（原来整格是 div+onClick）。
      // 选择模式下它变成「选它」：整格任意位置点击都只切选中，绝不打开预览。
      h('button', {
        type: 'button',
        className: 'cfs-gopen',
        title: selectMode
          ? (checked ? '已选中：点一下取消（Shift 连选）' : '点一下选中（Shift 连选）')
          : item.taskId + ' · ' + when + (sizeText ? ' · ' + sizeText : '') + '（Enter 打开预览）',
        'aria-label': (selectMode ? '选择 ' : '') + (isVideo ? '视频 ' : '图像 ') + item.taskId + ' ' + when + (checked ? '（已选中）' : ''),
        onClick: (event) => (selectMode ? onCheck(item, event) : onOpen(item)),
      },
        isVideo
          ? (videoReady
            ? h('video', {key: 'v', className: 'cfs-gthumb', src: item.url, muted: true, playsInline: true, preload: 'metadata'})
            : h('div', {key: 'p', className: 'cfs-gph'},
              h('span', {key: 'pl', className: 'cfs-gplay'}, '▶'),
              h('span', {key: 'b', role: 'button', tabIndex: 0, className: 'cfs-gload',
                title: selectMode ? '选择模式下点这里也算选中' : '加载视频预览',
                // 外层 .cfs-gopen 本身是 <button>：<button> 里再嵌 <button> 是非法 HTML，
                // 浏览器会拆节点、React 会告警，内层点击行为也不可预测。这里用 span 模拟按钮。
                onClick: (event) => {
                  event.stopPropagation();
                  // 选择模式里这个按钮不抢点击：仍然只切选中。
                  if (selectMode) onCheck(item, event);
                  else setVideoReady(true);
                },
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (selectMode) onCheck(item, event);
                  else setVideoReady(true);
                }}, selectMode ? '选择' : '加载预览')))
          : (near
            ? h('img', {key: 'i', className: 'cfs-gthumb', src: item.url, alt: '', loading: 'lazy', decoding: 'async'})
            : h('div', {key: 'p', className: 'cfs-gph'}))),
      item.source === 'canvas' ? h('span', {key: 'tag', className: 'cfs-gtag'}, '画布') : null,
      sizeText ? h('span', {key: 'sz', className: 'cfs-gsz'}, sizeText) : null,
      // 勾选框只在选择模式下出现（进入方式：点工具条上的「全选」）。
      selectMode
        ? h('button', {key: 'chk', type: 'button',
          className: 'cfs-gcheck' + (checked ? ' on' : ''),
          title: checked ? '取消选择（Shift 连选）' : '选择这条（Shift 连选）',
          'aria-pressed': checked,
          'aria-label': (checked ? '取消选择 ' : '选择 ') + item.taskId,
          onClick: (event) => { event.stopPropagation(); onCheck(item, event); }}, checked ? '✓' : '')
        : null,
      // 单条删除按钮不在选择模式里出现：那会儿点哪儿都只该改选中，避免误删。
      !selectMode && onDelete
        ? h('button', {key: 'del', type: 'button', className: 'cfs-gdel',
          title: '删除这条产物（文件与参数侧车），5 秒内可撤销',
          'aria-label': '删除 ' + item.taskId,
          onClick: (event) => { event.stopPropagation(); onDelete(item); }}, '✕')
        : null);
  });

  /**
   * 图库详情面板：有侧车就回填参数；没有侧车（创作台之前的产物）就诚实地说没记录，
   * 并给「用当前配方的默认值生成」——切到创作台、选中该 kind 最接近的配方，参数是
   * 配方默认值，不假装恢复了这条产物的参数。
   */
  function GalleryPanel({pick, meta, onReuse, onDefaults, onOpenViewer, onRecover, recovering, recovery}) {
    const kind = pick && pick.kind === 'video' ? 'video' : 'image';
    const taskId = String((pick && pick.taskId) || '');
    const canvasSource = Boolean(pick && pick.source === 'canvas');
    const recipeId = meta && typeof meta.recipe === 'string' && meta.recipe !== ''
      ? meta.recipe
      : (canvasSource ? '画布产物' : '未记录配方');
    const elapsed = meta && Number.isFinite(Number(meta.elapsed)) ? Number(meta.elapsed) : undefined;
    return h('div', {className: 'cfs-gpanel'},
      h('div', {className: 'cfs-glabelrow'},
        h('div', {className: 'cfs-glabeltxt'},
          h('div', {className: 'cfs-label'},
            h('b', {}, recipeId + ' · ' + taskId.slice(0, 8)),
            h('i', {}, String((pick && pick.mtime) || '').slice(0, 19).replace('T', ' ')))),
        h('button', {className: 'cfs-btn', disabled: !onOpenViewer,
          title: '用大图/播放器看这条产物（← → 翻页，Esc 关闭）',
          onClick: () => { if (onOpenViewer) onOpenViewer(pick); }}, '放大预览')),
      // 面板里给一条真正看得见的预览：原来只渲染参数 JSON，看不到产物本身。
      kind === 'video'
        ? h('video', {className: 'cfs-gpv', src: pick && pick.url, muted: true, playsInline: true, preload: 'metadata'})
        : h('img', {className: 'cfs-gpv', src: pick && pick.url, alt: taskId, loading: 'lazy'}),
      meta === null
        ? h('div', {},
          h('div', {className: 'cfs-rhint cfs-warn'},
            canvasSource
              ? '画布产物没有参数侧车（ComfyUI 直接落盘）：可从运行记录或 PNG 内嵌的 prompt 反查。'
              : '该产物生成于创作台之前，没有记录参数：可从运行记录或 PNG 内嵌的 prompt 反查。'),
          recovery === null || recovery === undefined
            ? null
            : h('div', {className: 'cfs-rhint' + (recovery.ok ? '' : ' cfs-warn')},
              (recovery.ok ? '✓ ' : '× ') + String(recovery.note || '')
                + (recovery.ok && recovery.workflow ? ' · ' + Object.keys(recovery.workflow).length + ' 节点' : '')
                + (recovery.ok && recovery.recipe ? ' · 配方 ' + recovery.recipe : '')))
        : h('pre', {className: 'cfs-params'}, JSON.stringify(meta.params, null, 2)),
      h('div', {style: {display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap'}},
        meta === null
          ? h('button', {className: 'cfs-btn p', disabled: recovering,
            title: '按运行记录 → PNG 内嵌 prompt → 参数侧车的顺序找回这条产物的节点图',
            onClick: () => { if (onRecover) onRecover(pick); }},
            recovering ? '反查中…' : '从产物反查工作流')
          : h('button', {className: 'cfs-btn p', onClick: () => onReuse(pick)}, '用这些参数再生成'),
        meta === null
          ? h('button', {className: 'cfs-btn', onClick: () => onDefaults(kind)}, '用当前配方的默认值生成')
          : null,
        h('a', {className: 'cfs-btn', href: (pick && pick.url) || '#', target: '_blank', rel: 'noreferrer'}, '打开原文件'),
        elapsed === undefined
          ? null
          : h('span', {className: 'cfs-tag'}, '耗时 ' + elapsed.toFixed(1) + ' 秒')));
  }

  /**
   * 任务记录块：「查看」永远不空白的那一半——时间 / promptId / 配方 / 节点数全部来自
   * 记录本身，不依赖 ComfyUI 的 /history；带 files 的记录再给一张缩略图。
   */
  function jobRecordNodes(job) {
    if (!job || typeof job !== 'object') return null;
    const url = jobThumbUrl(job);
    return h('div', {className: 'cfs-jrec'},
      url === ''
        ? null
        : h('a', {href: url, target: '_blank', rel: 'noreferrer'},
          jobThumbKind(job) === 'video'
            ? h('video', {className: 'cfs-jthumb', src: url, muted: true, preload: 'metadata'})
            : h('img', {className: 'cfs-jthumb', src: url, alt: String(job.promptId ?? '').slice(0, 8), loading: 'lazy'})),
      h('div', {},
        h('div', {}, '时间 ' + relativeTime(job.at)),
        h('div', {}, 'promptId ' + String(job.promptId ?? '')),
        h('div', {}, jobLabel(job) + ' · ' + (Number(job.nodeCount) || 0) + ' 节点'),
        h('div', {className: 'cfs-tag'},
          job.kind === 'recipe' ? '类别 配方' : job.kind === 'canvas' ? '类别 画布' : '类别 未记录')));
  }

  /**
   * 画布快捷键该不该响应：工作流模式一律响应；创作模式下画布是 display:none，
   * 只有焦点真的落在画布元素内才放行（隐藏元素拿不到焦点，所以实际上等于全部不响应）。
   */
  function canvasShortcutAllowed(mode, target, canvas) {
    if (mode === 'graph') return true;
    return Boolean(canvas && target && typeof canvas.contains === 'function' && canvas.contains(target));
  }

  /**
   * 渲染兜底：面板里任何一次抛错都不该把整个 main slot 打白。
   * 崩了就只换掉这一块，给一条能看懂的提示 + 重试/刷新，其它面板照常。
   */
  class PanelBoundary extends Component {
    constructor(props) {
      super(props);
      this.state = {error: null};
    }

    static getDerivedStateFromError(error) {
      return {error};
    }

    componentDidCatch(error, info) {
      try { console.error('[comfy-studio] 面板渲染出错：', error, info); } catch { /* 控制台不可用就算了 */ }
    }

    render() {
      const error = this.state.error;
      if (error === null || error === undefined) return this.props.children;
      const message = error && typeof error.message === 'string' && error.message !== ''
        ? error.message : String(error);
      return h('div', {className: 'cfs cfs-crash'},
        h('div', {className: 'cfs-crashbox'},
          h('b', {}, 'ComfyUI 面板渲染出错'),
          h('div', {className: 'cfs-crashmsg'}, message),
          h('div', {className: 'cfs-tag'},
            '其它面板不受影响。先点「重试」；一直失败就刷新页面，并把上面这句贴出来。'),
          h('div', {style: {display: 'flex', gap: 6, marginTop: 2}},
            h('button', {className: 'cfs-btn p', type: 'button',
              onClick: () => this.setState({error: null})}, '重试'),
            h('button', {className: 'cfs-btn', type: 'button',
              onClick: () => { try { window.location.reload(); } catch { /* 嵌入式环境可能禁止 */ } }}, '刷新页面'))));
    }
  }

  /** 注册进 main slot 的是这一层：Page 抛出的异常由 PanelBoundary 接住。 */
  function PageSafe() {
    return h(PanelBoundary, null, h(Page));
  }

  function Page() {
    // 主题：auto 跟随系统，dark / light 手动锁定；切换只改根节点 data-theme。
    const [themePref, themeResolved, cycleTheme] = useTheme();
    const [status, setStatus] = useState(undefined);
    const [nodes, setNodes] = useState({});
    // 画布当前承载的运行（从队列/记录载入时设置）：节点高亮、进度与产物都按它取。
    const [canvasRun, setCanvasRun] = useState(null);
    // 详情请求的序号：连点两条记录时，先发的那个回来得晚也不能覆盖后点的。
    const detailSeqRef = useRef(0);

    // 画布承载的运行跑完后，monitor 会转 idle（运行态的 live 产物随之消失），
    // 这里补拉一次落盘记录，把 record.outputs 接上——节点产物不该跑完就没了。
    const canvasPollId = canvasRun && typeof canvasRun.promptId === 'string' ? canvasRun.promptId : '';
    // 注意：从队列/记录载入运行中的任务时 record 已经存在（status=queued、outputs 为空），
    // 所以判据必须是「有没有产物」，不是「有没有 record」——否则补拉永远不会启动。
    const canvasHasOutputs = Boolean(canvasRun && canvasRun.record
      && canvasRun.record.outputs !== null && typeof canvasRun.record.outputs === 'object'
      && Object.keys(canvasRun.record.outputs).length > 0);
    useEffect(() => {
      if (canvasPollId === '' || canvasHasOutputs) return undefined;
      let alive = true;
      let tries = 0;
      const timer = setInterval(async () => {
        tries += 1;
        try {
          const data = await api('GET', 'run?id=' + encodeURIComponent(canvasPollId));
          if (!alive) return;
          if (data && typeof data === 'object' && Object.keys(data.outputs || {}).length > 0) {
            setCanvasRun((prev) => (prev && prev.promptId === canvasPollId ? {...prev, record: data} : prev));
            clearInterval(timer);
          }
        } catch { /* 还没落盘：下一轮再试 */ }
        if (tries >= 100) clearInterval(timer);
      }, 3000);
      return () => { alive = false; clearInterval(timer); };
    }, [canvasPollId, canvasHasOutputs]);
    const [workflow, setWorkflow] = useState({});
    const [name, setName] = useState('未命名工作流');
    // 创作台已下线，模式恒为工作流：GraphBar（含「运行」）只在 graph 模式渲染，
    // 初值若还是 'create'，首屏就没有运行入口。
    const [mode, setMode] = useState('graph');
    const [libId, setLibId] = useState(undefined);
    const [selected, setSelected] = useState([]);
    const [view, setView] = useState({x: 40, y: 24, k: 0.95});
    const [pending, setPending] = useState(null);
    const [queue, setQueue] = useState({running: [], pending: []});
    // 监控快照（GET monitor）：有任务在跑时顶栏显示「3/6 步 45% · VRAM 11.9G · RAM 31.2G」。
    const [live, setLive] = useState(undefined);
    const [jobs, setJobs] = useState([]);
    const [library, setLibrary] = useState([]);
    const [templates, setTemplates] = useState([]);
    // 配方也在同一个面板里列出来（创作台左栏太深，找配方时没人会想到去那儿）。
    const [recipeList, setRecipeList] = useState([]);
    // 两级：base 工作流 → 它下面的配方（host 的 GET recipes.groups）。
    const [recipeGroups, setRecipeGroups] = useState([]);
    // 统一工作流清单（模板 / 库 / 配方 base）：配方挂在各自的 signature 下面。
    const [workflowList, setWorkflowList] = useState([]);
    const [openGroups, setOpenGroups] = useState({});
    // 点配方要让创作台重新挂载一次，才会按「上次选择的配方」重新选中。
    const [creatorNonce, setCreatorNonce] = useState(0);
    // 库/模板/配方现在一共上百项，没搜索框找不动。
    const [libQuery, setLibQuery] = useState('');
    const [tab, setTab] = useState('queue');

    const [toast, setToast] = useState(null);
    const [busy, setBusy] = useState('');
    const [panning, setPanning] = useState(false);
    const [showBottom, setShowBottom] = useState(true);
    const [marquee, setMarquee] = useState(null);
    const [gallery, setGallery] = useState([]);
    const [galleryKind, setGalleryKind] = useState('all');
    const [gallerySel, setGallerySel] = useState('');
    const [galleryBusy, setGalleryBusy] = useState(false);
    // 首次加载 / 刷新 / 失败三态分开：刷新时不清空已有内容（清空会让整张网格闪一下）。
    const [galleryError, setGalleryError] = useState('');
    const [galleryLoaded, setGalleryLoaded] = useState(false);
    // UX pass：图库搜索 / 抽屉折叠 + 两条可拖拽面板尺寸。尺寸与折叠都从 localStorage
    // 恢复，缺值 / 坏值一律退回默认值（readSize / clamp* 负责兜底）。
    // 输入值立即响应、过滤值滞后 120ms（打字不卡）；两者不同就是「正在筛」。
    const [galleryQueryInput, setGalleryQueryInput] = useState('');
    const [galleryQuery, setGalleryQuery] = useState('');
    const [galleryFolded, setGalleryFolded] = useState(() => readFlag(GALLERY_FOLD_KEY, false));
    // 图库分类/排序/分页：排序、时间范围、来源、分组都持久化（readText/readFlag 兜底坏值），
    // 分页与运行记录同风格（页码 + 每页条数）：每次进来从头显示 60 条。
    const [gallerySort, setGallerySort] = useState(() => {
      const stored = readText(GALLERY_SORT_KEY, 'new');
      return GALLERY_SORTS.includes(stored) ? stored : 'new';
    });
    const [galleryRange, setGalleryRange] = useState(() => {
      const stored = readText(GALLERY_RANGE_KEY, 'all');
      return GALLERY_RANGES.includes(stored) ? stored : 'all';
    });
    const [gallerySource, setGallerySource] = useState(() => {
      const stored = readText(GALLERY_SOURCE_KEY, 'all');
      return GALLERY_SOURCES.includes(stored) ? stored : 'all';
    });
    const [galleryLink, setGalleryLink] = useState(() => {
      const stored = readText(GALLERY_LINK_KEY, 'all');
      return GALLERY_LINKS.includes(stored) ? stored : 'all';
    });
    const [galleryGroup, setGalleryGroup] = useState(() => readFlag(GALLERY_GROUP_KEY, false));
    // 分页状态全部来自服务端：page / pages / total / facets 都由 GET gallery 返回。
    const [galleryPageIndex, setGalleryPageIndex] = useState(1);
    const [galleryPages, setGalleryPages] = useState(1);
    const [galleryTotal, setGalleryTotal] = useState(0);
    const [galleryTotalAll, setGalleryTotalAll] = useState(0);
    const [galleryPageSize, setGalleryPageSize] = useState(GALLERY_PAGE_SIZE);
    // 选择模式：只有点了工具条上的「全选」才进来。进来后格子才长勾选框、整格点击只切选中。
    const [gallerySelectMode, setGallerySelectMode] = useState(false);
    const [galleryFacets, setGalleryFacets] = useState({
      kindCount: {all: 0, image: 0, video: 0},
      sourceCount: {all: 0, recipe: 0, canvas: 0, nometa: 0},
      rangeCount: {all: 0, today: 0, '7d': 0, '30d': 0},
      linkCount: {all: 0, linked: 0, unlinked: 0},
    });
    // 手动刷新 / 删除后补位：递增它就会重跑同一次请求。
    const [galleryReloadToken, setGalleryReloadToken] = useState(0);
    const galleryReqSeq = useRef(0);
    // 来源/时间/分组这些「低频筛选」收进抽屉，主行只留类型、搜索、排序、刷新。
    const [galleryFilterOpen, setGalleryFilterOpen] = useState(false);
    const [galleryView, setGalleryView] = useState(null);
    // 批量删除：选择模式 + 已勾选的产物（按 file 绝对路径去重，画布产物与 DSH 产物不会撞）。
    const [galleryChecked, setGalleryChecked] = useState([]);
    // Shift 连选的锚点（file）：不参与渲染，放 ref。
    const galleryAnchorRef = useRef('');
    // 待执行的删除：file → {timer, item, index}。乐观移除 + 5 秒撤销窗口。
    const galleryTrashRef = useRef(new Map());
    // 反查结果按 file 缓存：关掉详情再点回来不用重复请求。
    const [galleryRecovery, setGalleryRecovery] = useState({});
    const [galleryRecovering, setGalleryRecovering] = useState(false);
    // 预览浮窗的拖动位置：null = 居中；拖动过就记住视口坐标，避免挡住 DSH 的其它区域。
    const [galleryViewPos, setGalleryViewPos] = useState(null);
    const gvDragRef = useRef(null);
    // 预览浮层的焦点管理：容器（做焦点陷阱）、打开它的元素（关闭后还原焦点）。
    const galleryViewBoxRef = useRef(null);
    const galleryViewReturnRef = useRef(null);
    const [sidebarWidth, setSidebarWidth] = useState(() => clampSidebarWidth(readSize(SIDEBAR_STORE_KEY, SIDEBAR_DEFAULT)));
    const [bottomHeight, setBottomHeight] = useState(() => clampBottomHeight(readSize(BOTTOM_STORE_KEY, BOTTOM_DEFAULT)));
    const [prefill, setPrefill] = useState(null);
    const [defaultsReq, setDefaultsReq] = useState(null);
    // Task 10：任务记录的搜索 / 分页 / 两组折叠；图库的「包含画布产物」开关。
    // 折叠与开关都从 localStorage 恢复，缺值 / 坏值退回「展开 / 关」（readFlag 兜底）。
    const [jobQuery, setJobQuery] = useState('');
    // 运行记录改成真分页（与图库同一套翻页手感）：页码从 1 起，每页条数可调。
    const [runPageIndex, setRunPageIndex] = useState(1);
    const [runPageSize, setRunPageSize] = useState(JOB_PAGE_SIZE);
    const [jobAllFolded, setJobAllFolded] = useState(() => readFlag(JOB_ALL_FOLD_KEY, false));

    const [galleryCanvas, setGalleryCanvas] = useState(() => readFlag(GALLERY_CANVAS_KEY, false));
    // Task 15：运行记录列表（GET runs）+ 运行详情（GET run，只读持久化记录）。

    const [runs, setRuns] = useState([]);
    const [runsLegacy, setRunsLegacy] = useState(false);
    const [runSel, setRunSel] = useState('');
    const [runDetail, setRunDetail] = useState(null);
    const [runDetailBusy, setRunDetailBusy] = useState(false);
    const [detailExpanded, setDetailExpanded] = useState(false);
    // 详情区默认看图；选择记在 localStorage，别每次打开都重置。
    const [detailGraph, setDetailGraph] = useState(() => readFlag(DETAIL_GRAPH_KEY, true));
    const [preview, setPreview] = useState(null);

    const canvasRef = useRef(null);
    const wfRef = useRef({});
    const viewRef = useRef(view);
    const selectedRef = useRef(selected);
    const nodesRef = useRef(nodes);
    const undoRef = useRef([]);
    const redoRef = useRef([]);
    const dragRef = useRef(null);
    const clipRef = useRef(null);
    const fileRef = useRef(null);
    const toastTimer = useRef(0);
    // toast 的最新值放 ref：撤销按钮的回调用它取当前动作，不必把 notify 包进依赖。
    const toastRef = useRef(null);
    const toastSeq = useRef(0);
    const valueTimer = useRef(0);
    const saveRef = useRef(() => {});
    const nameRef = useRef(name);
    const libIdRef = useRef(libId);
    const modeRef = useRef(mode);

    wfRef.current = workflow;
    viewRef.current = view;
    selectedRef.current = selected;
    nodesRef.current = nodes;
    nameRef.current = name;
    libIdRef.current = libId;
    modeRef.current = mode;

    /* ------------------- 面板尺寸拖拽（侧栏 / 底部面板） ------------------- */

    /**
     * 侧栏宽度：按下时记起点，move 里按 dx 夹到 160–520，松手才写 localStorage。
     * 双击复位 220。画布模式（graph）有自己的左右栏，不读这个值。
     */
    function onSidebarDrag(event) {
      if (!event || event.button !== 0) return;
      event.stopPropagation();
      const startX = event.clientX;
      const base = sidebarWidth;
      let live = base;
      trackPointer(event, (move) => {
        live = clampSidebarWidth(base + (move.clientX - startX));
        setSidebarWidth(live);
      }, () => writeSize(SIDEBAR_STORE_KEY, live));
    }

    function resetSidebarWidth() {
      setSidebarWidth(SIDEBAR_DEFAULT);
      writeSize(SIDEBAR_STORE_KEY, SIDEBAR_DEFAULT);
    }

    /**
     * 底部面板高度：往上拖变高，夹到 100–560，双击复位 180。
     * 只存高度，不碰「收起/展开」——展开状态另有 setShowBottom 管。
     */
    function onBottomDrag(event) {
      if (!event || event.button !== 0) return;
      event.stopPropagation();
      const startY = event.clientY;
      const base = bottomHeight;
      let live = base;
      trackPointer(event, (move) => {
        live = clampBottomHeight(base + (startY - move.clientY));
        setBottomHeight(live);
      }, () => writeSize(BOTTOM_STORE_KEY, live));
    }

    function resetBottomHeight() {
      setBottomHeight(BOTTOM_DEFAULT);
      writeSize(BOTTOM_STORE_KEY, BOTTOM_DEFAULT);
    }

    /**
     * 提示条。action 给一个按钮（删除后的「撤销」），停留时长跟着撤销窗口走；
     * 没有 action 时仍是 3 秒（错误 7 秒）。带自增 id：同一条文案连点两次也重新计时。
     */
    function notify(message, kind, action) {
      clearTimeout(toastTimer.current);
      toastRef.current = {
        id: (toastSeq.current += 1),
        message,
        kind: action === undefined ? (kind || 'ok') : 'undo',
        ...(action === undefined ? {} : {action}),
      };
      setToast(toastRef.current);
      toastTimer.current = setTimeout(() => setToast(null), action === undefined ? (kind === 'err' ? 7000 : 3000) : 5200);
    }

    useEffect(() => () => {
      clearTimeout(toastTimer.current);
      clearTimeout(valueTimer.current);
      // 还没到点的删除要在卸载前立刻提交：删除意图已经表达过，不能因为切面板就悄悄取消。
      const batches = new Set();
      for (const entry of galleryTrashRef.current.values()) batches.add(entry.batchId);
      for (const batchId of batches) void commitGalleryDelete(batchId);
    }, []);

    function pushUndo() {
      // 连选中态一起存：撤销后还能接着对同一批节点操作。
      undoRef.current.push(JSON.stringify({wf: wfRef.current, sel: selectedRef.current}));
      if (undoRef.current.length > 80) undoRef.current.shift();
      redoRef.current = [];
    }

    function applySnapshot(text) {
      const snapshot = JSON.parse(text);
      const restored = snapshot && snapshot.wf ? snapshot.wf : snapshot;
      const selection = snapshot && Array.isArray(snapshot.sel) ? snapshot.sel : [];
      setWorkflow(restored);
      setSelected(selection.filter((id) => restored[id] !== undefined));
      // 撤销/重做换的也是另一张图：运行态一起清掉。
      setCanvasRun(null);
    }

    function undo() {
      // 参数编辑的 700ms 合并窗口必须一起关掉，否则接下来的编辑不会入栈。
      clearTimeout(valueTimer.current);
      valueTimer.current = 0;
      const text = undoRef.current.pop();
      if (text === undefined) return;
      redoRef.current.push(JSON.stringify({wf: wfRef.current, sel: selectedRef.current}));
      applySnapshot(text);
    }

    function redo() {
      clearTimeout(valueTimer.current);
      valueTimer.current = 0;
      const text = redoRef.current.pop();
      if (text === undefined) return;
      undoRef.current.push(JSON.stringify({wf: wfRef.current, sel: selectedRef.current}));
      applySnapshot(text);
    }

    /* ------------------------- data loading ------------------------- */

    async function loadStatus(refresh) {
      try {
        const data = await api('GET', 'status' + (refresh ? '?refresh=1' : ''));
        setStatus(data);
        return data;
      } catch (error) {
        setStatus({online: false, hint: error.message});
        return undefined;
      }
    }

    async function loadNodes(refresh) {
      try {
        const data = await api('GET', 'nodes' + (refresh ? '?refresh=1' : ''));
        setNodes(data.nodes || {});
        if (!data.online) notify('节点库为空：ComfyUI 未运行', 'err');
      } catch (error) {
        notify('拉取节点库失败：' + error.message, 'err');
      }
    }

    async function loadQueue() {
      try {
        const data = await api('GET', 'queue');
        setQueue({running: data.running || [], pending: data.pending || []});
      } catch { /* offline is fine */ }
    }

    /** 老接口 GET jobs：只在 runs 一条都没有时兜底（新运行都带完整记录）。 */
    async function loadJobs() {
      try {
        const data = await api('GET', 'jobs');
        const items = data && Array.isArray(data.items) ? data.items : [];
        setJobs(items);
        setRuns(items.map((job) => legacyToRun(job)).filter(Boolean));
        setRunsLegacy(items.length > 0);
        return items;
      } catch {
        return [];
      }
    }

    /** 运行记录列表：GET runs（轻量：没有 workflow / outputs）；空则回退老 jobs。 */
    async function loadRuns() {
      try {
        const data = await api('GET', 'runs?limit=' + RUN_LIST_LIMIT);
        const items = data && Array.isArray(data.items) ? data.items : [];
        if (items.length > 0) {
          setRuns(items);
          setRunsLegacy(false);
          return;
        }
        await loadJobs();
      } catch {
        await loadJobs();
      }
    }

    /**
     * 删一条运行记录（POST runs/delete）：服务端会先 cancel、再清 tombstone 清单里的产物、
     * 最后删记录。确认框把后果说清楚，删完同步刷新图库（产物已经不在盘上了）。
     */
    async function deleteRunRecord(pid) {
      const id = String(pid === undefined || pid === null ? '' : pid);
      if (id === '') return;
      const ask = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('删除这条任务记录？\n\n它名下的所有产物（含中间产物）会一起删除；\n7 天内可以在图库的回收站里找回。')
        : true;
      if (!ask) return;
      try {
        const result = await api('POST', 'runs/delete', {id});
        const count = result && Array.isArray(result.deletedOutputs) ? result.deletedOutputs.length : 0;
        notify('已删除记录，并清掉 ' + count + ' 个产物');
        setRunSel('');
        setRunDetail(null);
        await loadRuns();
        setGalleryReloadToken((n) => n + 1);
      } catch (error) {
        notify('删除失败：' + (error && error.message ? error.message : String(error)), 'err');
      }
    }

    /**
     * 运行详情：GET run?id= —— 只读服务端持久化的那条记录，不碰 ComfyUI 的 live /history。
     * quiet=true 用于「运行中」的刷新：不清屏，失败了也保留上一份记录。
     */
    async function loadRunDetail(promptId, quiet) {
      const id = String(promptId === undefined || promptId === null ? '' : promptId);
      if (id === '') return;
      setRunSel(id);
      setDetailExpanded(false);
      if (quiet !== true) setRunDetail({phase: 'loading', promptId: id, record: null, error: ''});
      setRunDetailBusy(true);
      const seq = ++detailSeqRef.current;
      try {
        const data = await api('GET', 'run?id=' + encodeURIComponent(id));
        if (seq !== detailSeqRef.current) return undefined;   // 期间又点了别的记录
        setRunDetail({phase: 'ready', promptId: id, record: data, error: ''});
        return data;
      } catch (error) {
        if (seq !== detailSeqRef.current) return undefined;
        // 刷新失败不清屏：还在用上一次读到的记录，只提醒一句。
        if (quiet === true) notify('刷新失败（先看上一次读到的记录）：' + error.message, 'err');
        else setRunDetail({phase: 'error', promptId: id, record: null, error: error.message});
      } finally {
        setRunDetailBusy(false);
      }
    }

    /** 头部 promptId：点一下就复制（拿不到剪贴板就把整串交给用户自己选）。 */
    function copyPromptId(promptId) {
      const text = String(promptId === undefined || promptId === null ? '' : promptId);
      if (text === '') return;
      const clip = typeof navigator !== 'undefined' && navigator.clipboard ? navigator.clipboard : null;
      if (clip && typeof clip.writeText === 'function') {
        clip.writeText(text)
          .then(() => notify('已复制 promptId ' + text))
          .catch(() => notify('复制失败，手动选中即可：' + text, 'err'));
        return;
      }
      notify('这个环境不允许自动复制，手动选中即可：' + text, 'err');
    }

    /**
     * 图库：GET gallery?limit=200&kind=&canvas=1 → 网格。kind 为空表示「全部」。
     * canvas 不传就沿用面板上的开关状态；只有开关打开才追加画布产物（默认关，行为不变）。
     */
    /**
     * 拉当前页。筛选 / 排序 / 分页全部拼进查询串交给服务端——前端不再对整库做过滤排序。
     * 请求序号防竞态：连点筛选时先发的请求回来晚了，也不能覆盖后点的结果。
     */
    async function loadGallery(options = {}) {
      // 有待删批次就先落盘：撤销窗口里服务端还没删，直接请求会把它们又拉回来。
      if (galleryTrashRef.current.size > 0) await flushPendingGalleryDeletes();
      const seq = (galleryReqSeq.current += 1);
      const query = [
        'page=' + encodeURIComponent(String(galleryPageIndex)),
        'limit=' + encodeURIComponent(String(galleryPageSize)),
        // 「全部」按老约定不发这个参数：空 = 全部，后端不会因为收到 all 而挑刺。
        ...(galleryKind === 'all' ? [] : ['kind=' + encodeURIComponent(galleryKind)]),
        'source=' + encodeURIComponent(gallerySource),
        ...(galleryLink === 'all' ? [] : ['link=' + encodeURIComponent(galleryLink)]),
        'range=' + encodeURIComponent(galleryRange),
        'sort=' + encodeURIComponent(gallerySort),
        ...(galleryQuery.trim() === '' ? [] : ['q=' + encodeURIComponent(galleryQuery.trim())]),
        ...(galleryCanvas ? ['canvas=1'] : []),
        ...(options.fresh === true ? ['fresh=1'] : []),
      ].join('&');
      setGalleryBusy(true);
      setGalleryError('');
      try {
        const data = await api('GET', 'gallery?' + query);
        if (seq !== galleryReqSeq.current) return;
        setGallery(data && Array.isArray(data.items) ? data.items : []);
        setGalleryPages(Number.isFinite(data && data.pages) ? data.pages : 1);
        setGalleryTotal(Number.isFinite(data && data.total) ? data.total : 0);
        setGalleryTotalAll(Number.isFinite(data && data.totalAll) ? data.totalAll : 0);
        if (data && data.facets && typeof data.facets === 'object') setGalleryFacets(data.facets);
        // 服务端会把越界页夹回最后一页：本地页码跟着走，否则「下一页」会一直请求同一个值。
        if (Number.isFinite(data && data.page) && data.page !== galleryPageIndex) setGalleryPageIndex(data.page);
        setGalleryLoaded(true);
      } catch (error) {
        // 失败不再只弹一条会消失的 toast：错误留在网格位置，并给重试。
        if (seq === galleryReqSeq.current) setGalleryError(error && error.message ? error.message : String(error));
      } finally {
        if (seq === galleryReqSeq.current) setGalleryBusy(false);
      }
    }

    // 任何筛选 / 排序 / 页码 / 每页条数变化，以及手动刷新，都只走这一处请求。
    useEffect(() => {
      void loadGallery();
    }, [galleryPageIndex, galleryPageSize, galleryKind, gallerySource, galleryLink, galleryRange,
      gallerySort, galleryQuery, galleryCanvas, galleryReloadToken]);

    /**
     * 回填参数：把侧车里的 params 按配方的 bind 写进对应节点的 inputs，再载入画布。
     * 只回填标量（字符串/数字/布尔）——数组/对象（loras、参考图等）原样写在节点里才安全，
     * 硬塞会把图写坏；跳过的数量会在提示里说清楚，不假装全量恢复。
     */
    async function applyRecipeParams(recipeId, params) {
      const id = String(recipeId === undefined || recipeId === null ? '' : recipeId).trim();
      if (id === '') return false;
      try {
        const data = await api('POST', 'recipe', {id});
        if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份配方没有节点图');
        const workflow = JSON.parse(JSON.stringify(data.workflow));
        const bind = data.bind !== null && typeof data.bind === 'object' ? data.bind : {};
        const source = params !== null && typeof params === 'object' ? params : {};
        let applied = 0;
        let skipped = 0;
        for (const [key, target] of Object.entries(bind)) {
          if (!Object.hasOwn(source, key)) continue;
          const value = source[key];
          if (value === null || typeof value === 'object') { skipped += 1; continue; }
          const ref = typeof target === 'string' ? target.split('.') : [];
          if (ref.length !== 2) { skipped += 1; continue; }
          const node = workflow[ref[0]];
          if (!node || node.inputs === null || typeof node.inputs !== 'object') { skipped += 1; continue; }
          node.inputs[ref[1]] = value;
          applied += 1;
        }
        const label = data.label || data.name || id;
        const ok = openWorkflowOnCanvas(workflow, label + ' · 配方');
        if (ok) {
          setShowBottom(false);
          notify('已载入配方「' + label + '」：回填 ' + applied + ' 个参数'
            + (skipped > 0 ? '，' + skipped + ' 个结构化参数请在该节点上确认' : ''));
        }
        return ok;
      } catch (error) {
        notify('回填参数失败：' + error.message, 'err');
        return false;
      }
    }

    /** 「用这些参数再生成」：侧车的 {recipe, params} → 回填到节点 → 载入画布。 */
    function reuseParams(item) {
      const meta = item && item.meta;
      if (!meta || typeof meta !== 'object') {
        notify('这条产物没有参数侧车（.meta/' + String(item && item.taskId) + '.json），无法回填', 'err');
        return;
      }
      if (typeof meta.recipe !== 'string' || meta.recipe === '') {
        notify('侧车没记录配方 id，无法回填', 'err');
        return;
      }
      applyRecipeParams(meta.recipe, meta.params);
    }

    /** 打开大图/播放器预览：底部详情与预览浮层共享同一个选中态，两处永远一致。 */
    /**
     * 删除 = 乐观移除 + 5 秒撤销窗口，不再先弹 window.confirm：
     * 1) 格子立刻从网格消失（连续删几张，不必每张点一次确认）；
     * 2) 提示条上给「撤销」，5 秒内点了就按原索引放回来；
     * 3) 窗口结束才真正发请求；失败（含批量的部分失败）原位还原并说明原因。
     * 删除后也不再整表重载——网格不闪、滚动位置不动、预览不无故关闭。
     */
    const GALLERY_UNDO_MS = 5000;

    function galleryBaseName(file) {
      return String(file || '').split(/[\\/]/).pop() || '';
    }

    /** 按记录下来的原索引插回：同时撤销多条也不会错位。 */
    function galleryRestore(entries) {
      if (entries.length === 0) return;
      setGallery((prev) => {
        const next = prev.slice();
        for (const entry of entries.slice().sort((a, b) => a.index - b.index)) {
          // 跨页占位没有本地条目（index<0），插回去只会在本页多出一格假数据。
          if (entry.extra === true || entry.index < 0) continue;
          if (next.includes(entry.item)) continue;
          next.splice(Math.min(entry.index, next.length), 0, entry.item);
        }
        return next;
      });
    }

    /** 立即结算所有待删批次（翻页、筛选、刷新之前调用）。 */
    async function flushPendingGalleryDeletes() {
      const batches = new Set();
      for (const entry of galleryTrashRef.current.values()) batches.add(entry.batchId);
      for (const batchId of batches) await commitGalleryDelete(batchId);
    }

    async function commitGalleryDelete(batchId) {
      const entries = [];
      for (const [file, entry] of [...galleryTrashRef.current]) {
        if (entry.batchId !== batchId) continue;
        clearTimeout(entry.timer);
        galleryTrashRef.current.delete(file);
        entries.push({...entry, file});
      }
      if (entries.length === 0) return;
      try {
        if (entries.length === 1) {
          const data = await api('POST', 'gallery/delete', {file: entries[0].file, taskId: entries[0].item.taskId});
          if (data && data.ok === false) throw new Error(String(data.error || '后端拒绝删除'));
          setGalleryReloadToken((token) => token + 1);
          return;
        }
        const data = await api('POST', 'gallery/delete', {
          files: entries.map((entry) => ({file: entry.file, taskId: entry.item.taskId})),
        });
        const failed = Array.isArray(data && data.failed) ? data.failed : [];
        const gone = new Set(Array.isArray(data && data.deleted) ? data.deleted : []);
        const keep = entries.filter((entry) => !gone.has(entry.file)
          || failed.some((item) => item && item.file === entry.file));
        if (keep.length > 0) {
          setGalleryTotal((prev) => prev + keep.length);
          setGalleryReloadToken((token) => token + 1);
          const first = failed[0];
          notify('有 ' + keep.length + ' 条没删掉，已还原'
            + (first ? '：' + String(first.error || '未知原因') : ''), 'err');
        } else {
          // 全删成功：本页少了几条，服务端 offset 已经变了，重拉一页把尾部补上。
          setGalleryReloadToken((token) => token + 1);
        }
      } catch (error) {
        // 失败：总数加回来，列表重拉。不插回数组——这 5 秒里可能已经翻页/换筛选，插错页更糟。
        setGalleryTotal((prev) => prev + entries.length);
        setGalleryReloadToken((token) => token + 1);
        notify('删除失败，已还原：' + (error && error.message ? error.message : String(error)), 'err');
      }
    }

    /**
     * 删除入口（单条与批量共用一条路径）。
     * 单条与批量的差别只在提示文案：批量说「N 条」，单条说文件名。
     */
    function removeGalleryItems(items, extraFiles) {
      const list = (Array.isArray(items) ? items : [])
        .filter((item) => item && typeof item.file === 'string' && item.file !== '');
      // 勾选是按 file 记的，切页后仍然保留：这些不在本页的也要一起删，
      // 否则「删除 5 条」实际只删本页那 2 条。后端能按 file 反推 taskId 连带删侧车。
      const extras = (Array.isArray(extraFiles) ? extraFiles : [])
        .filter((file) => typeof file === 'string' && file !== '');
      const count = list.length + extras.length;
      if (count === 0) { notify('没有可删除的产物', 'err'); return; }
      const batchId = 'del-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      const files = new Set([...list.map((item) => item.file), ...extras]);
      const indexOf = new Map();
      for (const [index, item] of gallery.entries()) indexOf.set(item.file, index);

      // 界面先响应：网格立即少掉这几格，勾选与选中态一起收敛。
      setGallery((prev) => prev.filter((item) => !files.has(item.file)));
      setGalleryChecked((prev) => prev.filter((file) => !files.has(file)));
      if (galleryPick !== undefined && files.has(String(galleryPick.file || ''))) setGallerySel('');
      // 正在预览的这条被删：切到它位置上的下一张（没有就上一张），不要粗暴关窗。
      if (galleryView !== null && files.has(String(galleryView.file || ''))) {
        const at = galleryVisible.findIndex((item) => item.file === galleryView.file);
        const next = at >= 0 ? (galleryVisible[at + 1] || galleryVisible[at - 1]) : undefined;
        if (next) { setGalleryView(next); setGallerySel(next.taskId); } else { closeGalleryView(); }
      }

      // 总数跟着减：分页条马上显示「共 N 项」的正确值。
      setGalleryTotal((prev) => Math.max(0, prev - count));
      // 本页被删空：有上一页就退一页；还在第一页但后面有页，就重新拉一页补位。
      const remaining = galleryPage.length - list.length;
      if (remaining <= 0 && galleryPageIndex > 1) {
        setGalleryPageIndex(galleryPageIndex - 1);
      } else if (remaining <= 0 && galleryPageIndex === 1 && galleryPages > 1) {
        setGalleryReloadToken((token) => token + 1);
      }
      const armTimer = (file, entry) => {
        // 同一个文件再次进入待删（撤销后又删一次）：旧 timer 必须清掉，否则会提前提交。
        const previous = galleryTrashRef.current.get(file);
        if (previous !== undefined) clearTimeout(previous.timer);
        galleryTrashRef.current.set(file, {
          ...entry,
          batchId,
          timer: setTimeout(() => { void commitGalleryDelete(batchId); }, GALLERY_UNDO_MS),
        });
      };
      for (const item of list) {
        armTimer(item.file, {item, index: indexOf.get(item.file) ?? 0});
      }
      for (const file of extras) {
        // 占位条目：commit 只用到 file，撤销时靠重拉把服务端那条拿回来。
        armTimer(file, {item: {file}, index: -1, extra: true});
      }
      const label = count === 1
        ? '「' + (galleryBaseName(list[0] ? list[0].file : extras[0]) || '1 条产物') + '」'
        : count + ' 条产物';
      notify('已删除 ' + label, undefined, {
        label: '撤销',
        onClick: () => {
          const restored = [];
          for (const [file, entry] of [...galleryTrashRef.current]) {
            if (entry.batchId !== batchId) continue;
            clearTimeout(entry.timer);
            galleryTrashRef.current.delete(file);
            restored.push(entry);
          }
          if (restored.length === 0) {
            // 这些条目已经被 flush 真删掉了：说清楚，别弹一句「已撤销」骗人。
            notify('撤销窗口已结束：这批已经删掉了', 'err');
            return;
          }
          galleryRestore(restored);
          setGalleryTotal((prev) => prev + restored.length);
          // 跨页那部分没有本地对象可插回，重拉一页最准。
          setGalleryReloadToken((token) => token + 1);
          notify('已撤销删除（' + restored.length + ' 条）');
        },
      });
    }

    /** 单条删除就是「只勾了一条」的批量删除，走同一条路径。 */
    function removeGalleryItem(item) {
      removeGalleryItems([item]);
    }

    /**
     * 勾选 / 取消一条。Shift 连选：以上次点的那条为锚点，按当前筛选顺序整段选上或取消，
     * 删「这一屏的十几张」不用点十几次。file 是唯一键（画布产物的 taskId 带子目录）。
     */
    function toggleGalleryCheck(item, event) {
      const file = item && typeof item.file === 'string' ? item.file : '';
      if (file === '') return;
      const order = galleryVisible.map((entry) => (entry && typeof entry.file === 'string' ? entry.file : ''));
      const anchor = galleryAnchorRef.current;
      if (event && event.shiftKey && anchor !== '' && order.includes(anchor) && order.includes(file)) {
        const from = order.indexOf(anchor);
        const to = order.indexOf(file);
        const range = order.slice(Math.min(from, to), Math.max(from, to) + 1).filter((key) => key !== '');
        setGalleryChecked((prev) => {
          const set = new Set(prev);
          const allIn = range.every((key) => set.has(key));
          for (const key of range) { if (allIn) set.delete(key); else set.add(key); }
          return [...set];
        });
        return;
      }
      setGalleryChecked((prev) => (prev.includes(file) ? prev.filter((key) => key !== file) : prev.concat(file)));
      galleryAnchorRef.current = file;
    }

    /** 全选当前页（分页之后一页就是一次操作的边界）。 */
    function checkAllVisible() {
      setGalleryChecked(galleryVisible
        .map((item) => (item && typeof item.file === 'string' ? item.file : ''))
        .filter((file) => file !== ''));
    }

    function clearGalleryChecks() {
      setGalleryChecked([]);
      galleryAnchorRef.current = '';
    }

    /** 进入选择模式并全选本页：工具条上的「全选」就是唯一入口。 */
    function enterGallerySelect() {
      setGallerySelectMode(true);
      checkAllVisible();
    }

    /** 退出选择模式：清空勾选，格子回到「点击预览」。 */
    function exitGallerySelect() {
      setGallerySelectMode(false);
      clearGalleryChecks();
    }

    /** 选择模式内的「全选 / 取消全选」：本页已全选就反向取消，否则全选本页。 */
    function toggleSelectAllVisible() {
      const visible = galleryVisible
        .map((item) => (item && typeof item.file === 'string' ? item.file : ''))
        .filter((file) => file !== '');
      const set = new Set(galleryChecked);
      const allIn = visible.length > 0 && visible.every((file) => set.has(file));
      if (allIn) setGalleryChecked((prev) => prev.filter((file) => !visible.includes(file)));
      else checkAllVisible();
    }

    /**
     * 从产物反查工作流：运行记录（画布任务也在里面，带完整 API 图）→ PNG 内嵌 prompt → 侧车。
     * 拿到节点图就直接载入画布；只有配方与参数时交给配方的参数回填。
     */
    async function recoverGalleryItem(item) {
      if (!item || typeof item.file !== 'string' || item.file.trim() === '') return;
      const file = item.file;
      setGalleryRecovering(true);
      try {
        const data = await api('POST', 'gallery/recover', {file, taskId: item.taskId});
        setGalleryRecovery((prev) => ({...prev, [file]: data}));
        if (!data || data.ok !== true) {
          notify('反查不到这条产物的工作流：'
            + String((data && data.note) || '没有运行记录，也没有内嵌 prompt'), 'err');
          return;
        }
        const workflow = data.workflow;
        if (workflow === null || typeof workflow !== 'object' || Object.keys(workflow).length === 0) {
          // 只有配方 + 参数：节点图从配方取，参数按反查到的回填。
          if (typeof data.recipe === 'string' && data.recipe !== '') {
            const applied = await applyRecipeParams(data.recipe, data.params);
            if (applied) notify('已按反查到的配方「' + data.recipe + '」回填参数并载入画布');
          } else {
            notify('反查到参数但没有节点图，也没有配方 id：无从载入画布', 'err');
          }
          return;
        }
        const label = '反查 ' + String(item.taskId || '').slice(0, 8);
        const ok = openWorkflowOnCanvas(workflow, label, {promptId: data.promptId || '', record: null});
        if (ok) {
          setShowBottom(false);
          notify('已把反查到的节点图载入画布（' + String(data.note || '') + '）');
        } else {
          notify('反查到的节点图里没有可用的节点', 'err');
        }
      } catch (error) {
        notify('反查失败：' + error.message, 'err');
      } finally {
        setGalleryRecovering(false);
      }
    }

    function openGalleryViewer(item) {
      if (!item) return;
      // 记下是谁打开的：关掉预览时焦点要回到那个格子，键盘用户才不会掉到页面顶上。
      galleryViewReturnRef.current = typeof document !== 'undefined' && document.activeElement
        && typeof document.activeElement.focus === 'function' ? document.activeElement : null;
      setGallerySel(item.taskId);
      setGalleryView(item);
    }

    /**
     * 没有侧车的产物：切到创作台，让创作台按 kind 选配方（image → 上次的图像配方或
     * qwen-turbo；video → h3-turbo480）并填该配方的默认值——不假装恢复这条产物的参数。
     */
    function defaultsFor(kind) {
      const wanted = kind === 'video' ? 'video' : 'image';
      openRecipeOnCanvas(DEFAULT_RECIPE_BY_KIND[wanted]);
      notify('这条产物没有记录参数：已载入' + (wanted === 'video' ? '视频' : '图像') + '的默认配方到画布');
    }

    async function loadLibrary() {
      try {
        const [lib, tpl, rec] = await Promise.all([
          api('GET', 'library'), api('GET', 'templates'), api('GET', 'recipes'),
        ]);
        setLibrary(lib.items || []);
        setTemplates(tpl.items || []);
        setRecipeList(rec && Array.isArray(rec.items) ? rec.items : []);
        setRecipeGroups(rec && Array.isArray(rec.groups) ? rec.groups : []);
      } catch (error) {
        notify('读取工作流库失败：' + error.message, 'err');
      }
      // workflows 是后加的接口：宿主还没重启（旧 host 没这条路由）时它会 404。
      // 单独一次请求 + 独立降级，绝不能把上面的 library/templates/recipes 一起拖垮。
      try {
        const wfs = await api('GET', 'workflows');
        setWorkflowList(wfs && Array.isArray(wfs.items) ? wfs.items : []);
      } catch {
        // 旧 host：用模板 + 库 + 配方 base 在客户端拼一份等价的树，功能不丢。
        setWorkflowList(composeWorkflowFallback(library, templates, recipeList));
      }
    }

    // 图库在首屏就拉一次：tab 上的计数不该等到用户点开才是 0 → 真实值。
    useEffect(() => { loadStatus(false); loadRuns(); loadLibrary(); }, []);

    useEffect(() => {
      const timer = setInterval(() => loadStatus(false), 7000);
      return () => clearInterval(timer);
    }, []);

    // 输出预览：挂着的时候才挂 keydown，关掉（含 Esc）就一并摘掉。
    useEffect(() => {
      if (preview === null) return undefined;
      const onKeyDown = (event) => { if (event.key === 'Escape') setPreview(null); };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [preview]);

    const online = !!(status && status.online);

    // 监控轮询：在线时才连；读失败保留上一次读数（顶栏少一行比闪一下好）。
    useEffect(() => {
      if (!online) { setLive(undefined); return; }
      let stopped = false;
      const tick = async () => {
        try {
          const data = await api('GET', 'monitor');
          if (!stopped) setLive(data);
        } catch { /* 下一次轮询再试 */ }
      };
      tick();
      const timer = setInterval(tick, MONITOR_POLL_MS);
      return () => { stopped = true; clearInterval(timer); };
    }, [online]);

    useEffect(() => {
      if (!online) return;
      loadNodes(false);
      loadQueue();
      const timer = setInterval(loadQueue, 5000);
      return () => clearInterval(timer);
    }, [online]);

    // 运行记录跟着后端对账走：实例重启 / 队列被清空后，那些假排队会被判成「已失效」，
    // 这里每 10 秒取一次，用户不用手动点刷新才看得到真实状态。
    useEffect(() => {
      if (!online) return undefined;
      const timer = setInterval(() => { void loadRuns(); }, 10_000);
      return () => clearInterval(timer);
    }, [online]);

    /* ------------------------- graph editing ------------------------- */

    function addNode(cls) {
      const def = nodesRef.current[cls];
      if (!def) {
        notify('节点库未加载，先启动 ComfyUI 并点刷新', 'err');
        return;
      }
      const rect = canvasRef.current ? canvasRef.current.getBoundingClientRect() : {width: 800, height: 500};
      const current = viewRef.current;
      const centerX = (rect.width / 2 - current.x) / current.k;
      const centerY = (rect.height / 2 - current.y) / current.k;
      const id = nextId(wfRef.current);
      const inputs = {};
      const all = {...(def.input.required || {}), ...(def.input.optional || {})};
      for (const [key, spec] of Object.entries(all)) {
        if (!isWidget(spec)) continue;
        if (spec.kind === 'combo') inputs[key] = spec.default !== undefined ? spec.default : ((spec.options || [])[0] || '');
        else if (spec.kind === 'boolean') inputs[key] = spec.default !== undefined ? spec.default : false;
        else if (spec.kind === 'string') inputs[key] = spec.default !== undefined ? spec.default : '';
        else inputs[key] = Number.isFinite(spec.default) ? spec.default : 0;
      }
      const next = {...wfRef.current, [id]: {class_type: cls, inputs, __ui: {
        x: Math.round(centerX - DEF_W / 2 + (Math.random() * 60 - 30)),
        y: Math.round(centerY - 90 + (Math.random() * 60 - 30)),
        w: DEF_W,
      }}};
      pushUndo();
      setWorkflow(next);
      setSelected([id]);
    }

    function setValue(id, key, value) {
      const node = wfRef.current[id];
      if (!node) return;
      if (!valueTimer.current) pushUndo();
      clearTimeout(valueTimer.current);
      valueTimer.current = setTimeout(() => { valueTimer.current = 0; }, 700);
      setWorkflow({...wfRef.current, [id]: {...node, inputs: {...node.inputs, [key]: value}}});
    }

    function rename(id, title) {
      const node = wfRef.current[id];
      if (!node) return;
      // 改名与改参数共用同一个合并窗口，否则一次改名会在撤销栈里留下错位的快照。
      if (!valueTimer.current) pushUndo();
      clearTimeout(valueTimer.current);
      valueTimer.current = setTimeout(() => { valueTimer.current = 0; }, 700);
      setWorkflow({...wfRef.current, [id]: {...node, __ui: {...node.__ui, title: title === '' ? undefined : title}}});
    }

    function disconnect(id, key) {
      const node = wfRef.current[id];
      if (!node || !Object.hasOwn(node.inputs || {}, key)) return;
      pushUndo();
      const inputs = {...node.inputs};
      delete inputs[key];
      setWorkflow({...wfRef.current, [id]: {...node, inputs}});
    }

    function connect(fromId, slot, toId, inputName) {
      if (!Object.hasOwn(wfRef.current, fromId) || !Object.hasOwn(wfRef.current, toId)) return;
      if (fromId === toId) { notify('不能把节点连到自己', 'err'); return; }
      if (dependsOn(wfRef.current, fromId, toId)) { notify('这条连线会形成环', 'err'); return; }
      const node = wfRef.current[toId];
      pushUndo();
      setWorkflow({...wfRef.current, [toId]: {...node, inputs: {...node.inputs, [inputName]: [fromId, Number(slot) || 0]}}});
    }

    function removeSelected() {
      const ids = selectedRef.current;
      if (ids.length === 0) return;
      pushUndo();
      const next = {};
      for (const [id, node] of Object.entries(wfRef.current)) {
        if (ids.includes(id)) continue;
        const inputs = {...node.inputs};
        for (const [key, value] of Object.entries(inputs)) {
          if (Array.isArray(value) && ids.includes(String(value[0]))) delete inputs[key];
        }
        next[id] = {...node, inputs};
      }
      setWorkflow(next);
      setSelected([]);
    }

    function duplicateSelected() {
      const ids = selectedRef.current;
      if (ids.length === 0) return;
      pushUndo();
      const map = new Map();
      const next = {...wfRef.current};
      for (const id of ids) { const fresh = nextId(next); map.set(id, fresh); next[fresh] = {class_type: '', inputs: {}}; }
      for (const id of ids) {
        const node = wfRef.current[id];
        const fresh = map.get(id);
        const inputs = {};
        for (const [key, value] of Object.entries(node.inputs || {})) {
          inputs[key] = Array.isArray(value) && map.has(String(value[0])) ? [map.get(String(value[0])), value[1]] : value;
        }
        next[fresh] = {
          class_type: node.class_type,
          inputs,
          __ui: {...node.__ui, x: (node.__ui ? node.__ui.x : 0) + 40, y: (node.__ui ? node.__ui.y : 0) + 40},
        };
      }
      setWorkflow(next);
      setSelected([...map.values()]);
    }

    function autoArrange() {
      const stripped = {};
      for (const [id, node] of Object.entries(wfRef.current)) {
        stripped[id] = {...node, __ui: {...node.__ui, x: undefined, y: undefined}};
      }
      pushUndo();
      setWorkflow(layout(stripped));
      notify('已重新排列');
    }

    function select(id, additive) {
      setSelected((current) => {
        if (!additive) return [id];
        return current.includes(id) ? current.filter((value) => value !== id) : [...current, id];
      });
    }

    /* ------------------------- interaction ------------------------- */

    function onCanvasDown(event) {
      if (event.button !== 0 && event.button !== 1) return;
      // 缩放条与提示条浮在画布内部，点它们不该清空选中、也不该进入框选/平移。
      if (event.target && event.target.closest && event.target.closest('.cfs-zoom,.cfs-toast')) return;
      const world = toWorld(event.clientX, event.clientY);
      // 左键空白直接平移（不用按 Alt，也不用中键）；框选改成 Shift+左键，中键仍是平移。
      if (event.button === 1 || !event.shiftKey) {
        event.preventDefault();
        setPanning(true);
        dragRef.current = {mode: 'pan', startX: event.clientX, startY: event.clientY, base: {...viewRef.current}, moved: false};
        return;
      }
      dragRef.current = {mode: 'marquee', startX: event.clientX, startY: event.clientY, world, additive: true};
      setMarquee({x: world.x, y: world.y, w: 0, h: 0});
    }

    function toWorld(clientX, clientY) {
      const rect = canvasRef.current.getBoundingClientRect();
      const current = viewRef.current;
      return {x: (clientX - rect.left - current.x) / current.k, y: (clientY - rect.top - current.y) / current.k};
    }

    function onNodeDragStart(event, id) {
      if (event.button !== 0) return;
      const ids = selectedRef.current.includes(id) ? selectedRef.current.slice() : [id];
      const base = {};
      for (const nodeId of ids) {
        const ui = wfRef.current[nodeId].__ui || {x: 0, y: 0};
        base[nodeId] = {x: ui.x, y: ui.y};
      }
      // 先不压栈：只是点一下标题不该产生一个「撤销了但画面没变」的空快照。
      dragRef.current = {mode: 'node', ids, base, startX: event.clientX, startY: event.clientY, k: viewRef.current.k, moved: false};
    }

    function onResizeStart(event, id) {
      const ui = wfRef.current[id].__ui || {w: DEF_W};
      dragRef.current = {mode: 'resize', id, startX: event.clientX, base: ui.w || DEF_W, k: viewRef.current.k, moved: false};
    }

    function onPortDown(event, kind, id, key) {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.preventDefault();
      const node = wfRef.current[id];
      if (!node) return;
      const def = nodesRef.current[node.class_type];
      const point = portPoint(node, def, kind, key);
      const value = node.inputs ? node.inputs[key] : undefined;
      const from = kind === 'out'
        ? {id, slot: key}
        : Array.isArray(value) ? {id: String(value[0]), slot: String(value[1] || 0)} : null;
      const toInput = kind === 'in' && !Array.isArray(value) ? {id, name: key} : null;
      dragRef.current = {
        mode: 'port', kind, id, key, moved: false, from, toInput, point,
        startX: event.clientX, startY: event.clientY,
      };
      setPending({from, toInput, cursor: point});
    }

    function applyDrag(event) {
      const drag = dragRef.current;
      if (!drag) return;
      // 鼠标在窗口外松开时收不到 pointerup：移动事件里发现按键已全放，就地收尾。
      if (event.pointerType === 'mouse' && event.buttons === 0) { endDrag(event); return; }
      if (drag.mode === 'pan') {
        if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 3) drag.moved = true;
        setView({
          ...drag.base,
          x: drag.base.x + (event.clientX - drag.startX),
          y: drag.base.y + (event.clientY - drag.startY),
        });
        return;
      }
      if (drag.mode === 'marquee') {
        const world = toWorld(event.clientX, event.clientY);
        drag.moved = Math.abs(world.x - drag.world.x) + Math.abs(world.y - drag.world.y) > 3;
        drag.box = {
          x: Math.min(world.x, drag.world.x), y: Math.min(world.y, drag.world.y),
          w: Math.abs(world.x - drag.world.x), h: Math.abs(world.y - drag.world.y),
        };
        setMarquee(drag.box);
        return;
      }
      if (drag.mode === 'node') {
        const dx = Math.round((event.clientX - drag.startX) / drag.k);
        const dy = Math.round((event.clientY - drag.startY) / drag.k);
        if (!drag.moved) {
          if (Math.abs(dx) + Math.abs(dy) < 3) return;
          drag.moved = true;
          pushUndo();
        }
        // 位置由纯函数算出来并整体提交：拖动过程中 __ui 真的跟着指针走。
        setWorkflow(dragNodes(wfRef.current, drag.base, dx, dy));
        return;
      }
      if (drag.mode === 'resize') {
        const width = Math.max(MIN_W, drag.base + Math.round((event.clientX - drag.startX) / drag.k));
        if (!drag.moved) {
          if (Math.abs(width - drag.base) < 3) return;
          drag.moved = true;
          pushUndo();
        }
        const node = wfRef.current[drag.id];
        if (!node) return;
        setWorkflow({...wfRef.current, [drag.id]: {...node, __ui: {...node.__ui, w: width}}});
        return;
      }
      if (drag.mode === 'port') {
        const distance = Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY);
        if (!drag.moved && distance > 4) {
          drag.moved = true;
          if (drag.kind === 'in' && Array.isArray(wfRef.current[drag.id] && wfRef.current[drag.id].inputs[drag.key])) {
            const node = wfRef.current[drag.id];
            const inputs = {...node.inputs};
            delete inputs[drag.key];
            pushUndo();
            setWorkflow({...wfRef.current, [drag.id]: {...node, inputs}});
          }
        }
        if (!drag.moved) return;
        const rect = canvasRef.current.getBoundingClientRect();
        const point = {
          x: (event.clientX - rect.left - viewRef.current.x) / viewRef.current.k,
          y: (event.clientY - rect.top - viewRef.current.y) / viewRef.current.k,
        };
        setPending({from: drag.from, toInput: drag.toInput, cursor: point});
      }
    }

    function endDrag(event) {
      const drag = dragRef.current;
      dragRef.current = null;
      setPanning(false);
      if (!drag) return;
      if (drag.mode === 'pan') {
        // 只是点了一下空白（没拖动）：顺手取消选中，保留「点空白清除选择」的手感。
        if (drag.moved !== true) setSelected([]);
        return;
      }
      if (drag.mode === 'marquee') {
        setMarquee(null);
        if (!drag.moved || !drag.box) return;
        const hit = hitsInBox(wfRef.current, nodesRef.current, drag.box);
        if (drag.additive) setSelected((current) => Array.from(new Set([...current, ...hit])));
        else setSelected(hit);
        return;
      }
      if (drag.mode !== 'port') { setPending(null); return; }
      setPending(null);
      if (!drag.moved) return;
      // 端口只有 10px，缩放后更小：用「最近的端口」而不是精确点中，否则十次有七八次静默丢线。
      const hit = nearestPort(event.clientX, event.clientY, 20 / Math.max(0.2, viewRef.current.k));
      if (hit) {
        if (hit.kind === 'in' && drag.from) {
          connect(drag.from.id, drag.from.slot, hit.id, hit.key);
        } else if (hit.kind === 'out' && drag.toInput) {
          connect(hit.id, hit.key, drag.toInput.id, drag.toInput.name);
        }
        return;
      }
      const element = document.elementFromPoint(event.clientX, event.clientY);
      const port = element && element.closest ? element.closest('[data-port]') : null;
      const attr = port ? port.getAttribute('data-port') : null;
      if (!attr) return;
      const parts = attr.split(':');
      const target = parts[0];
      const targetId = parts[1];
      const targetKey = parts.slice(2).join(':');
      if (target === 'in' && drag.from) {
        connect(drag.from.id, drag.from.slot, targetId, targetKey);
      } else if (target === 'out' && drag.toInput) {
        connect(targetId, targetKey, drag.toInput.id, drag.toInput.name);
      }
    }

    /** 找屏幕坐标附近最近的端口，容差按缩放换算。 */
    function nearestPort(clientX, clientY, tolerance) {
      if (!canvasRef.current) return null;
      let best = null;
      for (const element of canvasRef.current.querySelectorAll('[data-port]')) {
        const rect = element.getBoundingClientRect();
        const dx = clientX - (rect.left + rect.width / 2);
        const dy = clientY - (rect.top + rect.height / 2);
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance > tolerance) continue;
        if (!best || distance < best.distance) {
          const attr = element.getAttribute('data-port') || '';
          const parts = attr.split(':');
          best = {distance, kind: parts[0], id: parts[1], key: parts.slice(2).join(':')};
        }
      }
      return best;
    }

    useEffect(() => {
      const move = (event) => applyDrag(event);
      const up = (event) => endDrag(event);
      const cancel = () => { dragRef.current = null; setPanning(false); setPending(null); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('blur', cancel);
      return () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('blur', cancel);
      };
    }, []);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return undefined;
      const wheel = (event) => {
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const px = event.clientX - rect.left;
        const py = event.clientY - rect.top;
        const current = viewRef.current;
        const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
        const k = Math.min(2.5, Math.max(0.2, current.k * factor));
        setView({
          k,
          x: px - ((px - current.x) * k) / current.k,
          y: py - ((py - current.y) * k) / current.k,
        });
      };
      canvas.addEventListener('wheel', wheel, {passive: false});
      return () => canvas.removeEventListener('wheel', wheel);
    }, []);

    useEffect(() => {
      const onKey = (event) => {
        // 创作模式下画布是 display:none：Delete / Ctrl+Z / Ctrl+D / Ctrl+C/V 不该打到看不见的
        // 节点图上。只有焦点真的落在画布元素内才放行（隐藏元素拿不到焦点，等于全部不响应）。
        if (!canvasShortcutAllowed(modeRef.current, event.target, canvasRef.current)) return;
        const tag = (event.target && event.target.tagName ? event.target.tagName : '').toLowerCase();
        const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
        const mod = event.ctrlKey || event.metaKey;
        // 保存是少数在输入框里也该生效的快捷键。
        if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); saveRef.current(); return; }
        // 其余快捷键在输入框内一律让位给浏览器：Ctrl+Z 要退文字、Ctrl+C/V 要复制文字。
        if (typing) return;
        if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
        if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); return; }
        if (mod && event.key.toLowerCase() === 'a') {
          event.preventDefault();
          setSelected(Object.keys(wfRef.current));
          return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeSelected(); return; }
        if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateSelected(); return; }
        if (mod && event.key.toLowerCase() === 'c') {
          const ids = selectedRef.current;
          if (ids.length === 0) return;
          const subset = {};
          for (const id of ids) subset[id] = wfRef.current[id];
          clipRef.current = JSON.stringify(subset);
          notify('已复制 ' + ids.length + ' 个节点');
          return;
        }
        if (mod && event.key.toLowerCase() === 'v') {
          if (!clipRef.current) return;
          event.preventDefault();
          try {
            const parsed = JSON.parse(clipRef.current);
            const map = new Map();
            const next = {...wfRef.current};
            for (const id of Object.keys(parsed)) { const fresh = nextId(next); map.set(id, fresh); next[fresh] = {class_type: '', inputs: {}}; }
            for (const [id, node] of Object.entries(parsed)) {
              const inputs = {};
              for (const [key, value] of Object.entries(node.inputs || {})) {
                inputs[key] = Array.isArray(value) && map.has(String(value[0])) ? [map.get(String(value[0])), value[1]] : value;
              }
              next[map.get(id)] = {class_type: node.class_type, inputs, __ui: {...(node.__ui || {}), x: ((node.__ui && node.__ui.x) || 0) + 50, y: ((node.__ui && node.__ui.y) || 0) + 50}};
            }
            pushUndo();
            setWorkflow(next);
            setSelected([...map.values()]);
            notify('已粘贴 ' + map.size + ' 个节点');
          } catch { notify('粘贴失败：剪贴板内容不是工作流', 'err'); }
        }
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }, []);

    /* ------------------------- actions ------------------------- */

    async function startService() {
      setBusy('启动中…');
      try {
        // 90 秒上限：超时只说明还没回来，不代表失败（后台可能仍在拉起）。
        const data = await api('POST', 'start', {}, false, 90000);
        notify(data.hint || '已触发启动');
        setTimeout(() => loadStatus(true), 8000);
        setTimeout(() => loadStatus(true), 20000);
        setTimeout(() => loadStatus(true), 45000);
      } catch (error) {
        const timedOut = error && (error.name === 'TimeoutError' || /timeout|abort/i.test(String(error.message || '')));
        if (timedOut) {
          notify('启动请求 90 秒未返回：后台可能仍在拉起实例。先看状态；仍失败就查 comfy.log 与 gateway.log（comfy_status 的 howTo 有完整路径）。', 'err');
        } else {
          const detail = error.hint ? ' — ' + error.hint : (Array.isArray(error.attempts) && error.attempts.length ? ' — ' + error.attempts.join('；') : '');
          notify('启动失败：' + error.message + detail, 'err');
        }
        loadStatus(true);
      } finally { setBusy(''); }
    }

    /** 拉起常驻网关（19488）：网关一死，「启动 ComfyUI」会退回到那条会被 console-close 打死的直启路径。 */
    async function startGatewayService() {
      if (busy !== '') return;
      setBusy('启动网关…');
      try {
        const data = await api('POST', 'gateway/start', {});
        notify(data.message || '网关已启动', 'ok');
        await loadStatus(true);
      } catch (error) {
        notify('启动网关失败：' + error.message + (error.hint ? ' — ' + error.hint : ''), 'err');
        await loadStatus(true);
      } finally { setBusy(''); }
    }

    async function stopVideo() {
      if (busy !== '') return;
      setBusy('停止中…');
      try {
        const data = await api('POST', 'release', {});
        notify(data.message || '已停止视频实例', data.ok ? 'ok' : 'err');
        await loadStatus(true);
      } catch (error) {
        notify('停止失败：' + error.message, 'err');
      } finally { setBusy(''); }
    }

    async function run() {
      if (Object.keys(wfRef.current).length === 0) { notify('画布是空的', 'err'); return; }
      setBusy('提交中…');
      try {
        const data = await api('POST', 'prompt', {workflow: wfRef.current, name: nameRef.current, libraryId: libIdRef.current});
        notify('已入队 #' + (data.number || '') + ' · ' + String(data.promptId).slice(0, 8));
        // 画布自己就是结果视图：把这次 promptId 挂上，节点会高亮、跑完出产物。
        setCanvasRun({promptId: String(data.promptId), record: null});
        if (Array.isArray(data.nodeErrors) && data.nodeErrors.length > 0) notify(data.nodeErrors.slice(0, 5).join('\n'), 'err');
        else if (Array.isArray(data.warnings) && data.warnings.length > 0) notify(data.warnings.slice(0, 3).join('\n'));
        loadQueue();
        loadRuns();
      } catch (error) {
        const detail = error.report && error.report.errors ? '\n' + error.report.errors.slice(0, 5).join('\n') : '';
        notify(error.message + detail, 'err');
      } finally { setBusy(''); }
    }

    async function validate() {
      setBusy('校验中…');
      try {
        const data = await api('POST', 'prompt', {workflow: wfRef.current, validateOnly: true});
        const report = data.report || {};
        if (report.ok) notify('校验通过' + (report.warnings && report.warnings.length ? '\n提示：' + report.warnings.slice(0, 4).join('；') : ''));
        else notify('校验失败：\n' + (report.errors || []).slice(0, 6).join('\n'), 'err');
      } catch (error) {
        notify('校验失败：' + error.message, 'err');
      } finally { setBusy(''); }
    }

    async function interrupt() {
      try {
        // 只清等待队列不会停下正在跑的那个：先逐个中断运行中的任务，再清队列。
        const running = ((queue && queue.running) || []).map((item) => item.promptId).filter(Boolean);
        for (const promptId of running) await api('POST', 'cancel', {promptId});
        await api('POST', 'cancel', {clear: true});
        notify(running.length ? '已中断 ' + running.length + ' 个任务并清空队列' : '已清空等待队列');
        loadQueue();
        setCanvasRun(null);
      } catch (error) {
        notify(error.message, 'err');
      }
    }

    async function save() {
      if (Object.keys(wfRef.current).length === 0) { notify('画布是空的', 'err'); return; }
      // 用 ref 读名字与 id：键盘处理器只注册一次，闭包里的 name/libId 会停在首次渲染的旧值。
      const currentName = nameRef.current || '未命名工作流';
      const currentId = libIdRef.current;
      setBusy('保存中…');
      try {
        const data = await api('POST', 'library', {id: currentId, name: currentName, workflow: wfRef.current});
        setLibId(data.id);
        notify('已保存到工作流库：' + data.name);
        loadLibrary();
        setTab('library');
      } catch (error) {
        notify('保存失败：' + error.message, 'err');
      } finally { setBusy(''); }
    }
    saveRef.current = save;

    function exportJson() {
      const clean = {};
      for (const [id, node] of Object.entries(wfRef.current)) clean[id] = node;
      const blob = new Blob([JSON.stringify(clean, null, 2)], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = String(name || 'workflow').replace(/[\\/:*?"<>|\r\n]/g, '_') + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    function importJson() {
      if (fileRef.current) fileRef.current.click();
    }

    async function onFile(event) {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      try {
        const raw = JSON.parse(await file.text());
        const wf = normalize(raw, nodesRef.current);
        pushUndo();
        setWorkflow(wf);
        setSelected([]);
        setName(file.name.replace(/\.json$/i, ''));
        setLibId(undefined);
        setCanvasRun(null);
        notify('已导入 ' + file.name + '（' + Object.keys(wf).length + ' 节点）');
      } catch (error) {
        notify('导入失败：' + error.message, 'err');
      }
    }

    async function loadEntry(entry, kind) {
      try {
        const data = kind === 'template'
          ? await api('GET', 'templates?id=' + encodeURIComponent(entry.id))
          : await api('GET', 'library?id=' + encodeURIComponent(entry.id));
        const wf = normalize(data.workflow, nodesRef.current);
        pushUndo();
        setWorkflow(wf);
        setSelected([]);
        setName(data.name || entry.id);
        setLibId(kind === 'template' ? undefined : data.id);
        notify('已载入 ' + (data.name || entry.id) + '（' + Object.keys(wf).length + ' 节点）');
      } catch (error) {
        notify('载入失败：' + error.message, 'err');
      }
    }

    /**
     * 打开一个 base 工作流：把它的节点图载入画布，参数手填、直接跑。
     * 组里没有内嵌 workflow，所以取该组第一份配方的全量记录（配方基于这张图，图就是本体）。
     */
    /**
     * 画布是唯一入口：任何来源（模板/库/配方/运行记录）都走这里。
     * runInfo = {promptId, record}：带上它，节点才会显示运行高亮与产物。
     */
    function openWorkflowOnCanvas(workflow, label, runInfo) {
      const graph = workflow !== null && typeof workflow === 'object' && !Array.isArray(workflow) ? workflow : null;
      if (graph === null) return false;
      const wf = normalize(graph, nodesRef.current);
      if (Object.keys(wf).length === 0) return false;
      pushUndo();
      setWorkflow(wf);
      setSelected([]);
      setName(label || '载入的工作流');
      setLibId(undefined);
      setCanvasRun(runInfo || null);
      setMode('graph');
      return true;
    }

    /** 从一条运行记录载入它的节点图，并记住 promptId（画布据此做高亮与产物）。 */
    function loadRecordToCanvas(record) {
      if (!record || typeof record !== 'object') return;
      const pid = String(record.promptId === undefined || record.promptId === null ? '' : record.promptId);
      const ok = openWorkflowOnCanvas(record.workflow, '运行 ' + (pid === '' ? '记录' : pid.slice(0, 8)), {
        promptId: pid,
        record,
      });
      if (ok) notify('已载入画布：' + (pid === '' ? '这条记录' : pid.slice(0, 8)) + '（节点上会显示运行状态与产物）');
      else notify('这条记录没有可用的节点图', 'err');
    }

    /**
     * 配方 → 画布：配方就是「预置了参数的图」，所以直接装进画布，
     * 参数在节点的 widget 上改，点「运行」就提交（不再有第二套表单）。
     */
    async function openRecipeOnCanvas(recipeId) {
      const id = String(recipeId === undefined || recipeId === null ? '' : recipeId).trim();
      if (id === '') return false;
      try {
        const data = await api('POST', 'recipe', {id});
        if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份配方没有节点图');
        const ok = openWorkflowOnCanvas(data.workflow, (data.label || data.name || id) + ' · 配方');
        if (!ok) throw new Error('节点图里没有可用的节点');
        setShowBottom(false);
        notify('已把配方「' + (data.label || data.name || id) + '」载入画布：参数已预置，改节点后点「运行」');
        return true;
      } catch (error) {
        notify('载入配方失败：' + error.message, 'err');
        return false;
      }
    }

    /** 打开任意工作流节点（模板 / 库 / 配方 base）：载入画布，参数手填。 */
    async function openWorkflowNode(node) {
      const source = node && typeof node.source === 'string' ? node.source : '';
      const id = node && typeof node.id === 'string' ? node.id : '';
      if (id === '') return;
      try {
        const data = await api('GET', 'workflows?id=' + encodeURIComponent(id)
          + (source === '' ? '' : '&source=' + encodeURIComponent(source)));
        if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份工作流没有节点图');
        const ok = openWorkflowOnCanvas(data.workflow, data.name || id);
        if (!ok) throw new Error('节点图里没有可用的节点');
        setLibId(source === 'library' ? id : undefined);
        setShowBottom(false);
        notify('已载入画布：' + Object.keys(data.workflow).length + ' 节点，参数手填后点「运行」');
      } catch (error) {
        notify('打开工作流失败：' + error.message, 'err');
      }
    }

    async function openBaseWorkflow(group) {
      const first = group && Array.isArray(group.recipes) && group.recipes.length > 0 ? group.recipes[0] : undefined;
      if (!first) return;
      try {
        const data = await api('POST', 'recipe', {id: first.id});
        if (!data || data.workflow === null || typeof data.workflow !== 'object') throw new Error('这份配方没有节点图');
        const wf = normalize(data.workflow, nodesRef.current);
        pushUndo();
        setWorkflow(wf);
        setSelected([]);
        setName(baseWorkflowName(group.recipes, group.nodeCount) + ' · ' + group.nodeCount + ' 节点');
        setLibId(undefined);
        setMode('graph');
        setShowBottom(false);
        notify('已载入 ' + group.nodeCount + ' 节点的工作流：参数手填，点「运行」提交');
      } catch (error) {
        notify('打开工作流失败：' + error.message, 'err');
      }
    }

    /**
     * 删一个工作流节点：库条目连库记录一起删，挂在它下面的配方（= 它的下一级）一起删；
     * recipe-base（图只存在于配方里）删的就是那组配方。删前确认一次，并把配方数量说清楚。
     */
    async function removeEntry(node, attached) {
      const key = String((node && typeof node === 'object' ? node.id : node) || '');
      if (key === '') return;
      // 数量优先用渲染时按签名兜底算出来的 kids：host 只在同签名第一行记 recipeCount。
      const kids = Number.isFinite(Number(attached))
        ? Number(attached)
        : (Number(node && typeof node === 'object' ? node.recipeCount : 0) || 0);
      const isBase = Boolean(node && typeof node === 'object' && node.source === 'recipe-base');
      const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm((isBase ? '删除只存在于配方里的工作流图「' : '从工作流库删除「') + key + '」？'
          + '\n' + (kids > 0 ? '它下面的 ' + kids + ' 份配方会一起删除。'
            : '同一张图（结构签名相同）下若有配方，也会一起删除。')
          + '\n已生成的图片/视频不受影响。')
        : true;
      if (!proceed) return;
      try {
        const result = await api('POST', 'library/delete', {id: key, recipes: 'delete'});
        const gone = result && result.recipes && Array.isArray(result.recipes.removed) ? result.recipes.removed.length : 0;
        const stuck = result && result.recipes && Array.isArray(result.recipes.failed) ? result.recipes.failed.length : 0;
        const siblings = result && Number(result.siblingsRemaining) > 0 ? Number(result.siblingsRemaining) : 0;
        notify((isBase ? '已删除工作流图 ' : '已从工作流库删除 ') + key
          + (gone > 0 ? '，并删除 ' + gone + ' 份配方' : '')
          + (siblings > 0 ? '；同一张图还有 ' + siblings + ' 个库条目，它们挂的配方也已一起处理' : '')
          + (stuck > 0 ? '；' + stuck + ' 份配方删不掉，工作流本体已保留' : ''));
        if (libId === key) setLibId(undefined);
        loadLibrary();
      } catch (error) {
        notify('删除失败：' + error.message, 'err');
      }
    }

    /** 删磁盘上的工作流文件（模板来源）：不可恢复，确认框说清删的是哪个路径。 */
    async function removeTemplate(node) {
      const id = String((node && node.id) || '');
      if (id === '') return;
      const origin = node && typeof node.origin === 'string' && node.origin !== '' ? node.origin : '';
      const where = origin === '' ? '' : '（' + origin + '）';
      const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('删除磁盘上的工作流文件「' + id + '」' + where + '？\n这会真的删掉 .json 文件，不可恢复；已生成的图片/视频不受影响。')
        : true;
      if (!proceed) return;
      try {
        await api('POST', 'template/delete', {id});
        notify('已删除工作流文件 ' + id);
        loadLibrary();
      } catch (error) {
        notify('删除失败：' + error.message, 'err');
      }
    }

    async function newBlank() {
      pushUndo();
      setWorkflow({});
      setSelected([]);
      setName('未命名工作流');
      setLibId(undefined);
      // 换了图：上一次运行的产物与高亮绝不能再挂到这张新图上。
      setCanvasRun(null);
    }

    /** 在已加载的图库里按 taskId 找这条记录的产物（找不到就是 undefined）。 */
    function galleryPickOf(list, promptId) {
      const id = String(promptId === undefined || promptId === null ? '' : promptId);
      if (id === '') return undefined;
      return (Array.isArray(list) ? list : []).find((item) => item && String(item.taskId) === id);
    }

    /** 图库里有这条记录的产物：选中它（抽屉收着也展开），别让人自己去翻。 */
    function jumpToGallery(item) {
      if (!item) return;
      setTab('gallery');
      setShowBottom(true);
      setGalleryFolded(false);
      writeFlag(GALLERY_FOLD_KEY, false);
      // 分页/筛选上线后目标可能被挡在页面外：先清条件、复位分页，再定位并直接打开预览。
      setGalleryKind('all');
      setGalleryQuery('');
      setGalleryRange('all');
      setGallerySource('all');
      setGallerySort('new');
      setGalleryPageIndex(1);
      setGallerySel(item.taskId);
      setGalleryView(item);
      notify('已定位到图库里的这条产物：' + String(item.taskId).slice(0, 8));
    }

    /** 用同样的配方再跑一次：切到创作台、选中那份配方，参数是配方默认值（不假装恢复参数）。 */
    function rerunRecipe(recipeId) {
      const id = String(recipeId === undefined || recipeId === null ? '' : recipeId).trim();
      if (id === '') {
        notify('这条记录没写配方 id，无法确定用哪份配方重跑', 'err');
        return;
      }
      openRecipeOnCanvas(id);
    }

    /**
     * 「查看」一条运行：只做一件事——把它的节点图放回画布。
     * 运行中会被高亮、跑完节点上直接出产物；结果 tab 已下线。
     */
    async function loadJob(promptId) {
      const id = String(promptId === undefined || promptId === null ? '' : promptId);
      if (id === '') return;
      let snap = null;
      try {
        const data = await api('GET', 'run?id=' + encodeURIComponent(id));
        if (data !== null && typeof data === 'object') snap = data;
      } catch { snap = null; }
      if (snap === null || snap.workflow === null || typeof snap.workflow !== 'object'
        || Object.keys(snap.workflow).length === 0) {
        notify('这条记录没有落盘的节点图（老记录或别处提交），载不到画布', 'err');
        return;
      }
      loadRecordToCanvas(snap);
    }

    /* ------------------------- render ------------------------- */

    const links = useMemo(() => {
      const list = [];
      for (const [id, node] of Object.entries(workflow)) {
        const def = nodes[node.class_type];
        for (const [key, value] of Object.entries(node.inputs || {})) {
          if (!Array.isArray(value)) continue;
          const srcId = String(value[0]);
          const src = workflow[srcId];
          if (!src) continue;
          const srcDef = nodes[src.class_type];
          const slot = Number(value[1]) || 0;
          const from = portPoint(src, srcDef, 'out', String(slot));
          const to = portPoint(node, def, 'in', key);
          const type = srcDef && srcDef.output ? srcDef.output[slot] : undefined;
          list.push({key: id + ':' + key, from, to, color: TYPE_COLOR[type] || 'var(--cfs-border-strong)'});
        }
      }
      return list;
    }, [workflow, nodes]);

    const pendingFrom = pending && pending.from
      ? portPoint(workflow[pending.from.id], nodes[(workflow[pending.from.id] || {}).class_type], 'out', String(pending.from.slot))
      : null;
    const pendingTo = pending && pending.toInput
      ? portPoint(workflow[pending.toInput.id], nodes[(workflow[pending.toInput.id] || {}).class_type], 'in', pending.toInput.name)
      : null;

    // 画布运行态：只有画布承载的正是这次运行时才挂高亮与产物，避免串台。
    const canvasRunId = canvasRun && canvasRun.promptId !== undefined && canvasRun.promptId !== null
      ? String(canvasRun.promptId) : '';
    const livePromptId = live && live.current && live.current.promptId !== undefined && live.current.promptId !== null
      ? String(live.current.promptId) : '';
    const canvasLive = canvasRunId !== '' && livePromptId === canvasRunId
      && live.current.source !== 'idle' && live.current.stage !== 'idle' ? live.current : null;
    const canvasRunningNode = canvasLive && canvasLive.nodeId !== undefined && canvasLive.nodeId !== null
      ? String(canvasLive.nodeId) : '';

    const canvasOutputs = new Map();
    // (a) 运行中：monitor 的 executed 事件已经缓存了「跑完的那个节点」的产物，先挂上，
    //     这样存图分支跑完就能看到图，不必等整条 prompt 结束。
    if (canvasLive && canvasLive.outputs !== null && typeof canvasLive.outputs === 'object') {
      for (const group of flattenOutputs(canvasLive.outputs, [])) {
        if (!Array.isArray(group.items) || group.items.length === 0) continue;
        const prev = canvasOutputs.get(String(group.nodeId)) || [];
        canvasOutputs.set(String(group.nodeId), [...group.items, ...prev]);
      }
    }
    // (b) 已完成：落盘记录的 outputs 是最终真相，合并在后（同节点排在前面的位置）。
    if (canvasRun && canvasRun.record && canvasRun.record.outputs !== null && typeof canvasRun.record.outputs === 'object') {
      for (const group of flattenOutputs(canvasRun.record.outputs, canvasRun.record.executed || [])) {
        if (!Array.isArray(group.items) || group.items.length === 0) continue;
        const prev = canvasOutputs.get(String(group.nodeId)) || [];
        canvasOutputs.set(String(group.nodeId), [...prev, ...group.items]);
      }
    }

    // 槽位媒体解析挂在当前工作流 / 节点定义 / 本次产物上，逻辑本体是模块级的纯函数。
    const slotMediaOfLocal = (nodeId, slotName, kindWanted) =>
      slotMediaOf({workflow, nodes, outputs: canvasOutputs}, nodeId, slotName, kindWanted);

    const selectedNode = selected.length === 1 ? workflow[selected[0]] : undefined;
    const selectedId = selected.length === 1 ? selected[0] : undefined;

    /* ------------------------- 运行记录 tab ------------------------- */

    const runFiltered = filterRuns(runs, jobQuery);
    // 现在所有任务本质都是「画布任务」：配方只是预加载了参数的同一张图。
    // 所以不再分「配方任务 / 画布任务 / 未知来源」三桶，来源改由每行的标签说明。
    const runMatched = runFiltered.length;
    const runPages = Math.max(1, Math.ceil(runMatched / runPageSize));
    // 页码夹在合法范围里：搜索/删除把总数变小时不会停在空页上。
    const runPageSafe = Math.min(Math.max(1, runPageIndex), runPages);
    const runShownRows = runFiltered.slice((runPageSafe - 1) * runPageSize, runPageSafe * runPageSize);
    const runShownIds = new Set(runShownRows
      .map((run) => String(run && run.promptId !== undefined && run.promptId !== null ? run.promptId : '')));

    const runRowNode = (run) => {
      const badge = statusBadge(run.status);
      const pid = String(run.promptId === undefined || run.promptId === null ? '' : run.promptId);
      const summary = runSummaryLine(run);
      return h('button', {
        key: 'run:' + pid,
        type: 'button',
        className: 'cfs-run' + (runSel !== '' && pid === runSel ? ' on' : ''),
        title: pid + ' · ' + summary + ' · ' + relativeTime(run.at),
        onClick: async () => {
          if (run.legacy === true) {
            // 老记录没有节点图（旧接口只有元数据），载不进画布；产出去图库看。
            notify('这条是旧记录，没有节点图可载入画布；产物请到「图库」看', 'err');
            return;
          }
          // 再点同一条 = 收起；第一次点 = 展开详情 + 把这张图放回画布。
          if (runSel === pid) {
            setRunSel('');
            setRunDetail(null);
            return;
          }
          const record = await loadRunDetail(pid);
          if (record !== undefined && record !== null) loadRecordToCanvas(record);
        },
      },
        h('span', {className: 'when'}, relativeTime(run.at)),
        h('span', {className: badge.className}, badge.text),
        h('span', {className: 'pid'}, pid.slice(0, 8)),
        h('span', {className: 'what'}, summary));
    };
    /** 详情块只建一次：插在被选中那一行下面，而不是整个列表的末尾。 */
    const runDetailBlock = (pid) => h('div', {key: 'rdetail:' + pid, className: 'cfs-detail'},
      ...runDetailSections(runDetail, {
        expanded: detailExpanded,
        busy: runDetailBusy,
        onCopy: copyPromptId,
        onPreview: (item) => setPreview(item),
        onToggleNodes: () => setDetailExpanded(!detailExpanded),
        onLoadCanvas: (record) => loadRecordToCanvas(record),
        onRefresh: () => loadRunDetail(runSel, true),
        onDelete: (pid) => deleteRunRecord(pid),
        onClose: () => { setRunSel(''); setRunDetail(null); },
      }));

    const rowPid = (run) => String(run && run.promptId !== undefined && run.promptId !== null ? run.promptId : '');

    const runGroupBlock = (key, title, folded, onToggle, rows, emptyText) => [
      h('button', {key: 'rgh:' + key, className: 'cfs-drawer',
        title: (folded ? '展开' : '收起') + title,
        onClick: onToggle},
        (folded ? '▸ ' : '▾ ') + title + ' · ' + rows.length),
      // 组收起：整块（含已展开的详情）一起藏起来；runSel 不动，
      // 所以再展开时原来那条仍然是展开状态。
      folded
        ? null
        : (rows.length === 0
          ? h('div', {key: 'rge:' + key, className: 'cfs-empty'}, emptyText)
          : rows.flatMap((run) => (rowPid(run) === runSel
            ? [runRowNode(run), runDetailBlock(runSel)]
            : [runRowNode(run)]))),
    ];
    const jobsNodes = runs.length === 0 && !runsLegacy
      ? [h('div', {key: 'rempty', className: 'cfs-empty'}, '没有任务记录')]
      : [
        h('div', {key: 'rbar', style: {width: '100%', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap'}},
          h('input', {key: 'rq', className: 'cfs-search cfs-gsearch', value: jobQuery,
            placeholder: '搜索运行（配方 / promptId / 日期）…',
            onChange: (event) => { setJobQuery(event.target.value); setRunPageIndex(1); }}),
          h('span', {key: 'rcount', className: 'cfs-tag'},
            (jobQuery.trim() === '' ? '共 ' : '匹配 ') + runMatched + ' 条')),
        // 旧接口兜底时明说一句：这批记录本来就没有工作流与输出。
        runsLegacy
          ? h('div', {key: 'rlegacy', className: 'cfs-empty',
            style: {padding: '0', textAlign: 'left', width: '100%'}}, RUN_LEGACY_NOTICE)
          : null,
        ...runGroupBlock('all', '运行记录', jobAllFolded, () => {
          const next = !jobAllFolded;
          setJobAllFolded(next);
          writeFlag(JOB_ALL_FOLD_KEY, next);
        }, runShownRows, '还没有运行记录'),
        runMatched === 0
          ? h('div', {key: 'rnone', className: 'cfs-empty'}, '没有匹配的运行记录：换个关键词，或清空搜索框')
          : null,
        // 分页条与图库同一套外观（.cfs-pager 已居中）。
        runMatched === 0
          ? null
          : h('div', {key: 'rpager', className: 'cfs-pager', role: 'group', 'aria-label': '运行记录分页'},
            h('button', {key: 'rprev', type: 'button', className: 'cfs-btn',
              disabled: runPageSafe <= 1,
              title: '上一页',
              onClick: () => setRunPageIndex(Math.max(1, runPageSafe - 1))}, '‹ 上一页'),
            h('span', {key: 'rpos', className: 'cfs-tag', 'aria-live': 'polite'},
              '第 ' + runPageSafe + ' / ' + runPages + ' 页 · 共 ' + runMatched + ' 条'),
            h('button', {key: 'rnext', type: 'button', className: 'cfs-btn',
              disabled: runPageSafe >= runPages,
              title: '下一页',
              onClick: () => setRunPageIndex(Math.min(runPages, runPageSafe + 1))}, '下一页 ›'),
            h('label', {key: 'rsize', className: 'cfs-tag'}, '每页 ',
              h('select', {className: 'cfs-select', value: String(runPageSize),
                'aria-label': '运行记录每页条数',
                onChange: (event) => {
                  const next = Number(event.target.value);
                  setRunPageSize(Number.isFinite(next) && next > 0 ? next : JOB_PAGE_SIZE);
                  setRunPageIndex(1);
                }},
                ...[20, 50, 100].map((n) => h('option', {key: n, value: String(n)}, String(n)))))),
        // 兜底：选中行被分页挤出本页时，详情仍然能看到（否则点了没反应）。
        runSel !== '' && !runShownIds.has(runSel) && !jobAllFolded ? runDetailBlock(runSel) : null,
      ];

    /* ------------------------- 图库 tab ------------------------- */

    /**
     * 分页在服务端，这里只剩最小派生：
     *   galleryPage    —— 当前页（服务端已过滤、排序、切片）；
     *   galleryVisible —— 语义别名，供预览翻页与批量操作沿用；
     *   galleryById    —— taskId → 条目，选中与预览查找 O(1)。
     * 原来的 rows / facets / visible 三遍本地计算，整套搬进了 gallery.js 的 queryGallery。
     */
    const galleryPage = gallery;
    const galleryVisible = gallery;
    const galleryById = useMemo(() => {
      const map = new Map();
      for (const item of galleryPage) {
        const id = String((item && item.taskId) || '');
        if (id !== '' && !map.has(id)) map.set(id, item);
      }
      return map;
    }, [galleryPage]);
    const galleryGroups = useMemo(
      () => (galleryGroup ? groupGalleryByTime(galleryPage) : []),
      [galleryPage, galleryGroup],
    );
    // 选中态按全量查：预览翻页或从任务记录跳过来时，目标可能不在当前页。
    const galleryPick = gallerySel === '' ? undefined : galleryById.get(gallerySel);
    const galleryMeta = galleryPick && galleryPick.meta && typeof galleryPick.meta === 'object' ? galleryPick.meta : null;
    const galleryFiltered = galleryQuery.trim() !== '' || galleryKind !== 'all'
      || gallerySource !== 'all' || galleryRange !== 'all';
    // 抽屉里生效了几项：按钮上直接显示，不点开也知道有筛选在起作用。
    const galleryFilterCount = (gallerySource !== 'all' ? 1 : 0) + (galleryRange !== 'all' ? 1 : 0)
      + (galleryGroup ? 1 : 0) + (galleryCanvas ? 1 : 0);

    // 空结果时把"到底筛了什么"写清楚，并给一键重置。
    const galleryFilterSummary = [
      galleryKind === 'all' ? '' : '类型 ' + (galleryKind === 'image' ? '图像' : '视频'),
      gallerySource === 'all' ? '' : '来源 ' + GALLERY_SOURCE_LABEL[gallerySource],
      galleryRange === 'all' ? '' : '时间 ' + GALLERY_RANGE_LABEL[galleryRange],
      galleryQuery.trim() === '' ? '' : '搜索「' + galleryQuery.trim() + '」',
      galleryGroup ? '按时间分组' : '',
      galleryCanvas ? '含画布产物' : '',
    ].filter((text) => text !== '').join(' · ');

    /**
     * 搜索防抖：输入值立刻上屏，过滤值 120ms 后跟上。
     * 原来的写法是每敲一个字符就重排 + 重建整张网格，中文输入法连续输入时尤其卡。
     * 清空搜索立刻生效（点了清除不该还要等 120ms）。
     */
    useEffect(() => {
      if (galleryQueryInput === '') {
        setGalleryQuery('');
        setGalleryPageIndex(1);
        return undefined;
      }
      const timer = setTimeout(() => {
        setGalleryQuery(galleryQueryInput);
        // 换了搜索词就该回到第一页：留在第 7 页看新结果等于什么都没搜到。
        setGalleryPageIndex(1);
      }, 250);
      return () => clearTimeout(timer);
    }, [galleryQueryInput]);

    /**
     * 筛选不再「自动纠正」：以前换类型后若来源 / 时间恰好为空，会偷偷把用户刚点的选择改回
     * 「全部」再弹一句提示——点下去就被系统推翻，这正是割裂感的来源。
     * 现在保留用户的选择，出口放到空态里的「移除这一个筛选」。
     */
    const gallerySearchPending = galleryQueryInput !== galleryQuery;

    function resetGalleryFilters() {
      // 搜索也是筛选的一部分：重置要连它一起清，否则点完还是一片空。
      setGalleryQueryInput('');
      setGalleryQuery('');
      setGallerySource('all');
      writeText(GALLERY_SOURCE_KEY, 'all');
      setGalleryRange('all');
      writeText(GALLERY_RANGE_KEY, 'all');
      setGalleryGroup(false);
      writeFlag(GALLERY_GROUP_KEY, false);
      setGalleryCanvas(false);
      writeFlag(GALLERY_CANVAS_KEY, false);
      setGallerySel('');
      setGalleryPageIndex(1);
    }
    // 已选的 file 集合：格子判定从 O(n) 的 includes 变成 O(1)。
    const galleryCheckedSet = useMemo(() => new Set(galleryChecked), [galleryChecked]);
    const galleryVisibleFiles = useMemo(
      () => new Set(galleryVisible.map((item) => (item && item.file) || '')),
      [galleryVisible],
    );
    const galleryCheckedHidden = galleryChecked.reduce(
      (count, file) => (galleryVisibleFiles.has(file) ? count : count + 1), 0,
    );
    const galleryAllSelected = galleryVisibleFiles.size > 0
      && [...galleryVisibleFiles].every((file) => galleryCheckedSet.has(file));

    /**
     * 传给 GalleryCell 的回调必须引用稳定，否则 memo 每次都失效（60 格全重画）。
     * 函数体通过 ref 取当前实现，闭包永远是最新那份（Shift 连选要读最新的 galleryVisible）。
     */
    const galleryHandlers = useRef({open: null, del: null, check: null});
    galleryHandlers.current = {
      open: openGalleryViewer,
      del: removeGalleryItem,
      check: toggleGalleryCheck,
    };
    const galleryCellOpen = useCallback((item) => galleryHandlers.current.open(item), []);
    const galleryCellDelete = useCallback((item) => galleryHandlers.current.del(item), []);
    const galleryCellCheck = useCallback((item, event) => galleryHandlers.current.check(item, event), []);

    // 空结果时给「移除这一个筛选」的 chip：比一句笼统的「重置筛选」精确。
    const galleryFilterChips = [
      galleryQuery.trim() === '' ? null : {
        key: 'q', label: '搜索「' + galleryQuery.trim() + '」',
        clear: () => { setGalleryQueryInput(''); setGalleryQuery(''); },
      },
      galleryKind === 'all' ? null : {
        key: 'k', label: '类型：' + (galleryKind === 'image' ? '图像' : '视频'),
        clear: () => { setGalleryKind('all'); setGalleryPageIndex(1); },
      },
      gallerySource === 'all' ? null : {
        key: 's', label: '来源：' + GALLERY_SOURCE_LABEL[gallerySource],
        clear: () => { setGallerySource('all'); writeText(GALLERY_SOURCE_KEY, 'all'); },
      },
      galleryLink === 'all' ? null : {
        key: 'l', label: '关联：' + GALLERY_LINK_LABEL[galleryLink],
        clear: () => { setGalleryLink('all'); writeText(GALLERY_LINK_KEY, 'all'); setGalleryPageIndex(1); },
      },
      galleryRange === 'all' ? null : {
        key: 'r', label: '时间：' + GALLERY_RANGE_LABEL[galleryRange],
        clear: () => { setGalleryRange('all'); writeText(GALLERY_RANGE_KEY, 'all'); },
      },
      galleryCanvas ? {
        key: 'c', label: '含画布产物',
        clear: () => { setGalleryCanvas(false); writeFlag(GALLERY_CANVAS_KEY, false); setGalleryPageIndex(1); },
      } : null,
      galleryGroup ? {
        key: 'g', label: '按时间分组',
        clear: () => { setGalleryGroup(false); writeFlag(GALLERY_GROUP_KEY, false); },
      } : null,
    ].filter((chip) => chip !== null);

    const galleryNodes = [
      // 抽屉就在图库 tab 内部：跟底部面板自己的「收起/展开」按钮各管各的，互不覆盖。
      h('button', {
        key: 'gfold', className: 'cfs-drawer',
        title: galleryFolded ? '展开图库' : '收起图库（只留这一行摘要）',
        onClick: () => {
          const next = !galleryFolded;
          setGalleryFolded(next);
          writeFlag(GALLERY_FOLD_KEY, next);
        },
      }, (galleryFolded ? '▸ ' : '▾ ') + '图库 · ' + galleryTotalAll + ' 项'
        + (galleryFiltered ? ' · 匹配 ' + galleryVisible.length : '')),
      galleryFolded ? null : h('div', {key: 'ghead', className: 'cfs-gtools'},
        // 主行只放高频操作：类型 / 搜索 / 筛选 / 排序 / 刷新 / 计数。
        h('div', {key: 'grow1', className: 'cfs-grow'},
          h('div', {key: 'gseg', className: 'cfs-gseg', role: 'group', 'aria-label': '产物类型'},
            ...['all', 'image', 'video'].map((kind) => {
              const label = kind === 'all' ? '全部' : kind === 'image' ? '图像' : '视频';
              const count = (galleryFacets.kindCount && galleryFacets.kindCount[kind]) || 0;
              return h('button', {
                key: kind,
                type: 'button',
                className: galleryKind === kind ? 'on' : '',
                'aria-pressed': galleryKind === kind,
                title: label + '：' + count + ' 项',
                onClick: () => { setGalleryKind(kind); setGalleryPageIndex(1); },
              }, label, h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
            })),
          // 关联：未关联单独一栏（服务端 facets.linkCount 给计数，原因分布在 title 里）。
          h('div', {key: 'glseg', className: 'cfs-gseg', role: 'group', 'aria-label': '关联状态'},
            ...GALLERY_LINKS.map((value) => {
              const count = (galleryFacets.linkCount && galleryFacets.linkCount[value]) || 0;
              return h('button', {
                key: 'l:' + value,
                type: 'button',
                className: galleryLink === value ? 'on' : '',
                'aria-pressed': galleryLink === value,
                title: GALLERY_LINK_LABEL[value] + '：' + count + ' 项',
                onClick: () => {
                  setGalleryLink(value);
                  writeText(GALLERY_LINK_KEY, value);
                  setGalleryPageIndex(1);
                },
              }, GALLERY_LINK_LABEL[value], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
            })),
          // 搜索：输入立刻上屏，过滤 120ms 后跟上；有内容时给清除按钮（Esc 同效）。
          h('div', {key: 'gsearchwrap', className: 'cfs-gsearchwrap'},
            h('input', {key: 'gsearch', type: 'search', className: 'cfs-search cfs-gsearch',
              value: galleryQueryInput,
              placeholder: '搜索 prompt / 配方 / 文件名…',
              'aria-label': '搜索图库',
              enterKeyHint: 'search',
              onChange: (event) => { setGalleryQueryInput(event.target.value); setGalleryPageIndex(1); },
              onKeyDown: (event) => {
                if (event.key === 'Escape' && galleryQueryInput !== '') {
                  event.stopPropagation();
                  setGalleryQueryInput('');
                  setGalleryQuery('');
                }
              }}),
            galleryQueryInput === '' ? null : h('button', {key: 'gclear', type: 'button', className: 'cfs-gclear',
              title: '清除搜索（Esc）', 'aria-label': '清除搜索',
              onClick: () => { setGalleryQueryInput(''); setGalleryQuery(''); }}, '✕')),
          gallerySearchPending
            ? h('span', {key: 'gpending', className: 'cfs-tag', role: 'status'}, '筛选中…')
            : null,
          h('button', {key: 'gfilt', type: 'button',
            className: 'cfs-btn' + (galleryFilterOpen || galleryFilterCount > 0 ? ' p' : ''),
            'aria-expanded': galleryFilterOpen,
            title: '来源 / 时间范围 / 分组',
            onClick: () => setGalleryFilterOpen(!galleryFilterOpen)},
            '筛选' + (galleryFilterCount > 0 ? ' · ' + galleryFilterCount : '')),
          h('select', {key: 'gsort', className: 'cfs-select', value: gallerySort,
            'aria-label': '排序方式',
            onChange: (event) => {
              setGallerySort(event.target.value);
              writeText(GALLERY_SORT_KEY, event.target.value);
              setGalleryPageIndex(1);
            }}, ...GALLERY_SORTS.map((sort) => h('option', {key: sort, value: sort}, GALLERY_SORT_LABEL[sort]))),
          h('button', {key: 'grefresh', type: 'button', className: 'cfs-btn', disabled: galleryBusy,
            title: '重新扫描产物目录',
            onClick: () => loadGallery({fresh: true})},
            galleryBusy ? '刷新中…' : '刷新'),
          // 选择模式的唯一入口：点它就全选本页，格子随即长出勾选框。
          gallerySelectMode
            ? null
            : h('button', {key: 'gsel', type: 'button', className: 'cfs-btn',
              title: '进入选择模式并全选本页（' + galleryVisible.length + ' 项）',
              onClick: enterGallerySelect}, '全选'),
          h('span', {key: 'gsp', className: 'cfs-sp'}),
          h('span', {key: 'gcount', className: 'cfs-tag'},
            (galleryFiltered ? '匹配 ' + galleryTotal + ' / ' : '共 ') + galleryTotalAll + ' 项'
            + ' · 本页 ' + galleryPage.length)),
        // 刷新中但已有内容：顶部一条细进度，不清空、不遮挡、不跳滚动。
        galleryBusy && galleryLoaded
          ? h('div', {key: 'gbar', className: 'cfs-gbar', role: 'status', 'aria-label': '正在刷新图库'})
          : null,
        galleryFilterOpen ? h('div', {key: 'gfilters', className: 'cfs-gfilters'},
          h('span', {key: 'lblsrc', className: 'cfs-gtaglbl'}, '来源'),
          ...GALLERY_SOURCES.map((source) => {
            const count = (galleryFacets.sourceCount && galleryFacets.sourceCount[source]) || 0;
            return h('button', {
              key: 'gsrc:' + source,
              className: 'cfs-btn' + (gallerySource === source ? ' p' : ''),
              title: GALLERY_SOURCE_LABEL[source] + '：' + count + ' 项',
              'aria-pressed': gallerySource === source,
              onClick: () => {
                setGallerySource(source);
                writeText(GALLERY_SOURCE_KEY, source);
                setGalleryPageIndex(1);
              },
            }, GALLERY_SOURCE_LABEL[source], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
          }),
          h('button', {key: 'gcanvas', className: 'cfs-btn' + (galleryCanvas ? ' p' : ''),
            'aria-pressed': galleryCanvas,
            title: '连同 ComfyUI output 目录一起列（画布提交的产物，没有参数侧车）',
            onClick: () => {
              const next = !galleryCanvas;
              setGalleryCanvas(next);
              writeFlag(GALLERY_CANVAS_KEY, next);
              setGalleryPageIndex(1);
            }},
            '包含画布产物'),
          h('span', {key: 'sep1', className: 'cfs-gsep'}),
          h('span', {key: 'lblrange', className: 'cfs-gtaglbl'}, '时间'),
          ...GALLERY_RANGES.map((range) => {
            const count = (galleryFacets.rangeCount && galleryFacets.rangeCount[range]) || 0;
            return h('button', {
              key: 'grange:' + range,
              className: 'cfs-btn' + (galleryRange === range ? ' p' : ''),
              title: GALLERY_RANGE_LABEL[range] + '：' + count + ' 项',
              'aria-pressed': galleryRange === range,
              onClick: () => {
                setGalleryRange(range);
                writeText(GALLERY_RANGE_KEY, range);
                setGalleryPageIndex(1);
              },
            }, GALLERY_RANGE_LABEL[range], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
          }),
          h('span', {key: 'sep2', className: 'cfs-gsep'}),
          h('button', {key: 'ggroup', className: 'cfs-btn' + (galleryGroup ? ' p' : ''),
            'aria-pressed': galleryGroup,
            title: '按今天 / 最近 7 天 / 最近 30 天 / 更早 分组显示',
            onClick: () => {
              const next = !galleryGroup;
              setGalleryGroup(next);
              writeFlag(GALLERY_GROUP_KEY, next);
            }}, '按时间分组'),
          galleryFilterCount > 0
            ? h('button', {key: 'greset', className: 'cfs-btn', onClick: resetGalleryFilters}, '重置筛选')
            : null)
        : null),
      // 四态：首次加载给骨架、失败给重试、空库给引导、筛空给「哪一项在挡路」。
      galleryFolded ? null : (galleryError !== ''
        ? h('div', {key: 'gerr', className: 'cfs-empty', role: 'alert'},
          h('div', {}, '图库加载失败：' + galleryError),
          h('button', {key: 'gretry', className: 'cfs-btn p', style: {marginTop: 6},
            onClick: () => loadGallery({fresh: true})}, '重试'))
        : galleryBusy && !galleryLoaded
          ? h('div', {key: 'gskel', className: 'cfs-ggrid', 'aria-hidden': 'true'},
            ...Array.from({length: 12}, (_, index) => h('div', {key: 'sk' + index, className: 'cfs-gskel'})))
          : galleryTotalAll === 0
            ? h('div', {key: 'gempty', className: 'cfs-empty'},
              galleryBusy ? '正在读图库…' : '图库是空的：生成一次后产物会出现在这里')
            : galleryVisible.length === 0
              ? h('div', {key: 'gnone', className: 'cfs-empty'},
                h('div', {}, '没有符合当前筛选的产物'),
                galleryFilterSummary === '' ? null
                  : h('div', {key: 'gwhy', className: 'cfs-gemptyhint'}, galleryFilterSummary),
                h('div', {key: 'gchips', className: 'cfs-gchips'},
                  ...galleryFilterChips.map((chip) => h('button', {
                    key: 'c:' + chip.key,
                    type: 'button',
                    className: 'cfs-btn',
                    title: '移除这个筛选条件',
                    onClick: chip.clear,
                  }, chip.label + ' ✕'))),
                h('button', {key: 'greset2', className: 'cfs-btn p', style: {marginTop: 6},
                  onClick: resetGalleryFilters}, '重置全部筛选'))
              : h('div', {key: 'ggridwrap', className: 'cfs-gwrap'},
                galleryGroup
                  ? galleryGroups.map((bucket) => h('div', {key: 'gb:' + bucket.key, className: 'cfs-gbucket'},
                    h('div', {className: 'cfs-gbhead'}, bucket.label + ' · ' + bucket.items.length + ' 项'),
                    h('div', {className: 'cfs-ggrid', role: 'list'},
                      ...bucket.items.map((item) => h(GalleryCell, {
                        key: item.taskId + ':' + item.file,
                        item,
                        selected: gallerySel === item.taskId,
                        checked: galleryCheckedSet.has(item.file),
                        selectMode: gallerySelectMode,
                        onOpen: galleryCellOpen,
                        onDelete: galleryCellDelete,
                        onCheck: galleryCellCheck,
                      })))))
                  : h('div', {key: 'ggrid', className: 'cfs-ggrid', role: 'list'},
                    ...galleryPage.map((item) => h(GalleryCell, {
                      key: item.taskId + ':' + item.file,
                      item,
                      selected: gallerySel === item.taskId,
                      checked: galleryCheckedSet.has(item.file),
                      selectMode: gallerySelectMode,
                      onOpen: galleryCellOpen,
                      onDelete: galleryCellDelete,
                      onCheck: galleryCellCheck,
                    }))),
                // 分页条：后端分页之后，滚动加载换成了明确的翻页。
                h('div', {key: 'gpager', className: 'cfs-pager', role: 'group', 'aria-label': '分页'},
                  h('button', {key: 'prev', type: 'button', className: 'cfs-btn',
                    disabled: galleryBusy || galleryPageIndex <= 1,
                    title: '上一页',
                    onClick: () => setGalleryPageIndex(Math.max(1, galleryPageIndex - 1))}, '‹ 上一页'),
                  h('span', {key: 'pos', className: 'cfs-tag', 'aria-live': 'polite'},
                    '第 ' + galleryPageIndex + ' / ' + galleryPages + ' 页 · 共 ' + galleryTotal + ' 项'),
                  h('button', {key: 'next', type: 'button', className: 'cfs-btn',
                    disabled: galleryBusy || galleryPageIndex >= galleryPages,
                    title: '下一页',
                    onClick: () => setGalleryPageIndex(Math.min(galleryPages, galleryPageIndex + 1))}, '下一页 ›'),
                  h('span', {key: 'sp', className: 'cfs-sp'}),
                  h('label', {key: 'size', className: 'cfs-tag'}, '每页 ',
                    h('select', {className: 'cfs-select', value: String(galleryPageSize),
                      'aria-label': '每页条数',
                      onChange: (event) => {
                        const next = Number(event.target.value);
                        setGalleryPageSize(Number.isFinite(next) && next > 0 ? next : GALLERY_PAGE_SIZE);
                        setGalleryPageIndex(1);
                      }},
                      ...[24, 48, 60, 96].map((n) => h('option', {key: n, value: String(n)}, String(n)))))))),
      // 选择模式的操作条：进入模式就出现（哪怕一条没选），退出才算结束。
      gallerySelectMode && !galleryFolded
        ? h('div', {key: 'gbatchbar', className: 'cfs-gbatch', role: 'region', 'aria-label': '批量操作'},
          h('span', {'aria-live': 'polite'},
            galleryChecked.length === 0
              ? '选择模式：点卡片任意位置即可选中'
              : '已选 ' + galleryChecked.length + ' 条'
                + (galleryCheckedHidden > 0 ? '（其中 ' + galleryCheckedHidden + ' 条不在本页）' : '')),
          h('span', {className: 'cfs-sp'}),
          h('button', {key: 'ball', type: 'button', className: 'cfs-btn',
            title: galleryAllSelected ? '取消全选本页（' + galleryVisible.length + ' 项）' : '全选本页（' + galleryVisible.length + ' 项）',
            onClick: toggleSelectAllVisible}, galleryAllSelected ? '取消全选' : '全选'),
          h('button', {key: 'binv', type: 'button', className: 'cfs-btn',
            title: '反选本页',
            onClick: () => {
              const visible = new Set(galleryVisible.map((item) => (item && item.file) || ''));
              setGalleryChecked((prev) => {
                const set = new Set(prev);
                for (const file of visible) { if (set.has(file)) set.delete(file); else set.add(file); }
                return [...set];
              });
            }}, '反选'),
          h('button', {key: 'bdel', type: 'button', className: 'cfs-btn cfs-danger',
            disabled: galleryChecked.length === 0,
            title: galleryChecked.length === 0 ? '先选中要删的产物' : '删除勾选的产物（5 秒内可在提示条上撤销）',
            onClick: () => {
              const wanted = new Set(galleryChecked);
              const onPage = gallery.filter((item) => wanted.has(item.file));
              const offPage = galleryChecked.filter((file) => !galleryVisibleFiles.has(file));
              removeGalleryItems(onPage, offPage);
            }}, '删除 ' + galleryChecked.length + ' 条'),
          h('button', {key: 'bclose', type: 'button', className: 'cfs-btn',
            title: '退出选择模式（Esc）', onClick: exitGallerySelect}, '退出选择')) : null,
      galleryFolded || galleryPick === undefined ? null : h(GalleryPanel, {
        key: 'gpanel', pick: galleryPick, meta: galleryMeta,
        onReuse: reuseParams, onDefaults: defaultsFor, onOpenViewer: openGalleryViewer,
        onRecover: recoverGalleryItem, recovering: galleryRecovering,
        recovery: galleryRecovery[String((galleryPick && galleryPick.file) || '')] ?? null,
      }),
    ];

    // 预览翻页序列 = 当前页的顺序：分页之后 ←/→ 在页内循环，跨页请先用分页条翻。
    const galleryIndex = galleryView === null ? -1
      : galleryVisible.findIndex((item) => item.taskId === galleryView.taskId && item.file === galleryView.file);

    /** 预览浮窗拖动：只有按住标题栏才移动；按钮/链接/播放器不触发。 */
    function onGvHeadDown(event) {
      if (event.button !== 0) return;
      if (event.target && event.target.closest && event.target.closest('button,a,input,video')) return;
      const box = event.currentTarget && event.currentTarget.closest ? event.currentTarget.closest('.cfs-gvbox') : null;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      event.preventDefault();
      // 抓住指针：快速甩动时事件不会丢给 DSH 的其它区域，拖动不会中断。
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
        gvDragRef.current = {dx: event.clientX - rect.left, dy: event.clientY - rect.top, node: event.currentTarget, pointerId: event.pointerId};
      } catch {
        gvDragRef.current = {dx: event.clientX - rect.left, dy: event.clientY - rect.top, node: null, pointerId: event.pointerId};
      }
      setGalleryViewPos({x: rect.left, y: rect.top, w: rect.width});
    }

    function onGvMove(event) {
      const drag = gvDragRef.current;
      if (drag === null) return;
      setGalleryViewPos((prev) => {
        if (prev === null) return prev;
        const maxX = Math.max(0, (window.innerWidth || 1600) - prev.w);
        const maxY = Math.max(0, (window.innerHeight || 900) - 48);
        return {...prev,
          x: Math.max(0, Math.min(maxX, event.clientX - drag.dx)),
          y: Math.max(0, Math.min(maxY, event.clientY - drag.dy))};
      });
    }

    function onGvUp() {
      const drag = gvDragRef.current;
      // 捕获是在标题栏上申请的，就得在标题栏上释放（作用在遮罩上是空操作）。
      if (drag && drag.node && typeof drag.node.releasePointerCapture === 'function') {
        try { drag.node.releasePointerCapture(drag.pointerId); } catch { /* 已释放 */ }
      }
      gvDragRef.current = null;
    }

    function closeGalleryView() {
      setGalleryView(null);
      setGalleryViewPos(null);
      gvDragRef.current = null;
    }

    function stepGallery(delta) {
      if (galleryIndex < 0 || galleryVisible.length === 0) return;
      const next = galleryVisible[(galleryIndex + delta + galleryVisible.length) % galleryVisible.length];
      setGalleryView(next);
      setGallerySel(next.taskId);
    }

    /**
     * 预览打开期间的四件事：锁住背后的滚动、把焦点关进浮层、键盘操作、关掉后还原焦点。
     * 少任何一件，用键盘或触控板的人就会觉得「这个浮窗很毛」——背景在动、Tab 跑丢、Esc 找不到。
     */
    useEffect(() => {
      if (galleryView === null) return undefined;
      const previousOverflow = document.body.style.overflow;
      const previousOverscroll = document.body.style.overscrollBehavior;
      document.body.style.overflow = 'hidden';
      document.body.style.overscrollBehavior = 'contain';
      const box = galleryViewBoxRef.current;
      const focusables = () => (box === null ? [] : Array.from(
        box.querySelectorAll('button, a[href], video[controls], [tabindex]:not([tabindex="-1"])'),
      )).filter((node) => !node.disabled);
      const close = box === null ? null : box.querySelector('.cfs-gvclose');
      if (close && typeof close.focus === 'function') close.focus();

      const onKeyDown = (event) => {
        if (event.key === 'Escape') { event.preventDefault(); closeGalleryView(); return; }
        if (event.key === 'ArrowLeft') { event.preventDefault(); stepGallery(-1); return; }
        if (event.key === 'ArrowRight') { event.preventDefault(); stepGallery(1); return; }
        if (event.key === 'Home') {
          event.preventDefault();
          if (galleryVisible.length > 0) { setGalleryView(galleryVisible[0]); setGallerySel(galleryVisible[0].taskId); }
          return;
        }
        if (event.key === 'End') {
          event.preventDefault();
          if (galleryVisible.length > 0) {
            const last = galleryVisible[galleryVisible.length - 1];
            setGalleryView(last);
            setGallerySel(last.taskId);
          }
          return;
        }
        // Delete 与格子上的 ✕ 走同一条「乐观删除 + 可撤销」路径；播放器里的删除键留给视频。
        if ((event.key === 'Delete') && !(event.target && event.target.closest && event.target.closest('video'))) {
          event.preventDefault();
          removeGalleryItem(galleryView);
          return;
        }
        if (event.key === 'Tab') {
          const list = focusables();
          if (list.length === 0) return;
          const at = list.indexOf(document.activeElement);
          if (event.shiftKey && (at <= 0)) { event.preventDefault(); list[list.length - 1].focus(); }
          else if (!event.shiftKey && (at === list.length - 1 || at === -1)) { event.preventDefault(); list[0].focus(); }
          return;
        }
        if (event.key === 'Enter') {
          if (typeof galleryView.url === 'string' && galleryView.url !== '') {
            window.open(galleryView.url, '_blank', 'noopener');
          }
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        document.body.style.overflow = previousOverflow;
        document.body.style.overscrollBehavior = previousOverscroll;
        const back = galleryViewReturnRef.current;
        if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
      };
    }, [galleryView, galleryIndex, galleryVisible]);

    /** 预加载前后各一张：按 ←/→ 时不用等网络，翻页手感才连得上。 */
    useEffect(() => {
      if (galleryView === null || galleryIndex < 0 || galleryVisible.length < 2) return;
      for (const delta of [-1, 1]) {
        const next = galleryVisible[(galleryIndex + delta + galleryVisible.length) % galleryVisible.length];
        if (next && next.kind !== 'video' && typeof next.url === 'string' && next.url !== '') {
          const image = new Image();
          image.src = next.url;
        }
      }
    }, [galleryView, galleryIndex, galleryVisible]);

    /**
     * 图库区域内的快捷键：Ctrl/Cmd+A 全选筛选结果、Esc 清空选择。
     * 只在焦点落在图库内时生效，不抢宿主的全选与 Esc。
     */
    useEffect(() => {
      if (galleryFolded) return undefined;
      const onKeyDown = (event) => {
        if (galleryView !== null) return;
        const target = event.target;
        if (!target || typeof target.closest !== 'function') return;
        if (!target.closest('.cfs-gwrap, .cfs-gtools')) return;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        if ((event.key === 'a' || event.key === 'A') && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          enterGallerySelect();
          return;
        }
        if (event.key === 'Escape' && gallerySelectMode) {
          event.preventDefault();
          exitGallerySelect();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [galleryFolded, galleryView, gallerySelectMode, galleryChecked.length, galleryVisible]);

    /* ------------------------- 模板/库 ------------------------- */

    const libNeedle = libQuery.trim().toLowerCase();

    const workflowSourceLabel = (source) => (source === 'template' ? '外部工作流'
      : source === 'library' ? '我的库'
        : source === 'recipe-base' ? '配方 base'
          : String(source || '工作流'));

    // 配方按 base 签名索引：工作流树里每个节点下挂的就是这一组。
    const recipesBySig = new Map();
    for (const item of recipeList) {
      const sig = item && typeof item.workflowSig === 'string' ? item.workflowSig : '';
      if (sig === '') continue;
      if (!recipesBySig.has(sig)) recipesBySig.set(sig, []);
      recipesBySig.get(sig).push(item);
    }

    const kidMatches = (item) => {
      if (libNeedle === '') return true;
      const hay = [item && item.label, item && item.name, item && item.id]
        .concat(Array.isArray(item && item.outputs) ? item.outputs : [])
        .filter((value) => typeof value === 'string').join(' ').toLowerCase();
      return hay.includes(libNeedle);
    };

    // 搜索时树头显示「匹配到多少条配方」，别拿全量数糊人。
    // 按签名去重（不用 recipeCount：host 只把它记在同签名第一行，其余行是 0，会漏数）。
    const recipeShownCount = () => {
      let total = 0;
      const seen = new Set();
      for (const node of workflowList) {
        const sig = node && typeof node.signature === 'string' ? node.signature : '';
        if (sig !== '') {
          if (seen.has(sig)) continue;
          seen.add(sig);
        }
        total += (recipesBySig.get(sig) || []).filter(kidMatches).length;
      }
      return total;
    };

    const wfNodes = workflowList.filter((node) => {
      if (libNeedle === '') return true;
      const hay = [node && node.name, node && node.id, node && node.origin, node && node.source]
        .filter((value) => typeof value === 'string').join(' ').toLowerCase();
      if (hay.includes(libNeedle)) return true;
      return (recipesBySig.get(node && node.signature) || []).some(kidMatches);
    });

    /** 从「工作流树」直接跳到创作台选中这份配方：写「上次选择」→ 切模式 → 重挂创作台。 */
    function jumpRecipe(item) {
      const id = String(item && item.id ? item.id : '');
      if (id === '') return;
      rememberRecipe(id);
      // 配方就是预置了参数的图：直接载入画布，不再切第二套表单。
      openRecipeOnCanvas(id);
    }

    /* ------------------------- 队列 tab ------------------------- */

    // promptId -> 记录：队列条目拿得到「这是哪个配方提交的」，不用再猜。
    const runByPid = new Map();
    for (const run of runs) {
      if (run && typeof run.promptId === 'string' && run.promptId !== '') runByPid.set(run.promptId, run);
    }

    /**
     * 一条队列任务：第一行认人（配方 / 类别 / 节点数 / 参数），第二行是它自己的进度，
     * 第三行是提示词，脚注放 promptId 与时间。原来的「运行 #123 abcdef12」没有任何可用信息。
     */
    const queueRowNode = (item, state) => {
      const pid = String(item && item.promptId !== undefined && item.promptId !== null ? item.promptId : '');
      const info = queuePromptInfo(item && item.prompt ? item.prompt : null);
      const run = runByPid.get(pid);
      const recipeName = run && typeof run.recipe === 'string' ? run.recipe : '';
      const liveCurrent = live && live.current && live.current.promptId === pid ? live.current : null;
      const percent = liveCurrent && Number.isFinite(liveCurrent.percent)
        ? Math.max(0, Math.min(100, Math.round(liveCurrent.percent))) : 0;
      const bits = queueInfoBits(info);
      const brief = queueTextBrief(info, 76);
      const running = state === 'running';
      const stopIt = (label, call) => h('button', {
        className: 'cfs-btn d', style: {padding: '1px 6px'}, type: 'button',
        onClick: () => call().then(loadQueue).catch((error) => notify(error.message, 'err')),
      }, label);
      return h('div', {className: 'cfs-qrow' + (running ? ' running' : ''), key: state + ':' + pid},
        h('div', {className: 'cfs-qline1'},
          h('span', {className: 'cfs-badge ' + (running ? 'ok' : 'dim')}, running ? '运行中' : '排队中'),
          h('span', {className: 'cfs-qnum'}, '#' + String(item && item.number !== undefined ? item.number : '?')),
          recipeName !== ''
            ? h('b', {className: 'cfs-qname', title: '配方 ' + recipeName}, recipeName)
            : h('span', {className: 'cfs-qname dim'}, '未记录配方'),
          bits.length === 0 ? null : h('span', {className: 'cfs-qbits'}, bits.join(' · ')),
          h('span', {className: 'cfs-sp'}),
          h('button', {className: 'cfs-btn', style: {padding: '1px 6px'}, type: 'button',
            onClick: () => loadJob(pid)}, '查看'),
          running
            ? stopIt('中断', () => api('POST', 'cancel', {promptId: pid}))
            : stopIt('取消', () => api('POST', 'queue', {delete: [pid]}))),
        running
          ? h('div', {className: 'cfs-qline2'},
            h('div', {className: 'cfs-qbar' + (percent > 0 ? '' : ' idle')},
              h('i', {style: {width: percent + '%'}})),
            h('span', {className: 'cfs-qprog'}, queueProgressText(liveCurrent)),
            liveCurrent && Number.isFinite(liveCurrent.etaSec) && liveCurrent.etaSec > 0
              ? h('span', {className: 'cfs-tag'}, '预计 ' + formatDuration(liveCurrent.etaSec))
              : null,
            liveCurrent && typeof liveCurrent.nodeClass === 'string' && liveCurrent.nodeClass !== ''
              ? h('span', {className: 'cfs-tag'}, liveCurrent.nodeClass)
              : null,
            // 模型初始化阶段的 tqdm 描述：加载时没有步数，这一句就是「还在动」的证据。
            liveCurrent && liveCurrent.stage === 'loading'
              && typeof liveCurrent.note === 'string' && liveCurrent.note !== ''
              ? h('span', {className: 'cfs-tag'}, liveCurrent.note)
              : null)
          : null,
        brief === '' ? null : h('div', {className: 'cfs-qtext', title: queueTextBrief(info, 300)}, brief),
        h('div', {className: 'cfs-qfoot'},
          h('span', {className: 'cfs-tag'}, 'promptId ' + (pid.length > 12 ? pid.slice(0, 12) + '…' : pid)),
          run && typeof run.at === 'string' ? h('span', {className: 'cfs-tag'}, '提交 ' + relativeTime(run.at)) : null,
          liveCurrent && Number.isFinite(liveCurrent.elapsedSec) && liveCurrent.elapsedSec > 0
            ? h('span', {className: 'cfs-tag'}, '已跑 ' + formatDuration(liveCurrent.elapsedSec))
            : null));
    };

    const queueActive = queue.running.length + queue.pending.length;
    const queueNodes = [
      h('div', {key: 'qhead', className: 'cfs-qhead'},
        h('span', {className: 'cfs-tag'}, '运行 ' + queue.running.length + ' · 排队 ' + queue.pending.length),
        live && live.queue && live.queue.stale === true
          ? h('span', {className: 'cfs-tag', title: '长队列时 /queue 会读得慢；这一次没读回来，显示的是上一拍的排队数'},
            '队列读数偏旧')
          : null,
        live && typeof live.compact === 'string' && live.compact !== ''
          ? h('span', {className: 'cfs-tag cfs-qhint', title: live.compact}, live.compact)
          : null,
        h('span', {className: 'cfs-sp'}),
        h('button', {key: 'qrefresh', className: 'cfs-btn', style: {padding: '1px 7px'}, type: 'button',
          onClick: () => loadQueue()}, '刷新')),
      queueActive === 0
        ? h('div', {key: 'qempty', className: 'cfs-empty'},
          '队列为空：提交任务后，这里会逐条列出「运行中 / 排队中」，进度就画在对应那条上')
        : null,
      queue.running.length === 0
        ? null
        : h('div', {key: 'qgr', className: 'cfs-qgroup'}, '运行中 · ' + queue.running.length),
      ...queue.running.map((item) => queueRowNode(item, 'running')),
      queue.pending.length === 0
        ? null
        : h('div', {key: 'qgp', className: 'cfs-qgroup'}, '排队中 · ' + queue.pending.length),
      ...queue.pending.map((item) => queueRowNode(item, 'pending')),
    ];

    const zoom = (factor) => {
      const rect = canvasRef.current.getBoundingClientRect();
      const px = rect.width / 2;
      const py = rect.height / 2;
      const current = viewRef.current;
      const k = Math.min(2.5, Math.max(0.2, current.k * factor));
      setView({k, x: px - ((px - current.x) * k) / current.k, y: py - ((py - current.y) * k) / current.k});
    };

    const instanceTag = (inst, key, label) => {
      const slot = inst && inst[key];
      const on = Boolean(slot && slot.online);
      const pidText = on && Array.isArray(slot.pids) && slot.pids.length > 0 ? ' · PID ' + slot.pids.join('、') : '';
      return h('span', {
        className: 'cfs-tag' + (on ? '' : ' off'),
        title: label + ' 端口 ' + (slot ? slot.port : '?') + (on ? ' 运行中' + pidText : ' 未运行'),
      }, label + (on ? ' ●' : ' ○'));
    };

    /**
     * 网关那一格：在线照旧是只读状态灯，离线时换成按钮。
     * 以前这里是死标签——网关没起时用户点它毫无反应，也没有别处能拉起来。
     */
    const gatewayTag = (inst) => {
      const slot = inst && inst.gateway;
      if (slot && slot.online) return instanceTag(inst, 'gateway', '网关');
      const port = slot ? slot.port : 19488;
      return h('button', {
        type: 'button',
        className: 'cfs-tag cfs-gwgo',
        disabled: busy !== '',
        title: '网关（' + port + '）未监听：点这里拉起常驻网关 qwen_gateway.py。网关在跑时「启动 ComfyUI」由它代劳——无控制台窗口，也不会随 DSH 重启被杀。',
        onClick: startGatewayService,
      }, busy === '启动网关…' ? '网关 启动中…' : '网关 ○ 点此启动');
    };

    const statusText = status === undefined
      ? '连接中…'
      : status.online
        ? '在线 · ' + String(status.baseUrl || '').replace('http://', '') + (status.comfy && status.comfy.version ? ' · ' + status.comfy.version : '')
        : '离线 · ' + ((status.config && status.config.candidates && status.config.candidates[0]) || '');

    const gpu = status && status.comfy && status.comfy.devices && status.comfy.devices[0];
    const localGpu = status && status.gpu;
    const gpuText = gpu && gpu.vramTotal
      ? Math.round((gpu.vramFree || 0) / 1048576) + '/' + Math.round(gpu.vramTotal / 1048576) + 'MB'
      : localGpu && localGpu.totalMiB
        ? localGpu.freeMiB + '/' + localGpu.totalMiB + 'MB'
        : '';

    return h('div', {className: 'cfs', 'data-theme': themeResolved},
      h('div', {className: 'cfs-top'},
        h('span', {className: 'cfs-dot' + (online ? ' on' : '')}),
        h('span', {className: 'cfs-tag'}, statusText),
        gpuText ? h('span', {className: 'cfs-tag'}, '显存 ' + gpuText) : null,
        status && status.instances ? h('span', {className: 'cfs-inst'},
          instanceTag(status.instances, 'video', '视频'),
          instanceTag(status.instances, 'image', '图像'),
          gatewayTag(status.instances)) : null,
        // 进度属于「正在跑的那一条」，所以进度条画在队列条目上；顶栏只留一个能跳过去的运行指示。
        live && live.current && live.current.source !== 'idle' && live.current.stage !== 'idle'
          ? h('button', {
            type: 'button', className: 'cfs-live',
            title: (live.summary || '正在执行') + ' · 点开队列看每一条的进度',
            onClick: () => { setTab('queue'); setShowBottom(true); },
          },
            h('span', {className: 'cfs-dot on'}),
            h('span', {className: 'cfs-tag'},
              '运行中' + (Number.isFinite(live.current.percent) ? ' ' + Math.round(live.current.percent) + '%' : '')))
          : null,
        !online ? h('button', {className: 'cfs-btn p', disabled: busy !== '', onClick: startService}, busy || '启动 ComfyUI') : null,
        online ? h('button', {className: 'cfs-btn', onClick: stopVideo, disabled: busy !== '', title: '杀掉 8188 上的进程树并释放显存'}, '停止视频实例') : null,
        h('span', {className: 'cfs-mode'},
          h('span', {className: 'cfs-tag'}, '工作流（画布）')),
        h('button', {
          type: 'button',
          className: 'cfs-btn cfs-theme',
          onClick: cycleTheme,
          title: '主题：自动（跟随系统）→ 暗色 → 亮色，点击切换',
        }, themePref === 'auto' ? '主题·自动' : themePref === 'light' ? '主题·亮' : '主题·暗'),
        h('span', {className: 'cfs-sp'}),
        // 工作流工具条只在工作流模式渲染（创作模式下画布是隐藏的，运行会提交看不见的图）。
        h(GraphBar, {
          mode, busy, online, name, onName: setName,
          onNew: newBlank,
          onLibrary: () => { loadLibrary(); setTab('library'); setShowBottom(true); },
          onImport: importJson,
          onExport: exportJson,
          onSave: save,
          onValidate: validate,
          onArrange: autoArrange,
          onInterrupt: interrupt,
          onRun: run,
          fileRef,
          onFile,
        })),

      // 创作台已下线：配方就是预置参数的图，统一在画布上改与运行。
      h('div', {className: 'cfs-main'},
        h(Palette, {nodes, categories: [], onAdd: addNode, onReload: () => { loadStatus(true); loadNodes(true); }}),

        h('div', {className: 'cfs-canvas' + (panning ? ' panning' : ''), ref: canvasRef, onPointerDown: onCanvasDown},
          h('div', {className: 'cfs-world', style: {transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')'}},
            h('svg', {className: 'cfs-links', width: 100, height: 100, style: {overflow: 'visible'}},
              links.map((link) => h('path', {key: link.key, d: linkPath(link.from, link.to), fill: 'none',
                stroke: link.color, strokeWidth: 1.8, opacity: 0.85})),
              pendingFrom ? h('path', {d: linkPath(pendingFrom, pending.cursor), fill: 'none', stroke: 'var(--cfs-link-pending)',
                strokeWidth: 1.8, strokeDasharray: '5 4', opacity: 0.9}) : null,
              pendingTo ? h('path', {d: linkPath(pending.cursor, pendingTo), fill: 'none', stroke: 'var(--cfs-link-pending)',
                strokeWidth: 1.8, strokeDasharray: '5 4', opacity: 0.9}) : null),
            Object.entries(workflow).map(([id, node]) => h(NodeCard, {
              key: id, id, node, def: nodes[node.class_type], selected: selected.includes(id),
              running: canvasRunningNode !== '' && canvasRunningNode === id,
              progress: canvasRunningNode !== '' && canvasRunningNode === id ? canvasLive.percent : undefined,
              outputs: canvasOutputs.get(id) || [],
              mediaOf: slotMediaOfLocal,
              onPreview: (item) => setPreview(item),
              onSelect: select,
              onDragStart: onNodeDragStart,
              onPortDown,
              onValue: setValue,
              onDisconnect: disconnect,
              onRename: rename,
              onResize: onResizeStart,
            })),
            marquee ? h('div', {className: 'cfs-marquee', style: {
              left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h,
            }}) : null),
          h('div', {className: 'cfs-hint'},
            Object.keys(workflow).length === 0
              ? '左侧搜索并点击节点即可加入画布；载入模板最快：点「模板/库」。'
              : '拖动标题移节点 · 拖圆点连线 · 拖右下角改宽 · 滚轮缩放 · 左键空白拖动平移 · Shift+左键框选 · Del 删除'),
          h('div', {className: 'cfs-zoom'},
            h('button', {className: 'cfs-btn', onClick: () => zoom(1 / 1.15)}, '−'),
            h('button', {className: 'cfs-btn', onClick: () => setView({x: 40, y: 24, k: 0.95})}, Math.round(view.k * 100) + '%'),
            h('button', {className: 'cfs-btn', onClick: () => zoom(1.15)}, '+'))),

        h(Inspector, {
          node: selectedNode, id: selectedId, def: selectedNode ? nodes[selectedNode.class_type] : undefined,
          onValue: setValue, onDisconnect: disconnect, onRename: rename,
          onDelete: removeSelected,
          onFocus: (id) => {
            const node = wfRef.current[id];
            if (!node) return;
            const rect = canvasRef.current.getBoundingClientRect();
            const ui = node.__ui || {x: 0, y: 0};
            const k = viewRef.current.k;
            setView({k, x: rect.width / 2 - (ui.x + DEF_W / 2) * k, y: rect.height / 2 - (ui.y + 100) * k});
          },
        })),

      h('div', {className: 'cfs-bottom' + (showBottom ? '' : ' closed'),
        style: showBottom ? {height: bottomHeight + 'px'} : undefined},
        // 收起时高度交给 .closed{height:auto}，把手一起藏起来；展开后才有得拖。
        showBottom ? h('div', {className: 'cfs-hsplit', title: '拖动改高度 · 双击恢复 180px',
          onPointerDown: onBottomDrag, onDoubleClick: resetBottomHeight}) : null,
        h('div', {className: 'cfs-tabs'},
          h('button', {className: 'cfs-tab' + (tab === 'queue' ? ' on' : ''), onClick: () => { setTab('queue'); setShowBottom(true); }},
            '队列 ' + (queue.running.length + queue.pending.length)),
          h('button', {className: 'cfs-tab' + (tab === 'jobs' ? ' on' : ''), onClick: () => { setTab('jobs'); setShowBottom(true); loadRuns(); }}, '任务记录'),
          h('button', {className: 'cfs-tab' + (tab === 'library' ? ' on' : ''), onClick: () => { setTab('library'); setShowBottom(true); loadLibrary(); }},
            '工作流 ' + workflowList.length + ' · 配方 ' + recipeList.length),
          h('button', {className: 'cfs-tab' + (tab === 'gallery' ? ' on' : ''),
            onClick: () => { setTab('gallery'); setShowBottom(true); }},
            '图库 ' + gallery.length),
          h('span', {className: 'cfs-sp'}),
          h('button', {className: 'cfs-btn', style: {padding: '1px 7px'}, onClick: () => setShowBottom(!showBottom)}, showBottom ? '收起' : '展开')),

        showBottom ? h('div', {className: 'cfs-body'},
          tab === 'queue' ? queueNodes : null,

          tab === 'jobs' ? jobsNodes : null,

          tab === 'library' ? [
            h('div', {key: 'libbar', className: 'cfs-qhead'},
              h('input', {key: 'lq', className: 'cfs-search cfs-gsearch', value: libQuery,
                placeholder: '搜索工作流 / 配方（名字、id、来源）…',
                onChange: (event) => setLibQuery(event.target.value)}),
              h('span', {key: 'lc', className: 'cfs-tag'},
                '工作流 ' + workflowList.length + ' · 配方 ' + recipeList.length
                + (libQuery.trim() === '' ? '' : ' · 匹配 工作流 ' + wfNodes.length + ' / 配方 ' + recipeShownCount())),
              h('button', {key: 'lr', className: 'cfs-btn', style: {padding: '1px 7px'},
                onClick: () => loadLibrary()}, '刷新')),
            h('div', {key: 'tree', style: {width: '100%'}},
              h('div', {className: 'cfs-cat', style: {borderRadius: 4}},
                '工作流（' + wfNodes.length + '）· 配方 ' + (libQuery.trim() === '' ? recipeList.length : recipeShownCount())),
              h('div', {key: 'treehint', className: 'cfs-tag', style: {padding: '0 0 5px', display: 'block'}},
                '工作流 = 节点图本体（打开画布、参数手填）；配方挂在它下面，只是把一部分参数预制成了表单。'),
              wfNodes.length === 0
                ? h('div', {key: 'empty', className: 'cfs-empty'},
                  workflowList.length === 0 ? '没有读到工作流：检查模板目录与 ~/.dsh/comfy-studio' : '没有匹配的工作流')
                : null,
              recipeList.some((item) => !item || typeof item.workflowSig !== 'string' || item.workflowSig === '')
                ? h('div', {key: 'orphan', className: 'cfs-tag', style: {padding: '0 0 4px', display: 'block'}},
                  '另有 ' + recipeList.filter((item) => !item || typeof item.workflowSig !== 'string' || item.workflowSig === '').length
                  + ' 份配方没有归属工作流（旧数据或读不出节点图），暂不在树里显示')
                : null,
              ...wfNodes.map((node) => {
                // host 只把 recipeCount 记在「同签名的第一个工作流」上，其余行读出来是 0——
                // 但删除是按签名删的，所以数量与展开都要按签名兜底算，否则 UI 会写着「0 个配方」却删掉一整组。
                // attachedAll 是这张图下的全量配方（删除按签名删整组，数量不能受搜索框影响）；
                // kids 是搜索过滤后的展开列表——两者混用会让 confirm 写着「1 份」实际删掉 5 份。
                const attachedAll = recipesBySig.get(node.signature) || [];
                const kids = (Number(node.recipeCount) || 0) > 0 || attachedAll.length > 0 ? attachedAll.filter(kidMatches) : [];
                const open = openGroups[node.id] === true;
                return h('div', {key: 'wf:' + node.id, className: 'cfs-wgroup'},
                  h('div', {className: 'cfs-whead'},
                    h('button', {className: 'cfs-btn', style: {padding: '1px 6px'},
                      title: kids.length === 0 ? '这个工作流下面还没有配方' : (open ? '收起配方' : '展开配方'),
                      disabled: kids.length === 0,
                      onClick: () => setOpenGroups((prev) => ({...prev, [node.id]: !open}))},
                      (kids.length === 0 ? '· ' : (open ? '▾ ' : '▸ ')) + node.nodeCount + ' 节点'),
                    h('span', {className: 'cfs-wtitle', title: node.id}, node.name || node.id),
                    h('span', {className: 'cfs-badge dim'}, workflowSourceLabel(node.source)),
                    node.source === 'recipe-base'
                      ? h('span', {className: 'cfs-tag', title: '这张图没有独立的 .json，只存在于配方里：删它会连这组配方一起删'},
                        '只存在于配方') : null,
                    node.source === 'template' && typeof node.origin === 'string' && node.origin !== ''
                      ? h('span', {className: 'cfs-tag'}, node.origin) : null,
                    h('span', {className: 'cfs-tag'}, kids.length + ' 个配方'),
                    h('span', {className: 'cfs-sp'}),
                    node.source === 'library' || node.source === 'recipe-base'
                      ? h('button', {className: 'cfs-btn cfs-danger', style: {padding: '1px 6px'},
                        title: node.source === 'recipe-base'
                          ? '删除这组配方（这张图没有独立文件）'
                          : '删除工作流，连同挂在它下面的配方',
                        onClick: () => removeEntry(node, attachedAll.length)}, '删除')
                      : node.source === 'template'
                        ? h('button', {className: 'cfs-btn cfs-danger', style: {padding: '1px 6px'},
                          title: '删除磁盘上的这个 .json 工作流文件（不可恢复）',
                          onClick: () => removeTemplate(node)}, '删除')
                        : null,
                    h('button', {className: 'cfs-btn', style: {padding: '1px 6px'},
                      title: '把这张节点图载入画布，参数手填',
                      onClick: () => openWorkflowNode(node)}, '打开画布')),
                  open
                    ? kids.map((item) => h('div', {className: 'cfs-item cfs-wchild',
                      key: 'r' + item.id, title: item.id, onClick: () => jumpRecipe(item)},
                      h('span', {}, item.label || item.name || item.id),
                      h('i', {}, recipeOutputLabel(item))))
                    : null);
              })),
          ] : null,
          tab === 'gallery' ? galleryNodes : null)
          : null),

      // 输出预览：点图片开遮罩，Esc 或点遮罩空白处关掉。
      preview && typeof preview.url === 'string' && preview.url !== ''
        ? h('div', {
          className: 'cfs-overlay', role: 'dialog', 'aria-modal': 'true',
          'aria-label': '预览 ' + String(preview.filename || ''),
          onClick: (event) => { if (event.target === event.currentTarget) setPreview(null); },
        }, preview.kind === 'video'
          ? h('video', {className: 'cfs-pvid', src: preview.url, controls: true, autoPlay: true})
          : h('img', {src: preview.url, alt: String(preview.filename || '')}))
        : null,

      // 图库预览：大图/播放器 + 上一张/下一张 + 打开原文件 + 复用参数（← → 翻页，Esc 关闭）。
      galleryView === null ? null : h('div', {
        key: 'gview', className: 'cfs-overlay cfs-gvmask', role: 'dialog', 'aria-modal': 'true',
        'aria-label': '图库预览 ' + String(galleryView.taskId || ''),
        onPointerMove: onGvMove,
        onPointerUp: onGvUp,
        onPointerCancel: onGvUp,
        onClick: (event) => { if (event.target === event.currentTarget) closeGalleryView(); },
      },
        h('div', {className: 'cfs-gvbox', ref: galleryViewBoxRef, tabIndex: -1,
          style: galleryViewPos === null ? undefined : {
            position: 'fixed',
            left: galleryViewPos.x + 'px',
            top: galleryViewPos.y + 'px',
            width: galleryViewPos.w + 'px',
            margin: 0,
            maxWidth: 'none',
            maxHeight: 'calc(100vh - ' + Math.round(galleryViewPos.y + 24) + 'px)',
          }},
          h('div', {className: 'cfs-gvhead cfs-gvdrag', title: '按住这里拖动窗口',
            onPointerDown: onGvHeadDown},
            h('b', {}, (galleryView.meta && typeof galleryView.meta.recipe === 'string' && galleryView.meta.recipe !== '')
              ? galleryView.meta.recipe
              : (galleryView.source === 'canvas' ? '画布产物' : '未记录配方')),
            h('span', {}, galleryView.kind === 'video' ? '视频' : '图像'),
            h('span', {}, String(galleryView.mtime || '').slice(0, 19).replace('T', ' ')),
            typeof galleryView.size === 'number' && galleryView.size > 0
              ? h('span', {}, formatBytes(galleryView.size)) : null,
            galleryIndex >= 0
              ? h('span', {}, '第 ' + (galleryIndex + 1) + ' / ' + galleryVisible.length + ' 张（本页）') : null,
            h('span', {className: 'cfs-sp'}),
            h('button', {className: 'cfs-btn', title: '上一张（←）', onClick: () => stepGallery(-1)}, '‹ 上一张'),
            h('button', {className: 'cfs-btn', title: '下一张（→）', onClick: () => stepGallery(1)}, '下一张 ›'),
            galleryViewPos === null
              ? null
              : h('button', {className: 'cfs-btn', title: '回到默认位置（屏幕下方）',
                onClick: () => setGalleryViewPos(null)}, '复位'),
            h('a', {className: 'cfs-btn', href: galleryView.url, target: '_blank', rel: 'noreferrer'}, '打开原文件'),
            h('button', {className: 'cfs-btn cfs-danger', title: '删除这条产物（Delete 键同效，5 秒内可撤销）',
              onClick: () => removeGalleryItem(galleryView)}, '删除'),
            h('button', {className: 'cfs-btn',
              disabled: !(galleryView.meta && typeof galleryView.meta.recipe === 'string' && galleryView.meta.recipe !== ''),
              title: '按侧车里的参数回填到节点，再载入画布',
              onClick: () => { reuseParams(galleryView); closeGalleryView(); }}, '用这些参数再生成'),
            h('button', {className: 'cfs-btn cfs-gvclose', title: '关闭（Esc）',
              onClick: () => closeGalleryView()}, '关闭 ✕')),
          h('div', {className: 'cfs-gvbody'},
            galleryView.kind === 'video'
              ? h('video', {className: 'cfs-gvvid', src: galleryView.url, controls: true, autoPlay: true,
                playsInline: true, preload: 'metadata'})
              : h('img', {className: 'cfs-gvimg', src: galleryView.url, alt: galleryView.taskId, decoding: 'async'}),
            galleryView.meta && typeof galleryView.meta === 'object'
              ? h('pre', {className: 'cfs-gvparams'}, JSON.stringify(galleryView.meta.params, null, 2))
              : h('div', {className: 'cfs-gvparams cfs-rhint'},
                galleryView.source === 'canvas'
                  ? '画布产物没有参数侧车（ComfyUI 直接落盘），prompt / 尺寸 / 种子都无从回填。'
                  : '该产物生成于创作台之前，没有记录参数。')))),

      // 提示条：删除后的撤销按钮就在这里（role 跟着语义走，读屏能听到「已删除」）。
      toast ? h('div', {
        key: 'toast',
        className: 'cfs-toast' + (toast.kind === 'err' ? ' err' : '') + (toast.kind === 'undo' ? ' undo' : ''),
        role: toast.kind === 'err' ? 'alert' : 'status',
        'aria-live': toast.kind === 'err' ? 'assertive' : 'polite',
      },
        h('span', {key: 'm'}, toast.message),
        toast.action === undefined ? null : h('button', {
          key: 'a',
          type: 'button',
          className: 'cfs-btn',
          onClick: () => {
            const action = toast.action;
            clearTimeout(toastTimer.current);
            setToast(null);
            action.onClick();
          },
        }, toast.action.label)) : null);
  }

  function Icon({size = 16}) {
    return h('svg', {width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round'},
      h('rect', {x: 2.5, y: 4, width: 8, height: 6, rx: 1.6}),
      h('rect', {x: 13.5, y: 14, width: 8, height: 6, rx: 1.6}),
      h('path', {d: 'M10.5 7h5.2a2 2 0 0 1 2 2v5'}),
      h('path', {d: 'M13 2.8h5.6a2 2 0 0 1 2 2v3'}),
      h('path', {d: 'M5.5 10v4.4a2 2 0 0 0 2 2h2.6'}));
  }

  return {
    inject: ['slots'],
    __internals: {measure, portPoint, linkPath, layout, normalize, nodeRows, rowHeight, nextId, isWidget, hitsInBox,
      slotMediaKind, mediaNameItem, ownMediaItem, slotMediaOf, MediaChip, NodeCard, GalleryCell, Widget,
      recipeFormValues, normalizeFieldValue, CreatorField, CreatorControl,
      JsonTree, JsonTextTree, JsonTreeRow, jsonKind, kindLabel, isLinkRef, parseJsonText, stringifyJson,
      countJsonNodes, jsonDepth, jsonWithChild, jsonWithoutChild, jsonAppendChild, cloneJson,
      jsonRenameChild, jsonMoveChild, jsonConvertKind, jsonCollapsiblePaths, jsonPathKey,
      framesForSeconds, durationHint, loraNamesFromNodes, loraRefable, loraRefOf, serializeLoras,
      loraRowsFromParams, referenceShasFromParams, appendReference, serializeReferences, editModeAdjust,
      resolveSeed, referenceUrl, LoraField, ImagesField, LoraRefresh, GalleryPanel, GraphBar,
      canvasShortcutAllowed, generateStatusText, draftStore, draftOf, dropDraft, Page,
      filterGalleryItems, galleryHaystack, clampSidebarWidth, clampBottomHeight, clampSize,
      readSize, writeSize, readFlag, writeFlag, dragNodes, trackPointer,
      jobIsRecipe, jobGroupOf, jobLabel, jobRecipeId, groupJobs, filterJobs, jobsPage, relativeTime,
      jobDateTexts, jobStatusText, jobFiles, jobThumbUrl, jobThumbKind, jobRecordNodes,
      stampText, formatDuration, statusBadge, runSourceLabel, runSummaryLine, groupRuns, outputUrl,
      outputKind, flattenOutputs, paramValue, filterRuns, legacyToRun, runDetailSections,
      JOB_PAGE_SIZE, JOB_RECIPE_FOLD_KEY, JOB_CANVAS_FOLD_KEY, JOB_UNKNOWN_FOLD_KEY,
      RUN_LIST_LIMIT, NODE_FOLD_LIMIT, RUN_LEGACY_NOTICE,
      GALLERY_CANVAS_KEY, JOB_LOST_DETAIL,
      queuePromptInfo, queueInfoBits, queueTextBrief, queueProgressText, PanelBoundary,
      linkRef, previewGraph, previewLines, previewOutPoint, previewText, GraphPreview, jobKeyFacts, DETAIL_GRAPH_KEY,
      SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX, BOTTOM_DEFAULT, BOTTOM_MIN, BOTTOM_MAX,
      SIDEBAR_STORE_KEY, BOTTOM_STORE_KEY, GALLERY_FOLD_KEY,
      pickDefaultRecipeId, fallbackRecipeFor, readStoredRecipe, rememberRecipe,
      DEFAULT_RECIPE_BY_KIND, LORA_CACHE_TTL_MS, LORA_RETRY_MS, GENERATE_POLL_MS, RECIPE_STORE_KEY},
    apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      }, 'comfy studio styles');
      for (const [slot, options, view] of [
        ['main', {key: 'comfy-studio', inject: () => ({})}, PageSafe],
        ['sidebar.panellist', {id: 'comfy-studio', order: 12, label: 'ComfyUI'}, Icon],
      ]) {
        ctx.slots.inject(slot, () => ctx.slots.register({name: slot, ...options}, view));
      }
    },
  };
}});
