# CHANGELOG

## 未发布

- **参数束重构的审查回归修复（同日）**：① 运行期把整张表单原样回传不再 400 —— 结构性参数只要**值与束里固化的值相同**就算重复提交（面板创作台与图库「再生成」走的就是这条路），真改值才拒；② `saveRecipe` 拒绝「bind 里没有落点」的参数并列出可用参数名（以前会存下一条 `params` 写着 `width`、跑起来用节点默认值的死束），`applyBind` 同步返回 `unbound`，`runRecipe` 对未绑定的结构性参数直接 400；③ 结构冻结补上第二种拓扑变化：参数值被改成连线（`steps=20` → `steps=["12",0]`）以前会被判 same 并写盘，连带让 `findWorkflowByTopology` 把两张不同的图当成同一张；④ 唯一键吸收更多写法差异（`true`/`"true"`、`"1e3"`/`1000`、`"+5"`/`5`、`".5"`/`0.5`、NFC/NFD、空数组/空对象/`null` 与缺键），`batch_size` 回到唯一键（裁决只把 prompt / negative / seed / 参考图排除在外），数组排序改用码点比较（`localeCompare` 依赖 ICU 版本，跨机可能排出不同 id）；⑤ 列表补 `stale`（工作流已删/不在库里时前端要能标红），工具与 HTTP 的 `output` 统一成 `{type}`；⑥ 归档真正接线（`GET recipes` 每小时至多一次 `archiveIdleBundles(30)`，`runRecipe` 入队后刷新 `updatedAt` —— 归档判据就是「30 天没活动」）；⑦ 撞键复用遇到产物类型冲突会明确警告「未采用」；⑧ 迁移脚本改为每迁一条就原子写一次别名表再搬文件（中断也不丢旧 id 解析），空表单不再固化成 `uiOverride`（新增 `--strip-empty-ui`，本机清掉 5 条，创作台表单从 0 字段恢复为按 bind 派生）
- **破坏性变更（有意）· 配方退化为「参数束」**（2026-11-24）：一份束 = 某条工作流 + 一组结构性参数（模型 / lora 名与强度 / 尺寸画幅 / 时长 / 步数 / cfg / sampler）。束不再内嵌节点图、不再自带 `bind`、不再自带 `ui`；`id` 从 `sha256(kind:name)` 改为 `sha256(kind:workflowId:canonicalParams)` 前 16 位 —— 同一工作流下参数填得一模一样就是同一条束，撞键自动复用而不是新建，名字退化为标签（旧名进 `aliases`）。prompt / negative / seed / 参考图不进唯一键（它们天然每次不同，进键会让自动匹配永不命中），作为束的运行时默认值 `defaults` 保存。新增 `params-bundle.js` 承载归一化与唯一键：键序、`"0.80"` 与 `0.8`、浮点噪声 `0.1+0.2`、lora 数组顺序都归一到同一个键
- **bind 下沉到工作流，且工作流结构冻结**：`workflows/<id>.json` 新增 `bind`（`{参数名:"节点id.输入名"}`），读束时一并回显，拿到就能跑。同一条工作流只允许改参数值，节点与连线一经保存不可增删改（`assertTopologyUnchanged` 覆盖节点增删 / class_type 变更 / 输入键增删 / 连线改指向四种，报错点名差异并提示新建）。没有显式 bind 的工作流按节点 widget 自动推导，参数名优先用裸输入名（`width` / `steps`），同名输入跨节点时才加 `节点id.` 前缀 —— 推导名带前缀会让束里的 `width` 永远落不到节点
- **运行时只允许白名单覆盖**：`comfy_recipe_run` 的 `params` 只放行 `prompt / negative / seed / 参考图 / wait_seconds`，结构性参数单次覆盖直接 400 并提示「要固化就新建一条束」，拒绝发生在任何建连之前。`recipe` 可传 id、完整名称或唯一模糊名；多命中列候选报错
- **工具接口**：`comfy_recipe_list` 改为 `{name?, workflowId?, kind?, params?, exact?, pinned?, limit?, offset?}`，`name` 对 id / 名称 / label / 别名做模糊匹配、一律返回集合，每条带 `bind` 与 `params`；`comfy_recipe_save` 必填改为 `{kind, params}`（`workflow` 可省，只传 `workflowId` 即可挂到已有工作流），回执带 `matched` / `aliases` / 警告；`comfy_workflow_save` 新增 `bind`；新增 `POST recipe/pin`（`pinned` 固定，未固定且 30 天不用会被归档而不是删产物）；`GET recipes` 支持 `name/pinned/workflowId/limit/offset`，默认回 `bind` 与派生 `ui`（`ui=0` 关闭）
- **迁移**：新增 `scripts/migrate-bundles.mjs`（默认预演，`--apply` 真迁移）。旧配方按内嵌图找/建工作流、把 `bind` 并进工作流、`params` 拆成结构性参数与运行时默认值，写 `recipes/_migration.json`（旧 id → 新 id）并把旧文件搬到 `recipes/_legacy/`（不删）。本机真实数据：27 份旧配方 → 19 条束（12 image / 7 video），别名表 27 条，全部旧 id 仍可 `readRecipe` / `comfy_recipe_run` 解析；19 条束的结构性参数 100% 能落到 bind
- **派生库**：`recipes` 表新增 `workflow_id / defaults / pinned / aliases`；`ensureColumns` 给老库幂等补列，依赖新列的索引移到补列之后创建（写进 `schema.sql` 会让老库在建索引那步就 `no such column` 而拒绝启动）
- **面板**：参数束列表显示 pin 徽标与开关、顶部名称搜索走服务端（`GET recipes?name=`）、保存浮层在 `matched:true` 时提示「该参数组合已存在参数束「X」，已复用」；创作台字段从束的 `bind` + `params` 派生（响应带 `ui` 时优先用），不再依赖配方自带 ui
- 测试：新增 `test/recipes/params-bundle`（12 条：归一化/唯一键/白名单/命名）、`test/recipes/bundle-flow`（8 条：撞键复用、别名、名称模糊查、结构冻结、白名单拒绝、旧 id 别名）；`workflow-id` / `workflow-target` 按新契约重写；`test/client/bundles`（26 条）。`node --test --test-concurrency=1` 后端 161 条 + 客户端 283 条全绿（并发跑会因为多个测试文件共写真实 `~/.dsh` 而互相干扰，与本次改动无关）

- **配方 run 能传外部路径的参考图，且不再静默跑旧图**：`applyBind` 只按 bind 键名原样写值——`ref_images.ref_image_0` 这类带槽位前缀的键落不进任何节点（被静默 skip），本地绝对路径又被原样写进 `LoadImage.image`（ComfyUI 只认 input 内的相对名），两条路都让节点保留配方里上一次的图。现在 `runRecipe` 在 `conformBind` 之后、`hooks.prepare` 之前调用新增的 `ingest.js`：本地路径 → 上传到 input 的 `dsh-ref/`（文件名取内容 sha256 前 16 位：换图必换名、同图复用，ComfyUI 节点缓存无从命中）→ 按「bind 命中 / 某节点输入名正好等于参数名 / 空槽按序号」三级写进 `LoadImage.image`；路径写错或落不到任何槽位一律 400 点名，绝不退回旧图。新名字同时补进 schema 的 COMBO 可选值，免得冒出「不在可选项内」的假 warning。回执新增 `ingested`（哪张图 → 哪个 input 名 → 哪个节点），排队早退与超时返回也带。H3 的 `reference_image` 仍走 `attachReference`，命名从时间戳换成内容哈希。测试：`test/recipes/ingest`（9 条）
- **破坏性变更（有意）· 405 不再先于鉴权**：未声明方法的请求现在先过票据校验——无票 + 错方法回 401，有票 + 错方法仍是 405、文案逐字不变。理由是「某个 path 支持哪些方法」属于不该免费外发的能力信息，之前的「405 优先」让未授权调用方可以枚举方法表。免票 path（status / output / view / ticket）行为不变。**生效范围**：默认 transport 上未声明方法由宿主 `dsh-client-connection` 先按 `methods` 过滤并回 404（`lib/index.js:673`），插件的 405 根本到不了；这条变真正生效的是 `webServer` exact 回退分支（无 connection 的宿主）与直调测试。连带改动：Koa 装配层不再在进 Koa 之前预判方法（`src/server/entry.ts`）、两处 dispatch 与 `test/entry/parity` 的 35 条 path 断言按「免票/受保护」分流
- 票据 scope 真正生效：`need` 由**本次请求方法**决定（GET/HEAD → read，其余 → write），同一条 path 上的 GET 与 POST 拿到不同 scope（queue / library 就是这种）；`issueTicket` 的默认票仍是 read+write，面板零影响。签发面本次不动
- 跨平台水位键：`run-sync` 的同毫秒判定改用 `basename()`。之前手写 `lastIndexOf('\\\\')` 只在 Windows 成立，POSIX 上比对永远 miss，同毫秒文件被每轮重复 UPSERT
- 媒体域进增量同步：`createRunSync` 默认域改为 `runs + payloads + media`，media 域用「outputs 自身 mtime + 每个一级条目 name/mtime」的签名短路。之前 media 从不进增量，新产物只能手动 `db:migrate` 才搜得到；单层 mtime 会漏掉任务子目录内的新增
- 全量迁移包进 `db.tx`：六域 UPSERT 中途抛错整体回滚，不再留「一半表新、一半表旧」。`tx` 从此有真实调用点（业务写路径仍不碰它——文件系统原子性由 tombstone 负责）
- 删除清单支持 `kind`：`replayTombstones` 按 workflow / recipe / run 分别校验白名单（库文件只认 `workflows/\\`、配方只认 `recipes/\\`），**过滤后为空不再 unlink 清单并计成功**——以前越界或空清单会被静默吞掉，目标文件永久留下。工作流删除在动库文件前落清单，成功后清
- 移除 `media.deleted_ms` 死列：DB 是派生读模型，写进去的值会被下次全量迁移覆盖回 null；真实软删除在文件系统层（outputs/.trash + runs/.tombstone）。老库由 `dropLegacyColumns` 幂等探测后 DROP；`schema.sql` 头部不再承诺「软删除替代物理删除」
- 路由注册退避三次（50/200/800ms）：重载重叠窗口里只补一次会永久丢 path（面板全 401）。`CFS_CONNECTION_PROBE_MS > 0` 现在会打一行告警，说明无 host cookie 的调用方将收到 401
- 测试：新增 `test/services/media-sync`（G2 门禁：新产物必须可检索）、`tombstone-kinds`、`test/db/migrate-tx`、`test/db/drop-deleted-ms`、`test/http/ticket-scope`、`test/wiring/register-retry`、`probe-warning`
- **删除清单真正接线（复审 C1）**：`src/server/plugin.ts` 的 `apply()` 启动时调用 `replayTombstones`，`done/skipped` 记日志，`skipped > 0` 点名目录。此前 `replayTombstones` 只有测试与脚本调用，`runs/.tombstone/` 是只写不读的目录——「崩在中途能续删」当时只是注释
- **配方删除也走两阶段（复审 C2）**：`deleteOneRecipe` 先经新增的 `recipeFilePath` 取确切文件，再落 `kind:'recipe'` 清单、unlink、清清单。之前只有工作流那条路径有清单
- 已知边界（本批**未**做，勿当成已修）：① media 域每次变化仍走一次全量 `rebuildMediaFts`（O(N)，且包在迁移事务里）——图库到几千条时会拖慢同步，后续应改成只索引本次变更的 id；② media 同步只追增/改、不追删，删图后 DB 行与 FTS 命中仍在，删除由 `outputs/.trash` 负责；③ `writeTombstone` 在 id 不合规或写盘失败时静默退化为单步删除，回执里看不出来

- 抽出 signature.js：结构签名 / 三级等价判定 / 本体判定内核
- 保存工作流去重：同形态的空壳/副本写回既有条目（写盘取参数更全的一侧），真实变体照建新条目；`comfy_workflow_save` 新增 `new_copy` 强制新建，`comfy_run` 对无参数的空壳条目给出明确错误
- 存为工作流不再剥参数：面板存库一律深拷贝整张图、保留全部标量参数（空壳条目在 `comfy_run(library_id)` 上跑不起来）；`stripWorkflowParams` 作为工具函数保留，需要旧口径时走 `workflowForLibrary(wf, {stripParams: true})`
- 配方记住自己属于哪个工作流：`saveRecipe` 落盘新增可选 `workflowId`（`comfy_recipe_save` / `POST recipe/save` 在签名校验通过后写入，校验失败不写；历史配方缺该字段照常读）
- 新增 `attribution.js` + `GET library/attribution`：算出「每份配方属于哪个工作流」与「每个签名组的主条目」——有 `workflowId` 且目标存在就直接归属（不比签名），否则在同签名条目里按 `workflowDistance` 取唯一最小，并列/无候选进 `pending`；`primaries` 的 `pointerCount` 用真实配方指向数（Task 2 在 `saveLibrary` 里只能传 0）
- 合并重复工作流：新增 `POST library/merge` 与 `comfy_workflow_merge` —— `from` 里的形态副本（`equal` / `shape-copy`）并入 `into`，挂在这些副本下的配方按 `saveRecipe` 的三态语义重绑到 `into`，副本条目删除（**不**传 `recipes:'delete'`：配方还在，只是换了个爹）。任一条是真实变体则整批 409，且一个字节都不写；message 列出是哪条、`kind` 与 `workflowDistance` 的数
- 备份文件不再被当成正常条目：新增 `signature.isLoadableJsonFile`（`.json` 结尾且文件名不含 `.bak`，大小写不敏感，不限制字符集），`loadRecipes` 与 `listLibrary` 共用；中文文件名的历史配方不受影响
- 客户端保存链断掉「点一次保存多出一条」：载入配方后按 `GET library/attribution` 恢复画布的 `libId` 绑定，画布名与新建工作流名不再拼「 · 配方 / · 工作流」，存库浮层默认名去掉「 · 副本」；`saveAsWorkflow` 命中服务端复用时提示「已并入「X」，参数沿用本体」。判定抽成 `src/client/features/recipes/save-plan.ts` 的 `planSaveTarget` / `canvasLabel` 两个纯函数
- 图库视口按真实可用高度算：`available = 滚动祖先高度 − 网格上方工具栏偏移 − 分页条`（偏移用「rect 差 + scrollTop」算，不随滚动变化）；可用高度低于 `MIN_VIRTUAL_VIEWPORT(120)` 时**退回全量渲染**（抽屉 144px 时扣完只剩二三十像素，切窗口只会得到比外层还高的容器、底部被吸底条压住）；不再用「<60 退回 560」，那正是「容器比外层高」的源头。决策抽成 `shouldVirtualize` 纯函数并加测试
- 图库分页条吸底：新增 `src/client/styles/gallery-pager.css`（`.cfs-pager` sticky 到底、`.cfs-gwrap` 预留 46px），抽屉被顶部筛选栏挤到 100px 上下时翻页按钮也始终可点 —— 以前要滚到内容末尾才点得到。独立成段而不是改 `gallery.css`：那 12 个旧段与 `client.js` 有逐字节对照，新增覆盖层只能排在它们之后
- 补齐「输出缩略图」那批改动的测试欠账：`m4b2-jobs` 的 `/view` 期望补上 `w=320`（原图几 MB 会画出白框，测试此前按旧行为断言），`m4b5-styles` 对 `jobs.css` 的固定盒子 + `object-fit` 做归一化再比旧行区间 —— 两条都是有意变更漏同步，跑全量时一直红，掩盖了真问题。现在 `node --test` 535/535 全绿
- 图库分页白屏（几何 bug，无异常）：虚拟窗口原来按「4 列 × 188px」死常量算，而面板里的 `.cfs-ggrid` 实际是 9 列、行高 143px —— 96 项只挂 24 格（429px），其余撑成 `padding-bottom: 3384px`；用户为够到分页条把外层滚了 551px，翻页后那块位置正落在空白里，整片图库看不见。现在 `GalleryGrid` 挂载后实测宽度 → `columnsForWidth`、首格高度 + gap → 行高、最近可滚动祖先高度减分页条 → 视口，量不到就退回原参数（静态树/parity 不变）；`Page` 不再注入 `perRow`，分页与「每页条数」切换会把图库滚回顶部。新增 `test/client/gallery-layout.test.mjs`，其中一条用旧常量在同一份 96 项上复现 3384px 空白作为反证
- 面板「工作流 / 配方」树按真实归属分组：新增 `src/client/features/library/groups.ts` 的纯函数 `buildLibraryTree` —— 组头 = 一个工作流条目、组内 = `workflowId` 指向它的配方（原文 `workflowId` > `GET library/attribution` 快照 > 唯一同签名条目），不再按结构签名把同一份配方清单挂到每个同拓扑条目下；冗余条目只在同签名名单里标记（`primaries` 之外的那些），折叠行显示「+N 个同签名条目」并可展开、可调 `POST library/merge`（等价性由服务端判定，客户端不猜）；推断不唯一的配方单列「待归属」区，可一键走保存链写回目标工作流——以前这些配方在树里根本不显示
- 保存配方必须落到某个工作流（2026-11-22）：`saveRecipeCore` 在没有显式 `workflowId`、磁盘也没有可用归属时，先挂**同签名**的既有工作流，一条都没有才新建一条容器条目，回执带最终 `workflowId`。以前这种情况会落一份没有归属的配方，读侧只能按签名猜。新增 `workflowMode: 'new'` 强制新建容器（跳过同签名复用）。「改结构后重存」也走这条链：脱离原工作流、改挂新图那条，不再写一份 `workflowId` 缺失的文件
- 同结构、只改 lora 名与参数的配方不再各建一条工作流：`saveLibrary` 的复用只认内容 `equal` / `shape-copy`，参数不同判 `variant` 就新建——保存配方时借它找容器，于是每份副本都逼出一条同签名工作流。现在容器只按 `workflowSignature` 找（拓扑相同即同一张图），`POST recipe/save` 不再需要客户端先 POST library 建条目，面板那条「保存配方 = 创建库条目」的链整条拆掉
- 面板「存到库」浮层新增「目标工作流」下拉：自动（同结构已有就挂上去，没有就新建）/ 新建一个工作流 / 指定某条既有工作流；显式指定的目标拓扑不一致时直接报错并提示换目标，不再静默清空绑定把配方改挂到别处。实测同一张图的两份副本（只改 lora 强度与 prompt）保存后都落到同一条工作流，库条目数 8→8

## 1.0.0 — 2026-11-21

### 修复：E2E 全量测试发现的两处

- **点击缺少节点图的运行记录会抛异常**：`record.workflow` 为 `{}` 的记录（旧版瘦身 / 运行中占位）点开时，`openWorkflowOnCanvas` 先 `normalize({})` 再判空，异常直接冒到 click handler——控制台报「无法识别的格式」，画布不变、也没有提示。现在空图在 `normalize` 之前用 `isEmptyGraph()` 拦下，落到既有的「这条记录没有可用的节点图」提示。
- **空画布点「校验」换回 500**：前端把空对象发给 `POST prompt`，服务端 `prepareWorkflow` 只判 `!raw`，`{}` 是 truthy，于是 `normalizeWorkflow` 抛普通 Error 被当成 500，面板把技术文案原样弹给用户。现在前端空画布本地拦截（提示先加节点或载入模板），服务端对 `{}` / `[]` / 标量一律 400「缺少 workflow」。

架构重构（M0–M6）。**Agent 调用面与 HTTP 契约零变化**：16 个 `comfy_*` 工具的名字/参数/schema 逐字不变，33 条路由的路径/方法/响应字段逐条对齐。

### 存储层：文件系统 → SQLite

- `node:sqlite`（宿主内置 SQLite 3.53，零 native 依赖）建库 `~/.dsh/comfy-studio/studio.db`，DDL 含 runs / run_payloads / media / workflows / recipes / jobs / node_schema / media_fts 与 12 个索引。
- 全量迁移真实数据并对账：510 runs / 284 media / 22 workflows / 31 recipes / 80 jobs，**逐条 zero diff**。
- `listRuns(limit=20)`：**38.8ms → 0.07ms（521×）**；5000 条时不再线性劣化。
- 热字段与冷对象分表（`run_payloads`），列表查询不再触碰 `workflow/nodes/outputs`。
- 双写策略：JSON 仍为准，增量同步（水位 + 同水位文件名集合）追平 SQLite，避免「写一半」的中间态。
- FTS5 图库搜索（`media_fts`），查询串走短语转义（`-` 等 FTS5 运算符不再炸）。

### 传输层：单文件路由 → Koa（开关式）

- `src/server/http/`：`createApp`（Koa 3）+ Fetch↔Node 桥 + 按 path 合并注册。
- `src/server/entry.ts`：ROUTES → 31 条 `{path, methods, fetch}`，405/401 文案与旧实现逐字一致。
- 开关 `CFS_USE_KOA=1` 才走 Koa，默认仍是旧 `toFetchDispatch`；装配器缺失/抛错时静默回退，面板不会整片 401。
- 新增 `runtimeDiagnostics()`：回报 `http: koa|dispatch`、`tools: registry|inline`，排障不用猜。
- 新增**流式出口** `toStreamingFetchHandler`：真 ReadableStream，SSE 前置条件（默认关闭，现有路由零变化）。

### 工具层：schema 单源

- 16 个工具的定义搬进 `src/server/tools/registry.ts`（`TOOL_SPECS`），执行体仍只有一份（`legacyRunMap()` 注入 runtime）——工具层保持薄封装。
- `src/server/tools/execute.ts`：`toLosslessJson` / `withToolCancellation` 与旧实现逐字等价（含「调用前已 abort 则照常跑完」的既有语义）。

### 前端：404KB 单文件 → 模块化 TS

- 7610 行 `client.js` 拆成 `src/client/{shared,features/{graph,json-tree,gallery,jobs,recipes,creator},app,styles}`，12 个 CSS 从 JS 模板串抽离（51,462 字符，级联顺序逐字节可验）。
- 组件沿用 `h()`（不写 JSX）：Node 24 的 type-stripping 不支持 `.tsx`，而验收依赖源码直跑。
- **React 保持 external**：`require('react')` 由宿主提供，构建期有「禁止直接 import react」门禁。
- 产物 `dist/client.js`（360KB，旧 395KB）：`window.__ModuleLoader__.load({id, factory(require)})` 形态不变。
- 逐符号等价：`scripts/client-parity.mjs` 装载旧实现做基线，**178 个符号全等**（132 个函数有按值样本、19 个组件有渲染树样本），首屏 30 种 class 逐一相同。

### 工程化

- TypeScript 5.9（`tsc --noEmit` 双配置）+ esbuild 0.28（`node build.mjs` 亚秒构建）。
- 测试 **309 例**（从 4 例起步），含 red-green 验证；离线脚本全绿。
- 修掉 M0 基线里唯一的红：`template-check` —— 5 份 H3 出厂模板归位到 `workflows/h3/`，断言改为「出厂是硬要求、用户迁移的 override 可选」。
- 清理 70 个 `.bak`（5.63MB），清单留档；M0 快照内的 36 个不动。

### 已知限制

- 未在真实宿主进程内验证（重启会中断会话）。Koa 装配的离线证据：31 path / 401 / 405 文案逐字对齐 + 假宿主 host-smoke 两态 72/72。
- Koa 桥的 SSE 已具备流式出口，但 `/monitor` 仍是轮询（前端切换需要浏览器验证）。
- `dist/client.js` 未 minify；180KB 目标留给下一轮性能专项。
