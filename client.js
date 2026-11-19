window.__ModuleLoader__.load({id:'dsh-comfy-studio', factory(require) {
  const {createElement:h,useState,useEffect,useRef,useMemo,Component} = require('react');

  const ROW = 26, HEADER = 30, PAD = 6, DEF_W = 270, MIN_W = 210;
  // 顶栏实时进度的轮询间隔：3 秒够跟上 tqdm 的刷新，又不会把 8188 读成压力。
  const MONITOR_POLL_MS = 3000;
  const MAX_SEED = 2147483647;

  const TYPE_COLOR = {
    MODEL:'#a78bfa', CLIP:'#f59e0b', VAE:'#ef4444', CLIP_VISION:'#fb923c',
    CONDITIONING:'#facc15', LATENT:'#f472b6', IMAGE:'#38bdf8', MASK:'#22d3ee',
    CONTROL_NET:'#c084fc', AUDIO:'#34d399', VIDEO:'#60a5fa', NOISE:'#94a3b8',
    GUIDER:'#e879f9', SAMPLER:'#fbbf24', SIGMAS:'#a3e635',
  };

  const css = `
.cfs{
  /* ===================== design tokens（作用域 .cfs，不外泄到宿主） ===================== */

  /* ---- 第一层 primitives：原始色值，只有这一层允许出现 oklch() ---- */
  --cfs-gray-950: oklch(0.164 0.007 178.6);   /* #0b0f0e 面板底色 */
  --cfs-gray-940: oklch(0.171 0.010 183.9);   /* #0b1110 凹槽 / 字段底 */
  --cfs-gray-920: oklch(0.189 0.009 184.1);   /* #0f1514 侧栏底 */
  --cfs-gray-900: oklch(0.198 0.009 184.2);   /* #111716 顶部栏 */
  --cfs-gray-880: oklch(0.213 0.012 178.1);   /* #131b19 激活标签底 */
  --cfs-gray-860: oklch(0.235 0.012 178.3);   /* #18201e 按钮底 */
  --cfs-gray-800: oklch(0.267 0.013 180.2);   /* #1f2826 分隔线 / 边框 */
  --cfs-gray-790: oklch(0.274 0.016 176.6);   /* #1f2a27 按钮悬停底 */
  --cfs-gray-750: oklch(0.304 0.019 185.4);   /* #243230 强边框 */
  --cfs-gray-500: oklch(0.537 0.026 172.1);   /* #5f736c 最弱文字 */
  --cfs-gray-400: oklch(0.648 0.027 170.5);   /* #7f948c 次级文字 */
  --cfs-gray-300: oklch(0.792 0.031 169.5);   /* #a9c2b8 面板正文 */
  --cfs-gray-50:  oklch(0.944 0.012 162.0);   /* #e6efea 主文字 */
  --cfs-green-400: oklch(0.807 0.113 156.5);  /* #7fd6a2 状态绿 */
  --cfs-green-300: oklch(0.876 0.086 157.1);  /* #a7e8c0 强调绿 */
  --cfs-green-200: oklch(0.932 0.056 160.2);  /* #c9f5dc 高亮绿 */
  --cfs-red-500:   oklch(0.585 0.138 26.0);   /* #c0564f 危险红 */
  --cfs-amber-400: oklch(0.771 0.103 68.1);   /* #e0a86a 警告橙 */

  /* ---- 第二层语义别名：只允许 var()，换肤只改这一层 ---- */
  --cfs-bg: var(--cfs-gray-950);
  --cfs-surface: var(--cfs-gray-900);
  --cfs-surface-2: var(--cfs-gray-920);
  --cfs-well: var(--cfs-gray-940);
  --cfs-border: var(--cfs-gray-800);
  --cfs-border-strong: var(--cfs-gray-750);
  --cfs-text: var(--cfs-gray-50);
  --cfs-text-soft: var(--cfs-gray-300);
  --cfs-text-dim: var(--cfs-gray-400);
  --cfs-text-faint: var(--cfs-gray-500);
  --cfs-accent: var(--cfs-green-200);
  --cfs-accent-strong: var(--cfs-green-300);
  --cfs-accent-dim: var(--cfs-green-400);
  --cfs-danger: var(--cfs-red-500);
  --cfs-warn: var(--cfs-amber-400);
  --cfs-ok: var(--cfs-green-400);

  /* ---- 第三层组件令牌：按组件决策的颜色，改一处只影响该组件 ---- */
  --cfs-btn-bg: var(--cfs-gray-860);
  --cfs-btn-hover: var(--cfs-gray-790);
  --cfs-field-bg: var(--cfs-gray-940);
  --cfs-tab-on-bg: var(--cfs-gray-880);

  /* ---- 尺度（布局尺码，后续统一间距/圆角用） ---- */
  --cfs-space-1: 4px; --cfs-space-2: 8px; --cfs-space-3: 12px;
  --cfs-space-4: 16px; --cfs-space-5: 24px; --cfs-space-6: 32px;
  --cfs-radius-1: 4px; --cfs-radius-2: 6px; --cfs-radius-3: 10px;

position:relative;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--cfs-bg);color:var(--cfs-text);
  font-family:"Instrument Sans",-apple-system,system-ui,sans-serif;font-size:12px;overflow:hidden}
.cfs *{box-sizing:border-box}
.cfs-top{display:flex;align-items:center;gap:6px;padding:7px 10px;background:var(--cfs-surface);border-bottom:1px solid var(--cfs-border);flex:none;flex-wrap:wrap}
.cfs-dot{width:8px;height:8px;border-radius:50%;background:var(--cfs-danger);flex:none}
.cfs-dot.on{background:var(--cfs-ok);box-shadow:0 0 8px var(--cfs-ok)}
.cfs-inst{display:inline-flex;align-items:center;gap:4px}
.cfs-tag.off{opacity:.42}
.cfs-name{background:#0d1211;border:1px solid #222c2a;border-radius:5px;color:var(--cfs-text);font:inherit;
  font-weight:600;padding:4px 7px;width:190px}
.cfs-btn{background:var(--cfs-btn-bg);border:1px solid #28332f;color:#cfe0d8;border-radius:5px;padding:4px 9px;
  font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.cfs-btn:hover{background:var(--cfs-btn-hover);border-color:#3a4a45;color:#eafaf2}
.cfs-btn.p{background:var(--cfs-accent-strong);border-color:var(--cfs-accent-strong);color:#0c1a14;font-weight:700}
.cfs-btn.p:hover{background:#bdf3cf}
.cfs-btn.d{color:#f0a39c;border-color:#4a2b28}
.cfs-btn[disabled]{opacity:.45;cursor:default}
.cfs-sp{flex:1}
.cfs-tag{font-size:10px;color:var(--cfs-text-dim);font-variant-numeric:tabular-nums}
/* 顶栏实时进度：只在有任务在跑时出现，空闲时整块不渲染（不动原布局） */
.cfs-live{display:inline-flex;align-items:center;gap:5px;flex:none;background:none;border:none;
  padding:2px 5px;border-radius:var(--cfs-radius-1);cursor:pointer;font:inherit}
.cfs-live:hover{background:var(--cfs-btn-hover)}
.cfs-live .cfs-tag{color:var(--cfs-accent-strong)}
.cfs-main{flex:1;display:flex;min-height:0}
.cfs-left{width:228px;flex:none;border-right:1px solid var(--cfs-border);background:var(--cfs-surface-2);display:flex;flex-direction:column;min-height:0}
.cfs-right{width:290px;flex:none;border-left:1px solid var(--cfs-border);background:var(--cfs-surface-2);display:flex;flex-direction:column;min-height:0}
.cfs-h{display:flex;align-items:center;gap:6px;padding:7px 9px;font-size:10px;letter-spacing:.09em;
  text-transform:uppercase;color:var(--cfs-text-dim);border-bottom:1px solid #1b2422;flex:none}
.cfs-scroll{overflow:auto;flex:1;min-height:0}
.cfs-search{margin:7px;padding:5px 7px;background:var(--cfs-field-bg);border:1px solid #222c2a;border-radius:5px;
  color:var(--cfs-text);font:inherit;font-size:11px}
.cfs-cat{padding:3px 9px;font-size:10px;color:#6f857d;background:#0d1211;position:sticky;top:0;z-index:1}
.cfs-item{padding:4px 9px;cursor:grab;display:flex;justify-content:space-between;gap:6px;
  border-left:2px solid transparent;font-size:11px}
.cfs-item:hover{background:#17201e;border-left-color:var(--cfs-accent-strong)}
.cfs-item span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-item i{color:var(--cfs-text-faint);font-style:normal;font-size:9px;flex:none}
.cfs-canvas{flex:1;position:relative;overflow:hidden;background-color:#080b0a;
  background-image:radial-gradient(circle,#19221f 1px,transparent 1px);cursor:grab}
.cfs-canvas.panning{cursor:grabbing}
.cfs-world{position:absolute;left:0;top:0;transform-origin:0 0}
.cfs-marquee{position:absolute;border:1px solid var(--cfs-accent-strong);background:rgba(167,232,192,.12);pointer-events:none;border-radius:2px}
.cfs-links{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.cfs-node{position:absolute;background:#151c1a;border:1px solid #263230;border-radius:8px;
  box-shadow:0 8px 22px rgba(0,0,0,.5);user-select:none}
.cfs-node.sel{border-color:var(--cfs-accent-strong);box-shadow:0 0 0 1px var(--cfs-accent-strong),0 10px 26px rgba(0,0,0,.55)}
.cfs-node.miss{border-color:#7a5a2a}
/* 运行中的节点：外框发光 + 顶部进度；完成的节点在下方挂产物缩略图 */
.cfs-node.running{border-color:var(--cfs-accent-strong);
  box-shadow:0 0 0 1px var(--cfs-accent-strong),0 0 18px rgba(127,214,162,.45),0 10px 26px rgba(0,0,0,.55)}
.cfs-nrun{position:absolute;left:0;right:0;top:0;height:3px;border-radius:7px 7px 0 0;
  background:#1c2724;overflow:hidden;z-index:2}
.cfs-nrun i{display:block;height:100%;background:var(--cfs-accent-strong);transition:width .35s linear}
.cfs-nout{position:absolute;right:0;top:calc(100% + 4px);display:flex;gap:4px;flex-wrap:wrap;
  justify-content:flex-end;max-width:288px;z-index:2}
.cfs-nout img,.cfs-nout video{width:64px;height:64px;object-fit:cover;border-radius:5px;
  border:1px solid var(--cfs-border-strong);background:#0b0f0e;display:block;
  box-shadow:0 4px 14px rgba(0,0,0,.65);cursor:zoom-in;transition:transform .12s ease,border-color .12s ease}
.cfs-nout img:hover,.cfs-nout video:hover{transform:scale(1.25);transform-origin:right top;
  border-color:var(--cfs-accent-strong);z-index:3}
.cfs-head{height:30px;display:flex;align-items:center;gap:6px;padding:0 8px;background:#1c2624;
  border-radius:7px 7px 0 0;cursor:grab;font-size:11px;font-weight:700;letter-spacing:.02em}
.cfs-head .t{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-head .c{font-size:9px;color:#65807a;font-weight:400;flex:none;max-width:96px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-head input{background:#0d1312;border:1px solid #35443f;border-radius:4px;color:var(--cfs-text);
  font:inherit;width:100%;padding:1px 4px}
.cfs-rows{position:relative}
.cfs-row{display:flex;align-items:center;gap:6px;padding:0 8px;position:relative;min-height:26px}
.cfs-port{position:absolute;width:10px;height:10px;border-radius:50%;background:#3a4a46;
  border:1px solid #070b0a;cursor:crosshair;z-index:2}
.cfs-port:hover{transform:scale(1.35)}
.cfs-port.in{left:-5px}
.cfs-port.out{right:-5px}
.cfs-port.on{box-shadow:0 0 6px rgba(167,232,192,.8)}
.cfs-iname{font-size:10px;color:#8aa197;flex:none;max-width:96px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-iname.req::after{content:"*";color:#d98b7f}
.cfs-row .fill{flex:1;min-width:0;display:flex;align-items:center;gap:3px}
.cfs-input{flex:1;min-width:0;background:#0c1211;border:1px solid #253230;border-radius:4px;
  color:var(--cfs-text);font:inherit;font-size:10px;padding:2px 5px}
.cfs-input:focus{outline:1px solid #3f7a63;border-color:#3f7a63}
.cfs-textarea{height:58px;resize:none;line-height:1.35;font-family:ui-monospace,monospace}
.cfs-mini{background:#1b2523;border:1px solid #2b3733;color:var(--cfs-text-soft);border-radius:4px;
  width:20px;height:19px;font-size:9px;cursor:pointer;padding:0;flex:none}
.cfs-mini:hover{background:#25322e;color:var(--cfs-text)}
.cfs-linktag{flex:1;display:flex;align-items:center;gap:4px;font-size:9px;color:var(--cfs-accent-strong);
  background:#132019;border:1px dashed #2f5c47;border-radius:4px;padding:1px 5px;min-width:0}
.cfs-linktag b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-linktag button{margin-left:auto;background:none;border:none;color:#87b3a1;cursor:pointer;
  font-size:10px;padding:0 1px}
.cfs-need{flex:1;font-size:9px;color:#c08a5f;background:#1d1712;border:1px solid #3a2c1f;
  border-radius:4px;padding:1px 5px;text-align:center}
.cfs-oname{flex:1;font-size:10px;color:var(--cfs-text-dim);text-align:right;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-resize{position:absolute;right:0;bottom:0;width:12px;height:12px;cursor:nwse-resize;
  background:linear-gradient(135deg,transparent 50%,#2f3d39 50%);border-radius:0 0 7px 0}
.cfs-insp{padding:9px;display:flex;flex-direction:column;gap:8px}
.cfs-field{display:flex;flex-direction:column;gap:3px}
.cfs-label{font-size:10px;color:var(--cfs-text-dim);display:flex;justify-content:space-between;gap:6px;align-items:center}
.cfs-label b{color:#cfe0d8;font-weight:600;font-size:10px}
.cfs-label i{font-style:normal;color:var(--cfs-text-faint);font-size:9px}
.cfs-bignum{background:#0c1211;border:1px solid #253230;border-radius:4px;color:var(--cfs-text);
  font:inherit;font-size:11px;padding:3px 6px;width:100%}
.cfs-bottom{height:180px;flex:none;border-top:1px solid var(--cfs-border);background:#0d1312;
  display:flex;flex-direction:column;min-height:0}
.cfs-bottom.closed{height:auto}
.cfs-hsplit{height:5px;flex:none;cursor:row-resize;background:transparent;z-index:4}
.cfs-hsplit:hover{background:#2f5c47}
.cfs-tabs{display:flex;gap:2px;padding:5px 8px 0;flex:none;align-items:center}
.cfs-tab{padding:4px 10px;font-size:10px;color:var(--cfs-text-dim);background:none;border:1px solid transparent;
  border-radius:5px 5px 0 0;cursor:pointer;font-family:inherit}
.cfs-tab.on{color:var(--cfs-accent);background:var(--cfs-tab-on-bg);border-color:var(--cfs-border);border-bottom-color:transparent}
.cfs-body{flex:1;overflow:auto;padding:6px 9px;display:flex;gap:10px;align-items:flex-start;
  align-content:flex-start;flex-wrap:wrap}
.cfs-job{display:flex;gap:8px;align-items:center;padding:3px 8px;background:#111817;
  border:1px solid #1e2725;border-radius:5px;font-size:10px}
.cfs-job b{color:var(--cfs-accent-strong);font-weight:600}
/* 队列：每条任务一块，进度跟着自己那条走（不再挂在顶栏） */
.cfs-qhead{display:flex;align-items:center;gap:8px;width:100%;flex-wrap:wrap;padding:0 2px 4px}
.cfs-qgroup{width:100%;font-size:10px;letter-spacing:.08em;text-transform:uppercase;
  color:var(--cfs-text-faint);padding:4px 2px 1px}
/* 配方类型筛选：一份清单，图像/视频只是过滤条件 */
.cfs-kfilter{display:flex;gap:4px;padding:0 7px 5px;flex-wrap:wrap;flex:none}
/* 配方的渲染器切换：同一条数据，两种呈现 */
.cfs-rview{display:flex;align-items:center;gap:5px;padding:4px 9px;flex:none;
  border-bottom:1px solid #1b2422;flex-wrap:wrap}
.cfs-rgraph{display:flex;flex-direction:column;gap:5px;width:100%}
/* 工作流 → 配方 两级 */
.cfs-wgroup{width:100%;display:flex;flex-direction:column;gap:3px;padding:4px 6px;
  border:1px solid var(--cfs-border);border-radius:var(--cfs-radius-1);background:var(--cfs-surface-2)}
.cfs-whead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.cfs-wtitle{color:var(--cfs-accent-strong);font-weight:600;font-size:11px}
.cfs-wchild{margin-left:14px;width:calc(100% - 14px)}
.cfs-qhint{flex:1 1 240px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--cfs-text-faint)}
.cfs-qrow{width:100%;display:flex;flex-direction:column;gap:4px;padding:6px 9px;
  background:var(--cfs-surface-2);border:1px solid var(--cfs-border);border-radius:var(--cfs-radius-2)}
.cfs-qrow.running{border-color:var(--cfs-border-strong);background:var(--cfs-gray-900)}
.cfs-qline1{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.cfs-qnum{color:var(--cfs-text-faint);font-variant-numeric:tabular-nums}
.cfs-qname{color:var(--cfs-accent-strong);font-weight:600;max-width:40%;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.cfs-qname.dim{color:var(--cfs-text-faint);font-weight:400}
.cfs-qbits{color:var(--cfs-text-dim);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-qline2{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cfs-qbar{flex:1 1 200px;min-width:120px;height:5px;border-radius:3px;background:#1c2724;overflow:hidden}
.cfs-qbar i{display:block;height:100%;background:var(--cfs-accent-strong);transition:width .35s linear}
.cfs-qbar.idle i{width:100%;background:repeating-linear-gradient(90deg,#243330 0 6px,#1a2422 6px 12px)}
.cfs-qprog{color:var(--cfs-accent-strong);font-variant-numeric:tabular-nums;font-weight:600}
.cfs-qtext{color:var(--cfs-text-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-qfoot{display:flex;gap:12px;flex-wrap:wrap}
/* 渲染兜底：面板崩了也不把 main slot 打成白屏 */
.cfs-crash{padding:18px;align-items:flex-start;justify-content:flex-start}
.cfs-crashbox{display:flex;flex-direction:column;gap:7px;max-width:620px;padding:14px;
  border:1px solid var(--cfs-warn);border-radius:var(--cfs-radius-3);background:var(--cfs-surface-2)}
.cfs-crashbox b{color:var(--cfs-warn)}
.cfs-crashmsg{font-family:ui-monospace,monospace;font-size:11px;color:var(--cfs-text-soft);
  word-break:break-word;white-space:pre-wrap;max-height:30vh;overflow:auto}
.cfs-thumb{max-width:min(360px,100%);max-height:260px;border-radius:6px;border:1px solid var(--cfs-border-strong);display:block}
/* 视频按宽高比给足宽度：框太小的时候，原生 controls 会占掉大半个画面 */
.cfs-vid{width:min(560px,100%);height:auto;min-width:280px;border-radius:6px;background:#0a0f0e}
.cfs-toast{position:absolute;left:50%;bottom:var(--cfs-space-5);transform:translateX(-50%);background:#1b2422;
  border:1px solid #35503f;color:#dff3e7;padding:7px 14px;border-radius:7px;font-size:11px;
  box-shadow:0 8px 24px rgba(0,0,0,.6);max-width:70%;z-index:20;white-space:pre-wrap}
.cfs-toast.err{border-color:#6b3a34;color:#f6c9c2;background:#241715}
.cfs-empty{padding:14px;text-align:center;color:var(--cfs-text-faint);font-size:11px;line-height:1.6}
.cfs-zoom{position:absolute;right:10px;bottom:10px;display:flex;gap:4px;z-index:5}
.cfs-hint{position:absolute;left:12px;top:10px;font-size:10px;color:#4d6058;z-index:3;
  pointer-events:none;line-height:1.6}
.cfs-mode{display:inline-flex;gap:2px;padding:2px;background:var(--cfs-well);border:1px solid var(--cfs-border);
  border-radius:6px;flex:none}
.cfs-mode button{background:none;border:none;color:var(--cfs-text-dim);font:inherit;font-size:11px;
  padding:3px 10px;border-radius:4px;cursor:pointer;font-family:inherit}
.cfs-mode button:hover{color:#eafaf2}
.cfs-mode button.on{background:#1b2a24;color:var(--cfs-accent);font-weight:600}
.cfs-creator{flex:1;display:flex;min-height:0}
.cfs-rlist{width:220px;flex:none;border-right:1px solid var(--cfs-border);background:var(--cfs-surface-2);
  display:flex;flex-direction:column;min-height:0;position:relative}
.cfs-vsplit{position:absolute;top:0;right:-3px;width:6px;height:100%;z-index:4;cursor:col-resize;
  background:transparent}
.cfs-vsplit:hover{background:#2f5c47}
.cfs-item.on{background:#16211e;border-left-color:var(--cfs-accent-strong);color:#dff3e7;font-weight:600}
.cfs-rform{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.cfs-rbody{flex:1;overflow:auto;min-height:0;padding:10px 12px;display:flex;flex-direction:column;gap:9px}
.cfs-rfoot{border-top:1px solid #1b2422;padding:8px 12px;display:flex;align-items:center;
  gap:8px;flex:none}
.cfs-rhint{font-size:10px;color:#6f857d;line-height:1.5}
.cfs-rcheck{display:flex;align-items:center;gap:6px;cursor:pointer}
.cfs-lorabox{max-height:152px;overflow:auto;border:1px solid #222c2a;border-radius:5px;
  background:var(--cfs-well);padding:3px}
.cfs-lorarow{display:flex;align-items:center;gap:6px;padding:1px 4px;font-size:10px;
  color:var(--cfs-text-soft);cursor:pointer;border-radius:3px}
.cfs-lorarow:hover{background:#141d1b}
.cfs-lorarow b{font-weight:400;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap}
.cfs-lorarow input[type=range]{flex:1;min-width:0;height:13px;accent-color:var(--cfs-accent-strong);cursor:pointer}
.cfs-lorapick{display:flex;align-items:center;gap:5px}
.cfs-drop{border:1px dashed #2f5c47;border-radius:6px;padding:7px 8px;text-align:center;
  font-size:10px;color:var(--cfs-text-dim);cursor:pointer;background:var(--cfs-well);line-height:1.5}
.cfs-drop:hover{border-color:#3f7a63;color:var(--cfs-text-soft)}
.cfs-drop.on{border-color:var(--cfs-accent-strong);background:#132019;color:var(--cfs-accent)}
.cfs-thumbs{display:flex;flex-wrap:wrap;gap:5px;margin-top:4px}
.cfs-thumbw{position:relative;width:54px;height:54px;border:1px solid #263230;border-radius:5px;
  overflow:hidden;background:var(--cfs-well);flex:none}
.cfs-thumbw img{width:100%;height:100%;object-fit:cover;display:block}
.cfs-thumbw button{position:absolute;right:0;top:0;width:15px;height:15px;border:none;padding:0;
  border-radius:0 0 0 5px;background:rgba(16,22,20,.85);color:#f0a39c;cursor:pointer;
  font-size:10px;line-height:1}
.cfs-warn{color:var(--cfs-warn)}
/* 网格用 auto-fill：无论面板多宽都排成整齐的正方格，不再靠 flex-wrap 挤成一条 */
.cfs-ggrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:8px;width:100%}
.cfs-gitem{cursor:pointer;border:1px solid var(--cfs-border-strong);border-radius:7px;overflow:hidden;
  background:var(--cfs-well);line-height:0;aspect-ratio:1;transition:border-color .12s ease,transform .12s ease}
.cfs-gitem:hover{border-color:var(--cfs-text-dim);transform:translateY(-1px)}
.cfs-gitem.on{border-color:var(--cfs-accent-strong);box-shadow:0 0 0 1px var(--cfs-accent-strong)}
.cfs-gthumb{width:100%;height:100%;object-fit:cover;display:block;background:var(--cfs-well)}
.cfs-drawer{width:100%;display:flex;align-items:center;gap:6px;text-align:left;background:var(--cfs-surface-2);
  border:1px solid var(--cfs-border);border-radius:6px;padding:5px 9px;color:var(--cfs-text-soft);font:inherit;
  font-size:11px;cursor:pointer}
.cfs-drawer:hover{background:#141d1b;color:#dff3e7}
.cfs-gsearch{margin:0;width:196px;flex:none}
.cfs-gtools{width:100%;display:flex;flex-direction:column;gap:6px}
.cfs-grow{display:flex;gap:6px;align-items:center;flex-wrap:wrap;width:100%}
.cfs-gtaglbl{font-size:9px;color:var(--cfs-text-dim);letter-spacing:.4px;margin-left:2px}
/* 主行：类型分段控件（一个整体，不散成一堆按钮） */
.cfs-gseg{display:inline-flex;flex:none;border:1px solid var(--cfs-border);border-radius:6px;
  overflow:hidden;background:var(--cfs-well)}
.cfs-gseg button{border:none;background:transparent;color:var(--cfs-text-soft);font:inherit;
  font-size:10px;padding:3px 10px;cursor:pointer;line-height:16px}
.cfs-gseg button + button{border-left:1px solid var(--cfs-border)}
.cfs-gseg button:hover{background:var(--cfs-surface-2);color:var(--cfs-text)}
.cfs-gseg button.on{background:var(--cfs-accent-strong);color:#0b1411;font-weight:600}
/* 低频筛选抽屉：只在点开时出现，带一层底色与主行分开 */
.cfs-gfilters{width:100%;display:flex;gap:6px;align-items:center;flex-wrap:wrap;
  padding:6px 8px;background:var(--cfs-surface-2);border:1px solid var(--cfs-border);
  border-radius:6px}
.cfs-gsep{width:1px;height:16px;background:var(--cfs-border);flex:none;margin:0 2px}
.cfs-gn{margin-left:4px;font-size:9px;color:var(--cfs-text-faint);font-variant-numeric:tabular-nums}
.cfs-btn:disabled{opacity:.38;cursor:not-allowed}
.cfs-gemptyhint{font-size:10px;color:var(--cfs-text-faint);margin-top:2px}
.cfs-select{font:inherit;font-size:10px;padding:3px 6px;border-radius:5px;
  border:1px solid var(--cfs-border);background:var(--cfs-well);color:var(--cfs-text-soft);cursor:pointer}
.cfs-select:hover{color:var(--cfs-text)}
.cfs-gpanel{width:100%;border-top:1px solid #1b2422;padding-top:6px;display:flex;
  flex-direction:column;gap:6px}
.cfs-glabelrow{display:flex;align-items:center;gap:8px;width:100%}
.cfs-glabeltxt{flex:1;min-width:0}
.cfs-gpv{width:100%;height:150px;object-fit:contain;background:var(--cfs-well);
  border:1px solid var(--cfs-border);border-radius:5px;display:block}
.cfs-params{margin:0;padding:6px 8px;background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:5px;
  font-family:ui-monospace,monospace;font-size:10px;color:var(--cfs-text-soft);white-space:pre-wrap;
  max-height:104px;overflow:auto;line-height:1.45}
/* Task 10：任务记录的缩略图 / 记录块 / 丢失详情的说明；图库里的「画布」角标。 */
.cfs-jthumb{width:26px;height:26px;flex:none;border-radius:4px;border:1px solid var(--cfs-border-strong);
  object-fit:cover;background:var(--cfs-well);display:block}
.cfs-jrec{display:flex;gap:8px;align-items:flex-start;padding:6px 8px;background:var(--cfs-surface-2);
  border:1px solid var(--cfs-border);border-radius:6px;font-size:10px;color:var(--cfs-text-soft);line-height:1.7;
  max-width:100%}
.cfs-jrec .cfs-jthumb{width:64px;height:64px}
.cfs-jrec b{color:var(--cfs-accent-strong);font-weight:600}
.cfs-lost{width:100%;padding:7px 9px;border:1px solid #4a3a26;border-radius:6px;
  background:#1a1611;color:var(--cfs-warn);font-size:10px;line-height:1.7}
.cfs-gitem{position:relative}
.cfs-gtag{position:absolute;left:3px;top:3px;padding:0 4px;border-radius:3px;
  background:rgba(16,22,20,.82);color:var(--cfs-accent-strong);font-size:9px;line-height:14px}
.cfs-gwrap{width:100%;display:flex;flex-direction:column;gap:6px}
.cfs-gbucket{display:flex;flex-direction:column;gap:4px}
.cfs-gbhead{font-size:9px;color:var(--cfs-text-dim);letter-spacing:.4px}
.cfs-gph{width:100%;height:100%;display:flex;align-items:center;justify-content:center;
  position:relative;background:#101715;color:var(--cfs-text-dim);font-size:9px;line-height:1.2}
.cfs-gplay{font-size:15px;color:var(--cfs-accent-strong);line-height:1}
.cfs-gload{position:absolute;left:0;right:0;bottom:0;border:none;padding:1px 0;font:inherit;
  font-size:9px;line-height:12px;background:rgba(16,22,20,.86);color:var(--cfs-accent-strong);
  cursor:pointer}
.cfs-gdel{position:absolute;right:4px;top:4px;width:20px;height:20px;padding:0;border-radius:4px;
  border:1px solid var(--cfs-border-strong);background:rgba(12,17,15,.92);color:var(--cfs-text-soft);
  font:inherit;font-size:11px;line-height:18px;cursor:pointer;opacity:0;transition:opacity .12s ease,color .12s ease}
.cfs-gitem:hover .cfs-gdel{opacity:1}
.cfs-gdel:hover{color:#f0a39c;border-color:#7a3a36}
.cfs-danger:hover{color:#f0a39c;border-color:#7a3a36}
.cfs-gsz{position:absolute;right:4px;bottom:4px;padding:0 4px;border-radius:3px;font-size:9px;
  line-height:13px;background:rgba(16,22,20,.88);color:var(--cfs-text-soft);
  opacity:0;transition:opacity .12s ease}
.cfs-gitem:hover .cfs-gsz{opacity:1}
.cfs-gmore{align-self:center}

/* Task 15：运行记录列表行 / 状态徽标 / 运行详情 / 输出预览遮罩（颜色全部走令牌，无裸 hex） */
.cfs-run{display:flex;flex-wrap:wrap;align-items:center;gap:3px 7px;width:100%;max-width:100%;text-align:left;
  background:var(--cfs-surface-2);border:1px solid var(--cfs-border);border-radius:var(--cfs-radius-2);
  padding:4px 8px;font:inherit;font-size:10px;color:var(--cfs-text-soft);cursor:pointer;line-height:1.5}
.cfs-run:hover{background:var(--cfs-btn-hover);color:var(--cfs-text)}
.cfs-run.on{border-color:var(--cfs-accent-strong);background:var(--cfs-tab-on-bg)}
.cfs-run:focus-visible{outline:2px solid var(--cfs-accent-strong);outline-offset:1px}
.cfs-run .when{flex:none;color:var(--cfs-text-dim);font-variant-numeric:tabular-nums}
.cfs-run .pid{flex:none;color:var(--cfs-accent-strong);font-family:ui-monospace,monospace}
.cfs-run .what{flex:1 1 100%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cfs-badge{flex:none;padding:0 5px;border-radius:var(--cfs-radius-1);border:1px solid var(--cfs-border-strong);
  font-size:9px;line-height:14px;white-space:nowrap}
.cfs-badge.ok{color:var(--cfs-ok);border-color:var(--cfs-ok)}
.cfs-badge.danger{color:var(--cfs-danger);border-color:var(--cfs-danger)}
.cfs-badge.warn{color:var(--cfs-warn);border-color:var(--cfs-warn)}
.cfs-badge.dim{color:var(--cfs-text-dim);border-color:var(--cfs-border)}
.cfs-detail{width:100%;max-width:100%;display:flex;flex-direction:column;gap:6px;
  border:1px solid var(--cfs-border-strong);border-radius:var(--cfs-radius-2);
  background:var(--cfs-surface-2);padding:7px 9px}
.cfs-dhead{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font-size:10px;color:var(--cfs-text-soft)}
.cfs-dhead b{color:var(--cfs-accent-strong);font-weight:600}
.cfs-dsec{display:flex;flex-direction:column;gap:3px;min-width:0}
.cfs-dsec>h4{margin:0;font-size:10px;letter-spacing:.08em;text-transform:uppercase;
  color:var(--cfs-text-dim);font-weight:600}
.cfs-dsec .cfs-empty{padding:0;text-align:left}
.cfs-kv{display:grid;grid-template-columns:minmax(60px,auto) 1fr;gap:2px 8px;margin:0;font-size:10px}
.cfs-kv dt{color:var(--cfs-text-dim);overflow-wrap:anywhere}
.cfs-kv dd{margin:0;color:var(--cfs-text-soft);overflow-wrap:anywhere}
.cfs-wfbox{max-height:132px;overflow:auto;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-radius-1);background:var(--cfs-well)}
.cfs-wftable{table-layout:fixed;width:100%;border-collapse:collapse;font-size:10px}
.cfs-wftable th{position:sticky;top:0;background:var(--cfs-tab-on-bg);color:var(--cfs-text-dim);
  font-weight:600;text-align:left;padding:2px 6px;border-bottom:1px solid var(--cfs-border)}
.cfs-wftable td{padding:2px 6px;border-bottom:1px solid var(--cfs-border);
  color:var(--cfs-text-soft);vertical-align:top}
.cfs-wftable th.c1{width:52px}
.cfs-wftable th.c2{width:38%}
.cfs-wftable td.id{color:var(--cfs-accent-strong);font-family:ui-monospace,monospace;overflow-wrap:anywhere}
.cfs-wftable td.sum{word-break:break-all}
/* ---- 运行详情：只读缩略节点图 ---- */
.cfs-gview{position:relative;overflow:auto;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-radius-1);background:var(--cfs-well);width:100%}
.cfs-gfit{position:relative;margin:0 auto}
.cfs-gworld{position:absolute;left:0;top:0;transform-origin:top left}
.cfs-glinks{position:absolute;left:0;top:0;overflow:visible}
.cfs-gnode{position:absolute;box-sizing:border-box;border:1px solid var(--cfs-border-strong);
  border-radius:4px;background:var(--cfs-surface);padding:2px 5px;overflow:hidden;
  display:flex;flex-direction:column;gap:1px;font-size:8px;line-height:1.35;color:var(--cfs-text-soft)}
.cfs-ghead{font-size:9px;font-weight:600;color:var(--cfs-accent-strong);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cfs-gline{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--cfs-text-faint)}
.cfs-gscale{position:absolute;right:4px;bottom:3px;font-size:8px;color:var(--cfs-text-faint);
  background:var(--cfs-well);padding:0 3px;border-radius:2px;pointer-events:none}
.cfs-dswitch{display:inline-flex;gap:4px;margin-left:auto}
.cfs-btn.on{background:var(--cfs-tab-on-bg);border-color:var(--cfs-accent-strong);color:var(--cfs-accent)}
.cfs-dsec h4{display:flex;align-items:center;gap:8px;width:100%}
.cfs-chip{display:inline-block;margin-right:4px;padding:0 4px;border-radius:var(--cfs-radius-1);
  background:var(--cfs-tab-on-bg);color:var(--cfs-ok);font-size:9px;line-height:13px}
.cfs-outgrid{display:flex;flex-wrap:wrap;gap:6px}
.cfs-outnode{display:flex;flex-direction:column;gap:3px;min-width:0;border:1px solid var(--cfs-border);
  border-radius:var(--cfs-radius-1);padding:3px 5px;background:var(--cfs-well)}
.cfs-outnode>span{font-size:9px;color:var(--cfs-text-faint)}
.cfs-outimg{max-width:min(240px,100%);max-height:180px;border-radius:var(--cfs-radius-1);
  border:1px solid var(--cfs-border-strong);display:block;cursor:zoom-in;background:var(--cfs-well)}
.cfs-outvid{width:min(420px,100%);height:auto;min-width:240px;border-radius:var(--cfs-radius-1);background:#0a0f0e}
.cfs-outempty{font-size:9px;color:var(--cfs-text-faint)}
.cfs-callout{width:100%;max-width:100%;border:1px solid var(--cfs-danger);border-radius:var(--cfs-radius-2);
  background:var(--cfs-well);color:var(--cfs-danger);padding:5px 8px;font-size:10px;line-height:1.6;
  overflow-wrap:anywhere}
.cfs-callout b{color:var(--cfs-danger);font-weight:600}
.cfs-overlay{position:fixed;left:0;top:0;right:0;bottom:0;z-index:40;background:rgba(0,0,0,.72);
  display:flex;align-items:center;justify-content:center;padding:16px}
.cfs-overlay img{max-width:90vw;max-height:84vh;border-radius:var(--cfs-radius-3);
  border:1px solid var(--cfs-border-strong);background:var(--cfs-bg)}
.cfs-overlay .cfs-pvid{max-width:90vw;max-height:84vh;border-radius:var(--cfs-radius-3);
  background:#000;border:1px solid var(--cfs-border-strong)}
/* 图库预览：容器给足宽度，原生 controls 才有得排（86px 格子里进度条会占掉大半）。 */
.cfs-gvmask{align-items:flex-end;justify-content:center;padding:10px 10px 8vh}
.cfs-gvbox{display:flex;flex-direction:column;gap:6px;width:min(94vw,1500px);
  /* 默认落在视口中下部：离底 8vh 留给 DSH 自己的输入区，高度上限跟着收。 */
  max-height:calc(100vh - 8vh - 20px);
  background:var(--cfs-surface);border:1px solid var(--cfs-border-strong);
  border-radius:var(--cfs-radius-3);padding:8px 10px;min-height:0}
.cfs-gvhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;
  font-size:11px;color:var(--cfs-text-soft)}
.cfs-gvhead.cfs-gvdrag{cursor:grab;touch-action:none;user-select:none}
.cfs-gvhead.cfs-gvdrag:active{cursor:grabbing}
.cfs-gvhead b{color:var(--cfs-accent-strong);font-weight:600}
.cfs-gvbody{display:flex;gap:10px;min-height:0;align-items:flex-start;flex:1}
.cfs-gvimg{flex:1;min-width:0;max-width:100%;max-height:80vh;object-fit:contain;display:block;
  border-radius:var(--cfs-radius-2);background:var(--cfs-bg)}
.cfs-gvvid{flex:1;min-width:0;width:100%;aspect-ratio:16/9;max-height:80vh;display:block;
  background:#000;border-radius:var(--cfs-radius-2)}
.cfs-gvparams{width:300px;flex:none;max-height:80vh;overflow:auto;margin:0;padding:6px 8px;
  background:var(--cfs-well);border:1px solid var(--cfs-border);border-radius:5px;
  font-family:ui-monospace,monospace;font-size:10px;color:var(--cfs-text-soft);white-space:pre-wrap}
@media (max-width: 900px){
  .cfs-gvbody{flex-direction:column}
  .cfs-gvparams{width:100%;max-height:18vh}
}
`;

  /* --------------------------- helpers --------------------------- */

  async function api(method, path, body) {
    const init = {method};
    if (body !== undefined) {
      init.headers = {'content-type': 'application/json'};
      init.body = JSON.stringify(body);
    }
    const response = await fetch('/api/comfy-studio/' + path, init);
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
      for (const [name, spec] of Object.entries(def.input.required || {})) inputs.push({name, spec, required: true});
      for (const [name, spec] of Object.entries(def.input.optional || {})) inputs.push({name, spec, required: false});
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

  /* --------------------------- widgets --------------------------- */

  function Widget({row, value, onChange}) {
    const spec = row.spec || {};
    const seed = /seed/i.test(row.name);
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

  function NodeCard({id, node, def, selected, running, progress, outputs, onPreview, onSelect, onDragStart, onPortDown, onValue, onDisconnect, onRename, onResize}) {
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
        editing ? null : h('span', {className: 'c', title: node.class_type}, def ? def.category.split('/')[0] : '未安装')),
      h('div', {className: 'cfs-rows'},
        rows.map(({row, height, value, linked, top}) => h('div', {key: row.name, className: 'cfs-row', style: {height}},
          h('span', {
            className: 'cfs-port in' + (linked ? ' on' : ''),
            'data-port': 'in:' + id + ':' + row.name,
            title: linked ? '已连线 ' + value[0] + '，点按可断开' : (row.spec.kind === 'link' ? '需要连线' : '可连线覆盖参数'),
            onPointerDown: (event) => onPortDown(event, 'in', id, row.name),
          }),
          h('span', {className: 'cfs-iname' + (row.required ? ' req' : ''), title: row.name + (row.spec.tooltip ? ' — ' + row.spec.tooltip : '')}, row.name),
          linked
            ? h('div', {className: 'cfs-linktag'},
                h('b', {}, '← ' + value[0] + (Number(value[1]) > 0 ? ':' + value[1] : '')),
                h('button', {title: '断开连线', onPointerDown: (event) => event.stopPropagation(),
                  onClick: () => onDisconnect(id, row.name)}, '✕'))
            : h(Widget, {row, value, onChange: (next) => onValue(id, row.name, next)}))),
        outRows.map(({output, index, top}) => h('div', {key: 'out' + index, className: 'cfs-row', style: {height: ROW}},
          h('span', {className: 'cfs-oname', style: {color: TYPE_COLOR[output.type] || 'var(--cfs-text-dim)'}, title: output.type + ' · 槽位 ' + index}, output.name),
          h('span', {
            className: 'cfs-port out on',
            'data-port': 'out:' + id + ':' + index,
            style: {background: TYPE_COLOR[output.type] || '#3a4a46'},
            title: '输出 ' + index + '：' + output.type,
            onPointerDown: (event) => onPortDown(event, 'out', id, String(index)),
          })))),
      // 这个节点产出的图/视频：直接贴在节点下方，跑完一眼看得到。
      media.length > 0
        ? h('div', {className: 'cfs-nout'},
          media.slice(0, 4).map((item, index) => (item.kind === 'video'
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
          color: TYPE_COLOR[type] || '#41564f'});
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
                style: {border: '1px solid #2a3733', borderRadius: 4, padding: '1px 5px', color: TYPE_COLOR[output.type] || '#8fa39a'}},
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
  const H3_MAX_SECONDS = 15;
  const H3_MAX_FRAMES = 362;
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
    const response = await fetch('/api/comfy-studio/upload', {method: 'POST', body: form});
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
  function GalleryCell({item, selected, onOpen, onDelete}) {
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
    return h('div', {
      ref: boxRef,
      className: 'cfs-gitem' + (selected ? ' on' : ''),
      title: item.taskId + ' · ' + String(item.mtime || '').slice(0, 19).replace('T', ' ')
        + (sizeText ? ' · ' + sizeText : ''),
      onClick: () => onOpen(item),
    },
      isVideo
        ? (videoReady
          ? h('video', {key: 'v', className: 'cfs-gthumb', src: item.url, muted: true, playsInline: true, preload: 'metadata'})
          : h('div', {key: 'p', className: 'cfs-gph'},
            h('span', {key: 'pl', className: 'cfs-gplay'}, '▶'),
            h('button', {key: 'b', className: 'cfs-gload',
              onClick: (event) => { event.stopPropagation(); setVideoReady(true); }}, '加载预览')))
        : (near
          ? h('img', {key: 'i', className: 'cfs-gthumb', src: item.url, alt: item.taskId, loading: 'lazy', decoding: 'async'})
          : h('div', {key: 'p', className: 'cfs-gph'})),
      item.source === 'canvas' ? h('span', {key: 'tag', className: 'cfs-gtag'}, '画布') : null,
      sizeText ? h('span', {key: 'sz', className: 'cfs-gsz'}, sizeText) : null,
      // 删除只在悬停时出现：平时不打扰浏览，误触面积也小。
      onDelete
        ? h('button', {key: 'del', type: 'button', className: 'cfs-gdel', title: '删除这条产物（文件与参数侧车）',
          onClick: (event) => { event.stopPropagation(); onDelete(item); }}, '✕')
        : null);
  }

  /**
   * 图库详情面板：有侧车就回填参数；没有侧车（创作台之前的产物）就诚实地说没记录，
   * 并给「用当前配方的默认值生成」——切到创作台、选中该 kind 最接近的配方，参数是
   * 配方默认值，不假装恢复了这条产物的参数。
   */
  function GalleryPanel({pick, meta, onReuse, onDefaults, onOpenViewer}) {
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
        ? h('div', {className: 'cfs-rhint cfs-warn'},
          canvasSource
            ? '画布产物没有参数侧车（ComfyUI 直接落盘），prompt / 尺寸 / 种子都无从回填。'
            : '该产物生成于创作台之前，没有记录参数：prompt / 尺寸 / 种子都无从回填。')
        : h('pre', {className: 'cfs-params'}, JSON.stringify(meta.params, null, 2)),
      h('div', {style: {display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap'}},
        meta === null
          ? h('button', {className: 'cfs-btn p', onClick: () => onDefaults(kind)}, '用当前配方的默认值生成')
          : h('button', {className: 'cfs-btn p', onClick: () => onReuse(pick)}, '用这些参数再生成'),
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
    // UX pass：图库搜索 / 抽屉折叠 + 两条可拖拽面板尺寸。尺寸与折叠都从 localStorage
    // 恢复，缺值 / 坏值一律退回默认值（readSize / clamp* 负责兜底）。
    const [galleryQuery, setGalleryQuery] = useState('');
    const [galleryFolded, setGalleryFolded] = useState(() => readFlag(GALLERY_FOLD_KEY, false));
    // 图库分类/排序/分页：排序、时间范围、来源、分组都持久化（readText/readFlag 兜底坏值），
    // 分页与任务记录的 jobShown 同风格——每次进来从头显示 60 条。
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
    const [galleryGroup, setGalleryGroup] = useState(() => readFlag(GALLERY_GROUP_KEY, false));
    const [galleryShown, setGalleryShown] = useState(GALLERY_PAGE_SIZE);
    // 来源/时间/分组这些「低频筛选」收进抽屉，主行只留类型、搜索、排序、刷新。
    const [galleryFilterOpen, setGalleryFilterOpen] = useState(false);
    const [galleryView, setGalleryView] = useState(null);
    // 预览浮窗的拖动位置：null = 居中；拖动过就记住视口坐标，避免挡住 DSH 的其它区域。
    const [galleryViewPos, setGalleryViewPos] = useState(null);
    const gvDragRef = useRef(null);
    const [sidebarWidth, setSidebarWidth] = useState(() => clampSidebarWidth(readSize(SIDEBAR_STORE_KEY, SIDEBAR_DEFAULT)));
    const [bottomHeight, setBottomHeight] = useState(() => clampBottomHeight(readSize(BOTTOM_STORE_KEY, BOTTOM_DEFAULT)));
    const [prefill, setPrefill] = useState(null);
    const [defaultsReq, setDefaultsReq] = useState(null);
    // Task 10：任务记录的搜索 / 分页 / 两组折叠；图库的「包含画布产物」开关。
    // 折叠与开关都从 localStorage 恢复，缺值 / 坏值退回「展开 / 关」（readFlag 兜底）。
    const [jobQuery, setJobQuery] = useState('');
    const [jobShown, setJobShown] = useState(JOB_PAGE_SIZE);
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

    function notify(message, kind) {
      setToast({message, kind: kind || 'ok'});
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), kind === 'err' ? 7000 : 3000);
    }

    useEffect(() => () => {
      clearTimeout(toastTimer.current);
      clearTimeout(valueTimer.current);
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
    async function loadGallery(kind, canvas, fresh) {
      const wanted = kind === 'image' || kind === 'video' ? kind : 'all';
      const withCanvas = canvas === undefined ? galleryCanvas === true : canvas === true;
      setGalleryBusy(true);
      try {
        const data = await api('GET', 'gallery?limit=200'
          + (wanted === 'all' ? '' : '&kind=' + wanted)
          + (withCanvas ? '&canvas=1' : '')
          + (fresh === true ? '&fresh=1' : ''));
        setGallery(data && Array.isArray(data.items) ? data.items : []);
      } catch (error) {
        notify('图库加载失败：' + error.message, 'err');
      } finally {
        setGalleryBusy(false);
      }
    }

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
    /** 删除一条产物：媒体文件 + 参数侧车一起删，不可恢复，所以先确认。 */
    async function removeGalleryItem(item) {
      if (!item || typeof item.file !== 'string' || item.file.trim() === '') {
        notify('这条产物没有可删除的文件路径', 'err');
        return;
      }
      const name = String(item.file).split(/[\\/]/).pop() || String(item.taskId || '');
      const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('删除「' + name + '」？\n文件与参数侧车会一起删掉，不可恢复。')
        : true;
      if (!proceed) return;
      try {
        const data = await api('POST', 'gallery/delete', {file: item.file, taskId: item.taskId});
        notify('已删除 ' + name + (data && data.metaDeleted ? '（含参数侧车）' : ''));
        if (gallerySel === item.taskId) setGallerySel('');
        if (galleryView !== null && galleryView.taskId === item.taskId) closeGalleryView();
        loadGallery(undefined, undefined, true);
      } catch (error) {
        notify('删除失败：' + error.message, 'err');
      }
    }

    function openGalleryViewer(item) {
      if (!item) return;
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
    useEffect(() => { loadStatus(false); loadRuns(); loadLibrary(); loadGallery(); }, []);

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
        const data = await api('POST', 'start', {});
        notify(data.hint || '已触发启动');
        setTimeout(() => loadStatus(true), 8000);
        setTimeout(() => loadStatus(true), 20000);
        setTimeout(() => loadStatus(true), 45000);
      } catch (error) {
        const detail = error.hint ? ' — ' + error.hint : (Array.isArray(error.attempts) && error.attempts.length ? ' — ' + error.attempts.join('；') : '');
        notify('启动失败：' + error.message + detail, 'err');
        loadStatus(true);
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

    /** 删「工作流库」里的条目：只删库记录，不碰磁盘文件，删前确认一次。 */
    async function removeEntry(id) {
      const key = String(id || '');
      if (key === '') return;
      const proceed = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('从工作流库删除「' + key + '」？\n只删库里的记录，磁盘上的文件与已生成的产物都不动。')
        : true;
      if (!proceed) return;
      try {
        await api('POST', 'library/delete', {id: key});
        notify('已从工作流库删除 ' + key);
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
      setGalleryShown(GALLERY_PAGE_SIZE);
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
          list.push({key: id + ':' + key, from, to, color: TYPE_COLOR[type] || '#41564f'});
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

    const selectedNode = selected.length === 1 ? workflow[selected[0]] : undefined;
    const selectedId = selected.length === 1 ? selected[0] : undefined;

    /* ------------------------- 运行记录 tab ------------------------- */

    const runFiltered = filterRuns(runs, jobQuery);
    // 现在所有任务本质都是「画布任务」：配方只是预加载了参数的同一张图。
    // 所以不再分「配方任务 / 画布任务 / 未知来源」三桶，来源改由每行的标签说明。
    const runShownRows = jobsPage(runFiltered, jobShown);
    const runMatched = runFiltered.length;
    const runShownCount = runShownRows.length;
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
            onChange: (event) => { setJobQuery(event.target.value); setJobShown(JOB_PAGE_SIZE); }}),
          h('span', {key: 'rcount', className: 'cfs-tag'},
            (jobQuery.trim() === '' ? '共 ' : '匹配 ') + runMatched + ' 条 · 每组先显示最新 ' + JOB_PAGE_SIZE + ' 条')),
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
        runMatched > runShownCount
          ? h('button', {key: 'rmore', className: 'cfs-btn', style: {alignSelf: 'center'},
            onClick: () => setJobShown(jobShown + JOB_PAGE_SIZE)},
            '显示更多（还剩 ' + (runMatched - runShownCount) + ' 条）')
          : null,
        // 兜底：选中行被分页挤出本页时，详情仍然能看到（否则点了没反应）。
        runSel !== '' && !runShownIds.has(runSel) && !jobAllFolded ? runDetailBlock(runSel) : null,
      ];

    /* ------------------------- 图库 tab ------------------------- */

    // 只依赖真实数据与四个筛选条件：原来每次 render 都重算一遍（monitor 3 秒一轮询，
    // 每轮都会 setLive → 整个 Page 重渲 → 200 条 vdom 重建）。
    const galleryVisible = useMemo(() => {
      const base = sortGalleryItems(filterGalleryItems(gallery, galleryQuery, galleryKind), gallerySort);
      return galleryRangeFilter(gallerySourceFilter(base, gallerySource), galleryRange);
    }, [gallery, galleryQuery, galleryKind, gallerySort, gallerySource, galleryRange]);
    const galleryPage = useMemo(
      () => galleryVisible.slice(0, galleryShown),
      [galleryVisible, galleryShown],
    );
    const galleryGroups = useMemo(
      () => (galleryGroup ? groupGalleryByTime(galleryPage) : []),
      [galleryPage, galleryGroup],
    );
    // 选中态按全量查：预览翻页或从任务记录跳过来时，目标可能不在当前页。
    const galleryPick = gallery.find((item) => item.taskId === gallerySel);
    const galleryMeta = galleryPick && galleryPick.meta && typeof galleryPick.meta === 'object' ? galleryPick.meta : null;
    const galleryFiltered = galleryQuery.trim() !== '' || galleryKind !== 'all'
      || gallerySource !== 'all' || galleryRange !== 'all';
    // 抽屉里生效了几项：按钮上直接显示，不点开也知道有筛选在起作用。
    const galleryFilterCount = (gallerySource !== 'all' ? 1 : 0) + (galleryRange !== 'all' ? 1 : 0)
      + (galleryGroup ? 1 : 0) + (galleryCanvas ? 1 : 0);

    // 每个筛选项在「其它维度固定」时能筛出多少条。数量为 0 的选项直接禁用，
    // 避免用户点出一个必然为空的结果页（原来的空页只说"换个关键词"，很挫败）。
    const galleryFacets = useMemo(() => {
      const list = Array.isArray(gallery) ? gallery : [];
      const byKind = (items, kind) => filterGalleryItems(items, kind, '');
      const bySource = (items, source) => gallerySourceFilter(items, source);
      const byRange = (items, range) => galleryRangeFilter(items, range);

      const forKind = bySource(byRange(list, galleryRange), gallerySource);
      const kindCount = {all: forKind.length};
      for (const kind of ['image', 'video']) kindCount[kind] = byKind(forKind, kind).length;

      const forSource = byRange(byKind(list, galleryKind), galleryRange);
      const sourceCount = {all: forSource.length};
      for (const source of GALLERY_SOURCES) {
        if (source === 'all') continue;
        sourceCount[source] = bySource(forSource, source).length;
      }

      const forRange = bySource(byKind(list, galleryKind), gallerySource);
      const rangeCount = {};
      for (const range of GALLERY_RANGES) rangeCount[range] = byRange(forRange, range).length;

      return {kindCount, sourceCount, rangeCount};
    }, [gallery, galleryKind, gallerySource, galleryRange]);

    // 空结果时把"到底筛了什么"写清楚，并给一键重置。
    const galleryFilterSummary = [
      galleryKind === 'all' ? '' : '类型 ' + (galleryKind === 'image' ? '图像' : '视频'),
      gallerySource === 'all' ? '' : '来源 ' + GALLERY_SOURCE_LABEL[gallerySource],
      galleryRange === 'all' ? '' : '时间 ' + GALLERY_RANGE_LABEL[galleryRange],
      galleryQuery.trim() === '' ? '' : '搜索「' + galleryQuery.trim() + '」',
      galleryGroup ? '按时间分组' : '',
      galleryCanvas ? '含画布产物' : '',
    ].filter((text) => text !== '').join(' · ');

    // 换类型后原来的来源/时间可能一条都不剩：自动退回能出结果的那档，别让人对着空页猜。
    useEffect(() => {
      if (gallery.length === 0) return;
      if (gallerySource !== 'all' && galleryFacets.sourceCount.all > 0
        && galleryFacets.sourceCount[gallerySource] === 0) {
        setGallerySource('all');
        writeText(GALLERY_SOURCE_KEY, 'all');
        notify('当前类型/时间下没有「' + GALLERY_SOURCE_LABEL[gallerySource] + '」，已切回全部来源');
      }
    }, [galleryKind, gallery.length]);

    useEffect(() => {
      if (gallery.length === 0) return;
      if (galleryRange !== 'all' && galleryFacets.rangeCount.all > 0
        && galleryFacets.rangeCount[galleryRange] === 0) {
        setGalleryRange('all');
        writeText(GALLERY_RANGE_KEY, 'all');
        notify('当前类型/来源下「' + GALLERY_RANGE_LABEL[galleryRange] + '」没有产物，已切回全部时间');
      }
    }, [galleryKind, gallerySource, gallery.length]);

    function resetGalleryFilters() {
      setGallerySource('all');
      writeText(GALLERY_SOURCE_KEY, 'all');
      setGalleryRange('all');
      writeText(GALLERY_RANGE_KEY, 'all');
      setGalleryGroup(false);
      writeFlag(GALLERY_GROUP_KEY, false);
      setGalleryCanvas(false);
      writeFlag(GALLERY_CANVAS_KEY, false);
      setGallerySel('');
      setGalleryShown(GALLERY_PAGE_SIZE);
    }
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
      }, (galleryFolded ? '▸ ' : '▾ ') + '图库 · ' + gallery.length + ' 项'
        + (galleryFiltered ? ' · 匹配 ' + galleryVisible.length : '')),
      galleryFolded ? null : h('div', {key: 'ghead', className: 'cfs-gtools'},
        // 主行：只放高频操作。类型用分段控件，排序用下拉，低频筛选收进抽屉。
        h('div', {key: 'grow1', className: 'cfs-grow'},
          h('div', {key: 'gseg', className: 'cfs-gseg', role: 'group', 'aria-label': '产物类型'},
            ...['all', 'image', 'video'].map((kind) => {
              const label = kind === 'all' ? '全部' : kind === 'image' ? '图像' : '视频';
              const count = galleryFacets.kindCount[kind];
              return h('button', {
                key: kind,
                type: 'button',
                className: galleryKind === kind ? 'on' : '',
                'aria-pressed': galleryKind === kind,
                title: label + '：' + count + ' 项',
                disabled: count === 0 && galleryKind !== kind,
                onClick: () => { setGalleryKind(kind); setGallerySel(''); setGalleryShown(GALLERY_PAGE_SIZE); },
              }, label);
            })),
          h('input', {key: 'gsearch', className: 'cfs-search cfs-gsearch', value: galleryQuery,
            placeholder: '搜索 prompt / 配方 / 文件名…',
            'aria-label': '搜索图库',
            onChange: (event) => { setGalleryQuery(event.target.value); setGalleryShown(GALLERY_PAGE_SIZE); }}),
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
              setGalleryShown(GALLERY_PAGE_SIZE);
            }}, ...GALLERY_SORTS.map((sort) => h('option', {key: sort, value: sort}, GALLERY_SORT_LABEL[sort]))),
          h('button', {key: 'grefresh', type: 'button', className: 'cfs-btn', disabled: galleryBusy,
            onClick: () => loadGallery(undefined, undefined, true)},
            galleryBusy ? '刷新中…' : '刷新'),
          h('span', {key: 'gsp', className: 'cfs-sp'}),
          h('span', {key: 'gcount', className: 'cfs-tag'},
            (galleryFiltered ? '匹配 ' + galleryVisible.length + ' / ' : '共 ') + gallery.length + ' 项'
            + ' · 显示 ' + galleryPage.length)),
        galleryFilterOpen ? h('div', {key: 'gfilters', className: 'cfs-gfilters'},
          h('span', {key: 'lblsrc', className: 'cfs-gtaglbl'}, '来源'),
          ...GALLERY_SOURCES.map((source) => {
            const count = galleryFacets.sourceCount[source];
            return h('button', {
              key: 'gsrc:' + source,
              className: 'cfs-btn' + (gallerySource === source ? ' p' : ''),
              title: GALLERY_SOURCE_LABEL[source] + '：' + count + ' 项'
                + (count === 0 ? '（当前类型/时间下没有）' : ''),
              disabled: count === 0 && gallerySource !== source,
              onClick: () => {
                setGallerySource(source);
                writeText(GALLERY_SOURCE_KEY, source);
                setGallerySel('');
                setGalleryShown(GALLERY_PAGE_SIZE);
              },
            }, GALLERY_SOURCE_LABEL[source], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
          }),
          h('button', {key: 'gcanvas', className: 'cfs-btn' + (galleryCanvas ? ' p' : ''),
            title: '连同 ComfyUI output 目录一起列（画布提交的产物，没有参数侧车）',
            onClick: () => {
              const next = !galleryCanvas;
              setGalleryCanvas(next);
              writeFlag(GALLERY_CANVAS_KEY, next);
              setGallerySel('');
              loadGallery(undefined, next);
            }},
            '包含画布产物'),
          h('span', {key: 'sep1', className: 'cfs-gsep'}),
          h('span', {key: 'lblrange', className: 'cfs-gtaglbl'}, '时间'),
          ...GALLERY_RANGES.map((range) => {
            const count = galleryFacets.rangeCount[range];
            return h('button', {
              key: 'grange:' + range,
              className: 'cfs-btn' + (galleryRange === range ? ' p' : ''),
              title: GALLERY_RANGE_LABEL[range] + '：' + count + ' 项'
                + (count === 0 ? '（当前类型/来源下没有）' : ''),
              disabled: count === 0 && galleryRange !== range,
              onClick: () => {
                setGalleryRange(range);
                writeText(GALLERY_RANGE_KEY, range);
                setGalleryShown(GALLERY_PAGE_SIZE);
              },
            }, GALLERY_RANGE_LABEL[range], h('span', {key: 'n', className: 'cfs-gn'}, String(count)));
          }),
          h('span', {key: 'sep2', className: 'cfs-gsep'}),
          h('button', {key: 'ggroup', className: 'cfs-btn' + (galleryGroup ? ' p' : ''),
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
      galleryFolded ? null : (gallery.length === 0
        ? h('div', {key: 'gempty', className: 'cfs-empty'},
          galleryBusy ? '正在读图库…' : '图库是空的：生成一次后产物会出现在这里')
        : galleryVisible.length === 0
          ? h('div', {key: 'gnone', className: 'cfs-empty'},
            h('div', {}, '没有符合当前筛选的产物'),
            galleryFilterSummary === '' ? null
              : h('div', {key: 'gwhy', className: 'cfs-gemptyhint'}, galleryFilterSummary),
            h('button', {key: 'greset2', className: 'cfs-btn p', style: {marginTop: 6},
              onClick: resetGalleryFilters}, '重置筛选'))
          : h('div', {key: 'ggridwrap', className: 'cfs-gwrap'},
            galleryGroup
              ? galleryGroups.map((bucket) => h('div', {key: 'gb:' + bucket.key, className: 'cfs-gbucket'},
                h('div', {className: 'cfs-gbhead'}, bucket.label + ' · ' + bucket.items.length + ' 项'),
                h('div', {className: 'cfs-ggrid'},
                  ...bucket.items.map((item) => h(GalleryCell, {
                    key: item.taskId + ':' + item.file,
                    item, selected: gallerySel === item.taskId,
                    onOpen: openGalleryViewer,
                    onDelete: removeGalleryItem,
                  })))))
              : h('div', {key: 'ggrid', className: 'cfs-ggrid'},
                ...galleryPage.map((item) => h(GalleryCell, {
                  key: item.taskId + ':' + item.file,
                  item, selected: gallerySel === item.taskId,
                  onOpen: openGalleryViewer,
                  onDelete: removeGalleryItem,
                }))),
            galleryVisible.length > galleryPage.length
              ? h('button', {key: 'gmore', className: 'cfs-btn cfs-gmore',
                onClick: () => setGalleryShown(galleryShown + GALLERY_PAGE_SIZE)},
                '显示更多（还有 ' + (galleryVisible.length - galleryPage.length) + ' 项）')
              : null)),
      galleryFolded || galleryPick === undefined ? null : h(GalleryPanel, {
        key: 'gpanel', pick: galleryPick, meta: galleryMeta,
        onReuse: reuseParams, onDefaults: defaultsFor, onOpenViewer: openGalleryViewer,
      }),
    ];

    // 预览翻页序列 = 当前筛选后的顺序：看到什么顺序，←/→ 就走什么顺序。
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

    useEffect(() => {
      if (galleryView === null) return undefined;
      const onKeyDown = (event) => {
        if (event.key === 'Escape') { closeGalleryView(); return; }
        if (event.key === 'ArrowLeft') { event.preventDefault(); stepGallery(-1); return; }
        if (event.key === 'ArrowRight') { event.preventDefault(); stepGallery(1); return; }
        if (event.key === 'Enter') {
          if (typeof galleryView.url === 'string' && galleryView.url !== '') {
            window.open(galleryView.url, '_blank', 'noopener');
          }
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [galleryView, galleryIndex, galleryVisible]);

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
    const recipeShownCount = () => {
      let total = 0;
      for (const node of workflowList) {
        if ((Number(node.recipeCount) || 0) <= 0) continue;
        total += (recipesBySig.get(node.signature) || []).filter(kidMatches).length;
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

    const statusText = status === undefined
      ? '连接中…'
      : status.online
        ? '在线 · ' + status.baseUrl.replace('http://', '') + (status.comfy && status.comfy.version ? ' · ' + status.comfy.version : '')
        : '离线 · ' + ((status.config && status.config.candidates && status.config.candidates[0]) || '');

    const gpu = status && status.comfy && status.comfy.devices && status.comfy.devices[0];
    const localGpu = status && status.gpu;
    const gpuText = gpu && gpu.vramTotal
      ? Math.round((gpu.vramFree || 0) / 1048576) + '/' + Math.round(gpu.vramTotal / 1048576) + 'MB'
      : localGpu && localGpu.totalMiB
        ? localGpu.freeMiB + '/' + localGpu.totalMiB + 'MB'
        : '';

    return h('div', {className: 'cfs'},
      h('div', {className: 'cfs-top'},
        h('span', {className: 'cfs-dot' + (online ? ' on' : '')}),
        h('span', {className: 'cfs-tag'}, statusText),
        gpuText ? h('span', {className: 'cfs-tag'}, '显存 ' + gpuText) : null,
        status && status.instances ? h('span', {className: 'cfs-inst'},
          instanceTag(status.instances, 'video', '视频'),
          instanceTag(status.instances, 'image', '图像'),
          instanceTag(status.instances, 'gateway', '网关')) : null,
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
              pendingFrom ? h('path', {d: linkPath(pendingFrom, pending.cursor), fill: 'none', stroke: '#a7e8c0',
                strokeWidth: 1.8, strokeDasharray: '5 4', opacity: 0.9}) : null,
              pendingTo ? h('path', {d: linkPath(pending.cursor, pendingTo), fill: 'none', stroke: '#a7e8c0',
                strokeWidth: 1.8, strokeDasharray: '5 4', opacity: 0.9}) : null),
            Object.entries(workflow).map(([id, node]) => h(NodeCard, {
              key: id, id, node, def: nodes[node.class_type], selected: selected.includes(id),
              running: canvasRunningNode !== '' && canvasRunningNode === id,
              progress: canvasRunningNode !== '' && canvasRunningNode === id ? canvasLive.percent : undefined,
              outputs: canvasOutputs.get(id) || [],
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
            onClick: () => { setTab('gallery'); setShowBottom(true); loadGallery(); }},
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
                // host 只把 recipeCount 记在「同签名的第一个工作流」上，其余行不重复展开同一组配方。
                const kids = (Number(node.recipeCount) || 0) > 0
                  ? (recipesBySig.get(node.signature) || []).filter(kidMatches)
                  : [];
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
                      ? h('span', {className: 'cfs-tag', title: '这张图只存在于配方里：要删请删下面的配方'},
                        '删配方才能删它') : null,
                    node.source === 'template' && typeof node.origin === 'string' && node.origin !== ''
                      ? h('span', {className: 'cfs-tag'}, node.origin) : null,
                    h('span', {className: 'cfs-tag'}, kids.length + ' 个配方'),
                    h('span', {className: 'cfs-sp'}),
                    node.source === 'library'
                      ? h('button', {className: 'cfs-btn cfs-danger', style: {padding: '1px 6px'},
                        title: '从工作流库删除这条记录（不碰磁盘文件）',
                        onClick: () => removeEntry(node.id)}, '删除')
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
        h('div', {className: 'cfs-gvbox',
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
              ? h('span', {}, '第 ' + (galleryIndex + 1) + ' / ' + galleryVisible.length + ' 张') : null,
            h('span', {className: 'cfs-sp'}),
            h('button', {className: 'cfs-btn', title: '上一张（←）', onClick: () => stepGallery(-1)}, '‹ 上一张'),
            h('button', {className: 'cfs-btn', title: '下一张（→）', onClick: () => stepGallery(1)}, '下一张 ›'),
            galleryViewPos === null
              ? null
              : h('button', {className: 'cfs-btn', title: '回到默认位置（屏幕下方）',
                onClick: () => setGalleryViewPos(null)}, '复位'),
            h('a', {className: 'cfs-btn', href: galleryView.url, target: '_blank', rel: 'noreferrer'}, '打开原文件'),
            h('button', {className: 'cfs-btn cfs-danger', title: '删除这条产物（文件与参数侧车）',
              onClick: () => removeGalleryItem(galleryView)}, '删除'),
            h('button', {className: 'cfs-btn',
              disabled: !(galleryView.meta && typeof galleryView.meta.recipe === 'string' && galleryView.meta.recipe !== ''),
              title: '按侧车里的参数回填到节点，再载入画布',
              onClick: () => { reuseParams(galleryView); closeGalleryView(); }}, '用这些参数再生成'),
            h('button', {className: 'cfs-btn', onClick: () => closeGalleryView()}, '关闭 ✕')),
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

      toast ? h('div', {className: 'cfs-toast' + (toast.kind === 'err' ? ' err' : '')}, toast.message) : null);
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
      recipeFormValues, normalizeFieldValue, CreatorField, CreatorControl,
      framesForSeconds, durationHint, loraNamesFromNodes, loraRefable, loraRefOf, serializeLoras,
      loraRowsFromParams, referenceShasFromParams, appendReference, serializeReferences, editModeAdjust,
      resolveSeed, referenceUrl, LoraField, ImagesField, LoraRefresh, GalleryPanel, GraphBar,
      canvasShortcutAllowed, generateStatusText, draftStore, draftOf, dropDraft,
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
