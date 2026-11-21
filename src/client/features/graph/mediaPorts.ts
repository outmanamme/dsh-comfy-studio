/**
 * NodeCard 需要的媒体解析端口 —— **纯 re-export**，不持有实现。
 *
 * NodeCard(1814) 的输入/输出槽缩略图要调 slotMediaKind / mediaNameItem / ownMediaItem。
 * 这三个符号的正式落点是 features/jobs/model.ts（M4-PLAN §2 第 11-13 行，B2 批次），
 * 本文件只是 graph → jobs 的一层显式别名：
 *   - 调用点（NodeCard.ts）不直接写 ../jobs/... ，这样 B2 若拆分 jobs 的文件结构，只改这一行；
 *   - **仍然不从 graph/index.ts 导出**这三个名字：它们属于 jobs 的对照面，
 *     两个 barrel 同时导出会让 features/index.ts 的聚合出现同名歧义（ESM 直接报错）。
 *
 * 施工记录（Ruling）：B1 开工时 B2 尚未落地，这里曾按字节照抄旧实现做临时端口；
 * B2 的 features/jobs/model.ts 出现且实现与旧 client.js 3200-3275 逐字一致后，
 * 本文件改为 re-export，graph 侧不再保存第二份实现（避免两处 drift）。
 */
export { slotMediaKind, mediaNameItem, ownMediaItem } from '../jobs/model.ts';
