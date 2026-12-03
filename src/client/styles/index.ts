/**
 * 样式归位（M4-B5）：client.js 57-785 的 `css` 模板串拆成 12 个 .css 文件。
 *
 * 为什么是「顺序表 + 字符串拼接」而不是 `import './x.css'` 的副作用顺序：
 * build.mjs 用 text loader 把 .css 读成字符串，运行期只有 apply() 里那一次 <style> 注入；
 * 级联顺序 = 旧模板串的书写顺序。任何重排都会让「后写的覆盖先写的」静默失效（施工图 R3）。
 *
 * 顺序 = client.js 的行区间顺序（§3.2）：
 *   tokens.css       58-212  L1/L2/L3 令牌 + `.cfs{}` 根容器 + 亮色覆盖
 *                            （58-176 是同一条 `.cfs{}` 规则，令牌与根容器样式混在一块，整块保留）
 *   app.css         213-263  基础层：box-sizing / 顶栏 / 三栏骨架 / 共享基元 / 画布与节点基底
 *   graph.css       264-327  画布运行态 / 世界层 / 连线 / 节点内部 / 端口 / 槽位媒体
 *   json-tree.css   328-397  json 级联树（含紧凑态 cfs-jt compact）
 *   jobs-queue.css  398-401  队列块头：位置在 recipes 之前，不能并进后面的 jobs.css
 *   recipes.css     402-430  配方类型筛选 / 渲染器切换 / 工作流→配方两级
 *   app-shell.css   431-458  崩溃兜底 / toast / 空态 / 缩放 / 模式切换（原 app 区段中段）
 *   creator.css     459-492  配方表单 / LoRA 行 / 参考图字段
 *   gallery.css     493-630  网格 / 格子 / 选择模式 / 批量条 / 骨架 / 搜索 / 哨兵 / 分页
 *   jobs.css        631-730  运行记录 / 详情 / 输出预览遮罩（原 jobs 区段后半）
 *   app-refine.css  731-780  视觉细化覆盖层：必须排在它覆盖的全部规则之后
 *   ports.css       781-783  端口类型色覆写：必须排在 114-150（暗色令牌）与 178-212（亮色覆盖）之后
 *
 * 与旧串的唯一差异（施工图 §3.3）：cfs-input / cfs-textarea / cfs-mini / cfs-field 四个基元
 * 原本定义在 graph 区段（client.js 308-314、327），但被 json-tree 与 creator 使用，故提到 app.css。
 * 它们在全集里只定义这一次；把这 8 行放回 graph 的原位置后，12 个文件按本表顺序拼接
 * 与 client.js 的模板串逐字节相等（test/client/m4b5-styles.test.mjs 守着这条）。
 *
 * 四个基元前移是级联安全的：全文件里对 .cfs-input / .cfs-textarea / .cfs-mini / .cfs-field 的
 * 声明只出现在这 6 条规则里，没有别处再覆盖它们的属性；它们相对 json-tree / creator 的位置没变
 * （仍在两者之前），只相对 graph 264-307 提前，而那段没有触碰这些选择器。
 */
import tokensCss from './tokens.css';
import appCss from './app.css';
import graphCss from './graph.css';
import jsonTreeCss from './json-tree.css';
import jobsQueueCss from './jobs-queue.css';
import recipesCss from './recipes.css';
import appShellCss from './app-shell.css';
import creatorCss from './creator.css';
import galleryCss from './gallery.css';
import jobsCss from './jobs.css';
import appRefineCss from './app-refine.css';
import portsCss from './ports.css';
// M4 之后新增的交互（JSON 浮层编辑器 / image 双入口）：不在 client.js 旧模板串里，
// 必须排在 12 个旧段之后，m4b5-styles.test.mjs 的字节对照只认前 12 段。
import fieldEditorsCss from './field-editors.css';
// 图库分页条吸底：覆盖 gallery.css 的 .cfs-gwrap / .cfs-pager，必须排在旧段之后。
import galleryPagerCss from './gallery-pager.css';

/** 一段样式：文件名、它在 client.js 里的源行区间、以及 text loader 读进来的原文。 */
export interface CssSegment {
  readonly file: string;
  readonly source: string;
  readonly text: string;
}

/** 级联顺序的唯一真源：数组顺序就是拼接顺序，改顺序前先读文件头。 */
export const CSS_SEGMENTS: readonly CssSegment[] = [
  {file: 'tokens.css', source: 'client.js 58-212', text: tokensCss},
  {file: 'app.css', source: 'client.js 213-263 + 308-314、327（§3.3 提上来的四个基元）', text: appCss},
  {file: 'graph.css', source: 'client.js 264-327（已移出四个基元）', text: graphCss},
  {file: 'json-tree.css', source: 'client.js 328-397', text: jsonTreeCss},
  {file: 'jobs-queue.css', source: 'client.js 398-401', text: jobsQueueCss},
  {file: 'recipes.css', source: 'client.js 402-430', text: recipesCss},
  {file: 'app-shell.css', source: 'client.js 431-458', text: appShellCss},
  {file: 'creator.css', source: 'client.js 459-492', text: creatorCss},
  {file: 'gallery.css', source: 'client.js 493-630', text: galleryCss},
  {file: 'jobs.css', source: 'client.js 631-730', text: jobsCss},
  {file: 'app-refine.css', source: 'client.js 731-780', text: appRefineCss},
  {file: 'ports.css', source: 'client.js 781-783', text: portsCss},
  {file: 'field-editors.css', source: 'M4 后新增：JSON 浮层编辑器 / image 双入口', text: fieldEditorsCss},
  {file: 'gallery-pager.css', source: '2026-11-22 新增：图库分页条吸底', text: galleryPagerCss},
];

/**
 * 注入用的完整样式文本，与 client.js 的 `css` 常量同形：
 * 以换行开头、以「规则结尾 + 空行」收尾（旧模板串 `\n.cfs{...}\n\n` 的原样复刻）。
 */
export const CSS_TEXT: string = '\n' + CSS_SEGMENTS.map((segment) => segment.text).join('') + '\n';

export default CSS_TEXT;

