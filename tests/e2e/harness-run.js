/* E2E v3：有数据 + 双主题 + tab 顺序 */
(function () {
  const E = window.__E2E__;
  const R = [];
  const ok = (n, p, d) => R.push({ name: n, pass: !!p, detail: d === undefined ? '' : String(d) });
  const lum = c => {
    const s = String(c);
    if (s.indexOf('oklch') >= 0) { const m = s.match(/oklch\(([\d.]+)/); return m ? +m[1] * 100 : -1; }
    const m = s.match(/[\d.]+/g) || [0, 0, 0];
    return (+m[0]) * 0.299 + (+m[1]) * 0.587 + (+m[2]) * 0.114;
  };
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const click = el => el && el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const tabOf = re => qa('.cfs-tab').find(t => re.test(t.textContent));

  function finish() {
    const failed = R.filter(r => !r.pass);
    window.__REPORT__ = { moduleId: E.moduleId, apiCalls: E.calls.length, errorCount: E.errors.length,
      errors: E.errors.slice(0, 25), passed: R.length - failed.length, failed: failed.length, checks: R };
    document.title = 'E2E ' + (failed.length === 0 ? 'PASS' : 'FAIL') + ' ' + (R.length - failed.length) + '/' + R.length;
  }

  try {
    const mod = E.exports;
    ok('ModuleLoader 收到 load', E.moduleId === 'dsh-comfy-studio', E.moduleId);
    ok('模块暴露 apply(ctx)', mod && typeof mod.apply === 'function');
    const reg = [], inj = [], eff = [];
    mod.apply({ effect(fn, l) { const c = fn(); eff.push(l); return () => { try { c && c(); } catch (e) {} }; },
      slots: { inject(n, f) { inj.push(n); return f(); }, register(o, v) { reg.push({ options: o, view: v }); return v; } } });
    ok('样式注入 effect 已执行', eff.length > 0, eff.join(','));
    ok('style 标签进入 head', qa('style').some(s => s.textContent.indexOf('--cfs-r:') >= 0));
    ok('两个 slot 都已注入', inj.length === 2, inj.join(','));
    const main = reg.find(r => r.options && r.options.name === 'main');
    ok('注册了 main 面板', !!main);
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(main.view));

    setTimeout(function s1() {
      const el = q('.cfs');
      ok('渲染出 .cfs 根节点', !!el);
      if (!el) { finish(); return; }
      ok('未触发崩溃边界', !q('.cfs-crashbox'), q('.cfs-crashbox') ? q('.cfs-crashbox').textContent.slice(0, 100) : 'clear');
      ok('初始主题 dark', el.getAttribute('data-theme') === 'dark', el.getAttribute('data-theme'));
      const cs = getComputedStyle(el);
      const bgDark = lum(cs.backgroundColor);
      ok('暗色背景为深色', bgDark >= 0 && bgDark < 30, cs.backgroundColor + ' L=' + bgDark.toFixed(1));
      ok('--cfs-r = 2px', cs.getPropertyValue('--cfs-r').trim() === '2px', cs.getPropertyValue('--cfs-r').trim());
      ok('color-scheme = dark', cs.colorScheme === 'dark', cs.colorScheme);
      ok('字体为 Noto Sans SC', (cs.fontFamily || '').indexOf('Noto Sans SC') > 0, (cs.fontFamily || '').slice(0, 50));

      const top = q('.cfs-top').textContent.replace(/\s+/g, ' ');
      ok('顶栏显示在线', /在线/.test(top), top.slice(0, 60));
      ok('显存读数按 MB 渲染', /\d+\/\d+MB/.test(top), (top.match(/\d+\/\d+MB/) || [''])[0]);
      ok('节点库渲染出条目', qa('.cfs-item').length >= 3, qa('.cfs-item').length + ' items');
      ok('节点库含 KSampler', qa('.cfs-item').some(i => /KSampler/.test(i.textContent)), qa('.cfs-item').map(i => i.textContent.trim()).slice(0, 5).join('/'));
      ok('节点分类头出现', qa('.cfs-cat').length >= 2, qa('.cfs-cat').map(c => c.textContent.trim()).join('|'));
      ok('运行中指示出现', qa('.cfs-dot.on').length >= 1, qa('.cfs-dot.on').length + ' dots');
      ok('画布网格已铺', (getComputedStyle(q('.cfs-canvas')).backgroundImage || '').indexOf('gradient') >= 0);

      // 切到图库 tab 再看图库
      click(tabOf(/图库/));
      setTimeout(function s2() {
        ok('图库 tab 可切换', !!q('.cfs-tab.on') && /图库/.test(q('.cfs-tab.on').textContent), q('.cfs-tab.on') ? q('.cfs-tab.on').textContent.trim() : 'none');
        ok('图库渲染出 6 个格子', qa('.cfs-gitem').length === 6, qa('.cfs-gitem').length + ' items');
        ok('图库类型筛选渲染', !!q('.cfs-gseg'), q('.cfs-gseg') ? q('.cfs-gseg').textContent.replace(/\s+/g, ' ').slice(0, 40) : 'none');
        ok('图库 facets 计数正确', /全部[\s\S]{0,10}6/.test(q('.cfs-gseg') ? q('.cfs-gseg').textContent : ''), q('.cfs-gseg') ? q('.cfs-gseg').textContent.replace(/\s+/g, ' ').slice(0, 40) : 'none');
        ok('图库显示文件大小', qa('.cfs-gsz').length >= 1, qa('.cfs-gsz').length + ' size badges');
        ok('画布来源有标签', qa('.cfs-gtag').length >= 1, qa('.cfs-gtag').map(t => t.textContent).join(','));

        click(tabOf(/队列/));
        setTimeout(function s3() {
          ok('队列 tab 可切换', /队列/.test(q('.cfs-tab.on').textContent), q('.cfs-tab.on').textContent.trim());
          ok('队列渲染出条目或进度条', qa('.cfs-qrow').length + qa('.cfs-qbar').length > 0, 'qrow=' + qa('.cfs-qrow').length + ' qbar=' + qa('.cfs-qbar').length);
          ok('切 tab 后未崩溃', !q('.cfs-crashbox'));

          const btn = q('.cfs-theme');
          ok('主题按钮在顶栏内', !!(btn && q('.cfs-top').contains(btn)), btn ? 'in-top' : 'missing');
          click(btn);
          setTimeout(function s4() {
            const el2 = q('.cfs');
            const cs2 = getComputedStyle(el2);
            const bgLight = lum(cs2.backgroundColor);
            ok('点击后切为 light', el2.getAttribute('data-theme') === 'light', el2.getAttribute('data-theme'));
            ok('亮色比暗色更亮', bgLight > bgDark + 40, bgDark.toFixed(1) + ' -> ' + bgLight.toFixed(1));
            ok('color-scheme 跟随 light', cs2.colorScheme === 'light', cs2.colorScheme);
            ok('localStorage 记 light', window.localStorage.getItem('cfs.theme') === 'light', window.localStorage.getItem('cfs.theme'));
            ok('亮色下未崩溃', !q('.cfs-crashbox'));
            ok('亮色下网格仍可见', (getComputedStyle(q('.cfs-canvas')).backgroundImage || '').indexOf('gradient') >= 0);
            click(btn);
            setTimeout(function s5() {
              ok('light 之后进入 auto', q('.cfs').getAttribute('data-theme') === 'light' || window.localStorage.getItem('cfs.theme') === 'auto', window.localStorage.getItem('cfs.theme'));
              click(btn);
              setTimeout(function s6() {
                ok('三态循环回到 dark', q('.cfs').getAttribute('data-theme') === 'dark', q('.cfs').getAttribute('data-theme'));
                ok('dark 背景重新变深', lum(getComputedStyle(q('.cfs')).backgroundColor) < 30, getComputedStyle(q('.cfs')).backgroundColor);
                ok('全程无 JS 异常', E.errors.length === 0, E.errors.join(' ;; ').slice(0, 400));
                ok('API 全部走 /api/comfy-studio/', E.calls.every(c => c.indexOf('/api/comfy-studio/') > 0), E.calls.filter(c => c.indexOf('/api/comfy-studio/') < 0).slice(0, 3).join(','));
                finish();
              }, 170);
            }, 170);
          }, 170);
        }, 240);
      }, 240);
    }, 1100);
  } catch (e) { ok('harness 顶层异常', false, String(e && e.stack || e).slice(0, 500)); finish(); }
})();
