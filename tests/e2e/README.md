# 端到端回归测试

真 React 18 + 真 client.js + 真浏览器（headless Edge + CDP），后端全部按服务端真实形状 mock。

## 跑法

```powershell
cd ~/.dsh/plugins/dsh-comfy-studio/tests/e2e
npm install            # 只装 react / react-dom
node run-e2e.mjs . 9345
```

退出码 0 = 全过；非 0 = 有失败项。输出 JSON（含逐条断言与页面截图 e2e-shot.png）。

## 覆盖

- 模块加载：__ModuleLoader__ 收到 load、factory 返回、apply(ctx) 可执行、样式注入进 head、两个 slot 都注册
- 渲染：.cfs 根节点、未触发崩溃边界、顶栏/主区/画布就位
- 有数据路径：节点库分类与条目、图库格子与 facets 计数、队列条目与进度条、运行中指示
- 主题：初始 dark（localStorage）、dark→light→auto→dark 三态循环、背景亮度变化、color-scheme 跟随、网格在两套主题下都可见
- 零 JS 异常（过滤资源加载类噪声）

## 为什么要 mock 而不是打真后端

真 GUI 的会话 cookie 由宿主进程内 secret 签名，外部进程无法获得；而 mock 的形状是从 index.js / gallery.js
的真实响应里抄的（status / jobs / runs / gallery / nodes / monitor / queue），字段缺失会立刻以崩溃暴露。

## 参考

设计语言：../../docs/design-direction.md
