/**
 * 面板错误边界（M4-B4）。逻辑逐字迁自 client.js 4602-4633。
 *
 * 为什么还留在 class：React 只有 class 组件能实现 getDerivedStateFromError /
 * componentDidCatch —— 函数组件接不住子树抛出的渲染异常。
 *
 * 为什么 class 是「用到时才建」而不是模块顶层直接 extends hostReact().Component：
 *   宿主 React 由 entry 在 factory 里 bindReact(require('react')) 绑定，而 ESM 的静态
 *   import 会先于 entry 的模块体执行 —— 任何在模块顶层调用 hostReact() 的模块都会在
 *   B5 切换时以「宿主 React 未绑定」直接崩。所以这里把取值挪到首次渲染，
 *   模块顶层只剩一个零依赖的函数（与 Icon / Toast 的装载代价一致）。
 *
 * 代价：导出的 PanelBoundary 是函数（length=1）而不是 class（length=0），parity 会记一条
 * arity 提示；渲染树与 SSR 输出不变（class 实例仍然包在 children 外面，错误边界照常生效）。
 */
import { h, hostReact } from '../shared/react.ts';

let BoundaryClass: any = null;

/** 首次渲染时按宿主那一份 Component 建一次 class（之后复用，不重复建类）。 */
function boundaryClass(): any {
  if (BoundaryClass !== null) return BoundaryClass;
  /** 宿主那一份 Component：与 Page 同一份 React 实例（M4-PLAN §6 R6）。 */
  const HostComponent = hostReact().Component as any;
  BoundaryClass = class PanelBoundaryInner extends HostComponent {
    constructor(props: any) {
      super(props);
      this.state = {error: null};
    }

    static getDerivedStateFromError(error: any) {
      return {error};
    }

    componentDidCatch(error: any, info: any) {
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
  };
  return BoundaryClass;
}

export function PanelBoundary(props: any) {
  return h(boundaryClass(), props);
}