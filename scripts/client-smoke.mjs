/**
 * Client-side smoke test: loads client.js the way the DSH Web client does
 * (`window.__ModuleLoader__.load`), then renders the panel with React SSR.
 * Catches undefined helpers, missing slot registrations and broken markup
 * without a browser.
 *
 *   node scripts/client-smoke.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// react 优先取本包的 devDependency：profile 里那份是**孤儿包**（不在任何 lockfile 里），
// 一次 pnpm install 就会被 prune 掉，脚本随即不可运行。宿主运行时仍然用自己注入的
// React（产物里 React 是 external），这里只是 SSR 断言需要一份 react-dom/server。
const LOCAL_MODULES = fileURLToPath(new URL('../node_modules', import.meta.url));
const PROFILE = process.env.COMFY_STUDIO_PROFILE || 'C:/Users/xuping/.dsh/profiles/desktop';
const PATHS = [LOCAL_MODULES, PROFILE + '/node_modules'];
function load(id) {
  return require(require.resolve(id, { paths: PATHS }));
}
const React = load('react');
const { renderToStaticMarkup } = load('react-dom/server');

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (error) {
    failures.push(name);
    console.log('  FAIL ' + name + '\n       ' + String(error.message).split('\n').join('\n       '));
  }
}

function boot() {
  const registered = [];
  const styles = [];
  const windowMock = {
    __ModuleLoader__: {
      load(spec) {
        registered.push(spec);
      },
    },
  };
  const documentMock = {
    createElement() {
      return {
        textContent: '',
        remove() {},
      };
    },
    head: {
      append(node) {
        styles.push(node);
      },
    },
  };
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'require', code + '\n//# sourceURL=client.js')(windowMock, documentMock, (name) => load(name));
  return { registered, styles };
}

const booted = boot();
const spec = booted.registered[0];

console.log('\n[1] 模块形态');
check('通过 __ModuleLoader__ 注册且 id 正确', () => {
  assert.equal(booted.registered.length, 1);
  assert.equal(spec.id, 'dsh-comfy-studio');
  assert.equal(typeof spec.factory, 'function');
});

const mod = spec.factory((name) => load(name));

check('导出 inject/apply', () => {
  assert.deepEqual(mod.inject, ['slots']);
  assert.equal(typeof mod.apply, 'function');
});

console.log('\n[2] 槽位注册');
const slots = [];
const ctxMock = {
  effect(fn) {
    const dispose = fn();
    return typeof dispose === 'function' ? dispose : () => {};
  },
  slots: {
    inject(_name, factory) {
      factory();
    },
    register(options, view) {
      slots.push({ options, view });
      return () => {};
    },
  },
};

check('apply 不抛错并注入样式', () => {
  mod.apply(ctxMock);
  assert.equal(booted.styles.length, 1, '样式没注入');
  assert.ok(booted.styles[0].textContent.includes('.cfs'), '样式缺少 .cfs 前缀');
  assert.ok(booted.styles[0].textContent.length > 2000, '样式过短：' + booted.styles[0].textContent.length);
});

check('.cfs 根容器不脱离文档流（曾用 absolute inset:0 盖住整个 DSH）', () => {
  const css = booted.styles[0].textContent;
  const root = css.match(/\.cfs\{[^}]*\}/);
  assert.ok(root, '找不到 .cfs 根规则');
  assert.ok(!/position:\s*absolute/.test(root[0]), '.cfs 用了绝对定位铺满视口：' + root[0]);
  assert.ok(!/inset:\s*0/.test(root[0]), '.cfs 用了 inset:0：' + root[0]);
  assert.ok(/height:\s*100%/.test(root[0]), '.cfs 缺少 height:100%：' + root[0]);
});

check('注册 main 与 sidebar.panellist 两个槽位', () => {
  assert.equal(slots.length, 2);
  const main = slots.find((item) => item.options.name === 'main');
  const side = slots.find((item) => item.options.name === 'sidebar.panellist');
  assert.ok(main, '缺少 main 槽位');
  assert.ok(side, '缺少 sidebar.panellist 槽位');
  assert.equal(main.options.key, 'comfy-studio');
  assert.equal(side.options.id, 'comfy-studio');
  assert.equal(side.options.label, 'ComfyUI');
  assert.equal(typeof side.options.order, 'number');
});

console.log('\n[3] 渲染');
const pageView = slots.find((item) => item.options.name === 'main').view;
const iconView = slots.find((item) => item.options.name === 'sidebar.panellist').view;

check('面板首屏能渲染出骨架', () => {
  const html = renderToStaticMarkup(React.createElement(pageView));
  assert.ok(html.includes('cfs-top'), '缺少顶栏');
  assert.ok(html.includes('cfs-canvas'), '缺少画布');
  assert.ok(html.includes('cfs-hint'), '缺少提示条');
  assert.ok(html.includes('模板/库'), '缺少模板库入口');
  // 创作台已下线：首屏就是工作流模式，工具条与名称输入都该在（否则首屏没有运行入口）。
  assert.ok(html.includes('自动排列'), '工作流模式应出现工具条');
  assert.ok(html.includes('cfs-name'), '工作流模式应出现工作流名称输入');
  assert.ok(html.includes('cfs-bottom'), '缺少底部面板');
});

check('离线首屏给出启动入口', () => {
  const html = renderToStaticMarkup(React.createElement(pageView));
  assert.ok(html.includes('启动 ComfyUI'), 'status 未就绪时应有启动按钮');
});

check('工作流模式的工具条与名称输入单独渲染', () => {
  const G2 = mod.__internals;
  assert.equal(G2.GraphBar({mode: 'create'}), null);
  const graphHtml = renderToStaticMarkup(G2.GraphBar({mode: 'graph', busy: '', online: false, name: '未命名工作流', onName: () => {}}));
  for (const label of ['新建', '模板/库', '导入', '导出', '存库', '校验', '自动排列', '中断/清队', '运行']) {
    assert.ok(graphHtml.includes(label), '工作流模式缺按钮：' + label);
  }
  assert.ok(graphHtml.includes('value="未命名工作流"'), '工作流模式应显示默认工作流名：' + graphHtml.slice(0, 300));
});

check('图标组件能渲染', () => {
  const html = renderToStaticMarkup(React.createElement(iconView, { size: 16 }));
  assert.ok(html.includes('<svg'), '图标不是 svg');
});

console.log('\n[4] 静态约束');
check('没有遗留的占位标记', () => {
  assert.ok(!code.includes('[__PAGE__]'), '还剩占位标记');
  assert.ok(!code.includes('function Page() {\n    return null;'), '占位实现还在');
});
check('每个组件引用都定义了', () => {
  for (const name of ['Widget', 'NodeCard', 'Palette', 'Inspector', 'Icon', 'measure', 'portPoint', 'linkPath', 'layout', 'normalize', 'dependsOn', 'nextId', 'api', 'rowHeight', 'nodeRows', 'isWidget']) {
    const defined = new RegExp('(function ' + name + '\\b|const ' + name + ' =)').test(code);
    assert.ok(defined, '找不到定义：' + name);
  }
});
check('渲染出的 class 都带 cfs 前缀（修饰词除外）', () => {
  const MODIFIERS = new Set(['p', 'd', 'on', 'closed', 'panning']);
  const html = renderToStaticMarkup(React.createElement(pageView));
  const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/)).filter(Boolean);
  const stray = classes.filter((name) => !name.startsWith('cfs') && !MODIFIERS.has(name));
  assert.deepEqual(stray, []);
});

console.log('\n[5] 布局几何');
const G = mod.__internals;
const DEF = {
  input: {
    required: {
      model: { kind: 'link', type: 'MODEL' },
      seed: { kind: 'int', type: 'INT', default: 0, min: 0, max: 1000 },
      steps: { kind: 'int', type: 'INT', default: 20 },
      sampler_name: { kind: 'combo', type: 'COMBO', options: ['euler', 'dpmpp_2m'], default: 'euler' },
      positive: { kind: 'link', type: 'CONDITIONING' },
      text: { kind: 'string', type: 'STRING', multiline: true, default: '' },
    },
    optional: { denoise: { kind: 'float', type: 'FLOAT', default: 1 } },
  },
  output: ['LATENT'],
  outputName: ['LATENT'],
};
const NODE = { class_type: 'KSampler', inputs: { seed: 7, steps: 20 }, __ui: { x: 0, y: 0, w: 300 } };

check('internals 暴露了几何函数', () => {
  for (const name of ['measure', 'portPoint', 'linkPath', 'layout', 'normalize', 'nodeRows', 'rowHeight', 'nextId', 'isWidget']) {
    assert.equal(typeof G[name], 'function', '缺 ' + name);
  }
});

check('measure 给出行表与高度', () => {
  const size = G.measure(NODE, DEF);
  assert.ok(size.height > 30, 'height=' + size.height);
  assert.equal(size.width, 300);
  assert.ok(Object.hasOwn(size.inside, 'seed'), 'inside 缺 seed');
  assert.ok(Object.hasOwn(size.inside, 'model'), 'inside 缺 model');
  assert.equal(size.out.length, 1, '输出端口应有一个');
});

check('多行输入占更高行高', () => {
  const size = G.measure(NODE, DEF);
  assert.ok(size.inside.text > size.inside.seed, 'text 行应低于 seed 行');
  assert.ok(G.rowHeight({ name: 'text', spec: DEF.input.required.text }, NODE) > G.rowHeight({ name: 'seed', spec: DEF.input.required.seed }, NODE));
});

check('输出端口贴右边、输入端口贴左边', () => {
  const out = G.portPoint(NODE, DEF, 'out', '0');
  const seed = G.portPoint(NODE, DEF, 'in', 'seed');
  assert.equal(out.x, 300);
  assert.equal(seed.x, 0);
  assert.ok(seed.y > 30, 'in 端口应在标题下方');
});

check('连线画成贝塞尔曲线', () => {
  const path = G.linkPath({ x: 0, y: 10 }, { x: 120, y: 80 });
  assert.ok(path.startsWith('M'), path);
  assert.ok(path.includes('C'), path);
});

check('nextId 取最小空号', () => {
  assert.equal(G.nextId({ 1: {}, 2: {} }), '3');
  assert.equal(G.nextId({ 1: {}, 3: {} }), '2');
  assert.equal(G.nextId({}), '1');
});

check('isWidget 只认可编辑类型', () => {
  assert.equal(G.isWidget({ kind: 'int' }), true);
  assert.equal(G.isWidget({ kind: 'combo' }), true);
  assert.equal(G.isWidget({ kind: 'link' }), false);
  assert.equal(Boolean(G.isWidget(undefined)), false);
});

check('layout 给缺位置的节点分列', () => {
  const workflow = {
    1: { class_type: 'A', inputs: {} },
    2: { class_type: 'B', inputs: { x: ['1', 0] } },
    3: { class_type: 'C', inputs: { y: ['2', 0] } },
  };
  const defs = { A: { input: { required: {}, optional: {} }, output: ['X'], outputName: ['X'] } };
  const laid = G.layout(workflow, defs);
  assert.ok(laid['1'].__ui.x < laid['2'].__ui.x, '列顺序应为 1 → 2');
  assert.ok(laid['2'].__ui.x < laid['3'].__ui.x, '列顺序应为 2 → 3');
});

check('normalize 接受 API 格式并补布局', () => {
  const defs = {
    A: { input: { required: { v: { kind: 'int', type: 'INT', default: 1 } }, optional: {} }, output: ['X'], outputName: ['X'] },
    B: { input: { required: { x: { kind: 'link', type: 'X' } }, optional: {} }, output: [], outputName: [] },
  };
  const wf = G.normalize({ 1: { class_type: 'A', inputs: { v: 3 } }, 2: { class_type: 'B', inputs: { x: '1' } } }, defs);
  assert.deepEqual(wf['2'].inputs.x, ['1', 0]);
  assert.ok(Number.isFinite(wf['1'].__ui.x));
});

check('hitsInBox 只选与矩形相交的节点', () => {
  const defs = {
    A: { input: { required: {}, optional: {} }, output: ['X'], outputName: ['X'] },
  };
  const workflow = {
    1: { class_type: 'A', inputs: {}, __ui: { x: 0, y: 0, w: 200 } },
    2: { class_type: 'A', inputs: {}, __ui: { x: 600, y: 0, w: 200 } },
    3: { class_type: 'A', inputs: {}, __ui: { x: 0, y: 400, w: 200 } },
  };
  const inside = G.hitsInBox(workflow, defs, { x: -20, y: -20, w: 300, h: 300 });
  assert.deepEqual(inside, ['1'], inside.join(','));
  const all = G.hitsInBox(workflow, defs, { x: -50, y: -50, w: 2000, h: 2000 });
  assert.deepEqual(all.sort(), ['1', '2', '3']);
  const none = G.hitsInBox(workflow, defs, { x: 300, y: 300, w: 20, h: 20 });
  assert.deepEqual(none, []);
});

check('normalize 吃 UI 格式时跳过 seed 的生成后行为占位', () => {
  const defs = {
    KSampler: {
      input: {
        required: {
          model: { kind: 'link', type: 'MODEL' },
          seed: { kind: 'int', type: 'INT', default: 0, controlAfterGenerate: true },
          steps: { kind: 'int', type: 'INT', default: 20 },
          sampler_name: { kind: 'combo', type: 'COMBO', options: ['euler', 'dpmpp_2m'] },
        },
        optional: {},
      },
      output: ['LATENT'],
      outputName: ['LATENT'],
    },
  };
  const wf = G.normalize({
    nodes: [{ id: 1, type: 'KSampler', pos: [10, 20], size: [300, 200], widgets_values: [7, 'randomize', 30, 'euler'] }],
    links: [],
  }, defs);
  assert.equal(wf['1'].inputs.seed, 7);
  assert.equal(wf['1'].inputs.steps, 30);
  assert.equal(wf['1'].inputs.sampler_name, 'euler');
  assert.equal(wf['1'].__ui.x, 10);
  assert.equal(wf['1'].__ui.w, 300);
});

const total = passed + failures.length;
console.log('\n' + (failures.length === 0 ? 'PASS' : 'FAIL') + ' · ' + passed + '/' + total + ' 项通过');
if (failures.length > 0) process.exitCode = 1;
